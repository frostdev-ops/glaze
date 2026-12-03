const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../checks/diagnostics/coursetabs-report-check.js'), 'utf8');

test('the clean report check detects a fifth retained frame even if the filter recorded no edits', () => {
  const cids = ['home', 'filter', 'tick', 'search', 'form', 'next'];
  const clean = cids.slice(2).map((cid, i) => ({ role: 'live', cid, dirty: false,
    edits: i === 3 ? [] : [{ kind: ['checkbox', 'search', 'form'][i] }] }));
  const assertions = (frames) => {
    const results = [];
    const block = source.slice(source.indexOf('    if (!owner.refused) {'), source.indexOf('    // Unsent text in four tabs'));
    vm.runInNewContext(block, { cids, st: { frames }, owner: { refused: false }, a: {}, notices: () => [], ok: (v) => results.push(!!v) });
    return results;
  };
  assert.ok(assertions(clean).every(Boolean));
  assert.ok(assertions([...clean, { role: 'live', cid: 'filter', dirty: false }]).includes(false));
  assert.ok(assertions(clean.slice(0, 3)).includes(false));
});

test('only a visible course-tab status can satisfy the refusal check', async () => {
  const NOTICE = 'Close a course tab before opening another to keep your unsaved work.';
  let visible = false;
  const status = { textContent: NOTICE, checkVisibility: () => visible };
  const document = { body: { innerText: 'Article quoting ' + NOTICE },
    querySelectorAll: (s) => s.includes('iframe') ? [] : [status] };
  const block = source.slice(source.indexOf('const noticeShown ='), source.indexOf('const pick ='));
  const noticeShown = vm.runInNewContext(block + '\nnoticeShown;', { NOTICE, document, page: { evaluate: (read, n) => read(n) } });
  assert.equal(await noticeShown(), false);
  visible = true;
  assert.equal(await noticeShown(), true);
});

test('a held browser lock times out without removing another run’s lock', async () => {
  const start = source.indexOf('  try {', source.indexOf('  let ctx;'));
  const acquire = source.slice(start + '  try {'.length, source.indexOf('    fs.writeFileSync(path.join(lock', start));
  let attempts = 0;
  const ctx = { held: false, lock: '/test-lock', fs: { mkdirSync() {
    if (++attempts > 300) throw Error('still retrying');
    throw Object.assign(Error('held'), { code: 'EEXIST' });
  } }, pause: async () => {}, Date: { now: () => attempts * 60000 } };
  await assert.rejects(vm.runInNewContext('(async () => {' + acquire + '})()', ctx), /timed out waiting for .*test-lock/);
  assert.equal(ctx.held, false);
});
