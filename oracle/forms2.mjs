// forms2.mjs <sdk> <cli> <work> <mode> <out.json>: one fresh CLI per rule; which tools does Claude refuse (deny) or ask about (ask)?
import { writeFileSync, readFileSync } from "node:fs";
import { open, verdict } from "./oracle.mjs";
const out = process.argv[6];
const servers = { probe: ["refresh_weather", "delete_page", "x__refresh"], other: ["refresh_weather", "list_things"], "Fancy Server.v2": ["get.item", "Get_Item2"], under__score: ["c__d", "c"] };
const tools = ["mcp__probe__refresh_weather", "mcp__probe__delete_page", "mcp__probe__x__refresh", "mcp__other__refresh_weather", "mcp__other__list_things", "mcp__Fancy_Server_v2__get_item", "mcp__Fancy_Server_v2__Get_Item2", "mcp__under__score__c__d", "mcp__under__score__c"];
const rules = JSON.parse(readFileSync(new URL("./rules.json", import.meta.url), "utf8"));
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
