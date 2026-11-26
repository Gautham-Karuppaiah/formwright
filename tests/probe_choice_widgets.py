"""Probe: today's formwright_fill on choice widgets a person can operate (tests/pages/choice_widgets.html).

Not a pass/fail suite yet: for each widget it prints what the tool said and what the page actually holds, and
classes the pair as right, false ok (said ok, page disagrees) or false not-done (said not done, page holds it).
"""
import asyncio
import functools
import http.server
import json
import os
import re
import sys
import tempfile
import threading

sys.path.insert(0, os.path.dirname(__file__))
try:  # progress for the local jobs band, when there is one
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status, track  # noqa: E402
except ImportError:
    def status(_):
        pass
    def track(items, _what=None):
        return items
from test_fill import session  # noqa: E402

PAGES = os.path.join(os.path.dirname(__file__), "pages")


def ref_of(snap, pattern):
    m = re.search("(?:" + pattern + r")[^\n]*?\[ref=((?:f\d+)?e\d+)\]", snap, re.M) or re.search(r"\[ref=((?:f\d+)?e\d+)\][^\n]*(?:" + pattern + ")", snap, re.M)
    if not m:
        raise LookupError(pattern + "\n" + "\n".join(l for l in snap.splitlines() if "Python" in l or "Platform" in l or "country" in l.lower())[:800])
    return m.group(1)


# name, how to find the target in the snapshot, value, page key, what the page should hold
CASES = [
    ("W1 button replaced after pick", r'button "Degree', "Bachelor's (B.A., B.S., B.B.A.)", "degree", "Bachelor's (B.A., B.S., B.B.A.)"),
    ("W2 button kept, text changes", r'button "Seniority', "Junior", "seniority", "Junior"),
    ("W3 div role=button replaced", r'button "Shirt size', "M", "shirt", "M"),
    ("W4 on/off toggle (aria-pressed)", r'button "Willing to relocate', "Yes", "relocate", True),
    ("W5 switch", r'switch "Email me about new roles', "Yes", "emails", True),
    ("W6 segmented buttons", r'group "Work mode', "Hybrid", "mode", "Hybrid"),
    ("W7 chips, no roles (ref of first chip)", r'generic \[ref=[^\]]+\] \[cursor=pointer\]: Python|: Python$', ["Python", "SQL"], "skills", ["Python", "SQL"]),
    ("W7b chips, target = question text", None, ["Python", "SQL"], "skills", ["Python", "SQL"], "Skills (pick all that apply)"),
    ("W8 cards, no roles (ref of a card)", r'generic \[ref=[^\]]+\] \[cursor=pointer\]: Platform|: Platform$', "Data", "team", "Data"),
    ("W9 star rating, plain spans", r'generic "1 star"', "4", "english", 4),
    ("W10 search list ignores typing until Enter", r'combobox "Field of Study', "Computer and Information Science", "subject", "Computer and Information Science"),
    ("W11 virtualized 200-item list", r'button "Country of residence|button "Choose a country', "India", "country", "India"),
]


KEYWORDS = {"W1": "Degree", "W2": "Seniority", "W3": "Shirt size", "W4": "relocate", "W5": "Email me", "W6": "Work mode|Remote|Hybrid",
            "W7": "Python|SQL|Skills", "W8": "Platform|Data|Preferred team", "W9": "star|Rate your", "W10": "Field of Study|Computer|Accounting",
            "W11": "Country|India|Choose a country"}


def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=PAGES)
    h.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


async def one(url, case, sem):
    name, pat, value, key, want = case[:5]
    label = case[5] if len(case) > 5 else None
    async with sem:
        with tempfile.TemporaryDirectory() as tmp:
            def field(snap):
                target = label or ref_of(snap, pat)
                return {"fields": [{"target": target, "name": name.split(" ", 1)[0], "value": value}]}
            try:
                out = await session([
                    ("browser_navigate", {"url": url}),
                    ("browser_snapshot", {}),
                    ("formwright_fill", field),
                    ("browser_wait_for", {"time": 1}),
                    ("browser_snapshot", {}),
                    ("browser_evaluate", {"function": "() => document.documentElement.dataset.truth"}),
                ], tmp)
            except Exception as e:
                return name, f"PROBE ERROR {e!r}", None, want, "error", ""
    reply = out[2]
    try:
        truth = json.loads(json.loads(out[5].split("### Result", 1)[1].strip().splitlines()[0]))
    except Exception:
        truth = {"_raw": out[5][:200]}
    got = truth.get(key)
    held = got == want
    said = "ok" if re.search(r"^ok ", reply, re.M) else "unsure" if re.search(r"^UNSURE ", reply, re.M) else "not done" if re.search(r"^NOT DONE ", reply, re.M) else "other"
    verdict = ("right" if (said == "ok") == held and said != "unsure" else
               "unsure (page holds it)" if said == "unsure" and held else
               "unsure (page lacks it)" if said == "unsure" else
               "FALSE OK" if said == "ok" else "FALSE NOT-DONE")
    snap = out[4]
    word = KEYWORDS[name.split(" ", 1)[0].rstrip("b")]
    lines = snap.splitlines()
    hits = [i for i, l in enumerate(lines) if re.search(word, l)]
    tree = "\n".join(lines[i] for i in sorted({j for h in hits for j in range(max(0, h - 1), min(len(lines), h + 4))}))
    return name, reply, got, want, verdict, tree


async def main():
    srv = serve()
    url = f"http://127.0.0.1:{srv.server_address[1]}/choice_widgets.html"
    sem = asyncio.Semaphore(4)
    tasks = [asyncio.create_task(one(url, c, sem)) for c in CASES]
    results = []
    for t in track(asyncio.as_completed(tasks), "choice widgets", total=len(tasks)):
        results.append(await t)
    results.sort(key=lambda r: r[0])
    for name, reply, got, want, verdict, tree in results:
        body = "\n".join(l for l in reply.splitlines() if not l.startswith("###")).strip()
        print(f"\n=== {name}: {verdict}\n  page holds {got!r}, wanted {want!r}\n  tool: {body[:700]}\n  snapshot after:\n{tree[:1500]}")
    counts = {}
    for r in results:
        counts[r[4]] = counts.get(r[4], 0) + 1
    print("\nSUMMARY", json.dumps(counts))
    status("done: " + ", ".join(f"{k} {v}" for k, v in counts.items()))
    srv.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
