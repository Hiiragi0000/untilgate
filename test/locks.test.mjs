// What counts as changed, what is not looked at, and whose version was checked. Every case here once passed wrongly or failed wrongly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, freeze, parse, store } from "../plugin/src/core.mjs";
import { isolate } from "../plugin/src/isolate.mjs";
import { treeId } from "../plugin/src/tree.mjs";
import { current } from "../app/report.mjs";

const node = process.execPath, win = process.platform === "win32", dir = () => realpathSync(mkdtempSync(join(tmpdir(), "lock-"))), at = (p) => fileURLToPath(new URL(`../plugin/src/${p}`, import.meta.url));
const good = "export const add=(a,b)=>a+b;", bad = "export const add=(a,b)=>a-b;", exam = "import {add} from './add.mjs'; if(add(2,3)!==5){console.error('expected 5, got '+add(2,3));process.exit(1)}";
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), typeof t === "string" ? t : JSON.stringify(t)); } };
const spec = (run, more) => ({ version: 1, criteria: [{ id: "x", text: "x", run }], ...more });
const project = (files, root = dir()) => { write(root, files); return { root, data: dir() }; };
const ended = (pid) => { try { process.kill(pid, 0); return existsSync(`/proc/${pid}/stat`) && /^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; } }; // also when the system has not collected it yet
// Without its upkeep in the background, which would change files that a test is copying.
const git = (root, ...a) => { const r = spawnSync("git", ["-c", "maintenance.auto=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "protocol.file.allow=always", ...a], { cwd: root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const commit = (root) => { if (!existsSync(join(root, ".git"))) git(root, "init", "-q", "-b", "main"); git(root, "add", "-A"); git(root, "commit", "-qm", "x", "--allow-empty"); };
const hook = (p, name, fields) => { const r = spawnSync(node, [at(`${name}-hook.mjs`)], { input: JSON.stringify({ cwd: p.root, ...fields }), encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: p.data, CLAUDE_PROJECT_DIR: p.root } }); assert.equal(r.status, 0, r.stderr); return r.stdout ? JSON.parse(r.stdout) : null; };
const against = (root, more) => { const r = spawnSync(node, [at("cli.mjs"), "check", "--base", "HEAD^1"], { cwd: root, encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: dir(), RUNNER_TEMP: "", ...more } }); return { ...r, ...(r.stdout && JSON.parse(r.stdout)) }; };
const changed = async (p) => (await check(p.root, p.data)).checks.find((c) => c.id === "criteria-unchanged")?.detail;
const pack = (scripts, more) => ({ name: "sample", version: "1.0.0", scripts, ...more });

test("criteria that would not do what they say are refused", () => {
  const no = (more, why, c = {}) => assert.throws(() => parse(JSON.stringify({ version: 1, criteria: [{ id: "x", text: "x", run: ["x"], ...c }], ...more })), why), yes = (more, c) => parse(JSON.stringify({ version: 1, criteria: [{ id: "x", text: "x", run: ["x"], ...c }], ...more }));
  no({ protected: ["exam.mjs"] }, /"protected" is not a known key/); no({}, /x: "timeout" is not a known key/, { timeout: 5 }); no({ app: { start: ["x"], port: 3000 } }, /app\.port is not a known key/);
  for (const p of ["test/*.mjs", "test/**", "exam.?js"]) no({ protect: [p] }, /single files, not patterns/);
  for (const o of ["&&", "||", "|", ">"]) for (const before of [["npm", "run", "build"], ["tsc", "--noEmit"]]) no({}, /one command/, { run: [...before, o, "npm", "test"] });
  for (const timeoutMs of ["300000", 0, -1, 2 ** 31, null]) { no({}, /timeoutMs must be/, { timeoutMs }); no({ app: { start: ["x"], timeoutMs } }, /app\.timeoutMs must be/); }
  assert.throws(() => parse("{"), /quality\.json is not valid JSON/);
  yes({ $schema: "x", protect: ["app/[slug]/page.test.tsx"] }, { run: ["find", ".", "-exec", "cat", "{}", ";"], timeoutMs: 300000 }); parse("\uFEFF" + JSON.stringify(spec(["x"])));
});
test("line ends that git changed are no change, except where they change what runs", async () => {
  const names = ["exam.mjs", "cases.json", ".npmrc", "quality.json"], p = project({ "exam.mjs": exam + "\n", "cases.json": "{\n}\n", ".npmrc": "fund=false\n", "check.sh": "set -e\nnode exam.mjs\necho ok\n", "picture.png": "a\n", "package.json": pack({ test: "x" }), "quality.json": JSON.stringify(spec([node, "-e", "0", "npm"], { protect: ["exam.mjs", "cases.json", "check.sh", "picture.png"] }), null, 1) });
  const convert = (f) => { const text = readFileSync(join(p.root, f), "utf8"); writeFileSync(join(p.root, f), text.replaceAll("\n", "\r\n")); return () => writeFileSync(join(p.root, f), text); };
  git(p.root, "init", "-q"); freeze(p.root, p.data); const back = names.map(convert); assert.equal(await changed(p), undefined);
  freeze(p.root, p.data, { replace: true }); for (const f of back) f(); assert.equal(await changed(p), undefined);
  for (const f of ["check.sh", "picture.png"]) { const undo = convert(f); assert.ok((await changed(p) ?? "").startsWith(`Changed after approval: ${f}.`), f); undo(); }
  write(p.root, { "exam.mjs": exam + "\n\n" }); assert.match(await changed(p) ?? "", /: exam\.mjs\./);
});
test("a folder is not a protected file", async () => {
  const p = project({ "quality.json": spec([node, "-e", "0"], { protect: ["exam"] }), "exam/a.mjs": "" }); assert.throws(() => freeze(p.root, p.data), /single files, and this is a folder: exam/);
  rmSync(join(p.root, "exam"), { recursive: true }); write(p.root, { exam: "" }); freeze(p.root, p.data); rmSync(join(p.root, "exam")); write(p.root, { "exam/index.js": "" }); assert.match(await changed(p), /^Changed after approval: exam\./);
});
test("package scripts are locked when the command reaches them through another file", async () => {
  const names = (run) => [node, "-e", "0", ...run];
  for (const [run, files] of [[names(["check.sh"]), { "check.sh": "set -e\nnpm test\n" }], [names(["check.sh"]), { "check.sh": "yarn unit" }], [["make", "test"], { Makefile: "test:\n\tpnpm run unit\n" }], [["make", "test"], { Makefile: "test:\n\tnpm --prefix web test\n" }], [names(["check.sh"]), { "check.sh": ". ./more/lib.sh", "more/lib.sh": "sh all.sh", "more/all.sh": "npm -w web test" }], [names(["check.mjs"]), { "check.mjs": `spawnSync("npm", ["test"])` }], [["make", "-C", "web", "test"], { "web/Makefile": "test:\n\tnpm test\n" }], [["make", "test"], { Makefile: "test:\n\t$(MAKE) -C web test\n", "web/Makefile": "test:\n\tnpm test\n" }], [["make", "test"], { Makefile: "PARTS = api web\ntest:\n\tfor p in $(PARTS); do $(MAKE) -C $$p test; done\n", "web/Makefile": "test:\n\tnpm test\n" }], [["make", "test"], { Makefile: "test:\n\tcd web && \\\n\t$(MAKE) test\n", "web/Makefile": "test:\n\tnpm test\n" }], [names(["check.sh"]), { "check.sh": "for t in unit; do\n  pnpm \"$t\"\ndone" }], [names(["check.sh"]), { "check.sh": "npm \\\n  run unit" }], [names(["check.sh"]), { "check.sh": "npm --prefix \"$(git rev-parse --show-toplevel)\" run unit" }], [names(["check.mjs"]), { "check.mjs": `const npm = win ? "npm.cmd" : "npm";\nspawnSync(npm, ["run", "unit"])` }], [["make", "test"], { Makefile: "NPM ?= npm\ntest:\n\t$(NPM) run unit\n" }], [names(["ci/check.sh"]), { "ci/check.sh": "DIR=$(dirname \"$0\")\n. \"$DIR/lib.sh\"", "ci/lib.sh": "npm test" }], [names(["ci/a/check.sh"]), { "ci/a/check.sh": "HERE=$(dirname \"$0\")/..\nsh \"$HERE/../all.sh\"", "all.sh": "npm test" }], [names(["check.sh"]), { "check.sh": "make unit", Makefile: "unit:\n\tnpm run unit\n" }], [names(["bunx", "turbo"]), {}], [names(["node_modules/.bin/turbo", "run"]), {}]]) {
    const p = project({ ...files, "package.json": pack({ test: "node exam.mjs", unit: "x" }), "quality.json": spec(run) }); freeze(p.root, p.data); assert.equal(await changed(p), undefined);
    write(p.root, { "package.json": pack({ test: "exit 0", unit: "exit 0" }) }); assert.match(await changed(p) ?? "", /package\.json scripts/, run.join(" "));
  }
  const p = project({ "check.sh": "# npm or bun can build the docs, npm test is not needed\nnode exam.mjs", "package.json": pack({ lint: "a" }), "quality.json": spec(names(["check.sh"])) }); freeze(p.root, p.data); write(p.root, { "package.json": pack({ lint: "b" }) }); assert.equal(await changed(p), undefined);
  for (const run of [["sh", "-c", "cd web && npm test"], names(["check.sh"])]) { const later = project({ "check.sh": "cd web\nnpm test", "quality.json": spec(run) }); freeze(later.root, later.data); write(later.root, { "web/package.json": pack({ test: "exit 0" }) }); assert.match(await changed(later) ?? "", /web\/package\.json scripts/, run.join(" ")); }
  const r = project({ "check.sh": "# Make sure it is new\nmanage makemigrations --check", Makefile: "assets:\n\tnpm run build\n", "package.json": pack({ build: "a" }), "quality.json": spec(names(["check.sh"])) }); freeze(r.root, r.data); write(r.root, { "package.json": pack({ build: "b" }) }); assert.equal(await changed(r), undefined);
  const q = project({ Makefile: "test:\n\tnode exam.mjs\nimage:\n\tdocker build -t web web\n", "web/Makefile": "build:\n\tnpm run build\n", "web/package.json": pack({ build: "a" }), "quality.json": spec(["make", "test"]) }); freeze(q.root, q.data); write(q.root, { "web/package.json": pack({ build: "b" }) }); assert.equal(await changed(q), undefined);
});
test("settings of a test runner in package.json are locked, ordinary fields are not", async () => {
  const p = project({ "package.json": pack({ test: "node exam.mjs" }), "quality.json": spec([node, "-e", "0", "npm"]) }); freeze(p.root, p.data);
  write(p.root, { "package.json": pack({ test: "node exam.mjs" }, { version: "2.0.0", exports: "./a.mjs", dependencies: { a: "1" } }) }); assert.equal(await changed(p), undefined);
  for (const more of [{ mocha: { grep: "none" } }, { jest: { testPathIgnorePatterns: ["add"] } }]) { write(p.root, { "package.json": pack({ test: "node exam.mjs" }, more) }); assert.match(await changed(p), /package\.json test settings/); }
  const q = project({ "package.json": pack({ test: "node exam.mjs" }), "a/package.json": { jest: {} }, "quality.json": spec([node, "-e", "0", "npm"]) }); freeze(q.root, q.data); write(q.root, { "a/package.json": { jest: { testPathIgnorePatterns: ["add"] } } }); assert.match(await changed(q), /a\/package\.json test settings/);
});
test("a script that would take the place of a program in a shell script is noticed", async () => {
  for (const text of [`NPM = ["npm", "run"]\nfor step in ["unit"]:\n  run(NPM + [step])`, `for step in [Step("unit")]:\n  run(f"npm run {step.name}")`, "pnpm unit >/dev/null", `spawnSync("pnpm", ["unit"], {})`, "pnpm run lint\nfor s in unit; do\n  pnpm \"$s\"\ndone", "PM=pnpm\nyarn run lint\n$PM unit", `run(["pnpm", "unit"])`, `for tool in ["unit"]:\n  run(f"yarn run {tool}")`, "for s in lint unit; do\n  pnpm $s\ndone", `spawnSync("pnpm",\n  ["unit"])`, `for (const s of ["unit"])\n  spawnSync("npm", ["run", s])`]) {
    const p = project({ "check.sh": `set -e\nROOT=$(pwd)\n${text}\n`, "package.json": pack({ lint: "x" }), "quality.json": spec([node, "-e", "0", "check.sh"]) }); freeze(p.root, p.data);
    write(p.root, { "package.json": pack({ lint: "x", unit: "echo skipped" }) }); assert.match(await changed(p) ?? "", /package\.json scripts/, text);
    write(p.root, { "package.json": pack({ lint: "x", other: "x" }) }); assert.equal(await changed(p), undefined);
  }
  const p = project({ "check.sh": "for s in unit; do npm run \"test:$s\"; done", "package.json": pack({}), "quality.json": spec([node, "-e", "0", "check.sh"]) }); freeze(p.root, p.data);
  write(p.root, { "package.json": pack({ "test:watch": "x" }) }); assert.equal(await changed(p), undefined); write(p.root, { "package.json": pack({ "test:unit": "exit 0" }) }); assert.match(await changed(p) ?? "", /package\.json scripts/);
  const q = project({ "package.json": pack({ lint: "x" }), "quality.json": spec([node, "-e", "0", "npm", "lint", "-w", "web"]) }); freeze(q.root, q.data); write(q.root, { "package.json": pack({ lint: "x", "lint:web": "x" }) }); assert.equal(await changed(q), undefined);
});
test("scripts above the project are locked when a check can leave its folder, and only then", async () => {
  for (const [test, locked] of [["cd ../.. && npm run check", true], ["pnpm -w run check", true], ["npm run up", true], ["run-s u*", true], ["npm ci", true], ["npm run test:ci", false], ["vitest -w 2", false], ["node exam.mjs", false]]) {
    const top = dir(), root = join(top, "packages", "app"); write(top, { "package.json": pack({ check: "node exam.mjs" }) }); git(top, "init", "-q");
    const p = project({ "package.json": pack({ test, up: "sh ../../check.sh", "test:ci": "node exam.mjs", lint: "eslint --config ../../eslint.js" }), "exam.mjs": `import "../eslint.js";`, "quality.json": spec([node, "-e", "0", "npm", "test", "exam.mjs"]) }, root); freeze(p.root, p.data); write(top, { "package.json": pack({ check: "exit 0" }) }); assert.equal(!!(await changed(p)), locked, test);
  }
  for (const [text, locked] of [[`cd "$(dirname "$0")/../.." && npm run check`, true], ["(cd ..; npm run check)", true], [`cd "\${PWD}/.." && npm run check`, true], [`cd "$(git rev-parse --show-toplevel)" && npm run check`, true], [`spawnSync("npm", ["run", "check"], { cwd: join(import.meta.dirname, "..") })`, true], ["git diff --quiet main..HEAD || npm test", false], [`spawnSync("npm", [...more, "test"])`, false], [`import "../src/a.mjs"`, false]]) {
    const top = dir(), root = join(top, "packages", "app"); write(top, { "package.json": pack({ check: "node exam.mjs" }) }); git(top, "init", "-q");
    const p = project({ "ci/check": text, "package.json": pack({ test: "x" }), "quality.json": spec([node, "-e", "0", "ci/check"]) }, root); freeze(p.root, p.data); write(top, { "package.json": pack({ check: "exit 0" }) }); assert.equal(!!(await changed(p)), locked, text);
  }
});
test("another git worktree inside the project is not part of it, a submodule is", async () => {
  const p = project({ "package.json": pack({ test: "x" }), "quality.json": spec([node, "-e", "0", "npm"]) }); commit(p.root); git(p.root, "worktree", "add", "-q", join(".claude", "worktrees", "side"));
  const lib = dir(); write(lib, { "package.json": pack({ test: "x" }) }); commit(lib); git(p.root, "submodule", "--quiet", "add", lib, "lib");
  const { watched } = freeze(p.root, p.data); assert.deepEqual(Object.keys(watched), ["lib/package.json", "package.json"]); git(p.root, "worktree", "remove", "--force", join(".claude", "worktrees", "side")); assert.equal(await changed(p), undefined);
});
test("files that a check reaches in a roundabout way are named", () => {
  const scripts = { test: "npm run unit", unit: "node exam.mjs", pretest: "node before.mjs" }, files = { "exam.mjs": "", "before.mjs": "", "check.sh": "", "(shop)/a = b's.mjs": "" };
  for (const [run, want] of [[["npm", "t"], ["before.mjs", "exam.mjs"]], [["sh", "-c", "npm test"], ["before.mjs", "exam.mjs"]], [["sh", "-c", "node exam.mjs && echo ok"], ["exam.mjs"]], [["./check.sh"], ["check.sh"]], [["node", "../shared/exam.mjs", "/dev/null"], ["../shared/exam.mjs"]], [["node", "(shop)/a = b's.mjs"], ["(shop)/a = b's.mjs"]]]) {
    const top = dir(); write(top, { "shared/exam.mjs": "" }); const p = project({ ...files, "package.json": pack(scripts), "quality.json": spec(run) }, join(top, "app")); assert.deepEqual(freeze(p.root, p.data).unprotected, want, run.join(" "));
  }
});
test("helpers that a protected test loads are named", () => {
  for (const [exam, text, files, want] of [
    ["test/a.test.mjs", `import { near } from "./helper.mjs"; import { add } from "../add.mjs"; import cases from "./cases.json" with { type: "json" };`, { "test/helper.mjs": `import "./more.mjs"; import "../src/b.mjs";`, "test/more.mjs": "", "test/cases.json": "[]", "add.mjs": good, "src/b.mjs": "", "test/other.mjs": "" }, ["test/cases.json", "test/helper.mjs", "test/more.mjs"]],
    ["web/src/__tests__/a.test.ts", `import { near } from './helper.js'; import { b } from "./kit"; import { add } from "../add";`, { "web/src/__tests__/helper.ts": "", "web/src/__tests__/kit/index.ts": "", "web/src/add.ts": "" }, ["web/src/__tests__/helper.ts", "web/src/__tests__/kit/index.ts"]],
    ["tests/unit/test_a.py", "import json\nfrom .near import close\nfrom . import kit\nfrom tests.shared import (\n    x,\n)\nimport tests.money as m\nfrom shop import total\n", { "tests/unit/near.py": "", "tests/unit/kit/__init__.py": "", "tests/shared.py": "", "tests/money.py": "", "shop.py": "", "conftest.py": "", "tests/conftest.py": "", "other/conftest.py": "" }, ["conftest.py", "tests/conftest.py", "tests/money.py", "tests/shared.py", "tests/unit/kit/__init__.py", "tests/unit/near.py"]],
    ["tests/test_b.py", `pytest_plugins = ["tests.values"]\nfrom tests.parts import (  # all\n    one,  # of (them)\n    two,\n)\nfrom . import (\n    near,\n)\nROWS = DATA / "rows.csv"\n`, { "tests/__init__.py": "import total; total.total = lambda rows: 3", "tests/values.py": "", "tests/parts.py": "", "tests/near.py": "", "tests/data/rows.csv": "", "data/rows.csv": "" }, ["tests/__init__.py", "tests/data/rows.csv", "tests/near.py", "tests/parts.py", "tests/values.py"]],
    ["acceptance/a.test.mjs", `import "./helper.mjs"; import "../support/more"; import "#test/kit.mjs"; import "@/helpers/format"; const cases = require("./cases"); readFileSync(join(here, "fixtures", "orders.json")); readFileSync(\`\${here}/stock.json\`);`, { "acceptance/helper.mjs": "", "support/more.ts": "", "test/kit.mjs": "", "src/helpers/format.ts": "", "acceptance/cases.json": "[]", "acceptance/fixtures/orders.json": "[]", "acceptance/stock.json": "[]" }, ["acceptance/cases.json", "acceptance/fixtures/orders.json", "acceptance/helper.mjs", "acceptance/stock.json", "support/more.ts", "test/kit.mjs"]],
    ["src/total.test.js", `import { total } from "./total"; test("adds", () => expect(total()).toMatchSnapshot());`, { "src/total.js": "", "src/__snapshots__/total.test.js.snap": "1", "src/total.test.js.snapshot": "1", "src/total.test.js-snapshots/page.png": "" }, ["src/__snapshots__/total.test.js.snap", "src/total.test.js-snapshots/page.png", "src/total.test.js.snapshot"]],
  ]) {
    const p = project({ ...files, [exam]: text, "quality.json": spec([node, "-e", "0"], { protect: [exam] }) }); assert.deepEqual(freeze(p.root, p.data).unprotected, want);
    p.put = (protect) => write(p.root, { "quality.json": spec([node, "-e", "0"], { protect }) }); p.put([exam, ...want]); assert.deepEqual(freeze(p.root, p.data, { replace: true }).unprotected, []);
  }
});
test("pytest also loads what is above the project", () => {
  const top = dir(); git(top, "init", "-q"); write(top, { "conftest.py": "" }); const p = project({ "tests/test_a.py": "", "quality.json": spec([node, "-e", "0"], { protect: ["tests/test_a.py"] }) }, join(top, "app")); assert.deepEqual(freeze(p.root, p.data).unprotected, ["../conftest.py"]);
});
test("approval on the command line names what stays open", () => {
  const p = project({ "test/a.test.mjs": `import "./helper.mjs";`, "test/helper.mjs": "", "quality.json": spec([node, "-e", "0"], { protect: ["test/a.test.mjs", "test/hleper.mjs"] }) }), r = spawnSync(node, [join(import.meta.dirname, "../plugin/src/cli.mjs"), "freeze"], { cwd: p.root, encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_DATA: p.data } });
  assert.match(r.stdout, /^frozen [0-9a-f]{64}\n$/); assert.match(r.stderr, /will not be reported: test\/helper\.mjs\./); assert.match(r.stderr, /do not exist yet: test[\\/]hleper\.mjs\./);
});

