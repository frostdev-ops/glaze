const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../checks/diagnostics/notices-check.js'), 'utf8');
const site = 'https://school.instructure.com';
const mark = 'notice: Not saved: {error} (write)';
const probeAt = 250;

// Run the check's actual storage poll without launching Chromium.
const poll = (storage) => {
  const start = source.indexOf('entries = await until('), end = source.indexOf("}, 'the notice in the page", start);
  assert.ok(start >= 0 && end > start);
  const callback = source.slice(start + 'entries = await until('.length, end + 1);
  return vm.runInNewContext('(' + callback + ')()', {
    opts: { evaluate: async () => storage }, worker: { evaluate: async () => {} }, tab: 1, site, probe: { c: 'page:canvas', t: probeAt, m: mark },
  });
};

test('the probe is verified in its persisted Canvas course record despite earlier Settings, frame and unrelated entries', async () => {
  const entry = (ctx, m, t = probeAt) => ({ c: ctx, l: 'warn', m, t });
  const course = (entries) => ({ ctx: 'page:canvas', origin: site, route: '/courses/:id', entries });
  const records = {
    'diag:p:aaaaaaaaaaaa': { ctx: 'settings', entries: [entry('settings', 'notice: Settings warning')] },
    'diag:p:bbbbbbbbbbbb': course([entry('page:canvas', mark, probeAt - 10)]),
    'diag:p:cccccccccccc': { ...course([entry('page:canvas', mark)]), origin: 'https://other.instructure.com' },
    'diag:p:dddddddddddd': { ...course([entry('page:canvas', mark)]), route: '/courses/:id/files' },
    'diag:bg': course([entry('page:canvas', mark)]),
  };
  assert.ok(!await poll(records), 'wait for the current probe on this page');
  const expected = course([entry('page:canvas', 'earlier non-notice'), entry('page:canvas', mark)]);
  records['diag:p:eeeeeeeeeeee'] = expected;
  assert.deepEqual(await poll(records), expected.entries);
});

test('the notice check never writes a probe into the hard-linked staged extension', () => {
  assert.doesNotMatch(source, /writeFileSync\(path\.join\(ext,/);
});
