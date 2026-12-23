// forms2.mjs <sdk> <cli> <work> <mode> <out.json>: one fresh CLI per rule; which tools does Claude refuse (deny) or ask about (ask)?
import { writeFileSync, readFileSync } from "node:fs";
import { open, verdict } from "./oracle.mjs";
const out = process.argv[6];
const servers = { "plugin:foo:docs": ["delete_page", "read_page"], CamelCase: ["getItem"], "trail!": ["get", "put"], lead: ["_under", "plain"], "claude.ai Slack": ["send", "list"] };
const tools = ["mcp__plugin_foo_docs__delete_page", "mcp__plugin_foo_docs__read_page", "mcp__CamelCase__getItem", "mcp__trail___get", "mcp__trail___put", "mcp__lead___under", "mcp__lead__plain", "mcp__claude_ai_Slack__send", "mcp__claude_ai_Slack__list"];
const rules = JSON.parse(readFileSync(new URL("./rules-more.json", import.meta.url), "utf8"));
const jobs = [["(none)", null], ...rules.flatMap((rule) => [[rule, "deny"], [rule, "ask"]])];
const results = [];
const worker = async () => {
  for (;;) {
    const job = jobs.shift(); if (!job) return;
    const [rule, behavior] = job;
    let client;
    try {
      client = await open({ servers, permissions: behavior ? { [behavior]: [rule] } : {} });
      const status = await client.connected();
      const { state } = await client.request({ subtype: "list_permission_rules" });
      const verdicts = {};
      for (const tool of tools) { const v = await verdict(client, tool); verdicts[tool] = v.verdict; if (v.verdict === "refused" && !/has been denied/.test(v.text)) verdicts[tool] = `refused: ${v.text.slice(0, 110)}`; }
      results.push({ rule, behavior, verdicts, listed: state.rules.map((r) => [r.behavior, r.rule, r.notInEffect ?? false]), errors: (state.errors ?? []).map((e) => e.message ?? String(e)), status: status.map((s) => [s.name, s.status, s.tools?.map((t) => t.name)]) });
    } catch (error) { results.push({ rule, behavior, failed: String(error).slice(0, 300) }); }
    finally { client?.close(); }
  }
};
await Promise.all([worker(), worker(), worker()]);
writeFileSync(out, JSON.stringify(results, null, 1));
if (results.some((r) => r.failed)) process.exitCode = 1;
console.log("sessions", results.length, "failed", results.filter((r) => r.failed).length);
setTimeout(() => process.exit(process.exitCode ?? 0), 200);
