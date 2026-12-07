'use strict';

// Use the browser tool's configured call limit for frozen-page protection.
const TOOL_CALL_MS = Math.max(1, Number(process.env.TOOL_LIMIT_MS || process.env.MCP_TOOL_TIMEOUT || 1200000));

// Playwright MCP defaultConfig (coreBundle.js) sets timeouts.action to 5 seconds.
const MCP_ACTION_MS = 5000;

module.exports = { TOOL_CALL_MS, MCP_ACTION_MS };
