// Glaze's own errors and warnings, kept on this device for a diagnostic report (extension/diagnostics/capture.js, store.js):
// what each context captures and names, the scrub, the collapse, how seldom it writes, the prune, Reset everything, and that
// no diag:* key goes into Back up…, Google Drive sync or Restore.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '../../extension');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const BASE = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/';
const DAY = 864e5;

// One context with capture.js (and store.js where `store`), under a stub browser and a clock the test moves.
const load = ({ href = 'https://school.instructure.com/courses/12/assignments/34?token=x#y', base = BASE, head = [], globals = {}, store = false, local = {} } = {}) => {
  const clock = { now: 1_700_000_000_000 };
  const timers = [], writes = [], reads = [], printed = [], win = {}, doc = {}, onMessage = [];
  const area = {
    get: async (k) => { reads.push(k); const ks = k == null ? Object.keys(local) : [k].flat(); return Object.fromEntries(ks.filter((x) => x in local).map((x) => [x, structuredClone(local[x])])); },
    getKeys: async () => { reads.push('keys'); return Object.keys(local); },
    set: async (o) => { writes.push(structuredClone(o)); Object.assign(local, structuredClone(o)); },
    remove: async (k) => { writes.push({ removed: [k].flat() }); for (const x of [k].flat()) delete local[x]; },
  };
  const document = { visibilityState: 'visible', addEventListener: (t, f) => (doc[t] ||= []).push(f), querySelector: (s) => (head.includes(s) ? {} : null) };
  const ctx = vm.createContext({
    console: { error: (...a) => printed.push(['error', ...a]), warn: (...a) => printed.push(['warn', ...a]), log() {} },
    chrome: { runtime: { id: 'fixture', getURL: (p = '') => base + p, onMessage: { addListener: (f) => onMessage.push(f) }, onStartup: { addListener() {} }, onInstalled: { addListener() {} } },
      storage: { local: area, onChanged: { addListener() {} } } },
    ...(href && { location: new URL(href), document }),
    addEventListener: (t, f) => (win[t] ||= []).push(f),
    setTimeout: (f, ms) => timers.push({ f, at: clock.now + ms }), clearTimeout: (i) => { if (timers[i - 1]) timers[i - 1].f = null; },
    Date: { now: () => clock.now }, TextEncoder, URL, crypto, structuredClone, ...globals,
  });
  vm.runInContext(read('diagnostics/capture.js'), ctx, { filename: `${base}diagnostics/capture.js` });
  if (store) vm.runInContext(read('diagnostics/store.js'), ctx, { filename: `${base}diagnostics/store.js` });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  const advance = async (ms) => {
    clock.now += ms;
    for (const t of timers) if (t.f && t.at <= clock.now) { const f = t.f; t.f = null; f(); }
    await settle();
  };
  const fire = async (type, e) => { for (const f of win[type] || []) f(e); await settle(); };
  const hide = async () => { document.visibilityState = 'hidden'; for (const f of doc.visibilitychange || []) f(); await settle(); };
  const send = (m, sender = { id: 'fixture' }) => new Promise((resolve) => {
    let open = false;
    for (const f of onMessage) if (f(m, sender, resolve) === true) open = true;
    if (!open) resolve('no answer');
  });
  const result = { ctx, D: ctx.GZ_DIAG, local, writes, reads, printed, timers, clock, advance, fire, hide, send, settle, run: (code) => vm.runInContext(code, ctx) };
  if (href && !store) ctx.chrome.runtime.sendMessage = message => {
    const worker = load({ href: null, base, local, store: true, globals: { Date: ctx.Date } });
    Object.assign(worker.ctx.chrome.storage.local, { set: value => area.set(value), remove: keys => area.remove(keys) });
    connectPage(result, worker);
    return ctx.chrome.runtime.sendMessage(message);
  };
  return result;
};
const plain = (x) => JSON.parse(JSON.stringify(x)); // across the vm's realm
const pageKeys = (local) => Object.keys(local).filter((k) => k.startsWith('diag:p:'));
const own = (f) => `${BASE}${f}`;

test('console.error and console.warn still print, and are kept with their context', () => {
  const p = load({ globals: { GZ_SITE_CANVAS: {} } });
  p.run("console.error('Glaze: failed', 3); console.warn('slow', { a: 1 })");
  assert.deepEqual(plain(p.printed), [['error', 'Glaze: failed', 3], ['warn', 'slow', { a: 1 }]]);
  assert.deepEqual(plain(p.D.entries().map(({ l, c, m }) => ({ l, c, m }))), [
    { l: 'error', c: 'page:canvas', m: 'Glaze: failed 3' }, { l: 'warn', c: 'page:canvas', m: 'slow {"a":1}' }]);
  assert.equal(p.D.entries()[0].t, p.clock.now);
});

