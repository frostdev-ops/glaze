// The worker's side of a report's speed (docs/diagnostics.md background): how long this wake took to start, and how many
// wakes this browser session has had (storage.session 'diag:wakes', one write per wake). background.js's report block, run in
// a VM with stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../../extension/background/background.js'), 'utf8');
const block = source.slice(source.indexOf('// Diagnostic reports (diagnostics/report.js'));
const settle = () => new Promise(setImmediate);

const wake = (session) => {
  const seen = [];
  let listener = null;
  const ctx = vm.createContext({
    globalThis: {}, performance: { now: () => 412.6 }, Date, EVENT_PAGE: false, settingsFramesLoaded: Promise.resolve(),
    fromEditor: () => true, extensionOrigin: () => true, trustedFrame: () => true, seenSite: () => null, importScripts() {},
    GZ_DIAG_REPORT: { answer: async (m, s, env) => { seen.push(env); return { ok: true }; } },
    chrome: { runtime: { id: 'glaze', onMessage: { addListener: (f) => { listener = f; } } },
      storage: session && { session: { get: async (k) => ({ [k]: session[k] }), set: async (v) => Object.assign(session, v) } } },
  });
  vm.runInContext(block, ctx);
  return { seen, ask: () => new Promise((reply) => listener({ type: 'glaze:diag-report', op: 'build' }, { tab: { id: 1 } }, reply)) };
};

test('each wake counts itself once, and a report hears how long this one took to start', async () => {
  const session = {};
  wake(session); await settle();
  assert.equal(session['diag:wakes'], 1);
  const w = wake(session); await settle();
  assert.equal(session['diag:wakes'], 2);
  await w.ask();
  assert.equal(w.seen[0].boot, 413);
  assert.equal(w.seen[0].kind, 'worker');
  wake(null); await settle(); // no storage.session: nothing counted, nothing thrown
});
