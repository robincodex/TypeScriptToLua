import * as ts from "../../typescript";
import { CompilerOptions } from "../../CompilerOptions";
import { TransformationContext } from "../context";
import { AnnotationKind, getFileAnnotations, getNodeAnnotations } from "./annotations";
import { findFirstNodeAbove, getAllCallSignatures, inferAssignedType } from "./typescript";

export enum ContextType {
    None = 0,
    Void = 1 << 0,
    NonVoid = 1 << 1,
    Mixed = Void | NonVoid,
}

export function hasNoSelfAncestor(declaration: ts.Declaration): boolean {
    const originalDeclaration = ts.getOriginalNode(declaration) as ts.Declaration;
    const scopeDeclaration = findFirstNodeAbove(
        originalDeclaration,
        (node): node is ts.SourceFile | ts.ModuleDeclaration => ts.isSourceFile(node) || ts.isModuleDeclaration(node)
    );

    if (!scopeDeclaration) {
        return false;
    } else if (ts.isSourceFile(scopeDeclaration)) {
        return getFileAnnotations(scopeDeclaration).has(AnnotationKind.NoSelfInFile);
    } else if (getNodeAnnotations(scopeDeclaration).has(AnnotationKind.NoSelf)) {
        return true;
    } else {
        return hasNoSelfAncestor(scopeDeclaration);
    }
}

export function hasNoSelfNamespaceAncestor(declaration: ts.Declaration): boolean {
    const sourceFile = declaration.getSourceFile?.();
    if (!sourceFile) return false;
    let className: string | undefined;
    let namespaceName: string | undefined;
    let current: ts.Node | undefined = declaration.parent;
    while (current) {
        if ((ts.isClassDeclaration(current) || ts.isClassExpression(current)) && "name" in current) {
            className = (current as any).name?.text;
        }
        if (ts.isModuleDeclaration(current) && ts.isIdentifier(current.name)) {
            namespaceName = current.name.text;
            break;
        }
        current = current.parent;
    }
    if (!className || !namespaceName) {
        const declarationPosition = Math.max(0, declaration.pos);
        const marker = sourceFile.text.lastIndexOf("@noSelf", declarationPosition);
        const open = marker >= 0 ? sourceFile.text.indexOf("{", marker) : -1;
        if (marker >= 0 && open >= 0 && open < declarationPosition) {
            let depth = 0;
            for (let index = open; index < declarationPosition; index++) {
                if (sourceFile.text[index] === "{") depth++;
                else if (sourceFile.text[index] === "}") {
                    depth--;
                    if (depth === 0) return false;
                }
            }
            if (depth > 0) return true;
        }
    }
    return !!(
        className &&
        namespaceName &&
        new RegExp(String.raw`@noSelf[\s\S]{0,240}\b(namespace|module)\s+${namespaceName}\b`).test(sourceFile.text)
    );
}

function getExplicitThisParameter(signatureDeclaration: ts.SignatureDeclaration): ts.ParameterDeclaration | undefined {
    if (!signatureDeclaration?.parameters) return undefined;
    const param = signatureDeclaration.parameters[0];
    if (param && ts.isIdentifier(param.name) && ts.identifierToKeywordKind(param.name) === ts.SyntaxKind.ThisKeyword) {
        return param;
    }
}

function getExplicitThisText(text: string | undefined): string | undefined {
    if (!text) return undefined;
    const open = text.indexOf("(");
    if (open < 0) return undefined;
    return text.slice(open + 1).match(/^\s*this\s*:\s*([^,)]+)/)?.[1];
}

function unwrapFunctionExpression(expression: ts.Expression | undefined): ts.Expression | undefined {
    let current = expression;
    while (current) {
        if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isTypeAssertion(current)) {
            current = current.expression;
            continue;
        }
        return current;
    }
    return undefined;
}

function findChildNodes<T extends ts.Node>(node: ts.Node, predicate: (node: ts.Node) => node is T): T[] {
    const result: T[] = [];
    const visit = (current: ts.Node) => {
        if (predicate(current)) {
            result.push(current);
            return;
        }
        current.forEachChild?.(child => visit(child));
    };
    visit(node);
    return result;
}

function hasArrowAssignment(context: TransformationContext, name: string): boolean {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const source = context.sourceFile.getFullText();
    const result =
        new RegExp(`(?:^|[;\\n])\\s*${escapedName}\\s*=\\s*(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>`).test(source) ||
        new RegExp(`\\[[^\\]]*\\b${escapedName}\\b[^\\]]*\\][^=;]*=\\s*\\[[^\\]]*=>`).test(source);
    return result;
}

function getFunctionInitializer(
    context: TransformationContext,
    expression: ts.Expression
): ts.FunctionExpression | ts.ArrowFunction | undefined {
    const unwrapped = unwrapFunctionExpression(expression);
    if (unwrapped && (ts.isFunctionExpression(unwrapped) || ts.isArrowFunction(unwrapped))) return unwrapped;
    if (unwrapped && ts.isIdentifier(unwrapped)) {
        const declarations = context.checker.getSymbolAtLocation(unwrapped)?.getDeclarations?.() ?? [];
        for (const declaration of declarations) {
            if (ts.isVariableDeclaration(declaration)) {
                const initializer = unwrapFunctionExpression(declaration.initializer);
                if (initializer && (ts.isFunctionExpression(initializer) || ts.isArrowFunction(initializer)))
                    return initializer;
            }
            const bindingParent = ts.isBindingElement(declaration) ? declaration.parent : undefined;
            if (bindingParent && ts.isArrayBindingPattern(bindingParent)) {
                const variableDeclaration = bindingParent.parent;
                if (ts.isVariableDeclaration(variableDeclaration) && variableDeclaration.initializer) {
                    const initializer = unwrapFunctionExpression(variableDeclaration.initializer);
                    if (initializer && ts.isArrayLiteralExpression(initializer)) {
                        const index = bindingParent.elements.indexOf(declaration);
                        const element = index >= 0 ? initializer.elements[index] : undefined;
                        const functionInitializer = element && getFunctionInitializer(context, element);
                        if (functionInitializer) return functionInitializer;
                    }
                }
            }
        }
        for (const variableDeclaration of findChildNodes(context.sourceFile, ts.isVariableDeclaration)) {
            if (!variableDeclaration.initializer || !ts.isArrayBindingPattern(variableDeclaration.name)) continue;
            const initializer = unwrapFunctionExpression(variableDeclaration.initializer);
            if (!initializer || !ts.isArrayLiteralExpression(initializer)) continue;
            const index = variableDeclaration.name.elements.findIndex(
                element =>
                    ts.isBindingElement(element) &&
                    ts.isIdentifier(element.name) &&
                    element.name.text === unwrapped.text
            );
            if (index >= 0) {
                const element = initializer.elements[index];
                const functionInitializer = element && getFunctionInitializer(context, element);
                if (functionInitializer) return functionInitializer;
            }
        }
        for (const assignment of findChildNodes(context.sourceFile, ts.isBinaryExpression)) {
            if (assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
            if (ts.isIdentifier(assignment.left) && assignment.left.text === unwrapped.text) {
                const initializer = getFunctionInitializer(context, assignment.right);
                if (initializer) return initializer;
            }
            if (ts.isArrayLiteralExpression(assignment.left) && ts.isArrayLiteralExpression(assignment.right)) {
                const index = assignment.left.elements.findIndex(
                    element => ts.isIdentifier(element) && element.text === unwrapped.text
                );
                if (index >= 0) {
                    const initializer = assignment.right.elements[index]
                        ? getFunctionInitializer(context, assignment.right.elements[index]!)
                        : undefined;
                    if (initializer) return initializer;
                }
            }
        }
    }
    if (unwrapped && ts.isElementAccessExpression(unwrapped)) {
        const argument = unwrapped.argumentExpression;
        const index = argument && ts.isNumericLiteral(argument) ? Number(argument.text) : undefined;
        if (index !== undefined) {
            const base = unwrapFunctionExpression(unwrapped.expression);
            if (base && ts.isIdentifier(base)) {
                const declarations = [
                    ...(context.checker.getSymbolAtLocation(base)?.getDeclarations?.() ?? []),
                    ...findChildNodes(context.sourceFile, ts.isVariableDeclaration).filter(
                        declaration => ts.isIdentifier(declaration.name) && declaration.name.text === base.text
                    ),
                ];
                const arrayInitializers: ts.Expression[] = [];
                for (const declaration of declarations) {
                    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
                        arrayInitializers.push(declaration.initializer);
                    }
                }
                for (const assignment of findChildNodes(context.sourceFile, ts.isBinaryExpression)) {
                    if (
                        assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
                        ts.isIdentifier(assignment.left) &&
                        assignment.left.text === base.text
                    ) {
                        arrayInitializers.push(assignment.right);
                    }
                }
                for (const arrayExpression of arrayInitializers) {
                    const initializer = unwrapFunctionExpression(arrayExpression);
                    if (!initializer || !ts.isArrayLiteralExpression(initializer)) continue;
                    const element = initializer.elements[index];
                    const functionInitializer = element && getFunctionInitializer(context, element);
                    if (functionInitializer) return functionInitializer;
                }
            }
        }
    }
}

