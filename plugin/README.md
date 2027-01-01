# UntilGate

A Claude Code plugin for people who hand work to Claude and want to find it right when they come back. Install it and go on as before:

- **Before the work**, Claude asks what only you can know.
- **After the work**, in auto mode, when you have not written for 10 minutes, fresh agents use the result the way its users will, and Claude fixes what goes wrong.

If you want, it also checks agreed acceptance criteria before work is called done. **Early prototype, not released.**

## Before the work: questions

With every message you send, Claude also gets this sentence:

> If something that only the user can know would make them send the finished work back, ask it now, at most four questions: with AskUserQuestion or, where that is missing, with what this session has for asking the user. If nobody can answer, decide it yourself and say what you decided.

There is nothing to set up. When your request leaves open something that would make you send the result back, Claude usually asks up to four questions with answers to choose from, and then starts. Small requests normally start without a question. Where Claude cannot ask, as with plain `claude -p`, it is told to decide and say what it decided.

The sentence also goes along when a scheduled task or `/loop` runs, or when a background agent reports. Claude can ask there too, and a question waits until you answer.

| Measured with small projects | Without the sentence | With it |
|---|---|---|
| Problems the owner would send back, in 20 finished works each | 34 | 18 |
| The same, in an earlier experiment with 64 finished works each | 120 | 63 |
| Vague requests at which Claude Code asked | 3 of 20 | 39 of 40 |
| Small everyday requests at which Claude Code asked | not measured | 0 of 26 |

Measured in December 2026. In the first two rows, Claude also played the owner and judged the results. The first row is Claude Code with this plugin on ten small tasks: with the sentence it took about 20% (Opus) to 47% (Sonnet) longer and cost about 13% to 23% more. The sentence has since been extended for sessions without AskUserQuestion. In the second row the questions were a step of their own and the sentence was an earlier version. How much it helps real people, or in large projects, is not known yet.

You can also put the sentence into your own `~/.claude/CLAUDE.md` instead. With the plugin you do not have to keep it there yourself, and a newer wording arrives when you update the plugin.

## After the work: a check while you are away

This runs only in auto mode or `bypassPermissions`, because elsewhere its agents would wait for a permission that nobody is there to give. The terminal shows `auto mode on` below the input (Shift+Tab changes it), and in the desktop app you choose Auto under the prompt box. What counts is the mode at the moment Claude finishes. Nothing else needs setting up.

When Claude has finished and you have not written in that session for 10 minutes, Claude starts three agents that know what you asked for but not how it was made. They are told to work in a copy of the project and to do with the result what its users would do over several weeks. One looks above all at amounts and dates, one at people and records, one at screens, commands and files. Claude makes sure that each problem is real and fixes it. A fourth agent then compares the result with the one before the fixes, because fixes bring new problems, and Claude repairs what it finds. At the end it tells you in a few lines what it fixed and what is left for you. It is told not to commit, push or deploy the fixes, so you can look at them first.

In the terminal the check begins with the line `Stop hook feedback`. After a piece of writing or a small edit, Claude only says that there was nothing to check. You can write at any time.

In a cloud session, such as a thread of Claude Code Projects, the wait is 3 minutes, because the machine there stops a few minutes after Claude does. This has not been tried in a real cloud session yet.

It happens once after what you asked for, and again only when you have written something new. It does not happen

- when no file in the project folder has changed since you asked (folders such as `dist`, `build` and `node_modules` do not count)
- while its agents still work, or when scheduled tasks are set in the session
- when you close the session before the 10 minutes are over, or go on in another conversation with `/clear`, `/branch` or `/resume` (the time in which the computer sleeps does not count)
- in runs of `claude -p` and the Agent SDK, which would stay open for the whole wait

It removes some of the faults, not all: about a third of the known ones in a trial. In that trial, in December 2026, agents went through the same steps without the installed plugin, on eight small programs that Claude had built in ten requests each. Claude also looked for the faults and judged them. New ones were counted by one search per program, so there are probably more.

| Faults in the eight programs | Before the check | After it |
|---|---|---|
| Known beforehand | 206 | 136 |
| New ones, brought in by the fixes | | 22 (36 without the fourth agent) |

