// The planner answer (storage.local todoCache, planner/todo.js publishIn) is written only when it changed: every write reaches
// every frame listening to storage with the old answer and the new, 20–40 KB on a real account.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../extension/planner/todo.js');

const area = (data = {}) => {
  const writes = [];
  return { data, writes, get: async (k) => structuredClone(Object.fromEntries([].concat(k).filter((x) => x in data).map((x) => [x, data[x]]))),
    set: async (v) => { writes.push(Object.keys(v)); Object.assign(data, structuredClone(v)); return true; } };
};
const KEY = 'todo:https://school.blackboard.com/_900_1';
const cache = (at, items = [{ type: 'assignment', id: '_1_1', title: 'Essay', at }]) => ({ key: KEY, at, start: '2026-11-29T05:00:00.000Z', end: '2026-12-13T05:00:00.000Z', items, grading: [], sums: {} });

test('the same answer kept again writes nothing; a changed one, or a newer due list, is written', async () => {
  const local = area(), at = Date.now();
  assert.deepEqual(await T.change({ key: KEY, cache: cache(at) }, { local, sync: area() }), { ok: true, kept: true });
  assert.equal(local.writes.length, 1);
  assert.deepEqual(await T.change({ key: KEY, cache: cache(at) }, { local, sync: area() }), { ok: true, kept: true });
  assert.equal(local.writes.length, 1, 'unchanged: not written again');
  await T.change({ key: KEY, cache: { ...cache(at), sums: { _1_1: { graded: 1, ungraded: 0 } } } }, { local, sync: area() });
  assert.equal(local.writes.length, 2, 'the same answer with more in it is written');
  const due = [{ id: 'a', at }];
  await T.change({ key: KEY, cache: local.data.todoCache, due }, { local, sync: area() });
  assert.equal(local.writes.length, 3, 'its due list, new, is written');
  await T.change({ key: KEY, cache: local.data.todoCache, due }, { local, sync: area() });
  assert.equal(local.writes.length, 3, 'and not again');
});
