import { execFileSync } from "child_process";
import { createRequire } from "module";
import * as path from "path";

test("tstl reports its own version when run outside the package root", () => {
    const { version } = createRequire(__filename)("../../package.json");
    const cli = path.resolve(__dirname, "../../dist/tstl.js");
    const output = execFileSync(process.execPath, [cli, "--version"], { cwd: __dirname, encoding: "utf8" });
    expect(output.trim()).toBe(`Version ${version}`);
});
