// node odd-names.mjs <folder> <output.json> <seed> <count>: odd file name searches in a small project of odd names. Run in apps/server.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
const [cwd, output, seedText, countText] = process.argv.slice(2);
let seed = 11;
const rand = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const pick = (list) => list[rand(list.length)];
const folders = ["src", "src/lib", "src/lib/api", "docs", "docs/user", "apps/web/src", "apps/server/src", "apps/server", "other", "packages/a", "packages/b/src", "x{y}", "[id]", "Src2"];
const names = ["index.ts", "index.tsx", "api.ts", "api.test.ts", "url.ts", "README.md", "notes.md", "a.t", "[id].ts", "foo{bar}.ts", "main.css", "Main.TS", "lib", "x.d.ts", "über.md", "app.js", "logo.png", "icon.SVG"];
if (!existsSync(cwd)) {
  for (const folder of folders) mkdirSync(path.join(cwd, folder), { recursive: true });
  for (const folder of ["", ...folders]) for (const name of names) if (rand(5) < 3 && !existsSync(path.join(cwd, folder, name))) writeFileSync(path.join(cwd, folder, name), "x\n");
  execFileSync("git", ["init", "-q", cwd]); execFileSync("git", ["-C", cwd, "add", "-A"]);
}
seed = Number(seedText);
const part = () => pick(["*", "*", "src", "s*", "*c", "s?c", "apps", "a*", "*p*", "lib", "docs", "[sd]*", "[!s]*", "{src,docs}", "{apps,packages}", "{a,b}", "**", "server", "web", "\\*", "x{y}", "\\[id\\]"]);
const last = () => pick(["*.ts", "*.md", "*.{ts,tsx}", "*.ts{,x}", "*.{t,}s", "*", "index.*", "*.test.ts", "[id].ts", "[ai]*", "{api,url}.ts", "a?i.ts", "*.t?", "*api*", "notes.md", "*{.ts,.md}", "{index,}*", "*.{d.ts,md}", "", "foo{bar}*"]);
const glob = () => `${pick(["", "", "", "", "!", "./", "!./", "/", "\\"])}${[...Array.from({ length: rand(4) }, part), last()].join("/")}`;
const word = () => pick(["api", "index", "src", "ts", "read", "lib api", "Main", "id", "über", "src/lib", "src/", "/src", "!api", "!src/", "!*.md", "*.ts", "*.md", "\\*.ts", "a.t"]);
const query = () => Array.from({ length: pick([1, 1, 2, 2, 3]) }, () => (rand(10) < 7 ? glob() : word())).join(pick([" ", " ", "  "]));
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer));
const rows = await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries, out = [];
  yield* entries.search({ cwd, query: "index", limit: 10 }); yield* Effect.sleep(300);
  for (let index = 0; index < Number(countText); index++) {
    const kind = pick([undefined, undefined, "file", "directory"]), input = { query: query(), ...(kind ? { kind } : {}) }, began = performance.now();
    const result = yield* entries.search({ cwd, limit: 5000, ...input }).pipe(Effect.catchCause((cause) => Effect.succeed({ failed: String(cause).slice(0, 160) })));
    out.push({ input, ms: performance.now() - began, note: false, failed: result.failed, truncated: result.truncated, matches: (result.entries ?? []).map((e) => `${e.kind} ${e.path}:0`).toSorted() });
  }
  return out;
}).pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
writeFileSync(output, JSON.stringify(rows));
console.log(`${rows.length} odd file searches, ${rows.filter((r) => r.matches.length > 0).length} with matches, ${rows.filter((r) => r.failed).length} failed, ${(rows.reduce((t, r) => t + r.ms, 0) / 1000).toFixed(1)} s`);
process.exit(0);
