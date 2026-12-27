// Apps and checks that behave as real ones do. Every case here once passed wrongly, failed wrongly or left something running.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check, freeze } from "../plugin/src/core.mjs";

const node = process.execPath, win = process.platform === "win32", dir = () => realpathSync(mkdtempSync(join(tmpdir(), "run-")));
const note = `import { writeFileSync as put } from "node:fs"; put("pid-" + process.pid, "");`; // so that a test can see whether it still runs
const serve = (answer, more = "") => `${note} import { createServer } from "node:http"; ${more} createServer((q, s) => { ${answer} }).listen(process.env.PORT);`;
const hello = serve(`s.end("hello");`), get = `export default async ({ url }) => { if (!(await fetch(url)).ok) throw Error("no"); };`;
// `checks` use the app, `runs` are commands. The app is only started when there is a check for it.
async function run({ checks = {}, runs = {}, files = {}, start = [node, "server.mjs"], app = {}, kind = "api", timeoutMs = 15000 }) {
  const root = dir(), data = dir(), all = { "server.mjs": hello, ...files };
  for (const [id, t] of Object.entries(checks)) all[`checks/${id}.mjs`] = t;
  const criteria = [...Object.keys(checks).map((id) => ({ id, text: id, [kind]: `checks/${id}.mjs`, timeoutMs })), ...Object.entries(runs).map(([id, run]) => ({ id, text: id, run, timeoutMs }))];
  all["quality.json"] = JSON.stringify({ version: 1, ...(Object.keys(checks).length && { app: { start, timeoutMs: 15000, ...app } }), criteria });
  for (const [f, t] of Object.entries(all)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); }
  freeze(root, data); const began = Date.now(), r = await check(root, data);
  return { root, ms: Date.now() - began, verdict: r.verdict, all: r.checks.map((c) => `${c.id} ${c.verdict}`), of: Object.fromEntries(r.checks.map((c) => [c.id, c])), said: JSON.stringify(r.checks, null, 1) };
}
const ended = (pid) => { try { process.kill(pid, 0); return existsSync(`/proc/${pid}/stat`) && /^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; } }; // also when the system has not collected it yet
const alive = (pid) => !ended(pid);
const pids = ({ root }) => readdirSync(root).filter((f) => f.startsWith("pid-")).map((f) => Number(f.slice(4)));
const nothingLeft = async (r) => { for (let i = 0; i < 60 && pids(r).some(alive); i++) await new Promise((r) => setTimeout(r, 50)); const left = pids(r).filter(alive); for (const p of left) process.kill(p, "SIGKILL"); assert.ok(pids(r).length); assert.deepEqual(left, []); };

