// What T3 Code's own file search reads from disk, and how long the first search waits.
// Run in apps/server: node search-reads.mjs <project folder> <label>. Bytes are counted on Linux only.
import { execFileSync, execSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeServices.layer),
);

const sleep = (ms) => Effect.promise(() => new Promise((resolve) => setTimeout(resolve, ms)));
// `read` is what the process asked for, `disk` what had to come from the disk (also through mapped files).
const counters = () => {
  if (process.platform === "linux") {
    const io = readFileSync("/proc/self/io", "utf8");
    return { read: Number(/rchar: (\d+)/.exec(io)[1]), disk: Number(/^read_bytes: (\d+)/m.exec(io)[1]) };
  }
  if (process.platform === "win32") {
    const script = `(Get-CimInstance Win32_Process -Filter "ProcessId=${process.pid}").ReadTransferCount`;
    return { read: Number(execFileSync("powershell", ["-NoProfile", "-Command", script]).toString().trim()), disk: 0 };
  }
  return { read: 0, disk: 0 };
};
const dropCaches = () => {
  if (process.env.DROP_CACHES) execSync("sync; echo 3 | sudo tee /proc/sys/vm/drop_caches", { stdio: "ignore" });
};
const report = (row) => console.log(JSON.stringify({ label, project: process.env.PROJECT, ...row }));

/** Runs one step and waits until nothing has been read for two seconds. */
const follow = (step, effect) =>
  Effect.gen(function* () {
    dropCaches();
    const before = counters();
    const began = performance.now();
    const value = yield* effect;
    const answeredMs = Math.round(performance.now() - began);
    let last = counters();
    let lastChange = performance.now();
    while (performance.now() - lastChange < 2000) {
      yield* sleep(50);
      const now = counters();
      if (now.read - last.read > 20_000 || now.disk - last.disk > 20_000) { last = now; lastChange = performance.now(); }
    }
    const mb = (bytes) => Math.round(bytes / 1e5) / 10;
    report({ step, answeredMs, readMB: mb(last.read - before.read), diskMB: mb(last.disk - before.disk), readingEndedMs: Math.max(answeredMs, Math.round(lastChange - began)) });
    return value;
  });

await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const search = (query) => entries.search({ cwd, query, limit: 80 });
  const contents = (query) =>
    entries.searchContents({ cwd, query, limit: 100, caseSensitive: false, wholeWord: false, useRegex: false });

  yield* follow("first @ search", search("readme"));
  for (const round of [1, 2, 3]) yield* follow(`rescan ${round}, nothing changed`, entries.refresh(cwd));

  const file = `${cwd}/zz-made-later.txt`;
  yield* follow("a new file, then a rescan", Effect.gen(function* () {
    writeFileSync(file, "new\n");
    yield* entries.refresh(cwd);
    const found = yield* search("zz-made-later");
    report({ step: "is the new file found right after the rescan", found: found.entries.some((entry) => entry.path === "zz-made-later.txt") });
  }));
  rmSync(file);
  yield* sleep(1500);

  // fff's own watcher scans again when an ignore file changes, but not within 30 seconds of
  // another scan. Nobody searches or refreshes here.
  if (process.env.CONTENTS) {
    const ignoreFile = `${cwd}/.gitignore`;
    const ignored = existsSync(ignoreFile) ? readFileSync(ignoreFile, "utf8") : "";
    yield* search("readme");
    yield* sleep(32_000);
    yield* follow("a line in .gitignore changes", Effect.gen(function* () { writeFileSync(ignoreFile, `${ignored}\nzz-nothing-has-this-name\n`); yield* sleep(3000); }));
    writeFileSync(ignoreFile, ignored);
    yield* sleep(1500);
  }

  const queries = ["server", "readme", "index.ts", "chat view", "pkg json", "workspaceentries", "src/main", "*.tsx", "apps/*", "*test*", "apps/*/src/*", "**/*.md"];
  const times = new Map(queries.map((query) => [query, []]));
  let sizes = {};
  for (let round = 0; round < 25; round++) {
    for (const query of queries) {
      const began = performance.now();
      const result = yield* search(query);
      times.get(query).push(performance.now() - began);
      sizes[query] = result.entries.length;
    }
  }
  for (const [query, list] of times) {
    list.sort((a, b) => a - b);
    report({ step: "search again", query, medianMs: Math.round(list[Math.floor(list.length / 2)] * 100) / 100, found: sizes[query] });
  }

  if (process.env.CONTENTS) {
    yield* follow("first search in files", contents("useEffect"));
    for (const round of [1, 2]) {
      yield* search("readme");
      yield* contents("useEffect");
      yield* follow(`rescan ${round} after a search in files, nothing changed`, entries.refresh(cwd));
    }
  }
}).pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
process.exit(0);
