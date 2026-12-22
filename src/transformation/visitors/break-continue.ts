import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { FunctionVisitor, TransformationContext } from "../context";
import { findScope, findTryScopesBefore, LoopContinued, ScopeType } from "../utils/scope";

export const transformBreakStatement: FunctionVisitor<ts.BreakStatement> = (breakStatement, context) =>
    createBreak(context, breakStatement);

export const transformContinueStatement: FunctionVisitor<ts.ContinueStatement> = (statement, context) =>
    createContinue(context, statement);

/**
 * Creates a break out of the closest loop or switch. Inside a try or catch block (a Lua function),
 * this sets the `____hasBroken` flag and returns; the try statement breaks after it ran.
 * Pass `flagIsSet` when the flag is already true, to skip setting it again.
 */
export function createBreak(context: TransformationContext, node?: ts.Node, flagIsSet = false): lua.Statement[] {
    const tryScopes = findTryScopesBefore(context, ScopeType.Loop | ScopeType.Switch);
    if (tryScopes.length > 0) {
        for (const tryScope of tryScopes) {
            tryScope.tryHasBreak = true;
        }
        return leaveTryFunction("____hasBroken", node, flagIsSet);
    }
    return [lua.createBreakStatement(node)];
}

/**
 * Creates a continue of the closest loop. Inside a try or catch block (a Lua function),
 * this sets the `____hasContinued` flag and returns; the try statement continues after it ran.
 * Pass `flagIsSet` when the flag is already true, to skip setting it again.
 */
export function createContinue(context: TransformationContext, node?: ts.Node, flagIsSet = false): lua.Statement[] {
    const scope = findScope(context, ScopeType.Loop);

    const continuedWith = LoopContinued.WithRepeatBreak;

    if (scope) {
        scope.loopContinued = continuedWith;
    }

    const tryScopes = findTryScopesBefore(context, ScopeType.Loop);
    if (tryScopes.length > 0) {
        for (const tryScope of tryScopes) {
            tryScope.tryHasContinue = continuedWith;
        }
        return leaveTryFunction("____hasContinued", node, flagIsSet);
    }

    const label = `__continue${scope?.id ?? ""}`;

    return [
        lua.createAssignmentStatement(lua.createIdentifier(label), lua.createBooleanLiteral(true), node),
        lua.createBreakStatement(node),
    ];
}

function leaveTryFunction(flag: string, node: ts.Node | undefined, flagIsSet: boolean): lua.Statement[] {
    const statements: lua.Statement[] = [];
    if (!flagIsSet) {
        statements.push(
            lua.createAssignmentStatement(lua.createIdentifier(flag), lua.createBooleanLiteral(true), node)
        );
    }
    statements.push(lua.createReturnStatement([], node));
    return statements;
}
