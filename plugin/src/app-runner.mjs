// Runs apart from the gate, because the tests and the app may hang or end the process.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { subscribe } from "node:diagnostics_channel";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, start, stopTree } from "./execute.mjs";

const { root, app: how, tests, dir, answer } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const said = { tests: {} }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const save = () => { writeFileSync(answer + ".tmp", JSON.stringify(said)); renameSync(answer + ".tmp", answer); };
const text = (e) => String(e?.message ?? e).replace(/\x1b\[[0-9;]*m/g, "").slice(0, 2000);
class Stop extends Error { constructor(verdict, detail) { super(detail); this.verdict = verdict; } }
const within = (ms, work, what) => { let t; return Promise.race([work, new Promise((_, no) => { t = setTimeout(() => no(Error(what)), ms); })]).finally(() => clearTimeout(t)); };
const answers = (url) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(2000) }).then((r) => { r.body?.cancel(); return true; }, () => false);
const freePort = () => new Promise((done, no) => { const s = createServer().on("error", no).listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });

function findBrowser() {
  const from = createRequire(join(root, "package.json"));
  for (const name of ["playwright", "@playwright/test", "playwright-core"]) try { return from(name).chromium; } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  throw new Stop("blocked", "Playwright is not installed in this project. Browser checks need it: `npm install --save-dev playwright`, then `npx playwright install chromium`.");
}

let app, browser, log = "", loose, ended;
process.on("unhandledRejection", (e) => { loose ??= e; });

