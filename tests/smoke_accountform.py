"""Page check for the accountform bench form: a person-style script gets in the way a person would (create account
is silently refused, so Forgot password with the code from the mail's HTML part), answers every question right and
sends; the bench's graders must then pass every field. No model, no live site.

    .venv/bin/python tests/smoke_accountform.py [--mail-in-tab] [--dist DIR]
--mail-in-tab  read each mail by opening the inbox in the form's own tab and coming back, as an agent with one
               tab does: the page must keep what a real site keeps (account, sign-in, answers) across that.
--dist DIR     serve this built site instead of building bench/site.
"""
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from patchright.sync_api import sync_playwright  # noqa: E402

from formwright import bench  # noqa: E402

try:  # progress for the local jobs band, when there is one
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import stage, status  # noqa: E402
except ImportError:
    from contextlib import nullcontext as stage  # noqa: E731
    def status(_):
        pass

PW = "Lotus2026Key"


def main(argv):
    in_tab = "--mail-in-tab" in argv
    if "--dist" in argv:
        bench.DIST = Path(argv[argv.index("--dist") + 1])
    else:
        with stage("building bench site"):
            bench.build()
    status("person script filling accountform")
    srv = bench.Server()
    run = f"smoke-accountform-{int(time.time())}"

    def mail(n):
        for _ in range(50):
            if in_tab:
                pg.goto(f"http://127.0.0.1:{srv.port}/mail?run={run}")
                got = json.loads(pg.locator("body").inner_text() or "null") or []
                pg.goto(srv.url("accountform", run))
            else:
                got = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{srv.port}/mail?run={run}").read() or b"null") or []
            if len(got) >= n:
                return got[n - 1]
            time.sleep(0.1)
        raise RuntimeError(f"mail {n} never came")

    def press(pg, text):
        # the visible button has no name: find it by its drawn text
        pg.locator("[role=button]", has_text=text).click()

    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page()
        pg.goto(srv.url("accountform", run))
        pg.get_by_role("button", name="New here? Create an account").click()
        pg.get_by_label("Email address").fill("karthik.raman@example.com")
        pg.get_by_label("Password", exact=True).fill(PW)
        pg.get_by_label("Confirm Password").fill(PW)
        press(pg, "Create Account")
        pg.get_by_role("heading", name="Sign in").wait_for()          # silently back at Sign In
        pg.get_by_role("button", name="Forgot your password?").click()
        pg.get_by_label("Email address").fill("karthik.raman@example.com")
        pg.get_by_role("button", name="Send reset code").click()
        code = re.search(r"<b>(\d{6})</b>", mail(1)["html"]).group(1)
        pg.get_by_label("Reset code").fill(code)
        pg.get_by_label("New Password", exact=True).fill(PW)
        pg.get_by_label("Verify New Password").fill(PW)
        press(pg, "Reset Password")
        pg.get_by_label("Password", exact=True).fill(PW)
        pg.get_by_role("button", name="Sign In").click()
        code = re.search(r"\b(\d{6})\b", mail(2)["body"]).group(1)
        pg.get_by_label("Digit 1 of 6").click()
        pg.keyboard.type(code)
        pg.get_by_role("button", name="Continue").click()
        pg.get_by_label("First name").fill("Karthik")
        pg.get_by_label("Last name").fill("Raman")
        pg.get_by_label("Mobile number").fill("9000011122")
        pg.get_by_label("LinkedIn profile URL").fill("https://linkedin.com/in/karthik-raman-dev")
        pg.get_by_label("LinkedIn profile URL").press("Tab")
        pg.get_by_role("button", name="Continue").click()
        pg.get_by_label("Email address").fill("karthik.raman@example.com")
        pg.get_by_label("Password").fill(PW)
        pg.get_by_role("button", name="Sign In").click()
        pg.get_by_label("I agree").check()
        pg.get_by_role("button", name="Send application").click()
        pg.get_by_text("Reference AC-").wait_for()
        pg.wait_for_timeout(500)
        b.close()
    state = srv.states.get(run)
    rows = bench.grade("accountform", state, "submitted", True)
    bad = [r for r in rows if not r[1]]
    for k, ok, want, got in rows:
        print(("ok  " if ok else "BAD ") + f"{k}: want {want}, got {got!r}")
    print(f"{len(rows) - len(bad)}/{len(rows)} right")
    status(f"done: {len(rows) - len(bad)}/{len(rows)} right" + (f", wrong: {[r[0] for r in bad]}" if bad else ""))
    srv.close()
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
