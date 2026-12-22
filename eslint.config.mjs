import eslintPluginJest from "eslint-plugin-jest";

// TypeScript 7 owns parsing and type-checking of .ts sources. ESLint is kept
// for JavaScript configuration and Jest helper files.
export default [
    { ignores: ["**/*.ts", "**/*.tsx", "dist/**", "node_modules/**"] },
    { files: ["**/*.js", "**/*.mjs", "**/*.cjs"], ...eslintPluginJest.configs["flat/recommended"] },
];
