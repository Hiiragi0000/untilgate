#!/usr/bin/env node
import { basename } from "node:path";
import { record } from "../plugin/src/history.mjs";
import { store as storeOf } from "../plugin/src/core.mjs";
import { cases, dataDir, findClaude, open } from "./cases.mjs";
import { exportEvidence, verifyEvidence } from "./export.mjs";
import { current, lineFor, report, statusText } from "./report.mjs";

const usage = `Usage:
  start [goal] [-- claude options]     open Claude Code with a new case
  resume [case] [-- claude options]    continue a case, by default the latest one
  status                               what is agreed, checked and still open here
  report [case] [--since YYYY-MM-DD]   the record as Markdown
  export <file>                        one JSON file with what was agreed, checked and found
  verify <file>                        whether an exported file was changed`;

const [cmd, ...args] = process.argv.slice(2), root = process.cwd();
const cut = args.indexOf("--"), own = cut < 0 ? args : args.slice(0, cut), extra = cut < 0 ? [] : args.slice(cut + 1);
let store;
const codes = { passed: 0, failed: 1, blocked: 3, unverified: 4 };

const find = (id) => { const c = cases(store).find((c) => c.id === id); if (!c) throw Error(`no case ${id} in this project. \`status\` lists them`); return c; };

async function session(claude, id, claudeArgs) {
  const code = await open(root, claude.file, id, [...extra, ...claudeArgs]);
  // Claude Code has just printed its own way to resume, which leaves the app out, so this one is complete.
  console.log(`\nCase ${id}. ${lineFor(root, store, id)}\n${find(id).session ? `To continue through this app: node "${process.argv[1]}" resume ${id}` : "No conversation was started."}`);
  process.exitCode = code;
}

try {
  store = storeOf(root, dataDir());
  const option = own.find((a) => a.startsWith("-"));
  if ((cmd === "start" || cmd === "resume") && option) throw Error(`${option}: put options for Claude Code after --`);
  // Claude Code would then work, and record, in a folder this app does not look at.
  if (extra.some((a) => /^(--worktree|-w)(=|$)/.test(a))) throw Error("--worktree does not work through this app. Make the worktree with `git worktree add` and run this command inside it");
  if (cmd === "start") {
    const claude = await findClaude(root);
    const id = String(Math.max(0, ...cases(store).map((c) => Number(c.id))) + 1), goal = own.join(" ").trim();
    record(store.path("history.jsonl"), { event: "started", case: id, goal, claude: claude.version });
    await session(claude, id, goal ? ["--", goal] : []);
  } else if (cmd === "resume" && own.length < 2) {
    const c = own.length ? find(own[0]) : cases(store).filter((c) => c.session).sort((a, b) => (a.active < b.active ? 1 : -1))[0];
    if (!c) throw Error("no case to continue in this project. Begin one with `start`");
    if (!c.session) throw Error(`case ${c.id} has no conversation yet. Begin again with \`start\``);
    await session(await findClaude(root), c.id, ["--resume", c.session]);
  } else if (cmd === "status" && !args.length) {
    console.log(statusText(root, store)); process.exitCode = codes[current(root, store).verdict];
  } else if (cmd === "report" && cut < 0) {
    const at = own.indexOf("--since"), day = at < 0 ? undefined : own[at + 1] ?? "", rest = at < 0 ? own : own.toSpliced(at, 2);
    const since = day === undefined ? undefined : new Date(`${day}T00:00:00`);
    if (since && since.toLocaleDateString("sv-SE") !== day) throw Error("--since needs a date such as 2026-01-31");
    if (rest.length > 1 || rest[0]?.startsWith("-")) throw Error(usage);
    if (rest.length) find(rest[0]);
    console.log(report(root, store, { only: rest[0], since, name: basename(root) }));
  } else if (cmd === "export" && args.length === 1 && !option) {
    console.log(`${exportEvidence(root, store, args[0])}\nWritten to ${args[0]}`);
  } else if (cmd === "verify" && args.length === 1 && !option) {
    const { ok, text } = verifyEvidence(store, args[0]);
    console.log(text); process.exitCode = ok ? 0 : 1;
  } else throw Error(usage);
} catch (e) { console.error(e.message); process.exitCode = 2; }
