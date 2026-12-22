import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { assert } from "../../utils";
import { FunctionVisitor, TransformationContext } from "../context";
import { createDefaultExportStringLiteral, hasDefaultExportModifier } from "../utils/export";
import {
    ContextType,
    getFunctionContextType,
    hasNoSelfAncestor,
    hasNoSelfAnnotationInSource,
    hasNoSelfScopeInSource,
} from "../utils/function-context";
import { getExtensionKindForType } from "../utils/language-extensions";
import {
    createExportsIdentifier,
    createLocalOrExportedOrGlobalDeclaration,
    createSelfIdentifier,
    wrapInTable,
} from "../utils/lua-ast";
import { LuaLibFeature, transformLuaLibFunction } from "../utils/lualib";
import { transformInPrecedingStatementScope } from "../utils/preceding-statements";
import { transformUsingStatementList } from "./using";
import { peekScope, performHoisting, Scope, ScopeType } from "../utils/scope";
import { isFunctionType } from "../utils/typescript";
import { unsupportedAsyncGenerator } from "../utils/diagnostics";
import { isAsyncFunction, wrapInAsyncAwaiter } from "./async-await";
import { transformIdentifier } from "./identifier";
import { transformExpressionBodyToReturnStatement } from "./return";
import { transformBindingPattern } from "./variable-declaration";

function transformParameterDefaultValueDeclaration(
    context: TransformationContext,
    parameterName: lua.Identifier,
    value: ts.Expression,
    tsOriginal?: ts.Node
): lua.Statement | undefined {
    const { precedingStatements: statements, result: parameterValue } = transformInPrecedingStatementScope(
        context,
        () => context.transformExpression(value)
    );
    if (!lua.isNilLiteral(parameterValue)) {
        statements.push(lua.createAssignmentStatement(parameterName, parameterValue));
    }
    if (statements.length === 0) return undefined;

    const nilCondition = lua.createBinaryExpression(
        parameterName,
        lua.createNilLiteral(),
        lua.SyntaxKind.EqualityOperator
    );

    const ifBlock = lua.createBlock(statements, tsOriginal);

    return lua.createIfStatement(nilCondition, ifBlock, undefined, tsOriginal);
}

function hasNoSelfAnnotationInDeclarationSource(declaration: ts.Declaration): boolean {
    const sourceFile = declaration.getSourceFile?.();
    if (!sourceFile) return false;

    let classAncestor: ts.Node | undefined;
    let namespaceAncestor: ts.ModuleDeclaration | undefined;
    let current: ts.Node | undefined = declaration.parent;
    while (current) {
        if (ts.isModuleDeclaration(current) && !namespaceAncestor) namespaceAncestor = current;
        if (ts.isClassDeclaration(current) || ts.isClassExpression(current)) classAncestor = current;
        current = current.parent;
    }
    const className = classAncestor && "name" in classAncestor ? (classAncestor as any).name?.text : undefined;
    if (namespaceAncestor) {
        const namespaceText = namespaceAncestor.getFullText?.() ?? "";
        const prefix = sourceFile.text.slice(Math.max(0, namespaceAncestor.pos - 240), namespaceAncestor.pos);
        if (/@noSelf(?:\s|\*|$)/.test(namespaceText) || /\/\*\*[\s\S]*@noSelf[\s\S]*\*\/\s*$/.test(prefix)) {
            return true;
        }
    }
    if (className) {
        return new RegExp(String.raw`@noSelf[\s\S]{0,240}\bnamespace\s+${className}\b`).test(sourceFile.text);
    }

    current = declaration.parent;
    while (current) {
        if (ts.isModuleDeclaration(current)) {
            namespaceAncestor = current;
            break;
        }
        current = current.parent;
    }
    if (!namespaceAncestor || !ts.isIdentifier(namespaceAncestor.name)) {
        if (ts.isFunctionDeclaration(declaration)) return false;
        const declarationPosition = Math.max(0, declaration.pos);
        const marker = sourceFile.text.lastIndexOf("@noSelf", declarationPosition);
        if (marker < 0 || /@noSelfInFile(?:\s|\*|$)/.test(sourceFile.text.slice(marker))) return false;
        const open = sourceFile.text.indexOf("{", marker);
        if (open < 0 || open >= declarationPosition) return false;
        let depth = 0;
        for (let index = open; index < declarationPosition; index++) {
            if (sourceFile.text[index] === "{") depth++;
            else if (sourceFile.text[index] === "}") {
                depth--;
                if (depth === 0) return false;
            }
        }
        return depth > 0;
    }

    const namespaceName = namespaceAncestor.name.text;
    const declarationText = declaration.getText?.() ?? "";
    if (!ts.isFunctionDeclaration(declaration) || /\bthis\s*:/.test(declarationText)) return false;
    return new RegExp(String.raw`@noSelf[\s\S]{0,240}\bclass\s+${namespaceName}\b`).test(sourceFile.text);
}
function isRestParameterReferenced(identifier: lua.Identifier, scope: Scope): boolean {
    if (!identifier.symbolId) {
        return true;
    }
    if (scope.referencedSymbols === undefined) {
        return false;
    }
    const references = scope.referencedSymbols.get(identifier.symbolId);
    return references !== undefined && references.length > 0;
}

