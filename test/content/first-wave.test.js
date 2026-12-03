// A page's first features (the navigation bar, the sidebar, To Do, the widgets, course tabs) ask for their code in one wave:
// each asks once for its whole group, all of them as soon as the site and the settings are known (on Canvas and Moodle
// before the body is in), and a file already on its way to the frame isn't asked for again. The real content.js on a
// stand-in page, with the worker's answers held.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../../extension/manifest.json');
const read = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

class El {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.attrs = new Map(); this.kids = []; this.parentElement = null; this.dataset = {}; this.childNodes = []; this.nodeType = 1;
    const props = new Map();
    this.style = { setProperty: (k, v) => props.set(k, String(v)), removeProperty: (k) => props.delete(k), getPropertyValue: (k) => props.get(k) || '', length: 0 };
    this.classList = { contains: () => false, add() {}, remove() {}, toggle() {} }; }
  get children() { return this.kids; }
  get isConnected() { let e = this; while (e.parentElement) e = e.parentElement; return !!e.root; }
  get className() { return this.attrs.get('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  all() { return this.kids.flatMap((k) => [k, ...k.all()]); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); } getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); } removeAttribute(k) { this.attrs.delete(k); } toggleAttribute(k, on) { if (on) this.attrs.set(k, ''); else this.attrs.delete(k); }
  getAttributeNames() { return [...this.attrs.keys()]; } addEventListener() {} removeEventListener() {}
  querySelector() { return null; } querySelectorAll() { return []; } getElementsByTagName() { return []; }
  getElementsByClassName() { return []; } closest() { return null; } matches() { return false; } contains() { return false; }
  append(...n) { for (const k of n) { k.parentElement = this; this.kids.push(k); } } appendChild(n) { this.append(n); return n; } prepend(...n) { this.append(...n); } before() {} after() {} remove() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; } getClientRects() { return []; } getAnimations() { return []; }
}