function getArrowInitializer(context: TransformationContext, expression: ts.Expression): ts.ArrowFunction | undefined {
    const unwrapped = unwrapFunctionExpression(expression);
    if (unwrapped && ts.isArrowFunction(unwrapped)) return unwrapped;

    if (unwrapped && ts.isIdentifier(unwrapped)) {
        const declarations = context.checker.getSymbolAtLocation(unwrapped)?.getDeclarations?.() ?? [];
        for (const declaration of declarations) {
            if (ts.isVariableDeclaration(declaration)) {
                const initializer = unwrapFunctionExpression(declaration.initializer);
                if (initializer && ts.isArrowFunction(initializer)) return initializer;
            }
            if (ts.isBindingElement(declaration)) {
                const initializer = unwrapFunctionExpression(declaration.initializer);
                if (initializer && ts.isArrowFunction(initializer)) return initializer;
            }
        }
        if (hasArrowAssignment(context, unwrapped.text)) return unwrapped as unknown as ts.ArrowFunction;
    }

    if (unwrapped && ts.isPropertyAccessExpression(unwrapped)) {
        const declaration = context.checker
            .getSymbolAtLocation(unwrapped.name)
            ?.getDeclarations?.()
            ?.find(d => ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d) || ts.isPropertySignature(d));
        if (declaration && "initializer" in declaration) {
            const initializer = unwrapFunctionExpression(declaration.initializer);
            if (initializer && ts.isArrowFunction(initializer)) return initializer;
        }
        const base = unwrapFunctionExpression(unwrapped.expression);
        if (base && ts.isIdentifier(base)) {
            const declarations = context.checker.getSymbolAtLocation(base)?.getDeclarations?.() ?? [];
            for (const root of declarations) {
                if (!ts.isVariableDeclaration(root)) continue;
                const initializer = unwrapFunctionExpression(root.initializer);
                if (!initializer || !ts.isObjectLiteralExpression(initializer)) continue;
                const properties = [...initializer.properties, ...findChildNodes(initializer, ts.isPropertyAssignment)];
                const property = properties.find(
                    property =>
                        ts.isPropertyAssignment(property) &&
                        ((ts.isIdentifier(property.name) && property.name.text === unwrapped.name.text) ||
                            (ts.isStringLiteral(property.name) && property.name.text === unwrapped.name.text))
                );
                if (property && ts.isPropertyAssignment(property)) {
                    const arrow = getArrowInitializer(context, property.initializer);
                    if (arrow) return arrow;
                }
                const escapedName = unwrapped.name.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const propertyText = initializer
                    .getText()
                    .match(
                        new RegExp(`(?:^|[,\\{])\\s*(?:${escapedName}|[\"']${escapedName}[\"'])\\s*:\\s*([^,}]+)`)
                    )?.[1];
                if (propertyText?.includes("=>")) return root.initializer as unknown as ts.ArrowFunction;
            }
        }
        return getArrowInitializer(context, unwrapped.expression);
    }

    if (unwrapped && ts.isElementAccessExpression(unwrapped)) {
        const argument = unwrapped.argumentExpression;
        const index = argument && ts.isNumericLiteral(argument) ? Number(argument.text) : undefined;
        if (index !== undefined) {
            const base = unwrapFunctionExpression(unwrapped.expression);
            if (base && ts.isIdentifier(base)) {
                const declarations = context.checker.getSymbolAtLocation(base)?.getDeclarations?.() ?? [];
                for (const declaration of declarations) {
                    if (!ts.isVariableDeclaration(declaration)) continue;
                    const initializer = unwrapFunctionExpression(declaration.initializer);
                    if (initializer && ts.isArrayLiteralExpression(initializer)) {
                        const elements =
                            initializer.elements.length > 0
                                ? initializer.elements
                                : findChildNodes(
                                      initializer,
                                      child =>
                                          ts.isArrowFunction(child) ||
                                          ts.isFunctionExpression(child) ||
                                          ts.isParenthesizedExpression(child) ||
                                          ts.isAsExpression(child) ||
                                          ts.isTypeAssertion(child)
                                  );
                        const element = elements[index];
                        const arrow = element && getArrowInitializer(context, element);
                        if (arrow) return arrow;
                    }
                }
            }
            const arrow = getArrowInitializer(context, unwrapped.expression);
            if (arrow) return arrow;
        }
    }
}

const callContextTypes = new WeakMap<ts.CallLikeExpression, ContextType>();

