// node escaped-names.mjs <empty folder> [way]: hides everything with /all/, then brings single files back with rules: `?` for special characters (any), escaped with backslashes, escaped as classes.
import { createRequire } from "node:module"; import { pathToFileURL } from "node:url"; import { mkdirSync, writeFileSync } from "node:fs"; import { execFileSync } from "node:child_process";
const require = createRequire(`${process.cwd()}/package.json`);
const { FileFinder } = await import(pathToFileURL(require.resolve("@ff-labs/fff-node")).href);
const root = process.argv[2]; const windows = process.platform === "win32";
const names = ["plain.txt", "[id].txt", "[...slug].txt", "[[...slug]].txt", "[a", "a]", "[]x", "[!a].txt", "[^a].txt", "[a-z].txt", "{a,b}.txt", "{a", "a}", "!bang.txt", "#hash.txt", "a b.txt", " lead.txt", "(group)", "+plus", "@at", "~tilde", "^caret", "$dollar", "it's", "a&b;c", "a%20b", "comma,", "ünï.txt", "日本.txt", "-dash", "a=b"];
if (!windows) names.push("[[:alpha:]].txt", "*", "a*b.txt", "**", "?", "a?b.txt", "back\\slash.txt", "end\\", "\\[x].txt", "tail ", "two  ", " ", "*.log ", "[*]?\\ ", "line\nbreak.txt");
const decoys = ["i.txt", "d.txt", "x", "b.txt", "axb.txt", "l.txt", "s.txt", "_.txt", "backslash.txt", "a", "b"];
mkdirSync(`${root}/all/sub [id]`, { recursive: true });
execFileSync("git", ["init", "-q", root]);
for (const n of [...names, ...decoys]) { writeFileSync(`${root}/all/${n}`, "x"); writeFileSync(`${root}/all/sub [id]/${n}`, "x"); }
const entries = names.flatMap((n) => ["all/", `all/${n}`, "all/sub [id]/", `all/sub [id]/${n}`]);
const ways = {
  any: (e) => e.replace(/[\\*?[\n]| $/g, "?"),
  backslash: (e) => e.replace(/[\\*?[]| $/g, "\\$&"),
  class: (e) => e.replaceAll("\\", "\\\\").replace(/[*?[]| $/g, "[$&]"),
};
for (const [way, escape] of Object.entries(ways)) {
  if (process.argv[3] && way !== process.argv[3]) continue;
  // Everything inside is ignored, the folders themselves are not.
  const rules = ["/all/*", "/all/sub [[]id]/*", ...new Set(entries.map((e) => `!/${escape(e)}`))];
  const made = FileFinder.create({ basePath: root, aiMode: false, disableContentIndexing: true, disableMmapCache: true, disableWatch: true, extraIgnore: rules });
  if (!made.ok) { console.log(way, "failed", made.error); continue; }
  await made.value.waitForScan(10000);
  const got = new Set(made.value.fileSearch("", { pageSize: 1000 }).value.items.map((i) => i.relativePath.replaceAll("\\", windows ? "/" : "\\")));
  const want = names.flatMap((n) => [`all/${n}`, `all/sub [id]/${n}`]);
  const missing = want.filter((n) => !got.has(n)), extra = [...got].filter((n) => !want.includes(n));
  console.log(`${way}: ${want.length} wanted, ${missing.length} missing ${JSON.stringify(missing.slice(0, 30))}, ${extra.length} too many ${JSON.stringify(extra.slice(0, 30))}`);
  made.value.destroy();
}
setTimeout(() => process.exit(0), 200);
