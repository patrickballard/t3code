// Stands in for the model behind the real Claude CLI: it opens the card once, then answers with one line.
import { randomUUID } from "node:crypto";
import * as NodeHttp from "node:http";

export const CARD_TOOL = "mcp__metrics__show_error_rate";
export const REPLY = "Errors on checkout-api went up two hours ago and are back to normal.";

export const serveModel = async () => {
  const server = NodeHttp.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const json = (status: number, value: unknown) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (!request.url?.startsWith("/v1/messages")) {
      return json(404, { type: "error", error: { type: "not_found_error", message: "none" } });
    }
    if (request.url.includes("count_tokens")) return json(200, { input_tokens: 10 });
    const body = JSON.parse(raw || "{}") as {
      model?: string;
      stream?: boolean;
      messages?: Array<unknown>;
      tools?: Array<{ name?: string }>;
    };
    const opensCard =
      body.tools?.some((tool) => tool.name === CARD_TOOL) === true &&
      !JSON.stringify(body.messages).includes('"tool_result"');
    const input = { service: "checkout-api" };
    const block = opensCard
      ? { type: "tool_use", id: `toolu_${randomUUID().replaceAll("-", "")}`, name: CARD_TOOL }
      : { type: "text", text: REPLY };
    const stopReason = opensCard ? "tool_use" : "end_turn";
    // T3 Code stores messages by this ID, so every answer needs its own.
    const id = `msg_${randomUUID()}`;
    const message = { id, type: "message", role: "assistant", model: body.model };
    const usage = { input_tokens: 10, output_tokens: 3 };
    if (body.stream !== true) {
      const content = [opensCard ? { ...block, input } : block];
      return json(200, { ...message, content, stop_reason: stopReason, stop_sequence: null, usage });
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [type, data] of [
      ["message_start", { message: { ...message, content: [], stop_reason: null, usage } }],
      [
        "content_block_start",
        { index: 0, content_block: opensCard ? { ...block, input: {} } : { type: "text", text: "" } },
      ],
      [
        "content_block_delta",
        {
          index: 0,
          delta: opensCard
            ? { type: "input_json_delta", partial_json: JSON.stringify(input) }
            : { type: "text_delta", text: REPLY },
        },
      ],
      ["content_block_stop", { index: 0 }],
      ["message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage }],
      ["message_stop", {}],
    ] as const) {
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    }
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { server, url: `http://127.0.0.1:${address.port}` };
};