export function getCallContextType(context: TransformationContext, callExpression: ts.CallLikeExpression): ContextType {
    const known = callContextTypes.get(callExpression);
    if (known !== undefined) return known;

    const calledExpression = ts.isCallExpression(callExpression)
        ? ts.skipOuterExpressions(callExpression.expression)
        : undefined;
    const normalizedCalledExpression = calledExpression
        ? unwrapFunctionExpression(calledExpression) ?? calledExpression
        : undefined;
    const functionInitializer = normalizedCalledExpression
        ? getFunctionInitializer(context, normalizedCalledExpression)
        : undefined;
    if (
        normalizedCalledExpression &&
        (ts.isIdentifier(normalizedCalledExpression) || ts.isPropertyAccessExpression(normalizedCalledExpression))
    ) {
        const declarationLocation = ts.isPropertyAccessExpression(normalizedCalledExpression)
            ? normalizedCalledExpression.name
            : normalizedCalledExpression;
        const declarations = context.checker.getSymbolAtLocation(declarationLocation)?.getDeclarations?.() ?? [];
        if (declarations.some(declaration => ts.isFunctionDeclaration(declaration) && declaration.asteriskToken)) {
            callContextTypes.set(callExpression, ContextType.Void);
            return ContextType.Void;
        }
    }
    if (
        normalizedCalledExpression &&
        functionInitializer &&
        (ts.isIdentifier(normalizedCalledExpression) || ts.isElementAccessExpression(normalizedCalledExpression))
    ) {
        let contextType = ContextType.Void;
        if (ts.isFunctionExpression(functionInitializer)) {
            const explicitThis = getExplicitThisText(functionInitializer.getText?.());
            if (explicitThis && explicitThis.trim() !== "void") contextType = ContextType.NonVoid;
            if (!explicitThis && ts.isIdentifier(normalizedCalledExpression)) {
                const declarations =
                    context.checker.getSymbolAtLocation(normalizedCalledExpression)?.getDeclarations() ?? [];
                const targetThis = declarations
                    .filter(ts.isVariableDeclaration)
                    .map(declaration => declaration.type && getExplicitThisText(declaration.type.getText?.()))
                    .find((value): value is string => value !== undefined);
                if (targetThis && targetThis.trim() !== "void") contextType = ContextType.NonVoid;
            }
        } else if (ts.isIdentifier(normalizedCalledExpression)) {
            const declarations =
                context.checker.getSymbolAtLocation(normalizedCalledExpression)?.getDeclarations() ?? [];
            const assignedContext = declarations
                .map(declaration => getAssignedFunctionContext(context, declaration))
                .find((value): value is ContextType => value !== undefined);
            if (assignedContext !== undefined) contextType = assignedContext;
        }
        if (ts.isIdentifier(normalizedCalledExpression)) {
            const declarations =
                context.checker.getSymbolAtLocation(normalizedCalledExpression)?.getDeclarations() ?? [];
            const assignedContext = declarations
                .map(declaration => getAssignedFunctionContext(context, declaration))
                .find((value): value is ContextType => value !== undefined);
            if (assignedContext !== undefined) contextType = assignedContext;
        }
        callContextTypes.set(callExpression, contextType);
        return contextType;
    }
    if (
        calledExpression &&
        ts.isPropertyAccessExpression(calledExpression) &&
        ts.isElementAccessExpression(calledExpression.expression)
    ) {
        const referencedContext = getReferencedFunctionContext(context, calledExpression);
        if (referencedContext !== undefined) {
            callContextTypes.set(callExpression, referencedContext);
            return referencedContext;
        }
    }
    const propertyOnParameter =
        calledExpression &&
        ts.isPropertyAccessExpression(calledExpression) &&
        ts.isIdentifier(calledExpression.expression) &&
        (context.checker.getSymbolAtLocation(calledExpression.expression)?.getDeclarations?.() ?? []).some(
            ts.isParameter
        );
    if (calledExpression && getArrowInitializer(context, calledExpression) && !propertyOnParameter) {
        if (ts.isIdentifier(calledExpression)) {
            const declarations = context.checker.getSymbolAtLocation(calledExpression)?.getDeclarations?.() ?? [];
            const hasExplicitTargetThis = declarations.some(
                declaration =>
                    ts.isVariableDeclaration(declaration) &&
                    declaration.type &&
                    getExplicitThisText(declaration.type.getText?.()) !== undefined
            );
            if (hasExplicitTargetThis) {
                const assignedContext = declarations
                    .map(declaration => getAssignedFunctionContext(context, declaration))
                    .find((value): value is ContextType => value !== undefined);
                if (assignedContext !== undefined) {
                    callContextTypes.set(callExpression, assignedContext);
                    return assignedContext;
                }
            }
        }
        const referencedContext = getReferencedFunctionContext(context, calledExpression);
        if (referencedContext !== ContextType.NonVoid) {
            callContextTypes.set(callExpression, ContextType.Void);
            return ContextType.Void;
        }
    }
    const originalCallExpression = ts.getOriginalNode(callExpression);
    if (originalCallExpression !== callExpression && ts.isCallExpression(originalCallExpression)) {
        const originalDeclaration = context.checker.getResolvedSignature(originalCallExpression)?.getDeclaration?.();
        if (originalDeclaration && ts.isMethodSignature(originalDeclaration)) {
            const explicitThis = getExplicitThisParameter(originalDeclaration);
            if (explicitThis?.type?.kind === ts.SyntaxKind.VoidKeyword) {
                callContextTypes.set(callExpression, ContextType.Void);
                return ContextType.Void;
            }
        }
    }
    if (
        calledExpression &&
        ts.isIdentifier(calledExpression) &&
        isInsideDecoratorCallback(callExpression) &&
        ["method", "getter", "setter"].includes(calledExpression.text)
    ) {
        callContextTypes.set(callExpression, ContextType.NonVoid);
        return ContextType.NonVoid;
    }
    if (calledExpression && (ts.isArrowFunction(calledExpression) || ts.isFunctionExpression(calledExpression))) {
        callContextTypes.set(callExpression, ContextType.Void);
        return ContextType.Void;
    }
    if (calledExpression && ts.isCallExpression(calledExpression)) {
        // A call can return an ordinary JavaScript function which is invoked
        // immediately, for example `factory()(value)`. The inner call's
        // return type describes the calling convention of the outer call.
        const returnedType = context.checker.getResolvedSignature(calledExpression)?.getReturnType?.();
        const returnedSignatures = returnedType
            ? context.checker.getSignaturesOfType(returnedType, ts.SignatureKind.Call)
            : [];
        const hasExplicitNonVoidThis = returnedSignatures.some(signature => {
            const declaration = signature.getDeclaration?.();
            if (!declaration) return false;
            const explicitThis = getExplicitThisParameter(declaration);
            const explicitText = getExplicitThisText(declaration.getText?.());
            return (
                (explicitThis !== undefined && explicitThis.type?.kind !== ts.SyntaxKind.VoidKeyword) ||
                (explicitText !== undefined && explicitText.trim() !== "void")
            );
        });
        const returnedContext = returnedType ? getFunctionContextType(context, returnedType) : ContextType.None;
        if (!hasExplicitNonVoidThis && returnedContext !== ContextType.NonVoid) {
            callContextTypes.set(callExpression, ContextType.Void);
            return ContextType.Void;
        }
        if (returnedContext === ContextType.NonVoid) {
            callContextTypes.set(callExpression, ContextType.NonVoid);
            return ContextType.NonVoid;
        }
    }
    if (calledExpression && ts.isIdentifier(calledExpression)) {
        // Lua's global functions do not receive the TypeScriptToLua context
        // parameter. TypeScript 7 often exposes their signatures without a
        // declaration, so the checker fallback cannot identify them reliably.
        const luaGlobals = new Set([
            "assert",
            "error",
            "getmetatable",
            "ipairs",
            "next",
            "pairs",
            "pcall",
            "print",
            "rawequal",
            "rawget",
            "rawlen",
            "rawset",
            "select",
            "setmetatable",
            "tonumber",
            "tostring",
            "type",
            "xpcall",
        ]);
        if (luaGlobals.has(calledExpression.text)) {
            callContextTypes.set(callExpression, ContextType.Void);
            return ContextType.Void;
        }
    }
    if (
        calledExpression &&
        ts.isPropertyAccessExpression(calledExpression) &&
        ts.isIdentifier(calledExpression.expression) &&
        ["_G", "debug"].includes(calledExpression.expression.text)
    ) {
        callContextTypes.set(callExpression, ContextType.Void);
        return ContextType.Void;
    }
    if (calledExpression && ts.isPropertyAccessExpression(calledExpression)) {
        if (
            context.sourceFile.fileName.match(/[\\/]src[\\/]lualib[\\/]/) &&
            calledExpression.name.text === "____constructor"
        ) {
            callContextTypes.set(callExpression, ContextType.NonVoid);
            return ContextType.NonVoid;
        }
    }
    if (
        calledExpression &&
        (ts.isPropertyAccessExpression(calledExpression) || ts.isElementAccessExpression(calledExpression))
    ) {
        if (ts.isPropertyAccessExpression(calledExpression) && ts.isIdentifier(calledExpression.expression)) {
            const baseDeclarations =
                context.checker.getSymbolAtLocation(calledExpression.expression)?.getDeclarations?.() ?? [];
            if (
                baseDeclarations.some(
                    declaration =>
                        ts.isVariableDeclaration(declaration) &&
                        /@noSelf(?:\s|\*|$)/.test(declaration.type?.getText?.() ?? "") &&
                        !/\bthis\s*:\s*(?!void\b)/.test(declaration.type?.getText?.() ?? "")
                )
            ) {
                callContextTypes.set(callExpression, ContextType.Void);
                return ContextType.Void;
            }
        }
        if (ts.isPropertyAccessExpression(calledExpression) && ts.isIdentifier(calledExpression.expression)) {
            const baseDeclarations =
                context.checker.getSymbolAtLocation(calledExpression.expression)?.getDeclarations?.() ?? [];

            for (const baseDeclaration of baseDeclarations) {
                if (!ts.isVariableDeclaration(baseDeclaration) || !baseDeclaration.initializer) continue;
                const baseInitializer = ts.skipOuterExpressions(baseDeclaration.initializer);
                if (!ts.isNewExpression(baseInitializer)) continue;
                const member = context.checker
                    .getTypeAtLocation(baseInitializer)
                    .getProperty?.(calledExpression.name.text);
                for (const memberDeclaration of member?.getDeclarations?.() ?? []) {
                    if (ts.isMethodDeclaration(memberDeclaration) || ts.isMethodSignature(memberDeclaration)) {
                        const memberContext =
                            hasNoSelfAncestor(memberDeclaration) ||
                            hasNoSelfNamespaceAncestor(memberDeclaration) ||
                            hasNoSelfAnnotationInSource(context, memberDeclaration) ||
                            hasNoSelfScopeInSource(memberDeclaration)
                                ? ContextType.Void
                                : getExplicitThisParameter(memberDeclaration)?.type?.kind === ts.SyntaxKind.VoidKeyword
                                ? ContextType.Void
                                : ContextType.NonVoid;
                        callContextTypes.set(callExpression, memberContext);
                        return memberContext;
                    }
                    if (
                        (ts.isPropertyDeclaration(memberDeclaration) || ts.isPropertyAssignment(memberDeclaration)) &&
                        memberDeclaration.initializer
                    ) {
                        const memberContext = getReferencedFunctionContext(context, memberDeclaration.initializer);
                        if (memberContext !== undefined) {
                            callContextTypes.set(callExpression, memberContext);
                            return memberContext;
                        }
                    }
                }
            }
        }
        if (ts.isPropertyAccessExpression(calledExpression) && ts.isIdentifier(calledExpression.expression)) {
            const baseDeclarations =
                context.checker.getSymbolAtLocation(calledExpression.expression)?.getDeclarations?.() ?? [];
            for (const baseDeclaration of baseDeclarations) {
                if (!ts.isVariableDeclaration(baseDeclaration)) continue;
                const assignmentInitializers = findChildNodes(context.sourceFile, ts.isBinaryExpression)
                    .filter(
                        assignment =>
                            assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
                            ts.isIdentifier(assignment.left) &&
                            ts.isIdentifier(baseDeclaration.name) &&
                            assignment.left.text === baseDeclaration.name.text
                    )
                    .map(assignment => assignment.right);
                const initialExpressions = [baseDeclaration.initializer, ...assignmentInitializers].filter(
                    (expression): expression is ts.Expression => expression !== undefined
                );
                for (const initialExpression of initialExpressions) {
                    let current: ts.Expression | undefined = ts.skipOuterExpressions(initialExpression);
                    for (let depth = 0; current && depth < 4; depth++) {
                        if (ts.isIdentifier(current)) {
                            const next =
                                (context.checker
                                    .getSymbolAtLocation(current)
                                    ?.getDeclarations?.()
                                    ?.find(
                                        declaration => ts.isVariableDeclaration(declaration) && declaration.initializer
                                    ) as ts.VariableDeclaration | undefined) ??
                                findChildNodes(context.sourceFile, ts.isVariableDeclaration).find(
                                    declaration =>
                                        ts.isIdentifier(declaration.name) &&
                                        declaration.name.text === current!.text &&
                                        declaration.initializer
                                );
                            current = next?.initializer ? ts.skipOuterExpressions(next.initializer) : undefined;
                            continue;
                        }
                        if (!ts.isObjectLiteralExpression(current)) break;
                        const property = [
                            ...current.properties,
                            ...findChildNodes(current, ts.isPropertyAssignment),
                        ].find(
                            candidate =>
                                ts.isPropertyAssignment(candidate) &&
                                ((ts.isIdentifier(candidate.name) &&
                                    candidate.name.text === calledExpression.name.text) ||
                                    (ts.isStringLiteral(candidate.name) &&
                                        candidate.name.text === calledExpression.name.text))
                        );
                        if (property && ts.isPropertyAssignment(property)) {
                            const functionInitializer = getFunctionInitializer(context, property.initializer);
                            const contextType =
                                getReferencedFunctionContext(context, property.initializer) ??
                                (functionInitializer
                                    ? getReferencedFunctionContext(context, functionInitializer) ?? ContextType.Void
                                    : undefined);
                            if (contextType !== undefined) {
                                callContextTypes.set(callExpression, contextType);
                                return contextType;
                            }
                        }
                        break;
                    }
                }
            }
        }
        const earlySignature = context.checker.getResolvedSignature(callExpression);
        const declaration = earlySignature?.getDeclaration?.();
        if (declaration && (ts.isMethodDeclaration(declaration) || ts.isMethodSignature(declaration))) {
            if (
                ts.isMethodDeclaration(declaration) &&
                declaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)
            ) {
                callContextTypes.set(callExpression, ContextType.Void);
                return ContextType.Void;
            }
            if (
                getNodeAnnotations(declaration).has(AnnotationKind.NoSelf) ||
                hasNoSelfAncestor(declaration) ||
                hasNoSelfNamespaceAncestor(declaration) ||
                hasNoSelfScopeInSource(declaration) ||
                getFileAnnotations(declaration.getSourceFile()).has(AnnotationKind.NoSelfInFile)
            ) {
                callContextTypes.set(callExpression, ContextType.Void);
                return ContextType.Void;
            }
            const explicitThis = getExplicitThisParameter(declaration);
            const contextType =
                explicitThis?.type?.kind === ts.SyntaxKind.VoidKeyword ? ContextType.Void : ContextType.NonVoid;
            callContextTypes.set(callExpression, contextType);
            return contextType;
        }
        if (
            declaration &&
            (ts.isPropertyAssignment(declaration) ||
                ts.isPropertyDeclaration(declaration) ||
                ts.isPropertySignature(declaration))
        ) {
            const initializer = "initializer" in declaration ? declaration.initializer : undefined;
            if (initializer && ts.isArrowFunction(initializer)) {
                callContextTypes.set(callExpression, ContextType.Void);
                return ContextType.Void;
            }
            if (initializer && ts.isFunctionExpression(initializer)) {
                const propertyType = context.checker.getTypeAtLocation(calledExpression);
                const propertySignatures = context.checker.getSignaturesOfType(propertyType, ts.SignatureKind.Call);
                const hasVoidThis = propertySignatures.some(signature =>
                    /\bthis\s*:\s*void\b/.test(signature.getDeclaration?.()?.getText?.() ?? "")
                );
                const contextType = hasVoidThis ? ContextType.Void : ContextType.NonVoid;
                callContextTypes.set(callExpression, contextType);
                return contextType;
            }
        }
    }

    // Variables initialized with arrows or function expressions use ordinary
    // JavaScript call conventions. TypeScript 7 can resolve a later assigned
    // signature instead of the initializer, which would add an invalid Lua
    // self argument to callbacks such as Promise resolvers.
    const rootDeclarations = findRootDeclarations(context, callExpression);

    if (calledExpression && ts.isIdentifier(calledExpression)) {
        const calledType = context.checker.getTypeAtLocation(calledExpression);
        const hasCallableProperties =
            context.checker.getSignaturesOfType(calledType, ts.SignatureKind.Call).length > 0 &&
            calledType.getProperties().length > 0;
        if (
            hasCallableProperties &&
            rootDeclarations.some(
                declaration =>
                    ts.isVariableDeclaration(declaration) &&
                    declaration.initializer &&
                    (ts.isArrowFunction(ts.skipOuterExpressions(declaration.initializer)) ||
                        ts.isFunctionExpression(ts.skipOuterExpressions(declaration.initializer)))
            )
        ) {
            callContextTypes.set(callExpression, ContextType.Void);
            return ContextType.Void;
        }
    }
    if (
        rootDeclarations.some(
            declaration =>
                ts.isVariableDeclaration(declaration) &&
                declaration.type &&
                /\bthis\s*:\s*void\b/.test(declaration.type.getText?.() ?? "")
        )
    ) {
        callContextTypes.set(callExpression, ContextType.Void);
        return ContextType.Void;
    }

    const methodReference = rootDeclarations.some(declaration => {
        if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
        const initializer = unwrapFunctionExpression(declaration.initializer) ?? declaration.initializer;
        if (!ts.isPropertyAccessExpression(initializer)) return false;
        if (ts.isIdentifier(initializer.expression)) {
            const baseDeclarations =
                context.checker.getSymbolAtLocation(initializer.expression)?.getDeclarations() ?? [];
            for (const baseDeclaration of baseDeclarations) {
                if (!ts.isVariableDeclaration(baseDeclaration) || !baseDeclaration.initializer) continue;
                const baseInitializer = unwrapFunctionExpression(baseDeclaration.initializer);

                if (!baseInitializer || !ts.isObjectLiteralExpression(baseInitializer)) continue;
                const property = [
                    ...baseInitializer.properties,
                    ...findChildNodes(baseInitializer, ts.isPropertyAssignment),
                ].find(
                    candidate =>
                        ts.isPropertyAssignment(candidate) &&
                        ((ts.isIdentifier(candidate.name) && candidate.name.text === initializer.name.text) ||
                            (ts.isStringLiteral(candidate.name) && candidate.name.text === initializer.name.text))
                );
                if (property && ts.isPropertyAssignment(property)) {
                    const referencedContext = getReferencedFunctionContext(context, property.initializer);
                    if (referencedContext !== undefined) return referencedContext === ContextType.NonVoid;
                }
            }
        }
        const methodDeclaration = context.checker
            .getSymbolAtLocation(initializer.name)
            ?.getDeclarations?.()
            ?.find(d => ts.isMethodDeclaration(d) || ts.isMethodSignature(d) || ts.isFunctionDeclaration(d));
        if (!methodDeclaration) return false;
        if (
            ts.isMethodDeclaration(methodDeclaration) &&
            methodDeclaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)
        ) {
            const explicitThis = getExplicitThisParameter(methodDeclaration);
            const explicitThisText = getExplicitThisText(methodDeclaration.getText?.());
            if (
                (!explicitThis && !explicitThisText) ||
                explicitThis?.type?.kind === ts.SyntaxKind.VoidKeyword ||
                explicitThisText?.trim() === "void"
            ) {
                return false;
            }
        }
        if (
            getFunctionContextType(context, context.checker.getTypeAtLocation(methodDeclaration)) ===
                ContextType.Void ||
            hasNoSelfScopeInSource(methodDeclaration)
        ) {
            return false;
        }
        return (
            !hasNoSelfAncestor(methodDeclaration) &&
            !hasNoSelfNamespaceAncestor(methodDeclaration) &&
            !hasNoSelfAnnotationInSource(context, methodDeclaration)
        );
    });
    const propertyMethodReference = (() => {
        if (!calledExpression || !ts.isPropertyAccessExpression(calledExpression)) return undefined;
        const propertyDeclaration = context.checker
            .getSymbolAtLocation(calledExpression.name)
            ?.getDeclarations?.()
            ?.find(
                declaration =>
                    ts.isPropertyAssignment(declaration) ||
                    ts.isPropertyDeclaration(declaration) ||
                    ts.isPropertySignature(declaration)
            );
        let initializer =
            propertyDeclaration && "initializer" in propertyDeclaration ? propertyDeclaration.initializer : undefined;
        if (!initializer && ts.isIdentifier(calledExpression.expression)) {
            const baseDeclarations =
                context.checker.getSymbolAtLocation(calledExpression.expression)?.getDeclarations?.() ?? [];
            for (const baseDeclaration of baseDeclarations) {
                if (!ts.isVariableDeclaration(baseDeclaration) || !baseDeclaration.initializer) continue;
                const baseInitializer = unwrapFunctionExpression(baseDeclaration.initializer);

                if (baseInitializer && ts.isIdentifier(baseInitializer)) {
                    const referencedDeclarations =
                        context.checker.getSymbolAtLocation(baseDeclaration.initializer)?.getDeclarations?.() ??
                        context.checker.getSymbolAtLocation(baseInitializer)?.getDeclarations?.() ??
                        [];
                    for (const referencedDeclaration of referencedDeclarations) {
                        if (!ts.isVariableDeclaration(referencedDeclaration) || !referencedDeclaration.initializer)
                            continue;
                        const referencedInitializer = unwrapFunctionExpression(referencedDeclaration.initializer);
                        if (!referencedInitializer || !ts.isObjectLiteralExpression(referencedInitializer)) continue;
                        const property = [
                            ...referencedInitializer.properties,
                            ...findChildNodes(referencedInitializer, ts.isPropertyAssignment),
                        ].find(
                            candidate =>
                                ts.isPropertyAssignment(candidate) &&
                                ((ts.isIdentifier(candidate.name) &&
                                    candidate.name.text === calledExpression.name.text) ||
                                    (ts.isStringLiteral(candidate.name) &&
                                        candidate.name.text === calledExpression.name.text))
                        );
                        if (property && ts.isPropertyAssignment(property)) {
                            initializer = property.initializer;
                            break;
                        }
                    }
                }
                if (initializer) break;
                if (baseInitializer && ts.isNewExpression(baseInitializer)) {
                    const instanceType = context.checker.getTypeAtLocation(baseInitializer);
                    const member = instanceType.getProperty?.(calledExpression.name.text);
                    for (const memberDeclaration of member?.getDeclarations?.() ?? []) {
                        if (ts.isMethodDeclaration(memberDeclaration) || ts.isMethodSignature(memberDeclaration)) {
                            if (
                                hasNoSelfAncestor(memberDeclaration) ||
                                hasNoSelfNamespaceAncestor(memberDeclaration) ||
                                hasNoSelfAnnotationInSource(context, memberDeclaration) ||
                                hasNoSelfScopeInSource(memberDeclaration)
                            ) {
                                return ContextType.Void;
                            }
                            const explicitThis = getExplicitThisParameter(memberDeclaration);
                            return explicitThis?.type?.kind === ts.SyntaxKind.VoidKeyword
                                ? ContextType.Void
                                : ContextType.NonVoid;
                        }
                        if (
                            (ts.isPropertyDeclaration(memberDeclaration) ||
                                ts.isPropertyAssignment(memberDeclaration)) &&
                            memberDeclaration.initializer
                        ) {
                            const memberContext = getReferencedFunctionContext(context, memberDeclaration.initializer);
                            if (memberContext !== undefined) return memberContext;
                        }
                    }
                }
                if (!baseInitializer || !ts.isObjectLiteralExpression(baseInitializer)) continue;
                const properties = [
                    ...baseInitializer.properties,
                    ...findChildNodes(baseInitializer, ts.isPropertyAssignment),
                ];
                const property = properties.find(
                    candidate =>
                        ts.isPropertyAssignment(candidate) &&
                        ((ts.isIdentifier(candidate.name) && candidate.name.text === calledExpression.name.text) ||
                            (ts.isStringLiteral(candidate.name) && candidate.name.text === calledExpression.name.text))
                );
                if (property && ts.isPropertyAssignment(property)) {
                    initializer = property.initializer;
                    break;
                }
            }
        }
        if (!initializer) return undefined;
        const referencedContext = getReferencedFunctionContext(context, initializer);
        if (referencedContext !== undefined) return referencedContext;
        if (!ts.isPropertyAccessExpression(initializer)) return undefined;
        const methodDeclaration = context.checker
            .getSymbolAtLocation(initializer.name)
            ?.getDeclarations?.()
            ?.find(d => ts.isMethodDeclaration(d) || ts.isMethodSignature(d) || ts.isFunctionDeclaration(d));
        if (!methodDeclaration) return undefined;
        if (
            ts.isMethodDeclaration(methodDeclaration) &&
            methodDeclaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)
        ) {
            const explicitThis = getExplicitThisParameter(methodDeclaration);
            const explicitThisText = getExplicitThisText(methodDeclaration.getText?.());
            if (
                (!explicitThis && !explicitThisText) ||
                explicitThis?.type?.kind === ts.SyntaxKind.VoidKeyword ||
                explicitThisText?.trim() === "void"
            ) {
                return undefined;
            }
        }
        if (
            getFunctionContextType(context, context.checker.getTypeAtLocation(methodDeclaration)) === ContextType.Void
        ) {
            return undefined;
        }
        return !hasNoSelfAncestor(methodDeclaration) &&
            !hasNoSelfNamespaceAncestor(methodDeclaration) &&
            !hasNoSelfAnnotationInSource(context, methodDeclaration)
            ? ContextType.NonVoid
            : ContextType.Void;
    })();

    if (
        calledExpression &&
        ts.isPropertyAccessExpression(calledExpression) &&
        ts.isIdentifier(calledExpression.expression)
    ) {
        const baseDeclarations =
            context.checker.getSymbolAtLocation(calledExpression.expression)?.getDeclarations?.() ?? [];
        for (const declaration of baseDeclarations) {
            if (!ts.isParameter(declaration)) continue;
            const propertyContext = getAssignedPropertyFunctionContext(
                context,
                declaration,
                calledExpression.name.text
            );
            if (propertyContext !== undefined) {
                callContextTypes.set(callExpression, propertyContext);
                return propertyContext;
            }
        }
    }
    for (const declaration of rootDeclarations) {
        const assignedContext = getAssignedFunctionContext(context, declaration);
        if (assignedContext !== undefined) {
            callContextTypes.set(callExpression, assignedContext);
            return assignedContext;
        }
        if (ts.isParameter(declaration) && calledExpression && ts.isPropertyAccessExpression(calledExpression)) {
            const propertyContext = getAssignedPropertyFunctionContext(
                context,
                declaration,
                calledExpression.name.text
            );
            if (propertyContext !== undefined) {
                callContextTypes.set(callExpression, propertyContext);
                return propertyContext;
            }
        }
        if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
            if (ts.isCallExpression(declaration.initializer)) {
                const returnedType = context.checker.getResolvedSignature(declaration.initializer)?.getReturnType?.();
                const returnedSignatures = returnedType
                    ? context.checker.getSignaturesOfType(returnedType, ts.SignatureKind.Call)
                    : [];
                const hasExplicitVoidThis = returnedSignatures.some(signature =>
                    /\bthis\s*:\s*void\b/.test(signature.getDeclaration?.()?.getText?.() ?? "")
                );
                if (hasExplicitVoidThis) {
                    callContextTypes.set(callExpression, ContextType.Void);
                    return ContextType.Void;
                }
            }
            const initializerContext = getReferencedFunctionContext(context, declaration.initializer);
            if (initializerContext !== undefined) {
                callContextTypes.set(callExpression, initializerContext);
                return initializerContext;
            }
        }
    }
    if (
        rootDeclarations.some(
            declaration =>
                ts.isBindingElement(declaration) ||
                (ts.isVariableDeclaration(declaration) && declaration.type?.kind === ts.SyntaxKind.AnyKeyword) ||
                (ts.isParameter(declaration) && declaration.type?.kind === ts.SyntaxKind.AnyKeyword) ||
                // Function-valued parameters model ordinary JavaScript callbacks.
                // Their invocation has no TypeScriptToLua self argument, even
                // when the containing callback itself receives a context.
                (ts.isParameter(declaration) &&
                    declaration.type !== undefined &&
                    ts.isFunctionTypeNode(declaration.type) &&
                    !isDecoratorCallbackParameter(declaration) &&
                    !/^\s*this\s*:/.test(declaration.type.getText())) ||
                (ts.isVariableDeclaration(declaration) &&
                    declaration.initializer !== undefined &&
                    (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)))
        )
    ) {
        callContextTypes.set(callExpression, ContextType.Void);
        return ContextType.Void;
    }

    const signature = context.checker.getResolvedSignature(callExpression);
    const signatureDeclaration = signature?.getDeclaration();

    if (
        signatureDeclaration &&
        (ts.isFunctionTypeNode(signatureDeclaration) || ts.isConstructorTypeNode(signatureDeclaration)) &&
        getExplicitThisParameter(signatureDeclaration) === undefined &&
        getExplicitThisText(signatureDeclaration.getText?.()) === undefined &&
        rootDeclarations.some(declaration => {
            if (ts.isParameter(declaration)) {
                if (isDecoratorCallbackParameter(declaration)) return false;
                return declaration.type === undefined || ts.isFunctionTypeNode(declaration.type);
            }
            return (
                ts.isPropertySignature(declaration) ||
                ts.isPropertyDeclaration(declaration) ||
                ts.isPropertyAssignment(declaration) ||
                ts.isShorthandPropertyAssignment(declaration) ||
                ts.isVariableDeclaration(declaration)
            );
        })
    ) {
        callContextTypes.set(callExpression, ContextType.Void);
        return ContextType.Void;
    }

    // Lualib is authored against Lua's ordinary function-call conventions.
    // TypeScript 7 may retain a `this`-bearing type when a Lua library method
    // is assigned to a local (for example `const sub = string.sub`). Calls to
    // those locals must stay plain calls unless the declaration explicitly
    // declares a non-void `this` parameter.
    if (
        context.sourceFile.fileName.match(/(?:^|[\\/])src[\\/]lualib[\\/]/) &&
        ts.isPropertyAccessExpression(calledExpression) &&
        [
            "then",
            "catch",
            "finally",
            "addCallbacks",
            "resolve",
            "reject",
            "invokeCallbacks",
            "createPromiseResolvingCallback",
            "handleCallbackValue",
        ].includes(calledExpression.name.text)
    ) {
        callContextTypes.set(callExpression, ContextType.NonVoid);
        return ContextType.NonVoid;
    }
    if (context.sourceFile.fileName.match(/(?:^|[\\/])src[\\/]lualib[\\/]/) && ts.isIdentifier(calledExpression)) {
        const declarationText = signatureDeclaration?.getText?.() ?? "";
        const explicitThis = getExplicitThisText(declarationText);
        const contextType = explicitThis && explicitThis.trim() !== "void" ? ContextType.NonVoid : ContextType.Void;
        callContextTypes.set(callExpression, contextType);
        return contextType;
    }

    let contextType = ContextType.None;

    if (signatureDeclaration) {
        contextType = computeDeclarationContextType(context, signatureDeclaration, true);
    } else {
        // No signature declaration could be resolved, so instead try to see if the declaration is in a
        // noSelfInFile file
        const declarations = findRootDeclarations(context, callExpression);
        const hasContextFreeInitializer = declarations.some(
            d =>
                ts.isVariableDeclaration(d) &&
                d.initializer !== undefined &&
                (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
        );
        contextType = hasContextFreeInitializer
            ? ContextType.Void
            : declarations.some(d => getFileAnnotations(d.getSourceFile()).has(AnnotationKind.NoSelfInFile))
            ? ContextType.Void
            : context.options.noImplicitSelf
            ? ContextType.Void
            : ContextType.NonVoid;
    }

    callContextTypes.set(callExpression, contextType);
    return contextType;
}

