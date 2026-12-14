"""Probe: which facts a page states through ARIA or HTML are missing from Playwright's snapshot (mode "ai", the
reading Playwright MCP gives the model). tests/pages/tree_gaps.html holds one fact per section, each with a token
found nowhere else; a fact is seen when its token is in the snapshot of that section. Sections named ctl-* hold
facts the snapshot prints: if one of them is missed, the probe itself is broken.
"""
import asyncio
import functools
import http.server
import os
import urllib.parse
import time
import re
import sys
import tempfile
import threading

try:  # progress for the local jobs band, when there is one
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import result, status, track  # noqa: E402
except ImportError:
    def result(*_a, **_k):
        pass
    def status(_):
        pass
    def track(items, _what=None):
        return items

PAGES = os.path.join(os.path.dirname(__file__), "pages")

# section id, what the fact is, a regex for its token in that section's snapshot
TOKENS = [
    ("slider-value", "plain-element slider value", r"37"),
    ("slider-value", "slider min/max", r"88"),
    ("spin-value", "plain-element spin box value", r"Quintilis"),
    ("number-limits", "number box max", r"91"),
    ("number-limits", "number box step", r"0\.25"),
    ("text-limits", "text box maxlength", r"17"),
    ("text-limits", "text box pattern", r"\[QZ\]"),
    ("file-chosen", "file box's chosen file", r"Zanzibar"),
    ("richtext-direct", "text typed directly in a role=textbox element", r"Zephyrtyped"),
    ("richtext-para", "text in a paragraph inside a role=textbox element", r"Zephyrpara"),
    ("html-required", "HTML required", r"required"),
    ("aria-required", "aria-required", r"required"),
    ("readonly", "HTML readonly", r"readonly|read-only|read only"),
    ("aria-readonly", "aria-readonly", r"readonly|read-only|read only"),
    ("haspopup", "has a popup list", r"popup|listbox"),
    ("autocomplete", "aria-autocomplete", r"autocomplete"),
    ("multiselect", "list allows several picks", r"multi"),
    ("aria-placeholder", "aria-placeholder", r"Quokkahint"),
    ("busy", "loading (aria-busy)", r"busy|loading"),
    ("current", "current step (aria-current)", r"current"),
    ("sort", "sort order", r"ascending|sort"),
    ("modal", "modal dialog", r"modal"),
    ("orientation", "orientation", r"vertical"),
    ("describedby", "description tied to the field", r"Zebradesc"),
    ("errormessage", "error message tied to the field", r"Zebraerr"),
    ("controls", "what a control controls", r"Zebrapanel|controls"),
    ("setsize", "list size (aria-setsize)", r"203"),
    ("setsize", "item position (aria-posinset)", r"41"),
    ("rowcount", "grid row count", r"977"),
    ("validity", "browser's own validity message", r"fill out|Please"),
    ("ctl-value", "CONTROL typed value", r"Quillvalue"),
    ("ctl-pressed", "CONTROL pressed on", r"pressed"),
    ("ctl-expanded", "CONTROL expanded", r"expanded"),
    ("ctl-invalid", "CONTROL invalid", r"invalid"),
    ("ctl-checked", "CONTROL ticked", r"checked"),
    ("ctl-select", "CONTROL select's chosen option", r"selected"),
]
# facts with no token: the section's snapshot is compared with another's, names and refs removed
SAME_AS = [
    ("pressed-off", "plain-button", "toggle that is off vs a plain button"),
    ("expanded-off", "plain-button", "closed dropdown button vs a plain button"),
]


class Pages(http.server.SimpleHTTPRequestHandler):
    """The test pages, plus /slow?ms=N: an empty reply after N ms, scaled by PRACTICE_SPEED like every
    page delay. A page that stands in for a server answer waits on this request, as a real site's answer is one."""
    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path != "/slow":
            return super().do_GET()
        ms = float(urllib.parse.parse_qs(url.query).get("ms", ["0"])[0])
        time.sleep(ms * float(os.environ.get("PRACTICE_SPEED") or 1) / 1000)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def log_message(self, *a):
        pass


def serve():
    h = functools.partial(Pages, directory=PAGES)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def shape(snap):
    return re.sub(r'"[^"]*"|\[ref=[^\]]+\]|: .*$', "", snap, flags=re.M).strip()


async def main():
    from patchright.async_api import async_playwright
    srv = serve()
    tmp = tempfile.mkdtemp()
    cv = os.path.join(tmp, "Zanzibar-cv.pdf")
    open(cv, "wb").write(b"%PDF-1.4\n")
    rows, broken = [], []
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome", headless=True)
        page = await b.new_page()
        await page.goto(f"http://127.0.0.1:{srv.server_port}/tree_gaps.html")
        await page.set_input_files("#file", cv)
        whole = await page.aria_snapshot(mode="ai")
        print("== whole-page snapshot\n" + whole + "\n==")
        snaps = {}
        for sid in track(sorted({t[0] for t in TOKENS} | {s for a in SAME_AS for s in a[:2]}), "sections"):
            snaps[sid] = await page.locator(f"section#{sid}").aria_snapshot(mode="ai")
        await b.close()
    for sid, what, rx in TOKENS:
        seen = bool(re.search(rx, snaps[sid]))
        rows.append((what, seen, sid))
        if what.startswith("CONTROL") and not seen:
            broken.append(what)
    for a, bb, what in SAME_AS:
        rows.append((what, shape(snaps[a]) != shape(snaps[bb]), a))
    print("\nfact | in snapshot | section snapshot")
    for what, seen, sid in rows:
        print(f"{what} | {'SEEN' if seen else 'MISSING'} | {snaps[sid].strip()!r}")
    gaps = [w for w, s, _ in rows if not s and not w.startswith("CONTROL")]
    print(f"\nmissing: {len(gaps)}/{sum(1 for w, *_ in rows if not w.startswith('CONTROL'))}: " + "; ".join(gaps))
    if broken:
        print("PROBE BROKEN, controls missed: " + "; ".join(broken))
        result("failed", f"probe broken: {len(broken)} controls missed")
        sys.exit(1)
    result("completed", f"{len(gaps)} facts missing from the snapshot; controls all seen")


if __name__ == "__main__":
    asyncio.run(main())
