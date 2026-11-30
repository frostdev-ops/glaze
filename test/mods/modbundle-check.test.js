const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../checks/mods/modbundle-check.js'), 'utf8');

test('worker shutdown waits for both Settings previews to finish initialization', async () => {
  const frames = Object.fromEntries(['preview', 'backdrop'].map((id) => [id, {
    getAttribute: () => 'preview.html',
    contentDocument: { URL: 'about:blank', readyState: 'complete', documentElement: { dataset: {} } },
  }]));
  const editor = { waitForFunction: (ready) => {
    assert.equal(ready(), false, 'src assigned while the empty documents are still current');
    for (const frame of Object.values(frames)) frame.contentDocument.URL = 'chrome-extension://fixture/preview.html';
    assert.equal(ready(), false, 'documents loaded while preview scripts are still initializing');
    for (const id of Object.keys(frames)) {
      frames[id].contentDocument.documentElement.dataset.previewReady = 'true';
      assert.equal(ready(), id === 'backdrop', id);
    }
  } };
  const start = source.indexOf('await editor.waitForFunction(');
  const end = source.indexOf("await cdp.send('ServiceWorker.enable')", start);
  await vm.runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
    editor, document: { getElementById: (id) => frames[id] },
  });
});
