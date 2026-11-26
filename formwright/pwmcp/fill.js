// formwright_fill: many form fields in one call. The model gives each field's target and answer; what kind of control
// it is (text box, native or custom dropdown, checkbox, radio group, file input) is read from the page, never taken
// from the model, so a wrong guess about the kind can't send a field down the wrong procedure. Each field is read
// back afterwards and the reply says, per field, what was done and what the field shows now (facts, no verdicts
// beyond "shows what was asked / doesn't / can't tell").
const { NOTES } = require('./notes');
const reach = require('./reach');
const human = require('./human');

// FORMWRIGHT_FILL_DEBUG=1: each step with its time, to the server's stderr
const DEBUG = process.env.FORMWRIGHT_FILL_DEBUG === '1';
const T0 = Date.now();
const dbg = (...a) => { if (DEBUG) process.stderr.write(`[fill ${((Date.now() - T0) / 1000).toFixed(2)}s] ${a.join(' ')}\n`); };
const ACTION_MS = 3000;     // Playwright's wait for one action (visible, enabled, not covered)
const FIELD_MS = +process.env.FORMWRIGHT_FILL_FIELD_MS || 25000;   // one field, all its steps: past this it stops acting
const TYPE_MS = human.on ? FIELD_MS : ACTION_MS;   // typing key by key takes longer than one action
const EVAL_MS = 4000;       // one call into the page
const BUSY_MS = 8000;       // a list that says it is loading: waited for this much longer than a step's own wait
const LIST_MS = 12000;      // trying a box that dropped its text as a list: open, look, pick
// FORMWRIGHT_PROBE=0: only the moves each kind had before (no telling-word search, arrow walk, hover, read-only boxes)
const PROBE = process.env.FORMWRIGHT_PROBE !== '0';

// ---- page-side helpers (run in the element's own frame) ----

// A label, a wrapper (react-select's container, a .row) or the control itself -> the control to work on.
function CONTROL_OF(el) {
  const C = 'input:not([type=hidden]),select,textarea,[role=combobox],[role=textbox],[role=searchbox],' +
            '[role=spinbutton],[role=checkbox],[role=radio],[role=switch],[contenteditable=true]';
  if (el.tagName === 'LABEL' && el.control) return el.control;
  if (el.matches(C)) return el;
  const role = el.getAttribute('role');
  const choices = el.querySelectorAll('input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]');
  if ((el.tagName === 'FIELDSET' || role === 'radiogroup' || role === 'group') && choices.length > 1) return el;
  const vis = e => e.type === 'file' || !!(e.offsetParent || e.getClientRects().length);
  const inside = [...el.querySelectorAll(C)].filter(vis);
  if (inside.length === 1) return inside[0];
  if (choices.length > 1) return el;
  return inside[0] || el;
}

function KIND(el) {
  const tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || '').toLowerCase();
  const role = el.getAttribute('role') || '';
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  // a button that says it is pressed or not (aria-pressed, ARIA's toggle button): an on/off box
  const toggle = (tag === 'button' || role === 'button') && ['true', 'false'].includes(el.getAttribute('aria-pressed'));
  const label = clean((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') ||
    (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(i => i && i !== el.id).map(i => document.getElementById(i)?.innerText || '').join(' ') ||
    (tag === 'fieldset' ? el.querySelector('legend')?.innerText : '') ||
    (['radio', 'checkbox', 'switch', 'menuitemradio', 'menuitemcheckbox'].includes(role) || toggle ? el.innerText : '') ||
    el.getAttribute('placeholder') || '').slice(0, 80);
  const base = { tag, type, role, label };
  if (toggle) return { ...base, kind: 'check', toggle: true };
  if ((tag === 'input' && (type === 'checkbox' || type === 'radio')) ||
      ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role))
    return { ...base, kind: 'check' };
  if (tag === 'fieldset' || role === 'radiogroup' || role === 'group' ||
      el.querySelectorAll('input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]').length > 1) {
    const items = [...el.querySelectorAll('input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]')];
    return { ...base, kind: 'group', many: items.some(i => i.type === 'checkbox' || i.getAttribute('role') === 'checkbox') };
  }
  if (role === 'listbox' && el.querySelector('[role=option]'))
    return { ...base, kind: 'listbox', many: el.getAttribute('aria-multiselectable') === 'true' };
  if (tag === 'select') return { ...base, kind: 'select', many: el.multiple,
                                  options: [...el.options].map(o => clean(o.text)),
                                  heads: [...el.options].map(o => o.parentElement.tagName === 'OPTGROUP' ? clean(o.parentElement.label) : '') };
  if (tag === 'input' && type === 'file') return { ...base, kind: 'file' };
  if ((tag === 'input' && type === 'range') || role === 'slider')
    return { ...base, kind: 'slider', min: el.getAttribute('min') ?? el.getAttribute('aria-valuemin'),
             max: el.getAttribute('max') ?? el.getAttribute('aria-valuemax') };
  const pop = el.getAttribute('aria-haspopup'), auto = el.getAttribute('aria-autocomplete');
  const typeable = (tag === 'input' && !el.readOnly) || tag === 'textarea' || el.isContentEditable;
  if (role === 'combobox' || (pop && pop !== 'false' && pop !== 'dialog') || (auto && auto !== 'none'))
    return { ...base, kind: 'choice', typeable,
             many: el.getAttribute('aria-multiselectable') === 'true' ||
                   !!document.getElementById(el.getAttribute('aria-controls') || '-')?.matches('[aria-multiselectable=true]') };
  // a box that calls itself a search box: what it holds is a query, not an answer
  const search = type === 'search' || role === 'searchbox' || (el.getAttribute('enterkeyhint') || '').toLowerCase() === 'search' ||
                 /\bsearch\b/i.test(el.getAttribute('placeholder') || '');
  // one part of a date drawn as month/day/year spin boxes in one group (its own label names the part,
  // and its nearest group holds another part)
  const PART = /^(month|day|year)$/i;
  if (role === 'spinbutton' && PART.test((el.getAttribute('aria-label') || '').trim())) {
    for (let g = el.parentElement, i = 0; g && i < 8; g = g.parentElement, i++)
      if ([...g.querySelectorAll('[role=spinbutton]')].filter(x => x !== el && PART.test((x.getAttribute('aria-label') || '').trim())).length)
        return { ...base, kind: 'datepart' };
  }
  if (typeable || role === 'textbox' || role === 'searchbox' || role === 'spinbutton') return { ...base, kind: 'text', search };
  // nothing the page marks as a form field: the tool can't know what a click on it does, so it never acts on it
  return { ...base, kind: 'other', text: clean(el.innerText || el.getAttribute('title') || '').slice(0, 60),
           readonly: tag === 'input' && el.readOnly, pop: pop && pop !== 'false' ? (pop === 'true' ? 'menu' : pop) : null };
}

