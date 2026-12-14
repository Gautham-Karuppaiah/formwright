// formwright_fill: many form fields in one call. The model gives each field's target and answer; what kind of control
// it is (text box, native or custom dropdown, checkbox, radio group, file input) is read from the page, never taken
// from the model, so a wrong guess about the kind can't send a field down the wrong procedure. Each field is read
// back afterwards and the reply says, per field, what was done and what the field shows now (facts, no verdicts
// beyond "shows what was asked / doesn't / can't tell").
const { NOTES } = require('./notes');
const reach = require('./reach');
const human = require('./human');
const ident = require('./refind');
const { TOOL_CALL_MS, MCP_ACTION_MS } = require('./tool_limit');
const { SEL, inPage, KINDS, bareName, same: sameText, holds, leads, steps: stepsOf, samePath } = require('./page');

// FORMWRIGHT_FILL_DEBUG=1: each step with its time, to the server's stderr
const DEBUG = process.env.FORMWRIGHT_FILL_DEBUG === '1';
const T0 = Date.now();
const dbg = (...a) => { if (DEBUG) process.stderr.write(`[fill ${((Date.now() - T0) / 1000).toFixed(2)}s] ${a.join(' ')}\n`); };
// One per-tool-call watchdog, aligned with the browser tool's configured limit.
const CALL_MS = TOOL_CALL_MS;
// FORMWRIGHT_PROBE=0: only the moves each kind had before (no telling-word search, arrow walk, hover, read-only boxes)
const PROBE = process.env.FORMWRIGHT_PROBE !== '0';

// ---- page-side helpers (run in the element's own frame, with page.js's definitions as D) ----

// A label, a wrapper (a question's box, a row, a group) or the control itself -> the control to work on.
const CONTROL_OF = inPage(el => D.controlOf(el));
const KIND = inPage(el => D.kindOf(el));

// The open popup's option texts (ARIA listbox/grid/tree/menu items), from the list the control names
// (aria-controls / aria-owns); else every visible one in the frame except those already shown before this field
// was opened (another field's list, a list drawn on the page). { texts, own }: own when they came from the named
// list. With mark: that item's element (with head: the one under that heading), or null.
const ITEMS = inPage((el, arg) => {
  const { mark = null, before = null, head = null, prior = null } = arg || {};
  const box = D.popupOwner(el);
  const roots = [], rootSet = new Set();
  for (const a of ['aria-controls', 'aria-owns'])
    for (const id of (box.getAttribute(a) || '').split(/\s+/).filter(Boolean)) {
      const d = D.byId(box, id);
      if (d && !rootSet.has(d)) { rootSet.add(d); roots.push(d); }
    }
  const itemSet = new Set();
  let items = [];
  for (const r of roots) for (const o of D.deepAll(D.OPTION, r)) if (!itemSet.has(o)) { itemSet.add(o); items.push(o); }
  // shown to a person: a list kept in the page but hidden (visibility, opacity) until opened is not open
  items = items.filter(D.seen);
  const own = items.length > 0;
  if (!own) items = [...new Set(D.deepAll(D.OPTION))].filter(D.seen);
  if (!items.length) items = D.looseItems(el, prior);
  const liveSet = new Set(items);
  items = items.filter(o => {
    for (let p = o.parentElement; p; p = p.parentElement) if (liveSet.has(p)) return false;
    return true;
  });
  const skip = new Set(own ? [] : before || []);
  // the same text on several options (under different headings): each with its heading, so none is picked blind
  const seen = new Map(), out = [], names = {};
  for (const o of items) {
    const t = D.optionText(o);
    names[t] = D.optionName(o);
    if (!t || skip.has(t)) continue;
    const h = D.labelOf(o.closest('[role=group]'));
    if (mark != null && t === mark && (head == null || h === head)) return o;
    if (seen.has(t)) { seen.get(t).push(h); continue; }
    seen.set(t, [h]); out.push(t);
  }
  if (mark != null) return null;
  const twice = {};
  for (const [t, hs] of seen) if (hs.length > 1) twice[t] = hs;
  return { texts: out.slice(0, 300), names, own, twice };
});

// Scroll the open list one screen down (lists that draw only the rows in view). true when it moved.
const SCROLL = inPage((el, toTop) => {
  let opts = [];
  for (const a of ['aria-controls', 'aria-owns']) {
    const id = el.getAttribute(a) || el.querySelector('[' + a + ']')?.getAttribute(a);
    const box = id && D.byId(el, id);
    if (box) opts = [...box.querySelectorAll(D.OPTION)].filter(D.seen);
    if (opts.length) break;
  }
  if (!opts.length) opts = [...D.deepAll(D.OPTION)].filter(D.seen);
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
});

// Focus the control and select what it holds (so typing replaces it): 'clear' (it held text), 'empty', or false
// when it won't take the focus. Empty matters: a Backspace in an empty multi-select deletes its last choice.
const FOCUS = inPage(el => {
  const box = D.keyBox(el);
  box.scrollIntoView({ block: 'center' });
  box.focus();
  const a = box.getRootNode().activeElement;
  if (a !== box && !box.contains(a)) return false;
  if (!(box.value ?? box.textContent ?? '')) return 'empty';
  if (box.select) box.select();
  return 'clear';
});

// The one file input that belongs to a button / drop zone: the nearest ancestor that holds exactly one, and from
// that input's side this control is the nearest one that could open it (an input sitting beside another upload
// button is that button's).
const FILE_NEAR = inPage(el => {
  const TRIGGER = 'button,[role=button],input[type=button],input[type=submit],a[href],[tabindex]:not([tabindex="-1"])';
  const mine = o => o === el || el.contains(o) || o.contains(el);
  for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
    const f = a.querySelectorAll('input[type=file]');
    if (!f.length) continue;
    if (f.length > 1) return null;
    // a file input a person can see and use is its own question; only a hidden one works for a button
    if (D.seen(f[0])) return null;
    for (let b = f[0].parentElement; b; b = b.parentElement) {
      const t = [...b.querySelectorAll(TRIGGER)].filter(o => !o.matches('input[type=file]'));
      if (b.contains(el) || t.length) return b.contains(el) || t.some(mine) ? f[0] : null;
    }
    return null;
  }
  return null;
});

// The page has turned this element off: natively disabled, inside a disabled fieldset, or aria-disabled (itself or
// a container): a forced click would go past the page's own "no".
const DISABLED = inPage(e => D.disabled(e));

// The on/off items of a group, each with its text; with mark: that item's element, or null.
const GROUP_ITEMS = inPage((el, mark) => {
  const items = [...el.querySelectorAll(D.CHOICE)].filter(D.operable);
  const out = items.map(i => ({ text: D.choiceText(i), checked: D.checked(i), toggle: D.isToggle(i), off: D.disabled(i) }));
  if (mark != null) return items[out.findIndex(o => o.text === mark)] || null;
  return out;
});

// The questions a group target holds: one per inner group (fieldset / radiogroup / group with several choices),
// else one per radio name, all its loose checkboxes together. Several, a mix of radios and checkboxes, or two
// choices with the same text: it is not one question.
const GROUP_QUESTIONS = inPage(el => {
  const items = [...el.querySelectorAll(D.CHOICE)].filter(D.operable);
  const qs = new Map(), texts = [];
  let radios = 0, boxes = 0;
  for (const i of items) {
    const box = i.type === 'checkbox' || /checkbox|switch/.test(i.getAttribute('role') || '');
    box ? boxes++ : radios++;
    let c = i.parentElement && i.parentElement.closest(D.GROUP);
    while (c && c !== el && el.contains(c) && c.querySelectorAll(D.CHOICE).length < 2) c = c.parentElement && c.parentElement.closest(D.GROUP);
    if (c === el || (c && !el.contains(c))) c = null;
    const key = c || (box ? 'boxes' : i.name ? 'r:' + i.name : 'radios');
    if (!qs.has(key)) qs.set(key, { name: c ? D.bareName(D.labelOf(c)) : '', options: [] });
    const t = D.choiceText(i);
    qs.get(key).options.push(t); texts.push(t);
  }
  const list = [...qs.values()].map(q => q.name || q.options.slice(0, 4).join(' / '));
  const repeated = texts.some((t, k) => texts.indexOf(t) !== k);
  return { several: qs.size > 1 || (radios > 0 && boxes > 0) || repeated, list };
});

// The options of the question one radio belongs to (same name in its form, or the same radiogroup), with their
// texts; with mark: that option's element, or null.
const RADIO_OPTIONS = inPage((el, mark) => {
  let all = [el];
  if (el.matches('input[type=radio]') && el.name) {
    const root = el.form || el.getRootNode();
    all = [...root.querySelectorAll('input[type=radio]')].filter(r => r.name === el.name);
  } else {
    const g = el.closest('[role=radiogroup]');
    if (g) all = [...g.querySelectorAll('[role=radio]')];
  }
  if (mark != null) return all.find(i => D.choiceText(i) === mark) || null;
  return all.map(D.choiceText);
});

// What the frame shows outside one field: every other field's value, visible messages (alerts, status lines,
// dialogs) and visible options. Compared before and after an input, any difference is an effect of that input
// beyond its own field, which the reply reports. Lists are reported by their options, not as fields.
// self: the field, or every option of its question (a radio's), all left out.
// Fields are keyed by the name a person reads, numbered when repeated: these keys describe changes between two
// readings of the same moment's page to the model, they never find an element again.
const STATE = inPage(self => {
  const selves = Array.isArray(self) ? self : [self];
  const mine = e => selves.some(s => s && (s === e || s.contains(e)));
  const controls = {}, seen = {};
  for (const el of document.querySelectorAll(D.FIELD)) {
    if (mine(el) || el.matches(D.LIST) || !D.operable(el)) continue;
    let t = D.labelOf(el) || el.getAttribute('placeholder') || el.name || el.id || el.tagName.toLowerCase();
    t = D.bareName(t).slice(0, 60);
    const legend = D.bareName(el.closest(D.GROUP)?.querySelector('legend,[id$=-lbl]')?.innerText);
    if (D.isChoice(el) && legend && legend !== t) t = `${legend.slice(0, 40)}: ${t}`;
    seen[t] = (seen[t] || 0) + 1;
    const key = seen[t] > 1 ? `${t} (#${seen[t]})` : t;
    let v;
    if (D.isChoice(el)) v = D.checked(el) ? 'ticked' : 'not ticked';
    else if (el.tagName === 'SELECT') v = [...el.selectedOptions].map(o => D.bareName(o.text)).join(', ');
    else if (el.type === 'file') v = [...(el.files || [])].map(f => f.name).join(', ');
    else if (el.type === 'password') v = el.value ? '(hidden)' : '';
    else if ('value' in el && el.tagName !== 'DIV' && el.tagName !== 'BUTTON') v = el.value;
    else v = el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow') || el.innerText;
    controls[key] = D.bareName(v).slice(0, 80);
  }
  const notes = [...document.querySelectorAll(D.MESSAGE)]
    .filter(e => !mine(e) && D.drawn(e)).map(e => D.bareName(D.labelOf(e) + ' ' + e.innerText).slice(0, 150)).filter(Boolean);
  const options = [...D.deepAll(D.OPTION)]
    .filter(e => !mine(e) && D.seen(e)).map(e => D.bareName(e.innerText).slice(0, 60)).filter(Boolean);
  return { controls, notes: [...new Set(notes)], options: [...new Set(options)] };
});

// A CSS path from the document to this element, through open shadow roots, so a locator can point at it (the
// accessibility tree is read through a locator). Detached: null.
function PATH(el) {
  const parts = [];
  for (let n = el; n !== n.ownerDocument.documentElement;) {
    // a shadow root's top elements count among the root's children; Playwright's CSS steps from the host into them
    const p = n.parentNode instanceof ShadowRoot ? n.parentNode : n.parentElement;
    if (!p || n.parentNode !== p) return null;
    parts.unshift(`${CSS.escape(n.localName)}:nth-child(${[...p.children].indexOf(n) + 1})`);
    n = p instanceof ShadowRoot ? p.host : p;
  }
  return [':root', ...parts].join(' > ');
}

// The field's own question on the page: the largest box around it (a few levels up) that holds no other field or
// button.
// A page that throws the field away and draws a new one puts the new one there.
const QUESTION = inPage(el => {
  const Q = D.FIELD + ',button,[role=button]';
  let q = el;
  for (let k = 0; k < 5 && q.parentElement && q.parentElement !== el.ownerDocument.body; k++) {
    const p = q.parentElement;
    if ([...p.querySelectorAll(Q)].some(x => x !== el && !el.contains(x) && !x.contains(el))) break;
    q = p;
  }
  return q === el ? null : q;
});

// Where the focus is, for keys about to be sent: 'none', 'ours' (this field, an open list, or what this field opened),
// or 'other:<its name>'. What the field opened: the focus sits in a part of the page drawn since the field began
// (`prior`: every element then), that part does not hold the field itself (a redraw of the whole form opened
// nothing), and it holds an option list or the list the field names: the panel a move drew around its list, with its
// own search box. A part drawn since then that holds no list (a dialog the page put up on its own) is not ours.
const WHERE = inPage((e, prior) => {
  const a = e.getRootNode().activeElement || document.activeElement;
  if (!a || a === document.body || a === document.documentElement) return 'none';
  if (e === a || e.contains(a) || a.closest(D.LIST)) return 'ours';
  if (prior) {
    const was = new Set(prior);
    if (!was.has(a)) {
      let part = a;
      while (part.parentElement && !was.has(part.parentElement)) part = part.parentElement;
      const box = D.popupOwner(e);
      const named = ['aria-controls', 'aria-owns'].flatMap(k => (box.getAttribute(k) || '').split(/\s+/)).filter(Boolean)
        .map(i => D.byId(box, i)).filter(Boolean);
      if (!part.contains(e) && (part.querySelector(D.LIST) || named.some(x => part.contains(x)))) return 'ours';
    }
  }
  return 'other:' + D.clean(D.labelOf(a) || a.getAttribute('placeholder') || a.name || a.id || a.tagName.toLowerCase()).slice(0, 60);
});
// An action that failed because its element left the page (a redraw replaced it).
const NOT_ATTACHED = /not attached to the DOM|element is detached|Element is not attached/i;
// every box on the field's page that takes typing
const BOXES = inPage(e => [...e.ownerDocument.querySelectorAll(D.FIELD)].filter(D.typing));
// the box holding the focus, when it takes typing and was not among `old`
const NEW_FOCUS = inPage((e, old) => {
  const a = e.getRootNode().activeElement || document.activeElement;
  if (!a || a === e || e.contains(a) || old.includes(a)) return null;
  return D.typing(a) && !a.readOnly && !a.disabled ? a : null;
});
const LABEL_OF = inPage(a => D.clean(D.labelOf(a) || a.getAttribute('placeholder')).slice(0, 60));
// The field or its list says it is still loading (aria-busy).
const REACTION = inPage((e, question) => {
  const b = D.popupOwner(e);
  const ids = ['aria-controls', 'aria-owns'].flatMap(a => (b.getAttribute(a) || '').split(/\s+/)).filter(Boolean);
  const lists = ids.map(i => D.byId(b, i)).filter(Boolean);
  const area = question?.isConnected ? question : e.parentElement;
  const loading = [area, e, b, ...lists].some(x => x?.getAttribute('aria-busy') === 'true') ||
    D.pending(e) || !!area && [...area.querySelectorAll('[role=progressbar],progress,[aria-busy=true]')].some(D.seen);
  const shown = root => D.clean(root?.innerText || '');
  const elements = D.deepAll(`${D.FIELD},${D.OPTION},[role=alert],[role=dialog]`, e.ownerDocument)
    .filter(D.seen).map(x => [x.tagName, x.id, D.labelOf(x), x.matches(D.OPTION) ? D.optionText(x) : shown(x)]);
  const value = e.isConnected && e.type !== 'password' && typeof e.value === 'string' ? e.value : null;
  return { signature: JSON.stringify([shown(area), lists.map(shown), elements, b.getAttribute('aria-expanded'),
    value, e.checked]), loading, value };
});

// Match Playwright MCP's backend/utils.ts waitForCompletion request classes and caps. The fill tool needs
// the pending count and a semantic DOM observation, which Tab.waitForCompletion doesn't expose. Observe response
// headers so a streaming body can't hold up a field. Keep the watchdog in Node so it also works on a blocked page.
const REACTION_MS = 5000, NAVIGATION_LOAD_MS = 10000, DEFAULT_SETTLE_MS = 500;
const actionMs = tab => tab.context.config?.timeouts?.action || MCP_ACTION_MS;
const REACTION_REQUESTS = new Set(['document', 'stylesheet', 'script', 'xhr', 'fetch']);
function watchReaction(page) {
  const pending = new Set();
  let armed = false, navigation = false, changed = 0, generation = 0;
  const mainNavigation = request => {
    if (!request.isNavigationRequest()) return false;
    // Service worker and early navigation requests can be reported before they have a frame.
    try { return request.frame() === page.mainFrame(); } catch { return false; }
  };
  const requested = request => {
    if (!armed || !REACTION_REQUESTS.has(request.resourceType())) return;
    pending.add(request);
    changed = Date.now();
    if (mainNavigation(request)) navigation = true;
  };
  const answered = request => { if (pending.delete(request)) changed = Date.now(); };
  const response = reply => answered(reply.request());
  const failed = request => {
    if (pending.has(request) && mainNavigation(request)) navigation = false;
    answered(request);
  };
  const load = () => { if (navigation) { navigation = false; changed = Date.now(); } };
  const events = { request: requested, response, requestfailed: failed, load };
  for (const [name, fn] of Object.entries(events)) page.on(name, fn);
  return {
    arm() { armed = true; generation++; },
    get generation() { return generation; },
    get changed() { return changed; },
    get pending() { return pending.size; },
    get navigation() { return navigation; },
    dispose() { for (const [name, fn] of Object.entries(events)) page.off(name, fn); },
  };
}

// Leave the field as a person does: the focus leaves whatever holds it.
function BLUR(e) {
  const active = e.getRootNode().activeElement;
  if (!active || active === e.ownerDocument.body || !active.blur) return false;
  active.blur();
  return true;
}

// A locator for this very element (a CSS path in its frame), checked to point at it; null when it can't be built.
async function pathLocator(h, remaining) {
  const path = await capped(h.evaluate(PATH), 'reading the field path', remaining());
  if (!path) return null;
  const frame = await capped(h.ownerFrame(), 'finding the field frame', remaining());
  const loc = frame?.locator(path);
  return loc && await sameElement(loc, h, remaining()) ? loc : null;
}

