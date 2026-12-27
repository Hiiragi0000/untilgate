import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

// Repository settings can name a program for git to run, and a check may have written them.
export const git = (cwd, ...args) => spawnSync("git", ["-c", "core.fsmonitor=false", ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 26, windowsHide: true });

// Identifies the current content of the git repository around a project, including uncommitted and new files.
// Returns null when that cannot be known, and callers must then run the checks. `without` leaves out one file of the project.
export function treeId(root, without) {
  // The project may be a folder inside a larger repository, and its checks can depend on code outside that folder.
  const top = git(root, "rev-parse", "--show-toplevel"), outer = git(root, "rev-parse", "--show-superproject-working-tree");
  if (top.status !== 0 || outer.status !== 0 || outer.stdout.trim()) return null; // inside a submodule: the outer code is not covered here
  const base = top.stdout.replace(/\r?\n$/, "");
  const r = git(base, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  if (r.status !== 0) return null;
  const hash = createHash("sha256"), prefix = without && git(root, "rev-parse", "--show-prefix"), skip = without && prefix.stdout.replace(/\r?\n$/, "") + without;
  if (without && prefix.status !== 0) return null;
  try {
    for (const f of [...new Set(r.stdout.split("\0").filter(Boolean))].sort()) {
      if (f === skip) continue;
      const p = join(base, f);
      let body;
      try {
        const st = lstatSync(p);
        if (st.isDirectory()) return null; // submodule: its content is not covered here
        body = st.isSymbolicLink() ? readlinkSync(p) : readFileSync(p);
      } catch (e) { if (e.code !== "ENOENT") throw e; body = "missing"; }
      hash.update(f + "\0" + body.length + "\0").update(body);
    }
  } catch { return null; }
  return hash.digest("hex");
}
