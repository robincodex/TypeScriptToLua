import * as ts from "../../../typescript";
import { findFirstNodeAbove } from ".";
import { TransformationContext } from "../../context";

export type AssignmentPattern = ts.ObjectLiteralExpression | ts.ArrayLiteralExpression;

// TS7 aliases both destructuring forms to BinaryExpression without narrowing the left side.
export type DestructuringAssignment = ts.BinaryExpression & {
    readonly operatorToken: ts.EqualsToken;
    readonly left: AssignmentPattern;
};

export function isAssignmentPattern(node: ts.Node): node is AssignmentPattern {
    return ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node);
}

export function isDestructuringAssignment(node: ts.Node): node is DestructuringAssignment {
    return (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        isAssignmentPattern(node.left)
    );
}

export function isAmbientNode(node: ts.Declaration): boolean {
    let current: ts.Node | undefined = node;
    while (current) {
        if ((ts.getCombinedModifierFlags(current) & ts.ModifierFlags.Ambient) !== 0) return true;
        // `declare var` stores the modifier on the containing statement in
        // TypeScript 7, while the symbol declaration is the VariableDeclaration.
        if (ts.isSourceFile(current.parent)) break;
        current = current.parent;
    }

    // TypeScript 7 may expose symbol declarations as detached declaration
    // handles. Recover the containing statement from the owning source file.
    const detached = node as any;
    const sourceFile = detached._sourceFile as ts.SourceFile | undefined;
    if (sourceFile && typeof detached.pos === "number") {
        let found: ts.Node | undefined;
        const visit = (candidate: ts.Node): void => {
            if (found || candidate.pos > detached.pos || candidate.end < detached.end) return;
            if (candidate.pos <= detached.pos && candidate.end >= detached.end) {
                found = candidate;
                candidate.forEachChild(visit);
            }
        };
        sourceFile.forEachChild(visit);
        current = found;
        while (current) {
            if ((ts.getCombinedModifierFlags(current) & ts.ModifierFlags.Ambient) !== 0) return true;
            current = current.parent;
        }
    }
    return false;
}

export function isInDestructingAssignment(node: ts.Node): boolean {
    return (
        node.parent &&
        ((ts.isVariableDeclaration(node.parent) && ts.isArrayBindingPattern(node.parent.name)) ||
            (ts.isBinaryExpression(node.parent) && ts.isArrayLiteralExpression(node.parent.left)))
    );
}

export function isInAsyncFunction(node: ts.Node): boolean {
    for (let current: ts.Node | undefined = node; current; current = current.parent) {
        const usingCallbackAsync = (current as any).__tstlUsingCallbackAsync;
        if (usingCallbackAsync !== undefined) return usingCallbackAsync;
        if (current !== node && ts.isFunctionLike(current)) {
            return ts.canHaveModifiers(current)
                ? ts.getModifiers(current)?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false
                : false;
        }
    }
    // Check if node is in function declaration with `async`
    const declaration = findFirstNodeAbove(node, ts.isFunctionLike);
    if (!declaration) {
        return false;
    }

    if (ts.canHaveModifiers(declaration)) {
        return ts.getModifiers(declaration)?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false;
    } else {
        return false;
    }
}

export function isInGeneratorFunction(node: ts.Node): boolean {
    // Check if node is in function declaration with `async`
    const declaration = findFirstNodeAbove(node, ts.isFunctionDeclaration);
    if (!declaration) {
        return false;
    }

    return declaration.asteriskToken !== undefined;
}

/**
 * Quite hacky, avoid unless absolutely necessary!
 */
export function getSymbolOfNode(context: TransformationContext, node: ts.Node): ts.Symbol | undefined {
    return (node as any).symbol ?? context.checker.getSymbolAtLocation(node);
}

export function isFirstDeclaration(context: TransformationContext, node: ts.Declaration) {
    const namedNode = ts.getNameOfDeclaration(node);
    const symbol =
        getSymbolOfNode(context, node) ??
        (namedNode && ts.isIdentifier(namedNode) ? context.checker.getSymbolAtLocation(namedNode) : undefined);
    const valueDeclaration = symbol?.valueDeclaration;
    if (!valueDeclaration) return true;
    if (valueDeclaration === node) return true;
    return valueDeclaration.pos === node.pos && valueDeclaration.end === node.end;
}
