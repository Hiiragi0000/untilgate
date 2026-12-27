// The browser is real when Playwright is installed. Otherwise only the tests that need no page run, with a stand-in for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check, freeze, parse, store } from "../plugin/src/core.mjs";
import { evidenceDir } from "../plugin/src/app.mjs";

const node = process.execPath, dir = () => realpathSync(mkdtempSync(join(tmpdir(), "web-")));
let real; try { real = dirname(createRequire(import.meta.url).resolve("playwright/package.json")); } catch { /* not installed */ }
const skip = real ? false : "needs Playwright";
const app = (page) => `import { createServer } from "node:http"; import { writeFileSync } from "node:fs"; writeFileSync("pid", String(process.pid));
createServer((q, s) => { s.setHeader("content-type", "text/html"); s.end(${JSON.stringify(page)}); }).listen(process.env.PORT);`;
const counter = (step) => `<button onclick="n.textContent=+n.textContent+${step}">Add</button><p id="n">0</p>`;
const operate = `import assert from "node:assert/strict";
export default async ({ page, shot }) => { await page.goto("/"); await page.getByRole("button", { name: "Add" }).click(); await shot("added"); assert.equal(await page.locator("#n").textContent(), "1"); };`;
const visit = `export default async ({ page }) => { await page.goto("/"); };`;
const standIn = `exports.chromium = { launch: async () => ({ close: async () => {}, newContext: async ({ baseURL }) => { const on = {}; const page = { goto: async (p) => { await fetch(new URL(p, baseURL)); on.response?.({ url: () => baseURL }); }, screenshot: async ({ path }) => require("fs").writeFileSync(path, "png") };
  return { on: (e, f) => { on[e] = f; }, newPage: async () => page, pages: () => [page], close: async () => {} }; } }) };`;
