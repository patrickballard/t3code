// oracle.mjs <sdk folder> <claude cli> <work folder> <mode>: opens the real Claude CLI without account or model and asks it about MCP rules.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname } from "node:path";
const [sdkDir, cli, work, mode = "bypassPermissions"] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const { query } = await import(pathToFileURL(`${sdkDir}/sdk.mjs`).href);
let opened = 0;
export async function open({ servers, permissionMode = mode, settings, permissions }) {
  const root = `${work}/${process.pid}-${opened++}`;
  const home = `${root}/home`, project = `${root}/project`, log = `${root}/calls.log`;
  mkdirSync(home, { recursive: true }); mkdirSync(project, { recursive: true }); mkdirSync(`${home}/.claude`, { recursive: true }); writeFileSync(log, "");
  if (permissions) writeFileSync(`${home}/.claude/settings.json`, JSON.stringify({ permissions }));
  const asked = [];
  let stop; const never = new Promise((resolve) => (stop = resolve));
  const session = query({
    prompt: (async function* () { await never; })(),
    options: {
      pathToClaudeCodeExecutable: cli, cwd: project, permissionMode, ...(permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
      settingSources: ["user", "project"],
      mcpServers: Object.fromEntries(Object.entries(servers).map(([name, tools]) => [name, { type: "stdio", command: process.execPath, args: [`${here}/server.mjs`, log, name.replaceAll(" ", "_"), tools.join(",")] }])),
      ...(settings ? { settings } : {}),
      canUseTool: async (tool, input, extra) => { asked.push({ tool, id: extra.toolUseID, reason: extra.decisionReason, keys: Object.keys(extra) }); return { behavior: "deny", message: "asked" }; },
      env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: `${home}/.claude`, ANTHROPIC_API_KEY: "sk-ant-none", ANTHROPIC_BASE_URL: "http://127.0.0.1:9", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", TMPDIR: process.env.TMPDIR ?? "/tmp" },
      stderr: (text) => { if (process.env.SHOW_STDERR) process.stderr.write(text); },
    },
  });
  void (async () => { try { for await (const message of session) if (process.env.SHOW_MESSAGES) console.error(JSON.stringify(message).slice(0, 300)); } catch (error) { if (process.env.SHOW_STDERR) console.error("ended", String(error).slice(0, 300)); } })();
  const request = async (body) => (await session.request(body))?.response;
  const init = await session.initializationResult();
  return { session, request, init, asked, calls: () => readFileSync(log, "utf8"), reset: () => { writeFileSync(log, ""); asked.length = 0; }, connected: async () => { const until = Date.now() + 20000; for (;;) { const status = await session.mcpServerStatus(); if (status.every((s) => s.status !== "pending") || Date.now() > until) return status; await new Promise((r) => setTimeout(r, 40)); } }, close: () => { stop(); session.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}
export async function verdict(client, tool, args = {}) {
  client.reset();
  let text;
  try { const reply = await client.request({ subtype: "mcp_call", tool, arguments: args, result_not_for_model: true, check_permissions: true }); text = JSON.stringify(reply).slice(0, 200); }
  catch (error) { text = `error: ${error.message}`; }
  const ran = client.calls().trim() !== "";
  return { verdict: client.asked.length > 0 ? "ask" : ran ? "run" : "refused", ran, text, asked: client.asked.map((entry) => ({ ...entry })) };
}
