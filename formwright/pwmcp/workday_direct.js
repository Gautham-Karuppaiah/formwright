'use strict';
// Workday application filler: one routine per field kind, each following the widget's own code
// (docs/workday/machines/*.md). A field is reported filled only when the page read back after the
// moves holds exactly the requested answer; anything else is refused with what the page shows.
// Clicks and typing go through the person-like input layer (human.js patches locator click/fill).

const fs = require('fs');
const path = require('path');
const human = require('./human');

const PAGES = {
  applyFlowMyInfoPage: 'information', applyFlowMyExpPage: 'experience',
  applyFlowPrimaryQuestionsPage: 'questions', applyFlowSecondaryQuestionsPage: 'questions-secondary',
  applyFlowSupplementaryQuestionsPage: 'questions-supplementary',
  applyFlowSelfIdentifyPage: 'self-identify', applyFlowVoluntaryDisclosuresPage: 'voluntary-disclosures',
  applyFlowMyAvailabilityPage: 'availability', applyFlowReviewPage: 'review',
};
const MAX_UPLOAD = 5242880;
const pause = human.pause;
// This direct wrapper has no MCP tab config. Use MCP's default actionability timeout.
const ACTION_MS = 5000;

// ---------- matching ----------
const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s*\*\s*$/, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const same = (a, b) => norm(a) === norm(b) && norm(a) !== '';
function closest(labels, answer, n = 10) {
  const want = new Set(norm(answer).split(' ').filter(Boolean));
  const score = l => { const t = norm(l).split(' '); return t.filter(w => want.has(w)).length / Math.max(1, Math.max(t.length, want.size)); };
  return [...new Set(labels)].map(l => [score(l), l]).sort((a, b) => b[0] - a[0]).slice(0, n).map(x => x[1]);
}
// Shorter searches for a name a list may spell its own way: the part before a comma, bracket or spaced dash,
// then its first two words, then the first word.
function shorterSearches(text) {
  const words = s => s.split(/\s+/).filter(Boolean);
  const head = text.split(/\s*[,(\u2013\u2014]\s*|\s+-\s+/)[0].trim();
  const out = [head, words(head).slice(0, 2).join(' '), words(text)[0] || ''];
  return [...new Set(out)].filter(s => s.length >= 3 && norm(s) !== norm(text));
}
const SEARCH_AGAIN = words => `The search found no entry for "${words}". Try shorter or different words for the same answer, such as part of the name or a known short form, or a broader entry such as a city or "Other"; then choose the closest sensible entry shown.`;
const NOT_IN_LIST = 'Workday has no entry with exactly these words. Pick the shown label that means the same as the ' +
  "applicant's answer, as the applicant would, and send it; if none does, choose the closest sensible one (such as \"Other\").";

function pairedEntries(question, answer, file = process.env.FORMWRIGHT_WORKDAY_PAIRINGS) {
  if (!file || typeof answer !== 'string') return [];
  try {
    const pairs = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(pairs)) return [];
    return [...new Set(pairs.filter(p => same(p.question, question) && same(p.answer, answer) &&
      typeof p.entry === 'string' && p.entry.trim() && !same(p.entry, answer)).map(p => p.entry))];
  } catch { return []; }
}

// ---------- page facts (read only) ----------
function applicationState() {
  const shown = el => el && el.getClientRects().length && el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true});
  return {pages: Object.entries(PAGES_IN).filter(([id]) => shown(document.querySelector(`[data-automation-id="${id}"]`))).map(([, n]) => n),
    errors: [...document.querySelectorAll('[data-automation-id="errorHeading"] li')].filter(shown).map(item => {
      const label = item.querySelector('[aria-describedby]');
      const text = (label?.getAttribute('aria-describedby') || '').split(/\s+/).map(id => document.getElementById(id)?.innerText?.trim()).filter(Boolean).join(' ');
      return {field: (label?.innerText?.trim() || item.innerText.trim()).replace(/^Error\s*-\s*/, ''), text};
    }),
    rowSections: [...document.querySelectorAll('[data-automation-id=add-button]')].filter(shown)
      .map(b => b.closest('[role=group]')).filter(s => s && !s.querySelector('[data-fkit-id$="--null"], [role=group][aria-labelledby]'))
      .map(s => s.getAttribute('aria-labelledby')).map(id => id && document.getElementById(id)?.innerText.trim()).filter(Boolean),
    loading: Boolean(shown(document.querySelector('[data-automation-id=applyFlowLoadingPage]'))),
    saving: Boolean(document.querySelector('[data-automation-id=pageFooterNextButton]')?.matches(':disabled,[aria-disabled=true]')),
  };
}
const state = page => page.evaluate(`(() => { const PAGES_IN = ${JSON.stringify(PAGES)}; return (${applicationState})(); })()`);

