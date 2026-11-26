// Read-only observations. Values and page text leave this process only as salted hashes.
const fs = require('node:fs');
const crypto = require('node:crypto');

function inspect(root, targetOnly) {
  const doc = root?.ownerDocument || document;
  const target = root?.nodeType === 1 ? root : null;
  const visible = e => !!(e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const popup = e => !!e.closest('[role=listbox],[role=menu],[role=tree]');
  const path = e => {
    const parts = [];
    for (; e && e !== doc.body; e = e.parentElement) {
      const siblings = e.parentElement ? [...e.parentElement.children].filter(s => s.tagName === e.tagName) : [e];
      parts.push(`${e.tagName}:${siblings.indexOf(e)}`);
    }
    return parts.reverse().join('/');
  };
  const label = e => e.getAttribute('aria-label') ||
    (e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => doc.getElementById(id)?.textContent || '').join(' ') ||
    [...(e.labels || [])].map(l => l.textContent).join(' ');
  const key = e => JSON.stringify([path(e), e.tagName, e.getAttribute('role'), e.getAttribute('name'), label(e)]);
  const query = e => e.type === 'search' || e.matches('[role=combobox],[aria-autocomplete]') ||
    !!e.closest('[role=combobox],[role=listbox],[role=menu],[role=tree]');
  const allElements = [...doc.querySelectorAll('input,textarea,select,[role=combobox],[role=checkbox],[role=radio],[role=slider],[role=spinbutton],[contenteditable=true],button[aria-haspopup]')]
    .filter(e => visible(e) && !popup(e) && e.type !== 'hidden');
  const elements = allElements.slice(0, 250);
  let owner = target;
  if (owner?.matches('label') && owner.control) owner = owner.control;
  const panel = owner?.closest('[role=listbox],[role=menu],[role=tree]');
  if (panel?.id) owner = elements.find(e => (e.getAttribute('aria-controls') || '').split(/\s+/).includes(panel.id)) || owner;
  if (owner && !elements.includes(owner)) owner = owner.closest('[role=combobox]') || owner.querySelector?.('input,select,textarea') || owner;
  const identified = elements.includes(owner) ? key(owner) : null;
  if (targetOnly) return identified;
  const fields = elements.map(e => {
    const kind = e.getAttribute('role') || e.type || e.tagName.toLowerCase();
    let value = null;
    if (e.matches('select')) value = [...e.selectedOptions].map(o => o.value).join('\0');
    else if (e.matches('[type=checkbox],[type=radio]')) value = String(e.checked);
    else if (e.matches('[role=checkbox],[role=radio]')) value = e.getAttribute('aria-checked');
    else if (e.matches('[role=slider],[role=spinbutton]')) value = e.getAttribute('aria-valuenow');
    else if (e.matches('[type=range]')) value = e.value;
    else if (e.matches('button[aria-haspopup],[role=combobox]:not(input)') &&
             e.getAttribute('aria-expanded') === 'false' && e !== doc.activeElement) value = e.textContent.trim();
    // a box that is not a search holds what was typed, focused or not: typing key by key changes it each press
    else if (!query(e) && 'value' in e) value = e.value;
    else if (!query(e) && e.matches('[contenteditable=true]')) value = e.textContent;
    const display = e.matches('button[aria-haspopup],[role=combobox]:not(input)') ? e.textContent.trim() : null;
    const invalid = e.getAttribute('aria-invalid') === 'true' || (e.validity && !e.validity.valid);
    return { key: key(e), kind, value, display, invalid: !!invalid, nonempty: value !== null && value !== '' };
  });
  const headings = [...doc.querySelectorAll('h1,h2,h3,legend,[role=heading]')].filter(e => visible(e) && !popup(e))
    .map(e => e.textContent).join('\0');
  const choiceElements = [...doc.querySelectorAll('[role=option],[role=menuitem],[role=treeitem]')].filter(visible);
  const choices = choiceElements.slice(0, 250).map(e => e.textContent).sort();
  const recordElements = [...doc.querySelectorAll('table tbody tr,[role=grid] [role=row],[role=table] [role=row]')]
    .filter(e => visible(e) && !popup(e));
  const records = recordElements.slice(0, 250).map(e => e.textContent.trim());
  const structure = elements.filter(e => !query(e)).map(key);
  return { scope: [doc.location.origin, doc.location.pathname, headings, structure], fields, target: identified,
    view: choices, records, choices: choices.length,
    complete: allElements.length <= 250 && choiceElements.length <= 250 && recordElements.length <= 250 };
}

function hashObservation(raw, salt, frame) {
  const hash = value => crypto.createHmac('sha256', salt).update(JSON.stringify(value)).digest('hex').slice(0, 24);
  return { scope: hash(raw.scope), view: hash(raw.view), records: hash(raw.records), choices: raw.choices, complete: raw.complete,
    fields: raw.fields.map(f => ({ key: hash([frame, f.key]),
      value: f.value === null ? null : hash(f.value),
      display: f.display === null ? null : hash(f.display), invalid: f.invalid, nonempty: f.nonempty })) };
}

async function observe(context, params, salt) {
  try {
    const tab = context.currentTab();
    if (!tab || tab.page.isClosed() || tab.modalStates().length) return null;
    const targets = params.fields || (params.target ? [params] : []);
    const keys = [];
    const framePath = frame => {
      const parts = [];
      for (let parent; (parent = frame.parentFrame()); frame = parent)
        parts.unshift(parent.childFrames().indexOf(frame));
      return parts;
    };
    const hash = value => crypto.createHmac('sha256', salt).update(JSON.stringify(value)).digest('hex').slice(0, 24);
    for (const field of targets) {
      try {
        const { locator } = await tab.targetLocator({ target: field.target });
        const element = await locator.elementHandle({ timeout: 1000 });
        try {
          const frame = await element.ownerFrame();
          const key = await locator.evaluate(inspect, true);
          keys.push(key ? hash([framePath(frame), key]) : null);
        } finally { await element.dispose(); }
      } catch { keys.push(null); }
    }
    const frames = tab.page.frames();
    if (frames.length > 20) return null;
    const observations = await Promise.all(frames.map(async frame => hashObservation(await frame.evaluate(inspect), salt, framePath(frame))));
    return { scope: hash(observations.map(o => o.scope)), view: hash(observations.map(o => o.view)),
      records: hash(observations.map(o => o.records)),
      complete: observations.every(o => o.complete),
      choices: observations.reduce((n, o) => n + o.choices, 0), fields: observations.flatMap(o => o.fields), targets: keys };
  } catch { return null; }
}

function record(path, event) {
  fs.appendFileSync(path, JSON.stringify({ id: crypto.randomUUID(), ...event }) + '\n', { mode: 0o600 });
}

module.exports = { observe, record };
