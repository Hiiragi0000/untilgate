// Runs apart from the gate, because the tests and the app may hang or end the process.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { subscribe } from "node:diagnostics_channel";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { absent, execute, lives, start, stopTree } from "./execute.mjs";

const { root, app: how, tests, dir, answer } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const said = { tests: Object.create(null) }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const save = () => { writeFileSync(answer + ".tmp", JSON.stringify(said)); renameSync(answer + ".tmp", answer); };
const text = (e) => String(e?.message || e?.stack || e || "An error without a message").replace(/\x1b\[[0-9;]*m/g, "").slice(0, 2000);
class Stop extends Error { constructor(verdict, detail) { super(detail); this.verdict = verdict; } }
const within = (ms, work, what) => { let t; return Promise.race([work, new Promise((_, no) => { t = setTimeout(() => no(Error(what)), ms); })]).finally(() => clearTimeout(t)); };
let why; // the last question went unanswered
const answers = (url, ms = 2000) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(Math.round(ms)) }).then((r) => { r.body?.cancel(); return r.status; }, (e) => { why = e.cause?.code ?? e.cause?.message ?? e.message; return 0; });
// Whether anything listens there, also when it is too slow to answer.
const held = (url) => new Promise((done) => { const s = connect({ host: new URL(url).hostname.replace(/[[\]]/g, ""), port: portOf(url) }, () => { s.destroy(); done(true); }).on("error", () => done(false)); });
const freePort = () => new Promise((done, no) => { const s = createServer().on("error", no).listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });

function findBrowser() {
  const from = createRequire(join(root, "package.json"));
  for (const name of ["playwright", "@playwright/test", "playwright-core"]) try { return from(name).chromium; } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  throw new Stop("blocked", "Playwright is not installed in this project. Browser checks need it: `npm install --save-dev playwright`, then `npx playwright install chromium`.");
}

let app, browser, log = "", loose, ended, url, port, fail;
process.on("unhandledRejection", (e) => { loose ??= { e }; });
// Such as an assertion in a callback. It ends the check, not the checks after it.
process.on("uncaughtException", (e) => { loose ??= { e }; fail?.(e); });
const put = (s) => s.replaceAll("{port}", port);

