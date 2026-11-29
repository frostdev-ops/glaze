// Ultra's early sheets (content/content-ultra.js, its last block): at document_start, before the parser reaches <body>, the
// theme's sheets go on render-blocking, so the first paint is Glaze's and Ultra's grey boot screen never shows under it
// (content/extras.css). On Blackboard's own hosts always; on a school's own host once Glaze themed it there before: the hint
// content.js keeps in that origin's localStorage (GZ_SITE_ULTRA.hint), read at once in a new tab too, believed for two weeks.
// content.js writes it with the first paint and takes it away where Glaze is off or the host isn't approved, and takes the
// sheets off again there (test/navigation/ultra-off.test.js, test/core/consent.test.js). Scripts in a VM, no browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.env.GZ_EARLY_ROOT || path.join(__dirname, '../../extension');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// hint: what the origin's localStorage holds under the hint's key (undefined: nothing); storage: false = localStorage refuses.
const DAY = 864e5, KEY = 'gz-ultra-hint';
const load = ({ origin = 'https://bb.school.edu', hint, body = false, storage = true, pathname = '/ultra/grades', session, now } = {}) => {
  const links = [], store = new Map(hint === undefined ? [] : [[KEY, hint]]);
  let reads = 0;
  const html = { appendChild: (l) => links.push(l) };
  const c = vm.createContext({
    URL, Date: now === undefined ? Date : { now: () => now }, Number, location: new URL(origin + pathname),
    document: { contentType: 'text/html', body: body ? {} : null, head: null, documentElement: html,
      createElement: () => { const a = new Map(); return { setAttribute: (k, v) => a.set(k, v), removeAttribute: (k) => a.delete(k), attrs: a }; } },
    chrome: { runtime: { getURL: (f) => `chrome-extension://glaze/${f}` } },
    setTimeout: () => 0,
  });
  const refuse = () => { if (!storage) throw new Error('SecurityError'); };
  Object.defineProperty(c, 'localStorage', { get: () => { refuse(); return { getItem: (k) => { reads++; return store.get(k) ?? null; }, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }; } });
  // The per-tab copy content.js used to arm from: it no longer decides anything.
  Object.defineProperty(c, 'sessionStorage', { get: () => (session === undefined ? {} : { 'gz-settings': session }) });
  c.globalThis = c; c.window = c; c.top = c;
  // defaults.js's built-in host test, as the scripts before content-ultra.js leave it.
  vm.runInContext(read('content/defaults.js').match(/^const GZ_BUILT_IN = .*$/m)[0].replace('const', 'var'), c);
  vm.runInContext(read('content/content-ultra.js'), c);
  return { c, links, store, reads: () => reads, sheets: () => links.map((l) => [l.href.split('/').pop(), l.attrs.get('blocking')]) };
};
const arm = (o) => load(o).sheets();
const ago = (ms) => String(Date.now() - ms);
const SHEETS = [['theme.css', 'render'], ['motion.css', 'render'], ['extras.css', 'render'], ['apps.css', 'render']];

test('Blackboard\'s own hosts arm the early sheets render-blocking, kept settings or not', () => {
  assert.deepEqual(arm({ origin: 'https://school.blackboard.com' }), SHEETS);
});

test('a school\'s own host arms them when Glaze themed it there before, in any tab, and only then', () => {
  assert.deepEqual(arm({ hint: ago(1000) }), SHEETS, 'the origin\'s hint, fresh: the first paint is Glaze\'s, in a tab that never saw the site');
  assert.deepEqual(arm({ hint: ago(13 * DAY) }), SHEETS, 'still believed at 13 days');
  assert.deepEqual(arm(), [], 'never themed here: content.js puts them on once the host is confirmed');
  assert.deepEqual(arm({ hint: ago(15 * DAY) }), [], 'stale: not believed');
  assert.deepEqual(arm({ hint: String(Date.now() + 5 * DAY) }), [], 'from the future: not believed');
  for (const junk of ['', 'true', '{"enabled":true}', 'NaN', '-5', '0']) assert.deepEqual(arm({ hint: junk }), [], `not a time: ${JSON.stringify(junk)}`);
  assert.deepEqual(arm({ hint: ago(1000), storage: false }), [], 'localStorage refused: nothing, and nothing thrown');
  assert.deepEqual(arm({ hint: ago(1000), body: true }), [], 'the body already in: too late to block the first paint');
  assert.deepEqual(arm({ hint: ago(1000), pathname: '/webapps/portal' }), [], 'not an Ultra page');
  assert.deepEqual(arm({ session: JSON.stringify({ enabled: true }) }), [], 'this tab\'s kept copy no longer arms on its own');
});

test('the two-week hint window starts at its timestamp and excludes its expiry', () => {
  const now = Date.UTC(2026, 10, 29);
  const atAge = (age) => arm({ now, hint: String(now - age) });
  assert.deepEqual(atAge(-1), []);
  assert.deepEqual(atAge(0), SHEETS);
  assert.deepEqual(atAge(14 * DAY - 1), SHEETS);
  assert.deepEqual(atAge(14 * DAY), []);
});

test('only an eligible first paint reads the origin hint, and renewal samples it once', () => {
  const hint = ago(1000);
  for (const options of [{ pathname: '/webapps/portal' }, { body: true }, { origin: 'http://bb.school.edu' }]) {
    const page = load({ hint, ...options });
    assert.equal(page.reads(), 0, JSON.stringify(options));
    assert.deepEqual(page.sheets(), []);
  }
  const page = load({ hint });
  assert.equal(page.reads(), 1);
  vm.runInContext(read('content/content-ultra.js'), page.c);
  assert.equal(page.reads(), 1, 'the first injection already armed the sheets');
  page.c.GZ_SITE_ULTRA.hint.write();
  assert.equal(page.reads(), 2, 'one read decides whether renewal is due');
});

test('the hint is written with the first paint, kept fresh once a day, and never on Blackboard\'s own hosts', () => {
  const p = load();
  p.c.GZ_SITE_ULTRA.hint.write();
  assert.ok(Math.abs(Number(p.store.get(KEY)) - Date.now()) < 5000, 'written now');
  const first = p.store.get(KEY);
  const hourOld = ago(3600e3);
  p.store.set(KEY, hourOld); p.c.GZ_SITE_ULTRA.hint.write();
  assert.equal(p.store.get(KEY), hourOld, 'an hour old: left alone');
  for (const old of [ago(2 * DAY), 'junk', String(Date.now() + 9 * DAY)]) {
    p.store.set(KEY, old); p.c.GZ_SITE_ULTRA.hint.write();
    assert.ok(Math.abs(Number(p.store.get(KEY)) - Date.now()) < 5000, `${old} is renewed`);
  }
  assert.ok(first);
  const own = load({ origin: 'https://school.blackboard.com' });
  own.c.GZ_SITE_ULTRA.hint.write();
  assert.equal(own.store.has(KEY), false, 'Blackboard\'s hosts arm without it');
  assert.doesNotThrow(() => load({ storage: false }).c.GZ_SITE_ULTRA.hint.write());
});

test('the hint goes when Glaze is off or the host isn\'t approved', () => {
  const p = load({ hint: ago(1000) });
  assert.deepEqual(p.sheets().length, 4);
  p.c.GZ_SITE_ULTRA.hint.clear();
  assert.equal(p.store.has(KEY), false);
  assert.deepEqual(arm({ hint: undefined }), []);
  assert.doesNotThrow(() => load({ storage: false }).c.GZ_SITE_ULTRA.hint.clear());
});
