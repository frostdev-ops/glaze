// Safari's and Firefox's event page loads only what a wake needs (background/event-page.js, background/lazy-routes.js,
// tools/build/event-page.js). Each case runs the generated list in a vm page: the manifest's scripts in order, then whatever
// the shim appends as <script async=false>, one at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const E = require('../../tools/build/event-page.js');

const ROOT = path.join(__dirname, '../../extension');
const BASE = 'safari-web-extension://glaze/';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const source = read('background/background.js');
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

// A background page under a stub browser. events: what the browser holds per event (the real listeners).
const eventPage = ({ lang = 'en-US', gated = false, local = {}, sync = {}, scripts = E.scripts(source, { gated }) } = {}) => {
  const events = {}, appended = [], ran = [], logged = [];
  let ctx;
  const run = (f) => { ran.push(f); vm.runInContext(read(f), ctx, { filename: f }); };
  const head = { append: (el) => {
    const f = el.src.slice(BASE.length);
    appended.push(f);
    setImmediate(() => { try { run(f); } catch (e) { logged.push(['load', f, String(e)]); el.onerror?.(e); return; } el.onload?.(); });
  } };
  const docListeners = {};
  const document = { readyState: 'loading', head, documentElement: { style: {}, append: head.append }, createElement: (tag) => ({ tag }),
    addEventListener: (t, f) => { (docListeners[t] ||= []).push(f); }, removeEventListener() {} };
  const pick = (data, k) => (k == null ? { ...data } : Object.fromEntries((Array.isArray(k) ? k : typeof k === 'string' ? [k] : Object.keys(k)).filter((x) => x in data).map((x) => [x, structuredClone(data[x])])));
  const area = (data) => ({ get: async (k) => pick(data, k), set: async (o) => { Object.assign(data, structuredClone(o)); }, remove: async (k) => { for (const x of [k].flat()) delete data[x]; },
    clear: async () => { for (const x of Object.keys(data)) delete data[x]; }, getKeys: async () => Object.keys(data), getBytesInUse: async () => 0, setAccessLevel: async () => {} });
  const areas = { local: area(local), sync: area(sync), session: area({}) };
  const manifest = { ...JSON.parse(read('manifest.json')), background: { scripts, persistent: false } };
  const known = {
    'runtime.getURL': (f = '') => BASE + String(f).replace(/^\//, ''), 'runtime.getManifest': () => manifest, 'runtime.id': 'glaze',
    'runtime.lastError': undefined, 'i18n.getUILanguage': () => lang, 'i18n.getMessage': () => '',
    'storage.local': areas.local, 'storage.sync': areas.sync, 'storage.session': areas.session,
  };
  // Every other API: an event where it has addListener, else a function answering undefined.
  const api = (p) => new Proxy(function () {}, {
    get(t, k) {
      if (typeof k === 'symbol' || k === 'then') return undefined;
      if (k === 'addListener') return (f) => { (events[p] ||= []).push(f); };
      if (k === 'removeListener') return (f) => { const l = events[p] || [], i = l.indexOf(f); if (i >= 0) l.splice(i, 1); };
      if (k === 'hasListener') return (f) => (events[p] || []).includes(f);
      const q = p ? `${p}.${k}` : k;
      return Object.hasOwn(known, q) ? known[q] : api(q);
    },
    apply: () => Promise.resolve(undefined),
  });
  const quiet = { ...console, log() {}, info() {}, debug() {}, warn: (...a) => logged.push(['warn', ...a.map(String)]), error: (...a) => logged.push(['error', ...a.map(String)]) };
  const win = {};
  ctx = vm.createContext({ console: quiet, URL, URLSearchParams, TextEncoder, TextDecoder, structuredClone, crypto, atob, btoa, setTimeout, clearTimeout, setInterval, clearInterval,
    queueMicrotask, Blob, AbortController, Intl, performance, fetch: () => new Promise(() => {}), navigator: { language: lang, languages: [lang], onLine: true, userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.0 Safari/605.1.15', vendor: 'Apple Computer, Inc.', platform: 'MacIntel', maxTouchPoints: 0 }, document, chrome: api(''),
    addEventListener: (t, f) => { (win[t] ||= []).push(f); }, removeEventListener() {} });
  vm.runInContext('globalThis.self = globalThis; globalThis.window = globalThis;', ctx);
  for (const f of scripts) run(f);
  document.readyState = 'interactive';
  for (const f of docListeners.DOMContentLoaded || []) f();
  document.readyState = 'complete';
  return { ctx, events, appended, ran, logged, areas, win, scripts, eval: (code) => vm.runInContext(code, ctx) };
};

// ---- stage 1: the catalogues ----------------------------------------------------------------------------------------

test('the event page lists no catalogue; core/i18n.js and the routes come before the shim', () => {
  const list = E.scripts(source);
  assert.deepEqual(list.filter((f) => f.startsWith('i18n/')), []);
  assert.deepEqual(list.slice(0, 3), ['background/lazy-routes.js', 'core/i18n.js', 'background/event-page.js']);
  assert.equal(list.at(-1), 'background/background.js');
  assert.equal(new Set(list).size, list.length, 'each script once');
});

test('the shim loads only the UI language\'s catalogue, and none in English', async () => {
  for (const [lang, want] of [['en-US', []], ['de-DE', ['i18n/de.js']], ['pt-PT', ['i18n/pt-BR.js']], ['es-MX', ['i18n/es.js']], ['ja', []]]) {
    const p = eventPage({ lang });
    await settle();
    assert.deepEqual(p.appended, want, lang);
    assert.deepEqual(Object.keys(p.eval('globalThis.GZ_LANGS || {}')), want.map((f) => f.slice(5, -3)), lang);
    assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), [], lang);
  }
});

test('a German conflict copy is titled in German', async () => {
  const p = eventPage({ lang: 'de-DE' });
  await settle();
  assert.equal(p.eval("conflictTitle('Essay')"), 'Essay (Konfliktkopie)');
});

test('a Rime wake in the page\'s language is worded in it, its catalogue loaded first', async () => {
  const p = eventPage({ lang: 'en-US' });
  await settle();
  const env = { on: async () => true, now: () => Date.UTC(2026, 10, 1), local: p.areas.local, alarms: { create() {}, clear() {} } };
  p.ctx.env = env;
  const said = await p.eval("GZ_AI_RIME_WAKES.tools(env).find((t) => t.name === 'wake_create')").summarize({ at: '2026-11-02 21:00', say: 'Lab' }, { locale: 'de', zone: 'UTC' });
  assert.ok(p.appended.includes('i18n/de.js'), 'the wake asked for German');
  assert.match(said, /^Zurückkommen am .*„Lab“$/);
});

test('Writer\'s feedback loads its paper\'s language before wording comments', () => {
  const src = read('ai/tasks/writer-feedback.js');
  const orchestrate = src.slice(src.indexOf('const orchestrate = async (inp'), src.indexOf('const orchestrate = async (inp') + 400);
  assert.match(orchestrate, /if \(globalThis\.GZ_LAZY\) await GZ_LAZY\.need\(`i18n:\$\{inp\.lang\}`\);/);
});