test('an Error passed to the console keeps its stack', () => {
  const p = load();
  p.run("console.error('load', new Error('boom'))");
  const [e] = p.D.entries();
  assert.match(e.m, /^load Error: boom$/);
  assert.match(e.s, /boom/);
});

test('each context is named as the contract says', () => {
  const name = (o) => { const p = load(o); p.D.log('info', 'x'); return p.D.entries()[0].c; };
  assert.equal(name({ href: 'https://x.blackboard.com/ultra/course' }), 'page:ultra');
  assert.equal(name({ href: 'https://school.edu/', globals: { GZ_SITE_ULTRA: {} } }), 'page:ultra');
  assert.equal(name({ href: 'https://school.edu/my/', head: ['meta[name="keywords"][content^="moodle,"]'], globals: { GZ_SITE_CANVAS: {} } }), 'page:moodle');
  assert.equal(name({ href: 'https://canvas.school.edu/', globals: { GZ_SITE_CANVAS: {} } }), 'page:canvas');
  assert.equal(name({ href: 'https://school.edu/' }), 'page:other');
  for (const [file, ctx] of [['options.html', 'settings'], ['popup.html', 'popup'], ['settings/welcome.html', 'welcome'], ['writer.html', 'writer'],
    ['papers.html', 'papers'], ['reader.html', 'reader'], ['sharing/quick.html', 'quick'], ['ai/local/host.html', 'offscreen'], ['preview.html', 'preview'],
    ['background/background.js', 'background'], ['_generated_background_page.html', 'background']]) assert.equal(name({ href: own(`${file}?a=1`) }), ctx, file);
  assert.equal(name({ href: null }), 'background');
});

test('uncaught errors and rejections are kept only from Glaze\'s own files on a school page', async () => {
  const p = load();
  await p.fire('error', { message: 'Uncaught TypeError: a', filename: own('content/content.js'), error: { stack: `TypeError: a\n    at x (${own('content/content.js')}:1:2)` } });
  await p.fire('error', { message: 'Uncaught page', filename: 'https://school.instructure.com/app.js', error: { stack: 'Error: page\n    at https://school.instructure.com/app.js:1:1' } });
  await p.fire('error', { message: 'Script error.', filename: '' });
  await p.fire('unhandledrejection', { reason: { message: 'r', stack: `Error: r\n    at ${own('core/page.js')}:2:3` } });
  await p.fire('unhandledrejection', { reason: { message: 'page r', stack: 'Error: page r\n    at https://cdn.example/x.js:1:1' } });
  await p.fire('unhandledrejection', { reason: 'just a string' });
  assert.deepEqual(plain(p.D.entries().map((e) => e.m)), ['Uncaught TypeError: a', 'Unhandled rejection: r']);
});

test('Safari\'s stacks name the extension in lower case while getURL keeps the case', async () => {
  const p = load({ base: 'safari-web-extension://ABCD-1234/' });
  await p.fire('error', { message: 'x', filename: 'safari-web-extension://abcd-1234/content/content.js' });
  const f = load({ base: 'moz-extension://5e1f/' });
  await f.fire('unhandledrejection', { reason: { message: 'y', stack: 'y@moz-extension://5e1f/content/content.js:1:1' } });
  assert.equal(p.D.entries().length, 1);
  assert.equal(f.D.entries().length, 1);
});

test('in Glaze\'s own pages every uncaught error and rejection is Glaze\'s', async () => {
  const p = load({ href: own('options.html') });
  await p.fire('error', { message: 'x', filename: '' });
  await p.fire('unhandledrejection', { reason: 'plain' });
  assert.deepEqual(plain(p.D.entries().map((e) => e.m)), ['x', 'Unhandled rejection: plain']);
});

test('messages and stacks are scrubbed and cut when captured', () => {
  const p = load();
  p.D.log('warn', 'GET https://school.edu/api/v1/users/self?access_token=abc#frag failed for jane.doe+1@school.edu key AbCdEfGhIjKlMnOpQrStUvWx_-12 short abc123');
  assert.equal(p.D.entries()[0].m, 'GET https://school.edu/api/v1/users/self failed for [email] key [token] short abc123');
  p.D.log('error', 'x'.repeat(5000));
  assert.equal(p.D.entries()[1].m, '[token]');
  p.D.log('error', 'a b '.repeat(3000));
  assert.equal(p.D.entries()[2].m.length, 2000);
  p.run("console.error(Object.assign(new Error('s'), { stack: 'a '.repeat(5000) }))");
  assert.equal(p.D.entries()[3].s.length, 4000);
});

test('repeats collapse into one entry with a count', () => {
  const p = load();
  for (let i = 0; i < 3; i++) p.D.log('warn', 'same');
  p.D.log('error', 'same');
  p.D.log('warn', 'same');
  assert.deepEqual(plain(p.D.entries().map(({ l, m, n }) => [l, m, n ?? null])), [['warn', 'same', 3], ['error', 'same', null], ['warn', 'same', null]]);
});

