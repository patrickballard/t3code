// What T3 Code's whole-word search answers when the words sit on very long lines. Run in apps/server:
// node search-longlines.mjs <project folder> <output.json> <seed> <count>
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const [cwd, output, seedText, countText] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeServices.layer),
);

let seed = Number(seedText);
const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = (list) => list[Math.floor(random() * list.length)];
// Pieces of lines from past byte 700, and pieces that hold a letter outside ASCII, from anywhere.
const long = [], other = [];
for (const file of execFileSync("git", ["-C", cwd, "ls-files", "-z"], { maxBuffer: 1 << 28 }).toString().split("\0").sort()) {
  if (!/\.(ndjson|jsonl?|js|mjs|cjs|ts|tsx|css|html|svg|md|mdx|txt|snap|ya?ml|csv)$/.test(file)) continue;
  const full = path.join(cwd, file);
  let text;
  try { if (statSync(full).size > 4_000_000) continue; text = readFileSync(full, "utf8"); } catch { continue; }
  if (text.includes("\0")) continue;
  for (const line of text.split("\n")) {
    if (line.length > 1000 && long.length < 40_000) for (let n = 0; n < 6; n++) { const at = 700 + Math.floor(random() * (line.length - 760)); long.push(line.slice(at, at + 60)); }
    if (/[\u00c0-\u9fff]/.test(line) && random() < 0.05 && other.length < 20_000) other.push(line.slice(0, 400));
  }
}
if (long.length === 0 || other.length === 0) throw new Error("no long lines here");
const word = () => { for (;;) { const words = pick(long).slice(1, -1).match(/(?<![A-Za-z0-9_\\])[A-Za-z_][A-Za-z0-9_]{4,18}(?![A-Za-z0-9_])/g); if (words?.length) return pick(words); } };
const phrase = () => { for (;;) { const words = pick(long).match(/(?<![A-Za-z0-9_\\])[A-Za-z_]{3,}[ ,:.-]{1,2}[A-Za-z_]{3,}(?![A-Za-z0-9_])/g)?.filter((text) => text.includes(" ")); if (words?.length) return pick(words); } };
const foreign = () => { for (;;) { const words = pick(other).match(/[\p{L}\p{M}]{3,12}/gu)?.filter((text) => /[^\x00-\x7f]/.test(text)); if (words?.length) return pick(words); } };
const letter = () => foreign().match(/[^\x00-\x7f]/u)[0];
const kinds = {
  "whole word": () => ({ query: word() }),
  "whole word, match case": () => ({ query: word(), caseSensitive: true }),
  "two words": () => ({ query: phrase() }),
  "regex, start of a word": () => ({ query: `${word().slice(0, 4)}\\w*`, useRegex: true }),
  "regex, end of a word": () => ({ query: `\\w+${word().slice(-4)}`, useRegex: true }),
  "regex, one of two": () => ({ query: `(${word()}|${word()})`, useRegex: true }),
  "regex, one of two starts": () => ({ query: `(${word().slice(0, 4)}|${word().slice(0, 4)})\\w+`, useRegex: true }),
  "regex, in quotes": () => ({ query: `["']${word()}["']`, useRegex: true }),
  "regex, a class": () => { const text = word(); return { query: `${text.slice(0, -1)}[${text.at(-1)}x]`, useRegex: true, caseSensitive: random() < 0.5 }; },
  "regex, a call": () => ({ query: `${word()}\\(`, useRegex: true }),
  "regex with \\b": () => ({ query: `\\b${word()}\\b`, useRegex: true }),
  "regex, edges that vary": () => ({ query: pick([() => `${foreign()}|\\.${word()}`, () => `\\.${word()}|${foreign()}`, () => `${letter()}?[.:,"' ]${word()}`, () => `${letter()}*[.:,"' ]${word()}`, () => `${word()}[.:,"' ]|${foreign()}`])(), useRegex: true }),
  "other letters": () => ({ query: foreign() }),
  "other letters, regex": () => ({ query: pick([() => `(${foreign()}|${foreign()})`, () => `${foreign()}[ ,.;:]`])(), useRegex: true }),
};
const names = Object.keys(kinds);

const rows = await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const contents = (input) => entries.searchContents({ cwd, limit: 500, caseSensitive: false, wholeWord: true, useRegex: false, ...input });
  // Waits for the content index, so everything after it is answered by the library.
  yield* contents({ query: "*.ts useEffect", wholeWord: false });
  const out = [];
  for (let index = 0; index < Number(countText); index++) {
    const kind = names[index % names.length];
    const input = kinds[kind]();
    const began = performance.now();
    const result = yield* contents(input).pipe(Effect.catchCause((cause) => Effect.succeed({ failed: String(cause).slice(0, 200) })));
    const ms = performance.now() - began;
    out.push({ kind, input, ms, truncated: result.truncated, failed: result.failed ?? result.regexFallbackError, matches: (result.matches ?? []).map((match) => `${match.path}:${match.lineNumber}`) });
  }
  return out;
}).pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
writeFileSync(output, JSON.stringify(rows));
console.log(`${rows.length} searches, ${rows.filter((row) => row.matches.length > 0).length} with matches, ${rows.filter((row) => row.truncated).length} cut off, ${rows.filter((row) => row.failed).length} failed`);
process.exit(0);
