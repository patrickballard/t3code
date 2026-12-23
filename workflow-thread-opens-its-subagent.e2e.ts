import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { APP_DIR, T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const definitionFor = (
  project: string,
) => `export default T3.workflow("review-app", { version: 1, payload: Schema.Struct({}) },
  Effect.fn(function* () {
    yield* T3.agent("Review", {
      brief: "Review the app. Start with [app.ts](./src/app.ts) in [src](./src/).",
      project: ${JSON.stringify(project)},
      model: { instanceId: "devReplay", model: "subagents" },
    });
  }));
`;

test(
  "A subagent opens from an agent's thread in a workflow run",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const instanceId = ProviderInstanceId.make("devReplay");
    const client = <A, E>(
      use: (rpc: Effect.Success<ReturnType<typeof rpcClient>>) => Effect.Effect<A, E>,
    ) => runPromise(rpcClient(T3_HOME, app.baseUrl ?? "").pipe(Effect.flatMap(use), Effect.scoped));
    const { definition, agent } = await runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        return {
          definition: path.join(T3_HOME, "workflows", "review-app.ts"),
          agent: path.join(APP_DIR, "apps/server/scripts/dev-replay-agent.ts"),
        };
      }),
    );
    const original = await client((rpc) =>
      rpc["server.getSettings"]({}).pipe(
        Effect.map((settings) => settings.providerInstances[instanceId]!),
      ),
    );
    const configure = (instance: typeof original, workflowsEnabled: boolean) =>
      client((rpc) =>
        Effect.andThen(
          rpc["server.updateSettings"]({
            patch: {},
            providerInstanceMutation: { operation: "upsert", instanceId, instance },
          }),
          rpc["server.updateSettings"]({ patch: { workflowsEnabled } }),
        ),
      );

    try {
      const project = await t3.project("demo", { "src/app.ts": "export const app = 1;\n" });
      await runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* fs.makeDirectory((yield* Path.Path).dirname(definition), { recursive: true });
          yield* fs.writeFileString(definition, definitionFor(project));
        }),
      );
      // Only the second version of the protocol reports subagents.
      await configure(
        {
          ...original,
          config: {
            source: "local",
            commandPath: process.execPath,
            commandArgs: [agent, "--acp-v2"],
          },
        },
        true,
      );
      // A key names one run for good, so a second attempt needs its own.
      const key = new Date().toISOString().slice(11, 19);
      const started = await runPromise(
        makeState(T3_HOME).cli(["workflow", "start", "review-app", "--key", key, "--json"]),
      );
      const { run } = JSON.parse(started.stdout);
      await t3.open(`/workflows?run=${run.runId}`);
      await screen.getByRole("button", /^(Watch live|Transcript)/).tap();
      // The rows fold away once the turn ends.
      await screen.getByText(/^Four agents reported back/).waitFor();
      const backToRun = screen.getByRole("button", /^Back to run/);
      // A file opens in a dialog, which hands it to the panel. Only the thread's own page shows that.
      await screen.getByRole("link", /^app\.ts/).tap();
      await screen.getByRole("button", "Open in panel").tap();
      await screen.getByRole("button", "Close app.ts", { exact: true }).waitFor();
      await app.screenshot("file-in-panel");
      await browser.back();
      await backToRun.waitFor();
      await screen.getByRole("button", /^Worked for/).tap();
      const subagent = screen.getByRole("button", "Open Review the API routes");
      await subagent.waitFor();
      await app.screenshot("agent-thread-in-its-run");
      await subagent.tap();
      await app.screenshot("after-click-on-subagent");
      await expect(screen.getByText("Review src/api for unchecked inputs")).toBeVisible();
      await app.screenshot("subagent-open");
      await browser.back();
      await backToRun.waitFor();
      await screen.getByRole("link", /^src/).tap();
      await backToRun.waitFor({ state: "hidden" });
      await app.screenshot("folder-open");
    } finally {
      await configure(original, false);
      await runPromise(
        Effect.gen(function* () {
          yield* (yield* FileSystem.FileSystem).remove(definition, { force: true });
        }),
      );
    }
  },
);
