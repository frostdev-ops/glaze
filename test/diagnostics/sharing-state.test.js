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
