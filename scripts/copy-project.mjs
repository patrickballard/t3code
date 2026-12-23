// node copy-project.mjs <folder>: copies the tracked regular files of the repository in the current folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
let copied = 0;
for (const file of execFileSync("git", ["ls-files", "-z"], { maxBuffer: 1 << 28 }).toString().split("\0")) {
  if (!file || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
  const to = path.join(process.argv[2], file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(file, to);
  copied++;
}
console.log(`${copied} files copied`);
