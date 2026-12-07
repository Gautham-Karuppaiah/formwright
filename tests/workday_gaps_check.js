'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {chromium} = require(process.argv[2]);
const workday = require('../formwright/pwmcp/workday');
const human = require('../formwright/pwmcp/human');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workday-gaps-'));
  process.env.FORMWRIGHT_WORKDAY_LOG = dir;
  const browser = await chromium.launch({headless: true});
  const page = await browser.newPage();
  await page.route('**/*', route => {
    if (route.request().url().includes('/schools')) return route.fulfill({json: {data: [{descriptor: 'Other'}]}});
    return route.fulfill({contentType: 'text/html', body: `<div data-automation-id="applyFlowMyExpPage"><div role="group" aria-labelledby="section"><h2 id="section">Education</h2><button data-automation-id="add-button">Add</button></div></div><button data-automation-id="pageFooterNextButton" onclick="document.querySelector('[data-automation-id=applyFlowMyExpPage]').setAttribute('data-automation-id','applyFlowReviewPage')">Save</button><button data-automation-id="pageFooterBackButton" onclick="document.querySelector('[data-automation-id=applyFlowReviewPage]').setAttribute('data-automation-id','applyFlowMyExpPage')">Back</button>`});
  });
  await page.goto('https://test.myworkdayjobs.com/form');
  const first = await workday.run(page, {action: 'save'});
  assert.equal(first.saved, false);
  assert.deepEqual(first.emptySections, ['Education']);
  assert.equal((await workday.run(page, {action: 'read'})).page, 'experience');
  const saved = await workday.run(page, {action: 'save', checkedEmptySections: ['Education']});
  assert.equal(saved.saved, true);
  assert.deepEqual(saved.page, ['review']);
  const back = await workday.run(page, {action: 'back'});
  assert.equal(back.moved, true);
  assert.deepEqual(back.page, ['experience']);
  await page.evaluate(() => fetch('/wday/calypso/cxs/jobapplication/test/schools?search=Other').then(r => r.json()));
  await page.waitForTimeout(100);
  const lines = fs.readFileSync(path.join(dir, 'network.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert(lines.some(r => r.event === 'end' && r.url.includes('/schools?search=') && r.body?.includes('Other')));
  await page.setContent(`<div data-automation-id="applyFlowMyExpPage"><div role="group" aria-labelledby="outer"><h2 id="outer">Service</h2><div role="group" aria-labelledby="row"><div><h3 id="row">Service 1</h3><button onclick="this.closest('[role=group]').remove()"><svg class="wd-icon-trash"></svg></button></div><input></div><button data-automation-id="add-button">Add</button></div></div>`);
  const rowRead = await workday.run(page, {action: 'read'});
  assert.deepEqual(rowRead.rowSections, []);
  assert.deepEqual(rowRead.removableRows, ['Service 1']);
  assert.equal((await workday.run(page, {action: 'removeRow', heading: 'Service 1'})).removed, true);
  assert.deepEqual((await workday.run(page, {action: 'read'})).rowSections, ['Service']);
  await page.setContent(`<div data-automation-id="applyFlowMyInfoPage"><div data-fkit-id="source--source">
    <label for="choice">Source</label><span data-automation-id="selectedItem">Old</span>
    <input id="choice" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="widget">
    <div data-associated-widget="widget" data-uxi-prompt-type="singleselect"><div data-uxi-widget-type="multiselectlist" hidden><div role="listbox"></div></div></div></div></div>
    <script>
    const input = document.querySelector('input'), popup = document.querySelector('[data-uxi-widget-type=multiselectlist]'), grid = popup.firstElementChild;
    function show(label, folder, suffix) {
      grid.innerHTML = '<div role="option" id="row'+suffix+'" aria-posinset="1" aria-setsize="1"><div data-automation-id="promptLeafNode" data-uxi-multiselectlistitem-hassidecharm="'+folder+'"><span data-automation-id="promptOption">'+label+'</span></div></div>';
      grid.firstElementChild.onclick = () => { if (folder) show('Career site', false, 'leaf'); else { document.querySelector('[data-automation-id=selectedItem]').textContent = label; popup.hidden = true; } };
    }
    input.onclick = () => { popup.hidden = false; show('Company', true, 'root'); };
    input.onkeydown = e => { if (e.key === 'Enter') show('Company', true, 'search'); if (e.key === 'Tab') popup.hidden = true; };
    </script>`);
  await human.withTimeScale(0.1, async () => {
    const folder = await workday.run(page, {action: 'fill', answers: {'Source': 'Company'}});
    const refused = folder.fields['information:source--source'];
    assert.match(refused.reason, /folder/);
    assert.deepEqual(refused.options, ['Career site']);
    const picked = await workday.run(page, {action: 'fill', answers: {'Source': ['Company', 'Career site']}});
    assert.equal(picked.fields['information:source--source'].status, 'filled');
    assert.deepEqual((await workday.run(page, {action: 'read'})).fields[0].value, ['Career site']);
    await page.locator('#choice').evaluate(el => el.onclick = () => { throw Error('already selected'); });
    const unchanged = await workday.run(page, {action: 'fill', answers: {'Source': 'Career site'}});
    assert.equal(unchanged.fields['information:source--source'].status, 'filled');
  });
  await page.setContent(`<div data-automation-id="applyFlowMyExpPage"><div data-fkit-id="education--school">
    <label for="school">School</label><input id="school" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="school-widget">
    <div data-associated-widget="school-widget" data-uxi-prompt-type="singleslect"><div data-uxi-widget-type="multiselectlist" hidden><div role="listbox" style="height:100px;overflow:auto"></div></div></div></div></div>
    <script>
    (() => { const input = document.querySelector('input'), popup = document.querySelector('[data-uxi-widget-type=multiselectlist]'), grid = popup.firstElementChild;
    document.body.dataset.opens = '0'; document.body.dataset.wheels = '0';
    grid.addEventListener('wheel', () => document.body.dataset.wheels++);
    input.onclick = () => { document.body.dataset.opens++; popup.hidden = false; grid.innerHTML = '<div style="height:50000px"></div>'; };
    input.onkeydown = e => { if (e.key === 'Enter') grid.innerHTML = '<div data-automation-id="multiSelectMessageContainer">No matches</div>'; if (e.key === 'Tab') popup.hidden = true; }; })();
    </script>`);
  await human.withTimeScale(0.1, async () => {
    const result = await workday.run(page, {action: 'fill', answers: {School: 'Missing University'}});
    assert.match(result.fields['experience:education--school'].reason, /search found no entry.*shorter or different words/i);
    assert.equal(await page.locator('body').getAttribute('data-opens'), '1');
    assert.equal(await page.locator('body').getAttribute('data-wheels'), '0');
  });
  await browser.close();
  fs.rmSync(dir, {recursive: true, force: true});
})().catch(e => { console.error(e); process.exit(1); });
