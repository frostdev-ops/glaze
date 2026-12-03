// The Canvas grades extras as they behave on a page (planner/page/grades.js, and content-canvas.js' card grades), run in a VM
// on a small stand-in for the DOM and chrome.storage, with Canvas's answers from the local Canvas fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const I = require('../../extension/core/i18n.js');
const live = require('../fixtures/canvas-grades.json');

const root = path.join(__dirname, '../../extension');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

// ---- a DOM stand-in: elements, a tree, events, and the few selectors the code uses ----
const matches = (el, sel) => sel.split(',').some((one) => {
  const s = one.trim();
  const m = s.match(/^([a-z]+)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:(\*?=)"([^"]*)")?\])?$/i);
  if (!m) throw new Error(`selector the stand-in can't read: ${s}`);
  const [, tag, classes, attr, op, value] = m;
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  const own = String(el.className || '').split(/\s+/);
  if (classes && !classes.slice(1).split('.').every((c) => own.includes(c))) return false;
  if (attr) {
    // An attribute, or the property a real element reflects it as (type, value).
    const v = attr.startsWith('data-') ? el.dataset[attr.slice(5)] : el.getAttribute(attr) ?? (typeof el[attr] === 'string' ? el[attr] : null);
    if (v == null || (op && (op === '=' ? v !== value : !v.includes(value)))) return false;
  }
  return true;
});
class El {
  constructor(tag, doc) { Object.assign(this, { tagName: tag.toUpperCase(), doc, children: [], parentNode: null, dataset: {}, attrs: {}, on: {}, style: { display: '' }, own: '', className: '', id: '' }); }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { for (const c of [...this.children]) c.remove(); this.own = String(v); }
  append(...kids) {
    for (const k of kids) {
      if (k === '' || k == null) continue;
      const n = typeof k === 'string' ? Object.assign(new El('#text', this.doc), { own: k }) : k;
      n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  replaceChildren(...kids) { for (const c of [...this.children]) c.remove(); this.own = ''; this.append(...kids); }
  remove() { const p = this.parentNode; if (p) { p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; } }
  before(n) { n.remove(); const p = this.parentNode; p.children.splice(p.children.indexOf(this), 0, n); n.parentNode = p; }
  after(n) { n.remove(); const p = this.parentNode; p.children.splice(p.children.indexOf(this) + 1, 0, n); n.parentNode = p; }
  get nextElementSibling() { const p = this.parentNode; return (p && p.children[p.children.indexOf(this) + 1]) || null; }
  get previousElementSibling() { const p = this.parentNode; return (p && p.children[p.children.indexOf(this) - 1]) || null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.doc.body; }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(type, f) { (this.on[type] ||= []).push(f); }
  fire(type, isTrusted = true) { for (const f of this.on[type] || []) f({ type, isTrusted, target: this, preventDefault() {} }); }
  focus() { this.doc.activeElement = this; }
  all(pred, out = []) { for (const c of this.children) { if (c.tagName !== '#TEXT' && pred(c)) out.push(c); c.all(pred, out); } return out; }
  querySelectorAll(sel) { return this.all((e) => matches(e, sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) { for (let n = this; n && n !== this.doc.body; n = n.parentNode) if (matches(n, sel)) return n; return null; }
  showModal() { this.open = true; }
  close() { this.open = false; this.fire('close'); }
}
const page = () => {
  const doc = { activeElement: null, hidden: false };
  doc.documentElement = new El('html', doc);
  doc.addEventListener = (type, f) => doc.documentElement.addEventListener(type, f);
  doc.body = new El('body', doc);
  doc.createElement = (tag) => new El(tag, doc);
  doc.getElementById = (id) => doc.body.all((e) => e.id === id)[0] || null;
  doc.querySelector = (sel) => doc.body.querySelector(sel);
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  return doc;
};
const el = (doc, tag, props = {}, ...kids) => { const e = Object.assign(doc.createElement(tag), props); e.append(...kids); return e; };
const find = (root, pred) => root.all(pred)[0];
const byText = (root, text) => find(root, (e) => e.tagName === 'BUTTON' && e.textContent === text);

// chrome.storage.local shared by every tab and the service worker, with change events. A tab's view of it answers
// on the next turn, or, while that tab is held, when the test lets it; it reads when asked, as Chrome does.
const shared = (init = {}) => {
  const data = structuredClone(init);
  const listeners = [];
  const tell = (ch) => { if (Object.keys(ch).length) for (const f of listeners) f(ch, 'local'); };
  const pick = (keys) => Object.fromEntries((keys == null ? Object.keys(data) : [].concat(keys)).filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
  const set = (patch) => { const ch = {}; for (const [k, v] of Object.entries(patch)) { ch[k] = { oldValue: data[k], newValue: structuredClone(v) }; data[k] = structuredClone(v); } tell(ch); };
  const remove = (keys) => { const ch = {}; for (const k of [].concat(keys)) if (k in data) { ch[k] = { oldValue: data[k] }; delete data[k]; } tell(ch); };
  // The worker's writes fail for keys in `fail` (a full disk, a quota), as Chrome's reject.
  const fail = new Set();
  const worker = {
    get: (k) => Promise.resolve(pick(k)),
    set: (p) => (Object.keys(p).some((k) => fail.has(k)) ? Promise.reject(new Error('QUOTA_BYTES')) : (set(p), Promise.resolve())),
    remove: (k) => { remove(k); return Promise.resolve(); },
  };
  const tab = (held) => ({
    get: (k, cb) => { const v = pick(k); const run = () => cb(v); if (held.on) held.queue.push(run); else Promise.resolve().then(run); },
    set: (p, cb) => { set(p); cb?.(); },
    remove: (k, cb) => { remove(k); cb?.(); },
  });
  return { data, listeners, worker, tab, fail };
};
// The service worker (background/background.js) on that storage, answering messages as Chrome would.
const WORKER_ID = 'glaze-test-id';
const serviceWorker = (store) => {
  const listeners = [];
  const none = { addListener() {} };
  const empty = { get: () => Promise.resolve({}), set: () => Promise.resolve(), remove: () => Promise.resolve() };
  const ctx = vm.createContext({
    URL, console, setTimeout, clearTimeout, TextEncoder,
    importScripts: (...files) => { for (const f of files) vm.runInContext(read(path.join('background', f)), ctx); },
    chrome: {
      runtime: { id: WORKER_ID, getURL: (p = '') => `chrome-extension://${WORKER_ID}/${p}`, getManifest: () => require('../../extension/manifest.json'), onMessage: { addListener: (f) => listeners.push(f) }, onInstalled: none, onStartup: none, onConnect: none },
      storage: { local: store.worker, sync: empty, onChanged: { addListener: (f) => store.listeners.push(f) } },
      scripting: { executeScript: () => Promise.resolve([]) },
    },
  });
  vm.runInContext(read('background/background.js'), ctx);
  return (m, sender) => new Promise((resolve) => {
    let waits = false;
    for (const f of listeners) if (f(m, sender, (r) => resolve(r === undefined ? r : JSON.parse(JSON.stringify(r)))) === true) waits = true;
    if (!waits) resolve(undefined);
  });
};

// BIO 1100 from the local Canvas: its course-list row (Canvas's totals, the student) and its assignment groups.
const BIO = live.courses.find((c) => c.course.course_code === 'BIO 1100');
const ORIGIN = 'https://school.instructure.com';
const KEY = `whatIf:${ORIGIN}:3`;
const row = (more = {}) => ({ ...BIO.course, id: String(BIO.course.id), name: 'Introduction to Biology', enrollments: [{ type: 'student', user_id: '3', ...BIO.course.enrollment }], ...more });

// planner/page/grades.js on a course's Grades page in one tab, with Canvas's answers held until the test lets them through.
// Tabs share `store` and its service worker; `held.on` holds this tab's storage reads and messages (a slow tab).
const gradesPage = ({ store = shared(), list = [row()], search = '', groups = BIO.groups, capi = () => Promise.resolve(null), tab = 1 } = {}) => {
  const doc = page();
  doc.body.append(el(doc, 'div', { id: 'assignments' }, el(doc, 'table', { id: 'grades_summary' })));
  const state = { on: true, settings: { enabled: true, enhance: { calc: true, gpa: false } }, fetches: [] };
  const held = { on: false, queue: [] };
  store.send ||= serviceWorker(store);
  const sender = { id: WORKER_ID, tab: { id: tab }, frameId: 0, url: `${ORIGIN}/courses/${BIO.course.id}/grades` };
  const sendMessage = (m) => new Promise((resolve) => { const run = () => store.send(m, sender).then(resolve); if (held.on) held.queue.push(run); else run(); });
  const fetch = () => new Promise((resolve, reject) => state.fetches.push({
    ok: () => resolve({ ok: true, text: async () => JSON.stringify(groups), headers: { get: () => '' } }),
    fail: () => resolve({ ok: false, status: 503 }),
    drop: () => reject(new Error('offline')),
  }));
  const chrome = { runtime: { sendMessage }, storage: { local: store.tab(held), sync: shared().tab({}), onChanged: { addListener: (f) => store.listeners.push(f) } } };
  const ctx = vm.createContext({
    document: doc, location: { pathname: `/courses/${BIO.course.id}/grades`, search, origin: ORIGIN },
    CSS: { escape: (s) => s }, queueMicrotask, URLSearchParams, URL, Intl, fetch, GZ_I18N: I, chrome,
    GZ_CTX: {
      t: (k, v) => I.t(k, v, 'en'), locale: () => 'en', capi, canvasCourses: () => Promise.resolve(list), canvasCourseId: () => String(BIO.course.id),
      need: (f, ready) => (ready() ? Promise.resolve() : Promise.reject(new Error('not loaded'))), settings: () => state.settings, on: () => state.on,
    },
  });
  vm.runInContext(read('planner/gradecalc.js'), ctx);
  vm.runInContext(read('planner/page/grades.js'), ctx);
  const release = () => { held.on = false; while (held.queue.length) held.queue.shift()(); };
  return { doc, state, store, held, release, UI: ctx.GZ_GRADES_UI, box: () => doc.getElementById('gz-calc') };
};
const ready = async (p) => { p.UI.render(); await settle(); if (p.state.fetches.length) p.state.fetches.shift().ok(); await settle(); if (!p.box().open) await open(p); if (p.state.fetches.length) p.state.fetches.shift().ok(); await settle(); };
const open = async (p) => { const b = p.box(); b.open = true; b.fire('toggle'); await settle(); };
// Each figure as shown, without the change beside "With your changes".
const totals = (p) => p.box().all((e) => e.tagName === 'DD').map((d) => (d.children.find((c) => c.tagName === 'B') || d).textContent);
const delta = (p) => find(p.box(), (e) => e.className === 'gz-calc-delta')?.textContent ?? null;
const scoreOf = (p, id) => find(p.box(), (e) => e.dataset.f === `s:${id}`);

test('nothing is drawn by work that finishes after Glaze was switched off', async () => {
  const p = gradesPage({ store: shared({ [KEY]: { [BIO.course.id]: { s: {}, h: [], p: [], c: 70 } } }) });
  p.UI.render();
  await settle();
  assert.ok(p.box(), 'the calculator is there while the course loads');
  // Switched off: content.js's disable() takes the box away; then Canvas answers.
  p.state.on = false;
  p.box().remove();
  p.state.fetches.shift().ok();
  await settle();
  assert.equal(p.box(), null);
  p.UI.render();
  assert.equal(p.box(), null, 'nor by a later pass');
  p.state.on = true;
  p.state.settings = { ...p.state.settings, enabled: false };
  p.UI.render();
  assert.equal(p.box(), null, 'the theme switched off counts too');
});

test('two tabs: a change still on its way from one tab doesn’t bring back what Clear all in another removed', async () => {
  const store = shared({ [KEY]: { [BIO.course.id]: { s: {}, h: [], p: [], c: 70, at: 1 }, 26: { s: {}, h: [], p: [], c: 80, at: 1 } } });
  const a = gradesPage({ store, tab: 1 });
  const b = gradesPage({ store, tab: 2 });
  await ready(a);
  await ready(b);
  assert.deepEqual(totals(a), ['83.85%', '83.85%', '21.92%']);
  // Tab A is slow: its storage and its messages wait. A score typed there, then Clear all in tab B.
  a.held.on = true;
  const score = find(a.box(), (e) => e.dataset.f === 's:175');
  score.value = '90';
  score.fire('input');
  await settle();
  assert.equal(totals(a)[1], '86%');
  byText(b.box(), 'Clear all courses').fire('click');
  await settle(10);
  a.release();
  await settle(10);
  assert.equal(store.data[KEY], undefined, 'no course comes back');
  assert.deepEqual(totals(a), ['83.85%', '83.85%', '21.92%'], 'and tab A shows the clear too');
  // A change made after the clear is kept.
  const again = find(a.box(), (e) => e.dataset.f === 's:175');
  again.value = '80';
  again.fire('input');
  await settle(10);
  assert.deepEqual(store.data[KEY][BIO.course.id].s['175'].slice(0, 2), [80, null]);
});

test('a Clear all that can’t be recorded clears nothing and says so; one that was can’t be undone by an earlier edit after a restart', async () => {
  const store = shared({ [KEY]: { [BIO.course.id]: { s: { 175: [90, null] }, h: [], p: [], c: 70, at: 1 } } });
  store.fail.add('whatIfCleared');
  const p = gradesPage({ store });
  await ready(p);
  assert.equal(totals(p)[1], '86%');
  byText(p.box(), 'Clear all courses').fire('click');
  await settle(10);
  assert.match(p.box().textContent, /Not cleared\. Try again in a moment\./);
  assert.equal(totals(p)[1], '86%', 'still shown');
  assert.deepEqual(store.data[KEY][BIO.course.id].s, { 175: [90, null] }, 'and still stored');
  assert.equal(store.data.whatIfCleared, undefined);
  // Recorded this time. Then the worker restarts and an edit made before the clear arrives.
  store.fail.clear();
  byText(p.box(), 'Clear all courses').fire('click');
  await settle(10);
  assert.equal(store.data[KEY], undefined);
  assert.doesNotMatch(p.box().textContent, /Not cleared/);
  const restarted = serviceWorker(store);
  const sender = { id: WORKER_ID, tab: { id: 9 }, frameId: 0, url: `${ORIGIN}/courses/${BIO.course.id}/grades` };
  assert.deepEqual(await restarted({ type: 'glaze:whatif', op: 'course', key: KEY, cid: String(BIO.course.id), rec: { s: { 175: [90, null] }, h: [], p: [] }, at: 2 }, sender), { ok: true });
  assert.equal(store.data[KEY], undefined, 'nothing comes back');
});

test('a page may change only its own Canvas site’s what-if records', async () => {
  const store = shared();
  const send = serviceWorker(store);
  const from = (url) => ({ id: WORKER_ID, tab: { id: 3 }, frameId: 0, url });
  const op = (key) => ({ type: 'glaze:whatif', op: 'grade', key, cid: '25', c: 90, at: Date.now() });
  assert.deepEqual(await send(op(`whatIf:${ORIGIN}:3`), from(`${ORIGIN}/`)), { ok: true });
  assert.deepEqual(await send(op('whatIf:https://other.instructure.com:3'), from(`${ORIGIN}/`)), { ok: false, error: 'sender' });
  assert.deepEqual(await send(op(`whatIf:${ORIGIN}:3`), from('https://example.com/')), { ok: false, error: 'sender' });
  assert.deepEqual(await send({ ...op(`whatIf:${ORIGIN}:3`), op: 'everything' }, from(`${ORIGIN}/`)), { ok: false, error: 'sender' });
  assert.deepEqual(Object.keys(store.data), [`whatIf:${ORIGIN}:3`]);
});

// Syllabus import (planner/page/syllabus.js) keeps what a syllabus said through the same worker ('glaze:syllabus').
test('a page keeps or deletes only its own Canvas site’s syllabus records, and only what planner/syllabus.js allows', async () => {
  const store = shared();
  const send = serviceWorker(store);
  const from = (url) => ({ id: WORKER_ID, tab: { id: 3 }, frameId: 0, url });
  const key = `syllabus:${ORIGIN}/3/25`;
  const rec = { prof: { name: 'Dr. Okafor', email: 'a@b.edu' }, weights: [{ name: 'Labs', weight: 40 }], html: '<b>', scale: [['A', 93]] };
  const kept = await send({ type: 'glaze:syllabus', key, rec, at: 10 }, from(`${ORIGIN}/courses/25`));
  assert.equal(kept.ok, true);
  assert.deepEqual(store.data[key], kept.rec);
  assert.equal(store.data[key].html, undefined, 'tidied');
  assert.deepEqual(await send({ type: 'glaze:syllabus', key: 'syllabus:https://other.instructure.com/3/25', rec, at: 11 }, from(`${ORIGIN}/`)), { ok: false, error: 'sender' });
  assert.deepEqual(await send({ type: 'glaze:syllabus', key, rec, at: 12 }, from('https://example.com/')), { ok: false, error: 'sender' });
  assert.deepEqual(await send({ type: 'glaze:syllabus', key, rec: { prof: {} }, at: 13 }, from(`${ORIGIN}/`)), { ok: false, error: 'bad' });
  assert.equal((await send({ type: 'glaze:syllabus', key, rec: null, at: 14 }, from(`${ORIGIN}/`))).ok, true);
  assert.deepEqual(store.data, { [key]: { deleted: 14 } }, 'only the time of the delete is left');
});

test('the what-if calculator shows the syllabus\'s weights as a note, and still counts Canvas\'s', async () => {
  const sylKey = `syllabus:${ORIGIN}/3/${BIO.course.id}`;
  const plain = gradesPage();
  await ready(plain);
  const p = gradesPage({ store: shared({ [sylKey]: { weights: [{ name: 'Labs', weight: 50 }, { name: 'Exams', weight: 50 }] } }) });
  await ready(p);
  const note = find(p.box(), (e) => e.tagName === 'P' && e.textContent.startsWith('Your syllabus lists'));
  assert.equal(note?.textContent, 'Your syllabus lists Labs 50%, Exams 50%. Glaze counts the weights Canvas has.');
  assert.deepEqual(totals(p), totals(plain), 'the figures are Canvas\'s');
  assert.equal(find(plain.box(), (e) => e.tagName === 'P' && e.textContent.startsWith('Your syllabus')), undefined);
});

test('a course that failed to load can be asked for again', async () => {
  const p = gradesPage();
  p.UI.render();
  await settle();
  await open(p);
  p.state.fetches.shift().fail();
  await settle();
  const retry = byText(p.box(), 'Try again');
  assert.ok(retry, 'a Try again button');
  retry.fire('click');
  await settle();
  assert.equal(p.state.fetches.length, 1, 'one request, not a loop');
  p.state.fetches.shift().ok();
  await settle();
  assert.deepEqual(totals(p), ['83.85%', '83.85%', '21.92%']);
});

test('a pretend assignment added while a grading period is shown belongs to that period', async () => {
  const periods = [
    { id: '1', start_date: '2026-08-01T00:00:00Z', end_date: '2026-10-10T00:00:00Z', weight: 50 },
    { id: '2', start_date: '2026-10-10T00:00:00Z', end_date: '2026-12-31T00:00:00Z', weight: 50 },
  ];
  const p = gradesPage({ search: '?grading_period_id=1', list: [row({ has_grading_periods: true })], capi: (q) => Promise.resolve(/grading_periods/.test(q) ? { grading_periods: periods } : null) });
  p.UI.render();
  await settle();
  await open(p);
  p.state.fetches.shift().ok();
  await settle();
  const groups = p.box().all((e) => e.tagName === 'FIELDSET');
  byText(groups[0], 'Add a pretend assignment').fire('click');
  await settle();
  const saved = p.store.data[KEY][BIO.course.id].p;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].pd, '1');
  assert.ok(find(p.box(), (e) => e.dataset.f === `n:${saved[0].id}`), 'and is shown in it');
});

test('Canvas weighted grading periods use percentage targets for the whole course', async () => {
  const periods = [
    { id: '1', start_date: '2026-08-01T00:00:00Z', end_date: '2026-10-10T00:00:00Z', weight: 25 },
    { id: '2', start_date: '2026-10-10T00:00:00Z', end_date: '2026-12-31T00:00:00Z', weight: 75 },
  ];
  const groups = [{ id: '1', name: 'All', assignments: [
    { id: 'a', name: 'Done', points_possible: 100, due_at: '2026-09-01T00:00:00Z', submission: { score: 80 } },
    { id: 'b', name: 'Final', points_possible: 100, due_at: '2026-11-01T00:00:00Z', submission: {} },
  ] }];
  const list = [row({ apply_assignment_group_weights: false, has_grading_periods: true, has_weighted_grading_periods: true,
    enrollments: [{ type: 'student', user_id: '3', computed_current_score: 80, computed_final_score: 20 }] })];
  const capi = () => Promise.resolve({ grading_periods: periods });
  const p = gradesPage({ groups, list, search: '?grading_period_id=0', capi });
  await ready(p);
  assert.equal(find(p.box(), (e) => e.className === 'gz-calc-pts'), undefined, 'a plain points total does not express the weighted grade');
  const target = find(p.box(), (e) => e.dataset.f === 'target');
  assert.equal(target.getAttribute('aria-label'), 'Target overall grade, in percent');
  target.value = '80';
  target.fire('input');
  assert.match(p.box().textContent, /You'd need about 80% on the item left\./);
  find(p.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle();
  assert.equal(find(p.box(), (e) => e.dataset.f === 'target').value, '80');
  const one = gradesPage({ groups, list, search: '?grading_period_id=2', capi });
  await ready(one);
  assert.equal(find(one.box(), (e) => e.dataset.f === 'target').getAttribute('aria-label'), 'Target overall grade, in points', 'one unweighted period still takes a points target');
});

test('Aim for a whole percent: "You\'d need about" shows that percent, not a tenth more', async () => {
  const groups = [{ id: '1', name: 'All', group_weight: 0, assignments: [{ id: 'a', name: 'Final', points_possible: 100, submission: {} }] }];
  const p = gradesPage({ groups, list: [row({ apply_assignment_group_weights: false })] });
  await ready(p);
  const target = find(p.box(), (e) => e.dataset.f === 'target');
  const said = () => find(p.box(), (e) => e.className === 'gz-calc-out').textContent;
  const seen = [];
  for (const goal of ['60', '70', '90', '95']) { target.value = goal; target.fire('input'); await settle(); seen.push(said()); }
  assert.deepEqual(seen, ['60', '70', '90', '95'].map((n) => `You'd need about ${n}% on the item left.`));
});

// ---- the GPA on the Dashboard ----
const gpaPage = ({ store = shared(), list, capi }) => {
  const doc = page();
  doc.body.append(el(doc, 'div', { id: 'DashboardCard_Container' }));
  const state = { settings: { enabled: true, enhance: { gpa: true, gpaPlus: true } } };
  const chrome = { runtime: { sendMessage: () => Promise.resolve({ ok: true }) }, storage: { local: store.tab({}), sync: shared().tab({}), onChanged: { addListener: (f) => store.listeners.push(f) } } };
  const ctx = vm.createContext({
    document: doc, location: { pathname: '/', search: '', origin: ORIGIN }, CSS: { escape: (s) => s }, queueMicrotask, URLSearchParams, URL, Intl, TextEncoder, GZ_I18N: I, chrome,
    GZ_CTX: {
      t: (k, v) => I.t(k, v, 'en'), locale: () => 'en', capi, canvasCourses: () => Promise.resolve(list), canvasCourseId: () => undefined,
      need: (f, ready) => (ready() ? Promise.resolve() : Promise.reject(new Error('not loaded'))), settings: () => state.settings, on: () => true,
    },
  });
  vm.runInContext(read('planner/gradecalc.js'), ctx);
  vm.runInContext(read('planner/page/grades.js'), ctx);
  return { doc, UI: ctx.GZ_GRADES_UI, box: () => doc.getElementById('gz-gpa') };
};

test('GPA: a course answer without a grading scheme says the what-if needs a scale, rather than waiting for ever', async () => {
  const asked = [];
  const p = gpaPage({
    store: shared({ [KEY]: { 27: { s: {}, h: [], p: [], c: 92, at: 1 } } }),
    list: [{ id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 92, computed_current_grade: 'A' }], term: { id: '1', name: 'Fall 2026', start_at: '2026-08-01T00:00:00Z' } }],
    capi: (q) => { asked.push(q); return Promise.resolve({ id: '27' }); },
  });
  p.UI.render();
  await settle(10);
  assert.deepEqual(asked, ['/courses/27?include[]=grading_scheme'], 'asked once');
  const text = p.box().textContent;
  assert.match(text, /Give Calculus I a grading scale below to count its what-if grade\./);
  p.UI.render();
  await settle(10);
  assert.equal(asked.length, 1, 'and not again');
});

test('GPA: a figure exactly on a half cent shows rounded up, as the percents do (3 A and a B+ at equal credits is 3.825)', async () => {
  const course = (id, grade) => ({ id, name: `Course ${id}`, enrollments: [{ type: 'student', user_id: '3', computed_current_score: 95, computed_current_grade: grade }], term: { id: '1', name: 'Fall 2026', start_at: '2026-08-01T00:00:00Z' } });
  const p = gpaPage({ list: [course('21', 'A'), course('22', 'A'), course('23', 'A'), course('24', 'B+')], capi: () => Promise.resolve(null) });
  p.UI.render();
  await settle(10);
  assert.match(p.box().textContent, /3\.83Fall 2026/);
  assert.doesNotMatch(p.box().textContent, /3\.82/);
});

// ACA-1 and ACA-2 at the Scale field: a syllabus's own wording counts the course, text that is no scale says so and changes nothing.
test('GPA: a scale pasted as ranges counts the course, and text that is no scale shows the error', async () => {
  const p = gpaPage({
    list: [{ id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 95, computed_current_grade: 'A' }], term: { id: '1', name: 'Fall 2026', start_at: '2026-08-01T00:00:00Z' } },
      { id: '28', name: 'History', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 52, computed_current_grade: 'F' }], term: { id: '1', name: 'Fall 2026', start_at: '2026-08-01T00:00:00Z' } }],
    capi: (q) => Promise.resolve({ id: q.match(/courses\/(\d+)/)[1], grading_scheme: [['A', 0.94], ['B', 0.84], ['C', 0.74], ['D', 0.64], ['F', 0]] }),
  });
  p.UI.render();
  await settle(10);
  const cell = (id) => {
    let row = find(p.box(), (e) => e.dataset.f === `s:${id}`);
    while (row.tagName !== 'TR') row = row.parentNode;
    return find(row, (e) => e.className === 'gz-gpa-grade').textContent;
  };
  const scale = (id) => find(p.box(), (e) => e.dataset.f === `s:${id}`);
  const note = () => find(p.box(), (e) => e.className === 'gz-gpa-note' && e.role === 'status').textContent;
  const type = (id, text) => { const input = scale(id); input.value = text; input.fire('change'); return input; };
  assert.match(cell(27), /^A\b/);
  // The syllabus's table, ranges and all: the letters are kept, the 95% is an A with its points, the course is in the GPA.
  const ranges = type(27, 'A 93-100, B 83-92.99, C 73-82.99, D 60-72.99, F 0-59.99');
  await settle(4);
  assert.equal(ranges.attrs['aria-invalid'], 'false');
  assert.equal(note(), '');
  assert.equal(ranges.value, 'A 93, B 83, C 73, D 60, F 0', 'shown as the scale it was read as');
  assert.match(cell(27), /^A · 95% · 4\.00/);
  assert.match(p.box().textContent, /4\.00/, 'and the GPA has it');
  // A scale without an F: 52% is the F that Canvas gave, not the lowest passing letter.
  type(28, 'A 90, B 80, C 70, D 60');
  await settle(4);
  assert.match(cell(28), /^F · 52% · 0\.00/);
  assert.match(p.box().textContent, /2\.00/, '(4 + 0) / 2: the failed course is in the GPA');
  // Text that was once read as a letter named "A 93 to" is now refused with the existing message, and nothing is stored.
  const bad = type(27, 'A 93 to 100');
  assert.equal(bad.attrs['aria-invalid'], 'true');
  assert.equal(note(), 'Write a scale as letters and their lowest percent: A 93, A- 90, B+ 87.');
  assert.match(cell(27), /^A · 95% · 4\.00/, 'the course keeps the scale it had');
});

