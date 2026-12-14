// What the tools count as a field, a choice, an option and a list, and how they read an element (shown, label, text,
// disabled, kind), defined once. Every page-side helper runs through inPage(), which puts these definitions in front of
// it: a function sent into the page loses everything outside its own body, so without this each helper would carry
// its own copy, and copies drift apart.
//
// Rule: no selector for fields, choices, options or lists is written anywhere else (tests/test_page_defs.py checks).

// One on/off box: native or ARIA checkbox, radio, switch, or a button that says it is pressed or not.
const CHOICE = 'input[type=radio],input[type=checkbox],[role=radio],[role=checkbox],[role=switch],' +
               'button[aria-pressed=true],button[aria-pressed=false],[role=button][aria-pressed=true],[role=button][aria-pressed=false]';
// A menu item that is ticked or not: an on/off box when given itself, but part of an open list otherwise.
const MENU_CHOICE = '[role=menuitemradio],[role=menuitemcheckbox]';
// Anything a person fills: every kind the tool has a procedure for. A button that says it opens a list is one.
const FIELD = CHOICE + ',input:not([type=hidden]),select,textarea,[role=combobox],[role=textbox],[role=searchbox],' +
              '[role=spinbutton],[role=slider],[role=listbox],[contenteditable]:not([contenteditable=false]),' +
              'button[aria-haspopup]:not([aria-haspopup=false]),[role=button][aria-haspopup]:not([aria-haspopup=false])';
// One option of an open list (listbox, grid, tree, menu).
const OPTION = '[role=option],[role=gridcell],[role=treeitem],[role=menuitem],' + MENU_CHOICE;
// A list that holds options.
const LIST = '[role=listbox],[role=menu],[role=tree],[role=grid]';
// A box around one question's choices.
const GROUP = 'fieldset,[role=radiogroup],[role=group]';
// Anything a click acts on: every field, and links, buttons and menu items.
const ACTS = FIELD + ',a[href],button,[role=button],[role=link],[role=menuitem]';
// One record of a table or grid.
const RECORD = 'table tbody tr,[role=grid] [role=row],[role=table] [role=row]';
// What a page uses to say something: alerts, status lines, dialogs.
const MESSAGE = '[role=alert],[role=status],[role=dialog],[role=alertdialog],[aria-live=assertive],[aria-live=polite]';

// A heading a part of the page sits under.
const HEADING = 'h1,h2,h3,h4,h5,h6,[role=heading]';

const SEL = { CHOICE, MENU_CHOICE, FIELD, OPTION, LIST, GROUP, ACTS, RECORD, MESSAGE, HEADING };

