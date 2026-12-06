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
  const elements = doc => doc.querySelectorAll('*');
  const glaze = (doc, nodes = elements(doc)) => {
    const marks = {}, parts = {}, frames = {};
    const count = (o, k) => { if (k) o[k] = (o[k] || 0) + 1; };
    for (const el of nodes) {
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
  // A resource entry or script source can name any path, including missing files under our origin.
  // Accept exact names from the package. A wildcard in the manifest does not establish a filename.
  const paths = (loadable) => {
    const m = chrome.runtime.getManifest();
    return new Set([...loadable, ...(m.content_scripts || []).flatMap(s => [...(s.js || []), ...(s.css || [])]),
      ...(m.web_accessible_resources || []).flatMap(r => r.resources || []).filter(f => !f.includes('*')),
      'fonts/inter.woff2', 'fonts/atkinson-400.woff2', 'fonts/atkinson-700.woff2']);
  };
  const pathOf = (url, files) => {
    if (typeof url !== 'string' || !url) return '';
    const match = /^([\w-]+-extension:\/\/[^/]+\/)([^?#]+)(?:[?#]|$)/i.exec(url);
    if (!match || !files.has(match[2])) return '';
    const [, origin, file] = match;
    const base = origin.toLowerCase();
    if (base === chrome.runtime.getURL('').toLowerCase()) return file;
    // Some web-accessible files have their own browser-assigned host.
    return base === chrome.runtime.getURL(file).slice(0, -file.length).toLowerCase() ? file : '';
  };
  const initiators = words('audio beacon body css early-hint embed fetch frame iframe icon image img input link navigation object ping script track video xmlhttprequest');
  const entries = (type) => { try { return performance.getEntriesByType(type) || []; } catch { return []; } };
  const KINDS = { longtask: 'longtask', 'long-animation-frame': 'loaf', event: 'event' };
  const watch = () => {
    const observers = [];
    const P = globalThis.PerformanceObserver, types = P?.supportedEntryTypes || [];
    for (const type of Object.keys(KINDS)) {
      if (!types.includes(type)) continue;
      try {
        const list = [], ob = new P(l => { for (const entry of l.getEntries()) list.push(entry); });
        ob.observe({ type, buffered: true, ...(type === 'event' && { durationThreshold: 104 }) });
        observers.push({ type, ob, list });
      } catch { /* not observable here */ }
    }
    return observers;
  };
  const observed = (observers, files) => {
    // Disconnect all observers before summarizing any entry.
    const records = observers.flatMap(({ type, ob, list }) => {
      try { return [[type, list.concat(ob.takeRecords())]]; } catch { return []; } finally { ob.disconnect(); }
    });
    const out = {};
    for (const [type, list] of records) {
      const s = stats(list.map(e => e.duration));
      if (type === 'long-animation-frame') {
        s.blocking = r1(list.reduce((a, e) => a + (e.blockingDuration || 0), 0));
        const by = new Map(), scripts = { glaze: 0, page: 0, unattributed: 0 };
        let count = 0;
        for (const e of list) for (const sc of e.scripts || []) {
          const path = pathOf(sc.sourceURL, files), ms = sc.duration || 0;
          count++;
          if (path) { by.set(path, (by.get(path) || 0) + ms); scripts.glaze += ms; }
          else scripts[/^(?:https?:|blob:https?:|data:)/i.test(sc.sourceURL) ? 'page' : 'unattributed'] += ms;
        }
        if (count) s.scripts = { glaze: r1(scripts.glaze), page: r1(scripts.page), unattributed: r1(scripts.unattributed) };
        if (by.size) s.glaze = Object.fromEntries([...by].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([p, ms]) => [p, r1(ms)]));
      }
      if (type === 'event') s.interactions = new Set(list.map(e => e.interactionId).filter(Boolean)).size;
      out[KINDS[type]] = s;
    }
    return out;
  };
  const eligible = () => window.top === window || !!globalThis.GZ_CTX;
  let finishSample, sampled;
  const sample = (loadable = []) => {
    if (!eligible()) return null;
    finishSample?.();
    const files = paths(loadable), observers = watch(), gaps = [];
    let first, last, raf, timer;
    const finish = () => {
      if (raf !== undefined) cancelAnimationFrame(raf);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
      finishSample = null;
      sampled = observed(observers, files);
      if (document.visibilityState !== 'visible') sampled.frames = { hidden: true };
      else if (typeof requestAnimationFrame === 'function') {
        const ms = last === undefined ? 0 : last - first;
        const sorted = gaps.sort((a, b) => a - b);
        sampled.frames = { n: sorted.length, ms: r1(ms), ...(ms < 1000 && { partial: true }) };
        if (sorted.length) Object.assign(sampled.frames, { p50: r1(pct(sorted, 0.5)), p95: r1(pct(sorted, 0.95)), max: r1(sorted.at(-1)) });
      }
    };
    const visibility = () => { if (document.visibilityState !== 'visible') finish(); };
    const step = t => {
      if (last === undefined) first = t; else gaps.push(t - last);
      last = t;
      if (last - first < 1000) raf = requestAnimationFrame(step); else finish();
    };
    if (document.visibilityState !== 'visible' || typeof requestAnimationFrame !== 'function') { finish(); return sampled.frames?.hidden ? 'hidden' : 'idle'; }
    finishSample = finish;
    document.addEventListener('visibilitychange', visibility);
    raf = requestAnimationFrame(step);
    // The worker may disappear before it asks for the sample. Keep only aggregates after the deadline.
    timer = setTimeout(finish, 1100);
    return 'sampling';
  };
  const perf = (loadable, dom) => {
    const files = paths(loadable);
    const out = sampled || observed(watch(), files);
    sampled = null;
    const nav = entries('navigation')[0];
    if (nav) {
      // Navigation Timing leaves an unfinished milestone at zero.
      const ms = t => t > 0 ? Math.round(t) : undefined;
      out.nav = { ttfb: ms(nav.responseStart), dcl: ms(nav.domContentLoadedEventEnd), load: ms(nav.loadEventEnd), type: nav.type };
    }
    out.age = Math.round(performance.now());
    out.dom = dom;
    const resources = new Map();
    for (const e of entries('resource')) {
      const path = pathOf(e.name, files);
      if (!path) continue;
      const f = resources.get(path) || { path, n: 0, q: new Set(), ms: 0, max: 0, bytes: 0, as: initiators.has(e.initiatorType) ? e.initiatorType : 'other' };
      f.n++; f.ms += e.duration || 0; f.max = Math.max(f.max, e.duration || 0); f.bytes += e.encodedBodySize || 0;
      const query = /^[^?#]*\?([^#]+)/.exec(e.name)?.[1];
      if (query) f.q.add(query);
      resources.set(path, f);
    }
    const all = [...resources.values()].sort((a, b) => b.ms - a.ms);
    // Chromium lists none of an extension's loads: then nothing is claimed.
    if (all.length) out.glaze = { n: all.reduce((s, f) => s + f.n, 0), ms: r1(all.reduce((s, f) => s + f.ms, 0)),
      files: all.slice(0, 60).map((f) => ({ path: f.path, n: f.n, q: f.q.size, ms: r1(f.ms), max: r1(f.max), as: f.as, ...(f.bytes > 0 && { bytes: f.bytes }) })) };
    if (all.length > 60) out.glaze.more = all.length - 60;
    return out;
  };
  // Cached course Looks can predate the current settings schema. Export only its known kind and scene names.
  const sceneState = ({ kind, name, scene, through, imports, pending, retry, failed, bad }) => ({
    kind: GZ_SPEC.bg.kind[1].includes(kind) ? kind : 'other', name: GZ_SPEC.bg.scene[1].includes(name) ? name : 'other',
    on: !!scene, through, imports, pending: Object.keys(pending?.needs || {}), loads: retry?.loads, draws: retry?.draws,
    failed, bad, ...scene?.info,
  });
  const read = (withOutline, loadable = []) => {
    finishSample?.();
    const top = window.top === window, nodes = elements(document);
    const out = {
      top,
      viewport: { w: innerWidth, h: innerHeight },
      scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      glaze: glaze(document, nodes),
    };
    // Glaze runs in this frame (content.js), or it is the page itself.
    if (eligible()) { try { out.perf = perf(loadable, nodes.length); } catch { out.perf = { error: 'unread' }; } }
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
  return { read, outline, glaze, sample, sceneState };
})();
if (typeof module !== 'undefined') module.exports = GZ_DIAG_PAGE;
