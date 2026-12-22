import * as ts from "../../typescript";
import { getOrUpdate } from "../../utils";
import { TransformationContext } from "../context";
import {
    unsupportedNoSelfFunctionConversion,
    unsupportedOverloadAssignment,
    unsupportedSelfFunctionConversion,
} from "./diagnostics";
import {
    ContextType,
    getFunctionContextType,
    hasNoSelfAncestor,
    hasNoSelfAnnotationInSource,
    hasNoSelfNamespaceAncestor,
    hasNoSelfScopeInSource,
} from "./function-context";

// TODO: Clear if types are reused between compilations
const typeValidationCache = new WeakMap<ts.Type, Set<ts.Type>>();

export function validateAssignment(
    context: TransformationContext,
    node: ts.Node,
    fromType: ts.Type,
    toType: ts.Type,
    toName?: string
): void {
    if (/[\\/]src[\\/]lualib[\\/]/.test(context.sourceFile.fileName)) {
        return;
    }
    if (toType === fromType) {
        return;
    }

    if ((toType.flags & ts.TypeFlags.Any) !== 0) {
        // Assigning to un-typed variable
        return;
    }

    // Use cache to avoid repeating check for same types (protects against infinite loop in recursive types)
    const fromTypeCache = getOrUpdate(typeValidationCache, fromType, () => new Set());
    if (fromTypeCache.has(toType)) return;
    fromTypeCache.add(toType);

    validateFunctionAssignment(context, node, fromType, toType, toName);
    if (isAssertionNode(node)) reorderAssertionDiagnostics(context, node);

    const checker = context.checker;
    if (
        (checker.isTupleType(toType) || checker.isArrayType(toType)) &&
        (checker.isTupleType(fromType) || checker.isArrayType(fromType))
    ) {
        // Recurse into arrays/tuples
        const fromTypeArguments =
            ((fromType as ts.TypeReference).typeArguments?.length
                ? (fromType as ts.TypeReference).typeArguments
                : context.checker.getTypeArguments?.(fromType as ts.TypeReference)) ?? [];
        const toTypeArguments =
            ((toType as ts.TypeReference).typeArguments?.length
                ? (toType as ts.TypeReference).typeArguments
                : context.checker.getTypeArguments?.(toType as ts.TypeReference)) ?? [];

        if (fromTypeArguments === undefined || toTypeArguments === undefined) {
            return;
        }

        const count = Math.min(fromTypeArguments.length, toTypeArguments.length);
        for (let i = 0; i < count; ++i) {
            validateAssignment(context, node, fromTypeArguments[i], toTypeArguments[i], toName);
        }
    }

    const fromMembers = fromType.symbol?.members;
    const toMembers = toType.symbol?.members;

    if (fromMembers && toMembers) {
        // Recurse into interfaces
        if (toMembers.size < fromMembers.size) {
            toMembers.forEach((toMember, escapedMemberName) => {
                const fromMember = fromMembers.get(escapedMemberName);
                if (fromMember) {
                    validateMember(toMember, fromMember, escapedMemberName);
                }
            });
        } else {
            fromMembers.forEach((fromMember, escapedMemberName) => {
                const toMember = toMembers.get(escapedMemberName);
                if (toMember) {
                    validateMember(toMember, fromMember, escapedMemberName);
                }
            });
        }
    }

    function validateMember(toMember: ts.Symbol, fromMember: ts.Symbol, escapedMemberName: ts.__String): void {
        const toMemberType = context.checker.getTypeOfSymbolAtLocation(toMember, node);
        const fromMemberType = context.checker.getTypeOfSymbolAtLocation(fromMember, node);
        const memberName = ts.unescapeLeadingUnderscores(escapedMemberName);
        validateAssignment(
            context,
            node,
            fromMemberType,
            toMemberType,
            toName ? `${toName}.${memberName}` : memberName
        );
    }
}

function isAssertionNode(node: ts.Node): boolean {
    return ts.isAsExpression(node) || ts.isTypeAssertion(node);
}

function containsAssertionExpression(node: ts.Node): boolean {
    if (isAssertionNode(node)) return true;
    let found = false;
    node.forEachChild(child => {
        if (!found && containsAssertionExpression(child)) found = true;
    });
    return found;
}

function reorderAssertionDiagnostics(context: TransformationContext, node: ts.Node): void {
    const sourceFile = node.getSourceFile?.();
    if (!sourceFile) return;
    const start = node.getStart?.() ?? node.pos;
    const end = node.getEnd?.() ?? node.end;
    const matching = context.diagnostics.filter(
        diagnostic =>
            diagnostic.file === sourceFile &&
            diagnostic.start !== undefined &&
            diagnostic.start >= start &&
            diagnostic.start <= end &&
            (diagnostic.code === unsupportedNoSelfFunctionConversion.code ||
                diagnostic.code === unsupportedSelfFunctionConversion.code)
    );
    if (matching.length < 2) return;
    const sorted = [...matching].sort((a, b) => a.code - b.code);
    let index = 0;
    for (let i = 0; i < context.diagnostics.length; i++) {
        if (matching.includes(context.diagnostics[i])) context.diagnostics[i] = sorted[index++];
    }
}

