const test = require('node:test');
const assert = require('node:assert/strict');
const DriveSync = require('../../extension/documents/drive-sync.js');

test('Drive diagnostics expose only known reasons while preserving sync responses and rejections', async (t) => {
  let snapshot;
  const previous = globalThis.GZ_DIAG;
  globalThis.GZ_DIAG = { state: (_, read) => { snapshot = read; } };
  t.after(() => { globalThis.GZ_DIAG = previous; });

  const privateReason = 'private-draft-title';
  const state = { on: true, account: 'student@example.test', folder: 'folder', token: 'page-token' };
  let failure = new DriveSync.Fail(privateReason);
  let storageFailure;
  const sync = DriveSync.create({
    locks: null,
    account: async () => state.account,
    drive: () => ({ file: async () => { throw failure; } }),
    store: {
      get: async (key) => {
        if (storageFailure) throw storageFailure;
        return key === DriveSync.STATE ? { [key]: { ...state } } : {};
      },
      set: async (patch) => Object.assign(state, patch[DriveSync.STATE]),
    },
  });

  assert.deepEqual(await sync.run(), { ok: false, why: privateReason });
  assert.deepEqual(await sync.run(), { ok: false, why: 'later' });
  assert.equal(snapshot().last.why, 'later');
  assert.deepEqual(await sync.run({ full: true }), { ok: false, why: privateReason });
  assert.equal(snapshot().last.why, 'other');
  assert.doesNotMatch(JSON.stringify(snapshot()), /private-draft-title|student@example|page-token/);

  failure = new DriveSync.Fail('quota');
  assert.deepEqual(await sync.run({ full: true }), { ok: false, why: 'quota' });
  assert.equal(snapshot().last.why, 'quota');

  storageFailure = { why: 'https://example.test/private?token=value' };
  await assert.rejects(sync.run(), (error) => error === storageFailure);
  assert.equal(snapshot().last.why, 'other');
  assert.equal(snapshot().running, false);
});
