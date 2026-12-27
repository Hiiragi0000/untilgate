import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, freeze, store } from "../plugin/src/core.mjs";
import { history } from "../plugin/src/history.mjs";

const node = process.execPath, dir = () => mkdtempSync(join(tmpdir(), "gate-"));
const good = "export const add=(a,b)=>a+b;", bad = "export const add=(a,b)=>a-b;";
function project(code) {
  const root = dir(), data = dir();
  writeFileSync(join(root, "add.mjs"), code); writeFileSync(join(root, "exam.mjs"), "import {add} from './add.mjs'; if(add(2,3)!==5){console.error('expected 5, got '+add(2,3));process.exit(1)}");
  writeFileSync(join(root, "quality.json"), JSON.stringify({ version: 1, protect: ["exam.mjs"], criteria: [{ id: "adds", text: "Adds two numbers", run: [node, "exam.mjs"] }] }));
  return { root, data };
}
const hook = ({ root, data }, name = "stop", fields = {}) => {
  const r = spawnSync(node, [fileURLToPath(new URL(`../plugin/src/${name}-hook.mjs`, import.meta.url))], { input: JSON.stringify({ cwd: root, ...fields }), encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: root } });
  assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null;
};

test("approvals and verdicts are kept in order, without the output of the checks", () => { const p = project(bad), session_id = "s1"; hook(p, "approve", { prompt: "approve criteria", session_id }); hook(p, "stop", { session_id }); writeFileSync(join(p.root, "add.mjs"), good); hook(p, "stop", { session_id });
  const file = store(p.root, p.data).path("history.jsonl"), h = history(file); assert.deepEqual(h.map((e) => [e.event, e.verdict, e.sentBack, e.session]), [["approved", undefined, undefined, "s1"], ["checked", "failed", true, "s1"], ["checked", "passed", false, "s1"]]);
  assert.doesNotMatch(readFileSync(file, "utf8"), /expected 5/); writeFileSync(file, '{"event":"cut\n' + JSON.stringify(h[2]) + "\n"); assert.equal(history(file).length, 1); });
