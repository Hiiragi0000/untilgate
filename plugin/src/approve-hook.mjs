import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { freeze, parse, store } from "./core.mjs";
import { history, record } from "./history.mjs";
import { findEngine } from "./isolate.mjs";
import { moved } from "./tree.mjs";
// Approval is tied to a message the person sends, not to a command Claude can run.
const input = JSON.parse(readFileSync(0, "utf8"));
const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd, data = process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".untilgate");
// Set by the app. The conversation of a case changes when the person clears or branches it, and the app continues the latest one.
const id = process.env.UNTILGATE_CASE;
if (id) try {
  const file = store(root, data).path("history.jsonl");
  if (history(file).findLast((e) => e.case === id && e.session)?.session !== input.session_id) record(file, { event: "opened", case: id, session: input.session_id });
} catch (e) { console.error(`case not saved: ${e.message}`); }
const said = (input.prompt ?? "").trim(), m = /^approve criteria( again)?$/i.exec(said);
const tell = (systemMessage) => process.stdout.write(JSON.stringify({ systemMessage, hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: systemMessage } }));
// Only the exact words approve, but whoever sent them with a full stop or in quotes must not believe that they did.
const near = !m && /^[\s"'`“”‘’「」*.,!。、！]*approve\s+criteria(\s+again)?[\s"'`“”‘’「」*.,!。、！]*$/i.exec(said);
if (near) tell(`Not approved. Send exactly this, with nothing around it: approve criteria${near[1] ? " again" : ""}`);
if (m) {
  let systemMessage;
  try {
    const away = moved(root, input.cwd);
    if (away) throw Error(away);
    const f = freeze(root, data, { replace: !!m[1] });
    record(store(root, data).path("history.jsonl"), { event: "approved", case: id, session: input.session_id, criteria: f.digest, count: parse(f.text).criteria.length });
    appendFileSync(join(data, "projects.txt"), root + "\n"); // read by the shell-only hook in hooks.json when Node.js is missing
    const spec = parse(f.text), files = Object.keys(f.watched);
    systemMessage = `Approved ${spec.criteria.length} acceptance criteria (${f.digest.slice(0, 12)}).`;
    systemMessage += ` Locked: ${["quality.json", ...(spec.protect ?? []), ...(files.length ? ["the package scripts and the settings of the package manager and of test runners in package.json"] : [])].join(", ")}. Nothing else is, such as other tests or a settings file of the test runner.`;
    if (f.unprotected.length) systemMessage += ` The checks use these files, but later changes to them will not be reported: ${f.unprotected.join(", ")}. List any that decide the verdict in "protect" and send "approve criteria again".`;
    const later = f.parts.filter(([, h]) => h === "missing").map(([p]) => p);
    if (later.length) systemMessage += ` These protected files do not exist yet: ${later.join(", ")}. Writing them changes what was approved, so the result stays "failed" until you look at them and send "approve criteria again".`;
    const bare = files.filter((p) => !f.watched[p].length);
    if (bare.length) systemMessage += ` ${bare.join(", ")} has no scripts yet. When the checks need one, writing it changes what was approved, so the result stays "failed" until you send "approve criteria again".`;
    const { criteria, image } = spec;
    if (criteria.some((c) => c.run)) {
      const { reason } = image ? await findEngine(image) : { reason: "quality.json names no image" };
      if (reason) systemMessage += ` For now the checks will run directly on this machine, not isolated (${reason}).`;
    }
    if (criteria.some((c) => c.web ?? c.api)) systemMessage += " Some checks start your app directly on this machine, not isolated, and keep records of it here, such as screenshots. The app uses its usual data, so whatever the checks create stays in it.";
  } catch (e) { systemMessage = `Not approved: ${e.message}`; }
  tell(systemMessage);
}
