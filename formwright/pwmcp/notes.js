// Facts a page states through ARIA or HTML that Playwright's snapshot has no slot for, written onto the snapshot
// lines of the elements they belong to, in the snapshot's own bracket style. Only facts the snapshot never prints:
// nothing here restates or corrects what it does print. formwright_fill reads the same facts (one source).

// In the page, in the world Playwright's snapshot code runs in (Patchright's default), where each element it gave
// a ref carries it as _ariaRef. Two uses:
//   NOTES(refs)             -> {ref: [note, ...]} for the refs asked about (the snapshot's notes)
//   NOTES(element, role)    -> that element's facts, as data (formwright_fill)
const { inPage } = require('./page');
const { MCP_ACTION_MS } = require('./tool_limit');
const NOTES = inPage(function (a, b) {
  const byId = (el, id) => el.getRootNode().getElementById?.(id) || document.getElementById(id);
  const textOf = (el, ids) => D.clean((ids || '').split(/\s+/).filter(Boolean).map(id => byId(el, id)?.innerText || '').join(' '));
  const RANGE = new Set(['slider', 'spinbutton', 'scrollbar', 'progressbar', 'meter']);
  function facts(el, role) {
    const attr = n => el.getAttribute(n);
    const native = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
    const f = {};
    if (RANGE.has(role) && !native) {
      if (attr('aria-valuetext') != null) f.valuetext = attr('aria-valuetext');
      if (attr('aria-valuenow') != null) f.valuenow = attr('aria-valuenow');
      if (attr('aria-valuemin') != null) f.min = attr('aria-valuemin');
      if (attr('aria-valuemax') != null) f.max = attr('aria-valuemax');
    }
    if (el instanceof HTMLInputElement) {
      for (const k of ['min', 'max', 'step']) if (attr(k) != null && attr(k) !== 'any') f['html_' + k] = attr(k);
      if (el.type === 'file') f.files = [...el.files].map(x => x.name);
      if (el.pattern) f.pattern = el.pattern;
    }
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.maxLength >= 0) f.maxlength = el.maxLength;
    // a text box that is not an input box: the snapshot drops text sitting directly inside it
    if (role === 'textbox' && !native) {
      const direct = D.clean([...el.childNodes].filter(c => c.nodeType === Node.TEXT_NODE).map(c => c.nodeValue).join(' '));
      if (direct) f.text = direct;
      if (attr('aria-placeholder')) f.placeholder = attr('aria-placeholder');
    }
    if (el.required || attr('aria-required') === 'true') f.required = true;
    if (el.readOnly || attr('aria-readonly') === 'true') f.readonly = true;
    const pop = attr('aria-haspopup');
    if (pop && pop !== 'false' && !(el instanceof HTMLSelectElement)) f.haspopup = pop === 'true' ? 'menu' : pop;
    const ac = attr('aria-autocomplete');
    if (ac && ac !== 'none') f.autocomplete = ac;
    if (attr('aria-multiselectable') === 'true' || (el instanceof HTMLSelectElement && el.multiple)) f.multiselectable = true;
    // a native select's option headings (optgroup): its option lines carry no ref, so the select names them
    if (el.tagName === 'SELECT' && el.querySelector('optgroup'))
      f.groups = [...el.querySelectorAll('optgroup')].map(g => `${D.clean(g.label)}: ${[...g.querySelectorAll('option')].map(o => D.clean(o.text)).join(', ')}`);
    if (attr('aria-pressed') === 'false') f.pressed = false;
    if (attr('aria-expanded') === 'false') f.expanded = false;
    // loading: the element, or the list it names as its popup
    const own = ['aria-controls', 'aria-owns'].flatMap(n => (attr(n) || '').split(/\s+/)).filter(Boolean);
    if (attr('aria-busy') === 'true' || own.some(id => byId(el, id)?.getAttribute('aria-busy') === 'true')) f.busy = true;
    const cur = attr('aria-current');
    if (cur && cur !== 'false') f.current = cur === 'true' ? 'yes' : cur;
    if (attr('aria-modal') === 'true') f.modal = true;
    const desc = textOf(el, attr('aria-describedby')) || D.clean(attr('aria-description'));
    if (desc) f.description = desc;
    if (attr('aria-invalid') && attr('aria-invalid') !== 'false') {
      const err = textOf(el, attr('aria-errormessage'));
      if (err) f.error = err;
    }
    // the browser's own checks, on a field holding something (an empty required field is [required] already)
    if (native && el.willValidate && !el.validity.valid && !el.validity.valueMissing && el.validationMessage)
      f.browser_says = el.validationMessage;
    const pos = attr('aria-posinset'), size = attr('aria-setsize');
    if (pos) f.posinset = pos;
    if (size && size !== '-1') f.setsize = size;
    const rows = attr('aria-rowcount');
    if (rows && rows !== '-1') f.rows = rows;
    const ad = attr('aria-activedescendant');
    if (ad) f.activedescendant = byId(el, ad);
    return f;
  }
  if (a instanceof Element) {
    const f = facts(a, b);
    delete f.activedescendant;
    return f;
  }
  const q = s => JSON.stringify(D.clean(s).slice(0, 150));
  const wanted = new Set(a);
  const out = {};
  const add = (ref, note) => (out[ref] = out[ref] || []).push(note);
  const all = [];
  const walk = root => { for (const e of root.querySelectorAll('*')) { all.push(e); if (e.shadowRoot) walk(e.shadowRoot); } };
  walk(document);
  const highlighted = [];
  for (const el of all) {
    const ref = el._ariaRef?.ref;
    if (!ref || !wanted.has(ref)) continue;
    const f = facts(el, el._ariaRef.role);
    if (f.valuetext != null || f.valuenow != null) add(ref, `[value=${q(f.valuetext ?? f.valuenow)}]`);
    if (f.min != null || f.max != null) add(ref, `[range=${f.min ?? ''}..${f.max ?? ''}]`);
    for (const k of ['min', 'max', 'step']) if (f['html_' + k] != null) add(ref, `[${k}=${q(f['html_' + k])}]`);
    if (f.files) add(ref, f.files.length ? `[file=${q(f.files.join(', '))}]` : '[no file chosen]');
    if (f.maxlength != null) add(ref, `[maxlength=${f.maxlength}]`);
    if (f.pattern) add(ref, `[pattern=${q(f.pattern)}]`);
    if (f.text) add(ref, `[text=${q(f.text)}]`);
    if (f.placeholder) add(ref, `[placeholder=${q(f.placeholder)}]`);
    if (f.required) add(ref, '[required]');
    if (f.readonly) add(ref, '[readonly]');
    if (f.haspopup) add(ref, `[haspopup=${f.haspopup}]`);
    if (f.autocomplete) add(ref, `[autocomplete=${f.autocomplete}]`);
    if (f.multiselectable) add(ref, '[multiselectable]');
    if (f.groups) add(ref, `[groups=${JSON.stringify(f.groups.join(' | ').slice(0, 300))}]`);
    if (f.pressed === false) add(ref, '[pressed=false]');
    if (f.expanded === false) add(ref, '[expanded=false]');
    if (f.busy) add(ref, '[busy]');
    if (f.current) add(ref, `[current=${f.current}]`);
    if (f.modal) add(ref, '[modal]');
    if (f.description) add(ref, `[description=${q(f.description)}]`);
    if (f.error) add(ref, `[error=${q(f.error)}]`);
    if (f.browser_says) add(ref, `[browser says=${q(f.browser_says)}]`);
    if (f.posinset && f.setsize) add(ref, `[item ${f.posinset} of ${f.setsize}]`);
    else if (f.setsize) add(ref, `[of ${f.setsize}]`);
    if (f.rows) add(ref, `[rows=${f.rows}]`);
    if (f.activedescendant) highlighted.push(f.activedescendant);
  }
  for (const h of highlighted) {
    const ref = h?._ariaRef?.ref;
    if (ref && wanted.has(ref)) add(ref, '[highlighted]');
  }
  for (const [ref, s] of revealed(all, wanted)) add(ref, `[on ${s.how} shows: ${s.names.join(', ')}]`);
  return out;

  // Controls the page's stylesheet hides until the pointer is over an element (or the focus is inside it): the
  // snapshot leaves hidden things out, so the element that reveals them says what it would show. Read from the
  // style rules themselves (a selector with :hover / :focus-within / :focus followed by a descendant part).
  function revealed(all, wanted) {
    const HAS = /:(hover|focus-within|focus)\b/, PSEUDOS = /:(hover|focus-within|focus)\b/g;
    const CONTROL = D.ACTS;
    const shows = st => st.visibility === 'visible' || (st.display && st.display !== 'none') || (st.opacity && +st.opacity > 0);
    const hidden = x => { const c = getComputedStyle(x); return c.visibility === 'hidden' || c.display === 'none' || +c.opacity === 0; };
    const roots = [document, ...all.filter(e => e.shadowRoot).map(e => e.shadowRoot)];
    const found = new Map();                      // ref -> {how, names}
    const rules = [];
    const collect = list => { for (const r of list) { if (r.selectorText) rules.push(r); else if (r.cssRules) collect(r.cssRules); } };
    for (const root of roots) for (const sheet of root.styleSheets || []) { try { collect(sheet.cssRules); } catch {} }
    for (const r of rules) {
      if (!HAS.test(r.selectorText) || !shows(r.style)) continue;
      for (const sel of r.selectorText.split(',')) {
        const at = sel.search(HAS);
        if (at < 0) continue;
        const end = sel.slice(at).search(/[\s>+~]/);
        if (end < 0) continue;                    // the element changes itself only: nothing new appears
        const trigger = sel.slice(0, at + end).replace(PSEUDOS, '').trim() || '*';
        const target = sel.replace(PSEUDOS, '').trim();
        const how = /:hover\b/.test(sel) ? 'hover' : 'focus';
        for (const root of roots) {
          let ts;
          try { ts = root.querySelectorAll(trigger); } catch { continue; }
          for (const t of ts) {
            let hits;
            try { hits = [...t.querySelectorAll(target)].filter(hidden); } catch { continue; }
            const names = [];
            for (const h of hits) for (const c of h.matches(CONTROL) ? [h] : h.querySelectorAll(CONTROL)) {
              const role = c.getAttribute('role') || (c.tagName === 'A' ? 'link' : c.tagName === 'BUTTON' ? 'button' : c.tagName.toLowerCase());
              names.push(`${role} ${q(c.getAttribute('aria-label') || c.innerText || c.textContent)}`);
            }
            if (!names.length) continue;
            // the trigger itself, or the first thing inside it the snapshot gave a ref (hovering it hovers the trigger)
            const holder = [t, ...t.querySelectorAll('*')].find(e => e._ariaRef?.ref && wanted.has(e._ariaRef.ref)
              && !hits.some(h => h.contains(e)));
            if (!holder) continue;
            const ref = holder._ariaRef.ref;
            const s = found.get(ref) || { how, names: [] };
            if (how === 'hover') s.how = 'hover';
            for (const n of names) if (!s.names.includes(n)) s.names.push(n);
            found.set(ref, s);
          }
        }
      }
    }
    return found;
  }
});

