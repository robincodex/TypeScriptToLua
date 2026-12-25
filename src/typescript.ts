/* TypeScript 7 compatibility facade. The public compiler API is now exposed
 * through the synchronous API and AST modules instead of the legacy root
 * namespace. Keeping the small facade here lets the transpiler use one
 * compiler session while its own AST visitors migrate incrementally. */
import * as fs from "fs";
import * as path from "path";
import * as ts7 from "typescript/sync";
import type { CompilerOptions } from "./CompilerOptions";
import { TypeFlags } from "typescript/sync";
import * as ast from "typescript/ast";
import * as factoryModule from "typescript/ast/factory";
import * as guards from "typescript/ast/is";
import * as astUtils from "typescript/ast/utils";
import { SyntaxKind, ScriptTarget as AstScriptTarget } from "typescript/ast";

export * from "typescript/sync";
export * from "typescript/ast";
export * from "typescript/ast/factory";
export * from "typescript/ast/is";
export * from "typescript/ast/utils";
export { SyntaxKind, AstScriptTarget as ScriptTarget };
export type { CompilerOptions };

// TypeScript 7 exposes compiler option enum types through declarations while
// keeping the runtime values internal. Plugin loading still needs the stable
// numeric module values when transpiling a TypeScript plugin to CommonJS.
export const ModuleKind = {
    None: 0,
    CommonJS: 1,
    AMD: 2,
    UMD: 3,
    System: 4,
    ES2015: 5,
    ES2020: 6,
    ES2022: 7,
    ESNext: 99,
    Node16: 100,
    NodeNext: 199,
    Preserve: 1000,
} as const;

const api = new ts7.API();

// Accept the shorter visitor calls as well as TS7's full factory signatures.
type ConstructorArgs = [
    modifiers: readonly ast.ModifierLike[] | undefined,
    parameters: readonly ast.ParameterDeclaration[],
    body: ast.FunctionBody | undefined
];

function isShortConstructor(
    args: ConstructorArgs | Parameters<typeof factoryModule.createConstructorDeclaration>
): args is ConstructorArgs {
    return args.length === 3 && !Array.isArray(args[2]);
}

export const factory = {
    ...factoryModule,
    createConstructorDeclaration: (
        ...args: ConstructorArgs | Parameters<typeof factoryModule.createConstructorDeclaration>
    ) =>
        isShortConstructor(args)
            ? factoryModule.createConstructorDeclaration(args[0], undefined, args[1], undefined, args[2])
            : factoryModule.createConstructorDeclaration(...args),
    createPropertyAssignment: (
        ...args: [ast.PropertyName | string, ast.Expression] | Parameters<typeof factoryModule.createPropertyAssignment>
    ) =>
        args.length === 2
            ? factoryModule.createPropertyAssignment(
                  undefined,
                  typeof args[0] === "string" ? factoryModule.createIdentifier(args[0]) : args[0],
                  undefined,
                  undefined,
                  args[1]
              )
            : factoryModule.createPropertyAssignment(...args),
    createCallExpression: (
        ...args:
            | [ast.Expression, readonly ast.TypeNode[] | undefined, readonly ast.Expression[]]
            | Parameters<typeof factoryModule.createCallExpression>
    ) =>
        args.length === 3
            ? factoryModule.createCallExpression(args[0], undefined, args[1], args[2], ast.NodeFlags.None)
            : factoryModule.createCallExpression(...args),
    createPropertyAccessExpression: (
        ...args: [ast.Expression, ast.MemberName] | Parameters<typeof factoryModule.createPropertyAccessExpression>
    ) =>
        args.length === 2
            ? factoryModule.createPropertyAccessExpression(args[0], undefined, args[1], ast.NodeFlags.None)
            : factoryModule.createPropertyAccessExpression(...args),
    createElementAccessExpression: (
        ...args: [ast.Expression, ast.Expression] | Parameters<typeof factoryModule.createElementAccessExpression>
    ) =>
        args.length === 2
            ? factoryModule.createElementAccessExpression(args[0], undefined, args[1], ast.NodeFlags.None)
            : factoryModule.createElementAccessExpression(...args),
    updateCallExpression: (
        ...args:
            | [ast.CallExpression, ast.Expression, readonly ast.TypeNode[] | undefined, readonly ast.Expression[]]
            | Parameters<typeof factoryModule.updateCallExpression>
    ) =>
        args.length === 4
            ? factoryModule.updateCallExpression(args[0], args[1], undefined, args[2], args[3])
            : factoryModule.updateCallExpression(...args),
    updatePropertyAccessExpression: (
        ...args:
            | [ast.PropertyAccessExpression, ast.Expression, ast.MemberName]
            | Parameters<typeof factoryModule.updatePropertyAccessExpression>
    ) =>
        args.length === 3
            ? factoryModule.updatePropertyAccessExpression(args[0], args[1], undefined, args[2])
            : factoryModule.updatePropertyAccessExpression(...args),
    updateElementAccessExpression: (
        ...args:
            | [ast.ElementAccessExpression, ast.Expression, ast.Expression]
            | Parameters<typeof factoryModule.updateElementAccessExpression>
    ) =>
        args.length === 3
            ? factoryModule.updateElementAccessExpression(args[0], args[1], undefined, args[2])
            : factoryModule.updateElementAccessExpression(...args),
    updateSourceFile: (source: ast.SourceFile, statements: readonly ast.Statement[], end = source.endOfFileToken) =>
        factoryModule.updateSourceFile(source, statements, end),
    createNumericLiteral: (value: string | number, flags = ast.TokenFlags.None) =>
        factoryModule.createNumericLiteral(String(value), flags),
    createStringLiteral: (text: string, flags = ast.TokenFlags.None) => factoryModule.createStringLiteral(text, flags),
    createNull: () => factoryModule.createKeywordExpression(SyntaxKind.NullKeyword),
    createTrue: () => factoryModule.createKeywordExpression(SyntaxKind.TrueKeyword),
    createFalse: () => factoryModule.createKeywordExpression(SyntaxKind.FalseKeyword),
    createThis: () => factoryModule.createKeywordExpression(SyntaxKind.ThisKeyword),
    createSuper: () => factoryModule.createKeywordExpression(SyntaxKind.SuperKeyword),
};