test('a page keeps its newest 100 entries; other levels are ignored', () => {
  const p = load();
  for (let i = 0; i < 130; i++) p.D.log('info', `e${i}`);
  p.D.log('debug', 'no');
  const all = p.D.entries();
  assert.equal(all.length, 100);
  assert.equal(all[0].m, 'e30');
  assert.equal(all.at(-1).m, 'e129');
});

test('a page with nothing to keep reads and writes nothing, even when it hides', async () => {
  const p = load();
  await p.fire('pagehide', {});
  await p.hide();
  await p.advance(60000);
  assert.deepEqual(p.writes, []);
  assert.deepEqual(p.reads, []);
  assert.equal(p.timers.length, 0, 'no timer while there is nothing to write');
});

test('a page writes its entries in batches: at most once per 30 s, and at once when it hides', async () => {
  const p = load({ href: 'https://school.blackboard.com/ultra/courses/_12345_1/outline/file/_678_1?x=1' });
  p.D.log('error', 'one');
  p.D.log('error', 'two');
  await p.advance(999);
  assert.equal(p.writes.length, 0);
  await p.advance(1);
  assert.equal(p.writes.length, 1);
  const [key] = Object.keys(p.writes[0]);
  assert.match(key, /^diag:p:[a-z2-7]{12}$/);
  const rec = p.local[key];
  assert.deepEqual({ ...rec, entries: rec.entries.map((e) => e.m) }, { v: 1, ctx: 'page:ultra', origin: 'https://school.blackboard.com', route: '/ultra/courses/:id/outline/file/:id', started: rec.started, entries: ['one', 'two'] });
  p.D.log('error', 'three');
  await p.advance(20000);
  assert.equal(p.writes.length, 1, 'not within 30 s of the last');
  await p.advance(10000);
  assert.equal(p.writes.length, 2);
  p.D.log('warn', 'four');
  await p.fire('pagehide', {});
  assert.equal(p.writes.length, 3);
  assert.deepEqual(p.local[key].entries.map((e) => e.m), ['one', 'two', 'three', 'four']);
  await p.advance(60000);
  assert.equal(p.writes.length, 3, 'nothing new, nothing written');
  p.D.log('warn', 'five');
  await p.hide();
  assert.equal(p.writes.length, 4);
  assert.deepEqual(p.reads, [], 'a content script never reads storage');
});

test('a page writes at most 20 times per load', async () => {
  const p = load();
  for (let i = 0; i < 30; i++) { p.D.log('error', `e${i}`); await p.advance(31000); }
  assert.equal(p.writes.length, 20);
});

test('glaze:diag-flush writes what is pending now and answers ok', async () => {
  const p = load();
  assert.equal(await p.send({ type: 'other' }), 'no answer');
  assert.deepEqual(plain(await p.send({ type: 'glaze:diag-flush' })), { ok: true });
  assert.equal(p.writes.length, 0, 'nothing pending, nothing written');
  p.D.log('error', 'now');
  assert.deepEqual(plain(await p.send({ type: 'glaze:diag-flush' })), { ok: true });
  assert.equal(p.writes.length, 1);
  assert.equal(p.local[pageKeys(p.local)[0]].entries[0].m, 'now');
});

test('GZ_DIAG.flush writes at once', async () => {
  const p = load();
  p.D.log('warn', 'x');
  await p.D.flush();
  assert.equal(p.writes.length, 1);
});

test('the background writes diag:bg through the store, merging with what is kept, newest 200', async () => {
  const old = { t: 1_700_000_000_000 - 1000, l: 'warn', c: 'background', m: 'again', n: 2 };
  const p = load({ href: own('background/background.js'), store: true, local: { 'diag:bg': { v: 1, entries: [old] } } });
  p.D.log('warn', 'again');
  p.D.log('error', 'new');
  await p.advance(1000);
  assert.deepEqual(p.local['diag:bg'].entries.map(({ m, n }) => [m, n]), [['again', 3], ['new', undefined]]);
  for (let i = 0; i < 250; i++) p.D.log('warn', `b${i}`); // info alone is never written (contract §4)
  await p.advance(30000);
  const kept = p.local['diag:bg'].entries;
  assert.equal(kept.length, 200);
  assert.equal(kept.at(-1).m, 'b249');
  assert.deepEqual(pageKeys(p.local), []);
});