// The snapshot text with the notes written in before each line's ref. Never fails the snapshot: a frame that
// can't be read gets no notes.
async function addNotes(page, text) {
  const refs = [...text.matchAll(/\[ref=((?:f\d+)?e\d+)\]/g)].map(m => m[1]);
  if (!refs.length) return text;
  const notes = {};
  await Promise.all(page.frames().map(async f => {
    try {
      let timer;
      const got = await Promise.race([f.evaluate(NOTES, refs), new Promise(r => { timer = setTimeout(() => r({}), MCP_ACTION_MS); })])
        .finally(() => clearTimeout(timer));
      Object.assign(notes, got);
    } catch {}
  }));
  return text.replace(/\[ref=((?:f\d+)?e\d+)\]/g, (m, ref) => notes[ref] ? `${notes[ref].join(' ')} ${m}` : m);
}

// Every snapshot Playwright MCP puts in a reply is taken by Tab.captureSnapshot: write the notes into its text.
function install(Tab) {
  const capture = Tab.prototype.captureSnapshot;
  Tab.prototype.captureSnapshot = async function (...args) {
    const snap = await capture.apply(this, args);
    if (snap?.ariaSnapshot) snap.ariaSnapshot = await addNotes(this.page, snap.ariaSnapshot).catch(() => snap.ariaSnapshot);
    return snap;
  };
}

module.exports = { NOTES, addNotes, install };