function project({ page = counter(1), checks = { adds: operate }, web = {}, server = app(page), browser = "real", more = [] } = {}) {
  const root = dir(), data = dir(), put = (f, t) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); };
  put("server.mjs", server); for (const [id, t] of Object.entries(checks)) put(`checks/${id}.mjs`, t);
  if (browser === "real") put("node_modules/playwright/index.js", `module.exports = require(${JSON.stringify(real ?? "")});`);
  if (browser === "stand-in") put("node_modules/playwright/index.js", standIn);
  put("quality.json", JSON.stringify({ version: 1, app: { start: [node, "server.mjs"], timeoutMs: 15000, ...web }, criteria: [...Object.keys(checks).map((id) => ({ id, text: id, web: `checks/${id}.mjs`, timeoutMs: 8000 })), ...more] }));
  freeze(root, data); return { root, data, put };
}
const verdict = async (p) => { const r = await check(p.root, p.data); return { ...r, first: r.checks[0] }; };
const ended = (pid) => { try { process.kill(pid, 0); return existsSync(`/proc/${pid}/stat`) && /^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; } }; // also when the system has not collected it yet
const gone = async (root) => { const pid = Number(readFileSync(join(root, "pid"), "utf8")); for (let i = 0; i < 40; i++) { if (ended(pid)) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

test("a correct page passes and leaves pictures", { skip }, async () => {
  const p = project(), r = await verdict(p); assert.equal(r.verdict, "passed", r.first.detail); assert.equal(r.isolated, false);
  assert.deepEqual(r.first.evidence.map((f) => f.split(/[\\/]/).at(-1)), ["1-adds-added.png", "1-adds-end.png"]); for (const f of r.first.evidence) assert.equal(readFileSync(f).subarray(1, 4).toString(), "PNG");
  assert.ok(await gone(p.root), "the app is still running");
});
test("broken pages fail with what the browser saw", { skip }, async () => {
  let r = await verdict(project({ page: counter(2) })); assert.equal(r.verdict, "failed"); assert.match(r.first.detail, /2[^]*1[^]*Screenshot: .*end\.png/);
  r = await verdict(project({ page: `<script>throw Error("boom at start")</script>`, checks: { adds: operate.replace(".click()", ".click({ timeout: 500 })") } })); assert.equal(r.verdict, "failed"); assert.match(r.first.detail, /error in the page: boom at start/);
});
test("each check gets a clean browser", { skip }, async () => {
  const once = `import assert from "node:assert/strict"; export default async ({ page }) => { await page.goto("/"); assert.equal(await page.evaluate(() => { const v = localStorage.v ?? "none"; localStorage.v = "1"; return v; }), "none"); };`;
  assert.equal((await verdict(project({ checks: { a: once, b: once } }))).verdict, "passed");
});
test("a forgotten await does not pass", { skip }, async () => {
  const r = await verdict(project({ page: "<p>no button</p>", checks: { adds: `export default async ({ page }) => { await page.goto("/"); page.getByRole("button", { name: "Add" }).click(); };` } })); assert.equal(r.verdict, "failed"); assert.match(r.first.detail, /not awaited/);
});
test("checks that prove nothing fail", async () => {
  const none = await verdict(project({ browser: "stand-in", checks: { idle: "export default async () => {};", quits: "export default async () => { process.exit(0); };" } }));
  assert.deepEqual(none.checks.map((c) => c.verdict), ["failed", "failed"]); assert.match(none.first.detail, /never opened the app/); assert.match(none.checks[1].detail, /without a result/);
  const hangs = await verdict(project({ browser: "stand-in", checks: { hang: `export default () => new Promise(() => { setInterval(() => {}, 1000); });` } })); assert.equal(hangs.verdict, "failed", hangs.first.detail);
});
test("the app gets a free port, is built first and is stopped, also after a check ends early", async () => {
  const p = project({ browser: "stand-in", checks: { opens: visit }, web: { build: [node, "-e", "require('fs').writeFileSync('built','')"] } }); let r = await verdict(p); assert.equal(r.verdict, "passed", r.first.detail); assert.ok(existsSync(join(p.root, "built"))); assert.ok(await gone(p.root));
  const q = project({ browser: "stand-in", checks: { quits: "export default async () => { process.exit(0); };" } }); r = await verdict(q); assert.equal(r.verdict, "failed"); assert.ok(await gone(q.root));
});
test("an app that does not start is reported, never passed", async () => {
  const run = async (o) => { const r = await verdict(project({ browser: "stand-in", checks: { opens: visit }, ...o })); return [r.verdict, r.first.detail]; };
  let [v, d] = await run({ server: "console.error('no config'); process.exit(3)" }); assert.equal(v, "failed"); assert.match(d, /ended by itself \(exit code 3\)[^]*no config/);
  [v, d] = await run({ server: "setInterval(()=>{},1000)", web: { timeoutMs: 800 } }); assert.equal(v, "failed"); assert.match(d, /did not answer/);
  [v, d] = await run({ web: { build: [node, "-e", "console.log('type error');process.exit(2)"] } }); assert.equal(v, "failed"); assert.match(d, /build failed[^]*type error/);
  [v] = await run({ web: { start: ["no-such-tool-xyz"] } }); assert.equal(v, "blocked");
});
test("an old copy that is still running is not tested instead", async () => {
  const s = createServer((q, a) => a.end("old")).listen(0); await new Promise((r) => s.once("listening", r));
  try { const r = await verdict(project({ browser: "stand-in", checks: { opens: visit }, web: { url: `http://localhost:${s.address().port}/` } })); assert.equal(r.verdict, "blocked"); assert.match(r.first.detail, /already running/); } finally { s.close(); }
});
test("without Playwright the check is blocked, not passed", async () => {
  const old = process.env.NODE_PATH; delete process.env.NODE_PATH;
  try { const r = await verdict(project({ browser: "none", checks: { opens: visit } })); assert.equal(r.verdict, "blocked"); assert.match(r.first.detail, /npm install --save-dev playwright/); } finally { if (old !== undefined) process.env.NODE_PATH = old; }
});
test("a browser check is protected without being listed, and what it imports is named", async () => {
  const p = project({ browser: "stand-in", checks: { opens: `import "./helper.mjs"; ${visit}` } }); p.put("checks/helper.mjs", "");
  assert.deepEqual(freeze(p.root, p.data, { replace: true }).unprotected, ["checks/helper.mjs", "server.mjs"]);
  p.put("checks/opens.mjs", "export default async () => {};"); const r = await verdict(p); assert.equal(r.verdict, "failed"); assert.match(r.first.detail, /checks[\\/]opens\.mjs/);
});
test("mistakes in the web part are explained", () => {
  const c = [{ id: "a", text: "a", web: "a.mjs" }], bad = (o, m) => assert.throws(() => parse(JSON.stringify({ version: 1, criteria: c, ...o })), m);
  bad({}, /top level/); bad({ app: { start: "npm start" } }, /app\.start/); bad({ app: { start: ["x"], url: "https://example.com/" } }, /on this machine/); bad({ app: { start: ["x"], url: "http://localhost:80@example.com/" } }, /on this machine/);
  bad({ app: { start: ["x"] }, criteria: [{ ...c[0], manual: true }] }, /needs either/); parse(JSON.stringify({ version: 1, criteria: c, app: { start: ["x"] } }));
});
test("only the latest runs keep their pictures", () => {
  const base = dir(); mkdirSync(join(base, "mine")); for (let i = 0; i < 25; i++) mkdirSync(evidenceDir(base, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()));
  const left = readdirSync(base).sort(); assert.equal(left.length, 21); assert.ok(left.includes("mine") && left[0].startsWith("2026-01-01T00-05"));
});
test("the kept result points to the pictures", async () => { const p = project({ browser: "stand-in", checks: { opens: visit } }); await check(p.root, p.data); assert.ok(existsSync(store(p.root, p.data).read("last.json").checks[0].evidence[0])); });
test("running out of time is said aloud, and nothing is left running", async () => {
  const p = project({ browser: "stand-in", checks: { opens: `import { writeFileSync } from "node:fs"; export default async ({ page }) => { await page.goto("/"); writeFileSync("reached", ""); await new Promise(() => setInterval(() => {}, 1000)); };` } });
  const r = spawnSync(node, [fileURLToPath(new URL("../plugin/src/stop-hook.mjs", import.meta.url))], { input: "{}", encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: p.data, CLAUDE_PROJECT_DIR: p.root, UNTILGATE_LIMIT_MS: "5000" } });
  assert.equal(r.status, 0, r.stderr); assert.match(JSON.parse(r.stdout).systemMessage, /^NOT VERIFIED: .*did not finish/); assert.ok(existsSync(join(p.root, "reached"))); assert.ok(await gone(p.root), "the app is still running");
});
test("a page error that a check throws, or a route it left open, does not decide the next check", { skip }, async () => {
  const checks = { quiet: `export default async ({ page }) => { page.on("pageerror", (e) => { throw e; }); await page.goto("/"); await page.waitForTimeout(300); };`,
    loading: `export default async ({ page }) => { await page.route("**/items", async (route) => { await new Promise((r) => setTimeout(r, 1000)); await route.fulfill({ response: await route.fetch() }); }); await page.goto("/items-page"); };`,
    title: `import assert from "node:assert/strict"; export default async ({ page }) => { await page.goto("/ok"); await page.waitForTimeout(1200); assert.equal(await page.locator("h1").textContent(), "Hi"); };` };
  const server = app("").replace(`s.end("")`, `s.end(q.url === "/" ? "<script>throw Error('boom')</script>" : q.url === "/items-page" ? "<script>fetch('/items')</script>" : "<h1>Hi</h1>")`);
  const r = await verdict(project({ server, checks })); assert.equal(r.checks[0].verdict, "failed"); assert.match(r.first.detail, /boom/); assert.equal(r.checks[2].verdict, "passed", r.checks[2].detail);
});
test("a picture during a check does not resize the page", { skip }, async () => {
  const page = `<p style="height:3000px">tall</p><script>addEventListener("resize", () => { document.title = "resized"; })</script>`;
  const r = await verdict(project({ page, checks: { still: `import assert from "node:assert/strict"; export default async ({ page, shot }) => { await page.goto("/"); await shot("now"); assert.equal(await page.title(), ""); };` } })); assert.equal(r.verdict, "passed", r.first.detail);
});
