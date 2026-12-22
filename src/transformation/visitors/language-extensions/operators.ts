import * as ts from "../../../typescript";
import * as lua from "../../../LuaAST";
import { TransformationContext } from "../../context";
import { assert } from "../../../utils";
import { LuaTarget } from "../../../CompilerOptions";
import { unsupportedForTarget } from "../../utils/diagnostics";
import { ExtensionKind, getBinaryCallExtensionArgs, getUnaryCallExtensionArg } from "../../utils/language-extensions";
import { LanguageExtensionCallTransformerMap } from "./call-extension";
import { transformOrderedExpressions } from "../expression-list";

const binaryOperatorMappings = new Map<ExtensionKind, lua.BinaryOperator>([
    [ExtensionKind.AdditionOperatorType, lua.SyntaxKind.AdditionOperator],
    [ExtensionKind.AdditionOperatorMethodType, lua.SyntaxKind.AdditionOperator],
    [ExtensionKind.SubtractionOperatorType, lua.SyntaxKind.SubtractionOperator],
    [ExtensionKind.SubtractionOperatorMethodType, lua.SyntaxKind.SubtractionOperator],
    [ExtensionKind.MultiplicationOperatorType, lua.SyntaxKind.MultiplicationOperator],
    [ExtensionKind.MultiplicationOperatorMethodType, lua.SyntaxKind.MultiplicationOperator],
    [ExtensionKind.DivisionOperatorType, lua.SyntaxKind.DivisionOperator],
    [ExtensionKind.DivisionOperatorMethodType, lua.SyntaxKind.DivisionOperator],
    [ExtensionKind.ModuloOperatorType, lua.SyntaxKind.ModuloOperator],
    [ExtensionKind.ModuloOperatorMethodType, lua.SyntaxKind.ModuloOperator],
    [ExtensionKind.PowerOperatorType, lua.SyntaxKind.PowerOperator],
    [ExtensionKind.PowerOperatorMethodType, lua.SyntaxKind.PowerOperator],
    [ExtensionKind.FloorDivisionOperatorType, lua.SyntaxKind.FloorDivisionOperator],
    [ExtensionKind.FloorDivisionOperatorMethodType, lua.SyntaxKind.FloorDivisionOperator],
    [ExtensionKind.BitwiseAndOperatorType, lua.SyntaxKind.BitwiseAndOperator],
    [ExtensionKind.BitwiseAndOperatorMethodType, lua.SyntaxKind.BitwiseAndOperator],
    [ExtensionKind.BitwiseOrOperatorType, lua.SyntaxKind.BitwiseOrOperator],
    [ExtensionKind.BitwiseOrOperatorMethodType, lua.SyntaxKind.BitwiseOrOperator],
    [ExtensionKind.BitwiseExclusiveOrOperatorType, lua.SyntaxKind.BitwiseExclusiveOrOperator],
    [ExtensionKind.BitwiseExclusiveOrOperatorMethodType, lua.SyntaxKind.BitwiseExclusiveOrOperator],
    [ExtensionKind.BitwiseLeftShiftOperatorType, lua.SyntaxKind.BitwiseLeftShiftOperator],
    [ExtensionKind.BitwiseLeftShiftOperatorMethodType, lua.SyntaxKind.BitwiseLeftShiftOperator],
    [ExtensionKind.BitwiseRightShiftOperatorType, lua.SyntaxKind.BitwiseRightShiftOperator],
    [ExtensionKind.BitwiseRightShiftOperatorMethodType, lua.SyntaxKind.BitwiseRightShiftOperator],
    [ExtensionKind.ConcatOperatorType, lua.SyntaxKind.ConcatOperator],
    [ExtensionKind.ConcatOperatorMethodType, lua.SyntaxKind.ConcatOperator],
    [ExtensionKind.LessThanOperatorType, lua.SyntaxKind.LessThanOperator],
    [ExtensionKind.LessThanOperatorMethodType, lua.SyntaxKind.LessThanOperator],
    [ExtensionKind.GreaterThanOperatorType, lua.SyntaxKind.GreaterThanOperator],
    [ExtensionKind.GreaterThanOperatorMethodType, lua.SyntaxKind.GreaterThanOperator],
]);

