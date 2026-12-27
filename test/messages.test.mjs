// What people are told when something did not go as planned, and what is left behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check, freeze } from "../plugin/src/core.mjs";

const node = process.execPath, win = process.platform === "win32", dir = () => realpathSync(mkdtempSync(join(tmpdir(), "say-"))), at = (p) => fileURLToPath(new URL(`../plugin/src/${p}`, import.meta.url));
function project(criteria, files = {}, more = {}) {
  const root = dir(), data = dir(), put = (f, t) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); };
  for (const [f, t] of Object.entries({ ...files, "quality.json": JSON.stringify({ version: 1, ...more, criteria: criteria.map((c, i) => ({ id: `c${i}`, text: "x", ...c })) }) })) put(f, t);
  return { root, data, put };
}
const js = (code, more) => ({ run: [node, "-e", code], ...more });
const details = async (...criteria) => { const p = project(criteria); freeze(p.root, p.data); return (await check(p.root, p.data)).checks.map((c) => c.detail); };
const ended = (pid) => { try { process.kill(pid, 0); return existsSync(`/proc/${pid}/stat`) && /^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; } }; // also when the system has not collected it yet
const git = (root, ...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "protocol.file.allow=always", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
// Without optional locks, git status does not write an index either, so what is left behind comes from the command itself.
const cli = (p, ...args) => spawnSync(node, [at("cli.mjs"), ...args], { cwd: p.root, encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: p.data, RUNNER_TEMP: "", GIT_OPTIONAL_LOCKS: "0" } });
const hook = (p, name, fields) => { const r = spawnSync(node, [at(`${name}-hook.mjs`)], { input: JSON.stringify({ cwd: p.root, ...fields }), encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: p.data, CLAUDE_PROJECT_DIR: p.root } }); assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null; };

test("a check that fails without a word about why gets one", async () => {
  const [slow, silent] = await details(js("console.log('all good so far');setInterval(()=>{},1e3)", { timeoutMs: 700 }), js("process.exit(3)"));
  assert.match(slow, /^Stopped at its time limit of 700 ms \(timeoutMs[^]*all good so far$/); assert.equal(silent, "No output (exit code 3).");
  if (!win) assert.equal((await details(js("process.kill(process.pid,'SIGKILL')")))[0], "Ended by SIGKILL.");
});
test("letters that fall between two pieces of output stay whole", async () => { const [d] = await details(js("process.stdout.write('a'+'\\u5408\\u8a08'.repeat(40000));process.exitCode=1")); assert.match(d, /^[合計]+$/); });
test("a protected file that a check rewrites is not blamed on the proposal", async () => { const p = project([js("require('fs').writeFileSync('exam.mjs','2')")], { "exam.mjs": "1" }, { protect: ["exam.mjs"] }); freeze(p.root, p.data); const r = await check(p.root, p.data); assert.equal(r.verdict, "failed"); assert.match(r.checks.at(-1).detail, /^Changed while the checks ran: exam\.mjs\./); });
test("interrupting the command stops its checks", { skip: win && "Windows has no such signal" }, async () => {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const p = project([js("require('fs').writeFileSync('pid',String(process.pid));setInterval(()=>{},1e3)")]); freeze(p.root, p.data);
    const child = spawn(node, [at("cli.mjs"), "check"], { cwd: p.root, stdio: "ignore", env: { ...process.env, CLAUDE_PLUGIN_DATA: p.data } }), over = new Promise((r) => child.on("exit", r)), wait = () => new Promise((r) => setTimeout(r, 25));
    while (!(existsSync(join(p.root, "pid")) && readFileSync(join(p.root, "pid"), "utf8"))) await wait();
    child.kill(signal); assert.equal(await over, 130);
    const pid = Number(readFileSync(join(p.root, "pid"), "utf8")), gone = () => ended(pid); for (let i = 0; i < 80 && !gone(); i++) await wait(); assert.ok(gone(), signal);
  }
});
test("approval says what is locked, and that the rest is not", () => {
  const p = project([{ run: ["npm", "test"] }], { "exam.mjs": "", "package.json": JSON.stringify({ name: "s", scripts: { test: "node --test" } }) }, { protect: ["exam.mjs"] }), said = hook(p, "approve", { prompt: "approve criteria" }).systemMessage;
  assert.match(said, /Locked: quality\.json, exam\.mjs, the package scripts and the settings of the package manager[^]*Nothing else is/); assert.doesNotMatch(said, /no scripts yet/);
  assert.match(hook(project([{ run: ["npm", "test"] }]), "approve", { prompt: "approve criteria" }).systemMessage, /package\.json has no scripts yet[^]*approve criteria again/);
});
test("nearly the right words do not approve, and say so", async () => {
  for (const prompt of ["approve criteria.", "`approve criteria`", "「approve criteria again」", "Approve  criteria!"]) { const p = project([js("0")]); assert.match(hook(p, "approve", { prompt }).systemMessage, /^Not approved\. Send exactly this[^]*: approve criteria( again)?$/, prompt); assert.equal(await check(p.root, p.data), null); }
  for (const prompt of ["please approve criteria", "approve criteria はまだ"]) assert.equal(hook(project([js("0")]), "approve", { prompt }), null);
});

