// What diagnostics/page.js reads of a school page: Glaze's marks and parts, its own frames, and an outline with no text.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../extension/diagnostics/page.js');

const node = (tagName, { id = '', cls = [], attrs = {}, src, kids = [], text = '' } = {}) => ({
  tagName, id, src, textContent: text, children: kids, classList: cls,
  getAttribute: (a) => attrs[a] ?? null, getAttributeNames: () => Object.keys(attrs),
});
const all = (n) => [n, ...n.children.flatMap(all)];

test('the outline is tags, ids, classes and roles, never text, scripts or an svg\'s insides', () => {
  const body = node('BODY', { kids: [
    node('DIV', { id: 'gz-root', cls: ['gz-w', 'card'], attrs: { role: 'region' }, text: 'Organic Chemistry', kids: [node('SPAN', { text: 'Grade 87' })] }),
    node('SCRIPT', { text: 'var secret' }),
    node('svg', { kids: [node('path')] }),
  ] });
  const o = P.outline(body);
  assert.deepEqual(o.tree, ['body', '', '', '', [['div', 'gz-root', 'gz-w card', 'region', [['span', '', '', '', []]]], ['svg', '', '', '', []]]]);
  assert.ok(!JSON.stringify(o).includes('Organic') && !JSON.stringify(o).includes('87') && !JSON.stringify(o).includes('secret'));
});

test('Glaze\'s marks, parts and frames on the page, counted', () => {
  globalThis.chrome = { runtime: { getURL: (file) => 'chrome-extension://abc/' + file } };
  globalThis.location = { href: 'https://x.instructure.com/courses/1' };
  try {
    const root = node('HTML', { attrs: { 'data-gz-dark': '', lang: 'en' }, kids: [
      node('NAV', { id: 'gz-navbar-main', attrs: { 'data-gz-navbar': '1' } }),
      node('DIV', { cls: ['gz-w-tile', 'other'], attrs: { 'data-gz-navbar': '' } }),
      node('IFRAME', { src: 'chrome-extension://abc/writer.html?pass=1' }),
      node('IFRAME', { src: 'chrome-extension://other/writer.html' }),
      node('IFRAME', { src: 'https://lti.example/tool' }),
    ] });
    const doc = { documentElement: root, querySelectorAll: () => all(root) };
    assert.deepEqual(P.glaze(doc), { marks: { 'data-gz-dark': 1, 'data-gz-navbar': 2 }, parts: { 'gz-navbar': 1, 'gz-w': 1 }, frames: { 'writer.html': 1 }, root: ['data-gz-dark'] });
  } finally { delete globalThis.location; delete globalThis.chrome; }
});


test('page metadata keeps student identifiers out of the outline, marks and extension frame names', () => {
  const privateName = 'personal-lab-journal';
  const root = node('BODY', { attrs: { ['data-gz-' + privateName]: '' }, kids: [
    node('CUSTOM-' + privateName.toUpperCase(), { id: 'Personal Lab Journal', cls: ['personal.lab@journal', '1personal', 'p'.repeat(49)], attrs: { role: privateName } }),
    node('IFRAME', { src: 'chrome-extension://other/' + privateName + '.html' }),
  ] });
  const doc = { documentElement: root, querySelectorAll: () => all(root) };
  assert.doesNotMatch(JSON.stringify([P.outline(root), P.glaze(doc)]), /personal|ppp/i);
});

test('the outline keeps ids and classes that look like code, each run of digits as #', () => {
  const body = node('BODY', { kids: [
    node('DIV', { id: 'course-_29341_1', cls: ['base-grades-course-tile', 'ng-scope', 'col_12', 'x'.repeat(48), 'y'.repeat(49), 'é-class', 'a b'] }),
  ] });
  assert.deepEqual(P.outline(body).tree[4][0].slice(1, 3), ['course-_#_#', `base-grades-course-tile ng-scope col_# ${'x'.repeat(48)}`]);
});


test('outline cut reports depth truncation and counts only exported nodes', () => {
  let body = node('DIV');
  for (let i = 0; i < 50; i++) body = node('DIV', { kids: [body] });
  assert.equal(P.outline(body).cut, true);
  assert.equal(P.outline(node('BODY', { kids: [node('SCRIPT'), node('P')] })).nodes, 2);
});


test('a form control named id cannot interrupt layout collection', () => {
  const root = node('HTML', { kids: [node('FORM', { id: node('INPUT') })] });
  assert.deepEqual(P.glaze({ documentElement: root, querySelectorAll: () => all(root) }).parts, {});
  assert.equal(P.outline(root).tree[4][0][0], 'form');
});

