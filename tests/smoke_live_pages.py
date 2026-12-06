"""Page smoke for the live-trace pages (tests/pages/live_*.html): drives each page with plain Playwright the way a
person would and checks it behaves like the live page in its trace (what blocks, what is kept or thrown away, what
the form would send). A failure here is the page's, not the fill tool's. Writes each page's snapshot (mode "ai") to
logs/live-snapshots/ for writing targets.

Run: python tests/smoke_live_pages.py [page-substring ...]
"""
import asyncio
import json
import os
import sys
import tempfile
import time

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

SNAPS = os.path.join(os.path.dirname(__file__), "..", "logs", "live-snapshots")


async def hard(page_or_frame):
    return json.loads(await page_or_frame.evaluate("() => document.documentElement.dataset.hard"))


async def sent(p, key):
    return (await hard(p))["sent"].get(key)


def check(bad, what, ok):
    print(("  ok   " if ok else "  FAIL ") + what)
    if not ok:
        bad.append(what)


async def upload_modal(page, base, bad, tmp):
    await page.goto(f"{base}/live_upload_modal.html")
    cv = os.path.join(tmp, "cv.pdf")
    open(cv, "wb").write(b"%PDF-1.4\n")
    await page.set_input_files("#cv", cv)
    await page.wait_for_selector("[role=dialog][aria-modal=true]", timeout=2000)
    check(bad, "a modal notice appears after the upload", True)
    err = ""
    try:
        await page.get_by_role("textbox", name="First Name").click(timeout=2000)
    except Exception as e:  # noqa: BLE001
        err = str(e)
    check(bad, "a click on First Name under the notice is intercepted (like the live trace)", "intercepts pointer events" in err)
    await page.keyboard.press("Escape")
    check(bad, "Escape leaves the notice up", await page.locator("[role=dialog]").count() == 1)
    await page.get_by_role("button", name="OK").click()
    check(bad, "OK closes the notice and takes the file", await page.locator("[role=dialog]").count() == 0 and await sent(page, "Upload resume") == "cv.pdf")
    await page.get_by_role("textbox", name="First Name").click()
    await page.keyboard.type("Asha")
    check(bad, "First Name takes typing once the notice is gone", await sent(page, "First Name") == "Asha")


async def calendar_date(page, base, bad, _tmp):
    await page.goto(f"{base}/live_calendar_date.html")
    box = page.get_by_role("combobox", name="Preferred Start Date")
    await box.click()
    days = await page.locator("[role=dialog] [role=gridcell] button").all_inner_texts()
    check(bad, "the calendar's day buttons read 1..30 (what the live reply listed as options)", days[:3] == ["1", "2", "3"] and len(days) == 30)
    await page.keyboard.type("30/11/2026")
    await page.keyboard.press("Tab")
    check(bad, "typed 30/11/2026 is thrown away on leave", await box.input_value() == "" and await sent(page, "Preferred Start Date") == "")
    await box.click()
    await page.keyboard.type("30 Nov 2026")
    await page.keyboard.press("Tab")
    check(bad, "typed text in the box's own pattern is kept", await sent(page, "Preferred Start Date") == "2026-11-30")
    grad = page.get_by_role("combobox", name="When are you graduating?")
    await grad.click()
    for _ in range(4):
        await page.get_by_role("button", name="Previous month").click()
    await page.get_by_role("button", name="Wednesday 15 July 2026").click()
    check(bad, "a day button sets the date", await sent(page, "When are you graduating?") == "2026-07-15" and await grad.input_value() == "15 Jul 2026")
    check(bad, "the day button closes the calendar", await page.locator("[role=dialog]").count() == 0)


async def date_combobox(page, base, bad, _tmp):
    await page.goto(f"{base}/live_date_combobox.html")
    boxes = page.get_by_role("combobox")
    to = boxes.nth(1)
    await to.click()
    await page.keyboard.type("03/07/2026")
    await page.wait_for_timeout(600)
    check(bad, "typing in the date box opens no list", await page.locator("[role=listbox],[role=option]").count() == 0)
    await page.keyboard.press("Tab")
    check(bad, "typed dd/mm/yyyy is kept and sent after leaving", await to.input_value() == "03/07/2026" and await sent(page, "Date to") == "03/07/2026")
    await page.get_by_role("radio", name="I do not have the right to work here").check()
    await page.get_by_role("combobox", name="Do you agree to the above declaration?").select_option("Yes, I agree")
    s = (await hard(page))["sent"]
    check(bad, "the radio group and the select send", s.get("Please confirm your right to work in this country") == "I do not have the right to work here"
          and s.get("Do you agree to the above declaration?") == "Yes, I agree")


