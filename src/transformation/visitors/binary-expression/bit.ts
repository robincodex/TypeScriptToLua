import * as ts from "../../../typescript";
import * as lua from "../../../LuaAST";
import { TransformationContext } from "../../context";

export type BitOperator = ts.ShiftOperator | ts.BitwiseOperator;
export const isBitOperator = (operator: ts.BinaryOperator): operator is BitOperator =>
    operator in bitOperatorToLibOperation;

const bitOperatorToLibOperation: Record<BitOperator, string> = {
    [ts.SyntaxKind.AmpersandToken]: "band",
    [ts.SyntaxKind.BarToken]: "bor",
    [ts.SyntaxKind.CaretToken]: "bxor",
    [ts.SyntaxKind.LessThanLessThanToken]: "lshift",
    [ts.SyntaxKind.GreaterThanGreaterThanToken]: "arshift",
    [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken]: "rshift",
};

export function transformBinaryBitOperation(
    _context: TransformationContext,
    node: ts.Node,
    left: lua.Expression,
    right: lua.Expression,
    operator: BitOperator
): lua.Expression {
    return lua.createCallExpression(
        lua.createTableIndexExpression(
            lua.createIdentifier("bit"),
            lua.createStringLiteral(bitOperatorToLibOperation[operator])
        ),
        [left, right],
        node
    );
}

export function transformUnaryBitOperation(
    _context: TransformationContext,
    node: ts.Node,
    expression: lua.Expression,
    _operator: lua.UnaryBitwiseOperator
): lua.Expression {
    return lua.createCallExpression(
        lua.createTableIndexExpression(lua.createIdentifier("bit"), lua.createStringLiteral("bnot")),
        [expression],
        node
    );
}