function sameElement(locator, handle, ms) {
  return capped(locator.evaluateAll((els, el) => els.length === 1 && els[0] === el && el.isConnected, handle),
    'checking that the selector still points to the same field', ms).catch(() => false);
}

async function pageState(page, self, peers) {
  const own = self ? await self.ownerFrame().catch(() => null) : null;
  const all = { controls: {}, notes: [], options: [], unread: [] };
  for (const fr of page.frames()) {
    const s = await capped(fr !== own ? fr.evaluate(STATE, null) : peers ? fr.evaluate(STATE, peers) : self.evaluate(STATE),
                           'reading the page').catch(() => null);
    if (!s) { all.unread.push('a frame'); continue; }
    for (const [k, v] of Object.entries(s.controls)) all.controls[k in all.controls ? `${k} (frame)` : k] = v;
    all.notes.push(...s.notes); all.options.push(...s.options);
  }
  return all;
}

// The differences between two page states, as phrases; and whether an option list opened and stayed open.
function changes(a, b, ownErrors = []) {
  if (a.unread?.length || b.unread?.length) return { out: ['part of the page could not be read; effects elsewhere are uncertain'], opened: false, unread: true };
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
  if (opened.length) out.push(`a list of options is open: ${opened.length} drawn now (a list may draw only the rows in view): ${list(opened, 12)}`);
  return { out, opened: opened.length > 0 };
}

