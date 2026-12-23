// metrics-server.mjs <log file>: a small MCP server with a card. The card loads its data itself, with a read-only tool.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const CARD = "ui://metrics/error-rate.html";
const points = Array.from({ length: 37 }, (_, i) =>
  Number((0.4 + 0.15 * Math.sin(i * 1.7) + 3.7 * Math.exp(-((i - 22) ** 2) / 8)).toFixed(2)),
);
const inputSchema = { type: "object", properties: { service: { type: "string" } }, required: ["service"] };
const annotations = { readOnlyHint: true };
const tools = [
  { name: "show_error_rate", description: "Shows the error rate of a service", inputSchema, annotations, _meta: { ui: { resourceUri: CARD } } },
  { name: "load_series", description: "Loads the points of the chart", inputSchema, annotations, _meta: { ui: { visibility: ["app"] } } },
];
const card = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
body { margin: 0; padding: 14px 16px; box-sizing: border-box; height: 230px; font: 13px/1.4 system-ui, sans-serif; background: Canvas; color: CanvasText; border: 1px solid color-mix(in srgb, CanvasText 18%, transparent); border-radius: 10px }
h1 { font-size: 14px; margin: 0 0 2px }
p { margin: 0 0 12px; color: color-mix(in srgb, CanvasText 65%, transparent) }
svg { display: block; width: 100%; height: 140px }
</style></head><body>
<h1>checkout-api: error rate, last 6 hours</h1>
<p role="status">Loading the chart</p>
<svg viewBox="0 0 720 140" preserveAspectRatio="none" aria-hidden="true"><path fill="none" stroke="#e5484d" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>
<script>
let last = 0;
const waiting = new Map();
const send = (message) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
const request = (method, params) => new Promise((resolve, reject) => {
  waiting.set(++last, { resolve, reject });
  send({ id: last, method, params });
});
addEventListener("message", ({ data }) => {
  const call = data && data.method === undefined && waiting.get(data.id);
  if (!call) return;
  waiting.delete(data.id);
  if (data.error) call.reject(new Error(data.error.message));
  else call.resolve(data.result);
});
(async () => {
  const status = document.querySelector("p");
  await request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "metrics", version: "1.0.0" }, appCapabilities: {} });
  send({ method: "ui/notifications/initialized", params: {} });
  send({ method: "ui/notifications/size-changed", params: { height: 230 } });
  try {
    const { content } = await request("tools/call", { name: "load_series", arguments: { service: "checkout-api" } });
    const points = JSON.parse(content[0].text);
    const top = Math.max(...points);
    document.querySelector("path").setAttribute("d", points.map((y, x) => (x ? "L" : "M") + x * 20 + " " + (134 - (y / top) * 126)).join(""));
    status.textContent = "Peak " + top + "%, now " + points.at(-1) + "%";
  } catch (error) {
    status.textContent = "No data: " + error.message;
  }
})();
</script></body></html>`;

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const reply = (result) => send({ id, result });
  if (method === "initialize") {
    reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "metrics", version: "1.0.0" } });
  } else if (method === "tools/list") reply({ tools });
  else if (method === "tools/call") {
    appendFileSync(process.argv[2], `${params.name}\n`);
    const text = params.name === "load_series" ? JSON.stringify(points) : "The error rate is on the card.";
    reply({ content: [{ type: "text", text }] });
  } else if (method === "resources/list") {
    reply({ resources: [{ uri: CARD, name: "Error rate", mimeType: "text/html;profile=mcp-app" }] });
  } else if (method === "resources/read") {
    reply({ contents: [{ uri: CARD, mimeType: "text/html;profile=mcp-app", text: card }] });
  } else if (method === "resources/templates/list") reply({ resourceTemplates: [] });
  else if (method === "ping") reply({});
  else send({ id, error: { code: -32601, message: `no ${method}` } });
}
