// A model that always answers "Done." so the real Codex CLI can run without an account.
// node model-stand-in.mjs <port> <milliseconds before it answers>
import { createServer } from "node:http";
let count = 0;
createServer((request, response) => {
  request.resume();
  request.on("end", async () => {
    if (request.method !== "POST") return response.writeHead(200, { "content-type": "application/json" }).end('{"data":[],"models":[]}');
    const id = `resp_${++count}`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, more) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    send("response.created", { response: { id } });
    await new Promise((resolve) => setTimeout(resolve, Number(process.argv[3] ?? 0)));
    send("response.output_item.done", { output_index: 0, item: { type: "message", id: `msg_${count}`, role: "assistant", content: [{ type: "output_text", text: `Reply ${count}.` }] } });
    send("response.completed", { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
    response.end();
  });
}).listen(Number(process.argv[2]), "127.0.0.1");
