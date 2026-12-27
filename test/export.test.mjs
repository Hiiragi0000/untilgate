import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, freeze, store } from "../plugin/src/core.mjs";

const node = process.execPath, dir = () => realpathSync(mkdtempSync(join(tmpdir(), "exp-")));
function project() {
  const root = dir(), config = dir(), data = join(config, "plugins", "data", "untilgate-inline"), out = dir(), git = (...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  writeFileSync(join(root, "server.mjs"), `import { createServer } from "node:http"; createServer((q, s) => s.end("ok")).listen(process.env.PORT);`);
  writeFileSync(join(root, "asks.mjs"), `export default async ({ url }) => { await fetch(url); };`);
  writeFileSync(join(root, "quality.json"), JSON.stringify({ version: 1, app: { start: [node, "server.mjs"] }, criteria: [{ id: "says", text: "Prints", run: [node, "-e", "console.log('token-123')"] }, { id: "asks", text: "Answers", api: "asks.mjs" }] }));
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "x");
  const app = (...args) => { const r = spawnSync(node, [fileURLToPath(new URL("../app/main.mjs", import.meta.url)), ...args], { cwd: root, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: config } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  return { root, data, app, git, file: join(out, "evidence.json") };
}

test("an export names the version, the criteria and the result, without the output", async () => {
  const p = project(); assert.match(p.app("export", p.file).err, /nothing has been approved/);
  freeze(p.root, p.data); assert.equal(p.app("export", p.file).code, 0); assert.equal(JSON.parse(readFileSync(p.file)).result, null);
  const r = await check(p.root, p.data); assert.equal(r.verdict, "passed", JSON.stringify(r.checks)); assert.match(r.checks[0].detail, /token-123/);
  assert.match(p.app("export", p.file).err, /already exists/); const file = p.file + "2"; assert.equal(p.app("export", file).code, 0);
  const text = readFileSync(file, "utf8"), e = JSON.parse(text); assert.doesNotMatch(text.replace(/console\.log\('token-123'\)/g, ""), /token-123/);
  assert.deepEqual([e.result.commit, e.result.modified, e.result.verdict, e.approved.criteria.criteria.length, e.result.checks[1].files.length], [p.git("rev-parse", "HEAD"), false, "passed", 2, 1]);
  assert.match(p.app("verify", file).out, /^unchanged[^]*unchanged: 1-asks-requests\.txt/); assert.equal(p.app("verify", file).code, 0);
});
test("an edited export, or an edited picture or list, is reported", async () => {
  const p = project(); freeze(p.root, p.data); const r = await check(p.root, p.data); p.app("export", p.file); const text = readFileSync(p.file, "utf8");
  writeFileSync(p.file, text.replace('"verdict": "passed"', '"verdict": "failed"')); let v = p.app("verify", p.file); assert.equal(v.code, 1); assert.match(v.out, /^CHANGED/);
  writeFileSync(p.file, text); writeFileSync(r.checks[1].evidence[0], "other"); v = p.app("verify", p.file); assert.equal(v.code, 1); assert.match(v.out, /^unchanged[^]*CHANGED: 1-asks/);
  writeFileSync(p.file, "{}"); assert.equal(p.app("verify", p.file).code, 2);
});
test("a check of uncommitted work says so", async () => { const p = project(); freeze(p.root, p.data); writeFileSync(join(p.root, "new.txt"), ""); await check(p.root, p.data); assert.equal(store(p.root, p.data).read("last.json").evidence.modified, true); });
