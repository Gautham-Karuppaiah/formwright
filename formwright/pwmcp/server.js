// Playwright MCP, unchanged, from Patchright's bundled Playwright, plus formwright's tools in the same tool list.
// Usage: node server.js <patchright driver package dir> [the same options as `patchright mcp`]
// FORMWRIGHT_MCP_TOOLS: comma-separated names of formwright tools to add; unset = none (the plain server).
const pkg = process.argv[2];
require(pkg + '/lib/bootstrap');
const { libCli, tools } = require(pkg + '/lib/coreBundle');
const { program, z } = require(pkg + '/lib/utilsBundle');

// The same checks as MCP's own defineTabTool: a page exists, and no dialog/file chooser is waiting.
function tabTool(tool) {
  return { ...tool, handle: async (context, params, response) => {
    const tab = await context.ensureTab();
    if (tab.modalStates().length)
      return response.addError(`Error: Tool "${tool.schema.name}" does not handle the modal state.`);
    return tool.handle(tab, params, response);
  } };
}

const { fillTool } = require('./fill');
const { refreshSecrets } = require('./secrets');
const { checkSession } = require('./session_guard');
const progress = require('./progress');
// FORMWRIGHT_REACH=0 leaves out the outside-the-page check (reach.js), for tests that show what it stops
const reach = process.env.FORMWRIGHT_REACH === '0' ? { run: (tool, context, fn) => fn() } : require('./reach');
if (process.env.FORMWRIGHT_REACH !== '0')
  reach.install(tools.Tab);
// FORMWRIGHT_TREE_NOTES=1: the snapshot also carries the facts it has no slot for (notes.js)
if (process.env.FORMWRIGHT_TREE_NOTES === '1')
  require('./notes').install(tools.Tab);
// frames drawn on screen that the snapshot cannot read are named after it (frames.js)
if (process.env.FORMWRIGHT_FRAME_NOTES !== '0')
  require('./frames').install(tools.Tab);
// a ref whose element the page has since redrawn: the one element with its role and name (refind.js);
// FORMWRIGHT_REFIND=0 leaves it out, for tests that show what it fixes
const refind = require('./refind');
if (process.env.FORMWRIGHT_REFIND !== '0')
  refind.install(tools.Tab);

const formwrightTools = {
  formwright_fill: fillTool(z, tabTool),
  // what an element ref resolves to: for tests of the ref sharing, not offered to models
  formwright_probe: tabTool({
    capability: 'core',
    schema: {
      name: 'formwright_probe', title: 'Probe', description: 'What a target resolves to (tests only).',
      inputSchema: z.object({ target: z.string().describe('Exact target element reference from the page snapshot') }),
      type: 'readOnly',
    },
    handle: async (tab, params, response) => {
      const { locator, resolved, selector } = await tab.targetLocator({ target: params.target });
      response.addTextResult(JSON.stringify({ resolved, selector, value: await locator.inputValue().catch(() => null) }));
    },
  }),
};

if ((process.env.FORMWRIGHT_MCP_TOOLS || '').split(',').some(name => name.startsWith('workday_')))
  Object.assign(formwrightTools, require('./workday').workdayTools(z, tabTool));

// Only what a person can do: look at the page and use the mouse and keys. Tools that run code in the page (whose
// clicks and events no person can make, on elements no person can reach) are not offered.
const PAGE_CODE = new Set(['browser_evaluate', 'browser_run_code_unsafe', 'browser_webmcp_call']);
const ALWAYS_UNSAFE = new Set(['browser_run_code_unsafe', 'browser_webmcp_call']);
// FORMWRIGHT_PAGE_CODE=1 keeps browser_evaluate as the approved page-JS fallback, still dropping raw Node eval.
if (process.env.FORMWRIGHT_PAGE_CODE !== '1')
  tools.browserTools.splice(0, Infinity, ...tools.browserTools.filter(t => !PAGE_CODE.has(t.schema.name)));
else
  tools.browserTools.splice(0, Infinity, ...tools.browserTools.filter(t => !ALWAYS_UNSAFE.has(t.schema.name)));
