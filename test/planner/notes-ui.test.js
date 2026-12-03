// The notes app around planner/notes.js: who the service worker takes notes changes from, the rules the page keeps when it
// asks Canvas for links, and the whole view (planner/page/notes.js) on a small stand-in page with the real planner/notes.js as
// its worker: faked events, export snapshots and settling, uploads, duplicate, and the course-home registration.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');

test("the worker takes a page's notes changes for its own site's index only", async () => {
  const listeners = [], changed = [];
  const store = { local: {}, sync: {} };
  const area = (s) => ({ get: async (k) => Object.fromEntries([].concat(k ?? Object.keys(s)).filter((x) => x in s).map((x) => [x, structuredClone(s[x])])), set: async (v) => { Object.assign(s, structuredClone(v)); }, remove: async () => {} });
  const context = vm.createContext({
    URL, console, TextEncoder, TextDecoder, structuredClone, Promise, Date, setTimeout, clearTimeout, crypto: globalThis.crypto, atob, btoa,
    importScripts: (...files) => { for (const f of files) vm.runInContext(read(`background/${f}`), context); },
    navigator: {}, // no IndexedDB here: a change that gets past the sender check fails on the database, closed
    chrome: {
      runtime: { id: 'glaze', getURL: (f = '') => `chrome-extension://x/${f}`, getManifest: () => require('../../extension/manifest.json'), onMessage: { addListener: (f) => listeners.push(f) },
        onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onConnect: { addListener() {} } },
      storage: { local: area(store.local), sync: area(store.sync), onChanged: { addListener: (f) => changed.push(f) } },
    },
  });
  vm.runInContext(read('background/background.js'), context);
  const send = (msg, sender) => new Promise((res) => { for (const f of listeners) if (f(msg, sender, (r) => res(JSON.parse(JSON.stringify(r)))) === true) return; res('ignored'); });
  const page = (url) => ({ id: 'glaze', tab: {}, url });
  const m = { type: 'glaze:notesapp', key: 'notesIdx:https://school.instructure.com/5', op: 'search', q: 'x' };
  for (const [sender, why] of [
    [page('https://other.instructure.com/courses/1'), "another site's page"],
    [{ id: 'other', tab: {}, url: 'https://school.instructure.com/' }, 'another extension'],
    [{ id: 'glaze', url: 'https://school.instructure.com/' }, 'not in a tab'],
    [page('https://evil.example/'), 'a site Glaze does not run on'],
  ]) assert.deepEqual(await send(m, sender), { ok: false, error: 'sender' }, why);
  assert.deepEqual(await send({ ...m, key: 'notesIdx:https://school.instructure.com/5/../6' }, page('https://school.instructure.com/')), { ok: false, error: 'sender' }, 'a key outside the pattern');
  assert.deepEqual(await send(m, page('https://school.instructure.com/courses/1')), { ok: false, error: 'db' }, 'its own site: past the check, and the database it lacks fails it');
  // Blackboard Ultra: a page under /ultra on https, on an Ultra site the student approved (background/background.js approved; the
  // yes puts its origin on storage.local `ultra`), for its own origin's accounts (Ultra's ids are _N_N).
  const u = { ...m, key: 'notesIdx:https://school.blackboard.test/_5_1' };
  // Codex B5 review: an /ultra address alone isn't Ultra. WP-C2: nor is a page that says it is ('glaze:ultra' is gone).
  assert.deepEqual(await send(u, page('https://school.blackboard.test/ultra/courses/_7_1/outline')), { ok: false, error: 'sender' }, 'not approved');
  assert.equal(await send({ type: 'glaze:ultra' }, page('https://school.blackboard.test/ultra/course')), 'ignored');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(store.local, {}, 'a page reports nothing that approves its site');
  store.local.ultra = ['https://school.blackboard.test'];
  for (const f of changed) f({ ultra: { newValue: store.local.ultra } }, 'local');
  assert.deepEqual(await send(u, page('https://unrelated.example/ultra/course')), { ok: false, error: 'sender' }, 'a site never approved');
  assert.deepEqual(await send({ ...u, key: 'notesIdx:https://unrelated.example/_5_1' }, page('https://unrelated.example/ultra/course')), { ok: false, error: 'sender' }, 'not even for its own keys');
  for (const [url, why] of [
    ['https://other.blackboard.test/ultra/course', "another Ultra site's page"],
    ['https://school.blackboard.test/webapps/portal/frameset.jsp', 'not an Ultra page'],
    ['http://school.blackboard.test/ultra/course', 'not https'],
    ['https://school.blackboard.test/ultrax/course', 'only /ultra itself'],
  ]) assert.deepEqual(await send(u, page(url)), { ok: false, error: 'sender' }, why);
  assert.deepEqual(await send({ ...u, key: 'notesIdx:https://school.blackboard.test/_5_1x' }, page('https://school.blackboard.test/ultra/course')), { ok: false, error: 'sender' }, 'a key outside the pattern');
  assert.deepEqual(await send(u, page('https://school.blackboard.test/ultra/courses/_7_1/outline')), { ok: false, error: 'db' }, 'an Ultra page, its own site');
  // The Dashboard notes' writes (core/widgets.js saveNote), the same rule.
  const d = { type: 'glaze:notes', key: 'notes:https://school.blackboard.test/_5_1', text: 'hi', at: 1 };
  assert.deepEqual(await send(d, page('https://other.blackboard.test/ultra/course')), { ok: false, error: 'sender' }, "another Ultra site's notes");
  assert.equal((await send(d, page('https://school.blackboard.test/ultra/course'))).ok, true, 'its own');
  assert.deepEqual(JSON.parse(JSON.stringify(store.local))['notes:https://school.blackboard.test/_5_1'], { text: 'hi', at: 1 }, 'that note written');
  assert.deepEqual(Object.keys(store.local).sort(), ['notes:https://school.blackboard.test/_5_1', 'ultra'], 'and nothing else');
  delete store.local['notes:https://school.blackboard.test/_5_1'];
  delete store.local.ultra;
  assert.deepEqual(store.local, {}, 'nothing written');
});