test("a check that fails where nobody looks does not pass", async () => {
  const strict = `import assert from "node:assert/strict";`, r = await run({ checks: {
    "node-test": `${strict} import { test } from "node:test"; export default async ({ url }) => { await fetch(url); await test("x", () => { assert.ok(false); }); };`,
    helper: `import { same } from "../same.mjs"; export default async ({ url }) => { await same(url); };`,
    code: `export default async ({ url }) => { await fetch(url); process.exitCode = 1; };`,
    timer: `${strict} export default async ({ url }) => { await fetch(url); setTimeout(() => assert.fail("too late"), 300); };`,
    restart: `export default async ({ url, restart }) => { await fetch(url); restart(); };`, request: `export default async ({ url }) => { await fetch(url); fetch(new URL("/slow", url)); };`,
    nothing: `export default async ({ url }) => { await fetch(url); throw undefined; };`, rejects: `export default async ({ url }) => { await fetch(url); Promise.reject(); };`, reads: get },
  files: { "same.mjs": `${strict} import { test } from "node:test"; export const same = (url) => test("x", async () => { assert.equal(await (await fetch(url)).text(), "bye"); });`, "server.mjs": serve(`if (q.url !== "/slow") s.end("hello");`) } });
  assert.deepEqual(r.all, ["node-test failed", "helper failed", "code failed", "timer failed", "restart failed", "request failed", "nothing failed", "rejects failed", "reads passed"], r.said);
  for (const [id, why] of [["node-test", /uses node:test/], ["helper", /uses node:test/], ["code", /exit code 1/], ["timer", /too late/], ["restart", /restart\(\) was not awaited/], ["request", /1 of its requests had no answer/], ["nothing", /An error without a message/]]) assert.match(r.of[id].detail, why);
});
test("an early end is no pass, whatever the criterion is called", async () => { const r = await run({ checks: { constructor: `export default async () => { process.exit(0); };` } }); assert.equal(r.verdict, "failed"); assert.match(r.of.constructor.detail, /without a result/); });
test("a restart that did not happen is not taken for one", async () => {
  // As `docker run` or a process manager: the command ends, its server does not.
  const front = `import { spawn } from "node:child_process"; spawn(process.execPath, ["server.mjs"], { detached: true, stdio: "ignore" }).unref(); setInterval(() => {}, 1000);`;
  const r = await run({ start: [node, "front.mjs"], timeoutMs: 40000, files: { "front.mjs": front, "server.mjs": serve(`if (q.method === "POST") kept.push("milk"); s.end(kept.join());`, "const kept = [];") }, checks: { keeps: `import assert from "node:assert/strict"; export default async ({ url, restart }) => { await fetch(url, { method: "POST" }); await restart(); assert.equal(await (await fetch(url)).text(), "milk"); };` } });
  for (const p of pids(r).filter(alive)) process.kill(p, "SIGKILL"); if (!win) { assert.equal(r.verdict, "failed"); assert.match(r.of.keeps.detail, /Something still answers at [^]*was not restarted/); } // on Windows the whole tree is ended
});
test("an old copy that is slow to answer is not tested in place of the new one", async () => {
  const old = createServer((q, s) => setTimeout(() => s.end("old"), 2500)).listen(0); await new Promise((r) => old.once("listening", r)); const { port } = old.address();
  try { const r = await run({ app: { url: `http://localhost:${port}/` }, files: { "server.mjs": "setInterval(() => {}, 1000);" }, checks: { reads: get } }); assert.equal(r.verdict, "blocked", r.said); assert.match(r.of.reads.detail, /already running/); } finally { old.closeAllConnections(); old.close(); }
});
test("the usual port of a protocol is a port", async () => { const r = await run({ app: { url: "http://localhost:80/", timeoutMs: 300 }, files: { "server.mjs": "setInterval(() => {}, 1000);" }, checks: { reads: get } }); assert.match(r.of.reads.detail, /did not answer at|already running at/); });
test("an app that dies behind a command that stays is noticed in the check that did it", async () => {
  const front = `import { spawn } from "node:child_process"; spawn(process.execPath, ["server.mjs"], { stdio: "inherit" }); setInterval(() => {}, 1000);`;
  const r = await run({ start: [node, "front.mjs"], files: { "front.mjs": front, "server.mjs": serve(`s.end("saved"); if (q.method === "POST") setTimeout(() => { throw Error("cannot save"); }, 5);`) }, checks: { adds: `export default async ({ url }) => { await fetch(url, { method: "POST" }); };`, reads: get } });
  assert.deepEqual(r.all, ["adds failed", "reads passed"], r.said); assert.match(r.of.adds.detail, /no longer answers[^]*cannot save/);
  const quits = await run({ files: { "server.mjs": serve(`if (q.url === "/save") process.exit(1); s.end("hello");`) }, checks: { saves: `export default async ({ url }) => { await fetch(new URL("/save", url)); };` } }); assert.match(quits.of.saves.detail, /^fetch failed\nThe app ended by itself \(exit code 1\)\./); await nothingLeft(r);
});
test("one bad check does not decide the next", async () => {
  const callback = `import assert from "node:assert/strict"; import { get } from "node:http"; export default ({ url }) => new Promise((ok) => get(url, (r) => { r.resume(); r.on("end", () => { assert.equal(r.statusCode, 201); ok(); }); }));`;
  const [r, slow] = await Promise.all([run({ timeoutMs: 1000, checks: { callback, hangs: `await new Promise(() => {}); export default async () => {};`, reads: get } }),
    run({ timeoutMs: 1500, files: { "server.mjs": hello.replace("createServer((", `const wait = existsSync("again") ? 2500 : 0; writeFileSync("again", ""); setTimeout(() => createServer((`).replace(/;$/, ", wait);").replace("import {", `import { existsSync, writeFileSync } from "node:fs"; import {`) }, checks: { restarts: `export default async ({ url, restart }) => { await fetch(url); await restart(); };`, reads: get } })]);
  assert.deepEqual(r.all, ["callback failed", "hangs failed", "reads passed"], r.said); assert.match(r.of.callback.detail, /200 !== 201/); assert.match(r.of.hangs.detail, /did not finish in 1000 ms/);
  assert.deepEqual(slow.all, ["restarts failed", "reads passed"], slow.said); assert.match(slow.of.restarts.detail, /did not finish in 1500 ms/); await nothingLeft(slow);
});
test("an app may be slow, answer with errors while it starts, or end when its input does", async () => {
  const input = hello + ` process.stdin.on("end", () => process.exit(0)).resume();`, slow = serve(`setTimeout(() => s.end("hello"), q.url === "/" ? 2200 : 0);`), early = serve(`s.statusCode = Date.now() > ready ? 200 : 502; s.end();`, "const ready = Date.now() + 1500;");
  for (const r of await Promise.all([input, slow, early].map((t) => run({ files: { "server.mjs": t }, checks: { reads: get.replace("fetch(url)", `fetch(new URL("/a", url))`) } })))) assert.equal(r.verdict, "passed", r.said);
});
test("a WebSocket counts as using the app", async () => {
  const server = `import { createServer } from "node:http"; createServer((q, s) => s.end("hello")).listen(process.env.PORT).on("upgrade", (q, k) => { k.on("error", () => {}); k.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: x\\r\\nConnection: Upgrade\\r\\n\\r\\nhello"); });`;
  const r = await run({ files: { "server.mjs": server }, checks: { asks: `import { get } from "node:http"; export default ({ url }) => new Promise((ok, no) => get(url, { headers: { connection: "upgrade", upgrade: "x" } }).on("upgrade", (r, k, first) => { const end = () => { k.destroy(); ok(); }; if (first.length) end(); else k.once("data", end); }).on("error", no));` } }); assert.equal(r.verdict, "passed", r.said);
});
test("pictures do not replace each other, whatever their names", async () => {
  const standIn = `exports.chromium = { launch: async () => ({ close: async () => {}, newContext: async ({ baseURL }) => { const on = {}, page = { goto: async () => { await fetch(baseURL); on.response?.({ url: () => baseURL }); }, screenshot: async ({ path }) => require("fs").writeFileSync(path, "png") }; return { on: (e, f) => { on[e] = f; }, newPage: async () => page, pages: () => [page], close: async () => {} }; } }) };`;
  const r = await run({ kind: "web", files: { "node_modules/playwright/index.js": standIn }, checks: { order: `export default async ({ page, shot }) => { await page.goto("/"); await shot("注文前"); await shot("注文後"); await shot("end"); };` } });
  assert.equal(r.verdict, "passed", r.said); const pictures = r.of.order.evidence.filter((f) => f.endsWith("png")); assert.equal(new Set(pictures).size, 4); assert.ok(pictures.every(existsSync));
});