export function createCallableTable(functionExpression: lua.Expression): lua.Expression {
    // __call metamethod receives the table as the first argument, so we need to add a dummy parameter
    if (lua.isFunctionExpression(functionExpression)) {
        functionExpression.params?.unshift(lua.createAnonymousIdentifier());
    } else {
        // functionExpression may have been replaced (lib functions, etc...),
        // so we create a forwarding function to eat the extra argument
        functionExpression = lua.createFunctionExpression(
            lua.createBlock([
                lua.createReturnStatement([lua.createCallExpression(functionExpression, [lua.createDotsLiteral()])]),
            ]),
            [lua.createAnonymousIdentifier()],
            lua.createDotsLiteral(),
            lua.NodeFlags.Inline
        );
    }
    return lua.createCallExpression(lua.createIdentifier("setmetatable"), [
        lua.createTableExpression(),
        lua.createTableExpression([
            lua.createTableFieldExpression(functionExpression, lua.createStringLiteral("__call")),
        ]),
    ]);
}

export function isFunctionTypeWithProperties(context: TransformationContext, functionType: ts.Type): boolean {
    if (functionType.isUnion()) {
        return functionType.types.some(t => isFunctionTypeWithProperties(context, t));
    } else {
        return (
            isFunctionType(functionType) &&
            functionType.getProperties().length > 0 &&
            getExtensionKindForType(context, functionType) === undefined // ignore TSTL extension functions like $range
        );
    }
}

export function transformFunctionBodyContent(context: TransformationContext, body: ts.ConciseBody): lua.Statement[] {
    if (!ts.isBlock(body)) {
        const { precedingStatements, result: returnStatement } = transformInPrecedingStatementScope(context, () =>
            transformExpressionBodyToReturnStatement(context, body)
        );
        return [...precedingStatements, returnStatement];
    }

    const usingStatements = transformUsingStatementList(context, body.statements, true);
    const bodyStatements = usingStatements ?? performHoisting(context, context.transformStatements(body.statements));
    return bodyStatements;
}