test('read() carries the features\' state registered in this frame', () => {
  globalThis.chrome = { runtime: { getURL: (file) => 'chrome-extension://abc/' + file } };
  globalThis.location = { href: 'https://x.instructure.com/courses/1' };
  const root = node('HTML', { kids: [node('BODY')] });
  Object.assign(globalThis, { window: {}, innerWidth: 800, innerHeight: 600, matchMedia: () => ({ matches: false }),
    document: { documentElement: root, body: root.children[0], querySelectorAll: () => all(root) }, GZ_DIAG: { states: () => ({ coursetabs: { frames: [] } }) } });
  globalThis.window.top = globalThis.window;
  try {
    assert.deepEqual(P.read(false).state, { coursetabs: { frames: [] } });
    delete globalThis.GZ_DIAG;
    assert.equal(P.read(false).state, undefined, 'no capture, no state');
  } finally { for (const k of ['location', 'chrome', 'window', 'innerWidth', 'innerHeight', 'matchMedia', 'document', 'GZ_DIAG']) delete globalThis[k]; }
});

test('reinjecting the report reader replaces a previously loaded outline policy', () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const root = node('DIV', { id: 'Jane Doe', cls: ['ng-scope'] });
  const ctx = vm.createContext({ GZ_DIAG_PAGE: { outline: el => ({ tree: [el.tagName, el.id] }) } });
  vm.runInContext(fs.readFileSync(require.resolve('../../extension/diagnostics/page.js'), 'utf8'), ctx);
  const tree = ctx.GZ_DIAG_PAGE.outline(root).tree;
  assert.equal(tree[1], '');
  assert.equal(tree[2], 'ng-scope');
});

// What a report says of the page's speed (page.perf): read only when a report is built, every source feature-detected.
const pageIn = (o = {}) => {
  const fs = require('node:fs'), vm = require('node:vm');
  const BASE = 'chrome-extension://abc/';
  const entries = {
    navigation: [{ responseStart: 212.46, domContentLoadedEventEnd: 1803.2, loadEventEnd: 2650.9, type: 'navigate' }],
    resource: [
      { name: BASE + 'looks/scene.js?r=doc-1', initiatorType: 'other', duration: 40.04, encodedBodySize: 0, transferSize: 0 },
      { name: BASE + 'vendor/three.js?r=doc-1', initiatorType: 'other', duration: 300.5, encodedBodySize: 0 },
      { name: BASE + 'vendor/three.js?r=doc-2', initiatorType: 'other', duration: 280.25, encodedBodySize: 0 },
      { name: BASE + 'looks/scene-host.js', initiatorType: 'script', duration: 3, encodedBodySize: 900 },
      { name: 'https://x.instructure.com/student-name/app.js?token=abc', initiatorType: 'script', duration: 900 },
      { name: 'chrome-extension://other/vendor/three.js', initiatorType: 'script', duration: 5 },
    ],
    ...o.entries,
  };
  const observers = [];
  class PerformanceObserver {
    static supportedEntryTypes = o.types || ['longtask', 'long-animation-frame', 'event', 'resource', 'navigation'];
    constructor(cb) { this.cb = cb; this.held = []; observers.push(this); }
    observe({ type, buffered }) { this.type = type; if (buffered) this.held.push(...((o.buffered || {})[type] || [])); }
    takeRecords() { const r = this.held; this.held = []; return r; }
    disconnect() { this.off = true; }
  }
  const frames = [], timers = new Map(), listeners = new Map();
  let id = 0;
  let now = 5000;
  const ctx = vm.createContext({
    chrome: { runtime: { getURL: (f) => BASE + f, getManifest: () => require('../../extension/manifest.json') } }, location: { href: 'https://x.instructure.com/courses/1' },
    window: {}, innerWidth: 800, innerHeight: 600, matchMedia: () => ({ matches: false }),
    document: { visibilityState: o.hidden ? 'hidden' : 'visible', documentElement: node('HTML'), body: node('BODY'), querySelectorAll: () => Array(1234).fill(node('DIV')),
      addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name),
    },
    performance: { now: () => now, getEntriesByType: (t) => entries[t] || [] },
    ...(o.noObserver ? {} : { PerformanceObserver }),
    requestAnimationFrame: (f) => { frames.push(f); return f; }, cancelAnimationFrame(f) { const i = frames.indexOf(f); if (i >= 0) frames.splice(i, 1); },
    setTimeout: (fn) => { timers.set(++id, fn); return id; }, clearTimeout: (id) => timers.delete(id),
    ...(o.globals || {}),
  });
  ctx.window.top = o.child ? {} : ctx.window;
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(require.resolve('../../extension/diagnostics/page.js'), 'utf8'), ctx);
  // Run the animation frames queued so far, each `gap` ms after the last.
  const tick = (gaps) => { for (const gap of gaps) { const f = frames.shift(); if (!f) return; now += gap; f(now); } };
  return { P: ctx.GZ_DIAG_PAGE, ctx, observers, tick, frames, timers, listeners, plain: (v) => JSON.parse(JSON.stringify(v)) };
};

