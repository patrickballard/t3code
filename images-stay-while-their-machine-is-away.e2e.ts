/// <reference lib="dom" />
// oxlint-disable effecttsgo/node-builtin-import -- The scenario starts a local ACP fixture behind a relay it can cut.
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import type { Browser } from "@e2e-dev/web";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { environmentId, makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

// The first prompt ends at once. The second asks a question and keeps its turn open after the
// answer, so the next message waits in the queue.
const ACP = `
import { createInterface } from "node:readline";

const sessionId = "chart-session";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
let prompts = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined || method === undefined) continue;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } }, authMethods: [],
      agentInfo: { name: "Chart fixture", version: "1.0.0" } } });
  } else if (method === "session/new") {
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt" && ++prompts === 1) {
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Ready." } } } });
    send({ id, result: { stopReason: "end_turn" } });
  } else if (method === "session/prompt") {
    send({
      id: "ask",
      method: "elicitation/create",
      params: {
        sessionId,
        mode: "form",
        message: "Which chart do you compare it with?",
        requestedSchema: {
          type: "object",
          properties: { answer: { type: "string", title: "Which chart do you compare it with?" } },
          required: ["answer"],
        },
      },
    });
  } else {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
}
`;

/** Passes connections on to `target` until it is cut. The address stays the same when restored. */
const startRelay = async (target: string) => {
  const sockets = new Set<NodeNet.Socket>();
  const relay = NodeNet.createServer((client) => {
    const server = NodeNet.connect(Number(new URL(target).port), "127.0.0.1");
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        server.destroy();
      });
    }
    client.pipe(server).pipe(client);
  });
  const listen = (port: number) =>
    new Promise<void>((resolve) => relay.listen(port, "127.0.0.1", resolve));
  await listen(0);
  const { port } = relay.address() as NodeNet.AddressInfo;
  return {
    host: `http://127.0.0.1:${port}`,
    cut: () => {
      relay.close();
      for (const socket of sockets) socket.destroy();
    },
    restore: () => listen(port),
  };
};

/** Pastes a drawn chart into the composer, the way a copied image arrives. */
const pasteChart = (browser: Browser, name: string, color: string) =>
  browser.evaluate(
    async ({ name, color }) => {
      const canvas = new OffscreenCanvas(600, 300);
      const draw = canvas.getContext("2d")!;
      draw.fillStyle = "#102238";
      draw.fillRect(0, 0, 600, 300);
      draw.fillStyle = color;
      [90, 150, 110, 200, 240].forEach((height, index) =>
        draw.fillRect(50 + index * 105, 280 - height, 75, height),
      );
      const clipboardData = new DataTransfer();
      const png = await canvas.convertToBlob({ type: "image/png" });
      clipboardData.items.add(new File([png], name, { type: "image/png" }));
      document
        .querySelector('[contenteditable="true"]')!
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
    },
    { name, color },
  );

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

