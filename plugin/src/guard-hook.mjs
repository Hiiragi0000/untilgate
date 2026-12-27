import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// Best effort only: it matches command text, which can be disguised. Protected CI is the authority.
const { tool_input: t = {} } = JSON.parse(readFileSync(0, "utf8"));
const norm = (s) => String(s ?? "").replaceAll("\\", "/").toLowerCase();
const data = norm(process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".untilgate"));
const text = norm(t.command ?? t.file_path ?? t.notebook_path);
if (text.includes(data) || (t.command && /cli\.mjs["']?\s+freeze\b|\bfrozen\.json\b/.test(text)))
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Commands and edits must not touch the records of the acceptance checks. To look at a file there, such as a picture, use the Read tool. Only the user can approve criteria: if they changed, show the change and ask them to send `approve criteria again`." } }));
