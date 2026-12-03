// A message Glaze shows about something it couldn't do goes into the diagnostic log as its English template
// (GZ_I18N.notice, contract §4): the names and numbers t() filled in stay out.
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../../extension/core/i18n.js');

const logged = (run) => {
  const got = [];
  globalThis.GZ_DIAG = { log: (l, m) => got.push([l, m]) };
  try { run(); } finally { delete globalThis.GZ_DIAG; }
  return got;
};

test('a notice is logged once as the template t() filled, with its reason', () => {
  assert.deepEqual(logged(() => I.notice(I.t("There's already a palette called {name}.", { name: 'Jane Doe' }))),
    [['warn', "notice: There's already a palette called {name}."]]);
  assert.deepEqual(logged(() => I.notice(I.t('Not saved. Try again in a moment.'), 'cap')),
    [['warn', 'notice: Not saved. Try again in a moment. (cap)']]);
});

test('a translated notice is logged in English', () => {
  assert.deepEqual(logged(() => I.notice(I.t('Not saved. Try again in a moment.', {}, 'de'))),
    [['warn', 'notice: Not saved. Try again in a moment.']]);
});

test('text that never went through t() is logged only as its length', () => {
  assert.deepEqual(logged(() => I.notice('Jane Doe could not open Lab 3')), [['warn', 'notice: [text, 29 chars]']]);
});

test('nothing is logged for an empty message, and nothing breaks without capture', () => {
  assert.deepEqual(logged(() => { I.notice(''); I.notice(null); }), []);
  assert.doesNotThrow(() => I.notice(I.t('Saved')));
});

test('pages reach it as globalThis.GZ_I18N, as page code that may run without it does', () => {
  const vm = require('node:vm');
  const ctx = vm.createContext({ Intl });
  vm.runInContext(require('node:fs').readFileSync(require.resolve('../../extension/core/i18n.js'), 'utf8'), ctx);
  assert.equal(typeof vm.runInContext('globalThis.GZ_I18N?.notice', ctx), 'function');
});