// The open popup's option texts (ARIA listbox/grid/tree/menu items), from the list the control names
// (aria-controls / aria-owns); else every visible one in the frame except those already shown before this field
// was opened (another field's list, a list drawn on the page). { texts, own }: own when they came from the named
// list. With mark: that item's element (with head: the one under that heading), or null.
function ITEMS(el, arg) {
  const { mark = null, before = null, head = null } = arg || {};
  const box = el.matches('input,[role=combobox],button') ? el : (el.querySelector('input,[role=combobox]') || el);
  // shown to a person: a list kept in the page but hidden (visibility, opacity) until opened is not open
  const vis = o => !!(o.offsetParent || o.getClientRects().length) &&
    (!o.checkVisibility || o.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  const SEL = '[role=option],[role=gridcell],[role=treeitem],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]';
  const roots = [];
  for (const a of ['aria-controls', 'aria-owns'])
    for (const id of (box.getAttribute(a) || '').split(/\s+/).filter(Boolean)) {
      const d = document.getElementById(id); if (d) roots.push(d); }
  let items = [];
  for (const r of roots) items.push(...r.querySelectorAll(SEL));
  items = items.filter(vis);
  const own = items.length > 0;
  if (!own) items = [...document.querySelectorAll(SEL)].filter(vis);
  const skip = new Set(own ? [] : before || []);
  // the same text on several options (under different headings): each with its heading, so none is picked blind
  const seen = new Map(), out = [];
  for (const o of items) {
    const t = (o.innerText || o.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t || skip.has(t)) continue;
    const h = (o.closest('[role=group]')?.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (mark != null && t === mark && (head == null || h === head)) return o;
    if (seen.has(t)) { seen.get(t).push(h); continue; }
    seen.set(t, [h]); out.push(t);
  }
  if (mark != null) return null;
  const twice = {};
  for (const [t, hs] of seen) if (hs.length > 1) twice[t] = hs;
  return { texts: out.slice(0, 300), own, twice };
}

// Scroll the open list one screen down (lists that draw only the rows in view). true when it moved.
function SCROLL(el, toTop) {
  const vis = e => !!(e.offsetParent || e.getClientRects().length) &&
    (!e.checkVisibility || e.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  let opts = [];
  for (const a of ['aria-controls', 'aria-owns']) {
    const id = el.getAttribute(a) || el.querySelector('[' + a + ']')?.getAttribute(a);
    const box = id && document.getElementById(id);
    if (box) opts = [...box.querySelectorAll('[role=option],[role=treeitem],[role=menuitem]')].filter(vis);
    if (opts.length) break;
  }
  if (!opts.length) opts = [...document.querySelectorAll('[role=option],[role=menuitem]')].filter(vis);
  if (!opts.length) return false;
  for (let p = opts[0].parentElement; p && p !== document.body; p = p.parentElement) {
    const st = getComputedStyle(p);
    if (p.scrollHeight > p.clientHeight + 4 && /auto|scroll/.test(st.overflowY)) {
      const top = p.scrollTop;
      if (toTop) { p.scrollTop = 0; return top > 0; }
      p.scrollTop = top + Math.max(p.clientHeight - 20, 20);
      return p.scrollTop > top;
    }
  }
  return false;
}

// A cheap fingerprint of the frame: when it stops changing, the page has settled. Polled from Node, never with a
// timer inside the page: a page's timers can be held back for many seconds (seen after a native select).
function SIG() {
  const a = document.activeElement;
  return document.getElementsByTagName('*').length + '|' + (document.body ? document.body.innerText.length : 0) + '|' +
    (a ? a.tagName + (a.id || '') + ('value' in a ? a.value : '') : '');
}

// Focus the control and select what it holds (so typing replaces it): 'clear' (it held text), 'empty', or false
// when it won't take the focus. Empty matters: a Backspace in an empty multi-select deletes its last choice.
function FOCUS(el) {
  const box = el.matches('input,textarea,select,[contenteditable]') ? el : (el.querySelector('input,textarea,[contenteditable]') || el);
  box.scrollIntoView({ block: 'center' });
  box.focus();
  const a = box.getRootNode().activeElement;
  if (a !== box && !box.contains(a)) return false;
  if (!(box.value ?? box.textContent ?? '')) return 'empty';
  if (box.select) box.select();
  return 'clear';
}

// The one file input that belongs to a button / drop zone: the nearest ancestor that holds exactly one, and from
// that input's side this control is the nearest one that could open it (an input sitting beside another upload
// button is that button's).
function FILE_NEAR(el) {
  const TRIGGER = 'button,[role=button],input[type=button],input[type=submit],a[href],[tabindex]:not([tabindex="-1"])';
  const mine = o => o === el || el.contains(o) || o.contains(el);
  for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
    const f = a.querySelectorAll('input[type=file]');
    if (!f.length) continue;
    if (f.length > 1) return null;
    // a file input a person can see and use is its own question; only a hidden one works for a button
    const r = f[0].getBoundingClientRect();
    if (r.width > 1 && r.height > 1 && (!f[0].checkVisibility || f[0].checkVisibility({ visibilityProperty: true, opacityProperty: true })))
      return null;
    for (let b = f[0].parentElement; b; b = b.parentElement) {
      const t = [...b.querySelectorAll(TRIGGER)].filter(o => !o.matches('input[type=file]'));
      if (b.contains(el) || t.length) return b.contains(el) || t.some(mine) ? f[0] : null;
    }
    return null;
  }
  return null;
}

// The page has turned this element off: natively disabled, inside a disabled fieldset, or aria-disabled (itself or
// a container): a forced click would go past the page's own "no".
function DISABLED(e) {
  return !!(e.disabled || e.closest('fieldset[disabled]') || e.closest('[aria-disabled=true]'));
}

// The radio/checkbox items of a group, each with its label text.
function GROUP_ITEMS(el, mark) {
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  const items = [...el.querySelectorAll('input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]')];
  const out = items.map(i => {
    let t = (i.labels && i.labels[0] && i.labels[0].innerText) || i.getAttribute('aria-label') || '';
    if (!t && i.getAttribute('aria-labelledby')) t = document.getElementById(i.getAttribute('aria-labelledby'))?.innerText;
    if (!t && !i.matches('input')) t = i.innerText;
    if (!t) t = i.closest('label')?.innerText || i.parentElement?.innerText || i.value || '';
    const checked = 'checked' in i && i.type ? i.checked : i.getAttribute('aria-checked') === 'true';
    return { text: clean(t), checked, off: !!(i.disabled || i.closest('fieldset[disabled]') || i.closest('[aria-disabled=true]')) };
  });
  if (mark != null) return items[out.findIndex(o => o.text === mark)] || null;
  return out;
}

// The questions a group target holds: one per inner group (fieldset / radiogroup / group with several choices),
// else one per radio name, all its loose checkboxes together. Several, a mix of radios and checkboxes, or two
// choices with the same text: it is not one question.
function GROUP_QUESTIONS(el) {
  const clean = t => (t || '').replace(/[*\s]+/g, ' ').trim();
  const CH = 'input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]';
  const G = 'fieldset,[role=radiogroup],[role=group]';
  const textOf = i => clean((i.labels && i.labels[0] && i.labels[0].innerText) || i.getAttribute('aria-label') ||
    (i.getAttribute('aria-labelledby') && document.getElementById(i.getAttribute('aria-labelledby'))?.innerText) ||
    (!i.matches('input') && i.innerText) || i.closest('label')?.innerText || i.parentElement?.innerText || i.value);
  const nameOf = c => clean(c.querySelector('legend')?.innerText || c.getAttribute('aria-label') ||
    (c.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' '));
  const qs = new Map(), texts = [];
  let radios = 0, boxes = 0;
  for (const i of el.querySelectorAll(CH)) {
    const box = i.type === 'checkbox' || i.getAttribute('role') === 'checkbox';
    box ? boxes++ : radios++;
    let c = i.parentElement && i.parentElement.closest(G);
    while (c && c !== el && el.contains(c) && c.querySelectorAll(CH).length < 2) c = c.parentElement && c.parentElement.closest(G);
    if (c === el || (c && !el.contains(c))) c = null;
    const key = c || (box ? 'boxes' : i.name ? 'r:' + i.name : 'radios');
    if (!qs.has(key)) qs.set(key, { name: c ? nameOf(c) : '', options: [] });
    const t = textOf(i);
    qs.get(key).options.push(t); texts.push(t);
  }
  const list = [...qs.values()].map(q => q.name || q.options.slice(0, 4).join(' / '));
  const repeated = texts.some((t, k) => texts.indexOf(t) !== k);
  return { several: qs.size > 1 || (radios > 0 && boxes > 0) || repeated, list };
}

// The options of the question one radio belongs to (same name in its form, or the same radiogroup), with their
// texts; with mark: that option's element, or null.
function RADIO_OPTIONS(el, mark) {
  const clean = t => (t || '').replace(/[*\s]+/g, ' ').trim();
  let all = [el];
  if (el.matches('input[type=radio]') && el.name) {
    const root = el.form || el.getRootNode();
    all = [...root.querySelectorAll('input[type=radio]')].filter(r => r.name === el.name);
  } else {
    const g = el.closest('[role=radiogroup]');
    if (g) all = [...g.querySelectorAll('[role=radio]')];
  }
  const textOf = i => clean((i.labels && i.labels[0] && i.labels[0].innerText) || i.getAttribute('aria-label') ||
    (!i.matches('input') && i.innerText) || i.closest('label')?.innerText || i.value);
  if (mark != null) return all.find(i => textOf(i) === mark) || null;
  return all.map(textOf);
}

// What the frame shows outside one field: every other visible control's value, visible messages (alerts, status
// lines, dialogs) and visible options. Compared before and after an input, any difference is an effect of that
// input beyond its own field, which the reply reports.
// self: the field, or every option of its question (a radio's), all left out.
function STATE(self) {
  const clean = t => (t || '').replace(/[*\s]+/g, ' ').trim();
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  const selves = Array.isArray(self) ? self : [self];
  const mine = e => selves.some(s => s && (s === e || s.contains(e)));
  const controls = {}, seen = {};
  const SEL = 'input:not([type=hidden]):not([aria-hidden=true]):not([tabindex="-1"]),select,textarea,' +
              '[role=combobox],[role=checkbox],[role=radio],[role=switch],[role=slider],[contenteditable=true]';
  for (const el of document.querySelectorAll(SEL)) {
    if (mine(el) || (!shown(el) && el.type !== 'file')) continue;
    let t = (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') ||
      (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(i => i && i !== el.id).map(i => document.getElementById(i)?.innerText || '').join(' ') ||
      el.getAttribute('placeholder') || el.name || el.id || el.tagName.toLowerCase();
    t = clean(t).slice(0, 60);
    const legend = clean(el.closest('fieldset,[role=radiogroup],[role=group]')?.querySelector('legend,[id$=-lbl]')?.innerText);
    if ((el.type === 'radio' || el.type === 'checkbox' || /radio|checkbox/.test(el.getAttribute('role') || '')) && legend && legend !== t)
      t = `${legend.slice(0, 40)}: ${t}`;
    seen[t] = (seen[t] || 0) + 1;
    const key = seen[t] > 1 ? `${t} (#${seen[t]})` : t;
    let v;
    if (el.type === 'checkbox' || el.type === 'radio') v = el.checked ? 'ticked' : 'not ticked';
    else if (el.getAttribute('aria-checked') != null) v = el.getAttribute('aria-checked') === 'true' ? 'ticked' : 'not ticked';
    else if (el.tagName === 'SELECT') v = [...el.selectedOptions].map(o => clean(o.text)).join(', ');
    else if (el.type === 'file') v = [...(el.files || [])].map(f => f.name).join(', ');
    else if ('value' in el && el.tagName !== 'DIV' && el.tagName !== 'BUTTON') v = el.value;
    else v = el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow') || el.innerText;
    controls[key] = clean(v).slice(0, 80);
  }
  const notes = [...document.querySelectorAll('[role=alert],[role=status],[role=dialog],[role=alertdialog],[aria-live=assertive],[aria-live=polite]')]
    .filter(e => !mine(e) && shown(e)).map(e => clean(e.innerText).slice(0, 150)).filter(Boolean);
  const options = [...document.querySelectorAll('[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=treeitem]')]
    .filter(e => !mine(e) && shown(e)).map(e => clean(e.innerText).slice(0, 60)).filter(Boolean);
  return { controls, notes: [...new Set(notes)], options: [...new Set(options)] };
}

// A CSS path from the document to this element, so a locator can point at it (the accessibility tree is read
// through a locator). Inside a shadow root, or detached: null.
function PATH(el) {
  const parts = [];
  for (let n = el; n !== n.ownerDocument.documentElement; n = n.parentElement) {
    const p = n.parentElement;
    if (!p || n.parentNode !== p) return null;
    parts.unshift(`${CSS.escape(n.localName)}:nth-child(${[...p.children].indexOf(n) + 1})`);
  }
  return [':root', ...parts].join(' > ');
}

// The field's own question on the page: the largest box around it (a few levels up) that holds no other control.
// A page that throws the field away and draws a new one puts the new one there.
function QUESTION(el) {
  const Q = 'input:not([type=hidden]),select,textarea,button,[role=button],[role=combobox],[role=textbox],' +
            '[role=spinbutton],[role=checkbox],[role=radio],[role=switch],[role=slider],[role=listbox],[contenteditable=true]';
  let q = el;
  for (let k = 0; k < 5 && q.parentElement && q.parentElement !== el.ownerDocument.body; k++) {
    const p = q.parentElement;
    if ([...p.querySelectorAll(Q)].some(x => x !== el && !el.contains(x) && !x.contains(el))) break;
    q = p;
  }
  return q === el ? null : q;
}

// In that question, the one control of the same kind (tag, role, type) as the one that went away; else null.
function REPLACED(q, sig) {
  const same = [...q.querySelectorAll(sig.tag)].filter(e => (e.getAttribute('role') || '') === sig.role &&
                                                       (e.getAttribute('type') || '').toLowerCase() === sig.type);
  return same.length === 1 ? same[0] : null;
}

// A locator for this very element (a CSS path in its frame), checked to point at it; null when it can't be built.
async function pathLocator(h) {
  const path = await capped(h.evaluate(PATH), 'reading the page');
  if (!path) return null;
  const loc = (await h.ownerFrame()).locator(path);
  return await capped(loc.evaluate((e, x) => e === x, h), 'reading the page').catch(() => false) ? loc : null;
}

async function pageState(page, self, peers) {
  const own = self ? await self.ownerFrame().catch(() => null) : null;
  const all = { controls: {}, notes: [], options: [] };
  for (const fr of page.frames()) {
    const s = await capped(fr !== own ? fr.evaluate(STATE, null) : peers ? fr.evaluate(STATE, peers) : self.evaluate(STATE),
                           'reading the page').catch(() => null);
    if (!s) continue;
    for (const [k, v] of Object.entries(s.controls)) all.controls[k in all.controls ? `${k} (frame)` : k] = v;
    all.notes.push(...s.notes); all.options.push(...s.options);
  }
  return all;
}

// The differences between two page states, as phrases; and whether an option list opened and stayed open.
function changes(a, b, ownErrors = []) {
  const q = s => JSON.stringify(s);
  const out = [];
  const added = Object.keys(b.controls).filter(k => !(k in a.controls));
  const gone = Object.keys(a.controls).filter(k => !(k in b.controls));
  const moved = Object.keys(b.controls).filter(k => k in a.controls && a.controls[k] !== b.controls[k]);
  const list = (ks, n = 10) => ks.slice(0, n).map(q).join(', ') + (ks.length > n ? `, and ${ks.length - n} more` : '');
  if (added.length) out.push(`new fields appeared: ${list(added)}`);
  if (gone.length) out.push(`fields went away: ${list(gone)}`);
  if (moved.length) out.push(`other fields changed: ${moved.slice(0, 8).map(k => `${q(k)} ${q(a.controls[k])} -> ${q(b.controls[k])}`).join(', ')}` +
                             (moved.length > 8 ? `, and ${moved.length - 8} more` : ''));
  const said = b.notes.filter(n => !a.notes.includes(n) && !ownErrors.some(e => n.includes(e)));
  if (said.length) out.push(`the page shows new messages: ${said.slice(0, 4).map(q).join(', ')}`);
  const opened = b.options.filter(o => !a.options.includes(o));
  if (opened.length) out.push(`a list of options is open: ${list(opened, 12)}`);
  return { out, opened: opened.length > 0 };
}

// A page call that doesn't return in time is an error, not a hang.
function capped(p, what, ms = EVAL_MS) {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what}: no answer from the page in ${ms / 1000}s`)), ms); })])
    .finally(() => clearTimeout(t));
}

// ---- matching an answer to the options on offer ----

const norm = s => String(s ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The option that is the answer: the same text; else the one option that fits it, by holding the answer as whole
// words or by being what the answer starts with. Several that fit, in either way, or none: no pick; the reply lists
// them for the model.
function match(want, options) {
  const w = norm(want);
  if (!w) return { pick: null, close: [] };
  const exact = options.filter(o => norm(o) === w);
  if (exact.length) return { pick: exact[0], exact: true, close: [] };
  const re = new RegExp(`(^|[^a-z0-9])${esc(w)}($|[^a-z0-9])`);
  const fits = options.filter(o => re.test(norm(o)) || (w.startsWith(norm(o)) && norm(o).length >= 3));
  if (fits.length === 1) return { pick: fits[0], exact: false, close: fits };
  return { pick: null, close: fits };
}

// An answer naming the heading an option is shown under, "Heading › option" (or "Heading > option"): { head, item }
// when the part before a separator is one of the headings given, else null.
function headed(want, heads) {
  const hs = new Set(heads.filter(Boolean).map(norm)), s = String(want), re = /\s*[›>]\s*/g;
  for (let m; (m = re.exec(s));) {
    const head = s.slice(0, m.index);
    if (hs.has(norm(head))) return { head: head.trim(), item: s.slice(m.index + m[0].length) };
  }
  return null;
}
// The reply for an option text shown more than once: under which headings, and how to name one of them.
function shownTwice(text, heads) {
  const named = heads.every(Boolean) && new Set(heads.map(norm)).size === heads.length;
  return `${JSON.stringify(text)} is shown ${heads.length} times` +
    (heads.some(Boolean) ? ` (under ${heads.map(h => JSON.stringify(h)).join(', ')})` : '') + '; picked none' +
    (named ? `; to pick one, give its heading too, as ${heads.map(h => JSON.stringify(`${h} › ${text}`)).join(' or ')}` : '');
}

// A string for one checkbox / radio: true or false when it is a yes or no word, else null (it means something else,
// another option's text perhaps, and must not tick anything).
function yesNo(v) {
  if (typeof v === 'boolean') return v;
  const n = norm(v);
  if (/^(true|yes|y|on|1|checked|check|tick|ticked|agree|i agree|accept|i accept|selected|select)$/.test(n) || /^yes\b/.test(n)) return true;
  if (/^(false|no|n|off|0|unchecked|uncheck|untick|unticked|unselected|disagree)$/.test(n) || /^no\b/.test(n)) return false;
  return null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- the procedures ----

class Field {
  constructor(tab, h, info, refind, ctl) {
    this.tab = tab; this.page = tab.page; this._h = h; this.info = info; this.did = []; this.refind = refind;
    this.ctl = ctl || {};
    this.ctl.did = this.did;             // what it tried so far, for a reply when the field runs out of time
  }
  // a field out of time stops acting: every page call checks this, so no loop keeps going behind later calls
  alive() { if (this.ctl.stopped) throw new Error('stopped: out of time'); }
  // the control's element now: the same one while it is on the page; a page that redraws its form after a change
  // replaces it, then it is found again (refind: by the original target, else by its label)
  async el() {
    if (await this._h.evaluate(e => e.isConnected).catch(() => false)) return this._h;
    let h = this.refind && await this.refind();
    if (!h && this.q && await this.q.evaluate(e => e.isConnected).catch(() => false)) {
      h = (await this.q.evaluateHandle(REPLACED, this.sig).catch(() => null))?.asElement() || null;
      if (h) this.replaced = true;
    }
    if (!h) throw new Error('the field went away (the page replaced it and it could not be found again)');
    this._h = h;
    return h;
  }
  set h(v) { this._h = v; }
  async ev(fn, arg) { this.alive(); return capped((await this.el()).evaluate(fn, arg), 'reading the page'); }
  async evh(fn, arg) { this.alive(); return (await capped((await this.el()).evaluateHandle(fn, arg), 'reading the page')).asElement(); }
  // what to act on: the target's own locator while it still points at this control (Playwright's locator actions
  // are the ones MCP uses; Patchright's ElementHandle.selectOption never returned), else the element
  async target() {
    this.alive();
    const h = await this.el();
    if (this.loc && await capped(this.loc.evaluate((e, c) => e === c, h), 'x').catch(() => false)) return this.loc;
    return h;
  }
  async settle(quiet = 250, most = 2000) {
    const t0 = Date.now(); let last = null, since = t0;
    while (Date.now() - t0 < most) {
      const sig = await this.ev(SIG).catch(() => null);
      if (sig !== last) { last = sig; since = Date.now(); }
      else if (Date.now() - since >= quiet) break;
      await sleep(80);
    }
    dbg('settled', Date.now() - t0, 'ms');
  }
  // The field as the model's snapshot shows it: Playwright's accessibility tree of the element and of its question
  // box, with the facts the tree has no slot for (notes.js). The one reading fill makes of a field.
  async read() {
    dbg('read');
    let h;
    try { h = await this.el(); } catch (e) { return { status: 'gone', error: String(e).slice(0, 120) }; }
    try {
      const loc = await pathLocator(h);
      if (!loc) return { status: 'unread', error: 'it is not reachable by the accessibility tree (inside a closed part of the page)' };
      // reading the tree replaces the page's record of the last snapshot, which resolves the model's refs: the
      // tool takes it again before it replies
      this.tab.formwrightTreeRead = true;
      const tree = async l => capped(l.ariaSnapshotJSON({ mode: 'ai', timeout: ACTION_MS }), 'reading the accessibility tree', ACTION_MS + 1000);
      const node = oneNode(await tree(loc));
      const facts = await this.ev(NOTES, node.role);
      // a chosen option whose text the list shows more than once: with its heading, which tells which one it is
      const x = await this.ev(e => {
        const t = o => o.text.replace(/\s+/g, ' ').trim();
        return { tag: e.tagName, chosen: e.tagName !== 'SELECT' ? null : [...e.selectedOptions].map(o => {
          const g = o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label.replace(/\s+/g, ' ').trim() : '';
          return g && [...e.options].filter(p => t(p) === t(o)).length > 1 ? `${g} › ${t(o)}` : t(o);
        }) };
      });
      let question = null;
      if (this.q && await this.q.evaluate(e => e.isConnected).catch(() => false)) {
        const ql = await pathLocator(this.q).catch(() => null);
        if (ql) question = await tree(ql).catch(() => null);
      }
      const r = fromTree(node, question, facts, { ...x, label: this.info.label });
      dbg('read done');
      return r;
    } catch (e) {
      if (!await h.evaluate(e => e.isConnected).catch(() => false)) return { status: 'gone', error: String(e).slice(0, 120) };
      return { status: 'unread', error: String(e).split('\n')[0].slice(0, 120) };
    }
  }
  async look() { return this.read(); }
  // the options on offer to this field: its named list's, else those shown now that weren't before it was opened
  async list(before) { return (await this.ev(ITEMS, { before }).catch(() => null)) || { texts: [], own: false, twice: {} }; }
  async items(before) { return (await this.list(before)).texts; }
  // Keys go to whatever holds the focus. They are sent only while it is in this field or an option list; focus
  // dropped to nothing is put back once; taken by another control, the field stops there.
  async guard() {
    const where = async () => this.ev((e, alt) => {
      const a = e.getRootNode().activeElement || document.activeElement;
      if (!a || a === document.body || a === document.documentElement) return 'none';
      if (e === a || e.contains(a) || a === alt || a.closest('[role=listbox],[role=menu],[role=tree],[role=grid]')) return 'ours';
      const t = (a.labels && a.labels[0] && a.labels[0].innerText) || a.getAttribute('aria-label') || a.getAttribute('placeholder') ||
                (a.getAttribute('aria-labelledby') || '').split(/\s+/).map(i => document.getElementById(i)?.innerText || '').join(' ') ||
                a.name || a.id || a.tagName.toLowerCase();
      return 'other:' + t.replace(/\s+/g, ' ').trim().slice(0, 60);
    }, this.alt || null);
    let w = await where();
    if (w === 'none') { await this.ev(FOCUS).catch(() => false); w = await where(); }
    if (w !== 'ours') throw new Error(`the focus went to ${w === 'none' ? 'nothing' : JSON.stringify(w.slice(6))} ` +
                                      'and stayed there; stopped before sending keys to it');
  }
  // a bounded attempt (trying a box as a list): past `until` it stops; `watch` stops it when the page changed
  // anywhere else before the next press
  async step() {
    if (this.until && Date.now() > this.until) throw new Error('out of the time allowed for trying it as a list');
    if (this.watch) await this.watch();
  }
  // the text boxes on the field's page now, to tell a box that appears later from these
  async boxes() {
    this.alive();
    return (await this.el()).evaluateHandle(e => [...e.ownerDocument.querySelectorAll('input,textarea,[contenteditable=true]')]);
  }
  // the box holding the focus, when it is a text box that takes typing and was not among `boxes`: { h, label }
  async newFocus(boxes) {
    const h = (await (await this.el()).evaluateHandle((e, old) => {
      const a = e.getRootNode().activeElement || document.activeElement;
      if (!a || a === e || e.contains(a) || old.includes(a)) return null;
      const text = a.matches('textarea,[contenteditable=true]') ||
        (a.matches('input') && !a.readOnly && !a.disabled && /^(|text|search)$/.test((a.getAttribute('type') || '').toLowerCase()));
      return text ? a : null;
    }, boxes).catch(() => null))?.asElement();
    if (!h) return null;
    const label = await h.evaluate(a => ((a.labels && a.labels[0] && a.labels[0].innerText) || a.getAttribute('aria-label') ||
      a.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 60)).catch(() => '');
    return { h, label };
  }
  // every element on the field's page now, to tell what a move made appear from what was there
  async all() {
    this.alive();
    return (await this.el()).evaluateHandle(e => [...e.ownerDocument.querySelectorAll('*')]);
  }
  // after a move: the one element not among `old`, shown, reading exactly `want`, that is no link or submit
  // button. { el, text }; false when new things appeared but none (or several) read it; null when nothing appeared.
  async newText(old, want) {
    const r = await (await this.el()).evaluateHandle((e, [old, want]) => {
      const n = t => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const vis = x => !!(x.offsetParent || x.getClientRects().length);
      const was = new Set(old);
      const fresh = [...e.ownerDocument.querySelectorAll('body *')].filter(x => !was.has(x) && vis(x));
      if (!fresh.length) return null;
      const hits = fresh.filter(x => n(x.innerText) === n(want) && ![...x.children].some(c => n(c.innerText) === n(want)) &&
        !x.closest('a[href],button[type=submit],input[type=submit]') &&
        !(x.closest('button') && x.closest('button').form && !x.closest('button').hasAttribute('type')));
      return hits.length === 1 ? hits[0] : false;
    }, [old, want]).catch(() => null);
    const el = r?.asElement();
    if (!el) { const v = await r?.jsonValue().catch(() => null); return v === false ? false : null; }
    return { el, text: await el.evaluate(x => x.innerText.replace(/\s+/g, ' ').trim()).catch(() => String(want)) };
  }
  async key(k) { await this.step(); await this.guard(); await this.page.keyboard.press(k); }
  async type(text) { for (const ch of text) { await this.guard(); await this.page.keyboard.type(ch); await sleep(20); } }
  // Escape closes whatever holds the focus: a dialog, a whole form. Pressed only while this field's own list is
  // showing (it says it is expanded, its named list has options, or options appeared since `before`) and the focus
  // is in this field or in an option list, so it can only close this field's list. Never inside a modal dialog the
  // page draws: a list that lets Escape go on closes the dialog and what it holds; the list is left to close when
  // the field is left. true when pressed.
  async escape(before) {
    const box = await this.ev(e => {
      const a = e.getRootNode().activeElement || document.activeElement;
      const b = e.matches('input,[role=combobox],button') ? e : (e.querySelector('input,[role=combobox]') || e);
      const focus = !!a && a !== document.body && a !== document.documentElement &&
        (e === a || e.contains(a) || !!a.closest('[role=listbox],[role=menu],[role=tree],[role=grid]'));
      return { focus, expanded: b.getAttribute('aria-expanded') === 'true', modal: !!a?.closest?.('[aria-modal=true],dialog[open]') };
    }).catch(() => ({}));
    if (!box.focus) return false;
    const l = box.expanded ? null : await this.list(before);
    if (l && !(l.texts.length && (l.own || before))) return false;
    if (box.modal) {
      if (!this.keptOpen) this.did.push('did not press Escape to close the list: the focus is in a dialog, which Escape would close');
      this.keptOpen = true;
      return false;
    }
    await this.key('Escape');
    return true;
  }
  async clickEl(el) {
    this.alive();
    await this.step();
    if (await capped(el.evaluate(DISABLED), 'reading the page').catch(() => false))
      throw new Error(`the page marks ${JSON.stringify(await el.evaluate(e => (e.innerText || e.getAttribute('aria-label') || e.tagName).replace(/\s+/g, ' ').trim().slice(0, 60)).catch(() => 'it'))} disabled; not clicked`);
    // only a person's click: on screen, on top, enabled; never a click fired from a page script
    try { await el.click({ timeout: ACTION_MS }); return 'click'; }
    catch (e) { dbg('click failed:', String(e.message || e).replace(/\s+/g, ' ').slice(0, 1500)); throw new Error(`can't be clicked on screen (${shortWhy(e)}); not clicked`); }
  }
  // The field or its list says it is still loading (aria-busy): what it shows may be the last search's results.
  async busy() {
    return !!await this.ev(e => {
      const b = e.matches('input,[role=combobox],button') ? e : (e.querySelector('input,[role=combobox]') || e);
      const ids = ['aria-controls', 'aria-owns'].flatMap(a => (b.getAttribute(a) || '').split(/\s+/)).filter(Boolean);
      return [e, b, ...ids.map(i => document.getElementById(i))].some(x => x?.getAttribute('aria-busy') === 'true');
    }).catch(() => false);
  }
  // waiting on a busy field: up to BUSY_MS past a step's own wait, never into the field's last few seconds
  mayWait(t0, ms) {
    const fieldEnd = this.ctl.start ? this.ctl.start + FIELD_MS - 4000 : Infinity;
    return Date.now() < Math.min(t0 + ms + BUSY_MS, fieldEnd) && !(this.until && Date.now() > this.until);
  }
  async poll(before, want, ms = 4000) {
    const t0 = Date.now(); let last = null, same = 0, items = [];
    while (!(this.until && Date.now() > this.until)) {
      if (Date.now() - t0 >= ms && !(this.mayWait(t0, ms) && await this.busy())) break;
      await sleep(250);
      items = await this.items(before);
      if (items.length && match(want, items).pick) break;
      same = items.length && JSON.stringify(items) === last ? same + 1 : 0;
      if (same >= 2 && !(this.mayWait(t0, ms) && await this.busy())) break;
      last = JSON.stringify(items);
    }
    return items;
  }
  async open(before) {
    // a control that won't take the focus gets no keys, only the click
    let items = [];
    if (await this.ev(FOCUS).catch(() => false)) {
      await this.key('ArrowDown');
      items = await this.poll(before, null, 1500);
    }
    if (!items.length) {
      await this.clickEl(await this.target());
      items = await this.poll(before, null, 2000);
    }
    if (this.rebase) await this.rebase();
    return items;
  }
  async clear() {
    if (await this.ev(FOCUS).catch(() => false) !== 'clear') return;
    await this.key('ControlOrMeta+a');
    await this.key('Backspace');
  }
  // a list still open or still fading out (another field's, or this one's from a moment ago): close it and wait
  // until it is gone, so its options aren't taken for this field's
  async quiet() {
    for (let i = 0; i < 8; i++) {
      if (!(await this.items()).length) return;
      if (i === 0) await this.escape();
      await sleep(150);
    }
  }
}

// Playwright's JSON form of the snapshot: the element's own node (a role-less element: its children, as one node).
function oneNode(json) {
  const list = Array.isArray(json) ? json : [json];
  if (list.length === 1 && list[0] && typeof list[0] === 'object') return list[0];
  return { role: 'generic', children: list };
}
// the text a node shows: its own text and its children's, minus the subtrees skip() rejects
function textIn(n, skip = () => false) {
  const out = [];
  const walk = k => {
    if (typeof k === 'string') { out.push(k); return; }
    if (!k || typeof k !== 'object' || skip(k)) return;
    if (k.text) out.push(k.text);
    (k.children || []).forEach(walk);
  };
  if (n) { if (n.text) out.push(n.text); (n.children || []).forEach(walk); }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}
function nodesIn(n, pred, out = []) {
  for (const k of (n && n.children) || []) if (k && typeof k === 'object') { if (pred(k)) out.push(k); nodesIn(k, pred, out); }
  return out;
}
const CHECK_ROLES = ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'];
const RANGE_ROLES = ['slider', 'scrollbar', 'progressbar', 'meter'];
// lists of choices and controls: not what a question shows as its answer
const NOT_ANSWER = ['button', 'listbox', 'option', 'menu', 'menuitem', 'grid', 'tree', 'alert', 'status', 'dialog', 'alertdialog',
                    'textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio', 'switch', 'slider'];
const minus = (t, ...parts) => parts.filter(Boolean).reduce((s, p) => s.split(p).join(' '), t || '').replace(/\s+/g, ' ').trim();

// A field's reading, from its tree node, its question box's tree and its notes. Fields: value (what a box holds),
// query (what a search box's own box holds), display (the choice a widget shows as text), selected (a list's
// chosen options), checked, open, busy, invalid, errors.
function fromTree(n, question, facts, x) {
  const role = n.role;
  const native = ['INPUT', 'TEXTAREA', 'SELECT'].includes(x.tag);
  const rb = { status: 'read', value: null, query: null, selected: null, display: '', checked: null, open: n.expanded === true,
               invalid: !!n.invalid, busy: !!facts.busy, box: native, errors: [] };
  const q = question ? oneNode(question) : null;
  // the field's own messages: its error message, the browser's own check, its description while it is invalid,
  // and alerts in the field itself (a group holds its own) or in its question
  if (facts.error) rb.errors.push(facts.error);
  if (facts.browser_says) rb.errors.push(facts.browser_says);
  if (rb.invalid && facts.description) rb.errors.push(facts.description);
  for (const box of [n, q].filter(Boolean))
    for (const a of nodesIn(box, k => k.role === 'alert')) { const t = textIn(a) || a.name; if (t) rb.errors.push(t); }
  rb.errors = [...new Set(rb.errors.map(e => e.slice(0, 200)))].slice(0, 3);
  // everything the question shows, the box's own text included: where a choice shows when the box itself empties
  rb.qtext = q ? textIn(q) : '';
  const chosen = node => nodesIn(node, k => k.role === 'option' && k.selected).map(k => k.name || textIn(k));
  if (CHECK_ROLES.includes(role) || role === 'option' || role === 'treeitem') {
    rb.checked = role === 'option' || role === 'treeitem' ? n.selected === true || n.checked === true : n.checked === true;
  } else if (role === 'button' && (n.pressed || facts.pressed === false)) {
    rb.checked = n.pressed === true;
  } else if ((RANGE_ROLES.includes(role) || role === 'spinbutton') && !native) {
    const t = facts.valuetext, v = facts.valuenow;
    rb.value = t && /\d/.test(t) ? t : (v ?? '');
    rb.min = facts.min; rb.max = facts.max;
  } else if (facts.files) {
    rb.value = facts.files.join(', ');
  } else if (role === 'listbox') {
    const sel = chosen(n);
    rb.value = facts.multiselectable ? sel : (sel[0] || '');
    rb.selected = sel.map(t => ({ text: t, how: 'aria' }));
  } else if (x.tag === 'SELECT') {
    const sel = chosen(n).map((t, i) => x.chosen?.[i] && norm(x.chosen[i]).endsWith(norm(t)) ? x.chosen[i] : t);
    rb.value = facts.multiselectable ? sel : (sel[0] || '');
    rb.selected = sel.map(t => ({ text: t, how: 'native' }));
  } else if (native && (role === 'combobox' || facts.autocomplete)) {
    // a search-type box: its own box holds what was typed (or what the widget wrote there); the choice a widget
    // shows beside it is the question's other text, and a list of chips in the question is what is chosen
    rb.query = n.text ?? textIn(n);
    if (q) {
      if (!rb.open) {
        const chips = nodesIn(q, k => k.role === 'listbox').flatMap(chosen);
        if (chips.length) rb.selected = chips.map(t => ({ text: t, how: 'aria' }));
      }
      // the field's own hint and error message (aria-describedby, aria-errormessage) describe it; they are not its answer
      rb.display = minus(textIn(q, k => NOT_ANSWER.includes(k.role) || k.name === n.name), x.label, n.name, facts.description, facts.error);
    }
  } else if (role === 'combobox' || role === 'button' || facts.haspopup) {
    // a button-like dropdown shows its choice as its own text (its name, when the text is the name)
    rb.display = minus(textIn(n) || n.name || '', x.label);
  } else if (native) {
    rb.value = n.text ?? textIn(n);
  } else if (role === 'textbox') {
    rb.value = [facts.text, textIn(n)].filter(Boolean).join(' ');
  } else {
    rb.value = textIn(n) || '';
  }
  return rb;
}

// What the control shows, in one short phrase, from a reading.
function shows(rb) {
  if (!rb || rb.status === 'gone') return 'the field is no longer on the page';
  if (rb.checked !== null && rb.checked !== undefined) return rb.checked ? 'ticked' : 'not ticked';
  if (rb.status === 'unread') return `could not be read (${rb.error})`;
  const sel = (rb.selected || []).map(s => s.text).filter(Boolean);
  if (sel.length) return `shows ${sel.map(s => JSON.stringify(s)).join(', ')}`;
  const v = Array.isArray(rb.value) ? rb.value.join(', ') : rb.value;
  if (v) return `holds ${JSON.stringify(String(v).slice(0, 120))}`;
  if (rb.display) return `shows ${JSON.stringify(rb.display.slice(0, 120))}` + (rb.query ? ` (typed text ${JSON.stringify(rb.query)})` : '');
  if (rb.query) return `its box reads ${JSON.stringify(rb.query)}`;
  return 'is empty';
}

// Does what it shows carry the answer? 'yes' | 'no' | 'unknown'.
function agrees(rb, want, op = {}) {
  if (!rb || rb.status === 'gone') return 'unknown';
  if (rb.status === 'unread') return 'unknown';

  if (typeof want === 'boolean') return rb.checked === null || rb.checked === undefined ? 'unknown' : (rb.checked === want ? 'yes' : 'no');
  const w = norm(want);
  const texts = [...(rb.selected || []).map(s => s.text), ...(Array.isArray(rb.value) ? rb.value : [rb.value]), rb.display]
    .filter(Boolean).map(norm);
  if (!w) return texts.length || norm(rb.query) ? 'no' : 'yes';
  // holding the answer as whole words ("India (+91)" for "+91"), never as part of a word ("Female" for "Male")
  const re = new RegExp(`(^|[^a-z0-9])${esc(w)}($|[^a-z0-9])`);
  if (texts.some(t => t === w || re.test(t))) return 'yes';
  // a search box holding exactly what we typed proves nothing; holding the whole option after we typed only part
  // of it, or nothing, means the widget wrote it there; not knowing what was typed proves nothing either
  if (rb.query != null && norm(rb.query) === w) return op.typed != null && norm(op.typed) !== w ? 'yes' : 'unknown';
  if (rb.open) return 'unknown';
  return texts.length || rb.query ? 'no' : 'no';
}

// The browser's own date/time boxes take one standard form (HTML input types); common written forms are turned into it.
const NATIVE = { date: 'yyyy-mm-dd', month: 'yyyy-mm', week: 'yyyy-Www', time: 'HH:MM (24-hour)', 'datetime-local': 'yyyy-mm-ddTHH:MM' };
function nativeValue(type, v) {
  v = String(v).trim();
  const p2 = n => String(n).padStart(2, '0');
  let m;
  if (type === 'date' && (m = v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/))) return `${m[3]}-${p2(m[2])}-${p2(m[1])}`;
  if (type === 'month' && (m = v.match(/^(\d{1,2})[\/.-](\d{4})$/))) return `${m[2]}-${p2(m[1])}`;
  if (type === 'time' && (m = v.match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i)))
    return `${p2((+m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0))}:${m[2] || '00'}`;
  return v;
}

