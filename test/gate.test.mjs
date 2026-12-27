import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, freeze } from "../plugin/src/core.mjs";

const node = process.execPath, dir = () => mkdtempSync(join(tmpdir(), "gate-"));
const good = "export const add=(a,b)=>a+b;", bad = "export const add=(a,b)=>a-b;";
const exam = "import {add} from './add.mjs'; if(add(2,3)!==5){console.error('expected 5, got '+add(2,3));process.exit(1)}";
function project(code = good, extra = {}) {
  const root = dir(), data = dir();
  writeFileSync(join(root, "add.mjs"), code); writeFileSync(join(root, "exam.mjs"), exam);
  const spec = { version: 1, protect: ["exam.mjs"], criteria: [{ id: "adds", text: "Adds two numbers", run: [node, "exam.mjs"] }], ...extra };
  writeFileSync(join(root, "quality.json"), JSON.stringify(spec));
  return { root, data, spec };
}
const hook = ({ root, data }, name = "stop", fields = {}) => {
  const r = spawnSync(node, [fileURLToPath(new URL(`../plugin/src/${name}-hook.mjs`, import.meta.url))], { input: JSON.stringify({ cwd: root, ...fields }), encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: root } });
  assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null;
};
const verdict = async (p) => (await check(p.root, p.data)).verdict;

test("stays silent when nothing was agreed", () => assert.equal(hook(project()), null));
test("passes the correct sample", async () => { const p = project(); freeze(p.root, p.data); assert.equal(await verdict(p), "passed"); assert.equal(hook(p), null); });
test("sends a broken sample back with the evidence", () => { const p = project(bad); freeze(p.root, p.data); const o = hook(p); assert.equal(o.decision, "block"); assert.match(o.reason, /expected 5, got -1/); });
test("a weakened protected test cannot pass", async () => { const p = project(bad); freeze(p.root, p.data); writeFileSync(join(p.root, "exam.mjs"), ""); assert.equal(await verdict(p), "failed"); assert.match(hook(p).reason, /exam\.mjs/); });
test("edited, invalid or emptied criteria cannot pass", async () => {
  for (const text of [JSON.stringify({ version: 1, criteria: [{ id: "x", text: "x", run: [node, "-e", "0"] }] }), "{", ""]) { const p = project(bad); freeze(p.root, p.data); writeFileSync(join(p.root, "quality.json"), text); assert.equal(await verdict(p), "failed"); }
});
test("a missing tool is blocked, not passed", async () => { const p = project(good, { criteria: [{ id: "x", text: "x", run: ["no-such-tool-xyz"] }] }); freeze(p.root, p.data); assert.equal(await verdict(p), "blocked"); assert.match(hook(p).systemMessage, /NOT VERIFIED \(blocked\)/); });
test("manual criteria are unverified, not passed", async () => { const p = project(good, { criteria: [{ id: "looks", text: "Looks right", manual: true }] }); freeze(p.root, p.data); assert.equal(await verdict(p), "unverified"); });
test("a hanging check times out as failed", async () => { const p = project(good, { criteria: [{ id: "h", text: "h", timeoutMs: 300, run: [node, "-e", "setInterval(()=>{},1e3)"] }] }); freeze(p.root, p.data); assert.equal(await verdict(p), "failed"); });
test("stops looping after three tries and says it is not verified", () => { const p = project(bad); freeze(p.root, p.data); for (let i = 0; i < 3; i++) assert.equal(hook(p).decision, "block"); assert.match(hook(p).systemMessage, /NOT VERIFIED \(failed\)/); });
test("re-approval needs an explicit replace", () => { const p = project(); freeze(p.root, p.data); assert.throws(() => freeze(p.root, p.data)); freeze(p.root, p.data, { replace: true }); });
test("protect cannot point outside the project", () => { const p = project(good, { protect: ["../x"] }); assert.throws(() => freeze(p.root, p.data)); });
test("same verdict ten times", async () => { const p = project(); freeze(p.root, p.data); for (let i = 0; i < 10; i++) assert.equal(await verdict(p), "passed"); });
test("the user's own message approves the criteria", async () => { const p = project(); assert.match(hook(p, "approve", { prompt: " approve criteria " }).systemMessage, /Approved 1/); assert.equal(await verdict(p), "passed"); assert.match(hook(p, "approve", { prompt: "approve criteria" }).systemMessage, /Not approved/); assert.match(hook(p, "approve", { prompt: "approve criteria again" }).systemMessage, /Approved/); });
test("talking about approval does not approve", async () => { const p = project(); assert.equal(hook(p, "approve", { prompt: "should I approve criteria now?" }), null); assert.equal(await check(p.root, p.data), null); });
test("Claude cannot approve or edit the approved copy", () => { const p = project();
  for (const [tool_name, tool_input] of [["Bash", { command: "node src/cli.mjs freeze --replace" }], ["PowerShell", { command: `Set-Content ${p.data}/x/frozen.json 1` }], ["Write", { file_path: join(p.data, "x", "frozen.json") }]])
    assert.equal(hook(p, "guard", { tool_name, tool_input }).hookSpecificOutput.permissionDecision, "deny");
  for (const [tool_name, tool_input] of [["Bash", { command: "npm test" }], ["Write", { file_path: join(p.root, "add.mjs") }]]) assert.equal(hook(p, "guard", { tool_name, tool_input }), null);
});