async function launch() {
  ended = undefined;
  let mine;
  // Some tools end when their input does, so it stays open.
  try { mine = app = start(how.start.map(put), { cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32", env: { ...process.env, PORT: port } }); } catch (e) { throw new Stop("blocked", `The app could not be started: ${text(e)}`); }
  const add = (b) => { log = (log + b).slice(-3000); }, end = (stop) => { if (app === mine) ended ??= stop; };
  for (const s of [mine.stdout, mine.stderr]) s.setEncoding("utf8").on("data", add);
  mine.stdin.on("error", () => {});
  mine.on("error", (e) => end(new Stop("blocked", `The app could not be started: ${absent(e, how.start[0], root)}`)));
  mine.on("exit", (code, signal) => end(new Stop("failed", `The app ended by itself (${signal ?? `exit code ${code}`}).`)));
  said.pid = mine.pid; save();
  for (const began = Date.now(), until = began + how.timeoutMs; ; await sleep(100)) {
    const spent = Date.now() - began, status = await answers(url, Math.max(2000, spent)); // a first page can be slow
    // A front server answers with an error while the server behind it is still starting. An app that always does is left to the checks.
    if (status && (status < 500 || spent > Math.min(10000, how.timeoutMs))) return;
    if (ended) throw ended;
    if (Date.now() > until && !status) throw new Stop("failed", `The app did not answer at ${url} in time (${why}). It is given a free port as PORT and wherever app.start says {port}.`);
  }
}

// Asks the app to end as an operating system would, so that a correct app can save first. Windows has no such request.
async function finish() {
  const old = app, over = new Promise((r) => (old.exitCode ?? old.signalCode) !== null ? r() : old.once("exit", r));
  app = undefined;
  // The whole group, because npm can end before the server it started has saved.
  if (process.platform !== "win32") try { process.kill(-old.pid, "SIGTERM"); for (const until = Date.now() + 5000; Date.now() < until && lives(old.pid);) await sleep(20); } catch { /* everything has ended */ }
  stopTree(old); await within(5000, over, "The app could not be stopped");
}

// The old copy can be out of reach, such as in a container or a process manager, and must not be taken for the new one.
async function again() {
  if (app) await finish();
  for (const until = Date.now() + 10000; await held(url); await sleep(100)) if (Date.now() > until) throw new Stop("failed", `Something still answers at ${url} after the app was asked to end, so it was not restarted. Start it with a command that ends when it is stopped.`);
  await launch();
}

// Node reports every HTTP request and every connection here, so what a check really asked is known whichever client it uses.
let asked;
const waiting = new Set(); // requests to the app without an answer yet
const portOf = (url) => { const { port, protocol } = new URL(url); return port || (protocol === "https:" ? "443" : "80"); };
const hear = (name, take) => subscribe(name, (m) => { try { take(m); } catch { /* another version of the channel */ } });
const ask = (r, port) => { if (port === asked?.port) waiting.add(r); };
const got = (r, port, status) => { waiting.delete(r); if (port === asked?.port) asked.lines.push(`${r.method} ${r.path} -> ${status}`); };
hear("undici:request:create", ({ request: r }) => { if (!r.upgrade) ask(r, portOf(r.origin)); });
hear("undici:request:headers", ({ request: r, response }) => got(r, portOf(r.origin), response.statusCode));
hear("undici:request:error", ({ request: r }) => waiting.delete(r));
const hostOf = (r) => String(r.socket?.remotePort ?? portOf(`http://${r.getHeader("host")}`));
hear("http.client.request.start", ({ request: r }) => { r.once("close", () => waiting.delete(r)); ask(r, hostOf(r)); });
hear("http.client.response.finish", ({ request: r, response }) => got(r, hostOf(r), response.statusCode));
hear("net.client.socket", ({ socket: s }) => { const mine = asked; if (mine) s.once("connect", () => { if (String(s.remotePort) === mine.port) mine.sockets.push(s); }); });
const testing = () => process.moduleLoadList?.some((m) => /internal\/test_runner\//.test(m)); // node:test is in use, also by a file that the check imports
const timers = () => process.getActiveResourcesInfo().filter((n) => n === "Timeout").length;

try {
  if (tests.some((t) => t.browser)) browser = await findBrowser().launch().catch((e) => { throw new Stop("blocked", `The browser could not start: ${text(e)}`); });
  if (how.build) {
    const b = await execute(how.build, root, how.timeoutMs);
    if (!b.launch) throw new Stop("blocked", `The build command could not start: ${b.out}`);
    if (b.code !== 0 || b.timedOut) throw new Stop("failed", `The build failed${b.timedOut ? " to finish in time" : ` (exit code ${b.code})`}:\n${b.out.trim()}`);
  }
  port = String(await freePort()); url = put(how.url);
  // Something left running from before would be tested in place of the current code.
  if (await held(url)) throw new Stop("blocked", `Something is already running at ${url}. Stop it, or use {port} in app.url so that a free port is chosen.`);
  await launch();

  for (const [i, t] of tests.entries()) {
    const notes = [], kept = [], note = (s) => { if (notes.length < 20) notes.push(s); }, began = Date.now(), idle = timers();
    const path = (name, type) => { const to = join(dir, `${t.name}-${String(name).replace(/[^\w-]+/g, "_").slice(0, 60)}`); let n = 1, full; do full = `${to}${n > 1 ? `-${n}` : ""}.${type}`; while (kept.includes(full) && ++n); return full; };
    let used = false, wrong, context, over = false, restarting; process.exitCode = undefined; waiting.clear();
    const record = asked = { port: portOf(url), lines: [], sockets: [] };
    // The program's own questions to the new app are not the check's.
    const restart = async () => {
      if (over) throw Error("restart() was called after the check had ended");
      asked = undefined; restarting = again().finally(() => { asked = record; restarting = undefined; });
      await restarting; record.lines.push("(restarted)");
    };
    // A picture of the whole page resizes it for a moment, which a page can notice, so only the last one is.
    const shot = async (name, page = context.pages().at(-1), fullPage = false) => { const to = path(name, "png"); await page.screenshot({ path: to, fullPage, timeout: 10000 }); kept.push(to); };
    const work = async () => {
      const file = resolve(root, t.file);
      const silent = Error(`${t.file} uses node:test, or a file that it imports does, and failures of that are not seen here. Use node:assert, which throws`), before = testing();
      if (/["']node:test["']/.test(readFileSync(file, "utf8"))) throw silent;
      const run = (await import(pathToFileURL(file).href)).default;
      if (typeof run !== "function") throw Error(`${t.file} must export default a function`);
      if (t.browser) {
        context = await browser.newContext({ baseURL: url });
        context.on("response", (r) => { try { if (portOf(r.url()) === record.port) used = true; } catch { /* such as data: */ } });
        context.on("requestfailed", (r) => note(`request failed: ${r.url().slice(0, 200)} ${r.failure()?.errorText ?? ""}`));
        context.on("weberror", (e) => note(`error in the page: ${text(e.error()).slice(0, 300)}`));
        context.on("console", (m) => { if (m.type() === "error") note(`console: ${m.text().slice(0, 300)}`); });
      }
      const more = t.browser ? { page: await context.newPage(), context, shot: (name) => shot(name) } : {};
      await run({ url, restart, ...more });
      if (restarting) throw Error("restart() was not awaited");
      if (!before && testing()) throw silent;
    };
    try { await within(t.timeoutMs, Promise.race([work(), new Promise((_, no) => { fail = no; })]), `The check did not finish in ${t.timeoutMs} ms`); } catch (e) { wrong = text(e); }
    over = true; fail = undefined; await restarting?.catch(() => {});
    if (context) { await shot("end", undefined, true).catch(() => {}); await context.close().catch(() => {}); }
    // What nobody waited for gets a moment to end, so that its failure counts here and not in the next check.
    for (const until = Date.now() + 2000; (waiting.size || timers() > idle) && Date.now() < until;) await sleep(20);
    await sleep(50);
    asked = undefined;
    const { lines } = record;
    if (lines.length) { const to = path("requests", "txt"); writeFileSync(to, lines.join("\n") + "\n"); kept.push(to); }
    if (!t.browser && (lines.some((l) => l !== "(restarted)") || record.sockets.some((s) => s.bytesRead))) used = true;
    // Behind a command that starts it again, such as nodemon, the app can be away for a moment, or for good.
    if (!ended) for (const until = Date.now() + 5000; !(await answers(url)) && why === "ECONNREFUSED"; await sleep(100)) if (Date.now() > until) { ended = new Stop("failed", "The app no longer answers."); break; }
    if (!wrong && loose) wrong = `Something in this check, or one before it, was not awaited or failed unnoticed: ${text(loose.e)}`;
    if (!wrong && waiting.size) wrong = `The check ended while ${waiting.size} of its requests had no answer. Wait for them, or abort them`;
    if (!wrong && process.exitCode) wrong = `The check set the exit code ${process.exitCode}`;
    if (!wrong && !used) wrong = `The check never ${t.browser ? "opened" : "got an answer from"} the app at ${url}${t.browser ? "" : ". Only what the check itself asks is seen, not what another program or a worker does"}`;
    if (ended && wrong !== ended.message) wrong = [wrong, ended.message].filter(Boolean).join("\n");
    loose = undefined;
    const detail = [wrong, ...(wrong ? [...notes, ...(t.browser ? [] : lines.slice(-20))] : []), ...(wrong && log.trim() ? [`Output of the app:\n${log.trim().slice(-1000)}`] : []), ...kept.map((f) => `${f.endsWith("png") ? "Screenshot" : "Requests"}: ${f}`)].filter(Boolean).join("\n");
    said.tests[t.id] = { verdict: wrong ? "failed" : "passed", ms: Date.now() - began, detail, notes, evidence: kept }; save();
    if ((!app || ended) && i + 1 < tests.length) await again(); // the next check must not suffer from this one
  }
} catch (e) {
  said.all = { verdict: e instanceof Stop ? e.verdict : "failed", detail: `${text(e)}${app && log.trim() ? `\nOutput of the app:\n${log.trim()}` : ""}` };
} finally {
  if (app?.pid) await finish().catch(() => {}); // a container or a process manager only stops its server when asked to
  said.stopped = true; save();
  await within(10000, Promise.resolve(browser?.close()), "").catch(() => {});
}
process.exit(0);
