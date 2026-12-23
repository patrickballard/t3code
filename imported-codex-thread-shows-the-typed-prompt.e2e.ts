import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const PROMPT = "Fix the login test";

// The import waits for a ready agent, so this CLI is signed in. One object answers every request.
const CODEX = `
import { createInterface } from "node:readline";
const result = {
  userAgent: "codex/0.180.0", codexHome: process.env.CODEX_HOME,
  platformFamily: "unix", platformOs: "linux",
  account: { type: "apiKey" }, requiresOpenaiAuth: true, data: [],
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id } = JSON.parse(line);
  if (id !== undefined) console.log(JSON.stringify({ id, result }));
}
`;

/** One prompt as Codex 0.180 saves it: labelled parts, an `item_completed` event and no `user_message`. */
const rollout = (cwd: string, session: string) => {
  const timestamp = "2026-12-23T10:00:00.000Z";
  const turn_id = "019b0000-0000-7000-8000-000000000002";
  const agents = `# AGENTS.md instructions for ${cwd}\n\n<INSTRUCTIONS>\nUse pnpm.\n</INSTRUCTIONS>`;
  const environment = `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>`;
  const message = (role: string, type: string, parts: Record<string, string>) => ({
    type: "message",
    role,
    content: Object.values(parts).map((text) => ({ type, text })),
    internal_chat_message_metadata_passthrough: { turn_id, content_item_kinds: Object.keys(parts) },
  });
  const item = { type: "UserMessage", id: "prompt", content: [{ type: "text", text: PROMPT }] };
  return [
    { type: "session_meta", payload: { id: session, cwd, history_mode: "paginated" } },
    {
      type: "response_item",
      payload: message("user", "input_text", {
        "agents_md.instructions": agents,
        "environments.environment_context": environment,
      }),
    },
    { type: "response_item", payload: message("user", "input_text", { "user.text": PROMPT }) },
    { type: "event_msg", payload: { type: "item_completed", thread_id: session, turn_id, item } },
    {
      type: "response_item",
      payload: message("assistant", "output_text", { unknown: "The test passes." }),
    },
  ].map((record, ordinal) => JSON.stringify({ timestamp, ordinal, ...record }));
};

test("Imported Codex threads show the typed prompt", WEB, async ({ t3, app, browser, screen }) => {
  const instanceId = ProviderInstanceId.make("codex-history");
  // A retry shares the server, which refuses a session it has imported before.
  const session = crypto.randomUUID();
  const folder = await runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // Not `t3.project`: the import skips folders inside the T3 home.
      const folder = yield* fs.makeTempDirectory({ prefix: "scenario-codex-import-" });
      const project = `${folder}/storefront`;
      const homePath = `${folder}/codex-home`;
      const sessions = `${homePath}/sessions/2026/12/23`;
      const file = `${sessions}/rollout-2026-12-23T10-00-00-${session}.jsonl`;
      yield* fs.makeDirectory(project);
      yield* fs.makeDirectory(sessions, { recursive: true });
      yield* fs.writeFileString(file, rollout(project, session).join("\n"));
      const { stdout } = yield* makeState(T3_HOME).cli(["project", "add", project]);
      const projectId = /Added project (\S+) /.exec(stdout)?.[1];
      if (!projectId) throw new Error("The fixture project was not added");
      t3.trackProject(projectId);
      const binaryPath = writeFakeCli({ directory: `${folder}/bin`, name: "codex", source: CODEX });
      const config = { setupMode: "existing", binaryPath, homePath };
      const instance = { driver: ProviderDriverKind.make("codex"), enabled: true, config };
      const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
      yield* client["server.updateSettings"]({
        patch: {},
        providerInstanceMutation: { operation: "upsert", instanceId, instance },
      });
      return folder;
    }).pipe(Effect.scoped),
  );
  try {
    await t3.open("/settings/projects");
    await screen.getByRole("link", "Open", { exact: true }).tap();
    await screen.getByRole("checkbox", /^Import projects and their threads/).tap();
    await screen.getByRole("button", "Import threads and start", { exact: true }).tap();
    await screen.getByText("Imported 1 thread", { exact: true }).waitFor();

    // An imported thread starts out settled, in a closed sidebar group.
    await t3.open({ threadId: `import:${instanceId}:${session}` });
    await browser.locator('[data-message-role="assistant"]').waitFor();
    await screen.getByText(/^Syncing messages/).waitFor({ state: "hidden" });
    await app.screenshot("imported-codex-thread");
    await expect(browser.locator("[data-user-message-body]")).toHaveText([PROMPT]);
    await expect(screen.getByText(/environment_context|AGENTS\.md instructions/)).toHaveCount(0);
  } finally {
    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
        yield* client["server.updateSettings"]({
          patch: {},
          providerInstanceMutation: { operation: "remove", instanceId },
        });
        yield* FileSystem.FileSystem.use((fs) => fs.remove(folder, { recursive: true }));
      }).pipe(Effect.scoped),
    );
  }
});
