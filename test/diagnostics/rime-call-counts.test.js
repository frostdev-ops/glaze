const test = require('node:test');
const assert = require('node:assert/strict');
const Link = require('../../extension/ai/local/link.js');

test('Rime snapshots read operation totals without scanning pending calls and every exit retires a call', async (t) => {
  let receive, disconnect;
  const sent = [];
  const link = Link.create({ runtime: {}, offscreen: { createDocument() {} } });
  link.accept({
    onMessage: { addListener(fn) { receive = fn; } },
    onDisconnect: { addListener(fn) { disconnect = fn; } },
    postMessage(message) {
      if (message.op === 'update') throw new Error('port gone');
      sent.push(message);
    },
  });
  const control = new AbortController();
  const runs = Array.from({ length: 500 }, () => link.call('run'));
  const warm = link.call('warm', {}, { signal: control.signal });
  const count = link.call('count');
  const update = link.call('update');
  const settled = Promise.allSettled([...runs, warm, count, update]);
  await Promise.resolve();

  const original = Map.prototype.values;
  let pendingRead = 0;
  const spy = t.mock.method(Map.prototype, 'values', function* () {
    for (const value of original.call(this)) { pendingRead++; yield value; }
  });
  let first;
  try { first = link.state().calls; } finally { spy.mock.restore(); }
  receive({ id: sent.find((m) => m.op === 'run').id, type: 'done', result: 42 });
  receive({ id: sent.find((m) => m.op === 'count').id, type: 'error', error: { category: 'cancelled' } });
  control.abort();
  const remaining = link.state().calls;
  disconnect();
  const outcomes = await settled;

  assert.ok(pendingRead <= 8, 'report cost is bounded by the host operation vocabulary');
  assert.deepEqual(first, { run: 500, warm: 1, count: 1 });
  assert.deepEqual(remaining, { run: 499 });
  assert.deepEqual(link.state().calls, {});
  assert.equal(link.state().dropped.calls, 499);
  assert.equal(outcomes[0].value, 42);
  assert.equal(outcomes.filter((r) => r.status === 'rejected').length, 502);
});
