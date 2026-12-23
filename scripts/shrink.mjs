// Runs the server's own DatabaseStorage service next to normal writes and measures both.
// In apps/server: node shrink.mjs build <base folder> <MB>
//                 node shrink.mjs all <base folder> <way> <most seconds>
//                 node shrink.mjs run <base folder> <none|old|new|gap|full|sync> <seconds>   (LOAD: constant or bursts)
// gap:  the PR, but the loop waits until the checkpoint worker has written back what is in the log
// full: the PR, but the checkpoint worker ends each run with a short FULL one, so the log can start over
// sync: like full, but the worker syncs the database itself first. SQLite only does that when nothing was written meanwhile
// one:  the PR, but a batch is a single page after a batch that held the writer for more than 25 ms
// cache: the PR, but the writer gets a 32 MB page cache while it shrinks a backlog. By default it has 2 MB, that is 500 pages
// warm: like cache, and a read-only connection first walks the free list, so the writer doesn't wait for the disk there
import { closeSync, openSync, readSync, statSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Worker } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

const [command, baseDir, third, fourth] = process.argv.slice(2);
const src = pathToFileURL(`${process.cwd()}/src`).href;
const edit = (source, pairs) => pairs.reduce((text, [from, to]) => {
  if (text.split(from).length !== 2) throw new Error(`cannot place: ${from}`);
  return text.replace(from, () => to);
}, source);
// Both changes are made while the file loads, so the checkout stays as it is.
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if ((third === "full" || third === "sync" || third === "none+sync") && url.endsWith("/nodeSqliteClient.ts")) {
      return { ...result, source: edit(String(result.source), [
        ["const check = (force) => {\n", third !== "full" ? `let full;
let file;
const { openSync, fsyncSync } = require("node:fs");
const finish = (state) => {
  if (state.log <= state.checkpointed) return state;
  file ??= openSync(workerData.filename, "r+");
  for (let i = 0; i < 3; i++) {
    fsyncSync(file);
    passive.get(); state = frames.get();
    if (state.log <= state.checkpointed) return state;
    if (state.log - state.checkpointed < 100) break;
  }
  fsyncSync(file);
  full ??= db.prepare("PRAGMA wal_checkpoint(FULL)");
  db.exec("PRAGMA busy_timeout = 100;");
  full.get();
  db.exec("PRAGMA busy_timeout = 5000;");
  return frames.get();
};
const check = (force) => {
` : `let full;
const finish = (state) => {
  for (let i = 0; i < 4 && state.log - state.checkpointed > 100; i++) { passive.get(); state = frames.get(); }
  if (state.log <= state.checkpointed) return state;
  full ??= db.prepare("PRAGMA wal_checkpoint(FULL)");
  db.exec("PRAGMA busy_timeout = 100;");
  full.get();
  db.exec("PRAGMA busy_timeout = 5000;");
  return frames.get();
};
const check = (force) => {
`],
        ["    passive.get();\n    state = frames.get();\n", "    passive.get();\n    state = finish(frames.get());\n"],
      ]) };
    }
    if (["new", "one", "cache", "warm"].includes(third) && url.endsWith("/DatabaseStorage.ts")) {
      return { ...result, source: edit(String(result.source), [
        ["      heldMs = Number((yield* Clock.monotonicTimeNanos) - startedAt) / 1_000_000;\n", `      heldMs = Number((yield* Clock.monotonicTimeNanos) - startedAt) / 1_000_000;
      (globalThis.batches ??= []).push([performance.timeOrigin + performance.now(), heldMs, pages]);
`],
        ...(third === "cache" || third === "warm" ? [["      let publishedAt = yield* Clock.monotonicTimeNanos;\n", "      let publishedAt = yield* Clock.monotonicTimeNanos;\n      if (backlog || process.env.ALWAYS) yield* sql`PRAGMA cache_size = -32768`;\n"]] : []),
        ...(third === "one" ? [["Math.min(RECLAIM_BATCH_SIZE, limit - reclaimed)", "Math.min(heldMs > 25 ? 1 : RECLAIM_BATCH_SIZE, limit - reclaimed)"]] : []),
      ]) };
    }
    if (third === "gap" && url.endsWith("/DatabaseStorage.ts")) {
      return { ...result, source: edit(String(result.source), [
        ["    let heldMs = 0;\n", `    let heldMs = 0;
    let gapAt = 0;
    const caughtUp = Effect.gen(function* () {
      const read = sql<{ readonly log: number; readonly checkpointed: number }>\`PRAGMA wal_checkpoint(NOOP)\`;
      const start = (yield* read)[0]!;
      if (start.log - start.checkpointed < 4_000) return;
      for (let waited = 0; waited < 10_000; waited += 50) {
        yield* Effect.sleep(50);
        const now = (yield* read)[0]!;
        if (now.log < start.log || now.checkpointed >= start.log) return;
      }
    });
`],
        ["        const batch = Math.min(RECLAIM_BATCH_SIZE, limit - reclaimed);\n", `        if (reclaimed - gapAt >= 256) {
          gapAt = reclaimed;
          yield* caughtUp;
        }
        const batch = Math.min(RECLAIM_BATCH_SIZE, limit - reclaimed);
`],
      ]) };
    }
    return result;
  },
});
const sqlModule = await import("effect/sql/SqlClient").catch(() => import("effect/unstable/sql/SqlClient"));
const ServerConfig = await import(`${src}/config.ts`);
const ServerSettings = await import(`${src}/serverSettings.ts`);
const ProjectionMaintenance = await import(`${src}/orchestration-v2/ProjectionMaintenance.ts`);
const Sqlite = await import(`${src}/persistence/Sqlite.ts`).catch(() => import(`${src}/persistence/Layers/Sqlite.ts`));
const Activation = await import(`${src}/serverActivation.ts`);
const Storage = await import(`${src}/persistence/DatabaseStorage${command !== "build" && third === "old" ? ".old" : ""}.ts`);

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