async def slow_keys(page, base, bad, _tmp):
    await page.goto(f"{base}/live_slow_keys.html")
    frame = page.frame_locator("#app")
    await frame.get_by_role("textbox", name="Address").wait_for()
    fr = page.frames[1]
    t = time.monotonic()
    for _ in range(20):
        await fr.evaluate("() => 1")
    per = (time.monotonic() - t) / 20
    print(f"  info one evaluate in the frame takes {per * 1000:.0f} ms")
    check(bad, "a call into the busy page takes 30+ ms (live: 30-60 ms on the slow page)", per > 0.03)
    addr = frame.get_by_role("textbox", name="Address")
    await addr.click()
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.press("Backspace")
    answer = "Flat 1704, Lakeshore Residency, Park School Road Extension, Ambattur"
    t = time.monotonic()
    await page.keyboard.type(answer)
    print(f"  info typing {len(answer)} keys with plain Playwright took {time.monotonic() - t:.1f} s")
    check(bad, "the address box takes the typed answer", await sent(fr, "Address") == answer)
    sch = frame.get_by_role("combobox", name="School name")
    await sch.click()
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.type("Institute of Tech")
    check(bad, "the school box shows suggestions", await frame.locator("[role=option]").count() > 0)
    await page.keyboard.press("Tab")
    check(bad, "the school box keeps typed text", (await sent(fr, "School name")) == "Institute of Tech")


async def location_suggest(page, base, bad, _tmp):
    await page.goto(f"{base}/live_location_suggest.html")
    box = page.get_by_label("Current location")
    await box.click()
    await page.keyboard.type("Chennai, Tamil Nadu, India")
    await page.wait_for_timeout(1500)
    sug = await page.locator(".dropdown-location").all_inner_texts()
    check(bad, "the server answers with its own spelling, not the typed text", sug[:1] == ["Chennai, Tamil Nadu, IND"] and len(sug) == 3)
    await page.keyboard.press("Tab")
    check(bad, "leaving with the suggestions shown empties the box (live: 'the box did not keep the text')",
          await box.input_value() == "" and await sent(page, "Current location") == "")
    await box.click()
    await page.keyboard.type("Chennai")
    await page.wait_for_timeout(1500)
    await page.get_by_text("Chennai, Tamil Nadu, IND", exact=True).click()
    check(bad, "a press on a suggestion stores it", await sent(page, "Current location") == "Chennai, Tamil Nadu, IND")
    await box.click()
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.type("Chennai")
    await page.wait_for_timeout(1500)
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    check(bad, "ArrowDown then Enter stores the first suggestion", await sent(page, "Current location") == "Chennai, Tamil Nadu, IND")


async def unit_addon(page, base, bad, _tmp):
    await page.goto(f"{base}/live_unit_addon.html")
    mu = page.locator("input[readonly]").nth(1)
    await mu.click()
    await page.keyboard.type("6")
    check(bad, "the Months unit box takes nothing and sends nothing", await mu.input_value() == "Months" and await sent(page, "Months") == "1")
    await page.locator("select").select_option("6")
    check(bad, "the months select sends", await sent(page, "Months") == "6")


PAGES = [("live_upload_modal", upload_modal), ("live_calendar_date", calendar_date), ("live_date_combobox", date_combobox),
         ("live_slow_keys", slow_keys), ("live_location_suggest", location_suggest), ("live_unit_addon", unit_addon)]


async def main(only):
    from patchright.async_api import async_playwright
    srv = serve()
    base = f"http://127.0.0.1:{srv.server_port}"
    os.makedirs(SNAPS, exist_ok=True)
    bad = []
    tmp = tempfile.mkdtemp()
    pages = [p for p in PAGES if not only or any(o in p[0] for o in only)]
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome", headless=True)
        for name, fn in track(pages, "live pages"):
            print(name)
            ctx = await b.new_context(viewport={"width": 1000, "height": 900})
            page = await ctx.new_page()
            try:
                await fn(page, base, bad, tmp)
                await page.goto(f"{base}/{name}.html")
                await page.wait_for_timeout(500)
                snap = await page.locator("body").aria_snapshot()
                open(os.path.join(SNAPS, name + ".yml"), "w").write(snap)
            except Exception as e:  # noqa: BLE001
                check(bad, f"{name}: {str(e).splitlines()[0][:200]}", False)
            await ctx.close()
        await b.close()
    srv.shutdown()
    result("completed" if not bad else "failed", f"done: {len(bad)} page checks fail" + (f": {bad[0][:80]}" if bad else ""))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