test('the Canvas link picker: read-only GETs on this site, redirects refused, stopped when the picker or the view closes', () => {
  const src = read('planner/page/notes.js');
  const fetches = [...src.matchAll(/\bfetch\(([^;]+)\);/g)].map((x) => x[1]);
  assert.equal(fetches.length, 1, 'one place asks Canvas for anything');
  assert.match(fetches[0], /^url, \{ credentials: 'same-origin', redirect: 'error', signal,/);
  assert.doesNotMatch(fetches[0], /method|body/);
  assert.match(src, /let url = `\$\{location\.origin\}\/api\/v1\$\{path\}`/, 'starts on this site');
  assert.match(src, /new URL\(next, location\.origin\)\.origin === location\.origin \?/, 'the next page only on this site');
  assert.match(src, /box\.addEventListener\('close', \(\) => \{[\s\S]{0,200}pick\?\.abort\(\);/, 'closing the view stops it');
  assert.match(src, /const done = \(\) => \{ ctl\.abort\(\);/, 'closing the picker stops it');
  // Nothing else leaves the page: no other request, no beacon, no remote picture.
  for (const word of ['XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource']) assert.ok(!src.includes(word), word);
});

// ---- the whole view on a stand-in page -----------------------------------------------------------------------------
const N = require('../../extension/planner/notes.js');
const SOURCE = read('planner/page/notes.js');
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const later = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return Object.assign(p, { resolve }); };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const { El } = require('../stand-in-dom.js');

// A Canvas course home with Glaze and Notes on; the worker is planner/notes.js run over memory, its answers and storage's
// change events arriving later, as in a browser. env.activation: navigator.userActivation.isActive; env.hold(m): a
// promise the worker waits for before it runs m; env.zipHold: a promise loading core/zip.js waits for. on: the page's own
// copy of the Notes switch; stored: the switch in storage.sync (the two differ just after it is turned on elsewhere);
// live: whether Glaze has finished starting on the page (GZ_CTX.on()); enabled: the page's own copy of the master switch.
// env.syncHold: a promise a storage.sync read answers after (with what was stored when it was asked);
// env.changeSync(patch): those items changed in storage.sync, reported as storage reports them (only what changed).
// env.syncFail: a storage.sync read throws (the extension reloaded, or storage failed).
const D = require('../../extension/content/defaults.js');
// ultra: an Ultra course outline instead (its right column, the student's _N_N id, Ultra's course list and the
// course's content items as content-ultra.js hands them over).
const ULTRA = 'https://school.blackboard.test';
const U = require('../../extension/courses/ultra.js');
const { ultraFor } = require('../helpers/ultra-page.cjs');
const page = ({ on = true, stored = on, live = true, enabled = true, ultra = false, items = [] } = {}) => {
  const doc = { activeElement: null, root: null };
  const make = (t) => {
    const e = new El(t, doc);
    if (t === 'iframe') e.contentWindow = { postMessage: (data, origin) => { (e.posted ||= []).push({ data, origin }); } };
    return e;
  };
  doc.root = make('html');
  doc.body = make('body');
  doc.root.append(doc.body);
  const side = make(ultra ? 'aside' : 'div');
  if (ultra) { side.className = 'outline-actions'; const d = make('div'); d.className = 'js-details-and-actions'; side.append(d); } else side.id = 'course_show_secondary';
  doc.body.append(side);
  doc.activeElement = doc.body;
  // Events: capture from the top down to the target, then bubbling back up, as the DOM does.
  doc.fire = (target, type, { trusted = true, ...extra } = {}) => {
    const route = [];
    for (let p = target; p; p = p.parentNode) route.push(p);
    let stopped = false, now = false;
    const ev = { type, target, isTrusted: trusted, defaultPrevented: false, ...extra, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = now = true; } };
    const call = (el, capture) => { for (const l of el.listeners.filter((x) => x.type === type && x.capture === capture)) { if (now) return; l.f(ev); } };
    for (const el of [...route].reverse()) { call(el, true); if (stopped) return ev; }
    for (const el of route) { call(el, false); if (stopped) return ev; }
    return ev;
  };
  Object.assign(doc, {
    createElement: make, getElementById: (x) => doc.root.all().find((e) => e.id === x) || null, querySelector: (s) => doc.root.querySelector(s),
    addEventListener() {}, removeEventListener() {}, execCommand: () => true,
  });
  const store = {}, db = { bodies: new Map(), files: new Map(), blobs: new Map() };
  const changed = [];
  const local = {
    get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}),
    set: async (o) => { Object.assign(store, structuredClone(o)); setTimeout(() => { for (const f of changed) f(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { newValue: structuredClone(v) }])), 'local'); }, 5); return true; },
  };
  const idb = { get: async (s, k) => db[s].get(k), put: async (s, k, v) => { db[s].set(k, v); }, del: async (s, ks) => { for (const k of ks) db[s].delete(k); },
    scan: async (s, p) => [...db[s]].filter(([k]) => k.startsWith(p)), keys: async (s, p) => [...db[s].keys()].filter((k) => k.startsWith(p)), estimate: async () => ({ usage: 1, quota: 1e9 }) };
  const sent = [], blobs = [];
  const env = { doc, sent, blobs, activation: true, hold: () => null, zipHold: null, live, syncHold: null, sync: { enabled: true, enhance: { notes: stored } }, fetched: [], contentsHold: null };
  const ultraFetch = async (url, init) => {
    env.fetched.push({ url, init });
    const p = new URL(url).pathname;
    const body = p.endsWith('/users/me') ? { id: '_5_1' }
      : p.endsWith('/memberships') ? { results: [{ courseId: '_7_1', course: { id: '_7_1', name: 'Biology' } }, { courseId: '_9_1', course: { id: '_9_1', name: 'History' } }] }
        : { results: p.includes('/_7_1/contents') ? items : [], ...(p.endsWith('/contents') && env.contentsPaging && { paging: env.contentsPaging }) };
    if (p.endsWith('/contents')) await env.contentsHold;
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  env.changeSync = (patch) => {
    Object.assign(env.sync, structuredClone(patch));
    for (const f of changed) f(Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { newValue: structuredClone(v) }])), 'sync');
  };
  const URLs = Object.assign(function () {}, { createObjectURL: (b) => { blobs.push(b); return `blob:x/${blobs.length}`; }, revokeObjectURL() {} });
  const context = vm.createContext({
    document: doc, window: {}, location: ultra ? { origin: ULTRA, pathname: '/ultra/courses/_7_1/outline', href: `${ULTRA}/ultra/courses/_7_1/outline` }
      : { origin: 'https://school.instructure.com', pathname: '/courses/7', href: 'https://school.instructure.com/courses/7' },
    navigator: { platform: 'MacIntel', get userActivation() { return { isActive: env.activation }; } },
    getSelection: () => ({ rangeCount: 0, anchorNode: null, isCollapsed: true, removeAllRanges() {}, addRange() {} }),
    // The view's minute-long timers (revoking a download's address) mustn't keep the test process waiting.
    setTimeout: (f, ms) => { const h = setTimeout(f, ms); if (ms >= 1000) h.unref(); return h; },
    addEventListener() {}, URL: URLs, Blob, Date, clearTimeout, crypto: globalThis.crypto, Promise, JSON, structuredClone, AbortController,
    GZ_NOTES: N, GZ_DOCTEXT: require('../../extension/core/doctext.js'), GZ_ZIP: require('../../extension/core/zip.js'), GZ_I18N: require('../../extension/core/i18n.js'), GZ_PAGE: require('../../extension/core/page.js'),
    GZ_SANITIZE: D.GZ_SANITIZE, GZ_LOOKS: D.GZ_LOOKS, GZ_ALL_PRESETS: D.GZ_ALL_PRESETS, GZ_LOOK_ON: D.GZ_LOOK_ON, GZ_LOOK_APPLY: D.GZ_LOOK_APPLY,
    GZ_CTX: {
      solo: true,
      t: (k, v) => k.replace(/\{(\w+)\}/g, (m, x) => v?.[x] ?? m), on: () => env.live, locale: () => 'en', settings: () => D.GZ_SANITIZE({ enabled, enhance: { notes: on, palette: true, search: false } }), wordsIn: new Set(),
      profile: async () => ({ id: 5 }), canvasCourses: async () => [{ id: 7, name: 'Biology' }, { id: 9, name: 'History' }],
      need: (file) => (file === 'sharing/page/sharing.js' && env.shareHold) || (file === 'core/zip.js' && env.zipHold) || Promise.resolve(),
      // What the command palette (navigation/page/palette.js) asks of the page.
      site: 'canvas', capi: async () => [], canvasCourseId: () => '7', dueWeek: async () => [], nickOf: () => '', courseList: () => ({}),
      // Ultra: everything asked of Blackboard goes through courses/ultra.js's reader; the old helpers aren't there.
      ...(ultra && { site: 'ultra', profile: undefined, canvasCourses: undefined, myCourses: undefined, courseItems: undefined }),
    },
    // The real reader over a stand-in fetch that records what it was asked and how (env.fetched).
    ...(ultra && { GZ_ULTRA: { ...ultraFor({ origin: () => ULTRA, fetch: (u, i) => ultraFetch(u, i) }), read: (o) => U.read({ ...o, f: ultraFetch }) } }),
    chrome: {
      runtime: { getURL: (f = '') => `chrome-extension://x/${f}`, sendMessage: (m, cb) => { sent.push(m); if (m.type === 'glaze:sessions-open') return Promise.resolve({ ok: true }); if (m.type === 'glaze:quick-ticket') { const p = Promise.resolve(env.ticket?.(m) ?? { ok: true, ticket: 'ab'.repeat(16) }); if (cb) p.then(cb); return p; } const p = Promise.resolve(env.hold(m)).then(() => N.run(m, { local }, idb)).then((r) => JSON.parse(JSON.stringify(r))); if (cb) p.then(cb); else return p; } },
      storage: { local: { get: (k, cb) => local.get(k).then(cb) }, sync: { get: (k, cb) => { if (env.syncFail) throw new Error('Extension context invalidated.'); const r = structuredClone(env.sync); Promise.resolve(env.syncHold).then(() => cb(r)); } }, onChanged: { addListener: (f) => changed.push(f) } },
    },
  });
  context.window.top = context.window;
  env.ui = vm.runInContext(SOURCE, context);
  env.run = (src) => vm.runInContext(src, context);
  env.ops = () => sent.map((m) => m.op);
  env.box = () => doc.getElementById('gz-nt');
  env.button = (text) => env.box().querySelectorAll('button').find((b) => b.textContent === text);
  env.items = () => env.box().querySelectorAll('.gz-nt-item');
  env.say = () => env.box().querySelector('.gz-nt-say').textContent;
  env.fire = doc.fire;
  env.seed = async (list) => { for (const n of list) await N.run({ key: 'notesIdx:https://school.instructure.com/5', op: 'save', base: 0, sid: `s${n.id}`, copy: id(999), ...n }, { local }, idb); await wait(10); };
  env.openView = async () => { await env.ui.home(); env.fire(doc.getElementById('gz-nt-course'), 'click'); await settle(); };
  return env;
};

