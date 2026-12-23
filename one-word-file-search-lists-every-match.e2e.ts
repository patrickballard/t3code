import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Searching files for one word like !thread lists every match",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo", {
      "src/components/Sidebar.tsx": "  if (!thread) return null;\n",
      "src/hooks/useThread.ts": "  const missing = !thread && !loading;\n",
      "src/threads/archive.ts": "  if (!thread || thread.archivedAt) return;\n",
      "src/threads/rename.ts": '  if (!thread) throw new Error("Thread not found");\n',
    });
    await t3.open(await t3.thread({ project, title: "Find the guards", messages: ["hi"] }));
    await screen.getByRole("textbox").waitFor();
    await browser.keyboard.press("ControlOrMeta+Shift+f");
    const search = screen.getByPlaceholder("Search in demo");
    // A filtered search waits for the index. Until then Git answers a single word.
    await search.fill("*.tsx return");
    await screen.getByText("1 result in 1 file", { exact: true }).waitFor();
    await search.fill("!thread");
    try {
      await expect(screen.getByText(/^\d+ results? in \d+ files?$/)).toHaveText(
        "4 results in 4 files",
      );
    } finally {
      await app.screenshot("one-word-search");
    }
  },
);
