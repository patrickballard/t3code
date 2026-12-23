// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The scenario stands in for the model and for a second Claude process.
import { randomUUID } from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

const MODEL = "claude-haiku-4-5";
const REPLY = "All done.";
const NOTICE = "T3 could not confirm Claude bypass permissions here";
const THREADS = 8;

/** Answers every request of the real Claude CLI with the same short text. */
const serveModel = async () => {
  const server = NodeHttp.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const json = (status: number, value: unknown) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (!request.url?.startsWith("/v1/messages")) {
      return json(404, { type: "error", error: { type: "not_found_error", message: "none" } });
    }
    if (request.url.includes("count_tokens")) return json(200, { input_tokens: 10 });
    const body = JSON.parse(raw || "{}") as { model?: string; stream?: boolean };
    // T3 Code stores messages by this ID, so every answer needs its own.
    const id = `msg_${randomUUID()}`;
    const message = { id, type: "message", role: "assistant", model: body.model };
    const usage = { input_tokens: 10, output_tokens: 3 };
    if (body.stream !== true) {
      const content = [{ type: "text", text: REPLY }];
      return json(200, {
        ...message,
        content,
        stop_reason: "end_turn",
        stop_sequence: null,
        usage,
      });
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [type, data] of [
      ["message_start", { message: { ...message, content: [], stop_reason: null, usage } }],
      ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { index: 0, delta: { type: "text_delta", text: REPLY } }],
      ["content_block_stop", { index: 0 }],
      ["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage }],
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

test(
  "A thread keeps Full access when another Claude process rewrites its settings",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("demo");
    const claudeHome = NodePath.join(NodePath.dirname(project), "claude-home");
    const remoteSettings = NodePath.join(claudeHome, "remote-settings.json");
    await NodeFSP.mkdir(claudeHome, { recursive: true });
    await NodeFSP.writeFile(remoteSettings, "{}");
    const { server, url } = await serveModel();
    const settingsPath = NodePath.join(T3_HOME, "userdata/settings.json");
    const originalSettings = await NodeFSP.readFile(settingsPath, "utf8");
    const settings = JSON.parse(originalSettings);
    settings.providerInstances["claude-team"] = {
      driver: "claudeAgent",
      displayName: "Claude team",
      enabled: true,
      environment: Object.entries({
        ANTHROPIC_BASE_URL: url,
        ANTHROPIC_API_KEY: "sk-scenario",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      }).map(([name, value]) => ({ name, value })),
      config: { homePath: claudeHome },
    };
    const { cli } = makeState(T3_HOME);
    const start = async (title: string) => {
      const args = ["thread", "start", project, "Reply with one line.", "--title", title];
      const target = ["--provider", "claude-team", "--model", MODEL, "--wait", "--json"];
      const started = await runPromise(cli([...args, ...target], [0, 1, 2]));
      if (!started.stdout.includes("threadId")) return undefined;
      return (JSON.parse(started.stdout) as { threadId: string }).threadId;
    };

    let rewriting = false;
    let rewriter = Promise.resolve();
    try {
      await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));
      // The server reads its settings and asks the new instance for its models first.
      let control: string | undefined;
      for (let attempt = 0; attempt < 30 && control === undefined; attempt++) {
        control = await start("Nobody rewrites the file");
        if (control === undefined) await sleep(1_000);
      }
      if (control === undefined) throw new Error("Claude did not start.");

      // What a Claude process that starts does: open with "w", write, flush, close. It is empty
      // for longer here, so that the threads meet the gap.
      rewriting = true;
      rewriter = (async () => {
        while (rewriting) {
          const file = await NodeFSP.open(remoteSettings, "w");
          await sleep(45);
          await file.writeFile("{}");
          await file.sync();
          await file.close();
          await sleep(55);
        }
      })();
      const threads: Array<string> = [];
      for (let index = 1; index <= THREADS; index++) {
        const threadId = await start(`Thread ${index}`);
        if (threadId === undefined) throw new Error(`Thread ${index} did not start.`);
        threads.push(threadId);
      }
      rewriting = false;
      await rewriter;

      const lost: Array<string> = [];
      for (const [index, threadId] of [control, ...threads].entries()) {
        await t3.open({ threadId });
        await screen.getByText(REPLY, { exact: true }).waitFor({ timeout: 60_000 });
        await screen.getByText("Syncing messages", { exact: false }).waitFor({ state: "hidden" });
        if (await screen.getByText(NOTICE, { exact: false }).isVisible()) {
          lost.push(index === 0 ? "control" : `Thread ${index}`);
          if (lost.length === 1) await app.screenshot("approval-checks");
        }
      }
      if (lost.length === 0) await app.screenshot("full-access");
      console.log(
        `Threads that lost Full access: ${lost.length} of ${THREADS} (${lost.join(", ")})`,
      );
      expect(lost).toEqual([]);
    } finally {
      rewriting = false;
      await rewriter;
      await NodeFSP.writeFile(settingsPath, originalSettings);
      server.closeAllConnections();
      server.close();
    }
  },
);