const recordNotices = (page) => {
  const globals = page.run('globalThis'), messages = [];
  globals.chrome.i18n = { ...globals.chrome.i18n, getMessage: require('../helpers/notice-locale.cjs') };
  page.run(read('core/i18n.js'));
  globals.GZ_DIAG = { log: (_level, message) => messages.push(message) };
  globals.GZ_CTX.t = (key, vars) => globals.GZ_I18N.t(key, vars, 'en');
  return messages;
};

test("the page's scripts can't open Notes or pick a note: a faked click, change or typing is ignored", async () => {
  const P = page();
  await P.seed([{ id: id(1), title: 'Biology notes', course: '7', html: '<p>bio</p>' }, { id: id(2), title: 'Secret history', course: '9', html: '<p>Previously closed private text</p>' }]);
  await P.ui.home();
  const button = P.doc.getElementById('gz-nt-course');
  assert.ok(button, 'the Course notes button is on the course home');
  P.fire(button, 'click', { trusted: false });
  await settle();
  assert.equal(P.box(), null, 'a faked click opens nothing');
  assert.deepEqual(P.ops(), []);
  P.activation = false;
  P.fire(button, 'click');
  await settle();
  assert.equal(P.box(), null, 'nor does a click without the user activation a real one has');
  P.activation = true;
  P.fire(button, 'click');
  await settle();
  assert.ok(P.box()?.open, "the student's own click opens it");
  const titles = () => P.items().map((b) => b.querySelector('strong').textContent);
  assert.deepEqual(titles(), ['Biology notes'], "this course's notes");
  // Faked: picking a note, the course filter, the trash.
  P.fire(P.items()[0], 'click', { trusted: false });
  const course = P.box().querySelector('.gz-nt-filters select');
  course.value = '';
  P.fire(course, 'change', { trusted: false });
  P.fire(P.box().querySelector('.gz-nt-lib button[aria-pressed]'), 'click', { trusted: false });
  await settle();
  assert.ok(!P.ops().includes('load'), 'no note was read');
  assert.deepEqual(titles(), ['Biology notes'], "no other course's notes listed");
  assert.ok(!P.box().innerHTML.includes('Previously closed private text'));
  // Typing a script makes the browser do (execCommand), without the student's own recent click or key: dropped too.
  P.activation = false;
  const search = P.box().querySelector('input');
  search.value = 'secret';
  P.fire(search, 'input');
  await wait(300);
  assert.ok(!P.ops().includes('search'));
  P.activation = true;
  P.fire(P.items()[0], 'click');
  await settle();
  assert.ok(P.ops().includes('load'), 'a real click on a note opens it');
});

test("a control a page script moves out of the view and fakes an event on does nothing (Codex W19a fix verification)", async () => {
  const P = page();
  // The list shows each listed note's first line; the rest of a note's text only comes with opening it.
  await P.seed([{ id: id(1), title: 'Opened', course: '7', html: '<p>seen</p>' }, { id: id(2), title: 'Never opened', course: '7', html: `<p>${'first line '.repeat(15)}</p><p>Deep private text</p>` },
    { id: id(3), title: 'Other course', course: '9', html: '<p>Other course secret</p>' }]);
  await P.openView();
  // Out of the dialog, past its capture filter: the course filter, a note's button, the trash and New note.
  const course = P.box().querySelector('.gz-nt-filters select');
  P.doc.body.append(course);
  course.value = '';
  P.fire(course, 'change', { trusted: false });
  const unopened = P.items().find((b) => b.textContent.startsWith('Never opened'));
  P.doc.body.append(unopened);
  P.fire(unopened, 'click', { trusted: false });
  const trash = P.box().querySelector('.gz-nt-lib button[aria-pressed]');
  P.doc.body.append(trash);
  P.fire(trash, 'click', { trusted: false });
  await settle();
  assert.ok(!P.ops().includes('load'), 'no note was read');
  assert.ok(!P.doc.root.innerHTML.includes('Deep private text'));
  assert.ok(!P.doc.root.innerHTML.includes('Other course secret'), "no other course's notes listed");
});

test("the palette's Notes rows open Notes only for a real click or Enter, carried through loading the notes code", async () => {
  const P = page();
  await P.seed([{ id: id(2), title: 'Never opened', course: '7', html: '<p>Previously closed private text</p>' }]);
  const cmd = P.run(read('navigation/page/palette.js'));
  const row = async () => {
    cmd.open();
    await settle();
    const input = P.doc.getElementById('gz-cmd').querySelector('input');
    input.value = 'Notes';
    P.fire(input, 'input', { trusted: false });
    await settle();
    const li = P.doc.getElementById('gz-cmd').querySelectorAll('li').find((x) => x.children[0]?.textContent === 'Notes');
    assert.ok(li, 'the palette lists Notes');
    return { input, li };
  };
  // Recent activation (the student opened the palette) is not the choice of Notes: faked click, faked Enter.
  let { li } = await row();
  P.fire(li, 'click', { trusted: false });
  await settle();
  assert.equal(P.box(), null, 'a faked click on the Notes row opens nothing');
  const { input } = await row();
  for (let i = 0; i < 20 && P.doc.getElementById('gz-cmd').querySelector('[aria-selected="true"]')?.children[0]?.textContent !== 'Notes'; i++) P.fire(input, 'keydown', { trusted: false, key: 'ArrowDown' });
  P.fire(input, 'keydown', { trusted: false, key: 'Enter' });
  await settle();
  assert.equal(P.box(), null, 'a faked Enter on it opens nothing');
  assert.ok(!P.ops().includes('load'));
  ({ li } = await row());
  P.fire(li, 'click');
  await settle();
  assert.ok(P.box()?.open, "the student's own click opens it");
});

