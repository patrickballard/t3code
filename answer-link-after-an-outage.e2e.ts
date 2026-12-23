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
  "The link to an answer's file only gets an address from after the outage",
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
      await pause(3_000);

      // Opened again, every image is the server's copy and not the pasted one.
      await t3.open(link);
      await screen.getByText("Which chart do you compare it with?").first().tap();
      const images = browser.locator('a[href] img[alt="answer.png"]');
      await images.first().waitFor({ timeout: 30_000 });
      await pause(1_000);

      // Every address the link has had, with the time it got it.
      await browser.evaluate(() => {
        const read = () => {
          const link = [...document.querySelectorAll("a")].find(
            (a) => a.textContent === "answer.png" || a.querySelector('img[alt="answer.png"]'),
          );
          return link ? link.getAttribute("href") : "no link";
        };
        const log: Array<{ at: number; href: string | null }> = [];
        const add = () => {
          const href = read();
          if (log.length === 0 || log.at(-1)!.href !== href) log.push({ at: performance.now(), href });
        };
        Object.assign(window, { linkLog: log });
        add();
        new MutationObserver(add).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["href"],
        });
      });
      const away = screen.getByText(/^Scenario is (reconnecting|offline)$/);
      const seen = new Map<string, string>();
      const outage = async (deviceOffline: boolean) => {
        const from = await browser.evaluate(() => performance.now());
        relay.cut();
        await away.waitFor({ timeout: 30_000 });
        if (deviceOffline) {
          await browser.evaluate(() => window.dispatchEvent(new Event("offline")));
        }
        await pause(4_000);
        await relay.restore();
        if (deviceOffline) await browser.evaluate(() => window.dispatchEvent(new Event("online")));
        await away.waitFor({ state: "hidden", timeout: 60_000 });
        await pause(4_000);
        const log = await browser.evaluate(
          (from) =>
            (window as unknown as { linkLog: Array<{ at: number; href: string | null }> }).linkLog.filter(
              (entry) => entry.at >= from,
            ),
          from,
        );
        const before = new Set(seen.keys());
        const steps = log.map(({ at, href }, index) => {
          const next = log[index + 1];
          const time = next === undefined ? "stays" : `${Math.round(next.at - at)} ms`;
          if (href === null || href === "no link") return `${href ?? "empty"} (${time})`;
          const age = before.has(href) ? "old" : "new";
          if (!seen.has(href)) seen.set(href, "seen");
          return `${age} address (${time})`;
        });
        console.log(`LINK ${deviceOffline ? "device offline" : "connection cut"}: ${steps.join(" -> ")}`);
        return steps;
      };
      const first = await browser.evaluate(
        () => (window as unknown as { linkLog: Array<{ href: string | null }> }).linkLog[0]!.href,
      );
      seen.set(first!, "seen");
      await outage(false);
      const steps = await outage(true);
      await app.screenshot("connected-again");
      expect(steps.filter((step) => step.startsWith("old"))).toEqual([]);
      expect(steps.at(-1)).toBe("new address (stays)");
    } finally {
      cut();
      await server.stop();
    }
  },
);
