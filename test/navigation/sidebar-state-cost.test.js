const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { El } = require('../stand-in-dom.js');
const { parse } = require('../fixture-dom.js');

test("capturing the sidebar reuses Ultra's last activation check without scanning the page", () => {
  const lookups = [], document = {};
  document.root = new El('html', document);
  const read = (file) => fs.readFileSync(require.resolve(file), 'utf8');
  const body = parse(read('../fixtures/ultra-instant-stream.html'), document);
  document.querySelector = (selector) => { lookups.push(selector); return body.querySelector(selector); };
  document.getElementById = (id) => { lookups.push(id); return body.all().find((node) => node.id === id); };
  const settings = { enhance: { sidebar: true }, sidebar: {} };
  let snapshot;
  const ui = vm.runInNewContext(read('../../extension/navigation/page/sidebar.js'), {
    GZ_DIAG: { state: (_, fn) => { snapshot = fn; } },
    GZ_CTX: { site: 'ultra', settings: () => settings }, document,
    location: { origin: 'https://school.example', pathname: '/ultra/stream' },
  });
  const before = snapshot().enabled;
  assert.deepEqual(lookups, []);
  assert.equal(before, null);

  for (const off of [[], ['other']]) {
    settings.sidebar.off = off;
    const enabled = ui.enabled();
    assert.equal(enabled, !off.length);
    assert.ok(lookups.length > 0);
    lookups.length = 0;
    assert.equal(snapshot().enabled, enabled);
    assert.deepEqual(lookups, []);
  }
});
