'use strict';
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const readline = require('readline');
const human = require('./human');
const { TOOL_CALL_MS } = require('./tool_limit');
const root = path.resolve(__dirname, '../..');
const fill = path.join(root, 'docs/workday/local/fill');
const { execute } = require(path.join(fill, 'browser_commands'));
const visible = require(path.join(fill, 'visible'));
const direct = require(path.join(fill, 'direct'));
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

async function browserCommand(page, {command, timeoutMs}, advance) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return {timedOut: true};
  if (pendingCommands.has(page)) return {error: 'A previous browser action is still finishing.'};
  const controller = new AbortController();
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => {
      resolve({timedOut: true});
      controller.abort();
    }, timeoutMs);
  });
  // An already submitted browser call may still be in flight. Keep the page
  // reserved until it returns so a newer command cannot overtake it.
  const running = human.withStopSignal(controller.signal, () => execute(command, {
    live: {page}, cfg: {pageFill: true, field: ''}, human, advance, signal: controller.signal,
  })).finally(() => pendingCommands.delete(page));
  pendingCommands.set(page, running);
  try {
    return await Promise.race([running, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function exchange(page, request, secrets) {
  const host = new URL(page.url()).hostname;
  if (!(host.endsWith('.myworkdayjobs.com') || host.endsWith('.myworkday.com')))
    throw Error('Workday application page required');
  visible.trackPointer(page);
  await human.install(page, secrets);
  if (!logged.has(page)) {
    logNetwork(page);
    logged.add(page);
  }
  const advance = ms => new Promise(resolve => setTimeout(resolve, ms));
  const localPython = path.join(root, '.venv/bin/python');
  const child = spawn(process.env.FORMWRIGHT_PYTHON || (fs.existsSync(localPython) ? localPython : 'python3'), [path.join(fill, 'formwright_bridge.py')], {stdio: ['pipe', 'pipe', 'pipe']});
  let errors = '';
  child.on('error', error => { errors += error.message; });
  child.stdin.on('error', error => { errors += error.message; });
  child.stderr.on('data', data => { errors = (errors + data).slice(-4000); });
  child.stdin.write(JSON.stringify(request) + '\n');
  try {
    for await (const line of readline.createInterface({input: child.stdout, crlfDelay: Infinity})) {
      const message = JSON.parse(line);
      if ('result' in message) {
        if (errors) console.error(errors);
        return message.result;
      }
      if (!message.command) throw Error('invalid Workday bridge response');
      let result;
      const began = Date.now();
      try {
        result = await browserCommand(page, message, advance);
      } catch (e) { result = {error: e.message}; }
      if (process.env.FORMWRIGHT_WORKDAY_LOG) {
        const c = message.command;
        fs.appendFileSync(path.join(process.env.FORMWRIGHT_WORKDAY_LOG, 'steps.jsonl'), JSON.stringify({at: new Date().toISOString(), action: request.action, cmd: c.cmd,
          kind: c.kind, field: c.field, move: typeof c.move === 'string' ? c.move : c.move && JSON.stringify(c.move).slice(0, 160), ms: Date.now() - began,
          settled: result?.settle?.settled, timedOut: result?.timedOut,
          view: c.cmd === 'visible-read' && c.kind === 'prompt' ? JSON.stringify(result?.visible ?? result).slice(0, 400) : undefined,
          error: result?.error}) + '\n');
      }
      child.stdin.write(JSON.stringify(result) + '\n');
    }
    throw Error('Workday bridge exited: ' + errors.slice(-1000));
  } finally { child.stdin.end(); child.kill(); }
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
    let result;
    if (process.env.FORMWRIGHT_WORKDAY_OLD === '1') result = await exchange(page, {...request, aliases: history.aliases}, secrets);
    else {
      const host = new URL(page.url()).hostname;
      if (!(host.endsWith('.myworkdayjobs.com') || host.endsWith('.myworkday.com'))) throw Error('Workday application page required');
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
      result = await running;
      log({done: true, result: JSON.stringify(result).slice(0, 4000)});
    }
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
    return {error: 'Open the Workday application, close any pop-up, and read the page again before resending answers.'};
  }
}

function workdayTools(z, tabTool) {
  const tool = (name, description, schema, action, type) => tabTool({capability: 'core', schema: {
    name, title: name, description, inputSchema: schema, type,
  }, handle: async (tab, params, response) => {
    const result = await run(tab.page, {action, ...params}, tab.context?.config?.secrets);
    response.addTextResult(JSON.stringify(result));
  }});
  return {
    workday_read_page: tool('workday_read_page', 'Read the current Workday application page: each field, its current value, and the choices of radio and checkbox groups. Lists are not opened.', z.object({}), 'read', 'readOnly'),
    workday_fill_page: tool('workday_fill_page', 'Fill Workday fields using unique labels or answerId values from the page read. Use the numbered answerId for a repeated row. Send list answers in words; a refusal shows up to 10 of the closest labels.', z.object({
      answers: z.record(z.string(), z.any()),
      openRowSections: z.array(z.string()).optional().describe(
        'Open the first row in empty sections by exact headings from workday_read_page. Send answers: {} to get the new answer IDs before filling.'),
      rowSections: z.record(z.string(), z.string()).optional().describe(
        'For a first row whose section has a custom heading, map its group ID to the heading returned by workday_read_page.'),
    }), 'fill', 'action'),
    workday_save_continue: tool('workday_save_continue', 'Save and continue; check empty sections against the applicant files first.', z.object({checkedEmptySections: z.array(z.string()).optional()}), 'save', 'action'),
    workday_remove_row: tool('workday_remove_row', 'Remove one unwanted row by its exact heading from the page read.', z.object({heading: z.string()}), 'removeRow', 'action'),
    workday_back: tool('workday_back', 'Go back one application page to correct an answer.', z.object({}), 'back', 'action'),
  };
}
module.exports = { workdayTools, run };