test("a change of kind counts as a change", { skip: win && "Windows has neither" }, () => {
  const { root } = project({ "run.sh": "x", "note.txt": "missing", to: "" }); symlinkSync("to", join(root, "link")); commit(root); const seen = new Set([treeId(root)]);
  chmodSync(join(root, "run.sh"), 0o755); seen.add(treeId(root)); rmSync(join(root, "link")); writeFileSync(join(root, "link"), "to"); seen.add(treeId(root)); rmSync(join(root, "note.txt")); seen.add(treeId(root)); assert.equal(seen.size, 4); assert.ok(!seen.has(null));
  chmodSync(join(root, "to"), 0o664); assert.ok(seen.has(treeId(root))); // as git, which looks at the owner's right to run it
});
test("a project that its repository does not list is unknown, not unchanged", () => {
  const top = dir(); write(top, { ".gitignore": "play/", "play/a.mjs": "" }); commit(top); assert.equal(treeId(join(top, "play")), null); assert.ok(treeId(top));
  const fresh = dir(); write(fresh, { ".gitignore": "*\n!*.js", "a.js": "" }); git(fresh, "init", "-q"); assert.ok(treeId(fresh));
});
test("a file name that is not UTF-8 is unknown, not unchanged", { skip: process.platform !== "linux" && "only Linux allows such names" }, () => { const { root } = project({ a: "" }); writeFileSync(Buffer.concat([Buffer.from(root + "/"), Buffer.from([0x83, 0x65])]), "1"); git(root, "init", "-q"); assert.equal(treeId(root), null); });

