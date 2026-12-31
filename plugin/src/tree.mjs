import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join, resolve } from "node:path";

export const sha = (x) => createHash("sha256").update(x).digest("hex");
// Git for Windows can change every line end when it switches branches. In these files that means nothing.
// In a shell script it does: with CRLF, bash refuses `set -e` and goes on after an error.
export const lines = (name, text) => (/\.([cm]?[jt]sx?|json|py|ya?ml|toml|npmrc|yarnrc)$/.test(name) ? text.replaceAll("\r\n", "\n") : text);
const run = (cwd, args, env) => spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 26, windowsHide: true, env: { ...process.env, ...env } });

// Repository settings can name a program for git to run, and a check may have written them, or a whole repository.
// No monitor, no hooks, no repository that is not marked by .git, and nothing fetched from a remote it names.
const SAFE = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "safe.bareRepository=explicit", "-c", "credential.helper=", "-c", "core.askPass="];
const ALONE = { GIT_ALLOW_PROTOCOL: "none", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
export const git = (cwd, ...args) => run(cwd, [...SAFE, ...args], ALONE);

// Git LFS keeps a note with the hash in place of the file. Whether `file` is what `note` names.
export const noted = (note, file) => { const oid = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\noid sha256:([0-9a-f]{64})\r?\n/.exec(note)?.[1]; try { return !!oid && sha(readFileSync(file)) === oid; } catch { return false; } };

// `git status` also runs the filters that the settings name, and looks into submodules, which have settings of their own.
export function status(root) {
  const named = git(root, "config", "--null", "--name-only", "--get-regexp", "^filter\\."), from = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const off = (named.stdout ?? "").split("\0").filter(Boolean).flatMap((key, i) => [[`GIT_CONFIG_KEY_${from + i}`, key], [`GIT_CONFIG_VALUE_${from + i}`, ""]]);
  const r = run(root, [...SAFE, "status", "--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"], { ...ALONE, ...Object.fromEntries(off), GIT_CONFIG_COUNT: String(from + off.length / 2) });
  // Without its filter, a file of Git LFS can look changed.
  const top = r.stdout && git(root, "rev-parse", "--show-toplevel").stdout.replace(/\r?\n$/, "");
  return { ...r, modified: !!r.stdout && r.stdout.split("\0").some((e) => e && !(e.startsWith(" M ") && noted(git(root, "cat-file", "blob", `:${e.slice(3)}`).stdout, join(top, e.slice(3))))) };
}

// What to say when a session has moved to another working tree of the same repository: its work is there, and the checks would run here.
export function moved(root, cwd) {
  if (!cwd || resolve(cwd) === resolve(root)) return null;
  const at = (dir, what) => { const r = git(dir, "rev-parse", "--path-format=absolute", what); return r.status === 0 ? r.stdout.trim() : null; };
  const [from, to] = [root, cwd].map((d) => at(d, "--show-toplevel"));
  return from && to && from !== to && at(root, "--git-common-dir") === at(cwd, "--git-common-dir")
    ? `this session has moved to ${to}, but approval and checks here are for ${root}. To have the work in ${to} checked, start Claude Code in ${join(to, at(root, "--show-prefix") ?? "")} and send \`approve criteria\` there.` : null;
}

// Identifies the current content of the git repository around a project, including uncommitted and new files.
// Returns null when that cannot be known, and callers must then run the checks.
export function treeId(root) {
  // The project may be a folder inside a larger repository, and its checks can depend on code outside that folder.
  const top = git(root, "rev-parse", "--show-toplevel"), outer = git(root, "rev-parse", "--show-superproject-working-tree");
  if (top.status !== 0 || outer.status !== 0 || outer.stdout.trim()) return null; // inside a submodule: the outer code is not covered here
  const base = top.stdout.replace(/\r?\n$/, "");
  const r = git(base, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  // Names that are not UTF-8 cannot be read back, and a project that its repository ignores is not listed at all.
  if (r.status !== 0 || r.stdout.includes("\ufffd") || !git(root, "ls-files", "--cached", "--others", "--exclude-standard").stdout) return null;
  const hash = createHash("sha256");
  try {
    for (const f of [...new Set(r.stdout.split("\0").filter(Boolean))].sort()) {
      const p = join(base, f);
      let body, kind = "file";
      try {
        const st = lstatSync(p);
        if (st.isDirectory()) return null; // submodule: its content is not covered here
        if (st.isSymbolicLink()) kind = "link"; else if (st.mode & 0o100) kind = "program";
        body = kind === "link" ? readlinkSync(p) : readFileSync(p);
      } catch (e) { if (e.code !== "ENOENT") throw e; body = ""; kind = "missing"; }
      hash.update(`${f}\0${kind}\0${body.length}\0`).update(body);
    }
  } catch { return null; }
  return hash.digest("hex");
}
