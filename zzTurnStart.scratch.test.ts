// THROWAWAY. Never commit. Runs whole turns through the real run code against real Git.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const LOG = process.env.TURN_START_LOG ?? "/dev/null";
const log = (line: string) => NodeFS.appendFileSync(LOG, `${line}\n`);
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args as Array<string>, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });

/** What the fake agent does once it has the message. `announce` reports a tool call, as a real one does before it edits. */
type Work = (agent: {
  readonly announce: Effect.Effect<void>;
  readonly say: Effect.Effect<void>;
  /** Reports a call of its own. One reported only as "completed" was over by the time T3 heard of it. */
  readonly report: (
    call: string,
    status: "running" | "completed",
    type?: "command_execution" | "file_search",
  ) => Effect.Effect<void>;
}) => Effect.Effect<void>;

const scenario = (
  name: string,
  setup: (cwd: string) => void,
  body: (env: {
    readonly cwd: string;
    readonly write: (file: string, text: string) => void;
    /** Makes every commit to the database take this much longer, as on a busy disk. */
    readonly slowStorage: (ms: number) => void;
    readonly turn: (
      text: string,
      work: Work,
      options?: {
        /** Who the message is from. */
        readonly from?: {
          readonly createdBy: "user" | "agent";
          readonly creationSource: "web" | "provider";
        };
        /** Restarts the turn with another message once the file exists. */
        readonly restart?: { readonly once: string; readonly text: string; readonly work: Work };
        /** Presses Stop once the file exists. */
        readonly stopOnce?: string;
      },
    ) => Effect.Effect<{
      readonly files: ReadonlyArray<string>;
      readonly patch: string;
      readonly toProviderMs: number;
      readonly toEndMs: number;
    }>;
  }) => Effect.Effect<void>,
) =>
  it.live(
    name,
    () =>
      Effect.gen(function* () {
        const cwd = NodeFS.realpathSync(
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-turn-start-scratch-")),
        );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => NodeFS.rmSync(cwd, { recursive: true, force: true })),
        );
        git(cwd, "init", "--quiet", "--initial-branch=main");
        git(cwd, "config", "user.name", "Test");
        git(cwd, "config", "user.email", "test@example.com");
        NodeFS.writeFileSync(NodePath.join(cwd, "README.md"), "one\ntwo\nthree\nfour\nfive\n");
        setup(cwd);
        git(cwd, "add", ".");
        git(cwd, "commit", "--quiet", "-m", "start");

        const storage = { delay: 0 };
        const layerSlowDatabase = Layer.effect(
          SqlClient.SqlClient,
          Effect.map(
            SqlClient.SqlClient,
            (sql) =>
              new Proxy(sql, {
                get: (target, key) =>
                  key === "withTransaction"
                    ? <R, E, A>(self: Effect.Effect<A, E, R>) =>
                        target
                          .withTransaction(self)
                          .pipe(
                            Effect.tap(() =>
                              Effect.suspend(() =>
                                storage.delay === 0 ? Effect.void : Effect.sleep(storage.delay),
                              ),
                            ),
                          )
                    : Reflect.get(target, key),
              }),
          ),
        ).pipe(Layer.provide(SqlitePersistence.layerMemory));
        const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const extra = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterEvent>();
        const state: {
          turn?: ProviderAdapter.ProviderAdapterTurnInput;
          receivedAt: number;
          work: Work;
          toolOpen?: boolean;
        } = { receivedAt: 0, work: () => Effect.void };
        // Every adapter keeps the time of a call's first report.
        const firstReports = new Map<string, DateTime.Utc>();
        const tool = (
          call: string,
          status: "running" | "completed",
          type: "command_execution" | "file_search" = "command_execution",
        ) =>
          Effect.suspend(() => {
            const turn = state.turn!;
            const id = `turn-item:${turn.threadId}:${turn.attemptId}:${call}`;
            return Effect.flatMap(DateTime.now, (now) => {
              const startedAt = firstReports.get(id) ?? now;
              firstReports.set(id, startedAt);
              return PubSub.publish(extra, {
                type: "turn_item.updated",
                driver,
                turnItem: {
                  id: TurnItemId.make(id),
                  threadId: turn.threadId,
                  runId: turn.runId,
                  nodeId: turn.rootNodeId,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: ProviderTurnId.make(
                    `provider-turn:${turn.threadId}:${turn.runOrdinal}`,
                  ),
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: turn.runOrdinal * 100,
                  ...(type === "file_search" ? { type } : { type, input: "edit" }),
                  status,
                  title: null,
                  startedAt,
                  completedAt: status === "completed" ? now : null,
                  updatedAt: now,
                },
              } satisfies ProviderAdapter.ProviderAdapterEvent);
            });
          }).pipe(Effect.asVoid);
        const announce = tool("tool", "running").pipe(
          Effect.tap(() => Effect.sync(() => void (state.toolOpen = true))),
        );
        // A real agent's call ends before its turn does; one left running counts as background work.
        const settle = Effect.suspend(() => {
          if (state.toolOpen !== true) return Effect.void;
          state.toolOpen = false;
          return tool("tool", "completed");
        });
        const say = Effect.suspend(() => {
          const turn = state.turn!;
          return Effect.flatMap(DateTime.now, (now) =>
            PubSub.publish(extra, {
              type: "turn_item.updated",
              driver,
              turnItem: {
                id: TurnItemId.make(`turn-item:${turn.threadId}:${turn.runOrdinal}:text`),
                threadId: turn.threadId,
                runId: turn.runId,
                nodeId: turn.rootNodeId,
                providerThreadId: turn.providerThread.id,
                providerTurnId: ProviderTurnId.make(
                  `provider-turn:${turn.threadId}:${turn.runOrdinal}`,
                ),
                nativeItemRef: null,
                parentItemId: null,
                ordinal: turn.runOrdinal * 100 - 1,
                type: "assistant_message",
                status: "running",
                title: null,
                messageId: MessageId.make(`message:${turn.threadId}:${turn.runOrdinal}:text`),
                text: "Let me look",
                streaming: true,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
              },
            } satisfies ProviderAdapter.ProviderAdapterEvent),
          );
        }).pipe(Effect.asVoid);
        const base = makeCapturingCodexAdapter(captured, {
          response: "done",
          modelSelection,
          holdTurn: Effect.suspend(() => state.work({ announce, say, report: tool })).pipe(
            Effect.ensuring(settle),
          ),
        });
        const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
          ...base,
          openSession: (input) =>
            base.openSession(input).pipe(
              Effect.map((session) => ({
                ...session,
                events: Stream.merge(session.events, Stream.fromPubSub(extra)),
                startTurn: (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
                  Effect.suspend(() => {
                    state.turn = turn;
                    state.receivedAt = performance.now();
                    return session.startTurn(turn);
                  }),
              })),
            ),
        };

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const threadId = ThreadId.make(`thread:${name}`);
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`create:${name}`),
            threadId,
            projectId: ProjectId.make("project:scratch"),
            title: "scratch",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          let ordinal = 0;
          const turn: Parameters<typeof body>[0]["turn"] = (text, work, options) =>
            Effect.gen(function* () {
              ordinal += 1;
              state.work = work;
              const sentAt = performance.now();
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                ...(options?.from ?? {
                  createdBy: "user" as const,
                  creationSource: "web" as const,
                }),
                commandId: CommandId.make(`send:${name}:${ordinal}`),
                threadId,
                messageId: MessageId.make(`message:${name}:${ordinal}`),
                text,
                attachments: [],
                dispatchMode: { type: "start_immediately" },
              });
              if (options?.restart !== undefined) {
                const { once, text: restartText, work: restartWork } = options.restart;
                while (!NodeFS.existsSync(NodePath.join(cwd, once))) yield* Effect.sleep(5);
                state.work = restartWork;
                const active = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
                  (candidate) => candidate.ordinal === ordinal,
                )!;
                yield* orchestrator.dispatch({
                  type: "message.dispatch",
                  createdBy: "user",
                  creationSource: "web",
                  commandId: CommandId.make(`restart:${name}:${ordinal}`),
                  threadId,
                  messageId: MessageId.make(`message:${name}:${ordinal}:restart`),
                  text: restartText,
                  attachments: [],
                  dispatchMode: { type: "restart_active", targetRunId: active.id },
                });
              }
              if (options?.stopOnce !== undefined) {
                while (!NodeFS.existsSync(NodePath.join(cwd, options.stopOnce)))
                  yield* Effect.sleep(5);
                const active = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
                  (candidate) => candidate.ordinal === ordinal,
                )!;
                yield* orchestrator.dispatch({
                  type: "run.interrupt",
                  commandId: CommandId.make(`stop:${name}:${ordinal}`),
                  threadId,
                  runId: active.id,
                });
              }
              const ended = options?.stopOnce === undefined ? "completed" : "interrupted";
              let result;
              for (;;) {
                const projection = yield* orchestrator.getThreadProjection(threadId);
                const run = projection.runs.find((candidate) => candidate.ordinal === ordinal);
                const checkpoint = projection.checkpoints.find(
                  (candidate) => candidate.id === run?.checkpointId,
                );
                if (run?.status === ended && checkpoint?.status === "ready") {
                  if (options?.restart !== undefined) {
                    log(
                      `   attempts ${JSON.stringify(projection.attempts.filter((attempt) => attempt.runId === run.id).map((attempt) => `${attempt.reason} ${attempt.status}`))}`,
                    );
                  }
                  result = checkpoint;
                  break;
                }
                if (performance.now() - sentAt > 20_000) {
                  return yield* Effect.die(
                    `turn ${ordinal} never finished: ${run?.status} ${checkpoint?.status}`,
                  );
                }
                yield* Effect.sleep(5);
              }
              const refs = git(
                cwd,
                "for-each-ref",
                "--format=%(refname) %(objectname)",
                "refs/t3/",
              ).trim();
              const at = (wanted: number) =>
                refs
                  .split("\n")
                  .find((line) => line.split(" ")[0]!.endsWith(`/${wanted}`))
                  ?.split(" ")[1];
              const to = at(ordinal)!;
              const from = at(ordinal - 1);
              const parents = git(cwd, "show", "-s", "--format=%P", to).trim().split(" ");
              const start =
                parents[1] !== undefined &&
                git(cwd, "show", "-s", "--format=%P", parents[1]).trim().split(" ")[1] === from
                  ? parents[1]
                  : from;
              const out = {
                files: result.files.map((file) => file.path).sort(),
                patch: start === undefined ? "" : git(cwd, "diff", start, to),
                toProviderMs: Math.round(state.receivedAt - sentAt),
                toEndMs: Math.round(performance.now() - sentAt),
              };
              log(
                `${name} | turn ${ordinal} | provider had it after ${out.toProviderMs} ms | finished after ${out.toEndMs} ms | start snapshot ${start === from ? "no" : "yes"} | files ${JSON.stringify(out.files)}`,
              );
              return out;
            }).pipe(Effect.orDie);
          yield* body({
            cwd,
            write: (file, text) => NodeFS.writeFileSync(NodePath.join(cwd, file), text),
            slowStorage: (ms) => void (storage.delay = ms),
            turn,
          });
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name },
              ProviderAdapterRegistry.layerFromAdapters([adapter]),
              { databaseLayer: layerSlowDatabase },
            ),
          ),
        );
      }).pipe(Effect.scoped),
    300_000,
  );

