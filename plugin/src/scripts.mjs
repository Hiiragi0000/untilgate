import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { git } from "./tree.mjs";

const uses = /\b(npm|npx|pnpm|pnpx|yarn|bun|bunx|turbo|nx|lerna|wireit)\b|--run\b/;
// In a file the name can be part of a message, so there it has to be a call, or stand on its own as in spawn("npm", ["test"]) or NPM = npm.
const calls = /(["'`]|=\s*)(npm|npx|pnpm|pnpx|yarn|bun|bunx)(\.cmd)?(["'`]|\s*$)|\bnpm\s+(-.{0,300}\s)?(run|run-script|test|t|tst|exec|x|start|restart)\b|\b(pnpm|yarn|bun|npx|pnpx|bunx|turbo|nx|lerna|wireit)\s+["']?[\w$-]|\bnode\s+--run\b/m;
const words = (text) => String(text).split(/[\s"'`;&|()<>=]+/).filter(Boolean);
const args = (run) => run.flatMap((a) => [a, ...words(a)]); // a file name can hold spaces and brackets
const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } }; // also for a name that is too long, or a folder of another user
const read = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const parsed = (f) => { try { return JSON.parse(read(f).replace(/^\uFEFF/, "")) ?? {}; } catch { return {}; } };
const joined = (text) => text.replace(/\\\r?\n/g, " "); // a line that goes on in the next one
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

// The project folder and those above it, up to the repository it belongs to. Without a repository, only the project.
function upwards(root) {
  const real = [realpathSync(root)];
  while (!existsSync(join(real.at(-1), ".git")) && dirname(real.at(-1)) !== real.at(-1)) real.push(dirname(real.at(-1)));
  return existsSync(join(real.at(-1), ".git")) ? real.map((_, i) => resolve(root, "../".repeat(i))) : [resolve(root)];
}

// Test runners that read their settings from package.json, where a change can leave out a protected test.
const RUNNERS = ["jest", "mocha", "ava", "c8", "nyc", "tap", "vitest", "wireit"];
const runners = (json) => RUNNERS.filter((k) => json[k] !== undefined).map((k) => [k, json[k]]);

const leaves = /(^|[^\w.])\.\.(?![\w.])|--show-toplevel\b|\bpnpm\b.{0,999}\s(-w|--workspace-root)(\s|$)/;

// Every settings file that applies to the watched folders, and the project files it names, with the text that matters.
export function settings(root, watched) {
  const found = new Map(), dirs = new Set(Object.keys(watched).map((p) => resolve(root, dirname(p))));
  if (!dirs.size) return [];
  // Package managers also read settings above the project. Beyond the repository they are not part of the change.
  for (const d of upwards(root)) dirs.add(d);
  const add = (file, text) => found.set(posix(relative(root, file)), text);
  for (const d of dirs) for (const name of SETTINGS) {
    const file = join(d, name);
    if (!existsSync(file)) { add(file, "missing"); continue; }
    const raw = readFileSync(file, "utf8"), text = name === "pnpm-workspace.yaml" ? withoutVersions(raw) : raw;
    add(file, text);
    for (const w of text.split(/[\s"'`=,:;()[\]{}]+/)) {
      const named = w && resolve(d, w);
      if (named && !relative(d, named).startsWith("..") && isFile(named)) add(named, readFileSync(named, "latin1"));
    }
  }
  for (const p of Object.keys(watched)) {
    const json = parsed(join(root, p)); // one that cannot be read is reported through its scripts
    found.set(`${p} name and workspaces`, JSON.stringify([json.name, json.workspaces]));
    if (runners(json).length) found.set(`${p} test settings`, JSON.stringify(runners(json)));
  }
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1));
}

const commands = (spec) => [...spec.criteria.filter((c) => c.run).map((c) => c.run), ...(spec.app ? [spec.app.build, spec.app.start].filter(Boolean) : [])];
const entriesOf = (file) => { const text = scriptsOf(file); return text === "none" || text === "invalid" ? [] : JSON.parse(text); };

// Another working tree of a repository, such as those Claude Code makes, is not part of this version of the project.
const worktree = (dir) => /^gitdir: .*[\\/]worktrees[\\/][^\\/]+\s*$/.test(read(join(dir, ".git")));

function* nested(dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; } // such as a database folder owned by another user
  for (const e of entries) {
    if (e.isDirectory() && e.name !== "node_modules" && e.name !== ".git" && !worktree(join(dir, e.name))) yield* nested(join(dir, e.name));
    else if (e.name === "package.json") yield join(dir, e.name);
  }
}

