// node whole-lists.mjs <output.json> <project folder>…: every file and folder the app lists for a project (`<folder>/*`: for each project in it). Run in apps/server.
import { readdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
const [output, ...given] = process.argv.slice(2);
const folders = given.flatMap((folder) => (folder.endsWith("/*") ? readdirSync(folder.slice(0, -2)).map((name) => folder.slice(0, -1) + name) : [folder]));
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer));
const lists = {};
// In groups: hundreds of open indexes at once run out of file handles.
for (let start = 0; start < folders.length; start += 40)
  await Effect.gen(function* () {
    const entries = yield* WorkspaceEntries.WorkspaceEntries;
    for (const cwd of folders.slice(start, start + 40)) {
      const result = yield* entries.list({ cwd }).pipe(Effect.catchCause((cause) => Effect.succeed({ entries: [{ path: `failed: ${String(cause).slice(0, 200)}` }] })));
      lists[cwd.split(/[\\/]/).at(-1)] = { cut: result.truncated === true, paths: result.entries.map((entry) => entry.path + (entry.kind === "directory" ? "/" : "")).sort() };
    }
  }).pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
writeFileSync(output, JSON.stringify(lists));
process.exit(0);
