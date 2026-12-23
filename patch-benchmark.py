# Points the repository's own pipeline benchmark at a copy of this repository, as #62672 did.
import sys
path = "scripts/metrics/server/server-metrics.ts"
text = open(path).read()

def replace(old, new):
    global text
    assert text.count(old) == 1, (text.count(old), old)
    text = text.replace(old, new)

start = text.index("  yield* fs.makeDirectory(project);\n")
end = text.index("  if (options.forge !== undefined) yield* options.forge.setupProject(project);")
text = text[:start] + '  yield* run("cp", ["-R", process.env.BENCH_PROJECT!, project]);\n' + text[end:]
# A person reads the reply first: 1.5 seconds between turns, so the last checkpoint is taken before the edit.
replace(
    "    const marker = `bench-run-${20_000 + turn}`;\n    const started = yield* nowMs;\n    const sent = yield* server.threadSend",
    """    const marker = `bench-run-${20_000 + turn}`;
    yield* Effect.sleep("1500 millis");
    if (process.env.BENCH_EDIT === "yes") {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(`${server.project}/AGENTS.md`, `edit ${turn}\\n`);
    }
    const started = yield* nowMs;
    const sent = yield* server.threadSend""",
)
replace(
    """  const elapsed = (yield* nowMs) - first;
  const loop = yield* server.loopRead;
  return {
    toRequestMs: spread(toRequest),
    turnEndMs: spread(turnEnd),""",
    """  const elapsed = (yield* nowMs) - first;
  const loop = yield* server.loopRead;
  yield* Effect.sleep("1500 millis");
  const git = (...args: string[]) =>
    Effect.map(run("git", args, { cwd: server.project }), (result) => result.stdout.trim());
  const subjects = yield* git("log", "--all", "--format=%s");
  const started = subjects.split("\\n").filter((line) => line.startsWith("t3 checkpoint turn start "));
  const refs = (yield* git("for-each-ref", "--format=%(refname) %(objectname) %(parent)", "refs/t3")).split("\\n");
  // Turn N of the loop is edit N; the thread's first turn came before the loop.
  const held: string[] = [];
  for (const ref of refs) {
    const [name = "", commit = ""] = ref.split(" ");
    const text = yield* git("show", `${commit}:AGENTS.md`);
    held.push(`${name.split("/").at(-1)}=${/^edit \\d+/.exec(text)?.[0] ?? "-"}`);
  }
  const files = yield* FileSystem.FileSystem;
  yield* files.writeFileString(process.env.BENCH_COUNTS!, `${turns} turns, ${started.length} with a start snapshot | ${held.join(", ")}\\n`, { flag: "a" });
  return {
    toRequestMs: spread(toRequest),
    turnEndMs: spread(turnEnd),""",
)
open(path, "w").write(text)
