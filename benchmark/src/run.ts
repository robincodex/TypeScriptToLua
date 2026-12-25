import { runMemoryBenchmark, compareMemoryBenchmarks } from "./memory_benchmark";
import {
    isMemoryBenchmarkResult,
    BenchmarkResult,
    MemoryBenchmarkResult,
    ComparisonInfo,
    RuntimeBenchmarkResult,
    isRuntimeBenchmarkResult,
    BenchmarkKind,
} from "./benchmark_types";
import { runRuntimeBenchmark, compareRuntimeBenchmarks } from "./runtime_benchmark";
import { json, loadBenchmarksFromDirectory, readFile, writeFile } from "./util";

// CLI arguments
// arg[0]: output path for benchmark data
// arg[1]: path to baseline benchmark data (required to generate comparison)
// arg[2]: path to result markdown file (optional)
declare const arg: [string | undefined, string | undefined, string | undefined];

function benchmark(): void {
    // Memory tests

    const memoryBenchmarks = loadBenchmarksFromDirectory("memory_benchmarks");
    const memoryBenchmarkNewResults: MemoryBenchmarkResult[] = memoryBenchmarks.map(fn => runMemoryBenchmark(fn));

    // Run time tests

    const runtimeBenchmarks = loadBenchmarksFromDirectory("runtime_benchmarks");
    const runtimeBenchmarkNewResults: RuntimeBenchmarkResult[] = runtimeBenchmarks.map(fn => runRuntimeBenchmark(fn));

    const newBenchmarkResults = [...memoryBenchmarkNewResults, ...runtimeBenchmarkNewResults];

    // Try to read the baseline benchmark result
    let oldBenchmarkResults: BenchmarkResult[] = [];
    if (arg[1]) {
        const oldBenchmarkData = readFile(arg[1]);
        oldBenchmarkResults = json.decode(oldBenchmarkData) as BenchmarkResult[];
    }

    // Output comparison info
    oldBenchmarkResults.sort(sortByName);
    newBenchmarkResults.sort(sortByName);
    outputBenchmarkData(oldBenchmarkResults, newBenchmarkResults);
}
benchmark();

function sortByName(this: void, { benchmarkName: a }: BenchmarkResult, { benchmarkName: b }: BenchmarkResult): number {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
}

function compareBenchmarks(
    oldResults: BenchmarkResult[],
    newResults: BenchmarkResult[]
): Record<BenchmarkKind, ComparisonInfo> {
    const oldResultsMemory = oldResults.filter(result => isMemoryBenchmarkResult(result));
    const newResultsMemory = newResults.filter(result => isMemoryBenchmarkResult(result));

    const memoryComparisonInfo = compareMemoryBenchmarks(oldResultsMemory, newResultsMemory);

    const oldResultsRuntime = oldResults.filter(result => isRuntimeBenchmarkResult(result));
    const newResultsRuntime = newResults.filter(result => isRuntimeBenchmarkResult(result));

    const runtimeComparisonInfo = compareRuntimeBenchmarks(oldResultsRuntime, newResultsRuntime);

    return {
        [BenchmarkKind.Memory]: memoryComparisonInfo,
        [BenchmarkKind.Runtime]: runtimeComparisonInfo,
    };
}

function formatComparisonMarkdownFile(comparisonInfo: Record<BenchmarkKind, ComparisonInfo>): string {
    let result = "";
    const benchmarkKinds = [BenchmarkKind.Memory, BenchmarkKind.Runtime];
    for (const kind of benchmarkKinds) {
        result += comparisonInfo[kind].summary + "\n";
    }
    for (const kind of benchmarkKinds) {
        result += comparisonInfo[kind].text + "\n";
    }
    return result;
}

function outputBenchmarkData(oldResults: BenchmarkResult[], newResults: BenchmarkResult[]): void {
    // Output benchmark results to json
    if (arg[0]) {
        if (arg[1]) {
            // if baseline is provide output full comparison info
            const comparisonInfo = compareBenchmarks(oldResults, newResults);
            writeFile(arg[0], json.encode({ old: oldResults, new: newResults, comparison: comparisonInfo }));
        } else {
            writeFile(arg[0], json.encode(newResults));
        }
    }
    if (arg[2]) {
        // Output to file as markdown if arg[2] is set, this is useful for local development
        // Compare results
        const comparisonInfo = compareBenchmarks(oldResults, newResults);
        writeFile(arg[2], formatComparisonMarkdownFile(comparisonInfo));
    }
}
