// Glaze — content script, document_start.
// Jobs: (1) put the stylesheets on the page while the theme is on (<link>s we own, so the popup can
// toggle them without a reload), (2) push settings onto <html> — colors and look values as inline
// --gz-* vars, everything else as data-gz-* attributes — so the CSS never branches here,
// (3) the long tail: tag what no selector can reach and let the CSS restyle the tag, (4) the extras.
// This is the part every site runs: Blackboard Ultra, Canvas (each with its own stylesheet and its own part,
// content-ultra.js and content-canvas.js, listed before this file) and Moodle (themed as Canvas is, moodle.css;
// its extras load on demand, moodleIn).
(async () => {
  // Only HTML pages: an /ultra/ address can also be an XML error from Ultra's CDN, or a raw script.
  if (window.__gzGlaze || !/html/.test(document.contentType)) return;
  window.__gzGlaze = true;

  // The options preview is Ultra. On a site, decide once from its head while the parser is still there;
  // addresses and body classes can belong to another app or a same-host tool.
  const isPreview = /-extension:$/.test(location.protocol); // chrome-, moz-, safari-web-extension:
  // A course tab's live frame (gz-ctab:<course>|page|standby) works as a page of its own (solo), without the footer.
  const tabFrame = window.top !== window && /^gz-ctab:(?:_\d+_\d+|\d+|page|standby)$/.test(window.name) ? window.name.slice(8) : '';
  const solo = window.top === window || !!tabFrame;
  const ULTRA = 'base[href*="/ultra/"]';
  const MOODLE = 'meta[name="keywords"][content^="moodle,"]'; // core writes it on every page
  let site;
  if (isPreview) site = 'ultra';
  else site = await new Promise((resolve) => {
    const look = () => {
      const hit = document.head?.querySelector(`${ULTRA}, ${MOODLE}, link[rel~="stylesheet"][href*="/dist/brandable_css/"]`);
      if (!hit && !document.body) return;
      mo.disconnect();
      document.removeEventListener('DOMContentLoaded', look);
      resolve(hit ? (hit.matches(ULTRA) ? 'ultra' : hit.matches(MOODLE) ? 'moodle' : 'canvas') : null);
    };
    const mo = new MutationObserver(look);
    mo.observe(document, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', look);
    look();
  });
  // The all-host Ultra entry can also encounter spoofed Canvas/Moodle markup. Gate the detected kind, not just Ultra.
  const yes = (list) => Array.isArray(list) && list.includes(site === 'ultra' ? location.origin : `${location.origin}/*`);
  const known = GZ_BUILT_IN(site, location) || location.protocol === 'http:' && await chrome.runtime.sendMessage({ type: 'glaze:local', kind: site }).catch(() => false);
  if (site && !isPreview && !known
    && !await new Promise((res) => { try { chrome.storage.local.get(site, (r) => res(yes(r?.[site]))); } catch { res(false); } })) {
    globalThis.GZ_SITE_ULTRA?.sheets?.splice(0).forEach((l) => l.remove());
    if (window.top === window) try { chrome.runtime.sendMessage(site).catch(() => {}); } catch { /* reloaded */ }
    await new Promise((res) => { try { chrome.storage.onChanged.addListener(function on(c, area) {
      if (area === 'local' && yes(c[site]?.newValue)) { chrome.storage.onChanged.removeListener?.(on); res(); }
    }); } catch { /* reloaded: stays out */ } });
  }
  if (site !== 'ultra') globalThis.GZ_SITE_ULTRA?.sheets?.forEach((l) => l.remove());
  if (!site) return;
  // Glaze's toolbar icon for this tab, and the guard for its crossfades in this frame (background/background.js).
  if (!isPreview) try { chrome.runtime.sendMessage({ type: 'glaze:here' }).catch(() => {}); } catch { /* reloaded */ }
  const ultra = site === 'ultra';
  const moodle = site === 'moodle';

  const C = GZ_COLOR;
  const html = document.documentElement;
  const SKIP = /^(img|video|canvas|svg|iframe|picture|source|path|use|script|style|link|meta)$/i;
  const TAGS = ['data-gz-course-slot', 'data-gz-light', 'data-gz-dark', 'data-gz-fixed-bottom', 'data-gz-vh', 'data-gz-rule', 'data-gz-score', 'data-gz-due', 'data-gz-hover', 'data-gz-pct', 'data-gz-countdown', 'data-gz-chip', 'data-gz-grade', 'data-gz-held', 'data-gz-new', 'data-gz-brand-bg', 'data-gz-brand-fg', 'data-gz-lift'];
  const darkMQ = matchMedia('(prefers-color-scheme: dark)');
  // Gradients mixed in OKLab keep their midpoints bright instead of going grey (Chrome 111, Firefox 127).
  const OKLAB = CSS.supports('background-image', 'linear-gradient(in oklab, red, blue)') ? 'oklab' : '';
  const calmMQ = matchMedia('(prefers-reduced-motion: reduce)');
  let settings = GZ_DEFAULTS;
  let settingsKnown = false;
  let links = [];
  let observer = null;
  let timer = 0;
  let notUltra = false; // the page isn't the site its address says (Ultra or Canvas): stays off
  let darkTheme = true;
  let accentInk = null; // dark text Glaze itself puts on accent fills; the sweep leaves it alone
  let enhanced = {};
  // Each site's theme, shared motion and surfaces; Canvas and Ultra also share tabs and apps.
  const SHEETS = [...ultra ? ['content/theme.css', 'content/motion.css', 'content/extras.css'] : [`content/${site}.css`, 'content/motion.css'], ...moodle ? [] : ['core/page/apps.css', 'navigation/page/coursetabs.css', 'navigation/page/sidebar.css'], 'looks/page/surfaces.css'];
  // What only one site does: its part puts its own over these (the site's part, below). Moodle's: nothing.
  const no = () => {};
  const X = { record: () => Promise.resolve(), planner: no, tagCards: no, tagExtras: no, lift: no, gate: no, stop: no, renderProgress: no,
    renderNew: no, renderCalc: no, openNew: no, paintCourses: no, tintOf: no, courseColor: no, paintNav: no, paintTabs: no, syncNav: no, nickOf: () => '', syncNames: no,
    unname: no, holding: () => false, syncTodo: no, syncCardTasks: no, syncWidgets: no, syncRemind: no, syncSyl: no, syncInsights: no, fetch: null, ctx: {} };

  const hasText = (e) => { for (const n of e.childNodes) if (n.nodeType === 3 && n.textContent.trim()) return true; return false; };
  // On Canvas, the whole document: put on a school's own host by background/background.js mid-load, the body can be
  // there before Canvas's wrapper (isCanvas) is.
  const onBody = (fn) => (document.body && (ultra || document.readyState !== 'loading') ? fn() : document.addEventListener('DOMContentLoaded', fn, { once: true }));
  // Keep the head marker check when enabling after settings change too.
  const isUltra = () => isPreview || !!document.head?.querySelector(ULTRA);
  // Likewise `https://*.instructure.com/*`, and each school's own Canvas host that content/detect.js found, is
  // every page and frame on that host. Canvas's own pages sit in this wrapper; a tool framed inside one
  // doesn't, and stays as it is.
  // Moodle's: its page id and layout on <body>.
  const isCanvas = () => !!document.querySelector(moodle ? 'body[id^="page-"][class*="pagelayout-"]' : '#application.ic-app');
  // Other frames need a wrapper check; our named course tabs theme while the parser is still in the head.
  if (!ultra && !solo) {
    await new Promise(onBody);
    if (!isCanvas()) return;
  }

  // Share startup reads, with changes applied before any waiting consumer runs. Later reads go to storage.
  const topFrame = window.top === window;
  const FIRST = ['freshDefaults', 'courseSlots', 'seenCourses', ...solo ? ['mods'] : [], ...topFrame ? [`dueWeek:${location.origin}`] : [],
    ...ultra && topFrame ? [`seenCoursesAt ${location.origin}`, 'widgetLayout'] : [], ...ultra && solo ? ['seenGrades', 'seenContent'] : []];
  let first = null;
  const firstTaken = new Set(), firstChanged = new Set(), firstValues = {};
  if (!isPreview) try {
    first = new Promise((res) => chrome.storage.local.get(FIRST, (r) => {
      if (chrome.runtime?.lastError) return res(null);
      for (const k of FIRST) if (!firstChanged.has(k) && r && k in r) firstValues[k] = r[k];
      res(firstValues);
    })).catch(() => null);
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local') for (const k of FIRST) if (ch[k]) {
        firstChanged.add(k);
        if ('newValue' in ch[k]) firstValues[k] = ch[k].newValue; else delete firstValues[k];
      }
    });
  } catch { first = null; }
  const stored = (keys, cb) => {
    const ks = [].concat(keys);
    const direct = () => { try { chrome.storage.local.get(ks, cb); } catch { cb({}); } };
    if (!first || ks.some((k) => !FIRST.includes(k) || firstTaken.has(k))) return direct();
    for (const k of ks) firstTaken.add(k);
    first.then((r) => (r ? cb(Object.fromEntries(ks.filter((k) => k in r).map((k) => [k, r[k]]))) : direct()));
  };

  // ---- long tail -------------------------------------------------------------------------------
  // Read everything first, write after: setting an attribute mid-loop invalidates layout and the
  // next getBoundingClientRect would force a reflow, once per element.
  // A full pass is O(elements) getComputedStyle calls, so only the first pass looks at everything;
  // after that we only look at the subtrees the mutation observer reports. A pass reads at most MAX_FULL.
  const MAX_FULL = 20000;
  // Thin, wide images in course content are decorative dividers drawn for a white page; on a dark
  // theme they glow. Their size is only known once loaded.
  const isRule = (img) => img.naturalHeight > 0 && img.naturalHeight <= 40 && img.naturalWidth >= 8 * img.naturalHeight;
  const tagRule = (img) => { if (isRule(img)) img.setAttribute('data-gz-rule', ''); };
  // Canvas: InstUI writes its brand blue (#2B7ABC, and darker shades) into its buttons, links and icons as a literal, so no
  // variable reaches it. Cool blues on InstUI's own (css-hash) elements are tagged, and canvas.css paints them the accent;
  // an instructor's blue text, which has no such class, is left as written. The fills, text and icons it sweeps are
  // read here for that alone, so it runs on a light palette too.
  const instBlue = (c) => !!c && c.a >= 0.5 && c.b > c.g + 25 && c.g > c.r + 25;
  const tagBrand = (cs, tags) => {
    if (instBlue(C.parse(cs.backgroundColor))) tags.push('data-gz-brand-bg');
    if (instBlue(C.parse(cs.color))) tags.push('data-gz-brand-fg');
  };
  const sweepColors = (e, cs) => {
    if (cs.transitionDuration === '0s') return cs;
    const colors = { backgroundColor: cs.backgroundColor, color: cs.color };
    // InstUI's transition can still show the old state after its class changes.
    for (const a of e.getAnimations()) {
      const k = a.transitionProperty === 'background-color' ? 'backgroundColor' : a.transitionProperty === 'color' ? 'color' : null;
      if (k) colors[k] = a.effect?.getKeyframes().at(-1)?.[k] || colors[k];
    }
    return colors;
  };
  // A field's text is its value, not a text node; on Canvas an InstUI field in a modal (a portal, outside #application) keeps its dark ink.
  const FIELD = /^(input|textarea|select)$/i;
  const SWEEP_TAGS = ['data-gz-light', 'data-gz-dark', 'data-gz-fixed-bottom', 'data-gz-vh', 'data-gz-brand-bg', 'data-gz-brand-fg', 'data-gz-lift'];
  const sweepEls = (els, deadline) => {
    // Read the site's current state, without our previous pass's overrides.
    const removed = [];
    for (let i = 0; i < els.length; i++) for (const a of els[i].getAttributeNames()) if (SWEEP_TAGS.includes(a)) {
      if (deadline !== undefined) removed.push([i, a, els[i].getAttribute(a)]);
      els[i].removeAttribute(a);
    }
    const pending = [];
    const canvasInk = !ultra && new Map();
    // A translucent colour as it shows over the palette's surface, or over the white page its author saw it on.
    const ground = C.parse(palette['--gz-surface']), white = C.parse('#fff');
    const over = (c, base = ground) => c && base && { r: c.r * c.a + base.r * (1 - c.a), g: c.g * c.a + base.g * (1 - c.a), b: c.b * c.a + base.b * (1 - c.a), a: 1 };
    // canvas.css's highlight ink (#14181f) reads better there than the palette's.
    const darkReads = (c) => C.contrast('#14181f', C.hex(c)) > C.contrast(palette['--gz-ink'], C.hex(c));
    let i = 0;
    for (; i < els.length; i++) {
      if (i && deadline !== undefined && performance.now() >= deadline) break;
      const e = els[i];
      liftable.delete(e);
      if (e.tagName === 'IMG') {
        if (e.complete) tagRule(e);
        else e.addEventListener('load', () => tagRule(e), { once: true });
        continue;
      }
      // An InstUI icon's colour is on the <svg> itself, which the sweep otherwise skips.
      if (!ultra && e.tagName === 'svg') {
        if (e.getAttribute('class')?.includes('css-')) {
          const ink = C.parse(sweepColors(e, getComputedStyle(e)).color);
          if (instBlue(ink)) pending.push([e, ['data-gz-brand-fg']]);
          else if (ink && ink.a >= 0.5 && !C.saturated(ink) && C.brightness(ink) < 0.35 && e.closest('[data-cid~="BaseButton"]')) pending.push([e, ['data-gz-dark']]);
        }
        continue;
      }
      if (!e.isConnected || SKIP.test(e.tagName) || e.closest('svg, [id^="gz-"]')) continue; // a form's e.id can be its field named id
      const cs = getComputedStyle(e);
      const instui = !ultra && e.getAttribute('class')?.includes('css-');
      const colors = instui ? sweepColors(e, cs) : cs;
      const tags = [];
      if (instui) tagBrand(colors, tags);
      // Light paper and dark text only clash with a dark theme. On a light preset Ultra's white is
      // already close to the surface, and repainting it would flatten the chips and badges on it.
      if (darkTheme) {
        const bg = C.parse(colors.backgroundColor);
        const fg = C.parse(colors.color);
        let fill = null, fillColor = null;
        if (!ultra && e.closest('.user_content')) {
          // Keep an instructor's light coloured highlight, and only repair ink that cannot read on it. Light is as they saw
          // it, on white; what shows of a translucent one is over the surface, where it may be too dark for the highlight
          // ink. Their light gradient is a fill too, grey or not (the light tag can't repaint it), at its darkest stop; a
          // picture's colours are unknown (no fillColor), so it keeps the ink they saw on it.
          for (let p = e; p; p = p.parentElement) {
            const fillStyle = p === e ? cs : getComputedStyle(p);
            const authored = p.style.backgroundColor && C.parse(fillStyle.backgroundColor);
            const image = p.style.backgroundImage && fillStyle.backgroundImage;
            if (image && image !== 'none') {
              const stops = image.includes('url(') ? [] : (image.match(/rgba?\([^)]*\)/g) || []).map(C.parse).filter(Boolean);
              const darkest = stops.map((c) => over(c)).sort((a, b) => C.luminance(a) - C.luminance(b))[0];
              if (stops.every((c) => C.luminance(over(c, white)) > 0.45) && (!darkest || darkReads(darkest))) { fill = p; fillColor = darkest || null; }
              break;
            }
            if (authored && authored.a > 0) {
              if (C.luminance(over(authored, white)) > 0.45 && Math.max(authored.r, authored.g, authored.b) !== Math.min(authored.r, authored.g, authored.b)
                && darkReads(over(authored))) { fill = p; fillColor = over(authored); }
              break;
            }
            if (p.classList.contains('user_content')) break;
          }
          if (fill && fg) {
            let inkColor = fg;
            const paletteInk = C.parse(getComputedStyle(document.documentElement).getPropertyValue('--gz-ink')) || fg;
            for (let p = e; p; p = p.parentElement) {
              if (p !== e && canvasInk.get(p) === '') { inkColor = paletteInk; break; }
              if (p.style.color) break;
              // On enable the stylesheet may still be loading; un-authored inherited ink becomes palette ink.
              if (p.classList.contains('user_content')) { inkColor = paletteInk; break; }
            }
            // On a picture, the ink they saw on it: Canvas's own where they set none.
            const ink = fillColor && `rgb(${['r', 'g', 'b'].map((k) => inkColor[k] * inkColor.a + fillColor[k] * (1 - inkColor.a)).join(', ')})`;
            if (fillColor ? C.contrast(ink, C.hex(fillColor)) < 4.5 : inkColor === paletteInk) canvasInk.set(e, 'highlight');
          }
          const line = e.tagName === 'HR' && e.style.borderTopColor && C.parse(cs.borderTopColor);
          if (line && line.a === 1 && C.same(line, C.parse('#000'))) canvasInk.set(e, 'rule');
        }
        if (bg && bg.a >= 0.5 && !C.saturated(bg) && C.brightness(bg) > 0.4 && cs.backgroundImage === 'none' && fill !== e) tags.push('data-gz-light');
        // Dark text on a coloured fill (Submit, filled chips) is meant to be dark.
        const onFill = fill || (bg && bg.a >= 0.5 && C.saturated(bg)) || C.same(fg, accentInk);
        if (fg && fg.a >= 0.5 && !C.saturated(fg) && C.brightness(fg) < 0.35 && !onFill && (hasText(e) || (!ultra && FIELD.test(e.tagName)))) tags.push('data-gz-dark');
        if (!ultra && canvasInk.has(e)) tags.push('data-gz-dark');
        // Instructor's dark colour (navy), links too: canvas.css lifts it.
        if (!ultra && fg?.a >= 0.5 && C.saturated(fg) && !onFill && hasText(e) && e.closest('.user_content')) {
          liftable.set(e, C.hex(fg));
          if (C.contrast(C.hex(fg), palette['--gz-surface']) < LIFT) tags.push('data-gz-lift');
        }
        if (!ultra && tags.includes('data-gz-dark') && !canvasInk.has(e)) canvasInk.set(e, '');
      }
      const r = e.getBoundingClientRect();
      // Fixed to the bottom of the VIEWPORT (Ultra's action bars, the help button): outside the
      // shrunk layout, so it would sit over the footer. Lift it by the footer height.
      if (cs.position === 'fixed' && r.bottom >= innerHeight - 1) tags.push('data-gz-fixed-bottom');
      // Sized with 100vh (Ultra's route containers): the shrunk wrappers can't reach it, so clamp.
      if (Math.abs(r.height - innerHeight) <= 1) tags.push('data-gz-vh');
      if (tags.length) pending.push([e, tags]);
    }
    // A partial batch keeps its unread elements painted until their turn.
    if (i < els.length) for (const [j, a, value] of removed) if (j >= i) els[j].setAttribute(a, value);
    for (const [e, tags] of pending) for (const a of tags) e.setAttribute(a, (!ultra && a === 'data-gz-dark' && canvasInk.get(e)) || '');
    return i;
  };
  // Instructor colours met by the sweep: a new dark palette re-checks only these. Lifted under text's 4.5:1.
  const LIFT = 4.5, liftable = new Map();
  const relift = () => { for (const [e, c] of liftable) if (!e.isConnected) liftable.delete(e); else e.toggleAttribute('data-gz-lift', C.contrast(c, palette['--gz-surface']) < LIFT); };
  // A new full sweep replaces the queue. Full-page chunks keep their 150 ms cadence.
  const sweepAll = () => {
    if (document.hidden || hid()) { full = true; return; }
    clearTimeout(tailTimer); tailTimer = 0;
    tail = [...document.body.querySelectorAll('*')]; tailAt = 0; fullEnd = tail.length;
    sweepChunk();
  };
  const SLICE_MS = 16;
  let tail = [], tailAt = 0, tailTimer = 0, fullEnd = 0;
  const sweepSlice = (els, at = 0) => {
    const deadline = performance.now() + SLICE_MS, cap = Math.min(els.length, at + MAX_FULL);
    while (at < cap) {
      at += sweepEls(els.slice(at, Math.min(at + 256, cap)), deadline);
      if (performance.now() >= deadline) break;
    }
    return at;
  };
  const tailLater = () => { if (!tailTimer && tailAt < tail.length) tailTimer = setTimeout(sweepTail, tailAt < fullEnd ? 150 : 0); };
  const sweepTail = () => {
    tailTimer = 0;
    if (!observer || hid()) { tail = []; fullEnd = tailAt = 0; if (observer) full = true; return; }
    if (!document.hidden) sweepChunk();
  };
  const sweepChunk = () => {
    const start = tailAt;
    if (tailAt < fullEnd) {
      const end = Math.min(tailAt + MAX_FULL, fullEnd);
      sweepEls(tail.slice(tailAt, end));
      tailAt = end;
    } else tailAt = sweepSlice(tail, tailAt);
    if (tailAt * 2 >= tail.length) {
      tail = tail.slice(tailAt); fullEnd = Math.max(0, fullEnd - tailAt); tailAt = 0;
    } else tail.fill(null, start, tailAt);
    tailLater();
  };
  const sweepRoots = (roots, alone = []) => {
    const pending = tailAt < tail.length;
    for (const e of alone) tail.push(e);
    for (const r of roots) {
      tail.push(r);
      for (const d of r.querySelectorAll('*')) tail.push(d);
    }
    if (!pending && tail.length) sweepChunk();
  };
  // A root inside another dirty root is already covered by that root's subtree.
  const outermost = (set) => [...set].filter((r) => {
    if (!r.isConnected) return false;
    for (let p = r.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
    return true;
  });
  // A class or style change restyles its element; its subtree was swept when added. A small subtree goes with it (a button
  // turning Mui-disabled greys its label); a big container's (body's with-right-side) would be thousands of style reads.
  const SMALL = 64;
  const attributeRoots = (set, roots) => {
    const els = new Set();
    for (const e of set) {
      if (!e.isConnected || roots.has(e)) continue;
      let p = e.parentElement;
      while (p && !roots.has(p)) p = p.parentElement;
      if (p) continue;
      els.add(e);
      const below = e.getElementsByTagName('*');
      if (!below[SMALL]) for (const d of below) els.add(d);
    }
    return [...els];
  };

  // ---- moments and the completion burst --------------------------------------------------------
  // 'glaze:moment' on the document: something happened that a Look's effect (looks/page/motionx.js) or a mod may answer,
  // with its name and, if it has a place, where. `once` keys one that must not repeat on this page.
  const told = new Set();
  const moment = (name, el, once) => {
    if (once !== undefined) { if (told.has(once)) return; told.add(once); }
    const r = el?.getBoundingClientRect();
    document.dispatchEvent(new CustomEvent('glaze:moment', { detail: r?.width ? { name, x: r.left + r.width / 2, y: r.top + r.height / 2 } : { name } }));
  };
  // A Look with animations, effects, a pointer effect (unless the student turned it off) or a typing effect (GZ_CTX.parts())
  // brings looks/page/motionx.js in, and a pointer, the Look's or the student's own choice of one, looks/page/lookx.js.
  const moveParts = () => {
    const p = GZ_CTX.parts(), x = settings.extras;
    if (globalThis.GZ_MOTIONX || p?.anim || p?.fx || p?.cursor && x.pointerOn && x.pointerAnim || p?.type) need('looks/page/motionx.js', () => globalThis.GZ_MOTIONX).then(() => GZ_MOTIONX.sync(), () => {});
    if (globalThis.GZ_LOOKX || x.pointerOn && (x.pointer === 'look' ? p?.pointer || lookHere() : partsOn())) need('looks/page/lookx.js', () => globalThis.GZ_LOOKX).then(() => GZ_LOOKX.sync(), () => {});
  };
  document.addEventListener('glaze:parts', moveParts);
  // Ultra's review circle is role=checkbox; aria-checked turning "true" is the item being completed. The dots are
  // Expressive's, and a Look's own effect for it replaces them.
  const celebrate = (el) => {
    if (globalThis.GZ_LX?.quiet(location.pathname, document)) return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    moment('complete', el);
    if (html.getAttribute('data-gz-motion') !== 'expressive' || globalThis.GZ_MOTIONX?.has('complete') || globalThis.GZ_MODS?.replaces('effect:complete')) return;
    const b = document.createElement('div');
    b.className = 'gz-burst';
    b.style.left = `${r.left + r.width / 2}px`;
    b.style.top = `${r.top + r.height / 2}px`;
    for (let i = 0; i < 10; i++) {
      const dot = document.createElement('i');
      dot.style.setProperty('--a', `${i * 36}deg`);
      b.append(dot);
    }
    document.body.append(b);
    setTimeout(() => b.remove(), 900);
  };

  const reviewing = new WeakMap();
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const el = e.target.closest?.('.js-review-state-icon-button');
    if (el && el.getAttribute('aria-checked') !== 'true') reviewing.set(el, Date.now() + 5000);
  }, true);

  // ---- the student's courses -------------------------------------------------------------------
  // Every course and its color, for the editor's course list, the course menu and the tint on pages that don't show
  // it: once a page load, from the site's own list (Ultra's and Canvas's are their parts', X.record; Moodle's is
  // courses/page/moodle.js). Stored locally; nothing leaves the device.
  let canvasRecorded = false;
  // Moodle's: <body>'s course (1 is the site) under its theme sheet's root.
  const canvasCourseKey = (id = moodle ? document.body?.className.match(/\bcourse-(?!1\b)(\d+)/)?.[1] : canvasCourseId()) => id ? `${site}:${moodle ? document.querySelector('link[href*="/theme/styles"]')?.href.split('/theme/')[0] : location.origin}/${id}` : null;
  const recordCourses = () => {
    if (window.top !== window) return; // account-wide work belongs to the page around the course tabs
    if (!ultra) {
      if (canvasRecorded) return;
      canvasRecorded = true;
      if (moodle) return moodleIn().then((m) => m.record()).catch(() => { canvasRecorded = false; });
      X.record().catch(() => { canvasRecorded = false; });
      return;
    }
    X.record();
  };
  // What's left to do in the next seven days (GZ_DUE_WEEK), from Ultra's own To Do list, or on Canvas from
  // its planner (GZ_CANVAS_DUE_WEEK), for the command palette and the popup (which can't ask the site, so it
  // reads what's kept here). Reused for at most ten minutes (two on Ultra), like the course list, which
  // names each Ultra item's course (a Canvas item brings its own, and its address, which Ultra's never do).
  // Kept per site (`dueWeek:<origin>`): another site's items (Blackboard and Canvas, or two schools) open nothing here.
  let dueSoon = null;
  const DUE = `dueWeek:${location.origin}`;
  // Ultra's for two minutes, asked again behind the paint.
  const DUE_TTL = ultra ? 12e4 : 6e5;
  let dueAt = 0, dueRead = 0, dueGone = false;
  const dueWeek = (force = false) => {
    if (dueGone) return Promise.resolve([]);
    if (dueSoon && Date.now() - dueAt < DUE_TTL && !force) return dueSoon;
    const n = ++dueRead, now = dueAt = Date.now();
    return (dueSoon = new Promise((res) => stored(DUE, (r) => res(r?.[DUE]))).then((r) => {
      const kept = Array.isArray(r?.list) ? r.list : [];
      if (!force && now - (r?.at || 0) < DUE_TTL) {
        if (ultra) setTimeout(() => { if (n === dueRead) dueWeek(true); }, 0);
        return kept;
      }
      const at = (days) => new Date(now + days * 864e5).toISOString();
      const ask = ultra ? api(`/calendars/todo/studentItems?since=${at(0)}&until=${at(7)}`).then((j) => GZ_DUE_WEEK(j, now))
        : moodle ? moodleIn().then((m) => m.due(now)) : capi(`/planner/items?start_date=${at(0)}&end_date=${at(7)}&per_page=100`).then((j) => GZ_CANVAS_DUE_WEEK(j, now));
      return ask.then((list) => {
        if (n !== dueRead || dueGone) return dueSoon || [];
        try { if (ultra) chrome.runtime.sendMessage({ type: 'glaze:ultraMine', op: 'week', at: now, list: list.slice(0, 200) })?.catch?.(() => {}); else chrome.storage.local.set({ [DUE]: { at: now, list } }); } catch { /* reloaded */ }
        return list;
      }, () => kept);
    }));
  };

  // Where Ultra writes a due date, in any language: a course item's grade line and an assignment's own
  // page (its .due-date-container). Its English details lists put the label one element up:
  // "Assessment due date" / "10/11/26, 11:59 PM".
  const DUE_AT = '.due-date-container, .content-list-item [class*="makeStylesgradeDetail-"]';
  const dueLabelled = (el) => /\bdue\b/i.test(el?.parentElement?.previousElementSibling?.textContent || '') || !!el?.closest(DUE_AT);
  // The locale Ultra renders in: <html lang> is bound to it ("{{index.locale}}" until Ultra starts).
  const locale = () => { try { return Intl.getCanonicalLocales(html.lang.replace(/_/g, '-'))[0] || navigator.language; } catch { return navigator.language; } };
  // Glaze's own words on the page are in that language too (core/i18n.js), English where it has none.
  const t = (key, vars) => GZ_I18N.t(key, vars, locale());

  // ---- code on demand ------------------------------------------------------------------------------
  // What only some pages need isn't in the first content script: it runs in this frame the first time it's needed,
  // put there by background/background.js ('glaze:load', its LOADABLE list). The options preview has it as <script> tags.
  // `ready` says whether what the file defines is here: before asking (the preview), and after the worker says it ran.
  // One worker request per feature group, in order, skipping verified files. Failures retry after 1 s, 2 s, 4 s… 30 s
  // (about four minutes), then recover the page; permanent refusals are cleared after a minute.
  // docId names this document to the worker where the browser can't (no sender.documentId): it checks the frame still
  // holds this document before injecting.
  const docId = crypto.randomUUID();
  globalThis.__gzDoc = docId;
  const loading = new Map(); // file, or a group's files joined by spaces -> promise
  const need = (group, ready, retry = true, n = 0) => {
    const file = [].concat(group).join(' ');
    if (n || !loading.has(file)) {
      const p = ready() ? Promise.resolve() : isPreview ? Promise.reject(new Error('not in the preview'))
        : Promise.resolve().then(() => {
          if (!chrome.runtime?.id) throw new Error('reloaded');
          const files = [].concat(group), ask = files.length > 1 ? files.filter((f, i) => i === files.length - 1 || !ran.has(f)) : files;
          return Promise.resolve(chrome.runtime.sendMessage({ type: 'glaze:load', files: ask, doc: docId })).then((r) => {
            if (!r?.ok) throw new Error(r?.error || 'not loaded');
            if (!ready()) throw new Error('ran, but not ready');
            for (const f of ask) ran.add(f);
          });
        });
      if (retry) p.then(() => { if (n) recover(); }, (e) => {
        const again = n < 11 && !/^(not loadable|sender|not in the preview)$/.test(e.message);
        if (chrome.runtime?.id) setTimeout(() => { if (loading.get(file) === p) { if (again) need(group, ready, true, n + 1).catch(() => {}); else loading.delete(file); } }, again ? Math.min(1000 << n, 30000) : 60000);
      });
      loading.set(file, p);
    }
    return loading.get(file);
  };
  const ran = new Set(); // files the worker said ran in this document (need's groups)
  // Moodle's extras, on first use: its data read (courses/moodle.js), then asked of the page's own Moodle.
  const moodleIn = () => need('courses/moodle.js', () => globalThis.GZ_MOODLE).then(() => need('courses/page/moodle.js', () => globalThis.GZ_MOODLE_PAGE)).then(() => GZ_MOODLE_PAGE);
  // Load the page's catalogue once. Text extras wait for it; the theme doesn't. A failure keeps English for this page.
  let wordsFor = null; // the catalogue the words are ready for ('' for none)
  let wordsLate = false; // a pass skipped its extras while waiting: the next one covers the whole page
  const wordsIn = new Set(); // what was drawn outside the extras' wait (the keyboard help) redraws itself in the words
  const words = () => {
    const file = isPreview ? '' : GZ_I18N.file(locale()) || '';
    if (file === wordsFor) return true;
    if (!file) { wordsFor = file; return true; }
    if (!loading.has(file)) {
      need(file, () => globalThis.GZ_LANGS?.[file.slice(5, -3)]).then(() => true, () => false).then((ok) => {
        if (GZ_I18N.file(locale()) !== file) return;
        wordsFor = file;
        if (ok) for (const f of wordsIn) f();
        if (observer && wordsLate && !timer) timer = setTimeout(flush, 0);
      });
    }
    return false;
  };
  words();

  // ---- the gradebook --------------------------------------------------------------------------
  // The student's own LMS (same origin, their session), in the site part's queue if any. Absolute URLs: Ultra's <base href>
  // points at its CDN. Canvas's REST API is the same under /api/v1 (capi): string-id JSON keeps long ids exact, and an
  // older Canvas starts a response with `while(1);`.
  const api = (path, base = '/learn/api/v1', accept = 'application/json', reply) => (siteFetch || ((u, o) => fetch(u, o)))(`${location.origin}${base}${path}`, { credentials: 'same-origin', redirect: 'error', headers: { accept } })
    .then((r) => (r.ok ? (reply?.(r), r.text()) : Promise.reject(r.status))).then((text) => JSON.parse(text.replace(/^while\(1\);/, '')));
  const capi = (path, reply) => api(path, '/api/v1', 'application/json+canvas-string-ids', reply);
  let siteFetch = null;
  // The Canvas course this page is in (/courses/:id/...), or undefined.
  const canvasCourseId = () => location.pathname.match(/^\/courses\/(\d+)(?:\/|$)/)?.[1];

  // ---- grades on course cards (Extras) ---------------------------------------------------------
  // A course card's overall grade, drawn by CSS from attributes: Ultra's Courses page and Canvas's Dashboard (X.tagCards),
  // Moodle's Dashboard and My courses (courses/page/moodle.js).
  const tagCards = () => {
    if (!observer || !settings.enhance.overall) return;
    if (moodle) return document.querySelector('[data-region="course-content"]') && moodleIn().then((m) => m.cards(), () => {});
    X.tagCards();
  };

  // ---- extras that read page text (score bars, due-date urgency), only while switched on ----
  // The chip and urgency on a due date, drawn by CSS from these attributes.
  const markDue = (el, state, chip) => {
    if (state) el.setAttribute('data-gz-due', state);
    else el.removeAttribute('data-gz-due');
    if (chip) {
      el.setAttribute('data-gz-countdown', chip.label);
      if (chip.tone) el.setAttribute('data-gz-chip', chip.tone);
      else el.removeAttribute('data-gz-chip');
    } else {
      el.removeAttribute('data-gz-countdown');
      el.removeAttribute('data-gz-chip');
    }
  };
  // Score bars and due dates: Ultra's from the subtrees a pass looks at, Canvas's from its few selectors (X.tagExtras).
  const tagExtras = (roots) => {
    tagCards();
    X.tagExtras(roots);
  };

  let dirty = new Set();
  let touched = new Set(); // elements with only a class or style change since the last pass
  let reshaped = false; // nodes added or removed, or a review circle changed, since the last pass
  let passPath = ''; // location.pathname at the last pass
  let full = false, deferred = false;
  const hid = () => tabFrame && html.hasAttribute('data-gz-ctab-framed');
  // The Look's LMS rules (looks/page/rules.js), once it has any: each pass puts them back on what the page redrew.
  const syncRules = () => { if (globalThis.GZ_RULES) GZ_RULES.sync(); else if (GZ_CTX.parts()?.rules?.length) need('looks/page/rules.js', () => globalThis.GZ_RULES).then(() => GZ_RULES.sync(), () => {}); };
  document.addEventListener('glaze:parts', syncRules);
  // Features of some pages only (content/routes.js).
  const routes = () => need('content/routes.js', () => globalThis.GZ_ROUTES).then(() => GZ_ROUTES.sync(), no);
  const flush = () => {
    timer = 0;
    // A course tab's hidden frame: one full pass as it is shown. A hidden tab: what changed waits till it is shown.
    if (hid()) { dirty.clear(); touched.clear(); full = true; return; }
    if (document.hidden) { deferred = true; return; }
    deferred = false;
    const roots = full ? [] : outermost(dirty), alone = full ? [] : attributeRoots(touched, dirty);
    dirty.clear();
    touched.clear();
    const said = words();
    const all = full || (said && wordsLate);
    // Syncs that add or drop Glaze's parts by what a page holds: nothing added or removed on the same page, nothing new.
    const path = location.pathname + location.search;
    const routed = all || reshaped || path !== passPath;
    reshaped = false;
    passPath = path;
    if (full) { full = false; if (ultra) X.gate(document.body); sweepAll(); } else sweepRoots(roots, alone);
    if (said) { tagExtras(all ? [document.body] : [...roots, ...alone]); wordsLate = false; } else wordsLate = true;
    // Every site runs the same list; what a site doesn't do is a default that does nothing (X).
    if (tip && ultraTipShown()) hideTip();
    X.paintCourses();
    if (tintKey() !== tinted || lookHere() !== looked || surfaceCourse() !== html.style.getPropertyValue('--gz-surface-course')) applySettings();
    globalThis.GZ_XPARTS_PAGE?.pass();
    placeScene();
    syncRules();
    routes();
    if (!said) return;
    if (all) X.syncNav();
    X.renderProgress();
    X.renderNew();
    if (routed) keepPlace();
    X.renderCalc();
    watchDrafts();
    syncDownloads();
    syncDocTools();
    if (routed) syncCourseMenu();
    globalThis.GZ_MODS?.pass();
    if (routed) { X.syncTodo(); X.syncCardTasks(); }
    X.syncWidgets();
    if (routed) X.syncRemind();
    X.syncSyl();
    X.syncInsights(); // course tabs ride on it (content-ultra.js)
  };
  // Throttle, not debounce: Ultra never stops mutating (ripples, popper repositioning), and a
  // debounce that restarts on every record would put the sweep off indefinitely.
  const schedule = (records) => {
    // Cut off by a reload of Glaze: stop watching, and every GZ_CTX.on() feature stops too.
    if (!chrome.runtime?.id) { observer?.disconnect(); observer = null; return; }
    if (!ultra && liftable.size && records.some((r) => r.type === 'childList' && Array.prototype.some.call(r.removedNodes || [], (n) => n.nodeType === 1))) {
      for (const e of liftable.keys()) if (!e.isConnected || (e.ownerDocument && e.ownerDocument !== document)) liftable.delete(e);
    }
    // A course tab's hidden frame: no sweep until it is shown (GZ_CTX scene), then one full pass.
    if (hid()) { dirty.clear(); touched.clear(); full = true; return; }
    // Keep native-parent removals for remount/teardown; ignore owned UI internals.
    records = records.filter((r) => !globalThis.GZ_LIGHT?.owns(r) && !r.target.closest?.('.gz-game,.gz-game-dialog,.gz-game-world') && !(ultra && r.target.closest?.('[id^="gz-"]')));
    if (!records.length) return;
    X.lift(records);
    const added = [];
    for (const r of records) {
      if (ultra && r.attributeName === 'aria-checked') {
        if (r.oldValue !== 'true' && r.target.getAttribute('aria-checked') === 'true' && Date.now() <= (reviewing.get(r.target) || 0)) { reviewing.delete(r.target); celebrate(r.target); }
        // A circle that changes changes its item's due-date chip.
        const item = r.target.closest('.content-list-item');
        if (item) { dirty.add(item); reshaped = true; }
        continue;
      }
      if (r.type === 'attributes') { touched.add(r.target); continue; }
      const ripple = r.target.classList?.contains('MuiTouchRipple-root');
      let textChanged = false;
      for (const nodes of [r.addedNodes, r.removedNodes]) for (const n of nodes || []) {
        if (n.nodeType === 3) textChanged = true;
        if (n.nodeType !== 1) continue;
        if (nodes === r.addedNodes) { dirty.add(n); added.push(n); }
        if (!ripple && !(n.isConnected && n.matches?.(OWN))) reshaped = true;
      }
      if (textChanged && !ripple && !r.target.closest?.(OWN)) {
        touched.add(r.target);
        if (r.target.closest?.(TEXT_PARTS)) reshaped = true;
      }
    }
    if (ultra && added.length) X.gate(added); // native additions may need first-paint nav discovery
    // Too many separate subtrees to be worth tracking: one full pass is cheaper.
    if (dirty.size + touched.size > 500) { dirty.clear(); touched.clear(); full = true; }
    if (!timer) timer = setTimeout(flush, 150);
  };
  // What can add or drop Glaze's parts: a page element put in or taken out. Not text, a ripple, or Glaze's own part moved.
  const OWN = '[id^="gz-"], [class^="gz-"], [class*=" gz-"]';
  const TEXT_PARTS = 'article[id^="course-list-course-"], bb-recent-courses-view, .base-grades-course-tile, course-page-header, [class*="readcrumb"], .stream-item-container, .ic-DashboardCard';
  const startSweep = () => {
    if (observer) return;
    if (ultra) X.gate(document.body); // what Ultra drew before the observer
    sweepAll();
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style', 'aria-checked'] });
    if (window.top === window && !X.planner()) dueWeek();
    X.lift();
    recordCourses();
    if (!ultra) X.paintCourses();
    syncRules();
    routes();
    if (!words()) { wordsLate = true; return; }
    tagExtras([document.body]);
    watchDrafts();
    syncCourseMenu();
    X.syncNav();
    if (!ultra) X.renderProgress();
  };
  const clearTags = (names) => { for (const a of names) for (const e of document.querySelectorAll(`[${a}]`)) e.removeAttribute(a); };
  const stopSweep = () => {
    observer?.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = 0;
    clearTimeout(tailTimer);
    tailTimer = 0; tail = []; fullEnd = tailAt = 0;
    dirty.clear();
    touched.clear();
    full = deferred = false;
    X.stop();
    globalThis.GZ_MOODLE_PAGE?.paint();
    clearTags(ultra ? TAGS : [...TAGS, 'data-gz-course-color']);
    liftable.clear();
    if (!ultra) for (const e of document.querySelectorAll('[style*="--gz-course-raw"]')) { e.style.removeProperty('--gz-course-raw'); if (!e.style.length) e.removeAttribute('style'); } // Canvas's course colors
  };

  // What a hidden tab put off, as it is shown.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !observer || hid()) return;
    if ((deferred || full) && !timer) timer = setTimeout(flush);
    tailLater();
  });

  // ---- hover fills ------------------------------------------------------------------------------
  // Ultra hard-codes some hover and focus fills (#fff, #f0f0f0, #e5e5e5) that exist only while
  // hovered, so the sweep never sees them. The first time the pointer reaches an element, it and
  // its nearest ancestors (all :hover too) are checked once; theme.css recolors the tagged ones.
  // Focus only puts :focus on the target, so focus checks the target alone, in its own set.
  let hoverSeen = new WeakSet();
  let focusSeen = new WeakSet();
  // A light fill on something you can click is a hover fill. On anything else it is resting paper
  // the sweep missed: Ultra's JSS rewrites rule values in place, which no mutation reports.
  const CLICKABLE = 'a, button, label, summary, tr, li, [tabindex], [role=button], [role=link], [role=row], [role=option], [role=menuitem], [role=tab], [role=treeitem]';
  const checkHover = (e) => {
    if (!darkTheme || !observer) return;
    const focus = e.type === 'focusin';
    const seen = focus ? focusSeen : hoverSeen;
    // Canvas: InstUI's icon buttons are mostly <svg>, so the pointer lands on a path, not an HTMLElement, and the
    // walk below stopped before it reached the button whose fill lights up. Start at the svg's parent instead.
    let start = e.target;
    if (!ultra && start instanceof SVGElement) start = start.closest('svg')?.parentElement;
    for (let el = start, i = 0; el instanceof HTMLElement && i < (focus ? 1 : 6); el = el.parentElement, i++) {
      if (seen.has(el)) continue;
      seen.add(el);
      // Canvas eases its hover fills in (a roster row, InstUI's buttons), so at pointerover the fill read is still
      // the resting one, and the row was marked seen without its light fill ever being tagged. Judge it once the
      // transition lands instead; if it is cut short (the pointer left), the next contact looks again.
      if (!ultra) {
        const easing = el.getAnimations().filter((a) => a.transitionProperty?.startsWith('background'));
        if (easing.length) {
          Promise.all(easing.map((a) => a.finished)).then(() => (darkTheme && observer && el.isConnected && el.matches(focus ? ':focus' : ':hover') ? judgeHover(el) : seen.delete(el)), () => seen.delete(el));
          continue;
        }
      }
      judgeHover(el);
    }
  };
  const judgeHover = (el) => {
    const cs = getComputedStyle(el);
    const bg = C.parse(cs.backgroundColor);
    if (!bg || bg.a < 0.5 || C.saturated(bg) || C.brightness(bg) <= 0.4) return;
    if (el.matches(CLICKABLE) || cs.cursor === 'pointer') el.setAttribute('data-gz-hover', '');
    else if (cs.backgroundImage === 'none') el.setAttribute('data-gz-light', '');
  };
  document.addEventListener('pointerover', checkHover, { capture: true, passive: true });
  document.addEventListener('focusin', checkHover, true);

  // ---- tooltips and hints -------------------------------------------------------------------
  // Two sources, one themed tooltip:
  // - titles: Ultra's icon buttons lean on the browser's title tooltip (unthemed, a second late).
  //   While the pointer or focus is on one, its title moves into the tooltip (and into aria-label
  //   when it was the element's only name), and goes back the moment it leaves.
  // - hints, worked out at hover time: what a date means ("Due in 2 days"), a grade as a share,
  //   the full text of anything Ultra cut off with an ellipsis.
  // Where Ultra shows a tooltip of its own, Glaze's stands down.
  // Canvas: the same, with its own words. Its titles are icon buttons' names too, but many only repeat a link's text
  // (a module item's title), and those are left to the browser unless the text is cut short. Where Canvas draws a
  // tooltip itself, Glaze's stands down: jQuery UI's (.ui-tooltip, over [data-tooltip], whose title is left to it),
  // InstUI's ([role=tooltip], there at no size until shown) and the older pages' CSS ones (.tooltip_wrap, always
  // there, made visible on hover). Hints read Canvas's dates (GZ_PAGE.canvasDate, or a <time>'s own) and scores
  // (canvasScore), from the text a reader sees: not its screen-reader copy. A hint at or inside a titled element
  // wins over the title, which on Canvas mostly repeats the text (a <time>'s, the Grades page's score cell's).
  const ULTRA_TIP = `.MuiTooltip-popper, .tooltip.opened, span.enhanced-tooltip, .ms-Tooltip, [role="tooltip"]:not(.gz-tip)${ultra ? '' : ', .ui-tooltip, .tooltip_wrap'}`;
  const SR_ONLY = '.screenreader-only, [class*="screenReaderContent"]';
  const textOf = (el) => {
    if (ultra || !el.querySelector(SR_ONLY)) return el.textContent;
    const c = el.cloneNode(true);
    for (const s of c.querySelectorAll(SR_ONLY)) s.remove();
    return c.textContent;
  };
  const CANVAS_DUE_AT = '.assignment-date-due, .due_date_display, #grades_summary td.due';
  let tip = null;
  let tipFor = null;
  let tipTimer = 0;
  const hideTip = () => {
    clearTimeout(tipTimer);
    if (tipFor?.dataset.gzTitle) {
      tipFor.setAttribute('title', tipFor.dataset.gzTitle);
      delete tipFor.dataset.gzTitle;
      if (tipFor.dataset.gzAria) { tipFor.removeAttribute('aria-label'); delete tipFor.dataset.gzAria; }
    }
    tipFor = null;
    tip?.remove();
    tip = null;
  };
  const ultraTipShown = () => [...document.querySelectorAll(ULTRA_TIP)].some((t) => t.offsetWidth > 0 && (ultra || t.checkVisibility({ visibilityProperty: true })));
  const showTip = (el, { title, sub }) => {
    if (!el.isConnected || ultraTipShown()) { if (!ultra) hideTip(); return; }
    tip = document.createElement('div');
    tip.className = 'gz-tip';
    tip.setAttribute('role', 'tooltip');
    tip.textContent = title;
    if (sub) {
      const s2 = document.createElement('span');
      s2.className = 'gz-tip-sub';
      s2.textContent = sub;
      tip.append(s2);
    }
    document.body.append(tip);
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    let top = r.top - t.height - 8;
    const below = top < 4;
    if (below) top = r.bottom + 8;
    tip.style.top = `${top}px`;
    tip.style.left = `${Math.min(Math.max(4, r.left + r.width / 2 - t.width / 2), innerWidth - t.width - 4)}px`;
    tip.dataset.side = below ? 'bottom' : 'top';
  };
  const squash = (t) => t.replace(/\s+/g, ' ').trim();
  // The nearest of the target and three ancestors that has something worth saying.
  const hintFor = (target) => {
    for (let el = target, i = 0; el instanceof HTMLElement && i < 4; el = el.parentElement, i++) {
      if (el.matches('.readonly-pill, .wrapping-input-style.pill-style')) {
        const got = el.querySelector('.js-pill-grade')?.textContent;
        const max = el.querySelector('.pill-points-possible')?.textContent;
        const sc = GZ_PAGE.score(got, max);
        if (sc) return [el, { title: t('{got} of {n} points', { got: parseFloat(got), n: parseFloat(max) }), sub: GZ_I18N.pct(Math.round(sc.ratio * 100), locale()) }];
      }
      // InstUI cuts some titles (the To Do sidebar's) in script, so the rest isn't on the page: its link's label has it.
      // Pointed at, or the link focused from the keyboard.
      const cut = !ultra && (el.matches('[data-cid="TruncateText"]') ? el : el.matches('a[aria-label]') && el.querySelector('[data-cid="TruncateText"]'));
      if (cut) {
        const full = GZ_PAGE.uncut(cut.textContent, cut.closest('a[aria-label]')?.getAttribute('aria-label'));
        if (full) return [cut, { title: full.slice(0, 300) }];
      }
      if (!ultra && el.matches('.score_holder > .tooltip, .score-display')) {
        const sc = GZ_PAGE.canvasScore(el.textContent);
        if (sc?.max) return [el, { title: t('{got} of {n} points', { got: sc.got, n: sc.max }), sub: GZ_I18N.pct(Math.round(sc.ratio * 100), locale()) }];
      }
      // Month-view chips are always cut short: the whole title, and when it is due.
      if (el.matches('.fc-event')) return [el, { title: squash(el.querySelector('.fc-title')?.textContent || el.textContent) }];
      const text = el.childElementCount <= 3 ? squash(textOf(el)) : '';
      if (text.length && text.length < 120) {
        const loc = locale();
        const now = new Date();
        const isDue = (ultra ? dueLabelled(el) : !!el.closest(CANVAS_DUE_AT)) || (/^en\b/i.test(loc) && /\bdue\b/i.test(text));
        const at = ultra ? text : el.matches('time[datetime]') ? new Date(el.dateTime) : GZ_PAGE.canvasDate(text, loc, now);
        const w = GZ_PAGE.when(at, now, loc, isDue);
        if (w) return [el, w];
      }
      if (text && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow === 'ellipsis') {
        return [el, { title: text.slice(0, 300) }];
      }
    }
    return null;
  };
  const onTip = (e) => {
    if (!settings.look.tooltips || !observer || !(e.target instanceof HTMLElement)) return;
    let titled = e.target.closest('[title], [data-gz-title]');
    if (titled && titled === tipFor) return;
    if (!ultra && titled?.matches('[data-tooltip]')) return hideTip();
    let hinted = settings.look.hints && (!titled || !ultra) ? hintFor(e.target) : null;
    if (hinted && titled && !titled.contains(hinted[0])) hinted = null;
    if (hinted && hinted[0] === tipFor) return;
    // Canvas: a title that only repeats the text beside it, uncut.
    if (!ultra && titled && !hinted && !titled.closest('#header') && squash(textOf(titled)) === squash(titled.getAttribute('title') || '') && titled.scrollWidth <= titled.clientWidth + 1) titled = null;
    hideTip();
    const title = titled?.getAttribute('title'), text = title?.trim();
    if (titled && !text && !hinted) return;
    if (text) {
      tipFor = titled;
      titled.dataset.gzTitle = title;
      titled.removeAttribute('title');
      if (!titled.hasAttribute('aria-label') && !titled.textContent.trim()) { titled.setAttribute('aria-label', text); titled.dataset.gzAria = '1'; }
    }
    if (hinted) {
      tipFor ||= hinted[0];
      tipTimer = setTimeout(() => showTip(hinted[0], hinted[1]), e.type === 'focusin' ? 150 : 450);
    } else if (text) tipTimer = setTimeout(() => showTip(titled, { title: text }), e.type === 'focusin' ? 150 : 350);
  };
  document.addEventListener('pointerover', onTip, true);
  document.addEventListener('focusin', onTip, true);
  document.addEventListener('pointerout', (e) => { if (!e.relatedTarget) hideTip(); }, true);
  document.addEventListener('focusout', (e) => { if (e.target === tipFor) hideTip(); }, true);
  for (const ev of ['pointerdown', 'scroll', 'wheel']) document.addEventListener(ev, hideTip, { capture: true, passive: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); }, true);

  // ---- folder previews (Extras) ----------------------------------------------------------------
  // Hovering a collapsed folder lists what is inside (courses/page/previews.js). What it shares with Download all and
  // the rest of this script is here: the course, a folder's toggle, and Canvas's lists, kept for a minute.
  const courseId = () => location.pathname.match(/\/ultra\/courses\/(_\d+_\d+)\//)?.[1];
  // A folder's or learning module's own fold toggle, by the id Ultra gives it in every language; null for
  // anything else (an Ultra document is a folder to the API, but has none).
  const toggleOf = (item) => item?.querySelector(`[id="folder-title-${item.dataset.contentId}"], [id="learning-module-title-${item.dataset.contentId}"]`);
  // What a folder or module holds, shown when the pointer rests on its row: courses/page/previews.js (Canvas's lists are
  // content-canvas.js'), loaded the first time it does (or, on Canvas, focus reaches one), then handed that event if
  // the row is still where it was.
  const PEEK_AT = ultra ? '.content-list-item[data-content-id]' : '.context_module .expand_module_link, a[href*="/files/folder/"]';
  const peekIn = (e) => {
    if (globalThis.GZ_PEEK || !settings.enhance.previews || !observer || !(e.target instanceof Element)) return;
    const { target, type } = e;
    if (!(ultra ? courseId() : canvasCourseId()) || !target.closest(PEEK_AT)) return;
    need('courses/page/previews.js', () => globalThis.GZ_PEEK).then(() => { if (observer && settings.enhance.previews && (type === 'focusin' ? document.activeElement === target : target.matches(':hover'))) GZ_PEEK.on({ target, type }); }, () => {});
  };
  document.addEventListener('pointerover', peekIn, { capture: true, passive: true });
  document.addEventListener('focusin', (e) => { if (!ultra) peekIn(e); }, true);

  // ---- course progress (Extras) ---------------------------------------------------------------
  // One bar above a course's outline (Ultra) or Modules list (Canvas) adding up what is done there (X.renderProgress).
  // The bar, drawn before `before` (the list it adds up), or brought up to date.
  const drawProgress = (old, done, total, before) => {
    const key = `${done}/${total} ${locale()}`;
    if (old?.dataset.v === key && old.isConnected) return;
    const bar = old || document.createElement('div');
    bar.id = 'gz-progress';
    bar.dataset.v = key;
    const pct = Math.round((done / total) * 100);
    bar.style.setProperty('--gz-pct', `${pct}%`);
    bar.replaceChildren();
    const label = document.createElement('span');
    label.textContent = t('Course progress: {done} of {n} items complete', { done, n: total });
    const num = document.createElement('b');
    num.textContent = GZ_I18N.pct(pct, locale());
    const track = document.createElement('i');
    bar.append(label, num, track);
    if (!old) before.before(bar);
  };

  // ---- new grades (Extras) --------------------------------------------------------------------
  // "New" on what was graded or added since it was last looked at, and counts on course cards (X.renderNew).
  // Counts are real link-like pills: on a card, first in the course name (where an ellipsis can't cut
  // it), opening that course's gradebook at the first new grade ('grades') or its outline at the newest
  // item ('items'); on a closed folder in the outline, after its title, unfolding it down to its newest
  // item ('inside'). A new item's own "New" ('item') is a plain label. Clicks are taken in the capture
  // phase so the card or row around a pill (itself a link or a toggle) doesn't act instead.
  const KIND = { grades: '{n} new grades: open the gradebook', items: '{n} new items: open the course', inside: '{n} new items: show them' };
  const gradeCounts = new Map();
  const gradeMoment = (cid, n, el) => {
    if (!Number.isFinite(n)) return;
    const was = gradeCounts.get(cid);
    gradeCounts.set(cid, n);
    if (was !== undefined && n > was) moment('grade', el);
  };
  const cardBadge = (el, cid, count, kind = 'grades') => {
    let pill = el.querySelector(`:scope > .gz-new[data-kind="${kind}"]`);
    if (!count) { if (kind === 'grades') gradeMoment(cid, count, el); return pill?.remove(); }
    if (!pill) {
      pill = Object.assign(document.createElement('span'), { className: 'gz-new' });
      pill.dataset.kind = kind;
      if (kind === 'item' || kind === 'inside') el.append(pill);
      else el.insertBefore(pill, (kind === 'items' && el.querySelector(':scope > .gz-new')?.nextSibling) || el.firstChild);
      if (KIND[kind]) { pill.tabIndex = 0; pill.setAttribute('role', 'link'); }
    }
    const label = kind === 'item' ? t('New') : t(kind === 'items' ? '{n} new items' : '{n} new', { n: count });
    if (pill.textContent !== label) {
      pill.textContent = label;
      if (KIND[kind]) pill.setAttribute('aria-label', t(KIND[kind], { n: count }));
    }
    pill.dataset.cid = cid;
    if (kind === 'grades') gradeMoment(cid, count, pill);
  };
  // Ultra's pills (X.openNew), registered here on every site so they still come before the other listeners.
  for (const ev of ['click', 'keydown', 'pointerdown', 'mousedown']) document.addEventListener(ev, (e) => X.openNew(e), true);

  // ---- new content (Extras) -------------------------------------------------------------------
  // The course cards on screen, whose counts are asked for.
  const inView = new Set();
  const cardsInView = new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) inView.add(e.target); else inView.delete(e.target);
    X.renderNew();
  });

  // ---- your place in a course (Extras) --------------------------------------------------------
  // Canvas: how far down a course's Modules list,
  // and the item opened last. Put back when you return: navigation/page/place.js, loaded where there is a place to keep or put
  // back. Anything you do first (wheel, touch, a key, a click) ends putting it back, so that is watched from the start.
  const ROWS = '.content-list-item[data-content-id]';
  let tapped = null; // { id, at }: the row of your last click
  let acted = 0; // when you last did anything on this page (Canvas: before the list is even there, it ends the restore too)
  let placeAsked = 0; // when the outline or list was first there to put back: anything done after it, while place.js loads, ends that
  const keepPlace = () => {
    if (ultra) return;
    if (globalThis.GZ_PLACE) return GZ_PLACE.sync();
    if (!settings.enhance.place || !solo || !observer) return;
    if (canvasCourseKey() && (new URLSearchParams(location.search).get('module_item_id') || (/^\/courses\/\d+(\/modules)?\/?$/.test(location.pathname) && document.getElementById('context_modules_sortable_container')))) {
      placeAsked ||= Date.now();
      need('navigation/page/place.js', () => globalThis.GZ_PLACE).then(() => GZ_PLACE.sync(), () => {});
    }
  };
  document.addEventListener('click', (e) => { if (e.isTrusted && e.target instanceof Element) tapped = { id: e.target.closest(ROWS)?.dataset.contentId, at: Date.now() }; }, true);
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) document.addEventListener(ev, (e) => { if (!e.isTrusted) return; acted = Date.now(); globalThis.GZ_PLACE?.stop(); }, { capture: true, passive: true });

  // ---- what-if calculator (Extras) -----------------------------------------------------------
  // On a course's gradebook: scores typed for work not graded yet give the overall grade they'd make, and a target what
  // it takes: planner/page/grades.js, asked for by each site's part (X.renderCalc).
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

  // ---- draft backup (Extras) ------------------------------------------------------------------
  // What you write in Ultra's editors, or in Canvas's Inbox compose, is kept on this device until it posts, and offered
  // back when that editor turns up empty again: writer/page/drafts.js (with writer/drafts.js), loaded once such an editor is on
  // the page or written in. An editor written in before it arrives (one paste can be all there is) is taken up when it
  // does, as if just written in; from then on it gets every keydown, input and paste, and the passes (watchDrafts).
  const DRAFT_ED = ultra ? '.ql-editor[contenteditable="true"]' : '#compose-message-modal textarea[data-testid="message-body"]';
  const local = (fn) => { try { fn(chrome.storage.local); } catch { /* extension reloaded under the tab */ } };
  // What a copy needs, read as it is written: the editor can be gone (compose closed, the page changed) before it's kept.
  const draftAt = (ed) => {
    // Values, not elements: Ultra may reuse the editor and its wrapper for another post before the copy is made.
    // Ultra: the nearest Blackboard id above the editor (a reply's post, say).
    const m = ed.closest('#compose-message-modal'), BBID = /_\d+_\d+/;
    let near = '';
    for (let p = ultra && ed.parentElement, i = 0; p && !near && i < 15; p = p.parentElement, i++) {
      for (const a of p.attributes) if ((a.name === 'id' || a.name === 'message-id' || a.name.startsWith('data-')) && BBID.test(a.value)) { near = a.value.match(BBID)[0]; break; }
    }
    return { ed, id: ed.id, near, path: location.pathname, at: Date.now(), text: ultra ? ed.textContent : ed.value, html: ultra ? ed.innerHTML : ed.value,
      subject: m?.querySelector('input[data-testid="subject-input"]')?.value, name: m?.querySelector('input[data-testid="course-select-modal"]')?.value,
      to: [...(m?.querySelectorAll('[data-testid="address-book-tag"]') || [])].map((e) => e.id) };
  };
  const draftsWaiting = new Map(); // editor -> what was read from it last
  // Read again; an editor Ultra has put to another post (other ids or page) keeps what it held for the last one too.
  const draftsOld = [];
  const draftWait = (ed) => {
    const was = draftsWaiting.get(ed), now = draftAt(ed);
    if (was && (was.id !== now.id || was.near !== now.near || was.path !== now.path)) draftsOld.push(was);
    draftsWaiting.set(ed, now);
  };
  const draftsIn = () => need('writer/drafts.js', () => globalThis.GZ_DRAFTS).then(() => need('writer/page/drafts.js', () => globalThis.GZ_DRAFT_UI)).then(() => {
    const eds = [...draftsOld.splice(0), ...draftsWaiting.values()];
    draftsWaiting.clear();
    for (const at of eds) GZ_DRAFT_UI.take(at);
    if (observer) watchDrafts();
  }, () => { draftsWaiting.clear(); draftsOld.length = 0; });
  for (const ev of ['keydown', 'input', 'paste']) document.addEventListener(ev, (e) => {
    if (globalThis.GZ_DRAFT_UI) return GZ_DRAFT_UI.write(e);
    if ((!ultra && e.type !== 'input') || !settings.enhance.drafts || !observer || !(e.target instanceof Element)) return;
    const ed = e.target.closest(DRAFT_ED);
    if (ed) { draftWait(ed); draftsIn(); } else if (!ultra && e.target.closest('#compose-message-modal')) watchDrafts();
  }, true);
  // Glaze Writer (enhance.writer): Glaze's editor in place of Ultra's and Canvas's editor boxes (writer/page/writer.js), on the
  // same cue or a drawn Canvas RCE.
  const writerIn = () => {
    if (globalThis.GZ_WRITER) GZ_WRITER.pass();
    else if (settings.enhance.writer && observer && document.querySelector(ultra ? DRAFT_ED : `textarea[data-rich_text],${DRAFT_ED}`)) need('writer/page/writer.js', () => globalThis.GZ_WRITER).then(() => GZ_WRITER.pass(), () => {});
  };
  // Canvas owns RCE recovery and assignment/quiz drafts. Only its plain-text new Inbox compose lacks it.
  const watchDrafts = () => {
    writerIn();
    if (globalThis.GZ_DRAFT_UI) return GZ_DRAFT_UI.watch();
    // Read again each pass while it loads: a paste lands in Quill after its event.
    for (const [ed] of draftsWaiting) if (ed.isConnected) draftWait(ed);
    if (settings.enhance.drafts && (ultra || /^\/conversations\/?$/.test(location.pathname)) && document.querySelector(DRAFT_ED)) draftsIn();
  };
  // Expired copies go; with backup off, all copies go. Top frame only.
  const tidyDrafts = () => {
    if (window.top !== window || !settings.enabled) return;
    const sweep = (s, all) => {
      if (!Object.keys(all || {}).some((k) => k.startsWith('draft:'))) return;
      need('writer/drafts.js', () => globalThis.GZ_DRAFTS).then(() => { if (settings.enabled) GZ_DRAFTS.tidy(s, all, settings.enhance.drafts); }, () => {});
    };
    local((s) => Promise.resolve(s.getKeys?.()).catch(() => null).then((ks) => {
      if (!settings.enabled) return;
      if (ks) return s.get(ks.filter((k) => k.startsWith('draft:')), (all) => sweep(s, all));
      // Without key listing everything is read, local artwork too: at most once a day, so old copies still go.
      s.get('draftsSwept', (r) => { if (settings.enabled && !(r?.draftsSwept > Date.now() - 864e5)) { s.set({ draftsSwept: Date.now() }); s.get(null, (all) => sweep(s, all)); } });
    }).catch(() => {}));
  };

  // ---- download all (Extras) -------------------------------------------------------------------
  // A button on each folder and learning module in course content saves the files inside as one zip:
  // courses/page/download.js, loaded on a course page that has one (Ultra) or a course's modules (Canvas) while the
  // switch is on. The previews' pass rides along.
  const dlHere = () => settings.enhance.download && (ultra ? !!courseId() && !!document.querySelector('.content-list-item [id^="folder-title-"], .content-list-item [id^="learning-module-title-"]')
    : typeof chrome.runtime.connect === 'function' && !!canvasCourseId() && /^\/courses\/\d+(?:\/modules)?\/?$/.test(location.pathname));
  const syncDownloads = () => {
    globalThis.GZ_PEEK?.sync();
    if (dlHere()) need('courses/page/download.js', () => globalThis.GZ_DOWNLOAD).then(() => { if (observer && dlHere()) GZ_DOWNLOAD.sync(); }, () => {});
    else globalThis.GZ_DOWNLOAD?.sync();
  };

  // ---- document buttons (Extras) ---------------------------------------------------------------
  // Reading controls and file previews load on demand: Ultra attachments, a document with reading tools on, or Canvas
  // file links. courses/page/docs.js delegates the viewers and keeps reading controls in the top frame.
  const PREVIEWS = ultra ? '#site-wrap :is(.js-file-viewer-inline-preview, [class*="fileViewerContainer"]) iframe:not(.gz-pv)' : '#doc_preview iframe, #file-preview-iframe, iframe.ef-file-preview-frame:not(.annotated-document-submission), .file_preview iframe';
  const DOC = ultra ? '#site-wrap .document-content-root' : '#wiki_page_show .show-content, #assignment_show .description';
  const ICONS = { dark: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z', focus: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', paint: 'M12 3.5c3.4 4 6 7 6 10.2a6 6 0 0 1-12 0c0-3.2 2.6-6.2 6-10.2z' };
  const docButton = (key, label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.gz = key;
    b.title = label; // its name too: an aria-label as well made screen readers say it twice
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(svg.namespaceURI, 'path');
    p.setAttribute('d', ICONS[key]);
    svg.append(p);
    b.append(svg);
    b.addEventListener('click', onClick);
    return b;
  };
  let darkSave = 0;
  const setDark = (v) => {
    const save = ++darkSave;
    settings = { ...settings, enhance: { ...settings.enhance, docPages: v } };
    setAttr('data-gz-enhance-docPages', v);
    syncDocTools();
    // Only this field, on what is stored: this tab's copy has every default filled in.
    try { chrome.storage.sync.get('enhance', (r) => chrome.runtime.lastError || save !== darkSave || chrome.storage.sync.set({ enhance: { ...r.enhance, docPages: v } })); } catch { /* extension reloaded under the tab */ }
  };
  const syncDocTools = () => {
    // Read-only review is independently lazy, including when the reading tools are off.
    if (observer && /\/(?:student-submission-view|submissions\/\d+)\/?$/.test(location.pathname)) need('courses/page/docreview.js', () => globalThis.GZ_DOCREVIEW).then(() => GZ_DOCREVIEW.sync(!!observer), () => {});
    else globalThis.GZ_DOCREVIEW?.sync(false);
    globalThis.GZ_KEYS?.sync();
    if (globalThis.GZ_DOCS) return GZ_DOCS.sync();
    if (observer && ((ultra && document.querySelector(`${PREVIEWS},[data-bbtype="attachment"][data-bbfile]`)) || (solo && settings.enhance.toggles && document.querySelector(`${DOC}, ${PREVIEWS}`))
      || (solo && !ultra && !moodle && settings.enhance.bbPreviews && document.querySelector(`${PREVIEWS},.attachment,.instructure_file_link,[data-api-returntype="File"]`)))) {
      need('courses/page/docs.js', () => globalThis.GZ_DOCS).then(() => GZ_DOCS.sync(), () => {});
    }
  };
  // Reading focus gets Escape before the site.
  addEventListener('keydown', (e) => globalThis.GZ_DOCS?.esc(e), true);

  // ---- keyboard shortcuts (Extras) ------------------------------------------------------------
  // "g" then a letter goes somewhere, "/" searches, "?" lists them: navigation/page/keys.js, loaded on the first key that
  // starts one while the switch is on, then handed every key. Top frame only.
  const typing = (el) => el instanceof Element && (el.isContentEditable || !!el.closest('input, textarea, select, #gz-stream-settings, [contenteditable]:not([contenteditable="false"])'));
  // Whether a key is one for the shortcuts: switched on, no modifier, not typing or composing, not in a menu, list, grid or tree
  // (type-ahead: a dialog too on Canvas and Moodle, but Ultra's courses are dialogs), and on Canvas and Moodle not repeated, not
  // already taken, not on a page or in a widget that has keys of its own (keys.js asks this too, and Moodle's pages).
  const keyOn = (e) => !!chrome.runtime?.id && !!settings.enhance.keys && !!observer && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && e.keyCode !== 229
    && !(e.path || e.composedPath?.() || [e.target]).some((el) => typing(el) || el?.closest?.(`${ultra ? '' : '[role="dialog"]:not(#gz-keys), '}[role="menu"], [role="menubar"], [role="listbox"], [role="grid"], [role="tree"], [role="combobox"]`)) && (ultra || !(e.defaultPrevented || e.repeat || !(moodle || GZ_PAGE.canvasKeys(location.pathname))));
  let keysWaiting = null; // the keys pressed while keys.js loads, as they were: handed over in order when it's in
  if (solo) {
    document.addEventListener('keydown', (e) => {
      if (!chrome.runtime?.id) return;
      if (globalThis.GZ_KEYS) return GZ_KEYS.key(e);
      const was = { key: e.key, target: e.target, path: e.composedPath?.(), isComposing: e.isComposing, keyCode: e.keyCode, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, defaultPrevented: e.defaultPrevented, repeat: e.repeat, at: Date.now(), preventDefault() {}, stopImmediatePropagation() {} };
      if (keysWaiting) {
        // What keys.js does at once with a "?" (Ultra's list; Canvas's g then ?, so Canvas's own help stays shut),
        // which can't wait for the file.
        const prev = keysWaiting.findLast((k) => k.key !== 'Shift');
        if (e.key === '?' && keyOn(e) && (ultra || (prev?.key === 'g' && was.at - prev.at < 1200))) { e.preventDefault(); if (!ultra) e.stopImmediatePropagation(); }
        keysWaiting.push(was);
        return;
      }
      if (!keyOn(e) || !(e.key === 'g' || (ultra && (e.key === '/' || e.key === '?')))) return;
      if (ultra && e.key === '?') e.preventDefault();
      keysWaiting = [was];
      need('navigation/page/keys.js', () => globalThis.GZ_KEYS).then(() => { for (const k of keysWaiting) GZ_KEYS.key(k); }, () => {}).finally(() => { keysWaiting = null; });
    }, true);
  }

  // ---- command palette (Extras; Canvas too) --------------------------------------------------
  // Ctrl+K (⌘K on a Mac) opens one search over the site's pages, your courses, this course and Glaze's own switches:
  // navigation/page/palette.js, loaded the first time. Never while typing (Ultra's editor uses Ctrl+K for links), top frame only.
  let cmdWanted = null; // while palette.js loads: open it when it's in? Each press meanwhile turns that over.
  // The key's turn, here or from the page around a course tab on screen (navigation/page/coursetabs.js).
  const askCmd = () => {
    if (globalThis.GZ_CMD?.isOpen()) GZ_CMD.close();
    else if (cmdWanted !== null) cmdWanted = !cmdWanted;
    else { cmdWanted = true; need('navigation/page/palette.js', () => globalThis.GZ_CMD).then(() => { if (cmdWanted && chrome.runtime?.id && observer && settings.enhance.palette) GZ_CMD.open(); }, () => {}).finally(() => { cmdWanted = null; }); }
  };
  if (solo) {
    document.addEventListener('keydown', (e) => {
      if (!chrome.runtime?.id || e.key?.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !settings.enhance.palette || !observer) return;
      // Stopped, as when opening: the search box (focused, now gone) would otherwise answer it with no palette left.
      if (globalThis.GZ_CMD?.isOpen() || cmdWanted !== null) { e.preventDefault(); e.stopPropagation(); askCmd(); return; }
      if (typing(e.target)) return;
      if (!ultra && e.target.closest?.('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (!globalThis.GZ_CTABS?.palette?.()) askCmd();
    }, true);
  }

  // ---- footer ---------------------------------------------------------------------------------
  // Full-width, top frame only, last in the page. theme.css shrinks the app by --gz-footer-h: the bar sits
  // below everything, not over it.
  // Not before the site's sheet: unstyled, it sat after the page, then jumped into view.
  let footerWait = null;
  const syncFooter = () => {
    const want = links.length && settings.footer && window.top === window && observer;
    const have = document.getElementById('gz-footer');
    if (want && !have && !links[0].sheet) {
      const l = links[0];
      if (footerWait !== l) { footerWait = l; l.addEventListener('load', () => { if (footerWait === l) footerWait = null; syncFooter(); }, { once: true }); }
    } else if (want && !have) {
      const f = document.createElement('footer');
      f.id = 'gz-footer';
      const a = document.createElement('a');
      a.href = 'https://github.com/frostdev-ops/glaze';
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Glaze';
      f.appendChild(a);
      document.body.appendChild(f);
    } else if (!want && have) have.remove();
  };

  // ---- animated background -----------------------
  const sceneFrame = solo || location.protocol !== 'https:';
  let scene = null, sceneCanvas = null, sceneFile = '';
  const sceneLoad = {};
  let sceneLoadId = 0, sceneShown = 0;
  let sceneFailed = false, sceneRetry = null, scenePending = null;
  let sceneBad = '';
  const partsOf = () => globalThis.GZ_CTX?.parts() ?? null;
  const bgKind = () => globalThis.GZ_XPARTS_PAGE?.bgKind(partsOf()?.bg) || worn.bg.kind;
  const sceneKind = () => { const k = bgKind(), b = partsOf()?.bg; return k === 'scene' || (k === 'shader' ? !!b?.shader?.src : k === 'media' ? !!b?.media : k === 'layers' && !!b?.layers?.length); };
  const sceneModule = () => (bgKind() === 'media' ? 'looks/scene-media.js' : 'looks/scene.js');
  const sceneSig = () => JSON.stringify([bgKind(), worn.bg.scene, partsOf()?.bg]);
  let modBg = null;
  // A course tab's frame wearing the page's background shows the page's through it (looks/scene-host.js through).
  let bgSig = '', thru = false;
  const syncThrough = () => {
    if (!tabFrame) {
      setAttr('data-gz-bg-key', on(settings) && !!links.length && !modBg && !html.hasAttribute('data-gz-bg-failed') && (!sceneKind() || !!scene) && bgSig || false);
      return false;
    }
    const bg = html.getAttribute('data-gz-bg'), H = globalThis.GZ_SCENE_HOST;
    const want = !!bg && bg !== 'solid' && !modBg && on(settings) && !!links.length;
    if (want && !H) need('looks/scene-host.js', () => globalThis.GZ_SCENE_HOST).then(() => { if (globalThis.GZ_SCENE_HOST) syncScene(); }, () => {});
    const now = !!H?.through(want && bgSig, ultra, hid(), syncScene);
    if (now !== thru) { thru = now; html.toggleAttribute('data-gz-through', now); }
    return now;
  };
  const placeScene = () => {
    if (tabFrame) { const was = thru; if (syncThrough() !== was) return syncScene(); }
    const c = modBg || sceneCanvas;
    if (c && globalThis.GZ_SCENE_HOST?.place(c, ultra)) scene?.draw();
  };
  const sceneUnwait = () => { scenePending?.cancel.forEach((f) => f()); scenePending = null; };
  const stopScene = () => {
    clearTimeout(sceneRetry?.timer);
    sceneUnwait(); sceneRetry = null;
    sceneFailed = false;
    scene?.stop();
    scene = null;
    globalThis.GZ_SCENE_HOST?.share(null);
    globalThis.GZ_SCENE_HOST?.clear(sceneCanvas);
    sceneCanvas?.remove();
    sceneCanvas = null;
    if (!tabFrame) syncThrough();
  };
  // Load failures retry after 1 s, 5 s, then every 30 s while shown. Drawing failures get three tries per Look.
  const retryScene = (key, error, recover = true) => {
    console.warn('[Glaze] Background startup failed', error);
    const tries = (sceneRetry?.tries || 0) + 1;
    stopScene();
    sceneFailed = true;
    const retry = sceneRetry = { key, tries, timer: 0 };
    if (!recover && tries >= 3) { sceneBad = key; return; }
    if (!document.hidden && !hid()) retry.timer = setTimeout(() => {
      if (sceneRetry !== retry) return;
      retry.timer = 0; sceneFailed = false; syncScene();
    }, [1000, 5000][tries - 1] || 30000);
  };
  // A startup owns its waits. Abandoned or timed out, it still hears late answers, but keeps no timers.
  const sceneWait = (p, gone, got = sceneAgain) => new Promise((ok, no) => {
    let waiting = true;
    const cancel = () => { waiting = false; clearTimeout(timer); };
    const timer = setTimeout(() => { gone(); cancel(); no(Error('no answer')); }, 10000);
    scenePending.cancel.push(cancel);
    p.then((v) => { if (waiting) { cancel(); ok(v); } else got(v); }, (error) => { gone(); if (waiting) { cancel(); no(error); } });
  });
  const sceneNeed = (file, ready) => {
    if (ready()) return Promise.resolve();
    const p = need(file, ready, false), gone = () => { if (loading.get(file) === p) loading.delete(file); };
    return sceneWait(p, gone);
  };
  // A late answer or a page back on screen can start now; keep its retry count.
  const sceneAgain = () => {
    if (scene && !scenePending) return;
    sceneUnwait(); clearTimeout(sceneRetry?.timer); sceneFailed = false;
    syncScene();
  };
  const sceneOpts = () => {
    const { dim, amount, pace } = GZ_SCENE_LOOK(worn.bg.intensity);
    return {
      kind: bgKind(),
      name: worn.bg.scene,
      x: partsOf(),
      palette,
      ground: palette['--gz-surface-2'],
      colors: GZ_BG_COLORS(worn.bg.colors, palette),
      dim,
      amount,
      speed: pace * ({ off: 0, expressive: 1.6 }[html.getAttribute('data-gz-motion')] ?? 1),
      clock: tabFrame ? globalThis.GZ_SCENE_HOST?.clock() : undefined,
    };
  };
  const syncScene = () => {
    // An extension reload leaves the last frame in place.
    if (!chrome.runtime?.id) return;
    if (syncThrough()) return stopScene();
    const key = sceneSig();
    if (sceneRetry && sceneRetry.key !== key) { clearTimeout(sceneRetry.timer); sceneRetry = null; sceneFailed = false; }
    if (scenePending && scenePending.key !== key) sceneUnwait();
    if (!on(settings) || !links.length || !document.body || (!modBg && (!sceneKind() || !sceneFrame || sceneBad === key))) return stopScene();
    if (hid()) { const retry = sceneRetry; stopScene(); sceneRetry = retry; return; }
    if (document.hidden) { sceneUnwait(); clearTimeout(sceneRetry?.timer); return; }
    if (sceneFailed || scenePending) return;
    const file = sceneModule();
    if (scene && sceneFile !== file) stopScene();
    const wait = bgKind() === 'shader' && !globalThis.GZ_GLSL;
    if (scene && !wait) { try { placeScene(); scene.update(sceneOpts()); GZ_SCENE_HOST.share(scene); if (!tabFrame) syncThrough(); } catch (error) { retryScene(key, error, false); } return; }
    if (!modBg && !sceneLoad[file]) { const p = sceneLoad[file] = import(chrome.runtime.getURL(`${file}?r=${docId}-${++sceneLoadId}`)).catch((error) => { if (sceneLoad[file] === p) delete sceneLoad[file]; throw error; }); }
    const load = !modBg && sceneLoad[file];
    const pending = scenePending = { key, cancel: [] };
    Promise.all([load && sceneWait(load, () => { if (sceneLoad[file] === load) delete sceneLoad[file]; }, () => { if (sceneLoad[file] !== load) { sceneLoad[file] = load; sceneAgain(); } }), sceneNeed('looks/scene-host.js', () => globalThis.GZ_SCENE_HOST), !modBg && wait && sceneNeed('looks/glsl.js', () => globalThis.GZ_GLSL)]).then(([mod]) => {
      if (scenePending !== pending) return;
      if (!on(settings) || !chrome.runtime?.id || !links.length || document.hidden || hid() || key !== sceneSig()) { scenePending = null; return; }
      if (modBg) { scenePending = null; return placeScene(); }
      if (sceneBad === key || (bgKind() === 'shader' && !globalThis.GZ_GLSL)) { scenePending = null; return; }
      if (syncThrough()) return stopScene();
      pending.draw = true;
      if (!scene) {
        sceneCanvas = document.createElement(file === 'looks/scene.js' ? 'canvas' : 'div');
        sceneCanvas.id = 'gz-scene';
        sceneCanvas.setAttribute('aria-hidden', 'true');
        placeScene();
        sceneFile = file;
        // A dropped context gets a new canvas; a minute shown without interruption earns new tries.
        const at = Date.now();
        scene = mod.start(sceneCanvas, () => !!chrome.runtime?.id, (why) => {
          if (why === 'dropped' && Date.now() - Math.max(at, sceneShown) > 60000) sceneRetry = null;
          if (why === 'module' || why === 'dropped') retryScene(sceneSig(), why, why === 'module'); else { sceneBad = sceneSig(); stopScene(); }
        });
      }
      scene.update(sceneOpts());
      GZ_SCENE_HOST.share(scene);
      scenePending = null;
      if (!tabFrame) syncThrough();
    }).catch((error) => { if (scenePending === pending) retryScene(key, error, !pending.draw); });
  };
  document.addEventListener('glaze:parts', () => settings.enabled && links.length ? applySettings() : syncScene());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sceneShown = Date.now(); if (!document.hidden && sceneFailed) sceneAgain(); else syncScene(); });

  // ---- course colors and tint ------------------------------------------------------------------
  // Every course its own color (GZ_COURSE_COLORS), worked out from the course list recordCourses
  // keeps. Inside a course picked in the editor, the palette also leans toward it (GZ_TINT). A
  // course's own pages carry its color slot on the course section; its item pages carry nothing, so
  // the slot is remembered per course id, on this device. flush() re-checks on every page change.
  const courseSlots = {};
  let courseList = {};
  const surfaceCourse = () => chrome.runtime?.id ? GZ_COURSE_COLOR(settings, courseList, ultra ? courseId() : canvasCourseKey()) : '';
  let cc = []; // worked out once per list and picks
  const courseColors = () => { const p = settings.courses.colors; if (cc[0] !== courseList || cc[1] !== p) cc = [courseList, p, GZ_COURSE_COLORS(courseList, p)]; return cc[2]; };
  // Ultra: a slot's own course's pick, by slot.
  const ownPicks = () => {
    const own = {};
    for (const [id, c] of Object.entries(courseColors())) if (c.own && c.picked) own[courseList[id].slot] = c.color;
    return own;
  };
  stored(['courseSlots', 'seenCourses'], (r) => {
    Object.assign(courseSlots, r?.courseSlots);
    courseList = r?.seenCourses || {};
    reapply();
  });
  // Each course's color on the page's own elements of it is the site part's: Ultra's slots, Canvas's breadcrumb and
  // tabs (X.paintCourses).
  const varText = (v) => Object.entries(v).map(([k, x]) => `${k}:${x}`).join(';');
  // The course tinting the page now, as { key, color } (Canvas, Moodle: the course list's color), Ultra's as { key, slot,
  // vars } (X.tintOf), or null.
  const tintOf = () => {
    if (ultra) return X.tintOf();
    const id = canvasCourseKey();
    const color = courseList[id]?.color;
    return color && settings.courses.tint && settings.courses.tinted.includes(id) && chrome.runtime?.id ? { key: `${id};${color}`, color } : null;
  };
  const tintKey = () => tintOf()?.key || null;
  let tinted = null; // the key of the course whose color is painted now
  let palette = GZ_DEFAULTS.colors; // the colors painted, tint included
  // A course given a look of its own wears it on its pages (GZ_COURSE_LOOK); flush() re-checks. Once
  // Glaze is reloaded or updated under the tab, this script is cut off from storage (no runtime id) and
  // would keep switching to looks since removed: it wears none until the page loads again. Nor does one of the
  // student's own this device doesn't keep (looks): the theme, parts and all.
  const lookHere = () => (chrome.runtime?.id && GZ_COURSE_LOOK_ID(settings, ultra ? courseId() : canvasCourseKey(), looks)) || null;
  let looked = null; // the course look painted now
  let looks = []; // the saved and gallery Looks a course can wear (looks/looks.js), read when one does (load)
  let worn = settings; // the settings painted now: the student's, or a course's look over them

  // ---- course menu (Extras) ----------------------------------------------------------------------
  // Ultra's Courses page: each course card gets a small button in its corner that opens a popover with the
  // course's nickname, color, tint and look. That is the editor's course row (options.js renderCourses) written to
  // the same settings.courses keys, so the card and the editor always agree, and every card and page repaints from
  // settings as it does after an edit made there. The popover lives in <body>, not in the card: a press in it can't
  // reach the card (a link) behind it. Ultra only, top frame only; off with the Extras switch (nicknames with it).
  // The popover itself, and the edits it makes, are navigation/page/coursemenu.js, loaded when a button is first pointed at.
  // Nicknames, swapped into Ultra's own text, are content-ultra.js' (X.nickOf, X.syncNames).
  const CARD = 'article[id^="course-list-course-"]';

  // -- the button on each card --
  const menuOn = () => !!observer && settings.enhance.coursemenu && solo && !isPreview;
  const syncCourseMenu = () => {
    const on = menuOn();
    for (const card of document.querySelectorAll(ultra ? CARD : moodle ? '[data-region="course-content"]' : '.ic-DashboardCard')) {
      const cid = ultra ? (card.dataset.courseId || card.id.slice(19)) : canvasCourseKey(moodle ? card.dataset.courseId : card.querySelector('a[href*="/courses/"]')?.getAttribute('href').match(/\/courses\/(\d+)/)?.[1]);
      let b = card.querySelector(':scope > .gz-cm-btn');
      if (b && (!on || b.dataset.cid !== cid || !courseList[cid])) { b.remove(); b = null; }
      if (!on || !courseList[cid]) continue;
      const label = t(moodle ? 'Tint and look for {name}' : 'Colour and look for {name}', { name: X.nickOf(cid) || courseList[cid].name });
      if (!b) {
        // Inside Ultra's card, positioned over its corner (extras.css); document-level capture listeners take
        // its events, below.
        b = docButton('paint', label, () => {});
        b.className = 'gz-cm-btn';
        b.id = `gz-${card.hasAttribute('data-gz-tile-card') ? 'w-' : ''}cm-${cid}`; // gz- ids are skipped by the sweep
        b.dataset.cid = cid;
        b.setAttribute('aria-haspopup', 'dialog');
        b.setAttribute('aria-expanded', String(globalThis.GZ_COURSE_MENU?.cid() === cid));
        card.append(b);
      } else if ((b.dataset.gzTitle ?? b.title) !== label) {
        // While the pointer is on it, its title is in the tooltip and its name an aria-label (onTip).
        if (b.dataset.gzTitle === undefined) b.title = label; else { b.dataset.gzTitle = label; if (b.dataset.gzAria) b.setAttribute('aria-label', label); }
      }
    }
    globalThis.GZ_COURSE_MENU?.sync(on);
    if (ultra) X.syncNames(); else syncCards();
  };
  // Canvas's dashboard cards: courses/page/cards.js.
  const cardUI = (f) => need('courses/page/cards.js', () => globalThis.GZ_CARD_UI).then(() => f(GZ_CARD_UI), () => {});
  const syncCards = () => { if (moodle) globalThis.GZ_MOODLE_PAGE?.paint(); else if (!isPreview && location.pathname === '/') cardUI((m) => m.paint()); };
  // Nothing of the extra left on the page: the theme or the extra is off.
  const unmenu = () => {
    globalThis.GZ_COURSE_MENU?.close(false, true);
    for (const b of document.querySelectorAll('.gz-cm-btn')) b.remove();
    X.unname();
  };

  // The button is taken at the document, in the capture phase, as the cards' counts are (openNew): Ultra's card
  // around it, and what Ultra listens for on the way down, never see a press of it. A press opens or closes
  // the popover on its click (a key press makes one); a key press is left to make it, not repeated here.
  // Pointing at a button, or focusing it, already asks for the popover's file, so it's in by the press.
  const menuUI = () => need('navigation/page/coursemenu.js', () => globalThis.GZ_COURSE_MENU);
  const onMenuButton = (e) => {
    const b = e.target instanceof Element && e.target.closest('.gz-cm-btn');
    if (!b) return;
    if (e.type === 'pointerover' || e.type === 'focusin') return menuUI();
    e.stopPropagation();
    if (e.type === 'pointerdown') e.preventDefault(); // don't blur the nickname before the click commits it
    if (e.type !== 'click') return;
    e.preventDefault();
    // When the file arrives: only if the button is still on the page and the menu still on.
    menuUI().then(() => { if (menuOn() && b.isConnected && b.getClientRects().length) GZ_COURSE_MENU.toggle(b); }, () => {});
  };
  for (const ev of ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'keydown', 'keyup', 'pointerover', 'focusin']) document.addEventListener(ev, onMenuButton, true);
  // ---- settings → <html> ----------------------------------------------------------------------
  // Everything set goes through these two, so clearSettings removes exactly what was set.
  const vars = new Set();
  const attrs = new Set();
  const setVar = (k, v) => { vars.add(k); if (html.style.getPropertyValue(k) !== String(v)) html.style.setProperty(k, v); };
  const setAttr = (k, v) => { attrs.add(k); if (v === false) html.removeAttribute(k); else if (html.getAttribute(k) !== (v === true ? '' : String(v))) html.setAttribute(k, v === true ? '' : v); };

  // sanitize only lets https URLs through, as URL.href (quotes percent-encoded), so the string is
  // safe inside url("…").
  let probed = '';
  const probeImage = (url) => {
    setVar('--gz-bg-image', `url("${url}")`);
    if (url === probed) return;
    probed = url;
    setAttr('data-gz-bg-failed', false);
    const img = new Image();
    img.onerror = () => { if (probed === url && bgKind() === 'image') { setAttr('data-gz-bg-failed', true); syncScene(); } };
    img.src = url;
  };

  // Canvas page changes: every click is a full navigation, so both pages opt in to a cross-document view
  // transition (Chrome 126+, Safari 18.2+): the old page stays up until the new one has painted, then they
  // crossfade (canvas.css, Page transitions). An at-rule can't sit under an attribute selector, so the opt-in is
  // a style element that exists only while motion and entrances are on. A page that is revealed inside a
  // transition is marked, so its own entrances (a second movement) stay off; sticky, because letting go would
  // restart them. Not in a tab's frame: its next page opts in too late.
  let fade = null;
  const syncPageFade = () => {
    const want = !ultra && !tabFrame && links.length && html.getAttribute('data-gz-motion') !== 'off' && !html.hasAttribute('data-gz-no-enter');
    if (want && !fade) {
      fade = document.createElement('style');
      fade.textContent = '@view-transition { navigation: auto; }';
      (document.head || html).appendChild(fade);
    } else if (!want && fade) { fade.remove(); fade = null; }
  };
  if (!ultra) addEventListener('pagereveal', (e) => { if (e.viewTransition) setAttr('data-gz-vt-in', true); });

  const applySettings = () => {
    // A course's own Look brings its own parts (looks/page/lookparts.js read), as the theme brings its.
    if (looked !== (looked = lookHere())) Promise.resolve(looked).then((id) => partsIn(id));
    const s = (worn = looked ? GZ_COURSE_LOOK(settings, ultra ? courseId() : canvasCourseKey(), looks) : settings);
    setVar('--gz-surface-course', surfaceCourse());
    const base = GZ_ACTIVE_COLORS(s, darkMQ.matches);
    for (const [v] of GZ_COLORS) setVar(v, base[v]);
    setAttr('data-gz-raw-courses', !s.courses.harmonize);
    // Course colors and tint read Ultra's color slots (course-color-N, the course list recordCourses keeps):
    // Canvas uses its native color directly for tint; its dashboard/calendar toning stays in canvas.css.
    // `colors` is the palette painted: the base one, tinted inside a picked course.
    let colors = base;
    if (ultra) {
      // A slot's own course's pick colors the slot, so what Glaze can't tell apart (the calendar) agrees.
      const own = ownPicks();
      for (let n = 1; n <= 10; n++) {
        const c = own[n] || s.courses.colors[n];
        if (c) setVar(`--gz-pick-${n}`, c);
        else html.style.removeProperty(`--gz-pick-${n}`);
      }
      // The course color is worked out from the untinted palette set above, then painted over it.
      const on = tintOf();
      const course = on && X.courseColor(on.slot, on.vars);
      tinted = course ? on.key : null;
      colors = course ? GZ_TINT(base, course, s.courses.strength / 100) : base;
      if (course) for (const [v] of GZ_COLORS) setVar(v, colors[v]);
      X.paintCourses();
    } else {
      const on = tintOf();
      tinted = on?.key || null;
      if (on) {
        colors = GZ_TINT(base, on.color, s.courses.strength / 100);
        for (const [v] of GZ_COLORS) setVar(v, colors[v]);
      }
      X.paintCourses();
    }
    const surface = palette['--gz-surface'];
    palette = colors;
    const dark = C.brightness(C.parse(colors['--gz-surface'])) < 0.5;
    accentInk = C.parse(colors['--gz-accent-ink']);
    setVar('color-scheme', dark ? 'dark' : 'light');
    setAttr('data-gz-dark-theme', dark);
    // Look: numbers become vars, choices become attributes theme.css matches on.
    setVar('--gz-radius', `${s.look.radius}px`);
    setVar('--gz-scale', s.look.scale);
    setVar('--gz-leading', s.look.leading);
    setVar('--gz-glass', `${s.look.glass}px`);
    // No blur means no glass: a see-through header without the blur just shows text behind text.
    for (const [key, value] of Object.entries(GZ_SURFACE_VARS(s))) setVar(key, value);
    // Fonts: the stacks are vars; a web font loads into the page once chosen (looks/fonts.js).
    setAttr('data-gz-font', s.look.font);
    setVar('--gz-font', GZ_FONTS.stack(s.look.font));
    setVar('--gz-font-head', s.look.head === 'auto' ? 'inherit' : GZ_FONTS.stack(s.look.head));
    setAttr('data-gz-font-mono', s.look.mono !== 'auto');
    setVar('--gz-font-mono', GZ_FONTS.stack(s.look.mono));
    for (const f of [s.look.font, s.look.head, s.look.mono]) GZ_FONTS.load(f);
    setAttr('data-gz-density', s.look.density);
    setAttr('data-gz-depth', String(s.look.depth));
    X.paintNav(s.nav);
    X.paintTabs();
    // Background: the kind is an attribute, the picture and its dim/blur are vars. An image that
    // fails to load (bad URL, a host's CSP) falls back to the gradient instead of a bare ground.
    const kind = bgKind() === 'image' && !s.bg.image ? 'gradient' : bgKind();
    setAttr('data-gz-bg', kind);
    setAttr('data-gz-scene', kind === 'scene' && s.bg.scene);
    // A scene's gradient fallback (until it draws, or without WebGL) takes its dim from intensity.
    const look = (kind === 'scene' || kind === 'shader' || kind === 'layers' || kind === 'media') && GZ_SCENE_LOOK(s.bg.intensity);
    setVar('--gz-bg-dim', `${look ? Math.round(look.dim * 100) : s.bg.dim}%`);
    setVar('--gz-bg-blur', `${look ? 0 : s.bg.blur}px`);
    GZ_BG_COLORS(s.bg.colors, colors).forEach((c, i) => setVar(`--gz-bg-${i + 1}`, c));
    setVar('--gz-bg-grad', GZ_GRADIENT(s.bg, OKLAB));
    setAttr('data-gz-bg-grain', s.bg.grain);
    if (kind === 'image') probeImage(s.bg.image);
    else setAttr('data-gz-bg-failed', false);
    // The system's reduced-motion setting wins unless opted out.
    const motion = s.motion.followSystem && calmMQ.matches ? 'off' : s.motion.level;
    setAttr('data-gz-motion', motion);
    if (kind === 'aurora') need('looks/scene-host.js', () => globalThis.GZ_SCENE_HOST).then(() => globalThis.GZ_SCENE_HOST?.drift(html), () => {});
    // What the background is made of: a course tab's frame wearing the same shows the page's (syncThrough).
    let h = 2166136261;
    for (const c of JSON.stringify([s.bg, colors, partsOf()?.bg, html.getAttribute('data-gz-motion'), bgKind() === 'aurora' && [s.look.surfaceCustom && s.look.surfaceColor, s.look.surfaceTint, s.look.surfaceTintSource === 'course' && surfaceCourse(), s.look.surfaceFrost]])) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    bgSig = (h >>> 0).toString(36);
    if (settingsKnown && on(s) && motion === 'expressive') need('looks/page/light.js', () => globalThis.GZ_LIGHT).catch(() => {});
    moveParts();
    setAttr('data-gz-no-trans', !s.motion.transitions);
    setAttr('data-gz-no-enter', !s.motion.enter);
    setAttr('data-gz-no-hover', !s.motion.hover);
    syncPageFade();
    setAttr('data-gz-footer', s.footer && window.top === window);
    // Extras: CSS is gated on these; a switch turned on needs one pass over what is already there.
    const was = enhanced;
    enhanced = s.enhance;
    for (const k of Object.keys(s.enhance)) setAttr(`data-gz-enhance-${k}`, s.enhance[k]);
    // Waiting for the page's words: the pass that brings them in draws all of this.
    const said = observer && words();
    if (said && ['scores', 'urgency', 'inline', 'overall'].some((k) => s.enhance[k] && !was[k])) tagExtras([document.body]);
    if (said) { X.renderProgress(); X.renderCalc(); syncDownloads(); syncCourseMenu(); X.syncTodo(); X.syncCardTasks(); X.syncRemind(); X.syncSyl(); X.syncWidgets(); X.syncInsights(); X.syncNav(); }
    if (!s.enhance.newgrades) { clearTags(['data-gz-new']); for (const p of document.querySelectorAll('.gz-new[data-kind="grades"]')) p.remove(); }
    if (!s.enhance.newcontent) for (const p of document.querySelectorAll('.gz-new:not([data-kind="grades"])')) p.remove();
    if (said) X.renderNew();
    if (was.drafts && !s.enhance.drafts) { globalThis.GZ_DRAFT_UI?.drop(true); tidyDrafts(); }
    // Declutter: CSS hides by these.
    for (const k of ['help', 'banner', 'faculty']) setAttr(`data-gz-hide-${k}`, s.declutter[k]);
    for (const [slug] of GZ_TABS) setAttr(`data-gz-hide-tab-${slug}`, s.declutter.tabs.includes(slug));
    if (!s.enhance.keys) globalThis.GZ_KEYS?.off();
    if (!s.enhance.place) globalThis.GZ_PLACE?.stop(true);
    syncFooter();
    // The light/dark tags only apply to a dark theme: re-sweep when that flips.
    if (dark !== darkTheme) {
      darkTheme = dark;
      hoverSeen = new WeakSet();
      focusSeen = new WeakSet();
      if (observer) { clearTags(['data-gz-light', 'data-gz-dark', 'data-gz-hover']); sweepAll(); }
    } else if (dark && surface !== colors['--gz-surface']) relift();
    if (!s.look.tooltips) hideTip();
    if (said) syncDocTools();
    syncScene();
    armFlip();
    coursesSig = courseSig();
  };
  // A new course list (another tab's, or this one's ten-minute read) changes the palette only where this page's course
  // color, tint or a slot's own pick moves; otherwise what names or colors courses is redrawn, and a pass runs the rest.
  let coursesSig = '';
  const courseSig = () => JSON.stringify([surfaceCourse(), tintOf(), ultra && ownPicks()]);
  const coursesIn = () => {
    if (!settings.enabled || !links.length) return;
    if (courseSig() !== coursesSig) return applySettings();
    X.paintCourses();
    X.syncNav();
    reshaped = true;
    if (observer && !timer && !hid()) timer = setTimeout(flush, 150);
  };
  // Scheduled dark's clock loads while a schedule is worn.
  const onSchedule = () => (links.length && worn.auto.on && worn.auto.mode === 'schedule' ? worn.auto : null);
  const armFlip = () => {
    if (onSchedule() || globalThis.GZ_SCHEDULE) need('looks/page/schedule.js', () => globalThis.GZ_SCHEDULE).then(() => GZ_SCHEDULE.arm({ auto: onSchedule, reapply }), () => {});
    // Look rotation and this page's stickers (looks/page/lookx.js) load once one is in use; the Look's pointer brings it too
    // (moveParts).
    if (globalThis.GZ_LOOKX) return GZ_LOOKX.sync();
    const k = `stk:${location.origin}${location.pathname.replace(/(.)\/+$/, '$1')}`, x = settings.extras;
    if (!links.length || !x.stickers && x.rotate === 'off') return;
    local((l) => l.get(k, (r) => { if (x.rotate !== 'off' || x.stickers && r?.[k]?.length) need('looks/page/lookx.js', () => globalThis.GZ_LOOKX).then(() => GZ_LOOKX.sync(), () => {}); }));
  };
  const clearSettings = () => {
    for (const k of vars) html.style.removeProperty(k);
    for (const k of attrs) html.removeAttribute(k);
    vars.clear();
    attrs.clear();
  };
  // A sweep run before Glaze's sheets were in read the page without them: one full pass once the last is in.
  let sheetTimer = 0;
  const sheetIn = (l) => {
    l.gzSheetSettled = true;
    if (!observer || !links.includes(l)) return;
    clearTimeout(sheetTimer);
    const batch = links;
    const repaint = () => { if (observer && links === batch) { full = true; if (!timer) timer = setTimeout(flush, 150); } };
    if (links.every((x) => x.gzSheetSettled)) repaint();
    else sheetTimer = setTimeout(repaint, 1000); // one stalled sheet mustn't hold back the others
  };
  // Ultra's early sheets enable() hasn't taken: off, they'd style the page with no palette.
  const early = () => globalThis.GZ_SITE_ULTRA?.sheets?.splice(0).forEach((l) => l.remove());

  const enable = () => {
    if (notUltra) return;
    if (!links.length) {
      links = SHEETS.map((f) => {
        const l = (ultra && globalThis.GZ_SITE_ULTRA?.sheets?.shift()) || document.createElement('link');
        // The tint reads the course color theme.css resolves: none before it loads. A sweep already run reads the page
        // again once the last sheet is in (sheetIn).
        l.addEventListener('load', () => { if (tintKey() !== tinted) reapply(); sheetIn(l); }, { once: true });
        l.addEventListener('error', () => sheetIn(l), { once: true });
        // Moving/reassigning an early Ultra sheet restarts its load and can release its render blocker.
        if (!l.isConnected) {
          l.rel = 'stylesheet';
          l.href = chrome.runtime.getURL(f);
          // Hold the first paint until the sheets are in. A script-inserted sheet does not block rendering
          // on its own, so a page's first paint was Canvas's own, white. Chrome 105+, Safari 18.2+; ignored
          // elsewhere, and only counts while the document has no body (as here, at document_start). A sheet that
          // fails lets go at once; one that never answers would hold the page forever, so it lets go after 1 s.
          if (!document.body) {
            l.setAttribute('blocking', 'render');
            setTimeout(() => l.removeAttribute('blocking'), 1000);
          }
          (document.head || html).appendChild(l);
        }
        return l;
      });
    }
    applySettings();
    onBody(async () => {
      if (!links.length) return;
      if (!(ultra ? isUltra() : isCanvas())) { disable(); notUltra = true; return; }
      // The sweep fetches, records and registers the site: not on defaults.
      await ready;
      // The site's part still on its way: the theme is on already, and so is the background (its answer may never come); the
      // sweep and the extras wait for it.
      if (partIn) { if (on(settings)) syncScene(); await partIn; }
      if (!links.length) return;
      if (!on(settings)) return disable();
      startSweep();
      syncFooter();
      syncScene();
      moveParts();
    });
  };
  const disable = () => {
    globalThis.GZ_PLACE?.stop(true);
    hideTip();
    globalThis.GZ_PEEK?.hide();
    if (!ultra) globalThis.GZ_DOWNLOAD?.stop();
    globalThis.GZ_KEYS?.off();
    globalThis.GZ_MOTIONX?.off();
    globalThis.GZ_CMD?.close();
    for (const id of ['gz-progress', 'gz-calc', 'gz-gpa']) document.getElementById(id)?.remove();
    for (const p of document.querySelectorAll('.gz-new, .gz-card-grade')) p.remove();
    globalThis.GZ_DRAFT_UI?.drop();
    for (const b of document.querySelectorAll('.gz-dl')) b.remove();
    unmenu();
    for (const l of links) l.remove();
    links = [];
    syncThrough();
    early();
    armFlip();
    X.syncTodo();
    X.syncCardTasks();
    X.syncWidgets();
    X.syncRemind();
    X.syncSyl();
    X.syncInsights();
    syncPageFade();
    stopScene();
    stopSweep();
    syncRules();
    clearSettings();
    globalThis.GZ_NAV_UI?.sync();
    if (moodle) { globalThis.GZ_NAVBAR_UI?.sync(); html.removeAttribute('data-gz-navbar'); }
    syncDocTools();
    syncFooter();
  };

  const reapply = () => { if (settings.enabled && links.length) applySettings(); };
  // A file asked again came in: what wanted it syncs, the site's part too, and the sweep reads the page again.
  let recovering = false;
  const recover = () => { if (!recovering) { recovering = true; setTimeout(() => { recovering = false; takePart(); reapply(); if (observer) { full = true; if (!timer) timer = setTimeout(flush, 150); } }); } };
  // New palettes and Looks crossfade in (core/motion.js, where loaded).
  const swap = (f) => (globalThis.GZ_MOTION?.swap || ((g) => g()))(f);

  // ---- the site's own part -------------------------------------------------------------------------
  // content-ultra.js or content-canvas.js is given what it needs from here (I; live state through getters), and puts
  // its own over X. A page that hasn't it (its host was registered for Moodle) asks for it, and the theme doesn't wait:
  // only the sweep and the extras do (enable). Without it, the theme stays on.
  const I = { C, html, isPreview, solo, tabFrame, need, t, locale, api, capi, canvasCourseKey, canvasCourseId, courseId, celebrate, markDue, drawProgress, cardBadge, KIND,
    cardsInView, inView, tagCards, tagExtras, courseSlots, courseColors, varText, CARD, dueLabelled, setVar, setAttr, stored,
    setCourseList: (all) => { courseList = all; X.paintCourses(); syncCourseMenu(); reapply(); },
    get settings() { return settings; }, get ready() { return ready; }, get observer() { return observer; }, get links() { return links; }, get timer() { return timer; },
    get courseList() { return courseList; }, get worn() { return worn; } };
  const part = { ultra: 'GZ_SITE_ULTRA', canvas: 'GZ_SITE_CANVAS' }[site];
  let took = false;
  const takePart = () => { if (!took && part && globalThis[part]) { took = true; Object.assign(X, globalThis[part](I)); siteFetch = X.fetch; } };
  const partIn = part && !globalThis[part] && need(`content/content-${site}.js`, () => globalThis[part]).then(() => { takePart(); reapply(); }, () => {});
  if (!partIn) takePart();
  // Moodle: first paint and lazy navigation.
  if (moodle) {
    X.paintNav = () => {
      if (window.top !== window) return;
      const b = settings.navbar, course = /\bcourse-(?!1\b)\d+\b/.test(document.body?.className || '') || /\/course\/(view|section)\.php$/.test(location.pathname), c = course ? b.course : 'same';
      const place = c === 'same' ? b.place : c === 'icons' ? 'rail' : c === 'hide' ? 'none' : 'top';
      if (!globalThis.GZ_NAVBAR_UI?.live()) setAttr('data-gz-navbar', b.on && `${place}${place === 'rail' ? ` ${c === 'icons' ? 'icons' : b.rail}` : ''} ${b.style}${place !== 'none' && course && b.cmenu && document.querySelector('.secondary-navigation a[href]:not([href^="#"])') ? ' menu' : ''}`);
    };
    X.syncNav = () => {
      if (window.top !== window) return;
      if (globalThis.GZ_NAVBAR_UI || (links.length && settings.navbar.on)) need('navigation/page/navbar-moodle.js', () => globalThis.GZ_NAVBAR_MOODLE).then(() => need('navigation/page/navbar.js', () => globalThis.GZ_NAVBAR_UI)).then(() => GZ_NAVBAR_UI.sync(), no);
      if (globalThis.GZ_NAV_UI) GZ_NAV_UI.sync();
      else if (links.length && !settings.navbar.on && GZ_CTX.parts()?.nav) need('navigation/page/nav.js', () => globalThis.GZ_NAV_UI).then(() => GZ_NAV_UI.sync(), no);
    };
  }
  // Wearing or taking off a Look can change the nav's layout (GZ_CTX.parts).
  document.addEventListener('glaze:parts', () => { if (links.length) X.syncNav(); });

  // This frame's helpers for lazy features; site helpers resolve when called.
  const partsOn = () => on(settings) && (!isPreview || html.dataset.previewPage !== 'quiz');
  globalThis.GZ_CTX = Object.freeze({ need, t, locale, capi, local, canvasCourseId, celebrate, moment, gradeMoment, settings: () => settings, nav: () => worn.nav, repaintNav: (src) => X.paintNav(worn.nav, src), on: () => !!observer && !!chrome.runtime?.id,
    account: () => (site === 'canvas' ? X.ctx.profile().then((p) => String(p.id)) : X.ctx.me()),
    // The palette, the keys, the course menu, the previews and Download all (W0c).
    site, wordsIn, typing, keyOn, make, dueWeek, moodleIn, courseId, toggleOf, askCmd,
    nickOf: (cid) => X.nickOf(cid), courseList: () => courseList, courseColors, varText, cardUI, looks: () => looks,
    setCourses: (c, kept = settings.courseLooks) => { settings = { ...settings, courses: c, courseLooks: kept }; applySettings(); },
    // Draft backup, Ultra's what-if calculator, the document buttons and your place in a course (W0d).
    draftEditor: DRAFT_ED, draftAt, docButton, setVar, setDark, PREVIEWS, DOC, darkTheme: () => darkTheme,
    // A course's own Look's parts replace the theme's (looks/page/lookparts.js).
    partsOn, courseLook: lookHere,
    parts: () => (partsOn() && (globalThis.GZ_MODS ? GZ_MODS.parts(globalThis.GZ_XPARTS_PAGE?.now() || null) : globalThis.GZ_XPARTS_PAGE?.now())) || null,
    background: (el) => { stopScene(); if (modBg && modBg !== el) { globalThis.GZ_SCENE_HOST?.clear(modBg); modBg.remove(); } modBg = el || null; syncScene(); },
    canvasCourseKey, ROWS, holding: () => X.holding(), tapped: () => tapped, acted: () => acted, placeAsked: () => placeAsked, solo, tabFrame, scene: () => { syncScene(); if (full && !timer && !hid()) timer = setTimeout(flush); },
    ...Object.fromEntries(['me', 'canvasCourses', 'profile', 'canvasPeek', 'moduleItems', 'myCourses', 'courseItems', 'bookFor', 'courseColor'].map((k) => [k, (...a) => X.ctx[k](...a)])) });

  // Independent card/widget stores aren't theme settings; don't transfer them on every page load.
  let lookX;
  let settingsRead = 0, settingsPending;
  // What storage held at the last read: a change is applied from its new values, not by reading every key again.
  let held = null; // [raw, fresh]
  const SETTING_KEYS = [...Object.keys(GZ_DEFAULTS), 'lookX'];
  const patch = ([raw, fresh], changes, area) => {
    const next = { ...raw };
    if (area === 'sync') for (const k of SETTING_KEYS) if (changes[k]) { if ('newValue' in changes[k]) next[k] = changes[k].newValue; else delete next[k]; }
    return [next, area === 'local' && changes.freshDefaults ? changes.freshDefaults.newValue?.fresh === true : fresh];
  };
  const load = (changes, area) => {
    const n = ++settingsRead;
    if (held && changes) held = patch(held, changes, area);
    return (settingsPending = (held && changes ? Promise.resolve(held) : Promise.all([new Promise((res) => {
      try { chrome.storage.sync.get(SETTING_KEYS, (raw) => res(chrome.runtime.lastError ? {} : raw)); }
      catch { res({}); }
    }), new Promise((res) => {
      try { stored('freshDefaults', (r) => res(r?.freshDefaults?.fresh === true)); } catch { res(false); }
    })])).then(([raw, fresh]) => {
      if (n !== settingsRead) return settingsPending;
      held = [raw || {}, fresh];
      lookX = raw?.lookX;
      const s = GZ_SANITIZE(raw, fresh);
      try { sessionStorage.setItem(KEPT, JSON.stringify(firstPaint(s))); } catch { /* blocked or full */ }
      // A course wearing a saved or gallery Look needs the catalogue (looks/looks.js), read only then.
      if (![...Object.values(s.courses.looks), ...Object.values(s.courseLooks)].some((v) => v.startsWith('c:'))) { looks = []; return s; }
      return new Promise((res) => { if (area === 'local' && changes.lookCatalog) res(changes.lookCatalog.newValue?.looks); else try { chrome.storage.local.get('lookCatalog', (r) => res(r?.lookCatalog?.looks)); } catch { res(); } })
        .then((l) => (n !== settingsRead ? settingsPending : (looks = Array.isArray(l) ? l.filter((e) => e?.colors && e.look && e.bg) : [], s)));
    }));
  };
  // The page can read this copy: only what first paint shows anyway, no names, addresses or course maps.
  const firstPaint = (s) => {
    const { image, ...bg } = s.bg, { u, i, ...nav } = s.nav, { title, ...sidebar } = s.sidebar, { harmonize, tint, strength } = s.courses;
    const pal = (n) => ({ name: n, colors: GZ_PRESET(s.auto[n], s.presets) || s.colors });
    return { enabled: s.enabled, colors: s.colors, auto: { ...s.auto, light: 'light', dark: 'dark' }, presets: [pal('light'), pal('dark')], look: s.look, bg, nav, sidebar,
      navbar: s.navbar, motion: s.motion, enhance: s.enhance, declutter: s.declutter, extras: s.extras, footer: s.footer, courses: { harmonize, tint, strength } };
  };
  // The previous palette covers storage latency, avoiding a dark flash with a light look.
  const KEPT = 'gz-settings';
  try { const kept = sessionStorage.getItem(KEPT); if (kept) settings = GZ_SANITIZE(JSON.parse(kept)); } catch { /* none */ }
  // Keep quizzes light: no Glaze on a quiz being taken or a tool's page (New Quizzes; seen once the body is in).
  const on = (s) => s.enabled && (ultra || !s.enhance.quizLight || !(/\/quizzes\/\d+\/(take|history)(\/|$)|\/external_tools\//.test(location.pathname) || document.getElementById('tool_content')));
  // Theme on before storage answers: most people leave it on, and this way the first paint is
  // already themed. If it turns out to be off, it comes straight back off.
  const ready = load().then((s) => {
    settingsKnown = true;
    settings = s;
    tidyDrafts();
    if (!on(s)) disable();
    else if (links.length) applySettings();
    else enable();
  });
  if (on(settings)) enable();
  else early();
  // Ask Rime on this page's load (ai/page/ask.js arrive): a highlight a place it opened carried here, and the reminders and
  // watches that fired (the worker counts them, taking none), each a card. Top frame, Canvas and Ultra, AI and Ask on.
  ready.then(() => {
    if (!solo || isPreview || window.top !== window || !on(settings) || moodle) return;
    stored('ai', (r) => {
      const a = r?.ai;
      if (a?.on !== true || a.features?.ask !== true) return;
      chrome.runtime.sendMessage({ type: 'glaze:rime', op: 'peek' }).then((x) => {
        if (on(settings) && (x?.carried || x?.fired > 0)) need('ai/page/ask.js', () => globalThis.GZ_ASK_UI).then(() => GZ_ASK_UI.arrive(x), no);
      }, no);
    });
  });
  // Load parts after the theme, only when present.
  const partsIn = (m) => {
    if (solo && !isPreview && (m || lookX || globalThis.GZ_XPARTS_PAGE)) need('looks/page/lookparts.js', () => globalThis.GZ_XPARTS_PAGE).then(() => GZ_XPARTS_PAGE.read(), () => {});
  };
  // Mods start only in the top frame; parts also reach live course tabs.
  const modsIn = (parts = false) => {
    if (solo && !isPreview && on(settings)) stored('mods', (r) => {
      if (parts) partsIn(r?.mods?.length);
      if (!r?.mods?.length || window.top !== window || (globalThis.GZ_MODS && globalThis.GZ_MODWIDGETS)) return;
      chrome.runtime.sendMessage({ type: 'glaze:modpage', op: 'list' }).then((a) => {
        if (a?.mods?.length && !globalThis.GZ_MODS && chrome.runtime.getManifest().sandbox) need('mods/page/mods.js', () => globalThis.GZ_MODS).then(() => GZ_MODS.start());
        if (a?.plain?.length && !globalThis.GZ_MODWIDGETS) need('mods/page/modwidgets.js', () => globalThis.GZ_MODWIDGETS).then(() => GZ_MODWIDGETS.start());
      }, no);
    });
  };
  ready.then(() => modsIn(true));
  // The preview is fed the editor's state directly, before it is saved, and ignores storage so a
  // save landing late can't undo an edit that is further along.
  if (isPreview) {
    addEventListener('message', (e) => {
      if (e.origin !== location.origin || e.source !== parent || !e.data?.gzPreview) return;
      globalThis.GZ_XPARTS_PAGE?.preview(e.data.gzPreviewParts);
      const was = settings.enabled && links.length > 0;
      settings = GZ_SANITIZE(e.data.gzPreview);
      if (settings.enabled && !was) enable();
      else if (!settings.enabled && was) disable();
      else if (settings.enabled) applySettings();
    });
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (changes.lookX && area === 'sync') lookX = changes.lookX.newValue;
    if (area === 'local' && Object.keys(changes).some((k) => /^mod(s$|:|Dev$|Order$|sBlocklist$|NavLayout:)/.test(k))) modsIn(true);
    else if (changes.lookX && (area !== 'sync' || !changes.enabled)) partsIn();
    const fence = area === 'local' && ultra && (changes.ultraCopyFence || changes[`ultraCopyFence:${location.origin}`]);
    if (fence) { dueRead++; dueSoon = null; dueAt = 0; dueGone ||= fence.newValue?.retire !== false; }
    if (area === 'local' && changes[DUE]) { dueRead++; dueAt = changes[DUE].newValue?.at || Date.now(); dueSoon = Promise.resolve(changes[DUE].newValue?.list || []); }
    if (area === 'local' && changes.courseSlots) {
      for (const k of Object.keys(courseSlots)) delete courseSlots[k];
      Object.assign(courseSlots, changes.courseSlots.newValue);
      reapply();
    }
    if (area === 'local' && changes.seenCourses) {
      courseList = changes.seenCourses.newValue || {};
      coursesIn();
    }
    if (isPreview || !(area === 'local' && (changes.freshDefaults || changes.lookCatalog)) && (area !== 'sync' || !Object.keys(changes).some((k) => SETTING_KEYS.includes(k) || k in GZ_SPEC))) return;
    const looksBefore = JSON.stringify(looks);
    load(changes, area).then((s) => {
      const was = settings.enabled && links.length > 0;
      // A write that leaves the settings as they were (this tab's own save, coming back) repaints nothing.
      const same = settingsKnown && JSON.stringify(s) === JSON.stringify(settings) && JSON.stringify(looks) === looksBefore;
      if (!same) settings = s;
      if (on(s) && !was) enable();
      else if (!on(s) && was) disable();
      else if (on(s) && !same) swap(applySettings);
      if (changes.enabled) modsIn(true);
    });
  });
  // Moodle's course is on <body>: its tint and look before that is drawn.
  if (moodle && !document.body) new MutationObserver((_, o) => document.body && (o.disconnect(), reapply())).observe(html, { childList: true });
  darkMQ.addEventListener('change', () => swap(reapply));
  calmMQ.addEventListener('change', reapply);
})();