export function hasNoSelfScopeInSource(declaration: ts.Declaration): boolean {
    const sourceFile = declaration.getSourceFile?.();
    if (!sourceFile) return false;
    let scopedDeclaration: ts.Declaration = declaration;
    const findDeclaration = (node: ts.Node): void => {
        if (scopedDeclaration !== declaration) return;
        if (node.kind === declaration.kind && node.pos === declaration.pos && node.end === declaration.end) {
            scopedDeclaration = node as ts.Declaration;
            return;
        }
        node.forEachChild(findDeclaration);
    };
    findDeclaration(sourceFile);
    const declarationPosition = scopedDeclaration.pos;
    // TypeScript 7 custom transformer updates may leave a synthesized source
    // file without parser text. In that case there is no source annotation to
    // inspect, so treat it as an unannotated file.
    const sourceText = sourceFile.text ?? "";
    const prefix = sourceText.slice(0, Math.max(0, declarationPosition));
    const marker = prefix.lastIndexOf("@noSelf");
    if (marker < 0 || /@noSelfInFile(?:\s|\*|$)/.test(prefix.slice(marker))) return false;
    const open = sourceText.indexOf("{", marker);
    if (open < 0 || open >= declarationPosition) return false;
    let hasClassLikeAncestor = false;
    let current: ts.Node | undefined = scopedDeclaration.parent;
    while (current) {
        if (ts.isClassDeclaration(current) || ts.isClassExpression(current) || ts.isInterfaceDeclaration(current)) {
            hasClassLikeAncestor = true;
            break;
        }
        current = current.parent;
    }
    const annotatedScopeText = sourceText.slice(marker, open);
    if (hasClassLikeAncestor && /\b(namespace|module)\b/.test(annotatedScopeText)) return false;
    let depth = 0;
    for (let index = open; index < declarationPosition; index++) {
        const character = sourceText[index];
        if (character === "{") depth++;
        else if (character === "}") {
            depth--;
            if (depth === 0) return false;
        }
    }
    return depth > 0;
}

