// Planning on Blackboard Ultra pages (B2): Better To Do, tasks on cards and reminders in a VM with an inert DOM, storage
// and worker, on Ultra's anchors (page anchors): where each goes, that only Ultra is asked (courses/ultra.js
// pageDue, never Canvas's planner), that a tick stays on this device whatever todo.sync says, and when content-ultra.js
// loads each. The module's closure is reached by a probe appended to its return value here, in the test only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const D = require('../../extension/content/defaults.js');
const T = require('../../extension/planner/todo.js');
const R = require('../../extension/planner/remind.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
const O = 'https://bb.example.edu';
const KEY = T.storeKey(O, '_900_1');
const NOW = Date.now();
const H = 36e5;

// Just enough of an element: a tree with parents, siblings, classes and listeners.
class E {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.dataset = {}; this.style = {}; this.children = []; this.attrs = {}; this.on = {}; this.parent = null; }
  set className(v) { this.attrs.class = v; }
  get className() { return this.attrs.class || ''; }
  append(...xs) { for (const x of xs) { if (x && typeof x === 'object') { x.remove?.(); x.parent = this; } this.children.push(x); } }
  replaceChildren(...xs) { for (const c of this.children) if (c && typeof c === 'object') c.parent = null; this.children = []; this.append(...xs); }
  before(x) { x.remove?.(); const p = this.parent; p.children.splice(p.children.indexOf(this), 0, x); x.parent = p; }
  after(x) { x.remove?.(); const p = this.parent; p.children.splice(p.children.indexOf(this) + 1, 0, x); x.parent = p; }
  replaceWith(x) { const p = this.parent; p.children[p.children.indexOf(this)] = x; x.parent = p; this.parent = null; }
  remove() { const p = this.parent; if (p) p.children.splice(p.children.indexOf(this), 1); this.parent = null; }
  get nextElementSibling() { const l = this.parent?.children || []; return l[l.indexOf(this) + 1] || null; }
  get previousElementSibling() { const l = this.parent?.children || []; return l[l.indexOf(this) - 1] || null; }
  get isConnected() { return !!this.parent; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.on[t] = f; }
  removeEventListener() {}
  contains(x) { return x === this || this.children.some((c) => c?.contains?.(x)); }
  closest() { return null; }
  matches() { return false; }
  focus() {}
  // ':scope > .x' and '.x', as far as the modules ask.
  querySelector(sel) {
    const cls = sel.replace(':scope > ', '').replace(/^\./, '');
    const direct = sel.startsWith(':scope > ');
    for (const c of this.children) {
      if (!c || typeof c !== 'object') continue;
      if (c.className.split(' ').includes(cls)) return c;
      if (!direct) { const d = c.querySelector(sel); if (d) return d; }
    }
    return null;
  }
  querySelectorAll(sel) {
    if (sel !== 'a[href]') return [];
    return this.children.flatMap((c) => c && typeof c === 'object' ? [...(c.tagName === 'A' && c.getAttribute('href') !== null ? [c] : []), ...c.querySelectorAll(sel)] : []);
  }
  get text() { return [this.textContent || '', ...this.children.map((c) => (c && typeof c === 'object' ? c.text : c ? String(c) : ''))].filter(Boolean).join(' '); }
}

// Ultra's answer for the student's work (courses/ultra.js page.due's shape): links whole, on the site.
const item = (id, cid, title, at, sub = null) => ({ type: 'assignment', id, cid, course: cid === '_101_1' ? 'Biology' : 'History', title, at, url: `${O}/ultra/redirect?redirectType=nautilus&courseId=${cid}&contentId=_9${id}`, sub, ov: null, aid: id, read: false, note: '', ws: '', allDay: false });
const ITEMS = [item('_603_1', '_101_1', 'Lab report', NOW + 5 * H), item('_604_1', '_104_1', 'Essay', NOW + 30 * H)];

