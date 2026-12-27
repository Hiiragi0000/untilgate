import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check, freeze, parse } from "../plugin/src/core.mjs";

const node = process.execPath, dir = () => realpathSync(mkdtempSync(join(tmpdir(), "api-")));
// A notes API that keeps its notes in a file. `broken` changes one thing.
const server = (broken = "") => `import { createServer } from "node:http"; import { existsSync, readFileSync, writeFileSync } from "node:fs";
const broken = ${JSON.stringify(broken)}; let notes = existsSync("notes.json") ? JSON.parse(readFileSync("notes.json", "utf8")) : [];
const save = () => { if (broken !== "memory") writeFileSync("notes.json", JSON.stringify(notes)); };
if (broken === "late" || broken === "never") process.on("SIGTERM", () => setTimeout(() => { if (broken === "late") save(); process.exit(0); }, 300));
createServer(async (q, s) => { const send = (code, body) => { s.writeHead(code, { "content-type": "application/json" }); s.end(JSON.stringify(body)); };
  if (q.method === "GET") return send(200, notes);
  let text = ""; for await (const c of q) text += c; const { title } = JSON.parse(text);
  if (broken === "crash") { console.error("cannot save"); process.exit(5); }
  if (!title && broken !== "accepts-empty") return send(400, { error: "title is required" });
  notes.push({ title }); if (broken !== "late" && broken !== "never") save(); send(201, { title }); }).listen(process.env.PORT);`;
const head = `import assert from "node:assert/strict"; const post = (url, body) => fetch(new URL("/notes", url), { method: "POST", body: JSON.stringify(body) });`;
const checks = {
  refuses: `${head} export default async ({ url }) => { assert.equal((await post(url, {})).status, 400); };`,
  keeps: `${head} export default async ({ url, restart }) => { assert.equal((await post(url, { title: "milk" })).status, 201); await restart(); assert.ok((await (await fetch(url)).json()).some((n) => n.title === "milk")); };`,
};
function project({ broken, use = ["refuses", "keeps"], own = {}, start = [node, "server.mjs"] } = {}) {
  const root = dir(), data = dir(), put = (f, t) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); };
  put("server.mjs", server(broken)); const all = { ...Object.fromEntries(use.map((k) => [k, checks[k]])), ...own }; for (const [id, t] of Object.entries(all)) put(`checks/${id}.mjs`, t);
  put("quality.json", JSON.stringify({ version: 1, app: { start, timeoutMs: 15000 }, criteria: Object.keys(all).map((id) => ({ id, text: id, api: `checks/${id}.mjs`, timeoutMs: 15000 })) }));
  freeze(root, data); return { root, data };
}
const run = async (o) => { const p = project(o), r = await check(p.root, p.data); return { ...r, ...Object.fromEntries(r.checks.map((c) => [c.id, c])) }; };

test("a correct API passes without a browser and leaves the list of requests", async () => {
  const r = await run(); assert.equal(r.verdict, "passed", JSON.stringify(r.checks)); assert.match(readFileSync(r.keeps.evidence[0], "utf8"), /^POST \/notes -> 201\n\(restarted\)\nGET \/ -> 200\n$/);
});
test("each broken API fails the check that covers it", async () => {
  let r = await run({ broken: "accepts-empty" }); assert.deepEqual([r.refuses.verdict, r.keeps.verdict], ["failed", "passed"]); assert.match(r.refuses.detail, /201 !== 400[^]*POST \/notes -> 201/);
  r = await run({ broken: "memory" }); assert.deepEqual([r.refuses.verdict, r.keeps.verdict], ["passed", "failed"]);
});
test("an API that ends during a check fails it, and the next check gets a new one", async () => {
  const r = await run({ broken: "crash", own: { reads: `export default async ({ url }) => { if (!(await fetch(url)).ok) throw Error("no"); };` } }); assert.deepEqual(r.checks.map((c) => c.verdict), ["failed", "failed", "passed"]); assert.match(r.refuses.detail, /cannot save/);
});
test("a restart lets the app save first, and does not hide an app that never saves", { skip: process.platform === "win32" && "Windows cannot ask a program to end" }, async () => {
  const [late, npm, never] = await Promise.all([run({ broken: "late", use: ["keeps"] }), run({ broken: "late", use: ["keeps"], start: ["sh", "-c", `"${node}" server.mjs & trap "exit 0" TERM; wait`] }), run({ broken: "never", use: ["keeps"] })]);
  assert.equal(late.verdict, "passed", late.keeps.detail); assert.equal(npm.verdict, "passed", npm.keeps.detail); assert.equal(never.verdict, "failed");
});
test("a check that never asks the app does not pass, and any HTTP client counts", async () => {
  const r = await run({ use: [], own: {
    idle: "export default async () => {};", restarts: "export default async ({ restart }) => { await restart(); };",
    elsewhere: `import { createServer } from "node:http"; export default async () => { const s = createServer((q, a) => a.end()).listen(0); await new Promise((r) => s.once("listening", r)); await fetch("http://localhost:" + s.address().port); s.closeAllConnections(); s.close(); };`,
    http: `import { get } from "node:http"; export default ({ url }) => new Promise((ok, no) => get(url, (r) => { r.resume(); r.on("end", ok); }).on("error", no));` } });
  assert.deepEqual(r.checks.map((c) => c.verdict), ["failed", "failed", "failed", "passed"], JSON.stringify(r.checks)); assert.match(r.idle.detail, /never got an answer/);
});
test("the example in the README notices, on a later run, that saving broke", { skip: process.platform === "win32" && "Windows cannot ask a program to end" }, async () => {
  const kept = /```js\r?\n\/\/ checks\/kept\.mjs\r?\n([^]*?)```/.exec(readFileSync(new URL("../README.md", import.meta.url), "utf8"))[1], p = project({ use: [], own: { kept } });
  for (const [broken, want] of [["", "passed"], ["", "passed"], ["memory", "failed"]]) { writeFileSync(join(p.root, "server.mjs"), server(broken)); const r = await check(p.root, p.data); assert.equal(r.verdict, want, JSON.stringify(r.checks)); }
});
test("a criterion names one kind of check", () => { const p = (c) => () => parse(JSON.stringify({ version: 1, app: { start: ["x"] }, criteria: [{ id: "a", text: "a", ...c }] })); assert.throws(p({ web: "a.mjs", api: "a.mjs" }), /needs either/); assert.throws(p({ api: 1 }), /needs either/); p({ api: "a.mjs" })(); });