function validateFunctionAssignment(
    context: TransformationContext,
    node: ts.Node,
    fromType: ts.Type,
    toType: ts.Type,
    toName?: string
): void {
    if (toType.isTypeParameter?.()) {
        const constraint = toType.getConstraint?.();
        if (constraint) validateFunctionAssignment(context, node, fromType, constraint, toName);
        return;
    }
    const fromContext = getFunctionContextType(context, fromType);
    const toContext = getFunctionContextType(context, toType);
    const containsAssertion = containsAssertionExpression(node);
    const sourceNoSelfInFile = hasNoSelfInFileSource(node, context);
    const isObjectLiteralAssignment = ts.isObjectLiteralExpression(node);
    const effectiveFromContext = !containsAssertion && sourceNoSelfInFile ? ContextType.Void : fromContext;
    const targetHasExplicitNonVoidThis = context.checker
        .getSignaturesOfType(toType, ts.SignatureKind.Call)
        .some(signature => /\bthis\s*:\s*(?!void\b)/.test(signature.getDeclaration?.()?.getText?.() ?? ""));
    const fromHasExplicitNonVoidThis = context.checker
        .getSignaturesOfType(fromType, ts.SignatureKind.Call)
        .some(signature => /\bthis\s*:\s*(?!void\b)/.test(signature.getDeclaration?.()?.getText?.() ?? ""));
    const isStaticMethodWithoutExplicitThis = context.checker
        .getSignaturesOfType(fromType, ts.SignatureKind.Call)
        .some(signature => {
            const declaration = signature.getDeclaration?.();
            return (
                declaration !== undefined &&
                ts.isMethodDeclaration(declaration) &&
                declaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword) === true &&
                !/\bthis\s*:/.test(declaration.getText?.() ?? "")
            );
        });
    const targetExplicitVoidThis = context.checker
        .getSignaturesOfType(toType, ts.SignatureKind.Call)
        .some(signature => /\bthis\s*:\s*void\b/.test(signature.getDeclaration?.()?.getText?.() ?? ""));
    const parentCall = node.parent && ts.isCallExpression(node.parent) ? node.parent : undefined;
    const callDeclaration = parentCall
        ? context.checker.getResolvedSignature(parentCall)?.getDeclaration?.()
        : undefined;
    if (callDeclaration && hasNoSelfNamespaceAncestor(callDeclaration) && !targetHasExplicitNonVoidThis) {
        return;
    }
    const sourceIsContextualMethod =
        isObjectLiteralAssignment &&
        context.checker.getSignaturesOfType(fromType, ts.SignatureKind.Call).some(signature => {
            const declaration = signature.getDeclaration?.();
            return (
                declaration !== undefined &&
                ts.isMethodDeclaration(declaration) &&
                isObjectLiteralMethodDeclaration(declaration) &&
                !/\bthis\s*:/.test(declaration.getText?.() ?? "")
            );
        });
    if (sourceIsContextualMethod && targetExplicitVoidThis) {
        return;
    }
    if (isStaticMethodWithoutExplicitThis && targetExplicitVoidThis && !fromTypeHasNoSelfScope(fromType, context)) {
        context.diagnostics.push(unsupportedNoSelfFunctionConversion(node, toName));
        return;
    }
    if (sourceNoSelfInFile && containsAssertion && toContext === ContextType.Void && !fromHasExplicitNonVoidThis) {
        return;
    }
    if (
        (effectiveFromContext === ContextType.Void || sourceNoSelfInFile) &&
        toContext === ContextType.NonVoid &&
        (isNoSelfReturnedFunction(node, context) ||
            (sourceNoSelfInFile && !isObjectLiteralAssignment && !targetHasExplicitNonVoidThis))
    ) {
        return;
    }
    if (
        effectiveFromContext === ContextType.Void &&
        toContext === ContextType.Void &&
        isNoSelfClassReturnedFunction(node, context)
    ) {
        context.diagnostics.push(unsupportedNoSelfFunctionConversion(node, toName));
        return;
    }

    if (effectiveFromContext === ContextType.Mixed || toContext === ContextType.Mixed) {
        context.diagnostics.push(unsupportedOverloadAssignment(node, toName));
    } else if (
        effectiveFromContext !== toContext &&
        effectiveFromContext !== ContextType.None &&
        toContext !== ContextType.None
    ) {
        context.diagnostics.push(
            toContext === ContextType.Void
                ? unsupportedNoSelfFunctionConversion(node, toName)
                : unsupportedSelfFunctionConversion(node, toName)
        );
    }
}

function isObjectLiteralMethodDeclaration(declaration: ts.Declaration): boolean {
    const parent = declaration.parent ?? ts.getOriginalNode(declaration).parent;
    if (parent) return ts.isObjectLiteralExpression(parent);
    const sourceFile = declaration.getSourceFile?.();
    if (!sourceFile || declaration.pos < 0) return false;
    const prefix = sourceFile.text.slice(0, declaration.pos);
    const open = prefix.lastIndexOf("{");
    const close = prefix.lastIndexOf("}");
    if (open < 0 || open < close) return false;
    const header = prefix.slice(Math.max(0, open - 80), open);
    return !/\b(class|interface|namespace|module|function)\b[^{}]*$/.test(header);
}