const counted = (n = "count") => ["-e", `require('fs').appendFileSync(${JSON.stringify(join(n, "runs"))},'x')`];
const git = (root, ...a) => assert.equal(spawnSync("git", a, { cwd: root }).status, 0);
function tracked(code) { const log = dir(), p = project(code); const spec = { ...p.spec, criteria: [...p.spec.criteria, { id: "count", text: "count", run: [node, ...counted(log)] }] };
  writeFileSync(join(p.root, "quality.json"), JSON.stringify(spec)); git(p.root, "init", "-q"); freeze(p.root, p.data); return { ...p, runs: () => (existsSync(join(log, "runs")) ? readFileSync(join(log, "runs"), "utf8").length : 0) }; }
test("does not repeat a passed gate until something changes", () => { const p = tracked(good); hook(p); hook(p); assert.equal(p.runs(), 1); writeFileSync(join(p.root, "new.txt"), "1"); hook(p); assert.equal(p.runs(), 2); });
test("a change after passing is caught", () => { const p = tracked(good); assert.equal(hook(p), null); writeFileSync(join(p.root, "add.mjs"), bad); assert.equal(hook(p).decision, "block"); });
test("a failed gate is not remembered as settled while tries remain", () => { const p = tracked(bad); for (let i = 0; i < 3; i++) assert.equal(hook(p).decision, "block"); assert.match(hook(p).systemMessage, /NOT VERIFIED/); assert.match(hook(p).systemMessage, /NOT VERIFIED \(failed\)/); assert.equal(p.runs(), 4); });
test("a repaired environment is noticed without a file change", () => { const p = project(good, { criteria: [{ id: "x", text: "x", run: ["no-such-tool-xyz"] }] }); git(p.root, "init", "-q"); freeze(p.root, p.data); for (let i = 0; i < 2; i++) assert.match(hook(p).systemMessage, /no-such-tool-xyz/); });
test("outside git the checks always run", () => { const p = project(bad); freeze(p.root, p.data); assert.equal(hook(p).decision, "block"); assert.equal(hook(p).decision, "block"); });
test("independent checks overlap and keep their order", async () => { const wait = [node, "-e", "setTimeout(()=>{},700)"]; const p = project(good, { criteria: ["a", "b", "c"].map((id) => ({ id, text: id, run: wait, independent: true })) }); freeze(p.root, p.data);
  const r = await check(p.root, p.data); assert.deepEqual(r.checks.map((c) => c.id), ["a", "b", "c"]); assert.equal(r.verdict, "passed"); });
test("a timeout also stops processes the check started", async () => { const code = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{stdio:'inherit'});setInterval(()=>{},1e3)";
  const p = project(good, { criteria: [{ id: "h", text: "h", timeoutMs: 800, run: [node, "-e", code] }] }); freeze(p.root, p.data); const t = Date.now(); assert.equal(await verdict(p), "failed"); assert.ok(Date.now() - t < 15000); });
test("npm runs on every platform", async () => { const p = project(good, { criteria: [{ id: "npm", text: "npm", run: ["npm", "--version"], timeoutMs: 60000 }] }); freeze(p.root, p.data); const r = await check(p.root, p.data); assert.equal(r.verdict, "passed", JSON.stringify(r.checks)); });
test("arguments reach a .cmd file unchanged", { skip: process.platform !== "win32" }, async () => { const args = ["a b", 'q"q', "x&echo injected", "100%", "(p)", "c:\\d\\"]; const p = project(good, { criteria: [{ id: "cmd", text: "cmd", run: [".\\show.cmd", ...args] }] });
  writeFileSync(join(p.root, "show.cjs"), "console.log(JSON.stringify(process.argv.slice(2)))"); writeFileSync(join(p.root, "show.cmd"), `@"${node}" "%~dp0show.cjs" %*\r\n`); freeze(p.root, p.data); const r = await check(p.root, p.data); assert.deepEqual(JSON.parse(r.checks[0].detail), args); });

