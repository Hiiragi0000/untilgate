// Stop, in the background (asyncRewake). When the user has not written for a while after a stretch of work, it wakes Claude, which has the work used by fresh agents and fixes what they find.
// It stays silent until the user has asked for something, Claude has used a tool for it and files have changed.
// In a cloud session, as in Claude Code Projects, the machine stops a few minutes after Claude has: 4 to 5 when measured on 1 January 2027. So the wait is shorter there.
// SessionStart: it notes which conversation this Claude Code shows, because /clear, /branch and /resume go on in another one while the wait of the old one still runs.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const start = Date.now(), parent = process.ppid, input = JSON.parse(readFileSync(0, "utf8")), usual = process.env.CLAUDE_CODE_REMOTE === "true" ? 180 : 600, seconds = Number(process.env.UNTILGATE_AWAY_SECONDS || usual);
const away = Math.min(3600, Number.isNaN(seconds) ? usual : seconds) * 1000;
if (!(away > 0)) process.exit(0); // UNTILGATE_AWAY_SECONDS=0 turns it off
if (/^sdk-/.test(process.env.CLAUDE_CODE_ENTRYPOINT) || process.env.CLAUDE_CODE_SESSION_ATTENDED === "0") process.exit(0); // `claude -p` and SDK programs would stay open for the whole wait. The second one is for `claude -p` inside another session, which passes its entrypoint on
if (!process.env.CLAUDE_PLUGIN_DATA) process.exit(0);
const here = join(process.env.CLAUDE_PLUGIN_DATA, "away", String(parent)), shown = () => { try { return readFileSync(here, "utf8"); } catch { return ""; } }, was = shown();
if (input.hook_event_name === "SessionStart") { mkdirSync(join(here, ".."), { recursive: true }); writeFileSync(here, input.session_id); process.exit(0); }
if (!/^(auto|bypassPermissions)$/.test(input.permission_mode)) process.exit(0); // the first command of the agents would wait for a permission that nobody is there to give
if ((input.background_tasks ?? []).some((t) => /^(subagent|workflow|teammate|cloud session|monitor)$/.test(t.type)) || (input.session_crons ?? []).length) process.exit(0); // still at work, or a session that works by itself

const read = () => { try { return readFileSync(input.transcript_path, "utf8").split("\n").flatMap((l) => { if (!/"user"|"assistant"|"queued_command"/.test(l)) return []; try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };
const words = (c) => (typeof c === "string" ? c : (c ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n"));
const typed = (e) => { const w = words(e.message?.content); return w.trim() && !/^\s*(<(?!command-message|pasted_content)|\[Request interrupted)/.test(w); }; // a host that does not say who wrote it
const handedOn = (e) => /^(user|attachment)$/.test(e.type) && (e.origin ?? e.attachment?.origin)?.subkind === "projects-relay"; // in Projects most requests reach a thread through the project's chat
const own = (e) => handedOn(e) || (e.type === "attachment" ? e.attachment?.type === "queued_command" && e.attachment.commandMode === "prompt" && !e.attachment.isMeta && (e.attachment.origin?.kind ?? "human") === "human" // written while Claude was working
  : e.type === "user" && !e.isMeta && !e.isSidechain && !e.isCompactSummary && (e.toolUseResult?.answers || (e.origin ? e.origin.kind === "human" : typed(e)))); // answers: to a question of Claude's
const woke = (e) => /^(user|attachment)$/.test(e.type) && !e.toolUseResult && !e.isCompactSummary && !own(e) && /UntilGate: the user has not written for/.test(JSON.stringify(e.message ?? e.attachment)); // the text below. A branch takes it along
const at = (e) => Date.parse(e.timestamp);

const past = read(), last = Math.max(0, ...past.filter(woke).map(at)), asked = past.filter((e) => own(e) && at(e) > last).map(at);
if (!asked.length || !past.some((e) => e.toolUseResult && at(e) >= asked[0])) process.exit(0);

const SKIP = /^(\.git|node_modules|\.venv|venv|__pycache__|dist|build|target|\.next|coverage|\.claude|\.idea|\.obsidian|\.DS_Store)$/;
let seen = 0;
const changed = (d, since) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (++seen > 200000) return true; if (SKIP.test(e.name)) continue; const p = join(d, e.name); try { if (e.isDirectory() ? changed(p, since) : e.isFile() && statSync(p).mtimeMs >= since) return true; } catch {} } return false; };
if (![...new Set([process.env.CLAUDE_PROJECT_DIR, input.cwd])].some((d) => d && existsSync(d) && changed(d, asked[0] - 20))) process.exit(0); // the session may have moved to another worktree; file times are a little coarse

// The record also grows without anybody: a recap of Claude Code, the end of the other Stop hooks. Only the user and Claude count; the next Stop starts a new wait.
const size = () => { try { return statSync(input.transcript_path).size; } catch { return 0; } };
let before = 0;
for (let waited = 0, tick = Math.min(5000, away / 10); waited < away; waited += tick) { // counting the ticks leaves out the time in which the computer slept
  await sleep(tick);
  if (process.ppid !== parent || shown() !== was) process.exit(0); // Claude Code was killed, or shows another conversation now
  if (size() !== before) { before = size(); if (read().some((e) => at(e) > start && (e.type === "assistant" || own(e)))) process.exit(0); }
}

process.stderr.write(`UntilGate: the user has not written for ${Math.round(away / 60000) || "less than 1"} minutes. If what the user asked for ${last ? "since the last check" : "in this conversation"} gives people something to use, have it used before the user comes back. Otherwise, as after an answer, a text or a small edit, do nothing and say in one short line that there was nothing to check. The same when you are waiting for an answer of the user${last ? ", or when nothing has been made since then but your own fixes from that check" : ""}.

Say in one line that UntilGate has the work used while they are away. Then start three untilgate:first-user agents at once, in the background. If a command in the background that ends by itself, such as a build or a deploy, still runs, start them when it has ended. Each gets everything the user asked for in this conversation that concerns this result, word for word with the answers to your questions, the folder of the result, and one of these lines:
- Two others look at it too. You look above all at everything that is counted: amounts, rounding, dates, periods, totals and lists. Work each one out yourself and compare it in every place where it appears.
- Two others look at it too. You look above all at people and records: who may see what, the same or similar names, corrections, undoing, cancelling, old data from earlier versions of the program, many records.
- Two others look at it too. You look above all at using it: every page, form, command, print and file, with double clicks, Enter and the back button, two windows, a page left open overnight, a small screen, a restart.

When all three have reported, make sure that each problem is real, and keep a copy of the result outside the project. Then fix the problems that go against what the user asked for or what anybody would take for granted. Ask nothing while the user is away: leave what only the user can decide. Do not commit, push, publish or deploy the fixes, even if the user asked for that before.

Fixes bring new problems. So start one more untilgate:first-user agent with the user's words, the result and that copy. It finds everything that is worse in the new version than in the old one: what worked before and does not any more, and problems in whatever was added. It reads the difference first and then uses both. Repair what is real, without losing the fix that brought it.

Then tell the user in a few lines what you fixed and what is left for them.
`);
process.exit(2);