test('restoring a deleted note from a backup keeps the files staged for it, whatever another tab cleans up meanwhile', async () => {
  const store = {}, db = { bodies: new Map(), files: new Map(), blobs: new Map() };
  const local = { get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}), set: async (o) => { Object.assign(store, structuredClone(o)); return true; } };
  const idb = { get: async (s, k) => db[s].get(k), put: async (s, k, v) => { db[s].set(k, v); }, del: async (s, ks) => { for (const k of ks) db[s].delete(k); },
    scan: async (s, p) => [...db[s]].filter(([k]) => k.startsWith(p)), keys: async (s, p) => [...db[s].keys()].filter((k) => k.startsWith(p)), estimate: async () => null };
  const run = (m, at) => N.run({ key: 'notesIdx:https://school.instructure.com/5', ...m }, { local }, idb, at);
  const png = N.b64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
  const t = Date.UTC(2026, 9, 1), A = id(1), F = id(20);
  await run({ op: 'file', id: F, kind: 'image', name: 'a.png', data: png, note: A }, t);
  await run({ op: 'save', id: A, base: 0, sid: 'a', html: `<p><img data-gz-file="${F}"></p>`, title: 'A', copy: id(90) }, t + 1);
  await run({ op: 'trash', ids: [A] }, t + 2);
  await run({ op: 'purge', ids: [A] }, t + 3);
  assert.equal((await run({ op: 'getFile', id: F }, t + 4)).ok, false, 'deleted with its note');
  // The backup: its picture staged, another tab's clean-up, then the note.
  assert.equal((await run({ op: 'file', id: F, kind: 'image', name: 'a.png', data: png, note: A }, t + 10)).ok, true);
  assert.equal((await run({ op: 'tidy' }, t + 11)).freed, 0);
  assert.deepEqual(await run({ op: 'import', notes: [{ id: A, title: 'A', created: t, at: t + 1, html: `<p><img data-gz-file="${F}"></p>` }] }, t + 12), { ok: true, done: 1, skipped: 0 });
  assert.equal((await run({ op: 'getFile', id: F }, t + 13)).ok, true);
});

test('turning Notes on puts the Course notes hook into course homes already open, and into a newly found Canvas site', async () => {
  const changed = [], listeners = [], injected = [];
  let registered = [];
  const store = { local: { canvas: ['https://canvas.school.edu/*'] }, sync: { enhance: { notes: false } } };
  const area = (s) => ({ get: async (k) => Object.fromEntries([].concat(k).filter((x) => x in s).map((x) => [x, structuredClone(s[x])])), set: async (v) => { Object.assign(s, structuredClone(v)); } });
  const tabs = [{ id: 4, url: 'https://school.instructure.com/courses/7' }, { id: 5, url: 'https://canvadocs.instructure.com/courses/1/x' }];
  const context = vm.createContext({
    URL, console, TextEncoder, TextDecoder, structuredClone, Promise, Date, setTimeout, clearTimeout, crypto: globalThis.crypto, atob, btoa, navigator: {},
    importScripts: (...files) => { for (const f of files) vm.runInContext(read(`background/${f}`), context); },
    chrome: {
      runtime: { id: 'glaze', getURL: (f = '') => `chrome-extension://x/${f}`, getManifest: () => require('../../extension/manifest.json'), onMessage: { addListener: (f) => listeners.push(f) },
        onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onConnect: { addListener() {} } },
      permissions: { contains: async () => true }, // the student granted every host (Chrome)
      storage: { local: area(store.local), sync: area(store.sync), onChanged: { addListener: (f) => changed.push(f) } },
      tabs: { query: async ({ url }) => tabs.filter((t) => url.some((p) => new RegExp(`^${p.replace(/[.?]/g, '\\$&').replace(/\*/g, '.*')}$`).test(t.url))) },
      scripting: {
        getRegisteredContentScripts: async () => registered,
        registerContentScripts: async (l) => { registered.push(...l); },
        unregisterContentScripts: async ({ ids }) => { registered = registered.filter((s) => !ids.includes(s.id)); },
        executeScript: async (o) => { if (o.files) injected.push([o.target.tabId, [...o.target.frameIds || []], [...o.files].join()]); return [{ result: /typeof GZ_I18N|window\.__gzGlaze/.test(String(o.func)) ? false : true }]; },
      },
    },
  });
  vm.runInContext(read('background/background.js'), context);
  const toggle = async (enhance) => { store.sync.enhance = enhance; for (const f of changed) f({ enhance: {} }, 'sync'); await wait(10); };
  await toggle({ notes: true });
  assert.deepEqual(injected, [[4, [0], 'planner/page/notes-home.js']], 'the open course home, top frame; never the document viewer');
  await toggle({ notes: true, todo: true });
  assert.equal(injected.length, 1, 'only when it is turned on');
  await toggle({ notes: false });
  await toggle({ notes: true });
  assert.equal(injected.length, 2, 'on again: again');
  // A Canvas site found on a page (content/detect.js): the question first (WP-C2); on Yes, Glaze, then the hook, and the site's
  // pages registered for it.
  injected.length = 0;
  const found = { id: 'glaze', tab: { id: 8 }, frameId: 0, url: 'https://canvas.new.edu/courses/3' };
  for (const f of listeners) f('canvas', found, () => {});
  await wait(20);
  assert.deepEqual(injected.map(([tab, , files]) => [tab, files]), [[8, 'core/i18n.js,settings/page/consent.js']]);
  assert.ok(!registered.some((s) => s.id === 'https://canvas.new.edu/*' || s.matches.includes('https://canvas.new.edu/courses/*')), 'nothing registered before the yes');
  injected.length = 0;
  for (const f of listeners) f({ type: 'glaze:consent', op: 'yes', kind: 'canvas' }, found, () => {});
  await wait(20);
  const canvasFirst = require('../../extension/manifest.json').content_scripts.find((c) => c.js.includes('content/content-canvas.js')).js; // Canvas's first script (B0b)
  assert.deepEqual(injected.map(([tab, , files]) => [tab, files]), [[8, canvasFirst.filter((f) => f !== 'core/i18n.js').join()], [8, 'planner/page/notes-home.js']], 'core/i18n.js came with the question');
  assert.ok(registered.find((s) => s.id === 'gz-notes-home').matches.includes('https://canvas.new.edu/courses/*'));
});

test("the hook in a page whose own settings haven't caught up reads the switch from storage", async () => {
  const P = page({ on: false, stored: true });
  P.run(read('planner/page/notes-home.js'));
  await settle();
  assert.ok(P.doc.getElementById('gz-nt-course'), 'Course notes is there at once');
  const Q = page({ on: true, stored: false });
  Q.run(read('planner/page/notes-home.js'));
  await settle();
  assert.equal(Q.doc.getElementById('gz-nt-course'), null, 'and not when storage says it is off');
});

test('Back up or restore settles the open note, then opens extension-only backup with no keys or archive in the LMS', async () => {
  const P = page();
  await P.openView();
  P.fire(P.button('New note'), 'click');
  await settle();
  const body = P.box().querySelector('.gz-nt-body');
  body.innerHTML = '<p>Typed just now</p>';
  P.fire(body, 'input');
  let release = null;
  P.hold = (m) => (m.op === 'save' && !release ? (release = later()) : null);
  P.fire(P.button('Back up or restore'), 'click');
  await settle();
  assert.equal(P.blobs.length, 0);
  assert.ok(!P.sent.some((m) => m.type === 'glaze:sessions-open'));
  release.resolve(); await settle(60);
  assert.equal(P.blobs.length, 0, 'no key-bearing blob in the LMS world');
  assert.deepEqual(JSON.parse(JSON.stringify(P.sent.find((m) => m.type === 'glaze:sessions-open'))), { type: 'glaze:sessions-open', key: 'notesIdx:https://school.instructure.com/5' });
  const before = P.sent.length;
  P.fire(P.button('Back up or restore'), 'click', { trusted: false }); await settle();
  assert.equal(P.sent.length, before, 'a synthetic click does not open the extension surface');
});

test('a refused note save and attachment quota reach diagnostics, while a successful save stays quiet', async () => {
  const P = page(), notices = recordNotices(P);
  const runtime = P.run('chrome.runtime'), send = runtime.sendMessage;
  runtime.sendMessage = (m, reply) => m.op === 'save' || m.op === 'file' ? reply({ ok: false, error: m.op === 'save' ? 'many' : 'full' }) : send(m, reply);
  await P.openView();
  P.fire(P.button('New note'), 'click');
  await settle();
  const body = P.box().querySelector('.gz-nt-body');
  body.innerHTML = '<p>private note</p>';
  P.fire(body, 'input');
  await wait(800);
  const refused = 'Too many notes or folders in this account. Empty the trash or delete some first.';
  assert.equal(P.say(), refused);
  assert.deepEqual(notices, ['notice: ' + refused + ' (many)']);
  const input = P.box().querySelectorAll('input').find((i) => i.type === 'file' && !i.accept);
  input.files = [{ name: 'private.csv', size: 1, type: 'text/csv', arrayBuffer: async () => new ArrayBuffer(1) }];
  P.fire(input, 'change');
  await settle();
  assert.match(P.say(), /Not enough room/);
  assert.equal(notices.at(-1), 'notice: Not enough room: notes keep up to {size} of pictures and files on this device. (full)');
  runtime.sendMessage = send;
  P.fire(body, 'input');
  await wait(800);
  assert.equal(P.sent.filter((m) => m.op === 'save').length, 1);
  assert.equal(notices.length, 2);
});

