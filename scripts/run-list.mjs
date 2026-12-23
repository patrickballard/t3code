// node run.mjs names|contents <folder> <queries.json> <output.json> [limit]: T3's own service, one process
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const [mode, cwd, queriesFile, output, limitText] = process.argv.slice(2);
const require = createRequire(`${process.cwd()}/package.json`);
const load = (name) => import(pathToFileURL(require.resolve(name)).href);
const NodeServices = await load("@effect/platform-node/NodeServices");
const Effect = await load("effect/Effect"), Layer = await load("effect/Layer");
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer));
const list = JSON.parse(readFileSync(queriesFile, "utf8"));
const program = Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const guard = Effect.catchCause((cause) => Effect.succeed({ failed: String(cause).replace(/\s+/g, " ").slice(0, 200) }));
  const rows = [];
  if (mode === "names") {
    yield* entries.search({ cwd, query: "zzz-warm-up", limit: 5 });
    for (const query of list) {
      const row = { query, ms: 0 };
      for (const kind of ["both", "file", "directory"]) {
        const began = performance.now();
        const result = yield* entries.search({ cwd, query, limit: Number(limitText ?? 24_000), ...(kind === "both" ? {} : { kind }) }).pipe(guard);
        row.ms = Math.max(row.ms, performance.now() - began);
        row[kind] = result.failed ?? result.entries.map((entry) => `${entry.path}${entry.kind === "directory" ? "/" : ""}`);
        if (result.truncated) row[`${kind}Cut`] = true;
      }
      rows.push(row);
    }
  } else {
    // Until the content index is ready, T3 answers with git grep.
    for (let i = 0; i < 200; i++) { const r = yield* entries.searchContents({ cwd, query: "zzz-warm-up", limit: 5, caseSensitive: false, wholeWord: false, useRegex: false }).pipe(guard); if (!r.failed && i > 10) break; yield* Effect.promise(() => new Promise((r) => setTimeout(r, 50))); }
    yield* Effect.promise(() => new Promise((r) => setTimeout(r, 1500)));
    for (const raw of list) {
      const input = typeof raw === "string" ? { query: raw } : raw;
      const began = performance.now();
      const result = yield* entries.searchContents({ cwd, limit: Number(limitText ?? 500), caseSensitive: false, wholeWord: false, useRegex: false, ...input }).pipe(guard);
      rows.push({ input, ms: performance.now() - began, failed: result.failed, cut: result.truncated, error: result.regexFallbackError?.replace(/\s+/g, " "), lines: (result.matches ?? []).map((m) => `${m.path}:${m.lineNumber} ${m.matchRanges.map((r) => `${r.start}-${r.end}`)}`) });
    }
  }
  return rows;
}).pipe(Effect.provide(layer), Effect.scoped);
const rows = await Effect.runPromise(program);
writeFileSync(output, JSON.stringify(rows));
console.log(`${rows.length} rows, slowest ${Math.max(...rows.map((r) => r.ms)).toFixed(0)} ms`);
process.exit(0);
