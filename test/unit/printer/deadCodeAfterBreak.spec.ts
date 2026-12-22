import * as tstl from "../../../src";
import * as util from "../../util";

// In LuaJIT, break must be the last statement in a block.
// Any code after break is a syntax error (e.g. `while true do break; local b = 8 end`
// fails with "'end' expected near 'local'"), so TSTL strips dead code after break.

function expectNoDeadCode(builder: util.TestBuilder) {
    const lua = builder.getMainLuaCodeChunk();
    expect(lua).not.toContain("local b = 8");
}

const affectedVersions: Record<tstl.LuaTarget, ((builder: util.TestBuilder) => void) | boolean> = {
    [tstl.LuaTarget.LuaJIT]: builder => builder.tap(expectNoDeadCode).expectToMatchJsResult(),
};

util.testEachVersion(
    "for dead code after break",
    () => util.testFunction`
        let result = 0;
        for (let i = 0; i < 10; i++) { result = i; break; const b = 8; }
        return result;
    `,
    affectedVersions
);

util.testEachVersion(
    "for..in dead code after break",
    () => util.testFunction`
        let result = "";
        for (let a in {"a": 5, "b": 8}) { result = a; break; const b = 8; }
        return result;
    `,
    affectedVersions
);

util.testEachVersion(
    "for..of dead code after break",
    () => util.testFunction`
        let result = 0;
        for (let a of [1,2,4]) { result = a; break; const b = 8; }
        return result;
    `,
    affectedVersions
);

util.testEachVersion(
    "while dead code after break",
    () => util.testFunction`
        let result = "done";
        while (true) { break; const b = 8; }
        return result;
    `,
    affectedVersions
);

util.testEachVersion(
    "switch dead code after break",
    () => util.testFunction`
        let result = "none";
        switch ("abc" as string) {
            case "def":
                result = "def";
                break;
                let abc = 4;
            case "abc":
                result = "abc";
                break;
                let def = 6;
        }
        return result;
    `,
    affectedVersions
);

util.testEachVersion(
    "do-while dead code after break",
    () => util.testFunction`
        let result = "done";
        do { break; const b = 8; } while (true);
        return result;
    `,
    affectedVersions
);
