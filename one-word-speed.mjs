// Run in apps/server: node one-word-speed.mjs <project folder> <words.json> [repeats]
// Milliseconds for one search in files, 500 results at most like the app, index ready.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const [cwd, list, repeats = "21"] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(
  Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer),
);
await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const search = (query) => entries.searchContents({ cwd, limit: 500, caseSensitive: false, wholeWord: false, useRegex: false, query });
  yield* search("*.md the");
  for (let i = 0; i < 5; i++) yield* search("useEffect");
  console.log("| search | shown | median ms | fastest ms |\n|---|---|---|---|");
  for (const query of ["useEffect", ...JSON.parse(readFileSync(list, "utf8"))]) {
    const times = []; let shown;
    for (let i = 0; i < Number(repeats); i++) {
      const began = performance.now(); const result = yield* search(query); times.push(performance.now() - began);
      shown = `${result.matches.length}${result.truncated ? "+" : ""}`;
    }
    times.sort((a, b) => a - b);
    console.log(`| \`${query}\` | ${shown} | ${times[times.length >> 1].toFixed(1)} | ${times[0].toFixed(1)} |`);
  }
}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise);
process.exit(0);
