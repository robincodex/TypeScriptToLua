#!/usr/bin/env node
import * as fs from "fs";
import * as path from "path";
import * as ts from "./typescript";
import * as tstl from ".";
import * as cliDiagnostics from "./cli/diagnostics";
import { getHelpString, versionString } from "./cli/information";
import { parseCommandLine } from "./cli/parse";
import { createDiagnosticReporter } from "./cli/report";
import { locateConfigFile, parseConfigFileWithSystem } from "./cli/tsconfig";
import * as performance from "./measure-performance";

const shouldBePretty = ({ pretty }: ts.CompilerOptions = {}) =>
    pretty !== undefined ? (pretty as boolean) : ts.sys.writeOutputIsTTY?.() ?? false;

let reportDiagnostic = createDiagnosticReporter(false);
function updateReportDiagnostic(options?: ts.CompilerOptions): void {
    reportDiagnostic = createDiagnosticReporter(shouldBePretty(options));
}

function executeCommandLine(args: string[]): void {
    if (args.length > 0 && args[0].startsWith("-")) {
        const firstOption = args[0].slice(args[0].startsWith("--") ? 2 : 1).toLowerCase();
        if (firstOption === "build" || firstOption === "b") {
            return performBuild(args.slice(1));
        }
    }

    const commandLine = parseCommandLine(args);

    if (commandLine.options.build) {
        reportDiagnostic(cliDiagnostics.optionBuildMustBeFirstCommandLineArgument());
        return ts.sys.exit(ts.ExitStatus.DiagnosticsPresent_OutputsSkipped);
    }

    // TODO: ParsedCommandLine.errors isn't meant to contain warnings. Once root-level options
    // support would be dropped it should be changed to `commandLine.errors.length > 0`.
    if (commandLine.errors.some(e => e.category === ts.DiagnosticCategory.Error)) {
        commandLine.errors.forEach(reportDiagnostic);
        return ts.sys.exit(ts.ExitStatus.DiagnosticsPresent_OutputsSkipped);
    }

    if (commandLine.options.version) {
        console.log(versionString);
        return ts.sys.exit(ts.ExitStatus.Success);
    }

    if (commandLine.options.help) {
        console.log(versionString);
        console.log(getHelpString());
        return ts.sys.exit(ts.ExitStatus.Success);
    }

    const configFileName = locateConfigFile(commandLine);
    if (typeof configFileName === "object") {
        reportDiagnostic(configFileName);
        return ts.sys.exit(ts.ExitStatus.DiagnosticsPresent_OutputsSkipped);
    }

    const commandLineOptions = commandLine.options;
    if (configFileName) {
        const configParseResult = parseConfigFileWithSystem(configFileName, commandLineOptions);

        updateReportDiagnostic(configParseResult.options);
        if (configParseResult.options.watch) {
            createWatchOfConfigFile(configFileName, commandLineOptions);
        } else {
            performCompilation(
                configParseResult.fileNames,
                configParseResult.projectReferences,
                configParseResult.options,
                ts.getConfigFileParsingDiagnostics(configParseResult)
            );
        }
    } else {
        updateReportDiagnostic(commandLineOptions);
        if (commandLineOptions.watch) {
            createWatchOfFilesAndCompilerOptions(commandLine.fileNames, commandLineOptions);
        } else {
            performCompilation(commandLine.fileNames, commandLine.projectReferences, commandLineOptions);
        }
    }
}

function performBuild(_args: string[]): void {
    console.log("Option '--build' is not supported.");
    return ts.sys.exit(ts.ExitStatus.DiagnosticsPresent_OutputsSkipped);
}

