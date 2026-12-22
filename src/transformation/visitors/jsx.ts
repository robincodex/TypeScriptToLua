import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { FunctionVisitor, TransformationContext } from "../context";
import { LuaLibFeature } from "../../LuaLib";
import { transformLuaLibFunction } from "../utils/lualib";
import { unsupportedNodeKind } from "../utils/diagnostics";
import { createUnpackCall } from "../utils/lua-ast";

function createExpressionFromName(name: string, node: ts.Node): lua.Expression {
    const parts = name.split(".");
    let expression: lua.Expression = lua.createIdentifier(parts[0], node);
    for (const part of parts.slice(1)) {
        expression = lua.createTableIndexExpression(expression, lua.createStringLiteral(part, node), node);
    }
    return expression;
}

function getPragma(sourceFile: ts.SourceFile, name: string): string | undefined {
    const match = sourceFile.getFullText().match(new RegExp(`@${name}\\s+([^\\s*]+)`));
    return match?.[1];
}

function getFactory(context: TransformationContext, fragment: boolean, node: ts.Node): lua.Expression {
    const option = fragment ? context.options.jsxFragmentFactory : context.options.jsxFactory;
    const pragma = getPragma(context.sourceFile, fragment ? "jsxFrag" : "jsx");
    const defaultFactory = fragment ? "React.Fragment" : "React.createElement";
    return createExpressionFromName(pragma ?? option ?? defaultFactory, node);
}

function transformTagName(context: TransformationContext, tagName: ts.JsxTagNameExpression): lua.Expression {
    if (ts.isIdentifier(tagName)) {
        return /^[a-z]/.test(tagName.text) || tagName.text.includes("-")
            ? lua.createStringLiteral(tagName.text, tagName)
            : context.transformExpression(tagName);
    }
    if (ts.isJsxNamespacedName(tagName)) {
        return lua.createStringLiteral(`${tagName.namespace.text}:${tagName.name.text}`, tagName);
    }
    return context.transformExpression(tagName);
}

function normalizeJsxText(text: string): string {
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length === 1) return lines[0];

    const normalized = lines
        .map((line, index) => {
            const value = line.replace(/\t/g, " ");
            if (index === 0) return value.trimEnd();
            if (index === lines.length - 1) return value.trimStart();
            return value.trim();
        })
        .filter(line => line.length > 0);
    return normalized.join(" ");
}

function decodeJsxEntities(text: string): string {
    return text
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, value: string) =>
            String.fromCodePoint(value[0].toLowerCase() === "x" ? parseInt(value.substring(1), 16) : Number(value))
        );
}

function transformAttributes(
    context: TransformationContext,
    attributes: ts.JsxAttributes,
    node: ts.Node
): lua.Expression {
    const tables: lua.Expression[] = [];
    let fields: lua.TableFieldExpression[] = [];

    const flush = () => {
        if (fields.length > 0) {
            tables.push(lua.createTableExpression(fields, node));
            fields = [];
        }
    };

    for (const attribute of attributes.properties) {
        if (ts.isJsxSpreadAttribute(attribute)) {
            flush();
            tables.push(context.transformExpression(attribute.expression));
            continue;
        }

        const key = ts.isIdentifier(attribute.name)
            ? attribute.name.text
            : `${attribute.name.namespace.text}:${attribute.name.name.text}`;
        let value: lua.Expression;
        if (!attribute.initializer) {
            value = lua.createBooleanLiteral(true, attribute);
        } else if (ts.isStringLiteral(attribute.initializer)) {
            value = lua.createStringLiteral(decodeJsxEntities(attribute.initializer.text), attribute.initializer);
        } else if (ts.isJsxExpression(attribute.initializer)) {
            if (!attribute.initializer.expression) continue;
            value = context.transformExpression(attribute.initializer.expression);
        } else {
            value = lua.createNilLiteral(attribute);
        }
        fields.push(lua.createTableFieldExpression(value, lua.createStringLiteral(key, attribute.name), attribute));
    }
    flush();

    if (tables.length === 0) return lua.createNilLiteral(node);
    if (tables.length === 1 && lua.isTableExpression(tables[0])) return tables[0];
    return transformLuaLibFunction(
        context,
        LuaLibFeature.ObjectAssign,
        node,
        lua.createTableExpression([], node),
        ...tables
    );
}

