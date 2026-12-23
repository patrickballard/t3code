// Drives `codex app-server`, the mode the desktop and editor apps use, so a real Codex writes the session files.
// node live-session.mjs <codex> <project> <image> <stand-in port>    (CODEX_HOME, STANDIN_KEY and HISTORY_MODE come from the environment)
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const [codex, cwd, image, port] = process.argv.slice(2);
const provider = `model_providers.standin={name="standin",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",env_key="STANDIN_KEY"}`;
const child = spawn(codex, ["-c", 'model_provider="standin"', "-c", provider, "app-server"], { stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map(), events = [], listeners = new Set();
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id !== undefined && waiting.has(message.id)) { const { resolve, reject } = waiting.get(message.id); waiting.delete(message.id); return message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result); }
  events.push(message); for (const listener of listeners) listener(message);
});
let next = 0;
const call = (method, params) => new Promise((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); child.stdin.write(`${JSON.stringify({ id, method, params })}\n`); });
const until = (test, what) => new Promise((resolve, reject) => {
  const found = events.find(test); if (found) return resolve(found);
  const timer = setTimeout(() => { console.log("seen:", events.map((event) => event.method).join(" ")); reject(new Error(`no ${what}`)); }, 20_000);
  const listener = (event) => { if (test(event)) { clearTimeout(timer); listeners.delete(listener); resolve(event); } }; listeners.add(listener);
});
const text = (words) => ({ type: "text", text: words, text_elements: [] });
const picture = { type: "localImage", path: image };
const turnEnd = (threadId, turnId) => until((event) => event.method === "turn/completed" && event.params.threadId === threadId && event.params.turn.id === turnId, "end of the turn");
await call("initialize", { clientInfo: { name: "live-session", title: null, version: "0.0.0" }, capabilities: { experimentalApi: true } });
child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
const start = async () => (await call("thread/start", { model: "gpt-5", cwd, approvalPolicy: "never", sandbox: "danger-full-access", historyMode: process.env.HISTORY_MODE ?? null })).thread.id;
const talk = async (threadId, input) => (await call("turn/start", { threadId, input })).turn.id;

// One: words, then while Codex works a ! command, a picture without words and more words.
const one = await start();
const first = await talk(one, [text("Fix the login test")]);
await until((event) => event.method === "turn/started" && event.params.threadId === one, "start of the turn");
await call("thread/shellCommand", { threadId: one, command: "echo from the shell" });
await call("turn/steer", { threadId: one, expectedTurnId: first, input: [picture] });
await call("turn/steer", { threadId: one, expectedTurnId: first, input: [text("Also the docs")] });
await turnEnd(one, first);
await turnEnd(one, await talk(one, [picture, text("Why is this red?")]));

// Two: opens with a picture without words.
const two = await start();
await turnEnd(two, await talk(two, [picture]));
await turnEnd(two, await talk(two, [text("Make it blue")]));

// Three: opens with /review.
const three = await start();
const review = await call("review/start", { threadId: three, target: { type: "uncommittedChanges" }, delivery: "inline" });
await turnEnd(three, review.turn.id);
await turnEnd(three, await talk(three, [text("Fix the first finding")]));
child.stdin.end(); setTimeout(() => child.kill(), 2_000).unref();
child.on("exit", () => process.exit(0));
