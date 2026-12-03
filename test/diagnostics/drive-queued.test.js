const test = require('node:test');
const assert = require('node:assert/strict');
const DriveSync = require('../../extension/documents/drive-sync.js');

test('a debounced push stays queued in diagnostics until its run acquires the lock', async (t) => {
  let snapshot;
  const previous = globalThis.GZ_DIAG;
  globalThis.GZ_DIAG = { state: (_, read) => { snapshot = read; } };
  t.after(() => { globalThis.GZ_DIAG = previous; });

  let fire;
  const accounts = [];
  const sync = DriveSync.create({
    locks: null,
    account: () => new Promise((resolve) => accounts.push(resolve)),
    store: { get: async () => ({ [DriveSync.STATE]: { on: true } }), set: async () => {} },
    timer: (callback) => { fire = callback; return () => {}; },
  });
  const first = sync.run();
  await new Promise(setImmediate);
  assert.equal(snapshot().running, true);
  await sync.nudge();
  assert.equal(snapshot().pushQueued, true);
  const pushed = fire();
  assert.equal(snapshot().pushQueued, true);
  assert.equal(snapshot().runs, 1);
  accounts.shift()(null);
  assert.deepEqual(await first, { ok: false, why: 'connect' });
  await new Promise(setImmediate);
  assert.equal(snapshot().pushQueued, false);
  assert.equal(snapshot().running, true);
  accounts.shift()(null);
  assert.deepEqual(await pushed, { ok: false, why: 'connect' });
  assert.equal(snapshot().running, false);
  assert.equal(snapshot().last.kind, 'push');
});