function transformChildren(context: TransformationContext, children: readonly ts.JsxChild[]): lua.Expression[] {
    const result: lua.Expression[] = [];
    for (const child of children) {
        if (ts.isJsxText(child)) {
            const text = decodeJsxEntities(normalizeJsxText(child.text ?? child.getText()));
            if (text.length > 0) result.push(lua.createStringLiteral(text, child));
        } else if (ts.isJsxExpression(child)) {
            if (!child.expression) continue;
            result.push(
                child.dotDotDotToken
                    ? createUnpackCall(context, context.transformExpression(child.expression), child)
                    : context.transformExpression(child.expression)
            );
        } else {
            result.push(context.transformExpression(child));
        }
    }
    return result;
}

function findDetachedFactoryReceiver(
    context: TransformationContext,
    factoryName: string
): { receiver: lua.Expression; method: lua.Identifier } | undefined {
    let result: { receiver: lua.Expression; method: lua.Identifier } | undefined;
    const visit = (node: ts.Node) => {
        if (result || !node) return;
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === factoryName) {
            const initializer = node.initializer;
            if (initializer && ts.isPropertyAccessExpression(initializer)) {
                result = {
                    receiver: context.transformExpression(initializer.expression),
                    method: lua.createIdentifier(initializer.name.text, initializer.name),
                };
                return;
            }
        }
        (node as any).forEachChild(visit);
    };
    visit(context.sourceFile);
    return result;
}

function createElement(
    context: TransformationContext,
    tag: lua.Expression,
    props: lua.Expression,
    children: readonly lua.Expression[],
    node: ts.Node
): lua.Expression {
    const factory = getFactory(context, false, node);
    const params = [tag, props, ...children];
    if (lua.isTableIndexExpression(factory) && lua.isStringLiteral(factory.index)) {
        return lua.createMethodCallExpression(
            factory.table,
            lua.createIdentifier(factory.index.value, node),
            params,
            node
        );
    }
    if (lua.isIdentifier(factory)) {
        const detached = findDetachedFactoryReceiver(context, factory.text);
        if (detached) return lua.createMethodCallExpression(detached.receiver, detached.method, params, node);
    }
    return lua.createCallExpression(factory, params, node);
}

function unsupportedJsx(context: TransformationContext, node: ts.Node): lua.Expression {
    context.diagnostics.push(unsupportedNodeKind(node, node.kind));
    return lua.createNilLiteral(node);
}

export const transformJsxElement: FunctionVisitor<ts.JsxElement> = (node, context) => {
    if (context.options.jsx !== ts.JsxEmit.React) return unsupportedJsx(context, node);
    return createElement(
        context,
        transformTagName(context, node.openingElement.tagName),
        transformAttributes(context, node.openingElement.attributes, node),
        transformChildren(context, node.children),
        node
    );
};

export const transformJsxSelfClosingElement: FunctionVisitor<ts.JsxSelfClosingElement> = (node, context) => {
    if (context.options.jsx !== ts.JsxEmit.React) return unsupportedJsx(context, node);
    return createElement(
        context,
        transformTagName(context, node.tagName),
        transformAttributes(context, node.attributes, node),
        [],
        node
    );
};

export const transformJsxFragment: FunctionVisitor<ts.JsxFragment> = (node, context) => {
    if (context.options.jsx !== ts.JsxEmit.React) return unsupportedJsx(context, node);
    return createElement(
        context,
        getFactory(context, true, node),
        lua.createNilLiteral(node),
        transformChildren(context, node.children),
        node
    );
};
