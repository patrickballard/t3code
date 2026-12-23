# syncs.py <strace output> <row json line file>: which thread synced which file for how long, next to the stalls
import json, re, sys
from collections import defaultdict
pending, calls = {}, []
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"(\d+)\s+([\d.]+)\s+(fsync|fdatasync)\(\d+<([^>]*)>(?:\)\s*=\s*\S+\s*<([\d.]+)>|\s*<unfinished)", line)
    if m:
        tid, at, _, path, took = m.groups()
        if took is None: pending[tid] = (float(at), path)
        else: calls.append((float(at), tid, path.rsplit("/", 1)[-1], float(took)))
        continue
    m = re.match(r"(\d+)\s+([\d.]+)\s+<\.\.\. (?:fsync|fdatasync) resumed>.*<([\d.]+)>", line)
    if m and m[1] in pending:
        at, path = pending.pop(m[1]); calls.append((at, m[1], path.rsplit("/", 1)[-1], float(m[3])))
groups = defaultdict(list)
for at, tid, name, took in calls: groups[tid, name].append(took)
print("thread  file                 syncs  total s  longest s")
for (tid, name), took in sorted(groups.items()): print(f"{tid:7} {name:20} {len(took):5} {sum(took):8.2f} {max(took):10.3f}")
row = next((json.loads(l) for l in open(sys.argv[2]) if l.startswith('{"label"')), None)
if row:
    print("stalls over 100 ms (when the write was due, how long it waited) and the longest sync that overlaps:")
    for due, ms in row.get("stallTimes", []):
        end = due + ms / 1000
        over = sorted((c for c in calls if c[0] < end and c[0] + c[3] > due), key=lambda c: -c[3])[:3]
        print(f"  {due:.1f} {ms:6} ms  " + "; ".join(f"thread {t} {n} {took:.3f} s" for _, t, n, took in over))
