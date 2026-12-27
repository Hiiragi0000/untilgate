import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { delimiter, extname, isAbsolute, join, resolve } from "node:path";

const win = process.platform === "win32";

// npm, pnpm and similar tools are .cmd files on Windows, which Node will not start directly.
export function locate(cmd, cwd) {
  const exts = !win || extname(cmd) ? [""] : (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";");
  const dirs = isAbsolute(cmd) || /[\\/]/.test(cmd) ? [null] : (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const d of dirs) for (const e of exts) {
    const p = d === null ? resolve(cwd, cmd + e) : join(d, cmd + e);
    if (existsSync(p)) return p;
  }
  return null;
}
const meta = /([()\][%!^"`<>&|;, *?])/g;
const quote = (a) => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`.replace(meta, "^$1").replace(meta, "^$1");

export function start([cmd, ...args], base) {
  if (!win) return spawn(cmd, args, base);
  const file = locate(cmd, base.cwd);
  if (!file || !/\.(cmd|bat)$/i.test(file)) return spawn(file ?? cmd, args, base);
  if (args.some((a) => /[\r\n]/.test(a))) throw Error("line breaks cannot be passed to a .cmd file");
  const line = [file.replace(meta, "^$1"), ...args.map(quote)].join(" ");
  return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { ...base, windowsVerbatimArguments: true });
}

// What a command started and still runs, also in a group of its own, as `timeout` makes. What has ended stays listed until the first process of the machine collects it, which in many containers never happens.
const started = (session) => readdirSync("/proc").filter((p) => { try { const [state, , , of] = readFileSync(`/proc/${p}/stat`, "utf8").replace(/^.*\) /s, "").split(" "); return Number(of) === session && !/[ZX]/.test(state); } catch { return false; } });

// Test runners start children of their own; stopping only the parent would leave them running and the pipes open.
export function stopTree(child) {
  if (win) return spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  let left = [];
  try { left = started(child.pid); } catch { /* only Linux has this list */ }
  for (const p of left) try { process.kill(Number(p), "SIGKILL"); } catch { /* it has just ended */ }
}

export function lives(pid) {
  try { return started(pid).length > 0; } catch { /* only Linux has this list */ }
  try { return process.kill(-pid, 0); } catch { return false; }
}

// What to stop when the caller itself has to end before its checks do.
export const running = new Set();
export const stopAll = () => { for (const stop of running) try { stop(); } catch { /* already gone */ } };

export const absent = (e, cmd, cwd) => e.code !== "ENOENT" ? e.message : existsSync(resolve(cwd, cmd)) ? `The program that the first line of ${cmd} names was not found` : `The program ${cmd} was not found. Install it, or check its name and the PATH`;

export function execute(run, cwd, timeout) {
  return new Promise((done) => {
    let out = "", timedOut = false, child;
    try { child = start(run, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: !win }); } catch (e) { return done({ launch: false, out: e.message }); }
    const add = (b) => { out = (out + b).slice(-4000); };
    for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", add);
    const stop = () => stopTree(child), quiet = () => { child.stdout.destroy(); child.stderr.destroy(); }; // something that left the group can hold the output open
    let t = setTimeout(() => { timedOut = true; stop(); quiet(); }, timeout);
    running.add(stop);
    // What the command leaves running would answer the next check in place of new code, or hold the output open. It gets a moment to end by itself.
    let left;
    child.on("exit", () => { clearTimeout(t); left = (async () => {
      // Windows cannot find what a program started once that program has ended.
      if (!win) { for (const until = Date.now() + 2000; Date.now() < until && lives(child.pid);) await new Promise((r) => setTimeout(r, 20)); stop(); }
      t = setTimeout(quiet, 500);
    })(); });
    child.on("error", (e) => { running.delete(stop); clearTimeout(t); done({ launch: false, out: absent(e, run[0], cwd) }); });
    child.on("close", async (code, signal) => { await left; running.delete(stop); clearTimeout(t); done({ launch: true, code, signal, timedOut, out }); });
  });
}
