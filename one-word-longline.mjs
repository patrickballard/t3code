// Run in apps/server: node one-word-longline.mjs <project folder> [repeats]
// Whole words with a hit on a very long line: how many lines each search shows, and how long it takes.
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
const [cwd, repeats = "15"] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer));
await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const search = (query, options) => entries.searchContents({ cwd, limit: 2000, caseSensitive: false, wholeWord: false, useRegex: false, query, ...options });
  yield* search("*.md the");
  for (let i = 0; i < 5; i++) yield* search("useEffect");
  for (const query of ["!important", "issue/", "Code]"]) for (const caseSensitive of [false, true]) {
    const shown = {}, times = [];
    for (let i = 0; i < Number(repeats); i++) {
      const began = performance.now(); const result = yield* search(query, { wholeWord: true, caseSensitive }); times.push(performance.now() - began);
      const key = `${result.matches.length}${result.truncated ? "+" : ""}`; shown[key] = (shown[key] ?? 0) + 1;
    }
    times.sort((a, b) => a - b);
    console.log(`${query}${caseSensitive ? " match case" : ""}: lines shown ${Object.entries(shown).map(([n, c]) => `${n} (${c}x)`).join(", ")}, median ${times[times.length >> 1].toFixed(0)} ms, slowest ${times.at(-1).toFixed(0)} ms`);
  }
}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise);
process.exit(0);