test('the store prunes: 7 days, the newest 60 pages, 512 KB in all; diag:sent and other keys stay', async () => {
  const p = load({ href: null, store: true });
  const now = p.clock.now;
  const e = (t, m = 'x') => ({ t, l: 'error', c: 'page:canvas', m });
  const local = p.local;
  local['diag:bg'] = { v: 1, entries: [e(now - 8 * DAY, 'old'), e(now - DAY, 'kept')] };
  local['diag:p:oldoldoldold'] = { v: 1, ctx: 'page:canvas', started: now - 9 * DAY, entries: [e(now - 9 * DAY)] };
  local['diag:p:mixedmixedmi'] = { v: 1, ctx: 'page:canvas', started: now - 9 * DAY, entries: [e(now - 8 * DAY), e(now - 2 * DAY, 'new')] };
  for (let i = 0; i < 70; i++) local[`diag:p:page${String(i).padStart(8, '0')}`] = { v: 1, ctx: 'page:canvas', started: now - DAY + i, entries: [e(now - DAY + i)] };
  local['diag:sent'] = [{ ref: 'gr_a', token: 't', sent: now - 30 * DAY }];
  local.enabled = true;
  await p.run('GZ_DIAG_STORE').commit(p.ctx.chrome.storage.local, [], now);
  assert.deepEqual(local['diag:bg'].entries.map((x) => x.m), ['kept']);
  assert.equal(local['diag:p:oldoldoldold'], undefined);
  const pages = pageKeys(local);
  assert.equal(pages.length, 60);
  assert.ok(!pages.includes('diag:p:mixedmixedmi'), 'older than the newest 60');
  assert.ok(pages.includes('diag:p:page00000069') && !pages.includes('diag:p:page00000009'));
  assert.deepEqual(local['diag:sent'], [{ ref: 'gr_a', token: 't', sent: now - 30 * DAY }]);
  assert.equal(local.enabled, true);

  const writes = p.writes.length;
  await p.run('GZ_DIAG_STORE').commit(p.ctx.chrome.storage.local, [], now);
  assert.equal(p.writes.length, writes, 'nothing to prune, nothing written');

  const big = 'y'.repeat(1900);
  for (const k of pageKeys(local)) local[k].entries = Array.from({ length: 10 }, (_, i) => e(now - 1000 + i, `${big}${i}`));
  await p.run('GZ_DIAG_STORE').commit(p.ctx.chrome.storage.local, [], now);
  const total = Object.entries(local).filter(([k]) => k.startsWith('diag:')).reduce((n, [k, v]) => n + Buffer.byteLength(JSON.stringify({ [k]: v })), 0);
  assert.ok(total <= 512 * 1024, `${total} bytes`);
  assert.ok(pageKeys(local).length < 60 && pageKeys(local).length > 0);
  assert.ok(local['diag:sent']);
});

test('the store keeps a page record whose entries are within 7 days, trimming only the old ones', async () => {
  const p = load({ href: null, store: true });
  const now = p.clock.now;
  p.local['diag:p:aaaaaaaaaaaa'] = { v: 1, ctx: 'popup', started: now - 9 * DAY, entries: [{ t: now - 8 * DAY, l: 'warn', c: 'popup', m: 'a' }, { t: now - DAY, l: 'warn', c: 'popup', m: 'b' }] };
  await p.run('GZ_DIAG_STORE').commit(p.ctx.chrome.storage.local, [], now);
  assert.deepEqual(p.local['diag:p:aaaaaaaaaaaa'].entries.map((e) => e.m), ['b']);
});

test('Reset removes diag:bg and diag:p:* only', async () => {
  const p = load({ href: null, store: true, local: { 'diag:bg': { v: 1, entries: [] }, 'diag:p:abcabcabcabc': {}, 'diag:sent': [], 'diag:other': 1, theme: 'x' } });
  await p.run('GZ_DIAG_STORE').reset(p.ctx.chrome.storage.local);
  assert.deepEqual(Object.keys(p.local).sort(), ['diag:other', 'diag:sent', 'theme']);
});

test('Reset everything (the worker\'s site reset) clears the log', () => {
  const src = read('background/background.js');
  const body = src.slice(src.indexOf('const forgetAll = async () => {'), src.indexOf('chrome.runtime.onMessage.addListener((m, s, reply) => {\n  if (m?.type !== \'glaze:sites\')'));
  assert.match(body, /GZ_DIAG_STORE\.reset\(chrome\.storage\.local\)/);
});

test('no diag:* key goes into Google Drive sync', () => {
  const D = require('../../extension/background/drive-store.js');
  for (const k of ['diag:bg', 'diag:p:abcabcabcabc', 'diag:sent']) {
    assert.equal(D.catOf('local', k), null, k);
    assert.equal(D.catOf('sync', k), null, k);
  }
  assert.equal(D.catOf('sync', 'enabled'), 'settings');
});