test(
  "Images in messages stay visible while their machine is away",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("demo");
    const server = startSecondServer(app.baseUrl ?? "");
    let cut = () => {};
    try {
      const { host, token } = await server.ready;
      const relay = await startRelay(host);
      cut = relay.cut;
      const { state, cli } = makeState(SECOND_HOME);
      const project = await state.project("reports", { "chart-agent.mjs": ACP });
      const instanceId = ProviderInstanceId.make("scenario-chart-agent");
      await runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(SECOND_HOME, host);
          yield* client["server.updateSettings"]({
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId,
              instance: {
                driver: ProviderDriverKind.make("acpRegistry"),
                displayName: "Chart fixture",
                enabled: true,
                config: {
                  source: "local",
                  commandPath: process.execPath,
                  commandArgs: [NodePath.join(project, "chart-agent.mjs")],
                },
              },
            },
          });
        }).pipe(Effect.scoped),
      );
      const started = await runPromise(
        cli([
          "thread",
          "start",
          project,
          "Start",
          "--title",
          "Weekly report",
          "--provider",
          instanceId,
          "--model",
          "default",
          "--wait",
          "--json",
        ]),
      );
      const { threadId } = JSON.parse(started.stdout) as { threadId: string };
      const link = `/${await runPromise(environmentId(host))}/${threadId}`;

      await t3.open("/settings/connections", { followUpBehavior: "queue" });
      await screen.getByRole("button", "List", { exact: true }).tap();
      await screen.getByRole("button", "Add environment").tap();
      const pairing = screen.getByRole("dialog");
      await pairing.getByPlaceholder("backend.example.com").fill(relay.host);
      await pairing.getByPlaceholder("PAIRCODE").fill(token);
      await pairing.getByRole("button", "Add environment").tap();
      await screen.getByRole("button", "More actions for Scenario").waitFor({ timeout: 60_000 });

      await t3.open(link);
      const composer = screen.getByRole("textbox");
      const send = async (text: string, name: string, color: string) => {
        await composer.fill(text);
        await pasteChart(browser, name, color);
        // The image is ready to send once its preview opens.
        await browser
          .locator(`[data-chat-composer-form="true"] button[aria-label$="${name}"]:enabled`)
          .first()
          .waitFor({ timeout: 30_000 });
        await pause(1_000);
        await composer.press("Enter");
        await expect(composer).toHaveText("");
      };
      const question = browser.locator("[data-pending-user-input-toggle]");
      await send("Here is this week's chart. ", "sent.png", "#14d6ab");
      await question.first().waitFor({ timeout: 60_000 });
      await send("With last week's. ", "answer.png", "#ffb020");
      await question.first().waitFor({ state: "hidden", timeout: 30_000 });
      await send("Then look at this one too. ", "queued.png", "#7aa2ff");
      await browser
        .locator('[data-thread-queue="true"] img[alt="queued.png"]')
        .waitFor({ timeout: 30_000 });
      await pause(5_000);

      // Opened again, every image is the server's copy and not the pasted one.
      await t3.open(link);
      await screen.getByText("Which chart do you compare it with?").first().tap();
      const images = async () => ({
        ...(await browser.evaluate(() => ({
          ...Object.fromEntries(
            ["sent", "answer", "queued"].map((name) => [
              name,
              [...document.querySelectorAll<HTMLImageElement>(`img[alt="${name}.png"]`)].some(
                (image) => image.complete && image.naturalWidth > 0 && image.offsetWidth > 0,
              ),
            ]),
          ),
          answerLink: [...document.querySelectorAll("a[href]")].some(
            (link) =>
              link.textContent === "answer.png" ||
              link.querySelector('img[alt="answer.png"]') !== null,
          ),
        }))),
      });
      const all = { sent: true, answer: true, queued: true, answerLink: true };
      // The link has to load from the machine, so it waits for it.
      const kept = { ...all, answerLink: false };
      await expect.poll(images, { timeout: 30_000 }).toEqual(all);
      await pause(2_000);
      await app.screenshot("1-connected");

      relay.cut();
      const away = screen.getByText(/^Scenario is (reconnecting|offline)$/);
      await away.waitFor({ timeout: 30_000 });
      await pause(4_000);
      const reconnecting = await images();
      await app.screenshot("2-reconnecting");

      await browser.evaluate(() => window.dispatchEvent(new Event("offline")));
      await pause(4_000);
      const offline = await images();
      await app.screenshot("3-device-offline");

      await relay.restore();
      await browser.evaluate(() => window.dispatchEvent(new Event("online")));
      await away.waitFor({ state: "hidden", timeout: 60_000 });
      await pause(4_000);
      const connectedAgain = await images();
      await app.screenshot("4-connected-again");

      console.log(`IMAGES ${JSON.stringify({ reconnecting, offline, connectedAgain })}`);
      expect({ reconnecting, offline, connectedAgain }).toEqual({
        reconnecting: kept,
        offline: kept,
        connectedAgain: all,
      });
    } finally {
      cut();
      await server.stop();
    }
  },
);
