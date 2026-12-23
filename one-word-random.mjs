// node one-word-random.mjs <project folder> <seed> <count>: random one-word searches (match case and whole word on and off) against a plain scan of the files in JavaScript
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
  try { const stat = lstatSync(`${cwd}/${file}`); if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return []; const text = readFileSync(`${cwd}/${file}`); if (text.includes(0)) return []; const whole = text.toString("utf8").replaceAll("\r\n", "\n"); return [{ file, whole, lines: whole.split("\n") }]; } catch { return []; }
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
const short = () => { const kind = rand(8); const word = pick(kind === 0 && newlines.length ? newlines : kind === 1 && braces.length ? braces : pool); const cut = kind < 4 ? word : (word.match(/^!\w+|^[^"'`(),;]+/)?.[0] ?? word); return rand(4) === 0 ? cut.toUpperCase() : cut; };
await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  yield* entries.searchContents({ cwd, limit: 5, caseSensitive: false, wholeWord: false, useRegex: false, query: "*.md the" });
  let checked = 0, over = 0, wrong = 0, hits = 0, slowest = 0; const kinds = {};
  while (checked < Number(countText)) {
    const query = short(); if (query.length < 3 || query.trim() !== query) continue;
    const caseSensitive = rand(2) === 0, wholeWord = rand(3) === 0, useRegex = false;
    let regex; try { regex = new RegExp(useRegex ? query : escape(query), caseSensitive ? "gu" : "giu"); } catch { continue; }
    // The plain scan alone decides which searches count, so every version gets the same ones.
    // The app stops at 2,000 lines, and at 100 in one file.
    const truth = new Set(), anywhere = new RegExp(regex.source, regex.flags.replace("g", "")); let most = 0;
    for (const { file, whole, lines } of files) {
      if (!anywhere.test(whole)) continue;
      const before = truth.size;
      lines.forEach((line, i) => {
        for (const m of line.matchAll(regex)) {
          const left = [...line.slice(Math.max(0, m.index - 2), m.index)].at(-1), right = [...line.slice(m.index + m[0].length, m.index + m[0].length + 2)][0];
          const first = [...m[0]][0], last = [...m[0]].at(-1);
          if (!wholeWord || (!(isWord(left) && isWord(first)) && !(isWord(right) && isWord(last)))) { truth.add(`${file}:${i + 1}`); break; }
        }
      });
      most = Math.max(most, truth.size - before);
    }
    if (truth.size > 2000 || most > 100) { over++; continue; }
    checked++;
    const began = performance.now();
    const result = yield* entries.searchContents({ cwd, limit: 2000, caseSensitive, wholeWord, useRegex, query });
    slowest = Math.max(slowest, performance.now() - began);
    const mine = new Set(result.matches.map((m) => `${m.path}:${m.lineNumber}`));
    hits += truth.size;
    const lost = [...truth].filter((p) => !mine.has(p)), extra = [...mine].filter((p) => !truth.has(p) && files.some((f) => p.startsWith(`${f.file}:`)));
    if (lost.length || extra.length) { wrong++; console.log(JSON.stringify({ query, caseSensitive, wholeWord, useRegex }), `shown ${mine.size}, really ${truth.size}, hidden ${lost.length} ${lost.slice(0, 2).join(" ")}, extra ${extra.length} ${extra.slice(0, 2).join(" ")} ${(result.regexFallbackError ?? "").replace(/\s+/g, " ").slice(0, 60)}`.slice(0, 260)); }
  }
  console.log(`pool: ${pool.length} words, ${newlines.length} with \\n, ${braces.length} brace names`);
  console.log(`${checked} one-word searches, ${wrong} with a wrong list, ${hits} lines expected, slowest ${slowest.toFixed(0)} ms (${over} more left out, over the 2,000 lines or 100 in one file)`);
}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise);
process.exit(0);