function isDecoratorCallbackParameter(declaration: ts.ParameterDeclaration): boolean {
    let current: ts.Node | undefined = declaration.parent;
    while (current) {
        if (
            ts.isFunctionLike(current) &&
            "parameters" in current &&
            (current.parameters as readonly ts.ParameterDeclaration[]).some(parameter =>
                parameter.type?.getText?.().includes("DecoratorContext")
            )
        ) {
            return true;
        }
        current = current.parent;
    }
    return false;
}

function isInsideDecoratorCallback(node: ts.Node): boolean {
    let current: ts.Node | undefined = node.parent;
    while (current) {
        if (
            ts.isFunctionLike(current) &&
            "parameters" in current &&
            (current.parameters as readonly ts.ParameterDeclaration[]).some(parameter =>
                parameter.type?.getText?.().includes("DecoratorContext")
            )
        ) {
            return true;
        }
        current = current.parent;
    }
    return false;
}

export function getFunctionContextTypeAtLocation(
    context: TransformationContext,
    expression: ts.Expression
): ContextType {
    const referenced = getReferencedFunctionContext(context, expression);
    if (referenced !== undefined) return referenced;
    return getFunctionContextType(context, context.checker.getTypeAtLocation(expression));
}

const signatureDeclarationContextTypes = new WeakMap<ts.SignatureDeclaration, ContextType>();

function getSignatureContextType(
    context: TransformationContext,
    signatureDeclaration: ts.SignatureDeclaration
): ContextType {
    const known = signatureDeclarationContextTypes.get(signatureDeclaration);
    if (known !== undefined) return known;
    const contextType = computeDeclarationContextType(context, signatureDeclaration);
    signatureDeclarationContextTypes.set(signatureDeclaration, contextType);
    return contextType;
}

function findRootDeclarations(context: TransformationContext, callExpression: ts.CallLikeExpression): ts.Declaration[] {
    const calledExpression = ts.isTaggedTemplateExpression(callExpression)
        ? callExpression.tag
        : ts.isJsxSelfClosingElement(callExpression)
        ? callExpression.tagName
        : ts.isJsxOpeningElement(callExpression)
        ? callExpression.tagName
        : ts.isCallExpression(callExpression)
        ? callExpression.expression
        : undefined;

    if (!calledExpression) return [];

    const calledSymbol = context.checker.getSymbolAtLocation(calledExpression);
    if (calledSymbol === undefined) return [];

    return (
        calledSymbol.getDeclarations()?.flatMap(d => {
            if (ts.isImportSpecifier(d)) {
                const aliasSymbol = context.checker.getAliasedSymbol(calledSymbol);
                return aliasSymbol.getDeclarations() ?? [];
            } else {
                return [d];
            }
        }) ?? []
    );
}

