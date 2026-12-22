import * as path from "path";
import * as ts from "../typescript";
import { CompilerOptions, isBundleEnabled, LuaLibImportKind, LuaTarget } from "../CompilerOptions";
import { buildMinimalLualibBundle, findUsedLualibFeatures, getLuaLibBundle } from "../LuaLib";
import { normalizeSlashes, trimExtension } from "../utils";
import { getBundleResult } from "./bundle";
import { emitPathCollision } from "./diagnostics";
import { getPlugins, Plugin } from "./plugins";
import { resolveDependencies } from "./resolve";
import { getProgramTranspileResult, TranspileOptions } from "./transpile";
import { EmitFile, EmitHost, ProcessedFile } from "./utils";
import * as performance from "../measure-performance";

export interface TranspilerOptions {
    emitHost?: EmitHost;
}

export interface EmitOptions extends TranspileOptions {
    writeFile?: ts.WriteFileCallback;
}

export interface EmitResult {
    emitSkipped: boolean;
    diagnostics: readonly ts.Diagnostic[];
}

export class Transpiler {
    protected emitHost: EmitHost;
    private virtualSourceFileProxies = new WeakMap<ts.SourceFile, ts.SourceFile>();

    constructor({ emitHost = ts.sys }: TranspilerOptions = {}) {
        this.emitHost = emitHost;
    }

    public emit(emitOptions: EmitOptions): EmitResult {
        const { program, writeFile = this.emitHost.writeFile, plugins: optionsPlugins = [] } = emitOptions;

        const { diagnostics: getPluginsDiagnostics, plugins: configPlugins } = getPlugins(program);
        const plugins = [...optionsPlugins, ...configPlugins];

        const { diagnostics: transpileDiagnostics, transpiledFiles: freshFiles } = getProgramTranspileResult(
            this.emitHost,
            writeFile,
            {
                ...emitOptions,
                plugins,
            }
        );

        const { emitPlan } = this.getEmitPlan(program, transpileDiagnostics, freshFiles, plugins);

        const emitDiagnostics = this.emitFiles(program, plugins, emitPlan, writeFile);

        return {
            diagnostics: getPluginsDiagnostics.concat(transpileDiagnostics, emitDiagnostics),
            emitSkipped: emitPlan.length === 0,
        };
    }

    private emitFiles(
        program: ts.Program,
        plugins: Plugin[],
        emitPlan: EmitFile[],
        writeFile: ts.WriteFileCallback
    ): ts.Diagnostic[] {
        performance.startSection("emit");

        const options = program.getCompilerOptions() as CompilerOptions;

        if (options.tstlVerbose) {
            console.log("Emitting output");
        }

        const diagnostics: ts.Diagnostic[] = [];

        for (const plugin of plugins) {
            if (plugin.beforeEmit) {
                const beforeEmitPluginDiagnostics = plugin.beforeEmit(program, options, this.emitHost, emitPlan) ?? [];
                diagnostics.push(...beforeEmitPluginDiagnostics);
            }
        }

        const emitBOM = options.emitBOM ?? false;
        for (const { outputPath, code, sourceMap, sourceFiles } of emitPlan) {
            if (options.tstlVerbose) {
                console.log(`Emitting ${normalizeSlashes(outputPath)}`);
            }

            writeFile(outputPath, code, emitBOM, undefined, this.getLogicalSourceFiles(program, sourceFiles));
            if (options.sourceMap && sourceMap !== undefined) {
                writeFile(
                    outputPath + ".map",
                    sourceMap,
                    emitBOM,
                    undefined,
                    this.getLogicalSourceFiles(program, sourceFiles)
                );
            }
        }

        for (const plugin of plugins) {
            if (plugin.afterEmit) {
                const afterEmitPluginDiagnostics = plugin.afterEmit(program, options, this.emitHost, emitPlan) ?? [];
                diagnostics.push(...afterEmitPluginDiagnostics);
            }
        }

        if (options.tstlVerbose) {
            console.log("Emit finished!");
        }

        performance.endSection("emit");

        return diagnostics;
    }

