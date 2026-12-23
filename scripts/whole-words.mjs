// How long whole-word and regex searches in files take, and the fewest lines of seven tries.
// Run in apps/server: node whole-words.mjs <project folder> <label>
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
const [cwd, label] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(
  Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer),
);
const words = ["thread", "user.id", "$schema", "@media", "{ cwd }", "café", "naïve", "über"];
const regexes = ["cold\\w*", "(get|set)\\w+Token", "wave.*done", "user.id", ".*gitoxide", "é\\w+", "caf(é|e)", "für.*", "\\w+rced", "\\w+eless", "\\w+ently"];
const plain = ["\\w+rced", ".*gitoxide", "\\w+zzzq", "rced.*", "gitoxide", "use\\w+State", "const \\w+ = await", "^\\s*import", "#[0-9a-f]{6}", "(foo|bar)rced"];
const lists = [["whole words", words, false, true], ["whole words", regexes, true, true], ["search in files", plain, true, false]];
await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const search = (query, useRegex, wholeWord) => entries.searchContents({ cwd, query, limit: 500, caseSensitive: false, wholeWord, useRegex });
  yield* search("*.zzz nothing", false, true); // waits for the index
  for (const [project, list, useRegex, wholeWord] of lists) for (const query of list) {
    const times = [], lines = []; let cut = false;
    for (let i = 0; i < 7; i++) { const began = performance.now(); const result = yield* search(query, useRegex, wholeWord); times.push(performance.now() - began); lines.push(result.matches.length); cut ||= result.truncated; }
    console.log(JSON.stringify({ label, project, step: `${query}${useRegex ? " as a regex" : ""}`, medianMs: Math.round(times.sort((a, b) => a - b)[3] * 10) / 10, lines: Math.min(...lines), cut }));
  }
}).pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
process.exit(0);
