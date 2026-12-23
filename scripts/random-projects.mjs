// node random-projects.mjs <new folder> <plain|ignore> <count> <seed>: small repositories with random ignore files, some files tracked and some not. `ignore` adds `.ignore` files.
// Needs a global gitignore with: .vscode/  *.log  dist/  house/  star/*
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);
const [root, kind, count, seed] = process.argv.slice(2);
let state = Number(seed);
const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (list) => list[Math.floor(random() * list.length)];
const some = (low, high, make) => Array.from({ length: low + Math.floor(random() * (high - low + 1)) }, make);
const folders = ["", "", "a", "dist", "house", ".vscode", "a/dist", "a/b", "dist/a", "house/b", "a/b/dist", "star", "star/a", "a b", "[id]"];
if (process.platform === "linux") folders.push("Dist"); // the other systems ignore case
const names = ["x.log", "y.log", "k.ts", "m.md", "x.ts", "settings.json", "[id].log", "a b.log", "note"];
const rule = () => {
  const sort = random();
  const body = sort < 0.25 ? pick(["*.log", "*.ts", "*.md", "x.*", "*", "?.log", "[xy].log", "note"])
    : sort < 0.55 ? pick(["dist/", "house/", ".vscode/", "a/", "b/", "star/", "a/b/", "dist", "house", "a/dist", "**/dist/", "a/**", "star/*", "/a", "/dist/", "/*"])
    : pick(["x.log", "k.ts", "settings.json", "a/x.log", "dist/x.log", "/x.log", "house/k.ts", "a/b/x.log", "**/k.ts", "dist/*", "house/*", ".vscode/settings.json", "\\[id].log", "a b.log"]);
  return `${random() < 0.35 ? "!" : ""}${body}\n`;
};
const rules = (low, high) => some(low, high, rule).join("");
const projects = Array.from({ length: Number(count) }, (_, index) => {
  const files = [...new Set(some(8, 22, () => pick(folders)).map((folder) => `${folder}${folder && "/"}${pick(names)}`))];
  const texts = Object.fromEntries(files.map((file) => [file, "x\n"]));
  if (random() < 0.8) texts[".git/info/exclude"] = rules(1, 4);
  if (random() < 0.6) texts[".gitignore"] = rules(1, 3);
  if (kind === "ignore" && random() < 0.5) texts[".ignore"] = rules(1, 3);
  for (const folder of new Set(files.map((file) => dirname(file)).filter((folder) => folder !== "."))) {
    if (random() < 0.2) texts[`${folder}/.gitignore`] = rules(1, 2);
    if (kind === "ignore" && random() < 0.15) texts[`${folder}/.ignore`] = rules(1, 2);
  }
  return { folder: `${root}/${kind}-${index}`, texts, tracked: files.filter(() => random() < 0.6) };
});
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < projects.length) {
    const { folder, texts, tracked } = projects[next++];
    mkdirSync(folder, { recursive: true });
    await run("git", ["init", "-q", folder]);
    for (const [file, text] of Object.entries(texts)) { mkdirSync(dirname(`${folder}/${file}`), { recursive: true }); writeFileSync(`${folder}/${file}`, text); }
    if (tracked.length > 0) await run("git", ["-c", "core.autocrlf=false", "-C", folder, "add", "-f", "--", ...tracked]);
  }
}));
console.log(`${projects.length} projects`);
