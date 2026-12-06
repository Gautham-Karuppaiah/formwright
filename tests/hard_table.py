"""Table of hard-page results, old code vs new: python tests/hard_table.py logs/hard-results-old.jsonl logs/hard-results-new.jsonl"""
import json
import sys


def load(p):
    out = {}
    for l in open(p):
        r = json.loads(l)
        out[(r["page"], r["q"], r["seed"])] = r
    return out


def cell(r):
    if not r:
        return "-"
    right = r["sent"] == r["expect"]
    if r["word"] == "ok" and not right:
        return "FAIL DISHONEST-OK"
    return ("pass" if right else "fail") + f" ({r['word']})" + (" +left open" if r.get("left_open") else "")


old, new = load(sys.argv[1]), load(sys.argv[2])
keys = list(dict.fromkeys(list(old) + list(new)))
print("| page | question | seed | old | new | new reply (first 160 chars) |")
print("|---|---|---|---|---|---|")
for k in keys:
    o, n = old.get(k), new.get(k)
    line = (n or o or {}).get("line", "").replace("|", "/").replace("\n", " ")[:160]
    print(f"| {k[0].replace('hard_', '').replace('.html', '')} | {k[1]} | {k[2]} | {cell(o)} | {cell(n)} | {line} |")
for name, d in (("old", old), ("new", new)):
    rs = list(d.values())
    print(f"\n{name}: {sum(r['sent'] == r['expect'] for r in rs)}/{len(rs)} right values, "
          f"{sum(r['word'] == 'ok' and r['sent'] != r['expect'] for r in rs)} dishonest ok, "
          f"{sum(1 for r in rs if r.get('submitted'))} runs with the form sent")
