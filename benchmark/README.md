## TSTL Benchmarks

These benchmarks are written in typescript and transpiled to lua by using tstl.

### Memory benchmarks

To add a new benchmark add a new file to `memory_benchmarks`
and **default** export a function with the following type: `() => void`.
To prevent the benchmark from reporting "useful" results of your benchmark function as garbage, simply return the result.
The memory used by the returned result won't count towards the total garbage amount.

For example (memory_benchmarks/my_benchmark.ts):

```ts
export default function myBenchmark() {
  const n = 123;
  const result = [];
  for (let i = 0; i < n; i++) {
    // Do something memory instensive
  }
  return result; // Return results so they wont be counted as garbage
}
```

**Goal**

The goal of memory benchmarks is to track how much (memory) `"garbage"` is created by tstl.
For that reason garbage collection is disabled in the benchmarks.

You can force the creation of `"garbage"` by creating a lot of anonymous functions or temporary tables (see [lua-users.org](http://lua-users.org/wiki/OptimisingGarbageCollection) for more information).

To avoid crashes in the CI your benchmark should not use more than 500MB of memory.

### Runtime benchmarks

To add a new runtime benchmark (execution time), add a new file to `runtime_benchmarks` and **default** export a function with the following type: `() => void`.

### Running locally

After running `npm ci` and `npm run build` in the repository root, run these commands from `benchmark/` with LuaJIT on your PATH.

```sh
node ../dist/tstl.js -p tsconfig.jit.json
cd dist
luajit -- run.lua baseline.json
```

After changing the compiler, rebuild it and recompile the benchmarks. From `benchmark/dist/`, run `luajit -- run.lua updated.json baseline.json result.md` to save the comparison as JSON and Markdown.

The Linux CI job uploads the raw results as the `luajit-benchmarks` artifact.
