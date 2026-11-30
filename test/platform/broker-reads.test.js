// Every storage broker message (background/background.js BROKER) first finishes a pending first-install seeding
// (resumeDefaults). Once seeding has settled that costs one small read: never the widgets' layout, which a page's load and
// each in-app route would otherwise read several times over.
const test = require('node:test');
const assert = require('node:assert/strict');

test('a broker message after seeding settled reads no widget layout', async () => {
  const layout = { tiles: [], boards: { dash: [], cdash: [] }, filled: [] };
  const w = require('../helpers/worker-env.cjs')({ store: { sync: { version: 2, enabled: true, enhance: {} }, local: { ultra: [], freshDefaults: { fresh: false, pending: false }, widgetLayout: layout }, session: {} } });
  await w.settle();
  const asked = [], get = w.context.chrome.storage.local.get;
  w.context.chrome.storage.local.get = (k) => { asked.push(...[].concat(k ?? '*')); return get(k); };
  const r = await w.send({ type: 'glaze:mods', op: 'list' }, { id: 'glaze', frameId: 0, url: 'chrome-extension://x/options.html', origin: 'chrome-extension://x', tab: { id: 2 } });
  assert.ok(r && r !== 'ignored', JSON.stringify(r));
  assert.ok(!asked.includes('widgetLayout') && !asked.includes('*'), `read: ${asked}`);
});
