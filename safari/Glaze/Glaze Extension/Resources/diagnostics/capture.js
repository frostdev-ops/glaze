// Glaze's own errors and warnings in this context, for a diagnostic report; the worker stores them (diagnostics/store.js).
var GZ_DIAG = globalThis.GZ_DIAG || (() => {
  const root = globalThis, C = root.chrome, loc = root.location;
  let own;
  try { own = C.runtime.getURL('').toLowerCase(); } catch { return undefined; }
  const ext = !!loc && loc.href.toLowerCase().startsWith(own);
  const page = ext && /\/(options|popup|welcome|writer|papers|reader|quick|host|preview)\.html$/.exec(loc.pathname)?.[1];
  const bg = !loc || (ext && !page);
  const ctx = () => bg ? 'background' : ({ options: 'settings', host: 'offscreen' })[page] || page || `page:${root.GZ_SITE_ULTRA || /^\/ultra(\/|$)/.test(loc.pathname) ? 'ultra'
    : /(^|\.)moodlecloud\.com$/.test(loc.hostname) || document.querySelector('meta[name="keywords"][content^="moodle,"]') ? 'moodle'
    : root.GZ_SITE_CANVAS || /(^|\.)instructure\.com$/.test(loc.hostname) ? 'canvas' : 'other'}`;
  const clip = (x, n) => {
    let s = String(x);
    if (s.length > n * 4) s = s.slice(0, n * 4).replace(/\S+$/, '[token]');
    return s.replace(/(\/\/)[^/\s?#"<>]*@/g, '$1')
      .replace(/(?<![\w.%+'-])[\w.%+'-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
      .replace(/[^\s"<>]+/g, word => word.split(/[?#]/, 1)[0])
      .replace(/[\w-]{24,}/g, '[token]').slice(0, n);
  };
  const list = [], q = [];
  const put = (a, e) => {
    const p = a[a.length - 1];
    if (p?.l === e.l && p.c === e.c && p.m === e.m) { p.n = (p.n || 1) + 1; p.t = e.t; } else if (a.push({ ...e }) > (bg ? 200 : 100)) a.shift();
  };
  // held: info entries not written yet; they go with the next write, never on their own (contract §4).
  let busy, dirty, held, timer = 0, last = 0, writes = 0;
  const started = Date.now();
  let key, pending;
  const save = async () => {
    dirty = held = false; last = Date.now();
    try {
      if (!bg) {
        key ||= `diag:p:${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')}`;
        if (!(await C.runtime.sendMessage({ type: 'glaze:diag-page', key, started, ctx: ctx(), entries: list }))?.ok) throw Error();
      } else await GZ_DIAG_STORE.saveBackground(C.storage.local, q);
      writes++;
      return true;
    } catch { dirty = true; return false; }
  };
  const write = async () => {
    clearTimeout(timer);
    timer = 0;
    if (pending) return dirty ? pending.then(write) : pending;
    if (!dirty || (!bg && writes >= 20)) return !dirty;
    return pending = save().finally(() => { pending = null; });
  };
  const flush = () => { if (held) dirty = true; return write(); };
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
      if (l === 'info') { held = true; return; }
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
    const f = console[l];
    if (f) console[l] = function (...a) { log(l, null, null, a); return f.apply(this, a); };
  }
  const mine = (file, stack) => {
    const source = file || (typeof stack === 'string' && stack.match(/^(?:\s*at (?:[^\n]*? \()?|[^\s@]*@)([\w+.-]+:[^\s()]+):\d+\)?$/m)?.[1]);
    return ext || (typeof source === 'string' && source.toLowerCase().startsWith(own));
  };
  const on = (t, f) => root.addEventListener?.(t, e => { try { if (e.isTrusted !== false) f(e); } catch { /* inaccessible error */ } });
  on('error', (e) => { const s = e.error?.stack; if (mine(e.filename, s)) log('error', e.message || text(e.error), s); });
  on('unhandledrejection', (e) => { const r = e.reason, s = r?.stack; if (mine(null, s)) log('error', `Unhandled rejection: ${typeof r?.message === 'string' ? r.message : text(r)}`, s); });
  if (!bg) {
    on('pagehide', write);
    root.document?.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') write(); });
    C.runtime.onMessage?.addListener((m, _, reply) => {
      if (m?.type !== 'glaze:diag-flush') return;
      flush().then(ok => reply({ ok }));
      return true;
    });
  }
  // A feature's state, read only when a report is built: name → fn, each answer JSON, at most 32 KB.
  const states = new Map();
  const read = () => {
    const out = {};
    for (const [k, f] of states) {
      try {
        const j = JSON.stringify(f()), b = j ? new TextEncoder().encode(j).length : 0;
        out[k] = b > 32768 ? { error: 'too large', bytes: b } : j ? JSON.parse(j) : null;
      } catch (e) { out[k] = { error: clip(text(e), 500) }; }
    }
    return out;
  };
  return { log: (l, m) => log(l, m), entries: () => list.map((e) => ({ ...e })), flush,
    state: (k, f) => { if (k && typeof k === 'string' && typeof f === 'function') states.set(k, f); }, states: read };
})();
