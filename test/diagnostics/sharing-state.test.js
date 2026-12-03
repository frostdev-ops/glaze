const test = require('node:test');
const assert = require('node:assert/strict');
const Sessions = require('../../extension/sharing/sessions.js');
const Sharing = require('../../extension/sharing/sharing.js');
const { queue } = require('../../extension/courses/cards.js');

function device(t, options = {}) {
  const previous = globalThis.GZ_DIAG;
  const states = new Map();
  globalThis.GZ_DIAG = { state: (key, read) => states.set(key, read) };
  t.after(() => { if (previous) globalThis.GZ_DIAG = previous; else delete globalThis.GZ_DIAG; });
  const records = [], serial = queue();
  const local = { get: async () => ({ shareOn: true }), set: async () => true };
  const db = { all: async () => structuredClone(records) };
  const worker = Sessions.make({ local, sync: local, db, serial, permission: async () => false, ...options });
  t.after(worker.stop);
  return { worker, records, local, read: () => structuredClone(states.get('sharing')()), settle: () => serial(() => {}) };
}

test('stored session status and error contribute only known codes to reports', async (t) => {
  const { worker, records, read, settle } = device(t);
  const st = { server: Sharing.SERVER, sid: 'private-session', pending: [] };
  records.push(
    { st, title: 'Student notes', status: 'Student A', error: 'session-key-1' },
    { st, status: 'offline', error: 'https://private.example' },
    { st, status: 'big', error: 'state' },
    { st, status: 'incomplete' },
    { st: { ...st, gone: true }, error: 'Student B' },
  );
  worker.connect();
  await settle();
  assert.deepEqual(read().refreshed.status, { 'unknown:unknown': 1, 'offline:unknown': 1, 'big:state': 1, incomplete: 1, gone: 1 });
});

test('a report keeps the last completed refresh while its successor is running or cancelled', async (t) => {
  let reached, resume;
  const waiting = new Promise((resolve) => { reached = resolve; });
  const gate = new Promise((resolve) => { resume = () => resolve(false); });
  const { worker, records, read, settle } = device(t, { permission: () => { reached(); return gate; } });
  records.push({ st: { server: Sharing.SERVER, gone: true } });
  worker.connect();
  await settle();
  const completed = read().refreshed;
  assert.deepEqual(completed.status, { gone: 1 });
  records.push({ st: { server: Sharing.SERVER }, status: 'offline' });
  worker.connect();
  await waiting;
  const during = read().refreshed;
  worker.stop();
  resume();
  await settle();
  assert.deepEqual(during, completed);
  assert.deepEqual(read().refreshed, completed);

  worker.connect();
  await settle();
  assert.equal(read().refreshed.sessions, 2);
  assert.deepEqual(read().refreshed.status, { gone: 1, offline: 1 });
});

test('a backup restore keeps the live sharing broker registered', async (t) => {
  const Backup = require('../../extension/background/backup.js');
  const { worker, local, read, settle } = device(t);
  worker.connect();
  await settle();
  const live = read();
  const result = await Backup.atomic([{ action: 'send', value: { op: 'importKeys', keys: [] } }], {
    local, sync: local, shares: { keys: async () => [] }, sessions: Sessions.make,
  });
  assert.deepEqual(result, { ok: true, skipped: 0 });
  assert.equal(live.ports, 1);
  assert.deepEqual(read(), live);
});

test('a damaged record leaves healthy sessions synced, subscribed and counted in the completed refresh', async (t) => {
  let requests = 0;
  class WebSocket { close() {} }
  const { worker, records, read, settle } = device(t, { WebSocket, now: () => 0, permission: async () => true,
    fetch: async () => { requests++; throw new Error('network'); } });
  records.push({}, { st: Sharing.create('collection') });
  worker.connect();
  await settle();
  assert.equal(requests, 1);
  const { sockets, refreshed } = read();
  assert.deepEqual({ sockets, refreshed }, {
    sockets: [{ sessions: 1, open: false, opens: 0, drops: 0, wait: 1000 }],
    refreshed: { at: 0, sessions: 2, status: { unknown: 1, 'offline:network': 1 } },
  });
});
