const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../../checks/courses/ultra-instant-check.js'), 'utf8');
const origin = 'https://ultra.instant.test';
const prefix = 'ultraCopy:' + origin + '/_900_1/';
const key = prefix + 'grades';
const area = (data) => ({
  get: async (keys) => keys == null ? { ...data } : Object.fromEntries([].concat(keys).filter((k) => k in data).map((k) => [k, data[k]])),
  getKeys: async () => Object.keys(data),
});

// Run the check's actual polling conditions with an options page backed by in-memory storage.
const poll = async (label, storage, vars = {}) => {
  const begin = source.indexOf('\n', source.indexOf('courses: COURSES });'));
  const end = source.indexOf('    // A visit:', begin);
  const line = source.split('\n').find((s) => s.includes('await until(') && s.includes(label));
  assert.ok(begin > 0 && end > begin && line);
  const opts = { evaluate: (fn, arg) => vm.runInNewContext('(' + fn + ')(arg)', { chrome: { storage }, arg }) };
  return vm.runInNewContext('(async () => {' + source.slice(begin, end) + '\nreturn ' + line.trim() + '})()', {
    opts, ORIGIN: origin, until: (check) => check(), ...vars,
  });
};

for (const label of ['copies dropped with the switch off', 'copies dropped on sign-out']) {
  test(label + ' waits for session visit clocks to disappear', async () => {
    const visits = { [prefix + 'visits']: { [key]: 21 } };
    const storage = { local: area({}), session: area(visits) };
    assert.equal(await poll(label, storage), false, 'a visit clock still identifies the student and page');
    delete visits[prefix + 'visits'];
    assert.equal(await poll(label, storage), true);
  });
}

test('sign-out is scoped to the site while switching instant copies off clears all sites', async () => {
  const other = key.replace(origin, 'https://other.school.test');
  const storage = { local: area({ [other]: { uid: '_900_1', at: 21 } }) };
  assert.equal(await poll('copies dropped on sign-out', storage), true);
  assert.equal(await poll('copies dropped with the switch off', storage), false);
});