test('no diag:* key goes into Back up… or comes back from a Restore', async () => {
  const B = require('../../extension/background/backup.js');
  const entries = B.pack({ settings: { enabled: true, look: 'mocha', 'diag:sent': [1] }, tasks: { tasks: {}, pets: {} }, local: { 'diag:bg': { v: 1, entries: [] }, 'diag:p:abcabcabcabc': { v: 1 }, 'diag:sent': [] } });
  for (const e of entries) assert.ok(!new TextDecoder().decode(e.data).includes('diag:'), e.name);
  const file = { name: 'glaze-settings.json', size: 100, type: 'application/json', text: async () => JSON.stringify({ enabled: true, look: 'mocha', 'diag:bg': { v: 1, entries: [] } }) };
  const plan = await B.read(file);
  assert.equal(plan.kind, 'settings');
  assert.ok(!Object.keys(plan.cats.settings).some((k) => k.startsWith('diag:')));
});

// ---- where it loads ------------------------------------------------------------------------------------------------

const CAPTURE = 'diagnostics/capture.js';
test('every LMS content script, and so every registered school site, loads capture first', () => {
  const m = JSON.parse(read('manifest.json'));
  const lms = m.content_scripts.filter((c) => c.js.includes('content/content.js'));
  assert.equal(lms.length, 3);
  for (const c of lms) assert.equal(c.js[0], CAPTURE, c.matches[0]);
  for (const c of m.content_scripts.filter((x) => !x.js.includes('content/content.js'))) assert.ok(!c.js.includes(CAPTURE), 'only the LMS entries');
});

test('the worker and the event page load capture first, and the store with it', () => {
  const src = read('background/background.js');
  assert.ok(src.startsWith(`importScripts('../${CAPTURE}');\nimportScripts('../diagnostics/store.js');\n`));
  const E = require('../../tools/build/event-page.js');
  const list = E.scripts(src);
  assert.equal(list[0], CAPTURE);
  assert.ok(list.includes('diagnostics/store.js'));
});

test('each Glaze page loads capture as its first script; the mod sandbox never does', () => {
  for (const page of ['options.html', 'popup.html', 'settings/welcome.html', 'writer.html', 'papers.html', 'reader.html', 'sharing/quick.html', 'preview.html', 'ai/local/host.html']) {
    const first = read(page).match(/<script\b[^>]*\bsrc="([^"]+)"/)?.[1];
    assert.equal(path.posix.join(path.posix.dirname(page), first), CAPTURE, page);
  }
  assert.ok(!read('mods/host.html').includes('capture.js'));
  assert.ok(!read('pearson-math.html').includes('capture.js'));
});

test('without getKeys or an index, a start prunes diag:bg and never reads all of storage', async () => {
  const old = { entries: [{ t: 1, l: 'warn', c: 'background', m: 'old' }] };
  const p = load({ href: null, store: true, local: { 'diag:bg': old, unrelated: true } });
  delete p.ctx.chrome.storage.local.getKeys;
  const S = p.run('GZ_DIAG_STORE'), on = [];
  S.watch({ ...p.ctx.chrome, runtime: { ...p.ctx.chrome.runtime, onStartup: { addListener: (f) => on.push(f) } } });
  await p.settle();
  assert.deepEqual(p.local, { 'diag:bg': old, unrelated: true }, 'no prune at a wake that cannot list keys cheaply');
  for (const f of on) f();
  await p.settle();
  assert.deepEqual(p.local, { unrelated: true });
  assert.ok(!p.reads.includes(null) && !p.reads.includes(undefined), JSON.stringify(p.reads));
});

test('console still prints its original arguments if diagnostic formatting fails or logs recursively', () => {
  const p = load();
  p.run(`const arg = { get message() { throw Error('unavailable'); } };
    console.warn(arg);
    const nested = { toJSON() { console.warn('nested', this); return 'outer'; } };
    console.error(nested);`);
  assert.equal(p.printed.length, 3);
  assert.equal(p.printed[0][1], p.run('arg'));
  assert.equal(p.printed.find(([level]) => level === 'error')[1], p.run('nested'));
  assert.deepEqual(plain(p.D.entries().map(e => e.m)), ['"outer"']);
});

test('school-page errors mentioning a Glaze resource are not attributed to the extension', async () => {
  const p = load();
  const message = 'Failed to load ' + own('assets/logo.svg');
  await p.fire('error', { message, filename: 'https://school.edu/app.js',
    error: { stack: 'Error: ' + message + '\n    at render (https://school.edu/app.js:2:1)' } });
  await p.fire('unhandledrejection', { reason: { message,
    stack: 'render@https://school.edu/app.js:2:1\ncallback@' + own('content/content.js:3:7') } });
  await p.fire('error', { isTrusted: false, filename: own('content/content.js'), message });
  await p.fire('error', { filename: '', message: 'extension callback', error: { stack: 'Error: callback\n    at paint (' + own('core/page.js:4:1') + ')' } });
  assert.deepEqual(plain(p.D.entries().map(e => e.m)), ['extension callback']);
});