// Every visible field: kind from the controls Workday renders for it, value as shown, no list opened.
function discover() {
  const shown = el => Boolean(el && el.getClientRects().length && el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}));
  const text = el => (el?.innerText || '').trim().replace(/\s+/g, ' ');
  const datePart = el => {
    const marker = el.getAttribute('data-automation-id') || '';
    const section = marker.match(/dateSection(Month|Day|Year)-input$/i)?.[1];
    return (section || el.getAttribute('aria-label') || '').toLowerCase();
  };
  const rowIds = [...document.querySelectorAll('[data-fkit-id$="--null"]')].map(el => el.getAttribute('data-fkit-id'));
  const allIds = [...document.querySelectorAll('[data-fkit-id]')].map(el => el.getAttribute('data-fkit-id'));
  const position = (prefix, n) => {
    const marked = rowIds.filter(r => r.match(/^(.*)-[0-9]+--null$/)?.[1] === prefix).indexOf(`${prefix}-${n}--null`);
    if (marked >= 0) return marked;
    const nums = [...new Set(allIds.map(x => x.startsWith(prefix + '-') ? x.slice(prefix.length + 1).match(/^(\d+)--/)?.[1] : null).filter(Boolean))];
    return nums.indexOf(n);
  };
  return [...document.querySelectorAll('[data-fkit-id]')].filter(el => shown(el) && /--(?!null$)/.test(el.getAttribute('data-fkit-id'))).map(root => {
    const id = root.getAttribute('data-fkit-id');
    const own = sel => [...root.querySelectorAll(sel)].filter(el => el.closest('[data-fkit-id]') === root);
    const has = sel => own(sel).some(shown);
    let group, field, row = null;
    const m = id.match(/^(.*)-(\d+)--(.+)$/);
    if (m) {
      const pos = position(m[1], m[2]);
      if (pos >= 0) { group = m[1]; field = m[3]; row = pos; }
    }
    if (row === null) { const i = id.indexOf('--'); group = id.slice(0, i); field = id.slice(i + 2); }
    // A list inside a row (specialties in a certification) carries the outer row's internal number: name every
    // outer row by its position too, so answer names stay the same between reads.
    group = group.replace(/^(.*?)-(\d+)--/, (whole, outer, n) => {
      const at = position(outer, n);
      return at >= 0 ? `${outer}[${at}]--` : whole;
    });
    const multiPrompt = '[data-uxi-prompt-type=multiselect], [data-automation-type=multiSelectPrompt]';
    let kind = null;
    // The file picker is drawn only while the field holds fewer than its maximum files (L95235): rows count too.
    if (own('input[type=file]').length || own('[data-automation-id=file-upload-item-name]').length) kind = 'upload';
    else if (has('[role=spinbutton]')) kind = 'date';
    else if (has('input[data-uxi-widget-type=selectinput]') || has('[data-automation-id=selectedItem]'))
      kind = root.matches(multiPrompt) || own(multiPrompt).length ? 'multipicker' : 'prompt';
    else if (has('textarea')) kind = 'multiline';
    else if (own('input[type=radio]').length) kind = 'choice';
    else if (own('input[type=checkbox]').length) kind = own('input[type=checkbox]').length > 1 ? 'multi-select' : 'checkbox';
    else if (has('button[aria-haspopup=listbox]')) kind = 'dropdown';
    else if (has('input:not([type]),input[type=text],input[type=tel],input[type=email]')) kind = 'text';
    if (!kind) {
      // Never drop a shown field: containers of other fields are skipped, text with no control is read-only,
      // and anything else is reported with what it shows so the model can act on it.
      // A repeatable section with only its Add button is listed under rowSections instead.
      if ([...root.querySelectorAll('[data-fkit-id]')].some(shown) || !text(root) ||
          root.querySelector('[data-automation-id=add-button]')) return null;
      // A child Workday has no widget for draws the fixed text "Loading..." (Hne fallback L108101-108103), inside its
      // sub-section group (wne L107499); read-only children draw their value as text (one L107141).
      const heading = root.getAttribute('aria-labelledby') && document.getElementById(root.getAttribute('aria-labelledby'));
      const body = text(root).replace(text(heading), '').trim();
      kind = /^(Loading\.\.\.\s*)+$/.test(body) || own('input,textarea,button,select,[role=button],[role=checkbox],[role=radio],[role=combobox],[contenteditable=true]')
        .some(shown) ? 'unknown' : 'read-only';
    }
    // A frame draws its own label for the same input, empty when the control carries the words (L93211, L93188).
    const optLabel = el => text(el.closest('label') || (el.id && [...root.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`)].find(l => shown(l) && text(l))));
    const options = own('input[type=radio],input[type=checkbox]').map(el => ({label: optLabel(el), checked: el.checked, disabled: el.disabled}));
    const controls = own('input,textarea,button,[role=spinbutton]');
    // The field frame draws <label for=input id> (legend for a group), "*" appended when required (L93164-93240, L105121).
    const ids = new Set(controls.map(c => c.id).filter(Boolean));
    // A frame can draw an empty label while the control carries its own (availability checkboxes: jee label "",
    // RightLabeledCheckbox label, L126287, L126226): the first shown label with text names the field.
    const named = l => shown(l) && text(l);
    // A sub-section group names itself by aria-labelledby on its heading (wne L107499-107520).
    const heading = root.getAttribute('aria-labelledby') && document.getElementById(root.getAttribute('aria-labelledby'));
    const label = text(own('legend').find(named) || own('label[for]').find(l => named(l) && ids.has(l.htmlFor)) || own('label').find(named))
      || controls.find(c => c.hasAttribute('aria-label'))?.getAttribute('aria-label') || text(heading) || '';
    let value;
    if (kind === 'text' || kind === 'multiline') value = (own('textarea')[0] || own('input')[0])?.value || '';
    else if (kind === 'dropdown') value = text(own('button[aria-haspopup=listbox]').find(shown));
    else if (kind === 'prompt' || kind === 'multipicker') value = own('[data-automation-id=selectedItem]').filter(shown).map(text);
    else if (kind === 'date') value = own('[role=spinbutton]').map(el => `${el.getAttribute('aria-label')}=${el.value}`).join(' ');
    else if (kind === 'upload') value = [...root.querySelectorAll('[data-automation-id=file-upload-item-name]')].map(text);
    else if (kind === 'checkbox') value = options[0]?.checked ?? false;
    else if (kind === 'unknown' || kind === 'read-only') value = text(root).replace(label, '').trim().slice(0, 300);
    else value = options.filter(o => o.checked).map(o => o.label);
    // Field lines share automation id inputAlert; errors have ids error<n>-<input>, warnings alert<n>-<input> (L93245-93251).
    const lines = kind => [...root.querySelectorAll(`[data-automation-id=inputAlert][id^="${kind}"]`)].filter(shown).map(text).join(' ') || null;
    const errorText = lines('error');
    const warning = lines('alert');
    const required = Boolean(own('[aria-required=true],[required]').length) || /\*\s*$/.test(label);
    const parts = kind === 'date' ? own('[role=spinbutton]').map(el => ({name: datePart(el), value: el.value})) : undefined;
    return {id, group, field, row, label, kind, options: kind === 'choice' || kind === 'multi-select' || kind === 'checkbox' ? options : [],
      value, required, errorText, warning, parts};
  }).filter(Boolean).concat(slotDays());
  // Availability days are drawn without the field frame (timeSlots renderer cke -> lke, L126529-126580,
  // L126410-126520): a heading button (aria-controls, aria-expanded; Expandable Target E0 L95893) over a
  // section[role=group] of time buttons with aria-pressed (K_e L126102-126146). A closed day keeps its
  // buttons drawn, hidden (T0 L95874). The section id ends in the day's property name (ike L126366);
  // the section is "availability" (N_e L126028). The heading is disabled while flexible or noneWorks is set (L126431).
  function slotDays() {
    const scope = document.querySelector('[data-automation-id=applyFlowMyAvailabilityPage]');
    if (!scope) return [];
    return [...scope.querySelectorAll('button[aria-controls][aria-expanded]')].filter(shown).map(target => {
      const ctrl = target.getAttribute('aria-controls');
      const box = document.getElementById(ctrl);
      if (!box || !box.matches('[role=group]')) return null;
      const field = ctrl.split('-').pop();
      const options = [...box.querySelectorAll('button[aria-pressed]')].map(b => ({
        label: (b.textContent || '').trim().replace(/\s+/g, ' '), checked: b.getAttribute('aria-pressed') === 'true', disabled: target.disabled}));
      return {id: `availability--${field}`, group: 'availability', field, row: null,
        label: (target.textContent || '').trim().replace(/\s+/g, ' '), kind: 'slots', options,
        value: options.filter(o => o.checked).map(o => o.label), required: false, errorText: null, warning: null,
        control: ctrl, open: target.getAttribute('aria-expanded') === 'true', locked: target.disabled};
    }).filter(Boolean);
  }
}

async function inventory(page, name) {
  const items = await page.evaluate(discover);
  for (const it of items) it.answerId = `${name}:${it.row == null ? it.group : `${it.group}[${it.row}]`}--${it.field}`;
  return items;
}
const reply = items => items.map(it => {
  const out = {id: it.id, answerId: it.answerId, label: it.label, kind: it.kind};
  if (it.row != null) out.row = it.row;
  if (it.required) out.required = true;
  if (it.value !== '' && !(Array.isArray(it.value) && !it.value.length)) out.value = it.value;
  if (it.options.length && it.kind !== 'checkbox') out.options = it.options.map(o => o.label);
  if (it.errorText) out.error = it.errorText;
  if (it.warning) out.warning = it.warning;
  return out;
});

// ---------- waiting ----------
const inflight = new WeakMap();
function track(page) {
  if (inflight.has(page)) return;
  const live = new Map();
  inflight.set(page, live);
  page.on('request', r => live.set(r, Date.now()));
  page.on('requestfinished', r => live.delete(r));
  page.on('requestfailed', r => live.delete(r));
}
// Quiet = no request younger than 5 s in flight, no busy marker, and the page unchanged for 300 ms.
async function quiet(page, limit = 15000) {
  const end = Date.now() + limit;
  let last = null, since = Date.now();
  while (Date.now() < end) {
    const now = Date.now();
    const pending = [...(inflight.get(page) || new Map()).values()].some(t => now - t < 5000);
    const sig = await page.evaluate(() => {
      const shown = el => el.getClientRects().length && el.checkVisibility();
      const busy = [...document.querySelectorAll('[aria-busy=true],[data-automation-id=wd-LoadingPanel],[data-automation-id=applyFlowLoadingPage]')].some(shown);
      return (busy ? 'busy' : '') + document.getElementsByTagName('*').length + ':' + document.body.innerText.length;
    }).catch(() => 'gone');
    if (sig !== last || pending || sig.startsWith('busy')) { last = sig; since = now; }
    else if (now - since >= 300) return true;
    await pause(100);
  }
  return false;
}
async function until(fn, limit = 10000, every = 100) {
  const end = Date.now() + limit;
  let v;
  while (Date.now() < end) { v = await fn(); if (v) return v; await pause(every); }
  return null;
}
// Leave the field the way a person does: Tab until focus is outside its root (date parts Tab to the icon first).
async function leave(page, root) {
  for (let i = 0; i < 4; i++) {
    const inside = await root.evaluate(r => r.contains(document.activeElement)).catch(() => false);
    if (!inside) return;
    await page.keyboard.press('Tab');
    await pause(60);
  }
}

// Click where the element itself is on top so the browser can report actionability failures.
async function press(loc) {
  await loc.scrollIntoViewIfNeeded({timeout: ACTION_MS}).catch(() => {});
  const position = await loc.evaluate(el => {
    const r = el.getBoundingClientRect();
    for (const fy of [0.5, 0.3, 0.7]) for (const fx of [0.5, 0.75, 0.25, 0.9, 0.1]) {
      const x = r.left + r.width * fx, y = r.top + r.height * fy;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit && el.contains(hit)) return {x: r.width * fx, y: r.height * fy};
    }
    return null;
  }).catch(() => null);
  await loc.click({timeout: ACTION_MS, ...(position ? {position} : {})});
}
// ---------- per-kind routines; each returns {status, reason?, options?} ----------
const ok = {status: 'filled'};
const refuse = (reason, options) => ({status: 'refused', reason, ...(options?.length ? {options} : {})});
const fresh = async (page, id) => (await page.evaluate(discover)).find(it => it.id === id);

// A box with a format mask shows its own separators (TextField formatMask): the same letters and digits in the
// same order are the same entry.
const plainChars = v => String(v).replace(/[^\p{L}\p{N}]+/gu, '');
const keptAs = (shown, answer) => shown === answer ||
  (plainChars(answer) !== '' && plainChars(shown) === plainChars(answer) && plainChars(answer).length === answer.replace(/\s/g, '').length);
async function fillText(page, root, item, answer) {
  if (typeof answer !== 'string' && typeof answer !== 'number') return refuse('Send plain text for this field.');
  answer = String(answer);
  const box = root.locator(item.kind === 'multiline' ? 'textarea' : 'input').first();
  if (!keptAs(await box.inputValue(), answer)) {
    // A box that takes text does so at once; action failures retain the browser facts.
    await box.fill(answer, {timeout: ACTION_MS});
    await leave(page, root);
    await quiet(page, 5000);
  }
  const now = await fresh(page, item.id);   // TextField remounts after a changing blur: re-find it
  if (!now) return refuse('The field disappeared after typing. Read the page again.');
  if (!keptAs(now.value, answer)) return refuse(`Workday kept "${now.value}" instead of "${answer}"${now.errorText ? ` (Workday says: ${now.errorText})` : ''}. ` +
    'This field may take only certain characters (a number field keeps digits only); send the value in the form it accepts.');
  if (now.errorText) return refuse(`Workday shows an error for this value: ${now.errorText}. Send a value that meets it.`);
  return ok;
}

const DATE_PART = {month: 'm', day: 'd', year: 'y'};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function parseDate(v) {
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/))) return {y: m[1], m: m[2], d: m[3]};
  if ((m = s.match(/^(\d{1,2})\/(\d{4})$/))) return {y: m[2], m: m[1]};
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return {y: m[3], m: m[1], d: m[2]};
  const month = w => { const i = MONTHS.indexOf(w.slice(0, 3).toLowerCase()); return i < 0 ? null : String(i + 1); };
  if ((m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/)) && month(m[1])) return {y: m[3], m: month(m[1]), d: m[2]};
  if ((m = s.match(/^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})$/)) && month(m[2])) return {y: m[3], m: month(m[2]), d: m[1]};
  if ((m = s.match(/^([A-Za-z]+)\.?,?\s+(\d{4})$/)) && month(m[1])) return {y: m[2], m: month(m[1])};
  return null;
}
async function fillDate(page, root, item, answer) {
  const d = parseDate(answer);
  const kinds = item.parts.map(p => DATE_PART[p.name]);
  const example = kinds.includes('d') ? 'a full date like 2026-01-31' : kinds.includes('m') ? 'a month and year like 2026-01' : 'a year like 2026';
  if (!d || kinds.some(k => !k)) return refuse(`Send ${example}.`);
  if (kinds.some(k => !d[k])) return refuse(`This field needs ${example}.`);
  const want = {y: d.y.padStart(4, '0'), m: (d.m || '').padStart(2, '0'), d: (d.d || '').padStart(2, '0')};
  if (+want.m > 12 || +want.d > 31 || (kinds.includes('m') && +want.m < 1) || (kinds.includes('d') && +want.d < 1)) return refuse(`Send ${example}.`);
  const spins = root.locator('[role=spinbutton]');
  // Digits only; a part already holding digits must be selected whole first, or the typed digits are cut off (L25243).
  for (let i = 0; i < kinds.length; i++) {
    const part = spins.nth(i);
    const value = await part.inputValue();
    if (value !== '' && Number(value) === Number(want[kinds[i]])) continue;
    const aid = await part.getAttribute('data-automation-id');
    const display = aid ? root.locator(`[data-automation-id="${aid.replace(/-input$/, '-display')}"]`) : null;
    await press(display && aid.endsWith('-input') && await display.count() ? display.first() : part);
    if (!await part.evaluate(el => document.activeElement === el))
      return refuse('The date part did not receive focus. Read the date before trying again.');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(want[kinds[i]]);
    await pause(80);
  }
  await leave(page, root);   // the value is written only when focus leaves the row (L105490)
  await quiet(page, 5000);
  const now = await fresh(page, item.id);
  // The spinner draws its padded display separately from the input's numeric value (25243, 25341–25377).
  if (!now || !dateHolds(now, d)) return refuse(`Workday shows ${now?.value || 'nothing'} instead of the date sent. Send ${example}.`);
  if (now.errorText) return refuse(`Workday shows an error for this date: ${now.errorText}`);
  return ok;
}

function dateHolds(item, date) {
  return Boolean(date && item.parts.length && item.parts.every(({name, value}) =>
    value !== '' && Number(value) === Number(date[DATE_PART[name]])));
}

// The control a person clicks for a tick box or radio: its label when it has one, else the input itself. Returned as
// the element, never a position: a long tick list redraws its rows while it scrolls (react-virtualized, L115344-115430).
async function clickable(root, input) {
  const handle = await input.evaluateHandle((el, r) => {
    // The drawn label with words: the field frame's own label for the same input can be empty (L93211, L93188).
    return el.closest('label') || (el.id && [...r.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`)]
      .find(l => l.getClientRects().length && (l.innerText || '').trim())) || el;
  }, await root.elementHandle());
  return handle.asElement();
}
const labelText = input => input.evaluate(el => ((el.closest('label') || (el.id && [...document.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`)].find(l => (l.innerText || '').trim())) || el).innerText || '').trim().replace(/\s+/g, ' '));

const truthy = v => typeof v === 'boolean' ? v : ['true', 'yes', 'checked', 'y'].includes(norm(v)) ? true : ['false', 'no', 'unchecked', 'n', ''].includes(norm(v)) ? false : null;
async function fillCheckbox(page, root, item, answer) {
  const want = truthy(answer);
  if (want === null) return refuse('Send true to tick the box or false to leave it clear.');
  const box = root.locator('input[type=checkbox]').first();
  if ((await box.isChecked()) !== want) {
    await press((await clickable(root, box)));
    await pause(150);
  }
  return (await box.isChecked()) === want ? ok : refuse('The box did not change when clicked. Read the page and check the field.');
}

async function fillChoice(page, root, item, answer) {
  const labels = item.options.filter(o => !o.disabled).map(o => o.label);
  const target = labels.find(l => same(l, answer)) ?? (typeof answer === 'boolean' ? labels.find(l => same(l, answer ? 'Yes' : 'No')) : undefined);
  if (!target) return refuse('Send one of the options listed for this field.', labels);
  const radios = root.locator('input[type=radio]');
  const n = await radios.count();
  for (let i = 0; i < n; i++) {
    const r = radios.nth(i);
    if (await labelText(r) !== target) continue;
    if (!await r.isChecked()) { await press((await clickable(root, r))); await pause(150); }
    return await r.isChecked() ? ok : refuse(`"${target}" did not stay selected after the click. Read the page and check the field.`);
  }
  return refuse('Send one of the options listed for this field.', labels);
}

// Long tick lists draw only the rows near the scroll position (react-virtualized, 32 px rows in 500 px,
// L115344-115430): scroll through like a person, visiting every drawn box once per pass.
const scroller = root => root.evaluate(r => {
  const el = [...r.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY));
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return {x: b.x + b.width / 2, y: b.y + b.height / 2, h: b.height, top: el.scrollTop, max: el.scrollHeight - el.clientHeight};
});
const drawnBoxes = root => root.evaluate(r => [...r.querySelectorAll('input[type=checkbox]')].map(el => ({
  label: ((el.closest('label') || (el.id && [...document.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`)].find(l => (l.innerText || '').trim())) || el).innerText || '')
    .trim().replace(/\s+/g, ' '), checked: el.checked})));
