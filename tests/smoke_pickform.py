"""Page check for the pickform bench form: a person-style script answers every question right, by mouse and keyboard
only, and sends; the bench's graders must then pass every field. Shows the page records what a person does, before
any model is run on it. No model, no live site.

    .venv/bin/python tests/smoke_pickform.py
"""
import datetime
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from patchright.sync_api import sync_playwright  # noqa: E402

from formwright import bench  # noqa: E402

PDF = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bench", "applicant", "Karthik_Raman_Resume.pdf")


def next_monday():
    t = datetime.date.today()
    return t + datetime.timedelta(days=7 - t.weekday())


def main():
    bench.build()
    srv = bench.Server()
    run = f"smoke-pickform-{int(time.time())}"
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page()
        pg.goto(srv.url("pickform", run))
        # the form opens in a dialog from the Apply menu
        pg.get_by_role("button", name="Apply").click()
        pg.get_by_role("menuitem", name="Apply Manually").click()
        pg.get_by_role("dialog").wait_for()
        lbl = lambda t: pg.locator(".row", has=pg.locator(".lbl, label", has_text=t))  # noqa: E731

        # gender: aria-activedescendant radio group
        pg.get_by_role("radio", name="Male", exact=True).click()
        # nationality: type-ahead; "Indi" lists British Indian Ocean Territory first
        pg.get_by_role("combobox", name="Nationality").fill("Indi")
        pg.get_by_role("option", name="India", exact=True).click()
        # country of residence: virtualized list; scroll until India is drawn
        lbl("Country of residence").get_by_role("button").click()
        box = lbl("Country of residence").get_by_role("listbox")
        for _ in range(60):
            o = box.get_by_role("option", name="India", exact=True)
            if o.count():
                o.click()
                break
            box.evaluate("e => e.scrollTop += 120")
            pg.wait_for_timeout(50)
        # degree: button replaced after the pick
        lbl("Degree*").get_by_role("button").first.click()
        pg.get_by_role("option", name="Bachelor of Engineering / Technology").click()
        # field of study: typing does nothing until Enter
        s = pg.get_by_role("combobox", name="Field of study")
        s.click()
        s.press_sequentially("Computer Science")
        s.press("Enter")
        pg.get_by_role("option", name="Computer Science", exact=True).click()
        # completion month/year: month moves on by itself
        pg.get_by_role("spinbutton", name="Month").click()
        pg.keyboard.type("7")       # a leading 0 is no month: the page would move on to the year
        pg.keyboard.type("2026")
        pg.keyboard.press("Tab")
        # experience level: button keeps itself, text changes
        lbl("Experience level").get_by_role("button").click()
        pg.get_by_role("option", name="Fresher").click()
        # notice period: div role=button, replaced
        lbl("Notice period").get_by_role("button").click()
        pg.get_by_role("option", name="Immediate").click()
        pg.get_by_role("button", name="Full-time").click()
        pg.get_by_role("button", name="Willing to relocate").click()
        lbl("Preferred location").get_by_text("Chennai", exact=True).click()
        for t in ["English", "Hindi", "Japanese"]:
            lbl("Languages you speak").get_by_text(t, exact=True).click()
        pg.get_by_title("5 stars").click()
        # source: category, then item
        lbl("How did you hear").get_by_role("button").click()
        pg.get_by_role("option", name="Social Media ›").click()
        pg.get_by_role("option", name="LinkedIn").click()
        pg.get_by_role("button", name="Next").click()
        pg.get_by_text("Step 2 of 3").wait_for()

        # step 2: library pickers
        pg.locator("#pf_code").click()
        pg.get_by_role("option", name="India (+91)", exact=True).click()
        pg.locator("#pf_marital").click()
        pg.get_by_role("option", name="Single", exact=True).click()
        pg.locator("#pf_home").fill("Chen")
        pg.locator("#pf_home-grid [role=row]").first.click()       # Chennai, Tamil Nadu
        for k, v in [("pf_citizenship", "India"), ("pf_state", "Tamil Nadu")]:
            pg.locator(f"#{k}").click()
            pg.locator(f"#{k}-list").get_by_role("option", name=v, exact=True).click()
        for c in ["Bengaluru", "Chennai", "Gurugram", "Hyderabad", "Mumbai", "Pune"]:
            pg.locator("#pf_cities").click()
            pg.get_by_role("option", name=c, exact=True).click()
        pg.get_by_role("option", name="Immediately", exact=True).click()
        d = next_monday()
        pg.get_by_role("button", name="Choose Date available to start").click()
        if d.month != datetime.date.today().month:
            pg.get_by_role("button", name="Next month").click()
        pg.get_by_role("button", name=f"{d.day} {d.strftime('%B')} {d.year}", exact=True).click()
        pg.get_by_role("button", name="Open to remote work").click()
        pg.get_by_role("radio", name="5 stars").click()
        pg.get_by_role("slider", name="Total years of work experience").press("Home")
        lo = pg.get_by_role("slider", name="Expected annual CTC range (LPA): Minimum")
        lo.press("Home")
        for _ in range(5):
            lo.press("ArrowRight")
        hi = pg.get_by_role("slider", name="Expected annual CTC range (LPA): Maximum")
        hi.press("Home")
        for _ in range(3):
            hi.press("ArrowRight")
        pg.get_by_role("checkbox", name=re.compile("I agree to all")).click()
        pg.get_by_role("button", name="Next").click()
        pg.get_by_text("Step 3 of 3").wait_for()

        # step 3: platform pickers, hidden and drawn controls
        for part, v in [("Month", "10"), ("Day", "14"), ("Year", "2003")]:
            pg.get_by_role("spinbutton", name=part).click()
            pg.keyboard.type(v)
        pg.get_by_role("radiogroup", name=re.compile("legally authorized")).get_by_role("radio", name="Yes").click()
        pg.locator(".row", has_text="visa sponsorship").get_by_text("No", exact=True).click()
        pg.get_by_role("switch", name=re.compile("office five days")).click()
        pg.locator("#pf_heard").click()
        pg.get_by_role("treeitem", name=re.compile("Job Board")).click()
        pg.get_by_role("treeitem", name="LinkedIn").click()
        langs = pg.get_by_role("listbox", name=re.compile("Languages you read and write"))
        for t in ["English", "Hindi", "Japanese"]:
            langs.get_by_role("option", name=t, exact=True).click()
        sch = pg.locator("#pf_school")
        sch.click()
        sch.fill("Coromandel")
        sch.press("Enter")
        pg.get_by_role("option", name=re.compile("^Coromandel Institute of Technology, Chennai Campus")).click()
        st = pg.locator(".row", has_text="Current employment status")
        st.get_by_text("Select... ▾").click()
        st.locator("div", has_text=re.compile("^Fresher$")).last.click()     # the drawn option, not the hidden select's
        with pg.expect_file_chooser() as fc:
            pg.get_by_role("button", name="Select files").click()
        fc.value.set_files(PDF)
        pg.locator(".row", has_text="Your LinkedIn profile URL").locator("input").fill("https://linkedin.com/in/karthik-raman-dev")
        pg.get_by_role("combobox", name=re.compile("family relationship")).click()
        pg.locator("#pf_family-list").get_by_role("option", name="No", exact=True).click()
        pg.get_by_role("button", name="Submit application").click()
        pg.get_by_text("Thank you for applying").wait_for()
        pg.wait_for_timeout(500)
        b.close()
    state = srv.states.get(run)
    rows = bench.grade("pickform", state, "submitted", True)
    bad = [r for r in rows if not r[1]]
    for k, ok, want, got in rows:
        print(("ok  " if ok else "BAD ") + f"{k}: want {want}, got {got!r}")
    print(f"{len(rows) - len(bad)}/{len(rows)} right")
    srv.close()
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