export function transformFunctionBodyHeader(
    context: TransformationContext,
    bodyScope: Scope,
    parameters: ts.NodeArray<ts.ParameterDeclaration>,
    spreadIdentifier?: lua.Identifier
): lua.Statement[] {
    const headerStatements: lua.Statement[] = [];

    // Add default parameters and object binding patterns
    const bindingPatternDeclarations: lua.Statement[] = [];
    let bindPatternIndex = 0;
    for (const declaration of parameters) {
        if (ts.isObjectBindingPattern(declaration.name) || ts.isArrayBindingPattern(declaration.name)) {
            const identifier = lua.createIdentifier(`____bindingPattern${bindPatternIndex++}`);
            if (declaration.initializer !== undefined) {
                // Default binding parameter
                const initializer = transformParameterDefaultValueDeclaration(
                    context,
                    identifier,
                    declaration.initializer
                );
                if (initializer) headerStatements.push(initializer);
            }

            // Binding pattern
            const name = declaration.name;
            const { precedingStatements, result: bindings } = transformInPrecedingStatementScope(context, () =>
                transformBindingPattern(context, name, identifier)
            );
            bindingPatternDeclarations.push(...precedingStatements, ...bindings);
        } else if (declaration.initializer !== undefined) {
            // Default parameter
            const initializer = transformParameterDefaultValueDeclaration(
                context,
                transformIdentifier(context, declaration.name),
                declaration.initializer
            );
            if (initializer) headerStatements.push(initializer);
        }
    }

    // Push spread operator here
    if (spreadIdentifier && isRestParameterReferenced(spreadIdentifier, bodyScope)) {
        const spreadTable = wrapInTable(lua.createDotsLiteral());
        headerStatements.push(lua.createVariableDeclarationStatement(spreadIdentifier, spreadTable));
    }

    // Binding pattern statements need to be after spread table is declared
    headerStatements.push(...bindingPatternDeclarations);

    return headerStatements;
}

export function transformFunctionBody(
    context: TransformationContext,
    parameters: ts.NodeArray<ts.ParameterDeclaration>,
    body: ts.ConciseBody,
    node: ts.FunctionLikeDeclaration,
    spreadIdentifier?: lua.Identifier
): [lua.Statement[], Scope] {
    const scope = context.pushScope(ScopeType.Function, node);
    let bodyStatements = transformFunctionBodyContent(context, body);
    if (node && isAsyncFunction(node)) {
        bodyStatements = [lua.createReturnStatement([wrapInAsyncAwaiter(context, bodyStatements)])];
    }
    const headerStatements = transformFunctionBodyHeader(context, scope, parameters, spreadIdentifier);
    context.popScope();
    return [[...headerStatements, ...bodyStatements], scope];
}

export function transformParameters(
    context: TransformationContext,
    parameters: ts.NodeArray<ts.ParameterDeclaration>,
    functionContext?: lua.Identifier
): [lua.Identifier[], lua.DotsLiteral | undefined, lua.Identifier | undefined] {
    // Build parameter string
    const paramNames: lua.Identifier[] = [];
    if (functionContext) {
        paramNames.push(functionContext);
    }

    let restParamName: lua.Identifier | undefined;
    let dotsLiteral: lua.DotsLiteral | undefined;
    let identifierIndex = 0;

    // Only push parameter name to paramName array if it isn't a spread parameter
    for (const param of parameters) {
        if (ts.isIdentifier(param.name) && ts.identifierToKeywordKind(param.name) === ts.SyntaxKind.ThisKeyword) {
            continue;
        }

        // Binding patterns become ____bindingPattern0, ____bindingPattern1, etc as function parameters
        // See transformFunctionBody for how these values are destructured
        const paramName =
            ts.isObjectBindingPattern(param.name) || ts.isArrayBindingPattern(param.name)
                ? lua.createIdentifier(`____bindingPattern${identifierIndex++}`)
                : transformIdentifier(context, param.name);

        // This parameter is a spread parameter (...param)
        if (!param.dotDotDotToken) {
            paramNames.push(paramName);
        } else {
            restParamName = paramName;
            // Push the spread operator into the paramNames array
            dotsLiteral = lua.createDotsLiteral();
        }
    }

    return [paramNames, dotsLiteral, restParamName];
}

