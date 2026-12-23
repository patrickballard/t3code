// Complete results of T3 Code's own file name search for random wildcard queries. Run in apps/server:
// node names.mjs <project folder> <output.jsonl> <seed> <count>. One line per query: the lists are too long for one string.
import { execFileSync } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const [cwd, output, seedText, countText] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const VcsProcess = await import(`${src}/vcs/VcsProcess.ts`);
const WorkspaceEntries = await import(`${src}/workspace/WorkspaceEntries.ts`);
const WorkspacePaths = await import(`${src}/workspace/WorkspacePaths.ts`);
const layer = WorkspaceEntries.layer.pipe(
  Layer.provideMerge(WorkspacePaths.layer), Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(NodeServices.layer),
);
let a = Number(seedText) >>> 0; // mulberry32
const random = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (list) => list[Math.floor(random() * list.length)];
const files = execFileSync("git", ["-C", cwd, "ls-files", "-z"], { maxBuffer: 1 << 28 }).toString().split("\0").filter(Boolean).sort();
const piece = () => { const p = pick(files).split("/"); const from = random() < 0.6 ? 0 : Math.floor(random() * p.length); return p.slice(from, from + 1 + Math.floor(random() * 3)).join("/"); };
const starred = (text) => { let r = text; const n = 1 + Math.floor(random() * 3); for (let i = 0; i < n; i++) { const at = Math.floor(random() * (r.length + 1)); const to = Math.min(r.length, at + Math.floor(random() * 9)); r = r.slice(0, at) + (random() < 0.8 ? "*" : "?") + r.slice(random() < 0.8 ? to : Math.min(r.length, at + 1)); } return r; };
const ext = () => pick(["ts", "tsx", "md", "json", "test.ts", "swift", "png", "kt"]);
const kinds = {
  "stars in a path": () => starred(piece()),
  "folder/*": () => { const p = pick(files).split("/"); return `${p.slice(0, 1 + Math.floor(random() * 2)).join("/")}/*`; },
  "*word*": () => { const w = piece().split("/").at(-1).replace(/[^A-Za-z]/g, " ").trim().split(/ +/)[0]; return `*${w.slice(0, 2 + Math.floor(random() * 6))}*`; },
  "folder/*/x*": () => { const p = pick(files).split("/"); return p.map((part, i) => (i > 0 && random() < 0.5 ? "*" : part)).join("/"); },
  "with **": () => { const p = pick(files).split("/"); return `${p[0]}/**/${random() < 0.5 ? `*.${ext()}` : starred(p.at(-1))}`; },
  "** first": () => `**/${starred(pick(files).split("/").at(-1))}`,
  "*.ext": () => (random() < 0.5 ? `*.${ext()}` : `*.${ext()} *.${ext()}`),
  "*.{a,b}": () => `${random() < 0.5 ? "" : `${pick(files).split("/")[0]}/`}*.{${ext()},${ext()}}`,
  "{a,b}/*": () => `{${pick(files).split("/")[0]},${pick(files).split("/")[0]}}/${random() < 0.5 ? "*" : `*.${ext()}`}`,
  "{a,b} only": () => { const p = pick(files), q = pick(files).split("/").at(-1).split("."); const i = p.lastIndexOf("/") + 1; return `${p.slice(0, i)}{${p.slice(i).split(".")[0]},${q[0]}}.${ext()}`; },
  "{,x}": () => { const p = pick(files); const dot = p.lastIndexOf("."); return `${p.slice(0, dot)}{,.test}${p.slice(dot)}`; },
  "{a,b}{,x}": () => { const p = pick(files); const dot = p.lastIndexOf("."); const i = p.lastIndexOf("/") + 1; const part = () => pick(["test", "spec", "logic", "browser.test"]); return random() < 0.5 ? `*.{${part()},${part()}}.ts{,x}` : `${p.slice(0, i)}{${p.slice(i, dot)},other}{,.test}${p.slice(dot)}`; },
  "{,.{a,b}}": () => { const p = pick(files); const dot = p.lastIndexOf("."); return `${p.slice(0, dot)}${pick(["{,.{test,logic}}", "{.{test,logic},}"])}${p.slice(dot)}`; },
  "word and glob": () => `${piece().split("/").at(-1).slice(0, 5)} ${starred(piece())}`,
  "exclusion": () => `${random() < 0.5 ? `${piece().split("/").at(-1).slice(0, 4)} ` : ""}!${pick([() => starred(piece()), () => `*.${ext()}`, () => `${pick(files).split("/")[0]}/*`, () => `*${piece().split("/").at(-1).slice(0, 4)}*`])()}`,
  "short exclusion": () => `${random() < 0.5 ? "src " : ""}!${pick(["a*", ".*", "*s", "*.", "?*", "*", "s?*", "*.t"])}`,
  "slash at the end": () => `${starred(pick(files).split("/").slice(0, -1).slice(-2).join("/") || "src")}/`,
  "stray signs": () => { const g = starred(piece()); const at = Math.floor(random() * (g.length + 1)); return g.slice(0, at) + pick([",", "}", "{", "[", "]", "\\", "!", "~", "+", "(", ")", "@(", "|", " "]) + g.slice(at); },
  "no wildcard": () => piece(),
  "./ in front": () => `${random() < 0.6 ? `${piece().split("/").at(-1).slice(0, 4)} ` : ""}${random() < 0.4 ? "!" : ""}./${pick([() => starred(piece()), () => `*.${ext()}`, () => `${pick(files).split("/")[0]}/*`, () => `${pick(files).split("/")[0]}/**/*.{${ext()},${ext()}}`, () => `${pick(files).split("/")[0]}/{${piece().split("/").at(-1)},*.${ext()}}`, () => piece()])()}`,
};
const names = Object.keys(kinds);
const out = openSync(output, "w");
const rows = await Effect.runPromise(Effect.gen(function* () {
  const entries = yield* WorkspaceEntries.WorkspaceEntries;
  const rows = [];
  for (let i = 0; i < Number(countText); i++) {
    const name = names[i % names.length];
    const query = kinds[name]().slice(0, 256).trim();
    if (!query) continue;
    const row = { name, query, ms: 0 };
    for (const kind of ["file", "directory", undefined]) {
      const began = performance.now();
      const result = yield* entries.search({ cwd, query, limit: 24_000, ...(kind ? { kind } : {}) });
      row.ms = Math.max(row.ms, performance.now() - began);
      row[kind ?? "both"] = result.entries.map((entry) => entry.path).sort();
      if (result.truncated) row.truncated = true;
    }
    writeSync(out, `${JSON.stringify(row)}\n`);
    rows.push({ ms: row.ms, truncated: row.truncated });
  }
  return rows;
}).pipe(Effect.scoped, Effect.provide(layer)));
closeSync(out);
const times = rows.map((row) => row.ms).sort((x, y) => x - y);
console.log(`${rows.length} queries, median ${times[times.length >> 1].toFixed(1)} ms, slowest ${times.at(-1).toFixed(0)} ms, cut short ${rows.filter((row) => row.truncated).length}`);
process.exit(0);