// The GPA with past terms, trends and a goal (planner/page/gpaterms.js, planner/gpa.js), kept through the service worker.
const CALC = [{ id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 92 }], term: { id: '1', name: 'Fall 2026', start_at: '2026-08-01T00:00:00Z' } }];
// extra: more of the page's globals (a stand-in planner/page/import.js, say).
const histPage = (store, held = {}, list = CALC, groups = [], sync = {}, extra = {}) => {
  const doc = page();
  doc.createElementNS = (ns, tag) => new El(tag, doc);
  doc.body.append(el(doc, 'div', { id: 'DashboardCard_Container' }));
  const state = { settings: { enabled: true, enhance: { gpa: true, gpaPlus: true } } };
  store.send ||= serviceWorker(store);
  const sender = { id: WORKER_ID, tab: { id: 1 }, frameId: 0, url: `${ORIGIN}/` };
  let ctx;
  const loc = { pathname: '/', search: '', hash: '', origin: ORIGIN };
  const need = (f, ready) => { if (!ready()) vm.runInContext(read(f), ctx); return ready() ? Promise.resolve() : Promise.reject(new Error('not loaded')); };
  const chrome = { runtime: { sendMessage: (m) => store.send(m, sender) }, storage: { local: store.tab(held), sync: shared(sync).tab({}), onChanged: { addListener: (f) => store.listeners.push(f) } } };
  ctx = vm.createContext({
    document: doc, location: loc, CSS: { escape: (s) => s }, queueMicrotask, URLSearchParams, URL, Intl, AbortController, GZ_I18N: I, chrome,
    TextEncoder, fetch: () => Promise.resolve({ ok: true, text: async () => JSON.stringify(groups), headers: { get: () => '' } }),
    GZ_CTX: {
      t: (k, v) => I.t(k, v, 'en'), locale: () => 'en', capi: () => Promise.resolve(null), canvasCourses: () => Promise.resolve(list), canvasCourseId: () => undefined,
      need, settings: () => state.settings, on: () => true,
    },
    ...extra,
  });
  vm.runInContext(read('planner/gradecalc.js'), ctx);
  vm.runInContext(read('planner/page/grades.js'), ctx);
  const box = () => doc.getElementById('gz-gpa');
  const f = (key) => find(box(), (e) => e.dataset.f === key);
  return { doc, UI: ctx.GZ_GRADES_UI, box, f, state, loc, hist: () => find(box(), (e) => /gz-gpa-hist\b/.test(e.className)) };
};

test('GPA: past terms count in the overall GPA, show as a trend table, set a goal and come in from a transcript', async () => {
  const TKEY = `gpaTerms:${ORIGIN}:3`;
  const store = shared({ [TKEY]: { t: [
    { id: 'b', n: 'Spring 2026', c: [{ n: 'MATH 201', cr: 4, g: 'B' }, { n: 'HIST 110', cr: 3, g: 'W' }] },
    { id: 'a', n: 'Fall 2025', c: [{ n: 'BIO 101', cr: 4, g: 'A-' }, { n: 'ENG 101', cr: 3, g: 'B+' }, { n: 'ART 120', cr: 2, g: 'P' }] },
  ] } });
  const p = histPage(store);
  p.UI.render();
  await settle(10);
  // Fall 24.7 over 7, Spring 12 over 4, Calculus I at 92% is an A- (3.7) over 3: 47.8 / 14.
  assert.match(p.box().textContent, /3\.41Overall, with past terms/);
  const h = p.hist();
  h.open = true;
  h.fire('toggle');
  await settle(10);
  const table = find(h, (e) => e.tagName === 'TABLE' && /Your GPA by term/.test(e.textContent));
  assert.deepEqual(table.all((e) => e.tagName === 'TR').slice(1).map((r) => r.children.map((c) => c.textContent)),
    [['Fall 2025', '3.53', '7', '3.53'], ['Spring 2026', '3.00', '4', '3.34'], ['Fall 2026Now, from Canvas', '3.70', '3', '3.41']], 'oldest first, then this term');
  assert.ok(find(h, (e) => e.tagName === 'SVG' && e.getAttribute('aria-hidden') === 'true'), 'a chart, with the table for screen readers');
  assert.match(h.textContent, /Withdrawn: not in the GPA/);
  // A goal out of reach, then one within it.
  p.f('goal:v').value = '3.5';
  p.f('goal:v').fire('change');
  await settle(10);
  assert.deepEqual(store.data[TKEY].g, { k: 'cum', v: 3.5 }, 'kept by the service worker');
  assert.match(p.hist().textContent, /Out of reach this term: the best grades your courses can still give would bring your cumulative GPA to 3\.48\./);
  p.f('goal:v').value = '3.4';
  p.f('goal:v').fire('change');
  await settle(10);
  assert.match(p.hist().textContent, /This term needs a GPA of 3\.64: about A- in every course\.Your grades now get you there\./);
  // A term from a transcript's text: reviewed first, then kept.
  p.f('imp:text').value = 'Fall 2024\nCHEM 101 General Chemistry 4.00 C+\nTerm GPA: 2.30';
  p.f('imp:text').fire('input');
  byText(p.hist(), 'Read it').fire('click');
  await settle(10);
  assert.match(p.hist().textContent, /Your transcript says 2\.30; Glaze makes it 2\.30\./);
  assert.equal(store.data[TKEY].t.length, 2, 'nothing kept before review');
  byText(p.hist(), 'Add these terms').fire('click');
  await settle(10);
  assert.deepEqual(store.data[TKEY].t.map((x) => x.n), ['Spring 2026', 'Fall 2025', 'Fall 2024']);
  const trend = find(p.hist(), (e) => e.tagName === 'TABLE' && /Your GPA by term/.test(e.textContent));
  assert.equal(trend.all((e) => e.tagName === 'TR')[1].children[0].textContent, 'Fall 2024', 'first in the trend');
  // A new term, kept at once.
  byText(p.hist(), 'Add a term').fire('click');
  await settle(10);
  assert.equal(store.data[TKEY].t.length, 4);
  const other = await store.send({ type: 'glaze:gpaterms', key: 'gpaTerms:https://other.instructure.com:3', op: 'clear', at: Date.now() }, { id: WORKER_ID, tab: { id: 1 }, frameId: 0, url: `${ORIGIN}/` });
  assert.deepEqual(other, { ok: false, error: 'sender' }, "a page can't change another site's terms");
  const port = await store.send({ type: 'glaze:gpaterms', key: `gpaTerms:${ORIGIN}:8443:3`, op: 'clear', at: Date.now() }, { id: WORKER_ID, tab: { id: 1 }, frameId: 0, url: `${ORIGIN}/` });
  assert.deepEqual(port, { ok: false, error: 'sender' }, "nor the same host's on another port");
});

// A goal for this term, with the GPA view open.
const goalPage = async (list, groups, goal = { k: 'term', v: 3.5 }, sync = {}) => {
  const p = histPage(shared({ [`gpaTerms:${ORIGIN}:3`]: { t: [], g: goal } }), {}, list, groups, sync);
  p.UI.render();
  await settle(10);
  p.hist().open = true;
  p.hist().fire('toggle');
  await settle(10);
  return p;
};
const term = { id: '1', name: 'Fall 2026', start_at: '2026-08-01T00:00:00Z' };

test('GPA goal: a pass/fail course is no GPA course, and a course with no grade yet doesn\'t make the goal "met now"', async () => {
  const p = await goalPage([
    { id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3' }], term },
    { id: '28', name: 'Art Studio', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 95, computed_current_grade: 'P' }], term },
  ]);
  const text = p.hist().textContent;
  assert.doesNotMatch(text, /Your grades now get you there/);
  assert.match(text, /Some courses have no grade yet, so whether your grades now get you there isn't known\. One way there:/);
  assert.match(text, /Calculus I/);
  assert.doesNotMatch(text.slice(text.indexOf('One way there')), /Art Studio/, 'the P course is offered no letter');
});

test('GPA goal: What it takes aims at the percent that rounds to the letter, as the route does', async () => {
  // 799.96 of 900 earned, 100 left: full marks make 89.996%, which Canvas shows as 90%, an A-.
  const groups = [{ id: '1', name: 'All', group_weight: 0, assignments: [
    { id: 'a', name: 'Done', points_possible: 900, submission: { score: 799.96 } }, { id: 'b', name: 'Final', points_possible: 100, submission: {} }] }];
  const p = await goalPage([{ id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 88.88 }], term }], groups, { k: 'term', v: 3.7 });
  assert.match(p.hist().textContent, /Calculus IB\+A-90%\+What it takes/);
  byText(p.hist(), 'What it takes').fire('click');
  await settle(20);
  const text = p.hist().textContent;
  assert.doesNotMatch(text, /Out of reach|no way there/);
  assert.match(text, /A-90%\+You'd need about 100% on the item left\./);
});

test('GPA goal: What it takes on a bound off the hundredths (A- from 90.004) aims where Canvas rounds into it', async () => {
  // 800.01 of 900 earned, 100 left: full marks make 90.001%, shown as 90.00%, which is under 90.004: a B+.
  const groups = [{ id: '1', name: 'All', group_weight: 0, assignments: [
    { id: 'a', name: 'Done', points_possible: 900, submission: { score: 800.01 } }, { id: 'b', name: 'Final', points_possible: 100, submission: {} }] }];
  const sync = { gpaCourses: { [`canvas:${ORIGIN}/27`]: { s: 'A 94, A- 90.004, B+ 87, B 84, B- 80, C 70, F 0' } } };
  const p = await goalPage([{ id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 88.89 }], term }], groups, { k: 'term', v: 3.7 }, sync);
  assert.match(p.hist().textContent, /Calculus IB\+A-90%\+What it takes/);
  byText(p.hist(), 'What it takes').fire('click');
  await settle(20);
  const text = p.hist().textContent;
  assert.doesNotMatch(text, /You'd need about/);
  assert.match(text, /Out of reach: the best grades your courses can still give make 3\.30 this term\./, 'the course is held at B+');
});

test('GPA goal: a course not graded yet on a Pass/Fail scale adds no GPA credits', async () => {
  const sync = { gpaCourses: { [`canvas:${ORIGIN}/28`]: { s: 'P 60, F 0' } } };
  const p = await goalPage([
    { id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 95 }], term },
    { id: '28', name: 'Art Studio', enrollments: [{ type: 'student', user_id: '3' }], term },
  ], [], { k: 'term', v: 4 }, sync);
  const text = p.hist().textContent;
  assert.doesNotMatch(text, /Out of reach/);
  assert.match(text, /This term needs a GPA of 4\.00: about A in every course\./);
  assert.match(text.slice(text.indexOf('Aim for')), /Art Studio–P60%\+Pass Art Studio \(reach P\)\./, 'not routed to a letter: a condition to pass');
});