test('URL scrubbing covers relative references, legal path punctuation and URL credentials', () => {
  const p = load();
  for (const url of ['https://u:pw@school.edu/docs/(draft)?key=private#fragment',
    '/api/files/1?key=private#fragment', '//school.edu/home#fragment', 'view.php?key=private',
    'https://school.edu/file?name=(draft)&key=private']) {
    p.run('console.error(new Error(' + JSON.stringify('GET ' + url + ' failed') + '))');
    const e = p.D.entries().at(-1);
    for (const field of [e.m, e.s]) {
      assert.doesNotMatch(field, /private|fragment|u:pw@/);
      assert.match(field, / failed/);
    }
  }
});

test('a live flush waits for a batch already in storage and orders later writes behind it', async () => {
  const p = load();
  const area = p.ctx.chrome.storage.local, set = area.set, calls = [];
  let finish;
  area.set = async value => {
    const snapshot = structuredClone(value);
    calls.push(snapshot);
    if (calls.length === 1) await new Promise(resolve => { finish = resolve; });
    return set(snapshot);
  };
  p.D.log('info', 'one');
  const first = p.D.flush();
  let answered = false;
  const live = p.send({ type: 'glaze:diag-flush' }).then(() => { answered = true; });
  await p.settle();
  assert.equal(answered, false);
  p.D.log('info', 'two');
  const second = p.D.flush();
  await p.settle();
  assert.equal(calls.length, 1);
  finish();
  await Promise.all([first, live, second]);
  assert.deepEqual(p.local[pageKeys(p.local)[0]].entries.map(e => e.m), ['one', 'two']);
});

test('a failed page write reports failure and a later flush retries the pending entry', async () => {
  const p = load();
  const area = p.ctx.chrome.storage.local, set = area.set;
  p.D.log('error', 'still pending');
  area.set = async () => { throw Error('storage unavailable'); };
  assert.deepEqual(plain(await p.send({ type: 'glaze:diag-flush' })), { ok: false });
  area.set = set;
  assert.deepEqual(plain(await p.send({ type: 'glaze:diag-flush' })), { ok: true });
  assert.deepEqual(p.local[pageKeys(p.local)[0]].entries.map(e => e.m), ['still pending']);
});

test('a capped page does not acknowledge new entries as persisted', async () => {
  const p = load();
  for (let i = 0; i < 20; i++) { p.D.log('info', i); await p.D.flush(); }
  p.D.log('warn', 'over budget');
  assert.deepEqual(plain(await p.send({ type: 'glaze:diag-flush' })), { ok: false });
  assert.equal(p.writes.length, 20);
});

test('retrying a failed prune cannot count the same background batch twice', async () => {
  const p = load({ href: null, store: true, local: { 'diag:p:expired': { entries: [] } } });
  const area = p.ctx.chrome.storage.local, remove = area.remove;
  area.remove = async () => { throw Error('temporarily unavailable'); };
  p.D.log('warn', 'once');
  assert.equal(await p.D.flush(), false);
  area.remove = remove;
  assert.equal(await p.D.flush(), true);
  assert.deepEqual(p.local['diag:bg'].entries.map(e => e.n || 1), [1]);
});

const connectPage = (page, worker) => {
  const C = worker.ctx.chrome;
  if (!worker.watching) { worker.run('GZ_DIAG_STORE').watch(C); worker.watching = true; }
  page.ctx.chrome.runtime.sendMessage = (message) => worker.send(structuredClone(message), {
    id: C.runtime.id, url: page.ctx.location.href, ...(page.ctx.location.protocol === 'https:' && { tab: { id: 1 } })
  });
};

test('the runtime-only offscreen document persists through the background', async () => {
  const worker = load({ href: null, store: true });
  const page = load({ href: own('ai/local/host.html') });
  connectPage(page, worker);
  delete page.ctx.chrome.storage;
  page.D.log('error', 'engine stopped');
  assert.deepEqual(plain(await page.send({ type: 'glaze:diag-flush' })), { ok: true });
  const keys = pageKeys(worker.local);
  assert.equal(keys.length, 1);
  assert.equal(worker.local[keys[0]].ctx, 'offscreen');
  assert.deepEqual(worker.local[keys[0]].entries.map(e => e.m), ['engine stopped']);
});

test('pruning an active page cannot overwrite its concurrent flush', async () => {
  const local = {}, worker = load({ href: null, store: true, local }), page = load({ local });
  connectPage(page, worker);
  page.D.log('warn', 'expired');
  await page.D.flush();
  page.clock.now += 8 * DAY;
  worker.clock.now = page.clock.now;
  page.D.log('warn', 'recent');
  await page.D.flush();
  const area = worker.ctx.chrome.storage.local, get = area.get;
  let resume;
  area.get = async k => {
    const result = await get(k);
    if (!resume) await new Promise(resolve => { resume = resolve; });
    return result;
  };
  const pruning = worker.run('GZ_DIAG_STORE').commit(area);
  await worker.settle();
  page.D.log('warn', 'concurrent');
  const writing = page.D.flush();
  await page.settle();
  resume();
  await Promise.all([pruning, writing]);
  assert.deepEqual(local[pageKeys(local)[0]].entries.map(e => e.m), ['recent', 'concurrent']);
});

