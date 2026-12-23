// node compare-answers.mjs <a.json> <b.json> <project folder>: how two runs of search-answers.mjs differ.
import { readFileSync } from "node:fs";
import path from "node:path";
const [a, b] = process.argv.slice(2, 4).map((file) => JSON.parse(readFileSync(file, "utf8")));
const cwd = process.argv[4];
const kinds = {}; const examples = []; const totals = [];
const place = (match) => match.split(":").slice(0, 2).join(":");
a.forEach((x, index) => {
  const y = b[index];
  if (JSON.stringify(x.input) !== JSON.stringify(y.input)) throw new Error(`query ${index} differs`);
  const row = (kinds[x.kind] ??= { searches: 0, identical: 0, "same matches, other order": 0, "only blank lines dropped": 0, "cut off, other choice": 0, different: 0, a: [], b: [] });
  row.searches++; row.a.push(x.ms); row.b.push(y.ms);
  if (x.failed === y.failed && x.truncated === y.truncated && JSON.stringify(x.matches) === JSON.stringify(y.matches)) { row.identical++; return; }
  const left = new Set(x.matches), right = new Set(y.matches);
  const onlyFirst = x.matches.filter((match) => !right.has(match)), onlySecond = y.matches.filter((match) => !left.has(match));
  if (onlyFirst.length + onlySecond.length === 0) { row["same matches, other order"]++; return; }
  // Today a pattern that starts with `\s*` also lists the empty line before its match.
  const blank = (match) => /^[^:]*:\d+:\[\]:\s*$/.test(match);
  if (!x.truncated && !y.truncated && onlySecond.length === 0 && onlyFirst.every(blank)) { row["only blank lines dropped"]++; return; }
  if (x.truncated || y.truncated) {
    // Both are the first matches of a longer list. Each line of the second must be a real one.
    if (x.input.useRegex && !x.input.wholeWord) {
      const pattern = new RegExp(x.input.query, "iu");
      const wrong = y.matches.filter((match) => { const [file, number] = match.split(":"); return !pattern.test(readFileSync(path.join(cwd, file), "utf8").split("\n")[number - 1] ?? ""); });
      if (wrong.length === 0) { row["cut off, other choice"]++; return; }
    } else { row["cut off, other choice"]++; examples.push({ cutOff: x.input, onlyFirst: onlyFirst.slice(0, 2).map(place), onlySecond: onlySecond.slice(0, 2).map(place), counts: [x.matches.length, y.matches.length] }); return; }
  }
  row.different++;
  totals.push({ query: x.input.query, regex: x.input.useRegex === true, lone: !/\S\s+\S/.test(x.input.query), cut: x.truncated || y.truncated, fewer: onlyFirst.length, more: onlySecond.length });
  examples.push({ query: x.input, truncated: [x.truncated, y.truncated], matches: [x.matches.length, y.matches.length], failed: [x.failed, y.failed], onlyFirst: onlyFirst.slice(0, 2).map((match) => match.slice(0, 150)), onlySecond: onlySecond.slice(0, 2).map((match) => match.slice(0, 150)) });
});
const notes = (from, to) => a.flatMap((x, i) => ([x, b[i]][from].note && ![x, b[i]][to].note ? [x.input.query] : []));
console.log(`notes about an invalid regex: main ${a.filter((x) => x.note).length}, fix ${b.filter((x) => x.note).length}; missing ${JSON.stringify(notes(0, 1).slice(0, 8))}; new ${notes(1, 0).length} ${JSON.stringify(notes(1, 0).slice(0, 8))}`);
const median = (list) => list.sort((p, q) => p - q)[Math.floor(list.length / 2)].toFixed(1);
for (const [kind, { a: first, b: second, ...row }] of Object.entries(kinds)) console.log(kind.padEnd(32), JSON.stringify(row), `median ms ${median(first)} / ${median(second)}`);
for (const example of examples.slice(0, 14)) console.log(JSON.stringify(example));
const sum = (list, key) => list.reduce((total, item) => total + item[key], 0);
const whole = totals.filter((item) => !item.cut);
console.log(`different: ${totals.length} searches (${totals.filter((item) => item.lone).length} of one word); whole lists: ${sum(whole, "more")} lines more, ${sum(whole, "fewer")} fewer`);
for (const item of totals.filter((item) => item.fewer > 0)) console.log("fewer", JSON.stringify(item));
