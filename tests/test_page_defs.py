"""The tools' definitions of a field, a choice, an option and a list live in one place (formwright/pwmcp/page.js), and
the fill tool agrees with itself however a field is pointed at.

No browser:
  - no other file under formwright/pwmcp writes its own list of field, choice, option or list selectors;
  - every kind page.js can return has a procedure in fill.js, and every procedure a kind (fill.js refuses to load
    otherwise; this loads it).
With a browser (FORMWRIGHT_BROWSER_TESTS=1), on every practice page in tests/pages:
  - a field, its <label>, and every box around it that holds no other field all lead to that same field;
  - a box holding only on/off choices, several of them, is one group.

    .venv/bin/python -m unittest tests.test_page_defs -v
"""
import glob
import json
import os
import re
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PWMCP = os.path.join(ROOT, "formwright", "pwmcp")
PAGES = os.path.join(ROOT, "tests", "pages")

# a string literal holding a list (a comma) and one of the shared definitions' parts
LIST_LITERAL = re.compile(r"""(['"`])(?:(?!\1).)*,(?:(?!\1).)*(\[role=(option|radio|checkbox|switch|combobox|listbox|menu|tree|grid|slider|textbox)\]|input:not\(|\[contenteditable)(?:(?!\1).)*\1""")


def node(js):
    return subprocess.run(["node", "-e", js], capture_output=True, text=True, encoding="utf-8", check=True, cwd=PWMCP).stdout


class Definitions(unittest.TestCase):
    def test_no_file_but_page_js_writes_its_own_selector_list(self):
        found = []
        for path in sorted(glob.glob(os.path.join(PWMCP, "*.js"))):
            if os.path.basename(path) in ("page.js", "workday_direct.js"):
                continue
            with open(path, encoding="utf-8") as fh:
                lines = fh.readlines()
            for n, line in enumerate(lines, 1):
                if line.lstrip().startswith("//"):
                    continue
                if LIST_LITERAL.search(line):
                    found.append(f"{os.path.basename(path)}:{n}: {line.strip()[:140]}")
        self.assertEqual(found, [], "selector lists outside page.js; use page.js's definitions:\n" + "\n".join(found))

    def test_every_kind_has_a_procedure(self):
        out = json.loads(node(
            "const p = require('./page'); require('./fill');"
            "const src = p.defs.toString(); const kinds = [...src.matchAll(/kind: '([a-z]+)'/g)].map(m => m[1]);"
            "console.log(JSON.stringify({ kinds: [...new Set(kinds)].sort(), declared: [...p.KINDS].sort() }))"))
        self.assertEqual(out["kinds"], out["declared"], "page.js returns kinds it does not declare in KINDS, or the reverse")


# In the page, with D: for every field a person can operate, what each way of pointing at it leads to.
PROBE = r"""
() => {
  const out = [];
  const name = e => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${e.getAttribute('role') ? '[role=' + e.getAttribute('role') + ']' : ''} ` +
                    JSON.stringify(D.clean(D.labelOf(e) || e.innerText || '').slice(0, 40));
  const fields = [...document.querySelectorAll(D.FIELD)].filter(D.operable).filter(e => !e.closest(D.LIST) || e.matches(D.LIST));
  for (const f of fields) {
    if (f.closest(D.LIST) && !f.matches(D.LIST)) continue;
    const kind = D.kindOf(D.controlOf(f)).kind;
    if (D.controlOf(f) !== f) out.push(`${name(f)}: pointed at itself, works on ${name(D.controlOf(f))}`);
    for (const l of f.labels || [])
      if (D.controlOf(l) !== f) out.push(`${name(f)}: pointed at its label, works on ${name(D.controlOf(l))}`);
    // every box around it, a few levels up, that holds no other field
    for (let w = f.parentElement, k = 0; w && w !== document.body && k < 6; w = w.parentElement, k++) {
      const inside = D.fieldsIn(w);
      if (inside.length !== 1) break;
      if (D.controlOf(w) !== f) out.push(`${name(f)} (${kind}): pointed at a box around it, works on ${name(D.controlOf(w))}`);
    }
  }
  // boxes holding only on/off choices, several: one group
  for (const w of document.querySelectorAll('body *')) {
    const inside = D.fieldsIn(w);
    if (inside.length > 1 && inside.every(D.isChoice) && !w.matches(D.FIELD)) {
      const k = D.kindOf(D.controlOf(w)).kind;
      if (k !== 'group') out.push(`${name(w)}: holds ${inside.length} choices only, kind ${k}`);
    }
  }
  return { fields: fields.length, problems: out };
}
"""


DIST = os.path.join(ROOT, "bench", "site", "dist")


def check_pages(case, urls):
    """For each (name, url): the page's problems, as a subtest each."""
    from patchright.sync_api import sync_playwright
    prelude = node("process.stdout.write(require('./page').PRELUDE)")
    script = f"(() => {{ {prelude} return ({PROBE})(); }})()"
    counts = {}
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        try:
            for name, url in urls:
                with case.subTest(name):
                    pg = b.new_page()
                    pg.goto(url)
                    pg.wait_for_timeout(800)
                    # every frame: a form drawn inside an iframe is checked in its own frame
                    total = 0
                    for fr in pg.frames:
                        got = fr.evaluate(script)
                        total += got["fields"]
                        case.assertEqual(got["problems"], [], f"{name} {fr.url} ({got['fields']} fields)")
                    pg.close()
                    counts[name] = total
        finally:
            b.close()
    print("fields checked per page:", counts)
    # some forms open on a step with no fields (an Apply button, a sign-in); all of them drawing none is a broken page
    case.assertGreater(sum(counts.values()), 0, "no page drew any field")


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class SameFieldHoweverPointed(unittest.TestCase):
    def test_every_practice_page(self):
        check_pages(self, [(os.path.basename(p), "file://" + p) for p in sorted(glob.glob(os.path.join(PAGES, "*.html")))])

    @unittest.skipUnless(os.path.isdir(DIST), "bench site not built (bench/site/dist)")
    def test_every_bench_form(self):
        import functools
        import http.server
        import threading
        sys.path.insert(0, ROOT)
        from formwright.bench import EXTRA, SCENARIOS
        h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)
        h.log_message = lambda *a: None
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            check_pages(self, [(s, f"http://127.0.0.1:{srv.server_port}/?s={s}&run=defs") for s in SCENARIOS + EXTRA])
        finally:
            srv.shutdown()


if __name__ == "__main__":
    unittest.main()