const unaryOperatorMappings = new Map<ExtensionKind, lua.UnaryOperator>([
    [ExtensionKind.NegationOperatorType, lua.SyntaxKind.NegationOperator],
    [ExtensionKind.NegationOperatorMethodType, lua.SyntaxKind.NegationOperator],
    [ExtensionKind.BitwiseNotOperatorType, lua.SyntaxKind.BitwiseNotOperator],
    [ExtensionKind.BitwiseNotOperatorMethodType, lua.SyntaxKind.BitwiseNotOperator],
    [ExtensionKind.LengthOperatorType, lua.SyntaxKind.LengthOperator],
    [ExtensionKind.LengthOperatorMethodType, lua.SyntaxKind.LengthOperator],
]);

const bitwiseOperatorMapExtensions = new Set<ExtensionKind>([
    ExtensionKind.BitwiseAndOperatorType,
    ExtensionKind.BitwiseAndOperatorMethodType,
    ExtensionKind.BitwiseOrOperatorType,
    ExtensionKind.BitwiseOrOperatorMethodType,
    ExtensionKind.BitwiseExclusiveOrOperatorType,
    ExtensionKind.BitwiseExclusiveOrOperatorMethodType,
    ExtensionKind.BitwiseLeftShiftOperatorType,
    ExtensionKind.BitwiseLeftShiftOperatorMethodType,
    ExtensionKind.BitwiseRightShiftOperatorType,
    ExtensionKind.BitwiseRightShiftOperatorMethodType,
    ExtensionKind.BitwiseNotOperatorType,
    ExtensionKind.BitwiseNotOperatorMethodType,
]);

const requiresLua53 = new Set([
    ...bitwiseOperatorMapExtensions,
    ExtensionKind.FloorDivisionOperatorType,
    ExtensionKind.FloorDivisionOperatorMethodType,
]);

const luaJitBitFunctions = new Map<ExtensionKind, string>([
    [ExtensionKind.BitwiseAndOperatorType, "band"],
    [ExtensionKind.BitwiseAndOperatorMethodType, "band"],
    [ExtensionKind.BitwiseOrOperatorType, "bor"],
    [ExtensionKind.BitwiseOrOperatorMethodType, "bor"],
    [ExtensionKind.BitwiseExclusiveOrOperatorType, "bxor"],
    [ExtensionKind.BitwiseExclusiveOrOperatorMethodType, "bxor"],
    [ExtensionKind.BitwiseLeftShiftOperatorType, "lshift"],
    [ExtensionKind.BitwiseLeftShiftOperatorMethodType, "lshift"],
    [ExtensionKind.BitwiseRightShiftOperatorType, "rshift"],
    [ExtensionKind.BitwiseRightShiftOperatorMethodType, "rshift"],
]);

const luaJitUnaryBitFunctions = new Map<ExtensionKind, string>([
    [ExtensionKind.BitwiseNotOperatorType, "bnot"],
    [ExtensionKind.BitwiseNotOperatorMethodType, "bnot"],
]);

function createLuaJitMetamethodCall(
    operand: lua.Expression,
    methodName: string,
    args: lua.Expression[],
    fallback: lua.Expression,
    node: ts.Node
): lua.Expression {
    const method = lua.createTableIndexExpression(operand, lua.createStringLiteral(methodName), node);
    const hasTableMetamethod = lua.createBinaryExpression(
        lua.createCallExpression(lua.createIdentifier("type"), [operand], node),
        lua.createStringLiteral("table", node),
        lua.SyntaxKind.EqualityOperator,
        node
    );
    const guardedMethod = lua.createBinaryExpression(hasTableMetamethod, method, lua.SyntaxKind.AndOperator, node);
    const metamethodCall = lua.createCallExpression(method, args, node);
    return lua.createBinaryExpression(
        lua.createBinaryExpression(guardedMethod, metamethodCall, lua.SyntaxKind.AndOperator, node),
        fallback,
        lua.SyntaxKind.OrOperator,
        node
    );
}

