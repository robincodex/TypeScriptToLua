import { execFileSync } from "child_process";
import { createRequire } from "module";
import * as path from "path";

const packageRequire = createRequire(__filename);
const { version } = packageRequire("../../package.json");

test("the package and lockfile use the same upstream version and fork revision", () => {
    const lockfile = packageRequire("../../package-lock.json");
    expect(version).toMatch(/^\d+\.\d+\.\d+-v[1-9]\d*$/);
    expect(lockfile.version).toBe(version);
    expect(lockfile.packages[""].version).toBe(version);
});

test("tstl reports its own version when run outside the package root", () => {
    const cli = path.resolve(__dirname, "../../dist/tstl.js");
    const output = execFileSync(process.execPath, [cli, "--version"], { cwd: __dirname, encoding: "utf8" });
    expect(output.trim()).toBe(`Version ${version}`);
});