// WID-1 on the page: serialize() ran the same sanitizer, so a note past its budget was cut before it was ever sent, and
// the worker saw a short note and answered ok. The text in the editor looked complete; reopening it was shorter.
test('a note too big for the sanitizer is not saved cut: the page says so, sends nothing, and leaves what is typed', async () => {
  const P = page(), notices = recordNotices(P);
  await P.openView();
  P.fire(P.button('New note'), 'click');
  await settle();
  const body = P.box().querySelector('.gz-nt-body');
  const paras = (n) => Array.from({ length: n }, (_, i) => `<p>line ${i}</p>`).join('');
  const saves = () => P.sent.filter((m) => m.op === 'save');
  // The autosave comes 700 ms after the last change: wait for what it does, not for a time.
  const until = async (done) => { for (let i = 0; i < 200 && !done(); i++) await wait(20); assert.ok(done(), 'it happened'); };
  body.innerHTML = '<p>fits</p>';
  P.fire(body, 'input');
  await until(() => saves().length === 1);
  await settle();
  assert.equal(P.say(), '');
  // Typing on past what a note can hold: nothing is sent (not a cut copy either), and the student is told.
  const huge = paras(60000);
  body.innerHTML = huge;
  P.fire(body, 'input');
  await until(() => /too long to save/.test(P.say()));
  assert.equal(saves().length, 1, 'no save of a cut note');
  assert.deepEqual(notices, ['notice: This note is too long to save. Split it into two notes. (big)']);
  assert.ok(body.innerHTML === huge, 'the editor still holds all of it');
  const downloads = P.blobs.length;
  for (const action of ['Duplicate', 'Export as Markdown', 'Export as HTML']) {
    P.fire(P.button(action), 'click'); await settle();
    assert.equal(saves().length, 1, `${action} cannot store a cut copy`);
    assert.equal(P.blobs.length, downloads, `${action} cannot export a cut copy`);
  }
  // A smaller note again saves, and the warning goes.
  body.innerHTML = paras(50);
  P.fire(body, 'input');
  await until(() => saves().length === 2);
  await settle();
  assert.equal(saves()[1].html, paras(50));
  assert.equal(P.say(), '', 'the warning is cleared by the save that works');
});

test('pasting or dropping more than the sanitizer can keep inserts none of it, and says so', async () => {
  const P = page();
  await P.openView();
  P.fire(P.button('New note'), 'click');
  await settle();
  const body = P.box().querySelector('.gz-nt-body');
  const calls = [];
  P.doc.execCommand = (...a) => { calls.push(a); return true; };
  const huge = Array.from({ length: 60000 }, (_, i) => `<p>row ${i}</p>`).join('');
  const clip = (html) => ({ files: [], getData: (type) => (type === 'text/html' ? html : '') });
  const pasted = P.fire(body, 'paste', { clipboardData: clip(huge) });
  assert.equal(pasted.defaultPrevented, true);
  const inserted = () => calls.filter((c) => c[0] === 'insertHTML').map((c) => c[2].length); // lengths: a failure must not print megabytes
  assert.deepEqual(inserted(), [], 'no cut copy inserted');
  assert.match(P.say(), /too big to paste/);
  P.box().querySelector('.gz-nt-say').textContent = '';
  const dropped = P.fire(body, 'drop', { dataTransfer: clip(huge), clientX: 1, clientY: 1 });
  assert.equal(dropped.defaultPrevented, true);
  assert.deepEqual(inserted(), []);
  assert.match(P.say(), /too big to paste/);
  // What fits goes in as before.
  P.fire(body, 'paste', { clipboardData: clip('<p>a few rows</p>') });
  assert.deepEqual(inserted(), ['<p>a few rows</p>'.length]);
});

test('a paste dropped into a note goes in at the pointer where only caretPositionFromPoint exists (Firefox)', async () => {
  const P = page();
  await P.openView();
  P.fire(P.button('New note'), 'click');
  await settle();
  const body = P.box().querySelector('.gz-nt-body');
  const spot = P.doc.createElement('p');
  body.append(spot);
  // A selection that holds the ranges it is given, and a Range that remembers where it was set.
  const held = [];
  const sel = { get rangeCount() { return held.length; }, get anchorNode() { return held[0]?.startContainer ?? null; }, removeAllRanges() { held.length = 0; }, addRange(r) { held.push(r); }, getRangeAt: (i) => held[i] };
  P.run('globalThis').getSelection = () => sel;
  const range = () => ({ startContainer: null, startOffset: 0, setStart(node, offset) { this.startContainer = node; this.startOffset = offset; }, collapse() {}, cloneRange() { return { ...this }; } });
  Object.assign(P.doc, { createRange: range, caretPositionFromPoint: (x, y) => (x === 40 && y === 50 ? { offsetNode: spot, offset: 2 } : null) });
  assert.equal(P.doc.caretRangeFromPoint, undefined, 'no caretRangeFromPoint, as in Firefox');
  const where = [];
  P.doc.execCommand = (cmd) => { if (cmd === 'insertHTML') where.push([sel.getRangeAt(0)?.startContainer === spot, sel.getRangeAt(0)?.startOffset]); return true; };
  const clip = (html) => ({ files: [], getData: (type) => (type === 'text/html' ? html : '') });
  const dropped = P.fire(body, 'drop', { dataTransfer: clip('<p>dropped</p>'), clientX: 40, clientY: 50 });
  assert.equal(dropped.defaultPrevented, true);
  assert.deepEqual(where, [[true, 2]], 'inserted at the pointer');
  // Pointer over nothing it can place: where the caret was, as before.
  held.length = 0;
  P.fire(body, 'drop', { dataTransfer: clip('<p>again</p>'), clientX: 1, clientY: 1 });
  assert.equal(where.length, 2);
});

test('Share on a note saves it, then frames the extension share panel with a one-use ticket, out of the page\'s reach', async () => {
  const P = page();
  await P.openView();
  P.fire(P.button('New note'), 'click');
  await settle();
  const body = P.box().querySelector('.gz-nt-body');
  body.innerHTML = '<p>Share me</p>';
  P.fire(body, 'input');
  const frameOf = () => P.box().querySelector('.gz-nt-share-frame')?.shadowForTest.querySelector('iframe') || null;
  P.fire(P.button('Share'), 'click', { trusted: false }); await settle(60);
  assert.equal(frameOf(), null, 'a synthetic click frames nothing');
  assert.ok(!P.sent.some((m) => m.type === 'glaze:quick-ticket'));
  P.fire(P.button('Share'), 'click'); await settle(60);
  const saved = P.sent.filter((m) => m.op === 'save');
  assert.ok(saved.length, 'the note is stored before it is shared');
  const asked = P.sent.find((m) => m.type === 'glaze:quick-ticket');
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), { type: 'glaze:quick-ticket', key: 'notesIdx:https://school.instructure.com/5', note: saved.at(-1).id });
  const holder = P.box().querySelector('.gz-nt-share-frame');
  assert.equal(holder.shadowRoot, undefined, 'the shadow root is closed: page scripts cannot reach the frame');
  assert.equal(P.box().querySelector('iframe'), null, 'nothing in the light DOM carries the ticket');
  const frame = frameOf();
  assert.equal(frame.src, 'chrome-extension://x/sharing/quick.html', 'no capability in a URL, even if a browser exposes frame resource timing');
  P.fire(frame, 'load');
  assert.deepEqual(JSON.parse(JSON.stringify(frame.posted)), [{ data: { type: 'glaze:quick-start', ticket: 'ab'.repeat(16) }, origin: 'chrome-extension://x' }], 'ticket goes directly to the extension frame, never to the parent');
  P.fire(frame, 'load');
  assert.equal(frame.posted.length, 1, 'navigation/reload cannot receive the bootstrap again');
  assert.equal(frame.getAttribute('allow'), 'clipboard-write');
  assert.ok(!P.sent.some((m) => m.type === 'glaze:sessions'), 'the LMS world never asks the worker for sessions or links');
  P.fire(P.button('Shared notes'), 'click'); await settle();
  assert.equal(P.sent.filter((m) => m.type === 'glaze:quick-ticket').at(-1).note, '', 'Shared notes asks for the account view');
  P.fire(P.button('Shared notes'), 'click'); await settle();
  assert.equal(frameOf(), null, 'the same button closes it');
  P.ticket = () => ({ ok: false });
  P.fire(P.button('Shared notes'), 'click'); await settle();
  assert.equal(frameOf(), null, 'a refused ticket frames nothing');
});