test('perf: navigation timing, the element count and Glaze\'s own files by package path, a repeated file counted', () => {
  const { P, plain } = pageIn();
  const p = plain(P.read(false, ['looks/scene-host.js']).perf);
  assert.deepEqual(p.nav, { ttfb: 212, dcl: 1803, load: 2651, type: 'navigate' });
  assert.equal(p.dom, 1234);
  assert.equal(p.age, 5000);
  assert.deepEqual(p.glaze.files.map((f) => [f.path, f.n, f.q]), [['vendor/three.js', 2, 2], ['looks/scene.js', 1, 1], ['looks/scene-host.js', 1, 0]]);
  const three = p.glaze.files[0];
  assert.deepEqual([three.ms, three.max, three.as], [580.8, 300.5, 'other']);
  assert.equal(p.glaze.files[2].bytes, 900);
  assert.deepEqual([p.glaze.n, p.glaze.ms], [4, 623.8]);
  assert.doesNotMatch(JSON.stringify(p), /student-name|token|doc-1|other\/vendor|instructure/);
});

test('perf: long tasks, long animation frames (Glaze\'s scripts apart) and slow events, only where the browser has them', () => {
  const BASE = 'chrome-extension://abc/';
  const buffered = {
    longtask: [{ duration: 60 }, { duration: 120 }, { duration: 51 }],
    'long-animation-frame': [
      { duration: 90, blockingDuration: 40, scripts: [{ sourceURL: BASE + 'content/content.js', duration: 30 }, { sourceURL: 'https://x.instructure.com/app.js', duration: 50 }] },
      { duration: 200, blockingDuration: 150, scripts: [{ sourceURL: BASE + 'vendor/three.js?r=doc-1', duration: 120 }] },
    ],
    event: [{ duration: 112, interactionId: 4 }, { duration: 104, interactionId: 0 }],
  };
  const { P, observers, plain } = pageIn({ buffered });
  const p = plain(P.read(false).perf);
  assert.deepEqual(p.longtask, { n: 3, max: 120, p95: 120, total: 231 });
  assert.deepEqual(p.loaf, { n: 2, max: 200, p95: 200, total: 290, blocking: 190, scripts: { glaze: 150, page: 50, unattributed: 0 }, glaze: { 'vendor/three.js': 120, 'content/content.js': 30 } });
  assert.deepEqual(p.event, { n: 2, max: 112, p95: 112, total: 216, interactions: 1 });
  assert.ok(observers.every((ob) => ob.off), 'every observer is disconnected once read');

  const webkit = pageIn({ buffered, types: ['event', 'resource', 'navigation'] });
  const w = webkit.plain(webkit.P.read(false).perf);
  assert.equal(w.longtask, undefined); assert.equal(w.loaf, undefined);
  assert.equal(w.event.n, 2);
  const none = pageIn({ buffered, noObserver: true });
  const x = none.plain(none.P.read(false).perf);
  assert.deepEqual([x.longtask, x.loaf, x.event, x.dom], [undefined, undefined, undefined, 1234]);
});

test('perf: a second of animation frames sampled only while the page is visible', () => {
  const seen = pageIn();
  assert.equal(seen.P.sample(), 'sampling');
  seen.tick([0, 16, 17, 16, 50, 16, 17, 16, 33, 900]);
  const f = seen.plain(seen.P.read(false).perf.frames);
  assert.deepEqual(f, { n: 9, p50: 17, p95: 900, max: 900, ms: 1081 }, 'the hitch that ends the second counts');
  assert.equal(seen.frames.length, 0, 'it stops after a second');

  const hidden = pageIn({ hidden: true });
  assert.equal(hidden.P.sample(), 'hidden');
  assert.deepEqual(hidden.plain(hidden.P.read(false).perf.frames), { hidden: true });
  assert.equal(hidden.frames.length, 0);
  assert.equal(pageIn().P.read(false).perf.frames, undefined, 'no sample, no frames');
});

