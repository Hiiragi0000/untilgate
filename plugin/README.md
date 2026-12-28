# UntilGate

A Claude Code plugin that checks agreed acceptance criteria before work is called done. **Early prototype, not released.**

1. Claude drafts `quality.json` from your goal.
2. You send `approve criteria`. The approved copy is stored outside the project.
3. When Claude tries to finish, every criterion runs. Failures go back to Claude with the output, up to three times.

| Verdict | Meaning |
|---|---|
| passed | Every criterion ran and succeeded |
| failed | A criterion failed, or something approved has changed: the criteria, a protected file, or package scripts and settings |
| blocked | The environment could not run a check |
| unverified | A person still has to look |

Only `passed` counts as done. Each check has 60 seconds. For a longer one, set `"timeoutMs"` in its criterion. When Claude finishes, all checks together have 570 seconds. There is no such limit in CI or on the command line.

## Install

You need Node.js 22 or later, and Claude Code 2.1.275 or later. Without Node.js on the PATH, Claude Code refuses every edit and command while the plugin is enabled. In Claude Code, send:

    /plugin install untilgate --marketplace Hiiragi0000/untilgate

## In CI

    node plugin/src/cli.mjs check --base <commit the change would be merged into>

Run it on the merge result. The criteria, protected files and package scripts are read from the target commit, so a change cannot relax its own checks: it fails if it differs from them. The result says whether it was made locally or in CI (`evidence.source`). That label is not a proof; the CI run it links to is.

The [README of the repository](https://github.com/Hiiragi0000/untilgate#in-ci) has an example for GitHub Actions.

- The summary names changed files that a check or its script names but nobody protected (not tests that a runner finds by itself), protected files that do not exist, and a folder that is not exactly the commit that was checked.
- Exit codes: 0 passed, 1 failed, 2 could not start, 130 interrupted, 3 blocked, 4 unverified. A `manual` criterion therefore never lets CI pass by itself.
- An intended change to the criteria also fails here, and needs a person to review and merge it.
- The workflow, this program and the target commit must come from a place the change cannot edit. Give the job no secrets, and run the check as its last step.
- Records of `web` and `api` checks go to `RUNNER_TEMP`, or without it to the plugin's data folder.
- It does not stop code written to deceive its own tests, such as code that ends the test process with success. Review is still needed.

## Known gaps

- When a check uses npm, pnpm, yarn, bun or `node --run`, directly or through a script or Makefile that its command names, where the call is written out such as `npm test`, the `scripts` in `package.json` are locked at approval, so changing one needs `approve criteria again`. Adding a script does not, unless npm runs it by itself, such as `pretest` or `prepare`, a file with such a call contains its name, or a locked script uses patterns, variables or a task runner such as turbo. Settings files that can replace what those tools run (such as `.npmrc`, `.yarnrc.yml` and `pnpm-workspace.yaml`) and the package's `name`, `workspaces` and settings of known test runners (such as `jest`) are locked too, and those above the project when a check can leave its folder, such as with `..`. Not locked are the scripts of a sibling package that a check reaches with `--filter` or `--workspace`, and settings of test runners in files of their own. A dependency can still be replaced, including the test runner. Other files a check reads are locked only if listed in `protect`. Approval names the ones it can see.
- Checks run in a container without network when `quality.json` names an `image` that is already on this machine and Docker Engine or Podman can use it. Otherwise they run directly on your machine and the result says `Isolation: none` with the reason. In that case use it only on code you trust.
- `web` and `api` checks always run directly on your machine, also when `image` is set, and the result then says `Isolation: none`.
- Line ends (LF or CRLF) are not a difference in JavaScript, TypeScript, JSON, Python, YAML and TOML files, because Git for Windows can change them when you switch branches. In any other protected file they are, since a shell script can do something else with CRLF. Keep those the same with `.gitattributes`, such as `*.sh text eol=lf`.
- A container can still write to the repository folder, except its own `.git`, if that was there before and is not a link. In a submodule, the repository around it can only be read. In a git worktree, the `.git` of the main repository can be read. When `.git` leads to any other folder outside the repository, git does not work in the container. It does not receive your environment variables. An image tag can be rebuilt locally after approval; name the image by digest to rule that out.
- An approval belongs to one folder. In another git worktree or a copy of the project nothing is checked until the criteria are approved there. When a session moves to another worktree, the result is `NOT VERIFIED`.
- What a command leaves running is stopped 2 seconds after the command ends, except on Windows, and unless it detached itself, such as a daemon or a container. To give a check a server, use [`app`](https://github.com/Hiiragi0000/untilgate#web-apps-and-api-servers).
- Results are reused only while the project's git content is unchanged. Changes outside it, such as a database or an ignored file, are not noticed until the next change or CI run.
- A test command that finds no tests and still ends with 0 counts as passed.
- In CI, files inside a git submodule cannot be compared, so a criterion that protects one fails there.
- The guard against self-approval matches command text and can be bypassed. The check in CI is the authority, once the target branch requires it.
- In small trials (three tasks, seven runs with and seven without earlier versions of the plugin), every run passed every required check. With the plugin the work took about 1.5 to 2.9 times as long and cost about 1.5 to 2.1 times as much. These trials cannot show whether the plugin improves quality.

## License

[Apache License 2.0](LICENSE). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

[日本語の説明](../docs/ja/README.md)
