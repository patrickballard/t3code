import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

// Scratch: an edit made during the reply, with no tool call behind it, must still be listed.
test("An edit made during the reply stays in the turn", WEB, async ({ t3, app, browser, screen }) => {
  const project = await t3.project("demo", { "notes.txt": "Original\n", "during.txt": "Original\n" });
  const thread = await t3.thread({
    project,
    title: "Work for a while",
    messages: ["First"],
    model: "showcase",
  });
  await t3.open(thread);
  await screen.getByRole("button", "Toggle right panel").tap();
  await screen.getByText("Diff", { exact: true }).tap();
  const scope = screen.getByRole("button", /^Diff scope:/);
  await scope.tap();
  await screen.getByRole("menuitemradio", "Latest turn", { exact: true }).waitFor();
  await browser.keyboard.press("Escape");

  await runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { cli } = makeState(T3_HOME);
      yield* fs.writeFileString(`${project}/notes.txt`, "Edited by someone else\n");
      yield* cli(["thread", "send", thread.threadId, "Second"]);
      yield* Effect.sleep("1 second");
      yield* fs.writeFileString(`${project}/during.txt`, "Edited during the reply\n");
    }),
  );
  await scope.tap();
  await screen.getByRole("menuitem", "Turn", { exact: true }).tap();
  await screen.getByRole("menuitemradio", /^Turn 2\b/).tap({ timeout: 60_000 });
  await screen.getByRole("button", "Diff scope: Latest turn", { exact: true }).waitFor();
  await screen.getByRole("button", /^(Expand|Collapse) (during|notes)\.txt$/).first().waitFor();
  await app.screenshot("turn-with-an-edit-during-the-reply");
  await expect(screen.getByRole("button", /^(Expand|Collapse) during\.txt$/)).toBeVisible();
});