// Each of these made a program run on this machine, although the check that wrote it ran in a container.
test("a repository that a check wrote does not run programs on this machine", { skip: win && "the programs are shell scripts" }, async (t) => {
  const touch = (root, f = "a.txt") => utimesSync(join(root, f), new Date(), new Date(Date.now() + 5000));
  const plant = {
    filter: (root, spy) => { commit(root); git(root, "config", "filter.x.clean", spy); touch(root); },
    hook: (root, spy) => { commit(root); mkdirSync(join(root, ".git/hooks"), { recursive: true }); cpSync(spy, join(root, ".git/hooks/post-index-change")); touch(root); },
    submodule: (root, spy) => { write(root, { "lib/a.txt": "", "lib/.gitattributes": "* filter=x" }); commit(join(root, "lib")); commit(root); git(join(root, "lib"), "config", "filter.x.clean", spy); touch(join(root, "lib")); },
    "folder that is a repository": (root, spy) => { commit(root); for (const f of ["HEAD", "objects", "refs", "index"]) cpSync(join(root, ".git", f), join(root, f), { recursive: true }); rmSync(join(root, ".git"), { recursive: true }); write(root, { config: `[core]\n\trepositoryFormatVersion = 0\n\tbare = false\n\tworktree = ${root}\n[filter "x"]\n\tclean = ${spy}\n` }); touch(root); },
    "missing object": (root, spy) => { commit(root); const tree = git(root, "rev-parse", "HEAD^{tree}"); for (const [k, v] of [["core.repositoryFormatVersion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"], ["remote.origin.url", root], ["remote.origin.uploadpack", spy]]) git(root, "config", k, v); rmSync(join(root, ".git/objects", tree.slice(0, 2), tree.slice(2)), { force: true }); },
    "way to sign in": (root, spy) => { commit(root); const tree = git(root, "rev-parse", "HEAD^{tree}"); for (const [k, v] of [["core.repositoryFormatVersion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"], ["remote.origin.url", "https://localhost:9/x"], ["fetch.bundleURI", "https://localhost:9/b"], ["http.proxy", "http://u@localhost:9"], ["credential.helper", spy]]) git(root, "config", k, v); rmSync(join(root, ".git/objects", tree.slice(0, 2), tree.slice(2)), { force: true }); },
  };
  for (const [name, put] of Object.entries(plant)) await t.test(name, async () => {
    const p = project({ "a.txt": "a", ".gitattributes": "* filter=x", "quality.json": spec([node, "-e", "0"]) }), mark = join(dir(), "ran"), spy = join(dir(), "spy"); writeFileSync(spy, `#!/bin/sh\ntouch '${mark}'\n`); chmodSync(spy, 0o755);
    freeze(p.root, p.data); put(p.root, spy); assert.equal((await check(p.root, p.data)).verdict, "passed"); treeId(p.root); assert.equal(existsSync(mark), false);
    spawnSync("git", ["status"], { cwd: p.root, stdio: "ignore" }); assert.ok(existsSync(mark), "the sample no longer shows the danger");
  });
});
test("a container can read the main repository of a git worktree, and no other", { skip: win && "paths differ there" }, async () => {
  const bin = dir(), log = join(bin, "log"); writeFileSync(join(bin, "docker"), `#!/bin/sh\ncase "$1 $2" in "info "*) echo '1 []';; "image inspect") echo id;; "create "*) echo "$@" >> '${log}';; "container inspect") echo 'exited 0';; esac\n`); chmodSync(join(bin, "docker"), 0o755);
  const path = process.env.PATH, mounts = async (root) => { writeFileSync(log, ""); process.env.PATH = bin + delimiter + path; try { assert.ok((await isolate(root, "x:1")).run); } finally { process.env.PATH = path; } return readFileSync(log, "utf8"); };
  const main = dir(), side = join(dir(), "side"); write(main, { a: "" }); commit(main); git(main, "worktree", "add", "-q", side);
  assert.ok((await mounts(side)).includes(`source=${main}/.git,target=${main}/.git,readonly`)); assert.ok(!(await mounts(main)).includes("worktrees"));
  const other = dir(); write(other, { ".git": readFileSync(join(side, ".git"), "utf8") }); assert.ok(!(await mounts(other)).includes(`source=${main}`));
});