function performCompilation(
    rootNames: string[],
    projectReferences: readonly ts.ProjectReference[] | undefined,
    options: tstl.CompilerOptions,
    configFileParsingDiagnostics?: readonly ts.Diagnostic[],
    exitProcess = true
): void {
    if (options.measurePerformance) performance.enableMeasurement();

    performance.startSection("createProgram");

    const program = ts.createProgram({
        rootNames,
        options,
        projectReferences,
        configFileParsingDiagnostics,
    });
    const preEmitDiagnostics = ts.getPreEmitDiagnostics(program);

    performance.endSection("createProgram");

    const { diagnostics: transpileDiagnostics, emitSkipped } = new tstl.Transpiler().emit({ program });

    const diagnostics = ts.sortAndDeduplicateDiagnostics([...preEmitDiagnostics, ...transpileDiagnostics]);
    diagnostics.forEach(reportDiagnostic);

    if (options.measurePerformance) reportPerformance();

    const exitCode =
        diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length === 0
            ? ts.ExitStatus.Success
            : emitSkipped
            ? ts.ExitStatus.DiagnosticsPresent_OutputsSkipped
            : ts.ExitStatus.DiagnosticsPresent_OutputsGenerated;

    if (exitProcess) return ts.sys.exit(exitCode);
}

function createWatchOfConfigFile(configFileName: string, optionsToExtend: tstl.CompilerOptions): void {
    const configDirectory = path.dirname(configFileName);
    const compile = () => {
        const configParseResult = parseConfigFileWithSystem(configFileName, optionsToExtend);
        updateReportDiagnostic(configParseResult.options);
        performCompilation(
            configParseResult.fileNames,
            configParseResult.projectReferences,
            configParseResult.options,
            ts.getConfigFileParsingDiagnostics(configParseResult),
            false
        );
    };
    compile();
    startPollingWatch([configDirectory], compile);
}

function createWatchOfFilesAndCompilerOptions(rootFiles: string[], options: tstl.CompilerOptions): void {
    const compile = () => performCompilation(rootFiles, undefined, options, undefined, false);
    compile();
    startPollingWatch(rootFiles, compile);
}

function collectWatchFiles(pathsToWatch: string[]): string[] {
    const files: string[] = [];
    const visit = (candidate: string): void => {
        let stat: fs.Stats;
        try {
            stat = fs.statSync(candidate);
        } catch {
            return;
        }
        if (stat.isDirectory()) {
            if (path.basename(candidate) === "node_modules") return;
            for (const entry of fs.readdirSync(candidate)) visit(path.join(candidate, entry));
            return;
        }
        if (/\.(?:tsx?|json)$/i.test(candidate)) files.push(candidate);
    };
    pathsToWatch.forEach(visit);
    return files;
}

function startPollingWatch(pathsToWatch: string[], compile: () => void): void {
    let known = new Map<string, number>();
    const snapshot = () => {
        const current = new Map<string, number>();
        for (const fileName of collectWatchFiles(pathsToWatch)) {
            try {
                current.set(fileName, fs.statSync(fileName).mtimeMs);
            } catch {
                current.set(fileName, -1);
            }
        }
        return current;
    };
    known = snapshot();
    let compiling = false;
    setInterval(() => {
        const current = snapshot();
        let changed = current.size !== known.size;
        if (!changed) {
            for (const [fileName, modifiedTime] of current) {
                if (known.get(fileName) !== modifiedTime) {
                    changed = true;
                    break;
                }
            }
        }
        known = current;
        if (changed && !compiling) {
            compiling = true;
            try {
                compile();
            } finally {
                compiling = false;
            }
        }
    }, 100);
}

function reportPerformance() {
    if (performance.isMeasurementEnabled()) {
        console.log("Performance measurements: ");
        performance.forEachMeasure((name, duration) => {
            console.log(`  ${name}: ${duration.toFixed(2)}ms`);
        });
        console.log(`Total: ${performance.getTotalDuration().toFixed(2)}ms`);
        performance.disableMeasurement();
    }
}

function checkNodeVersion(): void {
    const [major, minor] = process.version.slice(1).split(".").map(Number);
    const isValid = major > 22 || (major === 22 && minor >= 13) || (major === 20 && minor >= 19);
    if (!isValid) {
        console.error(`TypeScriptToLua requires Node.js 20.19 or 22.13+, the current version is ${process.version}`);
        process.exit(1);
    }
}

checkNodeVersion();

executeCommandLine(ts.sys.args);
