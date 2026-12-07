// What makes an element the same element after the page redraws it: its role, its accessible name without the value
// it shows, and the heading it sits under, all read from Playwright's accessibility snapshot (the engine getByRole
// and the model's snapshot use), so finding an element and checking it agree by construction. The value is left out
// because a field's name may carry what it holds (a dropdown button named by its choice: "Select…", then "India").
// The heading keeps a step's "Next" from standing in for the next step's "Next".
//
// A ref names one element of one snapshot. A page that redraws (a click, a closed dialog, a framework re-render)
// replaces elements with new copies that look the same, and the model's ref then points at nothing. When a ref is
// gone, the page is read again and the one element with the same identity is used instead, and the reply says so.
// Never a guess: when none or several match, the call fails and says which.
const { inPage, same, bareName } = require('./page');
const { MCP_ACTION_MS } = require('./tool_limit');

const frameOf = ref => (/^(f\d+)e/.exec(ref) || [, ''])[1];

// Each node with a ref, in page order: its role, name, own text, and the last heading before it in its frame.
function walk(nodes) {
  const out = [], heading = {};
  const visit = n => {
    if (!n || typeof n !== 'object') return;
    if (n.ref) {
      const frame = frameOf(n.ref);
      out.push({ ref: n.ref, role: n.role, name: n.name ?? '', text: n.text ?? '', under: heading[frame] ?? '', frame });
      if (n.role === 'heading') heading[frame] = n.name ?? '';
    }
    for (const c of n.children || []) visit(c);
  };
  for (const n of [].concat(nodes || [])) visit(n);
  return out;
}

// The identity of a snapshot node whose element shows `value` as its own answer.
function identity(node, value) {
  const v = bareName(value);
  const name = bareName(node.name);
  return { role: node.role, name: v && name.includes(v) ? bareName(name.replace(v, ' ')) : name, under: bareName(node.under),
           frame: node.frame, ref: node.ref, named: node.name };
}

// How identity b differs from a: [] when it is the same element as far as a person can tell.
function differences(a, b) {
  if (!a || !b) return ['the identity of the original or the one found again could not be read'];
  const out = [];
  if (a.role !== b.role) out.push(`role ${JSON.stringify(b.role)}, was ${JSON.stringify(a.role)}`);
  if (!same(a.name, b.name)) out.push(`name ${JSON.stringify(b.name)}, was ${JSON.stringify(a.name)}`);
  if (!same(a.under, b.under)) out.push(`heading ${JSON.stringify(b.under)}, was ${JSON.stringify(a.under)}`);
  return out;
}

const shown = s => `${s.role}${s.name ? ` "${s.name}"` : ''}${s.under ? ` under the heading "${s.under}"` : ''}`;

const snapshot = async (page, timeout = MCP_ACTION_MS) => walk(await page.ariaSnapshotJSON({ mode: 'ai', timeout }));
const OWN_VALUE = inPage(e => D.ownValue(e));
const LIVE_VALUE = inPage(e => e.isConnected ? D.ownValue(e) : null);
// the ref the snapshot engine keeps on the element it last showed
const refOf = h => h.evaluate(e => e._ariaRef?.ref ?? null);

// The identity of the element behind a handle on this page; null when the snapshot does not show it.
async function identityOf(page, h) {
  const nodes = await snapshot(page);
  const ref = await refOf(h).catch(() => null);
  const node = ref && nodes.find(n => n.ref === ref);
  if (!node) return null;
  return identity(node, await h.evaluate(OWN_VALUE).catch(() => ''));
}

// The elements on the page now with identity id's role and name in id's frame, under any heading.
async function lookup(page, id, timeout = MCP_ACTION_MS) {
  const out = [];
  // Read all the matching handles from the current snapshot. Frame.$ queries once, so vanished refs don't wait.
  const nodes = (await snapshot(page, timeout)).filter(n => n.role === id.role && n.frame === id.frame);
  for (const n of nodes) {
    const h = await page.$(`aria-ref=${n.ref}`).catch(() => null);
    if (!h) continue;
    const value = await h.evaluate(LIVE_VALUE).catch(() => null);
    if (value == null) continue;
    const got = identity(n, value);
    if (same(got.name, id.name)) out.push({ id: got, h });
  }
  return out;
}

// The model's refs: what each stood for, from the snapshot it was shown in (its own text is the value it showed).
function remember(tab, nodes) {
  tab.formwrightRefs ??= new Map();
  for (const n of nodes) tab.formwrightRefs.set(n.ref, identity(n, n.text));
}

// The current page's elements with the identity the gone ref had; the same frame first.
async function candidates(tab, was) {
  const nodes = await snapshot(tab.page);
  remember(tab, nodes);
  const same = nodes.map(n => identity(n, n.text)).filter(s => !differences(was, s).length && s.ref !== was.ref);
  const here = same.filter(s => s.frame === was.frame);
  return here.length ? here : same;
}

function install(Tab) {
  const capture = Tab.prototype.captureSnapshot;
  Tab.prototype.captureSnapshot = async function (...args) {
    const snap = await capture.apply(this, args);
    // a whole-page snapshot only: part of one has no headings above its elements
    if (snap?.ariaSnapshot && !args[0]) remember(this, await snapshot(this.page).catch(() => []));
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

module.exports = { install, take, walk, identity, identityOf, lookup, differences, shown };
