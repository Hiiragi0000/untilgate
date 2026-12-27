import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, freeze } from "../plugin/src/core.mjs";

const spec = (protect) => JSON.stringify({ version: 1, protect, criteria: [{ id: "x", text: "x", run: [process.execPath, "-e", "0"] }] });
const detail = async (change) => {
  const root = mkdtempSync(join(tmpdir(), "gate-")), data = mkdtempSync(join(tmpdir(), "gate-"));
  writeFileSync(join(root, "exam.mjs"), "1"); writeFileSync(join(root, "quality.json"), spec(["exam.mjs"])); freeze(root, data); change(root);
  const r = await check(root, data); assert.equal(r.verdict, "failed"); return r.checks[0].detail;
};
test("a weakened file is named even when the changed criteria no longer list it", async () => {
  for (const text of [spec([]), "{"]) assert.match(await detail((root) => { writeFileSync(join(root, "quality.json"), text); writeFileSync(join(root, "exam.mjs"), ""); }), /: quality\.json, exam\.mjs\./);
});
test("only what changed is named", async () => {
  assert.match(await detail((root) => writeFileSync(join(root, "exam.mjs"), "")), /: exam\.mjs\./);
  assert.match(await detail((root) => writeFileSync(join(root, "quality.json"), spec([]))), /: quality\.json\./);
});
