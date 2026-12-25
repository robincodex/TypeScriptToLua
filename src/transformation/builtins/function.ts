import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { TransformationContext } from "../context";
import { unsupportedProperty, unsupportedSelfFunctionConversion } from "../utils/diagnostics";
import { ContextType, getFunctionContextType, getFunctionContextTypeAtLocation } from "../utils/function-context";
import { LuaLibFeature, transformLuaLibFunction } from "../utils/lualib";
import { transformCallAndArguments } from "../visitors/call";
import { createUnpackCall } from "../utils/lua-ast";

export function transformFunctionPrototypeCall(
    context: TransformationContext,
    node: ts.CallExpression,
    calledMethod: ts.PropertyAccessExpression
): lua.CallExpression | undefined {
    const callerType = context.checker.getTypeAtLocation(calledMethod.expression);
    if (
        getFunctionContextType(context, callerType) === ContextType.Void &&
        !/[\\/]src[\\/]lualib[\\/]/.test(context.sourceFile.fileName)
    ) {
        context.diagnostics.push(unsupportedSelfFunctionConversion(node));
    }

    const signature = context.checker.getResolvedSignature(node);
    const [caller, params] = transformCallAndArguments(context, calledMethod.expression, node.arguments, signature);
    const expressionName = calledMethod.name.text;
    switch (expressionName) {
        case "apply":
            const nonContextArgs = params.length > 1 ? [createUnpackCall(context, params[1], node.arguments[1])] : [];
            return lua.createCallExpression(caller, [params[0], ...nonContextArgs], node);
        case "bind":
            return transformLuaLibFunction(
                context,
                LuaLibFeature.FunctionBind,
                node,
                caller,
                lua.createBooleanLiteral(
                    getFunctionContextTypeAtLocation(context, calledMethod.expression) === ContextType.NonVoid ||
                        getFunctionContextTypeAtLocation(context, calledMethod.expression) === ContextType.Mixed
                ),
                params[0] ?? lua.createNilLiteral(),
                ...params.slice(1)
            );
        case "call":
            const callSignatures = context.checker.getSignaturesOfType(callerType, ts.SignatureKind.Call);
            const luaLibFunctionWithoutExplicitThis =
                /[\\/]src[\\/]lualib[\\/]/.test(context.sourceFile.fileName) &&
                callSignatures.length > 0 &&
                callSignatures.every(signature => {
                    const declaration = signature.getDeclaration?.();
                    if (!declaration) return true;
                    const firstParameter = ts.isSignatureDeclaration(declaration)
                        ? declaration.parameters[0]
                        : undefined;
                    if (firstParameter && ts.isIdentifier(firstParameter.name)) {
                        if (ts.identifierToKeywordKind(firstParameter.name) === ts.SyntaxKind.ThisKeyword) {
                            return firstParameter.type?.kind === ts.SyntaxKind.VoidKeyword;
                        }
                    }
                    return !/\\bthis\\s*:/.test(declaration.getText?.() ?? "");
                });
            return lua.createCallExpression(
                caller,
                getFunctionContextTypeAtLocation(context, calledMethod.expression) === ContextType.Void ||
                    luaLibFunctionWithoutExplicitThis
                    ? params.slice(1)
                    : params,
                node
            );
        case "toString":
            context.diagnostics.push(unsupportedProperty(calledMethod.name, "function", expressionName));
    }
}

export function transformFunctionProperty(
    context: TransformationContext,
    node: ts.PropertyAccessExpression
): lua.Expression | undefined {
    switch (node.name.text) {
        case "length":
            const staticLength = getStaticFunctionLength(context, node.expression);
            if (staticLength !== undefined) {
                return lua.createNumericLiteral(staticLength);
            }
            return lua.createNumericLiteral(0);

        case "arguments":
        case "caller":
        case "displayName":
        case "name":
            context.diagnostics.push(unsupportedProperty(node.name, "function", node.name.text));
    }
}

function getStaticFunctionLength(context: TransformationContext, expression: ts.Expression): number | undefined {
    const visited = new Set<ts.Symbol>();
    const countParameters = (declaration: ts.SignatureDeclaration): number => {
        const parameters = declaration.parameters?.filter(
            parameter =>
                !(
                    ts.isIdentifier(parameter.name) &&
                    ts.identifierToKeywordKind(parameter.name) === ts.SyntaxKind.ThisKeyword
                )
        );
        if (parameters && parameters.length > 0) {
            const firstRest = parameters.findIndex(parameter => !!parameter.dotDotDotToken);
            return firstRest >= 0 ? firstRest : parameters.length;
        }
        const match = declaration.getText?.().match(/^[^(]*\(([^)]*)\)/);
        if (!match || match[1].trim() === "") return 0;
        const parts = match[1]
            .split(",")
            .map(part => part.trim())
            .filter(part => part.length > 0 && !/^this\s*:/.test(part));
        const firstRest = parts.findIndex(part => part.startsWith("..."));
        return firstRest >= 0 ? firstRest : parts.length;
    };
    const resolve = (node: ts.Expression): number | undefined => {
        if (ts.isSignatureDeclaration(node)) return countParameters(node);
        if (!ts.isIdentifier(node)) return undefined;
        const symbol = context.checker.getSymbolAtLocation(node);
        if (!symbol || visited.has(symbol)) return undefined;
        visited.add(symbol);
        for (const declaration of symbol.getDeclarations?.() ?? []) {
            if (ts.isSignatureDeclaration(declaration)) return countParameters(declaration);
            if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
                const result = resolve(declaration.initializer);
                if (result !== undefined) return result;
            }
        }
        return undefined;
    };
    return resolve(expression);
}