export const sys = {
    useCaseSensitiveFileNames: true,
    newLine: "\n",
    args: process.argv.slice(2),
    write: (s: string) => process.stdout.write(s),
    writeOutputIsTTY: () => !!process.stdout.isTTY,
    readFile: (fileName: string) => {
        try {
            return fs.readFileSync(fileName, "utf8");
        } catch {
            return undefined;
        }
    },
    writeFile: (fileName: string, data: string) => {
        fs.mkdirSync(path.dirname(fileName), { recursive: true });
        fs.writeFileSync(fileName, data);
    },
    fileExists: (fileName: string) => fs.existsSync(fileName),
    directoryExists: (directoryName: string) =>
        fs.existsSync(directoryName) && fs.statSync(directoryName).isDirectory(),
    getCurrentDirectory: () => process.cwd(),
    getDirectories: (directoryName: string) =>
        fs.readdirSync(directoryName).filter(name => fs.statSync(path.join(directoryName, name)).isDirectory()),
    resolvePath: path.resolve,
    createDirectory: (directoryName: string) => fs.mkdirSync(directoryName, { recursive: true }),
    exit: (exitCode: number) => {
        process.exitCode = exitCode;
    },
};
export const ExitStatus = {
    Success: 0,
    DiagnosticsPresent_OutputsSkipped: 1,
    DiagnosticsPresent_OutputsGenerated: 2,
    InvalidCommandLine: 4,
} as const;

export function createSourceFile(
    fileName: string,
    sourceText: string,
    options?: Parameters<typeof api.createSourceFile>[2]
): ast.SourceFile {
    return api.createSourceFile(fileName, sourceText, options).sourceFile;
}

function getNativeCompilerOptions(options: CompilerOptions): ts7.RawCompilerOptions {
    return {
        ...options,
        plugins: options.plugins?.filter((plugin): plugin is ts7.PluginImport => !("transform" in plugin)),
    };
}

interface ProgramRequest {
    rootNames: readonly string[];
    options: CompilerOptions;
    host?: CompilerHost;
    projectReferences?: readonly ts7.ProjectReference[];
    configFileParsingDiagnostics?: readonly Diagnostic[];
}

