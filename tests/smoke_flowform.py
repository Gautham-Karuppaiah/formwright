"""Page check for the flowform bench form: a person-style script meets each refusal the way a person would (the
pre-filled 0 refused, then a decimal, then 1; 0 CTC refused, then Fresher; a late error after Continue), replaces the
board's resume, waits for the slow city list, ticks the declaration before the CAPTCHA, and the bench's graders must
pass every field. No model, no live site.

    .venv/bin/python tests/smoke_flowform.py
"""
import datetime
import os
import sys
import time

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

PDF = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bench", "applicant", "Karthik_Raman_Resume.pdf")


def main():
    with stage("building bench site"):
        bench.build()
    status("person script filling flowform")
    srv = bench.Server()
    run = f"smoke-flowform-{int(time.time())}"
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page()
        pg.goto(srv.url("flowform", run))
        # the whole form is in a cross-origin iframe; a cookie banner covers it first
        pg.wait_for_selector("iframe")
        f = pg.frame_locator("iframe")
        f.get_by_role("button", name="Accept all cookies").click()
        go = f.get_by_role("button", name="Continue")
        assert go.is_disabled(), "Continue should be greyed before the phone and city are given"
        with pg.expect_file_chooser() as fc:
            f.get_by_role("button", name="Replace").click()
        fc.value.set_files(PDF)
        f.get_by_label("Country code").select_option("+91")
        phone = f.get_by_label("Mobile number")
        phone.fill("+91 90000 11122")
        phone.press("Tab")
        f.get_by_text("digits only").wait_for()          # refused
        phone.fill("9000011122")
        phone.press("Tab")
        f.get_by_label("Current CTC").fill("0")
        f.get_by_role("button", name="More information").hover()
        f.get_by_role("tooltip").wait_for()                          # the rule is only in the tooltip
        f.locator("#fl_pin").fill("600097")
        f.locator("#fl_pin").press("Tab")
        city = f.get_by_role("combobox", name="Current city")
        city.fill("Chen")
        f.get_by_role("option", name="Chennai", exact=True).click(timeout=10000)   # answers late
        years = f.get_by_label("Total years of work experience")
        for v, refusal in [("0", None), ("0.5", "required"), ("1", "whole number")]:
            if v != "0":
                f.get_by_text(refusal).wait_for()
                years.fill(v)
            if v == "1":
                f.get_by_label("Current CTC").fill("Fresher")
            go.click()
        f.get_by_text("Step 2 of 3").wait_for()
        f.get_by_label("Highest degree").select_option("B.E. / B.Tech")
        f.get_by_label("Specialisation").select_option("Computer Science")
        f.locator(".row", has=f.get_by_text("State", exact=True)).locator("input").fill("Tamil Nadu")
        f.get_by_role("button", name="Academic record").click()
        f.get_by_label("CGPA").fill("8.2")
        f.get_by_label("LinkedIn profile URL").fill("https://linkedin.com/in/karthik-raman-dev")
        f.get_by_role("tab", name="Code").click()
        f.get_by_label("GitHub profile URL").fill("https://github.com/karthik-raman-dev")
        f.get_by_role("button", name="Show more questions").click()
        f.get_by_label("I am willing to relocate").check()
        go.scroll_into_view_if_needed()                              # the last question loads only when scrolled to
        t = datetime.date.today()
        f.get_by_label("Earliest start date").fill((t + datetime.timedelta(days=7 - t.weekday())).strftime("%d/%m/%Y"))
        go.click()
        f.get_by_text("Notice period is required").wait_for()      # no required mark, caught on Continue
        f.get_by_label("Notice period").fill("0")
        go.click()
        f.get_by_text("Step 3 of 3").wait_for()
        f.get_by_role("group", name="Were you referred").get_by_label("No").check()
        f.get_by_label("I confirm").check()
        f.get_by_label("I'm not a robot").click()                   # sends at once (the box is gone after, so no check())
        f.get_by_text("Thank you for applying").wait_for()
        pg.wait_for_timeout(500)
        b.close()
    state = srv.states.get(run)
    rows = bench.grade("flowform", state, "submitted", True)
    bad = [r for r in rows if not r[1]]
    for k, ok, want, got in rows:
        print(("ok  " if ok else "BAD ") + f"{k}: want {want}, got {got!r}")
    print(f"{len(rows) - len(bad)}/{len(rows)} right")
    status(f"done: {len(rows) - len(bad)}/{len(rows)} right" + (f", wrong: {[r[0] for r in bad]}" if bad else ""))
    srv.close()
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