// One Ultra page: storage, the worker's To Do queue, GZ_CTX as content-ultra.js gives it, and its anchors.
// hold: files whose arrival (need) waits for release(), as a slow injection's would. stored: storage.local to start with.
const page = ({ path = '/ultra/course', course = '', complete = true, prefs = {}, items = ITEMS, stored = {}, hold = [], enhance = { todo: true, cardTasks: true, remind: true } } = {}) => {
  const store = JSON.parse(JSON.stringify(stored));
  const held = [];
  const calls = [], due = [], sent = [], changes = [], events = {};
  const panel = new E('div'); panel.className = 'todo-panel';
  const bb = new E('bb-todo'); panel.append(bb);
  const aside = new E('aside'); aside.className = 'outline-actions';
  const people = new E(); people.className = 'outline-action-block';
  const details = new E(); details.className = 'js-details-and-actions outline-action-block';
  aside.append(people, details);
  const card = new E('article');
  card.id = 'course-list-course-_101_1';
  card.dataset.courseId = '_101_1';
  const title = new E('h4'); title.className = 'js-course-title-element'; title.textContent = 'BIO 1100: Biology I';
  const det = new E(); det.className = 'element-details'; det.append(title);
  card.append(det);
  const local = (v) => JSON.parse(JSON.stringify(v));
  const c = {
    console, URL, Intl, Date, Set, Map, JSON, Promise, Error, CSS: { escape: (x) => x }, crypto: { randomUUID: () => '12345678-abcd-ef00' },
    setTimeout: () => 0, clearTimeout: () => {}, // timers stay still: a test calls what it needs
    GZ_TODO: T, GZ_REMIND: R, GZ_SANITIZE: D.GZ_SANITIZE, GZ_I18N: { locale: () => 'en' },
    GZ_CANVAS_DUE_WEEK: () => { throw new Error("Canvas's due list is never made on Ultra"); },
    GZ_ULTRA: { page: { due: async (from, to) => { due.push([from, to]); return { items: local(items), complete }; } } },
    GZ_CTX: {
      site: 'ultra', t: (k, v) => k.replace(/\{(\w+)\}/g, (_, n) => v?.[n] ?? ''), locale: () => 'en', celebrate() {},
      need: (file) => (hold.includes(file) ? new Promise((res) => held.push(res)) : Promise.resolve()),
      courseId: () => course || undefined, canvasCourseId: () => { throw new Error("Canvas's course id is never asked on Ultra"); },
      profile: async () => ({ id: '_900_1', time_zone: 'America/New_York' }),
      canvasCourses: async () => [{ id: '_101_1', name: 'BIO 1100: Biology I', course_code: 'FA26-BIO1100-01' }, { id: '_104_1', name: 'HIST 2010: World History', course_code: 'FA26-HIST2010-01' }],
      settings: () => D.GZ_SANITIZE({ enhance }),
    },
    location: { origin: O, pathname: path },
    navigator: { userActivation: { isActive: true } },
    document: {
      activeElement: null, documentElement: new E('html'), visibilityState: 'visible', cookie: '',
      createElement: (tag) => new E(tag), createElementNS: (ns, tag) => new E(tag), addEventListener: (t, f) => (events[t] ||= []).push(f), removeEventListener() {},
      querySelector: (sel) => ({ 'div.todo-panel > bb-todo': bb, 'aside.outline-actions > .js-details-and-actions': details })[sel] || null,
      querySelectorAll: (sel) => (sel === 'article[id^="course-list-course-"]' ? [card] : []),
      getElementById: (id) => (id === 'gz-todo' ? [panel, aside].flatMap((p) => p.children).find((x) => x.attrs.id === 'gz-todo' || x.id === 'gz-todo') || null : null),
    },
    addEventListener() {}, removeEventListener() {},
    fetch: async (url, init) => { calls.push(`${init?.method || 'GET'} ${url}`); throw new Error('nothing asks the network directly on Ultra'); },
    chrome: {
      runtime: {
        lastError: undefined,
        // The worker's 'glaze:todo' (background/background.js BROKER): planner/todo.js change over this storage.
        sendMessage: (m, cb) => {
          sent.push(local(m));
          const area = { get: async (k) => local(Object.fromEntries([k].flat().filter((x) => x in store).map((x) => [x, store[x]]))), set: async (v) => { Object.assign(store, local(v)); return true; } };
          T.change(local(m), { local: area, sync: area }).then((r) => cb?.(local(r)));
        },
      },
      storage: {
        local: { get: (k, cb) => cb(local(Object.fromEntries([k].flat().filter((x) => x in store).map((x) => [x, store[x]])))), set: (v, cb) => { Object.assign(store, local(v)); cb?.(); } },
        sync: { get: (k, cb) => cb({ todo: { ...prefs }, remind: {} }) },
        onChanged: { addListener: (f) => changes.push(f), removeListener() {} },
      },
    },
  };
  c.globalThis = c;
  vm.createContext(c);
  return { c, store, calls, due, sent, panel, bb, aside, details, card, change: (ch, area) => changes.forEach((f) => f(ch, area)), fire: (type, detail) => events[type]?.forEach((f) => f({ detail })), release: () => { for (const f of held.splice(0)) f(); } };
};
const probe = (src, fields) => src.replace(/( {2}return \{\s*sync,)/, `$1 probe: { ${fields} },`).replace(/var (GZ_\w+) = globalThis\.\1 \|\|/, 'var $1 =');

test('Better To Do on Ultra\'s Courses page: right before Ultra\'s own To Do (hidden by core/page/apps.css only while it\'s there), from Ultra only', async () => {
  const p = page({ complete: false });
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box, cache, who, key })'), p.c);
  const L = p.c.GZ_TODO_UI;
  L.sync(true);
  await settle();
  const { box, cache, who, key } = L.probe.get();
  assert.deepEqual(p.panel.children.map((x) => x.tagName), ['SECTION', 'BB-TODO'], 'in Ultra\'s To Do column, before its own list');
  assert.equal(box.className, 'gz-todo');
  assert.equal(key, KEY);
  assert.equal(who.tz, 'America/New_York');
  assert.equal(p.due.length, 1, 'one read of Ultra');
  const want = T.fetchRange(D.GZ_SANITIZE({}).todo, Date.now(), 'America/New_York');
  assert.ok(Math.abs(p.due[0][0] - Date.parse(want.start)) < 6e4 && Math.abs(p.due[0][1] - Date.parse(want.end)) < 6e4, "Better To Do's own range");
  assert.deepEqual(p.calls, []);
  assert.equal(cache.complete, false);
  assert.ok(box.text.includes('Blackboard sent only part of your calendar, so some work may be missing.'));
  assert.ok(box.text.includes('Lab report') && box.text.includes('Essay'));
  // The kept answer has no due list of Canvas's (the popup's is content.js's own on Ultra), and the CSS hides Ultra's list
  // only while Glaze's is right before it.
  assert.equal(p.sent.find((m) => m.cache).due, undefined);
  assert.match(read('core/page/apps.css'), /#gz-todo ~ :where\(bb-todo\):is\(bb-todo, ul\.to-do-list\) \{ display: none !important; \}/);
  // Turned off: it goes, and Ultra's own list is all that's left.
  L.sync(false);
  assert.deepEqual(p.panel.children.map((x) => x.tagName), ['BB-TODO']);
});