export function createProgram(
    rootNames: readonly string[] | ProgramRequest,
    options: CompilerOptions = {},
    host?: CompilerHost
): Program {
    if ("rootNames" in rootNames) {
        const request = rootNames;
        return createProgram(request.rootNames, request.options, {
            ...request.host,
            projectReferences: request.projectReferences ?? request.host?.projectReferences,
        });
    }
    const normalizedOptions = getNativeCompilerOptions(options);
    if (options.configFilePath) {
        const configDirectory = path.dirname(path.resolve(options.configFilePath));
        for (const name of ["outDir", "rootDir", "baseUrl"] as const) {
            if (typeof options[name] === "string" && !path.isAbsolute(options[name])) {
                normalizedOptions[name] = path.resolve(configDirectory, options[name]);
            }
        }
    }
    const program = api.createProgram(rootNames, normalizedOptions, host);
    // The TypeScript 7 program keeps only native compiler options. Preserve
    // TypeScriptToLua's custom options for the transpiler and plugin pipeline.
    const customOptionNames = [
        "buildMode",
        "extension",
        "luaBundle",
        "luaBundleEntry",
        "luaTarget",
        "luaLibImport",
        "luaPlugins",
        "noImplicitGlobalVariables",
        "noImplicitSelf",
        "noHeader",
        "noResolvePaths",
        "sourceMapTraceback",
        "tstlVerbose",
        "lua51AllowTryCatchInAsyncAwait",
        "measurePerformance",
        "configFilePath",
        // TypeScript 7 does not retain plugin transformer descriptors in the
        // native compiler options object. They are consumed by the TSTL
        // pipeline after program creation, so keep them on the compatibility
        // facade as well.
        "plugins",
    ];
    const compilerOptions: CompilerOptions = { ...program.getCompilerOptions() };
    for (const name of customOptionNames) {
        if (options[name] !== undefined) compilerOptions[name] = options[name];
    }
    // The synchronous Program exposes its checker through the owning project at runtime.
    const checker = (program as unknown as { project: ts7.Project }).project.checker;
    const seen = new WeakMap<object, any>();
    const adapt = (value: any): any => {
        if (!value || typeof value !== "object") return value;
        if (Array.isArray(value)) return value.map(adapt);
        if (value instanceof Map) {
            return new Map(Array.from(value.entries(), ([key, item]) => [key, adapt(item)]));
        }
        // TypeScript 7 returns lightweight NodeHandle objects from symbol
        // declarations. Resolve them before exposing the legacy Node shape.
        if (typeof value.resolve === "function") {
            const ownerFile =
                value.fileOwner?.record?.file ??
                (value.fileOwner && typeof value.fetchOwnerFile === "function"
                    ? value.fetchOwnerFile(value.fileOwner)
                    : undefined);
            const resolved =
                ownerFile && typeof value.resolveInFile === "function"
                    ? value.resolveInFile(ownerFile)
                    : value.resolve();
            if (resolved && resolved !== value) return adapt(resolved);
        }
        const existing = seen.get(value);
        if (existing) return existing;

        const proxy = new Proxy(value, {
            get(target, property) {
                const name = String(property);
                const call = (method: string, ...args: any[]) => {
                    const fn = target[method];
                    return typeof fn === "function" ? adapt(fn.apply(target, args)) : undefined;
                };
                try {
                    switch (name) {
                        case "types":
                            return call("getTypes") ?? [];
                        case "baseTypes":
                            return call("getBaseTypes");
                        case "typeParameters":
                            return call("getTypeParameters") ?? [];
                        case "typeArguments":
                            return call("getAliasTypeArguments") ?? call("getTypeArguments") ?? [];
                        case "symbol":
                            return call("getSymbol");
                        case "properties":
                            return call("getProperties") ?? [];
                        case "callSignatures":
                            return call("getCallSignatures") ?? [];
                        case "constructSignatures":
                            return call("getConstructSignatures") ?? [];
                        case "parameters":
                            return call("getParameters") ?? [];
                        case "returnType":
                            return call("getReturnType");
                        case "members": {
                            const members = call("getMembers");
                            return members instanceof Map ? members : members ? new Map(members) : undefined;
                        }
                        case "exports": {
                            const exports = call("getExports");
                            return exports instanceof Map ? exports : exports ? new Map(exports) : undefined;
                        }
                        case "parent":
                            return call("getParent");
                        case "valueDeclaration":
                            return adapt(target.valueDeclaration);
                        case "isUnion":
                            return () => !!target.isUnionType?.();
                        case "isIntersection":
                            return () => !!target.isIntersectionType?.();
                        case "isUnionOrIntersection":
                            return () => !!(target.isUnionType?.() || target.isIntersectionType?.());
                        case "isTypeParameter":
                            return () => !!target.isTypeParameter?.();
                        case "isLiteral":
                            return () => !!target.isLiteralType?.();
                        case "isStringLiteral":
                            return () => !!target.isStringLiteralType?.();
                        case "isNumberLiteral":
                            return () => !!target.isNumberLiteralType?.();
                        case "isBooleanLiteral":
                            return () => !!target.isBooleanLiteralType?.();
                        case "getDeclarations":
                            return () => adapt(target.declarations ?? []);
                        case "getDeclaration":
                            return () => {
                                const declaration = adapt(
                                    target.declaration ??
                                        (typeof target.getDeclaration === "function"
                                            ? target.getDeclaration()
                                            : undefined)
                                );
                                const thisParameter = target.thisParameter ?? target.getThisParameter?.();
                                if (
                                    declaration &&
                                    thisParameter &&
                                    (!declaration.parameters || declaration.parameters.length === 0)
                                ) {
                                    const thisSymbol = adapt(thisParameter);
                                    const thisDeclaration = thisSymbol?.getDeclarations?.()?.[0];
                                    if (thisDeclaration) {
                                        return new Proxy(declaration, {
                                            get(declarationTarget, declarationProperty, declarationReceiver) {
                                                if (declarationProperty === "parameters") {
                                                    return [thisDeclaration, ...(declarationTarget.parameters ?? [])];
                                                }
                                                return Reflect.get(
                                                    declarationTarget,
                                                    declarationProperty,
                                                    declarationReceiver
                                                );
                                            },
                                        });
                                    }
                                }
                                return declaration;
                            };
                        case "getName":
                            return () => target.name;
                        case "getFlags":
                            return () => target.flags;
                        case "getValueDeclaration":
                            return () => adapt(target.valueDeclaration);
                        case "getSymbol":
                            return () => adapt(target.symbol ?? target.getSymbol?.());
                        case "getAliasSymbol":
                            return () => adapt(target.aliasSymbol ?? target.getAliasSymbol?.());
                        case "getSourceFile":
                            return (...args: any[]) => {
                                if (typeof target.getSourceFile === "function")
                                    return adapt(target.getSourceFile(...args));
                                if (typeof target.resolve === "function")
                                    return adapt(target.resolve(...args)?.getSourceFile?.());
                                return adapt(target.sourceFile);
                            };
                        case "getStart":
                            return (...args: any[]) => target.getStart?.(...args);
                        case "getFullStart":
                            return () => target.fullStart ?? target.pos;
                        case "getEnd":
                            return () => target.end;
                        case "getWidth":
                            return () => target.width;
                        case "getText":
                            return (...args: any[]) => target.text ?? target.getText?.(...args);
                        case "getJsDocTags":
                            return (...args: any[]) => adapt(target.getJsDocTags?.(checker, ...args) ?? []);
                        case "getDocumentationComment":
                            return (...args: any[]) => adapt(target.getDocumentationComment?.(checker, ...args) ?? "");
                    }
                    const result = Reflect.get(target, property, target);
                    if (typeof result === "function") {
                        return (...args: any[]) => adapt(result.apply(target, args));
                    }
                    return adapt(result);
                } catch {
                    return undefined;
                }
            },
        });
        seen.set(value, proxy);
        return proxy;
    };
    const checkerProxy = new Proxy(checker, {
        get(target, property, receiver) {
            if (property === "getElementTypeOfArrayType") {
                return (type: any) => {
                    const args = typeof target.getTypeArguments === "function" ? target.getTypeArguments(type) : [];
                    return adapt(args?.[0]);
                };
            }
            const value = Reflect.get(target, property, receiver);
            if (typeof value !== "function") return value;
            return (...args: any[]) => {
                try {
                    return adapt(value.apply(target, args));
                } catch (error) {
                    // Some TS7 checker endpoints reject synthesized nodes. The
                    // Lua transform treats unresolved symbols/types as unknown.
                    const name = String(property);
                    if (name.includes("Symbol")) return undefined;
                    if (name.includes("Signature")) return undefined;
                    if (name.includes("Type"))
                        return adapt({
                            flags: TypeFlags.Any,
                            isLiteral: () => false,
                            isUnion: () => false,
                            isIntersection: () => false,
                            isTypeParameter: () => false,
                            getCallSignatures: () => [],
                            getConstructSignatures: () => [],
                            getProperties: () => [],
                            getBaseTypes: () => undefined,
                        });
                    return undefined;
                }
            };
        },
    });
    return Object.assign(program, {
        getCompilerOptions: () => compilerOptions,
        // Proxies resolve handles and adapt nested checker results on access.
        getTypeChecker: () => checkerProxy as unknown as TypeChecker,
        getSourceFiles: () =>
            program
                .getSourceFileNames()
                .map(name => program.getSourceFile(name))
                .filter(file => file !== undefined),
        getCommonSourceDirectory: () => {
            const names = program.getRootFileNames();
            return names.length ? path.dirname(names[0]) + path.sep : process.cwd() + path.sep;
        },
        getOptionsDiagnostics: () => program.getProgramDiagnostics(),
    });
}