// Calls fn(label, checked, box) once per option, scrolling from the top; one page read per scroll step.
async function eachBox(page, root, fn) {
  const seen = [];
  let s = await scroller(root);
  for (let i = 0; s && s.top > 0 && i < 40; i++) {
    await human.wheel(page, s.x, s.y, -s.h);
    if (!await until(async () => (await scroller(root))?.top !== s.top, 3000, 50)) break;
    s = await scroller(root);
  }
  for (let i = 0; i < 100; i++) {
    // One row per read: a tick redraws the list's rows (react-virtualized, L115344-115430), so every row is taken
    // from a read made after the previous click, with its own element read in the same step.
    for (let k = 0; k < 400; k++) {
      const rows = await drawnBoxes(root);
      const j = rows.findIndex(row => !seen.includes(row.label));
      if (j < 0) break;
      const box = (await root.locator('input[type=checkbox]').elementHandles())[j];
      if (!box) break;
      seen.push(rows[j].label);
      await fn(rows[j].label, rows[j].checked, box);
    }
    s = await scroller(root);
    if (!s || s.top >= s.max - 1) return seen;
    await human.wheel(page, s.x, s.y, s.h * 0.8);
    // A scroll that does not move the list ends the pass; the caller reports the options it saw as partial.
    if (!await until(async () => (await scroller(root))?.top !== s.top, 3000, 50)) { seen.partial = true; return seen; }
    await pause(80);
  }
  seen.partial = true;
  return seen;
}
async function fillGroup(page, root, item, answer) {
  const wanted = Array.isArray(answer) ? answer : [answer];
  const sc = await scroller(root);
  const long = Boolean(sc && sc.max > 32);   // more than one 32 px row hidden (L115359)
  if (long) await root.scrollIntoViewIfNeeded();
  const labels = long ? await eachBox(page, root, async () => {}) : item.options.map(o => o.label);
  const targets = wanted.map(w => labels.find(l => same(l, w)));
  if (targets.includes(undefined)) return refuse((labels.partial ? 'The list did not scroll to its end, so these are only the options seen. ' : '') +
    'Send a list of the options listed for this field.',
    long ? [...new Set(wanted.flatMap(w => closest(labels, String(w), 8)))] : labels);
  const click = async box => { await press(await clickable(root, box)); await pause(150); };
  // Unticks first: in a single-answer group the other rows are disabled while one is ticked (L115386).
  if (long) {
    for (const pass of [false, true])
      await eachBox(page, root, async (l, checked, box) => { if (targets.includes(l) === pass && checked !== pass) await click(box); });
    const got = [];
    await eachBox(page, root, async (l, checked) => { if (checked) got.push(l); });
    return got.length === targets.length && targets.every(t => got.includes(t)) ? ok :
      refuse(`Workday shows ${JSON.stringify(got)} ticked instead of ${JSON.stringify(targets)}. Read the page and check the field.`);
  }
  const boxes = root.locator('input[type=checkbox]');
  const n = await boxes.count();
  for (const pass of [false, true]) {
    for (let i = 0; i < n; i++) {
      const want = targets.includes(await labelText(boxes.nth(i)));
      if (want === pass && (await boxes.nth(i).isChecked()) !== want) await click(boxes.nth(i));
    }
  }
  const now = await fresh(page, item.id);
  const got = now?.value || [];
  return got.length === targets.length && targets.every(t => got.includes(t)) ? ok :
    refuse(`Workday shows ${JSON.stringify(got)} ticked instead of ${JSON.stringify(targets)}. Read the page and check the field.`);
}

async function fillDropdown(page, root, item, answer) {
  if (typeof answer !== 'string') return refuse('Send one label in words.');
  const button = root.locator('button[aria-haspopup=listbox]').first();
  if (same(await button.innerText(), answer)) return ok;
  await press(button);
  const listId = await button.getAttribute('aria-controls');
  const list = page.locator(`[id="${listId}"]`);
  if (!listId || !await until(async () => await list.isVisible().catch(() => false) && await list.locator('li[role=option]').count(), 8000))
    return refuse('The list did not open. Read the page and try again.');
  await pause(250);   // opening settles on a 200 ms timer (L106489)
  const rows = await list.locator('li[role=option]').evaluateAll(els => els.map(e => ({text: e.innerText.trim().replace(/\s+/g, ' '), disabled: e.getAttribute('aria-disabled') === 'true'})));
  const i = rows.findIndex(r => !r.disabled && same(r.text, answer));
  if (i < 0) {
    await press(button);
    await until(async () => !await list.isVisible().catch(() => false), 2000);
    return refuse(NOT_IN_LIST, closest(rows.filter(r => !r.disabled).map(r => r.text), answer));
  }
  await press(list.locator('li[role=option]').nth(i));
  await until(async () => !await list.isVisible().catch(() => false), 3000);
  await quiet(page, 5000);
  const shown = (await button.innerText()).trim();
  return same(shown, rows[i].text) ? ok : refuse(`Workday shows "${shown}" after choosing "${rows[i].text}". Read the page and check the field.`);
}

