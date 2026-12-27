import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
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

// Test runners start children of their own; stopping only the parent would leave them running and the pipes open.
export function stopTree(child) {
  if (win) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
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
    const stop = () => stopTree(child), t = setTimeout(() => { timedOut = true; stop(); }, timeout);
    running.add(stop);
    // What the command leaves running would answer the next check in place of new code, or hold the output open.
    child.on("exit", stop);
    child.on("error", (e) => { running.delete(stop); clearTimeout(t); done({ launch: false, out: absent(e, run[0], cwd) }); });
    child.on("close", (code, signal) => { running.delete(stop); clearTimeout(t); done({ launch: true, code, signal, timedOut, out }); });
  });
}
