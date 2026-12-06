const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../checks/diagnostics/perf-report-check.js'), 'utf8');

test('the report check accepts a course frame sharing the top scene and requires its diagnostics', () => {
  const block = source.slice(source.indexOf('    const framed ='), source.indexOf('    ok(num(s.background'));
  const check = (state) => {
    const results = [];
    vm.runInNewContext(block, { scene: { on: true, imports: 1 }, s: { page: { frameStates: [{ frame: 4, perf: { dom: 40 }, state }] } },
      num: Number.isFinite, ok: (value) => results.push(Boolean(value)) });
    return results.every(Boolean);
  };
  assert.equal(check({ scene: { kind: 'scene', through: true, on: false, imports: 0 } }), true);
  assert.equal(check({}), false);
});

test('an active top-level 3D scene must account for its import', () => {
  const block = source.slice(source.indexOf('    const scene = s.page'), source.indexOf('    const framed ='));
  const check = imports => {
    const results = [];
    const scene = { kind: 'scene', name: 'hearth', on: true, imports, pending: [], running: true, level: 0, scale: 0.6, three: 50 };
    vm.runInNewContext(block, { s: { page: { state: { scene } } }, num: Number.isFinite, ok: value => results.push(Boolean(value)) });
    return results.every(Boolean);
  };
  assert.equal(check(1), true);
  assert.equal(check(0), false);
});
