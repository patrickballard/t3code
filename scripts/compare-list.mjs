// node compare-list.mjs <main.json> <fix.json>: how two runs of run-list.mjs differ, line by line.
// A list stops at 500 lines or when its time is up, so lines missing from a list that stopped early
// ("cut") say nothing. They are counted apart.
import { readFileSync } from "node:fs";
const [a, b] = process.argv.slice(2, 4).map((file) => JSON.parse(readFileSync(file, "utf8")));
let same = 0, lost = 0, more = 0, bothCut = 0, oneCut = 0;
a.forEach((x, index) => {
  const y = b[index], left = new Set(x.lines), right = new Set(y.lines);
  const missing = x.lines.filter((line) => !right.has(line)).length, extra = y.lines.filter((line) => !left.has(line)).length;
  if (missing === 0 && extra === 0 && x.failed === y.failed && x.error === y.error) { same++; return; }
  if (x.cut && y.cut) { bothCut++; return; }
  const explained = (missing === 0 || y.cut) && (extra === 0 || x.cut) && x.failed === y.failed && x.error === y.error;
  if (explained) oneCut++; else { lost += missing; more += extra; }
  console.log(`${explained ? "stopped early: " : ""}${JSON.stringify({ query: x.input.query, wholeWord: x.input.wholeWord, main: x.lines.length, fix: y.lines.length, missing, extra, cut: [x.cut, y.cut], ms: [Math.round(x.ms), Math.round(y.ms)], errors: [x.error, y.error], failed: [x.failed, y.failed] }).slice(0, 480)}`);
});
console.log(`${a.length} searches, ${same} the same, ${bothCut} cut off on both sides with another choice, ${oneCut} differ only because one side stopped early, ${lost} lines missing, ${more} lines more`);