// ----- search lists (Workday "prompt") -----
// Facts (machines/prompt.md): Enter with exactly one result selects it (L88747); Tab or click-off with text discards it
// and selects nothing (L88927); clicking a ticked row in a multi list removes it (L88835); pills are the form value (L107434).
function promptFacts(id) {
  // id: a field's data-fkit-id, or a full selector for a search list without one (an upload row's category).
  const root = document.querySelector(id.startsWith('[') ? id : `[data-fkit-id="${CSS.escape(id)}"]`);
  const shown = el => Boolean(el && el.getClientRects().length && el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}));
  const text = el => (el?.innerText || '').trim().replace(/\s+/g, ' ');
  if (!root) return null;
  const input = root.querySelector('input[data-uxi-widget-type=selectinput]');
  const owner = input?.getAttribute('data-uxi-multiselect-id') || input?.closest('[data-automation-id=multiSelectContainer]')?.id;
  const owned = el => root.contains(el) || (owner && el.closest('[data-associated-widget]')?.getAttribute('data-associated-widget') === owner);
  const popup = [...document.querySelectorAll('[data-uxi-widget-type=multiselectlist]')].filter(shown).find(owned) || null;
  const grid = popup?.querySelector('[role=listbox]');
  const marks = sel => [...document.querySelectorAll(sel)].filter(el => shown(el) && owned(el));
  const rows = popup ? [...popup.querySelectorAll('[data-automation-id=promptLeafNode]')].filter(shown).map(row => {
    const opt = row.closest('[role=option]');
    return {id: opt?.id || '', text: text(row.querySelector('[data-automation-id=promptOption]') || row),
      selected: row.getAttribute('data-uxi-multiselectlistitem-isselected') === 'true',
      folder: row.getAttribute('data-uxi-multiselectlistitem-hassidecharm') === 'true',
      // The empty-result row is the one item with id "" (drawn as menuItem-, isDisabled, L88789-88796); its
      // option element carries no aria-disabled, so the id is what marks it.
      disabled: opt?.getAttribute('aria-disabled') === 'true' || opt?.id === 'menuItem-', index: Number(opt?.getAttribute('aria-posinset')) - 1,
      size: Number(opt?.getAttribute('aria-setsize')) || null};
  }) : [];
  const header = popup?.closest('[data-associated-widget]')?.querySelector('[data-automation-id=multiSelectHeader]') || popup?.querySelector('[data-automation-id=multiSelectHeader]');
  const ownerEl = popup && (popup.closest('[data-uxi-prompt-type]') || (owner && document.querySelector(`[data-associated-widget="${CSS.escape(owner)}"][data-uxi-prompt-type], [data-associated-widget="${CSS.escape(owner)}"] [data-uxi-prompt-type]`)));
  return {open: Boolean(popup), multi: ownerEl ? ownerEl.getAttribute('data-uxi-prompt-type') === 'multiselect' : null, rows,
    pills: [...root.querySelectorAll('[data-automation-id=selectedItem]')].filter(shown).map(p => ({text: text(p), id: p.closest('[id^=pill-]')?.id || ''})),
    loading: marks('[aria-busy=true], [data-automation-id=wd-LoadingPanel]').length > 0,
    message: marks('[data-automation-id=multiSelectMessageContainer]').map(text).join(' ') || null,
    canBack: shown(header?.querySelector('[data-automation-id=backButton]')),
    // A search with no matches draws a heading with no back button and no result count, over the last full list
    // (vG L88697-88703, L88661; heading drawn only when given, L87147; "issearch" only with a count, L84858).
    noMatch: Boolean(popup && header && shown(header) && header.getAttribute('data-uxi-multiselectlistheader-clickable') !== 'true' &&
      popup.getAttribute('data-uxi-multiselectlist-issearch') !== 'true'),
    header: header?.getAttribute('data-uxi-element-id') || null,
    scroll: grid ? {top: grid.scrollTop, max: grid.scrollHeight - grid.clientHeight} : null,
    inputText: input?.value ?? '', focused: Boolean(input && document.activeElement === input)};
}
const pf = (page, id) => page.evaluate(promptFacts, id);
const promptLogs = new WeakMap();
// page -> the call's wrap-up signal: routines with several steps in one field stop between steps when it fires.
const wrapUps = new WeakMap();
const LEFT_PART = done => ({status: 'not started', reason: `This call ran out of time partway through this field` +
  (done.length ? ` (it now holds ${JSON.stringify(done)})` : '') + '. Send it again in the next fill to finish it.'});
const logPrompt = (page, field, check, facts) => promptLogs.get(page)?.({kind: 'list check', field, check, facts});
const settled = f => f && !f.loading;
async function waitChange(page, id, before, limit = 15000) {
  const key = f => JSON.stringify([f.open, f.header, f.noMatch, f.rows.map(r => r.id + r.text + r.selected), f.pills.map(p => p.text), f.message]);
  const changed = await until(async () => {
    const f = await pf(page, id);
    return settled(f) && key(f) !== key(before) ? f : null;
  }, limit);
  // The first change can be a step on the way (the list closes before the pick drawn from the form value,
  // gne onChange L107446; a folder's rows arrive after its request, Zte nextLevel L106954). The outcome is the
  // page once its requests are done and it stops changing.
  let f = changed;
  if (changed) { await quiet(page); f = await pf(page, id); if (!settled(f)) f = changed; }
  logPrompt(page, id, 'change', {before, after: f});
  return f;
}
// Scroll the result list a window at a time until the row is shown or the end is reached; returns the row and every label seen.
async function findRow(page, id, label) {
  const seen = [];
  const indices = new Set();
  for (let i = 0; i < 60; i++) {
    const f = await pf(page, id);
    logPrompt(page, id, 'row', f);
    if (!f?.open) return {seen, incomplete: true};
    for (const r of f.rows) {
      if (!seen.includes(r.text)) seen.push(r.text);
      if (r.size && r.index >= 0) indices.add(r.index);
    }
    const hit = f.rows.find(r => !r.disabled && same(r.text, label));
    if (hit) return {row: hit, seen};
    const size = f.rows.find(r => r.size)?.size;
    if (!f.scroll || f.scroll.top >= f.scroll.max - 1) {
      if (!size || indices.size >= size) return {seen};
      const changed = await until(async () => {
        const g = await pf(page, id);
        return g?.open && (g.rows.some(r => r.size && !indices.has(r.index)) ||
          (g.scroll && g.scroll.top < g.scroll.max - 1));
      }, 5000, 50);
      if (!changed) return {seen, incomplete: true};
      continue;
    }
    const grid = page.locator(`[id="${f.rows.at(-1).id}"]`).locator('xpath=ancestor::*[@role="listbox"][1]');
    const box = await grid.boundingBox();
    if (!box) return {seen, incomplete: true};
    await human.wheel(page, box.x + box.width / 2, box.y + box.height / 2, Math.max(40, box.height * 0.8));
    await until(async () => { const g = await pf(page, id); return g?.scroll && g.scroll.top !== f.scroll.top && !g.loading; }, 3000, 50);
    await pause(120);
  }
  return {seen, incomplete: true};
}
const rowLoc = (page, r) => page.locator(`[id=${JSON.stringify(r.id)}] [data-automation-id=promptLeafNode]:visible`);
async function closeList(page, root, id) {
  const f = await pf(page, id);
  if (!f?.open) return;
  await page.keyboard.press('Tab');   // discards typed text, selects nothing (L88927)
  if (!await until(async () => !(await pf(page, id))?.open, 2000)) {
    // The list icon closes an open list and clears the text (L88913-88919).
    const icon = root.locator('[data-automation-id=promptIcon], [data-automation-id=promptSearchButton]').first();
    if (await icon.count()) { await press(icon); await until(async () => !(await pf(page, id))?.open, 2000); }
  }
}
// More than 5 picks: Workday draws the first 5 and a "More (N)" link (L85797), and collapses again whenever the list
// opens (L85742). Clicking the link's label with the list closed shows every pick (L85619, L88040).
const COLLAPSED = '[data-automation-id=wd-MoreLink][data-automation-morelinkexpanded=false] [data-automation-id=moreLinkLabel]';
async function expandPicks(page, scope) {
  for (let i = 0; i < 20; i++) {
    const link = scope.locator(COLLAPSED).locator('visible=true').first();
    if (!await link.count()) return;
    await press(link);
    await until(async () => !await link.isVisible().catch(() => false) || !await link.count(), 3000);
  }
}
// Every pick in the field: list closed, hidden picks shown.
async function allPills(page, root, id) {
  await closeList(page, root, id);
  await expandPicks(page, root);
  return (await pf(page, id)).pills;
}
async function removePill(page, root, id, pill) {
  await expandPicks(page, root);
  const before = (await pf(page, id)).pills.length;
  // The X drawn inside the same pill as this text (each pill renders its own DELETE_charm, L84995-85011).
  const k = await root.evaluate((r, want) => {
    const charms = [...r.querySelectorAll('[data-automation-id=DELETE_charm]')];
    const text = el => (el?.innerText || '').trim().replace(/\s+/g, ' ');
    return charms.findIndex(c => {
      const own = c.closest('[data-automation-id=selectedItem]');
      if (own && r.contains(own)) return text(own) === want;
      let el = c.parentElement;
      while (el && el !== r && el.querySelectorAll('[data-automation-id=DELETE_charm]').length === 1) {
        const item = el.querySelector('[data-automation-id=selectedItem]');
        if (item) return text(item) === want;
        el = el.parentElement;
      }
      return false;
    });
  }, pill.text);
  if (k < 0) return false;
  await press(root.locator('[data-automation-id=DELETE_charm]').nth(k));
  return Boolean(await until(async () => (await pf(page, id)).pills.length < before, 5000));
}

// Open the full list. With a pill and no search mode Workday moves the box out of reach (L86118); the list icon
// then opens the list and puts focus in the box (V(), L88648-88668).
async function openList(page, root, id) {
  const f = await pf(page, id);
  if (f?.open && !f.loading) return f;
  const input = root.locator('input[data-uxi-widget-type=selectinput]').first();
  const reachable = await input.evaluate(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(hit && el.contains(hit));
  }).catch(() => false);
  const icon = root.locator('[data-automation-id=promptIcon], [data-automation-id=promptSearchButton]').first();
  if (!f?.loading) await press(reachable || !await icon.count() ? input : icon);
  return until(async () => {
    const next = await pf(page, id);
    return next?.open && !next.loading ? next : null;
  }, 15000);
}

