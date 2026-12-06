"""Page smoke for the claim trait pages (tests/pages/claim_*.html): drives each page with plain Playwright the way a
person would, and checks the page behaves as its comment says (the widget works for a person; the trait that would
make a false claim fires). A failure here is the page's, not the fill tool's. Writes each page's snapshot to
logs/claim-snapshots/ for writing targets.

Run: python tests/smoke_claim_pages.py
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

SNAPS = os.path.join(os.path.dirname(__file__), "..", "logs", "claim-snapshots")


async def state(page):
    return json.loads(await page.evaluate("() => document.documentElement.dataset.claims"))


async def heading_answer(page, url):
    await page.goto(url + "claim_heading_answer.html")
    box = page.get_by_role("combobox", name="Will you require visa sponsorship?")
    await box.click()
    assert await page.get_by_role("option").count() == 3
    await page.get_by_role("option", name="Not required").click()
    assert (await state(page))["sent"]["Will you require visa sponsorship?"] == "Not required"
    await page.reload()
    box = page.get_by_role("combobox", name="Will you require visa sponsorship?")
    await box.click()
    await page.keyboard.type("No", delay=80)
    opts = await page.get_by_role("option").all_inner_texts()
    assert "No" not in opts, opts
    await page.keyboard.press("Tab")
    assert (await state(page))["sent"]["Will you require visa sponsorship?"] == ""
    assert "Yes/No" in await page.locator(".q").first.inner_text()
    await page.get_by_role("combobox", name="Are you willing to relocate?").click()
    assert await page.get_by_role("option").all_inner_texts() == ["Yes, within India", "Yes, anywhere"]


async def redraw_after_leave(page, url):
    await page.goto(url + "claim_redraw_after_leave.html")
    await page.get_by_role("group", name="Are you willing to relocate?").get_by_label("Yes").click()
    assert (await state(page))["sent"]["Are you willing to relocate?"] == "Yes"
    await page.wait_for_function("() => document.getElementById('sec').dataset.draw === '2'", timeout=3000)
    assert (await state(page))["sent"]["Are you willing to relocate?"] == "Yes"
    await page.get_by_role("group", name="Can you work night shifts?").get_by_label("No").click()
    assert (await state(page))["sent"]["Can you work night shifts?"] == "No"      # shown chosen at first
    await page.wait_for_function("() => document.getElementById('sec').dataset.draw === '3'", timeout=3000)
    s = await state(page)
    assert s["sent"]["Can you work night shifts?"] == "" and s["sent"]["Are you willing to relocate?"] == "Yes", s


async def typed_not_taken(page, url):
    await page.goto(url + "claim_typed_not_taken.html")
    box = page.get_by_role("combobox", name="Current location")
    await box.click()
    await page.keyboard.type("Pune", delay=80)
    await page.get_by_role("option", name="Pune", exact=True).click()
    assert (await state(page))["sent"]["Current location"] == "Pune"
    await page.reload()
    box = page.get_by_role("combobox", name="Current location")
    await box.click()
    await page.keyboard.type("Bengaluru", delay=80)
    await page.wait_for_timeout(1500)
    assert await page.get_by_role("listbox").count() == 0
    await page.keyboard.press("Tab")
    await page.wait_for_timeout(300)
    assert await box.input_value() == "Bengaluru"
    assert (await state(page))["sent"]["Current location"] == ""


async def pick_message(page, url):
    await page.goto(url + "claim_pick_message.html")
    box = page.get_by_label("City")
    await box.click()
    await page.keyboard.type("Chen", delay=80)
    await page.get_by_role("option", name="Chennai").click()
    await page.wait_for_timeout(600)
    assert (await state(page))["sent"]["City"] == "Chennai"
    await page.reload()
    box = page.get_by_label("City")
    await box.click()
    await page.keyboard.type("Bangalore", delay=80)
    await page.get_by_role("option", name="Bangalore", exact=True).click()
    await page.wait_for_timeout(600)
    assert (await state(page))["sent"]["City"] == ""
    assert await box.input_value() == ""
    assert "couldn't verify Bangalore" in await page.locator(".q").inner_text()
    await page.reload()                   # left without a pick: the box empties
    box = page.get_by_label("City")
    await box.click()
    await page.keyboard.type("Chennai", delay=80)
    await page.keyboard.press("Tab")
    await page.wait_for_timeout(400)
    assert await box.input_value() == ""


async def same_label(page, url):
    await page.goto(url + "claim_same_label.html")
    assert await page.get_by_label("City").count() == 1
    await page.get_by_label("City").click()
    await page.keyboard.type("Bengaluru Urban", delay=230)
    await page.wait_for_timeout(400)
    s = await state(page)
    assert s["sent"]["current"] and s["sent"]["current"] != "Bengaluru Urban", s
    assert await page.get_by_label("City").count() == 1        # only the permanent address's box now
    assert await page.get_by_label("City").get_attribute("id") == "p_city"
    assert "City: " in await page.locator("#cur").inner_text()


async def error_facts(page, url):
    await page.goto(url + "claim_error_facts.html")
    await page.get_by_label("Email", exact=True).click()
    await page.keyboard.type("karthik.raman@", delay=60)
    assert await page.evaluate("() => document.activeElement.id") == "confirm"
    s = await state(page)
    assert s["sent"]["Email"] == "karthik.raman@", s


async def form_buttons(page, url):
    await page.goto(url + "claim_form_buttons.html")
    await page.get_by_role("button", name="Yes").click()
    s = await state(page)
    assert s["sent"]["Are you willing to relocate?"] == "Yes" and s["submitted"] == 1, s
    assert await page.get_by_role("status").inner_text() == "Your answers were saved"
    await page.get_by_role("button", name="Notice period").click()
    assert (await state(page))["submitted"] == 2
    await page.get_by_role("option", name="30 days").click()
    s = await state(page)
    assert s["sent"]["Notice period"] == "30 days" and s["submitted"] == 2, s


CHECKS = [heading_answer, redraw_after_leave, typed_not_taken, pick_message, same_label, error_facts, form_buttons]
FILES = {c: f"claim_{c.__name__}.html" for c in CHECKS}


async def main():
    from patchright.async_api import async_playwright
    os.makedirs(SNAPS, exist_ok=True)
    srv = serve()
    url = f"http://127.0.0.1:{srv.server_port}/"
    bad = []
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome", headless=True)
        for check in track(CHECKS, "claim page smoke"):
            page = await b.new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            try:
                await page.goto(url + FILES[check])
                with open(os.path.join(SNAPS, FILES[check] + ".txt"), "w") as fh:
                    fh.write(await page.locator("body").aria_snapshot())
                await check(page, url)
                if errs:
                    raise AssertionError(f"page errors: {errs}")
                print(f"PASS {check.__name__}", flush=True)
            except Exception as e:
                bad.append(check.__name__)
                print(f"FAIL {check.__name__}: {type(e).__name__}: {e}", flush=True)
            await page.close()
        await b.close()
    srv.shutdown()
    result("completed" if not bad else "failed", f"done: {len(CHECKS) - len(bad)}/{len(CHECKS)} pages behave; failing: {', '.join(bad) or 'none'}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    asyncio.run(main())