const shimLog = process.env.GIT_SHIM_LOG;
const commandsSince = (from: number) => {
  if (shimLog === undefined || !NodeFS.existsSync(shimLog)) return [];
  return NodeFS.readFileSync(shimLog, "utf8")
    .split("\n")
    .slice(from)
    .filter((line) => line !== "")
    .map((line) => {
      const words = line.split(" ");
      let index = 0;
      while (words[index] === "-c" || words[index] === "-C") index += 2;
      return words[index] ?? "";
    });
};
const commandCount = () =>
  shimLog === undefined || !NodeFS.existsSync(shimLog)
    ? 0
    : NodeFS.readFileSync(shimLog, "utf8").split("\n").length - 1;
/** Everything T3 left in .git apart from objects and refs. */
const leftovers = (cwd: string) =>
  NodeFS.readdirSync(NodePath.join(cwd, ".git"), { recursive: true })
    .map(String)
    .filter(
      (entry) =>
        /t3|tmp|lock/i.test(entry) && !entry.startsWith("refs") && !entry.startsWith("logs"),
    )
    .sort();

const branches = (cwd: string) => {
  git(cwd, "add", ".");
  git(cwd, "commit", "--quiet", "-m", "main");
  git(cwd, "switch", "--quiet", "-c", "feature");
  NodeFS.writeFileSync(NodePath.join(cwd, "feature.txt"), "feature\n");
  git(cwd, "add", ".");
  git(cwd, "commit", "--quiet", "-m", "feature");
  git(cwd, "switch", "--quiet", "main");
  NodeFS.writeFileSync(NodePath.join(cwd, "more.txt"), "more\n");
};
const first: Work = ({ announce }) => announce.pipe(Effect.andThen(Effect.sync(() => {})));

