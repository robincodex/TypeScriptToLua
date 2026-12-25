import * as ts from "../../typescript";
import * as lua from "../../LuaAST";
import { TransformationContext } from "../context";
import { createModuleLocalName } from "../visitors/namespace";
import { createExportsIdentifier } from "./lua-ast";
import { getSymbolInfo } from "./symbols";
import { findFirstNodeAbove } from "./typescript";

export function hasDefaultExportModifier(node: ts.Node): boolean {
    return (
        ts.canHaveModifiers(node) &&
        node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword) === true
    );
}

export function hasExportModifier(node: ts.Node): boolean {
    return (
        ts.canHaveModifiers(node) &&
        node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
    );
}

export function shouldBeExported(node: ts.Node): boolean {
    const variableStatement =
        ts.isVariableDeclaration(node) && node.parent?.parent && ts.isVariableStatement(node.parent.parent)
            ? node.parent.parent
            : undefined;
    if (hasExportModifier(node) || (variableStatement !== undefined && hasExportModifier(variableStatement))) {
        // Don't export if we're inside a namespace (module declaration)
        return ts.findAncestor(node, ts.isModuleDeclaration) === undefined;
    }
    return false;
}

export const createDefaultExportStringLiteral = (original?: ts.Node): lua.StringLiteral =>
    lua.createStringLiteral("default", original);

export function getExportedSymbolDeclaration(symbol: ts.Symbol): ts.Declaration | undefined {
    const declarations = symbol.getDeclarations();
    if (declarations) {
        return declarations.find(d => (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export) !== 0);
    }
}

export function getSymbolFromIdentifier(
    context: TransformationContext,
    identifier: lua.Identifier
): ts.Symbol | undefined {
    if (identifier.symbolId !== undefined) {
        const symbolInfo = getSymbolInfo(context, identifier.symbolId);
        if (symbolInfo !== undefined) {
            return symbolInfo.symbol;
        }
    }
}

export function getIdentifierExportScope(
    context: TransformationContext,
    identifier: lua.Identifier
): ts.SourceFile | ts.ModuleDeclaration | undefined {
    const symbol = getSymbolFromIdentifier(context, identifier);
    if (!symbol) {
        return undefined;
    }

    return getSymbolExportScope(context, symbol);
}

function isGlobalAugmentation(module: ts.ModuleDeclaration): boolean {
    return ts.isIdentifier(module.name) && module.name.text === "global";
}

export function getSymbolExportScope(
    context: TransformationContext,
    symbol: ts.Symbol
): ts.SourceFile | ts.ModuleDeclaration | undefined {
    // TS7 keeps `export` on the containing VariableStatement for exported
    // variables, while the symbol declaration itself is the VariableDeclaration.
    // A symbol present in its parent export table is therefore also an export.
    const exportedDeclaration =
        getExportedSymbolDeclaration(symbol) ??
        (symbol.parent?.exports?.get(symbol.escapedName) === symbol ? symbol.getDeclarations()?.[0] : undefined);
    if (!exportedDeclaration) {
        return undefined;
    }

    let scope = findFirstNodeAbove(
        exportedDeclaration,
        (n): n is ts.SourceFile | ts.ModuleDeclaration => ts.isSourceFile(n) || ts.isModuleDeclaration(n)
    );
    if (!scope && symbol.parent) {
        const parentSourceFile = symbol.parent.getDeclarations().find(d => ts.isSourceFile(d));
        if (parentSourceFile) {
            scope = context.program
                .getSourceFiles()
                .find(
                    file =>
                        file.fileName === parentSourceFile.fileName || file.fileName.endsWith(parentSourceFile.fileName)
                );
        }
    }
    // TypeScript 7 declaration handles resolve to detached nodes without a
    // parent chain. Recover the namespace from the symbol's parent declaration
    // and its source span when that happens.
    if (!scope && symbol.parent) {
        const parentDeclaration = symbol.parent.getDeclarations()?.find(ts.isModuleDeclaration);
        const sourceFileName = parentDeclaration?.getSourceFile?.().fileName;
        if (parentDeclaration && sourceFileName) {
            const sourceFile = context.program
                .getSourceFiles()
                .find(file => file.fileName === sourceFileName || file.fileName.endsWith(sourceFileName));
            if (sourceFile) {
                const findScope = (node: ts.Node): ts.ModuleDeclaration | undefined => {
                    if (
                        ts.isModuleDeclaration(node) &&
                        node.pos === parentDeclaration.pos &&
                        node.end === parentDeclaration.end
                    ) {
                        return node;
                    }
                    let found: ts.ModuleDeclaration | undefined;
                    node.forEachChild(child => {
                        found ??= findScope(child);
                    });
                    return found;
                };
                scope = findScope(sourceFile);
            }
        }
    }
    if (!scope) {
        return undefined;
    }

    if (ts.isModuleDeclaration(scope) && isGlobalAugmentation(scope)) {
        return undefined;
    }

    if (!isSymbolExportedFromScope(context, symbol, scope)) {
        return undefined;
    }

    return scope;
}