test('a delayed Share ticket cannot replace a newer opening or reopen a closed panel', async () => {
  const P = page(); await P.openView();
  const pending = [];
  P.ticket = () => { const p = later(); pending.push(p); return p; };
  P.fire(P.button('Shared notes'), 'click'); await settle();
  P.fire(P.button('Shared notes'), 'click'); await settle();
  assert.equal(pending.length, 2);
  pending[1].resolve({ ok: true, ticket: 'cd'.repeat(16) }); await settle();
  const frameOf = () => P.box().querySelector('.gz-nt-share-frame')?.shadowForTest.querySelector('iframe');
  const fresh = frameOf();
  pending[0].resolve({ ok: true, ticket: 'ab'.repeat(16) }); await settle();
  assert.ok(frameOf() === fresh, 'out-of-order ticket reply cannot replace the current panel');
  P.fire(P.button('Shared notes'), 'click'); await settle();
  assert.equal(frameOf(), undefined);
});

test('a sharing module loaded for an old Notes opening cannot leak a live port into the next opening', async () => {
  const P = page();
  P.run('globalThis.sharePorts = 0; globalThis.GZ_SHARING_UI = { surface: () => { sharePorts++; return () => { sharePorts--; }; } };');
  P.shareHold = later(); const old = P.shareHold;
  await P.openView(); P.fire(P.button('Close'), 'click');
  P.shareHold = later(); const current = P.shareHold;
  await P.openView(); old.resolve(); current.resolve(); await settle();
  assert.equal(P.run('sharePorts'), 1);
  P.fire(P.button('Close'), 'click'); await settle();
  assert.equal(P.run('sharePorts'), 0);
});

test('Export as HTML exports the note it was pressed in, whatever is opened meanwhile', async () => {
  const P = page();
  await P.seed([{ id: id(1), title: 'Note A', course: '7', html: `<p>A text<img data-gz-file="${id(30)}"></p>` }, { id: id(2), title: 'Note B', course: '7', html: '<p>B text</p>' }]);
  await P.openView();
  const item = (t) => P.items().find((b) => b.textContent.startsWith(t));
  P.fire(item('Note A'), 'click');
  await settle();
  P.zipHold = later();
  let pictures = null;
  P.hold = (m) => (m.op === 'getFile' && !pictures ? (pictures = later()) : null);
  P.fire(P.button('Export as HTML'), 'click');
  await settle();
  P.fire(item('Note B'), 'click');
  await settle();
  P.zipHold.resolve();
  pictures?.resolve();
  await settle(40);
  const html = await P.blobs.at(-1).text();
  assert.match(html, /<title>Note A<\/title>/);
  assert.match(html, /A text/);
  assert.doesNotMatch(html, /B text/);
});

test('uploads: a file over the limit is refused before it is read, and nothing is sent once the view has closed', async () => {
  const P = page(), notices = recordNotices(P);
  await P.openView();
  P.fire(P.button('New note'), 'click');
  await settle();
  const input = P.box().querySelectorAll('input').find((i) => i.type === 'file' && !i.accept);
  let read = false;
  input.files = [{ name: 'huge.bin', size: 20 * 2 ** 30, type: 'application/octet-stream', arrayBuffer: async () => { read = true; throw new Error('read'); } }];
  P.fire(input, 'change');
  await settle();
  assert.equal(read, false, 'not read');
  assert.match(P.say(), /Attachments can be up to 20 MB/);
  assert.deepEqual(notices, ['notice: Attachments can be up to {size}. (big)']);
  input.files = [{ name: 'private.csv', size: 10, type: 'text/csv', arrayBuffer: async () => { throw new Error('read'); } }];
  P.fire(input, 'change');
  await settle();
  assert.equal(P.say(), "Couldn't read private.csv.");
  assert.equal(notices.at(-1), "notice: Couldn't read {name}. (read)");
  // Closed while a file is read: it never reaches the worker.
  const bytes = later();
  input.files = [{ name: 'lab.csv', size: 10, type: 'text/csv', arrayBuffer: () => bytes }];
  P.fire(input, 'change');
  await settle();
  P.fire(P.button('Close'), 'click');
  bytes.resolve(new ArrayBuffer(10));
  await settle();
  assert.ok(!P.ops().includes('file'));
});

test('a note whose paragraph holds 70,000 line breaks opens whole, its children added in bounded batches', async () => {
  // Chromium overflows its stack on a spread of tens of thousands of arguments (Codex B6 review).
  const P = page();
  await P.seed([{ id: id(1), title: 'Long', course: '7', html: `<p>${'<br>'.repeat(70000)}</p>` }]);
  await P.openView();
  let most = 0;
  const { append, replaceChildren } = El.prototype;
  El.prototype.append = function (...k) { most = Math.max(most, k.length); return append.apply(this, k); };
  El.prototype.replaceChildren = function (...k) { most = Math.max(most, k.length); return replaceChildren.apply(this, k); };
  try {
    P.fire(P.items()[0], 'click');
    await settle(40);
  } finally { Object.assign(El.prototype, { append, replaceChildren }); }
  const body = P.box().querySelector('.gz-nt-body');
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].children.filter((c) => c.tagName?.toLowerCase() === 'br').length, 70000);
  assert.ok(most <= 1024, `at most 1024 children per call (${most})`);
});

test('Duplicate makes "<title> (copy)" and opens it', async () => {
  const P = page();
  await P.seed([{ id: id(1), title: 'Week 3', course: '7', html: '<p>cells</p>' }]);
  await P.openView();
  P.fire(P.items()[0], 'click');
  await settle();
  P.fire(P.button('Duplicate'), 'click');
  await settle(40);
  const copy = P.sent.find((m) => m.op === 'save' && m.base === 0);
  assert.equal(copy.title, 'Week 3 (copy)');
  assert.equal(P.box().querySelector('.gz-nt-title').value, 'Week 3 (copy)', 'the copy is what opens');
});

test('a title typed, then left, is saved as typed when the library changes elsewhere inside its half second', async () => {
  const P = page();
  await P.seed([{ id: id(1), title: 'Note A', course: '7', html: '<p>A text</p>' }]);
  await P.openView();
  P.fire(P.items().find((e) => /Note A/.test(e.textContent)), 'click');
  await settle();
  const title = P.box().querySelector('.gz-nt-title');
  assert.equal(title.value, 'Note A');
  // Typed, and focus has gone to the body (the field is not the active element).
  title.value = 'Renamed A';
  P.fire(title, 'input');
  // Another tab saves a different note: the library's index changes before the title's own save.
  await P.seed([{ id: id(2), title: 'Note B', course: '7', html: '<p>B text</p>' }]);
  assert.equal(title.value, 'Renamed A', 'the field keeps what was typed');
  await wait(700);
  const titles = P.sent.filter((m) => m.op === 'meta' && 'title' in m && m.id === id(1)).map((m) => m.title);
  assert.deepEqual(titles, ['Renamed A'], 'and so does what is saved');
});