scenario("the agent switches branch after outside edits", branches, ({ cwd, write, turn }) =>
  Effect.gen(function* () {
    yield* turn("one", first);
    write("other.txt", "outside\n");
    const result = yield* turn("switch", ({ announce }) =>
      Effect.sleep(1_200).pipe(
        Effect.andThen(announce),
        Effect.andThen(
          Effect.sync(() => {
            git(cwd, "switch", "--quiet", "feature");
            write("agent.txt", "agent\n");
          }),
        ),
      ),
    );
    log(`   branch files: ${JSON.stringify(result.files)}`);
    assert.deepEqual(result.files, ["agent.txt"]);
  }),
);

scenario("the user switches branch and edits between turns", branches, ({ cwd, write, turn }) =>
  Effect.gen(function* () {
    yield* turn("one", first);
    git(cwd, "switch", "--quiet", "feature");
    write("other.txt", "outside\n");
    const result = yield* turn("edit", ({ announce }) =>
      Effect.sleep(1_200).pipe(
        Effect.andThen(announce),
        Effect.andThen(Effect.sync(() => write("agent.txt", "agent\n"))),
      ),
    );
    assert.deepEqual(result.files, ["agent.txt"]);
  }),
);

scenario("the user commits between turns", branches, ({ cwd, write, turn }) =>
  Effect.gen(function* () {
    yield* turn("one", first);
    write("other.txt", "outside\n");
    git(cwd, "add", ".");
    git(cwd, "commit", "--quiet", "-m", "by hand");
    const result = yield* turn("edit and commit", ({ announce }) =>
      Effect.sleep(1_200).pipe(
        Effect.andThen(announce),
        Effect.andThen(
          Effect.sync(() => {
            write("agent.txt", "agent\n");
            git(cwd, "add", ".");
            git(cwd, "commit", "--quiet", "-m", "by the agent");
          }),
        ),
      ),
    );
    assert.deepEqual(result.files, ["agent.txt"]);
  }),
);

