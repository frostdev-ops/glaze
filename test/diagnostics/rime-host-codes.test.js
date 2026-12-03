const test = require('node:test');
const assert = require('node:assert/strict');
const Link = require('../../extension/ai/local/link.js');

function connectedHost() {
  let receive;
  const sent = [];
  const link = Link.create({ runtime: {}, offscreen: { createDocument() {} } });
  link.accept({
    onMessage: { addListener(fn) { receive = fn; } },
    onDisconnect: { addListener() {} },
    postMessage(message) { sent.push(message); },
  });
  return { link, sent, reply: (message) => receive(message) };
}

test('Rime reports only host protocol codes and leaves the original request and rejection intact', async () => {
  const { link, sent, reply } = connectedHost();
  const op = 'student-draft-title';
  const error = { category: 'student name', reason: 'https://private.test/my/essay?token=secret' };
  const run = link.call(op);
  await Promise.resolve();
  const posted = sent.at(-1);
  assert.equal(posted.op, op);
  const during = link.state();
  reply({ id: posted.id, type: 'error', error });
  await assert.rejects(run, (e) => e.category === error.category && e.reason === error.reason);
  assert.deepEqual(during.calls, { other: 1 });
  const { at, ...failed } = link.state().failed;
  assert.deepEqual(failed, { op: 'other', category: 'other', reason: 'other' });
});

test('diagnostics never coerce structured-clone values while forwarding host calls or failures', async () => {
  const { link, sent, reply } = connectedHost();
  const op = { toString: 'student text' };
  const run = link.call(op);
  const rejected = assert.rejects(run, (e) => e.category === 'request-rejected' && e.reason === op);
  await Promise.resolve();
  const posted = sent.at(-1);
  reply({ id: posted.id, type: 'error', error: { category: 'request-rejected', reason: op } });
  await rejected;
  assert.equal(posted.op, op);
  assert.equal(link.state().failed.reason, 'other');
});