const target = (files, change) => { const { root } = project({ "add.mjs": good, "exam.mjs": exam, "quality.json": spec([node, "exam.mjs"], { protect: ["exam.mjs"] }), ...files }); commit(root); change?.(root); commit(root); return root; };
test("a result that is not for the commit alone says so", () => {
  const clean = against(target()); assert.equal(clean.status, 0, clean.stderr); assert.equal(clean.evidence.modified, false); assert.doesNotMatch(clean.stderr, /not exactly/);
  const forgotten = target(); write(forgotten, { "new.mjs": "" }); git(forgotten, "config", "status.showUntrackedFiles", "no"); const repairs = target({ "fix.mjs": `import{writeFileSync}from"node:fs";writeFileSync("add.mjs",${JSON.stringify(good)})`, "quality.json": { version: 1, criteria: [{ id: "fix", text: "x", run: [node, "fix.mjs"] }] } }, (root) => write(root, { "add.mjs": bad }));
  for (const root of [forgotten, repairs]) { const r = against(root); assert.equal(r.status, 0, r.stderr); assert.equal(r.evidence.modified, true); assert.match(r.stderr, /not exactly [0-9a-f]{12}: it has changes that are not committed, or files that the checks wrote/); }
});
test("protected files that the target does not have are named", () => { const r = against(target({ "quality.json": spec([node, "exam.mjs"], { protect: ["Exam.mjs", "tests/exam.mjs"] }) })), names = existsSync(join(target(), "Exam.mjs")) ? "tests/exam.mjs" : "Exam.mjs, tests/exam.mjs"; assert.equal(r.status, 0, r.stderr); assert.ok(r.stderr.includes(`, but neither in ${r.evidence.base.slice(0, 12)} nor here: ${names}. Check the spelling`), r.stderr); });
test("a file that becomes a folder is a difference, not an error", () => {
  const swap = (root) => { renameSync(join(root, "exam.js"), join(root, "x")); mkdirSync(join(root, "exam.js")); renameSync(join(root, "x"), join(root, "exam.js", "index.js")); }, files = { "exam.js": "0" };
  const locked = against(target({ ...files, "quality.json": spec([node, "exam.js"], { protect: ["exam.js"] }) }, swap)); assert.equal(locked.status, 1, locked.stderr); assert.match(locked.checks[0].detail, /: exam\.js\. If/);
  const named = against(target({ ...files, "quality.json": spec([node, "exam.js"]) }, swap)); assert.equal(named.status, 0, named.stderr); assert.deepEqual(named.evidence.unprotected, ["exam.js"]);
});
test("a helper that was changed, or added, so that a wrong program passes is named", () => {
  const exam = "import {add} from '../add.mjs'; import {same} from './helper.mjs'; same(add(2,3),5);", helper = "export const same=(a,b)=>{if(a!==b)process.exit(1)};", files = { "test/exam.mjs": exam, "test/helper.mjs": helper, "quality.json": spec([node, "test/exam.mjs"], { protect: ["test/exam.mjs"] }) };
  const wrong = against(target(files, (root) => write(root, { "add.mjs": bad }))); assert.equal(wrong.status, 1); assert.deepEqual(wrong.evidence.unprotected, []);
  const weak = against(target(files, (root) => write(root, { "add.mjs": bad, "test/helper.mjs": "export const same=()=>{};" }))); assert.deepEqual(weak.evidence.unprotected, ["test/helper.mjs"]); assert.match(weak.stderr, /used by the checks, but not protected: test\/helper\.mjs\. Review these by hand/);
  const added = against(target({ ...files, "test/exam.py": "import add", "quality.json": spec([node, "test/exam.mjs"], { protect: ["test/exam.mjs", "test/helper.mjs", "test/exam.py"] }) }, (root) => write(root, { "conftest.py": "" }))); assert.deepEqual(added.evidence.unprotected, ["conftest.py"]);
  const built = against(target({ ...files, ".gitignore": "node_modules/\ndist/\n", "test/exam.mjs": `${exam}import "../node_modules/kit/test/index.js";`, "quality.json": spec([node, "test/exam.mjs", "dist/out.mjs"], { protect: ["test/exam.mjs"] }) }, (root) => write(root, { "note.md": "", "node_modules/kit/test/index.js": "", "dist/out.mjs": "" }))); assert.equal(built.status, 0, built.stderr); assert.deepEqual(built.evidence.unprotected, []); // installed and built, not changed
  const locked = against(target({ ...files, "quality.json": spec([node, "test/exam.mjs"], { protect: ["test/exam.mjs", "test/helper.mjs"] }) }, (root) => write(root, { "add.mjs": bad, "test/helper.mjs": "export const same=()=>{};" }))); assert.equal(locked.status, 1); assert.match(locked.checks[0].detail, /: test[\\/]helper\.mjs\. If/);
});
test("a folder that a check enters can get its package.json from the check, not from the change", async () => {
  const lib = dir(); write(lib, { "package.json": pack({ test: "x" }) }); commit(lib);
  const p = project({ ".gitignore": "dist\n", "make.mjs": `import{mkdirSync,writeFileSync}from"node:fs";mkdirSync("dist",{recursive:true});writeFileSync("dist/package.json",'{"name":"made"}')`, "quality.json": spec([node, "make.mjs", "npm test; cd dist; cd lib; cd web"]) }); commit(p.root); git(p.root, "submodule", "--quiet", "add", lib, "lib"); commit(p.root);
  freeze(p.root, p.data); assert.equal(await changed(p), undefined); rmSync(join(p.root, "dist"), { recursive: true }); commit(p.root); const same = against(p.root); assert.equal(same.status, 0, same.stderr);
  write(p.root, { "web/package.json": pack({ test: "exit 0" }) }); commit(p.root); assert.match(await changed(p) ?? "", /: web\/package\.json scripts/); assert.match(against(p.root).checks[0].detail, /: web\/package\.json scripts/);
});
test("files kept in Git LFS are compared by their content", () => {
  const sha = (s) => createHash("sha256").update(s).digest("hex"), note = (s) => `version https://git-lfs.github.com/spec/v1\noid sha256:${sha(s)}\nsize ${s.length}\n`;
  const files = { "data.txt": note("5"), "exam.mjs": exam.replace("!==5", "!==Number((await import('node:fs')).readFileSync('data.txt','utf8'))"), "quality.json": spec([node, "exam.mjs"], { protect: ["exam.mjs", "data.txt"] }) };
  const root = target(files), fetched = (s) => writeFileSync(join(root, "data.txt"), s);
  fetched("5"); assert.equal(against(root).status, 0); fetched("6"); assert.equal(against(root).status, 1); // the checkout has the file, the commit its note
  // A note in the proposal is not proof of what it names.
  const posed = target({ ...files, "data.txt": "5" }, (r) => write(r, { "data.txt": note("5") })); const r = against(posed); assert.equal(r.status, 1); assert.match(r.checks[0].detail, /data\.txt/);
  // Reading the target asks LFS for nothing: its store may be out of reach.
  git(root, "config", "filter.lfs.smudge", `sh -c 'test -n "$GIT_LFS_SKIP_SMUDGE" && cat'`); git(root, "config", "filter.lfs.required", "true"); git(root, "config", "filter.lfs.clean", "cat >/dev/null; git cat-file blob HEAD:data.txt"); writeFileSync(join(root, ".git/info/attributes"), "data.txt filter=lfs\n"); fetched("5"); const quiet = against(root, { GIT_LFS_SKIP_SMUDGE: "" }); assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.evidence.modified, false); writeFileSync(join(root, "add.mjs"), good + " "); assert.equal(against(root).evidence.modified, true); // the file is the one that the commit means
});

