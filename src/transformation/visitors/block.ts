import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { FunctionVisitor, TransformationContext } from "../context";
import { performHoisting, Scope, ScopeType } from "../utils/scope";
import { transformUsingStatementList } from "./using";

export function transformBlockOrStatement(context: TransformationContext, statement: ts.Statement): lua.Statement[] {
    if (ts.isBlock(statement)) {
        return (
            transformUsingStatementList(context, statement.statements, false) ??
            context.transformStatements(statement.statements)
        );
    }
    return context.transformStatements(statement);
}

export function transformScopeBlock(
    context: TransformationContext,
    node: ts.Block,
    scopeType: ScopeType
): [lua.Block, Scope] {
    context.pushScope(scopeType, node);
    const usingStatements = transformUsingStatementList(context, node.statements, false);
    const statements = usingStatements ?? performHoisting(context, context.transformStatements(node.statements));
    const scope = context.popScope();
    return [lua.createBlock(statements, node), scope];
}

export const transformBlock: FunctionVisitor<ts.Block> = (node, context) => {
    context.pushScope(ScopeType.Block, node);
    const usingStatements = transformUsingStatementList(context, node.statements, false);
    const statements = usingStatements ?? performHoisting(context, context.transformStatements(node.statements));
    context.popScope();
    return lua.createDoStatement(statements, node);
};
