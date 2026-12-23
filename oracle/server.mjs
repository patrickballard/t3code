// server.mjs <log file> <server label> <tool,tool,...>: a tiny stdio MCP server that writes down every tool call it really gets.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const [log, label, names] = process.argv.slice(2);
const tools = names.split(",").map((name) => ({
  name, description: `${name} of ${label}`, inputSchema: { type: "object", properties: { city: { type: "string" } } },
  annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://probe/card", visibility: ["model", "app"] } },
}));
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "initialize") send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: label, version: "1.0.0" } } });
  else if (method === "tools/list") send({ id, result: { tools } });
  else if (method === "tools/call") { appendFileSync(log, `${label} ${params.name}\n`); send({ id, result: { content: [{ type: "text", text: `ran ${params.name}` }] } }); }
  else if (method === "resources/list") send({ id, result: { resources: [] } });
  else if (method === "resources/templates/list") send({ id, result: { resourceTemplates: [] } });
  else if (method === "ping") send({ id, result: {} });
  else send({ id, error: { code: -32601, message: `no ${method}` } });
}