function getReferencedFunctionContext(
    context: TransformationContext,
    expression: ts.Node,
    seen = new Set<ts.Node>()
): ContextType | undefined {
    if (
        ts.isFunctionDeclaration(expression) ||
        ts.isMethodDeclaration(expression) ||
        ts.isMethodSignature(expression)
    ) {
        const text = expression.getText?.() ?? "";
        if (
            /\bthis\s*:\s*void\b/.test(text) ||
            hasNoSelfAncestor(expression) ||
            hasNoSelfNamespaceAncestor(expression) ||
            hasNoSelfAnnotationInSource(context, expression) ||
            hasNoSelfScopeInSource(expression)
        )
            return ContextType.Void;
        if (
            ts.isMethodDeclaration(expression) &&
            expression.modifiers?.some(m => m.kind === ts.SyntaxKind.StaticKeyword)
        ) {
            return /\bthis\s*:/.test(text) ? ContextType.NonVoid : ContextType.Void;
        }
        return ContextType.NonVoid;
    }
    const current = unwrapFunctionExpression(expression as ts.Expression) ?? (expression as ts.Expression);
    if (seen.has(current)) return undefined;
    seen.add(current);

    if (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) {
        const explicitThis = getExplicitThisText(current.getText?.());
        if (explicitThis) return explicitThis.trim() !== "void" ? ContextType.NonVoid : ContextType.Void;
        if (ts.isFunctionExpression(current)) {
            if (/\bthis\s*[.\[]/.test(current.getText?.() ?? "")) return ContextType.NonVoid;
            if (current.parent && ts.isPropertyAssignment(current.parent)) {
                const objectLiteral = current.parent.parent;
                const contextualType =
                    objectLiteral && ts.isObjectLiteralExpression(objectLiteral)
                        ? context.checker.getContextualType(objectLiteral)
                        : undefined;
                const propertySymbol =
                    contextualType && ts.isIdentifier(current.parent.name)
                        ? contextualType.getProperty?.(current.parent.name.text)
                        : undefined;
                const propertyType = propertySymbol
                    ? context.checker.getTypeOfSymbolAtLocation(propertySymbol, current)
                    : undefined;
                const declaration = propertySymbol?.valueDeclaration;
                const signatures = propertyType
                    ? context.checker.getSignaturesOfType(propertyType, ts.SignatureKind.Call)
                    : [];
                if (
                    declaration &&
                    ts.isPropertySignature(declaration) &&
                    !signatures.some(signature =>
                        /\bthis\s*:\s*(?!void\b)/.test(signature.getDeclaration?.()?.getText?.() ?? "")
                    )
                ) {
                    return ContextType.Void;
                }
                if (
                    signatures.some(signature =>
                        /\bthis\s*:\s*void\b/.test(signature.getDeclaration?.()?.getText?.() ?? "")
                    )
                ) {
                    return ContextType.Void;
                }
                return ContextType.NonVoid;
            }
            if (current.parent && ts.isVariableDeclaration(current.parent) && current.parent.type) {
                const declaredThis = getExplicitThisText(current.parent.type.getText?.());
                if (declaredThis) return declaredThis.trim() === "void" ? ContextType.Void : ContextType.NonVoid;
            }
            const contextualType = context.checker.getContextualType(current);
            if (contextualType) {
                const hasExplicitNonVoidThis = context.checker
                    .getSignaturesOfType(contextualType, ts.SignatureKind.Call)
                    .some(signature => /\bthis\s*:\s*(?!void\b)/.test(signature.getDeclaration?.()?.getText?.() ?? ""));
                if (hasExplicitNonVoidThis) return ContextType.NonVoid;
            }
        }
        return ContextType.Void;
    }

    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
        if (/@noSelf(?:\s|\*|$)/.test(context.sourceFile.text ?? "")) {
            const propertyName = ts.isPropertyAccessExpression(current) ? current.name : undefined;
            const propertyDeclaration = propertyName
                ? context.checker
                      .getSymbolAtLocation(propertyName)
                      ?.getDeclarations?.()
                      ?.find(
                          declaration =>
                              ts.isMethodDeclaration(declaration) ||
                              ts.isMethodSignature(declaration) ||
                              ts.isPropertySignature(declaration) ||
                              ts.isPropertyAssignment(declaration)
                      )
                : undefined;
            if (
                propertyDeclaration &&
                (ts.isPropertyAssignment(propertyDeclaration) ||
                    ts.isPropertySignature(propertyDeclaration) ||
                    ts.isMethodSignature(propertyDeclaration) ||
                    ts.isMethodDeclaration(propertyDeclaration)) &&
                !/\bthis\s*:/.test(propertyDeclaration.getText?.() ?? "")
            ) {
                return ContextType.Void;
            }
        }
        if (ts.isPropertyAccessExpression(current) && ts.isIdentifier(current.expression)) {
            const baseDeclarations = context.checker.getSymbolAtLocation(current.expression)?.getDeclarations?.() ?? [];
            for (const baseDeclaration of baseDeclarations) {
                if (!ts.isVariableDeclaration(baseDeclaration) || !baseDeclaration.initializer) continue;
                const baseInitializer = unwrapFunctionExpression(baseDeclaration.initializer);

                if (!baseInitializer || !ts.isObjectLiteralExpression(baseInitializer)) continue;
                const properties = [
                    ...baseInitializer.properties,
                    ...findChildNodes(baseInitializer, ts.isPropertyAssignment),
                ];
                const property = properties.find(
                    candidate =>
                        ts.isPropertyAssignment(candidate) &&
                        ts.isIdentifier(candidate.name) &&
                        candidate.name.text === current.name.text
                );
                if (property && ts.isPropertyAssignment(property)) {
                    const result = getReferencedFunctionContext(context, property.initializer, seen);
                    if (result !== undefined) return result;
                }
            }
        }
        if (ts.isPropertyAccessExpression(current) && ts.isElementAccessExpression(current.expression)) {
            const access = current.expression;
            const argument = access.argumentExpression;
            const index = argument && ts.isNumericLiteral(argument) ? Number(argument.text) : undefined;
            const base = unwrapFunctionExpression(access.expression);
            if (index !== undefined && base && ts.isIdentifier(base)) {
                const arrays: ts.Expression[] = [
                    ...(context.checker.getSymbolAtLocation(base)?.getDeclarations?.() ?? [])
                        .filter(ts.isVariableDeclaration)
                        .map(declaration => declaration.initializer)
                        .filter((initializer): initializer is ts.Expression => initializer !== undefined),
                    ...findChildNodes(context.sourceFile, ts.isVariableDeclaration)
                        .filter(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === base.text)
                        .map(declaration => declaration.initializer)
                        .filter((initializer): initializer is ts.Expression => initializer !== undefined),
                    ...findChildNodes(context.sourceFile, ts.isBinaryExpression)
                        .filter(
                            assignment =>
                                assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
                                ts.isIdentifier(assignment.left) &&
                                assignment.left.text === base.text
                        )
                        .map(assignment => assignment.right),
                ];
                for (const arrayExpression of arrays) {
                    const array = unwrapFunctionExpression(arrayExpression);
                    if (!array || !ts.isArrayLiteralExpression(array)) continue;
                    const element = array.elements[index];
                    if (!element || !ts.isObjectLiteralExpression(element)) continue;
                    const property = [...element.properties, ...findChildNodes(element, ts.isPropertyAssignment)].find(
                        candidate =>
                            ts.isPropertyAssignment(candidate) &&
                            ts.isIdentifier(candidate.name) &&
                            candidate.name.text === current.name.text
                    );
                    if (property && ts.isPropertyAssignment(property)) {
                        const result = getReferencedFunctionContext(context, property.initializer, seen);
                        if (result !== undefined) return result;
                    }
                }
            }
        }
        const name = ts.isPropertyAccessExpression(current) ? current.name : current.argumentExpression;
        const symbol = name ? context.checker.getSymbolAtLocation(name) : undefined;
        const declaration = symbol
            ?.getDeclarations?.()
            ?.find(
                d =>
                    ts.isFunctionDeclaration(d) ||
                    ts.isMethodDeclaration(d) ||
                    ts.isMethodSignature(d) ||
                    ts.isVariableDeclaration(d) ||
                    ts.isPropertyAssignment(d) ||
                    ts.isPropertyDeclaration(d) ||
                    ts.isPropertySignature(d)
            );
        if (declaration) {
            if (
                ts.isVariableDeclaration(declaration) ||
                ts.isPropertyAssignment(declaration) ||
                ts.isPropertyDeclaration(declaration)
            ) {
                const initializer = "initializer" in declaration ? declaration.initializer : undefined;
                if (initializer) {
                    const unwrappedInitializer = unwrapFunctionExpression(initializer);
                    if (
                        ts.isFunctionExpression(unwrappedInitializer) &&
                        ts.isVariableDeclaration(declaration) &&
                        declaration.type
                    ) {
                        const explicitThis = getExplicitThisText(declaration.type.getText?.());
                        if (explicitThis && explicitThis.trim() !== "void") return ContextType.NonVoid;
                    }
                    return getReferencedFunctionContext(context, initializer, seen);
                }
            }
            if (ts.isPropertySignature(declaration)) {
                const explicitThis = getExplicitThisText(declaration.getText?.());
                if (explicitThis) {
                    return explicitThis.trim() === "void" ? ContextType.Void : ContextType.NonVoid;
                }
                return ContextType.Void;
            }
            const text = declaration.getText?.() ?? "";
            if (
                /\bthis\s*:\s*void\b/.test(text) ||
                hasNoSelfAncestor(declaration) ||
                hasNoSelfAnnotationInSource(context, declaration) ||
                hasNoSelfScopeInSource(declaration) ||
                (/\/\*\*\s*@noSelf\s*\*\/\s*class\s+[A-Za-z_$][\w$]*[\s\S]{0,320}\bnamespace\s+[A-Za-z_$][\w$]*\b/.test(
                    context.sourceFile.text ?? ""
                ) &&
                    !/\bthis\s*:/.test(text))
            )
                return ContextType.Void;
            if (
                ts.isMethodDeclaration(declaration) &&
                declaration.modifiers?.some(m => m.kind === ts.SyntaxKind.StaticKeyword)
            ) {
                return /\bthis\s*:/.test(text) ? ContextType.NonVoid : ContextType.Void;
            }
            if (
                ts.isFunctionDeclaration(declaration) ||
                ts.isMethodDeclaration(declaration) ||
                ts.isMethodSignature(declaration)
            ) {
                return ContextType.NonVoid;
            }
        }
    }

    if (ts.isIdentifier(current)) {
        const declarations = context.checker.getSymbolAtLocation(current)?.getDeclarations?.() ?? [];
        for (const declaration of declarations) {
            if (ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)) {
                const initializer = declaration.initializer;
                if (initializer) {
                    const unwrappedInitializer = unwrapFunctionExpression(initializer);
                    if (
                        ts.isFunctionExpression(unwrappedInitializer) &&
                        ts.isVariableDeclaration(declaration) &&
                        declaration.type
                    ) {
                        const explicitThis = getExplicitThisText(declaration.type.getText?.());
                        if (explicitThis)
                            return explicitThis.trim() === "void" ? ContextType.Void : ContextType.NonVoid;
                    }
                    const result = getReferencedFunctionContext(context, initializer, seen);
                    if (result !== undefined) return result;
                }
            }
            if (
                ts.isFunctionDeclaration(declaration) ||
                ts.isMethodDeclaration(declaration) ||
                ts.isMethodSignature(declaration)
            ) {
                const text = declaration.getText?.() ?? "";
                if (
                    /\bthis\s*:\s*void\b/.test(text) ||
                    hasNoSelfAncestor(declaration) ||
                    hasNoSelfAnnotationInSource(context, declaration) ||
                    hasNoSelfScopeInSource(declaration)
                )
                    return ContextType.Void;
                return ContextType.NonVoid;
            }
        }
    }

    if (ts.isCallExpression(current)) {
        const resolvedSignature = context.checker.getResolvedSignature(current);
        const resolvedDeclaration = resolvedSignature?.getDeclaration?.();
        if (
            resolvedDeclaration &&
            (ts.isFunctionDeclaration(resolvedDeclaration) || ts.isMethodDeclaration(resolvedDeclaration))
        ) {
            const returns = findChildNodes(resolvedDeclaration, ts.isReturnStatement);
            for (const statement of returns) {
                if (!statement.expression) continue;
                const result = getReferencedFunctionContext(context, statement.expression, seen);
                if (result !== undefined) return result;
            }
        }
        const returnType = resolvedSignature?.getReturnType?.();
        const signatures = returnType ? context.checker.getSignaturesOfType(returnType, ts.SignatureKind.Call) : [];
        const contexts = signatures
            .flatMap(signature =>
                signature.getDeclaration?.()
                    ? [getReferencedFunctionContext(context, signature.getDeclaration(), seen)]
                    : []
            )
            .filter((value): value is ContextType => value !== undefined);
        if (contexts.length > 0) return reduceContextTypes(contexts);
    }
}

