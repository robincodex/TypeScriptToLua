import * as ts from "../../../src/typescript";
export function visitAndReplace<T extends ts.Node>(node: T, visitor: ts.Visitor): T {
    const visit: ts.Visitor = node => visitor(node) ?? ts.visitEachChild(node, visit);
    return ts.visitEachChild(node, visit);
}