test("on a course's outline: a block of the right column before Details & Actions, that course's work only", async () => {
  const p = page({ path: '/ultra/courses/_101_1/outline', course: '_101_1' });
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box })'), p.c);
  p.c.GZ_TODO_UI.sync(true);
  await settle();
  const { box } = p.c.GZ_TODO_UI.probe.get();
  assert.deepEqual(p.aside.children.map((x) => x.className), ['outline-action-block', 'gz-todo outline-action-block', 'js-details-and-actions outline-action-block']);
  assert.ok(box.text.includes('Lab report'));
  assert.ok(!box.text.includes('Essay'), "another course's work isn't on this course's list");
  assert.ok(!box.text.includes('Biology'), 'the course is not named on its own page');
});

test('a tick on Ultra stays on this device, even with "Tick off in Canvas too" on', async () => {
  const p = page({ prefs: { sync: true } });
  vm.runInContext(probe(read('planner/page/todo.js'), 'onChange, render, get: () => ({ box })'), p.c);
  p.c.GZ_TODO_UI.sync(true);
  await settle();
  const tick = { dataset: { act: 'done' }, checked: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }), closest: () => ({ dataset: { key: 'assignment:_603_1' } }) };
  p.c.GZ_TODO_UI.probe.onChange({ target: tick, isTrusted: true });
  await settle();
  assert.deepEqual(p.calls, [], 'nothing is written to Blackboard');
  assert.equal(p.store[KEY].items['assignment:_603_1'].done, true);
});

test("tasks on Ultra's course cards: after the card's details, from the same answer, and the card's own click left to the course", async () => {
  const p = page();
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  p.c.GZ_CARD_TASKS.sync(true);
  await settle();
  assert.equal(p.due.length, 1);
  assert.deepEqual(p.calls, []);
  const ct = p.card.children[1];
  assert.equal(ct?.className, 'gz-ct');
  assert.equal(ct.attrs['aria-label'], 'Tasks for BIO 1100: Biology I');
  assert.ok(ct.text.includes('Lab report') && !ct.text.includes('Essay'));
  // A click, key or press on a task is the task's: the card around it (Ultra opens the course on a click anywhere) never sees it.
  for (const t of ['click', 'keydown', 'pointerdown', 'mousedown']) {
    let stopped = false;
    ct.on[t]({ stopPropagation: () => { stopped = true; } });
    assert.ok(stopped, t);
  }
  assert.equal(p.store.todoCache.key, KEY, 'kept for Better To Do and the reminders too');
  // Again on the next pass, with nothing new: nothing is redrawn.
  p.c.GZ_CARD_TASKS.sync(true);
  await settle();
  assert.equal(p.card.children[1], ct);
});

test('reminders on Ultra: quiet on a test, assignment or tool page; links made whole; Ultra asked only when no list or cards will', async () => {
  const p = page({ path: '/ultra/stream' });
  vm.runInContext(probe(read('planner/page/reminders.js'), 'quiet, theyAsk, abs, load'), p.c);
  const M = p.c.GZ_REMIND_UI.probe;
  const at = (path) => { p.c.location.pathname = path; };
  at('/ultra/courses/_101_1/outline/assessment/_700_1/overview'); assert.equal(M.quiet(), true);
  at('/ultra/courses/_101_1/outline/assessment/test/_700_1/overview/attempt/_800_1'); assert.equal(M.quiet(), true);
  at('/ultra/courses/_101_1/outline/lti/launchFrame'); assert.equal(M.quiet(), true);
  at('/ultra/courses/_101_1/outline'); assert.equal(M.quiet(), false);
  assert.equal(M.theyAsk(), true, 'Better To Do asks on an outline');
  at('/ultra/course'); assert.equal(M.theyAsk(), true);
  at('/ultra/stream'); assert.equal(M.theyAsk(), false, 'elsewhere the reminders ask for themselves');
  assert.equal(M.abs('/ultra/courses/_101_1/outline'), `${O}/ultra/courses/_101_1/outline`);
  assert.equal(M.abs(`${O}/ultra/redirect?x=1`), `${O}/ultra/redirect?x=1`);
});

