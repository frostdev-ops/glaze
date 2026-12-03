const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Drive the panel's real ticket handoff, port and page lifecycle without a relay.
const panel = async () => {
  const events = {}, notices = [], nodes = new Map(), listeners = {};
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { addEventListener() {}, replaceChildren() {}, classList: { toggle() {} } });
    return nodes.get(id);
  };
  const port = {
    onMessage: { addListener: (f) => { listeners.message = f; } },
    onDisconnect: { addListener: (f) => { listeners.disconnect = f; } },
    postMessage: (m) => queueMicrotask(() => listeners.message({ id: m.id, ok: true, sessions: [], sources: [], scope: { key: 'account' } })),
    disconnect() {},
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../extension/sharing/quick.js'), 'utf8'), {
    GZ_I18N: { page() {}, ui() {}, t: (k) => k, notice: (s) => notices.push(s) },
    document: { querySelector: node, querySelectorAll: () => [] },
    addEventListener: (name, f) => { events[name] = f; }, matchMedia: () => ({ addEventListener() {} }),
    chrome: { runtime: { id: 'glaze', connect: () => port }, permissions: { request() {} }, storage: { onChanged: { addListener() {} } } },
    IntersectionObserver: class { trackVisibility = true; disconnect() {} },
    IntersectionObserverEntry: class { get isVisible() { return true; } },
    setTimeout: () => 1, clearTimeout() {},
  });
  events.message({ data: { type: 'glaze:quick-start', ticket: 'ab'.repeat(16) } });
  await new Promise(setImmediate);
  assert.equal(node('#status').textContent, '');
  return { notices, events, listeners, status: node('#status') };
};

test('a Notes share panel opens and closes normally without reporting a failure', async () => {
  const p = await panel();
  p.events.pagehide();
  assert.equal(p.status.textContent, 'Close this panel and open Share again.');
  assert.deepEqual(p.notices, []);
});

test('a lost share port still tells the student to reopen and records the failure once', async () => {
  const p = await panel();
  p.listeners.disconnect();
  p.events.pagehide();
  assert.equal(p.status.textContent, 'Close this panel and open Share again.');
  assert.deepEqual(p.notices, [p.status.textContent]);
});
