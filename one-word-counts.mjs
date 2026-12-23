// Run in apps/server: node one-word-counts.mjs <project folder> <words.json>
// What search in files lists for a single word once its index is ready, against `git grep -F`.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const [cwd, list] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(
  Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer),
);
// The index leaves out files over 10 MiB, and tracked files that an ignore rule covers. So does the count.
const ignored = new Set(execFileSync("git", ["-C", cwd, "ls-files", "-z", "-ci", "--exclude-standard"], { maxBuffer: 1 << 28 }).toString().split("\0"));
const sizes = new Map();
const indexed = (file) => { if (!sizes.has(file)) sizes.set(file, !ignored.has(file) && statSync(`${cwd}/${file}`).size <= 10 * 1024 * 1024); return sizes.get(file); };
const git = (query, extra) => {
  try {
    return execFileSync("git", ["-C", cwd, "grep", "-I", "-n", "-z", "-F", ...extra, "-e", query], { maxBuffer: 1 << 28 })
      .toString().split("\n").filter(Boolean).map((line) => line.split("\0")).filter(([file]) => indexed(file)).map(([file, line]) => `${file}:${line}`);
  } catch { return []; }
};
await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const search = (query, options) => entries.searchContents({ cwd, limit: 2000, caseSensitive: false, wholeWord: false, useRegex: false, query, ...options });
  yield* search("*.md the");
  console.log("| search | shown | git grep | hidden | wrong | ms |\n|---|---|---|---|---|---|");
  for (const caseSensitive of [false, true]) for (const query of JSON.parse(readFileSync(list, "utf8"))) {
    let result, ms = Infinity;
    for (let i = 0; i < 5; i++) { const began = performance.now(); result = yield* search(query, { caseSensitive }); ms = Math.min(ms, performance.now() - began); }
    const mine = new Set(result.matches.filter((match) => !match.path.includes("/.scratch-")).map((match) => `${match.path}:${match.lineNumber}`)), truth = new Set(git(query, caseSensitive ? [] : ["-i"]));
    const hidden = [...truth].filter((place) => !mine.has(place)), wrong = [...mine].filter((place) => !truth.has(place));
    console.log(`| \`${query}\`${caseSensitive ? " match case" : ""} | ${mine.size}${result.truncated ? "+" : ""} | ${truth.size} | ${hidden.length} ${hidden.slice(0, 2).join(" ")} | ${wrong.length} ${wrong.slice(0, 2).join(" ")} | ${ms.toFixed(1)} |`);
  }
}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise);
process.exit(0);
