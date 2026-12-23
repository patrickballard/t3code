// node compare-whole-lists.mjs <main.json> <fix.json>: fails if the two versions list different files.
import { readFileSync } from "node:fs";
const [a, b] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8"))); let wrong = 0;
for (const name of Object.keys(a)) {
  const left = new Set(a[name].paths), right = new Set(b[name].paths);
  const missing = [...left].filter((path) => !right.has(path)), extra = [...right].filter((path) => !left.has(path));
  if (missing.length + extra.length > 0) wrong++;
  console.log(`${name}: main ${left.size}${a[name].cut ? "+" : ""}, fix ${right.size}${b[name].cut ? "+" : ""}`, missing.length ? `MISSING ${missing.length} ${JSON.stringify(missing.slice(0, 5))}` : "", extra.length ? `NEW ${extra.length} ${JSON.stringify(extra.slice(0, 5))}` : "");
}
console.log(`${Object.keys(a).length} projects, ${wrong} with another list`); process.exitCode = wrong ? 1 : 0;
