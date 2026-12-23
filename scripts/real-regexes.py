# Regexes a developer would type for two spellings of the same thing: (A|B) word, from real lines.
import collections, json, os, random, re, sys
root, out, seed, count = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
random.seed(seed)
before = collections.defaultdict(set)
for folder, folders, files in os.walk(root):
    folders[:] = [f for f in folders if f not in ('node_modules', '.git', 'dist')]
    for name in sorted(files):
        if not name.endswith(('.ts', '.tsx', '.md', '.json', '.css', '.mjs', '.yml')): continue
        try: text = open(os.path.join(folder, name), encoding='utf8').read()
        except Exception: continue
        for line in text.split('\n'):
            words = line.split(' ')
            for a, b in zip(words, words[1:]):
                if a and b and len(a) < 30 and len(b) > 2 and len(b) < 30 and '\t' not in a + b: before[b].add(a)
esc = lambda s: re.sub(r'([\\^$.|?*+()\[\]{}])', r'\\\1', s)
pairs = []
for b, s in before.items():
    s = sorted(s)
    star = [w for w in s if re.search(r'[*?]', w)]
    for a in star:
        for c in s:
            if c != a and '/' in a + c: pairs.append((a, c, b))
pairs.sort(); random.shuffle(pairs)
rows = []
for a, c, b in pairs[:count]:
    if random.random() < .5: a, c = c, a
    rows.append({'query': f'({esc(a)}|{esc(c)}) {esc(b)}', 'useRegex': True, 'caseSensitive': random.random() < .5, 'limit': 500})
json.dump(rows, open(out, 'w'))
print(len(pairs), 'pairs;', *[r['query'] for r in rows[:12]], sep='\n  ')
