// node record-shapes.mjs <codex home>: which records a real Codex session file holds, in order.
import * as fs from "node:fs";
import * as path from "node:path";
const root = path.join(process.argv[2], "sessions");
for (const file of fs.readdirSync(root, { recursive: true }).map(String).filter((name) => name.endsWith(".jsonl")).sort()) {
  console.log(path.basename(file));
  for (const line of fs.readFileSync(path.join(root, file), "utf8").trim().split("\n")) {
    const { type, payload: p = {} } = JSON.parse(line);
    const turn = p.turn_id ?? p.internal_chat_message_metadata_passthrough?.turn_id;
    const labels = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
    const text = (p.content ?? p.item?.content ?? []).map?.((block, index) => `${labels ? `[${labels[index]}] ` : ""}${block.type}:${JSON.stringify(block.text ?? "").slice(0, 50)}`).join(" ") ?? "";
    console.log(`  ${type} ${p.type ?? ""} ${p.role ?? p.item?.type ?? ""} ${p.history_mode ? `history_mode=${p.history_mode} cli=${p.cli_version}` : ""} ${turn ? `turn=${turn.slice(-6)}` : ""} ${text}`.replace(/ +/g, " "));
  }
}
