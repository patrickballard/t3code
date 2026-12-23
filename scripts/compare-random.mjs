// node compare-random.mjs <main.json> <fix.json> <projects folder>: fails if a project without `.ignore` files gets another list, or if a file Git tracks is missing anywhere.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const [a, b] = process.argv.slice(2, 4).map((file) => JSON.parse(readFileSync(file, "utf8")));
const totals = {}; let wrong = 0;
for (const name of Object.keys(a)) {
  const kind = name.split("-")[0], total = (totals[kind] ??= { projects: 0, "files and folders on main": 0, "with another list": 0, "tracked files missing": 0, "other files missing": 0, "files that are new": 0 });
  const left = new Set(a[name].paths), right = new Set(b[name].paths);
  total.projects++; total["files and folders on main"] += left.size;
  const missing = [...left].filter((path) => !right.has(path)), extra = [...right].filter((path) => !left.has(path));
  if (missing.length + extra.length === 0) continue;
  total["with another list"]++;
  const tracked = new Set(execFileSync("git", ["-C", `${process.argv[4]}/${name}`, "ls-files", "-z"], { encoding: "utf8" }).split("\0"));
  const files = missing.filter((path) => !path.endsWith("/")), lost = files.filter((path) => tracked.has(path));
  total["tracked files missing"] += lost.length; total["other files missing"] += files.length - lost.length; total["files that are new"] += extra.filter((path) => !path.endsWith("/")).length;
  if (kind === "plain" || lost.length > 0) { if (++wrong <= 10) console.log(`${name}: missing ${JSON.stringify(missing.slice(0, 5))}, new ${JSON.stringify(extra.slice(0, 5))}`); }
}
for (const [kind, total] of Object.entries(totals)) console.log(kind === "plain" ? "without .ignore files:" : "with .ignore files:", JSON.stringify(total));
process.exitCode = wrong ? 1 : 0;
