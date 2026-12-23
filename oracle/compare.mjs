// compare.mjs <ClaudeAdapter.ts> <mcpApp.ts> <verdict files...>: runs T3's own rule check, cut out of the adapter, against the real CLI's verdicts.
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
const [adapter, shared, ...files] = process.argv.slice(2);
const source = readFileSync(adapter, "utf8");
const cut = (name, text = source) => { const at = text.indexOf(`function ${name}(`); if (at < 0) return ""; return text.slice(at, text.indexOf("\n}\n", at) + 3); };
const sharedText = readFileSync(shared, "utf8");
const parts = [sharedText.match(/export const claudeMcpToolNamePart = .*;/)[0].replace("export ", ""), cut("claudeMcpToolPrefix", sharedText), cut("claudeMcpToolName", sharedText), cut("claudeWildcardMatcher"), cut("claudeMcpRuleCheck"), cut("claudeRulesMayCoverMcpTools")];
const file = `${mkdtempSync(`${tmpdir()}/rules-`)}/rules.mjs`;
const isFix = source.includes("function claudeMcpRuleCheck(");
writeFileSync(file, `${stripTypeScriptTypes(parts.join("\n"))}\nexport const covers = (rules, behaviors, server, tool, statuses) => ${isFix ? "claudeMcpRuleCheck(rules, behaviors, statuses, server)(tool)" : "claudeRulesMayCoverMcpTools(rules, behaviors)"};\nexport const toolName = claudeMcpToolName;`);
const { covers, toolName } = await import(pathToFileURL(file).href);
const total = { pairs: 0, claudeCovers: 0, missed: 0, falseAlarms: 0 }; const missed = new Set(), alarms = new Map();
for (const path of files) {
  const results = JSON.parse(readFileSync(path, "utf8"));
  const base = results.find((r) => r.behavior === null);
  const statuses = base.status.map(([name, status, tools]) => ({ name, status, tools: (tools ?? []).map((t) => ({ name: t })) }));
  for (const r of results) {
    if (!r.behavior || r.failed) continue;
    const rules = r.listed.map(([behavior, rule, notInEffect]) => ({ behavior, rule, ...(notInEffect ? { notInEffect: true } : {}) }));
    for (const { name: server, tools } of statuses) for (const { name: tool } of tools) {
      const full = toolName(server, tool);
      if (base.verdicts[full] !== "run") continue;
      const claude = r.verdicts[full] !== "run";
      const t3 = covers(rules, [r.behavior], server, tool, statuses);
      total.pairs++; if (claude) total.claudeCovers++;
      if (claude && !t3) { total.missed++; missed.add(`${r.behavior} ${r.rule} -> ${full}`); }
      if (!claude && t3) { total.falseAlarms++; alarms.set(r.rule, (alarms.get(r.rule) ?? new Set()).add(full.slice(5))); }
    }
  }
}
console.log(isFix ? "with the fix" : "main", JSON.stringify(total));
if (missed.size) { console.log("MISSED", [...missed]); process.exitCode = 1; }
if (total.pairs === 0) { console.log("nothing was compared"); process.exitCode = 1; }
if (process.env.SHOW) for (const [rule, tools] of alarms) console.log("  extra", rule, "->", [...tools].join(", "));
