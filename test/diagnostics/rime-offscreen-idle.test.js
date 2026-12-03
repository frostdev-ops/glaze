const test = require('node:test');
const assert = require('node:assert/strict');
const Link = require('../../extension/ai/local/link.js');

test('an offscreen idle close records its cause when Chrome disconnects before resolving closeDocument', async () => {
  let hear, disconnect;
  const link = Link.create({
    runtime: {},
    offscreen: {
      createDocument() {},
      async closeDocument() { disconnect(); },
    },
  });
  link.accept({
    onMessage: { addListener(fn) { hear = fn; } },
    onDisconnect: { addListener(fn) { disconnect = fn; } },
    postMessage() {},
  });
  hear({ type: 'idle' });
  await new Promise(setImmediate);
  const state = link.state();
  assert.equal(state.up, false);
  assert.equal(state.closing, false);
  assert.equal(state.dropped.reason, 'idle');
  assert.equal(state.dropped.calls, 0);
});
