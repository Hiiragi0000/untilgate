import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const node = process.execPath, dir = () => realpathSync(mkdtempSync(join(tmpdir(), "app-"))), at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
// Stands in for Claude Code: notes how it was opened, then sends the hooks what a conversation would.
const fake = `import { appendFileSync } from "node:fs"; import { spawnSync } from "node:child_process"; import { join } from "node:path";
const a = process.argv.slice(2); if (a[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ a, id: process.env.UNTILGATE_CASE }) + "\\n");
const env = { ...process.env, CLAUDE_PROJECT_DIR: process.cwd(), CLAUDE_PLUGIN_DATA: join(process.env.CLAUDE_CONFIG_DIR, "plugins", "data", "untilgate-inline") };
for (const [name, session_id, prompt] of JSON.parse(process.env.FAKE_EVENTS ?? "[]")) { const r = spawnSync(process.execPath, [join(a[1], "src", name + "-hook.mjs")], { input: JSON.stringify({ session_id, prompt, cwd: process.cwd() }), env, encoding: "utf8" }); if (r.status || r.stderr) { console.error(r.stderr); process.exit(9); } }
process.exit(Number(process.env.FAKE_EXIT ?? 0));`;
function setup({ git = true, criteria } = {}) {
  const root = dir(), bin = dir(), config = dir(), log = join(bin, "log");
  writeFileSync(join(bin, "fake.mjs"), fake); writeFileSync(join(bin, "claude.cmd"), `@"${node}" "%~dp0fake.mjs" %*\r\n`);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec "${node}" "${join(bin, "fake.mjs")}" "$@"\n`); chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(join(root, "quality.json"), JSON.stringify({ version: 1, criteria: criteria ?? [{ id: "ok", text: "Has a good file", run: [node, "-e", "process.exit(require('fs').existsSync('bad')?1:0)"] }] }));
  if (git) assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH");
  const app = (args, events = [], more = {}) => { const r = spawnSync(node, [at("app/main.mjs"), ...args], { cwd: root, encoding: "utf8", env: { ...process.env, [key]: bin + delimiter + process.env[key], CLAUDE_CONFIG_DIR: config, FAKE_LOG: log, FAKE_EVENTS: JSON.stringify(events), ...more } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  return { root, app, claude: join(bin, process.platform === "win32" ? "claude.cmd" : "claude"), calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []) };
}
const approve = ["approve", "s1", "approve criteria"], stop = ["stop", "s1"];

test("start opens Claude Code with only the plugin, the person's options and the goal as written", () => {
  const p = setup(), goal = 'Add "x" & 100% of 日本語 -- $HOME', r = p.app(["start", goal, "--", "--model", "opus"], [], { FAKE_EXIT: "7" });
  assert.equal(r.code, 7, r.err); assert.deepEqual(p.calls(), [{ a: ["--plugin-dir", at("plugin"), "--model", "opus", "--", goal], id: "1" }]);
  assert.match(r.out, /No conversation was started/); assert.match(p.app(["start", "x"], [["approve", "s1", "hi"]]).out, /To continue through this app: node ".*main\.mjs" resume 2/);
  p.app(["start"]); assert.deepEqual(p.calls()[2], { a: ["--plugin-dir", at("plugin")], id: "3" });
});
test("resume continues the latest conversation of a case", () => {
  const p = setup(); p.app(["start", "one"], [["approve", "s1", "hi"], ["approve", "s1", "more"], ["approve", "s2", "after clear"]]); p.app(["start", "two"], [["approve", "s3", "hi"]]);
  p.app(["resume", "1"]); assert.deepEqual(p.calls().at(-1).a.slice(2), ["--resume", "s2"]); assert.equal(p.calls().at(-1).id, "1");
  p.app(["resume"]); assert.deepEqual(p.calls().at(-1).a.slice(2), ["--resume", "s3"]);
  p.app(["start", "three"]); assert.match(p.app(["resume", "3"]).err, /no conversation/); assert.match(p.app(["resume", "9"]).err, /no case 9/); assert.equal(p.calls().length, 5);
});
test("status says passed only while the checked state still stands", () => {
  const p = setup(); assert.match(p.app(["status"]).out, /^NOT VERIFIED.*not approved/);
  p.app(["start", "g"], [approve]); assert.match(p.app(["status"]).out, /^NOT VERIFIED.*nothing has been checked/);
  p.app(["resume"], [stop]); let r = p.app(["status"]); assert.equal(r.code, 0); assert.match(r.out, /^passed .*\n[^]*\[passed\] ok/);
  writeFileSync(join(p.root, "new"), ""); r = p.app(["status"]); assert.equal(r.code, 4); assert.match(r.out, /^NOT VERIFIED.*has changed since/);
  p.app(["resume"], [stop]); assert.equal(p.app(["status"]).code, 0);
  writeFileSync(join(p.root, "bad"), ""); p.app(["resume"], [stop]); r = p.app(["status"]); assert.equal(r.code, 1); assert.match(r.out, /\[failed\] ok/);
  writeFileSync(join(p.root, "quality.json"), "{"); assert.match(p.app(["status"]).out, /^NOT VERIFIED.*changed after approval/);
});
test("status does not trust an old pass outside git, or a criterion for a person", () => {
  const p = setup({ git: false }); p.app(["start", "g"], [approve, stop]); assert.match(p.app(["status"]).out, /^NOT VERIFIED.*unknown\. That needs a git repository/);
  const q = setup({ criteria: [{ id: "looks", text: "Looks right", manual: true }] }); q.app(["start", "g"], [approve, stop]); assert.match(q.app(["status"]).out, /^NOT VERIFIED \(unverified\)[^]*\[unverified\] looks/);
});
test("report counts each case and can be limited", () => {
  const p = setup(); writeFileSync(join(p.root, "bad"), ""); p.app(["start", "first"], [approve, stop, stop]); p.app(["start", "second"], [["approve", "s2", "hi"]]);
  const all = p.app(["report"]).out; assert.match(all, /## Case 1: first[^]*Approvals: 1[^]*Checks: 2 \(passed 0, failed 2[^]*Sent back to Claude: 2[^]*ok \(failed\)[^]*## Case 2: second/);
  assert.doesNotMatch(p.app(["report", "2"]).out, /first/); assert.match(p.app(["report", "--since", "2999-01-01"]).out, /Nothing recorded/);
  for (const bad of [["report", "--since"], ["report", "--since", "2026-99-01"], ["report", "--since", "2026-02-31"], ["report", "7"], ["start", "--model", "opus"], ["status", "x"], []]) assert.equal(p.app(bad).code, 2, bad.join(" "));
});
test("a verdict is not given to a case that agreed to nothing", () => {
  const p = setup(); assert.match(p.app(["start", "one"], [approve, stop]).out, /Case 1\. passed/);
  assert.match(p.app(["start", "two"], [["approve", "s2", "hi"]]).out, /Case 2\. The criteria in force were not agreed in this case\. The project: passed/);
  assert.match(p.app(["report", "2"]).out, /Now: The criteria in force were not agreed/); assert.match(p.app(["report", "1"]).out, /Now: passed/); assert.equal(p.app(["status"]).code, 0);
});
test("status explains a failure that is not one of the criteria", () => {
  const p = setup(), file = join(p.root, "quality.json"), text = readFileSync(file, "utf8"); p.app(["start", "g"], [approve]); writeFileSync(file, text + "\n"); p.app(["resume"], [stop]); writeFileSync(file, text);
  assert.match(p.app(["status"]).out, /^NOT VERIFIED \(failed\)[^]*\[passed\] ok[^]*\[failed\] What was approved had changed/);
});
test("a worktree of its own is refused, and a home folder that cannot be used is an error, not a changed file", () => {
  const p = setup(); for (const a of [["--worktree", "x"], ["-w"], ["--worktree=x"]]) { const r = p.app(["start", "g", "--", ...a]); assert.equal(r.code, 2); assert.match(r.err, /git worktree add/); } assert.equal(p.calls().length, 0);
  const r = p.app(["verify", "x"], [], { CLAUDE_CONFIG_DIR: join(p.root, "quality.json") }); assert.equal(r.code, 2); assert.doesNotMatch(r.err, /\n\s+at /);
});
test("Claude Code off the PATH is found or named, and otherwise explained", () => {
  const p = setup(), key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH"), empty = dir(), off = { [key]: empty, HOME: empty, USERPROFILE: empty };
  let r = p.app(["start", "g"], [], off); assert.equal(r.code, 2); assert.match(r.err, /was not found[^]*UNTILGATE_CLAUDE/); assert.doesNotMatch(p.app(["status"]).out, /Cases/);
  r = p.app(["start", "g"], [], { ...off, UNTILGATE_CLAUDE: join(empty, "none") }); assert.equal(r.code, 2); assert.match(r.err, /UNTILGATE_CLAUDE is set to/);
  r = p.app(["start", "g"], [], { ...off, UNTILGATE_CLAUDE: p.claude }); assert.equal(r.code, 0, r.err); assert.equal(p.calls().length, 1);
  if (process.platform !== "win32") { mkdirSync(join(empty, ".local", "bin"), { recursive: true }); copyFileSync(p.claude, join(empty, ".local", "bin", "claude")); r = p.app(["start", "g"], [], off); assert.equal(r.code, 0, r.err); assert.equal(p.calls().length, 2);
    const other = dir(), at = (v) => join(other, "Library", "Application Support", "Claude", "claude-code", v, "x", "claude.app", "Contents", "MacOS"); for (const v of ["1", "2"]) { mkdirSync(at(v), { recursive: true }); copyFileSync(p.claude, join(at(v), "claude")); }
    writeFileSync(join(at("1"), "claude"), "#!/bin/sh\nexit 1\n"); utimesSync(join(at("1"), "claude"), 1, 1); r = p.app(["start", "g"], [], { ...off, HOME: other }); assert.equal(r.code, 0, r.err); assert.equal(p.calls().length, 3); }
});