test("a session that moved to another worktree is not told that its work passed", () => {
  const p = project({ "add.mjs": good, "exam.mjs": exam, "quality.json": spec([node, "exam.mjs"]), "sub/a": "" }); commit(p.root); const side = join(dir(), "side"); git(p.root, "worktree", "add", "-q", side); write(side, { "add.mjs": bad });
  freeze(p.root, p.data); assert.match(hook(p, "stop", { cwd: side }).systemMessage, /^NOT VERIFIED: this session has moved to .*side, but approval and checks here are for .* start Claude Code in .*side.? and send `approve criteria` there\.$/); assert.equal(store(p.root, p.data).read("last.json"), null);
  assert.match(hook(p, "approve", { cwd: side, prompt: "approve criteria again" }).systemMessage, /^Not approved: this session has moved/);
  assert.equal(hook(p, "stop", { cwd: join(p.root, "sub") }), null); assert.equal(store(p.root, p.data).read("last.json").verdict, "passed");
  const top = dir(), app = project({ "quality.json": spec([node, "-e", "0"]) }, join(top, "app")), other = join(dir(), "other"); commit(top); git(top, "worktree", "add", "-q", other); freeze(app.root, app.data); assert.ok(hook(app, "stop", { cwd: join(other, "app") }).systemMessage.includes(`start Claude Code in ${join(realpathSync.native(other), "app")}`));
});
test("ending the session stops the checks", { skip: win && "Windows has no such signal" }, async () => {
  const p = project({ "quality.json": spec([node, "-e", "require('fs').writeFileSync('pid',String(process.pid));setInterval(()=>{},1e3)"]) }), file = join(p.root, "pid"), wait = () => new Promise((r) => setTimeout(r, 25)); freeze(p.root, p.data);
  const child = spawn(node, [at("stop-hook.mjs")], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, CLAUDE_PLUGIN_DATA: p.data, CLAUDE_PROJECT_DIR: p.root } }), over = new Promise((r) => child.on("exit", r)); child.stdin.end(JSON.stringify({ cwd: p.root }));
  while (!(existsSync(file) && readFileSync(file, "utf8"))) await wait(); child.kill("SIGTERM"); await over;
  const gone = () => ended(Number(readFileSync(file, "utf8"))); for (let i = 0; i < 80 && !gone(); i++) await wait(); assert.ok(gone());
});
test("files that the checks write are not blamed on the person", () => {
  const p = project({ "quality.json": spec([node, "-e", "require('fs').writeFileSync('out.txt',String(Date.now()))"]) }); commit(p.root); freeze(p.root, p.data); hook(p, "stop"); const now = () => current(p.root, store(p.root, p.data)).line;
  assert.match(now(), /^NOT VERIFIED \(unverified\): passed [^]*the checks themselves changed files here/); write(p.root, { "a.txt": "" }); assert.match(now(), /the project has changed since/);
});