scenario(
  "the start commit is pruned during the turn",
  () => {},
  ({ cwd, write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", first);
      write("other.txt", "outside\n");
      const result = yield* turn("prune", ({ announce }) =>
        Effect.sleep(1_200).pipe(
          Effect.andThen(announce),
          Effect.andThen(
            Effect.sync(() => {
              git(cwd, "prune", "--expire=now");
              write("agent.txt", "agent\n");
            }),
          ),
        ),
      );
      // Back to what main shows, rather than a failed checkpoint.
      assert.deepEqual(result.files, ["agent.txt", "other.txt"]);
    }),
);

scenario(
  "Git commands per turn",
  () => {},
  ({ cwd, write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", ({ announce }) =>
        announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
      );
      for (const [label, outside] of [
        ["folder unchanged", false],
        ["folder edited outside", true],
      ] as const) {
        if (outside) write("other.txt", "outside\n");
        const before = commandCount();
        let during: ReadonlyArray<string> = [];
        let atEdit = 0;
        yield* turn(label, ({ announce }) =>
          Effect.sleep(1_200).pipe(
            Effect.andThen(announce),
            Effect.andThen(
              Effect.sync(() => {
                during = commandsSince(before);
                atEdit = commandCount();
                write("mine.txt", `${label}\n`);
              }),
            ),
          ),
        );
        const end = commandsSince(atEdit).filter(
          (name) => name !== "for-each-ref" && name !== "show" && name !== "diff",
        );
        log(
          `   ${label}: before the first edit [${during.join(", ")}]; at the end [${end.join(", ")}]`,
        );
      }
      log(`   left in .git: ${JSON.stringify(leftovers(cwd))}`);
    }),
);

const slowFilter = (cwd: string) => {
  git(cwd, "config", "filter.slow.clean", "sleep 2; cat");
  NodeFS.writeFileSync(NodePath.join(cwd, ".gitattributes"), "*.slow filter=slow\n");
};

scenario(
  "outside edits stay out",
  () => {},
  ({ write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", ({ announce }) =>
        announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
      );
      // Another thread edits while this one is idle.
      write("README.md", "ONE outside\ntwo\nthree\nfour\nfive\n");
      write("other.txt", "outside\n");
      const reply = yield* turn("just answer", () => Effect.sleep(1_500));
      assert.deepEqual(reply.files, []);
      assert.strictEqual(reply.patch, "");

      write("README.md", "ONE outside\ntwo OUTSIDE\nthree\nfour\nfive\n");
      const edit = yield* turn("edit", ({ announce }) =>
        Effect.sleep(1_500).pipe(
          Effect.andThen(announce),
          Effect.andThen(
            Effect.sync(() => {
              write("README.md", "ONE outside\ntwo OUTSIDE\nthree\nfour\nFIVE agent\n");
              write("mine.txt", "2\n");
            }),
          ),
        ),
      );
      assert.deepEqual(edit.files, ["README.md", "mine.txt"]);
      assert.include(edit.patch, "+FIVE agent");
      assert.notInclude(edit.patch, "+two OUTSIDE");
    }),
);

