import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, freeze } from "../plugin/src/core.mjs";

const node = process.execPath, dir = () => mkdtempSync(join(tmpdir(), "gate-"));
const good = "export const add=(a,b)=>a+b;", bad = "export const add=(a,b)=>a-b;";
const exam = "import {add} from './add.mjs'; if(add(2,3)!==5){console.error('expected 5, got '+add(2,3));process.exit(1)}";
const cli = fileURLToPath(new URL("../plugin/src/cli.mjs", import.meta.url));
const spec = (more = {}) => JSON.stringify({ version: 1, protect: ["exam.mjs"], criteria: [{ id: "adds", text: "Adds two numbers", run: ["npm", "test"] }], ...more });
const pkg = (test) => JSON.stringify({ name: "sample", scripts: { test } });
const git = (root, ...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
// null removes the file
const commit = (root, files, message = "x") => { for (const [f, text] of Object.entries(files)) { const p = join(root, f); if (text === null) { rmSync(p); continue; } mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); } git(root, "add", "-A"); git(root, "commit", "-qm", message, "--allow-empty"); return git(root, "rev-parse", "HEAD"); };
const agreed = { "add.mjs": good, "exam.mjs": exam, "package.json": pkg("node exam.mjs"), "quality.json": spec() };
function target(files = {}) { const root = dir(); git(root, "init", "-q", "-b", "main"); const base = commit(root, { ...agreed, ...files }); git(root, "checkout", "-qb", "proposal"); return { root, base }; }
function run(cwd, args, env = {}) {
  const { CI, GITHUB_ACTIONS, ...clean } = process.env, data = dir();
  const r = spawnSync(node, [cli, "check", ...args], { cwd, encoding: "utf8", env: { ...clean, CLAUDE_PLUGIN_DATA: data, ...env } });
  assert.deepEqual(readdirSync(data), []); // no local approval is made or used
  return { code: r.status, err: r.stderr, r: r.stdout ? JSON.parse(r.stdout) : null };
}

test("a correct proposal passes and a broken one fails", () => {
  const p = target(); const commitId = commit(p.root, { "add.mjs": good + "\n" });
  const ok = run(p.root, ["--base", "main"]); assert.equal(ok.code, 0, ok.err); assert.equal(ok.r.verdict, "passed");
  assert.deepEqual([ok.r.evidence.base, ok.r.evidence.commit, ok.r.evidence.modified], [p.base, commitId, false]);
  commit(p.root, { "add.mjs": bad }); const no = run(p.root, ["--base", "main"]); assert.equal(no.code, 1); assert.match(no.err, /NOT VERIFIED \(failed\)/); assert.match(JSON.stringify(no.r), /expected 5, got -1/);
});

