import { appendFileSync, existsSync, readFileSync } from "node:fs";

// One line per event, only ever added to. Holds verdicts and never the output of a check, which can contain secrets.
export function record(file, event) {
  // The verdict has already been given by now; failing to file it must not change it.
  try { appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n"); } catch (e) { console.error(`history not saved: ${e.message}`); }
}

export function history(file) {
  if (!existsSync(file)) return [];
  // A line cut short by a crash is skipped, not allowed to hide the others.
  return readFileSync(file, "utf8").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}