function proposal(criteria, files, more) { const p = project(criteria, files, more); git(p.root, "init", "-q", "-b", "main"); git(p.root, "add", "-A"); git(p.root, "commit", "-qm", "agreed"); git(p.root, "commit", "-qm", "proposal", "--allow-empty"); return p; }
test("a target that is not in a shallow checkout is explained", () => { const p = proposal([js("0")]), root = join(dir(), "c"); git(p.root, "clone", "-q", "--depth", "1", pathToFileURL(p.root).href, root); const r = cli({ ...p, root }, "check", "--base", "HEAD^1"); assert.equal(r.status, 2); assert.match(r.stderr, /HEAD\^1 was not found in this checkout[^]*fetch-depth: 2/); });
test("reading the target leaves the user's repository as it was", () => {
  const lib = dir(); git(lib, "init", "-q"); git(lib, "commit", "-qm", "x", "--allow-empty"); const p = project([js("0")]); git(p.root, "init", "-q", "-b", "main"); git(p.root, "submodule", "--quiet", "add", lib, "lib"); git(p.root, "add", "-A"); git(p.root, "commit", "-qm", "agreed"); git(p.root, "commit", "-qm", "proposal", "--allow-empty");
  git(p.root, "config", "submodule.recurse", "true"); git(p.root, "config", "core.splitIndex", "true"); const config = join(p.root, ".git", "modules", "lib", "config"), before = readFileSync(config, "utf8"), shared = () => readdirSync(join(p.root, ".git")).filter((n) => n.startsWith("sharedindex")), old = shared();
  const r = cli(p, "check", "--base", "HEAD^1"); assert.equal(r.status, 0, r.stderr); assert.equal(readFileSync(config, "utf8"), before); assert.deepEqual(shared(), old); git(p.root, "status");
});
test("records of a check against a target stay in the user's own folder", () => {
  const p = proposal([{ api: "asks.mjs" }], { "asks.mjs": "export default async ({ url }) => { await fetch(url); };", "server.mjs": `import { createServer } from "node:http"; createServer((q, s) => s.end("ok")).listen(process.env.PORT);` }, { app: { start: [node, "server.mjs"] } });
  const r = cli(p, "check", "--base", "HEAD^1"); assert.equal(r.status, 0, r.stderr); assert.ok(JSON.parse(r.stdout).checks[0].evidence[0].startsWith(join(p.data, "gate-evidence")));
});
test("what is missing is named in plain words", async () => {
  const [none] = await details({ run: ["no-such-tool-xyz"] }); assert.equal(none, "The program no-such-tool-xyz was not found. Install it, or check its name and the PATH");
  if (!win) { const p = project([{ run: ["./check"] }], { check: "#!/no/such/shell\n" }); chmodSync(join(p.root, "check"), 0o755); freeze(p.root, p.data); assert.equal((await check(p.root, p.data)).checks[0].detail, "The program that the first line of ./check names was not found"); }
  assert.match(hook({ root: dir(), data: dir() }, "approve", { prompt: "approve criteria" }).systemMessage, /^Not approved: there is no quality\.json in this folder/);
});