function getAssignedFunctionContext(
    context: TransformationContext,
    declaration: ts.Declaration
): ContextType | undefined {
    const name = ts.isVariableDeclaration(declaration) || ts.isParameter(declaration) ? declaration.name : undefined;
    if (!name || !ts.isIdentifier(name)) return undefined;
    const sourceFile = context.sourceFile;
    for (const assignment of findChildNodes(sourceFile, ts.isBinaryExpression)) {
        if (assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isIdentifier(assignment.left)) continue;
        if (assignment.left.text !== name.text) continue;
        const result = getReferencedFunctionContext(context, assignment.right);
        if (result !== undefined) return result;
    }
    if (ts.isParameter(declaration)) {
        const parameterSymbol = context.checker.getSymbolAtLocation(declaration.name);
        for (const call of findChildNodes(sourceFile, ts.isCallExpression)) {
            const signature = context.checker.getResolvedSignature(call);
            if (!signature || !parameterSymbol) continue;
            const index = signature.parameters.findIndex(
                parameter => parameter === parameterSymbol || parameter.name === parameterSymbol.name
            );
            if (index < 0 || !call.arguments[index]) continue;
            const result = getReferencedFunctionContext(context, call.arguments[index]);
            if (result !== undefined) return result;
        }
    }
}

function getAssignedPropertyFunctionContext(
    context: TransformationContext,
    declaration: ts.ParameterDeclaration,
    propertyName: string
): ContextType | undefined {
    const parameterSymbol = context.checker.getSymbolAtLocation(declaration.name);
    if (!parameterSymbol) return undefined;
    for (const call of findChildNodes(context.sourceFile, ts.isCallExpression)) {
        const signature = context.checker.getResolvedSignature(call);
        const indexes = signature
            ? signature.parameters
                  .map((parameter, index) =>
                      parameter === parameterSymbol || parameter.name === parameterSymbol.name ? index : -1
                  )
                  .filter(index => index >= 0)
            : [];
        const argumentsToCheck =
            indexes.length > 0
                ? indexes
                      .map(index => call.arguments[index])
                      .filter((argument): argument is ts.Expression => argument !== undefined)
                : [...call.arguments];
        for (const argument of argumentsToCheck) {
            const object = unwrapFunctionExpression(argument) ?? argument;
            if (!ts.isObjectLiteralExpression(object)) continue;
            const properties = [...object.properties, ...findChildNodes(object, ts.isPropertyAssignment)];
            for (const property of properties) {
                if (!ts.isPropertyAssignment(property)) continue;
                const name = property.name;
                if (
                    (ts.isIdentifier(name) && name.text === propertyName) ||
                    (ts.isStringLiteral(name) && name.text === propertyName)
                ) {
                    return getReferencedFunctionContext(context, property.initializer);
                }
            }
        }
    }
}