test('GPA goal: a course with an F now on a Pass/Fail scale is a condition to pass, not left out of "met now"', async () => {
  const sync = { gpaCourses: { [`canvas:${ORIGIN}/28`]: { s: 'P 60, F 0' } } };
  const p = await goalPage([
    { id: '27', name: 'Calculus I', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 95 }], term },
    { id: '28', name: 'Art Studio', enrollments: [{ type: 'student', user_id: '3', computed_current_score: 40 }], term },
  ], [], { k: 'term', v: 4 }, sync);
  const text = p.hist().textContent;
  assert.match(text, /Now, from Canvas2\.0062\.00/, 'the trend counts the F now: 2.00 over 6 credits');
  assert.match(text, /This term needs a GPA of 4\.00/, 'passing leaves it out of the best case');
  assert.doesNotMatch(text, /Your grades now get you there/);
  assert.match(text, /One way there, from your grades now:/);
  assert.match(text, /Art StudioFP60%\+Pass Art Studio \(reach P\)\./);
});

test('GPA: a read of past terms held up while another tab removed them all doesn\'t bring them back', async () => {
  const TKEY = `gpaTerms:${ORIGIN}:3`;
  const store = shared({ [TKEY]: { t: [{ id: 'a', n: 'Fall 2025', c: [{ n: 'BIO 101', cr: 4, g: 'A' }] }] } });
  const held = { on: true, queue: [] };
  const p = histPage(store, held);
  p.UI.render();
  await settle(10);
  // Remove all from another tab, while this tab's first read is still on its way.
  const sender = { id: WORKER_ID, tab: { id: 2 }, frameId: 0, url: `${ORIGIN}/` };
  assert.deepEqual(await store.send({ type: 'glaze:gpaterms', key: TKEY, op: 'clear', at: Date.now() }, sender), { ok: true });
  held.on = false;
  while (held.queue.length) held.queue.shift()();
  await settle(10);
  assert.doesNotMatch(p.box().textContent, /with past terms/, 'the old read is dropped');
  p.hist().open = true;
  p.hist().fire('toggle');
  await settle(10);
  assert.doesNotMatch(p.hist().textContent, /Fall 2025/);
  // And a change sent from a view that never saw the clear is refused.
  assert.deepEqual(await store.send({ type: 'glaze:gpaterms', key: TKEY, op: 'term', term: { id: 'a', n: 'Fall 2025', c: [] }, at: Date.now() + 1, base: 0 }, sender), { ok: false, error: 'stale' });
  assert.deepEqual(store.data[TKEY].t, []);
});

test('GPA: a transcript whose term GPA matches over fewer credits than it printed is flagged in review, and its course kept', async () => {
  const TKEY = `gpaTerms:${ORIGIN}:3`;
  const store = shared();
  const p = histPage(store);
  p.UI.render();
  await settle(10);
  p.hist().open = true;
  p.hist().fire('toggle');
  await settle(10);
  p.f('imp:text').value = 'Fall 2025\nCIS301 Software Quality Assurance 3 A\nTerm GPA 4.00 Credits 6.00';
  p.f('imp:text').fire('input');
  byText(p.hist(), 'Read it').fire('click');
  await settle(10);
  const text = p.hist().textContent;
  assert.match(text, /These courses come to 3 credits, a total your transcript doesn't show/);
  assert.match(text, /Your transcript says 4\.00; Glaze makes it 4\.00\. Check the grades and credits\./, 'no reassurance');
  byText(p.hist(), 'Add these terms').fire('click');
  await settle(10);
  assert.deepEqual(store.data[TKEY].t[0].c.map((c) => c.n), ['CIS301 Software Quality Assurance']);
});

test('GPA: of two transcript files picked one after the other, the later one is reviewed even if the earlier is read last', async () => {
  const p = histPage(shared());
  p.UI.render();
  await settle(10);
  p.hist().open = true;
  p.hist().fire('toggle');
  await settle(10);
  const later = [];
  const file = (name, text) => ({ name, type: 'text/plain', size: text.length, slice: () => new Blob([text]), text: () => new Promise((r) => later.push(() => r(text))) });
  const input = p.f('imp:file');
  input.files = [file('fall.txt', 'Fall 2024\nBIO 101 Biology 4 A')];
  input.fire('change');
  p.f('imp:file').files = [file('spring.txt', 'Spring 2025\nENG 101 Writing 3 B')];
  p.f('imp:file').fire('change');
  await settle(10); // both files are being read (planner/page/import.js looks at their first bytes before their text)
  assert.equal(later.length, 2);
  later[1]();
  await settle(10);
  later[0]();
  await settle(10);
  assert.match(p.hist().textContent, /Spring 2025/);
  assert.doesNotMatch(p.hist().textContent, /Fall 2024/);
});

test('GPA: a PDF or photo being read is called off by the next read and by closing Past terms, and nothing it finds is shown after', async () => {
  // planner/page/import.js held: each read waits until the test answers it.
  const reads = [];
  const GZ_IMPORT = { read: (file, opts) => new Promise((resolve) => reads.push({ file, opts, resolve })), note: () => '', doubt: () => false };
  const p = histPage(shared(), {}, CALC, [], {}, { GZ_IMPORT });
  p.UI.render();
  await settle(10);
  p.hist().open = true;
  p.hist().fire('toggle');
  await settle(10);
  const pick = async (name) => { p.f('imp:file').files = [{ name, type: 'application/pdf', size: 9 }]; p.f('imp:file').fire('change'); await settle(10); };
  await pick('fall.pdf');
  await pick('spring.pdf');
  assert.equal(reads.length, 2);
  assert.equal(reads[0].opts.signal.aborted, true, 'the first read stops when the second starts, before either said how far it got');
  assert.equal(reads[1].opts.signal.aborted, false);
  p.hist().open = false;
  p.hist().fire('toggle');
  assert.equal(reads[1].opts.signal.aborted, true, 'closing Past terms, trends and goal stops the read at once');
  reads[1].resolve({ text: 'Spring 2025\nENG 101 Writing 3 B', ocr: null });
  await settle(10);
  p.hist().open = true;
  p.hist().fire('toggle');
  await settle(10);
  assert.doesNotMatch(p.hist().textContent, /Check what Glaze found/, 'what a read stopped by closing found is never shown');
});

test('GPA: a transcript file is read only when the student chose it, and Read it only on their own click', async () => {
  const reads = [];
  const GZ_IMPORT = { read: (file, opts) => { reads.push(opts); return new Promise(() => {}); }, note: () => '', doubt: () => false };
  const p = histPage(shared(), {}, CALC, [], {}, { GZ_IMPORT });
  p.UI.render();
  await settle(10);
  p.hist().open = true;
  p.hist().fire('toggle');
  await settle(10);
  // A page's script puts a file of its own in the field and fires change itself.
  p.f('imp:file').files = [{ name: 'made-by-the-page.pdf', type: 'application/pdf', size: 9 }];
  p.f('imp:file').fire('change', false);
  await settle(10);
  assert.equal(reads.length, 0, 'a script\'s change reads nothing');
  p.f('imp:text').value = 'Fall 2025\nCIS301 Software Quality Assurance 3 A';
  p.f('imp:text').fire('input');
  byText(p.hist(), 'Read it').fire('click', false);
  await settle(10);
  assert.doesNotMatch(p.hist().textContent, /Check what Glaze found/, 'nor does a script\'s click of Read it');
  p.f('imp:file').fire('change');
  await settle(10);
  assert.equal(reads.length, 1, 'the student\'s own choice is read');
});

test('GPA: a transcript being read stops the moment the panel goes (Glaze off, the GPA off, another page), not at its next word', async () => {
  for (const [what, go] of [['Glaze off', (p) => { p.state.settings = { ...p.state.settings, enabled: false }; }],
    ['the GPA off', (p) => { p.state.settings = { ...p.state.settings, enhance: { ...p.state.settings.enhance, gpa: false } }; }],
    ['another page', (p) => { p.loc.pathname = '/courses/27'; }]]) {
    const reads = [];
    const GZ_IMPORT = { read: (file, opts) => new Promise((resolve) => reads.push({ opts, resolve })), note: () => '', doubt: () => false };
    const p = histPage(shared(), {}, CALC, [], {}, { GZ_IMPORT });
    const was = { settings: p.state.settings, path: p.loc.pathname };
    p.UI.render();
    await settle(10);
    p.hist().open = true;
    p.hist().fire('toggle');
    await settle(10);
    p.f('imp:file').files = [{ name: 'transcript.pdf', type: 'application/pdf', size: 9 }];
    p.f('imp:file').fire('change');
    await settle(10);
    assert.equal(reads.length, 1, what);
    go(p);
    p.UI.render();
    assert.equal(p.box(), null, `${what}: the panel is gone`);
    assert.equal(reads[0].opts.signal.aborted, true, `${what}: the read stops with it`);
    // Back again, the panel redrawn and Past terms open: what the stopped read found is never shown.
    Object.assign(p.state, { settings: was.settings });
    p.loc.pathname = was.path;
    reads[0].resolve({ text: 'Spring 2025\nENG 101 Writing 3 B', ocr: null });
    p.UI.render();
    await settle(10);
    if (!p.hist().open) { p.hist().open = true; p.hist().fire('toggle'); }
    await settle(10);
    assert.doesNotMatch(p.hist().textContent, /Check what Glaze found/, `${what}: nothing from the stopped read`);
  }
});

// ---- content-canvas.js: the Dashboard cards' grade, as a link of its own ----
const source = read('content/content-canvas.js');
const block = (from, to) => { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a > 0 && b > a, `${from} … ${to}`); return source.slice(a, b); };
const dashboard = () => {
  const doc = page();
  const card = el(doc, 'div', { className: 'ic-DashboardCard' });
  card.setAttribute('aria-label', 'Calculus I');
  const link = el(doc, 'a', { className: 'ic-DashboardCard__link' }, el(doc, 'div', { className: 'ic-DashboardCard__header-subtitle' }, 'MATH 1350'));
  link.setAttribute('href', '/courses/27');
  card.append(el(doc, 'div', { className: 'ic-DashboardCard__header' }, link));
  doc.body.append(card);
  const list = [{ id: '27', enrollments: [{ type: 'student', computed_current_score: 83.5 }] }];
  const ctx = vm.createContext({ document: doc, I: { observer: {} }, GZ_PAGE: require('../../extension/core/page.js'), locale: () => 'en', t: (k, v) => I.t(k, v, 'en'), canvasCourses: () => Promise.resolve(list) });
  vm.runInContext(`${block('  const tagCanvasCards = () => {', '  // Canvas: its course colors come inline')}; globalThis.tag = tagCanvasCards;`, ctx);
  return { doc, card, list, tag: ctx.tag };
};

test('a card’s grade is also a link to the course’s grades, for the keyboard and screen readers', async () => {
  const d = dashboard();
  d.tag();
  await settle();
  const a = d.card.querySelector('.gz-card-grade');
  assert.ok(a, 'a link');
  assert.equal(a.tagName, 'A');
  assert.equal(a.href, '/courses/27/grades');
  assert.equal(a.getAttribute('aria-label'), 'Grades for Calculus I: 83.5%');
  assert.equal(a.closest('.ic-DashboardCard__link'), null, 'beside the card’s own link, not inside it');
  assert.equal(d.card.querySelector('.ic-DashboardCard__link').nextElementSibling, a, 'right after it, next in Tab order');
  d.tag();
  await settle();
  assert.equal(d.card.querySelectorAll('.gz-card-grade').length, 1, 'once');
  d.list[0].enrollments[0].computed_current_score = null;
  d.tag();
  await settle();
  assert.equal(d.card.querySelector('.gz-card-grade'), null, 'and gone with the grade');
});

// ---- Blackboard Ultra (B4): the same what-if and GPA, from Ultra's gradebook through courses/ultra.js ----
const UO = 'https://lms.example.edu';
const UKEY = `whatIf:${UO}:_900_1`; // the student of test/fixtures/ultra-memberships.json
const ufix = (n) => JSON.parse(read(`../test/fixtures/ultra-${n}.json`));
const U_NOW = Date.parse('2026-10-15T12:00:00Z'); // in the fixtures' Fall 2026 term
class FixedDate extends Date { constructor(...a) { super(...(a.length ? a : [U_NOW])); } static now() { return U_NOW; } }
// planner/page/grades.js on an Ultra page, with B4's anchors: a course's overall grade header, or the Grades page's terms.
// books: what content-ultra.js's bookFor has for each course (a new array is a new answer, with a new key); answers:
// Ultra's API by a part of the address. held: this tab's storage reads wait while held.on. failGet(keys, n): whether
// the page's nth storage.local read (of keys) fails, as Chrome's do (runtime.lastError, no answer). loc: the page's
// address, which the test may change (Ultra moves between pages in one document).
const bookIds = new WeakMap();
const ultraPage = ({ store = shared(), path = '/ultra/courses/_101_1/grades', books = { _101_1: ufix('grades').results }, enhance = { calc: true }, answers = {}, held = { on: false, queue: [] }, failGet = () => false, lazy = false, failAsk = () => false, lang = 'en', sync = {} } = {}) => {
  const doc = page();
  doc.createElementNS = (ns, tag) => new El(tag, doc);
  doc.body.append(/\/outline/.test(path) ? el(doc, 'aside', { className: 'outline-actions' }, el(doc, 'div', { className: 'js-details-and-actions outline-action-block' }), el(doc, 'div', { className: 'conditional-block' }))
    : path.includes('/courses/') ? el(doc, 'div', { className: 'grades-list' }, el(doc, 'aside', { className: 'student-grade-overview' }), el(doc, 'div', { className: 'student-tabs' }))
    : el(doc, 'div', { id: 'body-content' }, el(doc, 'div', { className: 'base-grades' }, el(doc, 'div', { className: 'carousel' }, el(doc, 'div', { id: 'container-term-current' })))));
  const state = { settings: { enabled: true, enhance: { gpaPlus: true, ...enhance } }, asked: [], timers: [] };
  store.data.ultra ||= [UO]; // a site Glaze has found to be Ultra (background/background.js fromUltra)
  store.send ||= serviceWorker(store);
  const sender = { id: WORKER_ID, tab: { id: 1 }, frameId: 0, url: `${UO}${path}` };
  let ctx;
  const now = (f, ready) => { if (!ready()) vm.runInContext(read(f), ctx); return ready() ? Promise.resolve() : Promise.reject(new Error('not loaded')); };
  // lazy: a file not here yet comes from the worker a turn later, as content.js's need() has it (courses/ultra.js is here:
  // content-ultra.js read the page's gradebook with it).
  const need = (f, ready) => (!lazy || ready() ? now(f, ready) : new Promise((res) => setImmediate(res)).then(() => now(f, ready)));
  const fetch = (url, o) => {
    state.asked.push([o?.method, o?.redirect, url.replace(UO, '')]);
    if (failAsk(url)) return Promise.resolve({ ok: false, status: 503 });
    const body = Object.entries(answers).find(([k]) => url.includes(k))?.[1];
    // A function answers as it likes (a file, say): (url, options) → the response.
    if (typeof body === 'function') return Promise.resolve(body(url, o));
    return Promise.resolve(body ? { ok: true, text: async () => JSON.stringify(body) } : { ok: false, status: 404 });
  };
  // Promise or callback, as Chrome answers either.
  const sendMessage = (m, cb) => { const r = store.send(m, sender); if (cb) r.then(cb); return r; };
  const tab = store.tab(held);
  let reads = 0;
  const local = { ...tab, get: (k, cb) => {
    if (!failGet([].concat(k), ++reads)) return tab.get(k, cb);
    const run = () => { chrome.runtime.lastError = { message: 'read failed' }; try { cb(undefined); } finally { delete chrome.runtime.lastError; } };
    if (held.on) held.queue.push(run); else Promise.resolve().then(run);
  } };
  const chrome = { runtime: { sendMessage }, storage: { local, sync: shared(sync).tab({}), onChanged: { addListener: (f) => store.listeners.push(f) } } };
  const loc = { pathname: path, search: '', hash: '', origin: UO };
  const bookKey = (a) => { if (!bookIds.has(a)) bookIds.set(a, bookIds.n = (bookIds.n || 0) + 1); return bookIds.get(a); };
  ctx = vm.createContext({
    document: doc, location: loc, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CSS: { escape: (s) => s }, queueMicrotask, URLSearchParams, URL, Intl, GZ_I18N: I, chrome, TextEncoder, fetch, Date: FixedDate, File: class File {}, AbortController,
    // The site's queue (courses/lmsq.js), passing each request straight on.
    GZ_LMSQ: { fetch: (url, o) => fetch(url, o) },
    MutationObserver: class { observe() {} disconnect() {} },
    GZ_PAGE: require('../../extension/core/page.js'), GZ_COURSES: require('../../extension/content/defaults.js').GZ_COURSES, GZ_SPEC: require('../../extension/content/defaults.js').GZ_SPEC, setTimeout: (f, ms) => { const timer = [f, ms]; state.timers.push(timer); return timer; },
    clearTimeout: (timer) => { const i = state.timers.indexOf(timer); if (i >= 0) state.timers.splice(i, 1); },
    GZ_CTX: {
      site: 'ultra', t: (k, v) => I.t(k, v, lang), locale: () => lang, need, settings: () => state.settings, on: () => true,
      courseId: () => loc.pathname.match(/\/courses\/(_\d+_\d+)/)?.[1], myCourses: () => Promise.resolve(ufix('memberships').results),
      bookFor: (cid) => (books[cid] ? { results: books[cid], key: `k${cid}:${bookKey(books[cid])}` } : { key: '' }),
    },
  });
  if (lazy) vm.runInContext(read('courses/ultra.js'), ctx); else vm.runInContext(read('planner/gradecalc.js'), ctx);
  vm.runInContext(read('planner/page/grades.js'), ctx);
  const release = () => { held.on = false; while (held.queue.length) held.queue.shift()(); };
  return { doc, state, store, ctx, loc, books, held, release, UI: ctx.GZ_GRADES_UI, box: () => doc.getElementById('gz-calc'), gpa: () => doc.getElementById('gz-gpa') };
};

test("Ultra what-if: under the overall grade, by the course's own recipe (Blackboard's 88%), kept by site and user", async () => {
  const p = ultraPage();
  p.UI.render();
  await settle(10);
  assert.equal(p.doc.querySelector('aside.student-grade-overview').nextElementSibling, p.box(), 'right under the overall grade');
  await open(p);
  await settle(10);
  assert.deepEqual(totals(p), ['88%', '88%', '64%'], 'Blackboard now, with your changes, with work not graded yet as zero');
  assert.doesNotMatch(p.box().textContent, /Estimate/);
  // Lab Report 3, not graded yet, at full marks: Assignment (40%) goes from 90% to 95%.
  const lab3 = find(p.box(), (e) => e.dataset.f === 's:_603_1');
  lab3.value = '100';
  lab3.fire('input');
  await settle(10);
  assert.equal(totals(p)[1], '90%');
  assert.deepEqual(p.store.data[UKEY]._101_1.s._603_1.slice(0, 2), [100, null]);
  // A pretend item in a category, as on Canvas.
  byText(p.box(), 'Add a pretend assignment').fire('click');
  await settle(10);
  assert.equal(p.store.data[UKEY]._101_1.p.length, 1);
  assert.match(p.box().textContent, /Assignment · 40%/);
  assert.match(p.box().textContent, /Blackboard never sees these scores/);
  // Nothing asked for the figures (the page had the gradebook); opened, the course's scales, once.
  assert.deepEqual(p.state.asked.map(([, , u]) => u.split('?')[0]), ['/learn/api/public/v1/courses/_101_1/gradebook/schemas']);
});

