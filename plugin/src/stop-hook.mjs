import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { awaitsApproval, check, describe, FILE, open, parse, store } from "./core.mjs";
import { stopAll } from "./execute.mjs";
import { record } from "./history.mjs";
import { treeId } from "./tree.mjs";

const say = (o) => process.stdout.write(JSON.stringify(o));
const data = process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".untilgate");
const LIMIT = 3;
// Claude Code stops this hook after the 600 seconds in hooks.json. Speak before that, so the user learns that nothing was verified.
const limit = Number(process.env.UNTILGATE_LIMIT_MS) || 570000;
const late = setTimeout(() => {
  stopAll();
  process.stdout.write(JSON.stringify({ systemMessage: `NOT VERIFIED: the acceptance checks did not finish in ${Math.round(limit / 1000)} seconds and were stopped. Make them faster, or agree on fewer.` }), () => process.exit(0));
}, limit);
try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
  const s = store(root, data);
  const frozen = s.read("frozen.json");
  const tree = frozen && treeId(root);
  const seen = s.read("seen.json");
  // Claude stops after every reply, so skip work whose outcome is already known. The command line and CI always run.
  const known = tree && seen?.tree === tree && seen.criteria === frozen.digest;
  // The send-back before this one ended here, as it would have after another check with the same outcome.
  if (known && seen.sentBack) { s.write("attempts.json", { ...s.read("attempts.json"), count: 0 }); s.write("seen.json", { ...seen, sentBack: undefined }); }
  if (known && seen.verdict !== "passed") say({ systemMessage: `NOT VERIFIED (${seen.verdict}). ${seen.open ? `${seen.open} ` : ""}Nothing has changed since the last check.` });
  if (frozen && !known) {
    const rest = tree && treeId(root, FILE);
    const r = await check(root, data, { settled: rest && seen?.rest === rest && seen.started });
    const lines = r.checks.filter((c) => c.verdict !== "passed").map((c) => `- ${c.id} [${c.verdict}] ${c.text ?? ""}\n${c.detail}`.trim());
    lines.push(describe(r));
    const before = s.read("attempts.json");
    const count = (before?.count ?? 0) + 1;
    // Only the user can settle a change to what was approved, so Claude hears about each such change once.
    const waiting = r.checks.every((c) => c.verdict !== "failed" || c.id === "criteria-unchanged") && r.changed;
    const again = r.verdict === "failed" && count <= LIMIT && !(waiting && before?.told === waiting);
    const told = r.verdict === "passed" ? undefined : r.changed && again ? r.changed : before?.told;
    // Remember only a settled outcome, and only if the checks left the project as it was.
    const asks = awaitsApproval(r.checks), detail = asks && r.checks.find((c) => c.verdict === "failed").detail;
    s.write("seen.json", (!again || asks) && r.verdict !== "blocked" && tree && treeId(root) === tree ? { tree, rest, started: r.started, criteria: frozen.digest, verdict: r.verdict, sentBack: again || undefined, open: asks ? `${open(r)} ${detail}` : r.verdict === "unverified" ? open(r) : undefined } : {});
    if (again) {
      s.write("attempts.json", { count, told });
      say({ decision: "block", reason: `Acceptance checks failed (attempt ${count} of ${LIMIT}). If a check itself is wrong, tell the user instead of working around it.\n${lines.join("\n")}` });
    } else {
      s.write("attempts.json", { count: 0, told });
      if (r.verdict !== "passed") say({ systemMessage: `NOT VERIFIED (${r.verdict}). ${open(r)}\n${lines.join("\n")}` });
      // A pass is silent, unless the isolation that was agreed did not happen.
      else if (!r.isolated && parse(frozen.text).image) say({ systemMessage: `Acceptance checks passed. ${describe(r)}` });
    }
    record(s.path("history.jsonl"), { event: "checked", case: process.env.UNTILGATE_CASE, session: input.session_id, started: r.started, criteria: r.criteria, tree, verdict: r.verdict, sentBack: again, isolated: r.isolated, checks: r.checks.map(({ id, verdict, ms }) => ({ id, verdict, ms })) });
  }
} catch (e) {
  // A broken gate must be visible: never let it look like a pass.
  say({ systemMessage: `NOT VERIFIED (gate error): ${e.message}` });
}
clearTimeout(late);