// `site` 'ultra' (a Blackboard host, its body in) or 'canvas' (an Instructure host, still parsing its head until dcl()).
// `answer(m)`: the worker's reply to a glaze:load; held (never answered) unless given.
// `frame`: the window's name in a frame of the page (a course tab's: gz-ctab:<course>|standby).
// `fetch`: the page's network (none unless given).
const boot = async ({ site = 'ultra', bodyReady = site === 'ultra', missingPart = false, pathname = site === 'ultra' ? '/ultra/course' : '/', frame = '', fetch = () => Promise.reject(new Error('offline')), answer = () => new Promise(() => {}) } = {}) => {
  let now = 0;
  const timers = [], loads = [], changed = [], listeners = {}, errors = [];
  const html = new El('html'); html.lang = 'en'; html.root = true;
  const head = new El('head');
  head.querySelector = (sel) => (site === 'ultra' ? (sel.includes('base[href*="/ultra/"]') ? { matches: (s) => s.includes('base[') } : null)
    : sel.includes('brandable_css') ? { matches: () => false } : null);
  const body = new El('body'); body.contains = () => true;
  html.append(head);
  const app = new El('div');
  const origin = site === 'ultra' ? 'https://school.blackboard.com' : 'https://school.instructure.com';
  const document = { contentType: 'text/html', documentElement: html, head, body: null, readyState: 'loading', hidden: false, visibilityState: 'visible',
    querySelector: (sel) => (site === 'canvas' && document.body && sel === '#application.ic-app' ? app : null), querySelectorAll: () => [], getElementById: () => null, getElementsByTagName: () => [], getElementsByClassName: () => [],
    createElement: (t) => new El(t), createElementNS: (_, t) => new El(t), createTextNode: () => new El('#text'),
    createTreeWalker: () => ({ nextNode: () => null }), createRange: () => ({ selectNodeContents() {}, getBoundingClientRect: () => ({}) }),
    addEventListener: (type, f) => (listeners[type] ||= []).push(f), removeEventListener: (type, f) => { listeners[type] = (listeners[type] || []).filter((g) => g !== f); },
    fonts: { load: () => Promise.resolve([]), add() {} } };
  const dcl = () => {
    if (document.body) return;
    html.append(body); document.body = body; document.readyState = 'interactive';
    for (const f of listeners.DOMContentLoaded?.splice(0) || []) f({ type: 'DOMContentLoaded' });
  };
  if (bodyReady) dcl();
  const local = { get: (k, cb) => (cb ? cb({}) : Promise.resolve({})), set: (o, cb) => { cb?.(); return Promise.resolve(); }, remove: (k, cb) => { cb?.(); return Promise.resolve(); } };
  const location = { protocol: 'https:', origin, host: origin.slice(8), hostname: origin.slice(8), pathname, href: `${origin}${pathname}`, search: '', hash: '' };
  const c = vm.createContext({ document, console, Intl, URL, URLSearchParams, TextEncoder, structuredClone, AbortController, crypto: require('node:crypto').webcrypto, location,
    navigator: { language: 'en' }, Element: El, HTMLElement: El, SVGElement: class {}, Node: El, NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: () => ({ getPropertyValue: () => '', color: 'rgb(0, 0, 0)', backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', position: 'static', transitionDuration: '0s' }),
    CSS: { supports: () => false, escape: (s) => s }, matchMedia: () => ({ matches: false, addEventListener() {} }), Image: class {},
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} }, PerformanceObserver: class { observe() {} }, ResizeObserver: class { observe() {} disconnect() {} },
    Event, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {}, postMessage() {}, open() {},
    setTimeout: (f, ms = 0) => { timers.push({ f, at: now + ms }); return timers.length; }, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    performance: { now: () => now }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, innerHeight: 900, innerWidth: 1400,
    fetch,
    chrome: { runtime: { id: 'glaze', getURL: (p) => `chrome-extension://glaze/${p}`, lastError: undefined, getManifest: () => ({}), onMessage: { addListener() {} },
      sendMessage: (m) => { if (m?.type === 'glaze:load') { loads.push({ files: [...m.files], body: !!document.body }); return Promise.resolve(answer(m, c)); } return Promise.resolve({ ok: false }); } },
      storage: { sync: { get: (k, cb) => cb({}) }, local, onChanged: { addListener: (f) => changed.push(f) } } } });
  c.window = c; c.top = frame ? { postMessage() {} } : c; c.parent = c.top; c.name = frame; c.globalThis = c;
  const entry = manifest.content_scripts.find((e) => e.js.includes(site === 'ultra' ? 'content/content-ultra.js' : 'content/content-canvas.js')).js;
  for (const f of entry) if (!(missingPart && f === `content/content-${site}.js`)) vm.runInContext(read(f), c, { filename: f });
  const wait = async (ms) => {
    const end = now + ms;
    for (;;) {
      await settle();
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = Math.max(now, due.at);
      try { due.f(); } catch (e) { errors.push(e); }
    }
    now = end;
    await settle();
  };
  await wait(0);
  return { c, loads, wait, dcl, errors };
};
const asked = (loads) => loads.flatMap((l) => l.files);
// Each feature's own file, and what it asks for next as it starts (it would otherwise be one more wave).
const ULTRA = {
  navbar: ['navigation/page/navbar.js'],
  sidebar: ['core/widgets.js', 'navigation/sidebar.js', 'courses/ultra.js', 'navigation/page/sidebar.js'],
  widgets: ['core/widgets.js', 'core/page/widgets.js'],
  todo: ['courses/ultra.js', 'planner/todo.js', 'planner/page/todo.js'],
  'course tabs': ['navigation/page/coursetabs.js'],
};
const CANVAS = {
  navbar: ['navigation/page/navbar-canvas.js', 'navigation/page/navbar.js'],
  sidebar: ['core/widgets.js', 'navigation/sidebar.js', 'navigation/page/sidebar.js'],
  widgets: ['core/widgets.js', 'core/page/widgets.js'],
  todo: ['planner/todo.js', 'planner/page/todo.js'],
  'course tabs': ['navigation/page/coursetabs.js'],
};

test('on Ultra every first feature asks for its whole group before any answer comes back, each file once', async () => {
  const p = await boot();
  await p.wait(1000);
  const files = asked(p.loads);
  for (const [feature, group] of Object.entries(ULTRA)) for (const f of group) assert.ok(files.includes(f), `${feature}: ${f} in the first wave (${JSON.stringify(p.loads.map((l) => l.files))})`);
  assert.deepEqual(files.filter((f, i) => files.indexOf(f) !== i), [], 'no file asked for while it is on its way');
});

// The frame's course tabs say who is signed in as they start (sync), which a hidden frame's skipped passes never do: the
// standby (and any frame loaded hidden) would never be ready. Its page tells it it is hidden as soon as its code is in.
test('a course tab frame hidden as its course tabs arrive still starts them', async () => {
  const synced = [];
  const p = await boot({ frame: 'gz-ctab:standby', pathname: '/ultra/profile', answer: (m, c) => {
    if (m.files.includes('navigation/page/coursetabs.js')) {
      c.GZ_CTABS_LIB = {};
      c.GZ_CTABS = { sync: (on) => synced.push(on), revoked: () => false, held: () => false, showing: () => '', bar: () => null, palette: () => false };
      c.document.documentElement.setAttribute('data-gz-ctab-framed', '');
    }
    return { ok: true };
  } });
  await p.wait(1000);
  assert.deepEqual(synced.slice(0, 1), [true], 'course tabs started in the hidden frame');
});

