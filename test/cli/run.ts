import { jest } from "@jest/globals";
import { ChildProcess, fork } from "child_process";
import * as path from "path";

jest.setTimeout(30000);

const cliPath = path.join(__dirname, "../../dist/tstl.js");

const defaultArgs = ["--skipLibCheck", "--types", "node"];
export function forkCli(args: string[]): ChildProcess {
    return fork(cliPath, [...defaultArgs, ...args], {
        stdio: "pipe",
        execArgv: [],
    });
}

export interface CliResult {
    exitCode: number;
    output: string;
}

export async function runCli(args: string[]): Promise<CliResult> {
    const child = forkCli(args);

    let output = "";
    child.stdout!.on("data", (data: Buffer) => (output += data.toString()));
    child.stderr!.on("data", (data: Buffer) => (output += data.toString()));

    return new Promise(resolve => {
        child.on("close", exitCode => resolve({ exitCode: exitCode ?? 1, output }));
    });
}
