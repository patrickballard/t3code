// node steps.mjs <folder> <queries.json> <rounds> [patterns.json]: how long each inner grep of T3's search takes
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const [cwd, queriesFile, rounds, patternsFile] = process.argv.slice(2);
const require = createRequire(`${process.cwd()}/package.json`);
const load = (name) => import(pathToFileURL(require.resolve(name)).href);
const NodeServices = await load("@effect/platform-node/NodeServices");
const Effect = await load("effect/Effect"), Layer = await load("effect/Layer");
const { FileFinder } = require("@ff-labs/fff-node");
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const { FileFinderCreate } = await import(`${src}/workspace/WorkspaceSearchIndex.ts`);
let log = []; let content;
const create = (options) => {
  const result = FileFinder.create(options);
  const finder = result.value ?? result;
  if (!options.disableContentIndexing) content = finder;
  const grep = finder.grepAsync.bind(finder);
  finder.grepAsync = async (pattern, opts) => { const began = performance.now(); const r = await grep(pattern, opts); const v = r.value ?? r; log.push({ ms: performance.now() - began, items: v.items?.length, budget: opts.timeBudgetMs, more: v.nextCursor !== null, pattern }); return r; };
  return result;
};
const layer = WorkspaceEntries.layer.pipe(Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer), Layer.provideMerge(Layer.succeed(FileFinderCreate, create)));
const list = JSON.parse(readFileSync(queriesFile, "utf8"));
const median = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)];
await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  for (let i = 0; i < 200; i++) { const r = yield* entries.searchContents({ cwd, query: "zzz-warm-up", limit: 5, caseSensitive: false, wholeWord: false, useRegex: false }).pipe(Effect.option); if (r._tag === "Some" && i > 10) break; yield* Effect.promise(() => new Promise((r) => setTimeout(r, 50))); }
  yield* Effect.promise(() => new Promise((r) => setTimeout(r, 1500)));
  const seen = new Map();
  for (let round = 0; round < Number(rounds); round++) for (const input of list) {
    log = []; const began = performance.now();
    const result = yield* entries.searchContents({ cwd, limit: 500, caseSensitive: false, wholeWord: false, useRegex: false, ...input });
    const row = seen.get(input) ?? seen.set(input, { total: [], steps: [], lines: new Set() }).get(input);
    row.total.push(performance.now() - began); row.steps.push(log); row.lines.add(result.matches.length);
  }
  for (const [input, row] of seen) {
    console.log(`${input.query}${input.wholeWord ? " (whole word)" : ""}: ${median(row.total).toFixed(0)} ms, lines ${[...row.lines]}`);
    const count = median(row.steps.map((s) => s.length));
    for (let i = 0; i < count; i++) { const s = row.steps.map((l) => l[i]).filter(Boolean); console.log(`    ${median(s.map((x) => x.ms)).toFixed(0).padStart(5)} ms  items ${s[0].items}  more ${s[0].more}  budget ${Math.round(s[0].budget)}  ${s[0].pattern.slice(0, 90)}`); }
  }
  if (patternsFile) {
    const patterns = JSON.parse(readFileSync(patternsFile, "utf8"));
    for (const [name, pattern] of patterns) { const times = []; let r; for (let i = 0; i < 7; i++) { const began = performance.now(); r = yield* Effect.promise(() => content.grepAsync(pattern, { mode: "regex", smartCase: false, maxMatchesPerFile: 101, pageSize: 500, timeBudgetMs: 20000 })); times.push(performance.now() - began); } const v = r.value ?? r; console.log(`${name.padEnd(44)} ${median(times).toFixed(0).padStart(5)} ms  items ${v.items.length} ${v.regexFallbackError ? "ERROR" : ""}`); }
  }
}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise);
process.exit(0);