scenario("a slow snapshot", slowFilter, ({ cwd, write, turn }) =>
  Effect.gen(function* () {
    yield* turn("one", ({ announce }) =>
      announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
    );
    // Reading this file takes Git two seconds.
    write("asset.slow", "outside\n");
    const edit = yield* turn("edit at once", ({ announce }) =>
      Effect.sleep(100).pipe(
        Effect.andThen(announce),
        Effect.andThen(Effect.sleep(20)),
        Effect.andThen(Effect.sync(() => write("mine.txt", "2\n"))),
      ),
    );
    // The message did not wait, and the agent's edit is never lost.
    assert.isBelow(edit.toProviderMs, 1_500);
    assert.include(edit.files, "mine.txt");
    assert.include(edit.patch, "+2");
    log(`   left in .git after an interrupted snapshot: ${JSON.stringify(leftovers(cwd))}`);
    log(
      `   running filters: ${NodeChildProcess.spawnSync("pgrep", ["-fl", "sleep 2"], { encoding: "utf8" }).stdout.trim() || "none"}`,
    );
  }),
);

// Events wait their turn to be stored. The agent's edit must not slip into the snapshot meanwhile.
scenario(
  "the agent edits while events wait for a slow disk",
  (cwd) => {
    git(cwd, "config", "filter.slow.clean", "sleep 0.4; cat");
    NodeFS.writeFileSync(NodePath.join(cwd, ".gitattributes"), "*.slow filter=slow\n");
  },
  ({ write, slowStorage, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", ({ announce }) =>
        announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
      );
      // Reading this file keeps the snapshot busy for 0.4 seconds.
      write("asset.slow", "outside\n");
      const edit = yield* turn("edit", ({ announce, say }) =>
        Effect.sync(() => slowStorage(700)).pipe(
          // Text streams in before the tool call, as it does from a real agent.
          Effect.andThen(say.pipe(Effect.repeat({ times: 3 }))),
          Effect.andThen(announce),
          Effect.andThen(Effect.sync(() => write("mine.txt", "2\n"))),
          Effect.andThen(Effect.sleep(1_500)),
          Effect.andThen(Effect.sync(() => slowStorage(0))),
        ),
      );
      assert.include(edit.files, "mine.txt");
      assert.include(edit.patch, "+2");
    }),
);

// Two looks at `asset.slow` keep the snapshot busy for a second, before it reads `mine.txt`.
const busyForASecond = (cwd: string) => {
  git(cwd, "config", "filter.slow.clean", "sleep 0.5; cat");
  NodeFS.writeFileSync(NodePath.join(cwd, ".gitattributes"), "*.slow filter=slow\n");
  NodeFS.writeFileSync(NodePath.join(cwd, "asset.slow"), "start\n");
};

scenario("a restart while the snapshot still runs", busyForASecond, ({ write, turn }) =>
  Effect.gen(function* () {
    yield* turn("one", ({ announce }) =>
      announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
    );
    write("asset.slow", "outside\n");
    const edit = yield* turn(
      "think",
      () =>
        // Once the attempt counts as running, so that it can be restarted.
        Effect.sleep(150).pipe(
          Effect.andThen(Effect.sync(() => write(".git/thinking", ""))),
          Effect.andThen(Effect.never),
        ),
      {
        restart: {
          once: ".git/thinking",
          text: "Just do it",
          work: ({ announce }) =>
            announce.pipe(
              Effect.andThen(Effect.sync(() => write("mine.txt", "2\n"))),
              Effect.andThen(Effect.sleep(1_500)),
            ),
        },
      },
    );
    assert.include(edit.files, "mine.txt");
    assert.include(edit.patch, "+2");
  }),
);

for (const [label, others] of [
  ["alone", false],
  ["beside one reported at once", true],
] as const) {
  scenario(`a call reported only when over, ${label}`, busyForASecond, ({ write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", ({ announce }) =>
        announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
      );
      write("asset.slow", "outside\n");
      const edit = yield* turn("edit", ({ report }) =>
        Effect.sleep(50).pipe(
          Effect.andThen(Effect.sync(() => write("mine.txt", "2\n"))),
          Effect.andThen(Effect.sleep(2_000)),
          Effect.andThen(others ? report("another", "running") : Effect.void),
          Effect.andThen(Effect.sleep(50)),
          Effect.andThen(report("late", "completed")),
          Effect.andThen(others ? report("another", "completed") : Effect.void),
        ),
      );
      assert.include(edit.files, "mine.txt");
      assert.include(edit.patch, "+2");
    }),
  );
}