const makefiles = (dir) => { try { return readdirSync(dir).filter((n) => /^(gnu)?makefile$/i.test(n)).map((n) => join(dir, n)); } catch { return []; } };

// The project files a command names, such as a shell script, the Makefiles when it uses make, and the shell scripts and Makefiles those name in turn.
function named(root, run) {
  const w = args(run), found = new Set(), next = w.map((n) => resolve(root, n));
  if (w.some((n) => /(^|[\\/])g?make(\.exe)?$/.test(n))) next.push(...["", ...w].flatMap((n) => makefiles(resolve(root, n))));
  for (const f of next) if (!found.has(f) && !relative(root, f).startsWith("..") && isFile(f) && statSync(f).size < 1e7) { // more than that is data
    found.add(f);
    const text = joined(read(f)), makes = text.split("\n").filter((l) => /^(?!\s*#).*make(?![a-z])/i.test(l)).join("\n").replace(/\$[({]MAKE[)}]/g, "");
    for (const w of new Set(words(text))) if (/\.(sh|bash|mk)$/.test(w)) { const n = w.replace(/^\$(\w+|\{[^}]*\})/, ""); next.push(resolve(root, w), join(root, n), join(dirname(f), n)); } // "$DIR/unit.sh" is most often beside it
    // The folders where it calls make. With a variable there, any word can be one.
    if (makes && /(makefile|\.(sh|bash|mk))$/i.test(f)) for (const n of new Set(["", ...words(makes.includes("$") ? text : makes)])) next.push(...makefiles(join(root, n)), ...makefiles(join(dirname(f), n)));
  }
  return [...found];
}

// The project files that the commands name and that use a package manager, without remarks.
// Which script such a file runs, and in which folder, is not worked out: any word in it can be a script, and any ".." a way out of the project.
const calling = (root, spec) => commands(spec).flatMap((r) => named(root, r)).map((f) => joined(read(f).replace(/^[ \t]*(#(?!!)|\/\/).*/gm, ""))).filter((t) => calls.test(t));

// The package scripts that the commands lead to, and those that npm runs before and after them. `npm t` is `npm test`.
function reached(texts, files) {
  const next = texts.flatMap(words), done = new Set(), found = [], scripts = [...files].flatMap((f) => entriesOf(f).map(([name, body]) => [name, [f, String(body)]])), byName = Map.groupBy(scripts, ([name]) => name);
  for (const word of next) {
    const w = word.replace(/^(npm|pnpm|yarn|bun):/, "").replace(/^(t|tst)$/, "test");
    if (done.has(w)) continue;
    done.add(w);
    for (const name of [w, `pre${w}`, `post${w}`]) for (const [, at] of byName.get(name) ?? []) { found.push(at); next.push(...words(at[1])); }
  }
  return found;
}

// `npm test` runs whatever package.json says, so that text decides the verdict as much as the test files do.
// Returns the package.json files to watch, relative to the project, with the scripts each had. Decided once, at approval.
// In CI, `root` is a copy of the target and `checkout` the project itself.
export function packages(root, spec, checkout = root) {
  const runs = commands(spec);
  const texts = calling(root, spec);
  if (!runs.some((r) => uses.test(r.join(" "))) && !texts.length) return {};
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
  for (const f of nested(root)) if (scriptsOf(f) !== "none" || runners(parsed(f)).length) found.add(f);
  const asked = [...runs.map((r) => r.join(" ")), ...texts];
  // A folder that gets its package.json with the work, unless git ignores it, because then the checks make it. The copy in CI holds nothing of a submodule, where git gives an error.
  const later = new Set(asked.flatMap((t) => [...t.matchAll(/(?:\bcd|--prefix|--dir|--cwd|-C)[\s=]+["']?(\w[\w./-]*)/g)].map(([, to]) => join(to, "package.json"))));
  for (const p of later) { const { status } = git(checkout, "check-ignore", "--quiet", p); if (status === 1 || (status !== 0 && checkout === root)) found.add(join(root, p)); }
  // A check that leaves its folder, or asks for the root of the workspace, can run the scripts above it.
  const sure = [...asked, ...reached(asked, found).map(([, body]) => body)];
  const all = sure.some((t) => open.test(t) || installs.test(t)) ? [...found].flatMap((f) => entriesOf(f).map(([, body]) => String(body))) : [];
  if ([...sure, ...all].some((t) => leaves.test(t))) for (const d of upwards(root)) if (existsSync(join(d, "package.json"))) found.add(join(d, "package.json"));
  return Object.fromEntries([...found].map((f) => [posix(relative(root, f)), entriesOf(f).map(([name]) => name)]).sort(([a], [b]) => (a < b ? -1 : 1)));
}

// Scripts can be picked by pattern, by variable or by another tool's settings, and then any name may matter.
const open = /[\w:]\*|["']\*|\$|%|\b(turbo|nx|lerna|wireit|npm-run-all2?|run-[sp])\b/;
const installs = /(?<![\w:./])(ci|install|restart|pack|publish)(?![\w:./])/; // these run scripts that are not named
// Package managers run these on their own; `npm t` is also `npm test`.
const automatic = /^(pre|post)?(test|install|prepare|prepack|pack|publish|prepublish|prepublishOnly|uninstall|version|restart|dependencies)$/;
const mentions = (text, name) => {
  if (!name) return true;
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1))
    if (!/[\w/-]/.test(text[i - 1] ?? " ") && !/[\w-]/.test(text[i + name.length] ?? " ")) return true;
  return false;
};

// Every script that existed at approval stays locked. A script added later is ignored only when nothing approved can reach it,
// so ordinary work such as adding a "start" script does not need a new approval.
export function harmless(root, spec, watched) {
  const texts = commands(spec).map((r) => r.join(" "));
  for (const p of Object.keys(watched)) texts.push(...entriesOf(join(root, p)).filter(([name]) => watched[p].includes(name)).map(([, body]) => String(body)));
  const known = new Set(Object.values(watched).flat());
  if (texts.some((t) => open.test(t))) return () => () => false;
  const files = calling(root, spec); // these can put a name together, as in "test:$part"
  const reached = (name) => automatic.test(name) || known.has(name) || files.some((t) => name.split(":").every((n) => mentions(t, n))) || [...texts, ...files].some((t) => mentions(t, name) || (/^(start|stop)$/.test(name) && mentions(t, "restart")));
  return (p) => (name) => !watched[p].includes(name) && !reached(name) && !reached(name.replace(/^(pre|post)/, ""));
}

// Where tests keep what they use. At the top of a project these other names mean that too; further down, `helpers` is often a part of the product.
const KIT = "tests?|__tests__|specs?|e2e|cypress|checks?|acceptance|fixtures?|__fixtures__|testdata|__snapshots__|__mocks__|test[-_]?(?:utils?|helpers?|support)";
const helper = (rel) => new RegExp(`(^|/)(${KIT})/|^(helpers?|support|integration)/|(^|/)conftest\\.py$|\\.snapshot$|-snapshots/`, "i").test(rel);
const under = (dir) => { try { return readdirSync(dir, { recursive: true }).map((n) => join(dir, n)).filter(isFile); } catch { return []; } };

// The project files that a test or check loads, where the name is written out, and those that its runner loads without a word: conftest.py above it, and snapshots.
const ENDS = ["", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".json", "/index.js", "/index.mjs", "/index.cjs", "/index.ts", "/index.tsx"];
function loads(root, file) {
  if (!/\.([mc]?[jt]sx?|py)$/.test(file)) return [];
  const text = read(file), here = dirname(file), ups = [here], found = new Set(), add = (names) => { const f = names.find(isFile); if (f) found.add(f); };
  while (ups.at(-1) !== resolve(root) && dirname(ups.at(-1)) !== ups.at(-1)) ups.push(dirname(ups.at(-1)));
  for (const part of text.split(/["'`\n]/)) {
    const w = part.replace(/^\$\{[^}]*\}\//, ""), alias = /^(?:#|[@~]\/)(.+)/.exec(w)?.[1];
    if (!w || w.length > 300 || isAbsolute(w)) continue;
    add([...ENDS.map((e) => resolve(here, w + e)), ...[".js", ".jsx"].map((e) => resolve(here, w.replace(/\.([mc]?)js(x?)$/, ".$1ts$2"))), resolve(root, w)]);
    if (alias) add(["", "src"].flatMap((d) => ENDS.map((e) => resolve(root, d, alias + e))));
    // join(here, "fixtures", "orders.json")
    if (/^[^\\/\s]+\.\w+$/.test(w)) for (const d of ["fixtures", "__fixtures__", "testdata", "data"]) add([here, dirname(here)].map((at) => resolve(at, d, w)));
  }
  if (file.endsWith(".py")) {
    for (const d of new Set([...ups, ...upwards(root)])) add([join(d, "conftest.py")]);
    for (const d of ups) if (read(join(d, "__init__.py")).trim()) add([join(d, "__init__.py")]);
    const module = (from, name) => { const at = name.split(".").filter(Boolean); add(at.flatMap((_, i) => { const f = join(from, ...at.slice(0, at.length - i)); return [`${f}.py`, join(f, "__init__.py")]; })); };
    for (const [, dots, name, several, all] of text.replace(/#.*/g, "").matchAll(/^[ \t]*(?:from[ \t]+(\.*)([\w.]*)[ \t]+)?import[ \t]*(?:\(([^)]*)\)|[ \t]([^\n]+))/gm)) {
      const names = (several ?? all).split(/[\s,()]+/).filter((n) => /^[\w.]+$/.test(n)), bases = dots ? [resolve(here, "../".repeat(dots.length - 1))] : ups;
      for (const b of bases) for (const n of name === undefined ? names : [name, ...names.map((n) => `${name}.${n}`)]) module(b, n);
    }
    for (const [, several] of text.matchAll(/^pytest_plugins\s*=\s*([[(][^\])]*|.*)/gm)) for (const [, n] of several.matchAll(/["']([\w.]+)["']/g)) for (const b of ups) module(b, n);
  } else for (const f of [`${file}.snapshot`, join(here, "__snapshots__", `${basename(file)}.snap`), ...under(`${file}-snapshots`)]) add([f]);
  return [...found];
}

// Project files that a check names directly or through the script it runs, and helpers that a protected test loads, when nobody listed them in `protect`.
// They may be the code under test, so they are shown to the person rather than locked.
export function unprotected(root, spec, watched) {
  const listed = new Set((spec.protect ?? []).map((p) => resolve(root, p))), names = new Set();
  const look = (base, list) => {
    for (const w of list) {
      const full = resolve(base, w), rel = posix(relative(root, full));
      // A file elsewhere in the repository counts, a program of this machine does not.
      if (!w || (rel.startsWith("..") && isAbsolute(w)) || listed.has(full) || rel === "package.json" || rel === "quality.json") continue;
      if (isFile(full)) names.add(rel);
    }
  };
  // What a protected file loads from elsewhere is the code under test, unless the check uses the running app.
  const app = new Set(spec.criteria.map((c) => c.web ?? c.api).filter(Boolean).map((f) => resolve(root, f)));
  const next = [...listed], done = new Set();
  for (const f of next) if (!done.has(f)) {
    done.add(f);
    const more = loads(root, f).filter((to) => app.has(f) || helper(posix(relative(root, to))));
    look(root, more.map((to) => relative(root, to)));
    next.push(...more.filter((to) => helper(posix(relative(root, to)))));
  }
  for (const run of commands(spec)) {
    look(root, named(root, run).map((f) => relative(root, f)));
    look(root, args(run));
  }
  for (const [f, body] of reached(commands(spec).map((r) => r.join(" ")), Object.keys(watched).map((p) => join(root, p)))) look(dirname(f), words(body));
  return [...names].sort();
}