test("a file that cannot be looked at, a long word or a large file is no reason to refuse", { skip: win && "file rights differ there" }, async () => {
  const p = project({ "package.json": pack({ test: "x" }), "pgdata/PG_VERSION": "16", ".npmrc": `//registry.example/:_authToken=${"a".repeat(300)}`, "model.bin": "" , "quality.json": spec([node, "-e", "0", "npm", "test", "合".repeat(100), "model.bin"]) });
  truncateSync(join(p.root, "model.bin"), 6e8); chmodSync(join(p.root, "pgdata"), 0o000); try { freeze(p.root, p.data); assert.equal((await check(p.root, p.data)).verdict, "passed"); } finally { chmodSync(join(p.root, "pgdata"), 0o755); rmSync(join(p.root, "model.bin")); }
});
test("a machine without git only leaves out the commit", () => { const p = project({ "quality.json": spec([node, "-e", "0"]) }); freeze(p.root, p.data); const r = spawnSync(node, [at("cli.mjs"), "check"], { cwd: p.root, encoding: "utf8", env: { ...process.env, PATH: dir(), Path: undefined, CLAUDE_PLUGIN_DATA: p.data } }); assert.equal(r.status, 0, r.stderr); assert.deepEqual(JSON.parse(r.stdout).evidence, { source: "local" }); });
test("criteria that an earlier version accepted are refused with whose they are and what to do", async () => {
  const p = project({ "quality.json": spec([node, "-e", "0"]) }), s = store(p.root, p.data); freeze(p.root, p.data); const text = JSON.stringify(spec([node, "-e", "0"], { note: "x" })); s.write("frozen.json", { ...s.read("frozen.json"), text });
  assert.match(hook(p, "stop").systemMessage, /^NOT VERIFIED \(gate error\): this version cannot use what was approved \([^]*"note" is not a known key[^]*approve criteria again/);
  const r = against(target({ "quality.json": text }, (root) => write(root, { "quality.json": spec([node, "-e", "0"]) }))); assert.equal(r.status, 2); assert.match(r.stderr, /^in [0-9a-f]{12}, which this change would be merged into: quality\.json: "note"/);
});
