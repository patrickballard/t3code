// node summary.mjs <results.jsonl>: medians per side and step.
import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[2], "utf8").split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
const groups = new Map();
for (const row of rows) {
  const step = row.step.replace(/ \d,/, ",").replace(/^rescan \d /, "rescan ") + (row.query ? ` ${row.query}` : "");
  const key = `${row.project ?? ""} | ${step}`;
  const sides = groups.get(key) ?? groups.set(key, {}).get(key);
  (sides[row.label] ??= []).push(row);
}
const range = (list) => { const sorted = list.filter((value) => value !== undefined).sort((x, y) => x - y); return sorted.length === 0 ? "-" : sorted[0] === sorted.at(-1) ? `${sorted[0]}` : `${sorted[Math.floor(sorted.length / 2)]} (${sorted[0]}..${sorted.at(-1)})`; };
for (const [key, sides] of groups) {
  console.log(key);
  for (const [label, list] of Object.entries(sides)) {
    const fields = ["answeredMs", "readMB", "diskMB", "readingEndedMs", "medianMs", "found", "lines", "cut"].filter((field) => list.some((row) => row[field] !== undefined));
    console.log(`   ${label.padEnd(12)}`, fields.map((field) => `${field} ${typeof list[0][field] === "boolean" ? `${list.filter((row) => row[field]).length}/${list.length}` : range(list.map((row) => row[field]))}`).join("   "));
  }
}
