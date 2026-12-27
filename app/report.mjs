import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { approved, CHANGED, describe, FILE, fingerprint, open } from "../plugin/src/core.mjs";
import { history } from "../plugin/src/history.mjs";
import { treeId } from "../plugin/src/tree.mjs";
import { cases } from "./cases.mjs";

const time = (at) => new Date(at).toLocaleString("sv-SE").slice(0, 16);
const oneLine = (s) => String(s || "(no goal given)").replace(/\s+/g, " ").trim();

// What can be said about the project as it is now. An old pass counts only while nothing has changed since.
export function current(root, s) {
  const not = (verdict, why, rest) => ({ verdict, line: `NOT VERIFIED (${verdict}): ${why}`, ...rest });
  const frozen = s.read("frozen.json"), path = join(root, FILE);
  if (!frozen) return not("unverified", existsSync(path) ? `${FILE} is drafted but not approved.` : "no acceptance criteria have been agreed.");
  let now;
  try { now = fingerprint(root, readFileSync(path, "utf8"), frozen.watched).digest; } catch { /* unreadable criteria are changed criteria */ }
  if (now !== frozen.digest) return not("failed", "something you approved changed after approval: the criteria, a protected file, or package scripts and settings.", { frozen });
  const last = s.read("last.json");
  if (last?.criteria !== frozen.digest) return not("unverified", "nothing has been checked since the approval.", { frozen });
  if (last.verdict !== "passed") return not(last.verdict, `last checked ${time(last.started)}.${last.verdict === "unverified" ? ` ${open(last)}` : ""}`, { frozen, last });
  const seen = history(s.path("history.jsonl")).findLast((e) => e.event === "checked" && e.started === last.started), id = treeId(root);
  // Files that the checks write count as a change, or a check could never be seen to alter the project.
  if (seen?.tree && id && id !== seen.tree && id === seen.after) return not("unverified", `passed ${time(last.started)}, but the checks themselves changed files here. See git status: add new files to .gitignore, and keep the checks from rewriting committed ones.`, { frozen, last });
  if (!seen?.tree || seen.tree !== id) return not("unverified", `passed ${time(last.started)}, but ${seen?.tree && id ? "the project has changed since" : "whether the project has changed since is unknown. That needs a git repository without submodules or other repositories inside it, such as worktrees that git does not ignore"}.`, { frozen, last });
  return { verdict: "passed", line: `passed ${time(last.started)}, and nothing has changed since.`, frozen, last };
}

// A verdict belongs to the case whose approval is in force, so a new case does not start as "passed".
export function lineFor(root, s, id) {
  const { line, frozen } = current(root, s), by = history(s.path("history.jsonl")).findLast((e) => e.event === "approved")?.case;
  return !frozen || by === id ? line : `The criteria in force were not agreed in this case. The project: ${line}`;
}

export function statusText(root, s) {
  const { line, frozen, last } = current(root, s), out = [line];
  if (frozen) {
    out.push("", `Criteria approved ${time(frozen.at)}:`);
    const found = new Map(last?.checks.map((c) => [c.id, c.verdict]));
    for (const c of approved(frozen).criteria) out.push(`  [${found.get(c.id) ?? "not checked"}] ${c.id}: ${oneLine(c.text)}`);
    if (last?.checks.some((c) => c.id === CHANGED)) out.push("  [failed] What was approved had changed at that check.");
    if (last) out.push(describe(last));
    const kept = last?.checks.flatMap((c) => c.evidence ?? []) ?? [];
    if (kept.length) out.push(`Evidence: ${dirname(kept[0])}`);
  }
  const all = cases(s);
  if (all.length) out.push("", "Cases:", ...all.map((c) => `  ${c.id}  ${time(c.active)}  ${oneLine(c.goal)}${c.session ? "" : "  (no conversation)"}`));
  return out.join("\n");
}

export function report(root, s, { only, since, name }) {
  const events = history(s.path("history.jsonl")).filter((e) => (!only || e.case === only) && (!since || new Date(e.at) >= since));
  const out = [`# ${name}`, "", `Now: ${only ? lineFor(root, s, only) : current(root, s).line}`, "", `Covers ${since ? `events since ${time(since)}` : "all recorded events"}${only ? ` of case ${only}` : ""}. Checks run by hand or in CI are not recorded.`];
  const section = (title, mine, more = []) => {
    const checked = mine.filter((e) => e.event === "checked"), count = (v) => checked.filter((e) => e.verdict === v).length;
    out.push("", `## ${title}`, "", ...more, `- Approvals: ${mine.filter((e) => e.event === "approved").length}`,
      `- Checks: ${checked.length} (passed ${count("passed")}, failed ${count("failed")}, blocked ${count("blocked")}, unverified ${count("unverified")})`,
      `- Sent back to Claude: ${checked.filter((e) => e.sentBack).length}`);
    const last = checked.at(-1);
    if (last) out.push(`- Last recorded verdict: ${last.verdict}, ${time(last.at)}, ${last.isolated ? "isolated" : "not isolated"}`);
    const open = last?.checks.filter((c) => c.verdict !== "passed") ?? [];
    if (open.length) out.push(`- Not passed then: ${open.map((c) => `${c.id} (${c.verdict})`).join(", ")}`);
  };
  for (const c of cases(s)) {
    const mine = events.filter((e) => e.case === c.id);
    if (mine.length) section(`Case ${c.id}: ${oneLine(c.goal)}`, mine, [`- Started: ${time(c.started)}, Claude Code ${c.claude}`]);
  }
  const rest = events.filter((e) => !e.case);
  if (rest.length) section("Outside the app", rest);
  if (!events.length) out.push("", "Nothing recorded.");
  return out.join("\n");
}
