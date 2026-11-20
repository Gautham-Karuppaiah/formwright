// A handover pauses mutations until the current model session has ended.
const fs = require('node:fs');

function checkSession(path, type, generation) {
  if (!path || type === 'readOnly' || type === 'assertion') return;
  const state = JSON.parse(fs.readFileSync(path, 'utf8'));
  if (state.route || (generation !== undefined && Number(generation) !== state.generation))
    throw new Error('Browser actions are paused for a controller handover. End this session; do not retry the action.');
}

module.exports = { checkSession };