export function transformFunctionToExpression(
    context: TransformationContext,
    node: ts.FunctionLikeDeclaration
): [lua.Expression, Scope] {
    assert(node.body);

    if (node.asteriskToken && isAsyncFunction(node)) {
        context.diagnostics.push(unsupportedAsyncGenerator(node));
    }

    const type = context.checker.getTypeAtLocation(node);
    let functionContext: lua.Identifier | undefined;

    const firstParam = node.parameters[0];
    const hasThisVoidParameter =
        firstParam &&
        ts.isIdentifier(firstParam.name) &&
        ts.identifierToKeywordKind(firstParam.name) === ts.SyntaxKind.ThisKeyword &&
        firstParam.type?.kind === ts.SyntaxKind.VoidKeyword;

    let functionContextType = getFunctionContextType(context, type);
    let hasClassLikeAncestor = false;
    let ancestor: ts.Node | undefined = node.parent;
    while (ancestor) {
        if (ts.isClassDeclaration(ancestor) || ts.isClassExpression(ancestor) || ts.isInterfaceDeclaration(ancestor)) {
            hasClassLikeAncestor = true;
            break;
        }
        ancestor = ancestor.parent;
    }
    if (
        (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isMethodSignature(node)) &&
        ((hasNoSelfAncestor(node) && !hasClassLikeAncestor) ||
            hasNoSelfScopeInSource(node) ||
            hasNoSelfAnnotationInDeclarationSource(node))
    ) {
        functionContextType = ContextType.Void;
    }
    let staticMethodCompatibilityContext = false;
    if (
        ts.isMethodDeclaration(node) &&
        node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)
    ) {
        const hasExplicitThis = /\bthis\s*:/.test(node.getText?.() ?? "");
        if (!hasExplicitThis) {
            // Static methods without an explicit `this` are emitted as plain
            // functions. Their type remains context-bearing for assignment
            // validation, while their runtime call convention has no receiver.
            functionContextType = ContextType.Void;
        }
    }
    if (ts.isFunctionExpression(node)) {
        let outerParent = node.parent;
        while (
            outerParent &&
            (ts.isParenthesizedExpression(outerParent) ||
                ts.isAsExpression(outerParent) ||
                ts.isTypeAssertion(outerParent))
        ) {
            outerParent = outerParent.parent;
        }
        if (outerParent && ts.isVariableDeclaration(outerParent)) {
            const contextualType = context.checker.getContextualType(node) ?? type;
            const hasExplicitNonVoidThis = context.checker
                .getSignaturesOfType(contextualType, ts.SignatureKind.Call)
                .some(signature => {
                    const declaration = signature.getDeclaration?.();
                    const text = declaration?.getText?.() ?? "";
                    return /\bthis\s*:\s*(?!void\b)/.test(text);
                });
            // An explicit `this` parameter on the function expression takes
            // precedence over a wider contextual type. TypeScript 7 can
            // expose a callback-shaped variable type here even though the
            // initializer itself still requires a Lua receiver.
            const hasExplicitNonVoidThisParameter =
                firstParam &&
                ts.isIdentifier(firstParam.name) &&
                ts.identifierToKeywordKind(firstParam.name) === ts.SyntaxKind.ThisKeyword &&
                firstParam.type?.kind !== ts.SyntaxKind.VoidKeyword;
            if (!hasExplicitNonVoidThis && !hasExplicitNonVoidThisParameter) functionContextType = ContextType.Void;
        } else if (outerParent && ts.isNewExpression(outerParent)) {
            functionContextType = ContextType.Void;
        } else if (outerParent && ts.isReturnStatement(outerParent)) {
            let enclosing: ts.Node | undefined = outerParent.parent;
            while (enclosing && !ts.isFunctionLike(enclosing)) enclosing = enclosing.parent;
            const returnType = enclosing && "type" in enclosing ? enclosing.type : undefined;
            const explicitThis = returnType ? /\(\s*this\s*:\s*([^,)]+)/.exec(returnType.getText?.())?.[1] : undefined;
            const hasExplicitNonVoidThisParameter =
                firstParam &&
                ts.isIdentifier(firstParam.name) &&
                ts.identifierToKeywordKind(firstParam.name) === ts.SyntaxKind.ThisKeyword &&
                firstParam.type?.kind !== ts.SyntaxKind.VoidKeyword;
            functionContextType =
                hasExplicitNonVoidThisParameter || (explicitThis && explicitThis.trim() !== "void")
                    ? ContextType.NonVoid
                    : ContextType.Void;
        } else if (
            outerParent &&
            ts.isBinaryExpression(outerParent) &&
            outerParent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ) {
            const assignedType = context.checker.getTypeAtLocation(outerParent.left);
            const hasExplicitNonVoidThisParameter =
                firstParam &&
                ts.isIdentifier(firstParam.name) &&
                ts.identifierToKeywordKind(firstParam.name) === ts.SyntaxKind.ThisKeyword &&
                firstParam.type?.kind !== ts.SyntaxKind.VoidKeyword;
            const hasExplicitNonVoidThis =
                hasExplicitNonVoidThisParameter ||
                context.checker
                    .getSignaturesOfType(assignedType, ts.SignatureKind.Call)
                    .some(signature => /\bthis\s*:\s*(?!void\b)/.test(signature.getDeclaration?.()?.getText?.() ?? ""));
            functionContextType = hasExplicitNonVoidThis ? ContextType.NonVoid : ContextType.Void;
        } else if (outerParent && ts.isCallExpression(outerParent)) {
            const contextualType = context.checker.getContextualType(node);
            const callSignature = context.checker.getResolvedSignature(outerParent);
            if (!callSignature?.getDeclaration?.()) {
                functionContextType = ContextType.NonVoid;
            } else if (contextualType) {
                const hasExplicitNonVoidThisParameter =
                    firstParam &&
                    ts.isIdentifier(firstParam.name) &&
                    ts.identifierToKeywordKind(firstParam.name) === ts.SyntaxKind.ThisKeyword &&
                    firstParam.type?.kind !== ts.SyntaxKind.VoidKeyword;
                const hasExplicitNonVoidThis =
                    hasExplicitNonVoidThisParameter ||
                    context.checker
                        .getSignaturesOfType(contextualType, ts.SignatureKind.Call)
                        .some(signature =>
                            /\bthis\s*:\s*(?!void\b)/.test(signature.getDeclaration?.()?.getText?.() ?? "")
                        );
                functionContextType = hasExplicitNonVoidThis ? ContextType.NonVoid : ContextType.Void;
            }
        }
    }
    let objectLiteral: ts.ObjectLiteralExpression | undefined;
    let objectParent: ts.Node | undefined = node.parent;
    while (
        objectParent &&
        (ts.isParenthesizedExpression(objectParent) ||
            ts.isAsExpression(objectParent) ||
            ts.isTypeAssertion(objectParent))
    ) {
        objectParent = objectParent.parent;
    }
    if (objectParent && ts.isObjectLiteralExpression(objectParent)) {
        objectLiteral = objectParent;
    } else if (
        objectParent &&
        ts.isPropertyAssignment(objectParent) &&
        ts.isObjectLiteralExpression(objectParent.parent)
    ) {
        objectLiteral = objectParent.parent;
    }
    if (objectLiteral && (ts.isMethodDeclaration(node) || ts.isFunctionExpression(node))) {
        const contextualType = context.checker.getContextualType(objectLiteral);
        const propertyName = ts.isMethodDeclaration(node)
            ? node.name
            : objectParent && ts.isPropertyAssignment(objectParent)
            ? objectParent.name
            : undefined;
        const propertySymbol =
            contextualType && propertyName && ts.isIdentifier(propertyName)
                ? contextualType.getProperty?.(propertyName.text)
                : undefined;
        const propertyType = propertySymbol
            ? context.checker.getTypeOfSymbolAtLocation(propertySymbol, node)
            : contextualType?.getStringIndexType?.();
        if (propertyType) {
            const propertyDeclaration = propertySymbol?.valueDeclaration;
            const propertySignatures = context.checker.getSignaturesOfType(propertyType, ts.SignatureKind.Call);
            const hasExplicitVoidThis = propertySignatures.some(signature =>
                /\bthis\s*:\s*void\b/.test(signature.getDeclaration?.()?.getText?.() ?? "")
            );
            const hasExplicitNonVoidThisParameter =
                firstParam &&
                ts.isIdentifier(firstParam.name) &&
                ts.identifierToKeywordKind(firstParam.name) === ts.SyntaxKind.ThisKeyword &&
                firstParam.type?.kind !== ts.SyntaxKind.VoidKeyword;
            if (hasExplicitNonVoidThisParameter) {
                functionContextType = ContextType.NonVoid;
            } else if (
                propertyDeclaration &&
                (ts.isMethodSignature(propertyDeclaration) || ts.isPropertySignature(propertyDeclaration)) &&
                (hasNoSelfAncestor(propertyDeclaration) ||
                    hasNoSelfScopeInSource(propertyDeclaration) ||
                    hasNoSelfAnnotationInSource(context, propertyDeclaration) ||
                    hasNoSelfAnnotationInDeclarationSource(propertyDeclaration))
            ) {
                functionContextType = ContextType.Void;
            } else if (propertyDeclaration && ts.isPropertySignature(propertyDeclaration)) {
                const hasExplicitNonVoidThis = propertySignatures.some(signature => {
                    const explicitThis = (signature.getDeclaration?.()?.getText?.() ?? "").match(
                        /\bthis\s*:\s*([^,)]+)/
                    )?.[1];
                    return explicitThis !== undefined && explicitThis.trim() !== "void";
                });
                functionContextType = hasExplicitNonVoidThis ? ContextType.NonVoid : ContextType.Void;
            } else if (hasExplicitVoidThis) {
                functionContextType = ContextType.Void;
            } else {
                functionContextType = getFunctionContextType(context, propertyType);
            }
        }
    }
    if (ts.isArrowFunction(node)) {
        const isLuaLibSource = /[\\/]src[\\/]lualib[\\/]/.test(context.sourceFile.fileName);
        let parent = node.parent;
        while (
            parent &&
            (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isTypeAssertion(parent))
        ) {
            parent = parent.parent;
        }
        // Arrow functions have lexical `this` and are emitted as ordinary Lua
        // functions without a TypeScriptToLua self parameter. This also covers
        // arrows used as class field initializers, whose property call syntax
        // does not pass the receiver.
        functionContextType = ContextType.Void;
        if (ts.isCallExpression(parent)) {
            const signature = context.checker.getResolvedSignature(parent);
            const argumentIndex = parent.arguments.indexOf(node);
            const parameter = signature && argumentIndex >= 0 ? signature.parameters[argumentIndex] : undefined;
            const parameterType = parameter?.valueDeclaration
                ? context.checker.getTypeOfSymbolAtLocation(parameter, parameter.valueDeclaration)
                : undefined;
            if (!signature?.getDeclaration?.() || parameterType?.flags === ts.TypeFlags.Any) {
                functionContextType = ContextType.NonVoid;
            }
        }
        // Array.reduce/reduceRight/sort callbacks are ordinary JavaScript
        // callbacks and have no TypeScriptToLua self parameter. TypeScript 7
        // hides the `this: void` member of these library signatures from the
        // contextual type, so recover it from the call site.
        if (
            ts.isCallExpression(parent) &&
            ts.isPropertyAccessExpression(parent.expression) &&
            ["reduce", "reduceRight", "sort"].includes(parent.expression.name.text)
        ) {
            functionContextType = ContextType.Void;
        }

        // An arrow assigned to a function-typed variable follows the
        // ordinary JavaScript callback convention. The variable's later call
        // is emitted without a self argument as well.
        if (
            ts.isBinaryExpression(parent) &&
            parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isIdentifier(parent.left)
        ) {
            const assignedType = context.checker.getTypeAtLocation(parent.left);
            const assignedSignatures = context.checker.getSignaturesOfType(assignedType, ts.SignatureKind.Call);
            if (assignedSignatures.length > 0) {
                // Arrow functions keep lexical `this`, even when assigned to
                // a self-bearing function type. The target type controls
                // diagnostics, while the emitted function remains plain.
                functionContextType = ContextType.Void;
            }
        }

        if (ts.isVariableDeclaration(parent) && parent.type) {
            const declaredType = context.checker.getTypeAtLocation(parent.type);
            const declaredSignatures = context.checker.getSignaturesOfType(declaredType, ts.SignatureKind.Call);
            const hasExplicitNonVoidThis = declaredSignatures.some(signature =>
                /\bthis\s*:\s*(?!void\b)/.test(signature.getDeclaration?.()?.getText?.() ?? "")
            );
            if (ts.isTypeReferenceNode(parent.type) && declaredSignatures.length > 0) {
                functionContextType = hasExplicitNonVoidThis ? ContextType.NonVoid : ContextType.Void;
            }
        }

        if (isInsideDecoratorCallback(node)) {
            functionContextType = ContextType.NonVoid;
        }
    }

    // The callback passed to __TS__Generator receives only the generator
    // arguments for ordinary generator declarations and expressions. Methods
    // keep their receiver because the method call supplies it deliberately.
    if (node.asteriskToken && !ts.isMethodDeclaration(node)) {
        functionContextType = ContextType.Void;
    }

    if (!hasThisVoidParameter && (functionContextType !== ContextType.Void || staticMethodCompatibilityContext)) {
        if (ts.isArrowFunction(node)) {
            // dummy context for arrow functions with parameters
            if (node.parameters.length > 0) {
                functionContext = lua.createAnonymousIdentifier();
            }
        } else {
            // self context
            functionContext = createSelfIdentifier();
        }
    }

    let flags = lua.NodeFlags.None;
    if (!ts.isBlock(node.body)) flags |= lua.NodeFlags.Inline;
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
        flags |= lua.NodeFlags.Declaration;
    }

    const [paramNames, dotsLiteral, spreadIdentifier] = transformParameters(context, node.parameters, functionContext);
    const [transformedBody, functionScope] = transformFunctionBody(
        context,
        node.parameters,
        node.body,
        node,
        spreadIdentifier
    );
    if (staticMethodCompatibilityContext && paramNames.length > 1) {
        const compatibilityAssignment = lua.createAssignmentStatement(paramNames[1], paramNames[0]);
        transformedBody.unshift(
            lua.createIfStatement(
                lua.createBinaryExpression(paramNames[1], lua.createNilLiteral(), lua.SyntaxKind.EqualityOperator),
                lua.createBlock([compatibilityAssignment]),
                undefined,
                node
            )
        );
    }

    const functionExpression = lua.createFunctionExpression(
        lua.createBlock(transformedBody),
        paramNames,
        dotsLiteral,
        flags,
        node
    );

    return [
        node.asteriskToken
            ? transformLuaLibFunction(context, LuaLibFeature.Generator, undefined, functionExpression)
            : functionExpression,
        functionScope,
    ];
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

