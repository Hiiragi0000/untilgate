import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, locate, start } from "../plugin/src/execute.mjs";
import { history } from "../plugin/src/history.mjs";

const plugin = fileURLToPath(new URL("../plugin", import.meta.url));

// Where Claude Code keeps the data of a plugin loaded with --plugin-dir, so the app reads what the hooks wrote.
export const dataDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "plugins", "data", "untilgate-inline");

export function cases(s) {
  const found = new Map();
  for (const e of history(s.path("history.jsonl"))) {
    if (e.event === "started") found.set(e.case, { id: e.case, goal: e.goal, claude: e.claude, started: e.at });
    const c = found.get(e.case);
    if (!c) continue;
    c.active = e.at;
    if (e.session) c.session = e.session;
  }
  return [...found.values()];
}

// The newest copy the macOS desktop app keeps for itself. The place is not documented, so not finding it must stay harmless.
function inDesktopApp() {
  const sub = (d) => { try { return readdirSync(d).map((n) => join(d, n)); } catch { return []; } };
  return sub(join(homedir(), "Library", "Application Support", "Claude", "claude-code")).flatMap(sub).map((d) => join(d, "claude.app", "Contents", "MacOS", "claude"))
    .filter(existsSync).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

// A terminal may not have Claude Code on its PATH even when it is installed.
export async function findClaude(root) {
  const named = process.env.UNTILGATE_CLAUDE, home = join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  const file = named || (locate("claude", root) ? "claude" : existsSync(home) ? home : inDesktopApp());
  const v = file ? await execute([file, "--version"], root, 30000) : { launch: false };
  if (v.launch && v.code === 0) return { file, version: v.out.trim().split(/\s/)[0] };
  throw Error(named ? `UNTILGATE_CLAUDE is set to ${named}, but Claude Code could not be started from there${v.out ? `: ${v.out.trim()}` : ""}`
    : `Claude Code ${file ? `(${file}) could not be started: ${v.out.trim()}` : "was not found"}. Install it and run \`claude\` once to sign in: https://code.claude.com/docs/en/setup\nTo use a copy you already have, set UNTILGATE_CLAUDE to its full path.`);
}

// Claude Code runs in this terminal as it would without the app. The plugin and one variable are all that is added.
export function open(root, claude, id, args) {
  const ignore = () => {}; // Ctrl+C belongs to Claude Code
  process.on("SIGINT", ignore);
  return new Promise((done, fail) => {
    const child = start([claude, "--plugin-dir", plugin, ...args], { cwd: root, stdio: "inherit", env: { ...process.env, UNTILGATE_CASE: id } });
    child.on("error", fail);
    child.on("close", (code) => done(code ?? 1));
  }).finally(() => process.off("SIGINT", ignore));
}
