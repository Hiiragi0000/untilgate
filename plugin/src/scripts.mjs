import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const uses = /\b(npm|npx|pnpm|yarn|bun)\b|--run\b/;
const posix = (p) => p.replaceAll("\\", "/");

// "none" covers a missing file too: either way there is no script to run.
// `skip` leaves out scripts that do not affect the verdict.
export function scriptsOf(file, skip = () => false) {
  if (!existsSync(file)) return "none";
  let scripts;
  try { scripts = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")).scripts; } catch { return "invalid"; }
  const entries = Object.entries(scripts ?? {}).filter(([name]) => !skip(name)).sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length ? JSON.stringify(entries) : "none";
}

// Files that can make a package manager run something other than the approved scripts: another shell, another
// program in its place, or another folder under the same workspace name.
const SETTINGS = [".npmrc", ".yarnrc", ".yarnrc.yml", "pnpm-workspace.yaml", ".pnpmfile.cjs", ".pnpmfile.mjs", "bunfig.toml"];
// Shared version numbers are dependencies, and those may change freely.
const withoutVersions = (yaml) => yaml.replace(/^catalogs?:.*\r?\n(?:(?:[ \t].*)?\r?\n)*/gm, "");

// Every settings file that applies to the watched folders, and the project files it names, with the text that matters.
export function settings(root, watched) {
  const found = new Map(), dirs = new Set(Object.keys(watched).map((p) => resolve(root, dirname(p))));
  if (!dirs.size) return [];
  // Package managers also read settings above the project. Beyond the repository they are not part of the change.
  const above = [realpathSync(root)];
  while (!existsSync(join(above.at(-1), ".git")) && dirname(above.at(-1)) !== above.at(-1)) above.push(dirname(above.at(-1)));
  if (existsSync(join(above.at(-1), ".git"))) above.forEach((_, i) => dirs.add(resolve(root, "../".repeat(i))));
  const add = (file, text) => found.set(posix(relative(root, file)), text);
  for (const d of dirs) for (const name of SETTINGS) {
    const file = join(d, name);
    if (!existsSync(file)) { add(file, "missing"); continue; }
    const raw = readFileSync(file, "utf8"), text = name === "pnpm-workspace.yaml" ? withoutVersions(raw) : raw;
    add(file, text);
    for (const w of text.split(/[\s"'`=,:;()[\]{}]+/)) {
      const named = w && resolve(d, w);
      if (named && !relative(d, named).startsWith("..") && statSync(named, { throwIfNoEntry: false })?.isFile()) add(named, readFileSync(named, "latin1"));
    }
  }
  for (const p of Object.keys(watched)) {
    let json = {};
    try { json = JSON.parse(readFileSync(join(root, p), "utf8").replace(/^\uFEFF/, "")) ?? {}; } catch { /* reported through its scripts */ }
    found.set(`${p} name and workspaces`, JSON.stringify([json.name, json.workspaces]));
  }
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1));
}

const commands = (spec) => [...spec.criteria.filter((c) => c.run).map((c) => c.run), ...(spec.app ? [spec.app.build, spec.app.start].filter(Boolean) : [])];
const entriesOf = (file) => { const text = scriptsOf(file); return text === "none" || text === "invalid" ? [] : JSON.parse(text); };

function* nested(dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; } // such as a database folder owned by another user
  for (const e of entries) {
    if (e.isDirectory() && e.name !== "node_modules" && e.name !== ".git") yield* nested(join(dir, e.name));
    else if (e.name === "package.json") yield join(dir, e.name);
  }
}

// `npm test` runs whatever package.json says, so that text decides the verdict as much as the test files do.
// Returns the package.json files to watch, relative to the project, with the scripts each had. Decided once, at approval.
export function packages(root, spec) {
  const runs = commands(spec);
  if (!runs.some((r) => uses.test(r.join(" ")))) return {};
  const found = new Set([join(root, "package.json")]);
  // Package managers fall back to the nearest package.json above the project.
  for (let d = resolve(root); !existsSync(join(d, "package.json")); d = dirname(d)) {
    if (dirname(d) === d) break;
    if (existsSync(join(dirname(d), "package.json"))) found.add(join(dirname(d), "package.json"));
  }
  for (const r of runs) for (const [i, a] of r.entries()) {
    const m = /^(?:--prefix|--dir|--cwd|-C)(?:=(.+))?$/.exec(a);
    const to = m && (m[1] ?? r[i + 1]);
    if (to) found.add(join(resolve(root, to), "package.json"));
  }
  for (const f of nested(root)) if (scriptsOf(f) !== "none") found.add(f);
  return Object.fromEntries([...found].map((f) => [posix(relative(root, f)), entriesOf(f).map(([name]) => name)]).sort(([a], [b]) => (a < b ? -1 : 1)));
}

// Scripts can be picked by pattern, by variable or by another tool's settings, and then any name may matter.
const open = /[\w:]\*|["']\*|\$|%|\b(turbo|nx|lerna|wireit|npm-run-all2?|run-[sp])\b/;
// Package managers run these on their own; `npm t` is also `npm test`.
const automatic = /^(pre|post)?(test|install|prepare|prepack|pack|publish|prepublish|prepublishOnly|uninstall|version|restart|dependencies)$/;
const mentions = (text, name) => {
  if (!name) return true;
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1))
    if (!/[\w-]/.test(text[i - 1] ?? " ") && !/[\w-]/.test(text[i + name.length] ?? " ")) return true;
  return false;
};

// Every script that existed at approval stays locked. A script added later is ignored only when nothing approved can reach it,
// so ordinary work such as adding a "start" script does not need a new approval.
export function harmless(root, spec, watched) {
  const texts = commands(spec).map((r) => r.join(" "));
  for (const p of Object.keys(watched)) texts.push(...entriesOf(join(root, p)).filter(([name]) => watched[p].includes(name)).map(([, body]) => String(body)));
  const known = new Set(Object.values(watched).flat());
  if (texts.some((t) => open.test(t))) return () => () => false;
  const reached = (name) => automatic.test(name) || known.has(name) || texts.some((t) => mentions(t, name) || (/^(start|stop)$/.test(name) && mentions(t, "restart")));
  return (p) => (name) => !watched[p].includes(name) && !reached(name) && !reached(name.replace(/^(pre|post)/, ""));
}

// Project files a check names directly, or through the script it runs, that nobody listed in `protect`.
// They may be the code under test, so they are shown to the person rather than locked.
export function unprotected(root, spec, watched) {
  const listed = new Set((spec.protect ?? []).map((p) => resolve(root, p)));
  const names = new Set();
  const look = (base, words) => {
    for (const w of words) {
      const full = resolve(base, w), rel = posix(relative(root, full));
      if (!w || rel.startsWith("..") || listed.has(full) || rel === "package.json") continue;
      try { readFileSync(full); names.add(rel); } catch { /* not a file */ }
    }
  };
  // What a check of the running app imports from the project.
  for (const file of spec.criteria.map((c) => c.web ?? c.api).filter(Boolean)) try { look(dirname(resolve(root, file)), readFileSync(resolve(root, file), "utf8").split(/["'`]/)); } catch { /* reported as missing */ }
  for (const run of commands(spec)) {
    look(root, run.slice(1));
    for (const p of Object.keys(watched)) {
      for (const [name, body] of entriesOf(join(root, p))) if (run.includes(name)) look(dirname(join(root, p)), String(body).split(/[\s"'`;&|()=]+/));
    }
  }
  return [...names].sort();
}
