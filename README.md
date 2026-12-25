<div align="center">
    <img src="https://raw.githubusercontent.com/robincodex/TypeScriptToLua/robin/logo-hq.png" alt="TypeScriptToLua" width="256" />
    <h1>
        <p>TypeScriptToLua</p>
        <a href="https://github.com/robincodex/TypeScriptToLua/actions/workflows/ci.yml"><img alt="robin CI" src="https://github.com/robincodex/TypeScriptToLua/actions/workflows/ci.yml/badge.svg?branch=robin" /></a>
        <a href="https://github.com/robincodex/TypeScriptToLua/actions/workflows/release.yml"><img alt="robin release workflow" src="https://github.com/robincodex/TypeScriptToLua/actions/workflows/release.yml/badge.svg?branch=robin" /></a>
        <a href="https://discord.gg/BWAq58Y"><img alt="Chat with us!" src="https://img.shields.io/discord/515854149821267971.svg?colorB=7581dc&logo=discord&logoColor=white"></a>
    </h1>
    <a href="https://typescripttolua.github.io/" target="_blank">Upstream documentation</a>
    |
    <a href="https://typescripttolua.github.io/play/" target="_blank">Upstream playground</a>
    |
    <a href="https://github.com/robincodex/TypeScriptToLua/releases">Releases</a>
    |
    <a href="https://github.com/robincodex/TypeScriptToLua/blob/robin/CONTRIBUTING.md">Contribution guidelines</a>
</div>

---

The `robin` branch of this fork uses TypeScript 7.1.2 and targets LuaJIT exclusively.

Use TypeScript declaration files to describe existing LuaJIT APIs and work with familiar [tooling] such as [ESLint], [Prettier], [Visual Studio Code] and [WebStorm].

[tooling]: https://typescripttolua.github.io/docs/editor-support
[eslint]: https://eslint.org/
[prettier]: https://prettier.io/
[visual studio code]: https://code.visualstudio.com/
[webstorm]: https://www.jetbrains.com/webstorm/

## Getting Started

Use Node.js 26 to match CI. Install the exact revision you want from [npm](https://www.npmjs.com/package/@robincode/typescript-to-lua).

```bash
npm install -D --save-exact typescript@7.1.2 @robincode/typescript-to-lua@1.37.6-v2
npx tstl --version
```

You can also download a `.tgz` asset from [GitHub Releases](https://github.com/robincodex/TypeScriptToLua/releases) and install it from your project directory. Use the filename from the release you chose.

```bash
npm install -D --save-exact typescript@7.1.2 ./robincode-typescript-to-lua-1.37.6-v2.tgz
npx tstl --version
```

## Running CI and publishing a release

[CI](https://github.com/robincodex/TypeScriptToLua/actions/workflows/ci.yml) builds and tests pushes and pull requests targeting `robin` on Linux and Windows. Linux also runs the LuaJIT benchmarks.

1. Open [Actions → Release](https://github.com/robincodex/TypeScriptToLua/actions/workflows/release.yml), choose **Run workflow** and select `robin`.
2. Choose `github` for a GitHub Release, `npm` to stage a public package for review, or `both` to use the same tarball for both destinations. Check `dry_run` to verify the package without publishing or staging it.
3. Start the run. After CI passes, the workflow installs the tarball in a new project, compiles a sample and runs it with LuaJIT. The `robin-package` artifact remains available for seven days, including for dry runs.
4. For npm, review the exact version under **Staged Packages** on npmjs.com and approve it with two-factor authentication. Approval publishes the version with the `latest` tag.

The npm trusted publisher uses the `npm` environment and the `release.yml` workflow in `robincodex/TypeScriptToLua`. Only the staging job receives OIDC permissions.

## Versioning

The version in `package.json` combines the upstream version and the fork revision. For example, `1.37.6-v2` is the second revision based on upstream `1.37.6`. The CLI, tarball and GitHub release tag use that exact version. Dry runs and retries keep the same version. Publishing an existing tag fails.

For the next revision, run `npm version 1.37.6-v3 --no-git-tag-version` and commit both `package.json` and `package-lock.json` before starting the release workflow. When adopting a new upstream version, restart the revision at `v1`, for example `1.37.7-v1`.
