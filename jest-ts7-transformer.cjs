const { API, ModuleKind, ScriptTarget } = require("typescript/sync");
const api = new API();

module.exports = {
    process(sourceText, sourcePath) {
        const result = api.transpileModule(sourceText, {
            fileName: sourcePath,
            compilerOptions: {
                module: ModuleKind.ESNext,
                target: ScriptTarget.ES2017,
                sourceMap: false,
                jsx: 4,
            },
        });
        const esmPreamble = [
            'import { fileURLToPath as __tstlFileURLToPath } from "url";',
            'import { dirname as __tstlDirname } from "path";',
            "const __filename = __tstlFileURLToPath(import.meta.url);",
            "const __dirname = __tstlDirname(__filename);",
        ].join("\n");
        return { code: `${esmPreamble}\n${result.outputText}` };
    },
};
