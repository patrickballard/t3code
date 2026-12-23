# batches.py <strace output> <batches.json>: what the thread that shrinks the database waits for inside a batch
import json, re, sys
from collections import defaultdict
CALL = r"(pread64|pwrite64|fsync|fdatasync|ftruncate)"
pending, calls = {}, []
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"(\d+)\s+([\d.]+)\s+" + CALL + r"\(\d+<([^>]*)>(.*)$", line)
    if m:
        tid, at, call, path, rest = m.groups(); name = path.rsplit("/", 1)[-1]
        took = re.search(r"<([\d.]+)>\s*$", rest)
        if took: calls.append((float(at), tid, call, name, float(took[1])))
        else: pending[tid] = (float(at), call, name)
        continue
    m = re.match(r"(\d+)\s+([\d.]+)\s+<\.\.\. " + CALL + r" resumed>.*<([\d.]+)>\s*$", line)
    if m and m[1] in pending:
        at, call, name = pending.pop(m[1]); calls.append((at, m[1], call, name, float(m[4])))
calls.sort()
batches = [(end / 1000 - ms / 1000, end / 1000, ms, pages) for end, ms, pages in json.load(open(sys.argv[2]))]
# The writer is the thread that writes the log.
wal = defaultdict(int)
for _, tid, call, name, _ in calls:
    if call == "pwrite64" and name.endswith("-wal"): wal[tid] += 1
writer = max(wal, key=wal.get); mine = [c for c in calls if c[1] == writer]
print("calls", len(calls), "of the writer", len(mine), "batches", len(batches))
import bisect
starts = [c[0] for c in mine]
rows = []
for start, end, ms, pages in batches:
    inside = mine[bisect.bisect_left(starts, start - 0.002):bisect.bisect_right(starts, end)]
    spent = defaultdict(float); count = defaultdict(int)
    for _, _, call, name, took in inside:
        key = {"pread64": "read", "pwrite64": "write"}.get(call, "sync") + (" log" if name.endswith("-wal") else " db")
        spent[key] += took * 1000; count[key] += 1
    rows.append((ms, pages, dict(spent), dict(count)))
def show(title, part):
    if not part: print(title, "none"); return
    part = sorted(part, key=lambda r: r[0]); mid = part[len(part) // 2]
    total = sum(r[0] for r in part); keys = sorted({k for r in part for k in r[2]})
    print(f"{title}: {len(part)} batches, median {mid[0]:.1f} ms, together {total/1000:.1f} s, of that " + ", ".join(f"{k} {100*sum(r[2].get(k,0) for r in part)/total:.0f}%" for k in keys) + "; reads of the database per batch, median " + str(sorted(r[3].get("read db", 0) for r in part)[len(part) // 2]))
show("all", rows)
show("up to 25 ms", [r for r in rows if r[0] <= 25])
show("25 to 100 ms", [r for r in rows if 25 < r[0] <= 100])
show("over 100 ms", [r for r in rows if r[0] > 100])
print("the ten longest batches (ms, pages, ms spent in, number of calls):")
for ms, pages, spent, count in sorted(rows, key=lambda r: -r[0])[:10]: print(f"  {ms:7.1f} {pages} " + " ".join(f"{k}={v:.0f}ms/{count[k]}" for k, v in sorted(spent.items())))