// Shrinks until nothing is left, next to the same 50 writes a second, then checks the file.
const all = Effect.gen(function* () {
  const sql = yield* sqlModule.SqlClient, storage = yield* Storage.DatabaseStorage;
  const before = yield* pages(sql), began = performance.now(), waits = [];
  let stop = false, i = 0;
  const writes = yield* Effect.forkChild(Effect.gen(function* () {
    while (!stop) {
      const due = began + i * 20, wait = due - performance.now(), n = i++;
      if (wait > 0) yield* sleep(wait);
      yield* sql.withTransaction(Effect.andThen(sql`INSERT INTO bench_events (thread, body) VALUES (${`t${n % 40}`}, ${"x".repeat(1500)})`, sql`UPDATE bench_state SET sequence = ${n} WHERE id = ${n % 200}`));
      waits.push(performance.now() - due);
    }
  }));
  let passes = 0;
  for (;;) { yield* storage.reclaim; passes++; if ((yield* pages(sql)).free < 1024 || performance.now() - began > Number(fourth) * 1000) break; }
  const tookMs = performance.now() - began; stop = true; yield* Fiber.join(writes);
  const after = yield* pages(sql), check = yield* sql`PRAGMA integrity_check`;
  waits.sort((a, b) => a - b);
  console.log(JSON.stringify({ label: third, disk: process.env.DISK, allOfIt: true, minutes: round(tookMs / 60_000), passes, givenBackMB: round(((before.count - after.count) * before.size) / 1024 ** 2), freeLeftMB: round((after.free * after.size) / 1024 ** 2), writes: waits.length, p50: round(at(waits, 0.5)), p99: round(at(waits, 0.99)), longest: round(waits.at(-1)), check: check[0].integrity_check }));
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
          onSuccess: () => { if (due !== null) waits.push({ due, ms: performance.now() - due }); },
          onFailure: (error) => { failed++; if (failed === 1) console.error(String(error)); },
        }),
      );
  const bursts = process.env.LOAD === "bursts";
  const load = (ms, count) =>
    Effect.gen(function* () {
      const began = performance.now(), writes = [];
      for (let i = 0; i * 20 < ms; i++) {
        if (bursts && Math.floor(i / 150) % 2 === 1) continue;
        const due = began + i * 20, wait = due - performance.now();
        if (wait > 0) yield* sleep(wait);
        writes.push(yield* Effect.forkChild(write(i, count ? due : null)));
      }
      for (const fiber of writes) yield* Fiber.join(fiber);
    });
  yield* load(4000, false);
  // The log's header counts how often it started over.
  const walPath = `${baseDir}/userdata/statev2.sqlite-wal`;
  const log = () => {
    const file = openSync(walPath, "r"), header = Buffer.alloc(32);
    try { return readSync(file, header, 0, 32, 0) === 32 ? header.readUInt32BE(12) : 0; } finally { closeSync(file); }
  };
  const resetsBefore = log();
  const before = yield* pages(sql), began = performance.now();
  let warmedMs;
  // integrity_check of the schema alone also checks the free list: its trunk pages and the pointer map.
  const warm = Effect.promise(() => new Promise((resolve, reject) => {
    const start = performance.now();
    const worker = new Worker(`const { DatabaseSync } = require("node:sqlite"), { workerData } = require("node:worker_threads");
const db = new DatabaseSync(workerData, { readOnly: true });
const rows = db.prepare("PRAGMA integrity_check('sqlite_schema')").all();
db.close(); if (rows[0]?.integrity_check !== "ok") throw new Error(JSON.stringify(rows.slice(0, 3)));`, { eval: true, workerData: `${baseDir}/userdata/statev2.sqlite` });
    worker.on("error", reject); worker.on("exit", () => { warmedMs = Math.round(performance.now() - start); resolve(); });
  }));
  const shrinking = third.startsWith("none") ? null : yield* Effect.forkChild(third === "warm" ? Effect.andThen(warm, storage.reclaim) : storage.reclaim);
  yield* load(seconds * 1000, true);
  if (shrinking) yield* Fiber.interrupt(shrinking);
  const tookMs = performance.now() - began, after = yield* pages(sql);
  const resets = log() - resetsBefore, stalls = [];
  let inStall = false;
  for (const { ms, due } of waits.toSorted((a, b) => a.due - b.due)) {
    if (ms <= 100) { inStall = false; continue; }
    if (!inStall) stalls.push({ ms, due });
    else if (ms > stalls.at(-1).ms) stalls[stalls.length - 1] = { ms, due };
    inStall = true;
  }
  const sorted = waits.map(({ ms }) => ms).sort((a, b) => a - b), wal = statSync(walPath).size;
  // How long each batch held the writer, and how many stalls are mostly one batch.
  const batches = (globalThis.batches ?? []).filter(([end]) => end - performance.timeOrigin <= began + tookMs);
  const held = batches.map(([, ms]) => ms).sort((a, b) => a - b);
  const inOneBatch = stalls.filter(({ ms, due }) => {
    const start = performance.timeOrigin + due;
    return batches.some(([end, batchMs]) => Math.min(end, start + ms) - Math.max(end - batchMs, start) >= ms / 2);
  }).length;
  if (process.env.BATCHES) writeFileSync(process.env.BATCHES, JSON.stringify(batches));
  console.log(JSON.stringify({
    label: third, disk: process.env.DISK, load: bursts ? "bursts" : "constant", seconds: round(tookMs / 1000),
    givenBackMB: round(((before.count - after.count) * before.size) / 1024 ** 2), perMinute: round((((before.count - after.count) * before.size) / 1024 ** 2 / tookMs) * 60_000),
    writes: waits.length, failed, p50: round(at(sorted, 0.5)), p95: round(at(sorted, 0.95)), p99: round(at(sorted, 0.99)), longest: round(sorted.at(-1)), over100ms: sorted.filter((ms) => ms > 100).length, over1s: sorted.filter((ms) => ms > 1000).length, stalls: stalls.map(({ ms }) => Math.round(ms)), resets,
    ...(warmedMs === undefined ? {} : { warmedMs }), ...(held.length ? { batches: held.length, held50: round(at(held, 0.5)), held95: round(at(held, 0.95)), heldLongest: round(held.at(-1)), heldOver100ms: held.filter((ms) => ms > 100).length, heldShare: round((held.reduce((a, b) => a + b, 0) / tookMs) * 100), stallsInOneBatch: `${inOneBatch}/${stalls.length}` } : {}),
    ...(process.env.STALL_TIMES ? { stallTimes: stalls.map(({ ms, due }) => [round((performance.timeOrigin + due) / 1000), Math.round(ms)]) } : {}),
    freeLeftMB: Math.round((after.free * after.size) / 1024 ** 2), walMB: round(wal / 1024 ** 2),
  }));
});

await Effect.runPromise({ build, run, all }[command].pipe(Effect.provide(layer), Effect.scoped));
process.exit(0);
