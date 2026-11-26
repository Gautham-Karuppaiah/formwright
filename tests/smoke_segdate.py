"""Page check for tests/pages/segdate.html: a person pressing the shown date and typing gets the date in; the ways a
tool gets it wrong get it wrong for the page's own reasons (a value written without keys is thrown away; keys after
focusing the year box go to month). No model.

    .venv/bin/python tests/smoke_segdate.py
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


def main():
    srv = serve()
    bad = []
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page()

        def fresh():
            pg.goto(f"http://127.0.0.1:{srv.server_port}/segdate.html")

        def sent():
            pg.locator("h1").click()           # leave the widget: it redraws
            pg.wait_for_timeout(50)
            return pg.locator("#sent").text_content()

        def press(part):
            box = pg.locator(".show").bounding_box()
            x = box["x"] + (30 if part == "month" else 110)
            pg.mouse.click(x, box["y"] + box["height"] / 2)

        def expect(what, got, want):
            ok = got == want
            print(("ok  " if ok else "BAD ") + f"{what}: page sends {got!r}, expected {want!r}", flush=True)
            if not ok:
                bad.append(what)

        status("segdate page check 1/4: a person")
        fresh()
        press("month")
        pg.keyboard.type("06", delay=40)
        pg.keyboard.type("2024", delay=40)
        expect("person presses month, types 06 then 2024", sent(), "06/2024")

        status("segdate page check 2/4: a person fixing the year only")
        press("year")
        for _ in range(4):
            pg.keyboard.press("Backspace")
        pg.keyboard.type("2019", delay=40)
        expect("person presses year, clears it, types 2019", sent(), "06/2019")

        status("segdate page check 3/4: values written without keys")
        fresh()
        pg.get_by_role("spinbutton", name="Month").fill("06", force=True)
        pg.get_by_role("spinbutton", name="Year").fill("2024", force=True)
        expect("value written into both boxes (fill)", sent(), "/")

        status("segdate page check 4/4: keys after focusing the year box")
        fresh()
        pg.get_by_role("spinbutton", name="Year").focus()
        pg.keyboard.type("2024", delay=40)
        expect("focus year box, type 2024 (goes to month: 02, then year 024)", sent(), "02/024")
        b.close()
    srv.shutdown()
    status(f"done: segdate page check {'all right' if not bad else 'WRONG: ' + ', '.join(bad)}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
