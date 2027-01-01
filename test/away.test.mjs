// The check after the work: it wakes Claude only when the user stays away after real work, and once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const root = new URL("../plugin/", import.meta.url), hook = fileURLToPath(new URL("src/away-hook.mjs", root));
const place = () => { const d = mkdtempSync(join(tmpdir(), "away-")), p = join(d, "project"); mkdirSync(p); return { d, p, t: join(d, "t.jsonl"), data: join(d, "data") }; };
const line = (o, e) => appendFileSync(o.t, JSON.stringify({ timestamp: new Date().toISOString(), ...e }) + "\n");
const says = (o, content, more = {}) => line(o, { type: "user", message: { role: "user", content }, ...more });
const wrote = (o, more = {}) => says(o, [{ type: "tool_result", content: "ok" }], { toolUseResult: { type: "create" }, ...more });
const work = (o, f = "app.js", at = o.p) => { mkdirSync(join(at, f, ".."), { recursive: true }); writeFileSync(join(at, f), `${Math.random()}`); wrote(o); };
const run = (o, more = {}, during, wait = "1.5", env = {}) => new Promise((ok) => { const c = spawn(process.execPath, [hook], { env: { ...process.env, CLAUDE_PLUGIN_DATA: o.data, CLAUDE_PROJECT_DIR: o.p, UNTILGATE_AWAY_SECONDS: wait, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1", ...env } }); let err = ""; c.stderr.on("data", (x) => (err += x)); c.on("close", (code) => ok({ code, err })); c.stdin.end(JSON.stringify({ session_id: "s1", transcript_path: o.t, cwd: o.p, permission_mode: "auto", background_tasks: [], session_crons: [], ...more })); during?.(c); });
const quiet = async (o, why, more, env) => { const r = await run(o, more, undefined, "0.2", env); assert.equal(r.code, 0, why); assert.equal(r.err, "", why); };
const wakes = async (o, why, more, env) => { const r = await run(o, more, undefined, "0.2", env); assert.equal(r.code, 2, `${why}: ${r.err}`); says(o, `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\n${r.err}</system-reminder>`, { origin: { kind: "task-notification" } }); line(o, { type: "api-request-blob", timestamp: undefined, message: { role: "user", content: r.err } }); await sleep(5); return r.err; };
const gone = (...all) => all.forEach((o) => rmSync(o.d, { recursive: true, force: true }));

test("Claude Code runs it in the background, long enough, and finds the agent that it names", () => {
  const { hooks } = JSON.parse(readFileSync(new URL("hooks/hooks.json", root), "utf8")), [h, s] = ["Stop", "SessionStart"].map((n) => hooks[n].flatMap((x) => x.hooks).find((x) => x.args?.[0].endsWith("/src/away-hook.mjs")));
  assert.equal(h.asyncRewake, true); assert.ok(h.timeout > 3700, "the longest wait is 3600 seconds"); assert.ok(s && !s.asyncRewake);
  assert.match(readFileSync(new URL("agents/first-user.md", root), "utf8"), /^name: first-user$/m);
});
test("after work, when the user stays away, Claude is woken once", async () => {
  const o = place(); says(o, "家計簿を作って"); work(o);
  assert.match(await wakes(o), /three untilgate:first-user agents[^]*one more untilgate:first-user agent/);
  work(o); await quiet(o, "its own fixes do not start another round");
  says(o, "<task-notification>done</task-notification>", { origin: { kind: "task-notification" } }); work(o); await quiet(o, "a report of an agent is not a request");
  says(o, "カテゴリも付けて"); work(o, "src/categories.js"); assert.match(await wakes(o), /since the last check/);
  const branch = { ...o, t: join(o.d, "branch.jsonl") }; copyFileSync(o.t, branch.t); says(branch, "409って何?"); wrote(branch); await quiet(branch, "a branch knows that its work has been checked", { session_id: "s2" });
  says(branch, "検索も付けて"); work(branch); await wakes(branch, "new work in the branch", { session_id: "s2" });
  gone(o);
});
test("whatever way the user asks, it counts", async () => {
  for (const ask of [(o) => says(o, "<command-message>foo</command-message>", { origin: { kind: "human" } }), (o) => says(o, "<pasted_content>仕様</pasted_content>", { origin: { kind: "human" } }), (o) => says(o, [{ type: "text", text: "家計簿を作って" }]),
    (o) => line(o, { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" } } }), (o) => line(o, { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt" } }), (o) => says(o, "<command-message>foo</command-message>"), (o) => says(o, [{ type: "tool_result", content: "" }], { toolUseResult: { answers: { "端数は?": "切り上げ" } } })]) { const o = place(); ask(o); work(o); await wakes(o, String(ask)); gone(o); }
  for (const e of [{ isMeta: true }, { isCompactSummary: true }, { isSidechain: true }]) { const o = place(); says(o, "x", e); work(o); await quiet(o, JSON.stringify(e)); gone(o); }
  const o = place(); says(o, "<local-command-stdout></local-command-stdout>"); for (const commandMode of ["prompt", "task-notification"]) line(o, { type: "attachment", attachment: { type: "queued_command", commandMode, origin: { kind: "task-notification" } } }); line(o, { type: "attachment", attachment: { type: "queued_command", commandMode: "task-notification" } }); line(o, { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", isMeta: true } }); says(o, "<task-notification>done</task-notification>"); work(o); await quiet(o, "none is from the user"); gone(o);
});
test("in Claude Code Projects a request that the project's chat hands on counts", async () => {
  const origin = { kind: "task-notification", subkind: "projects-relay" };
  for (const ask of [(o) => says(o, '<relay from="coordinator">家計簿を作って</relay>', { isMeta: true, origin }), (o) => line(o, { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", isMeta: true, origin } })]) { const o = place(); ask(o); work(o); await wakes(o, String(ask)); gone(o); }
});
test("in the cloud the wait ends before the machine stops", async () => {
  const fast = `--import=data:text/javascript,${encodeURIComponent('import t from "node:timers/promises"; import { syncBuiltinESMExports as s } from "node:module"; t.setTimeout = async () => {}; s();')}`; // a clock that does not wait
  for (const [CLAUDE_CODE_REMOTE, minutes] of [["true", 3], [undefined, 10]]) { const o = place(); says(o, "家計簿を作って"); work(o); const r = await run(o, {}, undefined, "", { CLAUDE_CODE_REMOTE, NODE_OPTIONS: fast }); assert.equal(r.code, 2, r.err); assert.match(r.err, new RegExp(`for ${minutes} minutes`)); gone(o); }
});
test("nothing happens after talk, or while something still works", async () => {
  const o = place(); work(o); await sleep(60); says(o, "409って何?"); await quiet(o, "nothing was done");
  writeFileSync(join(o.p, "dev.log"), "1"); await quiet(o, "a file that Claude did not write");
  wrote(o); rmSync(join(o.p, "dev.log")); work(o, "node_modules/x.js"); await quiet(o, "no file of the project has changed");
  work(o); for (const type of ["subagent", "workflow", "monitor"]) await quiet(o, type, { background_tasks: [{ type }] });
  await quiet(o, "a session that works by itself", { session_crons: [{}] });
  await wakes(o, "a server that runs on is no work", { background_tasks: [{ type: "shell" }] });
  gone(o);
});
test("only the user or Claude ends the wait", async () => {
  const o = place(); says(o, "家計簿を作って"); work(o);
  const during = (f) => { let t; return [() => { t = setTimeout(f, 2500); }, () => clearTimeout(t)]; };
  for (const f of [() => says(o, "ありがとう"), () => line(o, { type: "assistant", message: { content: [] } })]) { const [go, stop] = during(f); assert.equal((await run(o, {}, go, "5")).code, 0); stop(); }
  const [go, stop] = during(() => { line(o, { type: "system", subtype: "away_summary", content: "家計簿を作った" }); line(o, { type: "system", subtype: "stop_hook_summary" }); says(o, "<command-name>/rename</command-name>", { isMeta: true }); });
  assert.equal((await run(o, {}, go, "5")).code, 2, "the recap comes after three minutes, the result of the acceptance checks later still"); stop(); gone(o);
});
test("after /clear, /branch or /resume the wait of the old conversation ends", async () => {
  const o = place(), show = (session_id) => run(o, { hook_event_name: "SessionStart", session_id, permission_mode: undefined }); says(o, "家計簿を作って"); work(o);
  assert.deepEqual(await show("s1"), { code: 0, err: "" }); let t;
  assert.equal((await run(o, {}, () => { t = setTimeout(() => show("s2"), 2000); }, "5")).code, 0); clearTimeout(t);
  await wakes(o, "in the conversation that is shown", { session_id: "s2" }); gone(o);
});
test("0 turns it off, and what is no number does not", async () => {
  const o = place(); says(o, "家計簿を作って"); work(o); assert.equal((await run(o, {}, undefined, "0")).code, 0);
  let c; const r = run(o, {}, (x) => { c = x; }, "10m"), t = await Promise.race([r, sleep(4000)]); assert.equal(t, undefined, "it waits"); c.kill(); await r; gone(o);
});
test("a run that nobody watches is not kept open, and no agent is sent where it would wait for a permission", async () => {
  const o = place(); says(o, "家計簿を作って"); work(o);
  for (const env of [{ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, { CLAUDE_CODE_ENTRYPOINT: "claude-desktop", CLAUDE_CODE_SESSION_ATTENDED: "0" }]) await quiet(o, JSON.stringify(env), {}, env);
  for (const permission_mode of ["default", "acceptEdits", "plan", "dontAsk", undefined]) await quiet(o, permission_mode, { permission_mode });
  await wakes(o, "without these", { permission_mode: "bypassPermissions" }, { CLAUDE_CODE_SESSION_ATTENDED: undefined }); gone(o);
});
test("work in another worktree counts", async () => {
  const o = place(), cwd = join(o.d, "worktree"); mkdirSync(cwd); await sleep(60); says(o, "家計簿を作って"); work(o, "app.js", cwd); await wakes(o, "", { cwd }); gone(o);
});
test("the time in which the computer sleeps is not time away", { skip: process.platform === "win32" }, async () => {
  const o = place(); says(o, "家計簿を作って"); work(o); let t = [];
  const r = await run(o, {}, (c) => { t = [setTimeout(() => c.kill("SIGSTOP"), 2500), setTimeout(() => c.kill("SIGCONT"), 7500), setTimeout(() => says(o, "ただいま"), 7700)]; }, "5");
  t.forEach(clearTimeout); assert.equal(r.code, 0); gone(o);
});