async function fillText(f, value) {
  if (NATIVE[f.info.type]) {
    const v = nativeValue(f.info.type, value);
    if (v !== value) f.did.push(`a ${f.info.type} box: wrote ${JSON.stringify(value)} as ${JSON.stringify(v)}`);
    try { await (await f.target()).fill(v, { timeout: TYPE_MS }); }
    catch (e) { throw new Error(`a ${f.info.type} box takes ${NATIVE[f.info.type]}; ${String(e.message).split('\n')[0].slice(0, 120)}`); }
    await f.settle();
    const check = rb => rb.value === v ? 'yes' : 'no';
    const rb = await f.read();
    return { verdict: check(rb), rb, check };
  }
  const secret = f.tab.context.lookupSecret(value);
  await f.quiet();
  const before = await f.items();
  try { await (await f.target()).fill(secret.value, { timeout: TYPE_MS }); }
  catch (e) {
    // the page swapped the box mid-typing: find the field again and put the answer in whole, proven by read-back
    if (e.code !== 'TARGET_REPLACED') throw e;
    f.alive();
    try { await human.nativeFill(await f.target(), secret.value, { timeout: FIELD_MS }); }
    catch (nativeError) {
      if (!/not attached/i.test(nativeError.message || '')) throw nativeError;
      f.alive();
      if (textAgrees(await f.read(), secret.value) !== 'yes') throw nativeError;
      f.did.push('the box was replaced again after the answer went in; the new one holds it');
    }
    f.did.push('the page replaced the box while typing; found the field again and put the answer in whole');
  }
  if (f.ctl.inputNotes?.length) f.did.push(...f.ctl.inputNotes.splice(0));
  f.did.push(secret.isSecret ? `typed the secret ${value}` : `typed ${JSON.stringify(value.length > 60 ? value.slice(0, 57) + '...' : value)}`);
  await f.settle(300, 1500);
  // suggestions the browser draws itself (a datalist): no snapshot or option list shows them, so text that isn't
  // one of them is reported with them
  const sugg = secret.isSecret ? null : await f.ev(e => e.list ? [...e.list.options].map(o => (o.value || o.text || '').trim()).filter(Boolean) : null).catch(() => null);
  if (sugg?.length && !sugg.some(x => norm(x) === norm(value)))
    f.did.push(`${JSON.stringify(value)} is not one of the box's ${sugg.length} suggestions (${sugg.slice(0, 15).map(x => JSON.stringify(x)).join(', ')}${sugg.length > 15 ? ', ...' : ''})`);
  const pops = await f.items(before);
  // a list opened by typing is reported; whether the typed text counted shows when the box is left (it keeps it or not)
  let doubt = null, unpicked = false, picked = false, searchPick = null, offered = false;
  if (pops.length) {
    const m = match(value, pops);
    offered = m.close.length > 0 || !!m.pick;
    const twice = (await f.list(before)).twice || {};
    if (m.pick && m.exact && twice[m.pick]) {
      f.did.push(`typing opened a list where ${shownTwice(m.pick, twice[m.pick])}`);
      await f.escape(before);
      doubt = 'offered';
      await f.settle();
    } else if (m.pick && m.exact) {
      const el = await f.evh(ITEMS, { mark: m.pick, before });
      if (el) { await f.clickEl(el); f.did.push(`picked the suggestion ${JSON.stringify(m.pick)}`); picked = true; await f.settle(); }
    } else {
      // the page offered choices holding the answer and none was taken: a box that keeps the typed text may still
      // want a pick. A list unrelated to the text (a calendar's days) is only reported.
      await f.escape(before);
      const like = m.close.length > 0;
      f.did.push(`typing opened a list of ${pops.length} options, none of them the answer (${pops.slice(0, 8).map(o => JSON.stringify(o)).join(', ')}${pops.length > 8 ? ', ...' : ''}); ` +
                 'closed it' + (like ? '; the page may want one of them picked rather than the typed text' : ''));
      if (like) doubt = 'offered';
      unpicked = true;
      await f.settle();
    }
  }
  // a search box runs its search on Enter, as a person would press it; an exact result is taken, others are named.
  // Only outside a form: there Enter can send the whole form.
  // A list that typing already filled with related options is not waiting for a search.
  if (f.info.search && !picked && !offered && !secret.isSecret && !(await f.ev(e => !!e.form).catch(() => true))) {
    await (await f.target()).press('Enter', { timeout: ACTION_MS });
    // a search often asks the server: wait for results to replace what the list showed before Enter
    const shown = String(await f.items(before));
    let found = [];
    for (const t0 = Date.now(); Date.now() < t0 + 4000 || (f.mayWait(t0, 4000) && await f.busy());) {
      await f.settle(300, 1500);
      found = await f.items(before);
      if (found.length && String(found) !== shown && !(f.mayWait(t0, 4000) && await f.busy())) break;
    }
    const m = match(value, found);
    const el = m.pick && m.exact ? await f.evh(ITEMS, { mark: m.pick, before }) : null;
    if (el) {
      // proof: the question shows the picked text as a whole item once more than before the click (a box's own
      // text and options still on offer are not part of it; a chip whose name only starts with it is another item)
      const had = await shownIn(f.q, m.pick);
      await f.clickEl(el);
      await f.settle();
      if (had != null && await shownIn(f.q, m.pick) > had) {
        f.did.push(`pressed Enter to search; picked the result ${JSON.stringify(m.pick)}, now shown in the question`);
        picked = true; unpicked = false; doubt = null; searchPick = { pick: m.pick, had };
        await f.escape(before);    // a box taking several picks keeps its list open; done with it, close it
        await f.settle();
      } else f.did.push(`pressed Enter to search; clicked the result ${JSON.stringify(m.pick)}, but the question does not show it taken`);
    }
    else if (found.length) {
      f.did.push(`pressed Enter to search; ${found.length} results, none exactly the answer (${found.slice(0, 15).map(o => JSON.stringify(o)).join(', ')}${found.length > 15 ? ', ...' : ''}); to take one, give its text exactly`);
      await f.escape(before);
      await f.settle();
    } else f.did.push('pressed Enter to search; no results showed');
  }
  if (f.info.search && !picked) { f.did.push('the box calls itself a search box, so what it holds may only be a search'); doubt = doubt || 'search'; unpicked = true; }
  // a search pick is proven again at every reading: the question must still show it as one more item than before
  const look = async () => {
    const rb = await f.read();
    if (searchPick) rb.pickShown = await shownIn(f.q, searchPick.pick);
    return rb;
  };
  const check = rb => {
    if (secret.isSecret) return rb.value ? (doubt ? 'unknown' : 'yes') : 'no';
    if (searchPick) return rb.pickShown != null && rb.pickShown > searchPick.had ? 'yes' : 'unknown';
    const v = textAgrees(rb, value);
    return v === 'yes' && doubt ? 'unknown' : v;
  };
  const rb = await look();
  // unpicked: typing showed a list (or the box is a search) and no option was taken; the text alone may not count
  return { verdict: check(rb), rb, check, secret: secret.isSecret, unpicked,
           ...(searchPick ? { reread: async () => {
             const r = await look(), v = check(r);
             if (v !== 'yes' && !searchPick.gone) { searchPick.gone = true; f.did.push(`the question no longer shows ${JSON.stringify(searchPick.pick)} as picked`); }
             return { rb: r, verdict: v };
           } } : {}) };
}

