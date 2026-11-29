// Safari and Firefox run the background as an event page (tools/build/event-page.js): the manifest loads what every wake
// needs, in order, before background/background.js, and the rest (background/lazy-routes.js) loads when a wake asks for it.
// GZ_LAZY.need(name) → a promise once the group, or the 'i18n:<tag>' catalogue, has run: each file once, in order, as
// <script async=false>. importScripts runs nothing: a file the page holds is a no-op, any other starts loading and throws.
(() => {
  if (typeof globalThis.importScripts === 'function') return; // a worker has its own
  const R = globalThis.GZ_LAZY_ROUTES || { groups: {}, nested: {} };
  const root = chrome.runtime.getURL(''), worker = chrome.runtime.getURL('background/background.js');
  const held = new Set(chrome.runtime.getManifest().background?.scripts || []);
  const loading = new Map();
  const allowed = new Set([...Object.values(R.groups).flatMap((g) => g.files), ...Object.values(R.nested).flat()]);
  const pathOf = (u) => { try { const h = new URL(u, worker).href; return h.startsWith(root) ? h.slice(root.length).split(/[?#]/)[0] : null; } catch { return null; } };
  const load = (f) => {
    if (held.has(f)) return Promise.resolve();
    if (!loading.has(f)) {
      loading.set(f, new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = chrome.runtime.getURL(f);
        s.async = false;
        s.onload = () => { held.add(f); ok(); };
        s.onerror = () => { loading.delete(f); no(new Error(`${f} did not load`)); };
        (document.head || document.documentElement).append(s);
      }));
    }
    return loading.get(f);
  };
  // A group's files, then what they import in turn.
  const filesOf = (name) => {
    if (name.startsWith('i18n:')) { const f = typeof GZ_I18N === 'undefined' ? null : GZ_I18N.file(name.slice(5)); return f ? [f] : []; }
    if (!Object.hasOwn(R.groups, name)) throw new TypeError(`GZ_LAZY: no group ${name}`);
    const out = [];
    const add = (f) => { if (out.includes(f)) return; out.push(f); for (const n of R.nested[f] || []) add(n); };
    for (const f of R.groups[name].files) add(f);
    return out;
  };
  const need = async (...names) => { await Promise.all(names.flatMap(filesOf).map(load)); };
  globalThis.importScripts = (...urls) => {
    const missing = urls.map((u) => pathOf(u) ?? String(u)).filter((f) => !held.has(f));
    if (!missing.length) return;
    for (const f of missing) if (allowed.has(f)) load(f).catch(() => {});
    console.error('Glaze: used before it loaded:', missing.join(', '));
    throw new Error(`importScripts: ${missing.join(', ')} not loaded yet`);
  };
  globalThis.GZ_LAZY = { need, held: (f) => held.has(f) };
  // The UI language's catalogue, for what the worker titles itself (a conflict copy, a Drive copy).
  try { need(`i18n:${chrome.i18n.getUILanguage()}`).catch(() => {}); } catch { /* English */ }
})();