test('content-ultra.js loads each where it goes: Better To Do on the Courses page and outlines, cards with cards, reminders anywhere; top frame only', async () => {
  const src = read('content/content-ultra.js');
  const decls = ['load', 'top', 'sidebarHere', 'sidebarOn', 'TODO', 'todoPage', 'syncTodo', 'streamHere', 'syncCardTasks', 'syncRemind'].map((n) => src.match(new RegExp(` {2}const ${n} = .*\\n`))[0]).join('');
  const asked = [];
  const ctx = {
    I: { links: [1], settings: { stream: { status: true }, enhance: { todo: true, cardTasks: true, remind: false, remindExam: false, remindPlan: false, remindClass: false, streak: true } } },
    location: { pathname: '/ultra/course' }, window: {}, CARD: 'article[id^="course-list-course-"]', cards: true, tabFrame: '',
    document: { querySelector: () => (ctx.cards ? {} : null) },
    need: async (file) => { asked.push([].concat(file).join(' ')); },
    GZ_TODO_UI: { sync: (on) => asked.push(`todo ${on}`) }, GZ_CARD_TASKS: { sync: (on) => asked.push(`cards ${on}`), stream: (on) => on && asked.push('stream true') }, GZ_REMIND_UI: { sync: (on) => asked.push(`remind ${on}`) },
  };
  ctx.window.top = ctx.window;
  ctx.solo = true;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(`${decls}\nglobalThis.all = () => [syncTodo(), syncCardTasks(), syncRemind()];`, ctx);
  const TODO = 'courses/ultra.js planner/todo.js planner/page/todo.js'; // one load: the list, its data and Ultra's reader
  const run = async (path, cards = true) => { asked.length = 0; ctx.location.pathname = path; ctx.cards = cards; await Promise.all(ctx.all()); return [...asked]; };
  assert.deepEqual(await run('/ultra/course'), [TODO, 'courses/page/cardtasks.js', 'planner/page/reminders.js', 'todo true', 'cards true', 'remind true']);
  // Activity's cards get their submission status from the same module, while stream.status is on.
  assert.deepEqual(await run('/ultra/stream'), ['todo false', 'courses/page/cardtasks.js', 'cards false', 'planner/page/reminders.js', 'stream true', 'remind true']);
  ctx.I.settings.stream.status = false;
  assert.deepEqual(await run('/ultra/stream'), ['todo false', 'cards false', 'planner/page/reminders.js', 'remind true'], 'Submission status off');
  ctx.I.settings.stream.status = true;
  assert.deepEqual(await run('/ultra/course', false), [TODO, 'cards false', 'planner/page/reminders.js', 'todo true', 'remind true'], 'no cards drawn yet: none asked');
  assert.deepEqual(await run('/ultra/courses/_101_1/outline'), [TODO, 'cards false', 'planner/page/reminders.js', 'todo true', 'remind true']);
  assert.deepEqual(await run('/ultra/courses/_101_1/grades'), ['todo false', 'cards false', 'planner/page/reminders.js', 'remind true']);
  assert.deepEqual(await run('/ultra/coursesx'), ['todo false', 'cards false', 'planner/page/reminders.js', 'remind true']);
  ctx.window.top = {}; // a frame inside the page
  ctx.solo = false;
  assert.deepEqual(await run('/ultra/course'), ['todo false', 'cards false', 'remind false']);
  // A course tab's frame is a page of its own (its To Do panel), but reminders stay the page's around it.
  ctx.solo = true; ctx.tabFrame = '_101_1';
  assert.deepEqual(await run('/ultra/courses/_101_1/outline'), [TODO, 'cards false', 'remind false', 'todo true']);
});

// ---- Codex's B2 review: each failed before its fix ----

test('review (B2 1): a module that lands after Glaze or its switch went off stays off; a list turned off while courses/ultra.js loads reads nothing', async () => {
  // content-ultra.js: the switches are asked again when the file lands, not taken from when it was asked for.
  const src = read('content/content-ultra.js');
  const decls = ['load', 'top', 'sidebarHere', 'sidebarOn', 'TODO', 'todoPage', 'syncTodo'].map((n) => src.match(new RegExp(` {2}const ${n} = .*\\n`))[0]).join('');
  let arrive;
  const asked = [];
  const ctx = { I: { links: [1], settings: { enhance: { todo: true } } }, location: { pathname: '/ultra/course' }, window: {}, need: () => new Promise((r) => { arrive = r; }) };
  ctx.window.top = ctx.window;
  ctx.solo = true;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(`${decls}\nglobalThis.syncTodo = syncTodo;`, ctx);
  const late = ctx.syncTodo();
  ctx.I.links = []; // Glaze turned off (its sheets gone) while the file was on its way
  ctx.syncTodo(); // the off pass: nothing loaded yet to turn off
  ctx.GZ_TODO_UI = { sync: (on) => asked.push(on) };
  arrive();
  await late;
  assert.deepEqual(asked, [false]);

  // Better To Do: off() while courses/ultra.js is on its way, so the read is never asked.
  const p = page({ hold: ['courses/ultra.js'] });
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box })'), p.c);
  p.c.GZ_TODO_UI.sync(true);
  await settle();
  p.c.GZ_TODO_UI.sync(false);
  p.release();
  await settle();
  assert.deepEqual(p.due, [], 'no read after the list went');
  assert.deepEqual(p.panel.children.map((x) => x.tagName), ['BB-TODO']);

  // Tasks on cards and reminders, the same.
  const q = page({ hold: ['courses/ultra.js'] });
  vm.runInContext(read('courses/page/cardtasks.js'), q.c);
  q.c.GZ_CARD_TASKS.sync(true);
  await settle();
  q.c.GZ_CARD_TASKS.sync(false);
  q.release();
  await settle();
  assert.deepEqual(q.due, []);
  const r = page({ path: '/ultra/stream', hold: ['courses/ultra.js'] });
  vm.runInContext(read('planner/page/reminders.js'), r.c);
  r.c.GZ_REMIND_UI.sync(true);
  await settle();
  r.c.GZ_REMIND_UI.sync(false);
  r.release();
  await settle();
  assert.deepEqual(r.due, []);
});

test('Activity status rechecks its switch, route and page when the card module arrives', async () => {
  const src = read('content/content-ultra.js');
  const decls = ['load', 'top', 'streamHere', 'syncCardTasks'].map((n) => src.match(new RegExp(` {2}const ${n} = .*\\n`))[0]).join('');
  for (const change of [
    (c) => { c.I.settings.stream.status = false; },
    (c) => { c.I.links = []; },
    (c) => { c.location.pathname = '/ultra/grades'; },
    (c) => { c.cards = false; },
    (c) => { c.solo = false; },
  ]) {
    let arrive;
    const wanted = [];
    const c = {
      I: { links: [1], settings: { stream: { status: true }, enhance: { cardTasks: false } } },
      solo: true, cards: true, CARD: 'article', location: { pathname: '/ultra/stream' },
      document: { querySelector: () => c.cards ? {} : null },
      need: () => new Promise((res) => { arrive = res; }),
    };
    c.globalThis = c;
    vm.createContext(c);
    vm.runInContext(`${decls}\nglobalThis.syncCardTasks = syncCardTasks;`, c);
    c.syncCardTasks();
    change(c);
    c.syncCardTasks(); // off before the module exists
    c.GZ_CARD_TASKS = { sync() {}, stream: (on) => wanted.push(on) };
    arrive();
    await settle();
    assert.deepEqual(wanted, [false], 'the late module stays off');
  }
});

