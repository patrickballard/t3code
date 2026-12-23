// node odd-queries.mjs <folder> <output.json> <seed> <count>: odd searches in a small project of odd lines. Run in apps/server.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
const [cwd, output, seedText, countText] = process.argv.slice(2);
let seed = 7;
const rand = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const pick = (list) => list[rand(list.length)];
const parts = ["docs", "src/*", "!/x*/", "über", "xüber", "à", "é", ".id", "é.id", "user.id", "https://t3.gg", "//", "/*", "*/", "foo(", "a", "b", "aa", "{a,b}", "a{1,2}", "run(0)", "c /d", "\\d", "x.ü", "ü", "42", "4x", "</div>", "[x]", "a b", "*.ts", "Docs", "ÜBER", "c\\", "/d", "*b", "x*", "api", "lib/*.ts", "{src,docs}/*", "может", "он", "он1"];
if (!existsSync(cwd)) {
  const folders = ["", "src", "src/lib", "docs", "docs/api", "other", "apps/web", "apps/server/src", "xdocs"], names = ["url.ts", "api.ts", "app.js", "notes.md", "über.md", "x.tsx", "[id].ts", "apix.md", "a.t", "README"];
  for (const folder of folders) for (const name of names) {
    if (rand(3) === 0) continue;
    mkdirSync(path.join(cwd, folder), { recursive: true });
    writeFileSync(path.join(cwd, folder, name), Array.from({ length: 6 + rand(8) }, () => (rand(3) === 0 ? " ".repeat(pick([300, 505, 600, 1100])) : "") + Array.from({ length: 1 + rand(5) }, () => pick(parts)).join(pick([" ", " ", " ", "", "  ", "."])) + (rand(6) === 0 ? " ".repeat(600) + pick(parts) : "")).join(pick(["\n", "\n", "\r\n"])) + "\n");
  }
  execFileSync("git", ["init", "-q", cwd]); execFileSync("git", ["-C", cwd, "add", "-A"]);
}
seed = Number(seedText);
const filters = ["src/*", "./src/*", "!src/*", "!./docs/*", "*/lib/*", "{src,docs}/*", "{src,apps/*}/*.ts", "*.ts", "*.md", "*.{ts,md}", "!*.md", "!api*", "!*a*", "!*.t?", "*.t?", "*.t??", "src/", "/src", "!docs/", "[sd]*/*", "!s[r]c/*", "s?c/*", "**/lib/*", "src/**", "**/*.md", "type:ts", "*.ts{,x}", "*/api*{.ts,.md,}", "\\*x/*", "\\src/*", "apps/*/", "*", "!*", "docs/api", "/docs/*"];
const texts = ["docs", "a\\ b", "a\\ src/\\*", "\\ ", "über", "é?\\.id", "é|\\.id", "\\.ü", ".ü", "ü?", "ü*\\.", "x.ü", "à", "\\w+", "a{1,2}", "\\d{1,2}", "a{1,2}/*", "https?://\\S+", "https?://", "(a|/\\*)", "</", "</?div", "c\\", "/d", "foo(", "[x", "(a", "b)", "user.id", "user\\.id", "x*", "*b", "a.*b", "/", "//", "/*", "*/", "\\/\\*", "\\bdocs\\b", "run\\(", "^docs", "docs$", "^", "$", "42|aa", "он", "[a-z]+", "{a,b}", "src/\\*", "\\S+", "может|42", "!/x.*/"];
const query = () => {
  const words = Array.from({ length: pick([1, 2, 2, 2, 3, 3, 4]) }, () => (rand(10) < 4 ? pick(filters) : pick(texts)));
  return `${pick(["", "", "", "", "", " "])}${words.join(pick([" ", " ", " ", " ", "  "]))}${pick(["", "", "", "", "", " "])}`;
};
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer));
const rows = await Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const contents = (input) => entries.searchContents({ cwd, limit: 5000, caseSensitive: false, wholeWord: false, useRegex: false, ...input });
  yield* contents({ query: "*.ts docs" }); yield* Effect.sleep(500);
  const out = [];
  for (let index = 0; index < Number(countText); index++) {
    const input = { query: query(), useRegex: rand(100) < 65, wholeWord: rand(100) < 35, caseSensitive: rand(100) < 30 }, began = performance.now();
    const result = yield* contents(input).pipe(Effect.catchCause((cause) => Effect.succeed({ failed: String(cause).slice(0, 160) })));
    out.push({ input, ms: performance.now() - began, note: result.regexFallbackError !== undefined, failed: result.failed, truncated: result.truncated, matches: (result.matches ?? []).map((m) => `${m.path}:${m.lineNumber}:${JSON.stringify(m.matchRanges)}`).toSorted() });
  }
  return out;
}).pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
writeFileSync(output, JSON.stringify(rows));
console.log(`${rows.length} odd searches, ${rows.filter((r) => r.matches.length > 0).length} with matches, ${rows.filter((r) => r.note).length} with a note, ${rows.filter((r) => r.failed).length} failed, ${(rows.reduce((t, r) => t + r.ms, 0) / 1000).toFixed(1)} s`);
process.exit(0);
