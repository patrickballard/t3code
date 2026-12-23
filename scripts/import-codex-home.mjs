// What T3 Code's own import reads from a Codex home. Run in apps/server:
// node import-codex-home.mjs <codex home> <project folder>
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as C from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
const [codexHome, project] = process.argv.slice(2);
const src = (file) => import(pathToFileURL(path.join(process.cwd(), "src", file)).href);
const [ServerConfig, ProjectStore, Runtime, Sqlite, ServerSettings, Scanner] = await Promise.all(
  ["config.ts", "orchestration-v2/ProjectStore.ts", "persistence/ProviderSessionRuntime.ts", "persistence/Sqlite.ts", "serverSettings.ts", "project/AgentSessionScanner.ts"].map(src),
);
console.log = ((print) => (line) => typeof line === "string" && /^(Importable|Skipped|Duplicate|AlreadyImported|  user|  assistant)/.test(line) && print(line))(console.log);
const home = fs.mkdtempSync(path.join(os.tmpdir(), "import-"));
const db = Sqlite.layerMemory;
const stores = Layer.mergeAll(ProjectStore.layer.pipe(Layer.provide(db)), Runtime.layer.pipe(Layer.provide(db)));
const instance = (driver, config, more = {}) => [C.ProviderInstanceId.make(driver), { driver: C.ProviderDriverKind.make(driver), config, ...more }];
const settings = ServerSettings.layerTest({
  providerInstances: Object.fromEntries([instance("claudeAgent", { homePath: path.join(home, "claude") }), instance("codex", { homePath: codexHome })]),
});
const layer = Scanner.layer.pipe(Layer.provideMerge(Layer.mergeAll(settings, ServerConfig.layerTest(home, path.join(home, "t3")), stores)));
const outcomes = await Effect.runPromise(
  Effect.gen(function* () {
    const scanner = yield* Scanner.AgentSessionScanner;
    return Array.from(yield* scanner.recentThreads(project).pipe(Stream.runCollect));
  }).pipe(Effect.provide(layer), Effect.scoped, Effect.provide(NodeServices.layer)),
);
for (const outcome of outcomes) {
  console.log(`${outcome._tag}  title: ${JSON.stringify(outcome.thread?.title)}`);
  for (const message of outcome.thread?.messages ?? []) console.log(`  ${message.role}: ${JSON.stringify(message.text.replaceAll(project, "<project>")).slice(0, 160)}`);
}
fs.rmSync(home, { recursive: true, force: true });
process.exit(0);
