// Person-like input, on unless FORMWRIGHT_HUMAN_INPUT=0: clicks and hovers arrive along a curved mouse path at an off-centre
// point, text is typed key by key at uneven speed with a real Shift for capitals and symbols. Patches the page's
// click/fill/type so every tool (the fill tool and Playwright MCP's own) moves the same way.
// Principles: the field deadline bounds every added wait; typing stops when its box is replaced or loses focus;
// secrets go in whole so redaction holds; text longer than one sentence, or too long to type in the time left, goes
// in whole, and says so.
const { AsyncLocalStorage } = require('node:async_hooks');
const { inPage } = require('./page');

const scope = new AsyncLocalStorage();
const states = new WeakMap();        // page -> { secrets, cursor, native mouse/keyboard calls }
const patched = new WeakSet();
const fills = new WeakMap();         // prototype -> its native fill
const rand = (a, b) => a + Math.random() * (b - a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const KEY_MS = 400;                  // average time one typed key takes on a heavy page, pauses and focus checks included

const shifted = Object.fromEntries([...'~!@#$%^&*()_+{}|:"<>?'].map((c, i) => [c, [...'`1234567890-=[]\\;\',./'][i]]));
const codes = Object.fromEntries([...'`-=[]\\;\',./'].map((c, i) => [c,
  ['Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash'][i]]));
const code = c => /[a-z]/i.test(c) ? `Key${c.toUpperCase()}` : /[0-9]/.test(c) ? `Digit${c}` : codes[c];
const needsShift = ch => shifted[ch] || /^[A-Z]$/.test(ch);

function check() {
  const s = scope.getStore();
  if (s?.ctl?.stopped) throw new Error('stopped: out of time');
  if (s?.end && Date.now() >= s.end) throw new Error('Timeout: action deadline exceeded');
}
async function pause(ms) {
  ms *= scope.getStore()?.timeScale ?? 1;
  const end = scope.getStore()?.end ?? Infinity;
  if (ms === 0) { check(); return; }
  await sleep(Math.max(0, Math.min(ms, end - Date.now()))); check();
}

// One action gets the caller's timeout (or 3 s), never past an enclosing deadline.
function operation(options, fn) {
  const parent = scope.getStore() || {};
  const timeout = options.timeout ?? 3000;
  return scope.run({ ...parent, end: Math.min(parent.end ?? Infinity, timeout ? Date.now() + timeout : Infinity) }, fn);
}
// Native calls made inside an action get only the time it has left.
function opts(options) {
  check();
  const end = scope.getStore()?.end;
  return { ...options, ...(Number.isFinite(end) ? { timeout: Math.max(1, end - Date.now()) } : {}) };
}

async function guard(h) {
  check();
  const ok = await h.evaluate(inPage(e => {
    let a = e.getRootNode().activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    const focused = e === a || e.contains(a);
    // where the focus went, as the page names it: tag, id/name/role, and its label when it has one
    let to = 'nothing';
    if (!focused && a && a !== a.ownerDocument.body && a !== a.ownerDocument.documentElement) {
      const label = D.clean(D.labelOf(a) || a.getAttribute('placeholder')).slice(0, 60);
      to = `<${a.tagName.toLowerCase()}${a.id ? ` id=${a.id}` : a.getAttribute('name') ? ` name=${a.getAttribute('name')}` : ''}` +
           `${a.getAttribute('role') ? ` role=${a.getAttribute('role')}` : ''}>${label ? ` ${JSON.stringify(label)}` : ''}`;
    }
    return { connected: e.isConnected, focused, to };
  }));
  check();
  if (!ok.connected) { const e = new Error('typing stopped: target was replaced'); e.code = 'TARGET_REPLACED'; throw e; }
  if (!ok.focused) throw new Error(`typing stopped: the box lost focus to ${ok.to}`);
}

async function active(page) {
  for (const f of [...page.frames()].reverse()) {
    const h = await f.evaluateHandle(() => {
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      return document.hasFocus() && a && a !== document.body && a !== document.documentElement && a.tagName !== 'IFRAME' ? a : null;
    });
    if (h.asElement()) return h.asElement();
    await h.dispose();
  }
  throw new Error('No focused typing target');
}

// Types key by key; false when the keys this page actually takes say the rest cannot land before the deadline
// (the caller then puts the whole text in at once rather than leave it cut).
async function type(page, text, h) {
  const s = states.get(page), keys = [...text], t0 = Date.now(), end = scope.getStore()?.end ?? Infinity;
  for (const [i, ch] of keys.entries()) {
    if (i >= 3 && (keys.length - i) * (Date.now() - t0) / i + 600 > end - Date.now()) return false;
    await guard(h);
    const base = shifted[ch] || (/^[A-Z]$/.test(ch) ? ch.toLowerCase() : null);
    if (base) {
      await s.down('Shift');
      try { await pause(rand(25, 75)); await guard(h); await s.press(code(base), { delay: rand(45, 105) * (scope.getStore()?.timeScale ?? 1) }); }
      finally { await s.up('Shift'); }
    } else await s.type(ch, { delay: rand(45, 105) * (scope.getStore()?.timeScale ?? 1) });
    await pause(rand(25, 130));
  }
  check();
  if (!await h.evaluate(e => e.isConnected)) { const e = new Error('typing stopped: target was replaced'); e.code = 'TARGET_REPLACED'; throw e; }
  return true;
}

function slowNote() {
  const ctl = scope.getStore()?.ctl;
  if (ctl) (ctl.inputNotes ??= []).push('keys landed too slowly here to type it all in the time left; put the rest in whole');
}

async function move(page, x, y) {
  const s = states.get(page), from = s.cursor, dx = x - from.x, dy = y - from.y, d = Math.hypot(dx, dy);
  if (d < 1) return;
  const n = 20, bend = Math.min(60, d * .15);
  for (let i = 1; i <= n; i++) {
    check();
    const t = i / n, u = t * t * (3 - 2 * t);
    await s.move(from.x + dx * u + Math.sin(Math.PI * u) * bend, from.y + dy * u);
    await pause(12);
  }
  s.cursor = { x, y };
}

function patchTarget(proto, pageFor) {
  if (patched.has(proto)) return;
  const nativeFill = proto.fill;
  fills.set(proto, nativeFill);
  patched.add(proto);

  // hover too: it moves the same pointer, so the path a later click starts from is where the pointer really is
  for (const name of ['click', 'dblclick', 'hover']) {
    const original = proto[name];
    proto[name] = async function (options = {}) {
      const page = await pageFor(this);
      if (!states.has(page) || options.trial || options.force) return original.call(this, options);
      return operation(options, async () => {
        await this.scrollIntoViewIfNeeded(opts(options));
        const b = await this.boundingBox();
        let chosen = options.position;
        if (b) {
          if (!chosen) {
            // an off-centre point only when the element itself is there (a label may hold a link elsewhere)
            const proposed = { x: b.width * rand(.22, .38), y: b.height * rand(.35, .65) };
            const safe = await this.evaluate((e, p) => {
              const r = e.getBoundingClientRect(), root = e.getRootNode();
              return (root.elementFromPoint ? root : e.ownerDocument).elementFromPoint(r.x + p.x, r.y + p.y) === e;
            }, proposed);
            if (safe) chosen = proposed;
          }
          const p = chosen || { x: b.width / 2, y: b.height / 2 };
          await move(page, b.x + p.x, b.y + p.y);
        }
        return original.call(this, opts({ ...options, ...(chosen ? { position: chosen } : {}) }));
      });
    };
  }

  for (const name of ['fill', 'type', 'pressSequentially']) {
    const original = proto[name];
    if (!original) continue;
    proto[name] = async function (value, options = {}) {
      const page = await pageFor(this);
      if (!states.has(page)) return original.call(this, value, options);
      return operation(options, async () => {
        const h = this.elementHandle ? await this.elementHandle(opts(options)) : this;
        const own = h !== this;
        try {
          const k = await h.evaluate(e => ({
            password: e.tagName === 'INPUT' && e.type === 'password',
            editable: (e.tagName === 'INPUT' && /^(text|email|password|search|tel|url)$/.test(e.type)) || e.tagName === 'TEXTAREA' || e.isContentEditable,
            readonly: e.readOnly, disabled: e.disabled,
          }));
          if (!k.editable || k.readonly || k.disabled) return original.call(this, value, opts(options));
          const text = String(value);
          const secret = k.password || states.get(page).secrets.has(value);
          // a person pastes prepared text; a sentence end followed by more text, or a line break, is more than one
          const paragraph = /[.!?]["')\]]*\s+\S/.test(text) || /\n/.test(text.trim());
          await h.click(opts(options));
          await guard(h);
          // typing is person-like; only text the time left cannot fit is put in whole
          const left = (scope.getStore()?.end ?? Infinity) - Date.now();
          const late = text.length * KEY_MS + [...text].filter(needsShift).length * 50 + 600 > left;
          const tooLong = !secret && (paragraph || late);
          if (secret || tooLong) {
            const full = name === 'fill' ? value : (await h.evaluate(e => e.value ?? e.textContent ?? '')) + value;
            if (tooLong) {
              const ctl = scope.getStore()?.ctl;
              if (ctl) (ctl.inputNotes ??= []).push(paragraph ? 'the text is longer than one sentence; put it in whole'
                                                              : 'the text was too long to type in the time left; put it in whole');
            }
            return nativeFill.call(this, full, opts(options));
          }
          const s = states.get(page);
          // a person clears a box only when it holds text; select-all in an empty box can mean something else
          // (a list widget reads it as "select every item")
          if (name === 'fill' && await h.evaluate(e => (e.value ?? e.textContent ?? '') !== '')) {
            await s.press('ControlOrMeta+a'); await guard(h); await s.press('Backspace');
          }
          const start = name === 'fill' ? '' : await h.evaluate(e => e.value ?? e.textContent ?? '');
          if (!await type(page, text, h)) { slowNote(); return nativeFill.call(this, start + text, opts(options)); }
        } finally { if (own) await h.dispose(); }
      });
    };
  }
}

// Called before every tool: patches the page once, refreshes the secrets it must never type key by key.
async function install(page, secrets = {}) {
  if (states.has(page)) { states.get(page).secrets = new Set(Object.values(secrets)); return; }
  const m = page.mouse, k = page.keyboard;
  states.set(page, {
    secrets: new Set(Object.values(secrets)), nativeHandleFill: null, cursor: { x: 0, y: 0 },
    move: m.move.bind(m), type: k.type.bind(k), press: k.press.bind(k), down: k.down.bind(k), up: k.up.bind(k),
  });
  k.type = async (text, options = {}) => operation(options, async () => {
    const h = await active(page);
    try {
      const secret = await h.evaluate(e => e.tagName === 'INPUT' && e.type === 'password');
      if (secret || states.get(page).secrets.has(text))
        return await states.get(page).nativeHandleFill.call(h, (await h.inputValue()) + text, opts(options));
      const start = await h.inputValue().catch(() => '');
      if (!await type(page, text, h)) { slowNote(); return await states.get(page).nativeHandleFill.call(h, start + text, opts(options)); }
    } finally { await h.dispose(); }
  });
  patchTarget(Object.getPrototypeOf(page.locator('body')), e => e.page());
  const h = await page.locator('body').elementHandle().catch(() => null);
  if (h) {
    states.get(page).nativeHandleFill = Object.getPrototypeOf(h).fill;
    patchTarget(Object.getPrototypeOf(h), async e => (await e.ownerFrame()).page());
    await h.dispose();
  }
}

module.exports = {
  on: process.env.FORMWRIGHT_HUMAN_INPUT !== '0',
  install,
  pause,
  withStopSignal: (signal, fn) => scope.run({...scope.getStore(), ctl: {get stopped() { return signal?.aborted; }}, timeScale: scope.getStore()?.timeScale ?? Number(process.env.PRACTICE_SPEED || 1)}, fn),
  nativeFill: (el, value, options) => { check(); return (fills.get(Object.getPrototypeOf(el)) || el.fill).call(el, value, opts(options)); },
  runField: (ctl, end, fn) => scope.run({ ctl, end }, fn),
  withTimeScale: (timeScale, fn) => scope.run({ ...scope.getStore(), timeScale }, fn),
  point: (page, x, y) => move(page, x, y),
  // `ready`, when given, is asked after the pointer arrives and before the button goes down; false = no press.
  async clickPoint(page, x, y, count = 1, ready = null) {
    await move(page, x, y);
    if (ready && !await ready()) return false;
    if (count === 2) await page.mouse.dblclick(x, y);
    else {
      await page.mouse.down();
      await page.mouse.up();
    }
    return true;
  },
  async wheel(page, x, y, dy) {
    await move(page, x, y);
    await page.mouse.wheel(0, dy);
  },
  async drag(page, from, to) {
    await move(page, from.x, from.y);
    await page.mouse.down();
    try {
      await move(page, to.x, to.y);
    } finally {
      await page.mouse.up();
    }
  },
  key: (page, key) => states.get(page).press(key),
  async paste(page, text) {
    await page.evaluate(value => navigator.clipboard.writeText(value), text);
    await states.get(page).press('ControlOrMeta+v');
  },
  wait: (page, ms) => page.clock.runFor(ms),
};
