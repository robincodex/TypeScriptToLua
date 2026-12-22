import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { TransformationContext } from "../context";
import { LuaLibFeature, transformLuaLibFunction } from "../utils/lualib";
import { performHoisting, ScopeType } from "../utils/scope";
import { wrapInAsyncAwaiter } from "./async-await";

function isUsingDeclarationList(node: ts.Node): node is ts.VariableStatement {
    return ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Using) !== 0;
}

function createThisVoidParameter() {
    return ts.factory.createParameterDeclaration(
        undefined,
        undefined,
        ts.factory.createIdentifier("this"),
        undefined,
        ts.factory.createKeywordTypeNode(ts.SyntaxKind.VoidKeyword)
    );
}

function transformUsingCallback(
    context: TransformationContext,
    statement: ts.VariableStatement,
    followingStatements: readonly ts.Statement[],
    isAwaitUsing: boolean
): lua.Expression {
    const parameterDeclarations = statement.declarationList.declarations.map(declaration =>
        ts.factory.createParameterDeclaration(undefined, undefined, declaration.name)
    );
    parameterDeclarations.unshift(createThisVoidParameter());

    const callbackBody = ts.factory.createBlock(followingStatements as ts.Statement[]);
    const callbackModifiers = isAwaitUsing ? [ts.factory.createToken(ts.SyntaxKind.AsyncKeyword)] : undefined;
    const callbackNode = ts.factory.createFunctionExpression(
        callbackModifiers,
        undefined,
        undefined,
        undefined,
        parameterDeclarations,
        ts.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword),
        callbackBody
    );

    // The statements retain their source-file parents. Mark the callback body
    // so async return and await handling can stop at this synthetic boundary.
    for (const statement of followingStatements) {
        (statement as any).__tstlUsingCallbackAsync = isAwaitUsing;
    }

    const [parameters] = [
        parameterDeclarations
            .slice(1)
            .map(parameter =>
                ts.isIdentifier(parameter.name)
                    ? context.transformExpression(parameter.name)
                    : lua.createIdentifier(parameter.name.getText(), parameter.name)
            ),
    ];
    context.pushScope(ScopeType.Function, callbackNode);
    const nestedUsingStatements = transformUsingStatementList(context, followingStatements, true);
    let bodyStatements =
        nestedUsingStatements ?? performHoisting(context, context.transformStatements(followingStatements));
    context.popScope();
    const callbackStatements = isAwaitUsing
        ? [lua.createReturnStatement([wrapInAsyncAwaiter(context, bodyStatements)])]
        : bodyStatements;
    const callbackParameters = isAwaitUsing ? [lua.createIdentifier("____awaiter_resolve"), ...parameters] : parameters;
    return lua.createFunctionExpression(
        lua.createBlock(callbackStatements, callbackBody),
        callbackParameters,
        undefined,
        undefined,
        callbackNode
    );
}

/** Transform the first using declaration in a statement list and consume the statements that follow it. */
export function transformUsingStatementList(
    context: TransformationContext,
    statements: readonly ts.Statement[],
    returnResult: boolean
): lua.Statement[] | undefined {
    const index = statements.findIndex(isUsingDeclarationList);
    if (index < 0) return undefined;

    const statement = statements[index] as ts.VariableStatement;
    const prefixStatements = context.transformStatements(statements.slice(0, index));
    const isAwaitUsing = (statement.declarationList.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing;
    const feature = isAwaitUsing ? LuaLibFeature.UsingAsync : LuaLibFeature.Using;
    const callback = transformUsingCallback(context, statement, statements.slice(index + 1), isAwaitUsing);
    const initializers = statement.declarationList.declarations.map(declaration =>
        declaration.initializer
            ? context.transformExpression(declaration.initializer)
            : lua.createNilLiteral(declaration)
    );
    const call = transformLuaLibFunction(context, feature, statement, callback, ...initializers);
    const usingStatement = returnResult
        ? lua.createReturnStatement([call], statement)
        : lua.createExpressionStatement(call, statement);
    return [...prefixStatements, usingStatement];
}
