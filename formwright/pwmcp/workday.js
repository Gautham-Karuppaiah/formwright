'use strict';
const path = require('path');
const fs = require('fs');
const human = require('./human');
const { TOOL_CALL_MS } = require('./tool_limit');
const direct = require('./workday_direct');
const logged = new WeakSet();
const pendingCommands = new WeakMap();
const inventories = new WeakMap();

// FORMWRIGHT_WORKDAY_LOG=<dir>: every request start/end and every filler step, one line each as it happens.
function logNetwork(page) {
  const dir = process.env.FORMWRIGHT_WORKDAY_LOG;
  if (!dir) return;
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, 'network.jsonl');
  const ids = new Map();
  let next = 0;
  const write = (event, request, extra = {}) => {
    if (!ids.has(request)) ids.set(request, ++next);
    let frame = null;
    try { frame = request.frame().isDetached() ? 'detached' : request.frame() === page.mainFrame() ? 'main' : 'child'; } catch {}
    fs.appendFileSync(file, JSON.stringify({at: new Date().toISOString(), event, id: ids.get(request),
      method: request.method(), type: request.resourceType(), url: request.url().slice(0, 300), frame, ...extra}) + '\n');
  };
  page.on('request', r => write('start', r));
  page.on('requestfinished', async r => {
    const response = await r.response().catch(() => null);
    let body;
    if (response && r.method() === 'GET' && /\/values\/|\/prompt(?:s)?(?:\/|\?|$)|\/schools(?:\?|$)|[?&]search=/i.test(r.url())) {
      try { body = (await response.text()).slice(0, 12000); } catch {}
    }
    write('end', r, {status: response?.status(), body});
  });
  page.on('requestfailed', r => write('failed', r, {error: r.failure()?.errorText}));
  page.on('framenavigated', f => { if (f === page.mainFrame()) fs.appendFileSync(file, JSON.stringify({at: new Date().toISOString(), event: 'navigated', url: f.url().slice(0, 300)}) + '\n'); });
}

async function run(page, request, secrets = {}) {
  try {
    // The call stops itself before the client's per-call limit, so the model gets this reply (and the page lock
    // is released) instead of a bare timeout. Single browser actions keep their own short timeouts.
    const limit = TOOL_CALL_MS;
    const stopAfter = limit * 0.9;
    if (pendingCommands.has(page)) return {error: 'A previous browser action is still finishing. Check the page before retrying.'};
    let history = inventories.get(page);
    if (history?.url !== page.url()) {
      history = {url: page.url(), aliases: {}};
      inventories.set(page, history);
    }
    const host = new URL(page.url()).hostname;
    if (!(host.endsWith('.myworkdayjobs.com') || host.endsWith('.myworkday.com')))
      return {error: `Open the Workday application first (current page: ${page.url()}).`};
    await human.install(page, secrets);
    if (!logged.has(page)) { logNetwork(page); logged.add(page); }
    const dir = process.env.FORMWRIGHT_WORKDAY_LOG;
    const log = step => dir && fs.appendFileSync(path.join(dir, 'steps.jsonl'), JSON.stringify({at: new Date().toISOString(), action: request.action, ...step}) + '\n');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), stopAfter);
    // From three quarters of the limit the filler starts no new field and replies with what is left, so a
    // long page ends in a reply the caller can continue from, never in a cut-off call.
    const wrapUp = new AbortController();
    const wrapTimer = setTimeout(() => wrapUp.abort(), limit * 0.75);
    const running = direct.run(page, request, log, controller.signal, wrapUp.signal).catch(error => {
      if (error.code === 'INPUT_TIMEOUT') return {error: error.message};
      if (controller.signal.aborted) return {error: `This Workday call ran past the ${Math.round(limit / 1000)} second per-call limit. Read the page before continuing.`};
      throw error;
    }).finally(() => { clearTimeout(timeout); clearTimeout(wrapTimer); pendingCommands.delete(page); });
    pendingCommands.set(page, running);
    const result = await running;
    log({done: true, result: JSON.stringify(result).slice(0, 4000)});
    const items = result.inventory || (request.action === 'read' ? result.fields : []);
    if (result.page && Array.isArray(items)) {
      const aliases = history.aliases[result.page] ??= Object.create(null);
      for (const item of items) {
        if (item.row != null) aliases[item.id] = item.answerId;
      }
    }
    return result;
  } catch (error) {
    console.error('Workday tool failed:', error);
    if (process.env.FORMWRIGHT_WORKDAY_LOG)
      fs.appendFileSync(path.join(process.env.FORMWRIGHT_WORKDAY_LOG, 'steps.jsonl'), JSON.stringify({at: new Date().toISOString(),
        action: request.action, error: String(error?.stack || error).slice(0, 2000)}) + '\n');
    let url = '';
    try { url = page.url(); } catch {}
    return {error: `Workday ${request.action} failed${url ? ` on ${url}` : ''}: ${error?.message || String(error)}`};
  }
}

function parseObjectArg(value, name) {
  if (typeof value !== 'string') return {ok: true, value};
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return {ok: true, value: parsed};
  } catch {}
  return {ok: false, error: `${name} must be a JSON object.`};
}

function workdayTools(z, tabTool) {
  const tool = (name, description, schema, action, type) => tabTool({capability: 'core', schema: {
    name, title: name, description, inputSchema: schema, type,
  }, handle: async (tab, params, response) => {
    const normalized = {...params};
    for (const key of ['answers', 'rowSections']) {
      if (normalized[key] !== undefined) {
        const res = parseObjectArg(normalized[key], key);
        if (!res.ok) {
          response.addTextResult(JSON.stringify({error: res.error}));
          return;
        }
        normalized[key] = res.value;
      }
    }
    const result = await run(tab.page, {action, ...normalized}, tab.context?.config?.secrets);
    response.addTextResult(JSON.stringify(result));
  }});
  return {
    workday_read_page: tool('workday_read_page', 'Read the current Workday application page: each field, its current value, and the choices of radio and checkbox groups. Lists are not opened.', z.object({}), 'read', 'readOnly'),
    workday_fill_page: tool('workday_fill_page', 'Fill Workday fields using unique labels or answerId values from the page read. Use the numbered answerId for a repeated row. Send list answers in words; a refusal shows up to 10 of the closest labels.', z.object({
      answers: z.union([z.record(z.string(), z.any()), z.string()]),
      openRowSections: z.array(z.string()).optional().describe(
        'Open the first row in empty sections by exact headings from workday_read_page. Send answers: {} to get the new answer IDs before filling.'),
      rowSections: z.union([z.record(z.string(), z.string()), z.string()]).optional().describe(
        'For a first row whose section has a custom heading, map its group ID to the heading returned by workday_read_page.'),
    }), 'fill', 'action'),
    workday_save_continue: tool('workday_save_continue', 'Save and continue; check empty sections against the applicant files first.', z.object({checkedEmptySections: z.array(z.string()).optional()}), 'save', 'action'),
    workday_remove_row: tool('workday_remove_row', 'Remove one unwanted row by its exact heading from the page read.', z.object({heading: z.string()}), 'removeRow', 'action'),
    workday_back: tool('workday_back', 'Go back one application page to correct an answer.', z.object({}), 'back', 'action'),
  };
}
module.exports = { workdayTools, run };