// How many times the question shows `text` as a whole item (word-bounded, so "Java" is not counted in "JavaScript"),
// leaving out options still on offer in it; null when there is no question to read. Each shown piece of text counts
// apart, so two items drawn side by side don't run together.
async function shownIn(q, text) {
  if (!q) return null;
  return q.evaluate((q, text) => {
    const n = t => (t || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
    const w = n(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!w) return 0;
    const vis = e => e.checkVisibility ? e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : !!(e.offsetParent || e.getClientRects().length);
    const parts = [];
    for (const walk = document.createTreeWalker(q, NodeFilter.SHOW_TEXT); walk.nextNode();) {
      const p = walk.currentNode.parentElement;
      if (p && vis(p) && !p.closest('[role=option]:not([aria-selected=true])')) parts.push(walk.currentNode.nodeValue);
    }
    return (n(parts.join(' ')).match(new RegExp(`(?<![a-z0-9])${w}(?![a-z0-9])`, 'g')) || []).length;
  }, text).catch(() => null);
}

// One part of a segmented date: such widgets keep their own cursor, move it only on a
// real press and reset it when the focus enters the group, so focusing the box types into the wrong part; and a value
// written without keys (fill) is not taken. So: press where the part is drawn (on whatever layer shows it), empty it
// with Backspace (stopping once empty: one more moves to the previous part), type the digits as keys, then leave it
// so the widget settles, and read it back.
async function fillDatePart(f, value) {
  const want = value.replace(/\D/g, '');
  if (!want) throw new Error(`a ${f.info.label || 'date'} part takes digits; ${JSON.stringify(value)} has none`);
  const page = f.page, el = await f.el();
  const held = async () => String(await el.evaluate(e => e.value || e.getAttribute('aria-valuenow') || '').catch(() => '')).replace(/\D/g, '');
  await el.scrollIntoViewIfNeeded({ timeout: ACTION_MS }).catch(() => {});
  const box = await el.boundingBox();
  if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  else await el.focus();
  for (let i = 0; i < 5 && await held(); i++) await page.keyboard.press('Backspace');
  await page.keyboard.type(want, { delay: 40 });
  f.did.push(`a date part: pressed it where it is drawn, emptied it, typed ${want} as keys`);
  await page.evaluate(() => document.activeElement?.blur()).catch(() => {});
  await f.settle();
  const check = rb => { const d = String(rb.value ?? '').replace(/\D/g, ''); return d && +d === +want ? 'yes' : 'no'; };
  const rb = await f.read();
  return { verdict: check(rb), rb, check };
}

// A text box agrees when it holds the answer; a number the page reformatted (spaces, dashes, a country code put
// in front) still agrees when its digits are the answer's.
function textAgrees(rb, value) {
  if (norm(rb.value) === norm(value)) return 'yes';
  const d = s => String(s ?? '').replace(/\D/g, '');
  const w = d(value), h = d(rb.value);
  if (w.length >= 6 && /^[\d\s()+.\-]+$/.test(String(value).trim()) && h.endsWith(w) && h.length - w.length <= 3) return 'yes';
  return agrees(rb, value);
}

async function fillCheck(f, value) {
  const radio = f.info.type === 'radio' || f.info.role === 'radio' || f.info.role === 'menuitemradio';
  const ownText = t => typeof value === 'string' && t && norm(value) === norm(t.replace(/\*/g, ''));
  // its own text: the same, or holding the answer as whole words ("I consent" for "I consent to the terms")
  let own = ownText(f.info.label) || (!radio && typeof value === 'string' && !!f.info.label && !!match(value, [f.info.label]).pick);
  if (!own && radio && typeof value === 'string') {
    // a radio given an option's text: that option of the same question (it may be this one, or another)
    const opts = (await f.ev(RADIO_OPTIONS, null)).filter(Boolean);
    const m = match(value, opts);
    if (m.pick) {
      const el = await f.evh(RADIO_OPTIONS, m.pick);
      if (el && !await el.evaluate((e, me) => e === me, await f.el())) {
        f.did.push(`${JSON.stringify(value)} is another option of this radio's question: chose ${JSON.stringify(m.pick)}`);
        f.h = el; f.loc = null; f.refind = null; f.info = { ...f.info, label: m.pick };
      }
      own = !!el;
    }
  }
  const yn = yesNo(value);
  if (!own && yn === null) {
    const opts = radio ? (await f.ev(RADIO_OPTIONS, null)).filter(Boolean) : [];
    f.did.push(`${JSON.stringify(value)} is not yes/no nor this ${radio ? 'option' : 'box'}'s text` +
               (opts.length > 1 ? ` or another option's of its question (${opts.map(o => JSON.stringify(o)).join(', ')})` : '') + '; touched nothing');
    const rb = await f.read();
    return { verdict: 'no', rb, check: () => 'no' };
  }
  const want = own || yn;
  let rb = await f.read();
  if (await f.ev(DISABLED)) {          // the option chosen for it may be another one, which the page has turned off
    f.did.push(`the page marks ${JSON.stringify(f.info.label)} disabled; touched nothing`);
    return { verdict: 'no', rb, check: () => 'no' };
  }
  if (radio && !want) {
    // a radio is unticked only by choosing another option of its group: leaving it alone proves nothing
    f.did.push(`${JSON.stringify(value)} for one radio option ${JSON.stringify(f.info.label)}: a radio can't be unticked; ` +
               `give the group with the option's text, or this option with true`);
    return { verdict: rb.checked ? 'no' : 'unknown', rb, check: r => (r.checked ? 'no' : 'unknown') };
  }
  if (rb.checked === want) { f.did.push(`already ${want ? 'ticked' : 'not ticked'}`); return { verdict: 'yes', rb, check: r => agrees(r, want) }; }
  if (f.info.toggle) {
    // a toggle button flips on each press: one click, then its own pressed state says where it is
    await f.clickEl(await f.target());
    f.did.push(`pressed it to turn it ${want ? 'on' : 'off'}`);
  } else try { await (await f.target()).setChecked(want, { timeout: ACTION_MS }); f.did.push(want ? 'ticked it' : 'unticked it'); }
  catch (e) {
    // the real box hidden behind a styled stand-in: a person clicks what is drawn, its label
    if (!await clickLabel(f, await f.el())) {
      f.did.push(`the box can't be clicked on screen and has no visible label (${shortWhy(e)}); touched nothing`);
      return { verdict: 'no', rb, check: () => 'no' };
    }
    f.did.push(`${want ? 'ticked' : 'unticked'} it by clicking its label (the box itself can't be clicked on screen)`);
  }
  await f.settle();
  rb = await f.read();
  return { verdict: agrees(rb, want), rb, check: r => agrees(r, want) };
}

// The first line of a Playwright failure: why the action didn't happen (covered, hidden, disabled, timed out).
function shortWhy(e) {
  return String(e?.message || e).split('\n').find(l => l.trim() && !/^\s*(Call log|=+)/.test(l))?.trim().slice(0, 160) || 'failed';
}

// Click a box's visible label, a person's way of ticking a box drawn over by its own styling. False when none shows.
async function clickLabel(f, el) {
  const lab = (await el.evaluateHandle(e => [...(e.labels || [])].find(l => {
    const r = l.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(l).visibility !== 'hidden';
  }) || null).catch(() => null))?.asElement();
  if (!lab) return false;
  // A label may hold links or buttons (a notice, terms): a click on them opens those, not the box. The click goes to
  // a point of the label's own text that nothing else covers; a label with no such point is not clicked.
  await lab.scrollIntoViewIfNeeded({ timeout: ACTION_MS }).catch(() => {});
  const at = await lab.evaluate(l => {
    const OTHER = 'a,button,[role=link],[role=button],select,textarea,input:not([type=checkbox]):not([type=radio])';
    const R = l.getBoundingClientRect();
    const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const o = n.parentElement.closest(OTHER);
      if (!n.textContent.trim() || (o && l.contains(o))) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      for (const b of r.getClientRects()) {
        if (b.width < 2 || b.height < 2) continue;
        const x = b.left + Math.min(b.width / 2, 8), y = b.top + b.height / 2;
        const hit = document.elementFromPoint(x, y), ho = hit && hit.closest(OTHER);
        if (hit && l.contains(hit) && !(ho && l.contains(ho))) return { x: x - R.left, y: y - R.top };
      }
    }
    return null;
  }).catch(() => null);
  if (!at) { f.did.push('its label holds only links or buttons where it can be clicked; not clicked'); return false; }
  try { await lab.click({ timeout: ACTION_MS, position: at }); } catch { return false; }
  await f.settle();
  return true;
}