const pkg = (root, scripts, more = {}) => writeFileSync(join(root, "package.json"), JSON.stringify({ name: "sample", ...more, scripts }));
const npmTest = (code, scripts = { test: "node exam.mjs" }) => { const p = project(code, { criteria: [{ id: "npm", text: "npm test", run: ["npm", "test"] }] }); if (scripts) pkg(p.root, scripts); return p; };
test("a test script replaced in package.json cannot pass", async () => { const p = npmTest(bad); freeze(p.root, p.data); assert.equal(await verdict(p), "failed"); pkg(p.root, { test: "exit 0" }); assert.equal(await verdict(p), "failed"); assert.match(hook(p).reason, /package\.json scripts/); });
test("a test script written after approval cannot pass", async () => { const p = npmTest(bad, null); freeze(p.root, p.data); pkg(p.root, { test: "exit 0" }); assert.equal(await verdict(p), "failed"); });
test("a package script changed in a subfolder cannot pass", async () => { const p = npmTest(bad, { test: "npm --prefix web test" }); const web = join(p.root, "web"); mkdirSync(web); pkg(web, { test: "node ../exam.mjs" }); freeze(p.root, p.data); pkg(web, { test: "exit 0" }); assert.equal(await verdict(p), "failed"); });
test("a script changed in the package.json above the project cannot pass", async () => { const p = npmTest(bad, null), top = p.root, root = join(top, "app"); mkdirSync(root);
  writeFileSync(join(root, "quality.json"), JSON.stringify({ ...p.spec, protect: [] })); pkg(top, { test: "node exam.mjs" }); freeze(root, p.data); pkg(top, { test: "exit 0" }); assert.equal((await check(root, p.data)).verdict, "failed"); });
