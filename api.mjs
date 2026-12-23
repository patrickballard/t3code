// Stands in for api.anthropic.com on this machine only: one answer for the model, one for the managed settings.
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import * as https from "node:https";
const [certFile, keyFile, log] = process.argv.slice(2);
const REPLY = "All done.";
https.createServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  appendFileSync(log, `${new Date().toISOString()} ${request.method} ${request.url} if-none-match=${request.headers["if-none-match"] ?? "-"}\n`);
  const json = (status, value) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (request.url.startsWith("/api/claude_code/settings")) return json(200, { uuid: "00000000-0000-4000-8000-000000000000", checksum: "sha256:0", settings: {} });
  if (!request.url.startsWith("/v1/messages")) return json(404, { type: "error", error: { type: "not_found_error", message: "none" } });
  if (request.url.includes("count_tokens")) return json(200, { input_tokens: 10 });
  const body = JSON.parse(raw || "{}");
  const message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: body.model };
  const usage = { input_tokens: 10, output_tokens: 3 };
  if (body.stream !== true) return json(200, { ...message, content: [{ type: "text", text: REPLY }], stop_reason: "end_turn", stop_sequence: null, usage });
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const [type, data] of [
    ["message_start", { message: { ...message, content: [], stop_reason: null, usage } }],
    ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { index: 0, delta: { type: "text_delta", text: REPLY } }],
    ["content_block_stop", { index: 0 }],
    ["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage }],
    ["message_stop", {}],
  ]) response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  response.end();
}).listen(443, "127.0.0.1", () => console.log("listening"));