async function fillGroup(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  const shape = await f.ev(GROUP_QUESTIONS);
  if (shape.several) {
    // a section, not one question: an answer can't say which of its questions it is for
    f.did.push(`it holds several questions (${shape.list.slice(0, 6).map(q => JSON.stringify(q.slice(0, 60))).join(', ')}); ` +
               'touched nothing: give each question\'s own group, or each box on its own');
    const reread = async () => ({ verdict: 'no', rb: { selected: (await f.ev(GROUP_ITEMS, null)).filter(i => i.checked).map(i => ({ text: i.text })), checked: null } });
    return { ...await reread(), reread };
  }
  const items = await f.ev(GROUP_ITEMS, null);
  if (!items.length) {
    // a group whose parts the page does not mark as choices: what a click on one does is unknown, so none is clicked
    const shown = await f.ev(e => e.innerText.split('\n').map(t => t.trim()).filter(Boolean).slice(0, 12)).catch(() => []);
    f.did.push(`the page marks none of its parts as a choice (it shows ${shown.map(t => JSON.stringify(t.slice(0, 40))).join(', ') || 'nothing'}); ` +
               'touched nothing: a click on one could do anything');
    const reread = async () => ({ verdict: 'no', rb: { selected: [], checked: null } });
    return { ...await reread(), reread };
  }
  const texts = items.map(i => i.text);
  const misses = [];
  for (const w of wants) {
    const m = match(w, texts);
    if (!m.pick) { misses.push(w); continue; }
    const el = await f.evh(GROUP_ITEMS, m.pick);
    const it = items.find(i => i.text === m.pick);
    if (it.checked) { f.did.push(`${JSON.stringify(m.pick)} already chosen`); continue; }
    if (it.off) { misses.push(w); f.did.push(`the page marks ${JSON.stringify(m.pick)} disabled; not chosen`); continue; }
    try { await el.check({ timeout: ACTION_MS }); }
    catch (e) { if (!await clickLabel(f, el)) { misses.push(w); f.did.push(`${JSON.stringify(m.pick)} can't be clicked on screen (${shortWhy(e)}); not chosen`); continue; } }
    f.did.push(`chose ${JSON.stringify(m.pick)}`);
    await f.settle();
  }
  if (f.info.many) {          // a checkbox group: the answer is the whole set; untick what isn't in it
    const now = await f.ev(GROUP_ITEMS, null);
    for (const it of now.filter(i => i.checked && !wants.some(w => match(w, [i.text]).pick))) {
      if (it.off) { f.did.push(`${JSON.stringify(it.text)} is ticked and disabled; left it`); continue; }
      const el = await f.evh(GROUP_ITEMS, it.text);
      try { await el.uncheck({ timeout: ACTION_MS }); }
      catch (e) { if (!await clickLabel(f, el)) { f.did.push(`${JSON.stringify(it.text)} can't be clicked on screen (${shortWhy(e)}); left it`); continue; } }
      f.did.push(`unticked ${JSON.stringify(it.text)}`);
    }
  }
  if (misses.length) f.did.push(`no choice for ${misses.map(m => JSON.stringify(m)).join(', ')} among ${texts.map(t => JSON.stringify(t)).join(', ')}`);
  const reread = async () => {
    const on = (await f.ev(GROUP_ITEMS, null)).filter(i => i.checked).map(i => i.text);
    const ok = wants.every(w => on.some(t => match(w, [t]).pick)) && (!f.info.many || on.length === wants.length);
    return { verdict: ok ? 'yes' : 'no', rb: { selected: on.map(t => ({ text: t })), checked: null } };
  };
  return { ...await reread(), reread };
}

async function fillSelect(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  const picks = [], misses = [];
  const opts0 = f.info.options, heads0 = f.info.heads;
  for (const w of wants) {
    const m = match(w, opts0.filter(Boolean));
    // named with its heading: the option under that heading (picked by its place, its text being shown elsewhere too)
    const h = !(m.pick && m.exact) && headed(w, heads0);
    if (h) {
      const ks = opts0.map((o, k) => k).filter(k => norm(heads0[k]) === norm(h.head));
      const mh = match(h.item, ks.map(k => opts0[k]).filter(Boolean));
      const at = ks.filter(k => mh.pick && opts0[k] === mh.pick);
      if (at.length === 1) picks.push({ opt: { index: at[0] }, text: `${heads0[at[0]]} › ${mh.pick}` });
      else if (at.length > 1) misses.push({ w, pick: mh.pick, twice: at.map(k => heads0[k]) });
      else misses.push({ w, close: mh.close.map(c => `${heads0[ks[0]]} › ${c}`) });
      continue;
    }
    const heads = opts0.map((o, k) => o === m.pick ? heads0[k] : null).filter(x => x !== null);
    if (m.pick && heads.length > 1) misses.push({ w, pick: m.pick, twice: heads });
    else if (m.pick) picks.push({ opt: { label: m.pick }, text: m.pick }); else misses.push({ w, close: m.close });
  }
  if (misses.length) {
    const opts = f.info.options.filter(Boolean);
    f.did.push(misses.map(({ w, pick, close, twice }) => twice ? shownTwice(pick, twice)
      : close.length ? `${JSON.stringify(w)} could be any of ${close.map(c => JSON.stringify(c)).join(', ')}`
      : `no option for ${JSON.stringify(w)}`).join('; ') + ` (options: ${opts.slice(0, 25).map(o => JSON.stringify(o)).join(', ')}${opts.length > 25 ? ', ...' : ''})`);
  }
  if (picks.length) {
    dbg('selectOption', JSON.stringify(picks));
    // the browser's own option picking, as from the list a person opens; never events fired from a page script
    const t = f.loc || await f.el();
    await t.selectOption(picks.map(p => p.opt), { timeout: ACTION_MS });
    dbg('selected');
    f.did.push(`selected ${picks.map(p => JSON.stringify(p.text)).join(', ')}`);
    await f.settle();
  }
  const check = rb => {
    if (misses.length || !picks.length) return 'no';
    const per = picks.map(p => agrees(rb, p.text));
    return per.every(v => v === 'yes') ? 'yes' : per.some(v => v === 'no') ? 'no' : 'unknown';
  };
  const rb = await f.read();
  return { verdict: check(rb), rb, check };
}