export const operatorExtensionTransformers: LanguageExtensionCallTransformerMap = {};
for (const kind of binaryOperatorMappings.keys()) {
    operatorExtensionTransformers[kind] = transformBinaryOperator;
}
for (const kind of unaryOperatorMappings.keys()) {
    operatorExtensionTransformers[kind] = transformUnaryOperator;
}

function transformBinaryOperator(context: TransformationContext, node: ts.CallExpression, kind: ExtensionKind) {
    const args = getBinaryCallExtensionArgs(context, node, kind);
    if (!args) return lua.createNilLiteral();

    const [left, right] = transformOrderedExpressions(context, args);

    if (context.luaTarget === LuaTarget.LuaJIT) {
        const bitFunction = luaJitBitFunctions.get(kind);
        if (bitFunction) {
            const bitCall = lua.createCallExpression(
                lua.createTableIndexExpression(lua.createIdentifier("bit"), lua.createStringLiteral(bitFunction)),
                [left, right],
                node
            );
            const metamethod =
                bitFunction === "lshift" ? "__shl" : bitFunction === "rshift" ? "__shr" : `__${bitFunction}`;
            return createLuaJitMetamethodCall(left, metamethod, [left, right], bitCall, node);
        }
        if (
            kind === ExtensionKind.FloorDivisionOperatorType ||
            kind === ExtensionKind.FloorDivisionOperatorMethodType
        ) {
            const floorCall = lua.createCallExpression(
                lua.createTableIndexExpression(lua.createIdentifier("math"), lua.createStringLiteral("floor")),
                [lua.createBinaryExpression(left, right, lua.SyntaxKind.DivisionOperator, node)],
                node
            );
            return createLuaJitMetamethodCall(left, "__idiv", [left, right], floorCall, node);
        }
    } else if (requiresLua53.has(kind)) {
        checkHasLua53(context, node, kind);
    }

    const luaOperator = binaryOperatorMappings.get(kind);
    assert(luaOperator);
    return lua.createBinaryExpression(left, right, luaOperator);
}

function transformUnaryOperator(context: TransformationContext, node: ts.CallExpression, kind: ExtensionKind) {
    const arg = getUnaryCallExtensionArg(context, node, kind);
    if (!arg) return lua.createNilLiteral();

    if (context.luaTarget === LuaTarget.LuaJIT) {
        const bitFunction = luaJitUnaryBitFunctions.get(kind);
        if (bitFunction) {
            const operand = context.transformExpression(arg);
            const bitCall = lua.createCallExpression(
                lua.createTableIndexExpression(lua.createIdentifier("bit"), lua.createStringLiteral(bitFunction)),
                [operand],
                node
            );
            return createLuaJitMetamethodCall(operand, `__${bitFunction}`, [operand], bitCall, node);
        }
    } else if (requiresLua53.has(kind)) {
        checkHasLua53(context, node, kind);
    }

    if (context.luaTarget === LuaTarget.LuaJIT && kind === ExtensionKind.LengthOperatorType) {
        const operand = context.transformExpression(arg);
        return createLuaJitMetamethodCall(
            operand,
            "__len",
            [operand],
            lua.createUnaryExpression(operand, lua.SyntaxKind.LengthOperator, node),
            node
        );
    }
    if (context.luaTarget === LuaTarget.LuaJIT && kind === ExtensionKind.LengthOperatorMethodType) {
        const operand = context.transformExpression(arg);
        return createLuaJitMetamethodCall(
            operand,
            "__len",
            [operand],
            lua.createUnaryExpression(operand, lua.SyntaxKind.LengthOperator, node),
            node
        );
    }

    const luaOperator = unaryOperatorMappings.get(kind);
    assert(luaOperator);
    return lua.createUnaryExpression(context.transformExpression(arg), luaOperator);
}

function checkHasLua53(context: TransformationContext, node: ts.CallExpression, kind: ExtensionKind) {
    if (kind === ExtensionKind.FloorDivisionOperatorType || kind === ExtensionKind.FloorDivisionOperatorMethodType) {
        context.diagnostics.push(unsupportedForTarget(node, "Floor division operator", LuaTarget.LuaJIT));
    } else {
        context.diagnostics.push(unsupportedForTarget(node, "Native bitwise operations", LuaTarget.LuaJIT));
    }
}
