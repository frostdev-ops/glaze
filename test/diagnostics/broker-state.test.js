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

test('lastMinute includes both ordinary and task-specific starts and excludes expired starts', async (t) => {
  require('../../extension/ai/providers/openai.js');
  const feedback = require('../../extension/ai/tasks/writer-feedback.js').task;
  const completion = require('../../extension/ai/tasks/writer-complete.js').task;
  let now = Date.now() - 61000;
  const ask = open(t, { now: () => now,
    task: async id => id === feedback.id ? feedback : completion,
    vault: { get: async key => key === 'connections' ? { main: { provider: 'openai', base: 'https://example.test/v1', model: 'demo' } } : null },
    settings: async () => ({ on: true, use: 'main', features: { writing: true, completion: true } }),
    reach: async () => true, fetch: async () => new Response(JSON.stringify({ data: [{ id: 'demo' }] }))
  });
  const start = (id, feature, task) => ask({ op: 'run', id, feature, task: task.id });
  // The broker charges the start before the task validates its input. No inference is needed.
  assert.equal((await start(1, 'completion', completion)).error, 'input');
  assert.equal(snapshot().lastMinute, 0);
  now = Date.now();
  assert.equal((await start(2, 'writing', feedback)).error, 'input');
  assert.equal((await start(3, 'completion', completion)).error, 'input');
  assert.equal(snapshot().lastMinute, 2);
});

test('a provider may explain its status to the feature but reports retain only known reason codes', async (t) => {
  let reason = 'https://school.test/private/student';
  require('../../extension/ai/providers.js').add({
    id: 'device', config: () => ({}), caps: () => ({}), run() {}, prepare() {},
    status: async () => ({ state: 'unavailable', reason })
  });
  const ask = open(t, { settings: async () => ({ on: true, use: 'device', features: { ask: true } }) });
  const check = id => ask({ op: 'status', id, feature: 'ask' });
  assert.equal((await check(1)).reason, reason);
  assert.equal(snapshot().status.ask.why, 'unavailable');
  assert.equal(snapshot().status.ask.reason, undefined);
  for (const [index, code] of ['webgpu', 'pending'].entries()) {
    reason = code;
    assert.equal((await check(2 + index)).reason, code);
    assert.equal(snapshot().status.ask.reason, code);
  }
});
