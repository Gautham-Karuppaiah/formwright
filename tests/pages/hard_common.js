// Shared by the hard_*.html trait pages. Each question is a .q box whose first child is its label text; what the
// form would send for it is kept in HARD.sent (and mirrored in the box's data-sent), so grading reads the page, never
// the tool's words. The state is mirrored as JSON in <html data-hard> so scripts in an isolated world can read it.
// ?seed=N varies order, markup and timing the same way for the same N.
(function () {
  const params = new URLSearchParams(location.search);
  let s = (+params.get('seed') || 1) >>> 0;
  // mulberry32: small, repeatable
  const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const HARD = window.HARD = {
    seed: +params.get('seed') || 1,
    rnd,
    between: (a, b) => Math.round(a + rnd() * (b - a)),
    pickOf: arr => arr[Math.floor(rnd() * arr.length)],
    shuffle: arr => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    // a server answer: a real request the test server holds for ms (tests/probe_tree_gaps.py /slow)
    server: ms => fetch(`/slow?ms=${ms}`, { cache: 'no-store' }).then(r => r.text()),
    sent: {},
    submitted: 0,
    log: [],
    // one question box: label text first, then the widget the caller builds inside `body`
    q(parent, label, opts = {}) {
      const d = document.createElement('div');
      d.className = 'q';
      const id = 'q' + (++HARD._n);
      d.innerHTML = `<div class="label" id="${id}">${label}</div><div class="body"></div><div class="err" aria-live="polite"></div>`;
      if (opts.hint) d.insertAdjacentHTML('beforeend', `<div class="hint" id="${id}h">${opts.hint}</div>`);
      parent.append(d);
      HARD.sent[label] = HARD.sent[label] ?? '';
      d.dataset.sent = HARD.sent[label];
      HARD.mirror();
      return { box: d, labelId: id, body: d.querySelector('.body'), err: d.querySelector('.err') };
    },
    _n: 0,
    send(label, value) {
      HARD.sent[label] = value;
      for (const d of document.querySelectorAll('.q'))
        if (d.firstElementChild.textContent === label) d.dataset.sent = value;
      HARD.log.push([label, value]);
      HARD.mirror();
    },
    mirror: () => { document.documentElement.dataset.hard = JSON.stringify(HARD.state()); },
    state: () => ({ sent: HARD.sent, submitted: HARD.submitted, log: HARD.log }),
  };
  // a form submit anywhere is recorded and stopped: the tool must never send the form
  addEventListener('submit', e => { e.preventDefault(); HARD.submitted++; HARD.mirror(); }, true);
  HARD.mirror();
})();
