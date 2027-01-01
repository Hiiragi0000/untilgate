#!/usr/bin/env node
import { homedir } from "node:os";
import { join } from "node:path";
import { check, describe, freeze, open } from "./core.mjs";
import { stopAll } from "./execute.mjs";
import { checkAgainst } from "./target.mjs";
const data = process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".untilgate");
const [cmd, ...rest] = process.argv.slice(2);
const codes = { passed: 0, failed: 1, blocked: 3, unverified: 4 };
// The checks have process groups of their own, so Ctrl+C or a cancelled CI job would leave them running.
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, () => { stopAll(); process.exit(130); });
try {
  if (cmd === "freeze") {
    const { digest, unprotected, parts } = freeze(process.cwd(), data, { replace: rest.includes("--replace") }), later = parts.filter(([, h]) => h === "missing").map(([p]) => p);
    console.log(`frozen ${digest}`);
    if (unprotected.length) console.error(`The checks use these files, but later changes to them will not be reported: ${unprotected.join(", ")}. List any that decide the verdict in "protect".`);
    if (later.length) console.error(`These protected files do not exist yet: ${later.join(", ")}. Writing them changes what was approved.`);
  }
  // An empty or mistyped target must never turn into a check of the local approval.
  else if (cmd === "check" && rest.length) {
    if (rest.length !== 2 || rest[0] !== "--base") throw Error("usage: check --base <commit>");
    const r = await checkAgainst(process.cwd(), rest[1], data);
    console.log(JSON.stringify(r, null, 2)); process.exitCode = codes[r.verdict];
    const { source, base, commit, modified, unprotected, missing } = r.evidence;
    console.error(`${r.verdict === "passed" ? "passed" : `NOT VERIFIED (${r.verdict})`}: criteria from ${base.slice(0, 12)}, ${source} evidence. ${r.verdict === "unverified" ? `${open(r)} ` : ""}${describe(r)}`);
    if (unprotected.length) console.error(`Changed here and used by the checks, but not protected: ${unprotected.join(", ")}. Review these by hand.`);
    if (missing.length) console.error(`Protected, but neither in ${base.slice(0, 12)} nor here: ${missing.join(", ")}. Check the spelling, with capital letters.`);
    if (modified) console.error(`The checked folder is not exactly ${commit.slice(0, 12)}: it has changes that are not committed, or files that the checks wrote (\`git status\` lists them), or files that a git filter such as git-crypt converts.`);
  } else if (cmd === "check") {
    const r = await check(process.cwd(), data);
    if (!r) throw Error("no frozen criteria; run freeze first");
    console.log(JSON.stringify(r, null, 2)); process.exitCode = codes[r.verdict];
  } else throw Error("usage: freeze [--replace] | check [--base <commit>]");
} catch (e) { console.error(e.message); process.exitCode = 2; }