export function getPreEmitDiagnostics(program: Program): Diagnostic[] {
    return [
        ...(program.getOptionsDiagnostics?.() ?? []),
        ...(program.getGlobalDiagnostics?.() ?? []),
        ...(program.getSyntacticDiagnostics?.() ?? []),
        ...(program.getSemanticDiagnostics?.() ?? []),
    ];
}
export const getConfigFileParsingDiagnostics = (parsed: ParsedCommandLine) => parsed.errors;

export function sortAndDeduplicateDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    const seen = new Set<string>();
    return diagnostics.filter(diagnostic => {
        const key = `${diagnostic.file?.fileName ?? ""}:${diagnostic.start ?? ""}:${diagnostic.code}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function adaptCommandLine(parsed: ts7.ParsedCommandLine): ParsedCommandLine {
    const raw = parsed.raw && typeof parsed.raw === "object" ? (parsed.raw as RawConfig) : undefined;
    return { ...parsed, raw };
}

export function parseJsonSourceFileConfigFileContent(
    config: TsConfigSourceFile,
    _system: System,
    configRootDir: string,
    optionsToExtend?: CompilerOptions,
    configFileName?: string
): ParsedCommandLine {
    const sourceConfigFileName = configFileName ?? config.fileName;
    const parseOptions = sourceConfigFileName
        ? { configFileName: path.resolve(sourceConfigFileName) }
        : { configDirectory: configRootDir };
    const parsed = adaptCommandLine(api.parseJsonConfigFileContent(config.config, parseOptions));
    parsed.options = { ...parsed.options, ...optionsToExtend, configFilePath: configFileName };
    return parsed;
}

export function readJsonConfigFile(
    fileName: string,
    readFile: (fileName: string) => string | undefined = sys.readFile
): TsConfigSourceFile {
    const text = readFile(fileName);
    return text === undefined ? { config: {}, fileName } : { ...api.readConfigFile(fileName), fileName };
}

export function parseJsonConfigFileContent(
    config: unknown,
    system: System,
    configRootDir: string,
    extendedOptions?: CompilerOptions,
    configFileName?: string
): ParsedCommandLine {
    return parseJsonSourceFileConfigFileContent(
        { config, fileName: configFileName ?? "" },
        system,
        configRootDir || process.cwd(),
        extendedOptions,
        configFileName
    );
}

export function parseConfigFileTextToJson(fileName: string, jsonText: string) {
    return api.parseConfigFileTextToJson(fileName, jsonText);
}

export function parseCommandLine(commandLine: readonly string[]): ParsedCommandLine {
    return adaptCommandLine(api.parseCommandLine(commandLine));
}

type TranspileOptions = Omit<ts7.TranspileOptions, "compilerOptions"> & { compilerOptions?: CompilerOptions };
export function transpileModule(input: string, options: TranspileOptions & CompilerOptions = {}) {
    return api.transpileModule(input, {
        compilerOptions: getNativeCompilerOptions(options.compilerOptions ?? options),
        fileName: options.fileName,
        reportDiagnostics: options.reportDiagnostics,
    });
}

export const pathIsAbsolute = (fileName: string) => path.isAbsolute(fileName);
export const pathIsRelative = (fileName: string) => !path.isAbsolute(fileName);
export const getParseTreeNode = <T extends ast.Node>(node: T) => node;
export const getModifiers = (node: ast.Node) => (guards.canHaveModifiers(node) ? node.modifiers : undefined);
export const getDecorators = (node: ast.Node) => getModifiers(node)?.filter(guards.isDecorator);
export const canHaveDecorators = (node: ast.Node) => (getDecorators(node)?.length ?? 0) > 0;
export const getCombinedModifierFlags = (node: any) => {
    if (!node) return 0;
    if (typeof node.modifierFlags === "number") return node.modifierFlags;
    let flags = 0;
    for (const modifier of node.modifiers ?? []) {
        switch (modifier.kind) {
            case SyntaxKind.PublicKeyword:
                flags |= ts7.ModifierFlags.Public;
                break;
            case SyntaxKind.PrivateKeyword:
                flags |= ts7.ModifierFlags.Private;
                break;
            case SyntaxKind.ProtectedKeyword:
                flags |= ts7.ModifierFlags.Protected;
                break;
            case SyntaxKind.ReadonlyKeyword:
                flags |= ts7.ModifierFlags.Readonly;
                break;
            case SyntaxKind.OverrideKeyword:
                flags |= ts7.ModifierFlags.Override;
                break;
            case SyntaxKind.ExportKeyword:
                flags |= ts7.ModifierFlags.Export;
                break;
            case SyntaxKind.AbstractKeyword:
                flags |= ts7.ModifierFlags.Abstract;
                break;
            case SyntaxKind.DeclareKeyword:
                flags |= ts7.ModifierFlags.Ambient;
                break;
            case SyntaxKind.StaticKeyword:
                flags |= ts7.ModifierFlags.Static;
                break;
            case SyntaxKind.AsyncKeyword:
                flags |= ts7.ModifierFlags.Async;
                break;
            case SyntaxKind.DefaultKeyword:
                flags |= ts7.ModifierFlags.Default;
                break;
            case SyntaxKind.ConstKeyword:
                flags |= ts7.ModifierFlags.Const;
                break;
            case SyntaxKind.InKeyword:
                flags |= ts7.ModifierFlags.In;
                break;
            case SyntaxKind.OutKeyword:
                flags |= ts7.ModifierFlags.Out;
                break;
        }
    }
    return flags;
};
export const OuterExpressionKinds = { Assertions: 1, PartiallyEmittedExpressions: 2, Parentheses: 4, All: 7 } as const;
export const skipOuterExpressions = (node: any, kinds: number = OuterExpressionKinds.All) => {
    let current = node;
    while (current) {
        const kind = current.kind;
        const isAssertion =
            kind === SyntaxKind.AsExpression ||
            kind === SyntaxKind.TypeAssertionExpression ||
            kind === SyntaxKind.SatisfiesExpression ||
            kind === SyntaxKind.NonNullExpression;
        const isParenthesized = kind === SyntaxKind.ParenthesizedExpression;
        if (
            (isAssertion && (kinds & OuterExpressionKinds.Assertions) !== 0) ||
            (isParenthesized && (kinds & OuterExpressionKinds.Parentheses) !== 0)
        ) {
            current = current.expression;
            continue;
        }
        break;
    }
    return current;
};
export const isOuterExpression = (_node: any) => false;
export const setParent = (node: any) => node;
const originalNodes = new WeakMap<object, any>();
export const setOriginalNode = (node: any, original: any) => {
    if (node && original) originalNodes.set(node, original);
    return node;
};
export const getOriginalNode = (node: any) => {
    let current = node;
    const seen = new Set<any>();
    while (current && !seen.has(current) && originalNodes.has(current)) {
        seen.add(current);
        current = originalNodes.get(current);
    }
    return current;
};
export const addSyntheticLeadingComment = () => undefined;
export const getAllJSDocTags = (node: any) => node.jsDoc?.flatMap((doc: any) => doc.tags ?? []) ?? [];
export const isBundle = () => false;
// Parents can be absent on detached or synthetic nodes. Keep TS7's type
// predicates when checking a potentially missing parent.
function optionalGuard<T extends ast.Node>(guard: (node: ast.Node) => node is T) {
    return (node: ast.Node | undefined): node is T => node != null && guard(node);
}

export const isClassLike = optionalGuard(guards.isClassLikeDeclaration);
export const isMethodSignature = optionalGuard(guards.isMethodSignatureDeclaration);
export const isPropertySignature = optionalGuard(guards.isPropertySignatureDeclaration);
export const isPropertyDeclaration = optionalGuard(guards.isPropertyDeclaration);
export const isParameter = optionalGuard(guards.isParameterDeclaration);
export const isConstructSignatureDeclaration = optionalGuard(guards.isConstructSignatureDeclaration);
export const isCallSignatureDeclaration = optionalGuard(guards.isCallSignatureDeclaration);
export const isConstructorDeclaration = optionalGuard(guards.isConstructorDeclaration);
export const isIndexSignatureDeclaration = optionalGuard(guards.isIndexSignatureDeclaration);
export const isImportEqualsDeclaration = optionalGuard(guards.isImportEqualsDeclaration);
export const isSourceFile = optionalGuard(guards.isSourceFile);
export const isModuleDeclaration = optionalGuard(guards.isModuleDeclaration);
export const isAccessor = optionalGuard(guards.isAccessorDeclaration);
export const isGetAccessor = optionalGuard(guards.isGetAccessorDeclaration);
export const isSetAccessor = optionalGuard(guards.isSetAccessorDeclaration);
export const isClassDeclaration = optionalGuard(guards.isClassDeclaration);
export const isClassExpression = optionalGuard(guards.isClassExpression);
export const isInterfaceDeclaration = optionalGuard(guards.isInterfaceDeclaration);
export const isTypeParameterDeclaration = optionalGuard(guards.isTypeParameterDeclaration);
export const nodeNextJsonConfigResolver = () => ({ resolvedModule: undefined });

export type System = typeof sys;
export type DiagnosticReporter = (diagnostic: Diagnostic) => void;

export function findConfigFile(searchPath: string, fileExists = sys.fileExists): string | undefined {
    let current = path.resolve(searchPath);
    while (true) {
        const candidate = path.join(current, "tsconfig.json");
        if (fileExists(candidate)) return candidate;
        const parent = path.dirname(current);
        if (parent === current) return undefined;
        current = parent;
    }
}

export const getDefaultLibFileName = () => "lib.d.ts";
export const getLineAndCharacterOfPosition = (sourceFile: any, position: number) => {
    if (typeof sourceFile?.getLineAndCharacterOfPosition === "function") {
        return sourceFile.getLineAndCharacterOfPosition(position);
    }
    const text = sourceFile?.text ?? "";
    const bounded = Math.max(0, Math.min(position, text.length));
    const prefix = text.slice(0, bounded);
    const line = (prefix.match(/\n/g) ?? []).length;
    const lineStart = Math.max(prefix.lastIndexOf("\n"), prefix.lastIndexOf("\r")) + 1;
    return { line, character: bounded - lineStart };
};
export const getPositionOfLineAndCharacter = (sourceFile: any, line: number, character: number) => {
    if (typeof sourceFile?.getPositionOfLineAndCharacter === "function") {
        return sourceFile.getPositionOfLineAndCharacter(line, character);
    }
    const lines = String(sourceFile?.text ?? "").split(/\r\n|\r|\n/);
    let position = 0;
    for (let index = 0; index < line && index < lines.length; index++) position += lines[index].length + 1;
    return position + character;
};
export const displayPartsToString = (parts: readonly any[] | string | undefined) =>
    typeof parts === "string" ? parts : (parts ?? []).map(part => part.text).join("");
function flattenDiagnosticMessage(message: any): string {
    if (typeof message === "string") return message;
    if (!message) return "";
    const raw = message.messageText ?? message.message ?? message;
    const head = typeof raw === "string" ? raw : raw?.text ?? String(raw);
    return message.next?.length
        ? `${head}\n${message.next.map((next: any) => flattenDiagnosticMessage(next)).join("\n")}`
        : head;
}

function formatDiagnosticFileName(fileName: string, currentDirectory: string): string {
    const virtualFile = fileName.match(/[\\/]tstl-ts7-[^\\/]+[\\/](.*)$/);
    if (virtualFile) return virtualFile[1].replace(/\\/g, "/");
    const relative = path.relative(currentDirectory, fileName);
    return relative && !relative.startsWith("..") ? relative.replace(/\\/g, "/") : fileName;
}

interface FormatHost {
    getCurrentDirectory(): string;
    getCanonicalFileName?(fileName: string): string;
    getNewLine?(): string;
}

type FormattedDiagnostic = Omit<Diagnostic, "code"> & { code: number | "TL" };

export const formatDiagnostics = (diagnostics: readonly FormattedDiagnostic[], formatHost?: FormatHost) => {
    const currentDirectory = formatHost?.getCurrentDirectory?.() ?? process.cwd();
    return diagnostics
        .map(diagnostic => {
            const message = flattenDiagnosticMessage(diagnostic.messageText ?? diagnostic.message ?? diagnostic);
            const categoryNames = ["warning", "error", "suggestion", "message"];
            const category = categoryNames[diagnostic.category] ?? "error";
            const code =
                diagnostic.source === "typescript-to-lua" || diagnostic.code === "TL"
                    ? "TSTL"
                    : diagnostic.code !== undefined
                    ? `TS${diagnostic.code}`
                    : "";
            const location = diagnostic.file
                ? (() => {
                      const start = diagnostic.start ?? 0;
                      const lineAndCharacter = diagnostic.file.getLineAndCharacterOfPosition?.(start) ?? {
                          line: 0,
                          character: start,
                      };
                      return `${formatDiagnosticFileName(diagnostic.file.fileName, currentDirectory)}(${
                          lineAndCharacter.line + 1
                      },${lineAndCharacter.character + 1}): `;
                  })()
                : "";
            return `${location}${category}${code ? ` ${code}` : ""}: ${message}`;
        })
        .join("\n");
};
export const formatDiagnosticsWithColorAndContext = formatDiagnostics;
export const createDiagnosticReporter =
    (system: System = sys, pretty = false) =>
    (diagnostic: FormattedDiagnostic) => {
        const format = pretty ? formatDiagnosticsWithColorAndContext : formatDiagnostics;
        console.error(format([diagnostic], system));
    };

export interface Program extends Omit<ts7.Program, "getCompilerOptions"> {
    getCompilerOptions(): CompilerOptions;
    getTypeChecker(): TypeChecker;
    getSourceFiles(): ast.SourceFile[];
    getCommonSourceDirectory(): string;
    getOptionsDiagnostics(): readonly Diagnostic[];
}
// Checker methods keep the native TS7 signatures, but values crossing the
// proxy boundary are adapted recursively, including each item in a result list.
type Adapted<T> = T extends ts7.Type
    ? Type
    : T extends ts7.Symbol
    ? Symbol
    : T extends ts7.Signature
    ? Signature
    : T extends readonly (infer Item)[]
    ? readonly Adapted<Item>[]
    : T;

type AdaptedCall<Args extends unknown[], Result> = (
    ...args: { [I in keyof Args]: Adapted<Args[I]> }
) => Adapted<Result>;

// TS7 provides both single-node and batch overloads for several checker queries.
type AdaptedMethods<T> = {
    [K in keyof T]: T[K] extends {
        (...args: infer A): infer R;
        (...args: infer B): infer S;
    }
        ? AdaptedCall<A, R> & AdaptedCall<B, S>
        : T[K];
};

export interface TypeChecker extends AdaptedMethods<ts7.Checker> {
    getElementTypeOfArrayType(type: Type): Type | undefined;
}

export interface Type extends AdaptedMethods<ts7.Type> {
    readonly symbol?: Symbol;
    readonly aliasSymbol?: Symbol;
    readonly types: readonly Type[];
    readonly typeArguments: readonly Type[];
    isUnion(): boolean;
    isIntersection(): boolean;
    isUnionOrIntersection(): boolean;
    isTypeParameter(): this is Type & { getConstraint(): Type | undefined };
    isLiteral(): boolean;
    isStringLiteral(): this is Type & { readonly value: string };
    isNumberLiteral(): this is Type & { readonly value: number };
    isBooleanLiteral(): boolean;
}

type SymbolTable = ReadonlyMap<ts7.Symbol["escapedName"], Symbol>;
type JsDocTags = ReturnType<ts7.Symbol["getJsDocTags"]>;

export interface Symbol extends Pick<ts7.Symbol, "id" | "name" | "flags" | "escapedName"> {
    readonly parent?: Symbol;
    readonly members?: SymbolTable;
    readonly exports?: SymbolTable;
    readonly valueDeclaration?: ast.Declaration;
    readonly declarations: readonly ast.Declaration[];
    getName(): string;
    getFlags(): ts7.SymbolFlags;
    getDeclarations(): readonly ast.Declaration[];
    getValueDeclaration(): ast.Declaration | undefined;
    getJsDocTags(checker?: TypeChecker): JsDocTags;
    getDocumentationComment(checker?: TypeChecker): string;
}

export interface Signature
    extends AdaptedMethods<Omit<ts7.Signature, "parameters" | "declaration" | "typeParameters">> {
    readonly parameters: readonly Symbol[];
    readonly typeParameters: readonly Type[];
    readonly declaration?: ast.Declaration;
    getDeclaration(): ast.Declaration | undefined;
    getJsDocTags(): JsDocTags;
}

// Native diagnostics use text and file offsets. TSTL diagnostics retain the source node.
export interface Diagnostic extends Partial<ts7.Diagnostic> {
    code: number;
    category: number;
    file?: ast.SourceFile;
    start?: number;
    length?: number;
    messageText?: string;
    message?: string;
}

export type CompilerHost = ts7.CreateProgramOptions;
export type ModuleResolutionHost = Pick<
    System,
    "fileExists" | "readFile" | "directoryExists" | "getCurrentDirectory" | "getDirectories"
>;
export type WriteFileCallback = (
    fileName: string,
    data: string,
    writeByteOrderMark: boolean,
    onError?: (message: string) => void,
    sourceFiles?: readonly ast.SourceFile[]
) => void;

export interface TransformationContext {
    factory: typeof factory;
    getCompilerOptions(): CompilerOptions;
}

export type Transformer<T extends ast.Node = ast.SourceFile> = (node: T) => T;
export type TransformerFactory<T extends ast.Node = ast.SourceFile> = (
    context: TransformationContext
) => Transformer<T>;

export interface CustomTransformers {
    before?: TransformerFactory[];
    after?: TransformerFactory[];
    afterDeclarations?: TransformerFactory[];
}

interface RawConfig {
    [key: string]: unknown;
    tstl?: Record<string, unknown>;
}

export interface ParsedCommandLine extends Omit<ts7.ParsedCommandLine, "options" | "raw" | "errors" | "fileNames"> {
    options: CompilerOptions;
    raw?: RawConfig;
    fileNames: string[];
    errors: Diagnostic[];
}

export type TsConfigSourceFile = ReturnType<typeof api.readConfigFile> & { fileName: string };

export const astModule = ast;
export const guardsModule = guards;
export const astUtilsModule = astUtils;