// A page call that doesn't return in time is an error, not a hang.
// The installed MCP driver's defaultConfig (coreBundle.js) gives an action 5 s. Reads here observe the current
// page, using that bound solely to survive an unresponsive browser. A missing selector isn't waited on.
function capped(p, what, ms = MCP_ACTION_MS) {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what}: no answer from the page in ${ms / 1000}s`)), ms); })])
    .finally(() => clearTimeout(t));
}

// ---- matching an answer to the options on offer ----

// The option that is the answer: the same text; else the one option that fits it, by holding the answer as whole
// words or by being what the answer starts with. Several that fit, in either way, or none: no pick; the reply lists
// them for the model. Several that read as the same text are told apart by their spelling: the one fit that keeps
// fitting the answer at a finer strength is the pick.
function match(want, options, names = {}) {
  const key = o => names[o] ?? o;
  if (!bareName(want)) return { pick: null, close: [] };
  const spelt = (xs, fit) => {
    if (xs.length < 2 || !xs.every(o => sameText(key(o), key(xs[0])))) return null;
    for (const s of ['accent', 'variant']) {
      xs = xs.filter(o => fit(o, s));
      if (xs.length < 2) return xs[0] ?? null;
    }
    return null;
  };
  const exact = options.filter(o => sameText(key(o), want));
  if (exact.length === 1 || (exact.length && new Set(exact).size === 1)) return { pick: exact[0], exact: true, close: [] };
  const exactBy = spelt(exact, (o, s) => sameText(key(o), want, s));
  if (exactBy) return { pick: exactBy, exact: true, close: [] };
  if (exact.length > 1) return { pick: null, close: exact };
  const fit = (o, s) => holds(key(o), want, s) || (leads(want, key(o), s) && bareName(key(o)).length >= 3);
  const fits = options.filter(o => fit(o));
  const fitBy = fits.length === 1 ? fits[0] : spelt(fits, fit);
  if (fitBy) return { pick: fitBy, exact: false, close: fits };
  return { pick: null, close: fits };
}

// An answer naming the heading an option is shown under, "Heading › option" (or "Heading > option"): { head, item }
// when the part before a separator is one of the headings given, else null.
function headed(want, heads) {
  const steps = stepsOf(want);
  for (let k = 1; k < steps.length; k++) {
    const head = steps.slice(0, k).join(' › ');
    if (heads.some(h => h && sameText(h, head))) return { head, item: steps.slice(k).join(' › ') };
  }
  return null;
}
// The reply for an option text shown more than once: under which headings, and how to name one of them.
function shownTwice(text, heads) {
  const named = heads.every(Boolean) && heads.every((h, i) => heads.findIndex(x => sameText(x, h)) === i);
  return `${JSON.stringify(text)} is shown ${heads.length} times` +
    (heads.some(Boolean) ? ` (under ${heads.map(h => JSON.stringify(h)).join(', ')})` : '') + '; picked none' +
    (named ? `; to pick one, give its heading too, as ${heads.map(h => JSON.stringify(`${h} › ${text}`)).join(' or ')}` : '');
}

// A string for one checkbox / radio: true or false when it is a yes or no word, else null (it means something else,
// another option's text perhaps, and must not tick anything).
function yesNo(v) {
  if (typeof v === 'boolean') return v;
  const n = bareName(v).toLowerCase();
  if (/^(true|yes|y|on|1|checked|check|tick|ticked|agree|i agree|accept|i accept|selected|select)$/.test(n) || /^yes\b/.test(n)) return true;
  if (/^(false|no|n|off|0|unchecked|uncheck|untick|unticked|unselected|disagree)$/.test(n) || /^no\b/.test(n)) return false;
  return null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- the procedures ----

// the one element on the page now with this identity (refind.js); null when none or several. A page still
// redrawing is read again while the field has time (more()).
async function theOne(page, id, ms) {
  const found = await capped(ident.lookup(page, id, ms), 'finding the redrawn field', ms).catch(() => []);
  const same = found.filter(x => !ident.differences(id, x.id).length);
  return same.length === 1 ? same[0].h : null;
}

class Field {
  constructor(tab, h, info, refind, ctl) {
    this.tab = tab; this.page = tab.page; this._h = h; this.info = info; this.did = []; this.refind = refind;
    this.ctl = ctl || {};
    this.optionNames = {};
    this.moves = [];
    this.children = [];
    (this.ctl.nodes ??= []).push(this);
    this.ctl.root ??= this;
    const push = this.did.push.bind(this.did);
    this.did.push = (...texts) => {
      this.moves.push(...texts.map(what => ({ verb: /^(typed|opened|picked|selected|ticked|unticked|attached|pressed)\b/.exec(what)?.[1] || 'observed', what, took: true })));
      return push(...texts);
    };
  }
  // a field out of time stops acting: every page call checks this, so no loop keeps going behind later calls
  alive() { if (this.ctl.stopped || !this.left()) throw new Error('stopped: out of time'); }
  left(cap = Infinity, reserve = 0) {
    return Math.max(0, Math.min(cap, (this.ctl.start || Date.now()) + CALL_MS - Date.now() - reserve, this.until ? this.until - Date.now() : Infinity));
  }
  async wait(ms, reserve = 0) {
    this.alive();
    const left = this.left(ms, reserve);
    if (left > 0) await sleep(left);
  }
  // the control's element now: the same one while it is on the page; a page that redraws its form after a change
  // replaces it, then it is found again by its identity (refind.js): the one element with its role, name and heading,
  // else the one with its role and name, else the one its original target points at. Any difference from what it was
  // leaves the answer unproven; either way the reply says it was found again.
  async el() {
    if (await this.connected(this._h)) return this._h;
    // calls made at the same time share one search
    this.finding ??= this.findAgain().finally(() => { this.finding = null; });
    return this.finding;
  }
  connected(handle, ms = this.actionTimeout) {
    return capped(handle.evaluate(e => e.isConnected), 'checking whether the field is still on the page', ms);
  }
  async findAgain() {
    const was = await this.id;
    let h = null, now = null, how = 'its original target';
    if (was) {
      const ms = this.actionTimeout;
      const found = await capped(ident.lookup(this.page, was, ms), 'finding the redrawn field', ms).catch(() => []);
      const here = found.filter(x => !ident.differences(was, x.id).length);
      const one = here.length === 1 ? here[0] : found.length === 1 ? found[0] : null;
      if (one) {
        h = one.h; now = one.id;
        how = `being the only ${ident.shown(here.length === 1 ? was : { ...was, under: '' })} on the page`;
      }
    }
    if (!h && this.refind && (h = await this.refind())) now = await ident.identityOf(this.page, h).catch(() => null);
    if (!h) throw new Error('the field went away (the page replaced it and it could not be found again)');
    const differences = ident.differences(was, now);
    if (differences.length) {
      this.refound ||= differences.join('; ');
      this.did.push(`the page redrew the field; found it again by ${how}, which may be a different question: ${differences.join('; ')}`);
    } else this.did.push(`the page redrew the field; found it again by ${how}`);
    this._h = h;
    this.id = now;
    return h;
  }
  // a new control for this field: its identity is taken at once, while it is on the page
  set h(v) { this._h = v; this.id = ident.identityOf(this.page, v).catch(() => null); }
  async ev(fn, arg) {
    this.alive();
    const start = Date.now();
    const result = await capped((await this.el()).evaluate(fn, arg), 'reading the page', this.actionTimeout);
    this.ctl.pageCallMs = Math.max(this.ctl.pageCallMs || 0, Date.now() - start);
    return result;
  }
  async evh(fn, arg) { this.alive(); return (await capped((await this.el()).evaluateHandle(fn, arg), 'reading the page', this.actionTimeout)).asElement(); }
  // what to act on: the target's own locator while it still points at this control (Playwright's locator actions
  // are the ones MCP uses; Patchright's ElementHandle.selectOption never returned), else the element
  async target() {
    this.alive();
    return this.el();
  }
  get actionTimeout() {
    // Playwright MCP's default actionability timeout. A control may be covered or disabled on a responsive page.
    return Math.max(1, this.left(actionMs(this.tab)));
  }
  beginReaction() {
    this.alive();
    if (this.ctl.reactionNote) throw new Error(this.ctl.reactionNote);
    this.ctl.reaction.arm();
  }
  async react(fn) {
    this.beginReaction();
    return fn();
  }
  async leave() {
    if (this.ctl.reactionNote) return;
    const observed = this.observedReaction === this.ctl.reaction.generation;
    if (!await this.react(() => this.ev(BLUR)) && observed)
      this.observedReaction = this.ctl.reaction.generation;
  }
  async settle() {
    const watch = this.ctl.reaction;
    if (this.ctl.reactionNote || this.observedReaction === watch.generation) return;
    const quiet = this.tab.context.config?.timeouts?.settle ?? DEFAULT_SETTLE_MS;
    const start = Date.now(), signatures = new Set();
    let changed = start, observation, sawNavigation = watch.navigation;
    for (;;) {
      sawNavigation ||= watch.navigation;
      const remaining = this.left(start + (sawNavigation ? NAVIGATION_LOAD_MS : REACTION_MS) - Date.now());
      if (!remaining) break;
      observation = await capped(this._h.evaluate(REACTION, this.q), 'observing the field after input', remaining).catch(() => null);
      if (observation?.value != null && !this.secret) this.lastValue = observation.value;
      const now = Date.now();
      if (observation && !signatures.has(observation.signature)) {
        signatures.add(observation.signature);
        changed = now;
      }
      if (observation && !observation.loading && !watch.pending && !watch.navigation &&
          now - Math.max(changed, watch.changed) >= quiet) {
        this.observedReaction = watch.generation;
        dbg('settled', now - start, 'ms');
        return;
      }
      // Read again from Node so renderer timers don't hold up this call. Repeated states don't restart quiet time.
      await this.wait(Math.min(80, start + (sawNavigation ? NAVIGATION_LOAD_MS : REACTION_MS) - now));
    }
    if (!this.left()) return;
    const seconds = (sawNavigation ? NAVIGATION_LOAD_MS : REACTION_MS) / 1000;
    const facts = [];
    if (watch.navigation) facts.push('the page is still navigating');
    if (watch.pending) facts.push(`${watch.pending} request${watch.pending === 1 ? '' : 's'} still unanswered`);
    if (observation?.loading) facts.push('the area around the field still shows a loading indicator');
    if (!observation) facts.push('the field could not be read');
    if (!facts.length) facts.push('the area around the field was still changing');
    this.ctl.reactionNote = `After ${seconds} s, ${facts.join(' and ')}. Take another snapshot, wait with browser_wait_for, or move on.`;
    dbg(this.ctl.reactionNote);
  }
  // The field as the model's snapshot shows it: Playwright's accessibility tree of the element and of its question
  // box, with the facts the tree has no slot for (notes.js). The one reading fill makes of a field.
  async read({ late = false } = {}) {
    this.ctl.step = 'reading the field back';
    dbg('read');
    const readEnd = Date.now() + this.actionTimeout;
    const remaining = () => Math.max(1, readEnd - Date.now());
    const h = this._h;
    try {
      if (!await this.connected(h, remaining())) return { status: 'gone', error: 'the field was replaced before read-back' };
      const [loc, ql] = await capped(Promise.all([
        pathLocator(h, remaining).catch(() => null),
        this.q ? pathLocator(this.q, remaining).catch(() => null) : null,
      ]), 'finding the field in the accessibility tree', remaining());
      if (loc) this.loc ??= loc;
      this.tab.formwrightTreeRead = true;
      const observe = (fn, arg) => capped(h.evaluate(fn, arg), 'reading the field', remaining());
      const tree = l => capped(l.ariaSnapshotJSON({ mode: 'ai', timeout: remaining() }), 'reading the accessibility tree', remaining());
      const [json, facts, x, question, records, group] = await Promise.all([
        loc ? tree(loc).catch(() => null) : null,
        observe(NOTES, this.info.role || (this.info.kind === 'text' ? 'textbox' : '')),
        observe(inPage(e => {
          const t = o => D.clean(o.text);
          const role = e.getAttribute('role') || (e.tagName === 'TEXTAREA' ? 'textbox' : e.tagName === 'SELECT' ? 'combobox' :
            e.tagName === 'INPUT' ? (e.type === 'checkbox' ? 'checkbox' : e.type === 'radio' ? 'radio' : 'textbox') : '');
          // an on/off box: its state as the page holds it, for a box the page hides from the tree behind a drawn one
          return {
            tag: e.tagName,
            ticked: D.isChoice(e) ? D.checked(e) : null,
            list: e.getAttribute('role') === 'listbox' ? D.listboxItems(e).filter(x => x.on).map(x => x.matchName) : null,
            chosen: e.tagName !== 'SELECT' ? null : [...e.selectedOptions].map(o => {
              const g = o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label.replace(/\s+/g, ' ').trim() : '';
              return g && [...e.options].filter(p => t(p) === t(o)).length > 1 ? `${g} › ${t(o)}` : t(o);
            }),
            domNode: {
              role,
              name: D.labelOf(e),
              text: D.ownValue(e),
              checked: D.isChoice(e) ? D.checked(e) : undefined,
              pressed: D.isToggle(e) ? D.checked(e) : undefined,
              expanded: e.getAttribute('aria-expanded') === 'true',
              invalid: e.getAttribute('aria-invalid') === 'true' || (typeof e.validity === 'object' && !!e.validity && !e.validity.valid),
            },
          };
        })),
        ql ? tree(ql).catch(() => null) : null,
        this.q ? capped(this.q.evaluate(inPage((q, e) => q.isConnected ? D.answerTexts(q, e) : []), h),
          'reading recorded answers', remaining()).catch(() => []) : [],
        this.info.kind === 'group' ? observe(GROUP_ITEMS, null) : null,
      ]);
      if (!await this.connected(h, remaining())) return { status: 'gone', error: 'the field was replaced during read-back' };
      const r = fromTree(json ? oneNode(json) : x.domNode, question, facts, { ...x, label: this.info.label });
      if (!json && x.chosen) {
        r.value = facts.multiselectable ? x.chosen : (x.chosen[0] || '');
        r.selected = x.chosen.map(text => ({ text, how: 'native' }));
      }
      if (x.list) {
        r.selected = x.list.map(text => ({ text, how: 'aria' }));
        r.value = this.info.many ? x.list : x.list[0] || '';
      }
      if (group) {
        r.selected = group.filter(i => i.checked).map(i => ({ text: i.text }));
        r.value = null; r.display = '';
      }
      r.records = records;
      this.lastReading = r;
      dbg('read done');
      return r;
    } catch (e) {
      if (!await this.connected(h, remaining()).catch(() => true))
        return { status: 'gone', error: 'the field was replaced during read-back' };
      const why = String(e?.message || e || '').split('\n')[0].slice(0, 140);
      return { status: 'unread', error: why ? `the browser could not read the current field (${why})` : 'the browser could not read the current field; take another snapshot' };
    }
  }
  async look() { return this.read(); }
  // the page before this field's input: { tab, h, peers, rb0, before }. A radio's whole question is the field
  // (choosing another of its options is this input's own effect); rb0: its own errors before, not caused by it.
  async ctx() {
    const h = await this.el();
    const peers = this.info.kind === 'check' ? await h.evaluateHandle(e => {
      if (e.matches('input[type=radio]') && e.name)
        return [...(e.form || e.getRootNode()).querySelectorAll('input[type=radio]')].filter(r => r.name === e.name);
      const g = e.getAttribute('role') === 'radio' && e.closest('[role=radiogroup]');
      return g ? [g] : [e];
    }).catch(() => null) : null;
    // every element before this field's first move: what appears later and holds its list, it opened
    const [prior, before, rb0] = await Promise.all([this.all().catch(() => null), pageState(this.page, h, peers), this.read()]);
    this.prior = prior;
    const ctx = { tab: this.tab, h, peers, before, rb0 };
    this.context = ctx;
    return ctx;
  }
  // the options on offer to this field: its named list's, else those shown now that weren't before it was opened
  async list(before) {
    const r = await this.ev(ITEMS, { before, prior: this.prior });
    Object.assign(this.optionNames, r.names || {});
    return r;
  }
  optionName(text) { return this.optionNames[text] ?? bareName(text); }
  match(want, options) { return match(want, options, this.optionNames); }
  async items(before) { return (await this.list(before)).texts; }
  // Keys go to whatever holds the focus. They are sent only while it is in this field, an option list or what this
  // field opened (WHERE); focus dropped to nothing is put back once; taken by another control, the field stops there.
  async guard() {
    const where = async () => this.ev(WHERE, this.prior || null).catch(() => this.ev(WHERE, null));
    let w = await where();
    if (w === 'none') { await this.ev(FOCUS).catch(() => false); w = await where(); }
    if (w !== 'ours') throw new Error(`the focus went to ${w === 'none' ? 'nothing' : JSON.stringify(w.slice(6))} ` +
                                      'and stayed there; stopped before sending keys to it');
  }
  // A move is followed by a page read; stop before a later key if focus moved elsewhere.
  async step() {
    this.alive();
    if (this.ctl.reactionNote) throw new Error(this.ctl.reactionNote);
    if (!this.left()) throw new Error('tool call time limit reached');
    if (this.watch) await this.watch();
  }
  // after a move: the fields it drew that were not among `old` (every element before it), lists and what is in them
  // left out (those are options). { one: the field to go on in (the one holding the focus, else the only one),
  // names } or null when it drew none.
  async newFields(old) {
    const r = await (await this.el()).evaluateHandle(inPage((e, old) => {
      const was = new Set(old), doc = e.ownerDocument;
      const fresh = [...doc.querySelectorAll(D.FIELD)].filter(x => !was.has(x) && D.operable(x) && !x.matches(D.LIST) && !x.closest(D.LIST));
      if (!fresh.length) return null;
      const a = e.getRootNode().activeElement || doc.activeElement;
      const focused = fresh.find(x => x === a || x.contains(a));
      return { one: focused || (fresh.length === 1 ? fresh[0] : null),
               names: fresh.slice(0, 8).map(x => D.clean(D.labelOf(x) || x.getAttribute('placeholder') || x.tagName.toLowerCase()).slice(0, 40)) };
    }), old).catch(() => null);
    if (!r || await r.jsonValue().catch(() => null) === null) return null;
    const one = (await r.getProperty('one')).asElement();
    return { one, names: await (await r.getProperty('names')).jsonValue() };
  }
  // every element on the field's page now, to tell what a move made appear from what was there
  async all() {
    this.alive();
    return (await this.el()).evaluateHandle(e => [...e.ownerDocument.querySelectorAll('*')]);
  }
  // after a move: the one element not among `old`, shown, reading exactly `want`, that is no link or submit
  // button. { el, text }; false when new things appeared but none (or several) read it; null when nothing appeared.
  async newText(old, want) {
    const r = await (await this.el()).evaluateHandle(inPage((e, [old, want]) => {
      const was = new Set(old);
      const fresh = [...e.ownerDocument.querySelectorAll('body *')].filter(x => !was.has(x) && D.seen(x));
      if (!fresh.length) return null;
      const hits = fresh.filter(x => D.same(x.innerText, want) && ![...x.children].some(c => D.same(c.innerText, want)) &&
        !x.closest('a[href],button[type=submit],input[type=submit]') &&
        !(x.closest('button') && x.closest('button').form && !x.closest('button').hasAttribute('type')));
      return hits.length === 1 ? hits[0] : false;
    }), [old, want]).catch(() => null);
    const el = r?.asElement();
    if (!el) { const v = await r?.jsonValue().catch(() => null); return v === false ? false : null; }
    return { el, text: await el.evaluate(x => x.innerText.replace(/\s+/g, ' ').trim()).catch(() => String(want)) };
  }
  async key(k) { await this.step(); await this.guard(); await this.react(() => this.page.keyboard.press(k)); }
  async type(text) {
    await this.step();
    const move = { verb: 'typing', what: String(text), took: false };
    this.moves.push(move); this.typed = true;
    await this.guard();
    await this.react(() => this.page.keyboard.type(String(text), human.on ? { budget: this.left() } : {}));
    move.took = true;
  }
  // Escape closes whatever holds the focus: a dialog, a whole form. Pressed only while this field's own list is
  // showing (it says it is expanded, its named list has options, or options appeared since `before`) and the focus
  // is in this field, an option list or what this field opened (WHERE), so it can only close this field's list.
  // Never inside a modal dialog the page draws: a list that lets Escape go on closes the dialog and what it holds;
  // the list is left to close when the field is left. true when pressed.
  async escape(before) {
    const box = await this.ev(inPage(e => {
      const a = e.getRootNode().activeElement || document.activeElement;
      return { expanded: D.popupOwner(e).getAttribute('aria-expanded') === 'true', modal: !!a?.closest?.('[aria-modal=true],dialog[open]') };
    })).catch(() => ({}));
    if (await this.ev(WHERE, this.prior || null).catch(() => this.ev(WHERE, null)).catch(() => null) !== 'ours') return false;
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
  // find: how to find the same element again after a redraw (act)
  async clickEl(el, find = null) {
    this.alive();
    await this.step();
    const unsafe = await el.evaluate(inPage(e => D.submits(e)));
    if (unsafe) throw new Error('this button submits the form; left it for the applicant');
    if (await capped(el.evaluate(DISABLED), 'reading the page').catch(() => false))
      throw new Error(`the page marks ${JSON.stringify(await el.evaluate(e => (e.innerText || e.getAttribute('aria-label') || e.tagName).replace(/\s+/g, ' ').trim().slice(0, 60)).catch(() => 'it'))} disabled; not clicked`);
    // only a person's click: on screen, on top, enabled; never a click fired from a page script
    try { await this.act(el, x => x.click({ timeout: this.actionTimeout }), find, 'clicked'); return 'click'; }
    catch (e) { dbg('click failed:', String(e.message || e).replace(/\s+/g, ' ').slice(0, 1500)); throw new Error(`the click could not be confirmed (${shortWhy(e)}); stopped`); }
  }
  // an action on the field's own control, found again after a redraw by its target and label
  async onField(fn, verb = 'typed') { await this.step(); return this.act(await this.target(), fn, () => this.target(), verb); }
  // One action on one element (a click, typing into it, a tick). A page that redraws as the tool acts replaces the
  // element with a copy that looks the same, and the action fails as "not attached". Then the same element is found
  // again (find: the field by its target and label, an option by its text and heading; else the one element shown
  // with the identity it had, refind.js) and the action is tried once more. When none is found, or the
  // second try fails too, the error says so; an error the action marks with a code of its own is passed on as it is.
  // A locator by the element's role and whole accessible name, as the snapshot engine computes it, follows a redraw
  // during pointer travel; when it does not point at one element, the element itself.
  async liveTarget(el) {
    if (!el.ownerFrame) return el;
    if (this.loc && await sameElement(this.loc, el, this.actionTimeout)) return this.loc;
    const id = await capped(ident.identityOf(this.page, el), 'reading the target identity', this.actionTimeout).catch(() => null);
    if (!id) return el;
    const frame = await capped(el.ownerFrame(), 'finding the target frame', this.actionTimeout).catch(() => null);
    const loc = frame?.getByRole(id.role, { name: id.named, exact: true });
    return loc && await sameElement(loc, el, this.actionTimeout) ? loc : el;
  }
  async act(el, fn, find = null, verb = 'acted') {
    const was = find ? null : await capped(ident.identityOf(this.page, el), 'reading the page').catch(() => null);
    if (await el.evaluate(inPage(e => D.submits(e))).catch(() => false)) throw new Error('this button submits the form; left it for the applicant');
    const move = { verb, what: was?.named || this.info.label || this.info.tag, took: false };
    this.moves.push(move);
    const dispatch = async element => {
      if (element.ownerFrame && !await this.connected(element)) throw new Error('element is detached');
      const target = await this.liveTarget(element);
      if (element.ownerFrame && !await this.connected(element)) throw new Error('element is detached');
      return this.react(() => fn(target));
    };
    try { const result = await dispatch(el); move.took = true; return result; }
    catch (e) {
      if (e.code || !NOT_ATTACHED.test(String(e.message || e))) throw e;
      this.alive();
      dbg('not attached; finding it again:', shortWhy(e));
      let again = null;
      try { again = find ? await find() : was ? await theOne(this.page, was, this.actionTimeout) : null; } catch { }
      if (!again) throw new Error(`the page redrew it as the tool acted (${shortWhy(e)}) and no one element like it is on the page now`);
      try { const r = await dispatch(again); move.took = true; this.did.push('the page redrew what the tool was acting on; found it again and acted once more'); return r; }
      catch (e2) {
        if (e2.code) throw e2;
        throw new Error(`the page redrew it as the tool acted; found it again and tried once more: ${shortWhy(e2)}`);
      }
    }
  }
  async poll(before) {
    this.ctl.step = 'waiting for choices after input';
    await this.settle();
    return this.items(before);
  }
  async open(before) {
    await this.step();
    // a control that won't take the focus gets no keys, only the click
    let items = [];
    if (await this.ev(FOCUS).catch(() => false)) {
      // what the focus alone drew (a popup shown on focus) is the field's own, as what a click draws
      if (this.rebase) { await this.settle(); await this.rebase(); }
      await this.key('ArrowDown');
      items = await this.poll(before);
    }
    if (!this.ctl.reactionNote && !items.length && !(this.prior && await this.newFields(this.prior))) {
      const expanded = await this.ev(inPage(e => D.popupOwner(e).getAttribute('aria-expanded') === 'true'));
      if (!expanded) await this.clickEl(await this.target(), () => this.target());
      items = await this.poll(before);
    }
    if (this.rebase) await this.rebase();
    return items;
  }
  // An open list read to its end: a list that draws only the rows in view, or loads more rows at its end, is scrolled
  // down until a scroll moves nothing and the settled list shows no new rows. A list that won't scroll is walked
  // with arrow keys while its focus moves to new options. Stops once `enough` holds for what it
  // read, or out of time. Every row seen counts, drawn now or not. { items, scrolled, walked, timeUp }
  async readAll(before, items, enough = () => false) {
    items = items.slice();
    const grow = async () => { let n = 0; for (const x of await this.items(before)) if (!items.includes(x)) { items.push(x); n++; } return n; };
    const late = () => this.ctl.reactionNote || !this.left();
    let scrolled = 0, walked = 0;
    for (let i = 0; !enough(items) && items.length && i < 200 && !late(); i++) {
      const moved = await this.react(() => this.ev(SCROLL, false)).catch(() => false);
      await this.settle();
      const n = await grow();
      if (!moved && !n) break;
      scrolled++;
    }
    if (PROBE && !enough(items) && items.length && !scrolled && !late()) {
      const active = () => this.ev(inPage(e => {
        const focused = e.getRootNode().activeElement;
        const id = focused?.getAttribute('aria-activedescendant') || D.popupOwner(e).getAttribute('aria-activedescendant');
        const node = id ? D.byId(e, id) : focused;
        return node && JSON.stringify([node.id, node.getAttribute('role'), D.labelOf(node)]);
      }));
      const visited = new Set([await active()]);
      for (let i = 0; i < 80 && !enough(items) && !late(); i++) {
        await this.key('ArrowDown');
        await this.settle();
        const n = await grow();
        const focused = await active();
        if (!n && visited.has(focused)) break;
        visited.add(focused);
        walked += n;
      }
    }
    return { items, scrolled, walked, timeUp: !!late() && !enough(items) };
  }
  // the element of the item reading `mark` (under `head`) in the open list; a list that draws only the rows in view
  // is scrolled back to its top and down again until it is drawn
  async itemEl(mark, before, head = null) {
    let el = await this.evh(ITEMS, { mark, before, head, prior: this.prior });
    if (el) return el;
    if (await this.react(() => this.ev(SCROLL, true)).catch(() => false)) await this.settle();
    for (let i = 0; !el && i < 200 && !this.ctl.reactionNote; i++) {
      el = await this.evh(ITEMS, { mark, before, head, prior: this.prior });
      if (el || !await this.react(() => this.ev(SCROLL, false)).catch(() => false)) break;
      await this.settle();
    }
    return el;
  }
  async clear() {
    await this.step();
    if (await this.ev(FOCUS).catch(() => false) !== 'clear') return;
    await this.key('ControlOrMeta+a');
    await this.key('Backspace');
  }
  // a list still open or still fading out (another field's, or this one's from a moment ago): close it and wait
  // until it is gone, so its options aren't taken for this field's
  async quiet() {
    if ((await this.items()).length && await this.escape()) await this.settle();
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
  } else if (x.ticked != null && role !== 'button') {
    // the box is not in the tree (the page hides it behind a drawn one): its state as the page holds it
    rb.checked = x.ticked;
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
    const sel = chosen(n).map((t, i) => x.chosen?.[i] && sameText(stepsOf(x.chosen[i]).at(-1), t) ? x.chosen[i] : t);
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
  const texts = [...(rb.selected || []).map(s => s.text), ...(Array.isArray(rb.value) ? rb.value : [rb.value]), rb.display]
    .filter(Boolean).map(bareName);
  if (!bareName(want)) return texts.length || bareName(rb.query) ? 'no' : 'yes';
  // holding the answer as whole words ("India (+91)" for "+91"), never as part of a word ("Female" for "Male")
  if (texts.some(t => sameText(t, want) || holds(t, want))) return 'yes';
  // a search box holding exactly what we typed proves nothing; holding the whole option after we typed only part
  // of it, or nothing, means the widget wrote it there; not knowing what was typed proves nothing either
  if (rb.query != null && sameText(rb.query, want)) return op.typed != null && !sameText(op.typed, want) ? 'yes' : 'unknown';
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
    try { await f.onField(t => t.fill(v, { timeout: f.actionTimeout })); }
    catch (e) { throw new Error(`a ${f.info.type} box takes ${NATIVE[f.info.type]}; ${String(e.message).split('\n')[0].slice(0, 120)}`); }
    await f.settle();
    return { want: v };
  }
  const secret = f.tab.context.lookupSecret(value);
  f.secret = secret.isSecret || f.info.type === 'password';
  // an answer naming a path through a list ("A › B"): the text itself is no answer for the box; free text may hold
  // a ">" of its own
  if (!secret.isSecret && /\s›\s/.test(String(value))) {
    const rb = await f.read();
    return { blocked: 'the answer names a path through a list', path: true };
  }
  f.ctl.step = `checking whether ${f.info.label || 'the field'} has an open list`;
  await f.quiet();
  f.ctl.step = `reading choices offered to ${f.info.label || 'the field'}`;
  const before = await f.items();
  f.moves.push({ verb: 'typing', what: f.secret ? '(secret)' : secret.value });
  f.ctl.step = `typing into ${f.info.label || 'the field'}`;
  try { await f.onField(t => t.fill(secret.value, { timeout: f.actionTimeout })); }
  catch (e) {
    // the page swapped the box mid-typing: find the field again and put the answer in whole, proven by read-back
    if (e.code !== 'TARGET_REPLACED') throw e;
    f.alive();
    try { await f.onField(t => human.nativeFill(t, secret.value, { timeout: f.actionTimeout })); }
    catch (nativeError) {
      if (!/not attached/i.test(nativeError.message || '')) throw nativeError;
      f.alive();
      if (textAgrees(await f.read(), secret.value) !== 'yes') throw nativeError;
      f.did.push('the box was replaced again after the answer went in; the new one holds it');
    }
    f.did.push('the page replaced the box while typing; found the field again and put the answer in whole');
  }
  f.typed = true;
  if (f.ctl.inputNotes?.length) f.did.push(...f.ctl.inputNotes.splice(0));
  f.did.push(f.secret ? (secret.isSecret ? `typed the secret ${value}` : 'typed the password (hidden)') : `typed ${JSON.stringify(value.length > 60 ? value.slice(0, 57) + '...' : value)}`);
  f.ctl.step = `waiting for ${f.info.label || 'the field'} to settle`;
  await f.settle();
  if (f.ctl.reactionNote) return { secret: f.secret, expected: secret.value, typed: String(value), unpicked: true };
  // suggestions the browser draws itself (a datalist): no snapshot or option list shows them, so text that isn't
  // one of them is reported with them
  const sugg = secret.isSecret ? null : await f.ev(e => e.list ? [...e.list.options].map(o => (o.value || o.text || '').trim()).filter(Boolean) : null).catch(() => null);
  if (sugg?.length && !sugg.some(x => sameText(x, value)))
    f.did.push(`${JSON.stringify(value)} is not one of the box's ${sugg.length} suggestions (${sugg.slice(0, 15).map(x => JSON.stringify(x)).join(', ')}${sugg.length > 15 ? ', ...' : ''})`);
  f.ctl.step = `checking choices offered to ${f.info.label || 'the field'}`;
  let pops = await f.items(before);
  if (!pops.length && !secret.isSecret && !NATIVE[f.info.type] && f.info.kind !== 'date') {
    f.ctl.step = `waiting for choices for ${f.info.label || 'the field'}`;
    pops = await f.poll(before);
  }
  // a list opened by typing is reported; whether the typed text counted shows when the box is left (it keeps it or not)
  let doubt = null, unpicked = false, picked = false, searchPick = null, suggestionPick = null, offered = false, opened = false;
  if (pops.length) {
    const m = f.match(value, pops);
    offered = m.close.length > 0 || !!m.pick;
    const twice = (await f.list(before)).twice || {};
    if (m.pick && m.exact && twice[m.pick]) {
      f.did.push(`typing opened a list where ${shownTwice(m.pick, twice[m.pick])}`);
      await f.escape(before);
      doubt = 'offered';
      await f.settle();
    } else if (m.pick) {
      const c = await clickPick(f, before, pops, m.pick);
      if (c.more) { opened = true; unpicked = true; }
      else if (c.pick) { if (!c.already) f.did.push(`picked the suggestion ${JSON.stringify(m.pick)}${m.exact ? '' : ' (closest option)'}`); picked = true; suggestionPick = f.optionName(m.pick); }
    } else {
      // the page offered choices holding the answer and none was taken: a box that keeps the typed text may still
      // want a pick. A list unrelated to the text (a calendar's days) is only reported.
      await f.escape(before);
      const like = m.close.length > 0;
      const shown = `typing opened a list, ${pops.length} shown (${pops.slice(0, 8).map(o => JSON.stringify(o)).join(', ')}${pops.length > 8 ? ', ...' : ''})`;
      f.did.push(`${shown}; ${like ? `${m.close.slice(0, 8).map(o => JSON.stringify(o)).join(', ')} fit the answer; picked none` : 'none of them fits the answer'}; ` +
                 'closed it' + (like ? '; the page may want one of them picked rather than the typed text' : ''));
      if (like) doubt = 'offered';
      unpicked = like;
      await f.settle();
    }
  }
  // a search box runs its search on Enter, as a person would press it; an exact result is taken, others are named.
  // Only outside a form: there Enter can send the whole form.
  // A list that typing already filled with related options is not waiting for a search.
  if (f.info.search && !picked && !offered && !secret.isSecret && !(await f.ev(e => !!e.form).catch(() => true))) {
    await f.onField(t => t.press('Enter', { timeout: f.actionTimeout }));
    const found = await f.poll(before);
    if (f.ctl.reactionNote) return { secret: f.secret, expected: secret.value, typed: String(value), unpicked: true };
    const m = f.match(value, found);
    if (m.pick && m.exact) {
      // proof: the question shows the picked text as a whole item once more than before the click (a box's own
      // text and options still on offer are not part of it; a chip whose name only starts with it is another item)
      const had = await shownIn(f.q, f.optionName(m.pick));
      f.did.push('pressed Enter to search');
      const c = await clickPick(f, before, found, m.pick);
      if (c.more) { opened = true; unpicked = true; }
      else if (c.pick && had != null && (c.already || await shownIn(f.q, f.optionName(m.pick)) > had)) {
        if (!c.already) f.did.push(`picked the result ${JSON.stringify(m.pick)}, now shown in the question`);
        picked = true; unpicked = false; doubt = null; searchPick = { pick: f.optionName(m.pick), had: c.already ? had - 1 : had };
        await f.escape(before);    // a box taking several picks keeps its list open; done with it, close it
        await f.settle();
      } else if (c.pick) f.did.push(`clicked the result ${JSON.stringify(m.pick)}, but the question does not show it taken`);
    }
    else if (found.length) {
      f.did.push(`pressed Enter to search; ${found.length} results shown, none exactly the answer (${found.slice(0, 15).map(o => JSON.stringify(o)).join(', ')}${found.length > 15 ? ', ...' : ''}); to take one, give its text exactly`);
      await f.escape(before);
      await f.settle();
    } else { f.did.push('pressed Enter to search; no results showed'); if (!pops.length) f.emptySearch = true; }
  }
  if (f.info.search && !picked) { f.did.push('the box calls itself a search box, so what it holds may only be a search'); doubt = doubt || 'search'; unpicked = true; }
  return { secret: f.secret, expected: secret.value, typed: String(value), unpicked, more: opened, pick: picked ? (searchPick?.pick || suggestionPick || value) : null, searchPick };
}

