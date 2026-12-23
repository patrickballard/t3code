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

let a = Number(seedText) >>> 0; // mulberry32
const random = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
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
const folder = () => { const p = pick(files).split("/"); return p.slice(0, 1 + Math.floor(random() * Math.min(2, p.length - 1))).join("/"); };
const starredPath = () => { const p = pick(files).split("/"); const r = p.map((part) => (random() < 0.45 ? pick(["*", `${part.slice(0, 2)}*`, `*${part.slice(-4)}`, `${part.slice(0, 1)}?${part.slice(2)}`]) : part)); return r.join("/"); };
const flags = () => pick([{}, {}, { wholeWord: true }, { caseSensitive: true }, { useRegex: true }, { useRegex: true, wholeWord: true }]);
const kinds = {
  "folder/*": () => ({ query: `${folder()}/* ${word()}`, ...flags() }),
  "stars in a path": () => ({ query: `${starredPath()} ${word()}`, ...flags() }),
  "folder/*.ext": () => ({ query: `${word()} ${folder()}/*.${pick(["ts", "tsx", "md", "json"])}`, ...flags() }),
  "excluded path glob": () => ({ query: `!${pick([() => `${folder()}/*`, starredPath, () => `*/${pick(["src", "server", "docs"])}/*`])()} ${word()}`, ...flags() }),
  "exclusion that hides every hit": () => { const p = pick(files).split("/"); return { query: `!${p[0]}/* !${pick(["*/src/*", "*/server/*", "*/*"])} ${word()}`, ...flags() }; },
  "two filters": () => ({ query: `${folder()}/* !${folder()}/*.ts ${word()}`, ...flags() }),
  "braces in a path": () => ({ query: `{apps,packages}/*/src/*.{ts,tsx} ${word()}`, ...flags() }),
  "two brace groups": () => ({ query: `*.{${pick(["test", "logic"])},browser.test}.ts{,x} ${word()}`, ...flags() }),
  "filters and an invalid regex": () => ({ query: `${pick([() => `${folder()}/ `, () => `${folder()}/* `, () => ""])()}*.${pick(["ts", "tsx", "md"])} ${pick([`${word()}(`, `${word()}q(`, "q[", "(q|"])}`, useRegex: true, ...pick([{}, { wholeWord: true }]) }),
  "with **": () => ({ query: `${folder()}/**/*.${pick(["ts", "tsx", "md"])} ${word()}`, ...flags() }),
  "braces, no slash": () => ({ query: `*.{ts,md} ${word()}`, ...flags() }),
  "two words, one filter": () => ({ query: `${folder()}/* ${word()} ${word()}`, ...flags() }),
  "letters outside ASCII": () => ({ query: `${folder()}/* ${pick(["für", "Größe", "año", "может", "é"])}`, ...flags() }),
  "./ in front": () => ({ query: `${word()} ${random() < 0.3 ? "!" : ""}./${pick([() => `${folder()}/*`, starredPath, () => `${folder()}/*.${pick(["ts", "tsx", "md"])}`, () => `${folder()}/**/*.{ts,md}`, () => `${folder()}/**`, () => `*.${pick(["md", "json"])}`, () => "*", () => `${folder()}/{src,docs}/*`])()}`, ...flags() }),
  "a lone glob": () => ({ query: pick([() => `${folder()}/*`, starredPath, () => "https?://", () => "*/src/*"])(), ...flags() }),
  "code with signs": () => { for (;;) { const text = line(); if (!/[*?]/.test(text) || !text.includes("/") || !text.includes(" ")) continue; const words = text.split(/ +/); const at = words.findIndex((w) => /[*?]/.test(w) && w.includes("/")); if (at === -1) continue; const from = Math.max(0, at - Math.floor(random() * 3)); const query = words.slice(from, Math.max(at + 1, from + 2 + Math.floor(random() * 3))).join(" "); if (query.includes(" ") && query.length <= 256) return { query, ...pick([{}, {}, { caseSensitive: true }, { wholeWord: true }]) }; } },
  "comments": () => ({ query: pick([() => `/* ${word()}`, () => `*/ ${word()}`, () => `/** ${word()}`, () => `// ${word()}`, () => `${word()} */`, () => `*/5 * * * *`, () => `/* eslint-disable`, () => `a*b/c + d`])(), ...pick([{}, { wholeWord: true }, { caseSensitive: true }]) }),
  "regex over a link": () => ({ query: pick([() => `https?://\\S+ ${pick(["and", "for", "is", "const", "to", "\\w+"])}`, () => `https?://(www\\.)?${pick(["github", "t3", "example"])} ?`, () => `[a-z]+/[a-z]+\\.ts ${pick(["is", "and", "for"])}`, () => `\\w+/\\w* ${word()}`])(), useRegex: true, ...pick([{}, { wholeWord: true }]) }),
  "regex with a slash": () => ({ query: pick([() => `https?://\\S+ ${word()}`, () => `${word()} // .*`, () => `a.*/b ${word()}`])(), useRegex: true }),
};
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