test('a remote body revision during the title debounce keeps the typed title and then loads the new body', async () => {
  const P = page();
  await P.seed([{ id: id(1), title: 'Note A', course: '7', html: '<p>A text</p>' }]);
  await P.openView();
  P.fire(P.items().find((e) => /Note A/.test(e.textContent)), 'click');
  await settle();
  const timers = [];
  const globals = P.run('globalThis');
  const nativeTimeout = globals.setTimeout;
  globals.setTimeout = (f, ms, ...args) => ms === 500 ? timers.push(f) : nativeTimeout(f, ms, ...args);
  const title = P.box().querySelector('.gz-nt-title');
  title.value = 'Renamed A';
  P.fire(title, 'input');
  P.box().querySelector('.gz-nt-body').focus();
  await P.seed([{ id: id(1), base: 1, sid: 'remote-revision', title: 'Note A', course: '7', html: '<p>Updated elsewhere</p>' }]);
  await settle();
  assert.equal(P.box().querySelector('.gz-nt-title').value, 'Renamed A', 'a body refresh cannot discard the unsent title');
  assert.equal(timers.length, 1);
  await timers[0]();
  await wait(10);
  await settle();
  assert.deepEqual(P.sent.filter((m) => m.op === 'meta' && 'title' in m).map((m) => m.title), ['Renamed A']);
  assert.equal(P.box().querySelector('.gz-nt-title').value, 'Renamed A');
  assert.match(P.box().querySelector('.gz-nt-body').textContent, /Updated elsewhere/, 'the remote body is loaded after the title is saved');
});

test('the Course notes button costs the first script nothing: the worker registers it only while Notes is on', async () => {
  const changed = [];
  let registered = [];
  const store = { local: { canvas: ['https://canvas.school.edu/*'] }, sync: { enhance: { notes: false } } };
  const area = (s) => ({ get: async (k) => Object.fromEntries([].concat(k).filter((x) => x in s).map((x) => [x, structuredClone(s[x])])), set: async (v) => { Object.assign(s, structuredClone(v)); } });
  const context = vm.createContext({
    URL, console, TextEncoder, TextDecoder, structuredClone, Promise, Date, setTimeout, clearTimeout, crypto: globalThis.crypto, atob, btoa, navigator: {},
    importScripts: (...files) => { for (const f of files) vm.runInContext(read(`background/${f}`), context); },
    chrome: {
      runtime: { id: 'glaze', getURL: (f = '') => `chrome-extension://x/${f}`, getManifest: () => require('../../extension/manifest.json'), onMessage: { addListener() {} },
        onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onConnect: { addListener() {} } },
      permissions: { contains: async () => true }, // the student granted every host (Chrome)
      storage: { local: area(store.local), sync: area(store.sync), onChanged: { addListener: (f) => changed.push(f) } },
      scripting: {
        getRegisteredContentScripts: async () => registered,
        registerContentScripts: async (l) => { registered.push(...l); },
        unregisterContentScripts: async ({ ids }) => { registered = registered.filter((s) => !ids.includes(s.id)); },
      },
    },
  });
  vm.runInContext(read('background/background.js'), context);
  const toggle = async (on) => { store.sync.enhance = { notes: on }; for (const f of changed) f({ enhance: {} }, 'sync'); await wait(10); };
  await toggle(true);
  const s = registered.find((x) => x.id === 'gz-notes-home');
  assert.deepEqual([...s.js], ['planner/page/notes-home.js']);
  assert.deepEqual([...s.matches].sort(), ['https://*.instructure.com/courses/*', 'https://canvas.school.edu/courses/*']);
  assert.deepEqual([...s.excludeMatches], ['https://canvadocs.instructure.com/*']);
  await toggle(false);
  assert.equal(registered.find((x) => x.id === 'gz-notes-home'), undefined);
  // The script loads the notes code on a course's home only.
  for (const [pathname, want] of [['/courses/7', true], ['/courses/7/', true], ['/courses/7/modules', false], ['/', false]]) {
    const asked = [];
    const ctx = vm.createContext({ window: {}, location: { pathname }, GZ_CTX: { solo: true, need: (f) => { asked.push(f); return Promise.resolve(); } }, GZ_NOTES_UI: { home() {} } });
    ctx.window.top = ctx.window;
    vm.runInContext(read('planner/page/notes-home.js'), ctx);
    assert.deepEqual(asked, want ? ['planner/page/notes.js'] : [], pathname);
  }
  assert.ok(!read('content/content.js').includes('notes.js'), 'content.js has no notes hook');
});

test('Course notes appears even when the hook runs before Glaze has finished starting on the page', async () => {
  const P = page({ on: false, stored: true, live: false });
  P.run(read('planner/page/notes-home.js'));
  await settle();
  assert.ok(P.doc.getElementById('gz-nt-course'), 'there before the page is live');
  // Opening still waits for Glaze to be running on the page.
  P.fire(P.doc.getElementById('gz-nt-course'), 'click');
  await settle();
  assert.equal(P.box(), null);
  P.live = true;
  P.fire(P.doc.getElementById('gz-nt-course'), 'click');
  await settle();
  assert.equal(P.box(), null, "and for the page's own copy of the switch");
});

test('an older read of the switch, answered after Notes was turned off, does not bring the button back', async () => {
  const P = page();
  await P.ui.home();
  assert.ok(P.doc.getElementById('gz-nt-course'));
  const late = later();
  P.syncHold = late;
  const asked = P.ui.home(); // reads Notes on, held
  P.changeSync({ enhance: { notes: false } }); // turned off meanwhile
  late.resolve();
  await asked;
  await settle();
  assert.equal(P.doc.getElementById('gz-nt-course'), null, 'the older answer is dropped');
  P.syncHold = null;
  await P.ui.home();
  assert.equal(P.doc.getElementById('gz-nt-course'), null);
  P.changeSync({ enhance: { notes: true } });
  await settle();
  assert.ok(P.doc.getElementById('gz-nt-course'), 'and back when it is turned on');
});

test("Glaze turned off and then another setting change: the button follows both stored switches, not the page's stale copy", async () => {
  const P = page();
  await P.ui.home();
  assert.ok(P.doc.getElementById('gz-nt-course'));
  P.changeSync({ enabled: false });
  await settle();
  assert.equal(P.doc.getElementById('gz-nt-course'), null, 'Glaze off');
  P.changeSync({ enhance: { notes: true, todo: true } });
  await settle();
  assert.equal(P.doc.getElementById('gz-nt-course'), null, 'still off after another setting changed');
});

test("Glaze turned on and then another setting change, while the page's copy still says off: the button stays", async () => {
  const Q = page({ enabled: false });
  Q.sync.enabled = false;
  await Q.ui.home();
  assert.equal(Q.doc.getElementById('gz-nt-course'), null);
  Q.changeSync({ enabled: true });
  await settle();
  assert.ok(Q.doc.getElementById('gz-nt-course'), 'Glaze on');
  Q.changeSync({ enhance: { notes: true, todo: true } });
  await settle();
  assert.ok(Q.doc.getElementById('gz-nt-course'), 'still there after another setting changed');
});