test('growth of existing page records respects the total diagnostic byte limit', async () => {
  const local = {}, worker = load({ href: null, store: true, local });
  for (let i = 0; i < 3; i++) {
    const page = load({ local });
    connectPage(page, worker);
    page.D.log('info', 'start');
    await page.D.flush();
    for (let j = 0; j < 95; j++) page.D.log('info', 'é '.repeat(900) + j);
    await page.D.flush();
  }
  assert.ok(Buffer.byteLength(JSON.stringify(local)) <= 512 * 1024);
  assert.ok(pageKeys(local).length);
});

test('school routes retain navigation structure without Canvas titles or Moodle filenames', async () => {
  for (const [path, expected] of [
    ['/courses/8/pages/my-rough-draft/edit', '/courses/:id/pages/:id/edit'],
    ['/courses/8/pages/grades', '/courses/:id/pages/:id'],
    ['/pluginfile.php/42/mod_resource/content/1/Essay.pdf', '/pluginfile.php/:id/mod_resource/content/:id/:id'],
    ['/users/sam%40campus.edu/files', '/users/:id/files'],
    ['/course/view.php?id=22', '/course/view.php'],
  ]) {
    const p = load({ href: 'https://school.edu' + path });
    p.D.log('warn', 'x');
    await p.D.flush();
    assert.equal(p.local[pageKeys(p.local)[0]].route, expected);
  }
});

test('reset fences buffered entries from open pages and a restarted worker', async () => {
  const local = { 'diag:sent': [{ ref: 'keep' }] }, saved = {};
  const session = { get: async k => ({ [k]: saved[k] }), set: async patch => Object.assign(saved, patch) };
  const worker = load({ href: null, store: true, local }), page = load({ local });
  worker.ctx.chrome.storage.session = session;
  connectPage(page, worker);
  page.D.log('warn', 'already stored'); await page.D.flush();
  page.D.log('warn', 'not flushed');
  worker.D.log('warn', 'pending background');
  await worker.run('GZ_DIAG_STORE').reset(worker.ctx.chrome.storage.local);
  await worker.D.flush();
  assert.deepEqual(Object.keys(local), ['diag:sent']);
  const restarted = load({ href: null, store: true, local });
  restarted.ctx.chrome.storage.session = session;
  connectPage(page, restarted);
  await page.advance(1000);
  page.D.log('error', 'after reset'); await page.D.flush();
  assert.deepEqual(local[pageKeys(local)[0]].entries.map(e => e.m), ['after reset']);
  assert.deepEqual(local['diag:sent'], [{ ref: 'keep' }]);
});

test('an oversized page keeps its newest entries within the UTF-8 budget', async () => {
  const p = load();
  for (let i = 0; i < 100; i++) p.D.log('warn', '界'.repeat(1970) + i);
  assert.equal(await p.D.flush(), true);
  const rec = p.local[pageKeys(p.local)[0]];
  assert.ok(rec?.entries.length > 0 && rec.entries.length < 100);
  assert.match(rec.entries.at(-1).m, /99$/);
  assert.ok(Buffer.byteLength(JSON.stringify(p.local)) <= 512 * 1024);
});

test('starting a worker prunes old page records even before a browser startup event', async () => {
  const worker = load({ href: null, store: true, local: {
    'diag:p:old': { entries: [{ t: 1, m: 'gone' }] },
    'diag:sent': ['keep'],
  } });
  worker.run('GZ_DIAG_STORE').watch(worker.ctx.chrome);
  await worker.settle();
  assert.deepEqual(worker.local, { 'diag:sent': ['keep'] });
});

test('legacy storage can prune its random page keys on later starts without re-reading unrelated values', async () => {
  const idb = require('../helpers/fake-idb.cjs').fakeIDB();
  const local = { unrelated: 'untouched' };
  const boot = () => {
    const w = load({ href: null, store: true, local, globals: idb });
    delete w.ctx.chrome.storage.local.getKeys;
    return w;
  };
  const first = boot(), p = load({ local });
  connectPage(p, first);
  p.D.log('warn', 'old'); await p.D.flush();
  assert.equal(pageKeys(local).length, 1);
  const next = boot();
  next.clock.now += 8 * DAY;
  next.run('GZ_DIAG_STORE').watch(next.ctx.chrome);
  await next.settle();
  assert.deepEqual(local, { unrelated: 'untouched' });
  assert.ok(!next.reads.includes(null));
});

