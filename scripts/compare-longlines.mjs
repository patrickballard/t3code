// node compare-longlines.mjs <main.json> <fix.json> <project folder>: which lines only one side found,
// each checked against the file: does the line really hold a whole-word match?
import { readFileSync } from "node:fs";
import path from "node:path";
const [a, b] = process.argv.slice(2, 4).map((file) => JSON.parse(readFileSync(file, "utf8")));
const cwd = process.argv[4];
// The script that asks the questions sits in the project while it runs.
for (const row of [...a, ...b]) row.matches = row.matches.filter((place) => !place.includes("/.scratch-"));
const files = new Map();
const lineOf = (place) => {
  const at = place.lastIndexOf(":"), file = place.slice(0, at);
  if (!files.has(file)) { if (files.size > 400) files.clear(); files.set(file, readFileSync(path.join(cwd, file), "utf8").split("\n")); }
  return files.get(file)[Number(place.slice(at + 1)) - 1].replace(/\r$/, "");
};
const isWord = (character) => character !== undefined && /[\p{Letter}\p{Mark}\p{Number}_]/u.test(character);
const before = (line, at) => { const low = line.charCodeAt(at - 1); return at === 0 ? undefined : low >= 0xdc00 && low <= 0xdfff ? line.slice(at - 2, at) : line[at - 1]; };
const after = (line, at) => (at >= line.length ? undefined : String.fromCodePoint(line.codePointAt(at)));
const holds = (input, line) => {
  const source = input.useRegex ? input.query : input.query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  const regex = new RegExp(source, input.caseSensitive ? "g" : "gi");
  for (let match = regex.exec(line); match; match = regex.exec(line)) {
    const start = match.index, end = start + match[0].length;
    if (end > start && !(isWord(before(line, start)) && isWord(after(line, start))) && !(isWord(after(line, end)) && isWord(before(line, end)))) return true;
    regex.lastIndex = start + 1;
  }
  return false;
};
const fileOf = (place) => place.slice(0, place.lastIndexOf(":"));
// A list that was cut off says nothing about files after its last one. Both sides read files in one order.
const reaches = (side, otherSide, file) => {
  if (!side.truncated) return true;
  const mine = [...new Set(side.matches.map(fileOf))], theirs = [...new Set(otherSide.matches.map(fileOf))];
  if (mine.length === 0) return true;
  if (mine.includes(file)) return mine.at(-1) !== file;
  const next = theirs.slice(theirs.indexOf(file) + 1).find((name) => mine.includes(name));
  return next !== undefined;
};
const kinds = {}, examples = [];
a.forEach((x, index) => {
  const y = b[index];
  if (JSON.stringify(x.input) !== JSON.stringify(y.input)) throw new Error(`query ${index} differs`);
  const row = (kinds[x.kind] ??= { searches: 0, "same lines": 0, "main finds": 0, "real, only main": 0, "real, only the fix": 0, "wrong, only main": 0, "wrong, only the fix": 0, "cut short main": 0, "cut short fix": 0, a: [], b: [] });
  row.searches++; row.a.push(x.ms); row.b.push(y.ms); row["main finds"] += x.matches.length;
  if (x.truncated && x.matches.length < 500 && x.ms > 240) row["cut short main"]++;
  if (y.truncated && y.matches.length < 500 && y.ms > 240) row["cut short fix"]++;
  const left = new Set(x.matches), right = new Set(y.matches);
  const onlyMain = x.matches.filter((place) => !right.has(place)), onlyFix = y.matches.filter((place) => !left.has(place));
  if (onlyMain.length + onlyFix.length === 0) { row["same lines"]++; return; }
  const note = { "real, only main": [], "real, only the fix": [], "wrong, only main": [], "wrong, only the fix": [] };
  for (const place of onlyMain) if (reaches(y, x, fileOf(place))) note[`${holds(x.input, lineOf(place)) ? "real" : "wrong"}, only main`].push(place);
  for (const place of onlyFix) if (reaches(x, y, fileOf(place))) note[`${holds(x.input, lineOf(place)) ? "real" : "wrong"}, only the fix`].push(place);
  for (const [key, places] of Object.entries(note)) row[key] += places.length;
  if (note["real, only main"].length || note["wrong, only the fix"].length || examples.length < 6) examples.push({ query: x.input, main: [x.matches.length, x.truncated, Math.round(x.ms)], fix: [y.matches.length, y.truncated, Math.round(y.ms)], ...Object.fromEntries(Object.entries(note).filter(([, places]) => places.length).map(([key, places]) => [key, [places.length, ...places.slice(0, 3)]])) });
});
const at = (list, part) => { const sorted = [...list].sort((p, q) => p - q); return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))].toFixed(0); };
for (const [kind, { a: first, b: second, ...row }] of Object.entries(kinds)) console.log(kind.padEnd(26), JSON.stringify(row), `ms median ${at(first, 0.5)} / ${at(second, 0.5)}, slowest ${at(first, 1)} / ${at(second, 1)}`);
const sum = (field) => Object.values(kinds).reduce((n, row) => n + row[field], 0);
console.log("total", JSON.stringify(Object.fromEntries(["searches", "same lines", "main finds", "real, only main", "real, only the fix", "wrong, only main", "wrong, only the fix", "cut short main", "cut short fix"].map((field) => [field, sum(field)]))));
examples.sort((p, q) => Number("real, only main" in q || "wrong, only the fix" in q) - Number("real, only main" in p || "wrong, only the fix" in p));
for (const example of examples.slice(0, 16)) console.log(JSON.stringify(example));
