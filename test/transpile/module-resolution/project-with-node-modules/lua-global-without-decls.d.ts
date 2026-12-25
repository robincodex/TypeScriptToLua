/** @noSelfInFile */
declare module "lua-global-without-decls" {}
declare module "lua-global-without-decls/baz" {}

declare function fooGlobalWithoutDecls(): string;
declare function barGlobalWithoutDecls(param: string): string;
declare function bazGlobalWithoutDecls(): string;