test("a history that cannot be written does not change the verdict", () => { const p = project(bad); freeze(p.root, p.data); mkdirSync(store(p.root, p.data).path("history.jsonl")); assert.equal(hook(p).decision, "block"); });
test("waiting for a person is not worded as a failure, nor as a pass", () => {
  const setup = (code, manual) => { const p = project(code), file = join(p.root, "quality.json"), spec = JSON.parse(readFileSync(file, "utf8")); spec.criteria.push({ id: "looks", text: "Looks right", manual: true }); if (manual) spec.criteria.shift(); writeFileSync(file, JSON.stringify(spec)); assert.equal(spawnSync("git", ["init", "-q"], { cwd: p.root }).status, 0); freeze(p.root, p.data); return p; };
  const p = setup(good); for (const more of [/looks \[unverified\] Looks right/, /Nothing has changed/]) { const said = hook(p).systemMessage; assert.match(said, /^NOT VERIFIED \(unverified\)\. Automated checks: all 1 passed\. Waiting for a person to check: 1\./); assert.match(said, more); }
  assert.match(hook(setup(good, true)).systemMessage, /^NOT VERIFIED \(unverified\)\. Waiting for a person to check: 1\./);
  const q = setup(bad); let last; for (let i = 0; i < 4; i++) last = hook(q); assert.match(last.systemMessage, /^NOT VERIFIED \(failed\)\. This work has not passed/); assert.doesNotMatch(last.systemMessage, /all \d+ passed/);
});
test("a change that only the user can accept is not worded as failed work, nor as a pass", () => {
  const rewrite = (p, f) => { const file = join(p.root, "quality.json"), spec = JSON.parse(readFileSync(file, "utf8")); f(spec); writeFileSync(file, JSON.stringify(spec)); };
  const wait = /^NOT VERIFIED \(failed\)\. What you approved has changed, so nothing counts as passed until you accept the change\. No other check failed\./;
  // A proposal for the next request, written over the approved one.
  const p = project(good); assert.equal(spawnSync("git", ["init", "-q"], { cwd: p.root }).status, 0); freeze(p.root, p.data); rewrite(p, (s) => { s.criteria[0].text = "Next"; });
  assert.equal(hook(p).decision, "block"); assert.match(hook(p).systemMessage, wait); assert.match(hook(p).systemMessage, /accept the change[^]*Nothing has changed since/);
  // A protected file written after the approval: said at the approval, and told apart from a changed one.
  const q = project(good); rewrite(q, (s) => { s.protect.push("later.mjs"); }); assert.match(hook(q, "approve", { prompt: "approve criteria" }).systemMessage, /do not exist yet: later\.mjs\./);
  writeFileSync(join(q.root, "later.mjs"), ""); hook(q); const said = hook(q).systemMessage; assert.match(said, wait); assert.match(said, /Changed after approval: new files: later\.mjs\./);
  // A weakened test passes, so the count of passed checks must not appear. A check that fails as well is not only waiting.
  const w = project(bad); freeze(w.root, w.data); writeFileSync(join(w.root, "exam.mjs"), ""); hook(w); const weak = hook(w).systemMessage; assert.match(weak, wait); assert.doesNotMatch(weak, /\d+ passed/);
  const f = project(bad); freeze(f.root, f.data); rewrite(f, (s) => { s.criteria[0].text = "Next"; }); let last; for (let i = 0; i < 4; i++) last = hook(f); assert.match(last.systemMessage, /^NOT VERIFIED \(failed\)\. This work has not passed/);
});
test("checks are not run again for a proposal that changes only the criteria", () => {
  const p = project(good), log = join(dir(), "log"), file = join(p.root, "quality.json"), runs = () => readFileSync(log, "utf8").length, write = (text, f = (s) => s) => { const s = JSON.parse(readFileSync(file, "utf8")); s.criteria[0].text = text; f(s); writeFileSync(file, JSON.stringify(s)); };
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: p.root }).status, 0);
  write("Adds", (s) => { s.criteria.push({ id: "log", text: "Counts its runs", run: [node, "-e", `require("fs").appendFileSync(${JSON.stringify(log)}, "x"); import("./add.mjs").then((m) => process.exit(m.add(1, 1) === 2 ? 0 : 1))`] }); });
  hook(p, "approve", { prompt: "approve criteria" }); assert.equal(hook(p), null); assert.equal(runs(), 1);
  // The proposal: sent back once, then shown to the user, without another run.
  write("Next"); assert.equal(hook(p).decision, "block"); assert.match(hook(p).systemMessage, /No other check failed\. Changed after approval: quality\.json\.[^]*approve criteria again/); assert.equal(runs(), 1);
  // Broken code beside the proposal is found, and sent back three times as ever.
  writeFileSync(join(p.root, "add.mjs"), bad); for (let i = 0; i < 3; i++) assert.match(hook(p).reason, new RegExp(`attempt ${i + 1} of 3[^]*log \\[failed\\]`)); assert.match(hook(p).systemMessage, /^NOT VERIFIED \(failed\)\. This work has not passed/); assert.equal(runs(), 5);
  // A proposal over failed work does not hide the failure.
  write("Other"); assert.match(hook(p).reason, /log \[failed\]/);
  // An approval always leads to a real run, and so does going back to the approved text.
  writeFileSync(join(p.root, "add.mjs"), good); hook(p, "approve", { prompt: "approve criteria again" }); const before = runs(); assert.equal(hook(p), null); assert.equal(runs(), before + 1);
  const text = readFileSync(file, "utf8"); write("Once more"); hook(p); writeFileSync(file, text); assert.equal(hook(p), null); assert.equal(runs(), before + 2);
});
test("a result from another state of the project is not taken over", async () => {
  const p = project(good), file = join(p.root, "quality.json"); assert.equal(spawnSync("git", ["init", "-q"], { cwd: p.root }).status, 0); freeze(p.root, p.data); assert.equal(hook(p), null);
  // A run by hand in between leaves its own result. The project then goes back, with a proposal.
  writeFileSync(join(p.root, "add.mjs"), bad); assert.equal((await check(p.root, p.data)).verdict, "failed"); writeFileSync(join(p.root, "add.mjs"), good);
  writeFileSync(file, readFileSync(file, "utf8").replace("Adds two numbers", "Next")); assert.doesNotMatch(hook(p).reason, /adds \[failed\]/);
});
