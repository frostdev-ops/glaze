// The wandering pet and its Return home pill step aside while the site has a panel or dialog open (pet/page/petworld.js puts
// data-gz-yield on <html>; apps.css hides them there, and while Glaze's Settings is over the page). In a browser:
// checks/navigation/ultra-panels-check.js.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const P = require('../../extension/pet/pet.js'), { El } = require('../stand-in-dom.js');

test('out wandering, the pet yields to an open site panel within half a second, comes back after, and lets go when it stops', () => {
  const doc = { activeElement: null, hidden: false, visibilityState: 'visible', location: { pathname: '/ultra/stream' } }, timers = new Map();
  let next = 0, clock = 100000, layer = null;
  const make = (tag) => new El(tag, doc);
  doc.root = make('html'); doc.head = make('head'); doc.body = make('body'); doc.root.append(doc.head, doc.body);
  const asked = [];
  Object.assign(doc, { documentElement: doc.root, scrollingElement: doc.root, createElement: make, querySelectorAll: (s) => { if (s.includes('.bb-offcanvas-panel')) { asked.push(s); return layer ? [layer] : []; } return []; },
    querySelector: (s) => { if (s.includes('.bb-offcanvas-panel')) { asked.push(s); return layer; } return null; },
    elementsFromPoint: () => [], addEventListener() {}, removeEventListener() {} });
  const stage = make('div'); stage.box = { left: 20, top: 20, width: 300, height: 200 }; doc.body.append(stage);
  const c = { document: doc, console, Math, Date, Object, Array, Number, String, Map, Set, WeakMap, Promise, JSON, Error, RegExp, Infinity, NaN, isFinite, parseFloat,
    GZ_PET: P, GZ_PET_BRAIN: require('../../extension/pet/petbrain.js'), GZ_PET_PHYSICS: require('../../extension/pet/petphysics.js'),
    GZ_WIDGETS_UI: { avatar: () => ({ play() {}, sleep() {}, wake() {}, stop() {} }) },
    location: { pathname: '/ultra/stream' }, innerWidth: 1000, innerHeight: 700, scrollX: 0, scrollY: 0,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), MutationObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } }, getComputedStyle: () => ({}),
    performance: { now: () => clock }, setTimeout: (f, ms) => { timers.set(++next, { f, at: clock + ms }); return next; }, clearTimeout: (id) => timers.delete(id),
    addEventListener() {}, removeEventListener() {},
    chrome: { runtime: { id: 'glaze', getURL: (p) => `chrome-extension://x/${p}` }, storage: { local: { get: (k, cb) => cb({}) }, onChanged: { addListener() {}, removeListener() {} } } } };
  c.window = c; c.globalThis = c; vm.createContext(c);
  const W = vm.runInContext(fs.readFileSync(path.join(__dirname, '../../extension/pet/page/petworld.js'), 'utf8'), c);
  const run = (ms) => { const end = clock + ms; while (timers.size) { const [id, t] = [...timers].sort((a, b) => a[1].at - b[1].at)[0]; if (t.at > end) break; timers.delete(id); clock = Math.max(clock, t.at); t.f(); } clock = Math.max(clock, end); };
  const yielded = () => doc.root.hasAttribute('data-gz-yield');
  // Out wandering, with reduced motion: the pet's own loop rests, the look for open panels doesn't.
  const pet = W.mount(stage, { key: 'pet:https://x.test/1', data: P.view({ wander: true, earned: { 'work:assignment:1': 20 } }), t: (k) => k, save: async () => ({ ok: true }) });
  run(1000);
  assert.ok(doc.body.children.some((e) => e.className === 'gz-game-home'), 'out wandering, with Return home');
  assert.equal(yielded(), false);
  layer = make('div'); layer.getClientRects = () => [{}];
  run(500);
  assert.equal(yielded(), true, 'a panel opened: it steps aside');
  layer = null;
  run(500);
  assert.equal(yielded(), false, 'closed: back');
  layer = make('div'); layer.getClientRects = () => [{}]; run(500); assert.equal(yielded(), true);
  layer.hidden = true;
  layer.getClientRects = () => [];
  doc.querySelectorAll = () => [layer];
  run(500);
  assert.equal(yielded(), false, 'a closed drawer retained in the DOM must not hide the pet');
  layer.hidden = false;
  layer.getClientRects = () => [{}];
  layer.style.visibility = 'hidden';
  c.getComputedStyle = (e) => ({ visibility: e.style.visibility || 'visible' });
  run(500);
  assert.equal(yielded(), false, 'a visibility-hidden panel must not hide the pet');
  layer.style.visibility = 'visible'; run(500);
  assert.equal(yielded(), true, 'reopening that same panel hides the pet again');
  pet.stop(); W.mount(stage, { key: 'pet:https://x.test/2', data: P.view({ wander: false }), t: (k) => k, save: async () => ({ ok: true }) });
  assert.equal(yielded(), false, 'another pet, at home: nothing held');
  const before = asked.length; run(5000);
  assert.equal(asked.length, before, 'at home it does not look');
  const css = fs.readFileSync(path.join(__dirname, '../../extension/core/page/apps.css'), 'utf8');
  assert.match(css, /html:is\(\[data-gz-yield\],\[data-gz-settings\]\) \.gz-game-world,\nhtml:is\(\[data-gz-yield\],\[data-gz-settings\]\) \.gz-game-home\{visibility:hidden!important\}/);
});