    private getLogicalSourceFiles(
        program: ts.Program,
        sourceFiles: readonly ts.SourceFile[] | undefined
    ): ts.SourceFile[] | undefined {
        if (!sourceFiles) return undefined;
        const virtualRoot = (program as any).__tstlVirtualRoot as string | undefined;
        const virtualProjectRoot = (program as any).__tstlVirtualProjectRoot as string | undefined;
        if (!virtualRoot || !virtualProjectRoot) return [...sourceFiles];
        const logicalFileNames = (program as any).__tstlLogicalFileNames as Record<string, string> | undefined;

        return sourceFiles.map(sourceFile => {
            const mappedFileName = logicalFileNames?.[normalizeSlashes(sourceFile.fileName)];
            if (mappedFileName) {
                let proxy = this.virtualSourceFileProxies.get(sourceFile);
                if (!proxy) {
                    proxy = new Proxy(sourceFile, {
                        get(target, property, receiver) {
                            return property === "fileName" ? mappedFileName : Reflect.get(target, property, receiver);
                        },
                    });
                    this.virtualSourceFileProxies.set(sourceFile, proxy);
                }
                return proxy;
            }
            const relativePath = path.relative(virtualRoot, sourceFile.fileName);
            if (!relativePath || relativePath.startsWith("..")) return sourceFile;
            const logicalFileName = path.resolve(virtualProjectRoot, relativePath);
            let proxy = this.virtualSourceFileProxies.get(sourceFile);
            if (!proxy) {
                proxy = new Proxy(sourceFile, {
                    get(target, property, receiver) {
                        return property === "fileName" ? logicalFileName : Reflect.get(target, property, receiver);
                    },
                });
                this.virtualSourceFileProxies.set(sourceFile, proxy);
            }
            return proxy;
        });
    }

    protected getEmitPlan(
        program: ts.Program,
        diagnostics: ts.Diagnostic[],
        files: ProcessedFile[],
        plugins: Plugin[]
    ): { emitPlan: EmitFile[] } {
        performance.startSection("getEmitPlan");
        const options = program.getCompilerOptions() as CompilerOptions;

        if (options.tstlVerbose) {
            console.log("Constructing emit plan");
        }

        // Resolve imported modules and modify output Lua requires
        const resolutionResult = resolveDependencies(program, files, this.emitHost, plugins);
        diagnostics.push(...resolutionResult.diagnostics);

        const lualibRequired = resolutionResult.resolvedFiles.some(f => f.fileName === "lualib_bundle");
        if (lualibRequired) {
            // Remove lualib placeholders from resolution result
            resolutionResult.resolvedFiles = resolutionResult.resolvedFiles.filter(f => f.fileName !== "lualib_bundle");

            if (options.tstlVerbose) {
                console.log("Including lualib bundle");
            }
            // Add lualib bundle to source dir 'virtually', will be moved to correct output dir in emitPlan
            const fileName = normalizeSlashes(path.resolve(getSourceDir(program), "lualib_bundle.lua"));
            // A lualib build plugin produces the bundle in memory during
            // afterPrint. Prefer that current bundle over the previous file
            // on disk so one build always reflects the source tree.
            const generatedBundle = files.find(f => path.basename(f.fileName) === "lualib_bundle.lua")?.code;
            const code = generatedBundle ?? this.getLuaLibBundleContent(options, resolutionResult.resolvedFiles);
            resolutionResult.resolvedFiles.unshift({ fileName, code });
        }

        let emitPlan: EmitFile[];
        if (isBundleEnabled(options)) {
            const [bundleDiagnostics, bundleFile] = getBundleResult(program, resolutionResult.resolvedFiles);
            diagnostics.push(...bundleDiagnostics);
            emitPlan = [bundleFile];
        } else {
            const outputPathMap = new Map<string, string>();
            emitPlan = resolutionResult.resolvedFiles.map(file => {
                const outputPath = getEmitPath(file.fileName, program);
                const existing = outputPathMap.get(outputPath);
                if (existing) {
                    diagnostics.push(emitPathCollision(outputPath, existing, file.fileName));
                } else {
                    outputPathMap.set(outputPath, file.fileName);
                }
                return { ...file, outputPath };
            });
        }

        performance.endSection("getEmitPlan");

        return { emitPlan };
    }

    private getLuaLibBundleContent(options: CompilerOptions, resolvedFiles: ProcessedFile[]) {
        const luaTarget = options.luaTarget ?? LuaTarget.LuaJIT;
        if (options.luaLibImport === LuaLibImportKind.RequireMinimal) {
            const usedFeatures = findUsedLualibFeatures(
                luaTarget,
                this.emitHost,
                resolvedFiles.map(f => f.code)
            );
            return buildMinimalLualibBundle(usedFeatures, luaTarget, this.emitHost);
        } else {
            return getLuaLibBundle(luaTarget, this.emitHost);
        }
    }
}

export function getEmitPath(file: string, program: ts.Program): string {
    const relativeOutputPath = getEmitPathRelativeToOutDir(file, program);
    if (
        (program as any).__tstlVirtualRoot &&
        !program.getCompilerOptions().outDir &&
        !(program as any).__tstlVirtualConfigFilePath
    ) {
        return relativeOutputPath;
    }
    const outDir = getEmitOutDir(program);

    return path.join(outDir, relativeOutputPath);
}