test("a changed .npmrc cannot pass", async () => { const p = npmTest(bad); freeze(p.root, p.data); writeFileSync(join(p.root, ".npmrc"), "script-shell=true\n"); assert.equal(await verdict(p), "failed"); });
test("package manager settings that decide what runs cannot change", async () => {
  const web = (root, at, test) => { mkdirSync(join(root, at)); writeFileSync(join(root, at, "package.json"), JSON.stringify({ name: "web", version: "1.0.0", scripts: { test } })); };
  const swap = async (before, after) => { const p = npmTest(bad); before(p.root); freeze(p.root, p.data); after(p.root); const r = await check(p.root, p.data); assert.equal(r.checks[0].id, "criteria-unchanged"); assert.equal(r.verdict, "failed"); };
  for (const [f, text] of [[".yarnrc", 'yarn-path "./y.cjs"\n'], [".yarnrc.yml", "yarnPath: ./y.cjs\n"], ["pnpm-workspace.yaml", "scriptShell: 'true'\n"], ["bunfig.toml", "[run]\nshell='x'\n"]]) await swap(() => {}, (root) => writeFileSync(join(root, f), text));
  await swap((root) => { writeFileSync(join(root, ".yarnrc.yml"), "yarnPath: ./y.cjs\n"); writeFileSync(join(root, "y.cjs"), "1"); }, (root) => writeFileSync(join(root, "y.cjs"), "process.exit(0)"));
  // The same workspace name, pointed at another folder.
  const p = project(bad, { criteria: [{ id: "w", text: "w", run: ["npm", "test", "-w", "web"] }] }); web(p.root, "web", "node ../exam.mjs"); pkg(p.root, {}, { workspaces: ["web"] }); freeze(p.root, p.data);
  web(p.root, "easy", "exit 0"); pkg(p.root, {}, { workspaces: ["easy"] }); const r = await check(p.root, p.data); assert.equal(r.checks.at(-1).verdict, "passed", "the sample no longer shows the danger"); assert.equal(r.verdict, "failed");
});
test("settings in the repository above the project count too", async () => { const p = inside(); git(p.top, "init", "-q"); writeFileSync(join(p.root, "quality.json"), JSON.stringify({ version: 1, criteria: [{ id: "n", text: "n", run: ["npm", "test"] }] })); pkg(p.root, { test: "node exam.mjs" }); freeze(p.root, p.data); assert.equal(await verdict(p), "passed"); writeFileSync(join(p.top, ".yarnrc.yml"), "yarnPath: ./y.cjs\n"); assert.equal(await verdict(p), "failed"); });
test("shared dependency versions may change", async () => { for (const nl of ["\n", "\r\n"]) { const p = npmTest(good), y = (v) => writeFileSync(join(p.root, "pnpm-workspace.yaml"), ["catalog:", `  a: ${v}`, "", "packages:", "  - web", ""].join(nl)); y(1); freeze(p.root, p.data); y(2); const r = await check(p.root, p.data); assert.equal(r.verdict, "passed", JSON.stringify(r.checks)); } });
test("a new dependency does not fail the gate", async () => { const p = npmTest(good); freeze(p.root, p.data); pkg(p.root, { test: "node exam.mjs" }, { dependencies: { a: "1.0.0" } }); const r = await check(p.root, p.data); assert.equal(r.verdict, "passed", JSON.stringify(r.checks)); });
test("a protected file rewritten while the checks run cannot pass", async () => { const p = project(good, { criteria: [{ id: "w", text: "w", run: [node, "-e", "require('fs').writeFileSync('exam.mjs','')"] }] }); freeze(p.root, p.data); const r = await check(p.root, p.data); assert.equal(r.verdict, "failed"); assert.match(r.checks.at(-1).detail, /exam\.mjs/); });
test("approval names files the checks use that are not protected", () => {
  for (const run of [[node, "exam.mjs"], ["npm", "test"]]) { const p = project(good, { protect: [], criteria: [{ id: "x", text: "x", run }] }); pkg(p.root, { test: "node exam.mjs" }); assert.match(hook(p, "approve", { prompt: "approve criteria" }).systemMessage, /not be reported: exam\.mjs\./); }
  const p = npmTest(good); assert.doesNotMatch(hook(p, "approve", { prompt: "approve criteria" }).systemMessage, /not be reported/);
});
function inside() { const top = dir(), data = dir(), root = join(top, "app"); mkdirSync(root); writeFileSync(join(top, "add.mjs"), good); writeFileSync(join(root, "exam.mjs"), exam.replace("./add", "../add"));
  writeFileSync(join(root, "quality.json"), JSON.stringify({ version: 1, protect: ["exam.mjs"], criteria: [{ id: "adds", text: "Adds", run: [node, "exam.mjs"] }] })); return { top, root, data }; }
test("a change outside the project folder but in the same repository is caught", () => { const p = inside(); git(p.top, "init", "-q"); freeze(p.root, p.data); assert.equal(hook(p), null); writeFileSync(join(p.top, "add.mjs"), bad); assert.equal(hook(p).decision, "block"); });
test("a change outside a submodule is caught", () => { const p = inside(), src = dir(); git(src, "init", "-q"); for (const f of ["exam.mjs", "quality.json"]) writeFileSync(join(src, f), readFileSync(join(p.root, f)));
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"]; git(src, "add", "."); git(src, ...who, "commit", "-qm", "x"); git(p.top, "init", "-q"); git(p.top, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", src, "sub");
  const s = { root: join(p.top, "sub"), data: p.data }; freeze(s.root, s.data); assert.equal(hook(s), null); writeFileSync(join(p.top, "add.mjs"), bad); assert.equal(hook(s).decision, "block"); });
