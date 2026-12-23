// Compares two outputs of names.mjs, line by line: node names-compare.mjs <main.jsonl> <fix.jsonl> [examples per kind]
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
const [left, right, show = "3"] = process.argv.slice(2);
const lines = (file) => createInterface({ input: createReadStream(file), crlfDelay: Infinity })[Symbol.asyncIterator]();
const a = lines(left), b = lines(right);
const by = new Map();
// The three differences the pull request names, and anything else.
const why = { "** glued to a name": 0, "empty brace choice": 0, "folders named like files": 0, other: 0 };
let cut = 0;
const reason = (query, x, y) => (/[^/\s!]\*\*|\*\*[^/\s]/.test(query) ? "** glued to a name" : /\{,|,\}|,,/.test(query) ? "empty brace choice" : x.file.length === y.file.length ? "folders named like files" : "other");
for (let i = 0; ; i++) {
  const [p, q] = [await a.next(), await b.next()];
  if (p.done !== q.done) throw new Error(`one side ends at ${i}`);
  if (p.done) break;
  const x = JSON.parse(p.value), y = JSON.parse(q.value);
  if (x.query !== y.query) throw new Error(`other query at ${i}`);
  if (x.truncated || y.truncated) { cut++; continue; }
  const r = by.get(x.name) ?? { queries: 0, found: 0, same: 0, lost: 0, extra: 0, examples: [] }; by.set(x.name, r); r.queries++;
  if (x.both.length + x.file.length > 0) r.found++;
  let same = true, text = "";
  for (const kind of ["file", "directory", "both"]) { const p = new Set(x[kind]), q = new Set(y[kind]);
    const lost = x[kind].filter((v) => !q.has(v)), extra = y[kind].filter((v) => !p.has(v));
    if (lost.length || extra.length) { same = false; r.lost += lost.length; r.extra += extra.length; text += ` ${kind} ${x[kind].length}->${y[kind].length} lost[${lost.slice(0, 2)}] extra[${extra.slice(0, 2)}]`; } }
  if (same) r.same++; else why[reason(x.query, x, y)]++, r.examples.push(`${JSON.stringify(x.query)}${text}`);
}
let same = 0, total = 0;
console.log(`differences: ${JSON.stringify(why)}, cut short and not compared: ${cut}`);
for (const [name, r] of by) { same += r.same; total += r.queries; console.log(`${name.padEnd(18)} same ${r.same}/${r.queries} (found something ${r.found}) lost ${r.lost} extra ${r.extra}`); for (const e of r.examples.slice(0, Number(show))) console.log(`     ${e.slice(0, 330)}`); }
console.log(`all: same ${same}/${total}`);
