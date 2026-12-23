// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The scenario stands in for the model.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { REPLY, serveModel } from "./metrics-model.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

const LOADED = "Peak 4.06%, now 0.25%";

test(
  "A card loads its data although Claude has rules for other tools",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const claudeHome = NodePath.join(NodePath.dirname(project), "claude-home");
    const log = NodePath.join(claudeHome, "calls.log");
    await NodeFSP.mkdir(claudeHome, { recursive: true });
    const write = (file: string, value: unknown) =>
      NodeFSP.writeFile(NodePath.join(claudeHome, file), JSON.stringify(value));
    const metrics = {
      type: "stdio",
      command: process.execPath,
      args: [fileURLToPath(new URL("./metrics-server.mjs", import.meta.url)), log],
    };
    await write(".claude.json", { hasCompletedOnboarding: true, mcpServers: { metrics } });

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
        ENABLE_TOOL_SEARCH: "false",
      }).map(([name, value]) => ({ name, value })),
      config: { homePath: claudeHome },
    };
    const { cli } = makeState(T3_HOME);
    const start = async (title: string) => {
      const args = ["thread", "start", project, "How is checkout-api doing?", "--title", title];
      const target = ["--provider", "claude-team", "--model", "claude-haiku-4-5"];
      const started = await runPromise(cli([...args, ...target, "--wait", "--json"], [0, 1, 2]));
      if (!started.stdout.includes("threadId")) return undefined;
      return (JSON.parse(started.stdout) as { threadId: string }).threadId;
    };
    const card = browser.frameLocator('iframe[title="metrics app"]');
    const status = card.getByRole("status");
    const dialog = screen.getByRole("alertdialog");
    /** What the card says once it has stopped loading, or that T3 asked first. */
    const outcome = async () => {
      for (let attempt = 0; attempt < 160; attempt++) {
        if (await dialog.isVisible()) return "T3 asked";
        if (await status.isVisible()) {
          const text = (await status.textContent()) ?? "";
          if (text !== "" && !text.startsWith("Loading")) return text;
        }
        await sleep(250);
      }
      return "still loading";
    };
    /** Starts a thread under these rules in Claude's settings, opens it and waits for the card. */
    const openCard = async (title: string, permissions: Record<string, Array<string>>) => {
      await write("settings.json", { permissions });
      await NodeFSP.writeFile(log, "");
      let threadId: string | undefined;
      // The server reads its settings and asks the new instance for its models first.
      for (let attempt = 0; attempt < 30 && threadId === undefined; attempt++) {
        threadId = await start(title);
        if (threadId === undefined) await sleep(1_000);
      }
      if (threadId === undefined) throw new Error("Claude did not start.");
      await t3.open({ threadId });
      await screen.getByText(REPLY, { exact: true }).waitFor({ timeout: 60_000 });
      return outcome();
    };
    const loads = async () =>
      (await NodeFSP.readFile(log, "utf8")).split("\n").filter((line) => line === "load_series")
        .length;
    const confirm = async () => {
      await dialog.getByRole("button", "Confirm").tap();
      await dialog.waitFor({ state: "hidden" });
      return outcome();
    };

    try {
      await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));

      const unrelated = await openCard("Rules for other tools", {
        deny: ["mcp__buildkite__create_build"],
        ask: ["mcp__github__merge_pull_request"],
      });
      if (unrelated === "T3 asked") {
        await app.screenshot("1-card-asks-by-itself");
        console.log("After Confirm the card says:", await confirm(), "| loads:", await loads());
        await app.screenshot("2-refused-after-confirm");
      } else {
        await app.screenshot("1-card-with-its-data");
      }
      expect(unrelated).toBe(LOADED);
      expect(await loads()).toBeGreaterThan(0);

      // A rule for the card's own tool still counts.
      expect(await openCard("Ask rule", { ask: ["mcp__metrics__load_*"] })).toBe("T3 asked");
      expect(await loads()).toBe(0);
      expect(await confirm()).toBe(LOADED);

      expect(await openCard("Deny rule", { deny: ["mcp__metrics__load_series"] })).toBe("T3 asked");
      const refused = await confirm();
      await app.screenshot("3-denied-tool-stays-denied");
      console.log("With a deny rule for the tool the card says:", refused);
      expect(refused).toContain("No data");
      expect(await loads()).toBe(0);
    } finally {
      await NodeFSP.writeFile(settingsPath, originalSettings);
      server.closeAllConnections();
      server.close();
    }
  },
);