for (const name of (process.env.FORMWRIGHT_MCP_TOOLS || '').split(',').filter(Boolean)) {
  if (!formwrightTools[name])
    throw new Error(`no formwright tool "${name}"; known: ${Object.keys(formwrightTools).join(', ')}`);
  tools.browserTools.push(formwrightTools[name]);
}
// A restricted session offers exactly the tools its controller has permitted.
if (process.env.FORMWRIGHT_BROWSER_TOOL_ALLOWLIST) {
  const allowed = new Set(process.env.FORMWRIGHT_BROWSER_TOOL_ALLOWLIST.split(','));
  tools.browserTools.splice(0, Infinity, ...tools.browserTools.filter(t => allowed.has(t.schema.name)));
}
if (process.env.FORMWRIGHT_BROWSER_TOOL_DENYLIST) {
  const denied = new Set(process.env.FORMWRIGHT_BROWSER_TOOL_DENYLIST.split(',').filter(Boolean));
  tools.browserTools.splice(0, Infinity, ...tools.browserTools.filter(t => !denied.has(t.schema.name)));
}
// A tool that throws (a timeout's call log prints the page's elements, typed values included) is answered from a
// path that skips secret redaction: blank the secrets, as written and as HTML shows them, before it gets there.
for (const tool of tools.browserTools) {
  const handle = tool.handle;
  tool.handle = async (context, params, response) => {
    let observation, controller, thrown, errorKind, observationMs = 0;
    try {
      checkSession(process.env.FORMWRIGHT_SESSION_CONTROL, tool.schema.type, process.env.FORMWRIGHT_SESSION_GENERATION);
      refreshSecrets(context, process.env.FORMWRIGHT_SECRETS_FILE);
      if (process.env.FORMWRIGHT_PROGRESS_FILE) {
        try {
          controller = JSON.parse(require('node:fs').readFileSync(process.env.FORMWRIGHT_SESSION_CONTROL, 'utf8'));
        } catch {}
        if (controller?.stall_salt && controller.stall_mode !== 'off') {
          const start = performance.now();
          observation = await progress.observe(context, controller.stall_salt).catch(() => null);
          observationMs += performance.now() - start;
        }
      }
      try {
        return await reach.run(tool, context, () => handle(context, params, response));
      } finally {
        for (const note of refind.take(context.currentTab?.()))
          response.addTextResult(note);
      }
    } catch (e) {
      if (e?.code === 'INPUT_TIMEOUT')
        errorKind = e.message.split('. ', 1)[0].replace(/ \(\d+ of \d+ characters completed\)$/, '');
      const secrets = Object.entries(context.config?.secrets ?? {}).filter(([, v]) => v);
      if (!secrets.length && e?.code !== 'INPUT_TIMEOUT') {
        thrown = e instanceof Error ? e : new Error(String(e));
        throw thrown;
      }
      const esc = v => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let text = e instanceof Error ? e.message : String(e);
      const omitted = [];
      for (const [name, v] of secrets) {
        const forms = new Set([v, esc(v), JSON.stringify(v).slice(1, -1)]);
        if (e?.code === 'INPUT_TIMEOUT' && [...forms].some(form => e.cause?.message?.includes(form)))
          omitted.push(`<secret>${name}</secret>`);
        for (const form of forms)
          text = text.replaceAll(form, `<secret>${name}</secret>`);
      }
      if (e?.code === 'INPUT_TIMEOUT')
        return response.addError(text + (omitted.length ? ` Protected values omitted: ${omitted.join(', ')}.` : ''));
      thrown = new Error(text);
      thrown.name = e?.name || 'Error';
      throw thrown;
    } finally {
      if (controller?.stall_salt && controller.stall_mode !== 'off') {
        try {
          const start = performance.now();
          const after = await progress.observe(context, controller.stall_salt).catch(() => null);
          observationMs += performance.now() - start;
          let fact = progress.finish(context, process.env.FORMWRIGHT_PROGRESS_FILE, controller, {
            tool: tool.schema.name, params,
            mutation: !['readOnly', 'assertion'].includes(tool.schema.type) && tool.schema.name !== 'browser_wait_for',
            before: observation, after, errors: thrown ? [thrown.message] : response._errors || [], errorKind,
            observation_ms: Math.round(observationMs * 100) / 100,
            outcomes: response.formwrightOutcomes || [],
          });
          if (fact) {
            for (const [name, value] of Object.entries(context.config?.secrets ?? {}))
              if (value) fact = fact.replaceAll(value, `<secret>${name}</secret>`);
            if (thrown) thrown.message += '\n' + fact;
            else response.addError(fact);
          }
        } catch (e) {
          process.stderr.write(`Progress observation could not be recorded: ${e.code || e.name}\n`);
        }
      } else if (process.env.FORMWRIGHT_PROGRESS_FILE) {
        try {
          const mutation = !['readOnly', 'assertion'].includes(tool.schema.type) && tool.schema.name !== 'browser_wait_for';
          require('node:fs').appendFileSync(process.env.FORMWRIGHT_PROGRESS_FILE,
            JSON.stringify({ tool: tool.schema.name, mutation }) + '\n');
        } catch {}
      }
    }
  };
}
// FORMWRIGHT_TRACE=1: a Playwright trace (actions, screenshots, network) from the first tool call, written live so a
// run that is killed still leaves it. Started here, not with the MCP context's startTracing, because that one always
// takes DOM snapshots: a copy of every frame before and after each page call, measured on a live form at a median
// 235 ms per call against 4 ms without, which slows every read and key press the tools make.
if (process.env.FORMWRIGHT_TRACE === '1') {
  for (const tool of tools.browserTools) {
    const handle = tool.handle;
    tool.handle = async (context, params, response) => {
      if (!context._formwrightTracing) {
        context._formwrightTracing = true;
        try {
          const browserContext = await context.ensureBrowserContext();
          await browserContext.tracing.start({ name: `trace-${Date.now()}`, screenshots: true, snapshots: false, live: true });
        } catch (e) { process.stderr.write(`trace not started: ${e}\n`); }
      }
      return handle(context, params, response);
    };
  }
}
const human = require('./human');
if (human.on)
  for (const tool of tools.browserTools) {
    const handle = tool.handle;
    tool.handle = async (context, params, response) => {
      const tab = await context.ensureTab();
      refreshSecrets(context, process.env.FORMWRIGHT_SECRETS_FILE);
      await human.install(tab.page, context.config?.secrets);
      try { return await handle(context, params, response); }
      finally { for (const line of human.takeNotes(tab.page)) response.addTextResult(line); }
    };
  }
