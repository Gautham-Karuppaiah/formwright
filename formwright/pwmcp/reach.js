// Only what a person can reach: no tool types into a box no person could see. The browser answers, not our own
// reading of CSS: scroll the box into view the way a person would, then it must be visible (checkVisibility, opacity
// included) with its centre inside the window. This is browser-use's typing check. Every Playwright MCP tool that
// acts on a snapshot ref resolves it through Tab.targetLocators; the key tools type into whatever has focus;
// formwright_fill makes the same check itself (it also finds fields by label, past this path).
const { AsyncLocalStorage } = require('node:async_hooks');
const { MCP_ACTION_MS } = require('./tool_limit');
const { inPage } = require('./page');

const WHY = 'this box stays hidden or outside the window even scrolled into view, where no person can see or reach it; nothing was typed into it';

// In the page: '' when a person can reach the element, else why not. Only boxes a person types into are checked (a
// styled checkbox, radio or list often keeps its native control hidden under a visible stand-in, and choosing
// through that control picks what the stand-in shows).
const UNREACHABLE = inPage(function (e) {
  if (!D.typing(e)) return '';
  if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return 'hidden';
  const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  if (!r.width || !r.height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return 'outside';
  return '';
});

// After scrolling it into view: whether a person could not reach this element.
async function unreachable(handle) {
  if (process.env.FORMWRIGHT_REACH === '0' || !handle) return false;
  const before = await handle.evaluate(UNREACHABLE).catch(() => '');
  if (before !== 'outside') return before === 'hidden';
  await handle.scrollIntoViewIfNeeded({ timeout: MCP_ACTION_MS }).catch(() => {});
  return !!await handle.evaluate(UNREACHABLE).catch(() => '');
}

const acting = new AsyncLocalStorage();
const KEYS = new Set(['browser_press_key', 'browser_press_sequentially', 'browser_keydown', 'browser_keyup']);

const refuse = what => { throw new Error(`Not done${what ? ` (${what})` : ''}: ${WHY}.`); };

function install(Tab) {
  const resolve = Tab.prototype.targetLocators;
  Tab.prototype.targetLocators = async function (params) {
    const got = await resolve.call(this, params);
    if (acting.getStore())
      for (const [i, g] of got.entries())
        if (await unreachable(await g.locator.elementHandle({ timeout: MCP_ACTION_MS }).catch(() => null)))
          refuse(params[i]?.element);
    return got;
  };
}

// The focused element, through shadow roots, in the frame that has the focus.
async function focusedUnreachable(page) {
  for (const frame of page.frames()) {
    const h = await frame.evaluateHandle(() => {
      if (!document.hasFocus()) return null;
      let e = document.activeElement;
      while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
      return e;
    }).catch(() => null);
    if (await unreachable(h?.asElement())) return true;
  }
  return false;
}

// Runs a tool's handle: page-changing browser_* tools resolve refs under the check.
async function run(tool, context, fn) {
  if (!tool.schema.name.startsWith('browser_') || !['input', 'action'].includes(tool.schema.type))
    return fn();
  if (KEYS.has(tool.schema.name)) {
    const page = context.currentTab?.()?.page;
    if (page && await focusedUnreachable(page)) refuse('the focused box');
  }
  return acting.run(true, fn);
}

module.exports = { install, run, unreachable, WHY };