test("restoring a deleted note whose deletion's clean-up failed keeps the file staged for it", async () => {
  const store = {}, db = { bodies: new Map(), files: new Map(), blobs: new Map() };
  const local = { get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}), set: async (o) => { Object.assign(store, structuredClone(o)); return true; } };
  const idb = { get: async (s, k) => db[s].get(k), put: async (s, k, v) => { db[s].set(k, v); }, del: async (s, ks) => { for (const k of ks) db[s].delete(k); },
    scan: async (s, p) => [...db[s]].filter(([k]) => k.startsWith(p)), keys: async (s, p) => [...db[s].keys()].filter((k) => k.startsWith(p)), estimate: async () => null };
  const run = (m, at, d = idb) => N.run({ key: 'notesIdx:https://school.instructure.com/5', ...m }, { local }, d, at);
  const png = N.b64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
  const t = Date.UTC(2026, 9, 1), A = id(1), F = id(20);
  await run({ op: 'file', id: F, kind: 'image', name: 'a.png', data: png, note: A }, t);
  await run({ op: 'save', id: A, base: 0, sid: 'a', html: `<p><img data-gz-file="${F}"></p>`, title: 'A', copy: id(90) }, t + 1);
  await run({ op: 'trash', ids: [A] }, t + 2);
  assert.equal((await run({ op: 'purge', ids: [A] }, t + 3, { ...idb, del: async () => { throw new Error('io'); } })).ok, true, "committed; its clean-up didn't finish");
  assert.equal((await run({ op: 'file', id: F, kind: 'image', name: 'a.png', data: png, note: A }, t + 10)).ok, true, 'the backup stages it again');
  await run({ op: 'tidy' }, t + 11);
  assert.deepEqual(await run({ op: 'import', notes: [{ id: A, title: 'A', created: t, at: t + 1, html: `<p><img data-gz-file="${F}"></p>` }] }, t + 12), { ok: true, done: 1, skipped: 0 });
  assert.equal((await run({ op: 'getFile', id: F }, t + 13)).ok, true);
  assert.equal(db.files.size, 1, 'one file, the same id');
});

test("a switch change whose read fails takes the button away and closes the view: Notes fails closed", async () => {
  const P = page();
  await P.seed([{ id: id(1), title: 'Biology notes', course: '7', html: '<p>bio</p>' }]);
  await P.openView();
  assert.ok(P.box(), 'open');
  P.syncFail = true;
  P.changeSync({ enabled: false });
  await settle();
  assert.equal(P.doc.getElementById('gz-nt-course'), null, 'no button');
  assert.equal(P.box(), null, 'the view is closed');
});

test("Ultra: Course notes at the end of a course outline's right column, the Ultra account's notes, and links from the course's content", async () => {
  const items = [
    { availability: { available: 'Yes', adaptiveRelease: {} }, id: '_1_1', title: 'Week 1', links: [{ rel: 'alternate', href: '/ultra/redirect?redirectType=nautilus&courseId=_7_1&contentId=_1_1' }] },
    { availability: { available: 'Yes', adaptiveRelease: {} }, id: '_2_1', parentId: '_1_1', title: 'Lab sheet', links: [{ rel: 'alternate', href: `${ULTRA}/ultra/redirect?redirectType=nautilus&courseId=_7_1&contentId=_2_1&parentId=_1_1` }] },
    { availability: { available: 'Yes', adaptiveRelease: {} }, id: '_3_1', parentId: '_1_1', title: 'Elsewhere', links: [{ rel: 'alternate', href: 'https://evil.example/ultra/x' }] },
    { availability: { available: 'Yes', adaptiveRelease: {} }, id: '_4_1', title: 'No link' },
    // Codex B5 fix verification #7: not released yet, so not listed.
    { id: '_5_1', title: 'Answer key', availability: { available: 'Yes', adaptiveRelease: { start: '2999-01-01T00:00:00Z' } }, links: [{ rel: 'alternate', href: '/ultra/redirect?x=5' }] },
  ];
  const P = page({ ultra: true, items });
  const inserted = [];
  P.doc.execCommand = (cmd, ui, v) => { inserted.push([cmd, v]); return true; };
  P.ui.sync(true);
  const side = P.doc.querySelector('aside.outline-actions');
  assert.equal(side.children.at(-1).id, 'gz-nt-block', "a block of its own at the end, after Ultra's details");
  assert.equal(side.children[0].className, 'js-details-and-actions', "Ultra's own stays first");
  P.ui.sync(true);
  assert.equal(side.querySelectorAll('#gz-nt-course').length, 1, 'once, however often the pass runs');
  const button = P.doc.getElementById('gz-nt-course');
  P.fire(button, 'click', { trusted: false });
  await settle();
  assert.equal(P.box(), null, 'a faked click opens nothing');
  P.fire(button, 'click');
  await settle();
  assert.ok(P.box()?.open, "the student's own click opens it");
  assert.ok(P.sent.length && P.sent.every((m) => m.key === `notesIdx:${ULTRA}/_5_1`), "kept under this Ultra site and the student's _N_N id");
  assert.equal(P.box().querySelector('.gz-nt-filters select').value, '_7_1', "this course's notes");
  P.fire(P.button('New note'), 'click');
  await settle();
  P.fire(P.button('Blackboard link'), 'click');
  await settle();
  const pick = P.box().querySelector('.gz-nt-pick');
  assert.ok(pick, 'the picker');
  assert.ok(!pick.querySelectorAll('span').some((s) => s.textContent === 'Kind'), "no Kind: Ultra's content is one list");
  assert.deepEqual(pick.querySelectorAll('.gz-nt-picks button').map((b) => b.textContent), ['Week 1', 'Lab sheetWeek 1'], "only this site's Ultra addresses, each under its folder");
  P.fire(pick.querySelectorAll('.gz-nt-picks button')[1], 'click');
  assert.deepEqual(inserted.at(-1), ['insertHTML', `<a href="${ULTRA}/ultra/redirect?redirectType=nautilus&amp;courseId=_7_1&amp;contentId=_2_1&amp;parentId=_1_1" data-gz-kind="item">Lab sheet</a>&nbsp;`]);
  // Codex B5 review: every request through the reader: GET, Ultra's API on this site, redirects refused; the content's
  // with the picker's signal, so closing the picker stops it.
  assert.ok(P.fetched.length >= 3);
  for (const { url, init } of P.fetched) {
    assert.ok(url.startsWith(`${ULTRA}/learn/api/`), url);
    assert.deepEqual([init.method, init.redirect, init.credentials], ['GET', 'error', 'same-origin'], url);
  }
  const contents = P.fetched.filter((x) => x.url.includes('/contents'));
  assert.equal(contents.length, 1);
  assert.equal(new URL(contents[0].url).searchParams.get('fields'), 'id,parentId,title,availability,links');
  assert.match(contents[0].url, /\/learn\/api\/public\/v1\/courses\/_7_1\/contents\?/);
  assert.equal(contents[0].init.signal.aborted, true, 'the picker closed when a link was picked: its signal is aborted');
  // A picker closed while its read is on its way: the read is aborted, and nothing is listed.
  let release;
  P.contentsHold = new Promise((r) => { release = r; });
  P.fire(P.button('Blackboard link'), 'click');
  await settle();
  const second = P.fetched.at(-1);
  P.fire(P.box().querySelector('.gz-nt-pick').querySelectorAll('button').find((b) => b.textContent === 'Cancel'), 'click');
  assert.equal(second.init.signal.aborted, true, 'Cancel aborts the request itself');
  release();
  await settle();
  assert.equal(P.box().querySelector('.gz-nt-pick'), null);
  // Codex B5 fix verification, finding 2: a next page that would leave the public list isn't asked, and the picker says
  // the list is incomplete.
  P.contentsHold = null;
  P.contentsPaging = { nextPage: '/learn/api/v1/courses/_7_1/contents' };
  const before = P.fetched.length;
  P.fire(P.button('Blackboard link'), 'click');
  await settle();
  assert.deepEqual(P.fetched.slice(before).map((x) => new URL(x.url).pathname), ['/learn/api/public/v1/courses/_7_1/contents'], 'never the private contents');
  const third = P.box().querySelector('.gz-nt-pick');
  assert.equal(third.querySelectorAll('.gz-nt-picks button').length, 2);
  assert.match(third.querySelector('.gz-nt-count').textContent, /Found: 2 Some of this course's content couldn't be listed\./);
  // Ultra moves to another page without loading one: the button goes, the open notes stay; Notes off closes them.
  P.run("location.pathname = '/ultra/course'");
  P.ui.sync(true);
  assert.equal(P.doc.getElementById('gz-nt-block'), null);
  assert.ok(P.box()?.open);
  P.ui.sync(false);
  assert.ok(!P.box()?.open);
});
