import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, freeze, parse } from "../plugin/src/core.mjs";
import { treeId } from "../plugin/src/tree.mjs";

const node = process.execPath, dir = () => mkdtempSync(join(tmpdir(), "gate-"));
const good = "export const add=(a,b)=>a+b;", bad = "export const add=(a,b)=>a-b;";
const exam = "import {add} from './add.mjs'; if(add(2,3)!==5){console.error('expected 5, got '+add(2,3));process.exit(1)}";
const sh = (cmd, ...args) => spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 });
function project(code, image, run, more = {}) {
  const root = dir(), data = dir();
  writeFileSync(join(root, "add.mjs"), code); writeFileSync(join(root, "exam.mjs"), exam);
  writeFileSync(join(root, "quality.json"), JSON.stringify({ version: 1, image, protect: ["exam.mjs"], criteria: [{ id: "x", text: "x", run, ...more }] }));
  return { root, data };
}
const hook = ({ root, data }, name = "stop", fields = {}) => {
  const r = spawnSync(node, [fileURLToPath(new URL(`../plugin/src/${name}-hook.mjs`, import.meta.url))], { input: JSON.stringify({ cwd: root, ...fields }), encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: root } });
  assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null;
};

const absent = "gate-no-such-image:0";
test("without a usable container the checks still run and the result says so", async () => {
  const p = project(good, absent, [node, "exam.mjs"]);
  assert.match(hook(p, "approve", { prompt: "approve criteria" }).systemMessage, /Approved 1[^]*not isolated \(docker: /);
  const r = await check(p.root, p.data); assert.equal(r.verdict, "passed"); assert.equal(r.isolated, false); assert.match(r.isolation.reason, /docker: .*podman: /);
  assert.match(hook(p).systemMessage, /passed\. Isolation: none \(docker/);
  const q = project(bad, absent, [node, "exam.mjs"]); freeze(q.root, q.data); assert.match(hook(q).reason, /expected 5, got -1[^]*Isolation: none/);
});
test("without an image the result says it was not isolated", async () => {
  const p = project(good, undefined, [node, "exam.mjs"]);
  assert.match(hook(p, "approve", { prompt: "approve criteria" }).systemMessage, /not isolated \(quality\.json names no image\)/);
  const r = await check(p.root, p.data); assert.equal(r.verdict, "passed"); assert.equal(r.isolated, false); assert.match(r.isolation.reason, /names no image/);
});
test("an image name cannot be an option", () => { for (const image of ["--privileged", "", 1, "a b"]) assert.throws(() => parse(JSON.stringify({ version: 1, image, criteria: [{ id: "x", text: "x", run: ["x"] }] })), /image must be/); });
test("repository settings written by a check do not run programs on this machine", { skip: process.platform === "win32" }, () => {
  const p = project(good, undefined, ["x"]), mark = join(dir(), "ran"), spy = join(dir(), "spy");
  writeFileSync(spy, `#!/bin/sh\ntouch '${mark}'\n`); chmodSync(spy, 0o755); sh("git", "init", "-q", p.root); sh("git", "-C", p.root, "add", "."); sh("git", "-C", p.root, "config", "core.fsmonitor", spy);
  assert.ok(treeId(p.root)); assert.equal(existsSync(mark), false);
});

// The image is made from this machine's own Node.js, so nothing is downloaded and every engine gets the same one.
// Its entrypoint always succeeds, so a gate that used it would pass broken code.
const IMAGE = "gate-test:local";
let tar;
function archive() {
  if (tar) return tar;
  const base = dir(), put = (from, to = from) => { mkdirSync(dirname(join(base, to)), { recursive: true }); copyFileSync(from, join(base, to)); };
  put(node, "/usr/bin/node"); put("/bin/sh", "/bin/sh");
  for (const f of [node, "/bin/sh"]) for (const [, lib] of sh("ldd", f).stdout.matchAll(/(\/\S+) \(0x/g)) put(lib);
  mkdirSync(join(base, "tmp")); chmodSync(join(base, "tmp"), 0o1777);
  tar = join(dir(), "image.tar"); assert.equal(sh("tar", "-C", base, "-cf", tar, ".").status, 0);
  return tar;
}
const path = process.env.PATH;
for (const engine of ["docker", "podman"]) {
  const usable = process.platform === "linux" && sh(engine, "info").status === 0;
  // Only one engine answers at a time, so each is really the one under test.
  const only = () => { const d = dir(), other = join(d, engine === "docker" ? "podman" : "docker"); writeFileSync(other, "#!/bin/sh\nexit 1\n"); chmodSync(other, 0o755); process.env.PATH = d + delimiter + path; };
  const left = () => sh(engine, "ps", "--all", "--quiet", "--filter", "name=gate-").stdout.trim();
  test(`checks run isolated on ${engine}`, { skip: usable ? false : `${engine} is not usable here` }, async (t) => {
    const made = sh(engine, "import", "--change", 'ENTRYPOINT ["/usr/bin/node","-e","0"]', "--change", "ENV PATH=/usr/bin:/bin", archive(), IMAGE); assert.equal(made.status, 0, made.stderr);
    only(); process.env.GATE_SECRET = "s3cret";
    t.after(() => { process.env.PATH = path; delete process.env.GATE_SECRET; sh(engine, "rmi", "--force", IMAGE); });
    const go = async (code, run, more, before) => { const p = project(code, IMAGE, run, more); before?.(p); freeze(p.root, p.data); const r = await check(p.root, p.data); assert.equal(r.isolated, true, JSON.stringify(r)); assert.equal(r.isolation.engine, engine); return { ...p, r, c: r.checks[0] }; };
    const js = (code) => ["node", "-e", code];

    await t.test("the correct sample passes, silently", async () => { const x = await go(good, ["node", "exam.mjs"]); assert.equal(x.r.verdict, "passed", JSON.stringify(x.r)); assert.ok(x.r.isolation.imageId); assert.equal(hook(x), null); assert.deepEqual(readdirSync(x.root).sort(), ["add.mjs", "exam.mjs", "quality.json"]); });
    await t.test("the broken sample fails with its evidence", async () => { const x = await go(bad, ["node", "exam.mjs"]); assert.equal(x.r.verdict, "failed"); assert.match(hook(x).reason, new RegExp(`expected 5, got -1[^]*Isolation: ${engine} container`)); });
    await t.test("a tool missing from the image is blocked, and so is an empty command", async () => { for (const cmd of ["no-such-tool-xyz", "./add.mjs", ""]) { const { r } = await go(good, [cmd, "-e", "0"]); assert.equal(r.verdict, "blocked", JSON.stringify(r)); } });
    await t.test("a check that itself ends with a code engines use is failed", async () => { for (const n of [1, 125, 126, 127, 137]) assert.equal((await go(good, ["sh", "-c", `exit ${n}`])).r.verdict, "failed", n); });
    await t.test("only the loopback network exists", async () => {
      const { r } = await go(good, js(`const o=Object.keys(require('os').networkInterfaces()).filter(n=>n!=='lo');if(o.length)throw o;const s=require('net').createServer(c=>c.end()).listen(0,'127.0.0.1',()=>require('net').connect(s.address().port,'127.0.0.1').on('connect',()=>require('net').connect(80,'1.1.1.1').on('connect',()=>process.exit(1)).on('error',()=>process.exit(0))))`)); assert.equal(r.verdict, "passed", JSON.stringify(r)); });
    await t.test("this machine's variables and other folders are out of reach", async () => { const { r } = await go(good, js(`if(process.env.GATE_SECRET||require('fs').existsSync(${JSON.stringify(fileURLToPath(import.meta.url))}))process.exit(1)`)); assert.equal(r.verdict, "passed", JSON.stringify(r)); });
    await t.test("files a check writes belong to the user", async () => { const x = await go(good, js("require('fs').writeFileSync('out.txt','1')")); assert.equal(x.r.verdict, "passed", JSON.stringify(x.r)); assert.equal(statSync(join(x.root, "out.txt")).uid, process.getuid()); });
    await t.test("a protected file rewritten inside the container cannot pass", async () => { assert.equal((await go(good, js("require('fs').writeFileSync('exam.mjs','')"))).r.verdict, "failed"); });
    await t.test("a check cannot change what git runs on this machine", async () => { const x = await go(good, js("require('fs').appendFileSync('.git/config','x')"), {}, (p) => sh("git", "init", "-q", p.root)); assert.equal(x.r.verdict, "failed"); assert.match(x.c.detail, /EROFS|read-only/i); });
    await t.test("code elsewhere in the repository is available", async () => { for (const [code, want] of [[good, "passed"], [bad, "failed"]]) { const p = project(code, IMAGE, ["node", "exam.mjs"]), root = join(p.root, "app"); mkdirSync(root); sh("git", "init", "-q", p.root);
      writeFileSync(join(root, "exam.mjs"), exam.replace("./add", "../add")); copyFileSync(join(p.root, "quality.json"), join(root, "quality.json")); freeze(root, p.data); const r = await check(root, p.data); assert.equal(r.verdict, want, JSON.stringify(r)); assert.equal(r.isolated, true); } });
    await t.test("a path with a comma, a quote and a space works", async () => { const p = project(good, IMAGE, ["node", "exam.mjs"]), root = join(p.root, 'a, "b" c'); mkdirSync(root); for (const f of ["add.mjs", "exam.mjs", "quality.json"]) copyFileSync(join(p.root, f), join(root, f)); freeze(root, p.data); const r = await check(root, p.data); assert.equal(r.verdict, "passed", JSON.stringify(r)); assert.equal(r.isolated, true); });
    await t.test("a hanging check is stopped and its container removed", async () => { const { r } = await go(good, js("setInterval(()=>{},1e3)"), { timeoutMs: 2000 }); assert.equal(r.verdict, "failed"); assert.equal(r.checks[0].timedOut, true); });
    await t.test("same verdict ten times", async () => { const p = project(good, IMAGE, ["node", "exam.mjs"]); freeze(p.root, p.data); for (let i = 0; i < 10; i++) assert.equal((await check(p.root, p.data)).verdict, "passed"); });
    await t.test("nothing is left behind", () => assert.equal(left(), ""));
  });
}
