import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { execute, running } from "./execute.mjs";
import { git } from "./tree.mjs";

const win = process.platform === "win32";
// Never started from the project folder, where Windows would also look for a docker.exe.
const ask = (cmd, args, timeout = 6000) => new Promise((done) => execFile(cmd, args, { cwd: homedir(), timeout, windowsHide: true, encoding: "utf8" },
  (e, out, err) => done({ ok: !e, missing: e?.code === "ENOENT", out: out.trim(), why: e?.killed ? "no answer" : (err.trim().split("\n").pop() || e?.message) })));

// Docker's template fails on Podman and the reverse, so an alias such as podman-docker is not mistaken for the other.
const engines = {
  docker: { info: "{{.ServerVersion}} {{json .SecurityOptions}}", rootless: /name=rootless/, user: () => [] }, // root inside is the user outside
  podman: { info: "{{.Version.Version}} rootless={{.Host.Security.Rootless}}", rootless: /rootless=true/, user: () => ["--userns=keep-id"] },
};

// The first engine that answers and already holds the image. Nothing is downloaded: the caller says what is missing.
export async function findEngine(image) {
  const why = [];
  for (const [engine, { info, rootless }] of Object.entries(engines)) {
    const i = await ask(engine, ["info", "--format", info]);
    if (!i.ok || !i.out) { why.push(`${engine}: ${i.missing ? "not installed" : i.why || "not running"}`); continue; }
    const found = await ask(engine, ["image", "inspect", "--format", "{{.Id}}", image]);
    if (found.ok && found.out) return { engine, version: i.out.split(" ")[0], rootless: rootless.test(i.out), image, imageId: found.out };
    why.push(`${engine}: image ${image} is not on this machine`);
  }
  return { reason: why.join("; ") };
}

const mount = (source, target, more = "") => ["--mount", [`type=bind`, `source=${source}`, `target=${target}`].map((f) => (/[",]/.test(f) ? `"${f.replaceAll('"', '""')}"` : f)).join(",") + more];

// The repository around a folder, found by looking. Git itself obeys settings, and a check can leave a .git here whose settings name any other folder.
const nearest = (dir) => (existsSync(join(dir, ".git")) ? dir : dirname(dir) === dir ? null : nearest(dirname(dir)));
function repository(dir) {
  const own = nearest(dir), outer = own && nearest(dirname(own));
  // A submodule is part of the repository around it. `git add` also lists a repository that only happens to be there, but that one has a .git folder.
  return outer && existsSync(join(outer, ".gitmodules")) && lstatSync(join(own, ".git")).isFile() && git(outer, "--literal-pathspecs", "ls-files", "--stage", "--", own).stdout?.startsWith("160000 ") ? repository(outer) : own;
}

// Returns { run, engine, ... } when checks can run in a container without network, otherwise { reason }.
export async function isolate(root, image) {
  const found = await findEngine(image);
  if (found.reason) return found;
  const { engine } = found;
  const real = realpathSync(root);
  // Checks may use code elsewhere in the same repository, as they can without a container.
  const base = repository(real) ?? real, own = nearest(real) ?? real;
  // The same path inside and outside keeps absolute paths in the project working. Windows paths have no equivalent.
  const at = win ? "/work" : base;
  const inside = (p) => (win ? posix.join(at, relative(base, p).split(sep).join("/")) : p);
  const user = found.rootless ? engines[engine].user() : process.getuid ? ["--user", `${process.getuid()}:${process.getgid()}`, ...(process.getuid() ? ["--env", "HOME=/tmp"] : [])] : [];
  const flags = ["--pull=never", "--network=none", "--init", "--security-opt=no-new-privileges", "--security-opt=label=disable", ...user, ...mount(base, at, own === base ? "" : ",readonly"), ...(own === base ? [] : mount(own, inside(own))), `--workdir=${inside(real)}`];
  // Git on this machine obeys what is in here, so a check must not be able to write it, or to put another folder of that name in the place of a submodule.
  // A link could show the container any other folder.
  for (const d of new Set([base, own])) if (existsSync(join(d, ".git")) && !lstatSync(join(d, ".git")).isSymbolicLink()) flags.push(...mount(join(d, ".git"), posix.join(inside(d), ".git"), ",readonly"));
  // A git worktree keeps its records in the main repository, where nothing else of that folder is shown.
  // Only when those records name this folder too, so a .git file cannot point the container at another repository,
  // and are not in this folder, where a check could put a link to any other folder in their place.
  const [records, shared] = ["--git-dir", "--git-common-dir"].map((a) => (git(real, "rev-parse", "--path-format=absolute", a).stdout ?? "").trim());
  try {
    if (!win && dirname(records) === join(shared, "worktrees") && realpathSync(resolve(records, readFileSync(join(records, "gitdir"), "utf8").trim())) === join(base, ".git") && !(realpathSync(shared) + sep).startsWith(base + sep)) flags.push(...mount(shared, shared, ",readonly"));
  } catch { /* then git does not work inside, and nothing more is shown */ }

  async function run([cmd, ...args], timeout, extra = []) {
    if (!cmd) return { launch: false, out: "The command is empty" };
    const name = `gate-${randomUUID()}`, stop = () => spawnSync(engine, ["rm", "--force", "--volumes", name], { cwd: homedir(), timeout: 20000, windowsHide: true });
    running.add(stop);
    try {
      // The image's own entrypoint could replace or reinterpret the approved command.
      const made = await ask(engine, ["create", `--name=${name}`, ...flags, ...extra, `--entrypoint=${cmd}`, found.imageId, ...args], 60000);
      if (!made.ok) return { launch: false, out: `${engine} could not create the container: ${made.why}` };
      const r = await execute([engine, "start", "--attach", name], homedir(), timeout);
      if (!r.launch || r.timedOut) return r;
      // Docker's init exits with 127 or 126 when the command cannot start, Podman's with 1, so the code alone does not tell.
      if (r.code && /^\s*(\[FATAL tini \(\d+\)\] exec |ERROR \(catatonit:\d+\): failed to exec )/.test(r.out)) return { launch: false, out: `${cmd} could not start in image ${image}: ${r.out.trim()}` };
      // The client's exit code is only believed when the engine agrees that the container ended with it.
      const state = await ask(engine, ["container", "inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", name], 30000);
      if (!["exited", "stopped"].some((s) => state.out === `${s} ${r.code}`)) return { launch: false, out: `${engine} did not finish the check (${state.out || state.why}): ${r.out}` };
      return r;
    } finally { running.delete(stop); await ask(engine, ["rm", "--force", "--volumes", name], 30000); }
  }

  // An engine on another machine, or in a virtual machine without this folder, would check different files.
  // A folder that did not exist until now can only be mounted by an engine that sees this one.
  let fresh;
  try {
    fresh = mkdtempSync(join(real, ".gate-"));
    const r = await run(["true"], 60000, mount(fresh, `/${basename(fresh)}`, ",readonly"));
    if (!r.launch && !/could not start in image/.test(r.out)) return { reason: r.out };
    if (r.timedOut) return { reason: `${engine}: a container did not start in time` };
  } catch (e) { return { reason: e.message }; } finally { if (fresh) rmdirSync(fresh); }
  return { ...found, run };
}