test('a standby whose body arrives late reports its account once it is in', async () => {
  const accounts = [];
  const me = async (url) => (url.endsWith('/users/me') ? { ok: true, text: async () => '{"id":"_42_1"}' } : Promise.reject(new Error('offline')));
  const p = await boot({ bodyReady: false, fetch: me, frame: 'gz-ctab:standby', pathname: '/ultra/profile', answer: (m, c) => {
    if (!m.files.includes('navigation/page/coursetabs.js')) return new Promise(() => {});
    c.top.postMessage = (message) => {
      if (message.gzCtab === 'loaded') c.document.documentElement.setAttribute('data-gz-ctab-framed', '');
      if (message.gzCtab === 'account') accounts.push(message.uid);
    };
    for (const f of ['navigation/coursetabs.js', 'navigation/page/coursetabs.js']) vm.runInContext(read(f), c, { filename: f });
    return { ok: true };
  } });
  p.dcl();
  await p.wait(1000);
  assert.deepEqual(accounts, ['_42_1'], 'the hidden standby finished starting');
  assert.ok(p.c.document.body.children.some((el) => el.id === 'gz-ctabs-say'), 'its UI mounted into the body');
});

// What a tab frame's first pass starts (the copy of its last visit, which an adopted standby paints at once) starts though
// its page hides it: its course tabs, which say it is there and so get it hidden, come with that pass, as on a page.
test('a quiet standby runs its first pass, the page copies included, though its course tabs get it hidden', async () => {
  const synced = [];
  const p = await boot({ frame: 'gz-ctab:standby', pathname: '/ultra/profile', answer: (m, c) => {
    if (m.files.includes('courses/page/instant.js')) c.GZ_INSTANT = { sync: (on) => synced.push(`instant:${on}`) };
    if (m.files.includes('navigation/page/coursetabs.js')) {
      c.GZ_CTABS_LIB = {};
      c.GZ_CTABS = { sync: (on) => synced.push(`tabs:${on}`), revoked: () => false, held: () => false, showing: () => '', bar: () => null, palette: () => false };
      c.document.documentElement.setAttribute('data-gz-ctab-framed', '');
    }
    return { ok: true };
  } });
  await p.wait(1000);
  assert.ok(synced.includes('instant:true'), JSON.stringify(synced));
  assert.ok(synced.includes('tabs:true'), JSON.stringify(synced));
});

test('a hidden standby starts a retried course-tab load while its language is still arriving', async () => {
  let syncs = 0, finishFrench;
  const p = await boot({ frame: 'gz-ctab:standby', pathname: '/ultra/profile', answer: (m, c) => {
    if (m.files.includes('i18n/fr.js')) return new Promise((resolve) => {
      finishFrench = () => { vm.runInContext(read('i18n/fr.js'), c); resolve({ ok: true }); };
    });
    if (!m.files.includes('navigation/page/coursetabs.js')) return new Promise(() => {});
    if (!m.again) {
      c.document.documentElement.lang = 'fr';
      return { ok: false };
    }
    c.GZ_CTABS_LIB = {};
    c.GZ_CTABS = { sync: (on) => { if (on) syncs++; }, revoked: () => false };
    c.document.documentElement.setAttribute('data-gz-ctab-framed', '');
    return { ok: true };
  } });
  await p.wait(1500);
  assert.ok(p.c.GZ_CTABS && finishFrench, 'the tabs arrived on retry with French still pending');
  finishFrench();
  await p.wait(1000);
  assert.ok(syncs, 'the recovered frame started even though it stayed hidden');
});

test('on Canvas the first features ask as soon as the settings are known, before the body is in, and the page asks nothing again', async () => {
  const p = await boot({ site: 'canvas' });
  await p.wait(100);
  const early = p.loads.filter((l) => !l.body);
  const files = asked(early);
  for (const [feature, group] of Object.entries(CANVAS)) for (const f of group) assert.ok(files.includes(f), `${feature}: ${f} asked before the body (${JSON.stringify(p.loads.map((l) => l.files))})`);
  p.dcl();
  await p.wait(1000);
  const all = asked(p.loads);
  assert.deepEqual(all.filter((f, i) => all.indexOf(f) !== i), [], 'no file asked for while it is on its way');
  assert.deepEqual(p.errors.map(String), []);
});

