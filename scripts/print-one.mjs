// node print-one.mjs <project> <label=answers.json>...: how many lines each side lists, and what a plain scan finds
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const [project, ...sides] = process.argv.slice(2);
const lists = sides.map((side) => { const at = side.indexOf("="); return [side.slice(0, at), JSON.parse(readFileSync(side.slice(at + 1), "utf8"))]; });
lists[0][1].forEach((row, i) => {
  let grep = "-";
  if (!row.input.useRegex) try { grep = execFileSync("git", ["-C", project, "grep", "-I", "-F", "-i", "-c", "-e", row.input.query], { maxBuffer: 1 << 28 }).toString().trim().split("\n").reduce((n, line) => n + Number(line.slice(line.lastIndexOf(":") + 1)), 0); } catch { grep = 0; }
  console.log(`${(row.input.query + (row.input.useRegex ? " (regex)" : "")).padEnd(28)} ${lists.map(([name, list]) => `${name} ${String(list[i].lines.length).padStart(5)}${list[i].cut ? "+" : " "} ${list[i].ms.toFixed(0).padStart(4)} ms`).join("   ")}   git grep ${grep}`);
});
