// Safari and Firefox run the background as an event page (tools/build/event-page.js): the manifest loads what every wake
// needs, in order, before background/background.js, and the rest (background/lazy-routes.js) loads when a wake asks for it.
// GZ_LAZY.need(...names) → a promise once each group, bundle ('@…') or 'i18n:<tag>' catalogue has run: each file once, in
// order, as <script async=false>. importScripts runs nothing: a file the page holds is a no-op, any other starts loading and
// throws. The gate, once a routed group is left out of the list: the page holds one listener per event, and an event whose
// route names a group not yet in waits for it, then reaches the worker's listeners in order, as the browser would have.
(() => {
  if (typeof globalThis.importScripts === 'function') return; // a worker has its own
  const R = { groups: {}, nested: {}, bundles: {}, messages: {}, rules: [], ports: {}, alarms: {}, storage: [], ...globalThis.GZ_LAZY_ROUTES };
  const root = new URL(chrome.runtime.getURL('')), worker = chrome.runtime.getURL('background/background.js');
  // A path from the package root, from one relative to `base` (importScripts': the worker's), rooted, or a whole URL.
  const pathOf = (u, base = worker) => {
    try {
      const url = new URL(u, base);
      // Custom schemes can preserve the UUID's case. Only the host is case-insensitive.
      return url.protocol === root.protocol && url.host.toLowerCase() === root.host.toLowerCase() && !url.username && !url.password
        ? url.pathname.slice(1) : null;
    } catch { return null; }
  };
  // As the manifest names them or not: Firefox 161's getManifest() matched none of them as written.
  const held = new Set((chrome.runtime.getManifest().background?.scripts || []).map((f) => pathOf(f, root)).filter(Boolean));
  const loading = new Map();
  const allowed = new Set([...Object.values(R.groups).flatMap((g) => g.files), ...Object.values(R.nested).flat()]);
  const load = (f) => {
    if (!loading.has(f)) {
      loading.set(f, new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = chrome.runtime.getURL(f);
        s.async = false;
        s.onload = () => { held.add(f); ok(); };
        s.onerror = () => no(new Error(`${f} did not load`));
        (document.head || document.documentElement).append(s);
      }).finally(() => loading.delete(f)));
    }
    return loading.get(f);
  };
  // A group's files, then what they import in turn.
  const filesOf = (name) => {
    if (name.startsWith('i18n:')) { const f = typeof GZ_I18N === 'undefined' ? null : GZ_I18N.file(name.slice(5)); return f ? [f] : []; }
    if (Object.hasOwn(R.bundles, name)) return R.bundles[name].flatMap(filesOf);
    if (!Object.hasOwn(R.groups, name)) throw new TypeError(`GZ_LAZY: no group ${name}`);
    const out = [];
    const add = (f) => { if (out.includes(f)) return; out.push(f); for (const n of R.nested[f] || []) add(n); };
    for (const f of R.groups[name].files) add(f);
    return out;
  };
  // A failed prerequisite must stop evaluation of the scripts that use it, including on a later retry.
  const loadFiles = async (files) => {
    for (const f of files) if (!held.has(f)) await load(f);
  };
  const need = async (...names) => loadFiles(names.flatMap(filesOf));
  globalThis.importScripts = (...urls) => {
    const missing = urls.map((u) => pathOf(u) ?? String(u)).filter((f) => !held.has(f));
    if (!missing.length) return;
    loadFiles(missing.filter((f) => allowed.has(f))).catch(() => {});
    console.error('Glaze: used before it loaded:', missing.join(', '));
    throw new Error(`importScripts: ${missing.join(', ')} not loaded yet`);
  };
  const heldAll = (names) => names.flatMap(filesOf).every((f) => held.has(f));
  const own = (o, k) => (typeof k === 'string' && Object.hasOwn(o, k) ? o[k] : []);
  const routed = [...new Set([...Object.values(R.messages), ...R.rules.map((r) => r.groups), ...Object.values(R.ports), ...Object.values(R.alarms), ...R.storage.map((r) => r.groups)].flat())];
  const gated = !heldAll(routed);
  globalThis.GZ_LAZY = { need, gated };
  // The UI language's catalogue, for what the worker titles itself (a conflict copy, a Drive copy).
  try { need(`i18n:${chrome.i18n.getUILanguage()}`).catch(() => {}); } catch { /* English */ }
  if (!gated) return;

  const gatedGroups = Object.keys(R.groups).filter((name) => R.groups[name].stage > 2);
  const report = (e) => { console.error(e); };
  // One turn at a time once any event has had to wait, from the page's DOMContentLoaded (every listed script has run).
  let ready = document.readyState !== 'loading', waiting = 0;
  let turn = ready ? Promise.resolve() : new Promise((ok) => document.addEventListener('DOMContentLoaded', () => { ready = true; ok(); }, { once: true }));
  const now = (groups) => !waiting && ready && heldAll(groups);
  const later = (groups, go, unavailable) => {
    waiting++;
    turn = turn.then(() => need(...groups)).then(go, (error) => {
      report(error);
      unavailable?.();
    }).catch(report).finally(() => { waiting--; });
  };
  const call = (list, args) => list.slice().map((f) => { try { return f(...args); } catch (e) { report(e); return undefined; } });
  const hub = () => {
    const list = [];
    return { list, api: { addListener: (f) => { if (typeof f === 'function' && !list.includes(f)) list.push(f); },
      removeListener: (f) => { const i = list.indexOf(f); if (i >= 0) list.splice(i, 1); }, hasListener: (f) => list.includes(f), hasListeners: () => list.length > 0 } };
  };
  // The page's one listener for chrome.<area>.<event>, given the worker's listeners and the event's arguments.
  const wrap = (area, event, real) => {
    const ev = chrome[area]?.[event];
    if (!ev?.addListener) return;
    const h = hub(), add = ev.addListener;
    try { Object.assign(ev, h.api); } catch { /* checked below */ }
    if (chrome[area][event].addListener !== h.api.addListener) { console.error(`Glaze: chrome.${area}.${event} can't be held; loading routed groups`); need(...gatedGroups).catch(report); return; }
    // WebKit caches this wrapper weakly. Keep the patched object alive with its native listener.
    add.call(ev, real.bind(ev, h.list));
  };
  // A revocation must reach work already running while an earlier event loads. Apply it again in order
  // to cover work started by earlier queued events. Ordinary listeners still run exactly once.
  const fences = new WeakSet();
  const fenceEvent = (event) => event && ({ addListener(f) { fences.add(f); event.addListener(f); } });
  const plain = (groups) => (list, ...args) => {
    if (now(groups)) { call(list, args); return; }
    call(list.filter((f) => fences.has(f)), args);
    later(groups, () => call(list, args));
  };
  const keyOf = (m) => (typeof m === 'string' ? m : typeof m?.type === 'string' ? m.type : null);
  const matches = (r, m) => (r.type === undefined || keyOf(m) === r.type) && (r.has === undefined || (m !== null && typeof m === 'object' && m[r.has] != null))
    && (r.includes === undefined || Object.entries(r.includes).every(([k, v]) => Array.isArray(m?.[k]) && m[k].includes(v)));
  // A message: at once with the browser's own sendResponse; or later, answered once (undefined if nobody does), true now.
  wrap('runtime', 'onMessage', (list, m, s, respond) => {
    const groups = [...own(R.messages, keyOf(m)), ...R.rules.filter((r) => matches(r, m)).flatMap((r) => r.groups)];
    const deliver = (at, reply) => {
      const out = call(list, [m, s, reply]), open = out.includes(true), thens = out.filter((x) => x && typeof x.then === 'function');
      if (at && !thens.length) return open || undefined;
      if (at && !open && thens.length === 1) return thens[0];
      for (const t of thens) t.then(reply, () => reply());
      if (!at && !open && !thens.length) reply();
      return true;
    };
    if (now(groups)) return deliver(true, respond);
    let answered = false;
    later(groups, () => deliver(false, (v) => { if (!answered) { answered = true; respond(v); } }), () => respond());
    return true;
  });
  // A port's messages and disconnect share the event queue, even when the connect itself can run immediately.
  wrap('runtime', 'onConnect', (list, port) => {
    const groups = own(R.ports, port?.name);
    const message = hub(), gone = hub();
    let disconnected = false;
    const disconnect = () => { disconnected = true; port.disconnect(); };
    const stand = { get name() { return port.name; }, get sender() { return port.sender; }, get error() { return port.error; },
      postMessage: (m) => port.postMessage(m), disconnect, onMessage: message.api, onDisconnect: gone.api };
    // Put each notification in the same queue as the connect and other wakes, at its actual arrival time.
    const notify = (listeners, args) => {
      const go = () => { if (!disconnected) call(listeners, args); };
      if (now([])) go(); else later([], go);
    };
    port.onMessage.addListener((m) => notify(message.list, [m, stand]));
    port.onDisconnect.addListener(() => notify(gone.list, [stand]));
    if (now(groups)) call(list, [stand]);
    else later(groups, () => { call(list, [stand]); }, disconnect);
  });
  wrap('alarms', 'onAlarm', (list, a) => plain(Object.entries(R.alarms).filter(([p]) => String(a?.name).startsWith(p)).flatMap(([, g]) => g))(list, a));
  wrap('storage', 'onChanged', (list, c, area) => plain(R.storage.filter((r) => r.area === area && r.keys.some((k) => Object.hasOwn(c || {}, k))).flatMap((r) => r.groups))(list, c, area));
  for (const event of ['onStartup', 'onInstalled']) wrap('runtime', event, plain(gatedGroups));
  for (const event of ['onAdded', 'onRemoved']) wrap('permissions', event, plain([]));
  globalThis.GZ_LAZY.storageFence = fenceEvent(chrome.storage?.onChanged);
  globalThis.GZ_LAZY.permissionFence = fenceEvent(chrome.permissions?.onRemoved);
  // The window's 'online', in turn with the rest.
  const online = hub(), add = globalThis.addEventListener, remove = globalThis.removeEventListener;
  if (typeof add !== 'function' || typeof remove !== 'function') return;
  globalThis.addEventListener = function (type, f, o) { return type === 'online' ? online.api.addListener(f) : add.call(this, type, f, o); };
  globalThis.removeEventListener = function (type, f, o) { return type === 'online' ? online.api.removeListener(f) : remove.call(this, type, f, o); };
  add.call(globalThis, 'online', (e) => plain([])(online.list, e));
})();
