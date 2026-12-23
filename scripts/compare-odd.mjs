// node compare-odd.mjs <main.json> <fix.json> <project>: counts the answers that differ, and shows every search where main finds something the fix does not
import { readFileSync } from "node:fs";
const [main, fix] = process.argv.slice(2, 4).map((file) => JSON.parse(readFileSync(file, "utf8"))), project = process.argv[4];
const place = (match) => match.replace(/:(?:\[.*|0)$/, ""), places = (row) => new Set(row.matches.map(place));
const count = {}, hidden = [];
main.forEach((m, index) => {
  const a = fix[index]; if (JSON.stringify(m.input) !== JSON.stringify(a.input)) throw new Error("other searches");
  const L = places(m), R = places(a), gone = [...L].filter((x) => !R.has(x)), more = [...R].filter((x) => !L.has(x)).length;
  const same = JSON.stringify(m.matches) === JSON.stringify(a.matches), lone = !/\S\s+\S/.test(m.input.query);
  const kind = m.failed || a.failed ? "failed" : gone.length > 0 ? "something is missing" : more > 0 ? (lone ? "more, a single word" : "more, several words") : !same ? "other ranges" : m.note !== a.note ? (a.note ? "invalid regex is new" : "invalid regex is gone") : "same";
  count[kind] = (count[kind] ?? 0) + 1;
  if (gone.length > 0) hidden.push({ m, a, gone, L, R });
});
console.log(`${main.length} searches:`, JSON.stringify(count));
for (const { m, a, gone, L, R } of hidden) {
  const { query, useRegex, wholeWord, caseSensitive, kind } = m.input;
  console.log(`  ${JSON.stringify(query)}${useRegex ? " regex" : ""}${wholeWord ? " whole word" : ""}${caseSensitive ? " match case" : ""}${kind ? ` ${kind}` : ""}: main ${L.size}${m.note ? " invalid" : ""}, fix ${R.size}${a.note ? " invalid" : ""}, missing ${gone.length}`);
  for (const at of gone.slice(0, 2)) {
    const cut = at.lastIndexOf(":"), line = cut > 0 ? readFileSync(`${project}/${at.slice(0, cut)}`, "utf8").split(/\r?\n/)[Number(at.slice(cut + 1)) - 1] : undefined;
    console.log(`      ${at}${line === undefined ? "" : ` ${JSON.stringify(line.replace(/ {20,}/g, "<spaces>")).slice(0, 140)}`}`);
  }
}