test("out wandering, the pet stops looking for open panels while the tab is hidden, and looks again once it is shown", () => {
  const doc = { activeElement: null, hidden: false, visibilityState: 'visible', location: { pathname: '/ultra/stream' } }, timers = new Map(), heard = [];
  let next = 0, clock = 100000;
  const make = (tag) => new El(tag, doc);
  doc.root = make('html'); doc.head = make('head'); doc.body = make('body'); doc.root.append(doc.head, doc.body);
  let asked = 0;
  Object.assign(doc, { documentElement: doc.root, scrollingElement: doc.root, createElement: make, querySelectorAll: (s) => { if (s.includes('.bb-offcanvas-panel')) asked++; return []; },
    querySelector: () => null, elementsFromPoint: () => [], addEventListener: (type, f) => heard.push([type, f]), removeEventListener() {} });
  const stage = make('div'); stage.box = { left: 20, top: 20, width: 300, height: 200 }; doc.body.append(stage);
  const c = { document: doc, console, Math, Date, Object, Array, Number, String, Map, Set, WeakMap, Promise, JSON, Error, RegExp, Infinity, NaN, isFinite, parseFloat,
    GZ_PET: P, GZ_PET_BRAIN: require('../../extension/pet/petbrain.js'), GZ_PET_PHYSICS: require('../../extension/pet/petphysics.js'),
    GZ_WIDGETS_UI: { avatar: () => ({ play() {}, sleep() {}, wake() {}, stop() {} }) },
    location: { pathname: '/ultra/stream' }, innerWidth: 1000, innerHeight: 700, scrollX: 0, scrollY: 0,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), MutationObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } }, getComputedStyle: () => ({}),
    performance: { now: () => clock }, setTimeout: (f, ms) => { timers.set(++next, { f, at: clock + ms }); return next; }, clearTimeout: (id) => timers.delete(id),
    addEventListener() {}, removeEventListener() {},
    chrome: { runtime: { id: 'glaze', getURL: (p) => `chrome-extension://x/${p}` }, storage: { local: { get: (k, cb) => cb({}) }, onChanged: { addListener() {}, removeListener() {} } } } };
  c.window = c; c.globalThis = c; vm.createContext(c);
  const W = vm.runInContext(fs.readFileSync(path.join(__dirname, '../../extension/pet/page/petworld.js'), 'utf8'), c);
  const run = (ms) => { const end = clock + ms; while (timers.size) { const [id, t] = [...timers].sort((a, b) => a[1].at - b[1].at)[0]; if (t.at > end) break; timers.delete(id); clock = Math.max(clock, t.at); t.f(); } clock = Math.max(clock, end); };
  W.mount(stage, { key: 'pet:https://x.test/1', data: P.view({ wander: true, earned: { 'work:assignment:1': 20 } }), t: (k) => k, save: async () => ({ ok: true }) });
  run(1000);
  assert.ok(asked > 0, 'it looks while shown');
  doc.hidden = true; doc.visibilityState = 'hidden';
  for (const [type, f] of heard) if (type === 'visibilitychange') f({ type });
  run(500); const before = asked;
  run(60000);
  assert.equal(asked, before, 'no look while hidden');
  doc.hidden = false; doc.visibilityState = 'visible';
  for (const [type, f] of heard) if (type === 'visibilitychange') f({ type });
  run(1000);
  assert.ok(asked > before, 'it looks again once shown');
});