export function transformFunctionLikeDeclaration(
    node: ts.FunctionLikeDeclaration,
    context: TransformationContext
): lua.Expression {
    if (node.body === undefined) {
        // This code can be reached only from object methods, which is TypeScript error
        return lua.createNilLiteral();
    }

    const [functionExpression, functionScope] = transformFunctionToExpression(context, node);

    const isNamedFunctionExpression = ts.isFunctionExpression(node) && node.name;
    // Handle named function expressions which reference themselves
    if (isNamedFunctionExpression && functionScope.referencedSymbols) {
        const symbol = context.checker.getSymbolAtLocation(node.name);
        if (symbol) {
            // TODO: Not using symbol ids because of https://github.com/microsoft/TypeScript/issues/37131
            const isReferenced = [...functionScope.referencedSymbols].some(([, nodes]) =>
                nodes.some(n => context.checker.getSymbolAtLocation(n)?.valueDeclaration === symbol.valueDeclaration)
            );

            // Only handle if the name is actually referenced inside the function
            if (isReferenced) {
                const nameIdentifier = transformIdentifier(context, node.name);
                if (isFunctionTypeWithProperties(context, context.checker.getTypeAtLocation(node))) {
                    context.addPrecedingStatements([
                        lua.createVariableDeclarationStatement(nameIdentifier),
                        lua.createAssignmentStatement(nameIdentifier, createCallableTable(functionExpression)),
                    ]);
                } else {
                    context.addPrecedingStatements(
                        lua.createVariableDeclarationStatement(nameIdentifier, functionExpression)
                    );
                }
                return lua.cloneIdentifier(nameIdentifier);
            }
        }
    }

    return isNamedFunctionExpression && isFunctionTypeWithProperties(context, context.checker.getTypeAtLocation(node))
        ? createCallableTable(functionExpression)
        : functionExpression;
}

