// A diagnostic report's look at a school page (diagnostics/report.js page): the worker runs this file in the page's frames
// (scripting.executeScript, the isolated world), then GZ_DIAG_PAGE.read(outline) in each. Never any text: the viewport, the
// color scheme, which of Glaze's parts are on the page (its data-gz-* marks, its gz- ids and classes, its own frames), its
// speed (perf; sample() first starts a second of animation frames), and, only when the student ticks it, the page's
// structure as nested [tag, id, classes, role, children].
var GZ_DIAG_PAGE = (() => {
  const MAX_NODES = 6000, MAX_DEPTH = 40, MAX_CLASSES = 8;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BR', 'WBR']);
  // Attribute names, custom element names, IDs and class names can all contain a student's text.
  const words = (s) => new Set(s.split(' '));
  const TAGS = words('a abbr address area article aside audio b blockquote body button canvas caption code col colgroup dd details dialog div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input label legend li main math nav ol option p picture pre progress section select small source span strong sub summary sup svg table tbody td textarea tfoot th thead time tr u ul video');
  const ROLES = words('alert application article banner button cell checkbox columnheader combobox complementary contentinfo dialog document feed form grid gridcell group heading img link list listbox listitem log main menu menubar menuitem navigation note option presentation progressbar radio radiogroup region row rowgroup rowheader search separator status switch tab table tablist tabpanel textbox toolbar tooltip tree treeitem');
  const PARTS = words('gz-root gz-w gz-navbar gz-writer gz-wr gz-sidebar gz-tabs gz-card gz-modal gz-panel gz-nav gz-rail gz-dash gz-settings gz-pv gz-rime');
  // An id or class that reads as code passes, its digits as # (ids of courses, users and items are numbers).
  const code = (s) => (/^[A-Za-z][\w-]{0,47}$/.test(s) ? s.replace(/\d+/g, '#') : '');
  const MARKS = words('data-gz-dark data-gz-navbar data-gz-writer data-gz-theme data-gz-look data-gz-ready data-gz-page data-gz-sidebar data-gz-tabs data-glaze');
  const FRAMES = words('writer.html options.html papers.html popup.html reader.html quick.html');
  const part = (s) => {
    if (typeof s !== 'string' || !s.startsWith('gz-')) return '';
    const prefix = s.split('-', 2).join('-');
    return PARTS.has(prefix) ? prefix : '';
  };
  // Glaze's marks on the page, by name: how many elements carry each.
  const glaze = (doc) => {
    const marks = {}, parts = {}, frames = {};
    const count = (o, k) => { if (k) o[k] = (o[k] || 0) + 1; };
    for (const el of doc.querySelectorAll('*')) {
      for (const a of el.getAttributeNames()) if (MARKS.has(a)) count(marks, a);
      count(parts, part(el.id));
      for (const c of el.classList || []) count(parts, part(c));
      if (el.tagName === 'IFRAME') {
        try {
          const u = new URL(el.src, location.href);
          const file = u.pathname.slice(1);
          if (FRAMES.has(file) && u.href.split(/[?#]/)[0] === chrome.runtime.getURL(file)) count(frames, file);
        } catch { /* no address */ }
      }
    }
    return { marks, parts, frames, root: doc.documentElement.getAttributeNames().filter((a) => MARKS.has(a)) };
  };
  // The structure, no text: [tag, id, classes, role, children].
  const outline = (root) => {
    let n = 0, cut = false;
    const walk = (el, depth) => {
      if (SKIP.has(el.tagName)) return null;
      n++;
      const kids = [];
      if (el.tagName.toLowerCase() !== 'svg') {
        for (const c of el.children) {
          if (depth === MAX_DEPTH || n >= MAX_NODES) { cut = true; break; }
          const k = walk(c, depth + 1);
          if (k) kids.push(k);
        }
      }
      const tag = el.tagName.toLowerCase(), role = el.getAttribute('role');
      const classes = [...(el.classList || [])].slice(0, MAX_CLASSES).map(code).filter(Boolean);
      return [TAGS.has(tag) ? tag : 'element', code(el.id || ''), classes.join(' '), ROLES.has(role) ? role : '', kids];
    };
    const tree = walk(root, 0);
    return { tree, nodes: n, cut };
  };
  // ---- speed: timings and counts the browser already keeps, read now; Glaze's files by package path, never a site address.
  const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined);
  const pct = (sorted, p) => sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1))];
  const stats = (list) => {
    const s = list.filter(Number.isFinite).sort((a, b) => a - b);
    return { n: s.length, max: r1(s.at(-1)) ?? 0, p95: r1(pct(s, 0.95)) ?? 0, total: r1(s.reduce((a, b) => a + b, 0)) };
  };
  const own = () => { try { return chrome.runtime.getURL('').toLowerCase(); } catch { return null; } };
  const pathOf = (url, base) => (base && typeof url === 'string' && url.toLowerCase().startsWith(base) ? url.slice(base.length).split(/[?#]/, 1)[0] : '');
  const entries = (type) => { try { return performance.getEntriesByType(type) || []; } catch { return []; } };
  // Long tasks, long animation frames and slow events: buffered entries, from an observer each, where the browser has the type.
  const KINDS = { longtask: 'longtask', 'long-animation-frame': 'loaf', event: 'event' };
  let watching = null;
  const watch = () => {
    if (watching) return watching;
    watching = {};
    const P = globalThis.PerformanceObserver, types = P?.supportedEntryTypes || [];
    for (const type of Object.keys(KINDS)) {
      if (!types.includes(type)) continue;
      try {
        const list = [], ob = new P((l) => list.push(...l.getEntries()));
        ob.observe({ type, buffered: true, ...(type === 'event' && { durationThreshold: 104 }) });
        watching[type] = { ob, list };
      } catch { /* not observable here */ }
    }
    return watching;
  };
  let frames = null;
  // A second of animation frames, while the page is on screen: what scrolling and animation feel like now.
  const sample = () => {
    watch();
    if (document.visibilityState !== 'visible' || typeof requestAnimationFrame !== 'function') { frames = { hidden: true }; return 'hidden'; }
    const gaps = [];
    let first = 0, last = 0;
    frames = { gaps };
    const step = (t) => {
      if (!first) first = last = t || 0.001;
      else { gaps.push(t - last); last = t; }
      if (last - first < 1000) requestAnimationFrame(step); else frames.ms = last - first;
    };
    requestAnimationFrame(step);
    return 'sampling';
  };
  const perf = () => {
    const out = {};
    const nav = entries('navigation')[0];
    if (nav) out.nav = { ttfb: Math.round(nav.responseStart), dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), type: String(nav.type || '') };
    out.age = Math.round(performance.now());
    out.dom = document.getElementsByTagName('*').length;
    const base = own(), files = new Map();
    for (const e of entries('resource')) {
      const path = pathOf(e.name, base);
      if (!path) continue;
      const f = files.get(path) || { path, n: 0, q: new Set(), ms: 0, max: 0, bytes: 0, as: String(e.initiatorType || '') };
      f.n++; f.ms += e.duration || 0; f.max = Math.max(f.max, e.duration || 0); f.bytes += e.encodedBodySize || 0;
      const query = e.name.slice(base.length + path.length);
      if (query) f.q.add(query);
      files.set(path, f);
    }
    const all = [...files.values()].sort((a, b) => b.ms - a.ms);
    // Chromium lists none of an extension's loads: then nothing is claimed.
    if (all.length) out.glaze = { n: all.reduce((s, f) => s + f.n, 0), ms: r1(all.reduce((s, f) => s + f.ms, 0)),
      files: all.slice(0, 60).map((f) => ({ path: f.path, n: f.n, q: f.q.size, ms: r1(f.ms), max: r1(f.max), as: f.as, ...(f.bytes > 0 && { bytes: f.bytes }) })) };
    if (all.length > 60) out.glaze.more = all.length - 60;
    for (const [type, w] of Object.entries(watch())) {
      const list = [...w.list, ...w.ob.takeRecords()];
      w.ob.disconnect();
      const s = stats(list.map((e) => e.duration));
      if (type === 'long-animation-frame') {
        s.blocking = r1(list.reduce((a, e) => a + (e.blockingDuration || 0), 0));
        // Script time by whose it is: Glaze's (by file), the page's, or none named (Chromium names no extension's).
        const by = {}, scripts = { glaze: 0, page: 0, unattributed: 0 };
        let named = 0;
        for (const e of list) for (const sc of e.scripts || []) {
          const p = pathOf(sc.sourceURL, base), ms = sc.duration || 0;
          named++;
          if (p) { by[p] = (by[p] || 0) + ms; scripts.glaze += ms; } else scripts[sc.sourceURL ? 'page' : 'unattributed'] += ms;
        }
        if (named) s.scripts = { glaze: r1(scripts.glaze), page: r1(scripts.page), unattributed: r1(scripts.unattributed) };
        const top = Object.entries(by).sort((a, b) => b[1] - a[1]);
        if (top.length) s.glaze = Object.fromEntries(top.slice(0, 10).map(([p, ms]) => [p, r1(ms)]));
      }
      if (type === 'event') s.interactions = new Set(list.map((e) => e.interactionId).filter(Boolean)).size;
      out[KINDS[type]] = s;
    }
    watching = null;
    if (frames?.hidden) out.frames = { hidden: true };
    else if (frames?.gaps) {
      const s = [...frames.gaps].sort((a, b) => a - b);
      out.frames = { n: s.length, p50: r1(pct(s, 0.5)) ?? 0, p95: r1(pct(s, 0.95)) ?? 0, max: r1(s.at(-1)) ?? 0, ms: r1(frames.ms ?? frames.gaps.reduce((a, b) => a + b, 0)) };
    }
    frames = null;
    return out;
  };
  const read = (withOutline) => {
    const top = window.top === window;
    const out = {
      top,
      viewport: { w: innerWidth, h: innerHeight },
      scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      glaze: glaze(document),
    };
    // Glaze runs in this frame (content.js), or it is the page itself.
    if (top || globalThis.GZ_CTX) { try { out.perf = perf(); } catch { out.perf = { error: 'unread' }; } }
    // What Glaze's features in this frame registered for a report (GZ_DIAG.state, diagnostics/capture.js).
    const state = globalThis.GZ_DIAG?.states?.();
    if (state && Object.keys(state).length) out.state = state;
    if (withOutline === true && top && document.body) {
      const o = outline(document.body);
      out.outline = o.tree;
      out.outlineNodes = o.nodes;
      if (o.cut) out.outlineCut = true;
    }
    return out;
  };
  return { read, outline, glaze, sample };
})();
if (typeof module !== 'undefined') module.exports = GZ_DIAG_PAGE;