test('a file on its way in another group is waited for, not asked again, and the group is ready only once both are in', async () => {
  const held = new Map();
  const p = await boot({ answer: (m, c) => new Promise((res) => { held.set(m.files.join(' '), () => { for (const f of m.files) c[`T_${f.replace(/\W/g, '_')}`] = true; res({ ok: true }); }); }) });
  const has = (...fs) => () => fs.every((f) => p.c[`T_${f.replace(/\W/g, '_')}`]);
  const n = p.loads.length;
  let done = false;
  p.c.GZ_CTX.need(['x/lib.js', 'x/a.js'], has('x/lib.js', 'x/a.js'));
  const b = p.c.GZ_CTX.need(['x/lib.js', 'x/b.js'], has('x/lib.js', 'x/b.js')).then(() => { done = true; });
  await settle();
  assert.deepEqual(p.loads.slice(n).map((l) => l.files), [['x/lib.js', 'x/a.js'], ['x/b.js']]);
  held.get('x/b.js')();
  await settle();
  assert.equal(done, false, 'its library is still on its way');
  held.get('x/lib.js x/a.js')();
  await b;
  assert.equal(done, true);
});

test('a shared file refusal reaches every group and keeps its permanent backoff', async () => {
  const p = await boot();
  let release, asked = 0, consumerReady = false;
  p.c.chrome.runtime.sendMessage = (m) => {
    asked++;
    if (m.files.includes('shared.js')) return new Promise((resolve) => { release = resolve; });
    consumerReady = true;
    return Promise.resolve({ ok: true });
  };
  const need = p.c.GZ_CTX.need;
  const owner = assert.rejects(need('shared.js', () => false), /sender/);
  const consumer = assert.rejects(need(['shared.js', 'consumer.js'], () => consumerReady), /sender/);
  await settle();
  release({ ok: false, error: 'sender' });
  await Promise.all([owner, consumer]);
  await p.wait(30000);
  assert.equal(asked, 2);
});

test('overlapping retries share the pending library and mark each retry for the worker', async () => {
  const p = await boot();
  const retries = [];
  let release, ready = false;
  p.c.chrome.runtime.sendMessage = (m) => {
    if (!m.files?.some((f) => ['one.js', 'two.js'].includes(f))) return Promise.resolve({ ok: false, error: 'not loadable' });
    if (!m.again) return Promise.resolve({ ok: false });
    retries.push([...m.files]);
    if (m.files.includes('one.js')) return new Promise((resolve) => { release = resolve; });
    return Promise.resolve({ ok: true });
  };
  const need = p.c.GZ_CTX.need;
  await Promise.all(['one.js', 'two.js'].map((file) =>
    assert.rejects(need(['shared.js', file], () => ready))));
  await p.wait(1000);
  assert.deepEqual(retries, [['shared.js', 'one.js'], ['two.js']]);
  ready = true;
  release({ ok: true });
  await p.wait(5000);
  assert.equal(retries.length, 2);
});

test('a readiness retry carries a dependency that a less strict group counted as loaded', async () => {
  const p = await boot();
  const loads = [];
  let library = false, first = false;
  p.c.chrome.runtime.sendMessage = (m) => {
    if (!m.files?.some((f) => ['one.js', 'two.js'].includes(f))) return Promise.resolve({ ok: false, error: 'not loadable' });
    loads.push([...m.files]);
    if (m.again && m.files.includes('shared.js')) library = true;
    first = true;
    return Promise.resolve({ ok: true });
  };
  const need = p.c.GZ_CTX.need;
  await need(['shared.js', 'one.js'], () => first);
  await assert.rejects(need(['shared.js', 'two.js'], () => library), /not ready/);
  await p.wait(1000);
  assert.deepEqual(loads, [['shared.js', 'one.js'], ['two.js'], ['shared.js', 'two.js']]);
  assert.equal(library, true);
});

test('a Canvas part delivered after settings still starts its first wave before the body', async () => {
  let deliver;
  const p = await boot({ site: 'canvas', missingPart: true, answer: (m, c) => new Promise((resolve) => {
    if (m.files.includes('content/content-canvas.js')) deliver = () => {
      vm.runInContext(read('content/content-canvas.js'), c);
      resolve({ ok: true });
    };
  }) });
  deliver();
  await p.wait(10);
  const early = asked(p.loads.filter((l) => !l.body));
  for (const f of Object.values(CANVAS).flat()) assert.ok(early.includes(f), f);
});

test('a consumer whose UI initialized still recovers its failed shared library', async () => {
  const p = await boot();
  let library = false, ui = false;
  const need = p.c.GZ_CTX.need;
  p.c.chrome.runtime.sendMessage = (m) => {
    if (m.files?.includes('shared.js')) {
      if (!m.again) return Promise.resolve({ ok: false, error: 'not loaded' });
      library = true;
    }
    if (m.files?.includes('consumer.js')) ui = true;
    return Promise.resolve({ ok: true });
  };
  await Promise.all([
    assert.rejects(need('shared.js', () => library, false)),
    assert.rejects(need(['shared.js', 'consumer.js'], () => ui)),
  ]);
  await p.wait(1000);
  assert.ok(ui && library);
});
