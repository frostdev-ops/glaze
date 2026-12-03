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
