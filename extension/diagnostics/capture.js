// Glaze's own errors and warnings in this context, kept for a diagnostic report: a page's diag:p:<id>, the background's diag:bg
// (diagnostics/store.js). On a school page, only what Glaze's own files throw. Nothing is written until there is something to keep.
var GZ_DIAG = globalThis.GZ_DIAG || (() => {
  const C = globalThis.chrome, loc = globalThis.location, con = globalThis.console;
  let own;
  try { own = C.runtime.getURL('').toLowerCase(); } catch { return undefined; }
  const ext = !!loc && loc.href.toLowerCase().startsWith(own);
  const file = loc?.pathname.replace(/^.*\//, '').slice(0, -5);
  const page = ext && /^\/(?:options|popup|settings\/welcome|writer|papers|reader|sharing\/quick|ai\/local\/host|preview)\.html$/.test(loc.pathname)
    && ({ options: 'settings', host: 'offscreen' }[file] || file);
  const bg = !loc || (ext && !page);
  const ctx = () => (bg ? 'background' : page || `page:${globalThis.GZ_SITE_ULTRA || /^\/ultra(\/|$)/.test(loc.pathname) ? 'ultra'
    : document.querySelector('meta[name="keywords"][content^="moodle,"]') ? 'moodle' : globalThis.GZ_SITE_CANVAS ? 'canvas' : 'other'}`);
  const clip = (x, n) => {
    let s = String(x);
    if (s.length > n * 4) s = s.slice(0, n * 4).replace(/[\w.+@-]+$/, '');
    return s.replace(/(\/\/)[^/\s?#"<>]*@/g, '$1').replace(/[^\s"<>]+/g, (word) => {
      const cut = word.search(/[?#]/);
      return cut > 0 || word.startsWith('?') ? word.slice(0, cut) : word;
    })
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
      .replace(/[\w-]{24,}/g, '[token]').slice(0, n);
  };
  const list = [], q = [];
  const put = (a, e) => {
    const p = a[a.length - 1];
    if (p?.l === e.l && p.c === e.c && p.m === e.m) { p.n = (p.n || 1) + 1; p.t = e.t; } else if (a.push({ ...e }) > (bg ? 200 : 100)) a.shift();
  };
  let busy, dirty, timer = 0, last = 0, writes = 0;
  const started = Date.now();
  let key, pending;
  const save = async () => {
    dirty = false; last = Date.now();
    try {
      if (!bg) {
        key ||= `diag:p:${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')}`;
        if (page === 'offscreen') {
          if (!(await C.runtime.sendMessage({ type: 'glaze:diag-page', key, started, entries: list }))?.ok) throw Error();
        } else await C.storage.local.set({ [key]: { v: 1, ctx: ctx(), ...(!ext && { origin: loc.origin,
          route: clip(loc.pathname.replace(/\/(?:_?\d+(?:_\d+)*|[\w-]{20,}|[^/]*\d[^/]*\d[^/]*\d[^/]*)(?=\/|$)/g, '/:id'), 300) }), started, entries: list } });
      } else if (globalThis.GZ_DIAG_STORE) {
        const add = q.splice(0);
        await GZ_DIAG_STORE.commit(C.storage.local, add).catch((e) => { q.unshift(...add); q.splice(0, q.length - 200); throw e; });
      } else throw 0;
      writes++;
      return true;
    } catch { dirty = true; return false; }
  };
  const write = () => {
    clearTimeout(timer);
    timer = 0;
    if (pending) return dirty ? pending.then(write) : pending;
    if (!dirty || (!bg && writes >= 20)) return Promise.resolve(!dirty);
    pending = save().finally(() => { pending = null; });
    return pending;
  };
  const log = (l, m, s, args) => {
    if (busy || !['error', 'warn', 'info'].includes(l)) return;
    busy = true;
    try {
      if (args) {
        m = args.map(text).join(' ');
        s = args.find((x) => typeof x?.stack === 'string')?.stack;
      }
      const e = { t: Date.now(), l, c: ctx(), m: clip(m, 2000) };
      if (s) e.s = clip(s, 4000);
      put(list, e);
      if (bg) put(q, e);
      dirty = true;
      if (!timer && (bg || writes < 20)) { timer = setTimeout(write, Math.max(1000, last + 30000 - Date.now())); timer.unref?.(); }
    } catch { /* never in the way */ } finally { busy = false; }
  };
  const text = (x) => {
    if (typeof x === 'string') return x;
    if (typeof x?.message === 'string') return `${x.name || 'Error'}: ${x.message}`;
    try { return JSON.stringify(x) ?? String(x); } catch { return String(x); }
  };
  for (const l of ['error', 'warn']) {
    const f = con?.[l];
    if (f) con[l] = function (...a) { log(l, null, null, a); return f.apply(this, a); };
  }
  const mine = (file, stack) => {
    const source = file || (typeof stack === 'string' && stack.match(/^(?:\s*at (?:[^\n]*? \()?|[^\s@]*@)([\w+.-]+:[^\s()]+):\d+\)?$/m)?.[1]);
    return ext || (typeof source === 'string' && source.toLowerCase().startsWith(own));
  };
  const on = (t, f) => globalThis.addEventListener?.(t, f);
  on('error', (e) => { if (e.isTrusted === false) return; const s = e.error?.stack; if (mine(e.filename, s)) log('error', e.message || text(e.error), s); });
  on('unhandledrejection', (e) => { if (e.isTrusted === false) return; const r = e.reason, s = r?.stack; if (mine(null, s)) log('error', `Unhandled rejection: ${typeof r?.message === 'string' ? r.message : text(r)}`, s); });
  if (!bg) {
    on('pagehide', write);
    globalThis.document?.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') write(); });
    try { C.runtime.onMessage.addListener((m, _, reply) => { if (m?.type !== 'glaze:diag-flush') return undefined; write().then((ok) => reply({ ok })); return true; }); } catch { /* none here */ }
  }
  return { log: (l, m) => log(l, m), entries: () => list.map((e) => ({ ...e })), flush: write };
})();
