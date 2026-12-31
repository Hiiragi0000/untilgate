import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { execute } from "./execute.mjs";
import { isolate } from "./isolate.mjs";
import { appChecks, evidenceDir, wrongApp, wrongLimit } from "./app.mjs";
import { git, lines, sha, status } from "./tree.mjs";
import { harmless, packages, scriptsOf, settings, unprotected } from "./scripts.mjs";

export const FILE = "quality.json";
export const CHANGED = "criteria-unchanged";

const KEYS = ["$schema", "version", "protect", "image", "app", "criteria"], EACH = ["id", "text", "run", "web", "api", "manual", "independent", "timeoutMs"];

export function parse(text) {
  let spec;
  try { spec = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw Error(`${FILE} is not valid JSON: ${e.message}`); }
  const wrong = []; // reported together, so one correction is enough
  // A misspelled "protect" would lock nothing, so what is not understood is never ignored.
  const known = (o, where, keys) => { for (const k of Object.keys(o ?? {})) if (!keys.includes(k)) wrong.push(`${where}${JSON.stringify(k)} is not a known key (known: ${keys.join(", ")})`); };
  known(spec, "", KEYS);
  if (spec?.version !== 1) wrong.push("version must be 1");
  const criteria = Array.isArray(spec?.criteria) ? spec.criteria : [];
  if (!criteria.length) wrong.push("criteria must be a list with at least one entry");
  if (spec?.protect !== undefined && !(Array.isArray(spec.protect) && spec.protect.every((p) => typeof p === "string"))) wrong.push("protect must be a list of file paths");
  else for (const p of spec?.protect ?? []) if (/[*?]/.test(p)) wrong.push(`protect takes the paths of single files, not patterns: ${p}`);
  // Starts with a letter or digit, so it can never be read as an option of the container command.
  if (spec?.image !== undefined && !(typeof spec.image === "string" && /^[a-z0-9][\w.\-/:@]*$/i.test(spec.image))) wrong.push("image must be a container image name such as \"node:22\"");
  const ids = new Set();
  for (const [i, c] of criteria.entries()) {
    if (!c || typeof c !== "object") { wrong.push(`criteria[${i}] must be an object`); continue; }
    const name = typeof c.id === "string" && c.id ? c.id : `criteria[${i}]`;
    known(c, `${name}: `, EACH);
    if (name !== c.id || ids.has(c.id)) wrong.push(`${name} needs a unique id`);
    ids.add(c.id);
    if (typeof c.text !== "string" || !c.text) wrong.push(`${name} needs text`);
    const runnable = Array.isArray(c.run) && c.run.length > 0 && c.run.every((s) => typeof s === "string");
    const files = ["web", "api"].filter((k) => c[k] !== undefined), named = files.every((k) => typeof c[k] === "string" && c[k]);
    if (runnable + files.length + (c.manual === true) !== 1 || !named) wrong.push(`${name} needs either run (a list such as ["npm", "test"]) or "manual": true, or the file of a check that uses the running app (web for a browser, api for HTTP)`);
    // Handed to the first program as arguments, so the second would never run.
    if (runnable && c.run.some((s) => ["&&", "||", "|", ">"].includes(s))) wrong.push(`${name}: run is one command, so && || | > do nothing in it. Use a criterion for each command, or ["sh", "-c", "..."]`);
    if (wrongLimit(c.timeoutMs)) wrong.push(`${name}: ${wrongLimit(c.timeoutMs)}`);
  }
  const files = criteria.map((c) => c?.web ?? c?.api).filter((f) => typeof f === "string" && f);
  if (files.length || spec?.app !== undefined) wrong.push(...wrongApp(spec.app));
  if (wrong.length) throw Error(`${FILE}: ${wrong.join("; ")}`);
  // Such a file decides the verdict, so it is always protected.
  return files.length ? { ...spec, protect: [...new Set([...(spec.protect ?? []), ...files])] } : spec;
}

// What was approved with an earlier version may be refused by this one. The mistake is then in the copy, not in the file the person sees.
export function approved(frozen) {
  try { return parse(frozen.text); } catch (e) { throw Error(`this version cannot use what was approved (${e.message}). Correct ${FILE}, then send \`approve criteria again\``); }
}