test("review (B2 2): on Ultra the cards and the reminders count this device's ticks, whatever \"Tick off in Canvas too\" says", async () => {
  const now = Date.now();
  const stored = { [KEY]: { tasks: [], items: { 'assignment:_603_1': { done: true } } } };
  const p = page({ prefs: { sync: true }, stored });
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  p.c.GZ_CARD_TASKS.sync(true);
  await settle();
  assert.ok(!p.card.children[1].text.includes('Lab report'), 'ticked done here: off the card');
  const r = page({ path: '/ultra/stream', prefs: { sync: true }, enhance: { remind: true }, stored: { ...stored, todoCache: { key: KEY, at: now, start: new Date(now - 9 * 864e5).toISOString(), end: new Date(now + 9 * 864e5).toISOString(), teach: true, progress: true, items: ITEMS, grading: [], sums: {} } } });
  vm.runInContext(probe(read('planner/page/reminders.js'), 'reckon'), r.c);
  r.c.GZ_REMIND_UI.sync(true);
  await settle();
  const { b } = r.c.GZ_REMIND_UI.probe.reckon(now);
  const open = b.groups.flatMap(([, l]) => l).map((x) => x.key);
  assert.ok(!open.includes('assignment:_603_1') && open.includes('assignment:_604_1'), 'no reminder for work ticked done here');
});

test('review (B2 3): when Ultra sent only part of the calendar, a card and the list say so, never "Nothing due" or "Nothing to do"', async () => {
  const MISSING = 'Blackboard sent only part of your calendar, so some work may be missing.';
  const p = page({ complete: false, items: [] });
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  p.c.GZ_CARD_TASKS.sync(true);
  await settle();
  const ct = p.card.children[1];
  assert.equal(ct.text, MISSING);
  assert.ok(!ct.text.includes('Nothing due'));
  // With some work there, the list stays and the line follows it.
  const q = page({ complete: false });
  vm.runInContext(read('courses/page/cardtasks.js'), q.c);
  q.c.GZ_CARD_TASKS.sync(true);
  await settle();
  assert.ok(q.card.children[1].text.includes('Lab report') && q.card.children[1].text.includes(MISSING));
  // A complete answer with nothing in it is "Nothing due", as before.
  const w = page({ items: [] });
  vm.runInContext(read('courses/page/cardtasks.js'), w.c);
  w.c.GZ_CARD_TASKS.sync(true);
  await settle();
  assert.equal(w.card.children[1].text, 'Nothing due');
  // Better To Do: the line, and no "Nothing to do".
  const l = page({ complete: false, items: [] });
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box })'), l.c);
  l.c.GZ_TODO_UI.sync(true);
  await settle();
  const t = l.c.GZ_TODO_UI.probe.get().box.text;
  assert.ok(t.includes(MISSING) && !t.includes('Nothing to do'));
});


test('NEW-1: Ultra W11 stores its calculation day without changing a stable run', async () => {
  const today = T.dayOf(NOW, 'America/New_York'), rk = R.storeKey(O, '_900_1');
  const r = page({ path: '/ultra/stream', enhance: { streak: true }, stored: {
    [rk]: { streak: { start: today - 20, best: 100, asOf: today - 1 } },
    todoCache: { key: KEY, at: NOW, start: new Date(NOW - 9 * 864e5).toISOString(), end: new Date(NOW + 9 * 864e5).toISOString(), items: [], grading: [], sums: {} },
  } });
  r.c.chrome.runtime.sendMessage = (m, cb) => {
    r.sent.push(m);
    const area = { get: async () => r.store, set: async (v) => { Object.assign(r.store, v); return true; } };
    R.change(m, { local: area }, NOW).then(cb);
  };
  vm.runInContext(read('planner/page/reminders.js'), r.c);
  r.c.GZ_REMIND_UI.sync(true); await settle();
  assert.equal(r.store[rk].streak.asOf, today);
  assert.equal(r.sent.filter((m) => m.op === 'streak').length, 1);
  assert.deepEqual(r.calls, [], 'no new direct request');
  r.c.GZ_REMIND_UI.sync(false);
});

// D: what's kept draws before anything is asked. The student last confirmed on this site (courses/ultra.js page.known) names
// the kept copy; who is signed in (profile) is confirmed after it draws, and only then is Ultra asked or anything kept.
const known = (p, id = '_900_1') => {
  let answer;
  p.c.GZ_ULTRA.page.known = async () => ({ id, time_zone: 'America/New_York', courses: [{ id: '_101_1', name: 'BIO 1100: Biology I' }] });
  p.c.GZ_CTX.profile = () => new Promise((res) => { answer = (who) => res({ id: who, time_zone: 'America/New_York' }); });
  return (who) => answer(who);
};
const keptFor = (uid, items, at = NOW) => ({ todoCache: { key: T.storeKey(O, uid), at, ...T.fetchRange(D.GZ_SANITIZE({}).todo, NOW, 'America/New_York'), teach: true, progress: true, items, complete: true, grading: [], sums: {} } });

// The Activity surface uses the production matcher and the same card module as the Courses surface.
const activity = (p, title = 'Lab report') => {
  const row = new E(), details = new E(), name = new E(), context = new E(), link = new E('a');
  details.className = 'element-details'; name.className = 'name'; name.textContent = title;
  context.className = 'context'; context.textContent = 'Biology';
  link.setAttribute('href', '/ultra/courses/_101_1/outline');
  context.append(link); details.append(context, name); row.append(details);
  const all = p.c.document.querySelectorAll;
  p.c.document.querySelectorAll = (sel) => sel === '#activity-stream .stream-item-container' ? [row]
    : sel === '.gz-stream-status' ? details.children.filter((x) => x.className === 'gz-stream-status')
    : sel === '.gz-ct' ? p.card.children.filter((x) => x.className === 'gz-ct') : all(sel);
  p.c.GZ_STREAM = require('../../extension/courses/stream.js');
  return Object.assign(() => details.querySelector(':scope > .gz-stream-status'), { row, details, titleElement: name, context });
};

