// A background page under a stub browser, for test/platform/event-page-gate.test.js: the event page's list in order in one vm
// context, then whatever its shim appends as <script async=false>, one at a time.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const E = require('../../tools/build/event-page.js');

const ROOT = path.join(__dirname, '../../extension');
const BASE = 'safari-web-extension://glaze/';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const source = read('background/background.js');
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

// A background page under a stub browser. events: what the browser holds per event (the real listeners).
// files: sources standing in for (or added to) the extension's; routes: GZ_LAZY_ROUTES before any script runs.
const eventPage = ({ lang = 'en-US', gated = false, local = {}, sync = {}, scripts = E.scripts(source, { gated }), files = {}, routes } = {}) => {
  const events = {}, appended = [], ran = [], logged = [];
  let ctx;
  const run = (f) => { ran.push(f); vm.runInContext(Object.hasOwn(files, f) ? files[f] : read(f), ctx, { filename: f }); };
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
    queueMicrotask, Blob, AbortController, Intl, performance, CompressionStream, DecompressionStream, Response, ReadableStream, WritableStream, TransformStream, fetch: () => new Promise(() => {}), navigator: { language: lang, languages: [lang], onLine: true, userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.0 Safari/605.1.15', vendor: 'Apple Computer, Inc.', platform: 'MacIntel', maxTouchPoints: 0 }, document, chrome: api(''),
    addEventListener: (t, f) => { (win[t] ||= []).push(f); }, removeEventListener() {} });
  vm.runInContext('globalThis.self = globalThis; globalThis.window = globalThis;', ctx);
  if (routes) ctx.GZ_LAZY_ROUTES = routes;
  for (const f of scripts) run(f);
  document.readyState = 'interactive';
  for (const f of docListeners.DOMContentLoaded || []) f();
  document.readyState = 'complete';
  // The browser's side. send: runtime.sendMessage's answer, as a browser settles it from the listeners it holds.
  const send = (m, s = { id: 'glaze' }) => new Promise((resolve) => {
    let done = false, open = false;
    const respond = (v) => { if (!done) { done = true; resolve(v); } };
    for (const f of events['runtime.onMessage'] || []) {
      const r = f(m, s, respond);
      if (r === true) open = true;
      else if (r && typeof r.then === 'function') { open = true; r.then(respond, () => respond(undefined)); }
    }
    if (!open) respond(undefined);
  });
  // connect: a port from a page; post and disconnect act on the page's end, replies are what the background posted.
  const connect = (name, sender = { id: 'glaze' }) => {
    const on = { message: [], disconnect: [] }, replies = [];
    const port = { name, sender, onMessage: { addListener: (f) => on.message.push(f), removeListener() {} }, onDisconnect: { addListener: (f) => on.disconnect.push(f), removeListener() {} },
      postMessage: (m) => replies.push(m), disconnect: () => { port.closed = true; } };
    for (const f of events['runtime.onConnect'] || []) f(port);
    return { port, replies, post: (m) => { for (const f of [...on.message]) f(m, port); }, disconnect: () => { for (const f of [...on.disconnect]) f(port); } };
  };
  const fire = (event, ...args) => { for (const f of events[event] || []) f(...args); };
  return { ctx, events, appended, ran, logged, areas, win, scripts, send, connect, fire, eval: (code) => vm.runInContext(code, ctx) };
};

module.exports = { eventPage, settle, read, source, ROOT, BASE };