// The definitions as they run in the page. Self-contained: it sees only its argument and the page.
function defs(S) {
  const D = { ...S };
  D.clean = t => String(t ?? '').replace(/\s+/g, ' ').trim();
  // Marks drawn around a name that are how it is shown, not part of it: a required "*", a caret that says a click
  // opens a list ("India ▾"), a mark after an item that says it opens another level ("Job Board ›").
  D.bareName = t => D.clean(t).replace(/^[*\s]+/u, '').replace(/[\s*›»>▸▶►❯⟩→▾▼▿⌄⏷⌵⯆]+$/u, '');
  // Text is compared as a person reads it, by the browser's own Unicode rules: any case, any accent, letters a
  // language writes two ways ("ß" and "ss", "Ł" and "L"), curly or straight quotes, all the same. A finer strength
  // ('accent', then 'variant': case and other marks too) reads the spelling, for telling such texts apart.
  const COLLATORS = {};
  const collator = s => COLLATORS[s] ??= new Intl.Collator('und', { usage: 'search', sensitivity: s });
  const SEGMENTER = new Intl.Segmenter('und', { granularity: 'word' });
  const one = (a, b, s = 'base') => collator(s).compare(a, b) === 0;
  D.same = (a, b, s) => one(D.bareName(a), D.bareName(b), s);
  // the pieces of a text: its words, with their edges where the browser's word rules put them, and the signs
  // between them
  const pieces = t => [...SEGMENTER.segment(D.bareName(t))].map(s => s.segment).filter(s => s.trim());
  // where `want`'s pieces run inside `text`, in order and each whole
  const runs = (text, want, s) => {
    const t = pieces(text), w = pieces(want), at = [];
    if (!w.length) return at;
    for (let i = 0; i + w.length <= t.length; i++) if (w.every((x, k) => one(t[i + k], x, s))) at.push(i);
    return at;
  };
  // the text holds the answer as whole words ("Chennai, Tamil Nadu" holds "Tamil Nadu"; "Zürich" never "rich")
  D.holds = (text, want, s) => runs(text, want, s).length > 0;
  D.timesHeld = (text, want) => runs(text, want).length;
  // the text starts with `want`, even inside a word ("Indian" starts with "India")
  D.leads = (text, want, s) => {
    const t = D.bareName(text), w = D.bareName(want);
    if (!w) return false;
    for (let i = 1; i <= t.length; i++) if (one(t.slice(0, i), w, s)) return true;
    return false;
  };
  // An answer's steps through a list: "A › B › C" or "A > B > C"; a plain answer is one step. A ">" parts steps only
  // with space around it: written inside text ("<b>", "x>1") it names no path.
  D.steps = t => (Array.isArray(t) ? t : String(t ?? '').split(/\s*›\s*|\s+>\s+/)).map(D.bareName).filter(Boolean);
  // two paths with the same steps, each the same text
  D.samePath = (a, b) => { const x = D.steps(a), y = D.steps(b); return x.length === y.length && x.every((s, i) => D.same(s, y[i])); };
  // Every match in the document and inside every open shadow root in it: a person sees what web components draw,
  // and Playwright's own locators reach it the same way.
  D.deepAll = (sel, root = document) => {
    const out = [...root.querySelectorAll(sel)];
    if (root.shadowRoot) out.push(...D.deepAll(sel, root.shadowRoot));
    for (const e of root.querySelectorAll('*')) if (e.shadowRoot) out.push(...D.deepAll(sel, e.shadowRoot));
    return out;
  };
  // the element with this id in the element's own shadow root, then each enclosing one, then the document
  D.byId = (el, id) => {
    for (let r = el?.getRootNode?.(); r; r = r.host?.getRootNode?.()) {
      const hit = r.getElementById?.(id);
      if (hit) return hit;
      if (!r.host) break;
    }
    return document.getElementById(id);
  };
  // drawn: it has a box with area and is not hidden by CSS visibility (an opacity-0 native box under a drawn
  // stand-in is still the real control)
  D.drawn = e => {
    if (!e || !e.getClientRects().length) return false;
    const r = e.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden';
  };
  // seen: drawn and not transparent; what counts for lists and options a person reads
  D.seen = e => D.drawn(e) && (!e.checkVisibility || e.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  D.disabled = e => !!(e.disabled || e.closest('fieldset[disabled]') || e.closest('[aria-disabled=true]'));
  // the element's name as a person reads it next to it: its <label>, aria-label, aria-labelledby, a fieldset's legend
  D.labelOf = e => {
    if (!e) return '';
    const lab = e.labels && e.labels[0] && e.labels[0].innerText;
    const by = (e.getAttribute('aria-labelledby') || '').split(/\s+/).filter(i => i && i !== e.id)
      .map(i => D.byId(e, i)?.innerText || '').join(' ');
    return D.clean(lab || e.getAttribute('aria-label') || by ||
                   (e.tagName === 'FIELDSET' ? e.querySelector('legend')?.innerText : '') || '');
  };
  // the text drawn inside an element as a person sees it, following slots to the text a component shows through them
  D.drawnText = n => n.nodeType === 3 ? n.data :
    n.nodeType !== 1 ? '' :
    n.localName === 'slot' ? n.assignedNodes({ flatten: true }).map(D.drawnText).join(' ') :
    [...(n.shadowRoot || n).childNodes].map(D.drawnText).join(' ');
  // Matching uses the explicit accessible name, otherwise the first visible line; replies retain the whole row.
  D.optionName = e => {
    const raw = D.labelOf(e) || (D.clean(e.innerText) ? String(e.innerText) : '') ||
                (D.clean(e.textContent) ? String(e.textContent) : '') || D.drawnText(e);
    return D.bareName(String(raw || '').split(/\n/).find(t => t.trim()) || '');
  };
  D.optionText = e => D.clean(e.innerText) || D.clean(e.textContent) || D.clean(D.drawnText(e)) || D.optionName(e);
  // Repeated names need their visible group heading both when choosing and when proving the saved selection.
  D.listboxItems = e => {
    const all = [...e.querySelectorAll(D.OPTION)].filter(D.seen).map(o => {
      const g = o.closest('[role=group]');
      return { o, text: D.optionText(o), canonical: D.optionName(o), head: g && e.contains(g) ? D.labelOf(g) : '',
               on: o.getAttribute('aria-selected') === 'true' };
    });
    for (const x of all) {
      const repeated = x.head && all.filter(y => D.same(y.canonical, x.canonical)).length > 1;
      x.name = repeated ? `${x.head} › ${x.text}` : x.text;
      x.matchName = repeated ? `${x.head} › ${x.canonical}` : x.canonical;
    }
    return all;
  };
  D.searchResponse = e => {
    const ids = (e.getAttribute('aria-controls') || '').split(/\s+/).filter(Boolean);
    if (ids.some(id => D.seen(D.byId(e, id)))) return true;
    const scope = e.parentElement;
    return !!scope && [...scope.querySelectorAll('*')].some(x => D.seen(x) && !x.children.length && /^(no (matches|results)|searching|loading)\b/i.test(D.clean(x.innerText)));
  };
  D.pending = e => {
    const scope = e.parentElement;
    return !!scope && [...scope.querySelectorAll('*')].some(x => D.seen(x) && !x.children.length && /^(searching|loading|please wait)\b/i.test(D.clean(x.innerText)));
  };
  // a box that marks a list of options as its popup (a combobox, a listbox or menu popup, typeahead suggestions)
  D.marksList = e => {
    const pop = e.getAttribute('aria-haspopup'), auto = e.getAttribute('aria-autocomplete');
    return e.getAttribute('role') === 'combobox' || (!!pop && pop !== 'false' && pop !== 'dialog') || (!!auto && auto !== 'none');
  };
  D.dateHint = e => {
    const cell = e.closest('td,[role=cell],[role=gridcell]');
    const header = cell?.closest('table')?.tHead?.rows[0]?.cells[cell.cellIndex]?.innerText || '';
    return /\bdate\b|dd.{0,3}mm|yyyy/i.test([D.labelOf(e), e.getAttribute('placeholder'), e.getAttribute('pattern'), header].join(' '));
  };
  // the order of day and month the field itself states ("DD/MM/YYYY", "mm/dd/yyyy" in its label, placeholder or
  // description): 'dmy', 'mdy', or null when it states none
  D.dateOrder = e => {
    const ids = (e.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    const text = [D.labelOf(e), e.getAttribute('placeholder'), ...ids.map(id => D.byId(e, id)?.innerText || '')].join(' ');
    const m = text.match(/\b(dd|mm)\s*[\/.\- ]\s*(dd|mm)\s*[\/.\- ]\s*(yyyy|yy)\b/i);
    return m && m[1].toLowerCase() !== m[2].toLowerCase() ? (m[1].toLowerCase() === 'dd' ? 'dmy' : 'mdy') : null;
  };
  D.blockingDialog = e => {
    const r = e.getBoundingClientRect();
    const hit = D.drawn(e) ? e.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
    const dialog = [...e.ownerDocument.querySelectorAll('[aria-modal=true],dialog[open]')].find(x => D.seen(x) && !x.contains(e) &&
      (!hit || x.contains(hit) || (hit !== e.ownerDocument.body && hit.contains(x))));
    return dialog ? D.clean(D.labelOf(dialog) || dialog.innerText).slice(0, 180) : null;
  };
  // Only fresh, repeated, pointer-operated rows below this box are suggestions without marked roles.
  D.looseItems = (e, prior) => {
    if (!prior) return [];
    const was = new Set(prior), r = e.getBoundingClientRect();
    let scope = e.parentElement;
    for (let n = 0; scope && n < 3 && scope !== e.ownerDocument.body; n++, scope = scope.parentElement) {
      const rows = [...scope.querySelectorAll('div,li')].filter(x => {
        if (was.has(x) || !D.seen(x) || x.contains(e) || x.closest('a[href],button') || x.closest(D.LIST) || x.querySelector(D.FIELD)) return false;
        if ([...x.children].some(c => D.clean(c.innerText))) return false;
        const b = x.getBoundingClientRect();
        return D.clean(x.innerText) && getComputedStyle(x).cursor === 'pointer' &&
          b.top >= r.bottom - 2 && b.top < r.bottom + 600 && Math.abs(b.left - r.left) < Math.max(80, r.width / 2);
      });
      const repeated = rows.filter(x => rows.filter(y => y.parentElement === x.parentElement && y.tagName === x.tagName).length > 1);
      if (repeated.length) return repeated;
    }
    return [];
  };
  D.calendarRoot = (e, prior) => {
    const was = new Set(prior || []);
    const owned = (e.getAttribute('aria-controls') || '').split(/\s+/);
    const grids = [...e.ownerDocument.querySelectorAll('[role=grid]')].filter(D.seen);
    const roots = [...new Set(grids.map(g => g.closest('[role=dialog]') || g))].filter(x => !was.has(x) || owned.includes(x.id));
    return roots.length === 1 ? roots[0] : null;
  };
  D.calendarItems = (e, prior) => {
    const root = D.calendarRoot(e, prior);
    if (!root) return [];
    return [...root.querySelectorAll('button,[role=button],[role=gridcell]')].filter(D.seen).map(el => {
      const name = D.labelOf(el) || D.optionText(el);
      const ms = /[a-z]/i.test(name) && /\b\d{4}\b/.test(name) ? Date.parse(name) : NaN;
      const d = new Date(ms);
      const iso = Number.isFinite(ms) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null;
      return { el, name, iso };
    });
  };
  D.calendarState = (e, prior) => {
    const items = D.calendarItems(e, prior);
    return items.map(({ name, iso }) => ({ name, iso }));
  };
  D.calendarItem = (e, [prior, choice]) => D.calendarItems(e, prior).find(x => choice.iso ? x.iso === choice.iso : x.name === choice.name)?.el || null;
  // A month's name or its start ("Nov", "Sept") -> 0-11; -1 for anything else.
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  D.monthIndex = t => {
    const w = D.clean(t || '').toLowerCase().replace(/\.$/, '');
    return w.length >= 3 ? MONTHS.findIndex(m => m.startsWith(w)) : -1;
  };
  // A calendar drawn as a table of day numbers whose days are not named as dates: the one shown table (or grid) of
  // at least 28 numbered cells, outside the box, preferring one drawn since `prior`; the panel is the table's widest
  // ancestor that holds neither the box nor a field that was there before. What it shows is read from the panel
  // alone: the month and year from its own month list and year list (lists whose every option is a month name, or a
  // year), else from its text ("November 2004"); its previous and next controls by their names; its days as the run
  // of numbered cells counting up from 1 (cells of the months around it are not part of the run).
  D.calendarParts = (e, prior) => {
    const was = new Set(prior || []);
    const doc = e.ownerDocument;
    const number = x => /^\d{1,2}$/.test(D.clean(x.innerText || ''));
    const tables = [...doc.querySelectorAll('table,[role=grid]')].filter(t => D.seen(t) && !t.contains(e) &&
      [...t.querySelectorAll('td,[role=gridcell]')].filter(number).length >= 28);
    const fresh = tables.filter(t => !was.has(t));
    const table = tables.length === 1 ? tables[0] : fresh.length === 1 ? fresh[0] : null;
    if (!table) return null;
    let root = table;
    for (let p = root.parentElement; p && p !== doc.body && !p.contains(e); p = p.parentElement) {
      if ([...p.querySelectorAll(D.FIELD)].some(x => was.has(x) && D.seen(x))) break;
      root = p;
    }
    const lists = [...root.querySelectorAll('select')].filter(s => D.seen(s) && s.options.length && !table.contains(s));
    const monthList = lists.find(s => [...s.options].every(o => D.monthIndex(o.text) >= 0)) || null;
    const yearList = lists.find(s => [...s.options].every(o => /^\d{4}$/.test(D.clean(o.text)))) || null;
    let m = monthList ? D.monthIndex(monthList.selectedOptions[0]?.text) : -1;
    let y = yearList ? +D.clean(yearList.selectedOptions[0]?.text || '') : NaN;
    if (m < 0 || !(y > 0)) {
      const words = [];
      for (const walk = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT); walk.nextNode();) {
        const p = walk.currentNode.parentElement;
        if (p && D.seen(p) && !table.contains(p) && !p.closest('select')) words.push(walk.currentNode.nodeValue);
      }
      const said = D.clean(words.join(' '));
      if (m < 0) m = (said.match(/[a-z]{3,9}\.?/gi) || []).map(D.monthIndex).find(i => i >= 0) ?? -1;
      if (!(y > 0)) y = +(said.match(/\b(1[89]|20|21)\d{2}\b/) || [NaN])[0];
    }
    const named = x => D.clean(D.labelOf(x) || x.getAttribute('title') || x.innerText || '');
    const moves = [...root.querySelectorAll('a,button,[role=button]')].filter(x => D.seen(x) && !table.contains(x));
    const prev = moves.find(x => /\bprev(ious)?\b|^[‹«<]$/i.test(named(x)) && !/\byear\b/i.test(named(x))) || null;
    const next = moves.find(x => /\bnext\b|^[›»>]$/i.test(named(x)) && !/\byear\b/i.test(named(x))) || null;
    const cells = [...table.querySelectorAll('td,[role=gridcell]')].filter(number)
      .map(c => ({ n: +D.clean(c.innerText), el: c.querySelector('a,button,[role=button]') || c }));
    const start = cells.findIndex(c => c.n === 1);
    const days = [];
    for (let i = start; i >= 0 && i < cells.length && cells[i].n === days.length + 1; i++) days.push(cells[i]);
    return { root, monthList, yearList, prev, next, days, m, y };
  };
  // What the calendar shows, as plain data: { y, m (0-11), days: [1..n], months / years: what its lists offer, in
  // order (null without the list), prev, next: whether it has them }; null when no such calendar is shown.
  D.calendarView = (e, prior) => {
    const c = D.calendarParts(e, prior);
    return c && { y: c.y, m: c.m, days: c.days.map(d => d.n), prev: !!c.prev, next: !!c.next,
                  months: c.monthList ? [...c.monthList.options].map(o => D.monthIndex(o.text)) : null,
                  years: c.yearList ? [...c.yearList.options].map(o => +D.clean(o.text)) : null };
  };
  // One control of that calendar: 'month' / 'year' (its list), 'prev' / 'next', or a day number.
  D.calendarControl = (e, [prior, what]) => {
    const c = D.calendarParts(e, prior);
    if (!c) return null;
    if (typeof what === 'number') return c.days.find(d => d.n === what)?.el || null;
    return { month: c.monthList, year: c.yearList, prev: c.prev, next: c.next }[what] || null;
  };
  D.submits = e => { const b = e.closest('button,input'); return !!b?.form && /^(submit|image)$/.test(b.type); };
  // Saved pieces are read separately; input queries, labels, hints and offered options are not records.
  // the lists a control names as its own popup (aria-controls / aria-owns, on it or on the box in it)
  D.ownLists = e => {
    const box = D.popupOwner(e), out = [];
    for (const a of ['aria-controls', 'aria-owns'])
      for (const id of (box.getAttribute(a) || '').split(/\s+/).filter(Boolean)) { const d = D.byId(box, id); if (d) out.push(d); }
    return out;
  };
  // what a question shows as its answer; a one-row list in it is a record, unless it is the field's own popup
  D.answerTexts = (e, field = null) => {
    const own = field ? D.ownLists(field) : [];
    const out = [];
    const skip = 'input,textarea,label,[role=alert],[role=status],button';
    const walk = e.ownerDocument.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const p = walk.currentNode.parentElement;
      const t = D.clean(walk.currentNode.nodeValue);
      const option = p?.closest(D.OPTION);
      const chosen = option && (option.getAttribute('aria-selected') === 'true' || D.checked(option));
      const list = option?.closest(D.LIST);
      const record = list && e.contains(list) && !own.some(l => l.contains(list)) && [...list.querySelectorAll(D.OPTION)].filter(D.seen).length === 1;
      if (t && p && D.seen(p) && !p.closest(skip) && (!option || chosen || record)) out.push(t);
    }
    return out;
  };
  D.isChoice = e => e.matches(D.CHOICE);
  // the text of the last heading before the element on its page ('' when none)
  D.headingOf = e => {
    let last = '';
    for (const h of e.ownerDocument.querySelectorAll(D.HEADING))
      if (!h.contains(e) && (h.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)) last = D.clean(h.innerText || h.textContent);
    return last;
  };
  // the answer a field shows as its own: a select's chosen options, a box's text, the text of a button that shows its
  // choice; '' for anything else
  D.ownValue = e => D.clean(e.selectedOptions ? [...e.selectedOptions].map(o => o.textContent).join(' ')
    : D.typing(e) || e.tagName === 'INPUT' ? e.value : D.popupButton(e) ? e.innerText : '');
  // a choice's own text: its name, else the text drawn with it
  D.choiceText = i => D.bareName(D.labelOf(i) || (!i.matches('input') && i.innerText) || i.closest('label')?.innerText ||
                                   i.parentElement?.innerText || i.value);
  // a box that takes typed text
  D.typing = e => e.isContentEditable || (e.tagName === 'TEXTAREA') ||
    (e.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|image|file|hidden|range|color)$/.test(e.type));
  D.isToggle = e => e.matches('button,[role=button]') && ['true', 'false'].includes(e.getAttribute('aria-pressed'));
  D.checked = e => D.isToggle(e) ? e.getAttribute('aria-pressed') === 'true'
    : ('checked' in e && e.type ? e.checked : e.getAttribute('aria-checked') === 'true');
  // a field a person can operate: drawn; or a file input (worked through its button); or a checkbox / radio the
  // page hides behind a drawn label (ticked through that label). A widget's own helper input, kept out of the tab
  // order or hidden from assistive tech, is not one.
  D.operable = e => {
    if (e.tagName === 'INPUT' && (e.getAttribute('aria-hidden') === 'true' || e.getAttribute('tabindex') === '-1')) return false;
    if (D.drawn(e) || (e.tagName === 'INPUT' && e.type === 'file')) return true;
    return e.tagName === 'INPUT' && /^(checkbox|radio)$/.test(e.type) && [...(e.labels || [])].some(D.drawn);
  };
  // a field that is not a box: it shows its choice as its own text (a button that opens a list, a combobox drawn as one)
  D.popupButton = e => !/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) &&
    ((e.getAttribute('aria-haspopup') || 'false') !== 'false' || e.getAttribute('role') === 'combobox');
  // the element that owns a popup list (carries aria-controls / aria-expanded): the box itself, or the input in it
  D.popupOwner = e => e.matches('input,[role=combobox],button') ? e : (e.querySelector('input,[role=combobox]') || e);
  // the element keys go to: the box itself, or the text box in it
  D.keyBox = e => e.matches('input,textarea,select,[contenteditable]') ? e : (e.querySelector('input,textarea,[contenteditable]') || e);
  // the fields inside a target that a person can operate
  D.fieldsIn = el => D.deepAll(D.FIELD, el).filter(D.operable);
  // A target -> the element to work on. A label: its control. A field: itself. Anything else (a question's box, a
  // row, a group): what it holds. One field inside: that field. Only choices inside, several: the target itself,
  // as one question's choices. Nothing inside, or several fields that are not all choices: the target, and kindOf
  // says which.
  D.controlOf = el => {
    if (el.tagName === 'LABEL' && el.control) return el.control;
    if (el.matches(D.FIELD)) return el;
    const inside = D.fieldsIn(el);
    if (inside.length === 1) return inside[0];
    return el;
  };
  // What kind of field it is, from what the page marks on it: { kind, ... }. Kinds: check, group, listbox, select,
  // file, slider, choice, date, datepart, text, several (holds more than one field that are not one question's choices),
  // other (nothing the page marks as a field).
  D.kindOf = el => {
    const tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || '').toLowerCase();
    const role = el.getAttribute('role') || '';
    const toggle = D.isToggle(el);
    const label = (D.labelOf(el) ||
      (el.matches(D.CHOICE + ',' + D.MENU_CHOICE) ? D.clean(el.innerText) : '') || el.getAttribute('placeholder') || '').slice(0, 80);
    const base = { tag, type, role, label };
    if (toggle) return { ...base, kind: 'check', toggle: true };
    if (el.matches(D.CHOICE + ',' + D.MENU_CHOICE)) return { ...base, kind: 'check' };
    if (!el.matches(D.FIELD)) {
      const inside = D.fieldsIn(el);
      const choices = inside.filter(D.isChoice);
      if (choices.length > 1 && choices.length === inside.length)
        return { ...base, kind: 'group', many: choices.some(i => i.type === 'checkbox' || /checkbox|switch/.test(i.getAttribute('role') || '')) };
      if (inside.length > 1) {
        // several questions' boxes: GROUP_QUESTIONS names them; other fields: each named here
        if (choices.length && el.matches(D.GROUP)) return { ...base, kind: 'group', many: choices.some(i => i.type === 'checkbox') };
        return { ...base, kind: 'several', fields: inside.slice(0, 8).map(x => D.labelOf(x) || D.clean(x.innerText).slice(0, 40) ||
                                                                          x.getAttribute('placeholder') || x.tagName.toLowerCase()) };
      }
    }
    if (role === 'listbox') return { ...base, kind: 'listbox', many: el.getAttribute('aria-multiselectable') === 'true' };
    if (tag === 'select') return { ...base, kind: 'select', many: el.multiple,
                                   options: [...el.options].map(o => D.clean(o.text)),
                                   heads: [...el.options].map(o => o.parentElement.tagName === 'OPTGROUP' ? D.clean(o.parentElement.label) : '') };
    if (tag === 'input' && type === 'file') return { ...base, kind: 'file' };
    if ((tag === 'input' && type === 'range') || role === 'slider')
      return { ...base, kind: 'slider', min: el.getAttribute('min') ?? el.getAttribute('aria-valuemin'),
               max: el.getAttribute('max') ?? el.getAttribute('aria-valuemax') };
    const pop = el.getAttribute('aria-haspopup');
    const typeable = (tag === 'input' && !el.readOnly && !/^(button|submit|reset|image|color)$/.test(type)) ||
                     (tag === 'textarea' && !el.readOnly) || el.isContentEditable;
    if (typeable && /^(|text)$/.test(type) && D.dateHint(el)) return { ...base, kind: 'date', typeable: true };
    if (D.marksList(el))
      return { ...base, kind: 'choice', typeable,
               many: el.getAttribute('aria-multiselectable') === 'true' ||
                     !!D.byId(el, el.getAttribute('aria-controls') || '-')?.matches('[aria-multiselectable=true]') };
    // a box that calls itself a search box: what it holds is a query, not an answer
    const search = type === 'search' || role === 'searchbox' || (el.getAttribute('enterkeyhint') || '').toLowerCase() === 'search' ||
                   /\bsearch\b/i.test(el.getAttribute('placeholder') || '');
    // one part of a date drawn as month/day/year spin boxes in one group (its own label names the part, and its
    // nearest group holds another part)
    const PART = /^(month|day|year)$/i;
    if (role === 'spinbutton' && PART.test((el.getAttribute('aria-label') || '').trim())) {
      for (let g = el.parentElement, i = 0; g && i < 8; g = g.parentElement, i++)
        if ([...g.querySelectorAll('[role=spinbutton]')].filter(x => x !== el && PART.test((x.getAttribute('aria-label') || '').trim())).length)
          return { ...base, kind: 'datepart' };
    }
    if (typeable || role === 'textbox' || role === 'searchbox' || role === 'spinbutton') return { ...base, kind: 'text', search };
    return { ...base, kind: 'other', text: D.clean(el.innerText || el.getAttribute('title') || '').slice(0, 60),
             parts: (el.innerText || '').split('\n').map(D.clean).filter(Boolean).slice(0, 12).map(t => t.slice(0, 40)),
             readonly: (tag === 'input' || tag === 'textarea') && (el.readOnly || el.getAttribute('aria-readonly') === 'true'),
             pop: pop && pop !== 'false' ? (pop === 'true' ? 'menu' : pop) : null };
  };
  return D;
}

const PRELUDE = `const D = (${defs.toString()})(${JSON.stringify(SEL)});`;

// fn, run in the page with D in scope. Called as Playwright calls it: (element or arg, arg).
function inPage(fn) {
  // eslint-disable-next-line no-eval
  return (0, eval)(`(function (a, b) { ${PRELUDE} return (${fn.toString()})(a, b); })`);
}

// The kinds kindOf can return. Each must have a procedure in fill.js (tests/test_page_defs.py checks both ways).
const KINDS = ['check', 'group', 'listbox', 'select', 'file', 'slider', 'choice', 'date', 'datepart', 'text', 'several', 'other'];

// the same definitions on the tool's side, for names it compares there
const { bareName, same, holds, leads, steps, samePath } = defs(SEL);

module.exports = { SEL, inPage, defs, PRELUDE, KINDS, bareName, same, holds, leads, steps, samePath };
