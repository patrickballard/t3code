// node one-word-regexes.mjs <project folder> <seed> <count>: random one-word searches with the regex switch on, against a plain scan of the files in JavaScript
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
const [cwd, seedText, countText] = process.argv.slice(2);
let seed = Number(seedText);
const rand = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const pick = (list) => list[rand(list.length)];
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer));
const files = execFileSync("git", ["-C", cwd, "ls-files", "-z"], { maxBuffer: 1 << 28 }).toString().split("\0").filter(Boolean).flatMap((file) => {
  try { const stat = lstatSync(`${cwd}/${file}`); if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return []; const text = readFileSync(`${cwd}/${file}`); if (text.includes(0)) return []; return [{ file, lines: text.toString("utf8").replaceAll("\r\n", "\n").split("\n") }]; } catch { return []; }
});
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const isWord = (c) => c !== undefined && /[\p{L}\p{M}\p{N}_]/u.test(c);
// Real pieces of the project: negations, globs, tags, and words with a filter's shape.
const pool = [], newlines = [], braces = [];
for (const { lines } of files) for (const line of lines) for (const word of line.slice(0, 400).match(/\S+/g) ?? []) {
  if (word.length < 3 || word.length > 40) continue;
  if (/^!\w/.test(word) || /^\*[./]/.test(word) || (/[*?[{]/.test(word) && word.includes("/")) || /\{[^}]*[a-z][^}]*,[^}]*\}/.test(word) || word.startsWith("type:") || /^\/|\/$/.test(word)) {
    pool.push(word);
    if (word.includes("\\n")) newlines.push(word);
    if (!word.includes("/") && /\{[^}]*[a-z][^}]*,[^}]*\}/.test(word)) braces.push(word);
  }
}
const paths = pool.filter((word) => /^[\w@./-]+$/.test(word) && word.includes("/") && word.length > 5);
const bend = (word) => pick([
  () => `${word}/*`, () => `${word}*`, () => `${word}?`, () => `${word}+`, () => `${word}.*`, () => `${word}/?`, () => `${word}/`, () => `/${word}`, () => `!${word}`, () => `!${word}/*`,
  () => { const at = 1 + rand(word.length - 1); return `${word.slice(0, at)}.${word.slice(at + 1)}`; },
  () => { const at = 1 + rand(word.length - 1); return `${word.slice(0, at)}[${/\w/.test(word[at]) ? word[at] : "x"}y]${word.slice(at + 1)}`; },
  () => word.replace(/[a-z]{3,}/, "[a-z]+"), () => word.replace(/[a-z]{3,}/, "\\w+"), () => word.replace(/([a-z]{3,})/, "($1|other)"), () => word.replaceAll("/", "/*"), () => word.replace(/\w+$/, "*"),
])();
const short = () => { if (rand(3) === 0) return pick(pool); const word = pick(paths); return bend(word.split("/").slice(0, 2 + rand(3)).join("/")); };
await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  yield* entries.searchContents({ cwd, limit: 5, caseSensitive: false, wholeWord: false, useRegex: false, query: "*.md the" });
  let checked = 0, wrong = 0, hits = 0, slowest = 0, cut = 0, odd = 0; const sums = { valid: [0, 0, 0, 0], invalid: [0, 0, 0, 0] };
  while (checked < Number(countText)) {
    const query = short(); if (query.length < 3 || query.trim() !== query) continue;
    const caseSensitive = rand(2) === 0, wholeWord = rand(4) === 0, useRegex = true;
        checked++;
    const began = performance.now();
    const result = yield* entries.searchContents({ cwd, limit: 2000, caseSensitive, wholeWord, useRegex, query });
    slowest = Math.max(slowest, performance.now() - began);
    if (result.truncated) { cut++; continue; }
    const invalid = result.regexFallbackError !== undefined;
    let regex; try { regex = new RegExp(invalid ? escape(query) : query, caseSensitive ? "g" : "gi"); } catch { odd++; continue; }
    const mine = new Set(result.matches.map((m) => `${m.path}:${m.lineNumber}`)), truth = new Set();
    for (const { file, lines } of files) lines.forEach((line, i) => {
      for (const m of line.matchAll(regex)) {
        if (m[0] === "" && useRegex && wholeWord) continue;
        const before = [...line.slice(Math.max(0, m.index - 2), m.index)].at(-1), after = [...line.slice(m.index + m[0].length, m.index + m[0].length + 2)][0];
        const first = [...m[0]][0], last = [...m[0]].at(-1);
        if (!wholeWord || (!(isWord(before) && isWord(first)) && !(isWord(after) && isWord(last)))) { truth.add(`${file}:${i + 1}`); break; }
      }
    });
    hits += truth.size;
    const lost = [...truth].filter((p) => !mine.has(p)), extra = [...mine].filter((p) => !truth.has(p) && files.some((f) => p.startsWith(`${f.file}:`)));
    const sum = sums[invalid ? "invalid" : "valid"]; sum[0]++; sum[1] += lost.length || extra.length ? 1 : 0; sum[2] += lost.length; sum[3] += extra.length;
    if (lost.length || extra.length) { wrong++; if (wrong < 12) console.log(JSON.stringify({ query, caseSensitive, wholeWord, useRegex }), `shown ${mine.size}, really ${truth.size}, hidden ${lost.length} ${lost.slice(0, 2).join(" ")}, extra ${extra.length} ${extra.slice(0, 2).join(" ")} ${(result.regexFallbackError ?? "").replace(/\s+/g, " ").slice(0, 60)}`.slice(0, 260)); }
  }
  console.log(`pool: ${pool.length} words, ${newlines.length} with \\n, ${braces.length} brace names`);
  console.log(`${checked} one-word regexes, ${cut} cut off at 2,000 lines, ${odd} only valid in Rust, ${hits} lines expected, slowest ${slowest.toFixed(0)} ms`);
  for (const [name, [n, bad, hidden, extra]] of Object.entries(sums)) console.log(`${name} as a regex: ${n} compared, ${bad} with a wrong list, ${hidden} lines hidden, ${extra} too many`);
}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise);
process.exit(0);