const sh = { skip: win && "these commands are for sh" };
test("what a command leaves running is stopped, and does not hold it up", sh, async () => {
  const r = await run({ runs: { tests: ["sh", "-c", `"${node}" server.mjs & sleep 0.5; echo all passed`] } }); assert.equal(r.verdict, "passed", r.said); assert.ok(r.ms < 8000, String(r.ms)); await nothingLeft(r);
});
test("a server that a command starts under `timeout`, which gives it a group of its own, is stopped too", { skip: process.platform !== "linux" && "only Linux lists what belongs to a command" }, async () => {
  const r = await run({ runs: { tests: ["sh", "-c", `for i in 1 2 3 4 5 6 7 8; do sleep 20 & done; timeout 20 "${node}" server.mjs & sleep 0.5; echo all passed`] } }); assert.equal(r.verdict, "passed", r.said); await nothingLeft(r);
});
test("a check ends at its limit, also when something that left it holds the output", async () => {
  const r = await run({ timeoutMs: 1000, runs: { slow: [node, "-e", `require("child_process").spawn(process.execPath, ["-e", "require('fs').writeFileSync('pid-' + process.pid, ''); setTimeout(() => {}, 15000)"], { detached: true, stdio: "inherit" }).unref(); setInterval(() => {}, 1000)`] } });
  for (const p of pids(r).filter(alive)) process.kill(p, "SIGKILL"); assert.equal(r.verdict, "failed"); assert.match(r.of.slow.detail, /time limit of 1000 ms/); assert.ok(r.ms < 10000, String(r.ms));
});
test("a script gets a moment to end what it started", sh, async () => {
  const server = `import { existsSync, rmSync, writeFileSync } from "node:fs"; if (existsSync("lock")) { console.error("another copy is running"); process.exit(1); } writeFileSync("lock", ""); process.on("SIGTERM", () => setTimeout(() => { rmSync("lock"); process.exit(0); }, 200)); setInterval(() => {}, 1000);`;
  const once = ["sh", "-c", `"${node}" server.mjs & trap "kill $!" EXIT; sleep 0.5; test -e lock`], r = await run({ files: { "server.mjs": server }, runs: { first: once } }); assert.equal(r.verdict, "passed", r.said); assert.equal(existsSync(join(r.root, "lock")), false);
});
test("the app is asked to end after the checks too, and nothing of it stays", sh, async () => {
  // As turbo or `docker compose up`: the server has a group of its own, and ends when the command is asked to.
  const front = `import { spawn } from "node:child_process"; const c = spawn(process.execPath, ["server.mjs"], { detached: true, stdio: "ignore" }); process.on("SIGTERM", () => c.kill()); c.on("exit", () => process.exit(0));`;
  const crash = { files: { "server.mjs": serve(`if (q.url === "/crash") process.exit(1); s.end("hello");`), "worker.mjs": `${note} setInterval(() => {}, 1000);` }, start: ["sh", "-c", `"${node}" worker.mjs & exec "${node}" server.mjs`], checks: { crash: `export default async ({ url }) => { await fetch(new URL("/crash", url)); };`, reads: get } };
  const [asked, crashed] = await Promise.all([run({ start: [node, "front.mjs"], files: { "front.mjs": front }, checks: { reads: get } }), run(crash)]);
  assert.equal(asked.verdict, "passed", asked.said); assert.deepEqual(crashed.all, ["crash failed", "reads passed"], crashed.said); await nothingLeft(asked); await nothingLeft(crashed);
});