test("Ultra what-if: the page's gradebook in hand before planner/gradecalc.js has come still loads", async () => {
  const p = ultraPage({ lazy: true });
  p.UI.render();
  await settle(20);
  assert.doesNotMatch(p.box().textContent, /couldn't load/);
  await open(p);
  await settle(10);
  assert.deepEqual(totals(p), ['88%', '88%', '64%']);
});

test("Ultra what-if: Ultra's own categories, titled with its language key, read as their names in the student's language", async () => {
  const rows = ufix('grades').results;
  for (const r of rows) if (r.column.gradebookCategory?.title === 'Discussion') r.column.gradebookCategory.title = 'DISCUSSION.NAME';
  const legends = async (lang) => {
    const p = ultraPage({ books: { _101_1: rows }, lang });
    p.UI.render(); await settle(10); await open(p); await settle(10);
    return p.box().all((e) => e.tagName === 'LEGEND').map((e) => e.children[0].textContent);
  };
  assert.deepEqual(await legends('en'), ['Assignment · 40%', 'Test · 40%', 'Discussion · 20%']);
  for (const lang of ['de', 'es', 'fr', 'nl', 'pt-BR']) {
    require(`../../extension/i18n/${lang}.js`);
    assert.equal((await legends(lang))[2], `${I.t('Discussion', {}, lang)} · ${I.pct(20, lang)}`);
  }
});

// A read of the course's gradebook that fails (Ultra busy, the network gone for a moment), with no page gradebook to fall back on.
const flaky = (o) => { const g = { down: true }; return Object.assign(ultraPage({ books: {}, answers: { 'gradebook/grades': ufix('grades') }, failAsk: (u) => g.down && u.includes('gradebook/grades'), ...o }), { g }); };
const later = async (p) => { const [f] = p.state.timers.shift(); f(); await settle(10); };

test('Ultra what-if: a read that fails is tried again on its own, still loading meanwhile', async () => {
  const p = flaky();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  assert.match(p.box().textContent, /Loading your scores/);
  assert.equal(byText(p.box(), 'Try again'), undefined);
  assert.deepEqual(p.state.timers.map(([, ms]) => ms), [1000]);
  p.g.down = false;
  await later(p);
  assert.deepEqual(totals(p), ['88%', '88%', '64%']);
  assert.deepEqual(p.state.timers, []);
});

test('Ultra what-if: one that keeps failing is tried three more times, then says so, and Try again still works', async () => {
  const p = flaky();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  for (let i = 0; i < 3; i++) await later(p);
  assert.match(p.box().textContent, /Glaze couldn't load this course's scores\./);
  assert.deepEqual(p.state.timers, [], 'no more tries of its own');
  assert.equal(p.state.asked.filter(([, , u]) => u.includes('gradebook/grades')).length, 4);
  p.g.down = false;
  byText(p.box(), 'Try again').fire('click');
  await settle(10);
  assert.deepEqual(totals(p), ['88%', '88%', '64%']);
});

test("Ultra what-if: after a failure, the page's gradebook coming in loads it at once", async () => {
  const p = flaky();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  p.books._101_1 = ufix('grades').results;
  p.UI.render(); await settle(10);
  assert.deepEqual(totals(p), ['88%', '88%', '64%']);
  p.state.timers.shift()?.[0]();
  await settle(10);
  assert.deepEqual(totals(p), ['88%', '88%', '64%'], 'the try that was on its way does nothing');
});

test('GZ-01: a partial page gradebook never becomes an authoritative what-if calculation', async () => {
  const rows = Object.defineProperty(ufix('grades').results, 'complete', { value: false });
  const p = ultraPage({ books: { _101_1: rows } });
  p.UI.render(); await settle(10); await open(p); await settle(10);
  assert.match(p.box().textContent, /needs the complete gradebook/);
  assert.deepEqual(totals(p), []);
});

test('GZ-01: a newly truncated gradebook removes an already open calculation without changing saved work', async () => {
  const p = ultraPage();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  assert.equal(totals(p)[0], '88%');
  const saved = JSON.stringify(p.store.data);
  p.books._101_1 = Object.defineProperty(ufix('grades').results, 'complete', { value: false });
  p.UI.render(); await settle(10);
  assert.match(p.box().textContent, /needs the complete gradebook/);
  assert.deepEqual(totals(p), []);
  assert.equal(JSON.stringify(p.store.data), saved);
});

test("Ultra what-if: Glaze 2.2's saved scores move over, the graded one goes with a word, and the old store goes", async () => {
  const store = shared({ whatIf: { _101_1: { _603_1: 100, _601_1: 50 }, _777_1: { _1_1: 5 } } });
  const p = ultraPage({ store });
  p.UI.render();
  await settle(12);
  assert.equal(p.box().open, true, 'opened: something to say');
  assert.match(p.box().textContent, /Your grade for Lab Report 1 is in, so your what-if score for it is gone\./);
  assert.equal(totals(p)[1], '90%', 'the score still waiting for a grade is in');
  assert.deepEqual(Object.keys(store.data[UKEY]._101_1.s), ['_603_1']);
  assert.deepEqual(store.data.whatIf, { _777_1: { _1_1: 5 } }, "only this course's leave the old store");
});

// The fixture course's gradebook as Ultra answers it later: some items graded (score) since, and Blackboard's overall.
const regraded = (scores, overall) => ufix('grades').results.map((r) => (r.column.externalGrade ? { ...r, displayGrade: { ...r.displayGrade, score: overall } }
  : r.columnId in scores ? { ...r, status: 'GRADED', displayGrade: { isOverride: false, score: scores[r.columnId] } } : r));
const typeScore = async (p, id, v) => { const i = find(p.box(), (e) => e.dataset.f === `s:${id}`); i.value = String(v); i.fire('input'); await settle(10); };

test('Ultra what-if: a gradebook Ultra answers anew while the calculator is open is read in (Codex B4 #1)', async () => {
  const p = ultraPage();
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  await typeScore(p, '_603_1', 100);
  assert.deepEqual(totals(p), ['88%', '90%', '77.33%']);
  // The same answer again (Ultra's page asks once a minute): nothing is redrawn.
  const box = p.box();
  p.UI.render();
  await settle(10);
  assert.equal(p.box(), box, 'same generation, same box');
  // Lab Report 3 graded 50, and Blackboard's overall now 80: the open view follows, and the what-if for it goes.
  p.books._101_1 = regraded({ _603_1: 50 }, 80);
  p.UI.render();
  await settle(10);
  assert.deepEqual(totals(p), ['80%', '80%', '70.66%'], 'as a fresh page shows it');
  assert.match(p.box().textContent, /Your grade for Lab Report 3 is in, so your what-if score for it is gone\./);
  assert.equal(p.store.data[UKEY]?._101_1?.s?._603_1, undefined, 'and it leaves the store');
  // What you typed since the page loaded stays; a real grade that changes takes away the what-if typed over it.
  await typeScore(p, '_602_1', 80);
  await typeScore(p, '_601_1', 100);
  p.books._101_1 = regraded({ _603_1: 50, _601_1: 95 }, 81);
  p.UI.render();
  await settle(10);
  assert.match(p.box().textContent, /Your grade for Lab Report 1 changed, so your what-if score for it is gone\./);
  assert.deepEqual(totals(p), ['81%', '82%', '82%'], 'Lab Report 2 at 80 still counts');
  assert.deepEqual(Object.keys(p.store.data[UKEY]._101_1.s), ['_602_1']);
});

// Codex B4 #2: Glaze 2.2's scores move in one step in the worker, or not at all.
const LEGACY = () => ({ _101_1: { _603_1: 100 }, _777_1: { _1_1: 5 } });
const ACCOUNT = () => ({ _101_1: { s: { _601_1: [45, 90] }, h: ['_602_1'], p: [], c: 95, at: 1 } });
test('Ultra what-if migration: with every read working, other scores, work left out and the GPA grade stay; only the moved entry leaves the old store', async () => {
  const store = shared({ whatIf: LEGACY(), [UKEY]: ACCOUNT() });
  const p = ultraPage({ store });
  p.UI.render();
  await settle(14);
  const rec = store.data[UKEY]._101_1;
  assert.deepEqual(Object.fromEntries(Object.entries(rec.s).map(([k, v]) => [k, v.slice(0, 2)])), { _601_1: [45, 90], _603_1: [100, null] });
  assert.deepEqual([rec.h, rec.c], [['_602_1'], 95]);
  assert.deepEqual(store.data.whatIf, { _777_1: { _1_1: 5 } });
});

test('Ultra what-if migration: a failed read of your record changes nothing, and is tried again later', async () => {
  const store = shared({ whatIf: LEGACY(), [UKEY]: ACCOUNT() });
  const p = ultraPage({ store, failGet: (keys) => keys.includes(UKEY) });
  p.UI.render();
  await settle(14);
  assert.deepEqual(store.data[UKEY], ACCOUNT(), 'your scores and the work you left out are still there');
  assert.deepEqual(store.data.whatIf, LEGACY(), 'and nothing left the old store');
  assert.equal(p.box(), null, 'no calculator over a record that could not be read');
});

test("Ultra what-if migration: a failed read of the old store moves nothing and deletes nothing of it", async () => {
  const store = shared({ whatIf: LEGACY(), [UKEY]: ACCOUNT() });
  const p = ultraPage({ store, failGet: (keys) => keys.includes('whatIf') });
  p.UI.render();
  await settle(14);
  assert.deepEqual(store.data.whatIf, LEGACY());
  assert.deepEqual(store.data[UKEY], ACCOUNT());
});

test("Ultra what-if migration: a failed second read of the old store (the clean-up's) never deletes another course's scores", async () => {
  let n = 0;
  const store = shared({ whatIf: LEGACY(), [UKEY]: ACCOUNT() });
  const p = ultraPage({ store, failGet: (keys) => keys.includes('whatIf') && ++n === 2 });
  p.UI.render();
  await settle(14);
  assert.deepEqual(store.data.whatIf?._777_1, { _1_1: 5 }, 'the course not opened keeps its score');
});

test('Ultra what-if migration: a write that fails keeps both stores as they were', async () => {
  const store = shared({ whatIf: LEGACY(), [UKEY]: ACCOUNT() });
  store.fail.add(UKEY);
  const p = ultraPage({ store });
  p.UI.render();
  await settle(14);
  assert.deepEqual(store.data.whatIf, LEGACY());
  assert.deepEqual(store.data[UKEY], ACCOUNT());
});

test('Ultra what-if migration: a Clear all made while the old store was being read keeps those scores cleared', async () => {
  const store = shared({ whatIf: LEGACY() });
  const held = { on: true, queue: [] };
  const p = ultraPage({ store, held });
  p.UI.render(); // reads asked at U_NOW, held
  await settle(10);
  const clear = await store.send({ type: 'glaze:whatif', op: 'clear', key: UKEY, at: U_NOW + 100 }, { id: WORKER_ID, tab: { id: 2 }, frameId: 0, url: `${UO}/ultra/grades` });
  assert.deepEqual(clear, { ok: true });
  p.release(); // the old read answers after the clear
  await settle(14);
  assert.equal(store.data[UKEY]?._101_1?.s?._603_1, undefined, 'not brought back past the clear');
  await open(p);
  await settle(10);
  assert.equal(totals(p)[1], '88%');
  assert.deepEqual(store.data.whatIf, { _777_1: { _1_1: 5 } }, 'cleared, so gone from the old store too; other courses stay');
});

// Codex B4 fix verification: the worker's answer to the move held back until the test lets it (a slow reply).
const lateMove = (store) => {
  const late = [];
  const real = (store.send = serviceWorker(store));
  store.send = (m, s) => (m.op === 'legacy' ? real(m, s).then((r) => new Promise((ok) => late.push(() => ok(r)))) : real(m, s));
  return () => { while (late.length) late.shift()(); };
};
test("Ultra what-if migration: a move answered after the gradebook brought that item's grade shows the grade, not the old score", async () => {
  const store = shared({ whatIf: LEGACY() });
  const release = lateMove(store);
  const p = ultraPage({ store });
  p.UI.render();
  await settle(14);
  await open(p);
  p.books._101_1 = regraded({ _603_1: 50 }, 80);
  p.UI.render();
  await settle(10);
  assert.deepEqual(totals(p).slice(0, 2), ['80%', '80%']);
  release();
  await settle(14);
  assert.deepEqual(totals(p).slice(0, 2), ['80%', '80%'], 'the old 100 stays out');
  assert.match(p.box().textContent, /Your grade for Lab Report 3 is in, so your what-if score for it is gone\./);
  assert.equal(store.data[UKEY]?._101_1?.s?._603_1, undefined, 'and it leaves the store');
});

test('Ultra what-if migration: a move answered after a Clear all shows nothing, and a later edit keeps it cleared', async () => {
  const store = shared({ whatIf: LEGACY() });
  const release = lateMove(store);
  const p = ultraPage({ store });
  p.UI.render();
  await settle(14);
  await open(p);
  const clear = await store.send({ type: 'glaze:whatif', op: 'clear', key: UKEY, at: U_NOW - 1 }, { id: WORKER_ID, tab: { id: 2 }, frameId: 0, url: `${UO}/ultra/grades` });
  assert.deepEqual(clear, { ok: true });
  release();
  await settle(14);
  assert.equal(totals(p)[1], '88%', 'not brought back on the page');
  await typeScore(p, '_602_1', 80);
  assert.deepEqual(Object.keys(store.data[UKEY]._101_1.s), ['_602_1'], 'nor by the next edit');
});

test('Ultra what-if migration: a whole-record write while the move is on its way waits for it, so the moved score stays (a refresh, an edit)', async () => {
  for (const change of ['refresh', 'edit']) {
    const store = shared({ whatIf: LEGACY(), [UKEY]: ACCOUNT() });
    const release = lateMove(store);
    const p = ultraPage({ store });
    p.UI.render();
    await settle(14);
    await open(p);
    if (change === 'refresh') { p.books._101_1 = regraded({ _601_1: 95 }, 81); p.UI.render(); await settle(10); } // Lab Report 1's what-if goes
    else await typeScore(p, '_604_1', 70);
    release();
    await settle(20);
    assert.equal(store.data[UKEY]._101_1.s._603_1?.[0], 100, `${change}: the moved score is kept`);
    if (change === 'edit') assert.equal(store.data[UKEY]._101_1.s._604_1?.[0], 70, 'and so is the edit');
    assert.equal(store.data.whatIf?._101_1, undefined, `${change}: and it has left the old store`);
  }
});

test('Ultra what-if: Fill and Undo preserve a saved score whose migration answers late', async () => {
  const store = shared({
    whatIf: { _101_1: { _603_1: 60 } },
    [UKEY]: { _101_1: { s: {}, h: ['_603_1'], p: [], c: null, at: U_NOW - 1000 } },
  });
  const release = lateMove(store);
  const p = ultraPage({ store });
  p.UI.render();
  await settle(14);
  await open(p);
  // Lab Report 3 is left out, so a fill changes only Lab Report 2. A native disabled button cannot be clicked.
  const fill = byText(p.box(), 'Full marks');
  if (!fill.disabled) fill.fire('click');
  release();
  await settle(20);
  const undo = byText(p.box(), 'Undo');
  if (!undo.hidden) undo.fire('click');
  await settle(14);
  assert.equal(scoreOf(p, '_603_1').value, '60', 'Undo must not remove the saved score that arrived after the fill');
  assert.equal(store.data[UKEY]._101_1.s._603_1?.[0], 60, 'the migrated score stays stored');
  // Once migration has finished, the fill is available and Undo still preserves the saved score.
  assert.ok(!byText(p.box(), 'Full marks').disabled);
  byText(p.box(), 'Full marks').fire('click');
  await settle(10);
  assert.equal(scoreOf(p, '_602_1').value, '100');
  byText(p.box(), 'Undo').fire('click');
  await settle(14);
  assert.equal(scoreOf(p, '_602_1').value, '');
  assert.equal(store.data[UKEY]._101_1.s._603_1?.[0], 60);
});

test('Ultra what-if: a course with no overall grade is an estimate from the share of points, and says so', async () => {
  const p = ultraPage({ path: '/ultra/courses/_102_1/grades', books: { _102_1: ufix('grades-status').results } });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  const text = p.box().textContent;
  assert.match(text, /This course has no overall grade in Blackboard\./);
  assert.match(text, /Estimate now85%/);
  assert.ok(find(p.box(), (e) => e.className === 'gz-calc-tag' && e.textContent === 'Estimate'), 'marked in its heading');
  assert.doesNotMatch(text, /Blackboard now/, "no figure of Blackboard's to show");
});

test("Ultra what-if: an overall grade written only as a letter can't check the recipe, so the figures are an estimate and say why", async () => {
  const letter = ufix('grades').results.map((r) => (r.column.externalGrade ? { ...r, displayGrade: { isOverride: false, requiresSchemaKnowledgeToDisplay: true, text: 'B+' } } : r));
  const p = ultraPage({ books: { _101_1: letter } });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  const text = p.box().textContent;
  assert.match(text, /Glaze can't work out this course's overall grade: Blackboard shows no overall number to check it against\./);
  assert.doesNotMatch(text, /Blackboard now/, 'the recipe\'s figure is not shown as Blackboard\'s');
  assert.match(text, /These figures are an estimate/);
  assert.ok(find(p.box(), (e) => e.className === 'gz-calc-tag' && e.textContent === 'Estimate'), 'marked in its heading');
});

test("Ultra GPA: on Grades, above the terms, this term's courses with Blackboard's grade or an estimate, schemas asked once", async () => {
  // Each course's gradebook through courses/ultra.js's reader (not the page's own requests); the page's own answers aren't used.
  const p = ultraPage({ path: '/ultra/grades', enhance: { gpa: true }, books: {}, answers: { '/gradebook/schemas': { results: [] }, '/courses/_101_1/gradebook/grades?': { results: ufix('grades').results }, '/courses/_102_1/gradebook/grades?': { results: ufix('grades-status').results }, '/gradebook/grades?': { results: [] } } });
  p.UI.render();
  await settle(12);
  p.UI.render();
  await settle(12);
  const box = p.gpa();
  assert.equal(box.nextElementSibling, p.doc.querySelector('div.base-grades'), 'above the term carousel, not in it');
  // 88% is a B+ (3.3) and the estimate's 85% a B (3.0) on the common scale: 3.15. The other two have no grade yet.
  assert.match(box.textContent, /3\.15Fall 2026/);
  const cells = box.all((e) => e.className === 'gz-gpa-grade').map((e) => e.textContent);
  assert.deepEqual(cells, ['B+ · 88% · 3.30', 'B · 85% · 3.00 · Estimate', 'No grade yet', 'No grade yet']);
  assert.match(box.textContent, /From your current grades in Blackboard/);
  const schemas = p.state.asked.filter(([, , u]) => /schemas/.test(u));
  assert.deepEqual(schemas, [['GET', 'error', '/learn/api/public/v1/courses/_101_1/gradebook/schemas?limit=200']], 'only for a course with an overall grade');
  const books = p.state.asked.filter(([, , u]) => /gradebook\/grades/.test(u));
  assert.equal(books.length, 4, 'each course once');
  assert.ok(books.every(([m, r, u]) => m === 'GET' && r === 'error' && u.startsWith('/learn/api/v1/courses/')));
});

test("Ultra GPA: the teacher's overall column uses its grading scale instead of the default", async () => {
  const rows = ufix('grades-teacher').results;
  rows.find((r) => r.column.effectiveColumnName === 'Overall Grade').column.gradingSchemaId = '_403_1';
  const schemas = ufix('schemas').results;
  schemas.find((s) => s.id === '_403_1').symbols.forEach((s, i) => { s.lowerBound = [85, 75, 65, 55, 0][i]; });
  const p = ultraPage({ path: '/ultra/grades', enhance: { gpa: true }, books: {}, answers: {
    '/gradebook/schemas': { results: schemas },
    '/courses/_101_1/gradebook/grades?': { results: rows },
    '/gradebook/grades?': { results: [] },
  } });
  p.UI.render();
  await settle(20);
  assert.equal(p.gpa().querySelector('.gz-gpa-grade').textContent, 'B · 75% · 3.00');
  assert.equal(p.state.asked.filter(([, , u]) => /schemas/.test(u)).length, 1, 'the selected teacher column needs its schema too');
});

// The public content API's answer for a course, as B4 measured it: id, parentId, title, body, contentHandler.id and
// availability.available only. An Ultra document is a page whose text can sit in its blocks (its children).
for (const part of ['grades', 'schemas']) test(`GZ-01: truncated ${part} suppress GPA totals and current-term history calculations`, async () => {
  const partial = (results) => ({ results, paging: { nextPage: '?offset=200' } });
  const p = ultraPage({ path: '/ultra/grades', enhance: { gpa: true }, books: {}, answers: {
    '/gradebook/schemas': part === 'schemas' ? partial([]) : { results: [] },
    '/courses/_101_1/gradebook/grades?': part === 'grades' ? partial(ufix('grades').results) : { results: ufix('grades').results },
    '/courses/_102_1/gradebook/grades?': { results: ufix('grades-status').results },
    '/gradebook/grades?': { results: [] },
  } });
  let histories = 0;
  p.ctx.GZ_GPA_TERMS = { draw: () => histories++, stop() {} };
  p.UI.render(); await settle(30);
  assert.match(p.gpa().textContent, /needs the complete gradebook/);
  assert.equal(p.gpa().querySelector('.gz-gpa-fig'), null, 'do not calculate a GPA from the remaining courses');
  const history = p.gpa().querySelector('.gz-gpa-hist');
  history.open = true; history.fire('toggle'); await settle(20);
  assert.equal(histories, 0, 'do not save or project the incomplete current term through the history panel');
  assert.match(p.gpa().querySelector('.gz-gpa-hist-body').textContent, /needs the complete gradebook/);
});

const CONTENTS = { results: [
  { id: '_720_1', parentId: '_700_1', title: 'Week 1', contentHandler: { id: 'resource/x-bb-folder' }, availability: { available: 'Yes' } },
  { id: '_721_1', parentId: '_720_1', title: 'Reading: cells', body: '<p>The cell membrane.</p>', contentHandler: { id: 'resource/x-bb-document' }, availability: { available: 'Yes' } },
  { id: '_722_1', parentId: '_700_1', title: 'Course Syllabus', contentHandler: { id: 'resource/x-bb-document' }, availability: { available: 'Yes' } },
  { id: '_723_1', parentId: '_722_1', title: 'Block', body: '<p>Instructor: Dr. Ada Lovelace</p><p>Email: ada@example.edu</p><p>Grading scale: A 93, B 83, C 73, D 63, F 0</p>', contentHandler: { id: 'resource/x-bb-document' }, availability: { available: 'Yes' } },
  { id: '_724_1', parentId: '_700_1', title: 'Syllabus (next term)', body: '<p>Not yet.</p>', contentHandler: { id: 'resource/x-bb-document' }, availability: { available: 'No' } },
] };

test('Ultra syllabus import: on the outline under Ultra\'s details, from a document of the course, kept by site, user and course', async () => {
  const p = ultraPage({ path: '/ultra/courses/_101_1/outline', enhance: { syllabus: true }, books: {}, answers: { '/contents?': CONTENTS } });
  vm.runInContext(read('planner/page/syllabus.js'), p.ctx);
  const S = p.ctx.GZ_SYL_UI;
  S.sync(true);
  await settle(12);
  const bar = p.doc.getElementById('gz-syl');
  assert.equal(p.doc.querySelector('div.js-details-and-actions').nextElementSibling, bar, "a block of its own under Ultra's details and actions");
  assert.match(bar.className, /outline-action-block/);
  byText(bar, 'Import a syllabus').fire('click');
  await settle(12);
  const dlg = p.doc.getElementById('gz-syl-dlg');
  assert.equal(dlg.open, true);
  const sel = p.doc.getElementById('gz-syl-doc');
  // Documents only, available ones only, a syllabus first; a page's text is its blocks'.
  assert.deepEqual(sel.children.map((o) => o.textContent), ['Course Syllabus', 'Reading: cells']);
  assert.deepEqual(p.state.asked.map(([m, r, u]) => [m, r, u]), [['GET', 'error', '/learn/api/public/v1/courses/_101_1/contents?recursive=true&limit=200&fields=id,parentId,title,body,contentHandler.id,contentHandler.isBbPage,availability.available']]);
  sel.value = '0';
  byText(dlg, 'Read this document').fire('click');
  await settle(12);
  assert.match(dlg.textContent, /Check what Glaze found/);
  assert.match(dlg.textContent, /Dr\. Ada Lovelace/);
  assert.doesNotMatch(dlg.textContent, /Not yet/);
  byText(dlg, 'Save').fire('click');
  await settle(20);
  const kept = p.store.data[`syllabus:${UO}/_900_1/_101_1`];
  assert.ok(kept, 'kept under this site, user and course');
  assert.deepEqual(kept.scale, [['A', 93], ['B', 83], ['C', 73], ['D', 63], ['F', 0]]);
  assert.match(dlg.textContent, /Blackboard's own weights are the ones that count/);
});

// Ultra documents as bb.wpunj.edu answered (2026-10-26), with synthetic names and text: a document is a folder with
// contentHandler.isBbPage, its text in document children ("blocks") titled like it, "ultraDocumentBody" or anything; a
// block's body can be only a file's anchor (data-bbfile, HTML-escaped JSON, on /bbcswebdav/ of the site), or text and files.
const bbfile = (rid, name, mimeType, more = {}) => {
  const j = JSON.stringify({ linkName: name, displayName: name, mimeType, alternativeText: name, render: 'inline', resourceUrl: `/bbcswebdav/xid-${rid}_1`, viewerUrl: `/ultra/viewer/${rid}`, ...more });
  return `<div><div><a href="${UO}/bbcswebdav/pid-9${rid}-dt-content-rid-${rid}_1/xid-${rid}_1" data-bbfile="${j.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></a></div></div>`;
};
const item = (id, parentId, title, handler, more = {}) => ({ id, parentId, title, contentHandler: { id: `resource/x-bb-${handler}`, ...(handler === 'folder' && { isBbPage: !!more.page }) }, availability: { available: 'Yes' }, ...(more.body != null && { body: more.body }) });
const PAGES = { results: [
  item('_800_1', '_700_1', 'Week 1', 'folder'),
  item('_801_1', '_700_1', 'Welcome', 'folder', { page: true }),
  item('_802_1', '_801_1', 'Welcome', 'document', { body: '<p>Welcome to the course.</p>' }),
  item('_803_1', '_801_1', 'ultraDocumentBody', 'document', { body: '<p>Read the course outline first.</p>' }),
  item('_804_1', '_700_1', 'Course Syllabus', 'folder', { page: true }),
  item('_805_1', '_804_1', 'ultraDocumentBody', 'document', { body: `<p>Office hours: Thursday 10:00-11:30</p>${bbfile(501, 'Grade chart.jpg', 'image/jpeg')}<p>Final exam week</p>${bbfile(502, 'Missing.pdf', 'application/pdf')}${bbfile(503, 'Syllabus 1234.pdf', 'application/pdf')}` }),
  item('_806_1', '_700_1', 'Math Syllabus', 'folder', { page: true }),
  item('_807_1', '_806_1', 'Math Syllabus', 'document', { body: bbfile(504, 'Math Syllabus Fall.pdf', 'application/pdf') }),
] };
// A file Ultra's /bbcswebdav/ address answers (after its redirect to the file store), its fetches noted in got.
const served = (got, size, type) => (url, o) => {
  got.push({ url: url.replace(UO, ''), credentials: o?.credentials, redirect: o?.redirect, signal: o?.signal });
  return new Response(new Uint8Array(size), { headers: { 'content-length': String(size), 'content-type': type } });
};
// The outline with PAGES, the import dialog open; GZ_IMPORT stands in for planner/page/import.js.
const docsPage = async (GZ_IMPORT, files = {}, setup = () => {}) => {
  const p = ultraPage({ path: '/ultra/courses/_101_1/outline', enhance: { syllabus: true }, books: {}, answers: { '/contents?': PAGES, ...files } });
  p.ctx.GZ_IMPORT = GZ_IMPORT;
  p.ctx.File = File;
  setup(p);
  vm.runInContext(read('planner/page/syllabus.js'), p.ctx);
  p.ctx.GZ_SYL_UI.sync(true);
  await settle(12);
  byText(p.doc.getElementById('gz-syl'), 'Import a syllabus').fire('click');
  await settle(12);
  const dlg = p.doc.getElementById('gz-syl-dlg');
  const pick = async (title) => {
    const sel = p.doc.getElementById('gz-syl-doc');
    sel.value = String(sel.children.findIndex((o) => o.textContent === title));
    byText(dlg, 'Read this document').fire('click');
    await settle(20);
  };
  return { ...p, dlg, pick, status: () => find(dlg, (e) => /\bgz-syl-status\b/.test(e.className)).textContent, readText: () => find(dlg, (e) => e.tagName === 'PRE')?.textContent || '' };
};
const SYL_TEXT = 'Instructor: Dr. Test Person\nEmail: test.person@example.edu\nGrading scale: A 93, B 83, C 73, D 63, F 0';

test('Ultra syllabus import: a document is a page (a folder Ultra marks isBbPage) listed under its own title, its blocks read together in order', async () => {
  const p = await docsPage({ read: async () => ({ text: '', ocr: null }), note: () => '', doubt: () => false });
  const sel = p.doc.getElementById('gz-syl-doc');
  assert.deepEqual(sel.children.map((o) => o.textContent), ['Course Syllabus', 'Math Syllabus', 'Welcome'], 'pages, not their blocks ("ultraDocumentBody"), syllabus-like first');
  const asked = p.state.asked.map(([, , u]) => u);
  assert.deepEqual(asked, ['/learn/api/public/v1/courses/_101_1/contents?recursive=true&limit=200&fields=id,parentId,title,body,contentHandler.id,contentHandler.isBbPage,availability.available'], 'no file is fetched while listing');
  assert.doesNotMatch(asked[0], /contentDetail|contentHandler(,|&|$)/, 'never contentDetail or the whole contentHandler (LTI secrets)');
  await p.pick('Welcome');
  assert.match(p.dlg.textContent, /Check what Glaze found/);
  assert.match(p.readText(), /Welcome to the course\.[\s\S]*Read the course outline first\./, 'both blocks, in order');
});

test("Ultra syllabus import: a page whose only block is a file's link reads the file, fetched with the session, into the review", async () => {
  const got = [], reads = [];
  const GZ_IMPORT = { read: async (file, opts) => { reads.push({ file, opts }); return { text: SYL_TEXT, ocr: null }; }, note: () => '', doubt: () => false };
  const p = await docsPage(GZ_IMPORT, { '/bbcswebdav/pid-9504-': served(got, 2048, 'application/pdf') });
  assert.equal(got.length, 0, 'not fetched before the click');
  await p.pick('Math Syllabus');
  assert.deepEqual(got.map(({ url, credentials, redirect }) => ({ url, credentials, redirect })), [{ url: '/bbcswebdav/pid-9504-dt-content-rid-504_1/xid-504_1', credentials: 'same-origin', redirect: undefined }], 'same-origin credentials, the redirect to the file store followed');
  assert.equal(reads.length, 1);
  assert.equal(reads[0].file.name, 'Math Syllabus Fall.pdf');
  assert.equal(reads[0].file.type, 'application/pdf');
  assert.equal(reads[0].opts.signal, got[0].signal, 'one AbortController for the fetch and the read');
  assert.match(p.dlg.textContent, /Check what Glaze found/);
  assert.match(p.dlg.textContent, /Dr\. Test Person/);
  assert.match(p.readText(), /Grading scale: A 93/);
});

test("Ultra syllabus import: a block's text and its files are read in the block's order; a file that fails is left out, and pictures' OCR is noted", async () => {
  const got = [], reads = [];
  const out = { 'Grade chart.jpg': { text: 'Homework 40%\nExams 60%', ocr: { pages: 1, conf: 70, unsure: ['Homework 40%'] } }, 'Syllabus 1234.pdf': { text: SYL_TEXT, ocr: null } };
  const GZ_IMPORT = { read: async (file) => { reads.push(file.name); return out[file.name]; }, note: (o) => `OCR ${o.pages} ${o.conf} ${o.unsure.join('|')} ${o.blank}`, doubt: (o, line) => o.unsure.some((u) => line.includes(u)) };
  const p = await docsPage(GZ_IMPORT, {
    '/bbcswebdav/pid-9501-': served(got, 1000, 'image/jpeg'),
    '/bbcswebdav/pid-9502-': (url) => { got.push({ url: url.replace(UO, '') }); return { ok: false, status: 404 }; },
    '/bbcswebdav/pid-9503-': served(got, 3000, 'application/pdf'),
  });
  await p.pick('Course Syllabus');
  assert.deepEqual(got.map((g) => g.url.split('/')[2]), ['pid-9501-dt-content-rid-501_1', 'pid-9502-dt-content-rid-502_1', 'pid-9503-dt-content-rid-503_1'], 'in document order');
  assert.deepEqual(reads, ['Grade chart.jpg', 'Syllabus 1234.pdf'], 'the file that failed to fetch is skipped');
  const text = p.readText();
  const at = ['Office hours: Thursday', 'Homework 40%', 'Final exam week', 'Instructor: Dr. Test Person'].map((s) => text.indexOf(s));
  assert.ok(at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])), `in order: ${JSON.stringify(text)}`);
  assert.match(p.dlg.textContent, /Dr\. Test Person/);
  assert.match(p.dlg.textContent, /OCR 1 70 Homework 40% 0/, "the picture's OCR, for the review's note");
});

