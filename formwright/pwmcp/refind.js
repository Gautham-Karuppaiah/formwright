// A ref names one element of one snapshot. A page that redraws (a click, a closed dialog, a framework re-render)
// replaces elements with new copies that look the same, and the model's ref then points at nothing. What the ref
// stood for is still known: the role and name the snapshot showed for it, and the heading it sat under. When a ref is
// gone, the page is read again and the one element with that role, name and heading is used instead, and the reply
// says so. The heading keeps a step's "Next" from standing in for the next step's "Next". Never a guess: when none or
// several match, the call fails and says which.
const LINE = /^\s*- ([\w-]+)(?: "((?:[^"\\]|\\.)*)")?.*?\[ref=((?:f\d+)?e\d+)\]/;

const frameOf = ref => (/^(f\d+)e/.exec(ref) || [, ''])[1];

// Each ref's role, name, and the last heading before it in its frame ('' when none).
function parse(text) {
  const out = [], heading = {};
  for (const line of String(text || '').split('\n')) {
    const m = LINE.exec(line);
    if (!m) continue;
    let name = m[2] ?? '';
    try { name = JSON.parse(`"${name}"`); } catch { }
    const frame = frameOf(m[3]);
    out.push({ ref: m[3], role: m[1], name, under: heading[frame] ?? '' });
    if (m[1] === 'heading') heading[frame] = name;
  }
  return out;
}

const shown = s => `${s.role}${s.name ? ` "${s.name}"` : ''}${s.under ? ` under the heading "${s.under}"` : ''}`;

function remember(tab, text) {
  tab.formwrightRefs ??= new Map();
  for (const s of parse(text)) tab.formwrightRefs.set(s.ref, s);
}

// The current page's elements with the role, name and heading the gone ref had; the same frame first.
async function candidates(tab, was) {
  const text = await tab.page.ariaSnapshot({ mode: 'ai' });
  remember(tab, text);
  const same = parse(text).filter(s => s.role === was.role && s.name === was.name && s.under === was.under && s.ref !== was.ref);
  const here = same.filter(s => frameOf(s.ref) === frameOf(was.ref));
  return here.length ? here : same;
}

function install(Tab) {
  const capture = Tab.prototype.captureSnapshot;
  Tab.prototype.captureSnapshot = async function (...args) {
    const snap = await capture.apply(this, args);
    // a whole-page snapshot only: part of one has no headings above its elements
    if (snap?.ariaSnapshot && !args[0]) remember(this, snap.ariaSnapshot);
    return snap;
  };
  const resolve = Tab.prototype.targetLocators;
  Tab.prototype.targetLocators = async function (params) {
    return Promise.all(params.map(async param => {
      try {
        return (await resolve.call(this, [param]))[0];
      } catch (e) {
        const was = /^(f\d+)?e\d+$/.test(param.target) && this.formwrightRefs?.get(param.target);
        if (!was || !/not found in the current page snapshot/.test(e.message)) throw e;
        // a redraw may still be under way: look twice
        let found = await candidates(this, was);
        if (!found.length) {
          await new Promise(r => setTimeout(r, 500));
          found = await candidates(this, was);
        }
        if (found.length !== 1)
          throw new Error(`Ref ${param.target} is gone (the page was redrawn). It was ${shown(was)}; the page now has ` +
            (found.length ? `${found.length} of those (${found.map(s => s.ref).join(', ')}), so none was used. ` : 'none. ') +
            'Take a new snapshot.');
        const got = (await resolve.call(this, [{ ...param, target: found[0].ref }]))[0];
        (this.formwrightRefNotes ??= []).push(`Ref ${param.target} was gone (the page was redrawn); used ${found[0].ref}, ` +
          `the only ${shown(was)} on the page now.`);
        return got;
      }
    }));
  };
}

// The notes since the last call, for the tool's reply.
function take(tab) {
  const notes = tab?.formwrightRefNotes || [];
  if (tab) tab.formwrightRefNotes = [];
  return notes;
}

module.exports = { install, take, parse };