// The turn did not delete these files, it only made Git skip them.
for (const [label, hide, listed] of [
  [
    "gitignore",
    (cwd: string) => NodeFS.writeFileSync(NodePath.join(cwd, ".gitignore"), "made/\n"),
    [".gitignore"],
  ],
  [
    "info exclude",
    (cwd: string) => NodeFS.writeFileSync(NodePath.join(cwd, ".git/info/exclude"), "made/\n"),
    [],
  ],
  [
    "a folder that ignores itself",
    (cwd: string) => NodeFS.writeFileSync(NodePath.join(cwd, "made/.gitignore"), "*\n"),
    [],
  ],
] as const) {
  scenario(
    `files Git skips from now on, ${label}`,
    () => {},
    ({ cwd, turn }) =>
      Effect.gen(function* () {
        yield* turn("one", first);
        NodeFS.mkdirSync(NodePath.join(cwd, "made"));
        NodeFS.writeFileSync(NodePath.join(cwd, "made/report.txt"), "outside\n");
        const result = yield* turn("ignore it", ({ announce }) =>
          Effect.sleep(1_200).pipe(
            Effect.andThen(announce),
            Effect.andThen(Effect.sync(() => hide(cwd))),
          ),
        );
        assert.deepEqual(result.files, listed);
      }),
  );
}

const nestedRepository = (cwd: string, folder: string) => {
  NodeFS.mkdirSync(NodePath.join(cwd, folder), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(cwd, folder, "lib.txt"), "library\n");
  git(NodePath.join(cwd, folder), "init", "--quiet", "--initial-branch=main");
  git(NodePath.join(cwd, folder), "config", "user.name", "Test");
  git(NodePath.join(cwd, folder), "config", "user.email", "test@example.com");
  git(NodePath.join(cwd, folder), "add", ".");
  git(NodePath.join(cwd, folder), "commit", "--quiet", "-m", "library");
};

scenario(
  "a repository cloned into the folder between turns",
  () => {},
  ({ cwd, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", first);
      nestedRepository(cwd, "tools-lib");
      const reply = yield* turn("just answer", () => Effect.sleep(1_200));
      log(`   cloned between turns: ${JSON.stringify(reply.files)} ${JSON.stringify(reply.patch)}`);
      assert.notInclude(reply.patch, "deleted file");
      const next = yield* turn("and again", () => Effect.sleep(1_000));
      assert.deepEqual(next.files, []);
    }),
);

scenario(
  "a folder made between turns becomes a repository",
  () => {},
  ({ cwd, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", first);
      NodeFS.mkdirSync(NodePath.join(cwd, "made"));
      NodeFS.writeFileSync(NodePath.join(cwd, "made/lib.txt"), "library\n");
      const result = yield* turn("git init", ({ announce }) =>
        Effect.sleep(1_200).pipe(
          Effect.andThen(announce),
          Effect.andThen(Effect.sync(() => nestedRepository(cwd, "made"))),
        ),
      );
      log(`   made a repository: ${JSON.stringify(result.files)} ${JSON.stringify(result.patch)}`);
      assert.notInclude(result.patch, "deleted file");
    }),
);

scenario("a snapshot still running when the turn ends", slowFilter, ({ write, turn }) =>
  Effect.gen(function* () {
    yield* turn("one", ({ announce }) =>
      announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
    );
    write("asset.slow", "outside\n");
    const reply = yield* turn("answer at once", () => Effect.sleep(50));
    assert.isBelow(reply.toProviderMs, 1_500);
    // At most the start's own two seconds, then one read of the slow file for the checkpoint.
    assert.isBelow(reply.toEndMs, 6_000);
    const next = yield* turn("and again", () => Effect.sleep(1_000));
    assert.deepEqual(next.files, []);
  }),
);

// Claude and OpenCode run a command's or skill's own scripts before the model does anything.
for (const text of [
  "/codegen",
  "/git/review staged changes",
  "$codegen the API",
  "Please run $codegen",
]) {
  scenario(`a script that runs before any tool call, ${text}`, busyForASecond, ({ write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", first);
      write("asset.slow", "outside\n");
      const result = yield* turn(text, () =>
        Effect.sync(() => write("generated.txt", "script\n")).pipe(
          Effect.andThen(Effect.sleep(2_000)),
        ),
      );
      assert.include(result.files, "generated.txt");
    }),
  );
}

// Its process can outlive Stop, so what it still writes belongs to the next turn, as on main.
scenario(
  "work that goes on after Stop",
  () => {},
  ({ write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", first);
      yield* turn(
        "a long command",
        ({ announce }) =>
          Effect.sleep(150).pipe(
            Effect.andThen(announce),
            Effect.andThen(Effect.sync(() => write(".git/working", ""))),
            Effect.andThen(Effect.never),
          ),
        { stopOnce: ".git/working" },
      );
      write("late.txt", "the stopped command\n");
      const next = yield* turn("and now?", () => Effect.sleep(1_000));
      assert.include(next.files, "late.txt");
      // A turn that ends by itself switches the snapshots on again.
      write("other.txt", "outside\n");
      assert.deepEqual((yield* turn("thanks", () => Effect.sleep(1_000))).files, []);
    }),
);

