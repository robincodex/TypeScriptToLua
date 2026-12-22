import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { FunctionVisitor } from "../context";
import { transformLuaLibFunction, LuaLibFeature } from "../utils/lualib";
import { unsupportedProperty } from "../utils/diagnostics";
import { isArrayType, isNumberType } from "../utils/typescript";
import { addToNumericExpression } from "../utils/lua-ast";
import { transformOptionalDeleteExpression } from "./optional-chaining";

export const transformDeleteExpression: FunctionVisitor<ts.DeleteExpression> = (node, context) => {
    const expression = ts.skipOuterExpressions(node.expression, ts.OuterExpressionKinds.Parentheses);
    if (ts.isOptionalChain(expression)) {
        return transformOptionalDeleteExpression(context, node, expression);
    }

    let ownerExpression: lua.Expression | undefined;
    let propertyExpression: lua.Expression | undefined;

    if (ts.isPropertyAccessExpression(expression)) {
        if (ts.isPrivateIdentifier(expression.name)) throw new Error("PrivateIdentifier is not supported");
        ownerExpression = context.transformExpression(expression.expression);
        propertyExpression = lua.createStringLiteral(expression.name.text);
    } else if (ts.isElementAccessExpression(expression)) {
        ownerExpression = context.transformExpression(expression.expression);
        propertyExpression = context.transformExpression(expression.argumentExpression);

        const type = context.checker.getTypeAtLocation(expression.expression);
        const argumentType = context.checker.getTypeAtLocation(expression.argumentExpression);

        if (isArrayType(context, type) && isNumberType(context, argumentType)) {
            propertyExpression = addToNumericExpression(propertyExpression, 1);
        }
    }

    if (!ownerExpression || !propertyExpression) {
        context.diagnostics.push(unsupportedProperty(node, "delete", ts.SyntaxKind[node.kind]));
        return lua.createNilLiteral();
    }

    return transformLuaLibFunction(context, LuaLibFeature.Delete, node, ownerExpression, propertyExpression);
};
