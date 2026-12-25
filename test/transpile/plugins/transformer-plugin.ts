/**
 * This is a TS tranformer plugin that replaces any return statement to 'return true'.
 */
import * as ts from "../../../src/typescript";

const replaceNode = (node: ts.Node) => {
    if (ts.isReturnStatement(node)) {
        return ts.factory.createReturnStatement(ts.factory.createTrue());
    }
};
const createTransformer = (): ts.TransformerFactory => () => {
    const visit = (node: ts.Node): ts.Node => replaceNode(node) ?? ts.visitEachChild(node, visit);
    return file => ts.visitNode(file, visit, ts.isSourceFile);
};
exports.default = createTransformer;