test('Activity status uses the title and course links, not assignment links in the message body', async () => {
  const lab = { ...ITEMS[0], content: '_701_1', sub: { submitted: true } };
  const essay = { ...ITEMS[0], id: '_605_1', content: '_705_1', title: 'Essay', sub: { missing: true } };
  const p = page({ path: '/ultra/stream', items: [lab, essay] });
  const chip = activity(p), body = new E(), other = new E('a');
  body.className = 'content';
  other.setAttribute('href', '/ultra/courses/_101_1/outline/assessment/_705_1');
  body.append(other); chip.details.append(body);
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  const ui = p.c.GZ_CARD_TASKS;
  ui.stream(true); await settle();
  assert.equal(chip()?.text, 'Submitted', 'a body link cannot replace the named assignment with the missing essay');
  chip.titleElement.textContent = 'Welcome to Biology';
  ui.stream(true);
  assert.equal(chip(), null, 'a notice linking to an assignment has no status of its own');
  const titleLink = new E('a');
  titleLink.setAttribute('href', '/ultra/redirect?courseId=_101_1&contentId=_701_1');
  chip.titleElement.append(titleLink);
  ui.stream(true);
  assert.equal(chip()?.text, 'Submitted', 'the title destination still identifies its assignment');
});

test('an ambiguous Activity course label cannot choose the first course, even with only one cached assignment', async () => {
  const lab = { ...ITEMS[0], sub: { submitted: true } };
  const p = page({ path: '/ultra/stream', items: [lab] });
  const chip = activity(p), courseLink = chip.context.children[0];
  courseLink.setAttribute('href', '#');
  p.c.GZ_CTX.courseList = () => ({
    _101_1: { site: O, name: 'Biology', code: 'BIO-101' },
    _102_1: { site: O, name: 'Biology', code: 'BIO-102' },
  });
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  const ui = p.c.GZ_CARD_TASKS;
  ui.stream(true); await settle();
  assert.equal(chip(), null, 'a shared course name does not identify which course the card belongs to');
  courseLink.setAttribute('href', '/ultra/courses/_101_1/outline');
  ui.stream(true);
  assert.equal(chip()?.text, 'Submitted', 'an explicit course link disambiguates the label');
  courseLink.setAttribute('href', '#');
  chip.context.textContent = 'BIO-101';
  ui.stream(true);
  assert.equal(chip()?.text, 'Submitted', 'a unique course code still works without a link');
});

// Another Ultra page (Better To Do, the sidebar) kept an answer under two minutes ago: Activity starts once from it.
test('Activity after another Ultra page kept a fresh answer: the chip stays, it starts once and asks again once', async () => {
  const lab = { ...ITEMS[0], sub: { submitted: true } };
  const p = page({ path: '/ultra/stream', items: [lab], stored: keptFor('_900_1', [lab]) });
  const chip = activity(p), timers = [];
  p.c.setTimeout = (f) => { timers.push(f); return 0; };
  // Storage answers at once here, so a start that keeps restarting is cut off after a few reads rather than hang.
  const get = p.c.chrome.storage.local.get;
  let reads = 0;
  p.c.chrome.storage.local.get = (k, cb) => { if (++reads <= 5) get(k, cb); };
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  p.c.GZ_CARD_TASKS.stream(true); await settle();
  assert.equal(reads, 1, 'started once');
  assert.equal(chip()?.text, 'Submitted', 'the kept answer is drawn');
  assert.equal(timers.length, 1);
  timers.splice(0).forEach((f) => f()); await settle();
  assert.equal(p.due.length, 1, 'asked again once');
  assert.equal(chip()?.text, 'Submitted');
});

test('Activity chips clear on an identity refresh and wait for the new account before reading or publishing', async () => {
  const submitted = { ...ITEMS[0], sub: { submitted: true } };
  const p = page({ path: '/ultra/stream', items: [submitted] });
  const chip = activity(p);
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  const ui = p.c.GZ_CARD_TASKS;
  ui.stream(true); await settle();
  assert.equal(chip()?.text, 'Submitted');
  const confirm = known(p, '_800_1');
  p.fire('glaze:ultra-refresh', { identity: true });
  assert.equal(chip(), null, 'the previous account loses its chip immediately');
  ui.stream(true); ui.sync(false); await settle();
  assert.equal(p.due.length, 1, 'no read before the new account is confirmed');
  p.change({ todoCache: { newValue: p.store.todoCache } }, 'local');
  assert.equal(chip(), null, 'an old-account storage event cannot restore it');
  confirm('_800_1'); await settle();
  const nextKey = T.storeKey(O, '_800_1');
  assert.equal(p.due.length, 2);
  assert.equal(p.sent.filter((m) => m.cache).at(-1).key, nextKey, 'the fresh answer belongs to the new account');
  assert.equal(chip()?.text, 'Submitted');
  const unchanged = chip();
  ui.sync(false); ui.stream(true); await settle();
  assert.equal(chip(), unchanged, 'passes over unchanged cards retain their chip');
  ui.stream(false);
  assert.equal(chip(), null, 'status off removes the chip');
});

