// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The scenario stands in for the model.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { PROMPT, serveModel } from "./delegate-model.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

test(
  "A second delegated task under a used request ID does not get the first task's result",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("demo");
    const claudeHome = NodePath.join(NodePath.dirname(project), "claude-home");
    await NodeFSP.mkdir(claudeHome, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(claudeHome, ".claude.json"),
      JSON.stringify({ hasCompletedOnboarding: true }),
    );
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
    try {
      await NodeFSP.writeFile(settingsPath, JSON.stringify(settings));
      const args = ["thread", "start", project, PROMPT, "--title", "Two reviews"];
      const target = ["--provider", "claude-team", "--model", "claude-haiku-4-5"];
      let threadId: string | undefined;
      // The server reads its settings and asks the new instance for its models first.
      for (let attempt = 0; attempt < 30 && threadId === undefined; attempt++) {
        const started = await runPromise(cli([...args, ...target, "--wait", "--json"], [0, 1, 2]));
        if (started.stdout.includes("threadId")) threadId = JSON.parse(started.stdout).threadId;
        else await sleep(1_000);
      }
      if (threadId === undefined) throw new Error("Claude did not start.");
      await t3.open({ threadId });
      const answer = screen.getByText("Result of the checkout review:", { exact: false });
      await answer.waitFor({ timeout: 90_000 });
      await screen.getByText("Syncing messages", { exact: false }).waitFor({ state: "hidden" });
      await app.screenshot("two-reviews");
      const said = await answer.textContent();
      console.log("The agent says:", said);
      expect(said).toContain("broken Pay button");
    } finally {
      await NodeFSP.writeFile(settingsPath, originalSettings);
      server.closeAllConnections();
      server.close();
    }
  },
);