// OpenCode takes `ast_grep_replace` for a search, because of its name.
scenario("an editing tool reported as a search", busyForASecond, ({ write, turn }) =>
  Effect.gen(function* () {
    yield* turn("one", ({ announce }) =>
      announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
    );
    write("asset.slow", "outside\n");
    const edit = yield* turn("rename it", ({ report }) =>
      report("rename", "running", "file_search").pipe(
        Effect.andThen(Effect.sync(() => write("mine.txt", "2\n"))),
        Effect.andThen(Effect.sleep(2_000)),
        Effect.andThen(report("rename", "completed", "file_search")),
      ),
    );
    assert.include(edit.files, "mine.txt");
    assert.include(edit.patch, "+2");
  }),
);

scenario(
  "files Git skips from now on, a link to nothing",
  () => {},
  ({ cwd, write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", first);
      NodeFS.symlinkSync("nowhere", NodePath.join(cwd, "made"));
      const result = yield* turn("ignore it", ({ announce }) =>
        Effect.sleep(1_200).pipe(
          Effect.andThen(announce),
          Effect.andThen(Effect.sync(() => write(".gitignore", "made\n"))),
        ),
      );
      assert.deepEqual(result.files, [".gitignore"]);
    }),
);

// The first attempt takes no snapshot, so the second must not take the agent's edits for someone else's.
for (const [label, text, from] of [
  ["a slash command", "/review this", { createdBy: "user", creationSource: "web" }],
  ["the agent woke itself", "Monitor event", { createdBy: "agent", creationSource: "provider" }],
  ["a message", "Go on", { createdBy: "user", creationSource: "web" }],
] as const) {
  scenario(
    `a restart after ${label}`,
    () => {},
    ({ write, turn }) =>
      Effect.gen(function* () {
        yield* turn("one", ({ announce }) =>
          announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "1\n")))),
        );
        const result = yield* turn(
          text,
          ({ announce }) =>
            Effect.sleep(700).pipe(
              Effect.andThen(announce),
              Effect.andThen(Effect.sync(() => write("before-the-restart.txt", "agent\n"))),
              Effect.andThen(Effect.never),
            ),
          {
            from,
            restart: {
              once: "before-the-restart.txt",
              text: "Actually, do this",
              work: ({ announce }) =>
                Effect.sleep(700).pipe(
                  Effect.andThen(announce),
                  Effect.andThen(Effect.sync(() => write("after-the-restart.txt", "agent\n"))),
                ),
            },
          },
        );
        assert.deepEqual(result.files, ["after-the-restart.txt", "before-the-restart.txt"]);
      }),
  );
}

// The agent edits at a random moment around the snapshot, straight after announcing it.
for (const lane of [1, 2, 3, 4]) {
  scenario(
    `random timing ${lane}`,
    () => {},
    ({ write, turn }) =>
      Effect.gen(function* () {
        let seed = 7_919 * lane;
        const random = () => {
          seed = (seed * 48_271) % 2_147_483_647;
          return seed / 2_147_483_647;
        };
        yield* turn("one", ({ announce }) =>
          announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "0\n")))),
        );
        const counts = { leftOut: 0, listed: 0, hidden: 0 };
        const rounds = 60;
        for (let round = 1; round <= rounds; round += 1) {
          write("other.txt", `outside ${round}\n`);
          const result = yield* turn(`round ${round}`, ({ announce }) =>
            Effect.sleep(random() * 260).pipe(
              Effect.andThen(announce),
              Effect.andThen(Effect.sync(() => write("mine.txt", `${round}\n`))),
            ),
          );
          if (!result.files.includes("mine.txt") || !result.patch.includes(`+${round}`))
            counts.hidden += 1;
          if (result.files.includes("other.txt")) counts.listed += 1;
          else counts.leftOut += 1;
        }
        log(
          `RANDOM lane ${lane}: ${rounds} turns, agent's edit hidden ${counts.hidden}, outside edit left out ${counts.leftOut}, still listed ${counts.listed}`,
        );
        assert.strictEqual(counts.hidden, 0);
      }),
  );
}