const easy = JSON.stringify({ version: 1, criteria: [{ id: "adds", text: "Adds two numbers", run: [node, "-e", "0"] }] });
const weakened = {
  "an emptied test": { "exam.mjs": "" },
  "easier criteria": { "quality.json": easy },
  "a test no longer protected, then emptied": { "quality.json": spec({ protect: [] }), "exam.mjs": "" },
  "a replaced test script": { "package.json": pkg("exit 0") },
  "a replaced script shell": { ".npmrc": "script-shell=true\n" },
};
for (const [name, files] of Object.entries(weakened)) test(`a proposal cannot pass broken code with ${name}`, { skip: name.includes("shell") && process.platform === "win32" }, async () => {
  const { root } = target(); commit(root, { "add.mjs": bad, ...files });
  // The same files do pass when the proposal's own criteria are trusted, so this is a real way through.
  const data = dir(); freeze(root, data); assert.equal((await check(root, data)).verdict, "passed");
  const x = run(root, ["--base", "main"]); assert.equal(x.code, 1, x.err); assert.equal(x.r.verdict, "failed"); assert.match(JSON.stringify(x.r.checks), /Different from/);
});
test("a proposal cannot pass by deleting the criteria or the test", () => { for (const f of ["quality.json", "exam.mjs"]) { const { root } = target(); commit(root, { [f]: null }); assert.equal(run(root, ["--base", "main"]).code, 1, f); } });
// Git for Windows converts line endings by default, which would hide the difference. In a .txt file line endings count.
test("the proposal's git attributes do not change how the target is read", () => { const { root } = target({ "sums.txt": "5\n", "quality.json": spec({ protect: ["exam.mjs", "sums.txt"] }) }); git(root, "config", "core.autocrlf", "false"); commit(root, { ".gitattributes": "sums.txt eol=crlf\n" }); rmSync(join(root, "sums.txt")); git(root, "checkout", "--", "sums.txt"); const x = run(root, ["--base", "main"]); assert.equal(x.code, 1, x.err); assert.match(JSON.stringify(x.r.checks), /Different from[^"]*sums\.txt/); });
test("converted line endings are not a difference", () => { const p = target({ "exam.mjs": exam + "\n" }); git(p.root, "config", "core.autocrlf", "true"); commit(p.root, { "new.txt": "1" }); rmSync(join(p.root, "exam.mjs")); git(p.root, "checkout", "--", "exam.mjs"); const x = run(p.root, ["--base", "main"]); assert.equal(x.code, 0, JSON.stringify(x)); });
test("criteria tightened in the target apply once merged, and an unmerged proposal is refused", () => {
  const { root } = target(); commit(root, { "new.txt": "1" }); git(root, "checkout", "-q", "main"); commit(root, { "quality.json": spec({ criteria: [{ id: "no", text: "no", run: [node, "-e", "process.exit(1)"] }] }) }); git(root, "checkout", "-q", "proposal");
  const early = run(root, ["--base", "main"]); assert.equal(early.code, 2); assert.match(early.err, /does not contain/);
  git(root, "merge", "-q", "--no-edit", "main"); const x = run(root, ["--base", "HEAD^2"]); assert.equal(x.code, 1); assert.equal(x.r.checks.at(-1).id, "no");
});
test("a target that would not protect anything is an error, never a pass", () => {
  const { root } = target(); commit(root, { "new.txt": "1" });
  for (const args of [["--base", ""], ["--base"], ["--base", "HEAD"], ["--base", "proposal"], ["--base", "no-such"], ["--base", "--all"], ["--bse", "main"], ["--base=main"], ["main"]]) { const x = run(root, args); assert.equal(x.code, 2, args.join(" ")); assert.equal(x.r, null); }
  const none = target({ "quality.json": "{" }); commit(none.root, { "quality.json": spec() }); assert.equal(run(none.root, ["--base", "main"]).code, 2);
  const first = dir(); git(first, "init", "-q", "-b", "main"); commit(first, { a: "1" }); git(first, "checkout", "-qb", "proposal"); commit(first, agreed); const x = run(first, ["--base", "main"]); assert.equal(x.code, 2); assert.match(x.err, /nothing has been agreed/);
  assert.equal(run(dir(), ["--base", "main"]).code, 2);
});
test("a missing tool and a manual criterion do not pass", () => { for (const [c, code] of [[{ run: ["no-such-tool-xyz"] }, 3], [{ manual: true }, 4]]) { const { root } = target({ "quality.json": spec({ criteria: [{ id: "x", text: "x", ...c }] }) }); commit(root, { "new.txt": "1" }); assert.equal(run(root, ["--base", "main"]).code, code); } });
test("a project in a subfolder uses the criteria of that folder", () => {
  const files = (code) => Object.fromEntries(Object.entries({ ...agreed, "add.mjs": code }).map(([f, t]) => [`app/${f}`, t])), root = dir(); git(root, "init", "-q", "-b", "main"); commit(root, { ...files(good), "quality.json": easy }); git(root, "checkout", "-qb", "proposal"); commit(root, { "new.txt": "1" });
  const app = join(root, "app"); assert.equal(run(app, ["--base", "main"]).code, 0); commit(root, files(bad)); assert.equal(run(app, ["--base", "main"]).code, 1);
});
test("evidence says whether it was made in CI", () => {
  const { root } = target(); commit(root, { "new.txt": "1" });
  assert.equal(run(root, ["--base", "main"]).r.evidence.source, "local"); assert.equal(run(root, ["--base", "main"], { CI: "true" }).r.evidence.source, "ci");
  const { evidence } = run(root, ["--base", "main"], { GITHUB_ACTIONS: "true", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7" }).r; assert.equal(evidence.source, "ci"); assert.equal(evidence.run, "https://github.com/o/r/actions/runs/7");
});
test("a check of the local approval is local evidence even in CI", async () => { const { root } = target(), data = dir(); freeze(root, data); assert.equal((await check(root, data)).evidence.source, "local"); });
test("uncommitted changes and unprotected files the checks use are named", () => { const { root } = target({ "quality.json": spec({ protect: [] }) }); commit(root, { "exam.mjs": "" }); writeFileSync(join(root, "add.mjs"), bad); const x = run(root, ["--base", "main"]); assert.equal(x.r.evidence.modified, true); assert.deepEqual(x.r.evidence.unprotected, ["exam.mjs"]); assert.match(x.err, /not protected: exam\.mjs/); });