async function searchWords(page, root, id, words) {
  // Loading the root list can move focus or select the search text (86694, 87678–87731, 88648–88668).
  // Enter submits the text currently in the input, so read the whole query before allowing Enter (85701–85711).
  const input = root.locator('input[data-uxi-widget-type=selectinput]').first();
  for (let attempt = 0; attempt < 2; attempt++) {
    const ready = await until(async () => {
      const f = await pf(page, id);
      return f?.open && f.focused && !f.loading ? f : null;
    }, 5000);
    if (!ready) return null;
    if (ready.inputText) {
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
    }
    await page.keyboard.type(words, {timeout: 60000});
    const typed = await pf(page, id);
    if (typed?.focused && typed.inputText.trim() === words.trim()) {
      await input.press('Enter');
      return typed;
    }
  }
  return null;
}
// Submit a search and read its outcome. Every Enter search fetches "?search=words" (Zte L106949; Enter -> onSearch
// L85705-85708). A no-match after a no-match draws nothing new (vG L88697-88703), so the reply to this request,
// then a quiet page, marks the outcome; never the first change seen. A list closed by Enter means Workday picked the
// sole result (vG L88745-88748); the pick is drawn from the form value (gne onChange L107446), so wait for it.
async function submitSearch(page, root, id, words) {
  const want = words.trim();
  const reply = page.waitForResponse(r => { try { return new URL(r.url()).searchParams.get('search') === want; } catch { return false; } },
    {timeout: 15000}).catch(() => null);
  const typed = await searchWords(page, root, id, words);
  if (!typed) return null;
  const res = await reply;
  if (res) await res.finished().catch(() => {});
  await quiet(page);
  let f = await pf(page, id);
  const pillKey = x => (x?.pills || []).map(p => p.text).join('\n');
  if (res && f && !f.open && pillKey(f) === pillKey(typed))
    f = await until(async () => { const g = await pf(page, id); return g && pillKey(g) !== pillKey(typed) ? g : null; }, 5000) || f;
  // The sole result Workday picked: a single list's value becomes exactly that entry, even one it already held; a
  // multi list adds only entries it lacked (une onSelect L107292-107299).
  const sole = res && f && !f.open && typed.open
    ? (f.multi ? (f.pills || []).filter(p => !(typed.pills || []).some(t => t.text === p.text)) : f.pills || []).map(p => p.text)
    : [];
  logPrompt(page, id, 'search', {words, replied: Boolean(res), after: f, sole});
  return {typed, f: res ? f : null, sole};
}
// Pick one answer (a label, or a folder path as a list of labels) into the field; result says what Workday showed.
async function pickOne(page, root, item, answer, multi, opened) {
  const id = item.id;
  const pathAnswer = Array.isArray(answer) ? answer.map(String) : null;
  const leaf = pathAnswer ? pathAnswer.at(-1) : String(answer);
  const pillsBefore = (opened?.pills || await allPills(page, root, id)).map(p => p.text);
  if (pillsBefore.some(p => same(p, leaf))) {
    if (opened) await closeList(page, root, id);
    return ok;
  }
  let f = opened?.view || await openList(page, root, id);
  if (!f?.open) return refuse('The search list did not open. Read the field and try again.');
  const added = after => after.pills.filter(p => !pillsBefore.includes(p.text));
  let seen = [];
  if (pathAnswer && pathAnswer.length > 1) {
    // Folders: open the full list (click on an empty box, L88945) and click down the path.
    // A click on this list's own header goes back one folder level (L86362, L86378).
    while (f?.canBack && f.header) {
      await press(page.locator(`[data-uxi-element-id=${JSON.stringify(f.header)}] [data-automation-id=backButton]:visible`));
      f = await waitChange(page, id, f);
    }
    if (!f?.open) return refuse('The search list did not return to its top folder. Read the field and try again.');
    for (const [i, step] of pathAnswer.entries()) {
      const found = await findRow(page, id, step);
      seen = found.seen;
      if (found.incomplete) { await closeList(page, root, id); return refuse(`The list did not show all its entries; no exact entry for "${step}" appeared in the portion shown. Try shorter or different search words for the same answer, then choose the closest sensible entry shown.`, seen); }
      if (!found.row) { await closeList(page, root, id); return refuse(NOT_IN_LIST + ` (No "${step}" at this level.)`, closest(seen, step)); }
      if (i < pathAnswer.length - 1 && !found.row.folder) {
        await closeList(page, root, id);
        return refuse(`The search list shows "${step}" as an answer. Send a path with folder labels before the answer.`);
      }
      const before = await pf(page, id);
      await press(rowLoc(page, found.row));
      f = await waitChange(page, id, before);
      if (found.row.folder && i === pathAnswer.length - 1) {
        const contents = f?.open ? await findRow(page, id, '') : {seen: []};
        await closeList(page, root, id);
        return refuse(`"${step}" is a folder. Send a path ending in one of its entries.`, contents.seen);
      }
      if (!f && i < pathAnswer.length - 1) return refuse(`The search list did not show the contents of "${step}". Read the field and try again.`);
    }
  } else {
    // Search: type the words and press Enter (Tab/click-off would discard them).
    const sent = await submitSearch(page, root, id, leaf);
    if (!sent) {
      await closeList(page, root, id);
      return refuse(`The search box did not keep "${leaf}" before submission. Read the field and try again.`);
    }
    f = sent.f;
    seen.push(...sent.sole);
    if (!f) {
      // Identical rows can be a valid reply. An exact visible answer still supports the click.
      const visible = await pf(page, id);
      if (settled(visible) && (added(visible).length || visible.rows.some(r => !r.disabled && same(r.text, leaf)))) f = visible;
      else {
        await closeList(page, root, id);
        return refuse(`The search did not show a confirmed result for "${leaf}". Try shorter or different words for the same answer, then choose the closest sensible entry shown.`);
      }
    }
    const auto = added(f);
    if (!auto.length && f.open) {
      // Workday requests the root and search separately (apply-flow/deobfuscated.js L106934, L106949).
      // After Enter the list stays open unless one result was picked by Workday (vG L88714-88750).
      // No match shows the last full list under a "no matches" heading, so its rows are not results.
      if (f.noMatch || !f.rows.length || f.rows.every(r => r.disabled)) {
        // Server search matches its own spelling of entries only, never folder names (search requests
        // L106949). Shorter searches and the top level are cheaper here than a model round trip, and
        // everything shown goes back as facts.
        const tried = [leaf];
        for (const words of shorterSearches(leaf)) {
          // The list stays open after a search with no match (vG L88737-88745); open it again only if it is not.
          if (!(await pf(page, id))?.open && !(await openList(page, root, id))?.open) break;
          const sent = await submitSearch(page, root, id, words);
          if (!sent) break;
          tried.push(words);
          const shown = sent.f || await pf(page, id);
          // A sole result is selected by Workday itself, in single and multi lists, and the list resets
          // (vG L88745-88748: one item -> onSelect, then reset). That pick is the result.
          const picked = added({pills: shown?.pills || []});
          seen.push(...sent.sole);
          if (picked.length) {
            seen.push(...picked.map(p => p.text));
            if (!picked.some(p => same(p.text, leaf))) for (const p of picked) await removePill(page, root, id, p);
            break;
          }
          if (sent.sole.length) break;
          if (!shown?.open || shown.noMatch || !shown.rows.some(r => !r.disabled)) continue;
          const hit = await findRow(page, id, leaf);
          seen.push(...hit.seen);
          if (hit.row && !hit.row.folder) {
            const b = await pf(page, id);
            await press(rowLoc(page, hit.row));
            f = await waitChange(page, id, b) || await pf(page, id);
            break;
          }
        }
        if (!added({pills: await allPills(page, root, id)}).length) {
          await closeList(page, root, id);
          const top = await openList(page, root, id);
          if (top?.open) {
            const folder = await findRow(page, id, leaf);
            if (folder.row?.folder) {
              const b = await pf(page, id);
              await press(rowLoc(page, folder.row));
              const inside = await waitChange(page, id, b);
              const contents = inside?.open ? await findRow(page, id, '') : {seen: []};
              await closeList(page, root, id);
              return refuse(`"${leaf}" is a folder. Send a path ending in one of its entries.`, contents.seen);
            }
          }
          await closeList(page, root, id);
          const labels = [...new Set(seen)].filter(l => l && !/^no (items|matches)/i.test(l));
          if (!labels.length) return refuse(SEARCH_AGAIN(tried.join('", "')));
          return refuse(`Searches for "${tried.join('", "')}" showed only other entries. ` + NOT_IN_LIST, closest(labels, leaf));
        }
      }
      // The exact entry already picked (by Workday or a shorter search) leaves no list to read.
      // Read-only check (allPills would close the open list first).
      const found = added({pills: (await pf(page, id))?.pills || []}).some(p => same(p.text, leaf)) ? {seen}
        : await findRow(page, id, leaf);
      seen = found.seen;
      if (found.incomplete) { await closeList(page, root, id); return refuse(`The search for "${leaf}" did not show an exact entry in the portion shown. Try shorter or different words for the same answer, then choose the closest sensible entry shown.`, seen); }
      if (found.row) {
        if (!(multi && found.row.selected)) {
          const b = await pf(page, id);
          await press(rowLoc(page, found.row));
          f = await waitChange(page, id, b);
          if (found.row.folder) {
            const contents = f?.open ? await findRow(page, id, '') : {seen: []};
            await closeList(page, root, id);
            return refuse(`"${leaf}" is a folder. Send a path ending in one of its entries.`, contents.seen);
          }
        }
      }
    }
  }
  const fresh = added({pills: await allPills(page, root, id)});
  // Only an exact label counts: a sole search result that only resembles the answer was auto-picked by Workday
  // (vG L88745); take it back.
  const wrong = fresh.filter(p => !same(p.text, leaf));
  for (const p of wrong) await removePill(page, root, id, p);
  let end = {pills: await allPills(page, root, id)};
  if (!multi && end.pills.some(p => same(p.text, leaf))) {
    for (const p of end.pills.filter(p => !same(p.text, leaf))) await removePill(page, root, id, p);
    end = {pills: await allPills(page, root, id)};
  }
  if (end.pills.some(p => same(p.text, leaf))) {
    const unexpected = end.pills.filter(p => !same(p.text, leaf) && (!multi || !pillsBefore.includes(p.text)));
    if (!unexpected.length && (multi || end.pills.length === 1)) return ok;
    return refuse(`The list also kept ${JSON.stringify(unexpected.map(p => p.text))}. Read the field before retrying.`);
  }
  const shownLabels = [...new Set([...wrong.map(p => p.text), ...seen])].filter(l => l && !/^no (items|matches)/i.test(l));
  // Zero rows draw one disabled "no items" row (L88790): with nothing else seen, the site's list holds no entries.
  if (!shownLabels.length) return refuse(`The list showed no entries for "${leaf}" or when opened without search words. ` +
    'Try shorter or different words for the same answer, then broader words such as a city or Other; choose the closest sensible entry from what the list shows.');
  return refuse(wrong.length ? `Workday's search for "${leaf}" found only "${wrong.map(p => p.text).join('", "')}", which is not the same; it was taken back. ` + NOT_IN_LIST : NOT_IN_LIST,
    closest(shownLabels, leaf));
}

