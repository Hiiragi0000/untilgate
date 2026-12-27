import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { history } from "../plugin/src/history.mjs";
import { current } from "./report.mjs";

const sha = (x) => createHash("sha256").update(x).digest("hex"), FORMAT = "untilgate-evidence";
const NOTE = "The digest shows whether this file changed after it was written. It does not prove who wrote it: use a run on a protected CI service for that. The output of the checks is left out because it can hold secrets; its hash is kept.";

// Everything needed to see later what was agreed, on which version it was checked and how it ended.
export function exportEvidence(root, s, file) {
  const { verdict, line, frozen, last } = current(root, s);
  if (!frozen) throw Error("nothing has been approved in this project, so there is nothing to export");
  const checks = last?.checks.map(({ id, text, verdict, code, timedOut, ms, detail, evidence = [] }) => ({ id, text, verdict, code, timedOut, ms, output: sha(detail ?? ""),
    files: evidence.map((f) => ({ run: basename(dirname(f)), name: basename(f), sha256: existsSync(f) ? sha(readFileSync(f)) : null })) }));
  const body = { format: FORMAT, version: 1, note: NOTE, exported: new Date().toISOString(), project: basename(root), now: { verdict, line },
    approved: { at: frozen.at, digest: frozen.digest, criteria: JSON.parse(frozen.text.replace(/^\uFEFF/, "")) },
    result: last ? { started: last.started, verdict: last.verdict, criteria: last.criteria, isolated: last.isolated, isolation: last.isolation, ...last.evidence, checks } : null,
    history: history(s.path("history.jsonl")).map(({ session, ...e }) => e) };
  try { writeFileSync(file, JSON.stringify({ ...body, digest: sha(JSON.stringify(body)) }, null, 2) + "\n", { flag: "wx" }); } catch (e) { throw e.code === "EEXIST" ? Error(`${file} already exists. Choose another name`) : e; }
  return line;
}

export function verifyEvidence(s, file) {
  let all;
  try { all = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw Error(`${file} cannot be read: ${e.message}`); }
  if (all?.format !== FORMAT || all.version !== 1) throw Error(`${file} is not evidence this version can read`);
  const { digest, ...body } = all;
  const out = [digest === sha(JSON.stringify(body)) ? "unchanged: the file is as it was written." : "CHANGED: the file is not as it was written."];
  let ok = out[0].startsWith("unchanged");
  for (const { run, name, sha256 } of body.result?.checks?.flatMap((c) => c.files ?? []) ?? []) {
    // The names come from the file being checked, so they must not lead anywhere else.
    const kept = [run, name].every((n) => typeof n === "string" && /^[\w.-]+$/.test(n) && !/^\.+$/.test(n)) ? join(s.path("evidence"), run, name) : null;
    const same = !sha256 || !kept || !existsSync(kept) ? null : sha(readFileSync(kept)) === sha256;
    if (same === false) ok = false;
    out.push(`${same === null ? "not here" : same ? "unchanged" : "CHANGED"}: ${String(name)}`);
  }
  return { ok, text: [...out, `Recorded: ${body.now?.line}`].join("\n") };
}
