// LuaJIT exposes unpack as a global and does not provide table.unpack.
// Accessing it through _G keeps the generated name stable and avoids the
// identifier sanitizer rewriting the global into a local placeholder.
export const __TS__Unpack: (list: any, i?: number, j?: number) => LuaMultiReturn<any[]> = ((table as any).unpack ||
    (_G as any).unpack) as (list: any, i?: number, j?: number) => LuaMultiReturn<any[]>;
