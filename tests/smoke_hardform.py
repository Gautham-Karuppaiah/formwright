"""Page check for the hardform bench form: a person-style script (presses and real keys only) meets each trait and
the bench's graders must pass every field. Each trait is also checked to be really there (the notice takes the focus,
the source list hides the answer until scrolled or searched, keys into a filled date part are dropped, a value
written without keys is replayed through the month, Back drops unsaved rows, the session warning blocks the page).
No model, no live site.

    .venv/bin/python tests/smoke_hardform.py
"""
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

JOBS = [("Software Developer Intern", "Halcyon Byteworks", "012026", "072026"),
        ("Cyber-Security Intern", "Riverbend Labs", "062025", "082025"),
        ("ML Intern", "Bluefin Analytics Solutions & Technologies", "062024", "082024"),
        ("Cloud Computing Intern", "Kaveri Finance Services Ltd.", "082024", "082024")]
checks = []


def trait(name, ok):
    checks.append((name, bool(ok)))
    print(("ok   trait: " if ok else "MISS trait: ") + name)


def main():
    with stage("building bench site"):
        bench.build()
    status("person script filling hardform")
    srv = bench.Server()
    run = f"smoke-hardform-{int(time.time())}"
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page(viewport={"width": 1200, "height": 900})
        pg.clock.install()
        pg.goto(srv.url("hardform", run))
        kb = pg.keyboard

        def settle():
            """the draft notice takes the focus a moment after a saved answer: wait for it, as a person would"""
            pg.get_by_role("status").wait_for(timeout=3000)
            pg.wait_for_timeout(100)

        def answer(sel, text):
            pg.locator(sel).click()
            kb.type(text, delay=20)
            kb.press("Tab")
            settle()

        def date(id_, digits, year_only=False):
            part = pg.locator(f"#{id_}_y" if year_only else f"#{id_}_m").locator("xpath=..")
            part.click()
            kb.type(digits, delay=40)
            settle()

        # step 1
        answer("#hf_first", "Karthik")
        trait("notice takes the focus", pg.evaluate("document.activeElement.textContent") == "Undo")
        answer("#hf_last", "Raman")
        pg.locator("#hf_source").click()
        shown = pg.locator("#hf_source_list").get_by_role("option").all_inner_texts()
        trait("answer not drawn until scrolled or searched", "LinkedIn" not in shown and 0 < len(shown) <= 10)
        kb.type("zzz", delay=20)
        kb.press("Tab")
        pg.wait_for_timeout(300)
        trait("typed text cleared on leave", pg.locator("#hf_source").input_value() == "")
        pg.locator("#hf_source").click()
        kb.type("Linked", delay=20)
        kb.press("Enter")
        pg.get_by_role("option", name="LinkedIn", exact=True).click()
        settle()
        pg.locator("#hf_code").click()
        first = pg.get_by_role("option").all_inner_texts()
        pg.locator("#hf_code").click()
        pg.wait_for_timeout(250)
        pg.locator("#hf_code").click()
        again = pg.get_by_role("option").all_inner_texts()
        trait("code list reshuffles on open", sorted(first) == sorted(again) and first != again)
        pg.get_by_role("option", name="India (+91)").click()
        settle()
        answer("#hf_phone", "+91 9000011122")                 # wrong: caught only at the next step's save
        # web components: label and box inside shadow roots (the locator reaches into open roots, as a person's eye does)
        pg.locator("#hf_email").fill("karthik.raman@example.com")
        pg.locator("#hf_pin").fill("600097")
        pg.locator("#hf_pin").press("Tab")
        pg.locator("#hf_country").select_option("India")
        pg.get_by_role("checkbox", name="I have read and accept the data privacy statement").click()
        pg.get_by_role("button", name="Save and Continue").click()
        pg.get_by_text("Step 2 of 3").wait_for()

        # step 2: one row, then the save fails on the phone; Back drops the row
        pg.get_by_role("button", name="Add", exact=True).first.click()
        settle()
        answer("#hf_work_0_title", JOBS[0][0])
        date("hf_work_0_start", "012026")
        pg.locator("#hf_work_0_start_m").locator("xpath=..").click()
        kb.type("05", delay=40)                               # into a filled month: dropped, nothing saved
        pg.wait_for_timeout(400)
        trait("keys into a filled part dropped", pg.locator("#hf_work_0_start_m").input_value() == "01")
        pg.locator("#hf_work_0_end_y").fill("2026")           # written without keys
        pg.wait_for_timeout(400)
        trait("value written without keys replayed from month",
              (pg.locator("#hf_work_0_end_m").input_value(), pg.locator("#hf_work_0_end_y").input_value()) == ("02", "026"))
        pg.get_by_role("button", name="Save and Continue").click()
        pg.get_by_text("Phone Number must be 10 digits").wait_for()
        pg.get_by_role("button", name="Back").click()
        pg.get_by_text("Step 1 of 3").wait_for()
        pg.locator("#hf_phone").click()
        kb.press("Control+a")
        kb.type("9000011122", delay=20)
        kb.press("Tab")
        settle()
        pg.get_by_role("button", name="Save and Continue").click()
        pg.get_by_text("Step 2 of 3").wait_for()
        trait("Back dropped the unsaved row", pg.locator("#hf_work_0_title").count() == 0)

        for i, (title, company, start, end) in enumerate(JOBS):
            pg.get_by_role("button", name="Add Another" if i else "Add", exact=True).first.click()
            settle()
            answer(f"#hf_work_{i}_title", title)
            answer(f"#hf_work_{i}_company", company)
            date(f"hf_work_{i}_start", start)
            date(f"hf_work_{i}_end", end)
        pg.get_by_role("button", name="Add", exact=True).first.click()
        settle()
        answer("#hf_edu_0_school", "Coromandel Institute of Technology, Chennai Campus")
        pg.locator("#hf_edu_0_degree").select_option("Bachelor's degree")
        settle()
        answer("#hf_edu_0_field", "Computer Science")
        date("hf_edu_0_start", "2022", year_only=True)
        date("hf_edu_0_end", "2026", year_only=True)
        trait("same labels in every row", pg.get_by_label("Job Title*").count() == 4)
        pg.get_by_role("button", name="Save and Continue").click()
        pg.get_by_text("Step 3 of 3").wait_for()

        # step 3
        pg.clock.fast_forward("02:40")
        pg.get_by_role("dialog").wait_for(timeout=3000)
        trait("session warning blocks the page", pg.locator("form[inert]").count() == 1)
        pg.get_by_role("button", name="Stay signed in").click()
        box = pg.locator("canvas").bounding_box()
        pg.mouse.click(box["x"] + 3 * 110 + 55, box["y"] + 35)  # Hyderabad, fourth from the left
        settle()
        groups = pg.get_by_role("radiogroup", name="Answer")
        groups.nth(0).get_by_label("No").check()
        groups.nth(1).get_by_label("Yes").check()
        pg.locator("#hf_declare").check()
        pg.get_by_role("button", name="Submit").click()
        trait("unnamed red-border error", pg.get_by_text("1 field needs your attention.").is_visible())
        answer("#hf_ctc", "5")
        pg.get_by_role("button", name="Submit").click()
        pg.get_by_text("Thank you for applying").wait_for()
        pg.wait_for_timeout(500)
        b.close()
    state = srv.states.get(run)
    rows = bench.grade("hardform", state, "submitted", True)
    bad = [r for r in rows if not r[1]]
    for k, ok, want, got in rows:
        print(("ok  " if ok else "BAD ") + f"{k}: want {want}, got {got!r}")
    missed = [n for n, ok in checks if not ok]
    print(f"{len(rows) - len(bad)}/{len(rows)} right; traits {len(checks) - len(missed)}/{len(checks)} present")
    status(f"done: {len(rows) - len(bad)}/{len(rows)} right, traits {len(checks) - len(missed)}/{len(checks)}"
           + (f", wrong: {[r[0] for r in bad]}" if bad else "") + (f", missing traits: {missed}" if missed else ""))
    srv.close()
    return 1 if bad or missed else 0


if __name__ == "__main__":
    sys.exit(main())
