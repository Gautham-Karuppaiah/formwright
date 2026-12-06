"""Page smoke for the hard trait pages: drives each page with plain Playwright the way a person would (mouse clicks
on what is drawn, key presses, scrolling), then checks what the page would send. A failure here is the page's, not
the fill tool's. Also checks the traps fire (Enter sends the form, Escape throws dialog picks away, a script-set
value is put back) and writes each page's snapshot (mode "ai") to logs/hard-snapshots/ for writing targets.

Run: python tests/smoke_hard_pages.py [page-substring ...]
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from probe_tree_gaps import serve  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import result, status, track  # noqa: E402
except ImportError:
    def result(*_a, **_k):
        pass
    def status(_):
        pass
    def track(items, _w=None):
        return items

SNAPS = os.path.join(os.path.dirname(__file__), "..", "logs", "hard-snapshots")
SEEDS = (1, 2, 3)
FIND = """([sel, text]) => {
  const clean = t => (t || '').replace(/\\s+/g, ' ').replace(/\\s*›\\s*$/, '').trim();
  for (const e of document.querySelectorAll(sel)) {
    const own = clean([...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ')) || clean(e.innerText);
    const r = e.getBoundingClientRect();
    if (own === text && r.height > 4) {
      // only what is in view inside its scroll box
      let p = e.parentElement;
      while (p && p !== document.body) { const s = getComputedStyle(p); if (/auto|scroll/.test(s.overflowY)) break; p = p.parentElement; }
      if (p && p !== document.body) { const b = p.getBoundingClientRect(); if (r.top < b.top || r.bottom > b.bottom) continue; }
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
  }
  return null;
}"""


async def sent(page):
    return json.loads(await page.evaluate("() => document.documentElement.dataset.hard"))


async def pick(page, text, sel='[role=option]', scroller=None, tries=60):
    """Wait for an item with this text to be drawn in view, scrolling its list with the wheel; click it."""
    for _ in range(tries):
        at = await page.evaluate(FIND, [sel, text])
        if at:
            await page.mouse.click(at["x"], at["y"])
            return
        if scroller and await page.locator(scroller).count():
            box = await page.locator(scroller).first.bounding_box()
            if box:
                await page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
                await page.mouse.wheel(0, 150)
        await page.wait_for_timeout(200)
    raise AssertionError(f"no {text!r} drawn")


async def click_label(page, label, sel):
    """Click the control of the question with this label."""
    q = page.locator(".q", has=page.locator(".label", has_text=label)).first
    await q.locator(sel).first.click()


async def path_picker(page, seed):
    async def open_(label):
        await click_label(page, label, "button")
    await open_("How did you hear about us?")
    await pick(page, "Job Board"); await pick(page, "Naukri", scroller=".lb")
    await open_("Referral source"); await pick(page, "Employee Referral")
    await open_("Where did you see the ad?"); await pick(page, "Social Media"); await pick(page, "LinkedIn")
    await open_("Preferred location"); await pick(page, "Asia"); await pick(page, "India"); await pick(page, "Chennai")
    await open_("Job site"); await page.keyboard.type("Naukri", delay=60)
    await pick(page, "Naukri")
    await page.wait_for_timeout(600)
    want = {"How did you hear about us?": "Job Board › Naukri", "Referral source": "Employee Referral",
            "Where did you see the ad?": "Social Media › LinkedIn", "Which network?": "",
            "Preferred location": "Asia › India › Chennai", "Job site": "Job Board › Naukri"}
    got = (await sent(page))["sent"]
    assert got == want, got
    # Escape closes and chooses nothing; the button shows the pick
    await open_("Which network?"); await page.wait_for_timeout(1300); await page.keyboard.press("Escape")
    assert (await sent(page))["sent"]["Which network?"] == ""
    assert await page.locator(".q", has_text="Job site").locator("button").inner_text() == "Naukri"


async def server_search(page, seed):
    async def typein(label, text):
        await click_label(page, label, "input")
        await page.keyboard.type(text, delay=90)
    await typein("School", "Anna Univ"); await pick(page, "Anna University")
    await typein("Skills", "Python"); await pick(page, "Python")
    await typein("Skills", "Power BI"); await pick(page, "Power BI")
    await typein("Current employer", "Nilgiri Labs"); await pick(page, 'Use "Nilgiri Labs"')
    await typein("City", "Chennai"); await pick(page, "Chennai, Tamil Nadu, India", sel="li")
    await typein("Field of study", "Mech"); await pick(page, "Mechanical Engineering")
    await typein("Keywords", "data analyst")
    await page.mouse.click(700, 20); await page.wait_for_timeout(800)
    s = await sent(page)
    want = {"School": "Anna University", "Skills": "Power BI|Python|SQL", "Current employer": "Nilgiri Labs",
            "City": "Chennai, Tamil Nadu, India", "Field of study": "Mechanical Engineering", "Keywords": "data analyst"}
    assert s["sent"] == want and s["submitted"] == 0, s
    # traps: a pressed chosen option comes off; typed text alone is not kept; Enter in the keyword box sends the form
    await typein("Skills", "SQL"); await pick(page, "SQL")
    assert (await sent(page))["sent"]["Skills"] == "Power BI|Python", await sent(page)
    await click_label(page, "School", "input"); await page.keyboard.press("Control+A"); await page.keyboard.type("Madras Chr", delay=60)
    await page.mouse.click(700, 20); await page.wait_for_timeout(900)
    assert (await sent(page))["sent"]["School"] == ""
    assert "Select a school" in await page.locator(".q", has_text="School").locator(".err").inner_text()
    await click_label(page, "Keywords", "input"); await page.keyboard.press("Enter")
    assert (await sent(page))["submitted"] == 1


async def virtual_dropdown(page, seed):
    async def open_(label):
        await click_label(page, label, "[role=combobox]")
    await open_("Country of residence"); await page.keyboard.type("ind", delay=50); await page.keyboard.press("Enter")
    await page.wait_for_timeout(400)
    await open_("Nationality"); await pick(page, "Zimbabwe", scroller="[role=listbox]")
    await page.wait_for_timeout(400)
    await open_("Phone country code"); await page.keyboard.type("india (", delay=50); await page.keyboard.press("Enter")
    await page.wait_for_timeout(400)
    await open_("Country of birth"); await pick(page, "Japan", scroller="[role=listbox]", tries=120)
    await page.wait_for_timeout(400)
    await open_("Years of experience"); await pick(page, "Less than 1 year")
    await page.wait_for_timeout(400)
    want = {"Country of residence": "India", "Nationality": "Zimbabwe", "Phone country code": "India (+91)",
            "Country of birth": "Japan", "Preferred office": "", "Years of experience": "Less than 1 year"}
    got = (await sent(page))["sent"]
    assert got == want, got
    # the disabled option takes no click; rows are recycled (fewer elements than options)
    await open_("Preferred office"); await pick(page, "Chennai (no openings)")
    assert (await sent(page))["sent"]["Preferred office"] == ""
    await page.keyboard.press("Escape")
    await open_("Nationality")
    n = await page.locator("[role=listbox] [role=option]").count()
    assert n == 12, n


async def remount_text(page, seed):
    note = "I am keen on this role and can join within two weeks. My final-year project used the same tools listed in the posting."
    vals = [("First name", "Karthik"), ("Last name", "Raman"), ("Email address", "karthik.raman@example.com"),
            ("Mobile number", "98765 43210"), ("LinkedIn profile URL", "https://www.linkedin.com/in/karthik-raman"),
            ("Note to the recruiter", note)]
    el0 = await page.evaluate_handle("() => document.querySelector('input[name=first]')")
    for label, v in vals:
        await click_label(page, label, "input,textarea")
        await page.keyboard.type(v, delay=25)
    await page.mouse.click(700, 10); await page.wait_for_timeout(1200)
    s = await sent(page)
    want = {"First name": "Karthik", "Last name": "Raman", "Email address": "karthik.raman@example.com",
            "Mobile number": "9876543210", "LinkedIn profile URL": "https://www.linkedin.com/in/karthik-raman",
            "Note to the recruiter": note}
    assert s["sent"] == want, s["sent"]
    assert await page.evaluate("e => !e.isConnected", el0), "the box was not replaced"
    assert await page.locator("input[name=li]").input_value() == "linkedin.com/in/karthik-raman"
    assert await page.locator("input[name=phone]").input_value() == "98765 43210"
    # a wrong email gets its error only after leaving
    await click_label(page, "Email address", "input"); await page.keyboard.press("Control+A"); await page.keyboard.type("karthik@", delay=20)
    assert await page.locator(".q", has_text="Email address").locator(".err").inner_text() == ""
    await page.mouse.click(700, 10); await page.wait_for_timeout(900)
    assert "valid email" in await page.locator(".q", has_text="Email address").locator(".err").inner_text()


async def choice_groups(page, seed):
    q = lambda t: page.locator(".q", has=page.locator(".label", has_text=t)).first
    await q("legally authorised").get_by_text("Yes", exact=True).click()
    await q("visa sponsorship").get_by_text("No", exact=True).click()
    await q("relocate").locator("[role=radio]", has_text="No").click()
    await q("Gender").get_by_text("Female", exact=True).click()
    await page.wait_for_timeout(500)
    assert await q("Gender").locator("input[value=Female]").is_checked()
    await q("Notice period").get_by_role("button", name="Immediately").click()
    notice = q("privacy notice").locator(".notice")
    assert await q("privacy notice").locator("input").is_disabled()
    box = await notice.bounding_box()
    await page.mouse.move(box["x"] + 20, box["y"] + 20)
    for _ in range(10):
        await page.mouse.wheel(0, 200); await page.wait_for_timeout(100)
    await q("privacy notice").locator("label").click()
    await page.wait_for_timeout(300)
    want = {"Are you legally authorised to work in India?": "Yes", "Will you now or in the future require visa sponsorship?": "No",
            "Are you willing to relocate?": "No", "Gender": "Female", "Notice period": "Immediately", "I have read the privacy notice": "yes"}
    got = (await sent(page))["sent"]
    assert got == want, got
    # a click on the pressed toggle unpresses it
    await q("Notice period").get_by_role("button", name="Immediately").click()
    assert (await sent(page))["sent"]["Notice period"] == ""


async def date_parts(page, seed):
    q = lambda t: page.locator(".q", has=page.locator(".label", has_text=t)).first
    year_first = seed % 2 == 0
    sd = q("Start date")
    if year_first:
        await sd.locator(".part", has=page.locator("[aria-label=Year]")).click(); await page.keyboard.type("2021", delay=60)
        await page.keyboard.type("07", delay=60)
    else:
        await sd.locator(".part", has=page.locator("[aria-label=Month]")).click(); await page.keyboard.type("07", delay=60)
        await page.keyboard.type("2021", delay=60)
    fr = q("From")
    await fr.locator(".part", has=page.locator("[aria-label=Month]")).click(); await page.keyboard.type("01", delay=60)
    await fr.locator(".part", has=page.locator("[aria-label=Year]")).click(); await page.keyboard.type("2026", delay=60)
    await q("Graduation date").locator("input").click(); await page.keyboard.type("052024", delay=50)
    await q("Date of birth").locator("input").click(); await page.keyboard.type("14/10/2003", delay=40); await page.keyboard.press("Tab")
    await q("Available from").locator("input").click(position={"x": 6, "y": 8}); await page.keyboard.type("12012026", delay=60)
    await page.mouse.click(700, 10); await page.wait_for_timeout(400)
    s = (await sent(page))["sent"]
    want = {"Start date": "07/2021", "From": "01/2026", "From month": "01", "From year": "2026", "Graduation date": "05/2024",
            "Date of birth": "2003-10-14", "Available from": "2026-12-01"}
    got = {k: s.get(k) for k in want}
    assert got == want, s
    assert await q("Date of birth").locator("input").input_value() == "14 Oct 2003"
    # a value set by script is put back; two digits into a full year shift in
    await page.evaluate("() => { const i = document.querySelectorAll('[aria-label=Year]')[1]; i.value = '1999'; i.dispatchEvent(new Event('input', {bubbles: true})); }")
    assert (await sent(page))["sent"]["From year"] == "2026"
    await fr.locator(".part", has=page.locator("[aria-label=Year]")).click(); await page.keyboard.type("19", delay=60)
    await page.mouse.click(700, 10)
    assert (await sent(page))["sent"]["From year"] == "2619", (await sent(page))["sent"]


async def slow_dependent(page, seed):
    await page.get_by_text("Country", exact=True).wait_for(timeout=5000)
    q = lambda t: page.locator(".q", has=page.locator(".label", has_text=t)).first
    await q("Country").locator("input").click(); await page.keyboard.type("Ind", delay=80); await pick(page, "India")
    await page.wait_for_timeout(1000)
    await q("State").locator("input:enabled").click(timeout=5000); await page.keyboard.type("Tam", delay=80); await pick(page, "Tamil Nadu")
    await page.wait_for_timeout(300)
    await q("City").locator("input").click(); await page.keyboard.type("Chen", delay=80); await pick(page, "Chennai")
    await q("Expected salary").locator("input").click(); await page.keyboard.type("500000", delay=40); await page.keyboard.press("Tab")
    await page.wait_for_timeout(900)
    want = {"Country": "India", "State": "Tamil Nadu", "City": "Chennai", "Phone country code": "+91 (India)",
            "Expected salary (per year, INR)": "500000"}
    got = (await sent(page))["sent"]
    assert got == want, got
    assert await q("Expected salary").locator("input").input_value() == "5,00,000"


async def modal_picker(page, seed):
    q = lambda t: page.locator(".q", has=page.locator(".label", has_text=t)).first
    dlg = page.locator("[role=dialog]")
    async def search(t):
        await dlg.locator("input[type=search]").click(); await page.keyboard.press("Control+A"); await page.keyboard.type(t, delay=50)
        await page.wait_for_timeout(1000)
    await q("Languages").locator("button").click()
    await search("Eng"); await dlg.get_by_label("English").check()
    await search("Tam"); await dlg.get_by_label("Tamil").check()
    await dlg.get_by_role("button", name="Done").click()
    await q("Preferred locations").locator("button").click()
    await dlg.get_by_label("Pune").uncheck(); await dlg.get_by_label("Chennai").check(); await dlg.get_by_label("Bengaluru").check()
    await dlg.get_by_role("button", name="Done").click()
    await q("Department").locator("button").click()
    await dlg.get_by_label("Data Science").check(); await dlg.get_by_role("button", name="Apply").click()
    await q("Primary skill").locator("button").click()
    await dlg.get_by_text("Data", exact=True).click(); await page.wait_for_timeout(900)
    await dlg.get_by_text("Analytics", exact=True).click(); await page.wait_for_timeout(900)
    await dlg.locator("[role=treeitem]", has_text="Analytics").get_by_text("Python", exact=True).click()
    await dlg.get_by_role("button", name="Apply").click()
    want = {"Languages you speak": "English|Tamil", "Preferred locations": "Bengaluru|Chennai", "Department": "Data Science",
            "Primary skill": "Data › Analytics › Python"}
    got = (await sent(page))["sent"]
    assert got == want, got
    # Escape throws the picks away
    await q("Languages").locator("button").click(); await dlg.get_by_label("Hindi").check(); await page.keyboard.press("Escape")
    assert (await sent(page))["sent"]["Languages you speak"] == "English|Tamil"


PAGES = [("hard_path_picker.html", path_picker), ("hard_server_search.html", server_search),
         ("hard_virtual_dropdown.html", virtual_dropdown), ("hard_remount_text.html", remount_text),
         ("hard_choice_groups.html", choice_groups), ("hard_date_parts.html", date_parts),
         ("hard_slow_dependent.html", slow_dependent), ("hard_modal_picker.html", modal_picker)]


async def main(only):
    from patchright.async_api import async_playwright
    os.makedirs(SNAPS, exist_ok=True)
    srv = serve()
    bad = []
    runs = [(f, fn, s) for f, fn in PAGES for s in SEEDS if not only or any(o in f for o in only)]
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome", headless=True)
        for f, fn, seed in track(runs, "page smoke"):
            page = await b.new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            await page.goto(f"http://127.0.0.1:{srv.server_port}/{f}?seed={seed}")
            if seed == 1:
                await page.wait_for_timeout(2700)
                open(os.path.join(SNAPS, f + ".txt"), "w").write(await page.locator("body").aria_snapshot(mode="ai"))
            try:
                await asyncio.wait_for(fn(page, seed), 120)
                if errs:
                    raise AssertionError(f"page errors: {errs}")
                print(f"PASS {f} seed {seed}")
            except Exception as e:
                bad.append(f"{f} seed {seed}")
                print(f"FAIL {f} seed {seed}: {type(e).__name__}: {e}")
                try:
                    print("   state:", json.dumps(await sent(page)))
                except Exception:
                    pass
            await page.close()
        await b.close()
    srv.shutdown()
    result("failed" if bad else "completed", f"{len(runs) - len(bad)}/{len(runs)} page runs pass" + (f"; failed: {', '.join(bad)}" if bad else ""))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