// How many times the question shows `text` as a whole item (word-bounded, so "Java" is not counted in "JavaScript"),
// leaving out options still on offer in it; null when there is no question to read. Each shown piece of text counts
// apart, so two items drawn side by side don't run together.
async function shownIn(q, text, outside = false) {
  if (!q) return null;
  return q.evaluate(SHOWN_IN, outside ? { text, outside } : text).catch(() => null);
}

const SHOWN_IN = inPage((q, arg) => {
  // outside: count only text outside any option list (a list's own heading row names a level, not a choice)
  const { text, outside } = typeof arg === 'object' && arg ? arg : { text: arg, outside: false };
  if (!D.bareName(text)) return 0;
  const parts = [];
  for (const walk = document.createTreeWalker(q, NodeFilter.SHOW_TEXT); walk.nextNode();) {
    const p = walk.currentNode.parentElement;
    if (p && D.seen(p) && !p.closest('[role=option]:not([aria-selected=true])') && !(outside && p.closest(D.LIST))) parts.push(walk.currentNode.nodeValue);
  }
  return D.timesHeld(parts.join(' '), text);
});

// One part of a segmented date: such widgets keep their own cursor, move it only on a
// real press and reset it when the focus enters the group, so focusing the box types into the wrong part; and a value
// written without keys (fill) is not taken. So: press where the part is drawn (on whatever layer shows it), empty it
// with Backspace (stopping once empty: one more moves to the previous part), type the digits as keys, then leave it
// so the widget settles, and read it back.
function dateKey(value) {
  const iso = nativeValue('date', value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const d = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(+d) && d.toISOString().slice(0, 10) === iso ? iso : null;
  }
  if (!/[a-z]/i.test(String(value)) || !/\b\d{4}\b/.test(String(value))) return null;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// The dates a written date can be. Numbers alone: a number past 12 is the day; else the order the field states
// (order: 'dmy' | 'mdy'); else both readings. None when it is no date the tool reads.
function dateKeys(value, order = null) {
  const m = String(value ?? '').trim().match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (!m) { const k = dateKey(value); return k ? [k] : []; }
  const dmy = dateKey(`${m[1]}/${m[2]}/${m[3]}`), mdy = dateKey(`${m[2]}/${m[1]}/${m[3]}`);
  const fixed = +m[1] > 12 ? 'dmy' : +m[2] > 12 ? 'mdy' : +m[1] === +m[2] ? 'dmy' : order;
  return (fixed === 'dmy' ? [dmy] : fixed === 'mdy' ? [mdy] : [dmy, mdy]).filter(Boolean);
}

// The date an answer names: read in the order the field states, or that a number past 12 fixes; when neither
// decides, day first.
function answerDate(value, order = null) {
  const keys = dateKeys(value, order);
  return keys.length === 1 ? keys[0] : dateKey(value);
}

// A date box's text: its value, the typed text of a search-type box, or what a box that opens a calendar shows.
function heldDate(rb) {
  return rb.value || rb.query || rb.display || '';
}

// Type a complete date first; if leaving drops it, or the box takes no typing, follow the calendar it opens.
async function fillDate(f, value) {
  const order = await f.ev(inPage(e => D.dateOrder(e))).catch(() => null);
  const iso = answerDate(value, order);
  // an answer that names no whole date (a month, a year): the box is filled as what its marks say it is otherwise
  if (!iso) return await f.ev(inPage(e => D.marksList(e))).catch(() => false) ? fillChoice(f, value) : fillText(f, String(value));
  if (f.info.typeable === false) {
    f.did.push('the box takes no typing; opened its calendar');
    return followCalendar(f, iso, { order });
  }
  const before = await f.items();
  await fillText(f, String(value));
  f.did.push(`typed the whole date ${JSON.stringify(value)}`);
  if ((await f.items()).length) {
    if (!await f.escape(before)) await f.key('Tab');
    await f.settle();
  }
  await f.leave();
  await f.settle();
  const rb = await f.read();
  const held = heldDate(rb);
  if (dateKeys(held, order).includes(iso)) return { date: iso, typed: String(value), order };
  f.did.push(held ? `the box holds ${JSON.stringify(String(held))} after leaving, which the tool does not read as that date; followed its calendar`
                  : 'the box did not keep that date after leaving; followed its calendar');
  return followCalendar(f, iso, { order, typed: String(value) });
}

// Open the box's calendar with a click and walk it to the date: a day named as that date is pressed; else the
// calendar's own month and year lists are set, or its previous / next controls pressed, until it shows that month,
// and its day is pressed. What the click drew is the field's own (rebase). Stops when a move changes nothing.
async function followCalendar(f, iso, claim) {
  await f.clickEl(await f.target(), () => f.target());
  await f.settle();
  if (f.rebase) await f.rebase();
  const want = { y: +iso.slice(0, 4), m: +iso.slice(5, 7) - 1, d: +iso.slice(8, 10) };
  const visited = new Set();
  let view = null;
  while (f.left() > 0 && !f.ctl.reactionNote) {
    const items = await f.ev(inPage((e, old) => D.calendarState(e, old)), f.prior);
    view = items.some(x => x.iso) ? null : await f.ev(inPage((e, old) => D.calendarView(e, old)), f.prior);
    const panel = JSON.stringify([items, view]);
    if (visited.has(panel)) break;
    visited.add(panel);
    if (view) {
      const move = calendarMove(view, want);
      if (!move) break;
      const find = () => f.evh(inPage((e, arg) => D.calendarControl(e, arg)), [f.prior, move.control]);
      const el = await find();
      if (!el) break;
      if (move.option != null) {
        await f.act(el, t => t.selectOption({ index: move.option }, { timeout: f.actionTimeout }), find, 'chose');
        f.did.push(`chose ${JSON.stringify(move.say)} in the calendar's ${move.control} list`);
      } else {
        await f.clickEl(el, find);
        if (move.day) { f.did.push(`picked day ${want.d} of the calendar's ${move.say}`); return { ...claim, date: iso, viaCalendar: true }; }
        f.did.push(`pressed the calendar's ${JSON.stringify(move.say)}`);
      }
      await f.settle();
      continue;
    }
    const day = items.find(x => x.iso === iso);
    let choice = day;
    if (!choice) {
      const current = items.find(x => x.iso)?.iso;
      if (!current) break;
      const month = x => +x.slice(0, 4) * 12 + +x.slice(5, 7);
      const diff = month(iso) - month(current);
      if (!diff) break;
      const direction = diff > 0 ? 'next' : 'previous';
      choice = items.find(x => new RegExp(direction + '.*' + (Math.abs(diff) >= 12 ? 'year' : 'month'), 'i').test(x.name)) ||
        items.find(x => new RegExp(direction + '.*month', 'i').test(x.name));
      if (!choice) break;
    }
    const find = () => f.evh(inPage((e, arg) => D.calendarItem(e, arg)), [f.prior, choice]);
    const el = await find();
    if (!el) break;
    await f.clickEl(el, find);
    if (day) { f.did.push(`picked calendar date ${JSON.stringify(day.name)}`); return { ...claim, date: iso, viaCalendar: true }; }
    f.did.push(`pressed the calendar's ${JSON.stringify(choice.name)}`);
    await f.settle();
  }
  if (view) f.did.push(`the calendar shows ${view.m >= 0 ? MONTH_NAMES[view.m] + ' ' : ''}${view.y > 0 ? view.y : ''}`.trim() +
                       (view.y === want.y && view.m === want.m ? `; day ${want.d} is not among its days` : '; no move of its own reaches the answer\'s month'));
  else f.did.push('no calendar the tool can read opened, or it reached no day named as that date');
  return { ...claim, date: iso };
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// The next move in a calendar read as `view` (D.calendarView) towards `want` {y, m (0-11), d}: its year list first
// (the year it offers closest to the answer's), then its month list, else previous / next by month; the day once it
// shows the month. null when no move gets closer.
function calendarMove(view, want) {
  if (view.y === want.y && view.m === want.m)
    return view.days.includes(want.d) ? { control: want.d, day: true, say: `${MONTH_NAMES[want.m]} ${want.y}` } : null;
  if (view.years && view.y !== want.y) {
    const best = view.years.reduce((b, y, i) => Math.abs(y - want.y) < Math.abs(view.years[b] - want.y) ? i : b, 0);
    if (view.years[best] !== view.y) return { control: 'year', option: best, say: String(view.years[best]) };
  }
  if (view.months && view.m !== want.m && (view.y === want.y || !(view.y > 0) || (!view.prev && !view.next))) {
    const i = view.months.indexOf(want.m);
    if (i >= 0) return { control: 'month', option: i, say: MONTH_NAMES[want.m] };
  }
  if (!(view.y > 0) || view.m < 0) return null;
  const diff = (want.y * 12 + want.m) - (view.y * 12 + view.m);
  const control = diff > 0 ? 'next' : 'prev';
  return view[control] ? { control, say: diff > 0 ? 'next month' : 'previous month' } : null;
}

async function fillDatePart(f, value) {
  const want = value.replace(/\D/g, '');
  if (!want) throw new Error(`a ${f.info.label || 'date'} part takes digits; ${JSON.stringify(value)} has none`);
  const page = f.page, el = await f.el();
  const held = async () => String(await el.evaluate(e => e.value || e.getAttribute('aria-valuenow') || '').catch(() => '')).replace(/\D/g, '');
  await el.scrollIntoViewIfNeeded({ timeout: f.actionTimeout }).catch(() => {});
  const box = await el.boundingBox();
  f.beginReaction();
  if (box && human.on) await human.clickPoint(page, box.x + box.width / 2, box.y + box.height / 2);
  else if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  else await el.focus();
  for (let i = 0; i < 5 && await held(); i++) await page.keyboard.press('Backspace');
  await page.keyboard.type(want);
  f.did.push(`a date part: pressed it where it is drawn, emptied it, typed ${want} as keys`);
  await f.leave().catch(() => {});
  await f.settle();
  return { digits: want };
}

// A text box agrees when it holds the answer; a number the page reformatted (spaces, dashes, a country code put
// in front) still agrees when its digits are the answer's.
function textAgrees(rb, value) {
  if (/^https?:\/\//i.test(String(value)) && typeof rb.value === 'string' && rb.value) {
    try {
      const asked = new URL(String(value));
      const shown = new URL(/^[a-z]+:\/\//i.test(rb.value) ? rb.value : asked.protocol + '//' + rb.value);
      const host = u => u.hostname.replace(/^www\./i, '').toLowerCase();
      if (asked.protocol === shown.protocol && host(asked) === host(shown) && asked.port === shown.port &&
          asked.pathname === shown.pathname && asked.search === shown.search && asked.hash === shown.hash &&
          asked.username === shown.username && asked.password === shown.password) return 'yes';
    } catch { }
  }
  if (sameText(rb.value, value)) return 'yes';
  const d = s => String(s ?? '').replace(/\D/g, '');
  const w = d(value), h = d(rb.value);
  if (w.length >= 6 && /^[\d\s()+.\-]+$/.test(String(value).trim()) && h.endsWith(w) && h.length - w.length <= 3) return 'yes';
  return rb.status === 'read' ? 'no' : 'unknown';
}

async function fillCheck(f, value) {
  const radio = f.info.type === 'radio' || f.info.role === 'radio' || f.info.role === 'menuitemradio';
  const ownText = t => typeof value === 'string' && t && sameText(value, t);
  // its own text: the same, or holding the answer as whole words ("I consent" for "I consent to the terms")
  let own = ownText(f.info.label) || (!radio && typeof value === 'string' && !/\b(no|not|false|off|unchecked)\b/i.test(value) && !!f.info.label && !!match(value, [f.info.label]).pick);
  if (!own && radio && typeof value === 'string') {
    // a radio given an option's text: that option of the same question (it may be this one, or another)
    const opts = (await f.ev(RADIO_OPTIONS, null)).filter(Boolean);
    const m = match(value, opts);
    if (m.pick) {
      const el = await f.evh(RADIO_OPTIONS, m.pick);
      if (el && !await el.evaluate((e, me) => e === me, await f.el())) {
        f.did.push(`${JSON.stringify(value)} is another option of this radio's question: worked on ${JSON.stringify(m.pick)} instead`);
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
    return { blocked: f.did.at(-1) };
  }
  const want = own || yn;
  let rb = await f.read();
  if (await f.ev(DISABLED)) {          // the option chosen for it may be another one, which the page has turned off
    f.did.push(`the page marks ${JSON.stringify(f.info.label)} disabled; touched nothing`);
    return { blocked: f.did.at(-1), want };
  }
  if (radio && !want) {
    // a radio is unticked only by choosing another option of its group: leaving it alone proves nothing
    f.did.push(`${JSON.stringify(value)} for one radio option ${JSON.stringify(f.info.label)}: a radio can't be unticked; ` +
               `give the group with the option's text, or this option with true`);
    return { blocked: f.did.at(-1), uncertain: !rb.checked, want };
  }
  if (rb.checked === want) { f.did.push(`already ${want ? 'ticked' : 'not ticked'}`); return { want }; }
  // A box with no area cannot be clicked. Go directly to the visible label instead of waiting on actionability.
  if (!f.info.toggle && await f.ev(e => {
    const rect = e.getBoundingClientRect();
    return !rect.width || !rect.height;
  })) {
    const how = await tickByScreen(f, await f.el(), radio);
    return how.ok ? { want, clicked: true } : { blocked: how.why, uncertain: radio, want };
  }
  if (f.info.toggle) {
    // a toggle button flips on each press: one click, then its own pressed state says where it is
    await f.clickEl(await f.target(), () => f.target());
    f.did.push(`pressed it to turn it ${want ? 'on' : 'off'}`);
  } else try { await f.onField(t => t.setChecked(want, { timeout: f.actionTimeout })); f.did.push(want ? 'ticked it' : 'unticked it'); }
  catch (e) {
    f.did.push(`tried to ${want ? 'tick' : 'untick'} it: ${shortWhy(e)}`);
    await f.settle();
    if ((await f.read()).checked === want) return { want, clicked: true };
    // the real box hidden behind a styled stand-in: a person clicks what is drawn, its label, else what is drawn
    // where a radio is
    const how = await tickByScreen(f, await f.el(), radio);
    if (!how.ok) return { blocked: how.why, uncertain: radio, want };
    return { want, clicked: true };
  }
  await f.settle();
  rb = await f.read();
  return { want };
}

// After the box's own tick failed: its label, then for a radio what is drawn at its own place. { ok } or { why }.
async function tickByScreen(f, el, radio) {
  const lab = await clickLabel(f, el);
  if (lab.ok) { f.did.push('clicked its label'); return lab; }
  f.did.push(`did not click its label: ${lab.why}`);
  if (!radio) return { why: 'neither the box nor its label could be clicked' };
  const at = await clickAtPlace(f, el);
  if (at.ok) { f.did.push(`clicked what is drawn at its place (${at.what})`); return at; }
  f.did.push(`did not click at its place: ${at.why}`);
  return { why: 'neither the radio, its label nor what is drawn at its place could be clicked' };
}

// What is drawn at the box's own centre, clicked when it is part of the same question and nothing else a click acts
// on (a link, a button, another field). { ok, what } or { why }.
async function clickAtPlace(f, el) {
  await el.scrollIntoViewIfNeeded({ timeout: f.actionTimeout }).catch(() => {});
  const r = await el.evaluateHandle(inPage((e, q) => {
    const b = e.getBoundingClientRect();
    if (!b.width || !b.height) return { why: 'it takes no space on screen' };
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    const hit = (e.getRootNode().elementFromPoint ? e.getRootNode() : document).elementFromPoint(x, y);
    if (!hit) return { why: 'nothing is drawn there' };
    const what = D.clean(`${hit.tagName.toLowerCase()} ${D.labelOf(hit) || hit.innerText || ''}`).slice(0, 60);
    if (hit === e) return { why: 'the box itself is drawn there' };
    const scope = e.closest(D.GROUP) || q || e.parentElement;
    if (!scope?.contains(hit)) return { why: `what is drawn there (${what}) is outside its question` };
    const o = hit.closest(D.ACTS);
    const kind = o && (o.getAttribute('role') || { A: 'link', BUTTON: 'button' }[o.tagName] || 'field');
    if (o && o !== e) return { why: `what is drawn there is a ${kind} (${what}), which a click would act on; not clicked` };
    const h = hit.getBoundingClientRect();
    return { hit, x: x - h.left, y: y - h.top, what };
  }), f.q).catch(e => null);
  if (!r) return { why: 'what is drawn there could not be read' };
  const why = await (await r.getProperty('why')).jsonValue();
  if (why) return { why };
  const hit = (await r.getProperty('hit')).asElement();
  const [x, y, what] = await Promise.all(['x', 'y', 'what'].map(async k => (await r.getProperty(k)).jsonValue()));
  try { await f.act(hit, t => t.click({ timeout: f.actionTimeout, position: { x, y } }), null, 'clicked'); }
  catch (e) { return { why: `the click on it failed (${shortWhy(e)})` }; }
  await f.settle();
  return { ok: true, what };
}

// The first line of a Playwright failure: why the action didn't happen (covered, hidden, disabled, timed out).
function shortWhy(e) {
  return String(e?.message || e).split('\n').find(l => l.trim() && !/^\s*(Call log|=+)/.test(l))?.trim().slice(0, 160) || 'failed';
}

// Click a box's visible label, a person's way of ticking a box drawn over by its own styling. { ok } or { why }.
async function clickLabel(f, el) {
  const labels = await el.evaluate(e => (e.labels || []).length).catch(() => 0);
  if (!labels) return { why: 'it has no label' };
  const lab = (await el.evaluateHandle(e => [...(e.labels || [])].find(l => {
    const r = l.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(l).visibility !== 'hidden';
  }) || null).catch(() => null))?.asElement();
  if (!lab) return { why: 'its label is not shown' };
  // A label may hold links or buttons (a notice, terms): a click on them opens those, not the box. The click goes to
  // a point of the label's own text that nothing else covers; a label with no such point is not clicked.
  await lab.scrollIntoViewIfNeeded({ timeout: f.actionTimeout }).catch(() => {});
  const at = await lab.evaluate(inPage(l => {
    // what else in the label a click would act on: anything but an on/off box (the label's own box)
    const other = n => { const o = n.closest(D.ACTS); return o && l.contains(o) && !D.isChoice(o) ? o : null; };
    const R = l.getBoundingClientRect();
    const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      if (!n.textContent.trim() || other(n.parentElement)) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      for (const b of r.getClientRects()) {
        if (b.width < 2 || b.height < 2) continue;
        const x = b.left + Math.min(b.width / 2, 8), y = b.top + b.height / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit && l.contains(hit) && !other(hit)) return { x: x - R.left, y: y - R.top };
      }
    }
    return null;
  })).catch(() => null);
  if (!at) return { why: "found no point on its label's text a click reaches without hitting a link, a button or something drawn over it" };
  try { await f.react(() => lab.click({ timeout: f.actionTimeout, position: at })); } catch (e) { return { why: `the click on its label failed (${shortWhy(e)})` }; }
  await f.settle();
  return { ok: true };
}

async function fillGroup(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  const shape = await f.ev(GROUP_QUESTIONS);
  if (shape.several) {
    // a section, not one question: an answer can't say which of its questions it is for
    f.did.push(`it holds several questions (${shape.list.slice(0, 6).map(q => JSON.stringify(q.slice(0, 60))).join(', ')}); ` +
               'touched nothing: give each question\'s own group, or each box on its own');
    return { blocked: f.did.at(-1) };
  }
  const items = await f.ev(GROUP_ITEMS, null);
  if (!items.length) {
    // its choices went away since the tool looked (the page redrew it)
    f.did.push('the tool found no choices in it any more (the page may have redrawn it); touched nothing');
    return { blocked: f.did.at(-1) };
  }
  const texts = items.map(i => i.text);
  const misses = [];
  for (const w of wants) {
    const m = f.match(w, texts);
    if (!m.pick) { misses.push(w); continue; }
    const el = await f.evh(GROUP_ITEMS, m.pick);
    const it = items.find(i => i.text === m.pick);
    if (it.checked) { f.did.push(`${JSON.stringify(m.pick)} already chosen`); continue; }
    if (it.off) { misses.push(w); f.did.push(`the page marks ${JSON.stringify(m.pick)} disabled; not chosen`); continue; }
    // an on/off button is pressed; a box or radio is ticked, through its label when the box itself is covered
    const again = () => f.evh(GROUP_ITEMS, m.pick);
    if (it.toggle) try { await f.clickEl(el, again); } catch (e) { misses.push(w); f.did.push(`${JSON.stringify(m.pick)}: ${String(e.message || e).split('\n')[0]}`); continue; }
    else try { await f.act(el, x => x.check({ timeout: f.actionTimeout }), again); }
    catch (e) {
      f.did.push(`tried to choose ${JSON.stringify(m.pick)}: ${shortWhy(e)}`);
      if (!(await tickByScreen(f, el, !f.info.many)).ok) { misses.push(w); f.did.push(`${JSON.stringify(m.pick)} not chosen`); continue; }
    }
    f.did.push(`${it.toggle ? 'pressed' : 'chose'} ${JSON.stringify(m.pick)}`);
    await f.settle();
  }
  if (f.info.many) {          // a checkbox group: the answer is the whole set; untick what isn't in it
    const now = await f.ev(GROUP_ITEMS, null);
    for (const it of now.filter(i => i.checked && !wants.some(w => f.match(w, [i.text]).pick))) {
      if (it.off) { f.did.push(`${JSON.stringify(it.text)} is ticked and disabled; left it`); continue; }
      const el = await f.evh(GROUP_ITEMS, it.text);
      const again = () => f.evh(GROUP_ITEMS, it.text);
      if (it.toggle) try { await f.clickEl(el, again); } catch (e) { f.did.push(`${JSON.stringify(it.text)}: ${String(e.message || e).split('\n')[0]}; left it`); continue; }
      else try { await f.act(el, x => x.uncheck({ timeout: f.actionTimeout }), again); }
      catch (e) {
        f.did.push(`tried to untick ${JSON.stringify(it.text)}: ${shortWhy(e)}`);
        if (!(await tickByScreen(f, el, false)).ok) { f.did.push(`${JSON.stringify(it.text)} left as it was`); continue; }
      }
      f.did.push(`unticked ${JSON.stringify(it.text)}`);
    }
  }
  if (misses.length) f.did.push(`no choice for ${misses.map(m => JSON.stringify(m)).join(', ')} among ${texts.map(t => JSON.stringify(t)).join(', ')}`);
  return { wants, blocked: misses.length ? 'some requested choices were unavailable' : null };
}

async function fillSelect(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  const picks = [], misses = [];
  const opts0 = f.info.options, heads0 = f.info.heads;
  for (const w of wants) {
    const m = f.match(w, opts0.filter(Boolean));
    // named with its heading: the option under that heading (picked by its place, its text being shown elsewhere too)
    const h = !(m.pick && m.exact) && headed(w, heads0);
    if (h) {
      const ks = opts0.map((o, k) => k).filter(k => sameText(heads0[k], h.head));
      const mh = f.match(h.item, ks.map(k => opts0[k]).filter(Boolean));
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
    const field = async () => f.loc || await f.el();
    await f.act(await field(), t => t.selectOption(picks.map(p => p.opt), { timeout: f.actionTimeout }), field);
    dbg('selected');
    f.did.push(`selected ${picks.map(p => JSON.stringify(p.text)).join(', ')}`);
    await f.settle();
  }
  return { wants, picked: picks.map(p => p.text), blocked: misses.length || !picks.length ? 'no unique option for every answer' : null };
}

// A list of options shown on the page (ARIA listbox): click each wanted option that isn't selected, and in a
// multi-select list each selected one that isn't wanted.
async function fillListbox(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  // each option by its name: its text, or "Heading › text" when the text is shown more than once under headings
  const OPTS = inPage((e, mark) => {
    const all = D.listboxItems(e);
    if (mark != null) return all.find(x => x.name === mark)?.o || null;
    return all.map(({ name, matchName, text, head, on }) => ({ name, matchName, text, head, on }));
  });
  const items = await f.ev(OPTS, null);
  Object.assign(f.optionNames, Object.fromEntries(items.map(i => [i.name, i.matchName])));
  const texts = items.map(i => i.name), misses = [], twice = [];
  const click = async t => { const el = await f.evh(OPTS, t); if (el) { await f.clickEl(el, () => f.evh(OPTS, t)); await f.settle(); } };
  for (const w of wants) {
    const m = f.match(w, texts);
    // a text shown more than once: none picked blind (several options carry the same name, or only their text fits)
    const same = items.filter(i => m.pick ? i.name === m.pick : sameText(i.text, w));
    if (same.length > 1) { twice.push(w); f.did.push(shownTwice(same[0].text, same.map(i => i.head))); continue; }
    if (!m.pick) { misses.push(w); continue; }
    if (items.find(i => i.name === m.pick).on) { f.did.push(`${JSON.stringify(m.pick)} already chosen`); continue; }
    await click(m.pick); f.did.push(`chose ${JSON.stringify(m.pick)}`);
  }
  if (f.info.many)
    for (const it of (await f.ev(OPTS, null)).filter(i => i.on && !wants.some(w => f.match(w, [i.name]).pick))) {
      await click(it.name); f.did.push(`unchose ${JSON.stringify(it.name)}`);
    }
  if (misses.length) f.did.push(`no option for ${misses.map(m => JSON.stringify(m)).join(', ')} (options: ${texts.slice(0, 20).map(t => JSON.stringify(t)).join(', ')})`);
  return { wants, blocked: misses.length || twice.length ? 'no unique option for every answer' : null };
}

async function fillFile(f, value) {
  const paths = Array.isArray(value) ? value : [String(value)];
  await f.onField(t => t.setInputFiles(paths, { timeout: f.actionTimeout }));
  f.did.push(`attached ${paths.map(p => JSON.stringify(p.split(/[\\/]/).pop())).join(', ')}`);
  await f.settle();
  return { files: paths.map(p => p.split(/[\\/]/).pop()) };
}

// A slider: a native range box is set directly; an ARIA slider (or a range box that refused) is moved with the
// arrow keys as a keyboard user would (ARIA slider pattern), reading its value after every press.
async function fillSlider(f, value) {
  const want = parseFloat(String(value).replace(/[^\d.-]/g, ''));
  let rb = await f.read();
  const now = () => parseFloat(String(Array.isArray(rb.value) ? rb.value[0] : rb.value).replace(/[^\d.-]/g, ''));
  if (isNaN(want)) { f.did.push(`${JSON.stringify(value)} is not a number`); return { blocked: f.did.at(-1) }; }
  if (f.info.tag === 'input') {
    try { await f.onField(t => t.fill(String(want), { timeout: f.actionTimeout })); f.did.push(`set it to ${want}`); await f.settle(); }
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
  return { number: want };
}

// the options a step showed, by name (the first n), so a reply cut off at any step still says what was on offer
const seen = (xs, n = 12) => !xs.length ? 'none shown' :
  `${xs.length} shown (${xs.slice(0, n).map(x => JSON.stringify(x)).join(', ')}${xs.length > n ? ', ...' : ''})`;


// After a click on an option: the list now holding items it did not hold before the click, and the question not
// showing the option more than before, means the click opened another level and chose nothing. That level is read
// to its end and named in full, with how to pick in it; then closed. Its items, or null when the click opened nothing.
async function openedMore(f, before, prior, pick, path = [], had = null) {
  const now = await f.items(before);
  if (!now.some(x => !prior.includes(x))) return null;
  if (had != null && (await shownIn(f.q, pick, true)) > had) return null;
  const all = await f.readAll(before, now);
  const name = [...path, bareName(pick)].join(' › ');
  const N = 200;
  f.did.push(`${JSON.stringify(pick)} is not an answer itself: a click on it opened a list, ${all.items.length} shown` +
             `${all.timeUp ? ' (stopped by time before its end)' : ''}: ${all.items.slice(0, N).map(x => JSON.stringify(x)).join(', ')}` +
             `${all.items.length > N ? ', ...' : ''}; the question does not show it as chosen; to pick one, give "${name} › <option>"`);
  await f.escape(before);
  await f.settle();
  return all.items;
}

// A click on one item of an open list, the one move that chooses. Never on an item already chosen in a list taking
// several picks (a click there undoes it). A click that opened another level chose nothing: that level is named
// (openedMore). { pick, head } when it chose; { already } when it was chosen before; { more } when it opened a level;
// { gone } when the item went away first.
async function clickPick(f, before, items, pick, head = null, path = [], hovered = null) {
  const el = await f.itemEl(pick, before, head);
  if (!el) { f.did.push(`option ${JSON.stringify(pick)} went away before it could be clicked`); return { gone: true }; }
  if (hovered) {
    // shown only while the item holding it is hovered: brought into view first, so the click scrolls nothing and the
    // pointer can't land on another item on its way; then the holder is hovered again
    await el.scrollIntoViewIfNeeded({ timeout: f.actionTimeout }).catch(() => {});
    await f.react(() => hovered.hover({ timeout: f.actionTimeout })).catch(() => {});
    await f.settle();
  }
  if (await el.evaluate(o => (o.getAttribute('aria-selected') === 'true' || o.getAttribute('aria-checked') === 'true' ||
      !!o.querySelector('input[type=checkbox]:checked')) &&
      !!(o.closest('[aria-multiselectable=true]') || o.getAttribute('role') === 'menuitemcheckbox' || o.querySelector('input[type=checkbox]'))).catch(() => false)) {
    f.did.push(`${JSON.stringify(head ? `${head} › ${pick}` : pick)} is already chosen in the list; not clicked (a click would undo it)`);
    return { pick, head, already: true };
  }
  const had = await shownIn(f.q, pick, true);
  await f.clickEl(el, () => f.itemEl(pick, before, head));
  await f.settle();
  const stillHere = await f._h.evaluate(e => e.isConnected).catch(() => false);
  if (!stillHere) return { pick, head, closed: true };
  const more = await openedMore(f, before, items, pick, path, had);
  return more ? { more } : { pick, head };
}

// One open level of a list and what is left of the answer. The answer's steps: "A › B › C" names, at each step but
// the last, an item that opens the next level. The level is read to its end (or until what is wanted shows), then:
// the answer (or its last step) found here is picked; else the first step is opened (hovered first: a click may
// choose the item itself; clicked when hovering showed nothing new) and the level it opened is this same walk with
// the rest of the steps. opener: how this level was reached, named in the reply once the level is read.
// { pick, head, path, more, listed }
async function inLevel(f, before, items, want, steps, path = [], opener = null, hovered = null) {
  const last = steps[steps.length - 1], isPath = path.length + steps.length > 1;
  // a named answer is the whole text exactly or its last step's option; never an option the whole text merely starts
  // with (a step or the item that holds it)
  const whole = xs => { const m = f.match(want, xs); return isPath && !m.exact ? { pick: null, close: [] } : m; };
  const exactly = xs => !!(f.match(want, xs).exact || f.match(last, xs).exact);
  // the answer is on this level: exactly; a closer fit only on the last level of a path, or for a plain answer
  const fits = xs => isPath ? exactly(xs) || (steps.length === 1 && !!f.match(last, xs).pick) : !!f.match(want, xs).pick;
  // read on until the answer shows exactly (a plain answer: until one option fits), or the next step does
  const enough = xs => (isPath ? exactly(xs) : fits(xs)) || (steps.length > 1 && !!f.match(steps[0], xs).exact);
  const r = await f.readAll(before, items, enough);
  items = r.items;
  if (opener) f.did.push(`${opener.how} ${JSON.stringify(opener.name)}: ${seen(items, 25)}${r.timeUp ? ', stopped by time before its end' : ''}`);
  else {
    if (r.scrolled || r.timeUp) f.did.push(`scrolled the list: ${items.length} shown in all${r.timeUp ? ', stopped by time before its end' : ''}: ${seen(items, 25)}`);
    if (r.walked) f.did.push(`walked the list with the arrow keys: ${items.length} shown in all: ${seen(items, 25)}`);
  }
  if (!fits(items) && steps.length > 1 && items.length) {
    const hm = f.match(steps[0], items);
    const el = hm.pick && hm.exact ? await f.itemEl(hm.pick, before) : null;
    if (el) {
      const shown = items.slice(), next = steps[1];
      const fresh = xs => xs.filter(x => !shown.includes(x) || sameText(x, next));
      let how = 'opened', got = [], held = null;
      if (PROBE) {
        await f.step();
        await f.react(() => el.hover({ timeout: f.actionTimeout })).catch(() => {});
        got = fresh(await f.poll(before));
        how = 'hovered';
        if (got.length) held = el;
      }
      let all = null;
      if (!got.length) {
        all = await f.all();
        await f.clickEl(el, () => f.itemEl(hm.pick, before));
        await f.settle();
        got = fresh(await f.poll(before));
        how = 'opened';
      }
      if (got.length || !PROBE) return inLevel(f, before, got, want, steps.slice(1), [...path, bareName(hm.pick)], { how, name: hm.pick }, held);
      f.did.push(`${how} ${JSON.stringify(hm.pick)}: none shown`);
      return intoOpened(f, all, steps.slice(1), before);
    }
  }
  let m = whole(items), head = null;
  const twiceOf = async p => p ? ((await f.list(before)).twice || {})[p] : null;
  if (!m.pick && (steps.length > 1 || path.length) && f.match(last, items).pick) {
    // the option under the heading named; a heading it isn't shown under leaves the refusal below
    m = f.match(last, items);
    const named = steps.length > 1 ? steps[steps.length - 2] : path[path.length - 1];
    const hs = await twiceOf(m.pick), under = hs ? hs.filter(h => sameText(h, named)) : [];
    if (under.length === 1) head = under[0];
  }
  const twice = head == null ? await twiceOf(m.pick) : null;
  let off = false;
  if (m.pick && !twice) { const o = await f.evh(ITEMS, { mark: m.pick, before, head }); off = !!o && await o.evaluate(DISABLED).catch(() => false); }
  if (twice || off) {
    f.did.push(twice ? shownTwice(m.pick, twice) : `the page marks the option ${JSON.stringify(m.pick)} disabled; not picked`);
    await f.escape(before);
    await f.settle();
    return { pick: null, listed: true };
  }
  if (!m.pick) {
    await f.escape(before);
    await f.settle();
    if (!items.length) f.did.push(path.length ? 'that level held no options' : 'no option list appeared');
    else if (m.close.length) f.did.push(`${JSON.stringify(want)} could be any of ${m.close.slice(0, 8).map(c => JSON.stringify(c)).join(', ')}; none picked`);
    else f.did.push(`no option for ${JSON.stringify(want)} (options: ${items.slice(0, 15).map(c => JSON.stringify(c)).join(', ')}${items.length > 15 ? ', ...' : ''})`);
    return { pick: null, listed: items.length > 0 || path.length > 0 };
  }
  const c = await clickPick(f, before, items, m.pick, head, path, hovered);
  if (c.gone) return { pick: null, listed: true };
  if (c.more) return { pick: null, listed: true, more: c.more };
  if (!c.already) f.did.push(`picked ${JSON.stringify([...path, head ? `${head} › ${bareName(m.pick)}` : bareName(m.pick)].join(' › '))}${m.exact ? '' : ' (closest option)'}`);
  return { pick: m.pick, head, path, listed: true, already: !!c.already };
}

// What a move drew that is no list of options. A field it drew (a box of its own, the list's search box, a date part):
// the rest of the answer goes into it as whatever kind that field is, through the same driver (fillNode); then only
// what this field shows counts, and what was typed into the new field is cleared when this field does not show the
// answer (what it opened, it leaves as it was). Several new fields: a new question, reported and not filled. No
// field: the one new thing reading the answer, if any, is clicked (never a link or a submit button).
async function intoOpened(f, all, steps, before) {
  const rest = steps.join(' › ');
  const nf = all && await f.newFields(all);
  if (nf && nf.one && f.left() > 0) {
    const sub = await nodeOf(f.tab, nf.one, f.ctl);
    f.children.push(sub);
    sub.depth = (f.depth || 0) + 1;
    for (const k of ['until', 'watch', 'carry']) sub[k] = f[k];
    f.did.push(`opening it drew a ${PROCS[sub.info.kind].name(sub.info)}${sub.info.label ? ` ${JSON.stringify(sub.info.label)}` : ''}; went on in it with ${JSON.stringify(rest)}`);
    const out = await fillNode(sub, rest, await sub.ctx()).catch(e => ({ verdict: 'no', error: String(e.message || e).split('\n')[0].slice(0, 200) }));
    f.did.push(`in it: ${[...sub.did, out.error || out.reason].filter(Boolean).join('; ') || 'nothing done'}`);
    let pick = out.pick || (out.verdict === 'yes' ? rest : null);
    const rb = await f.read();
    if (agrees(rb, steps[steps.length - 1]) !== 'yes' && sub.typed) {
      const cleared = await sub.clear().then(() => sub.read()).catch(() => null);
      const undone = cleared?.status === 'read' && !cleared.value && !cleared.query;
      f.did.push(undone ? 'cleared what it typed there' : 'the opened field could not be read to verify cleanup');
      // what it typed there, cleared again, is no pick that landed
      if (undone) pick = null;
    }
    return { pick, listed: true };
  }
  if (nf && nf.names.length > 1) {
    f.did.push(`opening it drew ${nf.names.length} new fields (${nf.names.map(x => JSON.stringify(x)).join(', ')}): a new question; not filled`);
    await f.escape(before);
    await f.settle();
    return { pick: null, listed: true };
  }
  const plain = PROBE && all ? await f.newText(all, steps[steps.length - 1]) : null;
  if (plain) {
    await f.clickEl(plain.el);
    await f.settle();
    f.did.push(`what opened marks no options; clicked ${JSON.stringify(plain.text)} in it`);
    return { pick: plain.text, listed: true };
  }
  if (plain === false) f.did.push('what opened marks no options and no new item reads the answer');
  return inLevel(f, before, [], rest, steps);
}

// A custom dropdown: the moves that open its list, cheapest first (type part of the answer or its first step, its
// most telling words, then open the whole list; a list that opens a search box of its own is typed in there), then
// the list's first level is walked (inLevel).
async function chooseOne(f, want) {
  const steps = stepsOf(want);
  const named = steps.length > 1;
  const fits = xs => { const m = f.match(want, xs); return (named ? m.exact && m.pick : m.pick) || (named && f.match(steps[steps.length - 1], xs).pick); };
  await f.quiet();
  // options shown now are another field's, except those this field itself opened earlier (a list that would not close)
  const before = (await f.items()).filter(x => !(f.carry || []).includes(x));
  let items = [], typed = null, listed = false;
  // what opening drew holds no fit for the answer (nor its first step) but a box of its own (the list's search box):
  // the answer goes into that box, as a person searches a long list there
  const searchIn = async all => !fits(items) && !(named && f.match(steps[0], items).exact) && !!(all && (await f.newFields(all))?.one);
  // typed to filter: the answer, or for a path its first step (the last can't show before its level is open)
  const w = String(named ? steps[0] : want).trim();
  const responseBefore = await f.ev(inPage(e => D.searchResponse(e)));
  if (f.info.typeable && !f.emptySearch) {
    typed = w.length >= 2 ? w.slice(0, -1).trimEnd() : '';
    await f.clear();
    if (typed) {
      await f.type(typed);
      items = await f.poll(before);
      listed = items.length > 0 || (!responseBefore && await f.ev(inPage(e => D.searchResponse(e))));
      f.did.push(`typed ${JSON.stringify(typed)}: ${seen(items)}`);
    }
    // the search found nothing that fits: search again by the answer's most telling word, as a person would
    // (its longer words first, a few at most)
    const words = PROBE && listed && w.length <= 40 && !named && w.split(/\s+/).length > 1 ? [...new Set(w.split(/\s+/))].filter(x => x.length >= 4).sort((a, b) => b.length - a.length).slice(0, 3) : [];
    for (const word of words) {
      if (fits(items) || f.left() <= 0) break;
      await f.clear();
      await f.type(word);
      const got = await f.poll(before);
      f.did.push(`typed ${JSON.stringify(word)}: ${seen(got)}`);
      listed = listed || got.length > 0;
      if (fits(got)) { items = got; typed = word; }
    }
    if (!fits(items) && !(named && f.match(steps[0], items).exact)) {
      await f.clear();
      typed = null;
      const all = await f.all();
      items = await f.open(before);
      listed = listed || items.length > 0;
      f.did.push(`opened the whole list: ${seen(items)}`);
      if (!items.length || await searchIn(all)) { const r = await intoOpened(f, all, steps, before); return { ...r, typed, listed: listed || r.listed }; }
    }
  } else {
    const all = await f.all();
    items = await f.open(before);
    f.did.push(`opened its list: ${seen(items)}`);
    if (!items.length || await searchIn(all)) return { ...await intoOpened(f, all, steps, before), typed: null };
  }
  if (w.length > 40 && !items.some(t => sameText(t, w))) return { pick: null, typed, listed };
  const r = await inLevel(f, before, items, want, steps);
  return { ...r, typed, listed: listed || r.listed };
}

async function fillChoice(f, value) {
  const wants = Array.isArray(value) ? value : (f.info.many ? String(value).split(/\s*[,;]\s*/) : [String(value)]);
  const done = {};
  for (const w of wants) {
    const rb0 = f.info.many ? await f.read() : {};
    if (f.info.many && (rb0.selected || []).some(s => sameText(s.text, w))) { f.did.push(`${JSON.stringify(w)} already chosen`); continue; }
    done[w] = await chooseOne(f, w);
  }
  // A box that drew no list for this answer at all (typing part of it, nor opening it): what it suggests, if
  // anything, are hints, and it may take any text. The whole answer is typed and left there, never Enter (it may send
  // the form). Proven only by what the box still holds once the field is left.
  const only = wants.length === 1 ? done[wants[0]] : null;
  const free = only && !only.pick && f.info.typeable && !f.info.many ? wants[0] : null;
  if (free) {
    await f.clear();
    await f.type(String(free));
    await f.settle();
    f.did.push('no option was taken; typed the whole answer as text');
  }
  if (await f.ev(inPage(e => D.popupOwner(e).getAttribute('aria-expanded') === 'true'))) { await f.escape(); await f.settle(); }
  return { picks: Object.values(done).map(d => d && d.pick).filter(Boolean), choices: done, free };
}

// A target the model gave as label text, or its gone ref's name: the one field with this label (exact; else the same
// text, marks such as a required "*" aside; else holding it as whole words) across all frames and open shadow roots.
// Returns { locator } or { handle } when unique, { many, label } when several share the label, or null when none do.
async function byLabel(page, labels) {
  const frames = page.frames().filter(fr => !fr.isDetached());
  let ambiguous = null;
  for (const n of labels.filter(Boolean)) {
    let exactHits = [];
    for (const fr of frames) {
      const fields = fr.locator(`${SEL.FIELD},${SEL.GROUP}`);
      const l = fr.getByLabel(n, { exact: true }).and(fields);
      const k = await l.count().catch(() => 0);
      if (k > 0) exactHits.push({ l, k });
    }
    const exactTotal = exactHits.reduce((s, x) => s + x.k, 0);
    if (exactTotal === 1) return { locator: exactHits[0].l };
    if (exactTotal > 1) { ambiguous ??= { many: exactTotal, label: n }; continue; }

    let sameHits = [], holdsHits = [];
    for (const fr of frames) {
      const res = await fr.evaluateHandle(LABELLED_DEEP, n).catch(() => null);
      if (!res) continue;
      const meta = await res.evaluate(r => ({ same: r.same.length, holds: r.holds.length })).catch(() => null);
      if (!meta) { await res.dispose().catch(() => {}); continue; }
      if (meta.same) sameHits.push({ res, n: meta.same });
      else if (meta.holds) holdsHits.push({ res, n: meta.holds });
      else await res.dispose().catch(() => {});
    }
    const pick = async (hits, key) => {
      const total = hits.reduce((s, x) => s + x.n, 0);
      if (total === 1) {
        const h = await hits[0].res.evaluateHandle((r, k) => r[k][0], key).catch(() => null);
        for (const x of [...sameHits, ...holdsHits]) await x.res.dispose().catch(() => {});
        return h?.asElement() ? { handle: h.asElement() } : null;
      }
      if (total > 1) ambiguous ??= { many: total, label: n };
      return null;
    };
    const fromSame = await pick(sameHits, 'same');
    if (fromSame) return fromSame;
    const fromHolds = await pick(holdsHits, 'holds');
    if (fromHolds) return fromHolds;
    for (const x of [...sameHits, ...holdsHits]) await x.res.dispose().catch(() => {});
  }
  return ambiguous;
}
// Operable fields and groups in the frame (including open shadow roots) whose label matches or holds n.
const LABELLED_DEEP = inPage(n => {
  const els = D.deepAll(`${D.FIELD},${D.GROUP}`);
  const same = [], holds = [];
  for (const e of els) {
    const l = D.labelOf(e);
    if (!l) continue;
    if (D.same(l, n)) same.push(e);
    else if (D.holds(l, n)) holds.push(e);
  }
  return { same, holds };
});

// Probing a field (trying moves until it shows the answer) is bounded in time and stops at once when the page
// went elsewhere or changed outside this field and the list it opened. Returns the page as it was before.
async function watchFor(f, tab, h, peers, rb0, before) {
  const base = await pageState(tab.page, h, peers);
  let now = base;
  const url0 = tab.page.url();
  const went = () => { if (tab.page.url() !== url0) throw new Error(`the page went to ${tab.page.url().slice(0, 120)}`); };
  // the fields that appeared when the field was opened are its own (a calendar's month list): moves change them
  const opened = new Set();
  const outside = s => ({ ...s, controls: Object.fromEntries(Object.entries(s.controls).filter(([k]) => !opened.has(k))) });
  f.watch = async () => {
    went();
    const fx = changes(outside(now), outside(await pageState(tab.page, h, peers)), rb0.errors || []);
    const other = fx.out.filter(p => !p.startsWith('a list of options is open'));
    if (other.length) throw new Error(`the page changed elsewhere: ${other.join('; ')}`);
  };
  // right after the field itself was opened: what appeared (a list, a dialog, the boxes in it) is what it opened,
  // and later moves may act there; a field elsewhere that changed its value or went away still stops it
  f.rebase = async () => {
    went();
    const next = await pageState(tab.page, h, peers);
    for (const k of Object.keys(next.controls)) if (!(k in now.controls)) opened.add(k);
    const bad = changes(outside(now), outside(next), rb0.errors || []).out.filter(p => /^(fields went away|other fields changed)/.test(p));
    if (bad.length) throw new Error(`opening it changed the page elsewhere: ${bad.join('; ')}`);
    now = next;
  };
  // out of the field's own time, leaving enough to close what it opened, read the field and reply
  // a path the model named is followed for the field's own time; trying a box as a list is a guess, so shorter
  const named = /\s›\s/.test(String(f.value ?? ''));
  f.until = (f.ctl.start || Date.now()) + CALL_MS;
  f.carry = base.options.filter(o => !before.options.includes(o));
  return base;
}

// Nothing the tool knows as a field. An upload button with a file input of its own: the file goes there. A box that
// says it takes no typing, or anything that says a click on it opens a popup: a person clicks it and picks the answer
// in what opens, so it is tried next as a dropdown (asList; the driver's tryAs). Anything else: a click on it could
// do anything (add a row, go to the next step), so it is described, never clicked.
async function fillOther(f, value, { h }) {
  const info = f.info;
  const file = (await h.evaluateHandle(FILE_NEAR)).asElement();
  const path = /[\\/].+\.\w+$/.test(String(value));
  if (file && path) { f.h = file; f.refind = null; return fillFile(f, value); }
  if (path) {
    // an upload button with no file input of its own nearby: clicking it would open the system's file picker
    f.did.push('no file input belongs to this control (it may make one when clicked); touched nothing: ' +
               'click it, then give the file to browser_file_upload');
    return { blocked: f.did.at(-1) };
  }
  const what = info.readonly ? `a read-only box${info.pop ? ` that says a click opens a ${info.pop}` : ''}`
                             : `a ${info.tag}${info.text ? ` reading ${JSON.stringify(info.text)}` : ''} that says a click opens a ${info.pop}`;
  if ((info.readonly || info.pop) && PROBE && String(value).trim())
    return { blocked: 'the control needs a different kind of input', untouched: true,
             asList: info.readonly && answerDate(value)
               ? { kind: 'date', typeable: false, restore: false, why: `${what}; the answer is a date` }
               : { kind: 'choice', typeable: false, restore: false, why: `${what}; opened it to pick the answer` } };
  if (info.readonly || info.pop) {
    f.did.push(`${what}; touched nothing: click it and pick the answer in what opens`);
    return { blocked: f.did.at(-1), untouched: true };
  }
  const said = info.parts && info.parts.length > 1 ? ' showing ' + info.parts.map(t => JSON.stringify(t)).join(', ')
             : info.text ? ' reading ' + JSON.stringify(info.text) : '';
  f.did.push(`the tool found no field in it: a <${info.tag}>${info.role ? ' role=' + info.role : ''}` +
             `${said} holding no box, list, checkbox, radio, slider, upload ` +
             'or button that says it opens a list; touched nothing: a click on it could do anything');
  return { blocked: f.did.at(-1), untouched: true };
}

// A target holding several fields that are not one question's choices: which one the answer is for is not known.
async function fillSeveral(f) {
  f.did.push(`it holds ${f.info.fields.length} fields (${f.info.fields.map(x => JSON.stringify(x)).join(', ')}); ` +
             'touched nothing: give the one field the answer is for');
  return { blocked: f.did.at(-1), untouched: true };
}

// Every kind page.js can return, with its procedure and the name the reply gives it. A kind with no entry, or an
// entry for no kind, stops the tool from loading.
// next(out, f, value): after the field was tried as this kind and left, another kind its result says it is, or null
// (the driver's loop, each kind at most once).
const PROCS = {
  check: { compare: compareChecked, fill: fillCheck, name: i => i.toggle ? 'toggle button' : i.type || i.role || 'checkbox' },
  group: { compare: compareOptions, fill: fillGroup, name: i => i.many ? 'checkbox group' : 'radio group' },
  select: { compare: compareOptions, fill: fillSelect, name: () => 'select' },
  listbox: { compare: compareOptions, fill: fillListbox, name: i => i.many ? 'list, pick several' : 'list' },
  file: { compare: compareFiles, fill: fillFile, name: () => 'file' },
  slider: { compare: compareNumber, fill: fillSlider, name: () => 'slider' },
  choice: { compare: compareOptions, fill: fillChoice, name: () => 'dropdown' },
  date: { compare: compareDate, fill: fillDate, name: () => 'date' },
  datepart: { compare: compareDigits, fill: (f, v) => fillDatePart(f, String(v)), name: () => 'date part' },
  text: { compare: compareText, fill: (f, v) => fillText(f, String(v)), name: () => 'text', next: textNext },
  several: { compare: compareOther, fill: fillSeveral, name: () => 'several fields' },
  other: { compare: compareOther, fill: fillOther, name: i => i.readonly ? 'read-only box' : 'not a field', next: out => out.asList || null },
};
{
  const have = Object.keys(PROCS).sort().join(), want = [...KINDS].sort().join();
  if (have !== want) throw new Error(`fill.js procedures (${have}) do not match page.js kinds (${want})`);
  for (const [kind, proc] of Object.entries(PROCS))
    if (typeof proc.compare !== 'function') throw new Error(`filler ${kind} has no comparison`);
}

// Whether this field still offers the pick: an option of that name in the list the field names as its own, or drawn
// since its first move (prior; with left, also there when the field was left: what later fields drew is theirs).
// Another question's list is not this field's. An unselected one-row list in the question records a choice only when
// it is not the field's own popup and the box no longer holds the typed text.
const OFFERED = inPage((q, [field, p, keptTyped, prior, left]) => {
  const was = prior ? new Set(prior) : null, then = left ? new Set(left) : null;
  const own = field ? D.ownLists(field) : [];
  return [...D.deepAll(D.OPTION)].filter(D.seen).some(o => {
    if (!D.same(D.optionName(o), p)) return false;
    if (own.some(l => l.contains(o))) return true;
    if (!q.contains(o)) return !!was && !was.has(o) && (!then || then.has(o));
    if (keptTyped && o.getAttribute('aria-selected') !== 'true' && !D.checked(o)) return true;
    const list = o.closest(D.LIST) || o.parentElement;
    return [...list.querySelectorAll(D.OPTION)].filter(D.seen).some(x => !D.same(D.optionName(x), p));
  });
});

// A text box whose text is not proven to count may be a choice drawn as a box: tried next as a list. Tried when the
// box dropped the text, and when it kept it but typing showed a list without taking an answer, or the box is a
// search (there the text may only be a query); with the probe, any box whose text is not proven to count.
function textNext(out, f, value) {
  if (!out.rb || out.rb.status !== 'read' || out.pick || out.picks?.length) return null;
  if (out.secret || out.more || NATIVE[f.info.type] || !String(value).trim()) return null;
  if (!out.unpicked && out.rb?.status === 'read' && textAgrees(out.rb, value) === 'yes') return null;
  const kept = out.verdict !== 'no' && (out.unpicked || (PROBE && out.verdict !== 'yes'));
  if (out.verdict !== 'no' && !kept) return null;
  return { kind: 'choice', typeable: true, restore: kept,
           why: out.path ? 'the answer names a path through a list; tried it as a list'
              : !kept ? 'the box did not keep the text; tried it as a list'
              : out.unpicked ? 'the box kept the text, but no option was taken; tried it as a list'
              : 'the box kept the text, but it is not shown to count; tried it as a list' };
}

// The field tried as another kind (n.kind), a guess from what it showed: bounded in time and stopped when anything
// outside the field and what it opened changes (watchFor). What it opened it closes. Proven only when the pick shows
// in the question where it did not before and no list still offers it; a pick it can't prove is UNSURE, never
// NOT DONE, so the model checks it instead of doing it again. Nothing picked and n.restore: the text the box held is
// typed back and the earlier result stands.
async function tryAs(f, n, value, { tab, h, peers, rb0, before }, prior) {
  f.did.push(n.why);
  await watchFor(f, tab, h, peers, rb0, before);
  const shown0 = (await f.items()).filter(x => !f.carry.includes(x));
  f.info = { ...f.info, typeable: n.typeable };
  const got0 = await PROCS[n.kind].fill(f, value, { tab, h, peers, rb0, before })
    .catch(e => { f.did.push(`stopped: ${String(e.message || e).split('\n')[0].slice(0, 200)}`); return null; });
  f.until = 0; f.watch = null; f.rebase = null;
  const pick = got0 && got0.picks && got0.picks.length === 1 ? got0.picks[0] : null;
  const leave = async () => {
    if ((await f.items(shown0)).length) await f.escape(shown0).catch(() => {});
    await f.leave().catch(() => {});
    await f.settle();
  };
  await leave();
  if (n.restore && !pick && !f.ctl.stopped && !f.ctl.reactionNote) {
    const end = (f.ctl.start || Date.now()) + CALL_MS;
    if (Date.now() >= end) throw new Error('no cleanup time remains to restore the original text');
    const target = await f.el();
    await f.react(() => human.runField(f.ctl, end, () => human.nativeFill(target, String(value), { timeout: f.actionTimeout })));
    await leave();
    f.did.push('no option fit; typed the text back in whole');
    return prove(f, prior, { rb0 });
  }
  return prove(f, { ...(got0 || {}), pick, untouched: false }, { rb0 });
}

// An element on the page -> the Field the tool works on: its control, kind and question.
async function nodeOf(tab, el, ctl, { refind = null, info = null } = {}) {
  const h = info ? el : (await el.evaluateHandle(CONTROL_OF)).asElement();
  info = info || await h.evaluate(KIND);
  const f = new Field(tab, h, info, refind, ctl);
  f.id = await ident.identityOf(tab.page, h).catch(() => null);
  f.q = (await h.evaluateHandle(QUESTION).catch(() => null))?.asElement() || null;
  return f;
}

// The one loop every field and everything a move opened goes through: its kind's moves, then it is left as a person
// leaves it (the page may only now accept, reformat or drop what it holds) and read again: only what it shows after
// that counts. When what it shows says it is another kind than the one tried (a box that dropped its text or holds
// only a query, a read-only box or button that opens a list), that kind is tried next (tryAs), each kind once.
// Only an observation after leaving can establish success; free text beside a question is never a choice.
// The shadow adapter is the only place that interprets the procedures' legacy flags.
const FACTS = Object.freeze(['typed', 'picks', 'landed', 'errors', 'did', 'secret', 'opened']);
function factsOf(out, f) {
  const choices = Object.values(out.choices || {}).filter(Boolean);
  const names = out.picks || (out.pick ? [out.pick] : out.picked || []);
  const picks = names.map(p => {
    const d = choices.find(d => d.pick === p);
    return { name: f.optionName(p), path: [...(d?.path || []), d?.head].filter(Boolean) };
  });
  const typed = out.free ?? out.digits ?? choices.map(d => d.typed).filter(t => t != null).at(-1) ??
    out.typed ?? (typeof out.want === 'string' ? out.want : undefined);
  const facts = {
    ...(typed != null ? { typed: String(typed) } : {}), picks,
    landed: picks.some(p => !choices.some(d => d.already && f.optionName(d.pick) === p.name)) ||
      !!out.viaCalendar || !!out.files || (f.moves || []).some(m => m.took &&
        (/^(ticked|unticked|selected|attached|chose)$/.test(m.verb) ||
         m.verb === 'acted' && ['check', 'group', 'select', 'listbox', 'file'].includes(f.info.kind) ||
         /^(chose|ticked|unticked|pressed it to turn)\b/.test(m.what))),
    errors: [out.blocked, out.leaveError].filter(Boolean), did: [...f.did],
    ...(out.secret ? { secret: { expected: out.expected } } : {}),
    opened: out.more || f.keptOpen || null,
  };
  for (const key of Object.keys(facts))
    if (!FACTS.includes(key)) throw new Error(`filler ${f.info.kind} returned unknown fact ${key}`);
  return facts;
}

function compareOther() { return 'other'; }
function compareChecked(answer, reading) {
  const wanted = yesNo(answer) ?? (typeof answer === 'string' && sameText(answer, reading.label) ? true : null);
  return wanted != null && reading.checked === wanted ? 'shows' : 'other';
}
function compareText(answer, reading, facts) {
  if (facts.secret) return reading.secretMatches === true ||
    reading.secretMatches == null && reading.value === facts.secret.expected ? 'shows' : 'other';
  if (reading.query != null) return compareOptions(answer, reading, facts);
  if (reading.type === 'number') return compareNumber(answer, reading);
  return textAgrees(reading, nativeValue(reading.type, answer)) === 'yes' ? 'shows' : 'other';
}
function compareNumber(answer, reading) {
  const number = v => parseFloat(String(v).replace(/[^\d.-]/g, ''));
  return number(reading.value) === number(answer) ? 'shows' : 'other';
}
function compareDigits(answer, reading) {
  const digits = v => String(v ?? '').replace(/\D/g, '');
  return digits(reading.value) && digits(answer) && +digits(reading.value) === +digits(answer) ? 'shows' : 'other';
}
function compareDate(answer, reading, facts) {
  const want = answerDate(answer, facts.order);
  if (!want) return compareText(answer, reading, facts);
  if (!dateKeys(heldDate(reading), facts.order).includes(want)) return 'other';
  return reading.value == null && facts.typed != null && sameText(reading.query, facts.typed) ? 'typed-only' : 'shows';
}
function compareFiles(answer, reading) {
  const names = (Array.isArray(answer) ? answer : [answer]).map(p => String(p).split(/[\\/]/).pop());
  return names.every(n => String(reading.value || '').split(', ').includes(n)) ? 'shows' : 'other';
}
function compareOptions(answer, reading, facts) {
  const wants = Array.isArray(answer) ? answer : reading.many ? String(answer).split(/\s*[,;]\s*/) : [answer];
  const selected = (reading.selected || []).map(s => s.text);
  const shown = [...selected, ...(Array.isArray(reading.value) ? reading.value : [reading.value]),
    reading.display, ...(reading.savedRecords || [])].filter(Boolean);
  const covers = (w, t) => coversAnswer(w, t);
  const complete = texts => wants.every(w => texts.some(t => covers(w, t)));
  if (complete(shown) && (!reading.many || !selected.length || selected.length === wants.length)) return 'shows';
  if (reading.query && complete([...shown, reading.query]))
    return facts.typed != null && sameText(reading.query, facts.typed) ? 'typed-only' : 'shows';
  return 'other';
}

// The ordered rows decide from readings; attempted actions never establish acceptance.
function judge(kind, answer, before, after, facts, page) {
  const result = (row, verdict, reasonClass, reason = '') => ({ row, verdict, reasonClass, reason });
  if (!after || after.status !== 'read')
    return result(1, 'unknown', 'unread', 'the field could not be read after leaving');
  if (page.identity?.length)
    return result(2, 'unknown', 'identity', `the field identity differs: ${page.identity.join('; ')}`);
  const obstacles = [page.blocker && `a blocking dialog is open: ${JSON.stringify(page.blocker)}`,
    (page.opened || after.open) && 'a list of options was left open',
    (page.fresh?.length || page.invalid) && `the page reports a new validation error${page.fresh?.length ? ': ' + page.fresh.join('; ') : ''}`,
    page.unread && 'effects elsewhere could not be verified'].filter(Boolean);
  if (obstacles.length) return result(3, 'unknown', 'page-blocked', obstacles.join('; '));
  const compared = PROCS[kind].compare(answer, after, facts);
  if (compared === 'shows') return result(4, 'yes', 'shows');
  if (compared === 'typed-only') return result(5, 'unknown', 'typed-only', 'only the typed search text shows');
  const unchanged = before?.status === 'read' && ['value', 'query', 'display', 'selected', 'checked', 'records']
    .every(k => JSON.stringify(before[k]) === JSON.stringify(after[k]));
  if (unchanged && facts.landed)
    return result(6, 'unknown', 'landed-unchanged', `picked ${facts.picks?.length ? facts.picks.map(p => JSON.stringify(p.name)).join(', ') : JSON.stringify(answer)}; the page shows no saved choice`);
  if (unchanged) return result(7, 'no', 'unchanged', `reads the same as before the fill: ${shows(after) === 'is empty' ? 'still empty' : 'still ' + shows(after)}`);
  return result(8, 'no', 'mismatch', `shows ${shows(after)}`);
}

function oldReasonClass(out) {
  const reason = out.reason || '';
  if (out.verdict === 'yes') return 'shows';
  if (/could not be read after leaving/.test(reason)) return 'unread';
  if (/identity is uncertain/.test(reason)) return 'identity';
  if (/validation error|open popup|list of options was left open|blocking dialog|effects elsewhere/.test(reason)) return 'page-blocked';
  if (/^reads the same as before the fill/.test(reason)) return 'unchanged';
  if (/typed search text|date text remained/.test(reason)) return 'typed-only';
  if (out.blocked && reason === out.blocked) return 'handler-blocked';
  if (/pick|selected record|selected option/.test(reason)) return 'unverified-choice';
  return out.verdict === 'no' ? 'mismatch' : 'unverified';
}

// Extra observations belong to the shadow reading, never to the old verdict or reply.
async function shadowJudge(f, out, before, page, phase) {
  if (!process.env.FORMWRIGHT_JUDGE_LOG) return;
  const facts = factsOf(out, f);
  const after = { ...out.rb, type: f.info.type, many: f.info.many, label: f.info.label };
  if (facts.secret && after.status === 'read') after.secretMatches = await capped(f._h.evaluate((e, expected) =>
    e.isConnected ? e.value === expected : null, facts.secret.expected), 'checking the protected value').catch(() => null);
  const typed = facts.typed != null && sameText(after.value ?? after.query, facts.typed);
  after.savedRecords = [];
  for (const name of after.records || []) {
    const offered = !f.q || await capped(f.q.evaluate(OFFERED, [f._h, name, typed, f.prior || null, f.leftAll || null]), 'reading offered options').catch(() => true);
    if (!offered) after.savedRecords.push(name);
  }
  const next = judge(f.info.kind, f.value, before, after, facts, page);
  const old = { verdict: out.verdict, word: out.verdict === 'yes' ? 'ok' : out.verdict === 'no' ? 'NOT DONE' : 'UNSURE',
    reasonClass: oldReasonClass(out), reason: out.reason || '' };
  if (old.verdict === next.verdict && old.reasonClass === next.reasonClass) return;
  if (!process.env.FORMWRIGHT_JUDGE_LOG) return;
  const hide = reading => facts.secret ? { ...reading, value: '(hidden)', query: '(hidden)' } : reading;
  const loggedFacts = facts.secret ? { ...facts, typed: '(hidden)', secret: { expected: '(hidden)' } } : facts;
  try {
    require('fs').appendFileSync(process.env.FORMWRIGHT_JUDGE_LOG, JSON.stringify({
      field: f.info.label, kind: f.info.kind, answer: facts.secret ? '(hidden)' : f.value, phase,
      before: hide(before), after: hide(after), facts: loggedFacts, page, old,
      new: { ...next, ...(facts.secret ? { reason: next.reason ? '(protected value)' : '' } : {}),
        word: next.verdict === 'yes' ? 'ok' : next.verdict === 'no' ? 'NOT DONE' : 'UNSURE' },
    }) + '\n');
  } catch (e) { dbg('judge log', shortWhy(e)); }
}

function coversAnswer(want, shown) {
  const w = stepsOf(want), t = stepsOf(shown);
  return samePath(t, w) || !!w.length && holds(t.join(' › '), w.join(' › '));
}

async function prove(f, claim, { rb0, late = false }) {
  let rb = await f.read({ late });
  // Read never waits for a missing element. After our own action, separately look for the unique replacement.
  if (!late && rb.status === 'gone' && !f.ctl.reactionNote && await f.el().catch(() => null)) rb = await f.read();
  const wants = claim.wants || (Array.isArray(f.value) ? f.value : [claim.want ?? f.value]);
  const empty = r => !(Array.isArray(r.value) ? r.value.length : r.value) && !r.query && !r.display && !r.selected?.length && !r.checked;
  // a pick or tick that landed, or a doubt the page itself raised, stays UNSURE when the reading is the same as
  // before: an unchanged reading proves it did not take only when nothing landed
  const landed = !!(claim.picks?.length || claim.pick || claim.picked?.length || claim.searchPick || claim.viaCalendar || claim.clicked);
  let decided = false;
  const doubt = reason => { decided = true; return result('unknown', reason); };
  const result = (verdict, reason = '', extra = {}) => {
    if (claim.blocked && verdict !== 'yes' && rb?.status === 'read') { verdict = claim.uncertain ? 'unknown' : 'no'; reason = claim.blocked; }
    if (verdict !== 'yes' && rb?.status === 'read' && rb0.status === 'read') {
      const unchanged = ['value', 'query', 'display', 'selected', 'checked'].every(k => JSON.stringify(rb[k]) === JSON.stringify(rb0[k]));
      const already = rb0.checked != null ? rb0.checked === (claim.want ?? yesNo(f.value)) : wants.every(w =>
        (rb0.value != null && !Array.isArray(rb0.value) && !rb0.selected?.length
          ? textAgrees(rb0, nativeValue(f.info.type, w)) : agrees(rb0, w)) === 'yes');
      const same = `reads the same as before the fill: ${empty(rb) ? 'still empty' : `still ${shows(rb)}`}`;
      if (unchanged && !already && verdict === 'unknown' && (landed || decided)) reason = `${reason}; ${same}`;
      else if (unchanged && !already) { verdict = 'no'; reason = same; }
      else if (empty(rb) && !empty(rb0)) { verdict = 'no'; reason = 'is empty after leaving'; }
    }
    return { ...claim, ...extra, rb, verdict, reason };
  };
  if (claim.blocked && (claim.uncertain || claim.untouched)) return claim.uncertain ? doubt(claim.blocked) : result('no', claim.blocked);
  if (!rb || rb.status !== 'read') return result('unknown', 'the field could not be read after leaving it');
  if (f.refound) return doubt(`the field was redrawn and found again; its identity is uncertain: ${f.refound}`);
  if ((rb.errors || []).some(e => !(rb0.errors || []).includes(e)) || (rb.invalid && !rb0.invalid))
    return doubt('the page reports a new validation error');
  if (rb.open) return doubt('the field still has an open popup');
  if (claim.date) {
    const held = heldDate(rb);
    // the answer's own text, as given, is read as the answer was; text the box took from the calendar day the tool
    // pressed is read as that day when it can be; other text that may be the date read either way, or that the tool
    // can't read as a date, proves neither
    const keys = dateKeys(held, claim.order);
    const can = String(held ?? '').trim() === String(claim.typed ?? '').trim() ? [claim.date]
              : claim.viaCalendar && keys.includes(claim.date) ? [claim.date] : keys;
    if (can.length > 1 && can.includes(claim.date))
      return result('unknown', `it holds ${JSON.stringify(String(held))}, which reads as either ${can.join(' or ')}; nothing on the page says which`);
    if (!can.length && String(held ?? '').trim())
      return result('unknown', `it holds ${JSON.stringify(String(held))}, which the tool can't read as a date`);
    if (can[0] !== claim.date) return result('no', String(held ?? '').trim() ? 'it holds another date after leaving' : 'the date did not survive leaving the field');
    return result(rb.value != null || claim.viaCalendar || String(held) !== claim.typed ? 'yes' : 'unknown',
      rb.value != null || claim.viaCalendar || String(held) !== claim.typed ? '' : 'the date text remained, but no saved calendar choice was shown');
  }
  if (claim.secret) {
    const same = await capped(f._h.evaluate((e, expected) => e.isConnected ? e.value === expected : null, claim.expected), 'checking the protected value', f.actionTimeout).catch(() => null);
    return result(same === true ? 'yes' : same === false ? 'no' : 'unknown', same === true ? '' : 'the protected value could not be verified after leaving');
  }
  if (claim.files) return result(claim.files.every(n => String(rb.value || '').split(', ').includes(n)) ? 'yes' : 'no', 'read the attached file names after leaving');
  if (claim.digits) return result(+String(rb.value || '').replace(/\D/g, '') === +claim.digits ? 'yes' : 'no', 'read the date part after leaving');
  if (claim.number != null) return result(parseFloat(String(rb.value).replace(/[^\d.-]/g, '')) === claim.number ? 'yes' : 'no', 'read the numeric value after leaving');
  if (rb.checked != null) return result(rb.checked === (claim.want ?? yesNo(f.value)) ? 'yes' : 'no', 'read the checked state after leaving');
  const selected = (rb.selected || []).map(x => x.text);
  if (selected.length && wants.every(w => selected.some(t => coversAnswer(w, t))) && (!f.info.many || selected.length === wants.length))
    return result('yes');
  if (claim.picked?.length) return result('unknown', 'the selected option differs from the requested answer');
  const picks = (claim.picks || (claim.pick ? [claim.pick] : [])).map(p => f.optionName(p));
  if (claim.searchPick) {
    const p = f.optionName(claim.searchPick.pick);
    const saved = (rb.records || []).filter(t => sameText(t, p)).length > (rb0.records || []).filter(t => sameText(t, p)).length;
    if (!saved) return result('unknown', 'the selected record disappeared when the field was left; retained search text is not proof');
  }
  if (picks.length) {
    const requested = Array.isArray(f.value) ? f.value : [f.value];
    const fitsRequest = requested.every(w => picks.some(p => {
      if (coversAnswer(w, p)) return true;
      const steps = stepsOf(w);
      return steps.length > 1 && coversAnswer(steps.at(-1), p) && Object.values(claim.choices || {}).some(d =>
        sameText(f.optionName(d?.pick || ''), p) && samePath([...(d.path || []), d.head].filter(Boolean), steps.slice(0, -1)));
    }));
    if (!fitsRequest) return result('unknown', 'the picked option is a closest match and does not prove the full requested answer');
    const typedFor = p => Object.values(claim.choices || {}).find(d => sameText(f.optionName(d?.pick || ''), p))?.typed ?? claim.typed ?? '';
    const keptTyped = !!bareName(typedFor(picks[0])) && sameText(rb.value ?? rb.query, typedFor(picks[0]));
    const offered = f.q && await f.q.evaluate(OFFERED, [f._h, picks[0], keptTyped, f.prior || null, late ? f.leftAll || null : null]).catch(() => true);
    if (offered) return result('unknown', 'the picked answer is still offered in an open list');
    const already = picks.every(p => Object.entries(claim.choices || {}).some(([w, d]) => d?.already && sameText(f.optionName(d.pick), p)));
    if (already && picks.every(p => agrees(rb, p) === 'yes' && agrees(rb0, p) === 'yes')) return result('yes');
    if (rb.value != null && picks.every(p => sameText(rb.value, p) &&
        (!(claim.choices || f.info.search) || !sameText(typedFor(p), p)))) return result('yes');
    const changedDisplay = rb.display && rb.display !== rb0.display && (picks.every(p => sameText(rb.display, p)) ||
      requested.length === 1 && samePath(rb.display, requested[0]));
    const writtenQuery = picks.every(p => {
      const choice = Object.values(claim.choices || {}).find(d => sameText(f.optionName(d?.pick || ''), p));
      const complete = sameText(rb.query, p) || choice?.head && coversAnswer(p, rb.query) && coversAnswer(choice.head, rb.query);
      return complete && !sameText(typedFor(p), rb.query);
    });
    const savedRecords = picks.every(p => (rb.records || []).filter(t => sameText(t, p)).length >
      (rb0.records || []).filter(t => sameText(t, p)).length);
    if (changedDisplay || writtenQuery || savedRecords) return result('yes', '', savedRecords && picks.length === 1 ? { recorded: picks[0] } : {});
    return result('unknown', 'the question does not show the pick as a saved choice after leaving');
  }
  if (f.info.kind === 'choice' && !picks.length && (rb.query == null || (String(f.value).trim() && !rb.query && !rb.value && !rb.display))) {
    // no pick: what the question shows decides, the answer itself or something else
    if (wants.every(w => [rb.display, rb.value].some(t => typeof t === 'string' && !!bareName(t) && sameText(t, w)))) return result('yes');
    return result('no', `the tool picked no option; it ${shows(rb)}`);
  }
  if (!picks.length && f.info.search && !rb.value && !rb.query && !rb.display && !selected.length) return result('no', 'the search box kept no answer after leaving');
  if (rb.query != null || f.info.search || claim.unpicked) return result('unknown', 'typed search text alone does not prove a saved answer');
  if (claim.more || claim.path) return result('no', 'the opened level has no saved answer');
  const want = claim.want ?? nativeValue(f.info.type, f.value);
  const v = claim.secret ? (rb.value ? 'yes' : 'no') : textAgrees(rb, want);
  return result(v, v === 'yes' ? '' : 'the field does not hold the requested answer after leaving');
}

async function fillNode(f, value, ctx) {
  f.value = value;
  f.ctl.step = `filling ${f.info.label || f.info.kind}`;
  if (await f.ev(DISABLED).catch(() => false)) {
    f.did.push('the page marks this field disabled; touched nothing');
    return prove(f, { blocked: f.did.at(-1) }, ctx);
  }
  let out;
  try {
    out = await PROCS[f.info.kind].fill(f, value, ctx);
  } catch (error) {
    if (!f.ctl.reactionNote) throw error;
    out = {};
  }
  f.ctl.step = `waiting for ${f.info.label || f.info.kind} to settle`;
  await f.leave().catch(e => { out.leaveError = shortWhy(e); });
  await f.settle();
  f.ctl.step = `reading ${f.info.label || f.info.kind} back`;
  out = await prove(f, out, ctx);
  const tried = new Set([f.info.kind]);
  for (let n = PROCS[f.info.kind].next?.(out, f, value); !f.ctl.reactionNote && n && f.left() > 0 && !tried.has(n.kind); n = PROCS[n.kind].next?.(out, f, value)) {
    if (await f.ev(DISABLED).catch(() => false)) break;
    tried.add(n.kind);
    out = await tryAs(f, n, value, ctx, out);
  }
  return out;
}

async function fillOne(tab, field, ctl, pre) {
  const name = field.name || field.target;
  const isRef = /^(f\d+)?e\d+$/.test(field.target);
  const available = () => Math.max(1, Math.min(actionMs(tab), ctl.start + CALL_MS - Date.now()));
  let locator, note = '', direct = null;
  // a ref resolved before any field was read: its element, while it is still on the page
  if (pre && await capped(pre.evaluate(e => e.isConnected), 'checking the snapshot target', available()).catch(() => false)) direct = pre;
  if (!direct) try {
    ({ locator } = await capped(tab.targetLocator({ element: field.name, target: field.target }), 'finding the target', available()));
    if (await capped(locator.count(), 'checking the target matches one field', available()) !== 1)
      throw new Error('the target no longer points to one field; take another snapshot');
  } catch (e) {
    // a ref from a page that has since been redrawn, or a target given as the field's label text rather than a
    // ref or selector: the field by that label instead, when only one has it
    const found = await capped(byLabel(tab.page, isRef ? [field.name] : [field.target, field.name]), 'finding the field by its label', available());
    if (!found || found.many) {
      if (isRef) throw e;
      if (found?.many)
        throw new Error(`${found.many} fields are labelled ${JSON.stringify(found.label.slice(0, 80))}; pass the snapshot ref instead`);
      throw new Error(`${JSON.stringify(field.target.slice(0, 80))} is not a ref from the snapshot, no element matches it as a selector, ` +
                      `and no single field is labelled that`);
    }
    if (found.handle) direct = found.handle;
    else locator = found.locator;
    note = isRef ? ` (${field.target} was gone; found it by its label)` : ' (found by its label)';
  }
  dbg('target', field.target, 'resolved');
  const resolved = direct ? direct.evaluateHandle(CONTROL_OF) : locator.evaluateHandle(CONTROL_OF, undefined, { timeout: available() });
  const h = (await capped(resolved, 'reaching the current field', available())).asElement();
  const [unreachable, info] = await Promise.all([reach.unreachable(h), capped(h.evaluate(KIND), 'reading the field kind', available())]);
  if (unreachable) throw new Error(reach.WHY);
  dbg('kind', info.kind, info.tag, info.role, JSON.stringify(info.label));
  // the original target, when it still points at one element
  const again = async () => {
    if (!locator || await capped(locator.count(), 'checking the redrawn target', available()).catch(() => 0) !== 1) return null;
    return (await capped(locator.evaluateHandle(CONTROL_OF, undefined, { timeout: available() }),
      'reading the redrawn control', available()).catch(() => null))?.asElement() || null;
  };
  const f = await nodeOf(tab, h, ctl, { refind: again, info });
  if (locator && await sameElement(locator, h, available())) f.loc = locator;
  const value = field.value;
  const ctx = await f.ctx();
  const { peers, rb0, before } = ctx;
  let out = await fillNode(f, value, ctx);
  const after = await pageState(tab.page, await f.el().catch(() => null), peers);
  // the page as this field left it: what later fields draw is theirs, not this field's
  f.leftState = after;
  f.leftAll = await f.all().catch(() => null);
  const errs0 = (out.rb && out.rb.errors || []).filter(Boolean);
  const fx = changes(before, after, errs0);
  // the proven choice shown as a one-item list in its question is the field's own record, not a list left open
  if (out.recorded) {
    const opened = after.options.filter(o => !before.options.includes(o));
    if (opened.every(o => sameText(o, out.recorded))) {
      fx.opened = false;
      fx.out = fx.out.filter(p => !p.startsWith('a list of options is open'));
    }
  }
  if (fx.unread && out.verdict === 'yes') { out.verdict = 'unknown'; out.reason = 'effects elsewhere could not be verified'; }
  if (fx.opened && out.verdict === 'yes') { out.verdict = 'unknown'; out.reason = 'a list of options was left open'; }
  const blocker = await f.ev(inPage(e => D.blockingDialog(e))).catch(() => null);
  if (blocker) { out.verdict = 'unknown'; out.reason = `a blocking dialog is open: ${JSON.stringify(blocker)}; acceptance is not proven`; }
  const kind = PROCS[info.kind].name(info);
  // groups, lists and uploads read back what is chosen only: their own errors come from reading the field itself
  if (out.rb && !out.rb.errors) out.rb = { ...out.rb, errors: (await f.read()).errors || [] };
  const errs = (out.rb && out.rb.errors || []).filter(Boolean);
  // the field says, after this input, that what it holds is wrong: not ok, whatever it holds
  const fresh = errs.filter(e => !(rb0.errors || []).includes(e));
  if (out.verdict === 'yes' && (fresh.length || (out.rb && out.rb.invalid && !rb0.invalid))) {
    out.verdict = 'unknown';
    if (!fresh.length) f.did.push('the page marks it invalid');
  }
  const rb = out.secret && out.rb && out.rb.value ? { ...out.rb, value: '(hidden)' } : out.rb;
  const label = f.info.label;           // the option actually worked on, when a radio's answer was another of its options
  const head = `${name} [${kind}${label && label !== name ? ': ' + JSON.stringify(label) : ''}]${note}: `;
  // a message the field showed before this input is named as such: it is not the page's answer to this value
  const old = errs.filter(e => !fresh.includes(e));
  if (ctl.inputNotes?.length) f.did.push(...ctl.inputNotes.splice(0));
  const tail = (ctl.reactionNote ? `; ${ctl.reactionNote}` : '') +
               (fresh.length ? `; the form says: ${fresh.map(e => JSON.stringify(e)).join(', ')}` : '') +
               (old.length ? `; the message ${old.map(e => JSON.stringify(e)).join(', ')} was already there before this input` : '') +
               (fx.out.length ? `; the page also changed: ${fx.out.join('; ')}` : '');
  await shadowJudge(f, out, rb0, { identity: f.refound ? [f.refound] : [], opened: fx.opened,
    unread: fx.unread, blocker, fresh, invalid: !!out.rb?.invalid && !rb0.invalid }, 'fillOne');
  return { blocker, verdict: out.verdict, changed: fx.out.length > 0, f, out, head, tail, rb0, errs,
           line: lineOf({ verdict: out.verdict, head, f, rb, untouched: out.untouched, tail, reason: out.reason }) };
}

// Every outcome uses the same presentation of moves, observed state and page effects.
function lineOf({ verdict, head, f, rb, untouched = false, tail = '', error = '', reason = '' }) {
  const mark = verdict === 'yes' ? 'ok' : verdict === 'no' ? 'NOT DONE' : 'UNSURE';
  const moves = f ? f.did.join('; ') : '';
  if (f?.secret && rb?.value) rb = { ...rb, value: '(hidden)' };
  return `${mark} ${head}${error}${error && moves ? '; before that it ' : ''}${moves}` +
    (untouched ? '' : `; now ${shows(rb)}`) + (reason ? `; ${reason}` : '') + tail;
}

// Reporting after a deadline reads handles directly without allowing another input action.
async function interruptedLine(field, ctl, error, outOfTime) {
  const f = ctl.root;
  if (!f) return { verdict: 'no', line: lineOf({ verdict: 'no', head: `${field.name || field.target}: `, error, untouched: true }) };
  if (ctl.inputNotes?.length) f.did.push(...ctl.inputNotes.splice(0));
  if (outOfTime && !f.left()) {
    const observed = !f.secret && f.lastValue != null ? { status: 'read', value: f.lastValue } : f.lastReading;
    const rb = observed?.status === 'read' ? observed : { status: 'unread' };
    return { verdict: 'unknown', line: lineOf({ verdict: 'unknown', head: `${field.name || field.target}: `, f, error, rb,
      reason: observed ? 'last reading before the stop; the final answer is unconfirmed' : 'take another snapshot to see what landed' }) };
  }
  const facts = [];
  for (const node of ctl.nodes || []) {
    const r = await capped(node._h.evaluate(e => ({ connected: e.isConnected, value: e.value ?? e.innerText ?? '' })), 'reading interrupted field', Math.max(1, (ctl.start || Date.now()) + CALL_MS - Date.now())).catch(() => null);
    if (r?.connected) facts.push(`${node.info.label || 'field'} holds ${JSON.stringify(node.secret ? '(hidden)' : r.value)}`);
    if (node !== f && node.did.length) facts.push(`in ${JSON.stringify(node.info.label)}: ${node.did.join('; ')}`);
    for (const move of node.moves.filter(m => m.verb === 'typing')) facts.push(`started typing ${JSON.stringify(move.what)}`);
  }
  const ctx = f.context;
  const now = await capped(pageState(f.page, f._h, ctx?.peers), 'checking changes around the interrupted field', Math.max(1, f.left())).catch(() => null);
  const fx = ctx && now ? changes(ctx.before, now).out : [];
  const tail = [...facts, ...fx].map(t => `; ${t}`).join('');
  if (!outOfTime) return { verdict: 'no', line: lineOf({ verdict: 'no', head: `${field.name || field.target}: `, f, error, untouched: true, tail }) };
  // stopped by time part way: what it holds now is read, and nothing is proven either way
  const left = Math.max(1, (ctl.start || Date.now()) + CALL_MS - Date.now());
  const rb = await capped(f.read({ late: true }), 'reading interrupted field', left).catch(e => ({ status: 'unread', error: shortWhy(e) }));
  return { verdict: 'unknown', line: lineOf({ verdict: 'unknown', head: `${field.name || field.target}: `, f, error, rb, tail,
                                              reason: 'the tool stopped part way, so what it holds is not proven' }) };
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
        'dialog (alert, confirm, prompt, file chooser), the page navigates, or a blocking dialog is drawn over the form. ' +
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
      const start = Date.now(), callDeadline = start + CALL_MS;
      const lines = [], done = [];
      let i = 0, counts = { yes: 0, no: 0, unknown: 0 };
      // refs resolve through the page's record of the model's last snapshot, which reading a field's accessibility
      // tree replaces: every ref is resolved to its element first, before any field is read
      const pre = [];
      const observationTime = () => Math.max(1, Math.min(actionMs(tab), callDeadline - Date.now()));
      for (const fd of params.fields) {
        if (Date.now() >= callDeadline) break;
        let h = null;
        if (/^(f\d+)?e\d+$/.test(fd.target)) try {
          h = await capped(page.$(`aria-ref=${fd.target}`), 'reading the snapshot target', observationTime());
        } catch { }
        pre.push(h);
      }
      for (; i < params.fields.length; i++) {
        const field = params.fields[i];
        let timer;
        const callStart = start;
        const ctl = { stopped: false, start: callStart, reaction: watchReaction(page) };
        const run = human.on ? human.runField(ctl, callDeadline, () => fillOne(tab, field, ctl, pre[i])) : fillOne(tab, field, ctl, pre[i]);
        run.catch(() => {});
        const cap = new Promise((_, no) => { timer = setTimeout(() => { ctl.stopped = true; no(Object.assign(new Error('TOOL_CALL_TIMEOUT'), { code: 'TOOL_CALL_TIMEOUT' })); }, Math.max(1, callDeadline - Date.now())); });
        try {
          const r = await Promise.race([run, cap]);
          counts[r.verdict]++;
          r.at = lines.length;
          lines.push(r.line);
          done.push(r);
          if (r.blocker) { lines.push(`Stopped: dialog ${JSON.stringify(r.blocker)} is in the way.`); i++; break; }
        } catch (e) {
          const msg = String(e.message || e).split('\n')[0].slice(0, 200);
          const fieldTimeout = e.code === 'TOOL_CALL_TIMEOUT' || Date.now() >= callDeadline;
          const detail = ctl.inputTimeout || (e.code === 'INPUT_TIMEOUT' ? e.message : fieldTimeout
            ? `The per-call time limit ran out while ${ctl.step || 'working on the field'} (${field.name || field.target}). Read the page, then try a key press, a click at the visible coordinates, or put the text in whole.`
            : msg);
          const cut = await interruptedLine(field, ctl, detail,
            fieldTimeout || ctl.stopped || /time budget exhausted/.test(msg));
          counts[cut.verdict]++;
          lines.push(cut.line);
          if (fieldTimeout) {
            lines.push('Stopped at the per-call time limit; read the page, then try a key press, a click at the visible coordinates, or put the text in whole.'); i++; break;
          }
        } finally { clearTimeout(timer); ctl.reaction.dispose(); }
        if (tab.modalStates().length) { lines.push('A dialog opened: stopped here.'); i++; break; }
        if (page.url() !== url) { lines.push(`The page moved to ${page.url()}: stopped here.`); i++; break; }
      }
      const rest = params.fields.slice(i).map(f => f.name || f.target);
      if (rest.length) lines.push(`Not attempted: ${rest.join(', ')}`);
      // what later fields did to earlier ones: each one that was ok is read once more
      // (and errors the field shows only now: a check the page ran after it was left, or when a later field was)
      const remaining = () => Math.max(1, callDeadline - Date.now());
      const rechecked = Date.now() < callDeadline ? await capped(Promise.all(done.filter(r => r.verdict === 'yes')
        .map(async r => ({ r, again: await prove(r.f, r.out, { rb0: r.rb0, late: true }) }))),
        'reading completed fields again', remaining()).catch(() => []) : [];
      for (const { r, again } of rechecked) {
        if (Date.now() >= callDeadline) break;
        const state = await capped(pageState(page, r.f._h, r.f.context.peers), 'checking changes around the field', remaining()).catch(() => null);
        if (!state) break;
        // a list counts against the field only when it was already open when the field was left
        const left = r.f.leftState;
        const fx = changes(r.f.context.before, left ? { ...state, options: state.options.filter(o => left.options.includes(o)) } : state,
                           again.rb?.errors || []);
        const blocker = await capped(r.f._h.evaluate(inPage(e => D.blockingDialog(e))), 'reading blocking dialog', remaining()).catch(() => null);
        await capped(shadowJudge(r.f, again, r.rb0, { identity: r.f.refound ? [r.f.refound] : [],
          opened: fx.opened, unread: fx.unread, blocker,
          fresh: (again.rb?.errors || []).filter(e => !(r.rb0.errors || []).includes(e)),
          invalid: !!again.rb?.invalid && !r.rb0.invalid }, 'recheck'), 'checking the last field reading', remaining()).catch(() => {});
        if (again.verdict === r.verdict && shows(again.rb) === shows(r.out.rb)) continue;
        counts.yes--; counts[again.verdict]++;
        r.verdict = again.verdict;
        lines[r.at] = lineOf({ verdict: again.verdict, head: r.head, f: r.f, rb: again.rb, tail: r.tail, reason: again.reason });
      }
      // the tree reads replaced the page's record of the model's last snapshot: taken again, the same way, so the
      // model's refs still point at their elements
      if (tab.formwrightTreeRead) {
        tab.formwrightTreeRead = false;
        const ms = observationTime();
        await capped(page.ariaSnapshot({ mode: 'ai', timeout: ms }), 'taking the snapshot again', ms).catch(e => { dbg('resnapshot', String(e)); lines.push('The final snapshot could not be read; take a new snapshot before using its references.'); });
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
