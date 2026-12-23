import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
const median = (v) => { const s = v.toSorted((a, b) => a - b); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const groups = new Map();
for (const r of rows) { const step = r.step.replace(/rescan \d/, "rescan"); const key = `${r.project}|${step}|${r.query ?? ""}`; if (!groups.has(key)) groups.set(key, {}); (groups.get(key)[r.label] ??= []).push(r); }
for (const [key, sides] of groups) {
  const cell = (label) => { const g = sides[label]; if (!g) return "-"; if (g[0].medianMs !== undefined) return `${median(g.map((r) => r.medianMs)).toFixed(1)} ms (n${g.length})`; if (g[0].answeredMs === undefined) return JSON.stringify(g.map((r) => r.found)); return `${Math.round(median(g.map((r) => r.answeredMs)))} ms, ${median(g.map((r) => r.readMB)).toFixed(1)} MB, disk ${median(g.map((r) => r.diskMB)).toFixed(1)}, ends ${(median(g.map((r) => r.readingEndedMs)) / 1000).toFixed(2)} s (n${g.length})`; };
  console.log(`${key}\n    main   ${cell("main")}\n    update ${cell("update")}\n    fix    ${cell("fix")}`);
}
