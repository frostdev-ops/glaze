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
// listed: how getManifest() names the scripts (Firefox's own form may differ from the manifest's).
const eventPage = ({ base = BASE, lang = 'en-US', gated = E.DEFER_GATED_GROUPS, local = {}, sync = {}, scripts = E.scripts(source, { gated }), files = {}, routes, listed = (f) => f } = {}) => {
  const events = {}, appended = [], ran = [], logged = [];
  let ctx;
  const run = (f) => { ran.push(f); vm.runInContext(Object.hasOwn(files, f) ? files[f] : read(f), ctx, { filename: f }); };
  const head = { append: (el) => {
    const f = el.src.slice(base.length);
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
  const manifest = { ...JSON.parse(read('manifest.json')), background: { scripts: scripts.map(listed), persistent: false } };
  const known = {
    'runtime.getURL': (f = '') => base + String(f).replace(/^\//, ''), 'runtime.getManifest': () => manifest, 'runtime.id': 'glaze',
    'runtime.lastError': undefined, 'i18n.getUILanguage': () => lang, 'i18n.getMessage': () => '',
    'storage.local': areas.local, 'storage.sync': areas.sync, 'storage.session': areas.session,
  };
  // Every other API: an event where it has addListener, else a function answering undefined.
  const made = new Map();
  const api = (p) => made.get(p) || made.set(p, new Proxy(function () {}, {
    get(t, k) {
      if (Object.hasOwn(t, k) && !['name', 'length', 'prototype'].includes(k)) return t[k];
      if (typeof k === 'symbol' || k === 'then') return undefined;
      if (k === 'addListener') return (f) => { (events[p] ||= []).push(f); };
      if (k === 'removeListener') return (f) => { const l = events[p] || [], i = l.indexOf(f); if (i >= 0) l.splice(i, 1); };
      if (k === 'hasListener') return (f) => (events[p] || []).includes(f);
      const q = p ? `${p}.${k}` : k;
      return Object.hasOwn(known, q) ? known[q] : api(q);
    },
    apply: () => Promise.resolve(undefined),
  })).get(p);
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
      let r;
      try { r = f(m, s, respond); } catch (e) { logged.push(['threw', String(e)]); continue; }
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
    const each = (list, ...args) => { for (const f of [...list]) try { f(...args); } catch (e) { logged.push(['threw', String(e)]); } };
    each(events['runtime.onConnect'] || [], port);
    return { port, replies, post: (m) => each(on.message, m, port), disconnect: () => each(on.disconnect, port) };
  };
  // Each listener on its own, as the browser calls them: one that throws doesn't stop the rest.
  const fire = (event, ...args) => { for (const f of events[event] || []) try { f(...args); } catch (e) { logged.push(['threw', String(e)]); } };
  return { ctx, events, appended, ran, logged, areas, win, scripts, send, connect, fire, eval: (code) => vm.runInContext(code, ctx) };
};

// Every route's event, from each kind of page that may send it, through the gate with stages 3–4 left out of the list:
// what was used before it loaded. stripped: the same with no route or hook loading anything, to show the replay reaches
// what the routes load.
const R = require('../../extension/background/lazy-routes.js');
const ORIGIN = 'safari-web-extension://glaze';
const SENDERS = [
  ...['options.html', 'writer.html', 'papers.html', 'documents.html'].map((f, i) => ({ id: 'glaze', url: `${ORIGIN}/${f}`, origin: ORIGIN, frameId: 0, documentId: `d${i}`, tab: { id: 10 + i, url: `${ORIGIN}/${f}` } })),
  { id: 'glaze', url: `${ORIGIN}/papers.html`, origin: ORIGIN, frameId: 3, documentId: 'df', tab: { id: 20, url: 'https://school.instructure.com/courses/1' } },
  { id: 'glaze', url: 'https://school.instructure.com/courses/1', origin: 'https://school.instructure.com', frameId: 0, documentId: 'dc', tab: { id: 30, url: 'https://school.instructure.com/courses/1' } },
  { id: 'glaze', url: 'https://bb.school.edu/ultra/course', origin: 'https://bb.school.edu', frameId: 0, documentId: 'du', tab: { id: 31, url: 'https://bb.school.edu/ultra/course' } },
  { id: 'glaze', url: 'https://frostdev.io/glaze/gallery/', origin: 'https://frostdev.io', frameId: 0, documentId: 'dg', tab: { id: 32, url: 'https://frostdev.io/glaze/gallery/' } },
];
const OPS = [undefined, 'status', 'list', 'get', 'set', 'state', 'peek', 'connect', 'updates', 'read', 'open', 'widget', 'commit', 'apps', 'grant', 'forget', 'sync', 'here', 'save', 'purge', 'remove', 'claim'];
const stored = () => ({
  local: { ai: { on: true, features: { ask: true, writer: true }, wakes: true, memory: true }, mcp: { on: true }, driveSync: { on: true, account: 'a@school.edu' },
    google: { email: 'a@school.edu' }, canvas: ['school.instructure.com'], ultra: ['bb.school.edu'], lookHistory: [], lookFavorites: [] },
  sync: { enabled: true, enhance: {} },
});
const replay = async ({ stripped = false } = {}) => {
  const routes = stripped ? { ...R, messages: Object.fromEntries(Object.keys(R.messages).map((k) => [k, []])), rules: [], ports: Object.fromEntries(Object.keys(R.ports).map((k) => [k, []])),
    alarms: Object.fromEntries(Object.keys(R.alarms).map((k) => [k, []])), storage: [] } : undefined;
  const p = eventPage({ gated: true, ...stored(), ...(routes && { files: { 'background/lazy-routes.js': `var GZ_LAZY_ROUTES = ${JSON.stringify(routes)};` } }) });
  // An unhandled message settles after all preceding gated dispatches. Individual operations may wait on stub I/O.
  const drain = async () => { await p.send({ type: 'fixture:drain' }); await settle(); };
  await settle();
  if (stripped) p.eval('GZ_LAZY.need = async () => {};'); // the hooks load nothing either
  for (const type of [...Object.keys(R.messages), undefined]) for (const s of SENDERS) for (const op of OPS) {
    const m = typeof type === 'string' && !type.startsWith('glaze:') ? type : { type, op, id: 1, on: true, args: [], files: ['mods/page/mods.js'], key: 'k' };
    p.send(m, s).catch(() => {});
  }
  for (const s of SENDERS) {
    p.send({ gallery: { code: 'x' } }, s).catch(() => {});
    p.send({ galleryMod: { id: 'm' } }, s).catch(() => {});
  }
  await drain();
  for (const name of Object.keys(R.ports)) for (const s of SENDERS) { try { const c = p.connect(name, s); for (const op of OPS) c.post({ id: 1, op, ticket: 't' }); } catch { /* logged */ } }
  for (const prefix of Object.keys(R.alarms)) p.fire('alarms.onAlarm', { name: `${prefix}x` });
  for (const r of R.storage) for (const k of r.keys) p.fire('storage.onChanged', { [k]: { newValue: {}, oldValue: null } }, r.area);
  p.fire('storage.onChanged', { google: { newValue: { email: 'b@school.edu' }, oldValue: { email: 'a@school.edu' } }, 'writerPaper:k': { newValue: {} } }, 'local');
  for (const f of p.win.online || []) try { f(); } catch { /* logged */ }
  await drain();
  if (!stripped) { p.fire('runtime.onStartup'); p.fire('runtime.onInstalled', { reason: 'update' }); p.fire('permissions.onAdded', { origins: [] }); await drain(); }
  const errors = new Set();
  for (const [kind, what, detail] of p.logged) {
    if (kind === 'load') errors.add(`${what}: ${detail}`);
    else if (kind === 'error' && what === 'Glaze: used before it loaded:') errors.add(detail);
  }
  return [...errors];
};

module.exports = { eventPage, settle, read, source, replay, ROOT, BASE };