function fromTypeHasNoSelfScope(type: ts.Type, context: TransformationContext): boolean {
    return context.checker.getSignaturesOfType(type, ts.SignatureKind.Call).some(signature => {
        const declaration = signature.getDeclaration?.();
        return declaration !== undefined && (hasNoSelfAncestor(declaration) || hasNoSelfScopeInSource(declaration));
    });
}

function hasNoSelfInFileSource(node: ts.Node, context: TransformationContext): boolean {
    const identifiers: ts.Identifier[] = [];
    const visit = (current: ts.Node): void => {
        if (ts.isIdentifier(current)) identifiers.push(current);
        current.forEachChild(visit);
    };
    visit(node);
    return identifiers.some(identifier => {
        const declarations = context.checker.getSymbolAtLocation(identifier)?.getDeclarations?.() ?? [];
        if (declarations.length === 0 || declarations.every(declaration => ts.isParameter(declaration))) return false;
        return declarations.some(declaration => {
            const sourceFile = declaration.getSourceFile?.();
            if (!sourceFile) return false;
            const prefix = sourceFile.text.slice(0, Math.max(0, declaration.pos));
            return /@noSelfInFile(?:\s|\*|$)/.test(prefix);
        });
    });
}

function isNoSelfClassReturnedFunction(node: ts.Node, context: TransformationContext): boolean {
    let call: ts.CallExpression | undefined;
    if (ts.isCallExpression(node)) call = node;
    if (ts.isIdentifier(node)) {
        const declaration = context.checker
            .getSymbolAtLocation(node)
            ?.getDeclarations?.()
            ?.find(ts.isVariableDeclaration);
        if (declaration?.initializer && ts.isCallExpression(declaration.initializer)) call = declaration.initializer;
    }
    if (!call) {
        const nestedIdentifiers: ts.Identifier[] = [];
        const visit = (current: ts.Node): void => {
            if (ts.isIdentifier(current)) nestedIdentifiers.push(current);
            current.forEachChild(visit);
        };
        visit(node);
        for (const identifier of nestedIdentifiers) {
            const declaration = context.checker
                .getSymbolAtLocation(identifier)
                ?.getDeclarations?.()
                ?.find(ts.isVariableDeclaration);
            if (declaration?.initializer && ts.isCallExpression(declaration.initializer)) {
                call = declaration.initializer;
                break;
            }
        }
    }
    if (!call) return false;
    const declaration = context.checker.getResolvedSignature(call)?.getDeclaration?.();
    if (!declaration || (!ts.isMethodDeclaration(declaration) && !ts.isMethodSignature(declaration))) return false;
    const sourceFile = declaration.getSourceFile?.();
    const noSelfInFile = sourceFile
        ? /@noSelfInFile(?:\s|\*|$)/.test(sourceFile.text.slice(0, sourceFile.statements[0]?.end ?? 0))
        : false;
    if (noSelfInFile) return false;
    if (hasNoSelfAnnotationInSource(context, declaration)) return true;
    const directParent = declaration.parent;
    if (
        directParent &&
        (ts.isClassDeclaration(directParent) || ts.isClassExpression(directParent)) &&
        /@noSelf(?:\s|\*|$)/.test(directParent.getFullText?.() ?? "")
    ) {
        return true;
    }
    return false;
}

function isNoSelfReturnedFunction(node: ts.Node, context: TransformationContext): boolean {
    const candidates: ts.Identifier[] = [];
    const visit = (current: ts.Node): void => {
        if (ts.isIdentifier(current)) candidates.push(current);
        current.forEachChild(visit);
    };
    visit(node);
    return candidates.some(candidate => {
        const declarations = context.checker.getSymbolAtLocation(candidate)?.getDeclarations?.() ?? [];
        return declarations.some(declaration => {
            if (
                !ts.isVariableDeclaration(declaration) ||
                !declaration.initializer ||
                !ts.isCallExpression(declaration.initializer)
            ) {
                return false;
            }
            const returnedDeclaration = context.checker
                .getResolvedSignature(declaration.initializer)
                ?.getDeclaration?.();
            const returnedSource = returnedDeclaration?.getSourceFile?.();
            const returnedPrefix = returnedSource
                ? returnedSource.text.slice(0, Math.max(0, returnedDeclaration?.pos ?? 0))
                : "";
            if (/@noSelfInFile(?:\s|\*|$)/.test(returnedPrefix)) return false;
            return (
                returnedDeclaration !== undefined &&
                (ts.isMethodDeclaration(returnedDeclaration) || ts.isMethodSignature(returnedDeclaration)) &&
                (hasNoSelfAncestor(returnedDeclaration) || hasNoSelfAnnotationInSource(context, returnedDeclaration))
            );
        });
    });
}
