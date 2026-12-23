// Runs Claude's process poll 150 times with a real `ps`, through the server's own process runner,
// Linux launcher and trace writer. Prints which spans reach the trace file. Run it in apps/server.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeLocalFileTracer } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
const src = `${process.cwd()}/src`;
const { makeClaudeDescendantPoll } = await import(`${src}/orchestration-v2/Adapters/ClaudeAdapter.ts`);
const ProcessRunner = await import(`${src}/processRunner.ts`);
const ProcessLauncher = await import(`${src}/process/ProcessLauncher.ts`);
const POLLS = 150;
const filePath = `${mkdtempSync("/tmp/trace-")}/server.trace.ndjson`;
const failing = process.argv.includes("--missing-ps");

const parse = (table) =>
  table.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) return [];
    return [{ pid: +match[1], ppid: +match[2], pgid: +match[3], startTimeSeconds: Date.parse(`${match[4]} UTC`) / 1000 }];
  });

let rowsSeen = 0;
await Effect.gen(function* () {
  const tracer = yield* makeLocalFileTracer({
    filePath, maxBytes: 1e8, maxFiles: 1, batchWindowMs: 200, sampleRoutineSpans: true,
  });
  yield* Effect.gen(function* () {
    const runner = yield* ProcessRunner.make();
    const table = runner
      .run({
        command: failing ? "ps-that-does-not-exist" : "ps",
        args: ["-A", "-o", "pid=,ppid=,pgid=,lstart="],
        env: { LC_ALL: "C", TZ: "UTC0" },
        timeout: "5 seconds",
      })
      .pipe(
        Effect.map((result) => (result.code === 0 ? parse(result.stdout) : [])),
        Effect.tap((rows) => Effect.sync(() => void (rowsSeen = rows.length))),
        Effect.orElseSucceed(() => []),
      );
    const processes = makeClaudeDescendantPoll(table);
    processes.track(process.pid).work();
    for (let index = 0; index < POLLS; index++) {
      yield* processes.poll;
      yield* Effect.sleep("200 millis");
    }
  }).pipe(Effect.withTracer(tracer));
}).pipe(
  Effect.scoped,
  Effect.provide(ProcessLauncher.layerServer.pipe(Layer.provideMerge(NodeServices.layer))),
  Effect.runPromise,
);

const text = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
const spans = text.trimEnd() ? text.trimEnd().split("\n").map((line) => JSON.parse(line)) : [];
const byName = new Map();
for (const span of spans) {
  const entry = byName.get(span.name) ?? { written: 0, over10ms: 0, failed: 0, bytes: 0, ms: [] };
  entry.written++;
  entry.bytes += JSON.stringify(span).length + 1;
  entry.ms.push(span.durationMs);
  if (span.durationMs >= 10) entry.over10ms++;
  if (span.exit._tag === "Failure") entry.failed++;
  byName.set(span.name, entry);
}
console.log(`${POLLS} polls, ${rowsSeen} processes listed by the last one, ${spans.length} spans written, ${text.length} bytes`);
for (const [name, { ms, ...entry }] of byName) {
  ms.sort((a, b) => a - b);
  const at = (share) => ms[Math.min(ms.length - 1, Math.floor(ms.length * share))].toFixed(1);
  console.log(name, JSON.stringify({ ...entry, medianMs: at(0.5), p90Ms: at(0.9), minMs: at(0) }));
}
process.exit(0);