// A crashed page is replaced by a blank tab with only a console line to say so: the reply states it, so the blank
// page is not read as the site's doing. Outermost, so the tab is read before any wrapper replaces it. Each crash (the
// page's own crash event, which may come long after the call that met it) is also recorded in FORMWRIGHT_CRASH_FILE;
// after the second, no page is opened again, so a browser that keeps crashing is not driven into the same crash.
const crashes = new Set();
function watchCrashes(context) {
  for (const tab of context.tabs?.() || []) {
    if (tab.formwrightWatched) continue;
    tab.formwrightWatched = true;
    tab.page.on('crash', () => {
      if (crashes.has(tab)) return;
      crashes.add(tab);
      if (process.env.FORMWRIGHT_CRASH_FILE) {
        try {
          require('fs').appendFileSync(process.env.FORMWRIGHT_CRASH_FILE, JSON.stringify({ t: Date.now(), url: tab.page.url() }) + '\n');
        } catch {}
      }
    });
  }
}
for (const tool of tools.browserTools) {
  const handle = tool.handle;
  tool.handle = async (context, params, response) => {
    watchCrashes(context);
    if (crashes.size >= 2) {
      response.addTextResult('Not done: the browser has crashed twice in this run, so the page is not opened again. ' +
        'End now with needs_user and say "browser crashed"; the crashes are recorded for diagnosis.');
      return;
    }
    const tab = context.currentTab?.();
    try {
      return await handle(context, params, response);
    } finally {
      watchCrashes(context);
      if (tab?.crashed)
        response.addTextResult(`Page crashed: the browser's process for ${tab.page.url()} died, so that page and ` +
          'anything not yet saved by the site are gone; the next browser call opens a blank tab.');
    }
  };
}
// FORMWRIGHT_WORKDAY_ON_ARRIVAL=1: the Workday tools are offered only once a page on Workday is open. They carry every
// wrapper above, then leave the startup list and are listed through the server's page-tool list (the one it announces
// changes of), so a run that never reaches Workday never carries them.
if (process.env.FORMWRIGHT_WORKDAY_ON_ARRIVAL === '1') {
  const late = tools.browserTools.filter(t => t.schema.name.startsWith('workday_'));
  tools.browserTools.splice(0, Infinity, ...tools.browserTools.filter(t => !late.includes(t)));
  const onWorkday = url => { try { const h = new URL(url).hostname; return h.endsWith('.myworkdayjobs.com') || h.endsWith('.myworkday.com'); } catch { return false; } };
  const toJSON = require(pkg + '/lib/utilsBundle').z.toJSONSchema;
  const offer = context => {
    if (context.formwrightWorkday || !onWorkday(context.currentTab?.()?.page?.url() || '')) return false;
    context.formwrightWorkday = late.map(t => ({
      schema: { name: t.schema.name, description: t.schema.description, inputSchema: toJSON(t.schema.inputSchema),
                annotations: { title: t.schema.title, readOnlyHint: t.schema.type === 'readOnly' } },
      handle: (params, response) => t.handle(context, t.schema.inputSchema.parse(params), response),
    }));
    const own = context.currentWebMCPTools.bind(context);
    context.currentWebMCPTools = () => [...own(), ...context.formwrightWorkday];
    context.maybeNotifyWebMCPToolsChanged();
    return true;
  };
  for (const tool of tools.browserTools) {
    const handle = tool.handle;
    tool.handle = async (context, params, response) => {
      try { return await handle(context, params, response); }
      finally {
        if (offer(context))
          response.addTextResult(`This page is a Workday application: ${late.map(t => t.schema.name).join(', ')} are now available for its form pages.`);
      }
    };
  }
}
libCli.decorateProgram(program);
program.parse(['node', 'cli', 'mcp', ...process.argv.slice(3)]);