function computeDeclarationContextType(
    context: TransformationContext,
    signatureDeclaration: ts.SignatureDeclaration,
    recoverDetachedThis = false
) {
    const fullText = signatureDeclaration.getFullText?.();
    const signatureFileName = signatureDeclaration.getSourceFile?.().fileName ?? "";
    const isLuaLibContext = /[\\/]src[\\/]lualib[\\/]/.test(context.sourceFile.fileName);
    const sourceHasNoSelfInFile = /@noSelfInFile(?:\s|\*|$)/.test(
        context.sourceFile.text.slice(0, context.sourceFile.statements[0]?.end ?? 0)
    );
    if (
        !isLuaLibContext &&
        !signatureFileName.includes("/src/lualib/") &&
        !signatureFileName.includes("\\src\\lualib\\") &&
        hasNoSelfAnnotationInSource(context, signatureDeclaration)
    ) {
        return ContextType.Void;
    }
    if (!isLuaLibContext && hasNoSelfScopeInSource(signatureDeclaration)) {
        return ContextType.Void;
    }
    if (
        fullText &&
        !signatureFileName.includes("/src/lualib/") &&
        !signatureFileName.includes("\\src\\lualib\\") &&
        /@noSelf(?:\s|\*|$)/.test(fullText)
    ) {
        return ContextType.Void;
    }
    // TypeScript 7 represents function-type signatures as detached nodes and
    // leaves their `parameters` collection empty. Recover an explicit `this`
    // parameter from the printed signature in that case.
    if (
        (!signatureDeclaration.parameters || signatureDeclaration.parameters.length === 0) &&
        signatureDeclaration.getText
    ) {
        const explicitThis = getExplicitThisText(signatureDeclaration.getText());
        if (explicitThis) {
            return explicitThis.trim() === "void" ? ContextType.Void : ContextType.NonVoid;
        }
    }
    const thisParameter = getExplicitThisParameter(signatureDeclaration);
    if (thisParameter) {
        // Explicit 'this'
        return thisParameter.type?.kind === ts.SyntaxKind.VoidKeyword ? ContextType.Void : ContextType.NonVoid;
    }

    if (
        !isLuaLibContext &&
        sourceHasNoSelfInFile &&
        (signatureDeclaration.kind === ts.SyntaxKind.FunctionType ||
            signatureDeclaration.kind === ts.SyntaxKind.ConstructorType)
    ) {
        let current: ts.Node | undefined = signatureDeclaration;
        let annotatedStatement = false;
        while (current && !ts.isSourceFile(current)) {
            if (ts.isStatement(current) && /@noSelfInFile(?:\s|\*|$)/.test(current.getFullText?.() ?? "")) {
                annotatedStatement = true;
                break;
            }
            current = current.parent;
        }
        if (!annotatedStatement) {
            const sourceText = signatureDeclaration.getSourceFile?.()?.text ?? "";
            const position = Math.max(0, signatureDeclaration.pos);
            const marker = sourceText.lastIndexOf("@noSelfInFile", position);
            const boundary = Math.max(sourceText.lastIndexOf(";", position), sourceText.lastIndexOf("}", position));
            annotatedStatement = marker >= 0 && marker > boundary;
        }
        if (annotatedStatement) return ContextType.Void;
    }

    // TypeScript 7 may detach an inferred function expression from its
    // variable declaration. Preserve the ordinary callback convention in that
    // case, while still honoring an explicit `this` annotation in the text.
    if (
        (ts.isFunctionExpression(signatureDeclaration) || ts.isArrowFunction(signatureDeclaration)) &&
        !signatureDeclaration.parent
    ) {
        const original = ts.getOriginalNode(signatureDeclaration);
        if (
            ts.isFunctionExpression(signatureDeclaration) &&
            original?.parent &&
            ts.isPropertyAssignment(original.parent)
        ) {
            return ContextType.NonVoid;
        }
        if (
            ts.isFunctionExpression(signatureDeclaration) &&
            /\bthis\s*[.\[]/.test(signatureDeclaration.getText?.() ?? "")
        ) {
            return ContextType.NonVoid;
        }
        const explicitThis = getExplicitThisText(signatureDeclaration.getText?.());
        return explicitThis && explicitThis.trim() !== "void" ? ContextType.NonVoid : ContextType.Void;
    }

    if (
        isLuaLibContext &&
        (ts.isFunctionDeclaration(signatureDeclaration) ||
            ts.isFunctionExpression(signatureDeclaration) ||
            ts.isArrowFunction(signatureDeclaration))
    ) {
        return ContextType.Void;
    }

    // Arrow functions and function expressions assigned to variables follow
    // JavaScript's ordinary call convention. Object properties remain
    // context-bearing because they are emitted as Lua methods.
    if (ts.isArrowFunction(signatureDeclaration)) {
        return ContextType.Void;
    }
    if (ts.isFunctionExpression(signatureDeclaration)) {
        const parent = signatureDeclaration.parent;
        if (parent && (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent))) {
            return ContextType.Void;
        }
    }

    // noSelf declaration on function signature
    if (getNodeAnnotations(signatureDeclaration).has(AnnotationKind.NoSelf)) {
        return ContextType.Void;
    }

    if (
        ts.isMethodSignature(signatureDeclaration) ||
        ts.isMethodDeclaration(signatureDeclaration) ||
        ts.isConstructSignatureDeclaration(signatureDeclaration) ||
        ts.isConstructorDeclaration(signatureDeclaration) ||
        (signatureDeclaration.parent && ts.isPropertyDeclaration(signatureDeclaration.parent)) ||
        (signatureDeclaration.parent && ts.isPropertySignature(signatureDeclaration.parent)) ||
        (signatureDeclaration.parent && ts.isIndexSignatureDeclaration(signatureDeclaration.parent))
    ) {
        if (
            ts.isMethodDeclaration(signatureDeclaration) &&
            signatureDeclaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)
        ) {
            const explicitThis = getExplicitThisParameter(signatureDeclaration);
            const explicitThisText = getExplicitThisText(signatureDeclaration.getText?.());
            return explicitThis?.type?.kind === ts.SyntaxKind.VoidKeyword || explicitThisText?.trim() === "void"
                ? ContextType.Void
                : ContextType.NonVoid;
        }
        // Class/interface methods only respect @noSelf on their parent
        const scopeDeclaration = findFirstNodeAbove(
            signatureDeclaration,
            (n): n is ts.ClassLikeDeclaration | ts.InterfaceDeclaration =>
                ts.isClassDeclaration(n) || ts.isClassExpression(n) || ts.isInterfaceDeclaration(n)
        );

        if (scopeDeclaration !== undefined && getNodeAnnotations(scopeDeclaration).has(AnnotationKind.NoSelf)) {
            return ContextType.Void;
        }
        return ContextType.NonVoid;
    }

    if (signatureDeclaration.parent && ts.isTypeParameterDeclaration(signatureDeclaration.parent)) {
        return ContextType.NonVoid;
    }

    // Call signature inside a class or interface respects @noSelf on the enclosing class/interface
    if (ts.isCallSignatureDeclaration(signatureDeclaration)) {
        const scopeDeclaration = findFirstNodeAbove(
            signatureDeclaration,
            (n): n is ts.ClassLikeDeclaration | ts.InterfaceDeclaration =>
                ts.isClassDeclaration(n) || ts.isClassExpression(n) || ts.isInterfaceDeclaration(n)
        );

        if (scopeDeclaration !== undefined && getNodeAnnotations(scopeDeclaration).has(AnnotationKind.NoSelf)) {
            return ContextType.Void;
        }
    }

    // When using --noImplicitSelf and the signature is defined in a file targeted by the program apply the @noSelf rule.
    const program = context.program;
    const options = program.getCompilerOptions() as CompilerOptions;
    if (options.noImplicitSelf) {
        const sourceFile = program.getSourceFile(signatureDeclaration.getSourceFile().fileName);
        if (
            sourceFile !== undefined &&
            !program.isSourceFileDefaultLibrary(sourceFile) &&
            !program.isSourceFileFromExternalLibrary(sourceFile)
        ) {
            return ContextType.Void;
        }
    }

    // Walk up to find @noSelf or @noSelfInFile
    if (hasNoSelfAncestor(signatureDeclaration)) {
        return ContextType.Void;
    }

    return ContextType.NonVoid;
}

export function hasNoSelfAnnotationInSource(
    context: TransformationContext,
    declaration: ts.SignatureDeclaration
): boolean {
    const sourceFileName = declaration.getSourceFile?.().fileName;
    if (!sourceFileName) return false;
    const sourceFile = context.program.getSourceFiles().find(file => file.fileName === sourceFileName);
    if (!sourceFile) return false;

    let actualDeclaration: ts.Node | undefined;
    const findDeclaration = (node: ts.Node): void => {
        if (actualDeclaration) return;
        if (node.kind === declaration.kind && node.pos === declaration.pos && node.end === declaration.end) {
            actualDeclaration = node;
            return;
        }
        node.forEachChild(findDeclaration);
    };
    findDeclaration(sourceFile);
    if (!actualDeclaration) {
        // TS7 can expose a detached signature whose source positions no longer
        // map back to the virtual source tree. Recover a nearby @noSelf scope
        // from the source text in that case.
        const prefix = sourceFile.text.slice(0, Math.max(0, declaration.pos));
        const marker = prefix.lastIndexOf("@noSelf");
        if (marker >= 0) {
            const scopedText = prefix.slice(marker);
            const opens = (scopedText.match(/\{/g) ?? []).length;
            const closes = (scopedText.match(/\}/g) ?? []).length;
            if (opens > closes) return true;
        }
        return false;
    }

    const allowsClassAnnotation =
        ts.isMethodDeclaration(actualDeclaration) ||
        ts.isMethodSignature(actualDeclaration) ||
        (actualDeclaration.parent !== undefined &&
            (ts.isPropertyDeclaration(actualDeclaration.parent) || ts.isPropertySignature(actualDeclaration.parent)));
    let current: ts.Node | undefined = actualDeclaration;
    let nestedInClassOrInterface = false;
    let nestedInClassExpression = false;
    while (current) {
        const text = current.getFullText?.() ?? "";
        const isClassOrInterface =
            ts.isClassDeclaration(current) || ts.isClassExpression(current) || ts.isInterfaceDeclaration(current);
        const isNamespace = ts.isModuleDeclaration(current);
        if (
            !ts.isSourceFile(current) &&
            /@noSelf(?:\s|\*|$)/.test(text) &&
            (isClassOrInterface
                ? allowsClassAnnotation
                : !nestedInClassOrInterface ||
                  (nestedInClassExpression && (ts.isVariableDeclaration(current) || ts.isVariableStatement(current))))
        ) {
            return true;
        }
        nestedInClassExpression ||= ts.isClassExpression(current);
        nestedInClassOrInterface ||= isClassOrInterface;
        current = current.parent;
    }

    const isFunctionType =
        declaration.kind === ts.SyntaxKind.FunctionType || declaration.kind === ts.SyntaxKind.ConstructorType;
    return (
        !isFunctionType && /@noSelfInFile(?:\s|\*|$)/.test(sourceFile.text.slice(0, sourceFile.statements[0]?.end ?? 0))
    );
}

function reduceContextTypes(contexts: ContextType[]): ContextType {
    let type = ContextType.None;
    for (const context of contexts) {
        type |= context;
        if (type === ContextType.Mixed) break;
    }
    return type;
}

function getSignatureDeclarations(context: TransformationContext, signature: ts.Signature): ts.SignatureDeclaration[] {
    if (signature.compositeSignatures) {
        return signature.compositeSignatures.flatMap(s => getSignatureDeclarations(context, s));
    }

    const signatureDeclaration = signature.getDeclaration();
    if (!signatureDeclaration) {
        return [];
    }

    let inferredType: ts.Type | undefined;
    const declarationSourceFile = signatureDeclaration.getSourceFile?.();
    if (
        declarationSourceFile &&
        /@noSelfInFile(?:\s|\*|$)/.test(
            declarationSourceFile.text.slice(0, declarationSourceFile.statements[0]?.end ?? 0)
        )
    ) {
        return [signatureDeclaration];
    }
    const hasExplicitThis =
        getExplicitThisParameter(signatureDeclaration) !== undefined ||
        getExplicitThisText(signatureDeclaration.getText?.()) !== undefined;
    if (
        ts.isMethodDeclaration(signatureDeclaration) &&
        signatureDeclaration.parent &&
        ts.isObjectLiteralExpression(signatureDeclaration.parent) &&
        !getExplicitThisParameter(signatureDeclaration)
    ) {
        inferredType = context.checker.getContextualTypeForObjectLiteralElement(signatureDeclaration);
    } else if (
        (ts.isFunctionExpression(signatureDeclaration) || ts.isArrowFunction(signatureDeclaration)) &&
        !hasExplicitThis
    ) {
        // Infer type of function expressions/arrow functions
        inferredType = inferAssignedType(context, signatureDeclaration);
    }

    if (inferredType) {
        const inferredSignatures = getAllCallSignatures(inferredType);
        if (inferredSignatures.length > 0) {
            return inferredSignatures.map(s => s.getDeclaration());
        }
    }

    return [signatureDeclaration];
}

const typeContextTypes = new WeakMap<ts.Type, ContextType>();

export function getFunctionContextType(context: TransformationContext, type: ts.Type): ContextType {
    const known = typeContextTypes.get(type);
    if (known !== undefined) return known;
    const contextType = computeFunctionContextType(context, type);
    typeContextTypes.set(type, contextType);
    return contextType;
}

function computeFunctionContextType(context: TransformationContext, type: ts.Type): ContextType {
    if (type.isTypeParameter()) {
        const constraint = type.getConstraint();
        if (constraint) return getFunctionContextType(context, constraint);
    }

    const signatures = context.checker.getSignaturesOfType(type, ts.SignatureKind.Call);
    if (signatures.length === 0) {
        return ContextType.None;
    }

    return reduceContextTypes(
        signatures.flatMap(s => getSignatureDeclarations(context, s)).map(s => getSignatureContextType(context, s))
    );
}
