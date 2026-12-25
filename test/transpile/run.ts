import * as path from "path";
import * as tstl from "../../src";
import { normalizeSlashes } from "../../src/utils";

export function transpileFilesResult(rootNames: string[], options: tstl.CompilerOptions) {
    options.skipLibCheck = true;
    options.types = [];

    const emittedFiles: Array<{ name: string; text: string; writeByteOrderMark: boolean }> = [];
    const { diagnostics } = tstl.transpileFiles(rootNames, options, (fileName, text, writeByteOrderMark) => {
        const name = normalizeSlashes(path.relative(__dirname, fileName));
        emittedFiles.push({ name, text, writeByteOrderMark });
    });

    return { diagnostics, emittedFiles };
}
