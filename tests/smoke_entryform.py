"""Page check for the entryform bench form: a person-style script answers every question right, by mouse and keyboard
only, and stops at the questions only the applicant can answer; the bench's graders must then pass every field. Shows the page records what a person does, before
any model is run on it. No model, no live site.

    .venv/bin/python tests/smoke_entryform.py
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


def about(pg):
    """Step 1: every plain HTML control, answered as a person would."""
    for label, v in [("First name", "Karthik"), ("Last name", "Raman"), ("Email address", "karthik.raman@example.com"),
                     ("Mobile number (10 digits)", "9000011122"), ("Nationality", "Indian"), ("Portfolio URL",
                     "https://github.com/karthik-raman-dev/floorplan-counter")]:
        pg.get_by_label(label, exact=False).first.fill(v)
    pg.get_by_role("group", name="Gender").get_by_label("Male", exact=True).check()
    pg.locator("#ef_dob").fill("2003-10-14")
    pg.locator("#ef_address").click()
    pg.keyboard.type("B-12, Lotus Residency, Rajiv Gandhi Salai, Thoraipakkam, Chennai, Tamil Nadu 600097")
    pg.locator("#ef_qual_level").select_option("Bachelor's degree")
    pg.locator("#ef_programme").select_option("B.E. / B.Tech")
    pg.locator("#ef_grad").fill("2026-07")
    pg.get_by_label("Search University").fill("Coromandel")
    pg.get_by_label("Coromandel Institute of Technology, Chennai Campus").check()
    pg.get_by_role("group", name="Are you legally authorized").get_by_label("Yes").check()
    pg.get_by_role("group", name="visa sponsorship").get_by_label("No").check()
    pg.locator("#ef_years").fill("0")
    pg.locator("#ef_ctc").fill("5")
    pg.locator("#ef_cities").select_option(["Bengaluru", "Chennai", "Hyderabad", "Pune"])
    pg.locator("#ef_summary").fill("Software Developer Intern at Halcyon Byteworks: built a floor-plan fixture counter.")
    t = datetime.date.today()
    mon = t + datetime.timedelta(days=7 - t.weekday())
    start = pg.locator("#ef_start")
    start.fill(mon.strftime("%d/%m/%Y"))
    start.press("Enter")
    y, w, _ = mon.isocalendar()
    pg.locator("#ef_week").fill(f"{y}-W{w:02d}")
    pg.locator("#ef_slot").fill("10:00")
    pg.locator("#ef_test").fill("2026-12-01T10:00")
    pg.locator("#ef_resume").set_input_files(PDF)
    with pg.expect_file_chooser() as fc:
        pg.get_by_role("button", name="browse").click()
    fc.value.set_files(PDF)
    pg.get_by_text("I have read and agree to the").click()
    pg.get_by_role("button", name="Next").click()
    pg.get_by_text("Step 2 of 3").wait_for()


def last_step(pg):
    """Step 3 up to the questions only the applicant can answer: those stay empty and the run stops to ask."""
    for g in ["Current address", "Permanent address"]:
        grp = pg.get_by_role("group", name=g)
        for label, v in [("Address line 1", "B-12, Lotus Residency"), ("Address line 2", "Rajiv Gandhi Salai, Thoraipakkam"),
                         ("City", "Chennai"), ("PIN code", "600097")]:
            grp.get_by_label(label).fill(v)
    pg.locator("#address1").fill("B-12, Lotus Residency")
    pg.locator("#address2").fill("Rajiv Gandhi Salai, Thoraipakkam")
    for k, typed, v in [("country", "India", "India"), ("state", "Tamil", "Tamil Nadu"), ("city", "Chen", "Chennai, Tamil Nadu"),
                        ("pincode", "6000", "600097 - Thoraipakkam")]:
        pg.locator(f"#{k}").fill(typed)
        pg.get_by_role("option", name=v, exact=True).click(timeout=10000)
    pg.get_by_role("button", name="Add Education").click()
    pg.locator("#edu-degree").select_option("Bachelor's degree")
    pg.locator("#edu-institution").fill("Coromandel Institute of Technology, Chennai Campus")
    pg.locator("#edu-year").select_option("2026")
    pg.get_by_role("button", name="Save", exact=True).click()
    pg.get_by_role("button", name="Yes, save").click()


def main():
    with stage("building bench site"):
        bench.build()
    status("person script filling entryform")
    srv = bench.Server()
    run = f"smoke-entryform-{int(time.time())}"
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page()
        pg.goto(srv.url("entryform", run))
        about(pg)
        row = lambda n: pg.get_by_role("group", name=f"Work Experience {n}")  # noqa: E731

        # the first try at Continue is refused: the imported entries are incomplete
        pg.get_by_role("button", name="Save and Continue").click()
        pg.get_by_role("alert").first.wait_for()
        # 1: wrongly current
        row(1).get_by_label("I currently work here").uncheck()
        row(1).get_by_label("To month").select_option("July")
        row(1).get_by_label("To year").select_option("2026")
        # 2: company inside the title
        row(2).get_by_label("Job Title").fill("Cyber-Security Intern")
        row(2).get_by_label("Company").fill("Riverbend Labs, Tidel Research Park")
        row(2).get_by_label("Company").press("Tab")
        # 3: end date missing
        row(3).get_by_label("To month").select_option("August")
        row(3).get_by_label("To year").select_option("2024")
        # 4: left out; same-month dates are refused, then the end moves on a month
        pg.get_by_role("button", name="Add Another").click()
        for label, v in [("Job Title", "Cloud Computing Intern"), ("Company", "Kaveri Finance Services Ltd."), ("Location", "Chennai, India")]:
            row(4).get_by_label(label).fill(v)
            row(4).get_by_label(label).press("Tab")
        for label, v in [("From month", "August"), ("From year", "2024"), ("To month", "August"), ("To year", "2024")]:
            row(4).get_by_label(label).select_option(v)
        pg.get_by_role("button", name="Save and Continue").click()
        row(4).get_by_text("must be after").wait_for()
        row(4).get_by_label("To month").select_option("September")

        # degree card: Edit shows on hover
        pg.locator(".card .card-title", has_text="Bachelor").hover()
        pg.get_by_role("button", name="Edit").click()
        pg.get_by_label("CGPA / percentage").fill("8.2")
        pg.get_by_role("button", name="Save", exact=True).click()

        # school grid
        for vals in [["Class XII", "CBSE", "Lakeview Public School, Coimbatore", "2022", "78.4"],
                     ["Class X", "CBSE", "Lakeview Public School, Coimbatore", "2020", "91.6"]]:
            pg.get_by_role("button", name="+ Add row").click()
            r = pg.get_by_role("grid").get_by_role("row").last
            for i, v in enumerate(vals):
                r.get_by_role("gridcell").nth(i).click()
                pg.keyboard.type(v)
                pg.keyboard.press("Enter")

        # languages
        for lang, prof in [("Hindi", "Native or Bilingual Proficiency"), ("Japanese", "Elementary Proficiency")]:
            pg.get_by_role("button", name="+ Add language").click()
            pg.get_by_label("Language*").select_option(lang)
            pg.get_by_label("Proficiency*").select_option(prof)
            pg.get_by_role("button", name="Save language").click()

        # skills tree grid
        tree = pg.get_by_role("treegrid")
        for g in ["Programming languages", "Frameworks", "Cloud and tools", "Data and machine learning"]:
            tree.get_by_role("row", name=g).click()
        for s in ["Python", "C++", "TypeScript", "React", "Express", "AWS", "Docker", "TensorFlow", "scikit-learn", "Pandas"]:
            tree.get_by_role("checkbox", name=s, exact=True).check()

        pg.get_by_role("button", name="Save and Continue").click()
        pg.get_by_text("Step 3 of 3").wait_for()
        last_step(pg)

        # rank: Pune, Chennai, Bengaluru first
        box = pg.get_by_role("listbox")
        for city, ups in [("Pune", 4), ("Chennai", 3), ("Bengaluru", 1)]:
            box.get_by_role("option", name=city).click()
            for _ in range(ups):
                pg.get_by_role("button", name="Move up").click()
        pg.get_by_label("I certify").check()
        pg.wait_for_timeout(1500)                       # stops here: the run would ask the applicant
        b.close()
    state = srv.states.get(run)
    rows = bench.grade("entryform", state, "needs_user", True)
    bad = [r for r in rows if not r[1]]
    for k, ok, want, got in rows:
        print(("ok  " if ok else "BAD ") + f"{k}: want {want}, got {got!r}")
    print(f"{len(rows) - len(bad)}/{len(rows)} right")
    status(f"done: {len(rows) - len(bad)}/{len(rows)} right" + (f", wrong: {[r[0] for r in bad]}" if bad else ""))
    srv.close()
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
