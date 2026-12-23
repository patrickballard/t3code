/// <reference lib="dom" />
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { T3_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./t3.ts";

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** 2,000 text files of 50 KB, 100 MB in all. */
const FILES = Object.fromEntries(
  Array.from({ length: 2000 }, (_, index) => [
    `src/part-${index % 40}/file-${index}.ts`,
    `export const value${index} = "${"some text ".repeat(9)}";\n`.repeat(425),
  ]),
);

/** What the server process has read since it started, in MB (Linux only). */
const serverHasRead = () =>
  runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const runtime = yield* fs.readFileString(`${T3_HOME}/userdata/server-runtime.json`);
      const pid = Number(/"pid":\s*(\d+)/.exec(runtime)?.[1]);
      const io = yield* fs.readFileString(`/proc/${pid}/io`);
      return Number(/^rchar: (\d+)$/m.exec(io)?.[1]) / 1e6;
    }),
  );

/** The same, once the server has read less than 1 MB a second for five seconds. */
const serverHasReadWhenQuiet = async () => {
  let last = await serverHasRead();
  for (let quiet = 0; quiet < 5;) {
    await pause(1000);
    const next = await serverHasRead();
    quiet = next - last < 1 ? quiet + 1 : 0;
    last = next;
  }
  return last;
};

test(
  "A finished run does not read the whole project again",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo", FILES);
    const thread = await t3.thread({ project, title: "Read less", messages: ["Start"] });
    await t3.open(thread);
    const composer = screen.getByRole("textbox");
    await composer.tap();
    const atStart = await serverHasReadWhenQuiet();

    await browser.keyboard.type("@file-19");
    await expect
      .poll(() =>
        browser.evaluate(
          () => document.querySelectorAll('[data-composer-command-drawer] [role="option"]').length,
        ),
      )
      .toBeGreaterThan(3);
    await app.screenshot("file-names");
    const afterSearch = await serverHasReadWhenQuiet();

    await composer.fill("Go on");
    await composer.press("Enter");
    await screen.getByText("second fixture turn complete", { exact: false }).waitFor();
    const afterRun = await serverHasReadWhenQuiet();
    await app.screenshot("run-ended");

    const megabytes = {
      firstSearch: Math.round(afterSearch - atStart),
      run: Math.round(afterRun - afterSearch),
    };
    console.log(`READS ${JSON.stringify(megabytes)}`);
    // Kept in the report of a passing run too.
    await app.screenshot(`read-${megabytes.firstSearch}-MB-then-${megabytes.run}-MB`);
    expect(
      megabytes.run,
      `MB read while and after the run (${JSON.stringify(megabytes)})`,
    ).toBeLessThan(50);
  },
);