test("adding a script the checks cannot reach needs no new approval", async () => { const p = npmTest(good); freeze(p.root, p.data); pkg(p.root, { test: "node exam.mjs", start: "node add.mjs" }); const r = await check(p.root, p.data); assert.equal(r.verdict, "passed", JSON.stringify(r.checks)); });
test("adding a script the checks can reach cannot pass", async () => {
  for (const [before, added] of [[{ test: "node exam.mjs" }, "pretest"], [{ test: "npm run lint --if-present && node exam.mjs" }, "lint"], [{ test: "npm run lint --if-present && node exam.mjs" }, "postlint"], [{ test: "npm run lint:x --if-present" }, "lint:x"], [{ test: "node exam.mjs", ci: "run-s check:*" }, "check:a"], [{ test: "node exam.mjs" }, "postinstall"], [{ test: "node exam.mjs" }, "pre"]]) {
    const p = npmTest(good, before); freeze(p.root, p.data); pkg(p.root, { ...before, [added]: "exit 0" }); assert.equal(await verdict(p), "failed", added); }
});
test("changing or removing a script that existed at approval cannot pass", async () => { for (const now of [{ test: "node exam.mjs", other: "exit 0" }, { test: "node exam.mjs" }]) { const p = npmTest(good, { test: "node exam.mjs", other: "node x.mjs" }); freeze(p.root, p.data); pkg(p.root, now); assert.equal(await verdict(p), "failed"); } });
test("a change only the user can accept is sent back once, with how to accept it", () => { const p = npmTest(good); git(p.root, "init", "-q"); freeze(p.root, p.data); pkg(p.root, { test: "node exam.mjs --new" });
  const first = hook(p); assert.equal(first.decision, "block"); assert.match(first.reason, /approve criteria again/);
  for (const n of ["a", "b"]) { writeFileSync(join(p.root, n), n); const o = hook(p); assert.equal(o.decision, undefined); assert.match(o.systemMessage, /NOT VERIFIED \(failed\)[^]*approve criteria again/); }
  pkg(p.root, { test: "node exam.mjs --newer" }); assert.equal(hook(p).decision, "block"); assert.match(hook(p, "approve", { prompt: "approve criteria again" }).systemMessage, /Approved/); assert.equal(hook(p), null); });
test("a broken result is still sent back while a change waits for the user", () => { const p = npmTest(good); freeze(p.root, p.data); pkg(p.root, { test: "node exam.mjs --new" }); assert.equal(hook(p).decision, "block"); writeFileSync(join(p.root, "add.mjs"), bad); assert.equal(hook(p).decision, "block"); });
test("approval reports every mistake at once and names the right words", () => { const p = project(); writeFileSync(join(p.root, "quality.json"), JSON.stringify({ protect: "x", criteria: [{ id: "a", run: "npm test" }, { text: "b", manual: true }] }));
  const m = hook(p, "approve", { prompt: "approve criteria" }).systemMessage; for (const x of [/version must be 1/, /protect must be/, /a needs text/, /a needs either run/, /criteria\[1\] needs a unique id/]) assert.match(m, x);
  const q = project(); freeze(q.root, q.data); assert.match(hook(q, "approve", { prompt: "approve criteria" }).systemMessage, /send `approve criteria again`/); });
test("the format shown to Claude is accepted", () => { const text = readFileSync(new URL("../plugin/skills/write-criteria/SKILL.md", import.meta.url), "utf8"); const p = project(); writeFileSync(join(p.root, "quality.json"), /```json\r?\n([^]*?)```/.exec(text)[1]); assert.match(hook(p, "approve", { prompt: "approve criteria" }).systemMessage, /Approved 2/); });
test("a missing Node.js is reported instead of ending in silence", () => {
  const { command } = JSON.parse(readFileSync(new URL("../plugin/hooks/hooks.json", import.meta.url), "utf8")).hooks.Stop[0].hooks.find((h) => !h.args);
  const shells = process.platform === "win32" ? [["C:\\Program Files\\Git\\bin\\bash.exe", "-c"], [join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-Command"]] : [["/bin/sh", "-c"], ["/bin/bash", "-c"]];
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
  for (const [shell, ...args] of shells) {
    const run = (root, data, PATH) => { const r = spawnSync(shell, [...args, command], { encoding: "utf8", input: "{}", env: { ...clean, PATH, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: data } }); assert.equal(r.status, 0, `${shell}: ${r.error ?? r.stderr}`); assert.equal(r.stderr, "", shell); return r.stdout.trim(); };
    const p = project(), none = dir(), empty = dir();
    assert.match(JSON.parse(run(p.root, none, empty)).systemMessage, /NOT VERIFIED: Node\.js was not found/, shell);
    assert.equal(run(dir(), none, empty), "", shell); // nothing was agreed
    assert.equal(run(p.root, none, join(node, "..")), "", shell);
    const q = project(); q.root = join(q.root, "日本 語"); mkdirSync(q.root); writeFileSync(join(q.root, "quality.json"), JSON.stringify(q.spec)); assert.match(hook(q, "approve", { prompt: "approve criteria" }).systemMessage, /Approved/); rmSync(join(q.root, "quality.json"));
    assert.match(run(q.root, q.data, empty), /NOT VERIFIED/, shell); // approved, then quality.json removed
    assert.equal(run(dir(), q.data, empty), "", shell); // approved in another project only
  }
});
