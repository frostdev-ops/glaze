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
    versions: (k) => (histories['writerVersions:' + k] || []).map(({ reason }) => ({ reason })),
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