// Hash of the criteria, every protected file and the package scripts the checks can run, so weakening a test is as visible as editing the criteria.
export function fingerprint(root, text, watched, checkout) {
  const spec = parse(text);
  const first = !watched;
  watched ??= packages(root, spec, checkout);
  const parts = [["", sha(lines(FILE, text))]];
  for (const p of [...(spec.protect ?? [])].sort()) {
    const full = resolve(root, p);
    const rel = relative(root, full);
    if (rel.startsWith("..") || isAbsolute(rel)) throw Error(`${FILE}: protect path leaves the project: ${p}`);
    const folder = existsSync(full) && statSync(full).isDirectory();
    if (folder && first) throw Error(`${FILE}: protect takes single files, and this is a folder: ${p}`);
    parts.push([rel, folder ? "a folder" : existsSync(full) ? sha(Buffer.from(lines(rel, readFileSync(full, "latin1")), "latin1")) : "missing"]);
  }
  const skip = harmless(root, spec, watched);
  for (const p of Object.keys(watched)) parts.push([`${p} scripts`, sha(scriptsOf(join(root, p), skip(p)))]);
  for (const [name, text] of settings(root, watched)) parts.push([name, sha(lines(name, text))]);
  return { digest: sha(JSON.stringify(parts)), parts, watched };
}

export function store(root, data) {
  const dir = join(data, sha(realpathSync(root)).slice(0, 24));
  mkdirSync(dir, { recursive: true });
  const at = (n) => join(dir, n);
  return {
    path: at,
    read: (n) => (existsSync(at(n)) ? JSON.parse(readFileSync(at(n), "utf8")) : null),
    write: (n, v) => { writeFileSync(at(n + ".tmp"), JSON.stringify(v, null, 2)); renameSync(at(n + ".tmp"), at(n)); },
  };
}

export function freeze(root, data, { replace = false } = {}) {
  const s = store(root, data);
  if (s.read("frozen.json") && !replace) throw Error("criteria are already approved. To approve the current version, send `approve criteria again` (on the command line: freeze --replace)");
  if (!existsSync(join(root, FILE))) throw Error(`there is no ${FILE} in this folder. Ask Claude to draft one from your goal`);
  const text = readFileSync(join(root, FILE), "utf8");
  const frozen = { text, ...fingerprint(root, text), at: new Date().toISOString() };
  s.write("frozen.json", frozen);
  s.write("attempts.json", { count: 0 });
  return { ...frozen, unprotected: unprotected(root, parse(text), frozen.watched) };
}

export const describe = (r) => (r.isolated ? `Isolation: ${r.isolation.engine} container without network, image ${r.isolation.image}.` : `Isolation: none (${r.isolation.reason}).`);

// Only the user can settle this: something they approved changed, or was written since, and nothing else is wrong.
export const awaitsApproval = (checks) => checks.some((c) => c.id === CHANGED) && checks.every((c) => c.id === CHANGED || c.verdict === "passed" || c.verdict === "unverified");

// "unverified" means nothing failed and only a person can settle the rest. Never worded as a pass of the whole.
export function open({ verdict, checks }) {
  // The other results rest on what changed, so they are never counted here: a weakened test passes too.
  if (awaitsApproval(checks)) return "What you approved has changed, so nothing counts as passed until you accept the change. No other check failed.";
  if (verdict !== "unverified") return "This work has not passed its acceptance checks.";
  const people = checks.filter((c) => c.verdict === "unverified").length, automated = checks.length - people;
  return `${automated ? `Automated checks: all ${automated} passed. ` : ""}Waiting for a person to check: ${people}.`;
}

// passed | failed | blocked (environment) | unverified (needs a person). Only "passed" counts as done.
export async function check(root, data) {
  const s = store(root, data);
  const frozen = s.read("frozen.json");
  if (!frozen) return null;
  const head = git(root, "rev-parse", "--verify", "HEAD"), state = status(root);
  const version = head.status === 0 && state.status === 0 ? { commit: head.stdout.trim(), modified: state.modified } : {};
  const result = { ...(await judge(root, frozen, { evidence: s.path("evidence") })), evidence: { source: "local", ...version } };
  s.write("last.json", result);
  return result;
}

