import fs from "fs-extra";
import { execFileSync } from "child_process";
import * as os from "os";
import * as path from "path";
import { locateConfigFile, parseConfigFileWithSystem } from "../../src/cli/tsconfig";
import { normalizeSlashes } from "../../src/utils";

const originalWorkingDirectory = process.cwd();
let temp = "";
beforeEach(() => {
    // Keep directory creation and chdir together so a late callback cannot change the next test's cwd.
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "tstl-test-"));
    process.chdir(temp);
});

afterEach(() => {
    process.chdir(originalWorkingDirectory);
    if (temp) {
        fs.removeSync(temp);
        temp = "";
    }
});

const locate = (project: string | undefined, fileNames: string[] = []) =>
    locateConfigFile({ errors: [], fileNames, options: { project } });

const normalize = (name: string) => normalizeSlashes(fs.realpathSync(path.resolve(temp, name)));

test("compiling a clean project creates nested output directories", () => {
    fs.writeJsonSync("tsconfig.json", { compilerOptions: { outDir: "build/lua" } });
    fs.writeFileSync("main.ts", "export const answer = 42;");

    execFileSync(process.execPath, [path.join(__dirname, "../../dist/tstl.js"), "-p", "tsconfig.json"], {
        timeout: 30000,
    });
    expect(fs.readFileSync("build/lua/main.lua", "utf8")).toContain("42");
});

describe("specified", () => {
    for (const separator of process.platform === "win32" ? ["/", "\\"] : ["/"]) {
        for (const pointsTo of ["file", "directory"] as const) {
            const findAndExpect = (project: string, expected: string) => {
                project = project.replace(/[\\/]/g, separator);
                if (pointsTo === "directory") {
                    project = path.dirname(project);
                }

                expect(locate(project)).toBe(normalize(expected));
            };

            test(`relative to ${pointsTo} separated with '${separator}'`, async () => {
                await fs.outputFile("tsconfig.json", "");
                await fs.mkdir("src");
                process.chdir("src");
                findAndExpect("../tsconfig.json", "tsconfig.json");
            });

            test(`absolute to ${pointsTo} separated with '${separator}'`, async () => {
                await fs.outputFile("tsconfig.json", "");
                findAndExpect(path.resolve("tsconfig.json"), "tsconfig.json");
            });
        }
    }

    test.each(["", ".", "./"])("current directory (%p)", async () => {
        await fs.outputFile("tsconfig.json", "");
        expect(locate(".")).toBe(normalize("tsconfig.json"));
    });
});

describe("inferred", () => {
    test("in current directory", async () => {
        await fs.outputFile("tsconfig.json", "");
        expect(locate(undefined)).toBe(normalize("tsconfig.json"));
    });

    test("in parent directory", async () => {
        await fs.outputFile("tsconfig.json", "");
        await fs.mkdir("src");
        process.chdir("src");
        expect(locate(undefined)).toBe(normalize("tsconfig.json"));
    });

    test("not found", () => {
        expect(locate(undefined)).toBeUndefined();
    });

    test("does not attempt when has files", async () => {
        await fs.outputFile("tsconfig.json", "");
        expect(locate(undefined, [""])).toBeUndefined();
    });
});

describe("errors", () => {
    test("specified file does not exist", () => {
        expect([locate("tsconfig.json")]).toHaveDiagnostics();
    });

    test("specified directory does not exist", () => {
        expect([locate("project")]).toHaveDiagnostics();
    });

    test("cannot be mixed", async () => {
        await fs.outputFile("tsconfig.json", "");
        expect([locate("tsconfig.json", [""])]).toHaveDiagnostics();
    });
});

describe("tsconfig extends", () => {
    test("correctly merges extended tsconfig files", () => {
        const parsedConfig = parseConfigFileWithSystem(path.join(__dirname, "tsconfig", "tsconfig.json"));
        expect(parsedConfig.options).toMatchObject({ luaTarget: "JIT", noHeader: true });
    });

    test("can handle multiple extends", () => {
        const parsedConfig = parseConfigFileWithSystem(path.join(__dirname, "tsconfig", "tsconfig.multi-extends.json"));
        expect(parsedConfig.options).toMatchObject({ luaTarget: "JIT", sourceMapTraceback: true });
    });

    test("can handle cycles in configs", () => {
        const parsedConfig = parseConfigFileWithSystem(path.join(__dirname, "tsconfig", "tsconfig-cycle1.json"));
        expect(parsedConfig.options).toMatchObject({ luaTarget: "JIT" });
    });

    test("can handle tsconfig files with comments", () => {
        const parsedConfig = parseConfigFileWithSystem(path.join(__dirname, "tsconfig", "tsconfig.with-comments.json"));
        expect(parsedConfig.options).toMatchObject({ luaTarget: "JIT" });
    });
});