test("Ultra syllabus import: a document with nothing readable says so; a file's read stops with Stop, and when the dialog closes", async () => {
  const held = [];
  const GZ_IMPORT = { read: (file, opts) => new Promise((resolve, reject) => { held.push({ opts, resolve }); opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { cancelled: true }))); }), note: () => '', doubt: () => false };
  let fail = true;
  const got = [];
  const p = await docsPage(GZ_IMPORT, { '/bbcswebdav/pid-9504-': (url, o) => (fail ? { ok: false, status: 403 } : served(got, 2048, 'application/pdf')(url, o)) });
  await p.pick('Math Syllabus');
  assert.equal(p.status(), "Glaze couldn't read that file.");
  assert.doesNotMatch(p.dlg.textContent, /Check what Glaze found/);
  fail = false;
  await p.pick('Math Syllabus');
  assert.equal(held.length, 1);
  assert.equal(p.status(), 'Reading…');
  const stop = byText(p.dlg, 'Stop reading');
  assert.equal(stop.hidden, false);
  stop.fire('click');
  await settle(12);
  assert.equal(held[0].opts.signal.aborted, true);
  assert.equal(p.status(), 'Stopped.');
  assert.equal(stop.hidden, true);
  await p.pick('Math Syllabus');
  assert.equal(held.length, 2);
  p.dlg.close();
  await settle(12);
  assert.equal(held[1].opts.signal.aborted, true, 'closing the dialog calls the read off');
  held[1].resolve({ text: SYL_TEXT, ocr: null });
  await settle(12);
  assert.doesNotMatch(p.dlg.textContent, /Check what Glaze found/);
});

test('syllabus file and document picker warnings follow the visible read', async () => {
  const held = [], notices = [];
  const p = await docsPage({ read: () => new Promise((_, reject) => held.push(reject)) },
    { '/bbcswebdav/pid-9504-': (url, o) => served([], 2048, 'application/pdf')(url, o) });
  p.ctx.GZ_I18N = { ...p.ctx.GZ_I18N, notice: (text) => notices.push(text) };
  p.doc.getElementById('gz-syl-file').files = [{ name: 'Private.pdf' }];
  const file = () => byText(p.dlg, 'Read it').fire('click');
  file(); await settle(12);
  file(); await settle(12);
  held.shift()(new Error('Private.pdf'));
  await settle(12);
  assert.deepEqual(notices, [], 'a replaced file read stays quiet');
  held.shift()(new Error('Private.pdf'));
  await settle(12);
  const generic = "Glaze couldn't read that file.";
  assert.equal(p.status(), generic);
  assert.deepEqual(notices, [generic]);
  await p.pick('Math Syllabus');
  held.shift()(Object.assign(new Error('That file is too large.'), { mine: true }));
  await settle(12);
  assert.equal(p.status(), 'That file is too large.');
  assert.deepEqual(notices, [generic, 'That file is too large.']);
  p.ctx.GZ_DOCTEXT = { ...p.ctx.GZ_DOCTEXT, tokens() { throw new Error('document reader'); } };
  await p.pick('Math Syllabus');
  assert.equal(p.status(), generic);
  assert.deepEqual(notices, [generic, 'That file is too large.', generic]);
  file(); await settle(12);
  p.dlg.close();
  held.shift()(new Error('late failure'));
  await settle(12);
  assert.equal(notices.length, 3);
});

// Hold a code load across a close, another click, or a course change.
const holdSylNeed = (p, wanted) => {
  const need = p.ctx.GZ_CTX.need, held = [];
  p.ctx.GZ_CTX.need = (file, ready) => file === wanted ? new Promise((resolve) => held.push(() => resolve(need(file, ready)))) : need(file, ready);
  return held;
};

test('Ultra syllabus import: closing while the importer loads never starts the file reader', async () => {
  const reads = [], got = [];
  let held;
  const p = await docsPage({ read: async (file) => { reads.push(file.name); return { text: SYL_TEXT }; } },
    { '/bbcswebdav/pid-9504-': served(got, 2048, 'application/pdf') }, (p) => { held = holdSylNeed(p, 'planner/page/import.js'); });
  await p.pick('Math Syllabus');
  assert.equal(held.length, 1);
  p.dlg.close();
  held.shift()();
  await settle(12);
  assert.equal(got[0].signal.aborted, true);
  assert.deepEqual(reads, [], 'a closed dialog must not start a reader after its code arrives');
});

test('Ultra syllabus import: leaving the course aborts its read and prevents the next download', async () => {
  const got = [], reads = [];
  const p = await docsPage({ read: (file, opts) => new Promise((resolve) => reads.push({ opts, resolve })) }, {
    '/bbcswebdav/': served(got, 2048, 'application/pdf'),
  });
  await p.pick('Course Syllabus');
  assert.equal(reads.length, 1);
  p.loc.pathname = '/ultra/courses/_102_1/outline';
  p.ctx.GZ_SYL_UI.sync(true);
  await settle(12);
  const aborted = reads[0].opts.signal.aborted;
  reads[0].resolve({ text: SYL_TEXT });
  await settle(12);
  assert.equal(aborted, true, 'navigation must abort the active course read');
  assert.equal(got.length, 1, 'no more files from the course that was left');
  assert.doesNotMatch(p.dlg.textContent, /Check what Glaze found/);
});

