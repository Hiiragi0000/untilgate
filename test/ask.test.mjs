// The words that go to Claude with every message. It needs no Node.js, so it is run here the way Claude Code runs it: by a shell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const { command } = JSON.parse(read("plugin/hooks/hooks.json")).hooks.UserPromptSubmit.flatMap((h) => h.hooks).find((h) => !h.args);
const shells = process.platform === "win32" ? [["C:\\Program Files\\Git\\bin\\bash.exe", "-c"], [join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-Command"]] : [["/bin/sh", "-c"], ["/bin/bash", "-c"]];
const said = shells.map(([shell, ...args]) => { const r = spawnSync(shell, [...args, command], { input: JSON.stringify({ prompt: "家計簿を作って" }), encoding: "utf8" }); assert.equal(r.status, 0, `${shell}: ${r.error ?? r.stderr}`); assert.equal(r.stderr, "", shell); return JSON.parse(r.stdout); });

test("Claude is told to ask what only the user can know, and the person sees nothing of it", () => {
  for (const o of said) {
    assert.deepEqual(Object.keys(o), ["hookSpecificOutput"]); // a systemMessage would show up in the conversation
    assert.equal(o.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.match(o.hookSpecificOutput.additionalContext, /AskUserQuestion or, where that is missing, [^]*If nobody can answer, decide/);
  }
});
test("every README quotes the sentence as it is sent", () => {
  for (const p of ["README.md", "plugin/README.md", "docs/ja/README.md"]) assert.ok(read(p).split(/\r?\n/).includes(`> ${said[0].hookSpecificOutput.additionalContext}`), p);
});
