"""Page check for tests/pages/picker_portal.html and picker_inline.html: a person clicking gets a choice in; typing
alone gets nothing in; an item holding more items shows them; a press on the box goes back to the first list; the
plain box beside them keeps typed text. No model.

    .venv/bin/python tests/smoke_picker.py
"""
import os
import sys

from patchright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from probe_tree_gaps import serve  # noqa: E402

try:  # progress for the local jobs band, when there is one
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status  # noqa: E402
except ImportError:
    def status(_):
        pass

PAGES = ["picker_portal.html", "picker_inline.html"]
TOP = ["Indeed Job Posting", "LinkedIn Job Posting", "Company Website", "Referral"]


def main():
    srv = serve()
    bad = []
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page()

        def expect(what, got, want):
            ok = got == want
            print(("ok  " if ok else "BAD ") + f"{what}: {got!r}, expected {want!r}", flush=True)
            if not ok:
                bad.append(what)

        for n, page in enumerate(PAGES, 1):
            status(f"picker page check {n}/{len(PAGES)}: {page}")
            pg.goto(f"http://127.0.0.1:{srv.server_port}/{page}")
            box = pg.get_by_role("searchbox").or_(pg.get_by_role("textbox")).first
            sent = lambda i=0: pg.evaluate(f"() => [...document.querySelectorAll('[data-sent]')][{i}].dataset.sent")
            shown = lambda: [t.strip() for t in pg.locator("[role=option]:visible, [role=menuitem]:visible").all_inner_texts()]
            leave = lambda: pg.mouse.click(5, pg.viewport_size["height"] - 5)

            box.click()
            pg.keyboard.type("Indeed", delay=30)
            leave()
            expect(f"{page}: typed Indeed and left", (sent(), box.input_value()), ("", ""))

            box.click()
            expect(f"{page}: a press opens the first list", shown(), TOP)
            pg.get_by_text("Referral", exact=True).click()
            expect(f"{page}: Referral shows its items", shown(), ["Employee Referral", "Agency Referral"])
            box.click()
            expect(f"{page}: a press on the box goes back", shown(), TOP)
            pg.get_by_text("Indeed Job Posting", exact=True).click()
            expect(f"{page}: picked Indeed Job Posting", (sent(), box.input_value()), ("Indeed Job Posting", ""))
            expect(f"{page}: the choice shows beside the box", pg.get_by_text("Indeed Job Posting").first.is_visible(), True)

            city = pg.locator("#city")
            city.click()
            pg.keyboard.type("Chennai", delay=30)
            pg.keyboard.press("Tab")
            expect(f"{page}: plain box keeps its text", sent(3), "Chennai")
        status("picker page check: picker_hostile.html")
        pg.goto(f"http://127.0.0.1:{srv.server_port}/picker_hostile.html")
        boxes = pg.get_by_role("textbox")
        boxes.nth(0).click()
        expect("hostile: a press on Referral source opens a dialog", pg.get_by_role("dialog").is_visible(), True)
        pg.locator("#newsrc").fill("x")
        boxes.nth(1).click()
        expect("hostile: Campaign's list only says Loading", shown(), ["Loading…"])
        boxes.nth(2).click()
        pg.get_by_text("Chennai office", exact=True).click()
        sent = pg.evaluate("() => [...document.querySelectorAll('[data-sent]')].map(q => q.dataset.sent)")
        expect("hostile: Office keeps the pick", sent, ["", "", "Chennai office"])
        expect("hostile: Office shows the pick nowhere", pg.get_by_text("Chennai office").count(), 0)
        b.close()
    srv.shutdown()
    status(f"done: picker page check {'ok' if not bad else 'WRONG: ' + ', '.join(bad)}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