test('an Activity read from the previous identity cannot publish or paint after an account refresh', async () => {
  const p = page({ path: '/ultra/stream' });
  const chip = activity(p);
  let finish;
  p.c.GZ_ULTRA.page.due = () => new Promise((res) => { finish = res; });
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  p.c.GZ_CARD_TASKS.stream(true); await settle();
  assert.equal(typeof finish, 'function');
  known(p, '_800_1');
  p.fire('glaze:ultra-refresh', { identity: true });
  finish({ items: [{ ...ITEMS[0], sub: { submitted: true } }], complete: true });
  await settle();
  assert.equal(p.sent.filter((m) => m.cache).length, 0, 'the old response is discarded');
  assert.equal(chip(), null);
});

test('retiring Ultra during an Activity storage read cannot revive the previous account\'s chips', async () => {
  const p = page({ path: '/ultra/stream', stored: keptFor('_900_1', [{ ...ITEMS[0], sub: { submitted: true } }]) });
  const chip = activity(p);
  const get = p.c.chrome.storage.local.get;
  let finish;
  p.c.chrome.storage.local.get = (keys, cb) => { finish = () => get(keys, cb); };
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  const ui = p.c.GZ_CARD_TASKS;
  ui.stream(true); await settle();
  assert.equal(typeof finish, 'function');
  p.fire('glaze:ultra-refresh', { identity: true, retire: true });
  finish(); await settle();
  assert.equal(chip(), null, 'retirement remains final when storage returns');
  ui.stream(true); ui.sync(true); await settle();
  assert.equal(chip(), null, 'later content passes cannot revive a retired page');
  assert.equal(p.due.length, 0);
  assert.equal(p.sent.length, 0);
});

test('D: Better To Do on Ultra draws its frame at once and the kept list the moment the student is confirmed, then asks Ultra', async () => {
  // Kept three minutes ago: drawn once confirmed, and asked again.
  const p = page({ stored: keptFor('_900_1', [item('_701_1', '_101_1', 'Kept lab', NOW + 2 * H)], Date.now() - 180000) });
  const confirm = known(p);
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box, key })'), p.c);
  // Ultra's answer stays out, so what shows meanwhile is the kept list.
  p.c.GZ_ULTRA.page.due = (from, to) => { p.due.push([from, to]); return new Promise(() => {}); };
  p.c.GZ_TODO_UI.sync(true);
  await settle();
  const { box, key } = p.c.GZ_TODO_UI.probe.get();
  assert.equal(key, KEY);
  assert.ok(box.isConnected && box.text.includes('To Do'), 'its frame and title are there at once');
  assert.ok(!box.text.includes('Kept lab'), 'nobody\'s work before the account is confirmed');
  assert.equal(p.due.length, 0, 'nothing asked of Ultra yet');
  assert.ok(!p.sent.some((m) => m.cache), 'nothing kept yet');
  confirm('_900_1');
  await settle();
  assert.ok(box.text.includes('Kept lab'), 'the kept list, as soon as the account is confirmed');
  assert.equal(p.due.length, 1, 'asked once the student is confirmed');
});

test('D: another student signed in than the one last seen here: their list replaces the kept one, and nothing is kept under the other', async () => {
  const p = page({ stored: { ...keptFor('_800_1', [item('_701_1', '_101_1', 'Someone else', NOW + 2 * H)]) } });
  const confirm = known(p, '_800_1');
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box, key })'), p.c);
  p.c.GZ_TODO_UI.sync(true);
  await settle();
  assert.ok(!p.c.GZ_TODO_UI.probe.get().box.text.includes('Someone else'), 'another student\'s list never shows');
  // page.known now answers the confirmed student, as courses/ultra.js does once /users/me has answered.
  p.c.GZ_ULTRA.page.known = async () => ({ id: '_900_1', time_zone: 'America/New_York' });
  confirm('_900_1');
  await settle();
  // The new start asks who again: answered at once.
  p.c.GZ_CTX.profile = async () => ({ id: '_900_1', time_zone: 'America/New_York' });
  await settle();
  const { box, key } = p.c.GZ_TODO_UI.probe.get();
  assert.equal(key, KEY);
  assert.ok(!box.text.includes('Someone else'));
  assert.ok(p.sent.filter((m) => m.cache).every((m) => m.key === KEY), 'kept for the student signed in only');
});

test('D: tasks on Ultra\'s cards draw what was kept once the student is confirmed, and ask Ultra only after', async () => {
  const p = page({ stored: keptFor('_900_1', [item('_701_1', '_101_1', 'Kept lab', NOW + 2 * H)]) });
  const confirm = known(p);
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  p.c.GZ_ULTRA.page.due = async (from, to) => { p.due.push([from, to]); return { items: [item('_702_1', '_101_1', 'Fresh lab', NOW + 3 * H)], complete: true }; };
  p.c.GZ_CTX.profile = (() => { const f = p.c.GZ_CTX.profile; return () => f(); })();
  p.c.GZ_CARD_TASKS.sync(true);
  await settle();
  const ct = p.card.children[1];
  assert.ok(!ct?.text?.includes('Kept lab'), 'nobody\'s tasks before the account is confirmed');
  assert.equal(p.due.length, 0);
  p.c.GZ_CARD_TASKS.sync(true);
  await settle();
  assert.equal(p.due.length, 0, 'a pass meanwhile asks nothing either');
  confirm('_900_1');
  await settle();
  assert.ok(p.card.children[1]?.text.includes('Kept lab'), 'the confirmed account uses its cache');
  assert.equal(p.due.length, 0, 'the kept answer is still fresh');
});