test('long tokens retain a redaction marker and email local parts are redacted in full', () => {
  const p = load();
  p.D.log('warn', 'a'.repeat(32000));
  p.D.log('warn', "mail sam%work@college.edu or o'neil@school.edu");
  assert.deepEqual(plain(p.D.entries().map(e => e.m)), ['[token]', 'mail [email] or [email]']);
});

test('inaccessible error properties do not throw from global diagnostic listeners', async () => {
  const p = load();
  const unavailable = { get stack() { throw Error('stack unavailable'); } };
  await p.fire('error', { filename: 'https://school.edu/app.js', error: unavailable });
  await p.fire('unhandledrejection', { reason: unavailable });
  assert.deepEqual(plain(p.D.entries()), []);
});

test('document-start errors on built-in school hosts have an LMS before its scripts or head load', () => {
  for (const [host, context] of [['school.instructure.com', 'page:canvas'], ['school.moodlecloud.com', 'page:moodle'],
    ['notinstructure.com', 'page:other']]) {
    const p = load({ href: 'https://' + host + '/' });
    p.D.log('error', 'initialization');
    assert.equal(p.D.entries()[0].c, context);
  }
});

test('Safari extension pages persist when the sender URL normalizes the extension host case', async () => {
  const base = 'safari-web-extension://ABCD-1234/';
  const worker = load({ href: null, store: true, base });
  const page = load({ href: base.toLowerCase() + 'options.html', base });
  connectPage(page, worker);
  page.D.log('warn', 'settings loaded');
  assert.equal(await page.D.flush(), true);
  assert.equal(worker.local[pageKeys(worker.local)[0]].ctx, 'settings');
});

// contract §4: a feature's state, read only for a report; info entries kept in memory until something else is written.
test('GZ_DIAG.state registers snapshots read only by states(), each guarded, JSON-safe and at most 32 KB', () => {
  const p = load();
  let calls = 0;
  p.D.state('tabs', () => { calls++; return { frames: [{ cid: '_1_1', dirty: true, why: 'input:textarea' }], at: new Date(0), fn() {} }; });
  p.D.state('broken', () => { throw new TypeError('Loading Private Draft at https://school.test/review/private failed'); });
  p.D.state('huge', () => ({ s: 'x'.repeat(40000) }));
  p.D.state('', () => 1);
  p.D.state('nofn', 'x');
  assert.equal(calls, 0, 'nothing runs until a report asks');
  const s = plain(p.D.states());
  assert.equal(calls, 1);
  assert.deepEqual(Object.keys(s).sort(), ['broken', 'huge', 'tabs']);
  assert.deepEqual(s.tabs, { frames: [{ cid: '_1_1', dirty: true, why: 'input:textarea' }], at: '1970-01-01T00:00:00.000Z' });
  assert.deepEqual(s.broken, { error: 'unavailable' });
  assert.equal(s.huge.error, 'too large');
  assert.ok(s.huge.bytes > 32768);
  p.D.state('tabs', () => 2);
  assert.equal(plain(p.D.states()).tabs, 2, 'registering again replaces');
});

test('snapshot size must stay strictly below 32 KiB of UTF-8 JSON', () => {
  const p = load();
  const limit = 32 * 1024;
  const atLimit = 'é'.repeat((limit - 2) / 2); // JSON quotes take two bytes.
  p.D.state('small', () => atLimit.slice(1) + 'x');
  p.D.state('full', () => atLimit);
  const state = plain(p.D.states());
  assert.equal(Buffer.byteLength(JSON.stringify(state.small)), limit - 1);
  assert.deepEqual(state.full, { error: 'too large', bytes: limit });
});

test('info entries stay in memory: no write of their own, written with a later warning or on flush', async () => {
  const p = load();
  p.D.log('info', 'frame dirty');
  await p.advance(60000);
  await p.hide();
  await p.fire('pagehide', {});
  assert.deepEqual(p.writes, [], 'info alone writes nothing');
  assert.equal(p.timers.length, 0, 'and starts no timer');
  assert.deepEqual(plain(p.D.entries().map((e) => e.m)), ['frame dirty']);
  p.D.log('warn', 'notice: refused');
  await p.advance(1000);
  assert.equal(p.writes.length, 1);
  assert.deepEqual(p.local[pageKeys(p.local)[0]].entries.map((e) => [e.l, e.m]), [['info', 'frame dirty'], ['warn', 'notice: refused']]);
  const q = load();
  q.D.log('info', 'only info');
  assert.deepEqual(plain(await q.send({ type: 'glaze:diag-flush' })), { ok: true });
  assert.equal(q.writes.length, 1, 'a flush writes info too');
  assert.equal(q.local[pageKeys(q.local)[0]].entries[0].m, 'only info');
});