export function getEmitPathRelativeToOutDir(fileName: string, program: ts.Program): string {
    const virtualRoot = (program as any).__tstlVirtualRoot as string | undefined;
    const virtualProjectRoot = (program as any).__tstlVirtualProjectRoot as string | undefined;
    if (virtualRoot && virtualProjectRoot && path.isAbsolute(fileName)) {
        const relativeVirtualPath = path.relative(path.resolve(virtualRoot), path.resolve(fileName));
        if (relativeVirtualPath && !relativeVirtualPath.startsWith("..")) {
            fileName = path.resolve(virtualProjectRoot, relativeVirtualPath);
        }
    }
    const sourceDir = getSourceDir(program);
    // Default output path is relative path in source dir
    let emitPathSplits = path.relative(sourceDir, fileName).split(path.sep);

    // If source is in a parent directory of source dir, move it into the source dir
    emitPathSplits = emitPathSplits.filter(s => s !== "..");

    // The LuaJIT library is emitted into the universal runtime directory. Its
    // source tree has a `universal/` overlay, which is already represented by
    // outDir and must not be duplicated in the output path.
    if (path.basename(getEmitOutDir(program)) === "universal" && emitPathSplits[0] === "universal") {
        emitPathSplits.shift();
    }

    // To avoid overwriting lua sources in node_modules, emit into lua_modules
    if (emitPathSplits[0] === "node_modules") {
        emitPathSplits[0] = "lua_modules";
    }

    // Replace dots with underscores in path segments so that Lua's require()
    // resolves correctly. Dots are path separators in Lua's module system, so
    // "Foo.Bar/index.lua" would be unreachable via require("Foo.Bar.index")
    // since Lua interprets it as "Foo/Bar/index.lua".
    emitPathSplits[emitPathSplits.length - 1] = trimExtension(emitPathSplits[emitPathSplits.length - 1]);
    emitPathSplits = emitPathSplits.map(segment => segment.replace(/\./g, "_"));

    // Set extension
    const extension = ((program.getCompilerOptions() as CompilerOptions).extension ?? "lua").trim();
    const trimmedExtension = extension.startsWith(".") ? extension.substring(1) : extension;
    emitPathSplits[emitPathSplits.length - 1] += "." + trimmedExtension;

    return path.join(...emitPathSplits);
}

export function getSourceDir(program: ts.Program): string {
    const rootDir = program.getCompilerOptions().rootDir;
    const virtualRoot = (program as any).__tstlVirtualRoot as string | undefined;
    const virtualProjectRoot = (program as any).__tstlVirtualProjectRoot as string | undefined;
    if (rootDir && rootDir.length > 0) {
        if (virtualRoot && virtualProjectRoot && path.isAbsolute(rootDir)) {
            const relativeRoot = path.relative(path.resolve(virtualRoot), path.resolve(rootDir));
            if (!relativeRoot.startsWith("..")) {
                return path.resolve(virtualProjectRoot, relativeRoot);
            }
        }
        return path.normalize(path.isAbsolute(rootDir) ? rootDir : path.resolve(getProjectRoot(program), rootDir));
    }

    if (virtualRoot && virtualProjectRoot) {
        const virtualSourceDir = (program as any).__tstlVirtualSourceDir as string | undefined;
        if (virtualSourceDir && program.getCompilerOptions().outDir) {
            return path.normalize(virtualSourceDir);
        }
        // The virtual program already records the logical project root. TypeScript 7 may choose
        // a deeper common source directory when root files are materialized in a temporary tree.
        return path.normalize(virtualProjectRoot);
    }

    // If no rootDir is given, source is relative to the project root
    return path.normalize(getProjectRoot(program));
}

export function getEmitOutDir(program: ts.Program): string {
    const outDir = program.getCompilerOptions().outDir;
    const virtualRoot = (program as any).__tstlVirtualRoot as string | undefined;
    const virtualProjectRoot = (program as any).__tstlVirtualProjectRoot as string | undefined;
    if (outDir && outDir.length > 0) {
        if (virtualRoot && virtualProjectRoot && path.isAbsolute(outDir)) {
            const relativeOut = path.relative(path.resolve(virtualRoot), path.resolve(outDir));
            if (!relativeOut.startsWith("..")) {
                return path.resolve(virtualProjectRoot, relativeOut);
            }
        }
        return path.isAbsolute(outDir) ? outDir : path.resolve(getProjectRoot(program), outDir);
    }

    // If no outDir is provided, emit in project root
    return getProjectRoot(program);
}

export function getProjectRoot(program: ts.Program): string {
    const virtualProjectRoot = (program as any).__tstlVirtualProjectRoot as string | undefined;
    if (virtualProjectRoot) {
        return virtualProjectRoot;
    }
    // Try to get the directory the tsconfig is in
    const tsConfigPath = program.getCompilerOptions().configFilePath;
    // If no tsconfig is known, use common source directory
    if (tsConfigPath) return path.dirname(tsConfigPath);

    const rootNames = program.getRootFileNames?.() ?? [];
    if (rootNames.length > 0) return path.dirname(rootNames[0]);

    return program.getCommonSourceDirectory();
}
