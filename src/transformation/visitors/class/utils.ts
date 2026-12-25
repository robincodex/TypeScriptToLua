import * as ts from "../../../typescript";
import { TransformationContext } from "../../context";

export function isPrivateNode(node: ts.ModifiersBase): boolean {
    return node.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword) === true;
}

export function isStaticNode(node: ts.ModifiersBase): boolean {
    return node.modifiers?.some(m => m.kind === ts.SyntaxKind.StaticKeyword) === true;
}

export function getExtendsClause(node: ts.ClassLikeDeclaration): ts.HeritageClause | undefined {
    return node.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword);
}

export function getExtendedNode(node: ts.ClassLikeDeclaration): ts.ExpressionWithTypeArguments | undefined {
    const extendsClause = getExtendsClause(node);
    if (!extendsClause) return;

    const base = extendsClause.types[0];
    return base && ts.isExpressionWithTypeArguments(base) ? base : undefined;
}

export function getExtendedType(context: TransformationContext, node: ts.ClassLikeDeclaration): ts.Type | undefined {
    const extendedNode = getExtendedNode(node);
    return extendedNode && context.checker.getTypeAtLocation(extendedNode);
}
