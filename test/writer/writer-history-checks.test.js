const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const assignmentKey = 'bb.school.test|_900_1|_101_1|_7_1';
const other = 'bb.school.test|_800_1|_101_1|_7_1';
const histories = {
  ['writerVersions:' + other]: [{ reason: 'submit', doc: { text: 'Import review later edits' } }],
  ['writerVersions:' + assignmentKey]: [{ reason: 'import', doc: { text: 'Original' } }],
};
const history = {
  keys: async () => Object.keys(histories),
  get: async (k) => k == null ? histories : { [k]: histories[k] },
};

const records = {
  ['writerPaper:' + other]: { key: other, updated: 22 },
  ['writerPaper:' + assignmentKey]: { key: assignmentKey, updated: 11 },
};
const local = { get: async (k) => k == null ? records : { [k]: records[k] } };

// Exercise each check's worker evaluation with two papers. The other student's list sorts first.
const worker = { evaluate: (fn, arg) => vm.runInNewContext('(' + fn + ')(arg)', {
  arg, chrome: { storage: { local } }, openHistory: () => history, openPapers: () => ({
    history: (k) => histories['writerVersions:' + k] || [],
    versions: (k) => (histories['writerVersions:' + k] || []).map(({ doc, file, thumb, gz, ...meta }) => meta),
  }),
}) };

const probe = (name, start, end, result) => {
  const source = fs.readFileSync(require.resolve('../../checks/writer/' + name + '-check.js'), 'utf8');
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, name);
  return vm.runInNewContext('(async () => {' + source.slice(from, to) + '\nreturn ' + result + '})()', {
    worker, assignmentKey, local: () => local.get(null),
  });
};

for (const [name, start, end, result] of [
  ['writer-kinds', 'const versions = ', 'let opens = ', '(await versions()).map(v => v.reason)'],
  ['writer-submit', 'const versions = ', 'const shot = ', 'await versions()'],
  ['writer-paper', 'const reasons = await ', "check(reasons[0] === 'import'", 'reasons'],
]) test(name + ' reads the attempt’s versions when another paper sorts first', async () => {
  assert.deepEqual(Array.from(await probe(name, start, end, result)), ['import']);
});

test('the Submit check cannot credit Undo with edits saved under a different paper', async () => {
  const start = "check(await worker.evaluate(";
  const source = fs.readFileSync(require.resolve('../../checks/writer/writer-submit-check.js'), 'utf8');
  const end = source.indexOf(", 'Undo after further edits");
  const from = source.lastIndexOf(start, end);
  assert.ok(from >= 0 && end > from);
  const predicate = source.slice(from + 'check('.length, end);
  const found = await vm.runInNewContext('(async () => ' + predicate + ')()', { worker, assignmentKey });
  assert.equal(found, false);
});

test('the kind check reads the same assignment record as its history', async () => {
  const record = await probe('writer-kinds', 'const record = ', 'const versions = ', 'await record()');
  assert.equal(record.key, assignmentKey);
});

test('an earlier submission cannot satisfy the attachment check while the current version is sending', async () => {
  const pending = { id: 'current', reason: 'sending', attached: [{ name: 'Now.pdf' }] };
  const previous = { id: 'previous', reason: 'submit', attached: [{ name: 'Earlier.pdf' }] };
  const check = () => probe('writer-submit', 'const submitted = ', '// The full writer:', 'await submitted(assignmentKey)');
  const k = 'writerVersions:' + assignmentKey, original = histories[k];
  try {
    histories[k] = [pending, previous];
    assert.equal(await check(), null);
    pending.reason = 'submit';
    const version = await check();
    assert.equal(version.id, pending.id);
    assert.equal(version.attached[0].name, 'Now.pdf');
  } finally {
    histories[k] = original;
  }
});

test('the workbook check waits for the worker to mark the clicked submission', async () => {
  const source = fs.readFileSync(require.resolve('../../checks/writer/writer-kinds-check.js'), 'utf8');
  const anchor = source.indexOf('the spreadsheet\'s file attached once');
  const from = source.indexOf(';\n', anchor) + 2, end = source.indexOf('const packedText', from);
  assert.ok(anchor >= 0 && end > from);
  let reads = 0;
  const submitted = await vm.runInNewContext('(async () => { let vs; ' + source.slice(from, end) + 'return submittedBook; })()', {
    versions: async () => [{ reason: ++reads === 1 ? 'sending' : 'submit', kind: 'sheet', gz: 'book' }],
    until: async (predicate) => await predicate() || await predicate(),
  });
  assert.equal(submitted?.gz, 'book');
});
