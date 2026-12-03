const test = require('node:test');
const assert = require('node:assert/strict');

let snapshot;
globalThis.GZ_DIAG = { state(key, read) { if (key === 'rime') snapshot = read; } };
const local = require('../../extension/ai/providers/local.js');

test('Rime reports bounded catalog state and decode speeds without model identifiers or free text', async (t) => {
  const id = 'student-project-title';
  const list = [
    { id, state: 'ready', tier: 3 },
    { id: 'picture-id', state: 'missing', role: 'pictures' },
    { id: 'https://school.test/secret', state: 'private state', role: 'private role', tier: { essay: '📝'.repeat(10000) } },
    ...Array.from({ length: 10 }, (_, tier) => ({ id: 'session-token', state: 'partial', tier })),
  ];
  const saved = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['private-key-' + i, i + 1]));
  local._env({
    store: { list: async () => list },
    session: { get: async () => ({ aiLocalRates: saved }) },
    gpu: () => ({}),
    link: { kind: 'worker', call: async () => ({ state: 'ready', model: id, tps: 51.7 }) },
  });
  t.after(() => local._env(null));
  assert.deepEqual(await local.prepare({}), { state: 'ready' });

  const original = Map.prototype[Symbol.iterator];
  let entriesRead = 0;
  const spy = t.mock.method(Map.prototype, Symbol.iterator, function* () {
    for (const entry of original.call(this)) { entriesRead++; yield entry; }
  });
  let state;
  try { state = snapshot(); } finally { spy.mock.restore(); }
  const json = JSON.stringify(state);
  assert.ok(Buffer.byteLength(json) < 32768, 'raw snapshot fits the capture limit');
  for (const secret of [id, 'private-key-', 'school.test', 'private state', 'private role', 'session-token', '📝']) {
    assert.ok(!json.includes(secret), 'only allowlisted metadata can reach reports');
  }
  assert.ok(entriesRead <= 10, 'capture reads at most ten cached measurements');
  assert.equal(state.models.length, 10);
  assert.deepEqual(state.models[0], { tier: 3, state: 'ready', rate: 52 });
  assert.deepEqual(state.models[1], { tier: null, state: 'missing', role: 'pictures' });
  assert.deepEqual(state.models[2], { tier: null, state: 'other', role: 'other' });
});
