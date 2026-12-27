// What a container is shown of this machine. A check can write to the project folder, and the next container must not be given more because of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { isolate } from "../plugin/src/isolate.mjs";

const dir = () => realpathSync(mkdtempSync(join(tmpdir(), "shown-"))), skip = process.platform === "win32" && "the stand-in for Docker is a shell script";
const git = (root, ...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "protocol.file.allow=always", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
const folder = (...p) => { const d = join(...p); mkdirSync(d, { recursive: true }); return d; };
// A repository whose settings name another folder as its files, as a check can leave it.
const plant = (at, files) => { git(at, "init", "-q"); git(at, "config", "core.worktree", files); };
// Stands in for Docker and notes the folders each container would be given.
async function shown(root) {
  const bin = dir(), log = join(bin, "log"), path = process.env.PATH;
  writeFileSync(join(bin, "docker"), `#!/bin/sh\ncase "$1 $2" in "info "*) echo '1 []';; "image inspect") echo id;; "create "*) echo "$@" >> '${log}';; "container inspect") echo 'exited 0';; esac\n`); chmodSync(join(bin, "docker"), 0o755);
  process.env.PATH = bin + delimiter + path;
  try { const r = await isolate(root, "x:1"); assert.ok(r.run, r.reason); } finally { process.env.PATH = path; }
  return [...readFileSync(log, "utf8").matchAll(/source=([^,]+),target=(?!\/\.gate-)[^, ]+(,readonly)?/g)].map((m) => m[1] + (m[2] ?? ""));
}

test("a .git that a check left does not widen what is shown", { skip }, async () => {
  const home = dir(), repo = folder(home, "work/repo"), app = folder(repo, "app"), alone = folder(home, "alone");
  git(repo, "init", "-q"); assert.deepEqual(await shown(app), [repo, `${repo}/.git,readonly`]);
  plant(app, home); assert.deepEqual(await shown(app), [app, `${app}/.git,readonly`]);
  plant(alone, home); assert.deepEqual(await shown(alone), [alone, `${alone}/.git,readonly`]);
});
test("records of a git worktree that a check could replace are not shown", { skip }, async () => {
  for (const name of ["s/data", "..s/data"]) {
    const root = dir(), records = folder(root, name), own = folder(records, "worktrees/w"); git(root, "init", "-q", "--bare", records);
    writeFileSync(join(own, "commondir"), records); writeFileSync(join(own, "HEAD"), "ref: refs/heads/main\n"); writeFileSync(join(own, "gitdir"), join(root, ".git")); writeFileSync(join(root, ".git"), `gitdir: ${own}\n`);
    assert.deepEqual(await shown(root), [root, `${root}/.git,readonly`]);
  }
});
test("a .git that is a link shows nothing of the folder it names", { skip }, async () => {
  const secret = dir(), root = dir(); symlinkSync(secret, join(root, ".git")); assert.deepEqual(await shown(root), [root]);
});
test("a submodule is shown with the repository around it, when there is one", { skip }, async () => {
  const part = dir(), whole = dir(), outer = dir(), app = folder(outer, "app"); for (const d of [part, whole]) git(d, "init", "-q"); git(part, "commit", "-qm", "x", "--allow-empty");
  git(whole, "submodule", "--quiet", "add", part, "sub"); assert.deepEqual(await shown(join(whole, "sub")), [`${whole},readonly`, join(whole, "sub"), `${whole}/.git,readonly`, `${whole}/sub/.git,readonly`]);
  // A worktree of a submodule is not in that place, here in a home folder that is itself a repository.
  const side = join(outer, "side"); git(outer, "init", "-q"); git(join(whole, "sub"), "worktree", "add", "-q", side); assert.equal((await shown(side))[0], side);
  writeFileSync(join(app, ".git"), readFileSync(join(whole, "sub", ".git"))); assert.equal((await shown(app))[0], app);
  // `git add` lists any repository it finds, which does not make it a submodule.
  writeFileSync(join(outer, ".gitmodules"), ""); const own = folder(outer, "own"); git(own, "init", "-q"); git(own, "commit", "-qm", "x", "--allow-empty"); git(outer, "add", "own"); assert.deepEqual(await shown(own), [own, `${own}/.git,readonly`]);
});
