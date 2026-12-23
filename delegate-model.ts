// Stands in for the model behind the real Claude CLI. The parent asks for two reviews and uses the same
// clientRequestId for both; each child answers for the page it was given.
import { randomUUID } from "node:crypto";
import * as NodeHttp from "node:http";

export const PROMPT = "Have the login page and the checkout page reviewed.";
const LOGIN = "The login page is fine.";
const CHECKOUT = "The checkout page has a broken Pay button.";
const DELEGATE = "mcp__t3-code__delegate_task";

type Message = { role: string; content: string | Array<Record<string, unknown>> };
type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; name: string; input: Record<string, unknown> };

const review = (page: string, clientRequestId: string): Block => ({
  type: "tool_use",
  name: DELEGATE,
  input: { task: `Review the ${page} page.`, title: `Review ${page}`, mode: "wait", clientRequestId },
});

/** What this conversation's model says next. */
const next = (messages: Array<Message>): Block => {
  const all = JSON.stringify(messages);
  if (!all.includes(PROMPT)) {
    return { type: "text", text: all.includes("Review the checkout page.") ? CHECKOUT : LOGIN };
  }
  const results = messages.flatMap(({ content }) =>
    typeof content === "string" ? [] : content.filter((block) => block.type === "tool_result"),
  );
  if (results.length === 0) return review("login", "review-1");
  if (results.length === 1) return review("checkout", "review-1");
  const last = JSON.stringify(results.at(-1));
  if (last.includes("already used for a different task")) return review("checkout", "review-2");
  const told = [LOGIN, CHECKOUT].find((line) => last.includes(line)) ?? last.slice(0, 200);
  return { type: "text", text: `Result of the checkout review: ${told}` };
};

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
      messages?: Array<Message>;
      tools?: Array<{ name?: string }>;
    };
    const canDelegate = body.tools?.some((tool) => tool.name === DELEGATE) === true;
    const block: Block = canDelegate ? next(body.messages ?? []) : { type: "text", text: "Reviews" };
    const stopReason = block.type === "tool_use" ? "tool_use" : "end_turn";
    const named =
      block.type === "tool_use" ? { ...block, id: `toolu_${randomUUID().replaceAll("-", "")}` } : block;
    // T3 Code stores messages by this ID, so every answer needs its own.
    const id = `msg_${randomUUID()}`;
    const message = { id, type: "message", role: "assistant", model: body.model };
    const usage = { input_tokens: 10, output_tokens: 3 };
    if (body.stream !== true) {
      return json(200, { ...message, content: [named], stop_reason: stopReason, stop_sequence: null, usage });
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const [start, delta] =
      named.type === "tool_use"
        ? [{ ...named, input: {} }, { type: "input_json_delta", partial_json: JSON.stringify(named.input) }]
        : [{ type: "text", text: "" }, { type: "text_delta", text: named.text }];
    for (const [type, data] of [
      ["message_start", { message: { ...message, content: [], stop_reason: null, usage } }],
      ["content_block_start", { index: 0, content_block: start }],
      ["content_block_delta", { index: 0, delta }],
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
