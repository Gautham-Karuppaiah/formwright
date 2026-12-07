// Embedded frames the snapshot cannot read (a frame inside a closed shadow root never reaches the accessibility
// tree): the browser still lists every frame, so each one drawn on screen without a snapshot line is named after the
// snapshot, with its place in the snapshot's own box style (viewport CSS pixels), so the model knows to look.
const { MCP_ACTION_MS } = require('./tool_limit');
const MIN = 16;   // smaller frames are tracking pixels, not something a person sees

// The frame's element sits in a closed shadow root (at any depth of open ones): the snapshot never walks into it.
const CLOSED = e => {
  for (let n = e; n;) {
    const root = n.getRootNode();
    if (!(root instanceof ShadowRoot)) return false;
    if (root.mode === 'closed') return true;
    n = root.host;
  }
  return false;
};

async function unreadFrames(page, text) {
  const lines = [];
  const unread = new Set();
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    try {
      if (unread.has(frame.parentFrame())) { unread.add(frame); continue; }   // inside one already named
      const owner = await frame.frameElement();
      if (!await owner.evaluate(CLOSED)) continue;
      unread.add(frame);
      const box = await owner.boundingBox();
      if (!box || box.width < MIN || box.height < MIN) continue;
      const shown = await owner.isVisible().catch(() => false);
      if (!shown) continue;
      const r = [box.x, box.y, box.width, box.height].map(Math.round).join(',');
      let host = '';
      try { host = new URL(frame.url()).hostname; } catch {}
      lines.push(`- note: an embedded frame${host ? ` from ${host}` : ''} is drawn at [box=${r}] but this snapshot ` +
        'cannot read inside it; take a screenshot to see what it shows (a box or button there is pressed by its place).');
    } catch {}
  }
  return lines.length ? `${text}\n${lines.join('\n')}` : text;
}

function install(Tab) {
  const capture = Tab.prototype.captureSnapshot;
  Tab.prototype.captureSnapshot = async function (...args) {
    const snap = await capture.apply(this, args);
    if (snap?.ariaSnapshot) {
      let timer;
      snap.ariaSnapshot = await Promise.race([
        unreadFrames(this.page, snap.ariaSnapshot),
        new Promise(r => { timer = setTimeout(() => r(snap.ariaSnapshot), MCP_ACTION_MS); }),
      ]).catch(() => snap.ariaSnapshot).finally(() => clearTimeout(timer));
    }
    return snap;
  };
}

module.exports = { unreadFrames, install };