test('Ultra syllabus import: an old course picker cannot start a read after navigation', async () => {
  const got = [];
  const p = await docsPage({ read: async () => ({ text: SYL_TEXT }) }, { '/bbcswebdav/': served(got, 2048, 'application/pdf') });
  p.loc.pathname = '/ultra/courses/_102_1/outline';
  p.ctx.GZ_SYL_UI.sync(true);
  await settle(12);
  await p.pick('Math Syllabus');
  assert.equal(got.length, 0, 'the old course needs a new dialog before reading');
});

test('Ultra syllabus import: a replaced read cannot report progress or fetch another file', async () => {
  const got = [], reads = [];
  const p = await docsPage({ read: (file, opts) => new Promise((resolve) => reads.push({ opts, resolve })), note: () => '', doubt: () => false }, {
    '/bbcswebdav/': served(got, 2048, 'application/pdf'),
  });
  await p.pick('Course Syllabus');
  await p.pick('Math Syllabus');
  assert.equal(reads[0].opts.signal.aborted, true);
  reads[1].opts.progress('Current progress');
  reads[0].opts.progress('Old progress');
  const status = p.status();
  reads[0].resolve({ text: 'Old text' });
  await settle(12);
  const downloads = got.length;
  reads[1].resolve({ text: SYL_TEXT });
  await settle(12);
  assert.equal(status, 'Current progress', 'only the current read can update progress');
  assert.equal(downloads, 2, 'a replaced read cannot fetch its remaining files');
  assert.equal(p.readText(), SYL_TEXT);
});

test('Ultra syllabus import: the document is chosen at the click, before the text reader loads', async () => {
  const got = [];
  let held;
  const p = await docsPage({ read: async () => ({ text: SYL_TEXT }), note: () => '', doubt: () => false },
    { '/bbcswebdav/': served(got, 2048, 'application/pdf') }, (p) => { held = holdSylNeed(p, 'core/doctext.js'); });
  await p.pick('Math Syllabus');
  p.doc.getElementById('gz-syl-doc').value = '2'; // Welcome, with no new read click.
  held.shift()();
  await settle(12);
  assert.equal(got.length, 1, 'the clicked document is read even if the selection changes while loading');
  assert.equal(p.readText(), SYL_TEXT);
});

