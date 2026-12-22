import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "../typescript";
import { parseConfigFileWithSystem } from "../cli/tsconfig";
import { CompilerOptions } from "../CompilerOptions";
import { normalizeSlashes } from "../utils";
import { createEmitOutputCollector } from "./output-collector";
import type { TranspiledFile } from "./output-collector";
import { EmitResult, Transpiler } from "./transpiler";

export type { Plugin } from "./plugins";
export * from "./transpile";
export * from "./transpiler";
export type { EmitHost } from "./utils";
export type { TranspiledFile };

export function transpileFiles(
    rootNames: string[],
    options: CompilerOptions = {},
    writeFile?: ts.WriteFileCallback
): EmitResult {
    const program = ts.createProgram(rootNames, options);
    const preEmitDiagnostics = ts.getPreEmitDiagnostics(program);
    const { diagnostics: transpileDiagnostics, emitSkipped } = new Transpiler().emit({ program, writeFile });
    const diagnostics = ts.sortAndDeduplicateDiagnostics([...preEmitDiagnostics, ...transpileDiagnostics]);

    return { diagnostics: [...diagnostics], emitSkipped };
}

export function transpileProject(
    configFileName: string,
    optionsToExtend?: CompilerOptions,
    writeFile?: ts.WriteFileCallback
): EmitResult {
    const parseResult = parseConfigFileWithSystem(configFileName, optionsToExtend);
    if (parseResult.errors.length > 0) {
        return { diagnostics: parseResult.errors, emitSkipped: true };
    }

    return transpileFiles(parseResult.fileNames, parseResult.options, writeFile);
}

/** @internal */
export function createVirtualProgram(input: Record<string, string>, options: CompilerOptions = {}): ts.Program {
    // TypeScript 7's synchronous API owns the filesystem and no longer
    // accepts a legacy CompilerHost. Materialize virtual test files in an
    // isolated temporary project, then let the API build a normal program.
    const virtualRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tstl-ts7-"));
    const rootNames: string[] = [];
    const absoluteInputDirectories = Object.keys(input)
        .filter(fileName => path.isAbsolute(fileName))
        .map(fileName => path.dirname(path.resolve(fileName)));
    const absoluteOptionDirectories = [options.rootDir, options.outDir, options.baseUrl]
        .filter((value): value is string => typeof value === "string" && path.isAbsolute(value))
        .map(value => path.resolve(value));
    const candidateDirectories = [
        ...absoluteInputDirectories,
        ...absoluteOptionDirectories,
        ...(options.configFilePath ? [path.dirname(path.resolve(options.configFilePath))] : []),
    ];
    let logicalProjectRoot = options.configFilePath
        ? path.dirname(path.resolve(options.configFilePath))
        : process.cwd();
    if (!options.configFilePath && candidateDirectories.length > 0) {
        logicalProjectRoot = candidateDirectories[0];
        for (const directory of candidateDirectories.slice(1)) {
            while (path.relative(logicalProjectRoot, directory).startsWith("..")) {
                const parent = path.dirname(logicalProjectRoot);
                if (parent === logicalProjectRoot) break;
                logicalProjectRoot = parent;
            }
        }
    }
    const programOptions: CompilerOptions = { ...options };
    const logicalFileNames: Record<string, string> = {};
    delete (programOptions as any).configFilePath;
    for (const optionName of ["rootDir", "outDir", "baseUrl"] as const) {
        const optionValue = programOptions[optionName];
        if (typeof optionValue === "string") {
            const logicalPath = path.isAbsolute(optionValue)
                ? optionValue
                : path.resolve(logicalProjectRoot, optionValue);
            const relativePath = path.relative(logicalProjectRoot, logicalPath);
            programOptions[optionName] = path.resolve(virtualRoot, relativePath) as never;
        }
    }
    for (const [fileName, file] of Object.entries(input)) {
        const relativeName = path.isAbsolute(fileName)
            ? path.relative(logicalProjectRoot, path.resolve(fileName))
            : fileName;
        const relativeParts = path.normalize(relativeName).split(path.sep);
        const safeRelativeName = relativeParts.includes("..")
            ? path.join(
                  "__outside__",
                  ...relativeParts.map(part =>
                      (part === ".." ? "__up__" : part === "." ? "" : part).replace(
                          /[<>:"|?*]/g,
                          character => `__${character.charCodeAt(0)}__`
                      )
                  )
              )
            : relativeParts
                  .map(part => part.replace(/[<>:"|?*]/g, character => `__${character.charCodeAt(0)}__`))
                  .join(path.sep);
        const physicalName = path.resolve(virtualRoot, safeRelativeName);
        fs.mkdirSync(path.dirname(physicalName), { recursive: true });
        fs.writeFileSync(physicalName, file, "utf8");
        logicalFileNames[normalizeSlashes(physicalName)] = path.isAbsolute(fileName)
            ? fileName
            : path.resolve(logicalProjectRoot, fileName);
        if (!relativeName.endsWith(".lua")) {
            rootNames.push(physicalName);
        }
    }

    const program = ts.createProgram(rootNames, programOptions);
    (program as any).__tstlVirtualRoot = virtualRoot;
    (program as any).__tstlVirtualProjectRoot = logicalProjectRoot;
    (program as any).__tstlVirtualConfigFilePath = options.configFilePath;
    const logicalSourceDirectories = Object.keys(input).map(fileName =>
        path.dirname(path.resolve(logicalProjectRoot, fileName))
    );
    let logicalSourceDirectory = logicalSourceDirectories[0] ?? logicalProjectRoot;
    for (const directory of logicalSourceDirectories.slice(1)) {
        while (path.relative(logicalSourceDirectory, directory).startsWith("..")) {
            const parent = path.dirname(logicalSourceDirectory);
            if (parent === logicalSourceDirectory) break;
            logicalSourceDirectory = parent;
        }
    }
    (program as any).__tstlVirtualSourceDir = logicalSourceDirectory;
    (program as any).__tstlLogicalFileNames = logicalFileNames;
    return program;
}

export interface TranspileVirtualProjectResult {
    diagnostics: ts.Diagnostic[];
    transpiledFiles: TranspiledFile[];
}

export function transpileVirtualProject(
    files: Record<string, string>,
    options: CompilerOptions = {}
): TranspileVirtualProjectResult {
    const program = createVirtualProgram(files, options);
    const preEmitDiagnostics = ts.getPreEmitDiagnostics(program);
    const collector = createEmitOutputCollector();
    const { diagnostics: transpileDiagnostics } = new Transpiler().emit({ program, writeFile: collector.writeFile });
    const diagnostics = ts.sortAndDeduplicateDiagnostics([...preEmitDiagnostics, ...transpileDiagnostics]);

    return { diagnostics: [...diagnostics], transpiledFiles: collector.files };
}

export interface TranspileStringResult {
    diagnostics: ts.Diagnostic[];
    file?: TranspiledFile;
}

export function transpileString(main: string, options: CompilerOptions = {}): TranspileStringResult {
    const { diagnostics, transpiledFiles } = transpileVirtualProject({ "main.ts": main }, options);
    return {
        diagnostics,
        file: transpiledFiles.find(({ sourceFiles }) =>
            sourceFiles.some(
                f => normalizeSlashes(f.fileName) === "main.ts" || normalizeSlashes(f.fileName).endsWith("/main.ts")
            )
        ),
    };
}