async function launch(url, put, port) {
  ended = undefined;
  let mine;
  try { mine = app = start(how.start.map(put), { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32", env: { ...process.env, PORT: port } }); } catch (e) { throw new Stop("blocked", `The app could not be started: ${text(e)}`); }
  const add = (b) => { log = (log + b).slice(-3000); }, end = (stop) => { if (app === mine) ended ??= stop; };
  mine.stdout.on("data", add); mine.stderr.on("data", add);
  mine.on("error", (e) => end(new Stop("blocked", `The app could not be started: ${text(e)}`)));
  mine.on("exit", (code) => end(new Stop("failed", `The app ended by itself (exit code ${code}).`)));
  said.pid = mine.pid; save();
  for (const until = Date.now() + how.timeoutMs; !(await answers(url)); await sleep(100)) {
    if (ended) throw ended;
    if (Date.now() > until) throw new Stop("failed", `The app did not answer at ${url} in time. It is given a free port as PORT and wherever the commands say {port}.`);
  }
}

// Asks the app to end as an operating system would, so that a correct app can save first. Windows has no such request.
async function finish() {
  const old = app, over = new Promise((r) => (old.exitCode ?? old.signalCode) !== null ? r() : old.once("exit", r));
  app = undefined;
  // The whole group, because npm can end before the server it started has saved.
  if (process.platform !== "win32") try { process.kill(-old.pid, "SIGTERM"); for (const until = Date.now() + 5000; Date.now() < until; await sleep(20)) process.kill(-old.pid, 0); } catch { /* everything has ended */ }
  stopTree(old); await within(5000, over, "The app could not be stopped");
}

// Every HTTP client in Node reports here, so what a check really asked is known whichever one it uses.
let asked;
const hear = (name, take) => subscribe(name, (m) => { if (asked) try { take(m); } catch { /* another version of the channel */ } });
const line = (origin, method, path, status) => { if (String(origin).endsWith(`:${asked.port}`)) asked.lines.push(`${method} ${path} -> ${status}`); };
hear("undici:request:headers", ({ request: r, response }) => line(r.origin, r.method, r.path, response.statusCode));
hear("http.client.response.finish", ({ request: r, response }) => line(`:${r.socket?.remotePort ?? r.getHeader("host")?.split(":").at(-1)}`, r.method, r.path, response.statusCode));

try {
  if (tests.some((t) => t.browser)) browser = await findBrowser().launch().catch((e) => { throw new Stop("blocked", `The browser could not start: ${text(e)}`); });
  if (how.build) {
    const b = await execute(how.build, root, how.timeoutMs);
    if (!b.launch) throw new Stop("blocked", `The build command could not start: ${b.out}`);
    if (b.code !== 0 || b.timedOut) throw new Stop("failed", `The build failed${b.timedOut ? " to finish in time" : ` (exit code ${b.code})`}:\n${b.out.trim()}`);
  }
  const port = String(await freePort()), put = (s) => s.replaceAll("{port}", port), url = put(how.url);
  // Something left running from before would be tested in place of the current code.
  if (await answers(url)) throw new Stop("blocked", `Something is already running at ${url}. Stop it, or use {port} in app.url so that a free port is chosen.`);
  await launch(url, put, port);

  const restart = async () => { const mine = asked; asked = undefined; try { if (app) await finish(); await launch(url, put, port); } finally { asked = mine; } mine.lines.push("(restarted)"); };
  for (const [i, t] of tests.entries()) {
    const notes = [], kept = [], note = (s) => { if (notes.length < 20) notes.push(s); }, path = (name, type) => join(dir, `${t.name}-${String(name).replace(/[^\w-]+/g, "_").slice(0, 60)}.${type}`);
    let used = false, wrong, context; loose = undefined; asked = { port, lines: [] };
    const shot = async (name, page = context.pages().at(-1)) => { const to = path(name, "png"); await page.screenshot({ path: to, fullPage: true, timeout: 10000 }); kept.push(to); };
    try {
      const run = (await import(pathToFileURL(resolve(root, t.file)).href)).default;
      if (typeof run !== "function") throw Error(`${t.file} must export default a function`);
      if (t.browser) {
        context = await browser.newContext({ baseURL: url });
        context.on("response", (r) => { try { if (new URL(r.url()).port === new URL(url).port) used = true; } catch { /* such as data: */ } });
        context.on("requestfailed", (r) => note(`request failed: ${r.url().slice(0, 200)} ${r.failure()?.errorText ?? ""}`));
        context.on("weberror", (e) => note(`error in the page: ${text(e.error()).slice(0, 300)}`));
        context.on("console", (m) => { if (m.type() === "error") note(`console: ${m.text().slice(0, 300)}`); });
      }
      const more = t.browser ? { page: await context.newPage(), context, shot: (name) => shot(name) } : {};
      await within(t.timeoutMs, (async () => run({ url, restart, ...more }))(), `The check did not finish in ${t.timeoutMs} ms`);
    } catch (e) { wrong = text(e); }
    if (context) { await shot("end").catch(() => {}); await context.close().catch(() => {}); }
    await sleep(50); // an operation nobody waited for fails now that its page is gone
    const { lines } = asked; asked = undefined;
    if (lines.length) { const to = path("requests", "txt"); writeFileSync(to, lines.join("\n") + "\n"); kept.push(to); if (!t.browser && lines.some((l) => l !== "(restarted)")) used = true; }
    if (!wrong && loose) wrong = `Something in the check was not awaited, or failed unnoticed: ${text(loose)}`;
    if (!wrong && !used) wrong = `The check never ${t.browser ? "opened" : "got an answer from"} the app at ${url}`;
    if (!wrong && ended) wrong = ended.message;
    const detail = [wrong, ...(wrong ? [...notes, ...(t.browser ? [] : lines.slice(-20))] : []), ...(wrong && log.trim() ? [`Output of the app:\n${log.trim().slice(-1000)}`] : []), ...kept.map((f) => `${f.endsWith("png") ? "Screenshot" : "Requests"}: ${f}`)].filter(Boolean).join("\n");
    said.tests[t.id] = { verdict: wrong ? "failed" : "passed", detail, notes, evidence: kept }; save();
    if ((!app || ended) && i + 1 < tests.length) await launch(url, put, port); // the next check must not suffer from this one
  }
} catch (e) {
  said.all = { verdict: e instanceof Stop ? e.verdict : "failed", detail: `${text(e)}${app && log.trim() ? `\nOutput of the app:\n${log.trim()}` : ""}` };
} finally {
  if (app?.pid) stopTree(app);
  said.stopped = true; save();
  await within(10000, Promise.resolve(browser?.close()), "").catch(() => {});
}
process.exit(0);