// A list of options shown on the page (ARIA listbox): click each wanted option that isn't selected, and in a
// multi-select list each selected one that isn't wanted.
async function fillListbox(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  // each option by its name: its text, or "Heading › text" when the text is shown more than once under headings
  const OPTS = (e, mark) => {
    const clean = s => (s || '').replace(/\s+/g, ' ').trim();
    const headOf = o => {
      const g = o.closest('[role=group]');
      if (!g || !e.contains(g)) return '';
      return clean(g.getAttribute('aria-label') ||
        (g.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(i => document.getElementById(i)?.innerText || '').join(' '));
    };
    const all = [...e.querySelectorAll('[role=option]')].map(o => ({ o, text: clean(o.innerText || o.textContent), head: headOf(o),
                                                                   on: o.getAttribute('aria-selected') === 'true' }));
    for (const x of all) x.name = x.head && all.filter(y => y.text === x.text).length > 1 ? `${x.head} › ${x.text}` : x.text;
    if (mark != null) return all.find(x => x.name === mark)?.o || null;
    return all.map(({ name, text, head, on }) => ({ name, text, head, on }));
  };
  const items = await f.ev(OPTS, null);
  const texts = items.map(i => i.name), misses = [], twice = [];
  const click = async t => { const el = await f.evh(OPTS, t); if (el) { await f.clickEl(el); await f.settle(); } };
  for (const w of wants) {
    const m = match(w, texts);
    // a text shown more than once: none picked blind (several options carry the same name, or only their text fits)
    const same = items.filter(i => m.pick ? i.name === m.pick : norm(i.text) === norm(w));
    if (same.length > 1) { twice.push(w); f.did.push(shownTwice(same[0].text, same.map(i => i.head))); continue; }
    if (!m.pick) { misses.push(w); continue; }
    if (items.find(i => i.name === m.pick).on) { f.did.push(`${JSON.stringify(m.pick)} already chosen`); continue; }
    await click(m.pick); f.did.push(`chose ${JSON.stringify(m.pick)}`);
  }
  if (f.info.many)
    for (const it of (await f.ev(OPTS, null)).filter(i => i.on && !wants.some(w => match(w, [i.name]).pick))) {
      await click(it.name); f.did.push(`unchose ${JSON.stringify(it.name)}`);
    }
  if (misses.length) f.did.push(`no option for ${misses.map(m => JSON.stringify(m)).join(', ')} (options: ${texts.slice(0, 20).map(t => JSON.stringify(t)).join(', ')})`);
  const reread = async () => {
    const on = (await f.ev(OPTS, null)).filter(i => i.on).map(i => i.name);
    const ok = !misses.length && !twice.length && wants.every(w => on.some(t => match(w, [t]).pick)) && (!f.info.many || on.length === wants.length);
    return { verdict: ok ? 'yes' : 'no', rb: { selected: on.map(t => ({ text: t })), checked: null } };
  };
  return { ...await reread(), reread };
}

async function fillFile(f, value) {
  const paths = Array.isArray(value) ? value : [String(value)];
  await (await f.target()).setInputFiles(paths, { timeout: ACTION_MS });
  f.did.push(`attached ${paths.map(p => JSON.stringify(p.split(/[\\/]/).pop())).join(', ')}`);
  await f.settle(400, 3000);
  const reread = async () => {
    const rb = await f.read();
    const names = String(rb.value || '').split(', ');
    return { verdict: rb.status === 'unread' ? 'unknown' : paths.every(p => names.includes(p.split(/[\\/]/).pop())) ? 'yes' : 'no', rb };
  };
  return { ...await reread(), reread };
}

// A slider: a native range box is set directly; an ARIA slider (or a range box that refused) is moved with the
// arrow keys as a keyboard user would (ARIA slider pattern), reading its value after every press.
async function fillSlider(f, value) {
  const want = parseFloat(String(value).replace(/[^\d.-]/g, ''));
  let rb = await f.read();
  const now = () => parseFloat(String(Array.isArray(rb.value) ? rb.value[0] : rb.value).replace(/[^\d.-]/g, ''));
  if (isNaN(want)) { f.did.push(`${JSON.stringify(value)} is not a number`); return { verdict: 'no', rb, check: () => 'no' }; }
  if (f.info.tag === 'input') {
    try { await (await f.target()).fill(String(want), { timeout: ACTION_MS }); f.did.push(`set it to ${want}`); await f.settle(); }
    catch { }
    rb = await f.read();
  }
  if (now() !== want) {
    await f.ev(FOCUS).catch(() => false);
    let n = 0;
    for (; n < 300 && !isNaN(now()) && now() !== want; n++) {
      const was = now();
      await f.key(was < want ? 'ArrowRight' : 'ArrowLeft');
      rb = await f.read();
      if (now() === was) break;                                    // at an end, or the keys do nothing
      if ((was < want) !== (now() < want) && now() !== want) break; // stepped past it: no step lands on the answer
    }
    f.did.push(n ? `pressed the arrow keys ${n} times` : 'the arrow keys did not move it');
  }
  if (now() !== want && f.info.min != null) f.did.push(`its range is ${f.info.min} to ${f.info.max}`);
  const check = r => parseFloat(String(Array.isArray(r.value) ? r.value[0] : r.value).replace(/[^\d.-]/g, '')) === want ? 'yes' : 'no';
  return { verdict: now() === want ? 'yes' : 'no', rb, check };
}

// A custom dropdown: type to search when it takes text (all but the last character, so a box that then holds the
// whole option shows the widget wrote it), else open its list; pick the option that is the answer; read back.
// the options a step showed, by name (the first n), so a reply cut off at any step still says what was on offer
const seen = (xs, n = 12) => !xs.length ? 'no options' :
  `${xs.length} option${xs.length === 1 ? '' : 's'} (${xs.slice(0, n).map(x => JSON.stringify(x)).join(', ')}${xs.length > n ? ', ...' : ''})`;

async function chooseOne(f, want) {
  // an answer that may name its heading ("Heading › option"): searched for by the option's own text
  const cut = String(want).match(/^(.*?\S)\s*[›>]\s*(\S.*)$/);
  const named = cut && { head: cut[1].trim(), item: cut[2] };
  // a named answer is the whole text exactly or its option; never an option the whole text merely starts with (the
  // heading or the item that holds it)
  const whole = xs => { const m = match(want, xs); return named && !m.exact ? { pick: null, close: [] } : m; };
  const fits = xs => whole(xs).pick || (named && match(named.item, xs).pick);
  await f.quiet();
  // options shown now are another field's, except those this field itself opened earlier (a list that would not close)
  const before = (await f.items()).filter(x => !(f.carry || []).includes(x));
  let items = [], typed = null, listed = false;
  const w = String(named ? named.item : want).trim();
  if (f.info.typeable) {
    typed = w.length >= 2 ? w.slice(0, -1).trimEnd() : '';
    await f.clear();
    if (typed) {
      await f.type(typed);
      items = await f.poll(before, want);
      listed = items.length > 0;
      f.did.push(`typed ${JSON.stringify(typed)}: ${seen(items)}`);
    }
    // the search found nothing that fits: search again by the answer's most telling word, as a person would
    // (its longer words first, a few at most)
    const words = PROBE && w.split(/\s+/).length > 1 ? [...new Set(w.split(/\s+/))].filter(x => x.length >= 4).sort((a, b) => b.length - a.length).slice(0, 3) : [];
    for (const word of words) {
      if (fits(items) || (f.until && Date.now() > f.until)) break;
      await f.clear();
      await f.type(word);
      const got = await f.poll(before, want);
      f.did.push(`typed ${JSON.stringify(word)}: ${seen(got)}`);
      listed = listed || got.length > 0;
      if (fits(got)) { items = got; typed = word; }
    }
    if (!fits(items)) {
      await f.clear();
      typed = null;
      items = await f.open(before);
      listed = listed || items.length > 0;
      f.did.push(`opened the whole list: ${seen(items)}`);
    }
  } else {
    const boxes = await f.boxes();
    const all = PROBE ? await f.all() : null;
    items = await f.open(before);
    f.did.push(`opened its list: ${seen(items)}`);
    // what opened marks no options: the one new thing on the page that reads exactly the answer, if any, is clicked
    // (never a link or a submit button); proven like any pick, by what the field shows once it is left
    const plain = PROBE && !items.length ? await f.newText(all, named ? named.item : want) : null;
    if (plain) {
      await f.clickEl(plain.el);
      await f.settle();
      f.did.push(`what opened marks no options; clicked ${JSON.stringify(plain.text)} in it`);
      return { pick: plain.text, typed: null, listed: true };
    }
    if (plain === false) f.did.push('what opened marks no options and no new item reads the answer');
    // Opening it drew no list but put the focus in a text box that was not on the page before: the list's own search
    // box. Typed there like the field's own box (keys only while the focus stays in it; never Enter).
    const search = !items.length && await f.newFocus(boxes);
    if (search) {
      f.alt = search.h;
      typed = w.length >= 2 ? w.slice(0, -1).trimEnd() : w;
      await f.type(typed);
      items = await f.poll(before, want);
      f.did.push(`opening it put the focus in a new search box${search.label ? ` ${JSON.stringify(search.label)}` : ''}; ` +
                 `typed ${JSON.stringify(typed)} there: ${items.length} option${items.length === 1 ? '' : 's'}`);
      // nothing to pick: that box may not be a search at all (a form to add a new entry); leave it as it was
      if (!fits(items) && await search.h.evaluate(a => a === (a.getRootNode().activeElement || document.activeElement)).catch(() => false)) {
        await f.key('ControlOrMeta+a');
        await f.key('Backspace');
        f.did.push('cleared what it typed there');
      }
    }
  }
  listed = listed || items.length > 0;
  // long lists that draw only the rows in view, or load more rows once scrolled to their end: scrolled down until
  // the answer shows or a scroll moves nothing and no new rows come within a second
  const grow = async () => { let n = 0; for (const x of await f.items(before)) if (!items.includes(x)) { items.push(x); n++; } return n; };
  let scrolled = 0;
  for (let i = 0; !fits(items) && items.length && i < 60 && !(f.until && Date.now() > f.until); i++) {
    const moved = await f.ev(SCROLL, false).catch(() => false);
    await sleep(200);
    let n = await grow();
    for (let w = 0; !moved && !n && w < 4; w++) { await sleep(250); n = await grow(); }
    if (!moved && !n) break;
    scrolled++;
  }
  const timeUp = f.until && Date.now() > f.until && !fits(items);
  if (scrolled || timeUp) f.did.push(`scrolled the list: ${items.length} options in all${timeUp ? ', stopped by time before its end' : ''}: ${seen(items, 25)}`);
  // a list that would not scroll: the arrow keys walk it, and lists that draw only the rows near the active one
  // draw more as it moves. Keys only while the focus is in this field or its list; stops once no new row comes.
  if (PROBE && !fits(items) && items.length && !scrolled) {
    let walked = 0, idle = 0;
    for (let i = 0; i < 80 && idle < 6 && !fits(items) && !(f.until && Date.now() > f.until); i++) {
      await f.key('ArrowDown');
      await sleep(60);
      const n = await grow();
      walked += n; idle = n ? 0 : idle + 1;
    }
    if (walked) f.did.push(`walked the list with the arrow keys: ${items.length} options in all: ${seen(items, 25)}`);
  }
  // "Item › option" where Item is one of the options shown: an item that holds more items. Hovered first (a click
  // may choose the item itself), clicked only when hovering showed nothing new.
  let hovered = null;
  if (!fits(items) && named) {
    const hm = match(named.head, items);
    const el = hm.pick && hm.exact ? await f.evh(ITEMS, { mark: hm.pick, before }) : null;
    if (el) {
      const shown = items.slice();
      const fresh = xs => xs.filter(x => !shown.includes(x) || norm(x) === norm(named.item));
      let how = 'opened';
      if (PROBE) {
        await f.step();
        await el.hover({ timeout: ACTION_MS }).catch(() => {});
        items = fresh(await f.poll(before, named.item, 1500));
        how = 'hovered';
        if (items.length) hovered = el;
      }
      if (!PROBE || !items.length) {
        await f.clickEl(el);
        await f.settle();
        items = fresh(await f.poll(before, named.item));
        how = 'opened';
      }
      f.did.push(`${how} ${JSON.stringify(hm.pick)}: ${seen(items)}`);
    }
  }
  let m = whole(items), head = null;
  const twiceOf = async p => p ? ((await f.list(before)).twice || {})[p] : null;
  if (!m.pick && named && match(named.item, items).pick) {
    // the option under the heading named; a heading it isn't shown under leaves the refusal below
    m = match(named.item, items);
    const hs = await twiceOf(m.pick), under = hs ? hs.filter(h => norm(h) === norm(named.head)) : [];
    if (under.length === 1) head = under[0];
  }
  const twice = head == null ? await twiceOf(m.pick) : null;
  let off = false;
  if (m.pick && !twice) { const o = await f.evh(ITEMS, { mark: m.pick, before, head }); off = !!o && await o.evaluate(DISABLED).catch(() => false); }
  if (twice || off) {
    f.did.push(twice ? shownTwice(m.pick, twice)
                     : `the page marks the option ${JSON.stringify(m.pick)} disabled; not picked`);
    await f.escape(before);
    await f.settle();
    return { pick: null, typed };
  }
  if (!m.pick) {
    await f.escape(before);
    await f.settle();
    if (!items.length) f.did.push('no option list appeared');
    else if (m.close.length) f.did.push(`${JSON.stringify(want)} could be any of ${m.close.slice(0, 8).map(c => JSON.stringify(c)).join(', ')}; none picked`);
    else f.did.push(`no option for ${JSON.stringify(want)} (options: ${items.slice(0, 15).map(c => JSON.stringify(c)).join(', ')}${items.length > 15 ? ', ...' : ''})`);
    return { pick: null, typed, listed };
  }
  let el = await f.evh(ITEMS, { mark: m.pick, before, head });
  if (!el && await f.ev(SCROLL, true).catch(() => false)) {          // scrolled past it: back to the top, find it again
    for (let i = 0; !el && i < 30; i++) {
      el = await f.evh(ITEMS, { mark: m.pick, before, head });
      if (!el && !await f.ev(SCROLL, false).catch(() => false)) break;
      await sleep(200);
    }
  }
  if (!el) { f.did.push(`option ${JSON.stringify(m.pick)} went away before it could be clicked`); return { pick: null, typed }; }
  if (hovered) {
    // shown only while the item holding it is hovered: brought into view first, so the click scrolls nothing and the
    // pointer can't land on another item on its way; then the holder is hovered again
    await el.scrollIntoViewIfNeeded({ timeout: ACTION_MS }).catch(() => {});
    await hovered.hover({ timeout: ACTION_MS }).catch(() => {});
    await sleep(100);
  }
  // already chosen in a list taking several picks: a click there undoes the choice, so it is not clicked
  if (await el.evaluate(o => (o.getAttribute('aria-selected') === 'true' || o.getAttribute('aria-checked') === 'true' ||
      !!o.querySelector('input[type=checkbox]:checked')) &&
      !!(o.closest('[aria-multiselectable=true]') || o.getAttribute('role') === 'menuitemcheckbox' || o.querySelector('input[type=checkbox]'))).catch(() => false)) {
    f.did.push(`${JSON.stringify(head ? `${head} › ${m.pick}` : m.pick)} is already chosen in the list; not clicked (a click would undo it)`);
    return { pick: m.pick, typed, head };
  }
  await f.clickEl(el);
  f.did.push(`picked ${JSON.stringify(head ? `${head} › ${m.pick}` : m.pick)}${m.exact ? '' : ' (closest option)'}`);
  await f.settle();
  return { pick: m.pick, typed, head };
}

async function fillChoice(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  const done = {};
  for (const w of wants) {
    const rb0 = await f.read();
    if (f.info.many && (rb0.selected || []).some(s => norm(s.text) === norm(w))) { f.did.push(`${JSON.stringify(w)} already chosen`); continue; }
    done[w] = await chooseOne(f, w);
  }
  // A box that drew no list for this answer at all (typing part of it, nor opening it): what it suggests, if
  // anything, are hints, and it may take any text. The whole answer is typed and left there, never Enter (it may send
  // the form). Proven only by what the box still holds once the field is left.
  const only = wants.length === 1 ? done[wants[0]] : null;
  const free = only && !only.pick && only.listed === false && f.info.typeable && !f.info.many ? wants[0] : null;
  if (free) {
    await f.clear();
    await f.type(String(free));
    await f.settle();
    f.did.push('no list appeared for it; typed the whole answer as text');
  }
  let rb = await f.read();
  if (rb.open) { await f.escape(); await f.settle(); rb = await f.read(); }
  if (free) {
    const check = r => r.open ? 'unknown'
      : [r.value, r.query, r.display].flat().filter(Boolean).map(norm).includes(norm(free)) ? 'yes' : 'no';
    return { verdict: check(rb), rb, check, picks: [] };
  }
  // the field is checked against the option the tool picked for each answer (named in the reply); what the tool
  // typed into the box is known, and "typed nothing" ('') differs from "not known" (null)
  const check = r => {
    const per = wants.map(w => {
      const d = done[w];
      const v = agrees(r, (d && d.pick) || w, wants.length === 1 && d ? { typed: d.typed ?? '' } : {});
      if (!(d && d.head)) return v;
      // picked under a named heading: proven only when the field shows the option and that heading; a box holding
      // both counts, as the tool typed at most part of the option's own text, never the heading
      const both = x => agrees(x, d.pick) === 'yes' && agrees(x, d.head) === 'yes';
      if (both(r) || (r.query && both({ ...r, value: r.query, query: null }))) return 'yes';
      return v === 'yes' ? 'unknown' : v;
    });
    return per.every(v => v === 'yes') ? 'yes' : per.some(v => v === 'no') ? 'no' : 'unknown';
  };
  return { verdict: check(rb), rb, check, picks: Object.values(done).map(d => d && d.pick).filter(Boolean) };
}

// The one field with this label (exact; else the same words with only marks such as a required "*" around them;
// else containing it); null when none or several have it (rows of a list share their labels: then only the
// snapshot's ref can tell them apart).
async function byLabel(page, labels) {
  for (const n of labels.filter(Boolean)) {
    const words = new RegExp('^[^\\p{L}\\p{N}]*' + n.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^\\p{L}\\p{N}]*$', 'iu');
    for (const how of [{ exact: true }, { words }, { exact: false }]) {
      const l = page.getByLabel(how.words || n, how.words ? {} : how).and(page.locator(
        'input:not([type=hidden]),select,textarea,[role=combobox],[role=textbox],[role=checkbox],[role=radio],[role=switch],[role=radiogroup],fieldset,[contenteditable=true]'));
      const k = await l.count().catch(() => 0);
      if (k === 1) return l;
      if (k > 1) break;          // several fields have this label: it can't tell them apart
    }
  }
  return null;
}

// Probing a field (trying moves until it shows the answer) is bounded in time and stops at once when the page
// went elsewhere or changed outside this field and the list it opened. Returns the page as it was before.
async function watchFor(f, tab, h, peers, rb0, before) {
  const base = await pageState(tab.page, h, peers);
  let now = base;
  const url0 = tab.page.url();
  const went = () => { if (tab.page.url() !== url0) throw new Error(`the page went to ${tab.page.url().slice(0, 120)}`); };
  f.watch = async () => {
    went();
    const fx = changes(now, await pageState(tab.page, h, peers), rb0.errors || []);
    const other = fx.out.filter(p => !p.startsWith('a list of options is open'));
    if (other.length) throw new Error(`the page changed elsewhere: ${other.join('; ')}`);
  };
  // right after the field itself was opened: what appeared (a list, a dialog, the boxes in it) is what it opened,
  // and later moves may act there; a field elsewhere that changed its value or went away still stops it
  f.rebase = async () => {
    went();
    const next = await pageState(tab.page, h, peers);
    const bad = changes(now, next, rb0.errors || []).out.filter(p => /^(fields went away|other fields changed)/.test(p));
    if (bad.length) throw new Error(`opening it changed the page elsewhere: ${bad.join('; ')}`);
    now = next;
  };
  // out of the field's own time, leaving enough to close what it opened, read the field and reply
  f.until = Math.min(Date.now() + LIST_MS, (f.ctl.start || Date.now()) + FIELD_MS - 6000);
  f.carry = base.options.filter(o => !before.options.includes(o));
  return base;
}

async function fillOne(tab, field, ctl, pre) {
  const name = field.name || field.target;
  const isRef = /^(f\d+)?e\d+$/.test(field.target);
  let locator, note = '';
  // a ref resolved before any field was read: its element, while it is still on the page
  if (pre && await pre.evaluate(e => e.isConnected).catch(() => false)) locator = await pathLocator(pre).catch(() => null);
  if (!locator) try {
    ({ locator } = await tab.targetLocator({ element: field.name, target: field.target }));
    await locator.waitFor({ state: 'attached', timeout: 1000 });
  } catch (e) {
    // a ref from a page that has since been redrawn, or a target given as the field's label text rather than a
    // ref or selector: the field by that label instead, when only one has it
    locator = await byLabel(tab.page, isRef ? [field.name] : [field.target, field.name]);
    if (!locator) {
      if (isRef) throw e;
      throw new Error(`${JSON.stringify(field.target.slice(0, 80))} is not a ref from the snapshot, no element matches it as a selector, ` +
                      `and no single field is labelled that`);
    }
    note = isRef ? ` (${field.target} was gone; found it by its label)` : ' (found by its label)';
  }
  dbg('target', field.target, 'resolved');
  const h = (await locator.evaluateHandle(CONTROL_OF)).asElement();
  if (await reach.unreachable(h)) throw new Error(reach.WHY);
  const info = await h.evaluate(KIND);
  dbg('kind', info.kind, info.tag, info.role, JSON.stringify(info.label));
  const refind = async () => {
    for (const l of [locator, await byLabel(tab.page, [info.label, field.name])]) {
      if (!l || await l.count().catch(() => 0) !== 1) continue;
      const x = (await l.evaluateHandle(CONTROL_OF).catch(() => null))?.asElement();
      if (x) return x;
    }
    return null;
  };
  const f = new Field(tab, h, info, refind, ctl);
  f.sig = { tag: info.tag, role: info.role, type: info.type };
  f.q = (await h.evaluateHandle(QUESTION).catch(() => null))?.asElement() || null;
  if (await locator.evaluate((e, c) => e === c, h).catch(() => false)) f.loc = locator;   // the target is the control
  const value = field.value;
  // a radio's whole question is the field: choosing another of its options is this input's own effect
  const peers = info.kind === 'check' ? await h.evaluateHandle(e => {
    if (e.matches('input[type=radio]') && e.name)
      return [...(e.form || e.getRootNode()).querySelectorAll('input[type=radio]')].filter(r => r.name === e.name);
    const g = e.getAttribute('role') === 'radio' && e.closest('[role=radiogroup]');
    return g ? [g] : [e];
  }).catch(() => null) : null;
  const before = await pageState(tab.page, h, peers);
  const rb0 = await f.read();            // its own errors before this input: those aren't caused by it
  let out;
  if (await h.evaluate(DISABLED).catch(() => false)) {
    f.did.push('the page marks this field disabled; touched nothing');
    out = { verdict: 'no', rb: rb0, check: () => 'no' };
  }
  else if (info.kind === 'check') out = await fillCheck(f, value);
  else if (info.kind === 'group') out = await fillGroup(f, value);
  else if (info.kind === 'select') out = await fillSelect(f, value);
  else if (info.kind === 'listbox') out = await fillListbox(f, value);
  else if (info.kind === 'file') out = await fillFile(f, value);
  else if (info.kind === 'slider') out = await fillSlider(f, value);
  else if (info.kind === 'choice') out = await fillChoice(f, value);
  else if (info.kind === 'datepart') out = await fillDatePart(f, String(value));
  else if (info.kind === 'text') out = await fillText(f, String(value));
  else {
    // no role and no input: if it holds a file input (an upload button / drop zone), attach there; else try it as
    // a dropdown and say so
    const file = (await h.evaluateHandle(FILE_NEAR)).asElement();
    const path = /[\\/].+\.\w+$/.test(String(value));
    if (file && path) { f.h = file; f.refind = null; out = await fillFile(f, value); }
    else if (path) {
      // an upload button with no file input of its own nearby: clicking it would open the system's file picker
      f.did.push('no file input belongs to this control (it may make one when clicked); touched nothing: ' +
                 'click it, then give the file to browser_file_upload');
      out = { verdict: 'no', rb: { value: '', checked: null }, reread: async () => ({ verdict: 'no', rb: { value: '', checked: null } }) };
    } else if (info.readonly && PROBE && String(value).trim()) {
      // a read-only box takes no typing; a person clicks it and picks the answer in what opens. Bounded and watched
      // like any probe: anything else on the page changing stops it.
      f.did.push(`a read-only box${info.pop ? ` that says a click opens a ${info.pop}` : ''}; opened it to pick the answer`);
      f.info = { ...info, typeable: false };
      await watchFor(f, tab, h, peers, rb0, before);
      out = await fillChoice(f, value).catch(e => {
        f.did.push(`stopped: ${String(e.message || e).split('\n')[0].slice(0, 200)}`);
        return { verdict: 'no', rb: null, check: () => 'no' };
      });
      f.until = 0; f.watch = null; f.rebase = null;
    } else if (info.readonly) {
      f.did.push(`a read-only box: it takes no typing${info.pop ? `; the page says a click on it opens a ${info.pop}` : ''}; ` +
                 'touched nothing: click it and pick the answer in what opens');
      out = { verdict: 'no', rb: null, untouched: true, reread: async () => ({ verdict: 'no', rb: null }) };
    } else {
      f.did.push(`a <${info.tag}>${info.role ? ' role=' + info.role : ''}${info.text ? ' reading ' + JSON.stringify(info.text) : ''} ` +
                 'that the page does not mark as a form field (text box, dropdown, checkbox, radio, list or upload); ' +
                 'touched nothing: a click on it could do anything');
      out = { verdict: 'no', rb: null, untouched: true, reread: async () => ({ verdict: 'no', rb: null }) };
    }
  }
  // leave the field as a person would (the page may only now accept, reformat or drop what it holds) and read it
  // again: only what it shows after that counts
  const was = shows(out.rb);
  await f.ev(e => { const a = e.getRootNode().activeElement; if (a && a !== e.ownerDocument.body && a.blur) a.blur(); }).catch(() => {});
  await f.settle();
  const reread = out.reread || (async () => { const rb = await f.look(); return { rb, verdict: out.check ? out.check(rb) : out.verdict }; });
  const again = await reread().catch(() => null);
  if (again) {
    if (shows(again.rb) !== was) f.did.push(`it showed ${was.replace(/^(shows|holds) /, '')} until the tool left it`);
    out = { ...out, ...again };
  }
  // A text box whose text is not proven to count may be a choice drawn as a box: try it as a list (type, open it,
  // scroll it to its end, pick the one option that fits; never Enter). Tried when the box
  // dropped the text, and when it kept it but typing showed a list without taking an answer, or the box is a search:
  // there the text may only be a query. Bounded: a few seconds, and it stops when anything outside this field
  // changes. What it opened it closes. Text the box held and no option fits: typed back as it was. Proven only when
  // the pick shows in the question where it did not before and no list still offers it; a pick it can't prove is
  // UNSURE, never NOT DONE, so the model checks it instead of doing it again.
  // (with the probe: any box whose text is not proven to count, whatever the reason)
  const kept = out.verdict !== 'no' && (out.unpicked || (PROBE && out.verdict !== 'yes'));
  if (info.kind === 'text' && (out.verdict === 'no' || kept) && !out.secret && !NATIVE[info.type] && String(value).trim() &&
      !(await h.evaluate(DISABLED).catch(() => false))) {
    f.did.push(!kept ? 'the box did not keep the text; tried it as a list'
               : out.unpicked ? 'the box kept the text, but no option was taken; tried it as a list'
               : 'the box kept the text, but it is not shown to count; tried it as a list');
    const prior = out;
    const base = await watchFor(f, tab, h, peers, rb0, before);
    const shown0 = (await f.items()).filter(x => !f.carry.includes(x));
    const tried = await fillChoice(f, value).catch(e => { f.did.push(`stopped: ${String(e.message || e).split('\n')[0].slice(0, 200)}`); return null; });
    f.until = 0; f.watch = null; f.rebase = null;
    const pick = tried && tried.picks && tried.picks.length === 1 ? tried.picks[0] : null;
    if ((await f.items(shown0)).length) await f.escape(shown0).catch(() => {});
    await f.ev(e => { const a = e.getRootNode().activeElement; if (a && a !== e.ownerDocument.body && a.blur) a.blur(); }).catch(() => {});
    await f.settle();
    const rb = await f.look();
    const has = (t, x) => new RegExp(`(^|[^a-z0-9])${esc(norm(x))}($|[^a-z0-9])`).test(norm(t));
    // read again the same way when later fields are checked: the box stays empty, the question shows the pick
    const proof = async (r = null) => {
      r = r || await f.look();
      if (!pick) return { verdict: 'no', rb: r, recorded: null };
      // still offered: shown as an option outside the question, or in a list in it that holds other options too.
      // A list in the question holding only the pick, once the field is left, is the record of the choice.
      const offered = !f.q || await f.q.evaluate((q, p) => {
        const n = t => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const vis = o => !!(o.offsetParent || o.getClientRects().length);
        const SEL = '[role=option],[role=gridcell],[role=treeitem],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]';
        return [...document.querySelectorAll(SEL)].filter(vis).some(o => {
          if (!n(o.innerText).includes(n(p))) return false;
          if (!q.contains(o)) return true;
          const list = o.closest('[role=listbox],[role=menu],[role=tree],[role=grid]') || o.parentElement;
          return [...list.querySelectorAll(SEL)].filter(vis).some(x => !n(x.innerText).includes(n(p)));
        });
      }, pick).catch(() => true);
      if (!offered && has(r.qtext, pick) && !has(rb0.qtext, pick))
        return { verdict: 'yes', rb: { ...r, selected: [{ text: pick, how: 'question' }] }, recorded: pick };
      return { verdict: 'unknown', rb: r, recorded: null };
    };
    const got = await proof(rb);
    if (got.verdict === 'unknown') f.did.push(`picked ${JSON.stringify(pick)} but the question does not show it as chosen; check before doing it again`);
    if (kept && !pick) {
      // nothing fit: the box gets back the text it held, and stays as unproven as it was
      await f.clear().catch(() => {});
      await f.type(String(value)).catch(() => {});
      if ((await f.items(shown0)).length) await f.escape(shown0).catch(() => {});
      await f.ev(e => { const a = e.getRootNode().activeElement; if (a && a !== e.ownerDocument.body && a.blur) a.blur(); }).catch(() => {});
      await f.settle();
      f.did.push('no option fit; typed the text back');
      const r = await f.look();
      out = { ...prior, rb: r, verdict: prior.check ? prior.check(r) : prior.verdict };
    } else out = { ...out, ...got, reread: () => proof() };
  }
  const after = await pageState(tab.page, await f.el().catch(() => null), peers);
  const errs0 = (out.rb && out.rb.errors || []).filter(Boolean);
  const fx = changes(before, after, errs0);
  // the proven choice shown as a one-item list in its question is the field's own record, not a list left open
  if (out.recorded) {
    const opened = after.options.filter(o => !before.options.includes(o));
    if (opened.every(o => norm(o).includes(norm(out.recorded)))) {
      fx.opened = false;
      fx.out = fx.out.filter(p => !p.startsWith('a list of options is open'));
    }
  }
  if (fx.opened && out.verdict === 'yes') out.verdict = 'unknown';
  const kind = info.kind === 'choice' ? 'dropdown' : info.kind === 'group' ? (info.many ? 'checkbox group' : 'radio group')
    : info.kind === 'check' ? (info.toggle ? 'toggle button' : info.type || info.role || 'checkbox') : info.kind === 'select' ? 'select'
    : info.kind === 'listbox' ? (info.many ? 'list, pick several' : 'list') : info.kind;
  // groups, lists and uploads read back what is chosen only: their own errors come from reading the field itself
  if (out.rb && !out.rb.errors) out.rb = { ...out.rb, errors: (await f.read()).errors || [] };
  const errs = (out.rb && out.rb.errors || []).filter(Boolean);
  // the field says, after this input, that what it holds is wrong: not ok, whatever it holds
  const fresh = errs.filter(e => !(rb0.errors || []).includes(e));
  if (out.verdict === 'yes' && (fresh.length || (out.rb && out.rb.invalid && !rb0.invalid))) {
    out.verdict = 'unknown';
    if (!fresh.length) f.did.push('the page marks it invalid');
  }
  if (f.replaced) f.did.push('the page replaced the field with a new one in the same place; read that one');
  const mark = out.verdict === 'yes' ? 'ok' : out.verdict === 'no' ? 'NOT DONE' : 'UNSURE';
  const rb = out.secret && out.rb && out.rb.value ? { ...out.rb, value: '(hidden)' } : out.rb;
  const label = f.info.label;           // the option actually worked on, when a radio's answer was another of its options
  const head = `${name} [${kind}${label && label !== name ? ': ' + JSON.stringify(label) : ''}]${note}: `;
  // a message the field showed before this input is named as such: it is not the page's answer to this value
  const old = errs.filter(e => !fresh.includes(e));
  const tail = (fresh.length ? `; the form says: ${fresh.map(e => JSON.stringify(e)).join(', ')}` : '') +
               (old.length ? `; the message ${old.map(e => JSON.stringify(e)).join(', ')} was already there before this input` : '') +
               (fx.out.length ? `; the page also changed: ${fx.out.join('; ')}` : '');
  return { verdict: out.verdict, changed: fx.out.length > 0, f, out, head, tail, rb0, errs,
           line: `${mark} ${head}${f.did.join('; ')}${out.untouched ? '' : `; now ${shows(rb)}`}${tail}` };
}

function fillTool(z, tabTool) {
  return tabTool({
    capability: 'core',
    schema: {
      name: 'formwright_fill',
      title: 'Fill fields',
      description: 'Fill many form fields in one call, of any kind: text boxes, native selects, custom dropdowns ' +
        '(type-to-search, react-select, MUI, listbox buttons), checkboxes, radio groups and file inputs. Give each field\'s ' +
        'target and the answer; you do not say what kind of control it is: the tool reads that from the page, opens lists, ' +
        'types to search, picks the matching option and reads back what each field shows. The reply has one line per field: ' +
        'what was done and what the field shows after the tool has left it ("ok" only when that is the answer, "NOT DONE" ' +
        'with the options it saw, or "UNSURE"), and anything else the input changed on the page (fields that appeared, ' +
        'went away or changed, new messages, a list left open). Fields run in order; it stops early if the browser opens its own ' +
        'dialog (alert, confirm, prompt, file chooser) or the page navigates; a dialog the page draws itself does not stop it. ' +
        'Prefer this over separate click/type/select calls whenever you know the answers to one or more fields.',
      inputSchema: z.object({
        fields: z.array(z.object({
          target: z.string().describe('Exact target element reference from the page snapshot (the field itself, its label, or a radio/checkbox group)'),
          name: z.string().optional().describe('The field\'s label, as the page shows it (used to find it again if the page was redrawn)'),
          value: z.union([z.string(), z.boolean(), z.array(z.string())]).describe(
            'The answer: text for a text box; the option\'s text for a dropdown or radio group (an option shown under ' +
            'several headings, or found by opening another option, as "Heading › option"); true/false for a checkbox; ' +
            'a list for a multi-select or checkbox group (the whole set: ticked options not in it are unticked); a file path for an upload'),
        })).describe('Fields to fill, in page order'),
      }),
      type: 'input',
    },
    handle: async (tab, params, response) => {
      const page = tab.page, url = page.url();
      const lines = [], done = [];
      let i = 0, counts = { yes: 0, no: 0, unknown: 0 };
      // refs resolve through the page's record of the model's last snapshot, which reading a field's accessibility
      // tree replaces: every ref is resolved to its element first, before any field is read
      const pre = [];
      for (const fd of params.fields) {
        let h = null;
        if (/^(f\d+)?e\d+$/.test(fd.target)) try {
          const { locator } = await tab.targetLocator({ element: fd.name, target: fd.target });
          h = await locator.elementHandle({ timeout: 500 });
        } catch { }
        pre.push(h);
      }
      for (; i < params.fields.length; i++) {
        const field = params.fields[i];
        let timer;
        const ctl = { stopped: false, start: Date.now() };
        const run = human.on ? human.runField(ctl, Date.now() + FIELD_MS, () => fillOne(tab, field, ctl, pre[i])) : fillOne(tab, field, ctl, pre[i]);
        run.catch(() => {});
        const cap = new Promise((_, no) => { timer = setTimeout(() => { ctl.stopped = true; no(new Error(`TIMEOUT after ${FIELD_MS / 1000}s`)); }, FIELD_MS); });
        try {
          const r = await Promise.race([run, cap]);
          counts[r.verdict]++;
          r.at = lines.length;
          lines.push(r.line);
          done.push(r);
        } catch (e) {
          counts.no++;
          const msg = String(e.message || e).split('\n')[0].slice(0, 200);
          if (!msg.startsWith('TIMEOUT')) lines.push(`NOT DONE ${field.name || field.target}: ${msg}`);
          if (msg.startsWith('TIMEOUT')) {
            // the field stops at its next page call; wait for the action in flight, so nothing acts after this reply
            await Promise.race([run.catch(() => {}), sleep(ACTION_MS + 1000)]);
            const did = (ctl.did || []).filter(Boolean);
            lines.push(`NOT DONE ${field.name || field.target}: ${msg}` + (did.length ? `; before that it ${did.join('; ')}` : ''));
            lines.push('Stopped: the tool stopped acting on that field part way; look at what it shows.'); i++; break;
          }
        } finally { clearTimeout(timer); }
        if (tab.modalStates().length) { lines.push('A dialog opened: stopped here.'); i++; break; }
        if (page.url() !== url) { lines.push(`The page moved to ${page.url()}: stopped here.`); i++; break; }
      }
      const rest = params.fields.slice(i).map(f => f.name || f.target);
      if (rest.length) lines.push(`Not attempted: ${rest.join(', ')}`);
      // what later fields did to earlier ones: each one that was ok is read once more
      // (and errors the field shows only now: a check the page ran after it was left, or when a later field was)
      for (const r of done.filter(r => r.verdict === 'yes')) {
        const again = await capped((r.out.reread || (async () => { const rb = await r.f.look(); return { rb, verdict: r.out.check ? r.out.check(rb) : 'yes' }; }))(), 'reading the page').catch(() => null);
        if (!again) continue;
        const own = await capped(r.f.read(), 'reading the page').catch(() => null);
        const late = ((own && own.errors) || []).filter(e => e && !(r.rb0.errors || []).includes(e) && !r.errs.includes(e));
        const moved = shows(again.rb) !== shows(r.out.rb);
        if (!moved && !late.length) continue;
        const verdict = again.verdict === 'yes' && late.length ? 'unknown' : again.verdict;
        const rb = r.out.secret && again.rb.value ? { ...again.rb, value: '(hidden)' } : again.rb;
        const mark = verdict === 'yes' ? 'ok' : verdict === 'no' ? 'NOT DONE' : 'UNSURE';
        counts.yes--; counts[verdict]++;
        lines[r.at] = `${mark} ${r.head}${r.f.did.join('; ')}; ` +
          (moved ? `it showed ${shows(r.out.rb).replace(/^(shows|holds) /, '')} until later fields were filled; ` : '') +
          `now ${shows(rb)}${r.tail}` + (late.length ? `; later the form said: ${late.map(e => JSON.stringify(e)).join(', ')}` : '');
      }
      // the tree reads replaced the page's record of the model's last snapshot: taken again, the same way, so the
      // model's refs still point at their elements
      if (tab.formwrightTreeRead) {
        tab.formwrightTreeRead = false;
        await capped(page.ariaSnapshot({ mode: 'ai' }), 'taking the snapshot again', 10000).catch(e => dbg('resnapshot', String(e)));
      }
      const side = done.filter(r => r.changed).length;
      response.formwrightOutcomes = params.fields.map((_, at) => {
        if (at >= i) return 'not_attempted';
        const line = lines[at] || '';
        return line.startsWith('ok ') ? 'yes' : line.startsWith('NOT DONE ') ? 'no' : 'unknown';
      });
      response.addTextResult(`${counts.yes} ok, ${counts.no} not done, ${counts.unknown} unsure` +
        (side ? `; ${side} of them changed other parts of the page` : '') + '\n' + lines.join('\n'));
    },
  });
}

module.exports = { fillTool, match };
