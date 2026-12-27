import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freeze, store } from "../plugin/src/core.mjs";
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
