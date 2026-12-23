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
let asks = 0, refuses = 0;
for (const r of JSON.parse(readFileSync(files[0], "utf8"))) {
  const statuses = r.reported.map((name) => ({ name, status: "connected", tools: [] }));
  const rules = ["ask", "deny"].flatMap((behavior) => (r[behavior] ?? []).map((rule) => ({ behavior, rule })));
  const ask = covers(rules, ["ask", "deny"], r.card[0], r.card[1], statuses), refused = covers(rules, ["deny"], r.card[0], r.card[1], statuses);
  asks += ask; refuses += refused; console.log(`${isFix ? "fix " : "main"} ${r.who.padEnd(18)} ${ask ? "asks" : "runs"}${refused ? ", then refused" : ""}`);
}
console.log(isFix ? "with the fix:" : "main:", asks, "ask,", refuses, "are refused after Confirm");
