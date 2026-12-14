// Person-like input, on unless FORMWRIGHT_HUMAN_INPUT=0: clicks and hovers arrive along a curved mouse path at an off-centre
// point, text is typed key by key at uneven speed with a real Shift for capitals and symbols. Patches the page's
// click/fill/type so every tool (the fill tool and Playwright MCP's own) moves the same way.
// Principles: the tool-call deadline bounds every added wait; the box is checked once before typing (focused, still
// on the page) and read back after, never between keys: a person does not stop per key, and the read-back proves it;
// secrets go in whole so redaction holds; text longer than one sentence, or too long to type in the time left, goes
// in whole, and says so.
const { AsyncLocalStorage } = require('node:async_hooks');
const { inPage } = require('./page');
const { TOOL_CALL_MS, MCP_ACTION_MS } = require('./tool_limit');

const scope = new AsyncLocalStorage();
const states = new WeakMap();        // page -> { secrets, cursor, native mouse/keyboard calls }
const patched = new WeakSet();
const fills = new WeakMap();         // prototype -> its native fill
const rand = (a, b) => a + Math.random() * (b - a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clicks = new WeakMap();
// One watchdog for a tool call; an enclosing filler supplies its own call deadline.
const FRAME_MS = 1000 / 60;
const HOLD = [45, 105], GAP = [25, 130], SHIFT_GAP = [25, 75];
const mean = ([lo, hi]) => (lo + hi) / 2;
const scale = () => scope.getStore()?.timeScale ?? 1;
const left = () => (scope.getStore()?.end ?? Infinity) - Date.now();

const shifted = Object.fromEntries([...'~!@#$%^&*()_+{}|:"<>?'].map((c, i) => [c, [...'`1234567890-=[]\\;\',./'][i]]));
const codes = Object.fromEntries([...'`-=[]\\;\',./'].map((c, i) => [c,
  ['Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash'][i]]));
const code = c => /[a-z]/i.test(c) ? `Key${c.toUpperCase()}` : /[0-9]/.test(c) ? `Digit${c}` : codes[c];
const needsShift = ch => shifted[ch] || /^[A-Z]$/.test(ch);

class InputTimeout extends Error {
  constructor(cause) {
    super('Time ran out waiting for the browser. Try a key press, a click at the visible coordinates, or put the text in whole.', { cause });
    this.code = 'INPUT_TIMEOUT';
  }
}

function check() {
  if (scope.getStore()?.ctl?.stopped || left() <= 0) throw new InputTimeout();
}

async function pause(ms) {
  check();
  if (ms * scale() > 0) await sleep(Math.min(ms * scale(), left()));
  check();
}

function stage(name) {
  const current = scope.getStore();
  const action = current?.action;
  if (action) action.stage = name;
  if (current?.ctl) current.ctl.step = name;
}

const READ_VALUE = e => e.isConnected && (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ||
  e.isContentEditable) ? (e.type === 'password' ? { protected: true } : { value: e.value ?? e.textContent ?? '' }) : null;

async function timeoutFacts(page, action, error) {
  const s = states.get(page);
  let field;
  if (action.target && !s.pending) {
    let timer;
    try {
      // Give read-back one frame plus the last measured read cost, without holding up the reply on a hung page.
      const reply = action.target.evaluate(READ_VALUE, undefined, { timeout: FRAME_MS + (s.readMs ?? 0) });
      field = await Promise.race([reply, new Promise(resolve => {
        timer = setTimeout(resolve, FRAME_MS + (s.readMs ?? 0));
      })]).catch(() => null);
    } finally { clearTimeout(timer); }
  }
  const step = action.total != null && action.stage === 'typing'
    ? `typing (${action.typed} of ${action.total} characters completed)` : action.stage;
  const effects = action.typed ? [...action.pressed, `${action.typed} characters were typed`] : action.pressed;
  const pressed = effects.length ? `${effects.join(', ')}.` : 'No button or key press was confirmed.';
  const pending = action.inFlight ? ' The last input was sent but its effect could not be confirmed.' : '';
  let value = '';
  if (action.target) {
    if (action.secret || field?.protected || s.secrets.has(field?.value)) value = ' The field value is protected.';
    else if (field) value = ` The field now holds ${JSON.stringify(field.value)}.`;
    else value = ' The field value could not be read.';
  }
  error.message = `Time ran out while ${step}. ${pressed}${pending}${value} ` +
    'Try a key press, a click at the visible coordinates, or put the text in whole.';
  return error;
}

function operation(page, fn, { target, budget } = {}) {
  const parent = scope.getStore() || {};
  const action = { stage: 'waiting for the element', target, pressed: [], typed: 0 };
  const end = Math.min(parent.end ?? Infinity, Date.now() + (budget == null ? TOOL_CALL_MS : budget));
  return scope.run({ ...parent, end, action }, async () => {
    try {
      if (states.get(page).pending) throw new InputTimeout();
      check();
      const result = await fn(action);
      check();
      return result;
    } catch (error) {
      if (error.code !== 'INPUT_TIMEOUT' && error.name !== 'TimeoutError') throw error;
      const timeout = await timeoutFacts(page, action, error.code === 'INPUT_TIMEOUT' ? error : new InputTimeout(error));
      if (parent.ctl) parent.ctl.inputTimeout = timeout.message;
      throw timeout;
    } finally {
      if (action.dispose) action.dispose.dispose().catch(() => {});
    }
  });
}

// Person-like first, plain Playwright if it cannot finish (never worse than plain Playwright). Whether the plain
// action may run is decided by what already reached the page: nothing pressed -> the plain action; text partly typed
// -> the plain action that replaces the whole value; a press sent or still in flight -> never again (a second press
// can send a form twice), the facts go to the caller. The tool call's own stop ends it without a plain try.
async function personFirst(page, what, person, plain, { target, budget, text = false } = {}) {
  let act = null;
  try {
    return await operation(page, a => { act = a; return person(a); }, { target, budget });
  } catch (error) {
    const store = scope.getStore();
    if (!act || states.get(page).pending || act.inFlight || (!text && act.pressed.length) ||
        store?.ctl?.stopped || store?.signal?.aborted) {
      act?.own?.dispose().catch(() => {});
      throw error;
    }
    let result;
    try {
      result = await plain(act);
    } catch (plainError) {
      // Both failed: the reply keeps what the person-like try established and the direct action's own error.
      if (plainError && typeof plainError === 'object')
        plainError.message = `${error?.message || error}\nThe direct ${what} also failed: ${plainError.message}`;
      throw plainError;
    }
    const why = String(error?.message || error).split('\n')[0];
    const msg = `The person-like ${what} could not finish (${why}); a direct ${what} was made.`;
    if (store?.ctl) (store.ctl.inputNotes ??= []).push(msg);
    else states.get(page).notes.push(msg);
    return result;
  }
}

// The native actionability wait retains its caller's timeout, bounded only by an enclosing tool deadline.
function opts(options = {}, remaining = left()) {
  check();
  const timeout = options.timeout || MCP_ACTION_MS;
  const available = Math.min(timeout, remaining);
  return Number.isFinite(available) ? { ...options, timeout: Math.max(1, available) } : options;
}

async function browserCall(page, fn) {
  check();
  const s = states.get(page);
  const call = fn();
  let timer, stop;
  const store = scope.getStore();
  const signal = store?.signal;
  try {
    return await Promise.race([call, new Promise((_, reject) => {
      stop = () => {
        // Only a dispatched input event (action.inFlight) cannot be recalled; non-mutating reads/moves
        // must not set s.pending or block personFirst fallback and subsequent calls.
        const settled = call.catch(() => {});
        if (store?.action?.inFlight) {
          const pending = settled.finally(() => {
            if (s.pending === pending) s.pending = null;
          });
          s.pending = pending;
        }
        reject(new InputTimeout());
      };
      const remaining = Math.min(left(), MCP_ACTION_MS);
      if (Number.isFinite(remaining)) timer = setTimeout(stop, Math.max(1, remaining));
      signal?.addEventListener('abort', stop, { once: true });
    })]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

function release(page, fn) {
  const s = states.get(page);
  if (!s.pending) return fn();
  const pending = s.pending.then(fn).catch(() => {}).finally(() => {
    if (s.pending === pending) s.pending = null;
  });
  s.pending = pending;
}

async function guard(page, h, after = false) {
  check();
  const ok = await browserCall(page, () => h.evaluate(inPage(e => {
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
  })));
  check();
  const head = after ? 'after typing' : 'typing stopped';
  if (!ok.connected) { const e = new Error(`${head}: target was replaced`); e.code = 'TARGET_REPLACED'; throw e; }
  // After the last key a page may move focus on by itself (a date part advancing): a fact for the reply, not a failure.
  if (!ok.focused && after) note(`after typing, the focus was on ${ok.to}`);
  else if (!ok.focused) throw new Error(`${head}: the box lost focus to ${ok.to}`);
}

async function active(page) {
  for (const f of [...page.frames()].reverse()) {
    const h = await browserCall(page, () => f.evaluateHandle(() => {
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      return document.hasFocus() && a && a !== document.body && a !== document.documentElement && a.tagName !== 'IFRAME' ? a : null;
    }));
    if (h.asElement()) return h.asElement();
    await h.dispose();
  }
  throw new Error('No focused typing target');
}

function keyTime(s, ch) {
  const shift = needsShift(ch);
  return (mean(HOLD) + mean(GAP) + (shift ? mean(SHIFT_GAP) : 0)) * scale() +
    (shift ? s.shiftMs ?? (s.keyMs ?? s.readMs ?? 0) : s.keyMs ?? s.readMs ?? 0);
}

const typingTime = (s, keys) => keys.reduce((ms, ch) => ms + keyTime(s, ch), 0);
const wholeTime = s => s.fillMs ?? (s.readMs ?? 0) + (s.keyMs ?? 0);

function note(message) {
  const ctl = scope.getStore()?.ctl;
  if (ctl) (ctl.inputNotes ??= []).push(message);
}

// Recheck the time left after each measured key so a renderer that slows down mid-entry can still take the whole value.
// The box is checked once before and once after typing, never per key: each check is a page round trip.
async function type(page, keys, h) {
  const s = states.get(page), action = scope.getStore().action;
  let shiftedCount = keys.filter(needsShift).length;
  stage('typing');
  await guard(page, h);
  const typingStarted = performance.now();
  for (const [i, ch] of keys.entries()) {
    const estimate = (keys.length - i - shiftedCount) * keyTime(s, 'a') + shiftedCount * keyTime(s, 'A');
    if (estimate + wholeTime(s) > left()) return false;
    const began = performance.now();
    let hold = rand(...HOLD) * scale();
    const gap = rand(...GAP);
    const base = shifted[ch] || (/^[A-Z]$/.test(ch) ? ch.toLowerCase() : null);
    if (base) {
      shiftedCount--;
      const shiftGap = rand(...SHIFT_GAP);
      action.inFlight = true;
      try {
        await browserCall(page, () => s.down('Shift'));
        if (!action.pressed.includes('Shift was pressed')) action.pressed.push('Shift was pressed');
        action.inFlight = false;
        await pause(shiftGap);
        action.inFlight = true;
        await browserCall(page, () => s.press(code(base), { delay: hold }));
        action.typed++;
        action.inFlight = false;
      } finally { await release(page, () => s.up('Shift')); }
      hold += shiftGap * scale();
    } else {
      action.inFlight = true;
      await browserCall(page, () => s.type(ch, { delay: hold }));
      action.typed++;
      action.inFlight = false;
    }
    s[base ? 'shiftMs' : 'keyMs'] = Math.max(0, performance.now() - began - hold);
    await pause(gap);
  }
  if (keys.length && process.env.FORMWRIGHT_FILL_DEBUG === '1') {
    const seconds = (performance.now() - typingStarted) / 1000;
    process.stderr.write(`[typing] ${keys.length} keys, ${seconds.toFixed(3)}s, ${(seconds / keys.length).toFixed(3)}s/key\n`);
  }
  await guard(page, h, true);
  return true;
}

// CloakBrowser (MIT, 89e0bd0), cloakbrowser/human/mouse.py:26–57,71–90,98–135
// and config.py:109–114. The stroke uses its cubic Bézier, time-warped minimum
// jerk, and distance-based log-normal duration. See LICENSE for its notice.
function stroke(from, x, y) {
  const dx = x - from.x, dy = y - from.y, distance = Math.hypot(dx, dy);
  if (distance < .5) return { duration: 0 };
  const normal = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  const duration = Math.max(2 * FRAME_MS, (160 + 75 * Math.log2(1 + distance / 8)) * Math.exp(.3 * normal));
  const bias1 = rand(-.12, .12) * distance;
  const bias2 = Math.random() < .8 ? bias1 * rand(.2, 1.2) : rand(-.12, .12) * distance;
  const exponent = Math.log(.5) / Math.log(rand(.22, .38));
  const amplitude = Math.min(1.5, distance * .02) * rand(-1, 1);
  const waves = rand(.5, 1.5), phase = rand(0, Math.PI);
  const px = -dy / distance, py = dx / distance;
  return { duration: duration * scale(), point(t) {
    const u = t ** exponent;
    const p = u ** 3 * (10 - 15 * u + 6 * u * u);
    const first = 3 * (1 - p) ** 2 * p, second = 3 * (1 - p) * p ** 2;
    const along = first * .25 + second * .75 + p ** 3;
    const aside = first * bias1 + second * bias2 +
      amplitude * Math.sin(Math.PI * t) * Math.sin(phase + 2 * Math.PI * waves * t);
    return { x: Math.max(0, Math.round(from.x + dx * along + px * aside)),
             y: Math.max(0, Math.round(from.y + dy * along + py * aside)) };
  } };
}

async function move(page, x, y, plan = stroke(states.get(page).cursor, x, y)) {
  const s = states.get(page);
  stage('moving the pointer');
  check();
  if (!plan.duration) return;
  const from = s.cursor, began = performance.now();
  let count = 0, costTotal = 0;
  let nextFrame = FRAME_MS;
  const send = async (x, y) => {
    const dispatched = performance.now();
    await browserCall(page, () => s.move(x, y));
    s.moveMs = performance.now() - dispatched;
    costTotal += s.moveMs;
    count++;
    s.cursor = { x, y };
  };
  // Budget the final dispatch as well as the next sample. After a slow event,
  // skip elapsed samples and send the endpoint as soon as it is due.
  for (;;) {
    const elapsed = performance.now() - began;
    const cost = s.moveMs ?? 0;
    const sample = Math.max(nextFrame, elapsed);
    if (sample + Math.max(FRAME_MS, cost) + cost >= plan.duration) break;
    await pause(Math.max(0, sample - elapsed) / scale());
    const t = Math.min(1, Math.max(0, (performance.now() - began + cost) / plan.duration));
    const p = plan.duration < 3 * cost
      ? { x: Math.round(from.x + (x - from.x) * t), y: Math.round(from.y + (y - from.y) * t) }
      : plan.point(t);
    if (Math.round(s.cursor.x) !== p.x || Math.round(s.cursor.y) !== p.y) await send(p.x, p.y);
    nextFrame = sample + FRAME_MS;
  }
  await pause(Math.max(0, plan.duration - (s.moveMs ?? 0) - (performance.now() - began)) / scale());
  await send(x, y);
  if (process.env.FORMWRIGHT_FILL_DEBUG === '1') {
    const distance = Math.hypot(x - from.x, y - from.y);
    process.stderr.write(`[pointer] ${distance.toFixed(1)}px, planned ${plan.duration.toFixed(1)}ms, ` +
      `elapsed ${(performance.now() - began).toFixed(1)}ms, ${count} events, mean ${(costTotal / count).toFixed(1)}ms/event\n`);
  }
}

async function prepareClick(page, target, options) {
  stage('waiting for the element');
  if (target.ownerFrame && !await browserCall(page, () => target.evaluate(e => e.isConnected)))
    throw new Error('element is detached');
  await browserCall(page, () => target.scrollIntoViewIfNeeded(opts(options)));
  const b = await browserCall(page, () => target.boundingBox());
  if (!b) return {};
  let chosen = options.position;
  if (!chosen) {
    // An off-centre point must hit the element itself. A label can contain another control.
    const proposed = { x: b.width * rand(.22, .38), y: b.height * rand(.35, .65) };
    const safe = await browserCall(page, () => target.evaluate((e, p) => {
      const r = e.getBoundingClientRect(), root = e.getRootNode();
      return (root.elementFromPoint ? root : e.ownerDocument).elementFromPoint(r.x + p.x, r.y + p.y) === e;
    }, proposed));
    if (safe) chosen = proposed;
  }
  const p = chosen || { x: b.width / 2, y: b.height / 2 };
  const x = b.x + p.x, y = b.y + p.y;
  return { x, y, chosen, plan: stroke(states.get(page).cursor, x, y) };
}

async function performClick(page, target, original, name, options, point, reserve = 0) {
  const action = scope.getStore().action;
  if (point.plan) await move(page, point.x, point.y, point.plan);
  if (target.ownerFrame && !await browserCall(page, () => target.evaluate(e => e.isConnected)))
    throw new Error('element is detached');
  stage(name === 'hover' ? 'moving the pointer' : 'clicking');
  const nativeOptions = opts({ ...options, ...(point.chosen ? { position: point.chosen } : {}) }, left() - reserve);
  action.inFlight = name !== 'hover';
  try { await browserCall(page, () => original.call(target, nativeOptions)); }
  catch (error) {
    if (error.name === 'TimeoutError') {
      if (!error.message.includes('performing click action')) {
        action.inFlight = false;
        stage('waiting for the element to be ready');
      } else if (error.message.includes('click action done')) {
        action.inFlight = false;
        action.pressed.push('The mouse button was pressed');
      }
    }
    throw error;
  }
  action.inFlight = false;
  if (name !== 'hover') action.pressed.push('The mouse button was pressed');
}

async function putWhole(page, h, nativeFill, value, options) {
  const action = scope.getStore().action;
  stage('putting the text in whole');
  const began = performance.now();
  const nativeOptions = opts(options);
  if (h.ownerFrame && !await browserCall(page, () => h.evaluate(e => e.isConnected))) throw new Error('element is detached');
  action.inFlight = true;
  await browserCall(page, () => nativeFill.call(h, value, nativeOptions));
  action.inFlight = false;
  action.pressed.push('The text was put in whole');
  states.get(page).fillMs = performance.now() - began;
}

function patchTarget(proto, pageFor) {
  if (patched.has(proto)) return;
  const nativeFill = proto.fill;
  fills.set(proto, nativeFill);
  clicks.set(proto, proto.click);
  patched.add(proto);

  for (const name of ['click', 'dblclick', 'hover']) {
    const original = proto[name];
    proto[name] = async function (options = {}) {
      const page = await pageFor(this);
      if (!states.has(page) || options.trial || options.force) return original.call(this, options);
      return personFirst(page, name, async () => {
        const point = await prepareClick(page, this, options);
        await performClick(page, this, original, name, options, point);
      }, () => original.call(this, options), { target: this });
    };
  }

  for (const name of ['fill', 'type', 'pressSequentially']) {
    const original = proto[name];
    if (!original) continue;
    proto[name] = async function (value, options = {}) {
      const page = await pageFor(this);
      if (!states.has(page)) return original.call(this, value, options);
      return personFirst(page, name === 'fill' ? 'fill' : 'typing', async action => {
        const h = this.elementHandle ? await browserCall(page, () => this.elementHandle(opts(options))) : this;
        if (h !== this) action.dispose = h;
        action.target = h;
        const s = states.get(page), began = performance.now();
        const k = await browserCall(page, () => h.evaluate(e => ({
          connected: e.isConnected,
          password: e.tagName === 'INPUT' && e.type === 'password',
          editable: (e.tagName === 'INPUT' && /^(text|email|password|search|tel|url)$/.test(e.type)) || e.tagName === 'TEXTAREA' || e.isContentEditable,
          readonly: e.readOnly, disabled: e.disabled,
          value: e.type === 'password' ? null : e.value ?? e.textContent ?? '',
        })));
        if (!k.connected) throw new Error('element is detached');
        s.readMs = performance.now() - began;
        action.secret = k.password || s.secrets.has(value);
        if (!k.editable || k.readonly || k.disabled) {
          const nativeOptions = opts(options);
          stage(k.readonly || k.disabled ? 'waiting for the element to be ready' : 'typing');
          action.inFlight = !k.readonly && !k.disabled;
          await browserCall(page, () => original.call(this, value, nativeOptions));
          action.inFlight = false;
          action.pressed.push('The input was completed');
          return;
        }
        const text = String(value), keys = [...text];
        action.total = keys.length;
        const prefix = name === 'fill' ? '' : k.value ?? (await browserCall(page, () => h.inputValue()));
        action.prefix = prefix;
        const whole = () => putWhole(page, h, fills.get(Object.getPrototypeOf(h)), prefix + text, options);
        if (action.secret) return whole();
        // Prepared text can be pasted. Assess a single sentence before dispatching any pointer event.
        if (/[.!?]["')\]]*\s+\S/.test(text) || /\n/.test(text.trim())) {
          note('the text is longer than one sentence; put it in whole');
          return whole();
        }
        const point = await prepareClick(page, h, options);
        const reserve = typingTime(s, keys) + wholeTime(s);
        const clickTime = Math.max(point.plan?.duration ?? 0, s.moveMs ?? 0) + (s.clickMs ?? s.moveMs ?? s.readMs);
        if (clickTime + reserve > left()) {
          note('the text was too long to type in the time left; put it in whole');
          return whole();
        }
        const clickStart = performance.now();
        await performClick(page, h, clicks.get(Object.getPrototypeOf(h)), 'click', options, point, reserve);
        s.clickMs = Math.max(0, performance.now() - clickStart - (point.plan?.duration ?? 0));
        await guard(page, h);
        if (reserve > left()) {
          note('keys were too slow to type it all in the time left; put the text in whole');
          return whole();
        }
        // Select-all in an empty box can have a different meaning, as in a list widget.
        if (name === 'fill' && await browserCall(page, () => h.evaluate(e => (e.value ?? e.textContent ?? '') !== ''))) {
          stage('clearing the field');
          for (const key of ['ControlOrMeta+a', 'Backspace']) {
            action.inFlight = true;
            await browserCall(page, () => s.press(key));
            action.inFlight = false;
            action.pressed.push(`${key} was pressed`);
            await guard(page, h);
          }
        }
        if (!await type(page, keys, h)) {
          await guard(page, h);
          note('keys were too slow to type it all in the time left; put the text in whole');
          return whole();
        }
      }, action => name === 'fill' || action.prefix == null
        ? (name === 'fill' ? nativeFill : original).call(this, value, options)
        : nativeFill.call(this, action.prefix + String(value), options), { target: this, text: true });
    };
  }
}

// Called before every tool: patches the page once, refreshes the secrets it must never type key by key.
async function install(page, secrets = {}) {
  if (states.has(page)) { states.get(page).secrets = new Set(Object.values(secrets)); return; }
  const m = page.mouse, k = page.keyboard;
  const s = {
    secrets: new Set(Object.values(secrets)), cursor: { x: 0, y: 0 }, notes: [],
    click: m.click.bind(m), move: m.move.bind(m), type: k.type.bind(k), press: k.press.bind(k), down: k.down.bind(k), up: k.up.bind(k),
  };
  states.set(page, s);
  // Coordinate tools stay available as a direct alternative and update the next stroke's origin.
  for (const name of ['move', 'click', 'dblclick']) {
    const native = m[name].bind(m);
    m[name] = async (x, y, options) => operation(page, async action => {
      const pressing = name !== 'move';
      stage(pressing ? 'clicking' : 'moving the pointer');
      action.inFlight = pressing;
      await browserCall(page, () => native(x, y, options));
      action.inFlight = false;
      if (pressing) action.pressed.push('The mouse button was pressed');
      s.cursor = { x, y };
    });
  }
  k.type = async (text, { budget } = {}) => personFirst(page, 'typing', async action => {
    const h = await active(page);
    action.target = h;
    action.own = h;          // kept for the plain try when this fails, released here when it finishes
    const k = await browserCall(page, () => h.evaluate(e => ({
      password: e.tagName === 'INPUT' && e.type === 'password',
      value: e.value ?? e.textContent ?? '',
    })));
    action.prefix = k.value;
    action.secret = k.password || s.secrets.has(text);
    const keys = [...text];
    action.total = keys.length;
    if (!(!action.secret && await type(page, keys, h))) {
      if (!action.secret) {
        await guard(page, h);
        note('keys were too slow to type it all in the time left; put the text in whole');
      }
      await putWhole(page, h, fills.get(Object.getPrototypeOf(h)), k.value + text);
    }
    h.dispose().catch(() => {});
  }, async action => {
    if (!action.target || action.prefix == null) return s.type(text);
    const h = action.target;
    try { await fills.get(Object.getPrototypeOf(h)).call(h, action.prefix + text); }
    finally { h.dispose().catch(() => {}); }
  }, { budget, text: true });
  patchTarget(Object.getPrototypeOf(page.locator('body')), e => e.page());
  const h = await page.locator('body').elementHandle().catch(() => null);
  if (h) {
    patchTarget(Object.getPrototypeOf(h), async e => (await e.ownerFrame()).page());
    await h.dispose();
  }
}

module.exports = {
  TOOL_CALL_MS,
  on: process.env.FORMWRIGHT_HUMAN_INPUT !== '0',
  install,
  pause,
  // the lines saying a plain action stood in for a person-like one, for the reply of the tool that caused them
  takeNotes(page) { const s = states.get(page); return s ? s.notes.splice(0) : []; },
  withStopSignal: (signal, fn) => scope.run({ ...scope.getStore(), signal, ctl: {
    get stopped() { return signal?.aborted; },
  }, timeScale: scope.getStore()?.timeScale ?? Number(process.env.PRACTICE_SPEED || 1) }, fn),
  async nativeFill(el, value, options) {
    const page = el.page?.() ?? (await el.ownerFrame())?.page();
    const fill = fills.get(Object.getPrototypeOf(el)) || el.fill;
    if (!states.has(page)) return fill.call(el, value, opts(options));
    return operation(page, action => {
      action.secret = states.get(page).secrets.has(value);
      return putWhole(page, el, fill, value, options);
    }, { target: el });
  },
  runField: (ctl, end, fn) => scope.run({ ...scope.getStore(), ctl, end }, fn),
  withTimeScale: (timeScale, fn) => scope.run({ ...scope.getStore(), timeScale }, fn),
  point: (page, x, y) => operation(page, () => move(page, x, y)),
  // Ask again when the pointer arrives. Only the visible target may receive the press.
  clickPoint(page, x, y, count = 1, ready = null) {
    return personFirst(page, 'click', async action => {
      await move(page, x, y);
      stage('waiting for the element to be ready');
      if (ready && !await browserCall(page, ready)) return false;
      stage('clicking');
      action.inFlight = true;
      try { await browserCall(page, () => page.mouse.down({ clickCount: 1 })); }
      finally { await release(page, () => page.mouse.up({ clickCount: 1 })); }
      action.inFlight = false;
      action.pressed.push('The mouse button was pressed');
      if (count === 2) {
        action.inFlight = true;
        try { await browserCall(page, () => page.mouse.down({ clickCount: 2 })); }
        finally { await release(page, () => page.mouse.up({ clickCount: 2 })); }
        action.inFlight = false;
        action.pressed.push('The mouse button was pressed again');
      }
      return true;
    }, async () => {
      if (ready && !await ready()) return false;
      await states.get(page).click(x, y, { clickCount: count });
      return true;
    });
  },
  wheel(page, x, y, dy) {
    return operation(page, async action => {
      await move(page, x, y);
      stage('scrolling');
      action.inFlight = true;
      await browserCall(page, () => page.mouse.wheel(0, dy));
      action.inFlight = false;
      action.pressed.push('The wheel was turned');
    });
  },
  drag(page, from, to) {
    return operation(page, async action => {
      await move(page, from.x, from.y);
      stage('pressing the mouse button');
      action.inFlight = true;
      try {
        await browserCall(page, () => page.mouse.down());
        action.inFlight = false;
        action.pressed.push('The mouse button was pressed');
        await move(page, to.x, to.y);
      } finally { await release(page, () => page.mouse.up()); }
    });
  },
  key: (page, key) => operation(page, async action => {
    stage('pressing a key');
    action.inFlight = true;
    await browserCall(page, () => states.get(page).press(key));
    action.inFlight = false;
    action.pressed.push(`${key} was pressed`);
  }),
  async paste(page, text) {
    return operation(page, async action => {
      stage('putting the text in whole');
      await browserCall(page, () => page.evaluate(value => navigator.clipboard.writeText(value), text));
      action.inFlight = true;
      await browserCall(page, () => states.get(page).press('ControlOrMeta+v'));
      action.inFlight = false;
      action.pressed.push('The paste keys were pressed');
    });
  },
  wait: (page, ms) => page.clock.runFor(ms),
};