async function fillPrompt(page, root, item, answer) {
  if (answer && typeof answer === 'object' && !Array.isArray(answer) && 'search' in answer) answer = answer.search;
  if (!(typeof answer === 'string' || (Array.isArray(answer) && answer.every(a => typeof a === 'string'))))
    return refuse('Send the answer in words, or a list of labels from the top folder down.');
  const pills = await allPills(page, root, item.id);
  if (typeof answer === 'string' && pills.length === 1 && same(pills[0].text, answer)) return ok;
  const f = await openList(page, root, item.id);
  if (!f?.open) return refuse('The search list did not open. Read the field and try again.');
  const opened = {pills, view: f};
  if (f.multi) return fillMulti(page, root, item, Array.isArray(answer) ? answer : [answer], opened);
  return pickOne(page, root, item, answer, false, opened);
}

async function fillMulti(page, root, item, answer, opened) {
  const wanted = (Array.isArray(answer) ? answer : [answer]);
  if (!wanted.every(a => typeof a === 'string' || (Array.isArray(a) && a.every(x => typeof x === 'string'))))
    return refuse('Send a list of answers in words.');
  const leafOf = a => Array.isArray(a) ? a.at(-1) : a;
  // Pills that are not asked for go first, each by its own X (Backspace never removes pills, L85394).
  for (const p of opened?.pills || await allPills(page, root, item.id)) {
    if (!wanted.some(w => same(leafOf(w), p.text))) {
      await closeList(page, root, item.id);
      opened = null;
      await removePill(page, root, item.id, p);
    }
  }
  const problems = [];
  for (const w of wanted) {
    if (wrapUps.get(page)?.aborted) {
      await closeList(page, root, item.id);
      return LEFT_PART((await allPills(page, root, item.id)).map(p => p.text));
    }
    const r = await pickOne(page, root, item, w, true, opened);
    opened = null;
    if (r.status !== 'filled') problems.push([leafOf(w), r]);
  }
  const pills = (await allPills(page, root, item.id)).map(p => p.text);
  const missing = wanted.map(leafOf).filter(w => !pills.some(p => same(p, w)));
  const extra = pills.filter(p => !wanted.some(w => same(leafOf(w), p)));
  if (!missing.length && !extra.length) return ok;
  const first = problems[0]?.[1];
  return refuse(`Workday now holds ${JSON.stringify(pills)}. Not found: ${JSON.stringify(missing)}${extra.length ? `; unexpected: ${JSON.stringify(extra)}` : ''}. ` + (first?.reason || ''), first?.options);
}

const uploaded = new WeakMap();   // page -> {fieldId: [names]} files this tool placed
// Answer: a file path, {file, category}, or a list of these. Additional attachments hold up to 10 files and draw a
// required Category search list in each finished row (L124914-124965, row L95036-95070).
async function fillUpload(page, root, item, answer) {
  const list = (Array.isArray(answer) ? answer : [answer]).map(a => typeof a === 'string' ? {file: a} : a);
  if (!list.length || !list.every(a => a && typeof a.file === 'string' && (a.category == null || typeof a.category === 'string')))
    return refuse('Send a file path as text, {"file": path, "category": label}, or a list of these.');
  const files = [];
  for (const a of list) {
    const file = path.resolve(a.file.replace(/^~(?=\/)/, process.env.HOME));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return refuse(`No file at ${file}. Send the path of an existing file.`);
    if (fs.statSync(file).size > MAX_UPLOAD) return refuse(`Workday takes files up to 5 MB; ${path.basename(file)} is larger.`);
    files.push({file, name: path.basename(file), category: a.category});
  }
  if (new Set(files.map(f => f.name)).size !== files.length) return refuse('Two files share a name; send each file once.');
  const placed = uploaded.get(page) ?? {};
  uploaded.set(page, placed);
  // Each renderer draws the file name, completion mark and delete action together. The category renderer can
  // draw its category beside those marks without a file-upload-item wrapper (95018–95074, 124598–124625).
  const rowsInfo = () => root.evaluate(wrapper => {
    const names = '[data-automation-id=file-upload-item-name]';
    const actions = '[data-automation-id=delete-file]';
    const deletes = [...wrapper.querySelectorAll(actions)];
    return [...wrapper.querySelectorAll(names)].filter(el => el.getClientRects().length).map(name => {
      let row = name.parentElement;
      while (row !== wrapper && !row.matches('[data-automation-id=file-upload-item]') && !row.querySelector(actions)) {
        const parent = row.parentElement;
        if (parent === wrapper || parent.querySelectorAll(names).length !== 1) break;
        row = parent;
      }
      const category = [...row.querySelectorAll('[role=group][aria-label]')]
        .find(el => el.querySelector('input[data-uxi-widget-type=selectinput]'));
      return {
        name: name.textContent.trim(),
        done: Boolean(row.querySelector('[data-automation-id=file-upload-successful]')),
        category: category?.getAttribute('aria-label') ?? null,
        deleteIndex: deletes.indexOf(row.querySelector(actions)),
      };
    });
  });
  // Refusals (too big, wrong type, too many, virus) are the field's warning/error lines (L95480, L95669) and pile up
  // across tries (L95621): only lines that were not there before this file count.
  const alerts = () => root.locator('[data-automation-id=inputAlert]').evaluateAll(els =>
    els.filter(e => !e.closest('[data-automation-id=file-upload-item]') && e.getClientRects().length).map(e => e.innerText.trim()).filter(Boolean));
  let rows = await rowsInfo();
  const mine = placed[item.id] || [];
  const sameSet = rows.length === files.length && files.every(f => rows.some(r => r.name === f.name && r.done)) && files.every(f => mine.includes(f.name));
  if (!sameSet) {
    // The field should hold exactly these files: remove what is there first (a pre-filled or older copy cannot be told apart by name).
    for (let i = 0; i < 12 && rows.length; i++) {
      if (rows[0].deleteIndex < 0) break;
      const del = root.locator('[data-automation-id=delete-file]').nth(rows[0].deleteIndex);
      const n = rows.length;
      await press(del);
      await until(async () => (await rowsInfo()).length < n, 5000);
      rows = await rowsInfo();
    }
    if (rows.length) return refuse('An existing file could not be removed from this field. Read the page and check it.');
    placed[item.id] = [];
    // The operating system's file chooser cannot be driven by a pointer; each file goes to the field's own file input.
    for (const f of files) {
      const input = root.locator('input[type=file]').first();
      if (!await input.count()) return refuse(`Workday took ${placed[item.id].length} file(s) and offers no place for ${f.name}; it may hold fewer files. Send fewer.`);
      const old = await alerts();
      await input.setInputFiles(f.file);
      const done = await until(async () => {
        const r = await rowsInfo();
        if (r.some(x => x.name === f.name && x.done)) return {r};
        const a = (await alerts()).filter(x => !old.includes(x));
        return a.length ? {alert: a.join(' ')} : null;
      }, 30000, 250);
      if (!done) return refuse(`Workday did not finish uploading ${f.name} within 30 seconds. Read the page and check the field.`);
      if (done.alert) return refuse(`Workday refused ${f.name}: ${done.alert}`);
      placed[item.id].push(f.name);
    }
    rows = await rowsInfo();
  }
  // Category per file, through the row's own search list.
  const problems = [];
  for (const f of files) {
    const row = rows.find(r => r.name === f.name);
    if (!row?.category) { if (f.category) problems.push(`${f.name}: Workday asks no category for this file; send it without one.`); continue; }
    const sel = `[data-fkit-id=${JSON.stringify(item.id)}] [role=group][aria-label=${JSON.stringify(row.category)}]`;
    if (!f.category) {
      const pills = (await pf(page, sel))?.pills || [];
      if (pills.length) continue;
      const loc = page.locator(sel).first();
      const shown = await openList(page, loc, sel);
      const labels = (shown?.rows || []).filter(r => !r.disabled).map(r => r.text);
      await closeList(page, loc, sel);
      return refuse(`${f.name} uploaded; Workday requires a category for it. Send {"file": path, "category": label} with one of the shown labels.`, labels);
    }
    const r = await pickOne(page, page.locator(sel).first(), {id: sel}, f.category, false);
    if (r.status !== 'filled') return refuse(`${f.name} uploaded, but its category was not set: ${r.reason}`, r.options);
  }
  if (problems.length) return refuse(problems.join(' '));
  return ok;
}

// Time slots of one availability day: open the day like a person, press each button whose state differs, and
// read aria-pressed back (it is drawn from the saved value, isSelected L126473).
async function fillSlots(page, target, item, answer) {
  const wanted = answer == null || answer === false ? [] : (Array.isArray(answer) ? answer : [answer]).map(String);
  const labels = item.options.map(o => o.label);
  const missing = wanted.filter(w => !labels.some(l => same(l, w)));
  if (!labels.length) return refuse(`${item.label} shows no times yet. Read the page again.`);
  if (missing.length) return refuse(`${item.label} has no time ${missing.map(m => JSON.stringify(m)).join(', ')}. Send a list of the shown times.`, labels);
  const want = l => wanted.some(w => same(l, w));
  const differs = it => it.options.some(o => o.checked !== want(o.label));
  if (!differs(item)) return ok;
  if (item.locked) return refuse(`${item.label} is switched off while "I'm flexible" or "None of these times work" is ticked; untick that box first to choose times.`, labels);
  if (!item.open) {
    await press(target);
    if (!await until(async () => (await fresh(page, item.id))?.open, 5000)) return refuse(`${item.label} did not open. Read the page and try again.`, labels);
  }
  const buttons = page.locator(`[id=${JSON.stringify(item.control)}] button[aria-pressed]`);
  for (let i = 0; i < item.options.length; i++) {
    if (wrapUps.get(page)?.aborted) return LEFT_PART((await fresh(page, item.id))?.value || []);
    const now = await fresh(page, item.id);
    const o = now?.options[i];
    if (!o || o.checked === want(o.label)) continue;
    await press(buttons.nth(i));
    await until(async () => (await fresh(page, item.id))?.options[i]?.checked === want(o.label), 5000);
  }
  const end = await fresh(page, item.id);
  if (end && !differs(end)) return ok;
  return refuse(`${item.label} now shows ${JSON.stringify(end?.value ?? [])} selected. Read the page and send the times again.`, labels);
}