In two trials with the plugin in Claude Code itself, on small programs made in four requests each, 43 faults became about 28, and no new one was found. The check took 13 minutes with Sonnet and 29 minutes with Opus, and the whole work cost 2.7 times as much with it. How much it helps in real use, or in large projects, is not known yet.

To turn this check off and keep the questions, put this into `~/.claude/settings.json`. Another number is another wait in seconds, up to 3600.

```json
{ "env": { "UNTILGATE_AWAY_SECONDS": "0" } }
```

## Before work is called done: acceptance criteria (optional)

Criteria are not checked, and do not send Claude back to work, until you approve them. Until then this part only refuses commands and edits that touch the plugin's own records, and every edit and command if Node.js is missing.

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

You need Node.js 22 or later, and Claude Code 2.1.295 or later. Without Node.js on the PATH, Claude Code refuses every edit and command while the plugin is enabled. In Claude Code in the terminal, send this. The desktop app on the same computer then has it too.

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

- When a check uses npm, pnpm, yarn, bun or `node --run`, directly or through a script or Makefile that its command names, where the call is written out such as `npm test`, the `scripts` in `package.json` are locked at approval, so changing one needs `approve criteria again`. Adding a script does not, unless npm runs it by itself, such as `pretest` or `prepare`, a file with such a call contains its name, or a locked script uses patterns, variables or a task runner such as turbo. Settings files that can replace what those tools run (such as `.npmrc`, `.yarnrc.yml` and `pnpm-workspace.yaml`) and the package's `name`, `workspaces` and settings of known test runners (such as `jest`) are locked too, and those above the project when a check can leave its folder, such as with `..`. Not locked are the scripts of a sibling package that a check reaches with `--filter` or `--workspace`, and settings of test runners in files of their own. A dependency can still be replaced, including the test runner. Other files a check reads are locked only if listed in `protect`. Approval names the ones it can see, and the check in CI those of them that changed: files that a command names, and helpers, samples and snapshots in a test folder that a protected JavaScript, TypeScript or Python test loads. A change to one of those does not stop a pass, so list the helpers of your tests too.
- Checks run in a container without network when `quality.json` names an `image` that is already on this machine and Docker Engine or Podman can use it. Otherwise they run directly on your machine and the result says `Isolation: none` with the reason. In that case use it only on code you trust.
- `web` and `api` checks always run directly on your machine, also when `image` is set, and the result then says `Isolation: none`.
- Line ends (LF or CRLF) are not a difference in JavaScript, TypeScript, JSON, Python, YAML and TOML files, because Git for Windows can change them when you switch branches. In any other protected file they are, since a shell script can do something else with CRLF. Keep those the same with `.gitattributes`, such as `*.sh text eol=lf`.
- A container can still write to the repository folder, except its own `.git`, if that was there before and is not a link. In a submodule, the repository around it can only be read. In a git worktree, the `.git` of the main repository can be read. When `.git` leads to any other folder outside the repository, git does not work in the container. It does not receive your environment variables. An image tag can be rebuilt locally after approval; name the image by digest to rule that out.
- An approval belongs to one folder. In another git worktree or a copy of the project nothing is checked until the criteria are approved there. When a session moves to another worktree, the result is `NOT VERIFIED`.
- What a command leaves running is stopped 2 seconds after the command ends, except on Windows, and unless it detached itself, such as a daemon or a container. To give a check a server, use [`app`](https://github.com/Hiiragi0000/untilgate#web-apps-and-api-servers).
- Results are reused only while the project's git content is unchanged. Changes outside it, such as a database or an ignored file, are not noticed until the next change or CI run.
- A criterion passes when its command ends with 0. Whether the command tests what the text of the criterion says is not checked, and a test command that finds no tests and still ends with 0 counts as passed.
- In CI, files inside a git submodule cannot be compared, so a criterion that protects one fails there.
- The guard against self-approval matches command text and can be bypassed. The check in CI is the authority, once the target branch requires it.
- In small trials of the acceptance criteria, before the questions were added (three tasks, seven runs with and seven without), every run passed every required check. With the criteria the work took about 1.5 to 2.9 times as long and cost about 1.5 to 2.1 times as much. These trials cannot show whether the criteria improve quality.

## License

[Apache License 2.0](LICENSE). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

[日本語の説明](../docs/ja/README.md)
