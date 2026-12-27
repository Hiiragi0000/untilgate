import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { freeze, parse, store } from "./core.mjs";
import { history, record } from "./history.mjs";
import { findEngine } from "./isolate.mjs";
// Approval is tied to a message the person sends, not to a command Claude can run.
const input = JSON.parse(readFileSync(0, "utf8"));
const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd, data = process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".untilgate");
// Set by the app. The conversation of a case changes when the person clears or branches it, and the app continues the latest one.
const id = process.env.UNTILGATE_CASE;
if (id) try {
  const file = store(root, data).path("history.jsonl");
  if (history(file).findLast((e) => e.case === id && e.session)?.session !== input.session_id) record(file, { event: "opened", case: id, session: input.session_id });
} catch (e) { console.error(`case not saved: ${e.message}`); }
const m = /^approve criteria( again)?$/i.exec((input.prompt ?? "").trim());
if (m) {
  let systemMessage;
  try {
    const f = freeze(root, data, { replace: !!m[1] });
    record(store(root, data).path("history.jsonl"), { event: "approved", case: id, session: input.session_id, criteria: f.digest, count: parse(f.text).criteria.length });
    appendFileSync(join(data, "projects.txt"), root + "\n"); // read by the shell-only hook in hooks.json when Node.js is missing
    systemMessage = `Approved ${parse(f.text).criteria.length} acceptance criteria (${f.digest.slice(0, 12)}).`;
    if (f.unprotected.length) systemMessage += ` The checks use these files, but later changes to them will not be reported: ${f.unprotected.join(", ")}. List any that decide the verdict in "protect" and send "approve criteria again".`;
    const later = f.parts.filter(([, h]) => h === "missing").map(([p]) => p);
    if (later.length) systemMessage += ` These protected files do not exist yet: ${later.join(", ")}. Writing them changes what was approved, so the result stays "failed" until you look at them and send "approve criteria again".`;
    const { criteria, image } = parse(f.text);
    if (criteria.some((c) => c.run)) {
      const { reason } = image ? await findEngine(image) : { reason: "quality.json names no image" };
      if (reason) systemMessage += ` For now the checks will run directly on this machine, not isolated (${reason}).`;
    }
    if (criteria.some((c) => c.web ?? c.api)) systemMessage += " Some checks start your app directly on this machine, not isolated, and keep records of it here, such as screenshots. The app uses its usual data, so whatever the checks create stays in it.";
  } catch (e) { systemMessage = `Not approved: ${e.message}`; }
  process.stdout.write(JSON.stringify({ systemMessage, hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: systemMessage } }));
}