// Judges the project against an approved copy the caller already holds, and stores nothing.
const again = "Changed after approval: %. If the change is intended, the user can accept it by sending `approve criteria again`.";
export async function judge(root, frozen, { notice = again, evidence }) {
  const spec = approved(frozen);
  const result = { version: 1, criteria: frozen.digest, isolated: false, isolation: { reason: "no check ran" }, checks: [], started: new Date().toISOString() };
  const path = join(root, FILE);
  const unchanged = (say = notice) => {
    let now;
    try { now = fingerprint(root, existsSync(path) ? readFileSync(path, "utf8") : "", frozen.watched); } catch { now = { digest: "invalid", parts: [] }; }
    if (now.digest === frozen.digest) return true;
    result.changed = now.digest;
    const old = new Map(frozen.parts), all = (parts) => [...new Set([...old.keys(), ...parts.keys()])];
    // Compared by the approved list, so a proposal that drops a file from its own list still has that file named.
    try { now = new Map(fingerprint(root, frozen.text, frozen.watched).parts); } catch { now = old; }
    const same = existsSync(path) && lines(FILE, readFileSync(path, "utf8")) === lines(FILE, frozen.text);
    const differs = all(now).filter((p) => old.get(p) !== now.get(p)), added = differs.filter((p) => old.get(p) === "missing");
    const changed = [...(same ? [] : [FILE]), ...differs.filter((p) => !added.includes(p))].join(", ");
    const what = [changed, added.length ? `new files: ${added.join(", ")}` : ""].filter(Boolean).join("; ");
    result.checks.push({ id: CHANGED, verdict: "failed", detail: say.replace("%", () => what || FILE) });
    return false;
  };
  const intact = unchanged();
  // Isolation is used when it can be and never required, so the result always says which it was.
  const box = !spec.criteria.some((c) => c.run) ? null : spec.image ? await isolate(root, spec.image) : { reason: `${FILE} names no image` };
  if (box) { const { run, ...how } = box; result.isolated = !!run; result.isolation = how; }
  const live = spec.criteria.some((c) => c.web ?? c.api);
  if (live) { result.isolated = false; result.isolation = { reason: "checks of the running app run directly on this machine" }; }
  const one = async (c) => {
    if (c.manual) return { id: c.id, text: c.text, verdict: "unverified", detail: "Needs a person" };
    const start = Date.now(), limit = c.timeoutMs ?? 60000;
    const r = await (box.run ? box.run(c.run, limit) : execute(c.run, root, limit)), out = r.out.trim();
    const verdict = !r.launch ? "blocked" : r.code === 0 && !r.timedOut ? "passed" : "failed";
    // Output that looks fine, or none at all, does not say why it failed.
    const why = r.timedOut ? `Stopped at its time limit of ${limit} ms (timeoutMs of this criterion in ${FILE}).${r.code === 0 ? " The command had ended with success, but something it started was still running." : ""}`
      : r.signal ? `Ended by ${r.signal}.` : verdict === "failed" && !out ? `No output (exit code ${r.code}).` : "";
    return { id: c.id, text: c.text, verdict, run: c.run, code: r.code ?? null, timedOut: !!r.timedOut, ms: Date.now() - start, detail: [why, out].filter(Boolean).join("\n") };
  };
  // Checks share one working folder, so only those declared independent run side by side.
  const own = spec.criteria.filter((c) => !c.web && !c.api), together = own.filter((c) => c.independent), rest = own.filter((c) => !c.independent), found = new Map();
  const worker = async () => { for (let c; (c = together.shift()); ) found.set(c.id, await one(c)); };
  await Promise.all([worker(), worker(), worker()]);
  for (const c of rest) found.set(c.id, await one(c));
  if (live) for (const r of await appChecks(root, spec, evidenceDir(evidence, result.started))) found.set(r.id, r);
  result.checks.push(...spec.criteria.map((c) => found.get(c.id)));
  // A check, or something running beside it, may have rewritten what the verdict rests on.
  if (intact) unchanged("Changed while the checks ran: %. A check must not change what it is judged by.");
  const has = (v) => result.checks.some((c) => c.verdict === v);
  // Counted by what passed, so that an answer nobody expected never adds up to a pass.
  result.verdict = result.checks.every((c) => c.verdict === "passed") ? "passed" : has("failed") ? "failed" : has("blocked") ? "blocked" : has("unverified") ? "unverified" : "failed";
  return result;
}
