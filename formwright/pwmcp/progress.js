// Read the DOM directly. The disk journal contains salted hashes, never field labels or values.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { MCP_ACTION_MS } = require('./tool_limit');
const { inPage } = require('./page');

const inspect = inPage(function inspect() {
  // An iframe can have its own origin, and a document can have its own open shadow roots.
  const roots = [document];
  for (const root of roots)
    for (const e of root.querySelectorAll('*'))
      if (e.shadowRoot) roots.push(e.shadowRoot);
  const find = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]);
  const drawn = selector => find(selector).filter(D.drawn);
  const outsideList = e => !e.closest(D.LIST);
  const path = e => {
    const parts = [];
    for (; e; e = e.parentElement || e.getRootNode().host) {
      const siblings = [...e.parentNode.children].filter(s => s.tagName === e.tagName);
      parts.push(`${e.tagName}:${siblings.indexOf(e)}`);
      if (e.parentNode.host) parts.push('#shadow');
    }
    return parts.reverse().join('/');
  };
  const key = e => [path(e), e.getAttribute('type'), e.getAttribute('name')];
  const fieldsInDom = find(D.FIELD).filter(e => !e.matches(D.LIST));
  const visible = new Set(fieldsInDom.filter(D.drawn));
  const elements = fieldsInDom.filter(e => visible.has(e) || e.type === 'file' || [...(e.labels || [])].some(D.drawn));
  const fields = elements.map(e => {
    let value = null;
    if (e.matches('select')) value = [...e.selectedOptions].map(o => o.value);
    else if (D.isChoice(e)) value = D.checked(e);
    else if (D.popupButton(e)) value = D.ownValue(e);
    else if ('value' in e) value = e.value;
    else if (e.isContentEditable) value = e.textContent;
    else if (e.matches('[role=slider],[role=spinbutton]')) value = e.getAttribute('aria-valuenow');
    return { key: key(e), label: D.bareName(D.labelOf(e) || e.getAttribute('placeholder')), value };
  });
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const headings = drawn(D.HEADING).filter(outsideList).map(e => e.textContent);
  const choices = drawn(D.OPTION).map(e => e.textContent).sort();
  const records = drawn(D.RECORD).filter(outsideList).map(e => e.textContent.trim());
  return {
    scope: [document.location.origin, document.location.pathname, headings, [...visible].filter(outsideList).map(key)],
    fields, focus: document.hasFocus() && elements.includes(active) ? key(active) : null, view: choices, records,
  };
});

const frameIds = new WeakMap();
let nextFrameId = 0;

function digest(salt, value) {
  return crypto.createHmac('sha256', salt).update(JSON.stringify(value)).digest('hex').slice(0, 24);
}