const ROUTINES = {text: fillText, multiline: fillText, date: fillDate, checkbox: fillCheckbox, choice: fillChoice,
  'multi-select': fillGroup, dropdown: fillDropdown, prompt: fillPrompt, multipicker: fillMulti, upload: fillUpload, slots: fillSlots,
  // No routine matches these controls: hand the facts back so the model fills it with the general page tools.
  unknown: async (page, root, item) => refuse(`This field ("${item.label}") is drawn with controls this tool has no ` +
    `routine for; it shows: "${item.value}". Fill it with the general page tools (click, type, choose) and read it back.`),
  'read-only': async (page, root, item) => refuse(`"${item.label}" is read-only text on the page ("${item.value}"); nothing to fill.`)};

// A dialog a move opened (Workday modals: role=dialog, aria-modal, buttons named by their labels; Mpe L121083,
// Xde L119555, Xpe L121266) is a fact for the model: its words and buttons. The tool presses none of them.
// A modal is drawn only while open (Modal.Overlay renders null when hidden, Ppe L121049) and fades in from opacity 0
// (Jde L119558-119569): presence decides, never opacity, so the verdict does not depend on when it is read.
const dialogFacts = page => page.evaluate(() => {
  const shown = el => el && el.getClientRects().length && el.checkVisibility({checkVisibilityCSS: true});
  const d = [...document.querySelectorAll('[role=dialog][aria-modal=true], [role=alertdialog]')].find(shown);
  if (!d) return null;
  const buttons = [...d.querySelectorAll('button')].filter(shown).map(b => (b.innerText || b.getAttribute('aria-label') || '').trim()).filter(Boolean);
  return {text: (d.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 400), buttons: [...new Set(buttons)]};
}).catch(() => null);

// ---------- rows ----------
const rowCount = (page, group) => page.locator(`[data-fkit-id^="${group}-"][data-fkit-id$="--null"]`).evaluateAll(
  (els, g) => els.filter(e => e.getAttribute('data-fkit-id').match(/^(.*)-[0-9]+--null$/)?.[1] === g).length, group);
// Index (among all Add buttons) of the one for this group or heading; -1 when none or several.
function addIndex({group, heading}) {
  const all = [...document.querySelectorAll('[data-automation-id=add-button]')];
  const shown = el => el.getClientRects().length && el.checkVisibility();
  const key = s => (s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const hits = new Set();
  if (group) {
    const row = [...document.querySelectorAll('[data-fkit-id$="--null"]')].find(r => r.getAttribute('data-fkit-id').match(/^(.*)-[0-9]+--null$/)?.[1] === group);
    for (let el = row?.parentElement; el && !hits.size; el = el.parentElement)
      all.forEach((b, i) => { if (el.contains(b) && shown(b) && !b.closest('[data-fkit-id$="--null"]')) hits.add(i); });
  }
  if (!hits.size) all.forEach((b, i) => {
    const sec = b.closest('[role=group]');
    if (!sec || !shown(b) || sec.querySelector('[data-fkit-id$="--null"]')) return;
    const title = document.getElementById(sec.getAttribute('aria-labelledby'))?.innerText.trim() || '';
    if ((heading && title === heading) || (!heading && group && (sec.getAttribute('data-fkit-id') === group || key(title) === key(group) || key(title) === key(group) + 's'))) hits.add(i);
  });
  return hits.size === 1 ? [...hits][0] : -1;
}
async function addRow(page, group, heading) {
  const i = await page.evaluate(addIndex, {group, heading});
  if (i < 0) return false;
  const rows = page.locator('[data-fkit-id$="--null"], [role=group][aria-labelledby]');
  const before = await rows.count();
  await press(page.locator('[data-automation-id=add-button]').nth(i));
  const grew = await until(async () => (await rows.count()) > before, 8000);
  await quiet(page, 5000);
  return Boolean(grew);
}

// ---------- the three tools ----------
function resolve(items, key) {
  const exact = items.filter(it => it.answerId === key || it.id === key);
  if (exact.length) return exact;
  return items.filter(it => norm(it.label) === norm(key));
}

// Steps Workday draws without a form (ApplyFlowPage autoId applyFlowAutoFillPage, applyFlowUnknownPage;
// TakeAssessmentPage takeAssessmentPage): named with their buttons so the model can move on.
const OTHER_STEPS = {applyFlowAutoFillPage: 'the résumé autofill step (Autofill with Resume)',
  takeAssessmentPage: 'the assessment step (Take Assessment)',
  applyFlowUnknownPage: 'an unknown step (Workday could not draw this step; reloading fetches the page list again)'};
const otherStep = page => page.evaluate(steps => {
  const shown = el => el && el.getClientRects().length && el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true});
  for (const [id, step] of Object.entries(steps)) {
    const el = document.querySelector(`[data-automation-id="${id}"]`);
    if (!shown(el)) continue;
    const scope = el.closest('main') || document.body;
    const buttons = [...scope.querySelectorAll('button,a[role=button]')].filter(shown)
      .map(b => (b.innerText || b.getAttribute('aria-label') || '').trim()).filter(Boolean);
    return {step, buttons: [...new Set(buttons)].slice(0, 8)};
  }
  return null;
}, OTHER_STEPS);

async function current(page) {
  track(page);
  await quiet(page);
  const s = await state(page);
  if (s.loading) return {error: 'Workday is still loading this application step. Read the page again when it appears.'};
  if (s.pages.length !== 1) {
    const other = await otherStep(page);
    if (other) return {error: `Workday shows ${other.step}, which has no form fields for this tool. ` +
      (other.buttons.length ? `Its buttons: ${other.buttons.map(b => JSON.stringify(b)).join(', ')}. ` : '') +
      'Handle it with the general page tools, then read the page again.'};
    return {error: 'Open the Workday application, close any pop-up, and read the page again.'};
  }
  return {s, name: s.pages[0]};
}

async function read(page) {
  const c = await current(page);
  if (c.error) return c;
  await expandPicks(page, page.locator('body'));
  const removableRows = await page.locator('[role=group][aria-labelledby]').evaluateAll(groups => groups.filter(g => g.querySelector(':scope > div > button svg.wd-icon-trash')).map(g => document.getElementById(g.getAttribute('aria-labelledby'))?.innerText.trim()).filter(Boolean));
  return {page: c.name, fields: reply(await inventory(page, c.name)), errors: c.s.errors, rowSections: c.s.rowSections, removableRows};
}

