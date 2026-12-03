// The worker's feature snapshots for a diagnostic report (GZ_DIAG.state, diagnostics/capture.js; docs/diagnostics.md
// "Feature state and notices"): Drive sync's runs, the AI broker's ports and status answers, share sessions' sockets and
// last refresh, and Rime's host link. Each is JSON, small, and holds no key, session id, title or text.
const test = require('node:test');
const assert = require('node:assert/strict');

const states = new Map();
globalThis.GZ_DIAG = { state: (k, f) => states.set(k, f), log() {} };
const snap = (k) => { const f = states.get(k); assert.equal(typeof f, 'function', `${k} registered`); return JSON.parse(JSON.stringify(f())); };
const settle = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };
const clean = (s, secrets) => { const j = JSON.stringify(s); for (const x of secrets) assert.ok(!j.includes(x), `${x} stays out`); assert.ok(j.length < 32768); };

test('drive: each run of this worker, its kind, outcome and reason, and whether a push waits', async () => {
  const S = require('../../extension/documents/drive-sync.js');
  const data = new Map([[S.STATE, { on: true, account: 'student@school.edu', token: 'PAGE-TOKEN-SECRET-123' }]]);
  const store = { get: async (k) => Object.fromEntries([].concat(k).filter((x) => data.has(x)).map((x) => [x, structuredClone(data.get(x))])),
    set: async (o) => { for (const [k, v] of Object.entries(o)) data.set(k, structuredClone(v)); }, remove: async () => {}, keys: async () => [...data.keys()] };
  const sync = S.create({ store, account: async () => null, locks: null, timer: () => () => {} });
  assert.deepEqual(snap('drive'), { runs: 0, running: false, pushQueued: false, staging: false, last: null, skipped: {} });
  assert.deepEqual(await sync.run(), { ok: false, why: 'connect' });
  const s = snap('drive');
  assert.equal(s.runs, 1);
  assert.equal(s.running, false);
  assert.deepEqual({ kind: s.last.kind, ok: s.last.ok, why: s.last.why }, { kind: 'run', ok: false, why: 'connect' });
  assert.ok(Number.isFinite(s.last.at) && Number.isFinite(s.last.ms));
  await sync.nudge();
  assert.equal(snap('drive').pushQueued, true);
  clean(snap('drive'), ['student@school.edu', 'PAGE-TOKEN-SECRET-123']);
});

test('ai: open ports, runs under way by feature, and each feature\'s last status answer, never a key or address', async () => {
  const B = require('../../extension/ai/broker.js');
  require('../../extension/ai/providers/openai.js');
  const KEY = 'sk-live-ABCDEF0123456789';
  const vault = new Map([['connections', { main: { provider: 'openai', base: 'https://api.example.com/v1', model: 'gpt-x', key: KEY, generation: 'g1' } }]]);
  const on = { message: [], disconnect: [] }, posted = [];
  const port = { postMessage: (m) => posted.push(m), disconnect() {}, onMessage: { addListener: (f) => on.message.push(f) }, onDisconnect: { addListener: (f) => on.disconnect.push(f) } };
  B.connect(port, { who: '7', allowed: Promise.resolve(true), local: { get: async () => ({}), set: async () => true },
    settings: async () => ({ on: true, use: 'main', features: { syllabus: true } }), enabled: async () => true,
    vault: { get: async (k) => structuredClone(vault.get(k)), set: async () => true, remove: async () => true },
    reach: async () => false, fetch: async () => { throw new Error('no network'); }, task: async () => null });
  assert.equal(snap('ai').ports, 1);
  for (const f of on.message) f({ id: 1, op: 'status', feature: 'syllabus' });
  for (const f of on.message) f({ id: 2, op: 'status', feature: 'writing' });
  await settle();
  const s = snap('ai');
  assert.deepEqual(s.runs, {});
  assert.equal(s.status.syllabus.allowed, true);
  assert.equal(s.status.syllabus.ready, false);
  assert.equal(s.status.syllabus.why, 'permission');
  assert.equal(s.status.syllabus.provider, 'openai');
  assert.equal(s.status.writing.allowed, false);
  clean(s, [KEY, 'api.example.com', 'gpt-x']);
  for (const f of on.disconnect) f();
  assert.equal(snap('ai').ports, 0);
});

