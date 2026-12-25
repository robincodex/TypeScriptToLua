import { BenchmarkFunction } from "./benchmark_types";

export function toFixed(num: number, decimalPlaces = 0): string {
    return string.format(`%.${decimalPlaces}f`, num);
}

export function calculatePercentageChange(oldValue: number, newValue: number): number {
    return (newValue / oldValue) * 100 - 100;
}

// @ts-ignore
export const isWindows = package.config.startsWith("\\");

export const json: {
    decode: (this: void, str: string) => Record<string, unknown> | unknown[];
    encode: (this: void, val: any) => string;
} = require("json");

export function readFile(path: string): string {
    const [fileHandle] = io.open(path, "rb");

    if (!fileHandle) {
        throw Error(`Can't open file ${path}`);
    }

    const fileContent = readAll(fileHandle);
    io.close(fileHandle);

    return fileContent;
}

function readAll(file: LuaFile): string {
    const previous = io.input();
    io.input(file);
    const content = io.read("*a");
    io.input(previous);

    if (content) {
        return content as string;
    }
    throw Error(`Can't readAll for file ${file}`);
}

export function writeFile(path: string, content: string): void {
    const previous = io.output();
    const file = io.output(path);
    const [written] = io.write(content);
    io.output(previous);
    const closed = io.close(file);
    if (!written || !closed) throw new Error(`Can't write ${path}`);
}

export function readDir(dir: string): string[] {
    const [findHandle] = io.popen(isWindows ? `dir /A-D /B ${dir}` : `find '${dir}' -maxdepth 1 -type f`);

    if (!findHandle) {
        throw new Error(`Failed to read dir ${dir}`);
    }

    const findResult = readAll(findHandle);

    if (!io.close(findHandle)) {
        throw Error(`readDir popen failed for dir ${dir} see stdout for more information.`);
    }

    const files = findResult.split("\n").filter(f => f !== "");
    if (isWindows) {
        return files.map(f => `${dir}/${f}`);
    }
    return files.map(f => (f.startsWith("./") ? f.substr(2) : f));
}

export function loadBenchmarksFromDirectory(benchmarkDir: string): BenchmarkFunction[] {
    const benchmarkFiles = readDir(benchmarkDir);

    return benchmarkFiles.map(f => {
        // replace slashes with dots
        let dotPath = string.gsub(f, "%/", ".")[0];
        // remove extension
        dotPath = string.gsub(dotPath, ".lua", "")[0];
        return require(dotPath).default as BenchmarkFunction;
    });
}