test('perf: where the browser lists none of Glaze\'s files or scripts, the report says so rather than a zero', () => {
  const buffered = { 'long-animation-frame': [{ duration: 300, blockingDuration: 250, scripts: [{ sourceURL: '', duration: 200 }, { sourceURL: 'https://x.instructure.com/app.js', duration: 40 }] }] };
  const { P, plain } = pageIn({ buffered, entries: { resource: [{ name: 'https://x.instructure.com/app.js', duration: 9 }] } });
  const p = plain(P.read(false).perf);
  assert.equal(p.glaze, undefined, 'no files listed: none claimed');
  assert.deepEqual(p.loaf.scripts, { glaze: 0, page: 40, unattributed: 200 });
  assert.equal(p.loaf.glaze, undefined);
  const bare = pageIn({ buffered: { 'long-animation-frame': [{ duration: 300, blockingDuration: 250, scripts: [] }] } });
  assert.equal(bare.plain(bare.P.read(false).perf).loaf.scripts, undefined, 'no script named at all: no split claimed');
});

test('only a top or Glaze frame starts performance collection', () => {
  const child = pageIn({ child: true });
  child.P.sample();
  assert.equal(child.P.read(false).perf, undefined);
  assert.deepEqual([child.observers.length, child.frames.length, child.timers.size], [0, 0, 0]);
});

test('a partial sample is stopped on read and a late frame cannot outlive the report', () => {
  const p = pageIn();
  p.P.sample();
  p.tick([0, 30]);
  const frames = p.P.read(false).perf.frames;
  assert.deepEqual([frames.n, frames.ms, frames.partial], [1, 30, true]);
  assert.equal(p.frames.length, 0);
  assert.equal(p.timers.size, 0);
  assert.ok(p.observers.every(ob => ob.off));
});

test('hiding a sampled page excludes its background interval', () => {
  const p = pageIn();
  p.P.sample(); p.tick([0, 16]);
  p.ctx.document.visibilityState = 'hidden';
  p.listeners.get('visibilitychange')?.();
  p.ctx.document.visibilityState = 'visible';
  p.tick([5000]);
  assert.deepEqual(p.plain(p.P.read(false).perf.frames), { hidden: true });
});

test('an abandoned or interrupted report releases every observer and animation callback', () => {
  for (const broken of [false, true]) {
    const p = pageIn();
    p.P.sample();
    if (broken) {
      p.ctx.performance.now = () => { throw Error('document gone'); };
      assert.equal(p.P.read(false).perf.error, 'unread');
    } else {
      for (const fn of [...p.timers.values()]) fn();
    }
    assert.ok(p.observers.every(ob => ob.off), 'all observers released');
    assert.equal(p.frames.length, 0);
  }
});

test('a visible frame without animation timing does not report itself hidden', () => {
  const p = pageIn({ globals: { requestAnimationFrame: undefined } });
  p.P.sample();
  assert.equal(p.P.read(false).perf.frames, undefined);
});

test('only known package paths and initiator types enter speed data, and fragments are not queries', () => {
  const own = 'chrome-extension://abc/';
  const file = 'looks/scene.js', privateFile = 'looks/private-seminar.js';
  const resource = [file + '?v=1#a', file + '?v=1#b', file + '#c', privateFile, 'fonts/private-seminar.woff2']
    .map(path => ({ name: own + path, duration: 10, initiatorType: 'private-seminar' }));
  const scripts = [own + privateFile, 'moz-extension://other/tool.js', own + file, 'https://school.example/app.js']
    .map(sourceURL => ({ sourceURL, duration: 5 }));
  const p = pageIn({ entries: { resource }, buffered: { 'long-animation-frame': [{ duration: 80, scripts }] } });
  const perf = p.plain(p.P.read(false).perf);
  assert.doesNotMatch(JSON.stringify(perf), /private-seminar|moz-extension|school.example/);
  assert.deepEqual(perf.glaze.files.map(f => [f.path, f.n, f.q]), [[file, 3, 1]]);
  assert.deepEqual(perf.loaf.glaze, { [file]: 5 });
  assert.deepEqual(perf.loaf.scripts, { glaze: 5, page: 5, unattributed: 10 });
});

test('unfinished navigation milestones are absent until the browser records them', () => {
  const p = pageIn({ entries: { navigation: [{ responseStart: 20, domContentLoadedEventEnd: 0, loadEventEnd: 0, type: 'navigate' }] } });
  assert.deepEqual(p.plain(p.P.read(false).perf.nav), { ttfb: 20, type: 'navigate' });
});

test('the mark scan supplies the DOM count in a single document traversal', () => {
  const p = pageIn(), doc = p.ctx.document;
  let scans = 0;
  doc.querySelectorAll = () => { scans++; return [doc.documentElement, doc.body]; };
  doc.getElementsByTagName = () => { throw Error('second traversal'); };
  assert.equal(p.P.read(false).perf.dom, 2);
  assert.equal(scans, 1);
});
