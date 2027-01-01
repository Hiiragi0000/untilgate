---
name: write-criteria
description: Draft acceptance criteria for a coding task as quality.json, before implementation starts. Use when the user wants work verified before it is called done.
---
Draft `quality.json` in the project root from the user's goal, in this format. Leave `package.json` out of `protect`: the scripts the checks run are locked without it, and listing it also refuses ordinary changes such as a new dependency.

```json
{
  "version": 1,
  "protect": ["test/add.test.js"],
  "criteria": [
    { "id": "adds", "text": "Adds two numbers", "run": ["npm", "test"] },
    { "id": "looks-right", "text": "The page looks right", "manual": true }
  ]
}
```

- Give every requirement one entry in `criteria`, with a `run` command that exercises the real behaviour and exits non-zero when it is wrong.
- When no command can decide it, set `"manual": true` instead. It is then reported as unverified, never as passed.
- List files that decide the verdict (tests, their helpers and fixtures, check scripts) in `protect`. They are locked as they are at approval: one that is written later counts as a change, and the user has to approve again.
- When the goal is about a running app, a criterion can name a check file in place of `run`: `"web": "checks/add.mjs"` to use it in a browser with Playwright, or `"api": "checks/kept.mjs"` over HTTP. Say how it runs at the top level, `"app": { "build": ["npm", "run", "build"], "start": ["npm", "start"] }` (`build` is optional); it gets a free port as `PORT`. The file exports `default async ({ page, shot, url, restart }) => {}` and throws when the behaviour is wrong. `page` and `shot("name")`, a screenshot, exist for `web` only. `restart()` restarts the app, to see what survives. These files are protected without being listed.
- Optional top-level `"image"`: a container image that holds every tool the checks run, such as `"node:22"`. If it is on this machine, the checks run in it without network.
- Show the user the draft. Only they can approve it, by sending `approve criteria` as a message (`approve criteria again` for a changed version).