// Small bounds exercise the exact byte-limit behavior without allocating large files.
const smallSylLimit = (p) => {
  vm.runInContext(read('core/doctext.js'), p.ctx);
  p.ctx.GZ_DOCTEXT.READ.pdf = 8;
};
const streamedSylFile = (length) => {
  const state = { pulls: 0, cancelled: false };
  const body = new ReadableStream({
    pull(controller) { state.pulls++; controller.enqueue(new Uint8Array(5)); if (state.pulls === 20) controller.close(); },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { state, response: new Response(body, { headers: { 'content-type': 'application/pdf', ...(length == null ? {} : { 'content-length': String(length) }) } }) };
};

test('Ultra syllabus import: a known oversized file is rejected before fetching it', async () => {
  const got = [];
  const pages = structuredClone(PAGES);
  pages.results.find((c) => c.id === '_807_1').body = bbfile(504, 'Too big.pdf', 'application/pdf', { fileSize: 9 });
  const p = await docsPage({ read: async () => ({ text: SYL_TEXT }) }, {
    '/contents?': pages, '/bbcswebdav/': served(got, 9, 'application/pdf'),
  }, smallSylLimit);
  await p.pick('Math Syllabus');
  assert.equal(got.length, 0, 'the metadata already puts the file over the byte limit');
  assert.equal(p.status(), 'That file is too large.');
});

test('Ultra syllabus import: an oversized Content-Length cancels the unread response body', async () => {
  const { state, response } = streamedSylFile(100);
  const p = await docsPage({ read: async () => { assert.fail('oversized files must not be read'); } }, { '/bbcswebdav/': () => response }, smallSylLimit);
  await p.pick('Math Syllabus');
  assert.equal(state.pulls, 0, 'the size header is checked before reading bytes');
  assert.equal(state.cancelled, true, 'rejecting headers must also end the download');
  assert.equal(p.status(), 'That file is too large.');
});

for (const length of [null, 1]) test(`Ultra syllabus import: a ${length == null ? 'missing' : 'false'} size header cannot cause an unbounded download`, async () => {
  const { state, response } = streamedSylFile(length);
  let reads = 0;
  const p = await docsPage({ read: async () => { reads++; return { text: SYL_TEXT }; } }, { '/bbcswebdav/': () => response }, smallSylLimit);
  await p.pick('Math Syllabus');
  assert.equal(state.pulls, 2, 'stop as soon as the received bytes exceed the limit');
  assert.equal(state.cancelled, true, 'cancel the rest of the stream');
  assert.equal(reads, 0);
  assert.equal(p.status(), 'That file is too large.');
});

test('Ultra syllabus import: a file exactly at the download limit retains its bytes, name and type', async () => {
  const files = [];
  const p = await docsPage({ read: async (file) => { files.push(file); return { text: SYL_TEXT }; }, note: () => '', doubt: () => false }, {
    '/bbcswebdav/': () => new Response('12345678', { headers: { 'content-type': 'application/pdf', 'content-length': '8' } }),
  }, smallSylLimit);
  await p.pick('Math Syllabus');
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'Math Syllabus Fall.pdf');
  assert.equal(files[0].type, 'application/pdf');
  assert.equal(await files[0].text(), '12345678');
  assert.equal(p.readText(), SYL_TEXT);
});

for (const [name, anchor] of [
  ['single-quoted attributes', `<a data-bbfile='{"linkName":"Quoted.pdf"}' href='${UO}/bbcswebdav/xid-504_1'></a>`],
  ['a quoted greater-than sign', `<a title="Read > download" data-bbfile="{&quot;linkName&quot;:&quot;Quoted.pdf&quot;}" href="${UO}/bbcswebdav/xid-504_1"></a>`],
]) test(`Ultra syllabus import: file anchors with ${name} are read in place`, async () => {
  const got = [], pages = structuredClone(PAGES);
  pages.results.find((c) => c.id === '_807_1').body = `<p>Before the file</p>${anchor}<p>After the file</p>`;
  const p = await docsPage({ read: async () => ({ text: SYL_TEXT }), note: () => '', doubt: () => false }, {
    '/contents?': pages, '/bbcswebdav/': served(got, 8, 'application/pdf'),
  });
  await p.pick('Math Syllabus');
  assert.equal(got.length, 1, 'valid HTML quoting must not hide a file link');
  assert.equal(p.readText(), `Before the file\n\n${SYL_TEXT}\n\nAfter the file`);
});

test('Ultra syllabus import: only real file anchors on this origin and path are fetched, and only after a trusted click', async () => {
  const got = [], pages = structuredClone(PAGES);
  const data = '{&quot;linkName&quot;:&quot;Linked.pdf&quot;}';
  const urls = ['https://other.example/bbcswebdav/x', `${UO}/learn/api/private`, '/bbcswebdav/../learn/api/private', '//other.example/bbcswebdav/x', 'javascript:alert(1)'];
  pages.results.find((c) => c.id === '_807_1').body = urls.map((u) => `<a data-bbfile="${data}" href="${u}"></a>`).join('')
    + `<a title=' data-bbfile="${data}" href="/bbcswebdav/fake"' href="https://other.example/file"></a>`
    + `<div title='<a data-bbfile="${data}" href="/bbcswebdav/in-title">'></div>`
    + `<!-- <a data-bbfile="${data}" href="/bbcswebdav/in-comment"></a> -->`
    + `<script>const example = '<a data-bbfile="${data}" href="/bbcswebdav/in-script"></a>';</script>`
    + bbfile(504, 'Real.pdf', 'application/pdf');
  const p = await docsPage({ read: async () => ({ text: SYL_TEXT }), note: () => '', doubt: () => false }, {
    '/contents?': pages, '/bbcswebdav/': served(got, 8, 'application/pdf'),
  });
  p.doc.getElementById('gz-syl-doc').value = '1';
  byText(p.dlg, 'Read this document').fire('click', false);
  await settle(12);
  assert.equal(got.length, 0, 'a page script cannot start a download');
  await p.pick('Math Syllabus');
  assert.deepEqual(got.map((f) => f.url), ['/bbcswebdav/pid-9504-dt-content-rid-504_1/xid-504_1']);
  assert.equal(p.readText(), SYL_TEXT);
});

test('Ultra syllabus import: multiple OCR results retain weighted confidence, unsure lines and blank pages', async () => {
  const notes = [];
  const p = await docsPage({
    read: async (file) => file.name.endsWith('.jpg')
      ? { text: 'Chart text', ocr: { pages: 1, conf: 70, unsure: ['Chart text'] } }
      : { text: SYL_TEXT, ocr: { pages: 3, conf: 90, unsure: ['Instructor: Dr. Test Person'], blank: 1 } },
    note: (ocr) => { notes.push(JSON.parse(JSON.stringify(ocr))); return 'OCR note'; },
    doubt: (ocr, line) => !!line && ocr.unsure.some((u) => line.includes(u)),
  }, {
    '/bbcswebdav/pid-9501-': served([], 8, 'image/jpeg'),
    '/bbcswebdav/pid-9503-': served([], 8, 'application/pdf'),
  });
  await p.pick('Course Syllabus');
  assert.deepEqual(notes, [{ pages: 4, conf: 85, unsure: ['Chart text', 'Instructor: Dr. Test Person'], blank: 1 }]);
  assert.match(p.dlg.textContent, /Check this/);
});

// Codex B4 #3: Ultra moves from course to course in one document; what's saved belongs to the course on the page.
const sylPage = () => {
  const p = ultraPage({ path: '/ultra/courses/_101_1/outline', enhance: { syllabus: true }, books: {}, answers: { '/contents?': { results: [] } } });
  vm.runInContext(read('planner/page/syllabus.js'), p.ctx);
  return { ...p, S: p.ctx.GZ_SYL_UI, dlg: () => p.doc.getElementById('gz-syl-dlg') };
};
const pasteAndRead = async (p, text) => {
  p.doc.getElementById('gz-syl-file').files = [];
  p.doc.getElementById('gz-syl-paste').value = text;
  byText(p.dlg(), 'Read it').fire('click');
  await settle(12);
};
test('Ultra syllabus import after moving to another course saves under that course, with its GPA scale (Codex B4 #3)', async () => {
  const p = sylPage();
  p.S.sync(true);
  await settle(12);
  p.loc.pathname = '/ultra/courses/_102_1/outline';
  p.S.sync(true);
  await settle(12);
  byText(p.doc.getElementById('gz-syl'), 'Import a syllabus').fire('click');
  await settle(12);
  await pasteAndRead(p, 'Instructor: Dr. Course Two\nGrading scale: A 90, B 80, C 70, D 60, F 0');
  byText(p.dlg(), 'Save').fire('click');
  await settle(20);
  assert.match(p.store.data[`syllabus:${UO}/_900_1/_102_1`]?.prof?.name || '', /Course Two/);
  assert.equal(p.store.data[`syllabus:${UO}/_900_1/_101_1`], undefined, 'nothing under the course the page showed before');
});

test("Ultra syllabus import: a date ticked for To Do becomes the student's own task, under the Ultra account (B2's todo key)", async () => {
  const p = sylPage();
  p.state.settings.enhance.todo = true;
  p.S.sync(true);
  await settle(12);
  byText(p.doc.getElementById('gz-syl'), 'Import a syllabus').fire('click');
  await settle(12);
  await pasteAndRead(p, 'Instructor: Dr. Ada\nMidterm exam: October 28, 2026');
  const task = find(p.dlg(), (e) => /\bgz-syl-task\b/.test(e.className));
  assert.ok(task, 'offered while Better To Do is on');
  task.checked = true;
  byText(p.dlg(), 'Save').fire('click');
  await settle(20);
  assert.doesNotMatch(p.dlg()?.textContent || '', /could not be added to To Do/);
  const todo = JSON.stringify(p.store.data[`todo:${UO}/_900_1`] || null);
  assert.match(todo, /Midterm exam/);
  assert.match(todo, /2026-10-28/);
  assert.match(todo, /syl-_101_1-/, 'the task id names the course');
});

test('Ultra syllabus import: a review left open while the page moved to another course is not saved', async () => {
  const p = sylPage();
  p.S.sync(true);
  await settle(12);
  byText(p.doc.getElementById('gz-syl'), 'Import a syllabus').fire('click');
  await settle(12);
  await pasteAndRead(p, 'Instructor: Dr. Course One');
  p.loc.pathname = '/ultra/courses/_102_1/outline';
  p.S.sync(true);
  await settle(12);
  byText(p.dlg(), 'Save').fire('click');
  await settle(20);
  assert.equal(Object.keys(p.store.data).filter((k) => k.startsWith('syllabus:')).length, 0, 'saved under neither course');
  assert.match(p.dlg().textContent, /Not saved: this page now shows another course\./);
});

test('Ultra syllabus import: a save that finishes after another course opened the dialog leaves that dialog open (Codex B4 fix verification)', async () => {
  const p = sylPage();
  const real = p.store.send;
  const late = [];
  p.store.send = (m, s) => (m.type === 'glaze:syllabus' ? real(m, s).then((r) => new Promise((ok) => late.push(() => ok(r)))) : real(m, s));
  p.S.sync(true);
  await settle(12);
  byText(p.doc.getElementById('gz-syl'), 'Import a syllabus').fire('click');
  await settle(12);
  await pasteAndRead(p, 'Instructor: Dr. Course One');
  byText(p.dlg(), 'Save').fire('click');
  await settle(20);
  p.loc.pathname = '/ultra/courses/_102_1/outline';
  p.S.sync(true);
  await settle(12);
  byText(p.doc.getElementById('gz-syl'), 'Import a syllabus').fire('click');
  await settle(12);
  const b = p.dlg();
  assert.equal(b?.open, true);
  while (late.length) late.shift()();
  await settle(20);
  assert.match(p.store.data[`syllabus:${UO}/_900_1/_101_1`]?.prof?.name || '', /Course One/, 'the first is saved under its course');
  assert.equal(p.dlg(), b, 'the new dialog stays');
  assert.equal(b.open, true);
});

test('an Ultra page may change only its own site’s grade records, by its own ids', async () => {
  const store = shared();
  const send = serviceWorker(store);
  const from = (url) => ({ id: WORKER_ID, tab: { id: 3 }, frameId: 0, url });
  const at = Date.now();
  const op = (key, cid = '_101_1') => ({ type: 'glaze:whatif', op: 'grade', key, cid, c: 90, at });
  assert.deepEqual(await send(op(UKEY), from(`${UO}/ultra/courses/_101_1/grades`)), { ok: false, error: 'sender' }, 'not a site Glaze has found to be Ultra');
  await store.worker.set({ ultra: [UO] });
  assert.deepEqual(await send(op(UKEY), from(`${UO}/ultra/courses/_101_1/grades`)), { ok: true });
  assert.deepEqual(await send(op(UKEY), from(`${UO}/webapps/portal`)), { ok: false, error: 'sender' }, 'not an Ultra page');
  assert.deepEqual(await send(op(UKEY), from('http://lms.example.edu/ultra/grades')), { ok: false, error: 'sender' }, 'not https');
  assert.deepEqual(await send(op('whatIf:https://other.example.edu:_900_1'), from(`${UO}/ultra/grades`)), { ok: false, error: 'sender' });
  assert.deepEqual(await send(op(UKEY, '../1'), from(`${UO}/ultra/grades`)), { ok: false, error: 'sender' });
  const gpa = (key) => send({ type: 'glaze:gpa', key, patch: { c: 4 } }, from(`${UO}/ultra/grades`));
  assert.equal((await gpa(`ultra:${UO}/_101_1`)).ok, true);
  assert.deepEqual(await gpa(`canvas:${UO}/101`), { ok: false, error: 'sender' }, "Canvas's keys aren't an Ultra page's");
  const sylKey = `syllabus:${UO}/_900_1/_101_1`;
  assert.equal((await send({ type: 'glaze:syllabus', key: sylKey, rec: { prof: { name: 'Dr. Ada' } }, at }, from(`${UO}/ultra/courses/_101_1/outline`))).ok, true);
  assert.equal((await send({ type: 'glaze:gpaterms', key: `gpaTerms:${UO}:_900_1`, op: 'goal', goal: { k: 'cum', v: 3.5 }, at, base: 0 }, from(`${UO}/ultra/grades`))).ok, true);
  assert.equal((await send({ type: 'glaze:insights', key: `insights:${UO}/_900_1`, op: 'clear', at }, from(`${UO}/ultra/course`))).ok, true);
  assert.deepEqual(Object.keys(store.data).sort(), [`gpaTerms:${UO}:_900_1`, `insights:${UO}/_900_1`, sylKey, UKEY, "ultra"].sort());
});


test('review: redraw toggle events do not reset the retry budget', async () => {
  const p = flaky();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  const requests = () => p.state.asked.filter(([, , u]) => u.includes('gradebook/grades')).length;
  p.box().fire('toggle'); // Native details queues this when a redraw restores open=true.
  await settle(10);
  assert.equal(requests(), 1, 'a redraw must not request the gradebook again');
  for (const ms of [1000, 4000, 15000]) {
    assert.deepEqual(p.state.timers.map(([, delay]) => delay), [ms]);
    await later(p);
    p.box().fire('toggle'); await settle(10);
  }
  assert.equal(requests(), 4);
  assert.ok(byText(p.box(), 'Try again'));
});

for (const hidden of ['document', 'frame']) test(`review: retries pause in a hidden ${hidden}`, async () => {
  const p = flaky();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  if (hidden === 'document') p.doc.hidden = true;
  else p.doc.documentElement.setAttribute('data-gz-ctab-framed', '');
  await later(p);
  assert.equal(p.state.asked.length, 1, 'a hidden calculator must not retry');
  assert.equal(p.state.timers.length, 0);
  p.doc.hidden = false;
  p.doc.documentElement.removeAttribute('data-gz-ctab-framed');
  p.g.down = false;
  p.UI.render(); await settle(10);
  assert.equal(totals(p)[0], '88%');
});

test('review: leaving the course cancels its retry timer', async () => {
  const p = flaky();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  p.loc.pathname = '/ultra/courses/_102_1/outline';
  p.UI.render();
  assert.equal(p.state.timers.length, 0, 'no timer retained for the old course');
  p.loc.pathname = '/ultra/courses/_101_1/grades'; p.g.down = false;
  p.UI.render(); await settle(10);
  assert.equal(totals(p)[0], '88%');
});

test('review: partial gradebook recovery preserves current edits', async () => {
  const p = ultraPage();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  await typeScore(p, '_603_1', 100);
  assert.equal(totals(p)[1], '90%');
  p.books._101_1 = Object.defineProperty(ufix('grades').results, 'complete', { value: false });
  p.UI.render(); await settle(10);
  p.books._101_1 = ufix('grades').results;
  p.UI.render(); await settle(10);
  assert.equal(totals(p)[1], '90%', 'the current what-if survives the partial answer');
});

test('Ultra what-if: Undo cannot resurrect a regraded score after partial gradebook recovery', async () => {
  const p = ultraPage();
  p.UI.render(); await settle(10); await open(p); await settle(10);
  await typeScore(p, '_601_1', 80);
  byText(p.box(), 'Full marks').fire('click');
  await settle(10);
  assert.equal(byText(p.box(), 'Undo').hidden, false);
  p.books._101_1 = Object.defineProperty(ufix('grades').results, 'complete', { value: false });
  p.UI.render(); await settle(10);
  p.books._101_1 = regraded({ _601_1: 95 }, 90);
  p.UI.render(); await settle(10);
  assert.equal(scoreOf(p, '_601_1').value, '', 'the regrade removes the old what-if');
  const undo = byText(p.box(), 'Undo');
  if (!undo.hidden) undo.fire('click');
  await settle(10);
  assert.equal(scoreOf(p, '_601_1').value, '', 'Undo must not restore the score saved against the old grade');
  assert.equal(p.store.data[UKEY]?._101_1?.s?._601_1, undefined);
  assert.equal(undo.hidden, true, 'the recovered gradebook invalidates the old Undo');
});

test('review: category endpoint preserves teacher names and localizes system metadata', async () => {
  const rows = ufix('grades').results;
  const cats = [];
  for (const r of rows) if (r.column.gradebookCategory) {
    const c = r.column.gradebookCategory;
    cats.push({ ...c, title: c.title === 'Discussion' ? 'DISCUSSION.NAME' : c.title, isUserDefined: c.title === 'Discussion' });
    delete r.column.gradebookCategory;
  }
  require('../../extension/i18n/de.js');
  const p = ultraPage({ books: { _101_1: rows }, lang: 'de', answers: { '/gradebook/categories': { results: cats } } });
  p.UI.render(); await settle(10); await open(p); await settle(10);
  const names = p.box().all((e) => e.tagName === 'LEGEND').map((e) => e.children[0].textContent);
  assert.match(names[2], /^DISCUSSION\.NAME/);
  assert.match(names[0], /^Aufgabe/);
});

// Week-based dates ("Week 2 – Friday: Essay 1 due") count from week 1: the syllabus's own start, else the course's own
// (Ultra: its availability when that is a date range), else the term's, which the review marks "Check this". The review's
// "Week 1 starts" moves every such row, except one whose day the student set by hand; a save keeps concrete days.
const WEEKS = { results: [
  item('_810_1', '_700_1', 'Course Syllabus', 'folder', { page: true }),
  item('_811_1', '_810_1', 'ultraDocumentBody', 'document', { body: '<p>Instructor: Dr. Test Person</p><p>Week 2 – Friday: Essay 1 due</p><p>Week 4 – Monday: Quiz 2 due</p><p>Midterm exam: October 14, 2026</p>' }),
  item('_812_1', '_700_1', 'Welcome', 'folder', { page: true }),
  item('_813_1', '_812_1', 'Welcome', 'document', { body: '<p>Instructor: Dr. Test Person</p><p>Midterm exam: October 14, 2026</p>' }),
] };
const COURSE_V3 = '/learn/api/public/v3/courses/_101_1?fields=availability';
// course(c): the membership's course as the test wants it (its durationType, say).
const weeksPage = async ({ course = () => {}, answers = {} } = {}) => {
  const p = ultraPage({ path: '/ultra/courses/_101_1/outline', enhance: { syllabus: true }, books: {}, answers: { '/contents?': WEEKS, ...answers } });
  const mem = ufix('memberships').results;
  for (const m of mem) course(m.course);
  p.ctx.GZ_CTX.myCourses = () => Promise.resolve(mem);
  vm.runInContext(read('planner/page/syllabus.js'), p.ctx);
  p.ctx.GZ_SYL_UI.sync(true);
  await settle(12);
  byText(p.doc.getElementById('gz-syl'), 'Import a syllabus').fire('click');
  await settle(12);
  const dlg = p.doc.getElementById('gz-syl-dlg');
  const pick = async (title) => {
    const sel = p.doc.getElementById('gz-syl-doc');
    sel.value = String(sel.children.findIndex((o) => o.textContent === title));
    byText(dlg, 'Read this document').fire('click');
    await settle(20);
  };
  const week1 = () => {
    const label = find(dlg, (e) => e.tagName === 'LABEL' && e.textContent === 'Week 1 starts');
    return label && { label, input: find(dlg, (e) => e.id === label.htmlFor), box: label.parentNode.parentNode };
  };
  const rows = () => dlg.querySelectorAll('.gz-syl-date').map((r) => ({ row: r, title: r.querySelector('.gz-syl-label').value, day: r.querySelector('input[type="date"]') }));
  const days = () => Object.fromEntries(rows().map((r) => [r.title, r.day.value]));
  const v3 = () => p.state.asked.filter(([, , u]) => u.includes('/public/v3/'));
  return { ...p, dlg, pick, week1, rows, days, v3 };
};

test("Ultra syllabus import: week-based dates count from the term, marked Check this; Week 1 starts moves them, a row set by hand stays, and a save keeps days", async () => {
  // bb.wpunj.edu's courses are CONTINUOUS (the course list says so): no date of their own, nothing more to ask.
  const p = await weeksPage();
  await p.pick('Course Syllabus');
  assert.match(p.dlg.textContent, /Check what Glaze found/);
  assert.deepEqual(p.v3(), [], "a course the course list says is continuous isn't asked about");
  const w = p.week1();
  assert.ok(w, 'a Week 1 starts field');
  assert.equal(w.input.type, 'date');
  assert.equal(w.input.value, '2026-08-31', "the term's start");
  assert.ok(w.input.id && w.label.htmlFor === w.input.id, 'labelled');
  assert.equal(find(w.box, (e) => /\bgz-syl-check\b/.test(e.className))?.textContent, 'Check this');
  const set = w.box.parentNode;
  assert.equal(set.tagName, 'FIELDSET');
  assert.equal(set.children[0].textContent, 'Important dates', 'with the dates');
  assert.ok(set.children.indexOf(w.box) < set.children.indexOf(set.querySelector('.gz-syl-rows')), 'before the rows it moves');
  assert.deepEqual(p.days(), { 'Essay 1 due': '2026-09-11', 'Quiz 2 due': '2026-09-21', 'Midterm exam': '2026-10-14' });
  // The student sets the quiz's day, then week 1.
  const quiz = p.rows().find((r) => r.title === 'Quiz 2 due').day;
  quiz.value = '2026-09-25';
  quiz.fire('input');
  w.input.value = '2026-11-02';
  w.input.fire('input');
  assert.deepEqual(p.days(), { 'Essay 1 due': '2026-11-13', 'Quiz 2 due': '2026-09-25', 'Midterm exam': '2026-10-14' }, 'week rows move, a row set by hand and a dated row stay');
  // A course starting on a Wednesday: "Week 2 – Friday" is still a Friday.
  w.input.value = '2026-11-04';
  w.input.fire('input');
  assert.equal(p.days()['Essay 1 due'], '2026-11-13', 'a named weekday stays that weekday');
  w.input.value = '';
  w.input.fire('input');
  assert.equal(p.days()['Essay 1 due'], '2026-11-13', 'an emptied Week 1 moves nothing');
  byText(p.dlg, 'Save').fire('click');
  await settle(20);
  const kept = p.store.data[`syllabus:${UO}/_900_1/_101_1`];
  // (The stand-in's select has no value, so every kind is kept as 'other' here.)
  assert.deepEqual(kept.dates.map(({ id, kind, ...d }) => d), [
    { title: 'Essay 1 due', day: '2026-11-13' },
    { title: 'Quiz 2 due', day: '2026-09-25' },
    { title: 'Midterm exam', day: '2026-10-14' },
  ], 'concrete days, nothing about weeks');
});

test("Ultra syllabus import: a course with a date range of its own gives week 1, asked once and only when week-based dates need it", async () => {
  const p = await weeksPage({ course: (c) => { c.durationType = 'DATE_RANGE'; }, answers: { [COURSE_V3]: { availability: { available: 'Yes', duration: { type: 'DateRange', start: '2026-11-02T12:00:00.000Z', end: '2026-12-20T12:00:00.000Z' } } } } });
  await p.pick('Welcome');
  assert.match(p.dlg.textContent, /Check what Glaze found/);
  assert.equal(p.week1(), undefined, 'no week-based dates: no Week 1 field');
  assert.deepEqual(p.v3(), [], 'and nothing asked');
  byText(p.dlg, 'Back').fire('click');
  await settle(12);
  await p.pick('Course Syllabus');
  assert.deepEqual(p.v3().map(([m, r, u]) => [m, r, u]), [['GET', 'error', COURSE_V3]]);
  const w = p.week1();
  assert.equal(w.input.value, '2026-11-02', "the course's own start");
  assert.equal(find(w.box, (e) => /\bgz-syl-conf\b/.test(e.className)), undefined, 'no Check this, no Not found');
  assert.deepEqual(p.days(), { 'Essay 1 due': '2026-11-13', 'Quiz 2 due': '2026-11-23', 'Midterm exam': '2026-10-14' });
  byText(p.dlg, 'Back').fire('click');
  await settle(12);
  await p.pick('Course Syllabus');
  assert.equal(p.v3().length, 1, 'asked once for the course');
  assert.equal(p.week1().input.value, '2026-11-02');
});

test("Ultra syllabus import: a continuous course (Ultra's answer) leaves week 1 to the term", async () => {
  const p = await weeksPage({ course: (c) => { delete c.durationType; }, answers: { [COURSE_V3]: { availability: { available: 'Yes', duration: { type: 'Continuous' } } } } });
  const seen = [];
  const extract = p.ctx.GZ_SYLLABUS.extract;
  p.ctx.GZ_SYLLABUS.extract = (text, opts) => { seen.push(opts.week1); return extract(text, opts); };
  await p.pick('Course Syllabus');
  assert.equal(p.v3().length, 1, 'the course list said nothing: asked');
  assert.ok(seen.length && seen.every((x) => x === undefined), 'no course start');
  assert.equal(p.week1().input.value, '2026-08-31');
  assert.equal(find(p.week1().box, (e) => /\bgz-syl-check\b/.test(e.className))?.textContent, 'Check this');
});

// ---- the calculator's tools: fill what's left, undo, the change, only work not graded yet, Enter, the closed figure ----
// test/fixtures/ultra-grades.json: Lab Report 2 (_602_1, waiting for a grade) and 3 (_603_1) are the work left, both in
// Assignment (40%, 90 of 100 so far); Blackboard says 88%.
test('Ultra what-if: Fill what\'s left puts full marks or your average so far in the blanks only, and Undo takes them out', async () => {
  const p = ultraPage();
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  // A typed score stays as typed.
  const lab2 = scoreOf(p, '_602_1');
  lab2.value = '50';
  lab2.fire('input');
  await settle(10);
  assert.equal(byText(p.box(), 'Undo').hidden, true, 'nothing to undo yet');
  byText(p.box(), 'Full marks').fire('click');
  await settle(10);
  assert.deepEqual([scoreOf(p, '_602_1').value, scoreOf(p, '_603_1').value], ['50', '100']);
  assert.deepEqual(p.store.data[UKEY]._101_1.s._603_1.slice(0, 2), [100, null], 'kept like a typed score');
  // Assignment (50 + 90 + 100) / 300: 80%; overall (80 x 40 + 80 x 40 + 100 x 20) / 100.
  assert.equal(totals(p)[1], '84%');
  assert.equal(delta(p), '−4');
  assert.ok(scoreOf(p, '_603_1').dataset.set != null, 'a what-if score is marked');
  assert.equal(scoreOf(p, '_601_1').dataset.set, undefined, 'a real one is not');
  byText(p.box(), 'Undo').fire('click');
  await settle(10);
  assert.deepEqual([scoreOf(p, '_602_1').value, scoreOf(p, '_603_1').value], ['50', '']);
  assert.equal(p.store.data[UKEY]._101_1.s._603_1, undefined);
  assert.equal(byText(p.box(), 'Undo').hidden, true);
  // Your average so far: Lab Report 3 at Assignment's share without the typed 50 is (90 + 50) / 200 = 70%.
  byText(p.box(), 'Your average so far').fire('click');
  await settle(10);
  assert.equal(scoreOf(p, '_603_1').value, '70');
  // Typing after a fill: Undo goes, so it can't take the typing with it.
  const lab3 = scoreOf(p, '_603_1');
  lab3.value = '95';
  lab3.fire('input');
  await settle(10);
  assert.equal(byText(p.box(), 'Undo').hidden, true);
});

test('Ultra what-if: the target sits under the figures, and What you need fills the blanks with it', async () => {
  const p = ultraPage();
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  const kids = p.box().children.map((e) => e.className || e.tagName);
  assert.ok(kids.indexOf('gz-calc-tools') > kids.indexOf('gz-calc-totals') && kids.indexOf('gz-calc-tools') < kids.indexOf('gz-calc-group'), kids.join(' '));
  assert.equal(byText(p.box(), 'What you need').hidden, true, 'no target yet');
  const target = find(p.box(), (e) => e.dataset.f === 'target');
  target.value = '90';
  target.fire('input');
  await settle(10);
  assert.match(p.box().textContent, /You'd need about 97.5% on each of the 2 items left\./);
  byText(p.box(), 'What you need').fire('click');
  await settle(10);
  assert.deepEqual([scoreOf(p, '_602_1').value, scoreOf(p, '_603_1').value], ['97.5', '97.5']);
  assert.equal(totals(p)[1], '90%');
  assert.equal(find(p.box(), (e) => e.dataset.f === 'target').value, '90', 'the target stays');
  // Out of reach: nothing to fill with.
  byText(p.box(), 'Undo').fire('click');
  await settle(10);
  const far = find(p.box(), (e) => e.dataset.f === 'target');
  far.value = '99';
  far.fire('input');
  await settle(10);
  assert.equal(byText(p.box(), 'What you need').hidden, true);
});

test('Ultra what-if: Only work not graded yet leaves the graded rows out; Enter moves to the next score', async () => {
  const p = ultraPage();
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  const only = find(p.box(), (e) => e.dataset.f === 'todo');
  only.checked = true;
  only.fire('change');
  await settle(10);
  const shown = p.box().all((e) => e.tagName === 'INPUT' && /^s:/.test(e.dataset.f || '')).map((e) => e.dataset.f);
  assert.deepEqual(shown, ['s:_602_1', 's:_603_1']);
  assert.match(p.box().textContent, /Test · 40%/, 'a category with nothing left still shows its figure');
  const [lab2, lab3] = shown.map((f) => find(p.box(), (e) => e.dataset.f === f));
  let stopped = false;
  for (const f of lab2.on.keydown) f({ key: 'Enter', shiftKey: false, preventDefault() { stopped = true; } });
  assert.equal(p.doc.activeElement, lab3);
  assert.ok(stopped);
  for (const f of lab3.on.keydown) f({ key: 'Enter', shiftKey: true, preventDefault() {} });
  assert.equal(p.doc.activeElement, lab2);
});

test("Ultra what-if: the closed calculator shows the figure once the page's gradebook comes in after it was drawn", async () => {
  const books = {};
  const p = ultraPage({ books });
  p.UI.render();
  await settle(10);
  assert.equal(find(p.box(), (e) => e.tagName === 'SUMMARY').textContent, 'What-if calculator', 'nothing to show yet');
  books._101_1 = ufix('grades').results;
  p.UI.render();
  await settle(10);
  assert.equal(p.box().open, false);
  assert.equal(find(p.box(), (e) => e.tagName === 'SUMMARY').textContent, 'What-if calculator88%');
  assert.deepEqual(p.state.asked, [], 'from the page\'s own gradebook');
});

test("Ultra what-if: a teacher's own overall column, by its name; single items as their own groups; a dot named by its column", async () => {
  const p = ultraPage({ path: '/ultra/courses/_103_1/grades', books: { _103_1: ufix('grades-teacher').results } });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  const text = p.box().textContent;
  assert.match(text, /Overall Grade now75%/);
  assert.doesNotMatch(text, /Estimate|no overall grade/);
  // Items weighted on their own: rows with their weight, not a heading each.
  const weightOf = (id) => scoreOf(p, id).closest('li').all((e) => /gz-calc-weight/.test(e.className))[0]?.textContent;
  assert.deepEqual([weightOf('_628_1'), weightOf('_626_1'), weightOf('_627_1')], ['45%', '20%', '10%']);
  assert.doesNotMatch(p.box().all((e) => e.tagName === 'LEGEND').map((l) => l.textContent).join(' '), /Publisher/);
  assert.match(text, /Module 2: Individual Video/, 'the column renamed "." reads by its own name');
  // A group of one takes no pretend assignment; a category does.
  const adds = p.box().all((e) => e.tagName === 'BUTTON' && e.textContent === 'Add a pretend assignment').map((b) => b.dataset.f);
  assert.deepEqual(adds, ['add:_499_1', 'add:_496_1']);
  // The lesson tests at full marks: (0 x 15 + 100 x 20 + 100 x 45) / 80.
  const tests = scoreOf(p, '_626_1');
  tests.value = '100';
  tests.fire('input');
  await settle(10);
  assert.equal(totals(p)[1], '81.25%');
  // Not reproduced: the estimate, beside the teacher's figure under its name.
  const off = ufix('grades-teacher').results;
  off.find((r) => r.column.effectiveColumnName === 'Overall Grade').displayGrade.score = 80;
  const q = ultraPage({ path: '/ultra/courses/_103_1/grades', books: { _103_1: off } });
  q.UI.render();
  await settle(10);
  await open(q);
  await settle(10);
  assert.match(q.box().textContent, /Overall Grade now80%Estimate now55%/);
});

test('Ultra what-if: work with no category is headed as such', async () => {
  const rows = ufix('grades-status').results.filter((r) => !r.column.externalGrade).map((r) => ({ ...r, column: { ...r.column, gradebookCategoryId: undefined, gradebookCategory: undefined } }));
  const p = ultraPage({ path: '/ultra/courses/_102_1/grades', books: { _102_1: rows } });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  assert.deepEqual(p.box().all((e) => e.tagName === 'LEGEND').map((l) => l.children[0].textContent), ['No category']);
});

test('Canvas what-if: the same tools, filling by the course\'s own rules', async () => {
  const p = gradesPage();
  await ready(p);
  const before = totals(p)[1];
  byText(p.box(), 'Full marks').fire('click');
  await settle(10);
  const filled = p.box().all((e) => e.tagName === 'INPUT' && /^s:/.test(e.dataset.f || '') && e.value !== '');
  assert.ok(filled.length > 0);
  assert.equal(Object.keys(p.store.data[KEY][String(BIO.course.id)].s).length, filled.length);
  byText(p.box(), 'Undo').fire('click');
  await settle(10);
  assert.equal(totals(p)[1], before);
});

test('Canvas what-if: Only work not graded yet includes a quiz waiting for review even when it has a provisional score', async () => {
  const groups = structuredClone(BIO.groups);
  const quiz = groups.flatMap((g) => g.assignments).find((a) => String(a.id) === '175');
  Object.assign(quiz.submission, { score: 30, workflow_state: 'pending_review' });
  const p = gradesPage({ groups });
  await ready(p);
  const before = totals(p);
  const only = find(p.box(), (e) => e.dataset.f === 'todo');
  only.checked = true;
  only.fire('change');
  await settle(10);
  assert.ok(scoreOf(p, '175'), 'a provisional quiz score is still waiting for a grade');
  assert.deepEqual(totals(p), before, 'filtering does not change the calculation');
  const score = scoreOf(p, '175');
  score.value = '80';
  score.fire('input');
  await settle(10);
  assert.deepEqual(p.store.data[KEY][BIO.course.id].s['175'].slice(0, 2), [80, 30]);
});

test("Ultra what-if: the page's gradebook coming in while what you saved is still being read waits for it, so nothing saved is lost", async () => {
  const store = shared({ [UKEY]: { _101_1: { s: { _603_1: [100, null, U_NOW - 1000] }, h: [], ht: {}, p: [], c: null, at: U_NOW - 1000 } } });
  const held = { on: true, queue: [] };
  const books = {};
  const p = ultraPage({ store, held, books });
  p.UI.render();
  await settle(10);
  books._101_1 = ufix('grades').results;
  p.UI.render();
  await settle(10);
  p.release();
  await settle(14);
  await open(p);
  await settle(10);
  assert.equal(scoreOf(p, '_603_1').value, '100');
  assert.equal(totals(p)[1], '90%');
  assert.deepEqual(store.data[UKEY]._101_1.s._603_1.slice(0, 2), [100, null]);
});

test('Ultra what-if: the change is the difference between the figures as shown, cut as Ultra cuts them', async () => {
  const p = ultraPage();
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  byText(p.box(), 'Full marks').fire('click');
  await settle(10);
  // (96.666… x 40 + 80 x 40 + 100 x 20) / 100 = 90.666…, shown 90.66%: 2.66 up from 88%, not the rounded 2.67.
  assert.deepEqual([totals(p)[1], delta(p)], ['90.66%', '+2.66']);
});

test("Ultra what-if: a Clear all, here or in another tab, takes a fill's Undo with it, so it can't bring cleared scores back", async () => {
  const store = shared();
  const p = ultraPage({ store });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  byText(p.box(), 'Full marks').fire('click');
  await settle(10);
  // Another tab clears everything for this student.
  await store.send({ type: 'glaze:whatif', op: 'clear', key: UKEY, at: U_NOW + 100 }, { id: WORKER_ID, tab: { id: 2 }, frameId: 0, url: `${UO}/ultra/grades` });
  await settle(10);
  assert.equal(byText(p.box(), 'Undo').hidden, true);
  assert.equal(scoreOf(p, '_603_1').value, '');
  // Here: fill, Clear all courses, and Undo is gone too.
  byText(p.box(), 'Full marks').fire('click');
  await settle(10);
  byText(p.box(), 'Clear all courses').fire('click');
  await settle(14);
  assert.equal(byText(p.box(), 'Undo').hidden, true);
  assert.equal(store.data[UKEY]?._101_1, undefined);
});

// ---- scales, Points or Percent, scores typed in any form, points totals, targets in points or a letter ----
const schemaAnswer = { results: [...ufix('schemas').results, { id: '_404_1', scaleType: 'CompleteIncomplete', symbols: [] }] };
const scaled = () => {
  const rows = structuredClone(ufix('grades').results);
  const col = (id) => rows.find((r) => r.columnId === id);
  col('_603_1').column.gradingSchemaId = '_403_1'; // Lab Report 3 on a letter scale: A 95, B 85
  col('_605_1').column.gradingSchemaId = '_404_1'; // Discussion: Cells, complete or incomplete
  col('_605_1').displayGrade = { ...col('_605_1').displayGrade, grade: 'Complete' };
  return rows;
};
const legendOf = (p, start) => find(p.box(), (e) => e.tagName === 'LEGEND' && e.children[0].textContent.startsWith(start));

test('Ultra what-if: a trusted overall written as points is displayed as its percent', async () => {
  const rows = ufix('grades-status').results;
  const total = structuredClone(ufix('grades').results.find((r) => r.column.externalGrade));
  total.column.possible = 200;
  total.column.calculatedFormula = { isTotalCalculation: true, formula: '@X@BBCalColElem(tot:{"running":true})@X@' };
  total.displayGrade.score = 170;
  rows.push(total);
  const p = ultraPage({ path: '/ultra/courses/_102_1/grades', books: { _102_1: rows } });
  p.UI.render();
  await settle(10);
  await open(p);
  assert.deepEqual(totals(p).slice(0, 2), ['85%', '85%']);
});

test('Ultra what-if: each item on its own scale: a letter for a letter item, Complete or Incomplete for one graded so, asked once on opening', async () => {
  const p = ultraPage({ books: { _101_1: scaled() }, answers: { '/gradebook/schemas': schemaAnswer } });
  p.UI.render();
  await settle(10);
  assert.deepEqual(p.state.asked, [], 'closed, nothing asked');
  await open(p);
  await settle(14);
  assert.deepEqual(p.state.asked.map(([, , u]) => u.split('?')[0]), ['/learn/api/public/v1/courses/_101_1/gradebook/schemas']);
  const lab3 = scoreOf(p, '_603_1');
  lab3.value = 'b';
  lab3.fire('input');
  await settle(10);
  assert.deepEqual(p.store.data[UKEY]._101_1.s._603_1.slice(0, 2), [85, null], 'B stands for 85%');
  assert.equal(totals(p)[1], '87%');
  lab3.fire('change');
  assert.equal(scoreOf(p, '_603_1').value, '85', 'shown back as points once typed');
  const cells = scoreOf(p, '_605_1');
  assert.equal(cells.tagName, 'SELECT');
  assert.deepEqual(cells.children.map((o) => o.textContent), ['Complete', 'Complete', 'Incomplete']);
  cells.value = '0';
  cells.fire('change');
  await settle(10);
  assert.deepEqual(p.store.data[UKEY]._101_1.s._605_1.slice(0, 2), [0, 10]);
  assert.equal(totals(p)[1], '67%', 'Discussion (20%) at nothing');
});

test('Ultra what-if: Points or Percent, kept on this device, with scores typed as points, a fraction or a percent', async () => {
  const store = shared();
  const p = ultraPage({ store });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  const quiz = () => scoreOf(p, '_604_1');
  assert.equal(quiz().placeholder, '40');
  assert.match(quiz().parentNode.textContent, /\/ 50$/);
  find(p.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle(10);
  assert.equal(store.data.calcUnit, 'percent');
  assert.equal(find(p.box(), (e) => e.dataset.f === 'unit:percent').getAttribute('aria-pressed'), 'true');
  assert.equal(quiz().placeholder, '80');
  assert.match(quiz().parentNode.textContent, /%$/);
  quiz().value = '90';
  quiz().fire('input');
  await settle(10);
  assert.deepEqual(store.data[UKEY]._101_1.s._604_1.slice(0, 2), [45, 40], '90% of 50 points');
  // Any form, whichever is shown: a fraction, a percent with its sign; something else is marked and changes nothing.
  const lab3 = scoreOf(p, '_603_1');
  for (const [typed, pts] of [['45/50', 90], ['95%', 95], ['8,5', 8.5]]) {
    lab3.value = typed;
    lab3.fire('input');
    await settle(10);
    assert.equal(store.data[UKEY]._101_1.s._603_1[0], pts, typed);
  }
  lab3.value = 'abc';
  lab3.fire('input');
  await settle(10);
  assert.equal(lab3.getAttribute('aria-invalid'), 'true');
  assert.equal(store.data[UKEY]._101_1.s._603_1[0], 8.5, 'unchanged');
  // Another page starts as the student left it.
  const q = ultraPage({ store });
  q.UI.render();
  await settle(10);
  await open(q);
  await settle(10);
  assert.match(scoreOf(q, '_604_1').parentNode.textContent, /%$/);
});

test('Ultra what-if: a target keeps its meaning when either tab switches units', async () => {
  const store = shared();
  const a = ultraPage({ store, path: '/ultra/courses/_102_1/grades', books: { _102_1: ufix('grades-status').results } });
  const b = ultraPage({ store });
  for (const p of [a, b]) { p.UI.render(); await settle(10); await open(p); }
  const target = () => find(a.box(), (e) => e.dataset.f === 'target');
  target().value = '255';
  target().fire('input');
  const need = () => find(a.box(), (e) => e.className === 'gz-calc-out').textContent;
  const was = need();
  assert.match(was, /85%/);
  find(b.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle(10);
  assert.equal(target().value, '85');
  assert.equal(need(), was, 'a switch from another tab keeps the same target');
  find(a.box(), (e) => e.dataset.f === 'unit:points').fire('click');
  await settle(10);
  assert.equal(target().value, '255');
  assert.equal(need(), was);
  target().value = '90%';
  target().fire('input');
  const explicit = need();
  find(b.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle(10);
  assert.equal(target().value, '90%', 'an explicit unit needs no conversion');
  assert.equal(need(), explicit);
  find(a.box(), (e) => e.dataset.f === 'unit:points').fire('click');
  target().value = '1';
  target().fire('input');
  find(b.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle(10);
  assert.ok(Math.abs(Number(target().value) - 100 / 300) < 1e-12, 'converting targets keeps more than two decimal places');
  find(a.box(), (e) => e.dataset.f === 'unit:points').fire('click');
  await settle(10);
  assert.ok(Math.abs(Number(target().value) - 1) < 1e-12, 'a target survives the round trip');
});

test('Ultra what-if: a late initial unit read cannot undo a newer change from another tab', async () => {
  const store = shared({ calcUnit: 'points' });
  const held = { on: true, queue: [] };
  const p = ultraPage({ store, held });
  const other = ultraPage({ store });
  other.UI.render();
  await settle(10);
  await open(other);
  find(other.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle(10);
  p.release();
  p.UI.render();
  await settle(10);
  await open(p);
  assert.equal(store.data.calcUnit, 'percent');
  assert.equal(find(p.box(), (e) => e.dataset.f === 'unit:percent').getAttribute('aria-pressed'), 'true');
  assert.equal(scoreOf(p, '_604_1').placeholder, '80');
});

test('Ultra what-if: late complete schemas preserve an extra-credit score exactly in the select', async () => {
  let answer;
  const p = ultraPage({ books: { _101_1: scaled() }, answers: { '/gradebook/schemas': () => new Promise((resolve) => { answer = resolve; }) } });
  p.UI.render();
  await settle(10);
  await open(p);
  const cells = scoreOf(p, '_605_1');
  assert.equal(cells.tagName, 'INPUT');
  cells.value = '12';
  cells.fire('input');
  await settle(10);
  const was = totals(p)[1];
  answer({ ok: true, text: async () => JSON.stringify(schemaAnswer) });
  await settle(10);
  const complete = scoreOf(p, '_605_1');
  assert.equal(complete.tagName, 'SELECT');
  assert.equal(complete.children.find((o) => o.value === complete.value).textContent, '12 / 10');
  assert.equal(totals(p)[1], was);
  find(p.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle(10);
  assert.equal(scoreOf(p, '_605_1').value, 'x');
  assert.deepEqual(p.store.data[UKEY]._101_1.s._605_1.slice(0, 2), [12, 10]);
});

test('Ultra what-if: a course graded by points shows the points beside the percents, takes a target in points, and marks missing work', async () => {
  const p = ultraPage({ path: '/ultra/courses/_102_1/grades', books: { _102_1: ufix('grades-status').results } });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  assert.equal(find(p.box(), (e) => e.className === 'gz-calc-pts')?.textContent, '85 / 100 points');
  assert.match(legendOf(p, 'Assignment').textContent, /85 \/ 100 · 85%$/);
  assert.match(p.box().textContent, /Aim for  of 300 points/);
  const target = find(p.box(), (e) => e.dataset.f === 'target');
  target.value = '255';
  target.fire('input');
  await settle(10);
  assert.match(p.box().textContent, /You'd need about 85% on each of the 2 items left\./);
  // A weighted course shows no points total: its points don't add up to its grade.
  const w = ultraPage();
  w.UI.render();
  await settle(10);
  await open(w);
  await settle(10);
  assert.equal(find(w.box(), (e) => e.className === 'gz-calc-pts'), undefined);
  // Ultra scored a missed discussion zero on its own: marked, and still shown with Only work not graded yet.
  const t = ultraPage({ path: '/ultra/courses/_103_1/grades', books: { _103_1: ufix('grades-teacher').results } });
  t.UI.render();
  await settle(10);
  await open(t);
  await settle(10);
  const row = scoreOf(t, '_619_1').closest('li');
  assert.ok(row.all((e) => /\bgz-calc-tag\b/.test(e.className) && e.textContent === 'Missing' && !e.hidden).length);
  const only = find(t.box(), (e) => e.dataset.f === 'todo');
  only.checked = true;
  only.fire('change');
  await settle(10);
  assert.ok(scoreOf(t, '_619_1'), 'missing work stays in view');
});

test('Ultra what-if: point targets use the total with pretend and excluded assignments', async () => {
  const p = ultraPage({ path: '/ultra/courses/_102_1/grades', books: { _102_1: ufix('grades-status').results } });
  p.UI.render();
  await settle(10);
  await open(p);
  byText(p.box(), 'Add a pretend assignment').fire('click');
  await settle(10);
  const possible = find(p.box(), (e) => /^pp:p/.test(e.dataset.f || ''));
  possible.value = '100';
  possible.fire('input');
  const score = scoreOf(p, possible.dataset.f.slice(3));
  score.value = '85';
  score.fire('input');
  const target = () => find(p.box(), (e) => e.dataset.f === 'target');
  target().value = '340';
  target().fire('input');
  assert.match(p.box().textContent, /Aim for  of 400 points/);
  assert.match(p.box().textContent, /You'd need about 85% on each of the 2 items left\./);
  const count = find(p.box(), (e) => e.dataset.f === 'c:_613_1');
  count.checked = false;
  count.fire('change');
  target().value = '255';
  target().fire('input');
  assert.match(p.box().textContent, /Aim for  of 300 points/);
  assert.match(p.box().textContent, /You'd need about 85% on the item left\./);
  find(p.box(), (e) => e.dataset.f === 'unit:percent').fire('click');
  await settle(10);
  assert.equal(target().value, '85');
});

test("Canvas what-if: a letter typed for a letter-graded item scores as Canvas would, pass/fail is Complete or Incomplete, and the figures carry the course's letter", async () => {
  const groups = [{ id: '9001', name: 'Work', group_weight: 0, rules: {}, assignments: [
    { id: '9101', name: 'Essay', points_possible: 10, grading_type: 'letter_grade', submission_types: ['online_text_entry'], published: true, submission: { score: null, workflow_state: 'unsubmitted' } },
    { id: '9102', name: 'Check-in', points_possible: 10, grading_type: 'pass_fail', submission_types: ['online_text_entry'], published: true, submission: { score: 10, grade: 'complete', workflow_state: 'graded' } },
    { id: '9103', name: 'Quiz', points_possible: 10, grading_type: 'points', submission_types: ['online_quiz'], published: true, submission: { score: 8, workflow_state: 'graded', missing: false } },
  ] }];
  const list = [row({ apply_assignment_group_weights: false, enrollments: [{ type: 'student', user_id: '3', computed_current_score: 90, computed_final_score: 60, computed_current_grade: 'A-' }] })];
  const p = gradesPage({ groups, list });
  await ready(p);
  const essay = find(p.box(), (e) => e.dataset.f === 's:9101');
  essay.value = 'B';
  essay.fire('input');
  await settle(10);
  assert.deepEqual(p.store.data[KEY][String(BIO.course.id)].s['9101'].slice(0, 2), [8.6, null], "B: one point under B+'s 87%");
  assert.equal(totals(p)[1], '88.67% · B+', '26.6 of 30, with its letter on the default scale');
  const check = find(p.box(), (e) => e.dataset.f === 's:9102');
  assert.equal(check.tagName, 'SELECT');
  check.value = '0';
  check.fire('change');
  await settle(10);
  assert.equal(totals(p)[1], '55.33% · F');
});

test('Canvas letter items use their own grading standards, fetched once per standard', async () => {
  const groups = [{ id: '9001', name: 'Work', assignments: [
    { id: '9101', name: 'Essay', points_possible: 10, grading_type: 'letter_grade', grading_standard_id: 55, submission: {} },
    { id: '9102', name: 'Report', points_possible: 10, grading_type: 'letter_grade', grading_standard_id: 55, submission: {} },
    { id: '9103', name: 'Lab', points_possible: 10, grading_type: 'letter_grade', grading_standard_id: 56, submission: {} },
    { id: '9104', name: 'Unknown', points_possible: 10, grading_type: 'letter_grade', grading_standard_id: 57, submission: {} },
    { id: '9105', name: 'Inherited', points_possible: 10, grading_type: 'letter_grade', submission: {} },
  ] }];
  const asked = [];
  const capi = (q) => {
    asked.push(q);
    if (q.endsWith('/grading_standards/55')) return Promise.resolve({ grading_scheme: [{ name: 'A', value: 0.88 }, { name: 'B', value: 0.7 }, { name: 'F', value: 0 }] });
    if (q.endsWith('/grading_standards/56')) return Promise.resolve({ points_based: true, scaling_factor: 4, grading_scheme: [{ name: 'A', value: 0.9 }, { name: 'B', value: 0.75 }, { name: 'F', value: 0 }] });
    if (q.endsWith('/grading_standards/57')) return Promise.reject(new Error('unavailable'));
    return Promise.resolve({ grading_scheme: [['A', 0.9], ['B', 0.75], ['F', 0]] });
  };
  const p = gradesPage({ groups, list: [row({ apply_assignment_group_weights: false, grading_standard_id: 56 })], capi });
  await ready(p);
  for (const [id, expected] of [['9101', 8.7], ['9102', 8.7], ['9103', 8.75], ['9105', 8.75]]) {
    const score = scoreOf(p, id);
    score.value = 'B';
    score.fire('input');
    await settle();
    assert.ok(Math.abs(p.store.data[KEY][BIO.course.id].s[id][0] - expected) < 1e-9, id);
  }
  assert.equal(asked.filter((q) => q.endsWith('/grading_standards/55')).length, 1);
  assert.equal(asked.filter((q) => q.endsWith('/grading_standards/56')).length, 1);
  const unknown = scoreOf(p, '9104');
  unknown.value = 'B';
  unknown.fire('input');
  await settle();
  assert.equal(unknown.getAttribute('aria-invalid'), 'true', 'an unavailable item scale is not replaced with a different one');
  assert.equal(p.store.data[KEY][BIO.course.id].s['9104'], undefined);
});

test('Canvas accepts a course letter target before its first grade arrives', async () => {
  const groups = [{ id: '9001', name: 'Work', assignments: [{ id: '9101', name: 'Essay', points_possible: 50, grading_type: 'points', submission: {} }] }];
  const list = [row({ apply_assignment_group_weights: false, grading_standard_id: 55,
    enrollments: [{ type: 'student', user_id: '3', computed_current_score: null, computed_current_grade: null }] })];
  const capi = () => Promise.resolve({ grading_scheme: [['A', 0.9], ['B', 0.8], ['F', 0]] });
  const p = gradesPage({ groups, list, capi });
  await ready(p);
  const target = find(p.box(), (e) => e.dataset.f === 'target');
  target.value = 'B';
  target.fire('input');
  assert.match(p.box().textContent, /You'd need about 80% on the item left\./);
  byText(p.box(), 'What you need').fire('click');
  await settle();
  assert.equal(p.store.data[KEY][BIO.course.id].s['9101'][0], 40);
});

test("Ultra what-if: with the scale the student gave the course for the GPA, the figures carry its letter and the target takes one", async () => {
  const p = ultraPage({ sync: { gpaCourses: { [`ultra:${UO}/_101_1`]: { s: 'A 90, B 80, C 70' } } } });
  p.UI.render();
  await settle(10);
  await open(p);
  await settle(10);
  assert.deepEqual(totals(p).slice(0, 2), ['88% · B', '88% · B']);
  const target = find(p.box(), (e) => e.dataset.f === 'target');
  target.value = 'a';
  target.fire('input');
  await settle(10);
  // A (90%): Assignment at 95% on the two labs left, as for "90".
  assert.match(p.box().textContent, /You'd need about 97\.5% on each of the 2 items left\./);
  // No scale of the student's own: no letters, Blackboard sends a student none to go by.
  const q = ultraPage();
  q.UI.render();
  await settle(10);
  await open(q);
  await settle(10);
  assert.equal(totals(q)[0], '88%');
});
