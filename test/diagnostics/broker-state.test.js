const test = require('node:test');
const assert = require('node:assert/strict');

let snapshot;
globalThis.GZ_DIAG = { state(name, read) { if (name === 'ai') snapshot = read; } };
const broker = require('../../extension/ai/broker.js');

function open(t, overrides = {}) {
  let send, disconnect;
  const answers = new Map();
  const port = {
    onMessage: { addListener(listener) { send = listener; } },
    onDisconnect: { addListener(listener) { disconnect = listener; } },
    postMessage(message) { answers.get(message.id)?.(message); }
  };
  broker.connect(port, { who: '7', allowed: true, settings: async () => ({ on: true, features: { writing: true } }),
    enabled: async () => true, vault: { get: async () => ({}) }, task: async () => null, ...overrides });
  t.after(disconnect);
  return (message) => new Promise(resolve => { answers.set(message.id, resolve); send(message); });
}

test('only shipped feature names appear in status and pending runs', async (t) => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const ask = open(t, { enabled: async () => { entered.resolve(); return resume.promise; } });
  const feature = 'student-private-title';
  const run = ask({ op: 'run', id: 1, feature, task: 'writer.complete' });
  await entered.promise;
  const pending = snapshot();
  resume.resolve(true);
  assert.equal((await run).error, 'feature');
  assert.equal((await ask({ op: 'status', id: 2, feature })).allowed, false);
  assert.equal((await ask({ op: 'status', id: 3, feature: 'writing' })).allowed, true);
  const status = snapshot().status;
  assert.deepEqual({ status: Object.keys(status), runs: pending.runs }, { status: ['writing'], runs: {} });
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot())) < 32768);
});

test('a sender refusal replaces the last status with the answer delivered to the feature', async (t) => {
  const ask = open(t, { allowed: async () => 'attempt' });
  const answer = await ask({ op: 'status', id: 1, feature: 'writing' });
  assert.deepEqual(answer, { id: 1, type: 'status', on: true, allowed: false, why: 'attempt' });
  const { at, ...recorded } = snapshot().status.writing;
  assert.ok(Number.isFinite(at));
  assert.deepEqual(recorded, { on: true, allowed: false, why: 'attempt' });
});