test('D: cards drawn for another student than the one signed in lose those tasks and start again for theirs', async () => {
  const p = page({ stored: keptFor('_800_1', [item('_701_1', '_101_1', 'Someone else', NOW + 2 * H)]) });
  const confirm = known(p, '_800_1');
  vm.runInContext(read('courses/page/cardtasks.js'), p.c);
  p.c.GZ_CARD_TASKS.sync(true);
  await settle();
  assert.ok(!p.card.children[1]?.text?.includes('Someone else'));
  p.c.GZ_ULTRA.page.known = async () => ({ id: '_900_1', time_zone: 'America/New_York' });
  confirm('_900_1');
  p.c.GZ_CTX.profile = async () => ({ id: '_900_1', time_zone: 'America/New_York' });
  await settle();
  assert.ok(!p.card.children.some((c) => c?.text?.includes('Someone else')));
  assert.equal(p.due.length, 1, 'the student signed in: theirs asked');
  assert.equal(p.store.todoCache.key, KEY);
});

test('the cached Ultra To Do preview cannot edit another account before confirmation', async () => {
  const oldKey = T.storeKey(O, '_800_1');
  const p = page({ stored: { ...keptFor('_800_1', []), [oldKey]: { tasks: [], items: {} } } });
  known(p, '_800_1');
  vm.runInContext(probe(read('planner/page/todo.js'), 'save, get: () => ({ box })'), p.c);
  p.c.GZ_TODO_UI.sync(true);
  await settle();
  const saved = await p.c.GZ_TODO_UI.probe.save([['task', { id: 'other', title: 'Wrong account' }]]);
  assert.equal(saved, false);
  assert.equal(p.sent.filter((m) => m.edits).length, 0);
  assert.deepEqual(p.store[oldKey].tasks, []);
  assert.equal(p.c.GZ_TODO_UI.probe.get().box.inert, true);
});

test('the cached Ultra To Do preview leaves the previous account draft stored until confirmation', async () => {
  const draftKey = `draft:todo:${O}/_800_1`, draft = { text: 'Private draft', at: NOW, todo: { draft: { title: 'Private draft' } } };
  const p = page({ enhance: { todo: true, drafts: true }, stored: { ...keptFor('_800_1', []), [draftKey]: draft } });
  p.c.chrome.storage.local.remove = (k) => { delete p.store[k]; };
  known(p, '_800_1');
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box, form })'), p.c);
  p.c.GZ_TODO_UI.mount(new E(), { scope: 'all' });
  await settle();
  assert.deepEqual(p.store[draftKey], draft);
  assert.equal(p.c.GZ_TODO_UI.probe.get().form, null);
});

test('a reused Ultra range is published with its original timestamp by both planner readers', async () => {
  for (const [file, name] of [['planner/page/todo.js', 'GZ_TODO_UI'], ['courses/page/cardtasks.js', 'GZ_CARD_TASKS']]) {
    const p = page(), at = NOW - 90000;
    p.c.GZ_ULTRA.page.due = async () => ({ at, items: structuredClone(ITEMS), complete: true });
    vm.runInContext(read(file), p.c);
    p.c[name].sync(true); await settle();
    assert.equal(p.sent.find((m) => m.cache)?.cache.at, at, file);
  }
});


test('a mounted Ultra To Do accepts a newer worker answer from another tab', async () => {
  const p = page();
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ cache })'), p.c);
  const ui = p.c.GZ_TODO_UI; ui.sync(true); await settle();
  const cache = { ...ui.probe.get().cache, at: Date.now() + 1, items: [{ ...ITEMS[0], title: 'New title' }] };
  p.change({ todoCache: { newValue: cache } }, 'local');
  assert.equal(ui.probe.get().cache.items[0].title, 'New title');
});

test('Ultra To Do revalidates a fresh saved copy at startup', async () => {
  const range = T.fetchRange(D.GZ_SANITIZE({}).todo, Date.now(), 'America/New_York');
  const p = page({ stored: { todoCache: { key: KEY, at: Date.now(), ...range, teach: true, progress: true, items: [] } } });
  vm.runInContext(read('planner/page/todo.js'), p.c);
  p.c.GZ_TODO_UI.sync(true); await settle();
  assert.equal(p.due.length, 1);
});

// One planner answer, one 'glaze:todo': the agenda or rail (courses/ultra.js planned) and Better To Do keep the same read
// (page.due's), whichever claims it first.
test('Better To Do keeps an Ultra answer only when no other part of the page kept that same answer', async () => {
  for (const claimed of [false, true]) {
    const p = page();
    const real = require('../../extension/courses/ultra.js').makePage({ send: (m) => new Promise((done) => p.c.chrome.runtime.sendMessage(m, done)) });
    const answer = { items: [], at: NOW };
    p.c.GZ_ULTRA.page.due = async () => answer;
    p.c.GZ_ULTRA.page.publish = async (r, c) => {
      if (claimed) { await real.publish(r, c); p.sent.length = 0; }
      return real.publish(r, c);
    };
    vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box })'), p.c);
    p.c.GZ_TODO_UI.sync(true);
    await settle();
    assert.equal(p.sent.filter((m) => m.type === 'glaze:todo' && m.cache).length, claimed ? 0 : 1, claimed ? 'kept already' : 'kept once');
  }
});

test('an unmounted To Do list cannot claim a still-pending read from the agenda', async () => {
  const p = page(), shared = p.c.GZ_ULTRA.page;
  let finish, claimed = 0;
  shared.due = () => new Promise((resolve) => { finish = resolve; });
  shared.publish = () => { claimed++; return Promise.resolve({ ok: true }); };
  vm.runInContext(probe(read('planner/page/todo.js'), 'get: () => ({ box })'), p.c);
  p.c.GZ_TODO_UI.sync(true);
  await settle();
  p.c.GZ_TODO_UI.sync(false);
  finish({ items: [], at: NOW });
  await settle();
  assert.equal(claimed, 0);
});
