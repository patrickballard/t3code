// node rank.mjs <install> <tree> <seed> <count>: ordered results of plain searches, as T3's picker asks for them.
import { createRequire } from "node:module"; import { pathToFileURL } from "node:url"; import fs from "node:fs"; import path from "node:path";
const [install, tree, seedText, countText] = process.argv.slice(2);
const require = createRequire(`${install}/package.json`);
const { FileFinder } = await import(pathToFileURL(require.resolve("@ff-labs/fff-node").replace("index.cjs", "index.js")).href);
let seed = Number(seedText); const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); const pick = (a) => a[Math.floor(random() * a.length)];
const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === ".git" || e.name === "node_modules") continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(path.relative(tree, p)); } }; walk(tree); files.sort();
const kinds = {
  prefix: () => path.basename(pick(files)).toLowerCase().slice(0, 3 + Math.floor(random() * 6)),
  name: () => path.basename(pick(files)),
  words: () => { const p = pick(files).toLowerCase().split(/[/._-]/).filter((w) => w.length > 2); return `${pick(p)} ${pick(p)}`; },
  path: () => { const p = pick(files).split("/"); return p.slice(Math.max(0, p.length - 2)).join("/"); },
  initials: () => path.basename(pick(files)).replace(/\.[^.]*$/, "").split(/(?=[A-Z])|[-_.]/).map((w) => w.slice(0, 2)).join("").toLowerCase().slice(0, 8),
  typo: () => { const n = path.basename(pick(files)).toLowerCase().replace(/\.[^.]*$/, ""); const at = Math.floor(random() * Math.max(1, n.length - 1)); return n.slice(0, at) + n.slice(at + 1); },
};
const created = FileFinder.create({ basePath: tree, disableMmapCache: true, disableContentIndexing: true, aiMode: false }); if (!created.ok) throw new Error(created.error);
const finder = created.value; await finder.waitForScan(15_000); await new Promise((r) => setTimeout(r, 1500));
const out = [];
for (let i = 0; i < Number(countText); i++) {
  const kind = Object.keys(kinds)[i % 6]; const query = kinds[kind](); if (!query.trim()) { out.push(null); continue; }
  const begin = performance.now(); const r = finder.mixedSearch(query, { pageSize: 100 }); const ms = performance.now() - begin;
  out.push({ kind, query, ms, total: r.ok ? r.value.totalMatched : -1, list: r.ok ? r.value.items.map((x, n) => [x.item.relativePath, r.value.scores[n]?.total]) : [r.error] });
}
console.log(JSON.stringify(out)); finder.destroy(); process.exit(0);
