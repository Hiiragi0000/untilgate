import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, running, stopTree } from "./execute.mjs";

const runner = fileURLToPath(new URL("./app-runner.mjs", import.meta.url)), KEEP = 20;

// Beyond this a timer of Node.js ends at once.
export const wrongLimit = (ms) => ms !== undefined && !(typeof ms === "number" && ms > 0 && ms < 2 ** 31) && "timeoutMs must be a number of milliseconds above 0, such as 300000";

export function wrongApp(app) {
  const wrong = [], list = (v) => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string");
  if (!app || typeof app !== "object") return ["a web or api criterion needs \"app\": { \"start\": [...] } at the top level"];
  if (!list(app.start)) wrong.push("app.start must be the command that starts the app, such as [\"npm\", \"start\"]");
  if (app.build !== undefined && !list(app.build)) wrong.push("app.build must be a command");
  // Another site would be judged in place of this project.
  if (app.url !== undefined && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d+|\{port\})(\/|$)/.test(app.url)) wrong.push("app.url must be on this machine and name a port, such as \"http://localhost:{port}/\"");
  if (wrongLimit(app.timeoutMs)) wrong.push(`app.${wrongLimit(app.timeoutMs)}`);
  for (const k of Object.keys(app)) if (!["build", "start", "url", "timeoutMs"].includes(k)) wrong.push(`app.${k} is not a known key (known: build, start, url, timeoutMs)`);
  return wrong;
}

// Starts the app once, lets each approved check use it, in a new browser profile or over HTTP, and stops it.
export async function appChecks(root, spec, dir) {
  const list = spec.criteria.filter((c) => c.web ?? c.api), started = Date.now(), limit = spec.app.timeoutMs ?? 120000;
  mkdirSync(dir, { recursive: true });
  const ask = join(dir, "request.json"), answer = join(dir, "result.json");
  writeFileSync(ask, JSON.stringify({ root, app: { url: "http://localhost:{port}/", ...spec.app, timeoutMs: limit }, tests: list.map((c, i) => ({ id: c.id, file: c.web ?? c.api, browser: !!c.web, timeoutMs: c.timeoutMs ?? 60000, name: `${i + 1}-${c.id.replace(/[^\w-]+/g, "_").slice(0, 60)}` })), dir, answer }));
  let said = {};
  // The app is not a child of this process, so it is stopped by the number the runner noted.
  const stop = () => { try { said = JSON.parse(readFileSync(answer, "utf8")); } catch { /* it ended before it could answer */ } if (said.pid && !said.stopped) stopTree({ pid: said.pid, kill() {} }); };
  running.add(stop);
  const r = await execute([process.execPath, runner, ask], root, limit * 3 + list.reduce((n, c) => n + (c.timeoutMs ?? 60000) + 20000, 0) + 30000);
  running.delete(stop); stop();
  return list.map((c) => {
    // Only an explicit answer counts, so a test that ends the process early cannot pass.
    const a = (Object.hasOwn(said.tests ?? {}, c.id) && said.tests[c.id]) || (said.all ? { ...said.all } : { verdict: "failed", detail: `This check, or one before it, ended the run without a result${r.timedOut ? " in time" : ""}. ${r.out.trim()}` });
    return { id: c.id, text: c.text, file: c.web ?? c.api, ms: Date.now() - started, ...a };
  });
}

// Pictures can show private data and take space, so only the latest runs are kept.
export function evidenceDir(base, started) {
  mkdirSync(base, { recursive: true });
  const old = readdirSync(base).filter((n) => /^\d{4}-/.test(n)).sort();
  for (const n of old.slice(0, Math.max(0, old.length - KEEP + 1))) rmSync(join(base, n), { recursive: true, force: true });
  let dir = join(base, started.replace(/[:.]/g, "-"));
  for (let i = 1; existsSync(dir); i++) dir = join(base, `${started.replace(/[:.]/g, "-")}-${i}`);
  return dir;
}
