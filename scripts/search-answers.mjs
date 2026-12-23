// What T3 Code's searches answer for a fixed list of random queries. Run in apps/server:
// node search-answers.mjs <project folder> <output.json> <seed> <count>
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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
const files = execFileSync("git", ["-C", cwd, "ls-files", "-z"], { maxBuffer: 1 << 28 }).toString().split("\0")
  .filter((file) => /\.(ts|tsx|md|json|yml|css|kt|swift|rs|mjs)$/.test(file)).sort();
const line = () => {
  for (;;) {
    let text;
    try { text = readFileSync(path.join(cwd, pick(files)), "utf8"); } catch { continue; }
    const lines = text.slice(0, 200_000).split("\n").filter((value) => value.trim().length > 6 && value.length < 160);
    if (lines.length > 0) return pick(lines).trim();
  }
};
const word = () => { for (;;) { const words = line().match(/[A-Za-z][A-Za-z0-9_]{3,}/g); if (words) return pick(words); } };
const plain = {
  word: () => ({ query: word() }),
  "part of a line": () => { const text = line(); const at = Math.floor(random() * (text.length / 2)); return { query: text.slice(at, at + 5 + Math.floor(random() * 20)).trim() }; },
  "whole word": () => ({ query: word(), wholeWord: true }),
  "case sensitive": () => ({ query: word(), caseSensitive: true }),
  regex: () => ({ query: pick([() => `\\b${word()}\\b`, () => `${word()}[A-Z]\\w+`, () => `(${word()}|${word()})`, () => `^\\s*(import|export) .*${word().slice(0, 4)}`, () => `${word().slice(0, 4)}\\w*\\(`])(), useRegex: true }),
  "regex, whole word": () => ({ query: `${word().slice(0, 4)}\\w*`, useRegex: true, wholeWord: true }),
};
const filtered = {
  "folder, extension or exclusion": () => ({ query: pick([() => `*.ts ${word()}`, () => `!*.test.ts ${word()}`, () => `apps/ ${word()}`, () => `*.md *.json ${word()}`, () => `!/packages/ ${word()}`, () => `${word()} /server/`])() }),
  "path glob": () => ({ query: pick([() => `apps/*/src/*.ts ${word()}`, () => `**/*.md ${word()}`, () => `apps/**/*.test.ts ${word()}`, () => `packages/*/package.json ${word()}`, () => `!apps/*/src/** ${word()}`, () => `docs/**/{user,internals}/*.md ${word()}`])() }),
};
const kinds = { ...plain, ...filtered };
const names = Object.keys(kinds);

const rows = await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const contents = (input) => entries.searchContents({ cwd, limit: 200, caseSensitive: false, wholeWord: false, useRegex: false, ...input });
  // A filtered search waits for the content index, so everything after it is answered by the library.
  yield* contents({ query: "*.ts useEffect" });
  const out = [];
  for (let index = 0; index < Number(countText); index++) {
    const kind = names[index % names.length];
    const input = kinds[kind]();
    const began = performance.now();
    const result = yield* contents(input).pipe(Effect.catchCause((cause) => Effect.succeed({ failed: String(cause).slice(0, 200) })));
    const ms = performance.now() - began;
    out.push({ kind, input, ms, truncated: result.truncated, failed: result.failed, note: result.regexFallbackError !== undefined, matches: (result.matches ?? []).map((match) => `${match.path}:${match.lineNumber}:${JSON.stringify(match.matchRanges)}:${match.lineContent}`) });
  }
  return out;
}).pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
writeFileSync(output, JSON.stringify(rows));
console.log(`${rows.length} searches, ${rows.filter((row) => row.matches.length > 0).length} with matches, ${rows.filter((row) => row.truncated).length} cut off at the limit`);
process.exit(0);
