const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../../extension/core/i18n.js');

const logged = (reason) => {
  const entries = [];
  globalThis.GZ_DIAG = { log: (level, text) => entries.push([level, text]) };
  try { I.notice(I.t('Not saved'), reason); } finally { delete globalThis.GZ_DIAG; }
  return entries;
};

test('Writer storage exception messages and unrecognized remote reasons stay out of notices', () => {
  for (const reason of [
    new Error('Could not write /Users/Jane/Essay.docx').message, 'jane-doe', 'viewer:Jane',
    'request-rejected 401 jane', 'HTTP 600', 'pdf:403\n', '123456789 courses', 'constructor',
  ]) assert.deepEqual(logged(reason), [['warn', 'notice: Not saved']]);
});

test('unexpected reason types never run conversion code or interrupt the notice', () => {
  for (const reason of [Symbol('private'), { toString() { throw Error('unexpected conversion'); } }, 123456789]) {
    assert.deepEqual(logged(reason), [['warn', 'notice: Not saved']]);
  }
});

test('known failure codes, HTTP statuses and course counts remain available for diagnosis', () => {
  for (const reason of ['quota', 'HTTP 503', 'request-rejected 401', 'pdf:403', 'viewer:init', '2 courses']) {
    assert.deepEqual(logged(reason), [['warn', `notice: Not saved (${reason})`]]);
  }
});