export const transformFunctionDeclaration: FunctionVisitor<ts.FunctionDeclaration> = (node, context) => {
    // Don't transform functions without body (overload declarations)
    if (node.body === undefined) {
        return undefined;
    }

    if (hasDefaultExportModifier(node)) {
        return lua.createAssignmentStatement(
            lua.createTableIndexExpression(createExportsIdentifier(), createDefaultExportStringLiteral(node)),
            transformFunctionLikeDeclaration(node, context)
        );
    }

    const [functionExpression, functionScope] = transformFunctionToExpression(context, node);

    // Name being undefined without default export is a TypeScript error
    const name = node.name ? transformIdentifier(context, node.name) : lua.createAnonymousIdentifier();

    // Remember symbols referenced in this function for hoisting later
    {
        const scope = peekScope(context);
        scope.functionDefinitions ??= new Map();

        const functionInfo = { referencedSymbols: functionScope.referencedSymbols ?? new Map() };
        const functionSymbolId = name.symbolId ?? context.nextSymbolId();
        name.symbolId = functionSymbolId;
        // Comments must not make a declaration appear to be referenced before
        // its source position. A word such as `a` in a header comment used to
        // force an unnecessary Lua hoist and broke closures over later locals.
        const sourceBeforeDeclaration = context.sourceFile
            .getFullText()
            .slice(0, node.pos)
            .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
            .replace(/(['"`])(?:\\.|(?!\1)[\s\S])*\1/g, "");
        const escapedName = node.name?.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const forceHoist = escapedName ? new RegExp(`\\b${escapedName}\\b`).test(sourceBeforeDeclaration) : false;
        scope.functionDefinitions.set(functionSymbolId, { ...functionInfo, forceHoist });
    }

    // Wrap functions with properties into a callable table
    const wrappedFunction =
        node.name && isFunctionTypeWithProperties(context, context.checker.getTypeAtLocation(node.name))
            ? createCallableTable(functionExpression)
            : functionExpression;

    return createLocalOrExportedOrGlobalDeclaration(context, name, wrappedFunction, node);
};

export const transformYieldExpression: FunctionVisitor<ts.YieldExpression> = (expression, context) => {
    const parameters = expression.expression ? [context.transformExpression(expression.expression)] : [];
    return expression.asteriskToken
        ? transformLuaLibFunction(context, LuaLibFeature.DelegatedYield, expression, ...parameters)
        : lua.createCallExpression(
              lua.createTableIndexExpression(lua.createIdentifier("coroutine"), lua.createStringLiteral("yield")),
              parameters,
              expression
          );
};
