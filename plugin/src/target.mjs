import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE, fingerprint, judge, parse } from "./core.mjs";
import { unprotected } from "./scripts.mjs";
import { git, lines, noted, status } from "./tree.mjs";

const isFile = (f) => !!statSync(f, { throwIfNoEntry: false })?.isFile();
const read = (f) => lines(f, (isFile(f) ? readFileSync(f) : Buffer.alloc(0)).toString("latin1"));
// When the checkout holds the very file that the target's note of Git LFS names, compare that.
const resolveNote = (target, ours) => { if (noted(read(target), ours) && lstatSync(target).isFile()) copyFileSync(ours, target); };

// Judges the checked-out proposal by the criteria of the commit it would be merged into.
// What the proposal says about its own criteria is only compared, never used.
export async function checkAgainst(root, target, data) {
  const ask = (...a) => { const r = git(root, ...a); if (r.status !== 0) throw Error(`git ${a[0]}: ${(r.stderr || r.error?.message || "failed").trim()}`); return r.stdout.replace(/\r?\n$/, ""); };
  if (!target) throw Error("--base needs the commit the change would be merged into");
  const name = `${target}^{commit}`;
  if (git(root, "rev-parse", "--verify", "--quiet", "--end-of-options", name).status === 1) throw Error(`${target} was not found in this checkout. If the name is right, fetch more history, such as fetch-depth: 2 in actions/checkout`);
  const base = ask("rev-parse", "--verify", "--end-of-options", name), commit = ask("rev-parse", "--verify", "HEAD");
  // Either of these would judge the proposal by its own criteria, or judge something other than what gets merged.
  if (base === commit) throw Error(`--base is the checked-out commit itself (${base.slice(0, 12)}), so there is no proposal to compare`);
  if (git(root, "merge-base", "--is-ancestor", base, commit).status !== 0) throw Error(`the checked-out commit does not contain ${base.slice(0, 12)}. Check out the merge result, with enough history to reach it`);
  const uncommitted = () => { const r = status(root); if (r.status !== 0) throw Error(`git status: ${(r.stderr || r.error?.message || "failed").trim()}`); return r.modified; };
  let modified = uncommitted();

  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "gate-base-")));
  let frozen, loose, missing;
  try {
    // A separate index and folder: the proposal's files, index and .gitattributes play no part in reading the target.
    const copy = join(tmp, "tree"); mkdirSync(copy);
    const env = { ...process.env, GIT_DIR: ask("rev-parse", "--absolute-git-dir"), GIT_WORK_TREE: copy, GIT_INDEX_FILE: join(tmp, "index"), GIT_LFS_SKIP_SMUDGE: "1" };
    // Submodules and a split index would write into the user's repository.
    const r = spawnSync("git", ["-c", "core.fsmonitor=false", "-c", "core.splitIndex=false", "-c", `core.hooksPath=${join(tmp, "none")}`, "read-tree", "--reset", "-u", "--no-recurse-submodules", "--no-sparse-checkout", base], { cwd: copy, env, encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw Error(`git read-tree: ${(r.stderr || r.error?.message || "failed").trim()}`);
    mkdirSync(join(copy, ".git")); // marks where the repository ends, as in the checkout
    const from = join(copy, ask("rev-parse", "--show-prefix"));
    if (!existsSync(join(from, FILE))) throw Error(`${base.slice(0, 12)} has no ${FILE} here, so nothing has been agreed. Criteria count once they are merged`);
    const text = readFileSync(join(from, FILE), "utf8");
    const inTarget = (work) => { try { return work(); } catch (e) { throw Error(`in ${base.slice(0, 12)}, which this change would be merged into: ${e.message}`); } };
    const spec = inTarget(() => parse(text)), { protect = [] } = spec;
    for (const f of protect) resolveNote(join(from, f), join(root, f));
    missing = protect.filter((f) => !existsSync(join(from, f)) && !existsSync(join(root, f)));
    frozen = { text, ...inTarget(() => fingerprint(from, text, undefined, root)) };
    // Also as the files are now, because a helper can be new. What git ignores, such as an installed package, is not part of the change.
    const ignored = (f) => { const r = git(root, "ls-files", "--cached", "--others", "--exclude-standard", "--", `:(literal)${f}`); return r.status === 0 && !r.stdout; };
    loose = [...new Set([...unprotected(from, spec, frozen.watched), ...unprotected(root, spec, frozen.watched)])].sort().filter((f) => { resolveNote(join(from, f), join(root, f)); return isFile(join(from, f)) ? !isFile(join(root, f)) || read(join(from, f)) !== read(join(root, f)) : !ignored(f); });
  } finally { rmSync(tmp, { recursive: true, force: true }); }

  const result = await judge(root, frozen, { evidence: join(process.env.RUNNER_TEMP || data, "gate-evidence"), notice: `Different from ${base.slice(0, 12)}, which this change would be merged into: %. If the difference is intended, a person has to review and merge it; it cannot pass here.` });
  modified = uncommitted() || modified; // a check may have repaired the code, or its own files
  // A label for readers, not a proof: anyone can set these variables. The proof is the run itself, on the CI service.
  const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, CI } = process.env;
  const run = GITHUB_ACTIONS === "true" ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : undefined;
  return { ...result, evidence: { source: run || CI === "true" ? "ci" : "local", run, base, commit, modified, unprotected: loose, missing } };
}
