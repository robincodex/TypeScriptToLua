import * as path from "path";
import * as ts from "../typescript";
import { CompilerOptions, validateOptions } from "../CompilerOptions";
import { createPrinter } from "../LuaPrinter";
import { createVisitorMap, transformSourceFile } from "../transformation";
import { isNonNull } from "../utils";
import { Plugin } from "./plugins";
import { getTransformers } from "./transformers";
import { EmitHost, ProcessedFile } from "./utils";
import * as performance from "../measure-performance";

function restoreParentNodes(node: ts.Node): void {
    node.forEachChild?.(child => {
        (child as any).parent = node;
        restoreParentNodes(child);
    });
}

export interface TranspileOptions {
    program: ts.Program;
    sourceFiles?: ts.SourceFile[];
    customTransformers?: ts.CustomTransformers;
    plugins?: Plugin[];
}

export interface TranspileResult {
    diagnostics: ts.Diagnostic[];
    transpiledFiles: ProcessedFile[];
}

export function getProgramTranspileResult(
    emitHost: EmitHost,
    writeFileResult: ts.WriteFileCallback,
    { program, sourceFiles: targetSourceFiles, customTransformers = {}, plugins = [] }: TranspileOptions
): TranspileResult {
    performance.startSection("beforeTransform");

    const options = program.getCompilerOptions() as CompilerOptions;

    if (options.tstlVerbose) {
        console.log("Parsing project settings");
    }

    const diagnostics = validateOptions(options);
    let transpiledFiles: ProcessedFile[] = [];

    if (options.noEmitOnError) {
        const preEmitDiagnostics = [
            ...diagnostics,
            ...program.getOptionsDiagnostics(),
            ...program.getGlobalDiagnostics(),
        ];

        if (targetSourceFiles) {
            for (const sourceFile of targetSourceFiles) {
                preEmitDiagnostics.push(...program.getSyntacticDiagnostics(sourceFile.fileName));
                preEmitDiagnostics.push(...program.getSemanticDiagnostics(sourceFile.fileName));
            }
        } else {
            preEmitDiagnostics.push(...program.getSyntacticDiagnostics());
            preEmitDiagnostics.push(...program.getSemanticDiagnostics());
        }

        if (preEmitDiagnostics.length === 0 && (options.declaration || options.composite)) {
            preEmitDiagnostics.push(...program.getDeclarationDiagnostics());
        }

        if (preEmitDiagnostics.length > 0) {
            performance.endSection("beforeTransform");
            return { diagnostics: preEmitDiagnostics, transpiledFiles };
        }
    }

    for (const plugin of plugins) {
        if (plugin.beforeTransform) {
            const pluginDiagnostics = plugin.beforeTransform(program, options, emitHost) ?? [];
            diagnostics.push(...pluginDiagnostics);
        }
    }

    const visitorMap = createVisitorMap(plugins.map(p => p.visitors).filter(isNonNull));
    const printer = createPrinter(plugins.map(p => p.printer).filter(isNonNull));

    const customTransformerSet = getTransformers(program, diagnostics, customTransformers);
    const transformerContext: ts.TransformationContext = {
        factory: ts.factory,
        getCompilerOptions: () => program.getCompilerOptions(),
    };
    const transformers = (customTransformerSet.before ?? []).map(factory => factory(transformerContext));

    const processSourceFile = (sourceFile: ts.SourceFile) => {
        if (options.tstlVerbose) {
            console.log(`Transforming ${sourceFile.fileName}`);
        }

        performance.startSection("transpile");

        // Query the original parsed nodes whenever possible. Recreating a call
        // to remove parentheses loses its identity in the native type checker.
        let sourceFileToTransform = sourceFile;
        for (const transform of transformers) {
            sourceFileToTransform = transform(sourceFileToTransform);
        }
        // Custom transformers create updated nodes without the parent links
        // that TSTL's namespace and export visitors use for scope resolution.
        // Rebuild those links in place while preserving the transformed nodes.
        if (transformers.length > 0) restoreParentNodes(sourceFileToTransform);
        // TypeScript 7 factory updates can return a synthesized SourceFile
        // without the parser text field. TSTL uses that text for source-based
        // annotations and diagnostics, so retain the original text when the
        // transformer pipeline drops it.
        if (sourceFileToTransform.text === undefined) {
            (sourceFileToTransform as any).text = sourceFile.text;
        }

        let transformed: ReturnType<typeof transformSourceFile>;
        try {
            transformed = transformSourceFile(program, sourceFileToTransform, visitorMap);
        } catch (error) {
            diagnostics.push({
                category: ts.DiagnosticCategory.Warning,
                code: 9999,
                source: "typescript-to-lua",
                file: sourceFileToTransform,
                start: 0,
                length: 0,
                messageText: `TypeScript 7 AST transformation failed: ${
                    error instanceof Error ? error.stack : String(error)
                }`,
            } as ts.Diagnostic);
            return;
        }
        const { file, diagnostics: transformDiagnostics } = transformed;
        diagnostics.push(...transformDiagnostics);

        performance.endSection("transpile");

        if (!options.noEmit && !options.emitDeclarationOnly) {
            performance.startSection("print");
            if (options.tstlVerbose) {
                console.log(`Printing ${sourceFile.fileName}`);
            }

            const printResult = printer(program, emitHost, sourceFileToTransform.fileName, file);
            transpiledFiles.push({
                sourceFiles: [sourceFileToTransform],
                fileName: path.normalize(sourceFileToTransform.fileName),
                luaAst: file,
                ...printResult,
            });
            performance.endSection("print");
        }
    };

    performance.endSection("beforeTransform");

    // TypeScript 7 removed the legacy transformer/emit callback pipeline. The
    // Lua backend owns emission, so visit each project source directly and let
    // the Lua printer write the resulting files.
    const files = targetSourceFiles ?? program.getSourceFiles();
    for (const file of files) {
        if (
            !file.isDeclarationFile &&
            !program.isSourceFileDefaultLibrary(file) &&
            !program.isSourceFileFromExternalLibrary(file)
        ) {
            processSourceFile(file);
        }
    }

    // TypeScript 7 no longer routes declaration output through the legacy
    // transformer callback. Ask the native program emitter for declaration
    // text and forward only the declaration files to the TSTL collector.
    if (!options.noEmit && options.declaration) {
        const emitToString = (program as any).emitToString;
        if (typeof emitToString === "function") {
            const declarationResult = emitToString.call(program, 2);
            for (const [fileName, output] of declarationResult.outputFiles ?? []) {
                if (!String(fileName).endsWith(".d.ts")) continue;

                const sourceFileName = output?.sourceFileName;
                const sourceFile = sourceFileName ? program.getSourceFile(sourceFileName) : undefined;
                const sourceFiles = sourceFile ? [sourceFile] : [];
                let declaration = output?.text ?? "";
                if (options.noImplicitSelf && !/@noSelfInFile/.test(declaration)) {
                    declaration = `/** @noSelfInFile */\n${declaration}`;
                }
                writeFileResult(fileName, declaration, options.emitBOM ?? false, undefined, sourceFiles);
            }
            if (declarationResult.diagnostics?.length) {
                diagnostics.push(...declarationResult.diagnostics);
            }
        }
    }

    performance.startSection("afterPrint");

    if (options.noEmit || (options.noEmitOnError && diagnostics.length > 0)) {
        transpiledFiles = [];
    }

    for (const plugin of plugins) {
        if (plugin.afterPrint) {
            const pluginDiagnostics = plugin.afterPrint(program, options, emitHost, transpiledFiles) ?? [];
            diagnostics.push(...pluginDiagnostics);
        }
    }

    performance.endSection("afterPrint");

    return { diagnostics, transpiledFiles };
}