async function fill(page, request, log = () => {}, signal, wrapUp) {
  const check = () => { if (signal?.aborted) throw Error('Workday tool call ran past its per-call limit'); };
  check();
  const c = await current(page);
  if (c.error) return c;
  const {name} = c;
  if (name === 'review') return {error: 'Workday is at Review. Read the page to check the answers.'};
  const result = {page: name, fields: {}};
  const opened = {};
  for (const heading of new Set(request.openRowSections || [])) {
    check();
    opened[heading] = c.s.rowSections.includes(heading) && await addRow(page, null, heading) ? 'opened'
      : 'Not opened. Use a heading listed in rowSections of a fresh page read.';
  }
  if (Object.keys(opened).length) result.openedSections = opened;
  let answers = request.answers || {};
  const initial = await inventory(page, name);
  const country = initial.find(it => it.group === 'country' && it.field === 'country');
  const countryKey = country && Object.keys(answers).find(key => resolve(initial, key).includes(country));
  if (countryKey && Object.keys(answers).some(key => key.startsWith(`${name}:address--`))) {
    const value = answers[countryKey];
    const changed = !holds(country, value);
    const response = changed ? page.waitForResponse(r => r.url().includes('addressdefinition?country='), {timeout: 15000}).catch(() => null) : null;
    const first = await fill(page, {answers: {[countryKey]: value}}, log, signal);
    const countryResult = first.fields?.[country.answerId] || first.fields?.[countryKey];
    result.fields[country.answerId] = countryResult || refuse(first.error || 'Read the country again.');
    answers = Object.fromEntries(Object.entries(answers).filter(([key]) => key !== countryKey));
    const definition = response && await response;
    if (countryResult?.status !== 'filled' || (changed && (!definition || !definition.ok())) || !await quiet(page)) {
      for (const key of Object.keys(answers).filter(key => key.startsWith(`${name}:address--`))) {
        result.fields[key] = refuse('The address fields did not finish updating. Read the page again.');
        delete answers[key];
      }
    }
  }
  // Rows asked for by index that do not exist yet are added first, one Add press per missing row.
  const wantRows = {};
  for (const key of Object.keys(answers)) {
    const m = key.match(/^[^:]+:([A-Za-z0-9_]+)\[(\d+)\]--.+$/);
    if (m) wantRows[m[1]] = Math.max(wantRows[m[1]] ?? 0, +m[2] + 1);
  }
  for (const [group, n] of Object.entries(wantRows)) {
    check();
    let have = await rowCount(page, group);
    while (have < n) {
      check();
      if (!await addRow(page, have ? group : group, (request.rowSections || {})[group])) break;
      const now = await rowCount(page, group);
      if (now <= have) break;
      have = now;
    }
  }
  let items = await inventory(page, name);
  const todo = [];
  for (const [key, value] of Object.entries(answers)) {
    const m = resolve(items, key);
    if (m.length !== 1) {
      result.fields[key] = refuse(m.length ? `Several fields match; send one of: ${m.map(x => x.answerId).join(', ')}.`
        : 'No such field on this page now. Read the page again and use a current answerId.');
      continue;
    }
    if (todo.some(t => t.item.id === m[0].id)) { result.fields[key] = refuse('This field was sent twice; send it once.'); continue; }
    todo.push({key, item: m[0], value});
  }
  // Page order, so a field another depends on (country before region) is set first.
  const order = new Map(items.map((it, i) => [it.id, i]));
  todo.sort((a, b) => order.get(a.item.id) - order.get(b.item.id));
  const run = async t => {
    const item = (await page.evaluate(discover)).find(it => it.id === t.item.id);
    if (!item) return refuse('The field is no longer on the page. Read the page again.');
    const dialogBefore = await dialogFacts(page);
    const root = item.kind === 'slots' ? page.locator(`[aria-controls=${JSON.stringify(item.control)}]`).first()
      : page.locator(`[data-fkit-id="${t.item.id}"]`).first();
    try {
      await root.scrollIntoViewIfNeeded({timeout: ACTION_MS}).catch(() => {});
      const out = await ROUTINES[item.kind](page, root, item, t.value);
      const dialog = !dialogBefore && await dialogFacts(page);
      if (!dialog) return out;
      return {...out, dialog, reason: `${out.reason ? out.reason + ' ' : ''}Workday opened a dialog: "${dialog.text}". ` +
        `Its buttons: ${dialog.buttons.map(b => JSON.stringify(b)).join(', ')}. Press the one that matches the applicant's answer with the general page tools, then read the page again.`};
    } catch (e) {
      check();
      log({kind: item.kind, field: item.id, browserError: String(e?.message || e).slice(0, 2000)});
      const now = await fresh(page, item.id).catch(() => null);
      const why = String(e?.message || e).split('\n')[0].slice(0, 300);
      return {status: 'action failed', reason: `The browser action failed (${why}). The field now shows ${now ? JSON.stringify(now.value) : 'no readable value'}. Read the field and try again.`};
    }
  };
  const LEFT = {status: 'not started', reason: 'This call ran out of time before this field. Send it again in the next fill.'};
  for (const t of todo) {
    check();
    if (wrapUp?.aborted) { result.fields[t.item.answerId] = LEFT; continue; }
    if (Object.values(result.fields).some(r => r.dialog)) {
      result.fields[t.item.answerId] = {status: 'not started', reason: 'A Workday dialog is open. Answer it, then send this field again.'};
      continue;
    }
    const began = Date.now();
    result.fields[t.item.answerId] = await run(t);
    check();
    const first = result.fields[t.item.answerId];
    const unavailable = first.status === 'refused' && typeof first.reason === 'string' &&
      (first.reason.includes(NOT_IN_LIST) || first.reason.startsWith('Send one of the options listed for this field.'));
    if (unavailable) {
      const attempts = [];
      for (const entry of pairedEntries(t.item.label, t.value)) {
        check();
        const outcome = await run({...t, value: entry});
        attempts.push({entry, ...outcome});
        if (outcome.status === 'filled') {
          result.fields[t.item.answerId] = {...outcome, requested: t.value, chosen: entry};
          t.value = entry;
          break;
        }
        if (outcome.status !== 'refused' || !(outcome.reason || '').includes(NOT_IN_LIST) &&
            !(outcome.reason || '').startsWith('Send one of the options listed for this field.')) break;
      }
      if (attempts.length && result.fields[t.item.answerId] === first)
        result.fields[t.item.answerId] = {...first, pairingAttempts: attempts};
    }
    log({kind: t.item.kind, field: t.item.id, status: result.fields[t.item.answerId].status, reason: result.fields[t.item.answerId].reason, ms: Date.now() - began});
  }
  // A later field can clear an earlier one (a dependent list resets itself, L107421): check them all once more, redo once.
  await quiet(page, 5000);
  check();
  await expandPicks(page, page.locator('body'));
  for (const t of todo) {
    const r = result.fields[t.item.answerId];
    check();
    if (r.status !== 'filled' || wrapUp?.aborted) continue;
    const item = (await page.evaluate(discover)).find(it => it.id === t.item.id);
    if (item && !holds(item, t.value)) {
      // A saved entry used in place of the requested answer stays stated in the reply after a redo.
      const swap = r.chosen ? {requested: r.requested, chosen: r.chosen} : {};
      result.fields[t.item.answerId] = {...await run(t), ...swap};
      log({kind: t.item.kind, field: t.item.id, status: result.fields[t.item.answerId].status, recheck: true});
    }
  }
  const s = await state(page);
  await expandPicks(page, page.locator('body'));
  result.passed = Object.values(result.fields).every(r => r.status === 'filled') && Object.values(opened).every(v => v === 'opened');
  result.inventory = reply(await inventory(page, name));
  result.errors = s.errors;
  return result;
}
// Does a freshly read field still show the answer (used only for the final check; routines do their own read-back)?
function holds(item, value) {
  const v = item.value;
  switch (item.kind) {
    case 'text': case 'multiline': return keptAs(v, String(value));
    case 'dropdown': return same(v, value);
    case 'date': return dateHolds(item, parseDate(value));
    case 'prompt': {
      const has = w => v.some(p => same(p, w));
      if (!Array.isArray(value)) return has(value?.search ?? value);
      return value.every(w => has(Array.isArray(w) ? w.at(-1) : w)) || has(value.at(-1));   // several picks, or a folder path
    }
    case 'multipicker': {
      const wanted = (Array.isArray(value) ? value : [value]).map(w => Array.isArray(w) ? w.at(-1) : w);
      return wanted.every(w => v.some(p => same(p, w))) && v.every(p => wanted.some(w => same(p, w)));
    }
    case 'checkbox': return v === truthy(value);
    case 'choice': return v.some(l => same(l, value) || (typeof value === 'boolean' && same(l, value ? 'Yes' : 'No')));
    case 'multi-select': return (Array.isArray(value) ? value : [value]).every(w => v.some(l => same(l, w)));
    case 'slots': { const w = value == null || value === false ? [] : (Array.isArray(value) ? value : [value]);
      return w.length === v.length && w.every(x => v.some(l => same(l, x))); }
    case 'upload': {
      const wanted = (Array.isArray(value) ? value : [value]).map(x => path.basename(typeof x === 'string' ? x : x?.file || ''));
      return wanted.length === v.length && wanted.every(name => v.includes(name));
    }
    default: return true;
  }
}

async function save(page, request = {}) {
  const c = await current(page);
  if (c.error) return c;
  if (c.name === 'review') return {error: 'Workday is at Review. Read the page to check the answers.'};
  const unchecked = c.s.rowSections.filter(s => !(request.checkedEmptySections || []).includes(s));
  if (unchecked.length) return {saved: false, emptySections: unchecked, reason: 'These sections have no rows. Check them against the applicant files, add any covered information, then save again with the remaining empty section headings in checkedEmptySections.'};
  const button = page.locator('[data-automation-id=pageFooterNextButton]:visible');
  if (await button.count() !== 1 || !await button.isEnabled())
    return {saved: false, reason: 'Save and Continue is not available. Close anything covering it, read the page, then try again.'};
  const before = c.s;
  await press(button);
  let sawSaving = false;
  const after = await until(async () => {
    const s = await state(page);
    sawSaving ||= s.saving;
    return !s.loading && ((s.pages.length === 1 && s.pages[0] !== before.pages[0]) ||
      JSON.stringify(s.errors) !== JSON.stringify(before.errors) || (sawSaving && !s.saving)) ? s : null;
  }, 45000, 150);
  await quiet(page);
  const s = await state(page);
  const advanced = s.pages.length === 1 && s.pages[0] !== c.name;
  const out = {saved: advanced, page: s.pages, errors: s.errors};
  if (!advanced) out.reason = s.errors.length ? 'Read the page and send corrected answers for the fields in Workday’s errors, then save again.'
    : after ? 'Workday stayed on this page without an error. Read the page, check required fields, then save again.'
      : 'Workday did not answer the save within 45 seconds. Read the page, then save again.';
  return out;
}

// Array items expose a remove control when removable (L107796-L107855).
async function removeRow(page, heading) {
  const c = await current(page);
  if (c.error) return c;
  const matches = page.locator('[role=group][aria-labelledby]').filter({has: page.locator(':scope > div > button:has(svg.wd-icon-trash)')});
  const candidates = [];
  for (let i = 0; i < await matches.count(); i++) {
    const group = matches.nth(i);
    const own = await group.evaluate(el => {
      const h = document.getElementById(el.getAttribute('aria-labelledby'));
      return h?.innerText.trim();
    });
    if (own === heading) candidates.push(group);
  }
  if (candidates.length !== 1) return {removed: false, reason: 'No unique removable row has that heading. Read the page and use its exact row heading.'};
  const group = candidates[0];
  const button = group.locator(':scope > div > button:has(svg.wd-icon-trash)');
  if (await button.count() !== 1) return {removed: false, reason: 'The row does not have one clear remove button. Read the page again.'};
  await press(button);
  const removed = await until(async () => !await group.isVisible().catch(() => false), 8000);
  return removed ? {removed: true, heading} : {removed: false, reason: 'The row is still visible. Read the page again.'};
}

// The page footer exposes its back action on earlier steps (L102195-L102245).
async function back(page) {
  const c = await current(page);
  if (c.error) return c;
  const button = page.locator('[data-automation-id=pageFooterBackButton]:visible');
  if (await button.count() !== 1 || !await button.isEnabled()) return {moved: false, reason: 'The page has no available Back button.'};
  await press(button);
  const after = await until(async () => { const s = await state(page); return !s.loading && s.pages.length === 1 && s.pages[0] !== c.name ? s : null; }, 45000, 150);
  return after ? {moved: true, page: after.pages} : {moved: false, reason: 'The page did not show an earlier step. Read the page again.'};
}

async function run(page, request, log, signal, wrapUp) {
  return human.withStopSignal(signal, () => runScoped(page, request, log, signal, wrapUp));
}
async function runScoped(page, request, log, signal, wrapUp) {
  if (request.action === 'read') return read(page);
  if (request.action === 'save') return save(page, request);
  if (request.action === 'back') return back(page);
  if (request.action === 'removeRow') return removeRow(page, request.heading);
  promptLogs.set(page, log);
  if (wrapUp) wrapUps.set(page, wrapUp);
  try { return await fill(page, request, log, signal, wrapUp); }
  finally { promptLogs.delete(page); wrapUps.delete(page); }
}

module.exports = {run, parseDate, norm, same, closest, pairedEntries};