export function getExportedSymbolsFromScope(
    context: TransformationContext,
    scope: ts.SourceFile | ts.ModuleDeclaration
): ts.Symbol[] {
    const scopeSymbol = context.checker.getSymbolAtLocation(ts.isSourceFile(scope) ? scope : scope.name);
    if (scopeSymbol?.exports === undefined) {
        return [];
    }

    // ts.Iterator is not a ES6-compatible iterator, because TypeScript targets ES5
    const it: Iterable<ts.Symbol> = { [Symbol.iterator]: () => scopeSymbol.exports!.values() };
    return [...it];
}

export function getDependenciesOfSymbol(context: TransformationContext, originalSymbol: ts.Symbol): ts.Symbol[] {
    return getExportedSymbolsFromScope(context, context.sourceFile).filter(exportSymbol =>
        exportSymbol.declarations
            ?.filter(ts.isExportSpecifier)
            .map(context.checker.getExportSpecifierLocalTargetSymbol)
            .includes(originalSymbol)
    );
}

export function isSymbolExported(context: TransformationContext, symbol: ts.Symbol): boolean {
    return (
        getExportedSymbolDeclaration(symbol) !== undefined ||
        // Symbol may have been exported separately (e.g. 'const foo = "bar"; export { foo }')
        isSymbolExportedFromScope(context, symbol, context.sourceFile)
    );
}

export function isSymbolExportedFromScope(
    context: TransformationContext,
    symbol: ts.Symbol,
    scope: ts.SourceFile | ts.ModuleDeclaration
): boolean {
    return getExportedSymbolsFromScope(context, scope).includes(symbol);
}

export function addExportToIdentifier(
    context: TransformationContext,
    identifier: lua.Identifier
): lua.AssignmentLeftHandSideExpression {
    const exportScope = getIdentifierExportScope(context, identifier);
    return exportScope ? createExportedIdentifier(context, identifier, exportScope) : identifier;
}

export function createExportedIdentifier(
    context: TransformationContext,
    identifier: lua.Identifier,
    exportScope?: ts.SourceFile | ts.ModuleDeclaration
): lua.AssignmentLeftHandSideExpression {
    if (!identifier.exportable) {
        return identifier;
    }

    const exportTable =
        exportScope && ts.isModuleDeclaration(exportScope)
            ? createModuleLocalName(context, exportScope)
            : createExportsIdentifier();

    return lua.createTableIndexExpression(exportTable, lua.createStringLiteral(identifier.text));
}

export function createDefaultExportExpression(node: ts.Node): lua.AssignmentLeftHandSideExpression {
    return lua.createTableIndexExpression(createExportsIdentifier(), createDefaultExportStringLiteral(node), node);
}
