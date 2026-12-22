import * as path from "path";
import * as fs from "fs";
import { createRequire } from "module";
const packageRequire = createRequire(`${process.cwd()}/package.json`);
import resolve from "resolve";
import { SourceNode } from "source-map";
import * as ts from "../typescript";
import * as pluginRuntime from "../index";
// TODO: Don't depend on CLI?
import * as cliDiagnostics from "../cli/diagnostics";
import * as lua from "../LuaAST";
import * as diagnosticFactories from "./diagnostics";

export interface EmitHost {
    directoryExists(path: string): boolean;
    fileExists(path: string): boolean;
    getCurrentDirectory(): string;
    readFile(path: string): string | undefined;
    writeFile: ts.WriteFileCallback;
}

interface BaseFile {
    code: string;
    sourceMap?: string;
    sourceFiles?: ts.SourceFile[];
}

export interface ProcessedFile extends BaseFile {
    fileName: string;
    sourceMapFileName?: string;
    luaAst?: lua.File;
    sourceMapNode?: SourceNode;
}

export interface EmitFile extends BaseFile {
    outputPath: string;
}

export const getConfigDirectory = (options: ts.CompilerOptions) =>
    options.configFilePath ? path.dirname(options.configFilePath) : process.cwd();

export function resolvePlugin(
    kind: string,
    optionName: string,
    basedir: string,
    query: unknown,
    importName = "default"
): { error?: ts.Diagnostic; result?: unknown } {
    if (typeof query !== "string") {
        return { error: cliDiagnostics.compilerOptionRequiresAValueOfType(optionName, "string") };
    }

    const isModuleNotFoundError = (error: any) => error.code === "MODULE_NOT_FOUND";

    let resolved: string;
    try {
        resolved = resolve.sync(query, { basedir, extensions: [".js", ".ts", ".tsx"] });
    } catch (err) {
        if (!isModuleNotFoundError(err)) throw err;
        return { error: diagnosticFactories.couldNotResolveFrom(kind, query, basedir) };
    }

    let commonjsModule: any;
    if (resolved.endsWith(".ts") || resolved.endsWith(".tsx")) {
        const temporaryPath = `${resolved}.tstl.cjs`;
        const runtimeBridgePath = `${resolved}.tstl.runtime.cjs`;
        const typescriptBridgePath = `${resolved}.tstl.typescript.cjs`;
        const temporaryFiles = [temporaryPath, runtimeBridgePath, typescriptBridgePath];
        const processing = new Set<string>();
        (globalThis as any).__tstlPluginRuntime = pluginRuntime;
        (globalThis as any).__tstlPluginTypescript = ts;
        fs.writeFileSync(runtimeBridgePath, "module.exports = globalThis.__tstlPluginRuntime;\n", "utf8");
        fs.writeFileSync(typescriptBridgePath, "module.exports = globalThis.__tstlPluginTypescript;\n", "utf8");
        const transpilePluginModule = (sourcePath: string, outputPath: string): void => {
            if (processing.has(sourcePath)) return;
            processing.add(sourcePath);
            const source = fs.readFileSync(sourcePath, "utf8");
            const transpiled = ts.transpileModule(source, {
                fileName: sourcePath,
                compilerOptions: {
                    module: ts.ModuleKind.CommonJS,
                    target: ts.ScriptTarget.ES2020,
                    esModuleInterop: true,
                },
            });
            let output = transpiled.outputText
                .replace(
                    /require\(["'](?:\.\.\/)+src\/typescript["']\)/g,
                    `require(${JSON.stringify(typescriptBridgePath)})`
                )
                .replace(/require\(["'](?:\.\.\/)+src["']\)/g, `require(${JSON.stringify(runtimeBridgePath)})`);
            output = output.replace(/require\(["'](\.{1,2}\/[^"']+)["']\)/g, (match, specifier) => {
                let dependency: string;
                try {
                    dependency = resolve.sync(specifier, {
                        basedir: path.dirname(sourcePath),
                        extensions: [".ts", ".tsx", ".js"],
                    });
                } catch {
                    return match;
                }
                if (!dependency.endsWith(".ts") && !dependency.endsWith(".tsx")) return match;
                const dependencyOutput = `${dependency}.tstl.cjs`;
                if (!temporaryFiles.includes(dependencyOutput)) temporaryFiles.push(dependencyOutput);
                transpilePluginModule(dependency, dependencyOutput);
                return `require(${JSON.stringify(dependencyOutput)})`;
            });
            fs.writeFileSync(outputPath, output, "utf8");
        };
        transpilePluginModule(resolved, temporaryPath);
        try {
            commonjsModule = packageRequire(temporaryPath);
        } finally {
            for (const temporaryFile of temporaryFiles) fs.rmSync(temporaryFile, { force: true });
        }
    } else {
        commonjsModule = packageRequire(resolved);
    }
    const factoryModule = commonjsModule.__esModule ? commonjsModule : { default: commonjsModule };
    const result = factoryModule[importName];
    if (result === undefined) {
        return { error: diagnosticFactories.shouldHaveAExport(kind, query, importName) };
    }

    return { result };
}
