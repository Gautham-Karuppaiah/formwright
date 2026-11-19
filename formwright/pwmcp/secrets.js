// Refresh an optional shared secret file before an action. Existing values remain available for redaction.
const fs = require('fs');

function refreshSecrets(context, path) {
  if (!path) return;
  let secrets;
  try {
    secrets = JSON.parse(fs.readFileSync(path, 'utf8')).secrets;
    if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets) ||
        Object.entries(secrets).some(([k, v]) => !/^[A-Z][A-Z0-9_]*$/.test(k) || typeof v !== 'string' || !v))
      throw new Error();
  } catch {
    throw new Error('The shared secret file is unavailable or invalid. No browser action was performed.');
  }
  context.config.secrets = { ...context.config.secrets, ...secrets };
}

module.exports = { refreshSecrets };
