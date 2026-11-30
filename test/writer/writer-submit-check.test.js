const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');

test('the Submit check presses a reopening frame before readiness even when its boot is immediate', async () => {
  const source = fs.readFileSync(require.resolve('../../checks/writer/writer-submit-check.js'), 'utf8');
  const start = source.indexOf('    const watchPress = '), end = source.indexOf('    let r = await pressReopening(', start);
  assert.ok(start >= 0 && end > start);
  let ready = false;
  const boot = vm.createContext({ location: { pathname: '/writer.html' }, chrome: { runtime: { sendMessage: async () => ({ ok: true }) } } });
  const fr = { evaluate: (fn) => vm.runInContext(`(${fn})()`, boot) };
  const el = { contentFrame: async () => fr, evaluate: async () => true };
  const old = { evaluate: async () => {
    vm.runInContext("chrome.runtime.sendMessage({ type: 'glaze:writer', op: 'claim' })", boot).then(() => { ready = true; });
    await new Promise(setImmediate);
  } };
  const p = { evaluate: async () => {}, addInitScript: async (fn) => { vm.runInContext(`(${fn})()`, boot); },
    $: async () => el, mouse: { click: async () => { assert.equal(ready, false, 'the pre-readiness press must be established by state'); } } };
  const scope = vm.createContext({ Date, openAttempt: async () => ({ p, el, fr: old }), center: async () => ({ x: 10, y: 10 }), until: async (fn) => fn() });
  vm.runInContext(source.slice(start, end) + '\nglobalThis.press = pressReopening;', scope);
  await scope.press('button');
  await new Promise(setImmediate);
  assert.equal(ready, true, 'the press releases boot so the real scenario can continue');
});

test('the course-tab Submit fixture serves its linked stylesheet as CSS', async () => {
  const source = fs.readFileSync(require.resolve('../../checks/writer/writer-submit-check.js'), 'utf8');
  const start = source.indexOf("    await context.route('**/*'"), end = source.indexOf('    const worker =', start);
  assert.ok(start >= 0 && end > start);
  const site = 'https://bb.school.test', STREAM = '/ultra/stream';
  let route;
  const context = { route: (_, handler) => { route = handler; } };
  const fixture = (name) => fs.readFileSync(require.resolve(`../fixtures/${name}`), 'utf8');
  await vm.runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
    context, URL, site, STREAM, ATTEMPT: '/attempt', OUTLINE: '/outline', TEST: '/test', requests: [], fixture,
  });
  const get = (url, nav) => route({ request: () => ({ url: () => url, method: () => 'GET', isNavigationRequest: () => nav }), fulfill: (response) => response });
  const html = await get(site + STREAM, true), link = /<link rel="stylesheet" href="([^"]+)"/.exec(html.body);
  assert.ok(link);
  const css = await get(new URL(link[1], site).href, false);
  assert.equal(css.contentType, 'text/css');
  assert.match(css.body, /\.course-content-container\s*\{/);
});

test('the course-tab Submit check waits for the worker to record a confirmed click', async () => {
  const source = fs.readFileSync(require.resolve('../../checks/writer/writer-submit-check.js'), 'utf8');
  const start = source.indexOf('      const outcome = ', source.indexOf('const wfr = await mounted(cfr)'));
  const end = source.indexOf('      await worker.evaluate(async () => { const all', start);
  assert.ok(start >= 0 && end > start);
  const confirmed = { confirm: true, uploads: 1, clicks: ['assignment.attempt.authoring.footer.submit'] };
  const pending = [{ run: { token: 'claim' }, sent: [] }], committed = [{ run: null, sent: [{ token: 'claim' }] }];
  let reads = 0;
  const until = async (fn, label) => {
    for (let i = 0; i < 2; i++) { const value = await fn(); if (value) return value; }
    assert.fail(label);
  };
  await vm.runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
    cfr: { evaluate: async () => confirmed }, wfr: { evaluate: async () => '' }, p: { evaluate: async () => true },
    worker: { evaluate: async () => 1 }, permits: async () => reads++ ? committed : pending,
    until, check: assert.ok, ATTEMPT: '/attempt', t0: 0,
  });
  assert.equal(reads, 2);
});

test('the course-tab Submit check presses the sheet\'s Submit again until the sheet hears it', async () => {
  // Under load headless Chromium can give a press over a frame inside a frame to something else (checks/mocks/frame-tap.js):
  // the sheet then never starts, and the check would wait out its whole bound for an outcome.
  const source = fs.readFileSync(require.resolve('../../checks/writer/writer-submit-check.js'), 'utf8');
  const start = source.indexOf('      const send = async (wf) => {'), end = source.indexOf('      const wfr = await mounted(cfr);', start);
  assert.ok(start >= 0 && end > start);
  let presses = 0, busy = 'false';
  const el = (attrs = {}) => ({ click() {}, textContent: '', getAttribute: (k) => attrs[k] ?? null, ...attrs });
  const doc = vm.createContext({ document: { querySelector: (s) => ({
    '.gp-submit': el(), '.gs-file small': el({ textContent: '12 KB' }), '.gs-layer': el(), '.gs-err': el(),
    '.gs-sheet': { getAttribute: (k) => (k === 'aria-busy' ? busy : null) } })[s] ?? null } });
  const wf = { evaluate: async (fn) => vm.runInContext(`(${fn})()`, doc),
    locator: () => ({ click: async () => { if (++presses === 2) busy = 'true'; } }) };
  const until = async (fn, label, ms = 15000) => { for (let i = 0; i < 3; i++) { const v = await fn(); if (v) return v; } throw Error(`${label} timed out after ${ms} ms`); };
  const scope = vm.createContext({ sheetOpen: async () => true, until, Error });
  vm.runInContext(source.slice(start, end) + '\nglobalThis.send = send;', scope);
  await scope.send(wf);
  assert.equal(presses, 2, 'an unheard press is made again, once the sheet hears one no more');
});