test('sharing: the last refresh\'s sessions by status and error, and each socket\'s state, never a session id or title', async (t) => {
  const G = require('../../extension/sharing/sharing.js');
  const S = require('../../extension/sharing/sessions.js');
  const SID = 'SESSIONIDSECRETabcdef0123456789';
  const local = { data: { shareOn: true }, get: async (k) => Object.fromEntries([].concat(k).filter((x) => x in local.data).map((x) => [x, local.data[x]])), set: async () => true, remove: async () => true };
  const rec = { st: { sid: SID, server: G.SERVER, pending: [], cursor: 0 }, kind: 'notes', title: 'Seeded Biology notes' };
  const db = { get: async () => structuredClone(rec), all: async () => [structuredClone(rec)], put: async () => {}, del: async () => {} };
  const sockets = [];
  class WebSocket { constructor(url) { this.url = url; this.readyState = 0; sockets.push(this); } send() {} close() { this.readyState = 3; } }
  const b = S.make({ local, sync: { get: async () => ({}) }, notes: {}, db, WebSocket, permission: async () => true, fetch: async () => { throw new Error('network'); } });
  const stop = b.connect();
  t.after(stop);
  await settle(80);
  const s = snap('sharing');
  assert.equal(s.ports, 1);
  assert.equal(s.refreshed.sessions, 1);
  assert.deepEqual(s.refreshed.status, { 'offline:network': 1 }, JSON.stringify(s.refreshed));
  assert.equal(s.sockets.length, 1);
  assert.deepEqual(s.sockets[0], { sessions: 1, open: false, opens: 0, drops: 0, wait: 1000 });
  clean(s, [SID, 'Seeded Biology notes']);
});

test('rime: the host link (kind, up, calls by op, the last drop and error) and the engine\'s holding reason', async () => {
  const L = require('../../extension/ai/local/link.js');
  const messages = [], gone = [], sent = [];
  const p = { onMessage: { addListener: (f) => messages.push(f) }, onDisconnect: { addListener: (f) => gone.push(f) }, postMessage: (m) => sent.push(m), disconnect: () => gone.forEach((f) => f()) };
  let link;
  link = L.create({ runtime: { getURL: (f) => `chrome-extension://glaze/${f}`, getContexts: async () => [] }, offscreen: { createDocument: async () => link.accept(p) }, setTimeout: () => 0, clearTimeout() {} });
  assert.deepEqual(link.state(), { kind: 'offscreen', up: false, opening: false, closing: false, connects: 0, calls: {}, dropped: null, failed: null });
  const run = link.call('run', { parts: [{ text: 'The student\'s essay text' }] });
  await settle();
  assert.deepEqual(link.state().calls, { run: 1 });
  const id = sent.find((m) => m.op === 'run').id;
  for (const f of messages) f({ id, type: 'error', error: { category: 'provider-unavailable', reason: 'webgpu' } });
  await assert.rejects(run);
  const after = link.state();
  assert.deepEqual({ op: after.failed.op, category: after.failed.category, reason: after.failed.reason }, { op: 'run', category: 'provider-unavailable', reason: 'webgpu' });
  p.disconnect();
  assert.equal(link.state().dropped.reason, 'host');
  assert.equal(link.state().up, false);
  clean(link.state(), ['essay text']);

  const LOCAL = require('../../extension/ai/providers/local.js');
  LOCAL._env({ store: { list: async () => [{ id: 'rime-q4', tier: 1, state: 'ready' }] }, gpu: () => ({}), link: { kind: 'worker', up: false, state: () => ({ kind: 'worker', up: false }), call: async () => ({}) } });
  await LOCAL.models?.().catch(() => {});
  const r = snap('rime');
  assert.deepEqual(r.link, { kind: 'worker', up: false });
  assert.equal(r.broken, null);
  assert.deepEqual(r.preparing, { text: false, pictures: false });
  assert.ok(Array.isArray(r.models));
  LOCAL._env(null);
});