async function observe(context, salt) {
  const tab = context.currentTab();
  if (!tab || tab.page.isClosed() || tab.modalStates().length) return null;
  const frames = tab.page.frames();
  // Optional evidence shares MCP's action limit. A missing frame cannot discard the other frames' readings.
  const hash = value => digest(salt, value);
  const observations = await Promise.all(frames.map(async frame => {
    if (!frameIds.has(frame)) frameIds.set(frame, ++nextFrameId);
    const id = frameIds.get(frame);
    let timer;
    try {
      const raw = await Promise.race([frame.evaluate(inspect), new Promise(resolve => {
        timer = setTimeout(resolve, MCP_ACTION_MS, null);
      })]);
      if (!raw) return null;
      const fieldKey = key => hash([id, key]);
      return {
        id, scope: hash(raw.scope), view: hash(raw.view), records: hash(raw.records), choices: raw.view.length,
        focus: raw.focus && fieldKey(raw.focus),
        fields: raw.fields.map(f => ({
          key: fieldKey(f.key), value: f.value === null ? null : hash(f.value), label: f.label,
        })),
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }));
  const readable = observations.filter(Boolean);
  return {
    scope: hash(observations.map(o => o && [o.id, o.scope])),
    view: hash(observations.map(o => o?.view)),
    records: hash(observations.map(o => o?.records)),
    complete: readable.length === frames.length && tab.page.frames().every(f => frames.includes(f)),
    choices: readable.reduce((n, o) => n + o.choices, 0),
    fields: readable.flatMap(o => o.fields),
    focus: readable.findLast(o => o.focus)?.focus,
  };
}

function journalReading(reading) {
  if (!reading) return null;
  const { fields, focus, ...page } = reading;
  return { ...page, fields: fields.map(({ key, value }) => ({ key, value })) };
}

const inputNames = {
  browser_press_key: ['Key press', 'Key presses'],
  browser_type: ['Typing', 'Typing'],
  browser_click: ['Click', 'Clicks'],
  browser_navigate: ['Navigation', 'Navigation'],
  browser_mouse_click_xy: ['Coordinate click', 'Coordinate clicks'],
  browser_fill_form: ['Form fill', 'Form fills'],
  formwright_fill: ['Formwright fill', 'Formwright fills'],
  browser_select_option: ['Option selection', 'Option selections'],
};
const inputName = (tool, plural = false) =>
  inputNames[tool]?.[Number(plural)] || tool.replaceAll('_', ' ');

const runs = new WeakMap();

function finish(context, path, controller, { tool, params, before, after, errors, errorKind, outcomes, mutation, observation_ms }) {
  const { stall_salt: salt, generation } = controller;
  const hash = value => digest(salt, value);
  let run = runs.get(context);
  if (run?.salt !== salt) {
    run = { salt, failures: new Map(), effects: new Map() };
    runs.set(context, run);
  }
  const previous = new Map(before?.fields.map(f => [f.key, f.value]));
  const changed = (after?.fields || []).filter(f => f.value != null && previous.get(f.key) != null &&
    previous.get(f.key) !== f.value);
  const moved = before?.complete && after?.complete &&
    (before.scope !== after.scope || before.view !== after.view || before.records !== after.records);
  if (mutation && (changed.length || moved)) {
    const effects = run.effects.get(tool) || new Set();
    for (const field of changed) effects.add(field.label || 'a field');
    if (!changed.length && !effects.size) effects.add('the page');
    if (effects.size > 1) effects.delete('the page');
    run.effects.set(tool, effects);
  }

  const error = errors.length > 0;
  // Keep the target distinct from the answer. The error's call log contains changing values and dispatch details.
  const target = params.target ?? params.fields?.map(f => f.target) ?? params.url ??
    (params.x !== undefined ? [params.x, params.y] : before?.focus);
  let fact;
  if (mutation && error && target != null) {
    const reason = errorKind || errors.map(e => String(e).split(/\n\s*Call log:/, 1)[0].trim());
    const signature = hash([tool, before?.scope ?? after?.scope, target, reason]);
    const count = (run.failures.get(signature) || 0) + 1;
    run.failures.set(signature, count);
    // One retry is the first evidence that this exact failure recurred.
    if (count >= 2) {
      const ref = typeof params.target === 'string' && /^(f\d+)?e\d+$/.test(params.target) ? params.target : null;
      const described = ref && params.element ? `“${params.element.replace(/\s+/g, ' ').trim()}” (ref ${ref})` :
        ref ? `ref ${ref}` : 'the same target';
      const effects = [...run.effects].map(([name, fields]) => `${inputName(name, true).toLowerCase()} changed ${[...fields].join(', ')}`);
      fact = `${inputName(tool)} on ${described} failed with the same error ${count === 2 ? 'twice' : `${count} times`}. ` +
        (effects.length ? `In this run, ${effects.join(' and ')}.` : 'No input changes have been observed in this run.');
    }
  }
  fs.appendFileSync(path, JSON.stringify({
    id: crypto.randomUUID(), tool, generation, mutation, error, observation_ms, outcomes,
    action: mutation ? hash([tool, params]) : null,
    before: journalReading(before), after: journalReading(after), changed: changed.map(f => f.key),
  }) + '\n', { mode: 0o600 });
  return fact;
}

module.exports = { observe, finish };
