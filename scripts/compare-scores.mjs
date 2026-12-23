// node compare-scores.mjs <a.json> <b.json>: whether two versions score every file alike.
import { readFileSync } from "node:fs";
const [a, b] = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8")));
let searches = 0, sameScores = 0, sameOrder = 0, shared = 0, differ = 0; const examples = [];
a.forEach((x, index) => {
  const y = b[index]; if (!x || !y) return; searches++;
  sameScores += x.total === y.total && x.list.map((entry) => entry[1]).join() === y.list.map((entry) => entry[1]).join();
  sameOrder += JSON.stringify(x.list) === JSON.stringify(y.list);
  const other = new Map(y.list);
  for (const [file, score] of x.list) if (other.has(file)) { shared++; if (other.get(file) !== score) { differ++; if (examples.length < 6) examples.push(`${x.kind} "${x.query}" ${file}: ${score} -> ${other.get(file)}`); } }
});
console.log(JSON.stringify({ searches, "same count and scores in every position": sameScores, "same order too": sameOrder, "files in both lists": shared, "scored differently": differ })); if (examples.length) console.log(examples.join("\n"));
