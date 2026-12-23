// Runs the server's own DatabaseStorage service next to normal writes and measures both.
// In apps/server: node shrink.mjs build <base folder> <MB>
//                 node shrink.mjs run <base folder> <none|old|new> <seconds>     (REST sets the rest factor of "new")
//                 node shrink.mjs batches <base folder> <pages per batch> <seconds>
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

const [command, baseDir, third, fourth] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const sqlModule = await import("effect/sql/SqlClient").catch(() => import("effect/unstable/sql/SqlClient"));
const ServerConfig = await import(`${src}/config.ts`);
const ServerSettings = await import(`${src}/serverSettings.ts`);
const ProjectionMaintenance = await import(`${src}/orchestration-v2/ProjectionMaintenance.ts`);
const Sqlite = await import(`${src}/persistence/Sqlite.ts`).catch(() => import(`${src}/persistence/Layers/Sqlite.ts`));
const Activation = await import(`${src}/serverActivation.ts`);
const Storage = await import(`${src}/persistence/DatabaseStorage${command === "run" && third === "old" ? ".old" : ""}.ts`);

const layer = Storage.layer.pipe(
  // The service's own loops stay parked, so only the calls below shrink anything.
  Layer.provide(Layer.succeed(Activation.ServerActivation, Effect.never)),
  Layer.provide(ProjectionMaintenance.layer),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provideMerge(Sqlite.layerConfig),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
  Layer.provideMerge(NodeServices.layer),
);
const sleep = (ms) => Effect.promise(() => new Promise((resolve) => setTimeout(resolve, ms)));
const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
const round = (value) => Math.round(value * 10) / 10;

const pages = (sql) =>
  Effect.gen(function* () {
    const [count] = yield* sql`PRAGMA page_count`;
    const [free] = yield* sql`PRAGMA freelist_count`;
    const [size] = yield* sql`PRAGMA page_size`;
    return { count: count.page_count, free: free.freelist_count, size: size.page_size };
  });

const build = Effect.gen(function* () {
  const sql = yield* sqlModule.SqlClient;
  const megabytes = Number(third);
  yield* sql`CREATE TABLE bench_items (id INTEGER PRIMARY KEY, thread TEXT NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX bench_items_thread ON bench_items (thread, id)`;
  yield* sql`CREATE TABLE bench_events (sequence INTEGER PRIMARY KEY, thread TEXT NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX bench_events_thread ON bench_events (thread, sequence)`;
  yield* sql`CREATE TABLE bench_state (id INTEGER PRIMARY KEY, sequence INTEGER NOT NULL, body TEXT NOT NULL)`;
  yield* sql`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199) INSERT INTO bench_state SELECT i, 0, hex(randomblob(400)) FROM n`;
  // Rows like tool calls: most are small, three in ten fill 1 to 15 pages.
  let rows = 0;
  for (;;) {
    const { count, size } = yield* pages(sql);
    if ((count * size) / 1024 ** 2 >= megabytes) break;
    yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000) INSERT INTO bench_items (id, thread, body) SELECT ${rows} + i, 't' || (i % 400), hex(randomblob(CASE WHEN abs(random()) % 10 < 7 THEN 150 + abs(random()) % 1350 ELSE 2000 + abs(random()) % 28000 END)) FROM n`;
    rows += 4000;
  }
  for (let from = 0; from < rows; from += 20_000)
    yield* sql`DELETE FROM bench_items WHERE id > ${from} AND id <= ${from + 20_000} AND abs(random()) % 100 < 75`;
  yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
  const { count, free, size } = yield* pages(sql);
  const [mode] = yield* sql`PRAGMA auto_vacuum`;
  console.log(JSON.stringify({ built: true, rows, sizeMB: Math.round((count * size) / 1024 ** 2), freeMB: Math.round((free * size) / 1024 ** 2), pageSize: size, autoVacuum: mode.auto_vacuum }));
});

const run = Effect.gen(function* () {
  const sql = yield* sqlModule.SqlClient;
  const storage = yield* Storage.DatabaseStorage;
  const seconds = Number(fourth), waits = [], body = "x".repeat(1500), state = "y".repeat(800);
  let failed = 0;
  // 50 transactions a second on a fixed schedule: a write that is due waits its turn, and that wait counts.
  const write = (i, due) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO bench_events (thread, body) VALUES (${`t${i % 40}`}, ${body})`;
          yield* sql`UPDATE bench_state SET sequence = ${i}, body = ${state} WHERE id = ${i % 200}`;
        }),
      )
      .pipe(
        Effect.match({
          onSuccess: () => { if (due !== null) waits.push(performance.now() - due); },
          onFailure: (error) => { failed++; if (failed === 1) console.error(String(error)); },
        }),
      );
  const load = (ms, count) =>
    Effect.gen(function* () {
      const began = performance.now(), writes = [];
      for (let i = 0; i * 20 < ms; i++) {
        const due = began + i * 20, wait = due - performance.now();
        if (wait > 0) yield* sleep(wait);
        writes.push(yield* Effect.forkChild(write(i, count ? due : null)));
      }
      for (const fiber of writes) yield* Fiber.join(fiber);
    });
  yield* load(4000, false);
  const before = yield* pages(sql), began = performance.now();
  const shrinking = third === "none" ? null : yield* Effect.forkChild(storage.reclaim);
  yield* load(seconds * 1000, true);
  if (shrinking) yield* Fiber.interrupt(shrinking);
  const tookMs = performance.now() - began, after = yield* pages(sql);
  waits.sort((a, b) => a - b);
  const wal = statSync(`${baseDir}/userdata/statev2.sqlite-wal`).size;
  console.log(JSON.stringify({
    label: third === "new" ? `${Math.round(100 / (1 + Number(process.env.REST ?? 3)))}%` : third, disk: process.env.DISK, seconds: round(tookMs / 1000),
    givenBackMB: round(((before.count - after.count) * before.size) / 1024 ** 2), perMinute: round((((before.count - after.count) * before.size) / 1024 ** 2 / tookMs) * 60_000),
    writes: waits.length, failed, p50: round(at(waits, 0.5)), p95: round(at(waits, 0.95)), p99: round(at(waits, 0.99)), longest: round(waits.at(-1)), over100ms: waits.filter((ms) => ms > 100).length, over1s: waits.filter((ms) => ms > 1000).length,
    freeLeftMB: Math.round((after.free * after.size) / 1024 ** 2), walMB: round(wal / 1024 ** 2),
  }));
});

const batches = Effect.gen(function* () {
  const sql = yield* sqlModule.SqlClient;
  const size = Number(third), held = [], until = performance.now() + Number(fourth) * 1000;
  let freed = 0;
  while (performance.now() < until) {
    const began = performance.now();
    freed += (yield* sql.unsafe(`PRAGMA incremental_vacuum(${size})`)).length;
    held.push(performance.now() - began);
  }
  const total = held.reduce((sum, ms) => sum + ms, 0);
  held.sort((a, b) => a - b);
  console.log(JSON.stringify({ batch: size, disk: process.env.DISK, batches: held.length, msPerPage: Math.round((total / freed) * 1000) / 1000, p50: round(at(held, 0.5)), p99: round(at(held, 0.99)), longest: round(held.at(-1)) }));
});

await Effect.runPromise({ build, run, batches }[command].pipe(Effect.provide(layer), Effect.scoped));
process.exit(0);