scenario(
  "replies that end at once",
  () => {},
  ({ write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", ({ announce }) =>
        announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "0\n")))),
      );
      let listed = 0;
      for (let round = 1; round <= 40; round += 1) {
        write("other.txt", `outside ${round}\n`);
        const reply = yield* turn(`round ${round}`, ({ say }) =>
          round % 2 === 0 ? Effect.void : say.pipe(Effect.andThen(Effect.sleep(round))),
        );
        if (reply.files.length > 0) listed += 1;
      }
      log(`AT ONCE: 40 turns with no tool, outside edit still listed ${listed}`);
      assert.strictEqual(listed, 0);
    }),
);

// An agent that edits without reporting a tool call, once the snapshot is done.
scenario(
  "an edit no tool call announced",
  () => {},
  ({ write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", ({ announce }) =>
        announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "0\n")))),
      );
      let hidden = 0;
      for (let round = 1; round <= 10; round += 1) {
        write("other.txt", `outside ${round}\n`);
        const reply = yield* turn(`round ${round}`, ({ say }) =>
          say.pipe(
            Effect.andThen(Effect.sleep(1_000)),
            Effect.andThen(Effect.sync(() => write("mine.txt", `${round}\n`))),
          ),
        );
        if (reply.files.join() !== "mine.txt") hidden += 1;
      }
      log(`UNANNOUNCED: 10 turns, wrong file list ${hidden}`);
      assert.strictEqual(hidden, 0);
    }),
);

for (const lane of [5, 6]) {
  scenario(
    `random timing ${lane} after text`,
    () => {},
    ({ write, turn }) =>
      Effect.gen(function* () {
        let seed = 7_919 * lane;
        const random = () => {
          seed = (seed * 48_271) % 2_147_483_647;
          return seed / 2_147_483_647;
        };
        yield* turn("one", ({ announce }) =>
          announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "0\n")))),
        );
        const counts = { leftOut: 0, listed: 0, hidden: 0 };
        const rounds = 60;
        for (let round = 1; round <= rounds; round += 1) {
          write("other.txt", `outside ${round}\n`);
          const result = yield* turn(`round ${round}`, ({ announce, say }) =>
            Effect.sleep(random() * 60).pipe(
              Effect.andThen(say),
              Effect.andThen(Effect.sleep(random() * 260)),
              Effect.andThen(announce),
              Effect.andThen(Effect.sync(() => write("mine.txt", `${round}\n`))),
            ),
          );
          if (!result.files.includes("mine.txt") || !result.patch.includes(`+${round}`))
            counts.hidden += 1;
          if (result.files.includes("other.txt")) counts.listed += 1;
          else counts.leftOut += 1;
        }
        log(
          `RANDOM lane ${lane} after text: ${rounds} turns, agent's edit hidden ${counts.hidden}, outside edit left out ${counts.leftOut}, still listed ${counts.listed}`,
        );
        assert.strictEqual(counts.hidden, 0);
      }),
  );
}

// Asserts nothing, so it also runs on main: how long a message takes to reach the provider.
const manyFiles = (cwd: string) => {
  for (let folder = 0; folder < 60; folder += 1) {
    NodeFS.mkdirSync(NodePath.join(cwd, `src${folder}`));
    for (let file = 0; file < 50; file += 1) {
      NodeFS.writeFileSync(
        NodePath.join(cwd, `src${folder}`, `file${file}.ts`),
        `export const value = ${folder * 50 + file};\n`.repeat(40),
      );
    }
  }
};
const middle = (values: ReadonlyArray<number>) =>
  values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)]!;
for (const outside of [false, true]) {
  scenario(`timing ${outside ? "with" : "without"} outside edits`, manyFiles, ({ write, turn }) =>
    Effect.gen(function* () {
      yield* turn("one", ({ announce }) =>
        announce.pipe(Effect.andThen(Effect.sync(() => write("mine.txt", "0\n")))),
      );
      const toProvider: Array<number> = [];
      const toEnd: Array<number> = [];
      for (let round = 1; round <= 40; round += 1) {
        if (outside) write("src1/file1.ts", `// outside ${round}\n`);
        const result = yield* turn(`round ${round}`, ({ announce }) =>
          Effect.sleep(700).pipe(
            Effect.andThen(announce),
            Effect.andThen(Effect.sync(() => write("mine.txt", `${round}\n`))),
          ),
        );
        toProvider.push(result.toProviderMs);
        toEnd.push(result.toEndMs);
      }
      log(
        `TIMING ${outside ? "with" : "without"} outside edits, 3,000 files, 40 turns: provider had it after ${middle(toProvider)} ms (max ${Math.max(...toProvider)}); turn and checkpoint done after ${middle(toEnd)} ms (max ${Math.max(...toEnd)})`,
      );
    }),
  );
}
