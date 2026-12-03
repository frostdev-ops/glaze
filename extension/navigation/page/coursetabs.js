// Course tabs on Canvas and Blackboard Ultra (enhance.tabs), loaded on demand: each site loads this (after
// navigation/coursetabs.js) in the top frame, and in each tab's own frame, while the switch is on, calls sync() from its passes,
// and held() from its mutation callback so the strip is back in a top bar Ultra has just drawn before that bar is painted.
// Each course the student opens gets a tab, as a browser's pages do: closed, pinned and reordered with the mouse or the
// keyboard, at most `cap` of them. The strip sits above the course's sticky top bar, between its two rows or below it; on
// an item opened over the course (a document, a discussion), at that panel's header; outside a course, above the page.
// A tab picked from the strip runs as a live page of its own, in a frame over this page (live tabs, below), kept running
// while hidden: what was typed, an upload under way, open folders and the scroll are there again when it is picked again.
// While a tab's frame first loads, a stand-in drawn from a sketch of how that course's page last looked covers it (this page
// sketches what is on screen; memory and storage.session only, never disk). Nothing of a course loads before its tab is
// pointed at, pressed or picked (on Ultra, ahead of time: a standby Ultra waits for the next one, below).
// The list is kept per site and account (storage.local ctabs:<origin>:<uid>); identity comes from the site's existing
// once-per-page reader (Canvas's profile or Ultra's /users/me).
// Classic script, through GZ_CTX; a second injection keeps the first.
var GZ_CTABS = globalThis.GZ_CTABS || (() => {
  const base = globalThis.GZ_CTX;
  if (!base || !globalThis.GZ_CTABS_LIB) return null; // a frame-only injection can outlive its document
  const L = GZ_CTABS_LIB;
  // Canvas's existing list uses host-scoped keys; the shared manager uses each course's local id.
  const ctx = base.site === 'canvas' ? { ...base, courseId: base.canvasCourseId,
    me: () => base.profile().then((p) => String(p.id)),
    courseList: () => Object.fromEntries(Object.entries(base.courseList()).filter(([k]) => k.startsWith(`canvas:${location.origin}/`))
      .map(([k, c]) => [k.slice(k.lastIndexOf('/') + 1), c])),
  } : base;
  const { t } = ctx;
  const html = document.documentElement;
  const preview = /-extension:$/.test(location.protocol);
  const DEF = GZ_SANITIZE({}).tabs;
  const P = () => (preview ? ctx.settings().tabs : prefs) || DEF;

  let on = false;
  let signedOut = false;
  let prefs = null; // storage.sync `tabs`, cleaned
  let epoch = 0; // worker cache generation; pending replies from an older generation are ignored
  let who = null; // the site's signed-in account
  let loaded = false; // the stored list is in (or can't be: then this page's list only)
  let tabs = []; // navigation/coursetabs.js's list
  let lastPath = '';
  let last; // the course shown at the last pass
  let strip = null;
  let list = null; // the tablist
  let note = null; // the strip's word (role=status)
  let aside = null; // that word where no strip shows (role=status, over the page)
  let drawn = '';
  const snaps = new Map(); // cid → snapshot, newest last
  // The editor's preview: three made-up courses, the first one open.
  let demo = ctx.site === 'canvas' ? '1' : '_1_1';
  const DEMO = [['_1_1', 'Computer Science I', 'FA26-CS101-01', 2], ['_2_1', 'Spanish 110', 'FA26-SPAN110-02', 3], ['_3_1', 'Calculus II', 'FA26-MATH201-01', 5]]
    .map(([cid, name, code, slot], i) => ({ cid: ctx.site === 'canvas' ? String(i + 1) : cid, name, code, slot, pin: i === 2, at: 0, path: '', top: 0 }));

  const local = (fn) => { try { if (chrome.runtime?.id) fn(chrome.storage.local); } catch { /* extension reloaded under the tab */ } };
  const key = () => L.storeKey(location.origin, who);
  // The worker keeps sketches across reloads (background/background.js 'glaze:snap'), for this site and account only.
  const send = (m) => {
    if (preview || framed || !who || !chrome.runtime?.id) return Promise.resolve(null);
    try { const sent = epoch; return Promise.resolve(chrome.runtime.sendMessage({ type: 'glaze:snap', uid: who, born: performance.timeOrigin, epoch, ...m })).then((r) => m.op === 'hello' || sent === epoch ? r : null, () => null); } catch { return Promise.resolve(null); }
  };
  const readPrefs = () => new Promise((res) => { try { if (chrome.runtime?.id) chrome.storage.sync.get('tabs', (r) => res(r?.tabs)); else res(); } catch { res(); } })
    .then((raw) => { prefs = GZ_SANITIZE({ tabs: raw }).tabs; });
  let saveTimer = 0;
  const saveNow = () => {
    clearTimeout(saveTimer);
    if (!who || !loaded || preview) return;
    if (framed) { const x = tabs.find((x) => x.cid === framed); if (x) toTop('place', { uid: who, path: x.path, top: x.top }); }
    else local((s) => s.set({ [key()]: { tabs } }));
  };
  const save = () => { if (framed) return saveNow(); clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 600); };
  let framed = ctx.tabFrame; // in a tab's own frame: its course ('standby' in Ultra's standby until adopted); '' on the page itself
  let closedCourse = ''; // a closed surrounding Canvas course stays covered until native navigation
  const here = () => (preview ? demo : ctx.courseId() === closedCourse ? '' : ctx.courseId());
  const shown = (e) => !!e && e.getClientRects().length > 0;
  const safePath = (...a) => (a.length ? L.safe(a[0], a[1]) : L.safe(location.pathname, location.search));

  // ---- where the strip goes -------------------------------------------------------------------------------------
  // The course's top bar: div.bb-course-navigation, sticky, two rows (the header, then the tools in
  // .js-course-navigation). A panel opened over the course is the last visible layer that doesn't hold the bar.
  const LAYER = ':is(.panel-wrap, .bb-offcanvas-panel):not(.peek, :is(.peek, .peek-panel__content-wrapper, .ms-Panel-main) *)';
  const bars = document.getElementsByClassName('bb-course-navigation');
  const courseBar = () => { if (ctx.site === 'canvas') return [document.querySelector('.ic-app-nav-toggle-and-crumbs'), document.getElementById('mobile-header'), document.getElementById('breadcrumbs')].find(shown) || null; for (let i = bars.length - 1; i >= 0; i--) if (bars[i].localName === 'div' && !bars[i].closest('#gz-instant')) return bars[i]; return null; };
  const topLayer = () => [...document.querySelectorAll(LAYER)].filter(shown).pop() || null;
  // Full routed documents/overviews have neither the course bar nor the old panel wrappers. Peek stays excluded.
  const routed = () => [...document.querySelectorAll('.routed-page.bb-offcanvas-container:not(.peek, :is(.peek, .peek-panel__content-wrapper, .ms-Panel-main) *)')]
    .filter((e) => shown(e) && !e.querySelector('.bb-course-navigation')).pop() || null;
  // Its breadcrumb row (content-page-header) comes first: the strip sits at that row on every routed page.
  const crumbsOf = (page) => page.querySelector('content-page-header > header');
  const routedHeader = (page) => crumbsOf(page) || page.querySelector('[class*="panelHeaderContainerRoot"], .panel-header, header') || page.querySelector('h1');
  // An assignment's overview has no main: its body (learning-module-panel-view.routed-page-body) holds the content.
  const routedMain = (page) => page && (page.querySelector('main[class*="contentGridArea"], main, [role="main"]') || page.querySelector('.routed-page-body'));
  // A URL or header change cannot prove that Ultra replaced the outgoing content. Require a populated main and a
  // changed main/content node; otherwise the existing bounded full-load fallback keeps the old copy safe.
  const view = () => {
    const page = routed(), main = routedMain(page);
    let child = main?.lastElementChild;
    while (child?.id?.startsWith('gz-')) child = child.previousElementSibling;
    return page && [page, main, child];
  };
  const sameView = (a, b) => !!a && !!b && a[1] === b[1] && a[2] === b[2];
  const readyView = (v) => !!v?.[1] && shown(v[1]) && (!!v[2] || [...v[1].childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) && !loading(v[0]);
  let liveView = null;
  const observeView = () => {
    const v = view();
    if (!v) { liveView = null; return; }
    if (readyView(v) && (!liveView || !sameView(v, liveView.nodes))) liveView = { nodes: v, path: location.pathname + location.search };
  };
  const atView = (path = location.pathname + location.search) => {
    const v = view();
    return v ? readyView(v) && liveView && sameView(v, liveView.nodes) && (liveView.path === path || safePath(...liveView.path.split('?')) === path)
      : !/^\/ultra\/courses\/_\d+_\d+\/(?:document|assessment)\//.test(path);
  };
  // A panel over the bar: one holding the bar's middle (Glaze may inset panels a little from the window's edges).
  const covers = (a, b) => { const r = a.getBoundingClientRect(), s = b.getBoundingClientRect(), x = s.left + s.width / 2, y = s.top + s.height / 2; return r.left <= x && x <= r.right && r.top <= y && y <= r.bottom; };
  const prev = (e) => { const p = e.previousElementSibling; return p === strip ? p.previousElementSibling : p; };
  // The tools row, at the level where the header row sits beside it.
  const row2 = (bar) => {
    let r = bar.querySelector('.js-course-navigation') || bar.querySelector('.bb-ui-navigation-list-horizontal');
    while (r && r.parentElement && r.parentElement !== bar && !prev(r)) r = r.parentElement;
    return r && r.parentElement && prev(r) ? r : null;
  };
  // { at, ok (already there), put } or null (nowhere: hidden).
  const spot = (at, ok, put, clear = null) => ({ at, ok: !!ok, put, clear });
  const home = () => {
    const a = at();
    if (ctx.site === 'canvas') {
      if (!here() && (!loaded || !tabs.length)) return null;
      const bar = courseBar(), body = document.getElementById('main') || document.getElementById('content');
      if (bar) {
        const below = a !== 'above'; // Canvas has one breadcrumb row; between follows that row.
        return spot(below ? 'canvas-below' : 'canvas-above', strip.parentElement === bar && (below ? !strip.nextElementSibling : !strip.previousElementSibling),
          () => below ? bar.append(strip) : bar.prepend(strip), bar);
      }
      return body && (here() || loaded && tabs.length) ? spot('page', body.firstElementChild === strip, () => body.prepend(strip)) : null;
    }
    const bar = courseBar();
    const top = topLayer();
    if (shown(bar) && (!top || top.contains(bar) || !covers(top, bar))) {
      if (a === 'below') return spot(a, strip.parentElement === bar && !strip.nextElementSibling, () => bar.append(strip));
      const r = a === 'between' && row2(bar);
      if (r) return spot(a, strip.nextElementSibling === r, () => r.before(strip));
      return spot('above', strip.parentElement === bar && !strip.previousElementSibling, () => bar.prepend(strip));
    }
    // An item opened over the course: at its panel's header, before it (above) or after it. A routed page's own panel (a
    // discussion's, under the page's breadcrumb row) is not over the course: the strip goes at that row, as below.
    const page = here() && routed(), crumbs = page && top && page.contains(top) && crumbsOf(page);
    if (here() && top && !(crumbs && !top.contains(crumbs))) {
      const hd = top.querySelector('.panel-header, header');
      if (!hd) return spot('nested', top.firstElementChild === strip, () => top.prepend(strip));
      return a === 'above' ? spot('nested', strip.nextElementSibling === hd, () => hd.before(strip)) : spot('nested', strip.previousElementSibling === hd, () => hd.after(strip));
    }
    if (page) {
      const hd = routedHeader(page);
      if (!hd) return spot('routed', page.firstElementChild === strip, () => page.prepend(strip));
      return a === 'above' ? spot('routed', strip.nextElementSibling === hd, () => hd.before(strip), hd) : spot('routed', strip.previousElementSibling === hd, () => hd.after(strip), hd);
    }
    // Outside a course (the Courses page, the calendar…): above the page, once there is a tab to go back to.
    const outside = !here() && loaded && tabs.length && (document.getElementById('main-content-inner') || document.getElementById('main-content'));
    return outside ? spot('page', outside.firstElementChild === strip, () => outside.prepend(strip)) : null;
  };
  // Canvas's course menu sticks to the top of the page too: below the row holding the strip (canvas.css), at its height.
  let sizedRow = null;
  const rowSize = ctx.site === 'canvas' && typeof ResizeObserver === 'function'
    ? new ResizeObserver(([e]) => html.style.setProperty('--gz-ctabs-row', `${Math.round(e.borderBoxSize?.[0]?.blockSize ?? e.target.offsetHeight)}px`)) : null;
  const measureRow = (row) => {
    if (!rowSize || row === sizedRow) return;
    rowSize.disconnect();
    sizedRow = row;
    if (row) rowSize.observe(row); else html.style.removeProperty('--gz-ctabs-row');
  };
  let clearHeader = null, hadClear = false;
  const keepClear = (header) => {
    if (!header) measureRow(null);
    if (header === clearHeader) return;
    if (clearHeader && !hadClear) clearHeader.removeAttribute('data-gz-keep-clear');
    clearHeader = header;
    hadClear = !!header?.hasAttribute('data-gz-keep-clear');
    if (header && !hadClear) header.setAttribute('data-gz-keep-clear', '');
  };
  // Glaze's own navigation bar holds the tabs too (navigation/page/navbar.js, data-gz-navbar's word `tabs`). At 'nav' they are only
  // there: no strip, in a tab's own frame either (the page around it has the bar). Where no bar holds them, 'nav' is 'above';
  // 'auto' is 'nav' where that bar is a top bar holding them, as defaults.js GZ_TABS_AUTO words it for the first paint.
  const navHolds = () => words().includes('tabs');
  const words = () => { try { return ((framed ? parent.document : document).documentElement.getAttribute('data-gz-navbar') || '').split(' '); } catch { return []; } };
  const topBar = () => { try { return (framed ? parent.innerWidth : innerWidth) >= 900 && words().includes('top'); } catch { return false; } };
  const at = () => (P().at === 'auto' ? (navHolds() && topBar() ? 'nav' : 'above') : P().at !== 'nav' ? P().at : navHolds() ? 'nav' : 'above');
  const hosted = () => at() === 'nav';
  const place = () => {
    if (!on || !strip) return;
    if (hosted()) { keepClear(null); strip.remove(); return; }
    // Over a tab's frame that has not drawn its own strip yet: at the frame's top, in reach (hoist).
    const w = bare() ? spot('over', strip.parentElement === host, () => host.append(strip)) : home();
    keepClear(w?.clear || null);
    measureRow(w?.at.startsWith('canvas-') ? w.clear : null);
    if (!w) { strip.remove(); return; }
    if (!w.ok) {
      // A node moved loses focus: given back to the tab that had it.
      const f = strip.contains(document.activeElement) && document.activeElement;
      w.put();
      if (f && document.activeElement !== f) f.focus({ preventScroll: true });
    }
    if (strip.dataset.at !== w.at) strip.dataset.at = w.at;
    handOn();
  };
  // From content-ultra.js's mutation callback: only when Ultra replaced the bar or took the strip away with the old one.
  // While neither the bar nor the strip's place changed it reads no layout: it runs on every change Ultra makes, and a
  // read there made the browser restyle and lay out the page each time, before Ultra's next frame. A bar or page hidden
  // or shown with no node added (a class) is seen by its size, once laid out and still before that frame is painted.
  let seenBar = null, lastBar, lastParent, sized = [];
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { lastBar = undefined; held(); }) : null;
  const held = () => {
    if (!on || !strip) return;
    const bar = courseBar();
    if (strip.isConnected && bar === lastBar && strip.parentElement === lastParent) return;
    lastBar = bar;
    if (!strip.isConnected || !(shown(bar) ? bar === seenBar : shown(seenBar) && seenBar.contains(strip))) {
      seenBar = shown(bar) ? bar : routed();
      place();
      seenBar ||= strip.parentElement;
    }
    lastParent = strip.parentElement;
    const boxes = [...new Set([bar, seenBar])].filter(Boolean);
    if (sizes && (boxes.length !== sized.length || boxes.some((e, i) => e !== sized[i]))) { sizes.disconnect(); sized = boxes; for (const e of boxes) sizes.observe(e); }
  };
  // The first paint's reservation (extras.css, set by content-ultra.js from this tab's sessionStorage before this file is in):
  // the strip's place and size, and whether pages outside a course show it.
  const flag = () => {
    const a = at(), v = a === 'nav' ? a : `${a} ${P().size}${loaded && tabs.length ? ' page' : ''}`;
    try { if (sessionStorage.getItem('gz-ctabs') !== v) sessionStorage.setItem('gz-ctabs', v); } catch { /* blocked */ }
    if (html.getAttribute('data-gz-ctabs') !== v) html.setAttribute('data-gz-ctabs', v);
  };

  // ---- the strip ------------------------------------------------------------------------------------------------
  const svg = (d) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' })) e.setAttribute(k, v);
    p.setAttribute('d', d); e.append(p); return e;
  };
  const ICON = { book: 'M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h9', pin: 'M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6', x: 'M7 7l10 10M17 7 7 17' };
  const make = () => {
    strip = document.createElement('div');
    strip.id = 'gz-ctabs';
    strip.setAttribute('data-gz-keep-clear', ''); // floating widgets keep off it (core/page/widgets.js)
    list = document.createElement('div');
    list.className = 'gz-ctabs-list';
    list.setAttribute('role', 'tablist');
    const hint = Object.assign(document.createElement('span'), { id: 'gz-ctabs-hint', hidden: true });
    note = Object.assign(document.createElement('span'), { className: 'gz-ctabs-note' });
    note.setAttribute('role', 'status');
    note.addEventListener('click', () => { note.textContent = ''; });
    strip.append(list, hint, note);
    aside = Object.assign(document.createElement('div'), { id: 'gz-ctabs-say' });
    aside.setAttribute('role', 'status');
    aside.addEventListener('click', () => { aside.textContent = ''; });
    strip.addEventListener('click', onClick);
    strip.addEventListener('auxclick', onClick);
    // No autoscroll (middle button), and no scroll from the focus a press gives a tab: the browser would bring the strip
    // into view, moving the page just as its picture is taken. The tab takes the focus without scrolling instead.
    strip.addEventListener('mousedown', (e) => {
      const el = tabOf(e);
      if (!el || e.button > 1) return;
      e.preventDefault();
      if (!e.button) el.focus({ preventScroll: true });
    });
    strip.addEventListener('keydown', onKey);
    strip.addEventListener('pointerdown', onDown);
    strip.addEventListener('pointermove', onMove);
    strip.addEventListener('pointerup', onUp);
    strip.addEventListener('pointercancel', onUp);
  };
  const set = (e, k, v) => { if (v === null) e.removeAttribute(k); else if (e.getAttribute(k) !== v) e.setAttribute(k, v); };
  const makeTab = () => {
    const e = document.createElement('div');
    e.setAttribute('role', 'tab');
    e.setAttribute('aria-describedby', 'gz-ctabs-hint');
    for (const name of ['mark', 'name', 'pin', 'x']) {
      const span = document.createElement('span');
      span.className = `gz-ctab-${name}`;
      if (name !== 'name') span.setAttribute('aria-hidden', 'true');
      if (ICON[name]) span.append(svg(ICON[name]));
      e.append(span);
    }
    return e;
  };
  const labelFor = (cid, name, code) => ctx.nickOf(cid) || (P().label === 'code' && code) || (P().label === 'short' ? L.shortName(name) : name);
  const rowsOf = () => {
    const cur = showing || here();
    const known = ctx.courseList(), colors = ctx.courseColors?.() || {};
    return (loaded ? tabs : []).map((x) => {
      const c = known[x.cid] || {};
      const nick = ctx.nickOf(x.cid);
      const name = c.name || x.name || c.code || x.code || t('Course');
      const code = c.code || x.code || '';
      const color = ctx.site === 'canvas' ? (/^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '') : colors[x.cid]?.color || '';
      return { cid: x.cid, pin: x.pin, cur: x.cid === cur, label: labelFor(x.cid, name, code), full: [...new Set([nick, name, code].filter(Boolean))].join(' · '), slot: c.slot || x.slot || '', color };
    });
  };
  // The open course's tab in view, without scrolling the page: when the strip is drawn, and when the window changes size (a
  // rotation, a narrower window), which leaves the strip scrolled where it was.
  const inView = () => {
    const sel = list?.querySelector('[aria-selected="true"]');
    if (sel && (sel.offsetLeft < list.scrollLeft || sel.offsetLeft + sel.offsetWidth > list.scrollLeft + list.clientWidth)) list.scrollLeft = sel.offsetLeft - 8;
  };
  const draw = () => {
    if (!strip) return;
    const p = P();
    const cur = showing || here();
    const rows = rowsOf();
    const k = JSON.stringify([rows, p, ctx.locale(), drag?.on && drag.cid]);
    if (k === drawn) return;
    drawn = k;
    if (!framed) globalThis.GZ_NAVBAR_UI?.sync();
    for (const a of ['shape', 'size', 'mark', 'color']) set(strip, `data-${a}`, p[a]);
    if (strip.style.getPropertyValue('--gz-ctab-w') !== `${p.width}px`) strip.style.setProperty('--gz-ctab-w', `${p.width}px`);
    set(list, 'aria-label', t('Course tabs'));
    strip.querySelector('#gz-ctabs-hint').textContent = t('Delete closes a tab, P pins it, and Shift with an arrow key moves it.');
    // A tab opened, closed, pinned or moved glides to its place, and a closed one fades where it was (core/motion.js);
    // not on the first drawing of the strip, which has nothing to come from.
    const motion = list.children.length ? globalThis.GZ_MOTION : null;
    if (motion) motion.flip(() => [...list.children], () => fill(rows, cur, p), { ghosts: true, container: strip, within: list, skip: (e) => drag?.on && e.dataset.courseId === drag.cid });
    else fill(rows, cur, p);
    inView();
    mark();
  };
  // The tabs themselves: each course's element kept from the last drawing (or a new one), in the rows' order.
  const fill = (rows, cur, p) => {
    const old = new Map([...list.children].map((e) => [e.dataset.courseId, e]));
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.courseId : null;
    const roving = focused || (rows.some((r) => r.cur) ? cur : rows[0]?.cid);
    const els = rows.map((r) => {
      const e = old.get(r.cid) || makeTab();
      set(e, 'data-course-id', r.cid);
      const own = ctx.site === 'canvas' && r.color; // Ultra's tabs take their colour from the slot's class
      const cls = `gz-ctab${r.slot ? ` course-color-${r.slot}` : own ? ' course-color-canvas' : ''}`;
      if (own) { if (e.style.getPropertyValue('--gz-course') !== own) e.style.setProperty('--gz-course', own); } else e.style.removeProperty('--gz-course');
      if (e.className !== cls) e.className = cls;
      set(e, 'aria-selected', String(r.cur));
      set(e, 'tabindex', r.cid === roving ? '0' : '-1');
      set(e, 'data-pin', r.pin ? '' : null);
      set(e, 'data-drag', drag?.on && drag.cid === r.cid ? '' : null);
      set(e, 'aria-label', r.pin ? t('{name}, pinned', { name: r.full }) : r.full);
      set(e, 'title', r.full);
      const n = e.querySelector('.gz-ctab-name');
      if (n.textContent !== r.label) n.textContent = r.label;
      const mark = e.querySelector('.gz-ctab-mark');
      if (p.mark === 'icon' && !mark.firstChild) mark.append(svg(ICON.book));
      else if (p.mark !== 'icon' && mark.firstChild) mark.replaceChildren();
      set(e.querySelector('.gz-ctab-pin'), 'title', t(r.pin ? 'Unpin tab' : 'Pin tab'));
      set(e.querySelector('.gz-ctab-x'), 'title', t('Close tab'));
      return e;
    });
    if (els.length !== list.children.length || els.some((e, i) => list.children[i] !== e)) {
      list.replaceChildren(...els);
      if (focused) list.querySelector(`[data-course-id="${focused}"]`)?.focus({ preventScroll: true });
    }
  };
  // The strip's word: why a tab closed, or what a pin or a move did. Gone again after a few seconds.
  let sayTimer = 0;
  // With the tabs in Glaze's bar alone, or the strip hidden in a short window, it goes over the page instead (aside). A frame
  // on screen says it in its own document.
  const say = (msg, rule, values) => {
    if (!note) return;
    if (rule) {
      diag('warn', `notice: ${msg} (${rule})`);
      msg = t(msg, values);
    }
    // A loading frame may still be blank or not have its listener. Only a ready frame owns the word.
    if (!framed && showing && frames.get(showing)?.ready) {
      note.textContent = ''; aside.textContent = '';
      frames.get(showing).el.contentWindow?.postMessage({ gzCtab: 'note', text: msg }, location.origin);
      return;
    }
    const out = showing || hosted() || (strip.isConnected && !shown(strip)) ? aside : note;
    (out === note ? aside : note).textContent = '';
    if (out.textContent === msg) return;
    out.textContent = msg; clearTimeout(sayTimer); sayTimer = setTimeout(() => { note.textContent = ''; aside.textContent = ''; }, 6000);
  };

  // ---- the student's courses ------------------------------------------------------------------------------------
  // The course shown: its tab (made if new; past the cap the least recently used unpinned one goes, with a word), and its
  // place (where in the course, and the scroll there, kept by onScroll).
  const visitTab = (cid) => {
    const c = ctx.courseList()[cid];
    const name = c?.name || cid === ctx.courseId() && courseBar()?.querySelector('course-page-header [class*="courseName"], course-page-header h1')?.textContent.trim() || '';
    const r = L.open(tabs, { cid, at: Date.now(), ...(name && { name: name.slice(0, 200) }), ...(c?.code && { code: c.code }) }, framed ? L.MAX : P().cap,
      (id) => frames.get(id)?.dirty || (spare.get(id) || []).some((f) => f.dirty) || next.get(id)?.dirty);
    tabs = r.tabs;
    if (r.full) say('Close or unpin a tab to open another course tab.', 'visitTab');
    if (r.gone.length) {
      const g = r.gone[0];
      const c = ctx.courseList()[g.cid] || {};
      say(t('Closed {name} to make room. Pin a tab to keep it open.', { name: labelFor(g.cid, c.name || g.name || c.code || g.code || t('Course'), c.code || g.code) }));
      for (const x of r.gone) { snaps.delete(x.cid); drop(x.cid); send({ op: 'forget', cid: x.cid }); }
    }
    save();
  };
  const notePlace = (cid) => {
    if (showing || !atView()) return;
    const x = tabs.find((y) => y.cid === cid);
    const p = x && L.placeOf(location.pathname, location.search);
    if (p?.path && x.path !== p.path) { x.path = p.path; x.top = 0; save(); }
  };
  const onScroll = (e) => {
    if (e.isTrusted && !showing) { if (framed) moved(); else { clearTimeout(capTimer); capTimer = 0; later(700); } }
    const cid = !showing && ctx.courseId();
    const sc = e.target === document ? document.scrollingElement : e.target;
    const x = cid && sc === pageScroller() && tabs.find((y) => y.cid === cid);
    if (!x || !safePath()) return;
    observeView();
    if (!atView()) return;
    notePlace(cid);
    x.top = Math.round(sc.scrollTop);
    save();
  };

  // ---- pictures ------------------------------------------------------------------------------------------------
  // How a course's page looked: a sketch (navigation/coursetabs.js sketch) of whichever page is showing (this one or a tab's frame),
  // taken here while this tab is the one on screen, once the page has finished building, without a tip of Glaze's; the
  // worker keeps it (background/background.js 'sketch'). Taken as the student is about to leave it (a press on a tab or on a link out
  // of the course), and after it changes, scrolls or stays, at most each 15 s per page; at most one each 0.6 s. Shown, as a
  // stand-in, only while a tab's frame first loads, at the window size it was taken at.
  // The page's own markers only: Glaze's panels in it (its To Do, widgets) load on their own time.
  const loading = (el) => !!el && [...el.querySelectorAll('.spinner, path[class*="makeStylesindeterminateSvg-"], .MuiSkeleton-root' + (ctx.site === 'canvas' ? ', .loading, [aria-busy="true"]' : ''))]
    .some((e) => shown(e) && !e.closest('[id^="gz-"], [class^="gz-"], [class*=" gz-"]'));
  const split = (path) => { const i = path.indexOf('?'); return i < 0 ? [path, ''] : [path.slice(0, i), path.slice(i + 1)]; };
  // What is on screen: a tab's frame, or this page.
  const surface = () => {
    const f = showing && frames.get(showing);
    if (!f) return { cid: ctx.courseId(), path: safePath(), doc: document };
    let d = null; try { d = f.el.contentDocument; } catch { /* gone */ }
    return { cid: showing, path: f.ready && d ? safePath(d.location.pathname, d.location.search) : null, doc: d, frame: f };
  };
  const petSurface = (petKey) => {
    if (!on || signedOut || framed || preview || !who || petKey !== `pet:${location.origin}/${who}` || !showing || pic || !host?.hasAttribute('data-on')) return null;
    const { doc, path, frame: f } = surface();
    try {
      if (!f?.ready || !f.el.isConnected || f.el.parentElement !== host || f.el.inert || f.el.style.visibility === 'hidden' || !doc?.body || f.uid !== who || f.accountDoc !== doc || doc.location.origin !== location.origin || !(showing === PAGE ? L.outside(doc.location.pathname, doc.location.search) : L.owns(path?.split('?')[0] || '', showing))) return null;
      return { doc, frame: f.el };
    } catch { return null; }
  };
  // The page on screen as navigation/coursetabs.js sketches it, in this window: a frame's where the frame is. Its colours as
  // painted, through a one-pixel canvas (any CSS colour the page computes: rgb, color-mix's, oklch's).
  let paint = null;
  const hexes = new Map();
  const hexOf = (css) => {
    if (!hexes.has(css)) {
      if (hexes.size > 500) hexes.clear();
      paint ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      paint.clearRect(0, 0, 1, 1); paint.fillStyle = '#0000'; paint.fillStyle = css; paint.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
      hexes.set(css, a < 8 ? null : '#' + [r, g, b, a].map((v) => v.toString(16).padStart(2, '0')).join(''));
    }
    return hexes.get(css);
  };
  const sketchOf = (cid, doc, frame) => {
    try {
      const at = frame ? frame.el.getBoundingClientRect() : { x: 0, y: 0 }, tab = tabs.find((x) => x.cid === cid);
      const bar = doc.getElementById('gz-ctabs'), r = shown(bar) && bar.getBoundingClientRect();
      const x = r && Math.max(0, Math.round(r.left + at.x)), y = r && Math.max(0, Math.round(r.top + at.y));
      const strip = r && Math.min(innerWidth, Math.round(r.right + at.x)) > x && Math.min(innerHeight, Math.round(r.bottom + at.y)) > y
        ? [x, y, Math.min(innerWidth, Math.round(r.right + at.x)) - x, Math.min(innerHeight, Math.round(r.bottom + at.y)) - y] : null;
      const name = (tab?.name || '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200);
      const boxes = L.sketch(doc, { w: innerWidth, h: innerHeight, dx: Math.round(at.x), dy: Math.round(at.y), name, colour: hexOf, skip: (el) => el.matches('.gz-tip, #gz-ctabs-frames, #gz-ctabs-say') });
      return { size: [innerWidth, innerHeight], top: Math.round(tab?.top || 0), name, strip, boxes };
    } catch { return null; }
  };
  let shooting = null, shotAt = -1e9;
  const shoot = () => {
    if (shooting) return shooting;
    const { cid, path, doc, frame } = surface();
    if (!on || signedOut || framed || preview || !cid || cid === PAGE || !path || !doc || ctx.holding() || document.visibilityState !== 'visible' || performance.now() - shotAt < 600) return Promise.resolve(null);
    if (safePath(...split(path)) !== path || loading(doc.body) || pic) return Promise.resolve(null);
    if (!frame) {
      if (!atView(path)) return Promise.resolve(null);
      const bar = shown(courseBar()) ? courseBar() : null;
      if (bar ? otherCourse(bar, cid) : !routed()) return Promise.resolve(null);
    }
    shotAt = performance.now();
    const same = () => { const next = surface(); return on && next.cid === cid && next.path === path && next.doc === doc; };
    shooting = new Promise((ok) => requestAnimationFrame(() => setTimeout(ok)))
      .then(() => { const s = same() && sketchOf(cid, doc, frame); return s ? send({ op: 'sketch', cid, path, ...s }) : null; })
      .then((x) => {
        if (!same()) { if (x?.snap) send({ op: 'forget', cid }); return null; }
        if (x?.snap?.cid === cid && x.snap.path === path) keep(x.snap);
        return x?.snap || null;
      }, () => null)
      .finally(() => { shooting = null; });
    return shooting;
  };
  const keep = (s) => {
    snaps.delete(s.cid);
    snaps.set(s.cid, s);
    for (const k of L.fit([...snaps.values()].map((x) => [x.cid, x.n, x.at]))) snaps.delete(k);
  };
  const fits = (s, url) => !!s && s.path === url && s.size?.[0] === innerWidth && s.size?.[1] === innerHeight && safePath(...split(url)) === url;
  let capTimer = 0;
  let capWhere = '';
  let capAt = 0;
  // The page on screen: a frame's own address, which moves without this page's.
  const where = () => `${showing ? surface().path : location.href} ${showing}`;
  const capped = () => capWhere === where() && Date.now() - capAt < 15000;
  const later = (wait = 1500) => {
    if (framed || capTimer || capped()) return;
    capTimer = setTimeout(() => {
      capTimer = 0;
      (globalThis.requestIdleCallback || setTimeout)(() => {
        if (capped()) return;
        const at = where();
        shoot().then((snap) => { if (snap) { capWhere = at; capAt = Date.now(); } });
      }, { timeout: 1000 });
    }, wait);
  };
  // Signing out forgets every picture: through the site's own link (onLeave), or through Glaze's bar, which signs out with
  // a click the page didn't make (Ultra) or with no link at all (Canvas), so it says so itself (bar.signout).
  const signOut = () => {
    if (framed) { if (ctx.site === 'canvas') toTop('signout'); return; }
    send({ op: 'drop', signout: true });
    revoke();
  };
  // Leaving through Ultra's own header (home, the course switcher), or a link out of the course: a picture first, taken on
  // the press, before Ultra starts changing the page. Ultra's sign-out (the main menu's "#" link) forgets them all.
  const onLeave = (e) => {
    if (!on || e.isTrusted === false) return;
    if (e.type === 'keydown') {
      if (e.key === 'Escape' && framed && !preview && ctx.site !== 'canvas') pass();
      return;
    }
    const el = e.target instanceof Element && e.target.closest('a[href], button, [role="button"], [role="link"]');
    if (!el || el.closest('#gz-ctabs')) return;
    const href = el.getAttribute('href') || '';
    if (e.type === 'click' && (ctx.site === 'canvas' ? /^\/logout(?:[/?#]|$)/.test(href) : el.closest('.MuiDrawer-paper, #base_tools') && (href === '#' || /logout/i.test(href)))) {
      signOut();
      return;
    }
    // Remember a panel before its close handler routes away, even between throttled passes.
    if (framed && !preview && ctx.site !== 'canvas' && e.type === 'click') pass();
    const cid = ctx.courseId();
    if (framed || showing || !cid || e.type !== 'pointerdown') return;
    if (el.closest('course-page-header, .MuiDrawer-paper, #base_tools') || (href.startsWith('/') && !href.includes(`/courses/${cid}/`))) shoot();
  };

  // ---- live tabs ------------------------------------------------------------------------------------------------
  // A tab picked from the strip runs in a frame of its own (#gz-ctabs-frames, over the whole window as a course in Ultra
  // is, above Glaze's footer), named gz-ctab:<course> so Glaze there works as on a page of its own (content.js solo). Ultra draws no menu
  // in a frame. Frames stay running while hidden, however long; at most LIVE of them, the least recently shown going
  // first, and a closed tab's at once. This page's own course is shown as itself. The strip in a frame sends its picks
  // here (toTop): a tab, a close, its page leaving its course (then this page goes there), its page changing (a fresh picture).
  // Each frame is a whole Ultra in this tab's one renderer and heap: the cap keeps the tab clear of running out of memory.
  const LIVE = 4;
  // Canvas: its pages outside a course (the Dashboard, the calendar, the Inbox) open in one more frame, kept like a tab's
  // but not one and not counted: the page around, and every tab's frame, keep running.
  const PAGE = 'page';
  const frames = new Map(); // cid (or PAGE) → { el, at (last shown), ready, dirty (live) }
  // Canvas: a frame's earlier pages stay live too, hidden, as Ultra's do while it routes in place: Back, or a link to one of
  // them, shows it at once (then loads it afresh under it). A link starts loading as it is pressed, and its page shows once
  // drawn, the one before staying on screen until then. At most KEEP earlier pages a frame, KEPT in all; never one with
  // unsaved work.
  const KEEP = 3, KEPT = 8;
  const spare = new Map(); // cid (or PAGE) → [frame], its earlier pages, oldest first
  const next = new Map(); // cid (or PAGE) → the frame loading to take its place: { go (shown when drawn), refresh (of a spare) }
  let popping = false; // Back or Forward is taking this page there: no new history entry
  // A page at `url`: a link without a fragment is that page at any of its own (the calendar's month, the Inbox's filter).
  const same = (path, url) => path === url || (!url.includes('#') && path.split('#')[0] === url);
  const pathOf = (f) => { try { const d = f?.el.contentDocument; return d && d.location.origin === location.origin && d.location.href !== 'about:blank' ? d.location.pathname + d.location.search + (ctx.site === 'canvas' ? d.location.hash || '' : '') : ''; } catch { return ''; } };
  const canvasContent = (d) => {
    const el = d.querySelector('#content, #main');
    return shown(el) && (el.childElementCount > 0 || !!el.textContent?.trim());
  };
  let showing = ''; // the course whose frame is on screen; '' for this page
  let shownFrom = ''; // this page's address when a frame covered it: if it changes, the student went somewhere here
  let host = null, pic = null, showTurn = 0, retryNote = null;
  const clearSlow = () => { retryNote?.remove(); retryNote = null; };
  const slowFrame = (cid, f) => {
    if (showing !== cid || !host) return;
    clearSlow(); unpicture(); f.el.style.visibility = '';
    const box = document.createElement('div'); box.className = 'gz-ctabs-retry';
    box.setAttribute('role', 'status');
    const text = document.createElement('p'); text.textContent = t('Course content is taking longer to load.');
    box.append(text);
    if (!f.dirty && !(spare.get(cid) || []).some((s) => s.dirty) && !next.get(cid)?.dirty) {
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = t('Retry');
      retry.addEventListener('click', () => { if (frames.get(cid) === f && !f.dirty) visit(cid); });
      box.append(retry);
    }
    const back = document.createElement('button'); back.type = 'button'; back.textContent = t('Go back');
    back.addEventListener('click', () => ctx.site === 'canvas' && closedCourse ? route('/courses') : show(''));
    box.append(back); host.append(box); retryNote = box;
  };
  const toTop = (op, m = {}) => { try { window.top.postMessage({ gzCtab: op, ...m }, location.origin); } catch { /* gone */ } };
  // ---- for a problem report (diagnostics/capture.js) ------------------------------------------------------------
  // What kind of field an edit came from, never its text: the report says why a frame counted as unsaved work.
  // Its words (camelCase split): a search or filter box, not "research".
  const searchBox = (el) => el.type === 'search' || el.getAttribute?.('role') === 'searchbox' || !!el.closest?.('[role="search"], search')
    || [el.name, el.id, el.placeholder, el.getAttribute?.('aria-label')].join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).some((w) => w === 'search' || w === 'filter');
  const fieldKind = (e) => {
    if (e.type === 'submit') return 'form';
    const el = e.composedPath?.()[0] || e.target;
    const tag = el?.localName;
    if (tag === 'select' || tag === 'textarea') return tag;
    if (tag === 'input') return ['checkbox', 'radio'].includes(el.type) ? el.type : searchBox(el) ? 'search' : `input:${el.type}`;
    return el?.isContentEditable ? 'contenteditable' : 'other';
  };
  const diag = (l, m) => { try { globalThis.GZ_DIAG?.log(l, m); } catch { /* never in the way */ } };
  const kinds = (w) => (w?.length ? w.map((x) => `${x.kind}${x.n > 1 ? ` x${x.n}` : ''}`).join(' ') : 'unknown');
  // A frame's 'edited' (its why checked: event and field kind only), kept as what was done there; unsaved work is asked
  // for when it matters (workIn).
  const edited = (doc, ev, kind) => {
    if (!on) return;
    const source = allFrames().find(([, f]) => f.el.contentDocument === doc);
    if (!source) return;
    const [cid, f] = source;
    const w = { ev, kind };
    const last = f.edits?.[f.edits.length - 1];
    if (last?.ev === w.ev && last.kind === w.kind) { last.n = (last.n || 1) + 1; return; }
    f.edits = [...(f.edits || []).slice(-4), w];
    diag('info', `coursetabs: ${cid} edited (${w.ev} ${w.kind})`);
  };
  // Whether a frame holds unsaved work now, asked of its own Glaze each time (trackWork, below): its function in Glaze's
  // world (Chrome, Safari), else its answer on the document (worlds that share no expandos; the most held wins, so a
  // page can't answer for it). No answer (a frame still loading, no Glaze there) holds nothing, as before any edit.
  const workIn = (f) => {
    let d = null; try { d = f.el.contentDocument; } catch { return []; }
    try { if (typeof d?.__gzCourseTabWork === 'function') return d.__gzCourseTabWork(); } catch { /* its reader is gone */ }
    if (typeof d?.dispatchEvent !== 'function') return [];
    let r = [];
    const hear = (e) => { try { const v = JSON.parse(e.detail); if (Array.isArray(v) && v.length > r.length) r = v.slice(0, 20).filter((x) => /^[a-z:-]{1,24}$/.test(x?.kind) && Number.isInteger(x.n)).map((x) => ({ kind: x.kind, n: x.n })); } catch { /* not Glaze's answer */ } };
    d.addEventListener('gz-ctab:held', hear);
    try { d.dispatchEvent(new CustomEvent('gz-ctab:ask')); } catch { /* gone */ } finally { d.removeEventListener('gz-ctab:held', hear); }
    return r;
  };
  const live = (f) => Object.defineProperty(f, 'dirty', { get: () => !!workIn(f).length, enumerable: true, configurable: true });
  // Every frame record with its course and role.
  const allFrames = () => [...[...frames].map(([k, f]) => [k, f, f.item ? 'item' : 'live']), ...[...spare].flatMap(([k, a]) => a.map((f) => [k, f, 'spare'])), ...[...next].map(([k, f]) => [k, f, 'next'])];
  const refused = (rule, counts) => {
    const held = allFrames().flatMap(([k, f, role]) => {
      const work = workIn(f);
      return work.length ? [`${k} ${role} ${kinds(work)}`] : [];
    });
    // The notice keeps only its rule (a report keeps known reasons alone); the counts and frames go beside it.
    diag('warn', `notice: Close a course tab before opening another to keep your unsaved work. (${rule})`);
    diag('warn', `coursetabs: refused (${rule}: ${counts}; unsaved: ${held.join(', ') || 'none'})`);
  };
  // The command palette asked for on this page (content.js's Ctrl+K, open: Glaze's bar's Search) while a tab's frame is
  // on screen: the frame's own, for the course or page shown, with the keyboard in it ('palette'). A frame whose Glaze
  // hasn't yet said it is drawn on screen ('drawn', the answer to 'visible') keeps the ask (f.cmd: 'key' or 'open') until
  // it does; a press meanwhile takes it back, and switching tabs drops it (show).
  const palette = (open = false) => {
    const f = on && !framed && !preview && showing && frames.get(showing);
    if (!f) return false;
    let live = false; try { live = f.ready && f.live === f.el.contentDocument; } catch { /* gone */ }
    if (live) cmdTo(f, open);
    else f.cmd = !open && f.cmd ? '' : open ? 'open' : 'key';
    return true;
  };
  const cmdTo = (f, open) => { f.el.focus({ preventScroll: true }); f.el.contentWindow?.postMessage({ gzCtab: 'palette', open }, location.origin); };
  // The sidebar (navigation/page/sidebar.js) works in the document on screen only: this page, or the tab's frame over it. A
  // frame learns which it is from the page around it ('visible'), and counts as hidden until then. Its record's changes
  // go through that page ('sidebar'), which sends them only for the frame on screen, signed in as the page is, and
  // answers that frame alone ('sidebar:ack', with the request's number and the gen it was asked with). A drawer open in
  // the frame keeps the page around it inert ('drawer') until it closes or the frame is no longer on screen.
  let told = null;
  const visible = () => (framed ? told === true : !showing);
  const asks = new Map();
  let askN = 0;
  const askSidebar = (key, ops, gen) => new Promise((res) => {
    if (!framed || told !== true) { res(null); return; }
    const n = ++askN;
    const timer = setTimeout(() => { if (asks.delete(n)) res(null); }, 15000);
    asks.set(n, { kind: 'sidebar', gen, res: (r) => { clearTimeout(timer); res(r); } });
    toTop('sidebar', { key, ops, gen, n });
  });
  // An answer to another question, or not with the gen it was asked with, is not this document's.
  const timerGen = Math.random().toString(36).slice(2);
  const askTimer = (op) => new Promise((res) => {
    if (!framed || told !== true || !['toggle', 'reset', 'advance'].includes(op)) { res(null); return; }
    const n = ++askN, gen = timerGen;
    const timer = setTimeout(() => { if (asks.delete(n)) res(null); }, 15000);
    asks.set(n, { kind: 'timer', gen, res: (r) => { clearTimeout(timer); res(r); } });
    toTop('timer', { op, n, gen });
  });
  const acked = (d, kind = 'sidebar') => {
    const a = asks.get(d.n);
    if (!a || a.kind !== kind || d.gen !== a.gen) return;
    asks.delete(d.n);
    a.res(kind === 'timer' ? { ok: d.ok === true, ...(d.ok === true && d.timer && typeof d.timer === 'object' && { timer: d.timer }), ...(d.ok === true && Number.isFinite(d.advanced) && { advanced: d.advanced }) }
      : { ok: d.ok === true, gen: d.gen, ...(d.ok === true && d.rec && typeof d.rec === 'object' && { rec: d.rec }) });
  };
  const drawer = (v) => { if (framed) toTop('drawer', { on: !!v }); };
  // Released as soon as its frame is hidden (made inert) or goes, whatever hid it.
  let drawerFrom = null, drawerInert = [], drawerWatch = null;
  const drawerOff = () => { drawerFrom?.el.removeEventListener('load', drawerOff); drawerWatch?.disconnect(); drawerWatch = null; for (const e of drawerInert) e.inert = false; drawerInert = []; drawerFrom = null; };
  const drawerOn = (src) => {
    drawerOff();
    if (!currentFrame(showing, src) || typeof MutationObserver !== 'function') return;
    drawerFrom = src;
    for (const e of document.body.children) if (e !== host && !e.inert && !['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE'].includes(e.tagName)) { e.inert = true; drawerInert.push(e); }
    src.el.addEventListener('load', drawerOff);
    drawerWatch = new MutationObserver(() => { if (!currentFrame(showing, src)) drawerOff(); });
    drawerWatch.observe(src.el, { attributes: true, attributeFilter: ['inert', 'style'] });
    drawerWatch.observe(host, { childList: true });
    drawerWatch.observe(document.body, { childList: true });
  };
  const currentFrame = (from, src) => {
    try {
      const doc = src.el.contentDocument;
      return on && !signedOut && from === showing && frames.get(from) === src && src.ready && !pic && !!host
        && src.el.isConnected && src.el.parentNode === host && !src.el.inert && src.el.style.visibility !== 'hidden' && src.el.style.display !== 'none'
        && !!who && src.uid === who && !!doc?.body && src.accountDoc === doc && doc.location.origin === location.origin
        && !!(from === PAGE ? pageable(doc.location.pathname) && L.outside(doc.location.pathname, doc.location.search) : L.owns(doc.location.pathname, from));
    } catch { return false; }
  };
  // Document review may hide Glaze chrome only for the owned, authenticated document currently on screen.
  const relayReview = (from, src, e) => {
    const d = e.data;
    if (e.origin !== location.origin || e.source !== src.el.contentWindow || Array.isArray(d) || d.gzCtab !== 'review'
      || typeof d.on !== 'boolean' || Object.keys(d).length !== 2 || !currentFrame(from, src)) return;
    const doc = src.el.contentDocument;
    ctx.need('courses/page/docreview.js', () => globalThis.GZ_DOCREVIEW).then(() => {
      const current = () => currentFrame(from, src) && src.el.contentDocument === doc && ctx.on()
        && GZ_DOCREVIEW.pathOK(ctx.site, doc.location.pathname) && doc.documentElement.hasAttribute('data-gz-review-focus') && doc.documentElement.hasAttribute('data-gz-review');
      if (!GZ_DOCREVIEW.relayable(e, location.origin, src.el.contentWindow, currentFrame(from, src) && src.el.contentDocument === doc)) return;
      if (d.on && !current()) return;
      GZ_DOCREVIEW.chrome(d.on, { el: src.el, current });
    }, () => {});
  };
  const relayTimer = (from, src, d) => {
    if (!Number.isSafeInteger(d.n) || d.n < 1 || typeof d.gen !== 'string' || !d.gen || d.gen.length > 64 || !['toggle', 'reset', 'advance'].includes(d.op)) return;
    const doc = src.el.contentDocument;
    const ack = (r) => { try { if (src.el.contentDocument === doc) src.el.contentWindow?.postMessage({ gzCtab: 'timer:ack', n: d.n, gen: d.gen, ok: r?.ok === true, ...(r?.ok === true && { timer: r.timer, advanced: r.advanced }) }, location.origin); } catch { /* gone */ } };
    if (!currentFrame(from, src)) { ack(null); return; }
    try { chrome.runtime.sendMessage({ type: 'glaze:widgetTimer', op: d.op }, (r) => ack(chrome.runtime.lastError ? null : r)); } catch { ack(null); }
  };
  const relay = (from, src, d) => {
    if (!Number.isSafeInteger(d.n) || typeof d.gen !== 'string') return;
    const doc = src.el.contentDocument;
    const ack = (r) => { try { if (src.el.contentDocument === doc) src.el.contentWindow?.postMessage({ gzCtab: 'sidebar:ack', n: d.n, gen: d.gen, ok: r?.ok === true, ...(r?.ok === true && r.rec && { rec: r.rec }) }, location.origin); } catch { /* gone */ } };
    const current = () => currentFrame(from, src) && src.el.contentDocument === doc;
    if (!current()) { ack(null); return; }
    (globalThis.GZ_SIDEBAR ? Promise.resolve() : ctx.need('navigation/sidebar.js', () => globalThis.GZ_SIDEBAR)).then(() => {
      if (!current() || !globalThis.GZ_SIDEBAR?.relayable(d, ctx.site === 'canvas' ? 'canvas' : 'ultra', location.origin, who)) { ack(null); return; }
      try { chrome.runtime.sendMessage({ type: 'glaze:sidebar', key: d.key, ops: d.ops }, (r) => ack(chrome.runtime.lastError ? null : r)); } catch { ack(null); }
    }, () => ack(null));
  };
  let movedTimer = 0;
  const moved = () => { clearTimeout(movedTimer); movedTimer = setTimeout(() => toTop('moved'), 500); };
  const lay = () => {
    if (!host) return;
    const foot = document.getElementById('gz-footer');
    const r = shown(foot) ? foot.getBoundingClientRect() : null;
    // Canvas's footer is in flow and can precede its late-mounted app. Its position must never collapse the frame.
    host.style.bottom = `${r ? Math.max(0, Math.round(ctx.site === 'canvas' ? r.height : innerHeight - r.top)) : 0}px`;
  };
  const drop = (cid, replacing = false) => {
    items.delete(cid);
    for (const s of spare.get(cid) || []) { s.fresh?.off(); s.el.remove(); }
    spare.delete(cid);
    dropNext(cid);
    const f = frames.get(cid);
    if (!f) return;
    f.fresh?.off();
    f.unwatch?.();
    if (drawerFrom === f) drawerOff();
    if (showing === cid) nudge();
    f.el.remove();
    frames.delete(cid);
    if (waiting === cid) { ++showTurn; wait(''); }
    if (showing === cid && !replacing) show('');
  };
  const dropNext = (cid) => { const g = next.get(cid); if (!g) return; clearTimeout(g.cool); clearTimeout(g.tick); g.clean?.(); g.el.remove(); next.delete(cid); turning(); if (g.reveal && waiting === cid) wait(''); };
  // Safari can leave a changed frame off screen until this page composites again. Wait for its DOM to settle, then
  // change its layer now and a second later. The watch ends within 8 s; nothing runs at rest or on other browsers.
  // The browser stays the same, but a reload can invalidate the runtime before a later frame or visibility event.
  const safari = (() => { try { return !!globalThis.chrome?.runtime?.getURL('').startsWith('safari-web-extension:'); } catch { return false; } })();
  let nudgeStop = null;
  const nudge = (f, moved = false) => {
    if (!f) { nudgeStop?.(); nudgeStop = null; return; }
    if (!safari) return;
    const path = pathOf(f);
    if (moved && (!path || f.painted === path)) return; // scroll reports use 'moved' too
    nudge();
    f.painted = path;
    let doc; try { doc = f.el.contentDocument; } catch { return; }
    if (!doc?.body || document.visibilityState !== 'visible') return;
    let timer = 0, limit = 0, reset = 0, raf = 0, mo = null, restore = null;
    const current = () => on && frames.get(showing) === f && f.el.isConnected
      && document.visibilityState === 'visible' && f.el.contentDocument === doc;
    const once = () => {
      if (!current()) return;
      restore?.();
      const was = f.el.style.transform || '', priority = f.el.style.getPropertyPriority?.('transform') || '';
      const value = `${was && was !== 'none' ? was + ' ' : ''}translateZ(0)`;
      f.el.style.setProperty('transform', value, priority);
      const applied = f.el.style.transform;
      restore = () => {
        clearTimeout(reset); cancelAnimationFrame(raf);
        if (f.el.style.transform === applied) f.el.style.setProperty('transform', was, priority);
        restore = null;
      };
      void f.el.offsetWidth;
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => restore?.()); });
      reset = setTimeout(() => restore?.(), 200); // animation frames may stop in a background tab
    };
    nudgeStop = () => { clearTimeout(timer); clearTimeout(limit); mo?.disconnect(); restore?.(); };
    const paint = () => {
      clearTimeout(timer); clearTimeout(limit); mo?.disconnect(); mo = null;
      once(); timer = setTimeout(once, 1000);
    };
    if (!moved) { paint(); return; } // showing an already drawn page
    const quiet = () => { clearTimeout(timer); timer = setTimeout(paint, 300); };
    mo = new MutationObserver(quiet);
    mo.observe(doc.body, { subtree: true, childList: true, characterData: true });
    limit = setTimeout(paint, 8000);
    quiet();
  };
  // Canvas loads a whole page for each link, which here would end every tab's frame; Ultra routes in place, so its frames
  // live on. With a frame running, a plain click on a link to a course page opens it in that course's frame instead (made
  // if new), and in a tab's frame a link to another course goes to that course's frame: the page around never reloads.
  // A download, a link to a part of the same page or one opened elsewhere goes as the browser would take it.
  // Run after the page's handlers: Canvas action links may submit a form or cancel navigation themselves.
  const onCourseLink = (e) => {
    if (!on || !e.isTrusted || preview || e.defaultPrevented) return;
    const a = anchorOf(e);
    if (!a || a.closest('form, #gz-ctabs')
      || a.matches('[data-method], [data-remote], [data-confirm], [onclick], [role="button"]')
      || (!a.target && document.querySelector('base[target]'))) return;
    toFrame(e, a);
  };
  // The link pressed, inside a shadow root too (Glaze's bar), where the page's target is the root's host.
  const anchorOf = (e) => (e.composedPath?.() || []).find((n) => n instanceof Element && n.localName === 'a' && n.hasAttribute('href'))
    || (e.target instanceof Element && e.target.closest('a[href]'));
  const toFrame = (e, a) => {
    if (a.localName !== 'a' || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.defaultPrevented || a.hasAttribute('download')
      || (a.target && a.target !== '_self') || a.origin !== location.origin) return false;
    const page = L.safe(a.pathname, a.search) || L.outside(a.pathname, a.search), url = page && page + a.hash;
    if (!url || /\/files\/\d+\/download/.test(a.pathname) || (a.hash && page === location.pathname + location.search)) return false;
    const cid = a.pathname.match(/^\/courses\/(\d+)/)?.[1] || '';
    // In a frame: its own pages (a course's, or the page frame's outside one) are turned to by the page around, which
    // keeps this one live; another course's or the page frame's go there; the same page again reloads, as it would.
    const mine = framed && (cid ? cid === framed : framed === PAGE);
    if (framed ? (!cid && !pageable(a.pathname)) || (mine && url === location.pathname + location.search)
      : !goes(cid, a.pathname) || (!showing && url === location.pathname + location.search)) return false;
    e.preventDefault();
    e.stopPropagation();
    if (framed) toTop(mine ? 'go' : 'open', { url }); else (cid ? openAt(cid, url) : openPage(url));
    return true;
  };
  // A page outside a course that can take the page frame: not signing in or out, nor Canvas's own API.
  const pageable = (path) => !/^\/(?:login|logout|api)(?:[/?#]|$)/.test(path);
  // Validate the page and query separately from its anchor, preserving both through a frame handoff or history entry.
  const canvasURL = (path) => {
    if (typeof path !== 'string' || path.length >= 1300) return null;
    const i = path.indexOf('#'), page = i < 0 ? path : path.slice(0, i);
    const url = L.safe(...split(page)) || L.outside(...split(page));
    return url ? url + (i < 0 ? '' : path.slice(i)) : null;
  };
  // On the page itself, where a link goes: a course's page to that course's frame, a page outside a course to the page
  // frame. This page never reloads: it stays, live, under them (Back shows it again).
  const goes = (cid, path) => (cid ? true : pageable(path));
  // A press on a link to a page of a frame that runs: that page starts loading now, ahead of the click (turnTo).
  const onPress = (e) => {
    // Not a touch: it may only be the start of a scroll.
    if (!on || !e.isTrusted || preview || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.pointerType === 'touch') return;
    const a = anchorOf(e);
    if (a && !a.hasAttribute('download') && (!a.target || a.target === '_self') && (a.target || !document.querySelector('base[target]'))
      && !a.closest('form, #gz-ctabs') && !a.matches('[data-method], [data-remote], [data-confirm], [onclick], [role="button"]')) warm(a.href);
  };
  const warm = (href) => {
    let u; try { u = new URL(String(href), location.href); } catch { return; }
    if (u.origin !== location.origin || /\/files\/\d+\/download/.test(u.pathname) || !pageable(u.pathname) || acts(u.pathname)) return;
    const page = L.safe(u.pathname, u.search) || L.outside(u.pathname, u.search), url = page && page + u.hash, cid = u.pathname.match(/^\/courses\/(\d+)/)?.[1] || PAGE;
    // Not the page on screen, nor this page itself (shown as it is: openPage).
    if (!url || page === (framed ? location.pathname + location.search : pathOf(frames.get(cid)).split('#')[0]) || (!framed && page === location.pathname + location.search)) return;
    if (framed) { if (cid === framed) toTop('warm', { url }); }
    else if (frames.get(cid)?.ready) turnTo(cid, url, true);
  };
  // A course page in its course's frame: kept and sent there if it runs (unless it holds unsaved work, then shown as it is),
  // else made, with a tab if the course has none.
  const openAt = (cid, url) => {
    if (!tabs.some((x) => x.cid === cid)) { visitTab(cid); draw(); }
    const x = tabs.find((y) => y.cid === cid);
    if (!x) return;
    x.at = Date.now();
    let f = frames.get(cid);
    if (ctx.site === 'canvas' && f && !f.away && same(f.ready ? pathOf(f) : f.url, url)) {
      if (f.ready) turnTo(cid, url);
      save();
      return reveal(cid);
    }
    // Canvas, a frame that runs: turned to that page, this one kept (with any unsaved work in it).
    const turn = ctx.site === 'canvas' && !!f?.ready && !f.away;
    if (turn) {
      const r = turnTo(cid, url);
      if (r === false) return;
      // A frame not on screen shows once its new page is drawn: never first the page it had.
      if (awaitDrawn(cid, r)) { x.path = url; x.top = 0; save(); return; }
    }
    else if (f?.dirty) say('{name} has unsaved work, so it stays where it was.', 'openAt', { name: labelFor(cid, x.name || t('Course'), x.code) });
    else if (f) { stamp(cid, url); if (!load(cid, f, url)) return; }
    else {
      hostIn();
      if (!room()) return;
      stamp(cid, url);
      f = open(cid, url);
    }
    if (turn || !f?.dirty) { x.path = url; x.top = 0; }
    if (ctx.site === 'canvas' && cid === closedCourse) closedCourse = '';
    save();
    reveal(cid);
  };
  // A page outside a course: this page itself when it is that one, else the page frame (made if new), as a tab's.
  const openPage = (url) => {
    if (url === location.pathname + location.search) { if (showing) stamp('', url); return reveal(''); }
    let f = frames.get(PAGE);
    if (ctx.site === 'canvas' && f && !f.away && same(f.ready ? pathOf(f) : f.url, url)) {
      if (f.ready) turnTo(PAGE, url);
      return reveal(PAGE);
    }
    if (ctx.site === 'canvas' && f?.ready && !f.away) { const r = turnTo(PAGE, url); if (r === false || awaitDrawn(PAGE, r)) return; }
    else if (f?.dirty) say('This page has unsaved work, so it stays where it was.', 'openPage');
    else if (f) { stamp(PAGE, url); if (!load(PAGE, f, url)) return; }
    else {
      hostIn();
      stamp(PAGE, url);
      f = open(PAGE, url);
    }
    reveal(PAGE);
  };
  // A frame's page, loaded in place (the page before it gone), as the browser would.
  const load = (cid, f, url) => {
    try { f.stale = f.el.contentDocument; f.el.contentWindow.location.assign(location.origin + url); } catch { return false; }
    f.url = url;
    f.away = false;
    f.ready = false;
    f.retried = false;
    watch(cid, f);
    return true;
  };

  // ---- a frame's pages (Canvas) -----------------------------------------------------------------------------------
  // History: each page turned to by a link is an entry of this page's (its address unchanged, its state saying which frame
  // and page), so Back and Forward come back here (onPop) and turn the frames, this page never reloading.
  const onScreen = () => (showing ? { cid: showing, url: pathOf(frames.get(showing)) } : { cid: '', url: location.pathname + location.search });
  // Which entry is which, by the Navigation API's entry key: in Chrome this content script's world reads history.state
  // as it was when it last wrote it, not afresh. Where the API is missing, the entries' own state says.
  const turns = new Map(); // entry key → { cid, url }
  const entry = () => { try { return globalThis.navigation?.currentEntry?.key || ''; } catch { return ''; } };
  const turnHere = () => turns.get(entry()) || (!entry() && history.state?.gzTurn) || null;
  const stamp = (cid, url) => {
    if (popping || ctx.site !== 'canvas' || preview || framed) return;
    try {
      // The entry left is the page's own: its state stays as the page set it (a key to it is enough).
      const current = turnHere();
      const before = current || onScreen();
      if (before.cid === cid && before.url === url) return;
      if (!current) {
        if (entry()) turns.set(entry(), onScreen());
        else history.replaceState({ ...(history.state && typeof history.state === 'object' ? history.state : {}), gzTurn: onScreen() }, '');
      }
      history.pushState({ gzTurn: { cid, url } }, '');
      if (entry()) turns.set(entry(), { cid, url });
    } catch { /* not allowed here */ }
  };
  const restamp = (cid, url, key = entry()) => {
    if (key) turns.set(key, { cid, url });
    else try { history.replaceState({ ...history.state, gzTurn: { cid, url } }, ''); } catch { /* not allowed here */ }
  };
  const onPop = () => {
    const s = turnHere();
    if (!on || !s || typeof s.cid !== 'string' || typeof s.url !== 'string' || (s.cid && s.cid !== PAGE && !L.validId(s.cid, ctx.site))) return;
    const url = canvasURL(s.url);
    for (const [c, g] of [...next]) if (g.go) dropNext(c); // a page still on its way is no longer where the student goes
    popping = true;
    try {
      if (!s.cid) show('');
      else if (frames.get(s.cid)?.ready) {
        const g = url && url !== pathOf(frames.get(s.cid)) ? turnTo(s.cid, url) : null;
        if (g !== false && !awaitDrawn(s.cid, g)) reveal(s.cid);
      }
      else if (url) { if (s.cid === PAGE) openPage(url); else openAt(s.cid, url); }
    } finally { popping = false; }
  };
  // To a page of a frame: one of its earlier pages at that address (shown at once, then loaded afresh under it), else a
  // new page loading hidden (one being loaded from a press, ahead), shown once drawn. `warm`: from a press, only loading.
  const turnTo = (cid, url, warm = false, push = true) => {
    const f = frames.get(cid);
    if (!f || !host) return;
    const kept = (spare.get(cid) || []).find((s) => same(pathOf(s), url));
    let g = next.get(cid);
    if (warm) { if (kept || g?.go || (g?.url === url && !g.refresh)) return; }
    else if (same(pathOf(f), url)) { if (!g?.refresh) dropNext(cid); if (push && !popping) stamp(cid, url); return; }
    else if (kept) { dropNext(cid); swap(cid, kept, push && !popping); fresh(cid, kept); return; }
    if (!warm && !canKeep(cid)) return false;
    if (g && (g.url !== url || g.refresh)) { dropNext(cid); g = null; }
    g ||= pend(cid, url);
    clearTimeout(g.cool);
    // Pressed, never clicked (dragged off): let go of it.
    if (warm) { g.cool = setTimeout(() => { if (next.get(cid) === g && !g.go) dropNext(cid); }, 10000); return; }
    // Its entry now, on the click (a browser lets Back skip one made later, without the student's gesture).
    if (!g.go) {
      if (push && !popping) stamp(cid, url);
      g.key = entry();
      g.turn = turnHere();
    }
    g.go = true;
    turning();
    if (g.drawn) landed(cid, g);
    return g;
  };
  const awaitDrawn = (cid, g) => {
    if (showing === cid || !g?.go || next.get(cid) !== g) return false;
    g.reveal = ++showTurn; // a later selection, even of the page already on screen, cancels this reveal
    wait(cid);
    return true;
  };
  const turning = () => host?.toggleAttribute('data-turning', [...next.values()].some((g) => g.go));
  // Drawn: its content laid out, Glaze's look on it (content.js, at document start), any scroll it puts back done. A fresh
  // copy of a page on screen waits for it to finish loading, to come in unnoticed.
  const pend = (cid, url, extra = {}) => {
    const g = live({ el: frameEl(cid, url, frames.get(cid).el.title), at: Date.now(), ready: false, url, ...extra });
    guardFrame(cid, g);
    next.set(cid, g);
    host.prepend(g.el);
    const t0 = performance.now();
    const step = () => {
      if (next.get(cid) !== g) return;
      let d = null; try { d = g.el.contentDocument; } catch { /* another site */ }
      const late = performance.now() - t0;
      // A redirect outside this origin must never reload the page being kept (which may hold edits).
      if (!d) {
        if (!g.loaded && late < 8000) { g.tick = setTimeout(step, 30); return; }
        const go = g.go; dropNext(cid);
        if (go) { if (g.key ? entry() === g.key : turnHere() === g.turn) restamp(cid, pathOf(frames.get(cid))); say("That page can't open inside a course tab, so the course is back. Open its link with Ctrl or Cmd to see it in a new tab.", 'redirect'); }
        return;
      }
      if (pathOf(g) && d.readyState !== 'loading' && canvasContent(d) && !d.documentElement.matches('[data-gz-placing]')
        && !loading(d.body) && (!g.refresh || d.readyState === 'complete')) {
        g.drawn = true;
        if (g.go || g.refresh) landed(cid, g);
        return;
      }
      if (g.refresh && late > 15000) return dropNext(cid);
      // Slow: shown as it loads, as the browser would show it.
      if (g.go && late > 8000) { g.drawn = true; g.slow = true; return landed(cid, g); }
      g.tick = setTimeout(step, 30);
    };
    g.tick = setTimeout(step, 0);
    return g;
  };
  const landed = (cid, g) => {
    if (next.get(cid) !== g) return;
    next.delete(cid);
    clearTimeout(g.cool);
    clearTimeout(g.tick);
    g.clean?.();
    turning();
    const f = frames.get(cid), path = pathOf(g);
    if (!f) return g.el.remove();
    // Taken out of its frame's pages (a redirect to another course, or out of one): there, as a link to it goes.
    if (path && !(cid === PAGE ? !/^\/courses\/\d+/.test(path) : L.owns(split(path.split('#')[0])[0], cid))) {
      g.el.remove();
      if (!g.go) return;
      const u = canvasURL(path), c = u && u.match(/^\/courses\/(\d+)/)?.[1];
      // The redirect belongs to the entry made by the click, even if another course has since been picked.
      const current = g.key ? entry() === g.key : turnHere() === g.turn;
      if (u && pageable(split(u)[0])) {
        if (g.key || current) restamp(c || PAGE, u, g.key);
        if (current) {
          const was = popping; popping = true;
          try { if (c) openAt(c, u); else openPage(u); } finally { popping = was; }
        }
      } else if (current) restamp(cid, pathOf(f));
      return;
    }
    if (g.refresh) {
      const s = g.refresh;
      g.refresh = null; // (the copy replaced must not stay reachable from the one replacing it)
      if (f !== s || s.dirty || s.touched) return g.el.remove();
      try { const a = g.el.contentDocument.scrollingElement, b = s.el.contentDocument.scrollingElement; a.scrollTop = b.scrollTop; a.scrollLeft = b.scrollLeft; } catch { /* gone */ }
      return swap(cid, g, false, false);
    }
    // Its entry, made on the click, gets the address it ended at (a redirect).
    if (path && path !== g.url && (g.key || turnHere() === g.turn)) restamp(cid, path, g.key);
    swap(cid, g, false);
    if (g.reveal === showTurn && frames.get(cid) === g) reveal(cid);
  };
  // `g` takes its frame's place: the page before it kept (or gone, for a fresh copy of it), and on screen if its frame is.
  const swap = (cid, g, push, keepOld = true) => {
    const f = frames.get(cid);
    if (keepOld && !canKeep(cid, g)) { g.el.remove(); if (g.key ? entry() === g.key : turnHere() === g.turn) restamp(cid, pathOf(f)); return false; }
    if (showing === cid) globalThis.GZ_DOCREVIEW?.restoreChrome();
    const focused = !!f && document.activeElement === f.el;
    if (drawerFrom === f) drawerOff();
    wake(g);
    if (push) stamp(cid, pathOf(g));
    spare.set(cid, (spare.get(cid) || []).filter((s) => s !== g));
    g.ready = true;
    // Its account heard of later is no new document to wait for ('account').
    try { g.accountDoc = g.el.contentDocument; } catch { /* gone */ }
    g.at = Date.now();
    frames.set(cid, g);
    if (f && f !== g) {
      f.at = Date.now();
      if (keepOld) { spare.get(cid).push(f); rest(f); } else f.el.remove();
    }
    trim();
    const x = cid !== PAGE && tabs.find((y) => y.cid === cid), p = x && L.placeOf(...split(pathOf(g).split('#')[0]));
    if (p?.path && x.path !== p.path) { x.path = p.path; x.top = 0; save(); }
    g.el.style.visibility = showing === cid ? '' : 'hidden';
    g.el.inert = showing !== cid;
    if (f && f !== g) { f.el.style.visibility = 'hidden'; f.el.inert = true; f.el.contentWindow?.postMessage({ gzCtab: 'visible', on: false }, location.origin); }
    if (g.slow) { g.ready = false; watch(cid, g); }
    if (showing !== cid) return;
    hoist();
    g.el.contentWindow?.postMessage({ gzCtab: 'visible', on: g.ready }, location.origin);
    if (focused) g.el.focus();
    globalThis.GZ_PET_WORLD?.refresh();
    globalThis.GZ_NAVBAR_UI?.sync();
    keepPage();
    later(600);
  };
  // An earlier page shown again: loaded afresh under it (a submission, a module item viewed since), taking its place at
  // the same scroll unless the student has begun using it.
  const fresh = (cid, s) => {
    // Embedded editors don't bubble their input events to Canvas, so even a "clean" page may hold their unsaved work.
    if (s.dirty || acts(pathOf(s)) || s.el.contentDocument?.querySelectorAll('iframe').length) return;
    s.touched = false;
    try {
      const d = s.el.contentDocument, events = ['pointerdown', 'keydown', 'focusin', 'input', 'change', 'submit'], touch = () => { s.touched = true; };
      for (const ev of events) d.addEventListener(ev, touch, true);
      pend(cid, pathOf(s), { refresh: s, clean: () => { for (const ev of events) d.removeEventListener(ev, touch, true); } });
    } catch { /* gone */ }
  };
  // Pages that do something as they load (a quiz attempt, a tool launched, a submission): never loaded ahead or again
  // unasked.
  const acts = (path) => /\/(?:quizzes\/\d+\/take|assessment\/_\d+_\d+\/attempt|external_tools|lti|sessionless_launch|submissions)(?:[/?#]|$)/.test(path);
  // A kept page is quiet as a page left behind: its media paused; embedded documents stay live, since a tool may hold
  // unsaved work we can't observe. After a moment it isn't drawn at all (no style, layout, paint or
  // animation frames, about half of what a hidden Canvas page costs while idle), its scroll noted to put back.
  const rest = (f) => {
    clearTimeout(f.resting);
    // Its media paused, in its own frames too (Canvas's media comments); another site's video or audio player stopped,
    // put back as it shows again. Other embeds (a tool, an editor) may hold work: they stay as they are.
    const quiet = (d, n) => {
      for (const m of d.querySelectorAll('video, audio')) if (!m.paused) m.pause();
      for (const e of d.querySelectorAll('iframe')) {
        let inner = null; try { inner = e.contentDocument; } catch { /* another site */ }
        if (inner) { if (n < 2) quiet(inner, n + 1); }
        else if (PLAYER.test(e.src) && !e.hasAttribute('data-gz-rest')) { e.setAttribute('data-gz-rest', e.src); e.src = 'about:blank'; }
      }
    };
    try { quiet(f.el.contentDocument, 0); } catch { /* gone */ }
    f.resting = setTimeout(() => {
      if (![...spare.values()].some((a) => a.includes(f))) return;
      try { const sc = f.el.contentDocument.scrollingElement; f.scroll = [sc.scrollTop, sc.scrollLeft]; } catch { /* gone */ }
      f.el.style.display = 'none';
    }, 3000);
  };
  const wake = (f) => {
    clearTimeout(f.resting);
    try {
      if (f.el.style.display === 'none') {
        f.el.style.display = '';
        const sc = f.el.contentDocument.scrollingElement;
        if (f.scroll) [sc.scrollTop, sc.scrollLeft] = f.scroll;
      }
      const back = (d, n) => {
        for (const e of d.querySelectorAll('iframe')) {
          if (e.hasAttribute('data-gz-rest')) { e.src = e.getAttribute('data-gz-rest'); e.removeAttribute('data-gz-rest'); continue; }
          let inner = null; try { inner = e.contentDocument; } catch { /* another site */ }
          if (inner && n < 2) back(inner, n + 1);
        }
      };
      back(f.el.contentDocument, 0);
    } catch { /* gone */ }
  };
  // Read-only document viewers: a student goes into one to scroll a file, and nothing typed there is lost.
  const VIEWER = /^https:\/\/(([\w-]+\.)*canvadocs\.instructure\.com\/|view\.officeapps\.live\.com\/|docs\.google\.com\/(viewer|gview)[?/]|drive\.google\.com\/file\/d\/[\w-]+\/preview|([\w-]+\.)*box\.com\/embed\/|onedrive\.live\.com\/embed)/;
  const PLAYER = /^https:\/\/([\w-]+\.)*(youtube(-nocookie)?\.com|vimeo\.com|kaltura\.com|instructuremedia\.com|panopto\.(com|eu)|vidgrid\.com|wistia\.(com|net)|loom\.com|echo360\.(org|net)|yuja\.com|brightcove\.net|mediasite\.com|dailymotion\.com|soundcloud\.com|spotify\.com)\//;
  // Dirty pages cannot be evicted to enforce the cache bounds. Keep the student on their current page when full.
  const canKeep = (cid, replacing) => {
    const f = frames.get(cid);
    if (!f?.dirty) return true;
    const own = (spare.get(cid) || []).filter((s) => s !== replacing && s.dirty).length;
    const all = [...spare.values()].flat().filter((s) => s !== replacing && s.dirty).length;
    if (own < KEEP && all < KEPT) return true;
    refused('canKeep', `${own} of KEEP ${KEEP} kept in ${cid}, ${all} of KEPT ${KEPT} in all`);
    say(t('Close a course tab before opening another to keep your unsaved work.'));
    return false;
  };
  // Earlier pages past KEEP a frame or KEPT in all: the least recently shown go, never one with unsaved work.
  const trim = () => {
    let n = [...spare.values()].reduce((k, a) => k + a.length, 0);
    const old = [...spare].flatMap(([cid, a]) => a.map((f) => [cid, f])).filter(([, f]) => !f.dirty).sort((a, b) => a[1].at - b[1].at);
    for (const [cid, f] of old) {
      const a = spare.get(cid);
      if (n <= KEPT && a.length <= KEEP) continue;
      f.el.remove();
      spare.set(cid, a.filter((s) => s !== f));
      n--;
    }
  };
  // Canvas: a frame still loading with no picture of its page stays off screen and the page on screen stays put, its tab
  // marked as loading, until the frame is ready, as a browser keeps a page until the next one can be drawn. With a picture
  // it shows at once, under that picture, as on Ultra.
  let waiting = '';
  const mark = () => { for (const e of list?.children || []) { set(e, 'data-loading', e.dataset.courseId === waiting ? '' : null); set(e, 'aria-busy', e.dataset.courseId === waiting ? 'true' : null); } };
  const wait = (cid) => {
    if (waiting === cid) return;
    waiting = cid;
    mark();
    if (showing) frames.get(showing)?.el.contentWindow?.postMessage({ gzCtab: 'loading', cid }, location.origin);
  };
  const reveal = (cid) => {
    if (ctx.site !== 'canvas') return show(cid);
    const turn = ++showTurn;
    wait(cid);
    if (cid && cid !== PAGE && !frames.has(cid) && on) {
      hostIn();
      if (!room()) { wait(''); return; }
      open(cid);
    }
    const f = cid && frames.get(cid);
    if (!f || f.ready || f.slow) return show(cid);
    // Its stand-in drawn at once, so the switch goes straight from this page to it, with no bare ground between.
    const go = (s) => {
      if (turn !== showTurn || waiting !== cid || frames.get(cid) !== f || f.ready || f.slow || !fits(s, f.url)) return;
      keep(s);
      show(cid);
    };
    const s = snaps.get(cid);
    if (s) go(s); else if (cid !== PAGE) send({ op: 'get', cid }).then((r) => { if (r?.snap?.cid === cid) go(r.snap); });
  };
  const hostIn = () => { if (!host) { host = document.createElement('div'); host.id = 'gz-ctabs-frames'; document.body.append(host); } };
  // At most LIVE frames: the least recently shown one without unsaved work makes room.
  const room = () => {
    if (frames.size - frames.has(PAGE) < LIVE) return true;
    const old = [...frames].filter(([k, f]) => !f.dirty && !(spare.get(k) || []).some((s) => s.dirty) && !next.get(k)?.dirty
      && k !== PAGE && (ctx.site !== 'canvas' || k !== showing)).sort((a, b) => a[1].at - b[1].at)[0];
    if (!old) { refused('room', `${frames.size - frames.has(PAGE)} of LIVE ${LIVE} frames`); say(t('Close a course tab before opening another to keep your unsaved work.')); return false; }
    drop(old[0], true);
    return true;
  };
  // A frame is shown once rendered course content has settled, and a cold one once its own view is ready (data-gz-boot,
  // navigation/page/feedback.js): its stand-in stays till then. A stalled initial about:blank can be retried once;
  // slow native pages keep loading, with their form state intact, rather than becoming falsely ready.
  const watch = (cid, f) => {
    f.unwatch?.();
    const turn = f.watch = {};
    let t0 = performance.now();
    let changed = t0, mo = null, doc = null, timer = 0;
    const scrolled = () => { changed = performance.now(); };
    const clean = () => {
      mo?.disconnect();
      clearTimeout(timer); doc?.removeEventListener?.('scroll', scrolled, true);
      f.resumeWatch = null;
      mo = null; doc = null;
    };
    f.unwatch = clean;
    f.slow = false;
    const step = () => {
      if (frames.get(cid) !== f || f.watch !== turn) return clean();
      if (document.hidden) { f.resumeWatch = step; return; }
      f.resumeWatch = null;
      let d = null; try { d = f.el.contentDocument; } catch { /* gone */ }
      const now = performance.now();
      if (d && d !== doc && d.body && (ctx.site === 'canvas' ? d.location.origin === location.origin : d.location.pathname.startsWith('/ultra/'))) {
        clean();
        doc = d;
        changed = now;
        mo = new MutationObserver(() => { changed = performance.now(); });
        mo.observe(d.body, { subtree: true, childList: true });
        d.addEventListener('scroll', scrolled, { capture: true, passive: true });
      }
      const built = doc && doc === d && doc !== f.stale && (cid === PAGE ? !/^\/courses\/\d+/.test(doc.location.pathname) : L.owns(doc.location.pathname, cid)) && (ctx.site === 'canvas' ? canvasContent(doc) : [doc.querySelector('.bb-course-navigation'), doc.querySelector('.routed-page')].some(shown))
        && !loading(doc.body) && !doc.documentElement.matches('[data-gz-placing], [data-gz-boot]') && !f.adopting;
      if (built && now - changed > 300) {
        clean();
        f.slow = false;
        f.ready = true;
        f.stale = null;
        if (waiting === cid && showing !== cid) { show(cid); return; }
        if (waiting === cid) wait('');
        if (showing === cid) { clearSlow(); f.el.style.visibility = ''; unpicture(); hoist(); f.el.contentWindow?.postMessage({ gzCtab: 'visible', on: true }, location.origin); nudge(f); globalThis.GZ_PET_WORLD?.refresh(); globalThis.GZ_NAVBAR_UI?.sync(); later(600); }
        return;
      }
      // Its own strip drawn (a slow page shown as it loads) or gone again: this page's leaves it, or comes back over it.
      if (showing === cid) hoist();
      if (now - t0 > 8000 && !f.slow) {
        if (d?.location.href === 'about:blank' && d.body && !d.body.childElementCount && !f.dirty && !f.retried) {
          f.retried = true;
          t0 = now;
          f.el.src = location.origin + f.url;
        } else {
          f.slow = true;
          if (waiting === cid && showing !== cid) show(cid);
          else if (showing === cid) { if (waiting === cid) wait(''); slowFrame(cid, f); }
        }
      }
      timer = setTimeout(step, f.slow ? 1000 : 50);
    };
    step();
  };
  const open = (cid, url) => {
    const x = tabs.find((y) => y.cid === cid);
    if (!x && !(cid === PAGE && url)) return null;
    url ||= L.target(x, P().place);
    const kept = cid !== PAGE && adopt(cid, url, x);
    if (kept) return kept;
    const el = frameEl(cid, url, cid === PAGE ? t('Canvas') : x.name || t('Course'));
    const f = live({ el, at: Date.now(), ready: false, url });
    frames.set(cid, f);
    guardFrame(cid, f);
    host.prepend(el);
    watch(cid, f);
    return f;
  };
  const guardFrame = (cid, f) => {
    const el = f.el;
    // A frame taken to another site (a script, a form: links are caught in the frame) can't be read, nor shown as a course:
    // that page opens in a new tab, as far as the browser lets us say which, and the frame goes back to its course.
    el.addEventListener('load', () => {
      f.loaded = true;
      if (frames.get(cid) !== f) return;
      let away = false;
      try {
        if (cid === PAGE && el.contentWindow.location.href === 'about:blank') return;
        away = el.contentWindow.location.origin !== location.origin;
      } catch { away = true; }
      if (!away) { f.bounced = false; return; }
      const active = showing === cid || cid === PAGE && waiting === cid;
      const x = cid !== PAGE && tabs.find((y) => y.cid === cid);
      // The page's requested URL may itself redirect off-site, and so may a course's home once the school's sign-in has
      // expired: never reload that redirect in a loop. A course goes back once; off-site again before its own site loads,
      // it goes.
      if (cid === PAGE || f.bounced) drop(cid);
      else { f.bounced = true; el.src = location.origin + (x ? L.target(x, false) : f.url); }
      if (active) say("That page can't open inside a course tab, so the course is back. Open its link with Ctrl or Cmd to see it in a new tab.", 'redirect');
    });
  };
  const frameEl = (cid, url, title) => {
    const el = document.createElement('iframe');
    el.name = `gz-ctab:${cid}`;
    el.title = title;
    el.allow = 'fullscreen; clipboard-write; autoplay; camera; microphone; display-capture';
    el.src = location.origin + url; // absolute: Ultra's <base href> is its CDN
    el.style.visibility = 'hidden'; // until shown (show())
    el.inert = true;
    return el;
  };
  // ---- ahead of a click (Ultra) -------------------------------------------------------------------------------------
  // Course tabs opened ahead of time (tabs.ahead). The standby: one more Ultra, booted hidden at idle on a light page of
  // its own (STANDBY_AT), so that a tab picked with no live frame opens as a route in an Ultra already running (about
  // 0.4 s on a real site) instead of a fresh boot (about 1.1 s). It is no tab's and doesn't count against LIVE. Picked
  // (open), it becomes that course's frame (adopt): named for it, then routed in place by its own Glaze (adoptHere), in
  // place of its own page in history. With no route in time it loads the course afresh, as a frame made for it does
  // (adopting). The next one boots at the next idle. Never adopted past its limit (tabs.renew), it is renewed then, on
  // screen. A press on a course's tab, or the pointer resting on it, starts its frame before the click shows it (warmTab).
  const STANDBY = 'standby', STANDBY_AT = '/ultra/profile', ADOPT_ACK = 2000, ADOPT_ROUTE = 5000;
  let standby = null, standbyTimer = 0, standbyIdle = 0, standbyMiss = 0, hoverTimer = 0, hoverCid = '';
  const ahead = () => ctx.site === 'ultra' && on && !preview && !signedOut && P().ahead !== false;
  // A tab with no live frame, other than this page's own course.
  const useful = () => tabs.some((x) => x.cid !== ctx.courseId() && !frames.has(x.cid));
  const unStandby = (miss = false) => { if (!standby) return; clearTimeout(standby.timer); standby.el.remove(); standby = null; if (miss) standbyMiss++; };
  const stopAhead = () => {
    clearTimeout(standbyTimer); standbyTimer = 0;
    (globalThis.cancelIdleCallback || clearTimeout)(standbyIdle); standbyIdle = 0;
    clearTimeout(hoverTimer); hoverTimer = 0; hoverCid = '';
    unStandby();
  };
  // From each sync. Booted once this page and every frame have settled, on screen (hidden, at its next visibilitychange:
  // onVisibility); a spinner that never goes waits about 20 s. One that went wrong (off Ultra, never ready, never routed)
  // makes the next wait longer; after three, none. One past its limit goes at once, before the next boots: it would never
  // be adopted, and two never run at once. A limit changed since its renewal was armed arms it again.
  const standbyLater = (wait = 2500, tries = 0) => {
    if (standby && !standby.el.isConnected) standby = null; // (its host went with the tabs)
    if (!ahead()) { stopAhead(); return; }
    if (framed || !who) { unStandby(); return; }
    if (standby && !standbyYoung(standby)) unStandby();
    else if (standby?.limit && standby.limit !== standbyLimit()) standbyArm(standby);
    if (standby || standbyTimer || standbyIdle || standbyMiss >= 3 || !loaded || !useful()) return;
    standbyTimer = setTimeout(() => {
      standbyTimer = 0;
      standbyIdle = (globalThis.requestIdleCallback || setTimeout)(() => {
        standbyIdle = 0;
        if (standby || !ahead() || framed || !who || !useful() || document.visibilityState !== 'visible') return;
        if (tries < 8 && (loading(document.body) || [...frames.values()].some((f) => !f.ready && !f.slow))) return standbyLater(2500, tries + 1);
        bootStandby();
      }, { timeout: 5000 });
    }, wait * 4 ** standbyMiss);
  };
  const bootStandby = () => {
    hostIn();
    const s = { at: Date.now(), el: frameEl(STANDBY, STANDBY_AT, ''), loaded: null, uid: '', accountDoc: null, timer: 0 };
    s.el.addEventListener('load', () => {
      let ultra = false; try { const w = s.el.contentWindow.location; ultra = w.origin === location.origin && w.pathname.startsWith('/ultra/'); } catch { /* another site */ }
      if (standby === s && !ultra) { unStandby(true); standbyLater(); }
    });
    standbyCheck(s);
    standby = s;
    host.prepend(s.el);
  };
  // Ready within 30 s, else let go of (a miss); then renewed at its limit (standbyArm).
  const standbyCheck = (s) => {
    s.timer = setTimeout(() => {
      if (standby !== s) return;
      if (!usable(s)) { unStandby(true); standbyLater(); return; }
      standbyArm(s);
    }, 30000);
  };
  // Its renewal at the limit as set now (s.limit). A clock set back can leave it young when that comes: checked again at
  // its new age.
  const standbyArm = (s) => {
    clearTimeout(s.timer);
    s.limit = standbyLimit();
    s.timer = setTimeout(() => { if (standby !== s) return; standbyLater(); if (standby === s) standbyArm(s); }, Math.min(s.limit, s.at + s.limit - Date.now()));
  };
  // How long one waits (tabs.renew, minutes): an older one's account check is too old to carry into a course.
  const standbyLimit = () => P().renew * 60000;
  const standbyYoung = (s) => !s.at || Date.now() - s.at < standbyLimit();
  // Ready to take a course: its Glaze in (loaded) and signed in as this page, still on a page of Ultra's outside a course.
  const usable = (s) => {
    try {
      const d = s.el.contentDocument;
      return standbyYoung(s) && !!d?.body && s.el.isConnected && s.loaded === d && s.accountDoc === d && !!who && s.uid === who && d.location.origin === location.origin
        && d.location.pathname.startsWith('/ultra/') && !L.courseOf(d.location.pathname, d.location.search);
    } catch { return false; }
  };
  // The standby, named for course `cid` and ready to go to `url` (adopt, or aside for a fresh outline: freshen).
  const take = (cid, url, x) => {
    if (!standby) return null;
    const s = standby;
    clearTimeout(s.timer);
    standby = null;
    if (!ahead() || !usable(s) || !L.owns(url.split(/[?#]/)[0], cid) || acts(url)) { s.el.remove(); standbyLater(); return null; }
    const el = s.el, doc = el.contentDocument;
    // Its name is what a later load of it boots as (content.js tabFrame).
    el.name = `gz-ctab:${cid}`;
    try { el.contentWindow.name = el.name; } catch { /* gone */ }
    el.title = x?.name || t('Course');
    el.removeAttribute('data-ready');
    // What its own page already drew (before) never counts as the course routed.
    const f = live({ el, at: Date.now(), ready: false, url, uid: s.uid, accountDoc: doc,
      adopting: { doc, at: performance.now(), ok: false, failed: false, before: [...doc.querySelectorAll('.bb-course-navigation, .routed-page')] } });
    standbyLater();
    return f;
  };
  const adopt = (cid, url, x) => {
    const f = take(cid, url, x);
    if (!f) return null;
    frames.set(cid, f);
    guardFrame(cid, f);
    watch(cid, f);
    adopting(cid, f);
    f.el.contentWindow.postMessage({ gzCtab: 'adopt', cid, url }, location.origin);
    return f;
  };
  // Its route, by state: its Glaze's answer within ADOPT_ACK, then its course drawn within ADOPT_ROUTE; else the course
  // loads afresh in it, unless something was typed there. A document of its own (a load) is watch's alone.
  const adopting = (cid, f) => {
    const a = f.adopting;
    const step = () => {
      if (frames.get(cid) !== f || f.adopting !== a) return;
      let d = null; try { d = f.el.contentDocument; } catch { /* another site */ }
      if (d !== a.doc || f.ready) { f.adopting = null; return; }
      // An instant copy hides the new native bar while Ultra fills its tool. That still proves the adoption routed.
      const copied = f.copied === d && !!d.getElementById('gz-instant');
      const routed = a.ok && L.owns(d.location.pathname, cid) && [d.querySelector('.bb-course-navigation'), d.querySelector('.routed-page')].some((e) => e && !e.closest?.('#gz-instant') && (shown(e) || copied) && !a.before.includes(e));
      const late = a.failed || performance.now() - a.at > (a.ok ? ADOPT_ROUTE : ADOPT_ACK);
      if (!routed && !late) { setTimeout(step, 50); return; }
      f.adopting = null;
      if (routed) standbyMiss = 0;
      else { standbyMiss++; if (!f.dirty) load(cid, f, f.url); }
      // On screen with no stand-in over it: shown as it loads from now on, as picture() does for any frame.
      if (showing === cid && !f.ready && !pic) f.el.style.visibility = '';
    };
    setTimeout(step, 50);
  };
  // In the standby: its course, from the page around it. It becomes that course's frame, then goes there in place.
  const adoptHere = (cid, url) => {
    if (framed !== STANDBY) return;
    const ok = ctx.site === 'ultra' && L.validId(cid, 'ultra') && typeof url === 'string' && url.length < 1300 && url.startsWith('/') && L.owns(url.split(/[?#]/)[0], cid);
    if (ok) {
      framed = cid; awayFrom = ''; last = undefined; lastPath = ''; restored = false;
      try { window.name = `gz-ctab:${cid}`; } catch { /* the page around named it too */ }
      // Absolute: Ultra's <base href> is its CDN. In place of the standby's page: Back goes where it went before.
      try { history.replaceState(null, '', location.origin + url); dispatchEvent(new PopStateEvent('popstate', { state: null })); } catch { toTop('adopted', { cid, ok: false }); return; }
    }
    toTop('adopted', { cid, ok });
    if (ok) pass();
  };
  const warmTab = (cid) => {
    if (!ahead() || !L.validId(cid, ctx.site)) return;
    if (framed) { if (framed !== STANDBY && cid !== framed) toTop('warm', { cid }); return; }
    // Never past LIVE: only a click makes room.
    if (!who || cid === showing || frames.has(cid) || cid === ctx.courseId() || frames.size - frames.has(PAGE) >= LIVE) return;
    const x = tabs.find((x) => x.cid === cid);
    if (!x || acts(L.target(x, P().place))) return;
    hostIn();
    open(cid);
  };
  // The course tab under a pointer: this strip's or Glaze's bar's (its shadow root is open), never their pin or close.
  const pointed = (e) => {
    for (const n of e.composedPath?.() || []) {
      if (!(n instanceof Element)) continue;
      if (n.matches('.gz-ctab-x, .gz-ctab-pin') || (n.dataset?.act && n.dataset.act !== 'tab')) return '';
      if (n.dataset?.act === 'tab' || (n.classList.contains('gz-ctab') && n.closest('#gz-ctabs'))) return n.dataset.cid || n.dataset.courseId || '';
    }
    return '';
  };
  // A press, or about 150 ms of rest on the same tab. Not a touch: it may be the start of a scroll.
  const onPoint = (e) => {
    if (!e.isTrusted || e.pointerType === 'touch' || !ahead() || (e.type === 'pointerout' && e.relatedTarget)) return;
    const cid = e.type === 'pointerout' || drag?.on ? '' : pointed(e);
    if (e.type === 'pointerdown') {
      clearTimeout(hoverTimer); hoverCid = '';
      if (cid && !e.button && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) warmTab(cid);
      return;
    }
    if (cid === hoverCid) return;
    clearTimeout(hoverTimer);
    hoverCid = cid;
    if (cid) hoverTimer = setTimeout(() => { if (hoverCid === cid) warmTab(cid); }, 150);
  };
  // The standby's Glaze (in, signed in: hidden as any frame), an adopted frame's answer, and a press in the frame on screen.
  const onAhead = (e) => {
    const d = e.data;
    if (e.origin !== location.origin || typeof d?.gzCtab !== 'string' || !on || preview) return;
    if (framed) {
      if (e.source !== window.top) return;
      if (d.gzCtab === 'adopt') adoptHere(d.cid, d.url);
      else if (d.gzCtab === 'route') routeHere(d.url, d.push === true);
      else if (d.gzCtab === 'item') itemMode = d.on === true && framed !== STANDBY;
      else if (d.gzCtab === 'demote') demoteHere();
      return;
    }
    const s = standby;
    if (s && e.source === s.el.contentWindow) {
      let doc = null; try { doc = s.el.contentDocument; } catch { /* gone */ }
      if (d.gzCtab === 'loaded') { s.loaded = doc; e.source.postMessage({ gzCtab: 'visible', on: false }, location.origin); }
      else if (d.gzCtab === 'account' && L.validId(d.uid, ctx.site)) {
        if (who && d.uid !== who) { send({ op: 'drop', signout: true }); revoke(); return; }
        s.uid = d.uid; s.accountDoc = doc;
      }
      s.el.toggleAttribute('data-ready', usable(s));
      return;
    }
    // A course's frame, or one kept beside it (its outline under an item, a fresh outline on its way).
    const [cid, f] = [...frames, ...[...spare].flatMap(([k, a]) => a.map((g) => [k, g]))].find(([, g]) => g.el.contentWindow === e.source) || [];
    if (!f) return;
    if (d.gzCtab === 'copy') return copyFrom(cid, f, d.on === true);
    const live = frames.get(cid) === f, it = items.get(cid);
    // An item frame's Glaze told what it is: at its first word, and again once it listens (a cold frame's first word comes earlier).
    if ((d.gzCtab === 'loaded' || d.gzCtab === 'account') && live && f.item) post(f, { gzCtab: 'item', on: !!it?.open });
    if (d.gzCtab === 'adopted' && f.adopting && d.cid === cid) { if (d.ok === true) f.adopting.ok = true; else f.adopting.failed = true; }
    else if (d.gzCtab === 'warm' && live && cid === showing && typeof d.cid === 'string') warmTab(d.cid);
    else if (d.gzCtab === 'item' && live && cid === showing && typeof d.url === 'string' && d.url.length < 1300) itemFrom(cid, f, d.url);
    // Ultra's own way back in the item (its close, its link to Course Content), or its route there seen late.
    else if (d.gzCtab === 'itemback' && live && f.item && it?.open) closeItem(cid, 'ultra');
    else if (d.gzCtab === 'moved' && live && f.item && it?.open && L.outlineOf(pathOf(f).split('?')[0]) === cid) closeItem(cid, 'ultra');
    else if (d.gzCtab === 'account' && f.cold && L.validId(d.uid, ctx.site)) {
      if (d.uid !== who) { send({ op: 'drop', signout: true }); revoke(); return; }
      f.uid = d.uid; f.accountDoc = f.el.contentDocument;
    }
    else if (d.gzCtab === 'drawn') {
      if (f.fresh?.asked) finishFresh(cid, f);
      else if (live && f.item && it?.open) {
        // The item drawn over its outline: the outline hides under it.
        if (it.base && frames.get(cid) !== it.base) { showEl(it.base, false); post(it.base, { gzCtab: 'visible', on: false }); }
        if (waiting === cid) wait('');
        if (d.hid > STALE || f.stale) staleCheck(cid, f);
      } else if (live && cid === showing && (d.hid > STALE || f.stale)) staleCheck(cid, f);
    }
  };
  // ---- Course Content kept (Ultra) ----------------------------------------------------------------------------------
  // Course Content kept ready (tabs.keep). Ultra builds a course's outline afresh, at its top, each time the student comes
  // back to it from an item it opens in the outline's place (a document, an overview…). Here such an item opens over the
  // outline instead, in an item frame (the standby taken, else a fresh load), with an entry of its own in history; the
  // outline stays live under it, scrolled as it was. Back (the browser's, Ultra's close in the item, its link to Course
  // Content) shows it again at once. The item frame, free again, is routed in place to that outline and, once drawn and
  // given its scroll, takes its place while the student is still (the old one becomes the standby): nothing done in the
  // item is missing from what shows. An outline shown again after STALE hidden is renewed the same way. A tab's outline is
  // its frame, kept in spare under the item; this page's own course's is this page, the item showing as its frame.
  const STALE = 120000, QUIET = 1000, OUTLINE = '.js-content-outline, .course-outline-content, .bb-course-navigation';
  const items = new Map(); // cid → { url, base (the outline's frame; null: this page), open, from, key (history entries), back }
  const itemPrefix = Math.random().toString(36).slice(2);
  let itemN = 0, pageAway = 0, tabAway = 0, frameEpoch = 0;
  const itemEntry = (state = history.state) => entry() || (typeof state?.gzItemKey === 'string' ? state.gzItemKey : '');
  const stopKeeping = () => {
    for (const [cid, g] of [...frames, ...[...spare].flatMap(([k, a]) => a.map((g) => [k, g]))]) if (g.fresh || g.cold) {
      g.fresh?.off(); clearTimeout(g.coldTimer);
      if (g.dirty) continue;
      if (frames.get(cid) === g) { if (showing === cid) show(''); frames.delete(cid); }
      else spare.set(cid, (spare.get(cid) || []).filter((f) => f !== g));
      g.el.remove();
    }
    items.clear();
  };
  let itemMode = false; // (in an item frame) its way back to the outline closes it
  const keeping = () => ctx.site === 'ultra' && on && !preview && !signedOut && P().keep !== false;
  const post = (f, m) => { try { f.el.contentWindow?.postMessage(m, location.origin); } catch { /* gone */ } };
  const showEl = (f, yes) => { f.el.style.visibility = yes ? '' : 'hidden'; f.el.inert = !yes; };
  // Its item state, open only while its item frame is the course's frame (a tab let go of takes its frames with it).
  const itemAt = (cid) => { const s = items.get(cid); if (s?.open && frames.get(cid)?.item !== cid) items.delete(cid); return items.get(cid); };
  // A plain click on an item link on Course Content (opened over it), or, in an item frame, on its link back (a close).
  const onItemClick = (e) => {
    if (!keeping() || !e.isTrusted || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = anchorOf(e);
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    // Ultra's <base href> is its CDN: its own paths resolve against this site.
    const raw = a.getAttribute('href').trim();
    let u; try { u = new URL(raw, raw.startsWith('/') ? location.origin : location.href); } catch { return; }
    const cid = framed ? (framed !== STANDBY ? framed : '') : !showing ? ctx.courseId() : '';
    if (!cid || u.origin !== location.origin) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (itemMode) { if (L.outlineOf(u.pathname) === cid) { stop(); itemMode = false; toTop('itemback'); } return; }
    if (L.outlineOf(location.pathname) !== cid || L.itemOf(u.pathname, u.search, cid) !== 'item') return;
    const url = u.pathname + u.search + u.hash;
    if (framed) { stop(); toTop('item', { url }); } else if (openItem(cid, url) !== false) stop();
  };
  // From a tab's frame on its outline; refused, it goes there itself, as Ultra would have.
  const itemFrom = (cid, f, url) => {
    let u; try { u = new URL(url, location.origin); } catch { return; }
    const ok = u.origin === location.origin && L.outlineOf(pathOf(f).split('?')[0]) === cid && L.itemOf(u.pathname, u.search, cid) === 'item' && openItem(cid, u.pathname + u.search + u.hash) !== false;
    if (!ok) post(f, { gzCtab: 'route', url: u.pathname + u.search + u.hash, push: true });
  };
  // `again`: Forward to its entry, made already. false: Ultra may route itself; null: a safety refusal consumes the click.
  const openItem = (cid, url, again = false) => {
    if (framed || !keeping() || itemAt(cid)?.open) return false;
    const x = tabs.find((y) => y.cid === cid);
    let mine = frames.get(cid);
    const base = showing === cid && mine && !mine.item ? mine : !showing && cid === ctx.courseId() && (!mine || mine.item) ? null : undefined;
    if (!x || base === undefined || (base && !base.ready)) return false;
    // A freed item frame on its way to the outline is that outline by now: let go of (the standby the item can take).
    for (const g of base ? spare.get(cid) || [] : []) if (g.fresh || g.cold) { g.fresh?.off(); spare.set(cid, spare.get(cid).filter((y) => y !== g)); retire(g); }
    if (mine?.fresh) { mine.fresh.off(); mine.item = null; }
    // An item frame kept for its unsaved work, at this address: shown again as it was.
    const kept = (base ? spare.get(cid) || [] : mine ? [mine] : []).find((g) => g.item === cid && g.url === url);
    const own = (spare.get(cid) || []).filter((g) => g !== kept && g.dirty).length, all = [...spare.values()].flat().filter((g) => g !== kept && g.dirty).length;
    if (own >= KEEP || all >= KEPT) {
      refused('item', `${own} of KEEP ${KEEP} kept in ${cid}, ${all} of KEPT ${KEPT} in all`);
      say(t('Close a course tab before opening another to keep your unsaved work.'));
      return null;
    }
    for (const g of base ? spare.get(cid) || [] : []) if (g !== kept && !g.dirty) {
      spare.set(cid, spare.get(cid).filter((y) => y !== g)); retire(g);
    }
    if (!base && mine && mine !== kept) { if (mine.dirty) return false; frames.delete(cid); retire(mine); mine = null; }
    hostIn();
    if (!base && !kept && !room()) return false;
    if (base) { frames.delete(cid); spare.set(cid, [base, ...(spare.get(cid) || []).filter((g) => g !== kept)]); }
    let it = kept;
    if (it) frames.set(cid, it); else it = open(cid, url);
    it.item = cid; it.url = url; it.el.style.zIndex = '1';
    if (base) it.el.inert = false; // watch reveals this course's new frame in place, without show()
    const s = items.get(cid);
    if (again && s) Object.assign(s, { url, base, open: true, back: false });
    else {
      let from = itemEntry(), key = `${itemPrefix}:${++itemN}`;
      try {
        if (!from) {
          from = `${itemPrefix}:${++itemN}`;
          history.replaceState({ ...(history.state && typeof history.state === 'object' ? history.state : {}), gzItemKey: from }, '');
        }
        history.pushState({ gzItem: cid, gzItemKey: key }, '');
      } catch { /* not allowed here */ }
      key = entry() || key;
      items.set(cid, { url, base, open: true, from, key, back: false });
    }
    post(it, { gzCtab: 'item', on: true });
    if (it.ready) { if (base) { showEl(it, true); post(it, { gzCtab: 'visible', on: true }); } else show(cid); }
    else if (!base) wait(cid); // watch shows it once drawn; this page stays until then
    return true;
  };
  // how: 'back' (history), 'ultra' (its own close: its entry is gone back over too).
  const closeItem = (cid, how) => {
    const s = items.get(cid), it = frames.get(cid);
    if (!s?.open || it?.item !== cid) return;
    s.open = false;
    if (waiting === cid) { ++showTurn; wait(''); }
    post(it, { gzCtab: 'item', on: false });
    it.el.style.zIndex = '';
    const base = s.base && (spare.get(cid) || []).includes(s.base) ? s.base : null;
    if (base) {
      spare.set(cid, [...spare.get(cid).filter((g) => g !== base), it]);
      frames.set(cid, base);
      showEl(it, false);
      post(it, { gzCtab: 'visible', on: false });
      if (showing === cid) { showEl(base, true); post(base, { gzCtab: 'visible', on: true }); if (document.activeElement === it.el) base.el.focus(); }
    } else if (showing === cid) show('');
    if (how === 'ultra' && s.key && itemEntry() === s.key) { s.back = true; try { history.back(); } catch { /* not allowed here */ } }
    // The item kept for its work: the standby renews the outline instead.
    if (!it.dirty) freshen(cid, it, base, L.outlineOf(pathOf(it).split('?')[0]) === cid);
    else staleCheck(cid, base);
  };
  const onItemPop = (e) => {
    if (framed || !on) return;
    const k = itemEntry(e.state);
    for (const cid of [...items.keys()]) {
      const s = itemAt(cid);
      if (!s) continue;
      if (s.open && (!k || k !== s.key)) { if (k && k === s.from) e.stopImmediatePropagation(); closeItem(cid, 'back'); }
      else if (!s.open && k && k === s.key) { e.stopImmediatePropagation(); openItem(cid, s.url, true); }
      else if (s.back && k && k === s.from) { s.back = false; e.stopImmediatePropagation(); }
    }
  };
  // The element Course Content scrolls in (Ultra's panel-wrap), else the page.
  const outlineScroller = (doc) => {
    const el = doc?.querySelector('.js-content-outline, .course-outline-content');
    for (let p = el; p && p !== doc.body; p = p.parentElement) if (/^(auto|scroll|overlay)$/.test(doc.defaultView.getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
    return doc?.scrollingElement || null;
  };
  // `g` (hidden) routed to course `cid`'s outline, to take the place of `base`'s (null: this page's) once drawn, at its scroll,
  // with the student still. `built`: it already is that outline, built by Ultra itself (its own way back).
  const freshen = (cid, g, base, built = false, url = `/ultra/courses/${cid}/outline`) => {
    let d = null; try { d = g.el.contentDocument; } catch { /* another site */ }
    const outline = L.outlineOf(url.split('?')[0]) === cid, allowed = () => outline ? keeping() : ctx.site === 'ultra' && on && !signedOut;
    if (!d?.body || !allowed() || base?.dirty || g.dirty) return;
    const t0 = performance.now();
    const matches = (doc) => outline ? L.outlineOf(doc?.location.pathname) === cid : (doc?.location.pathname + (doc?.location.search || '')) === url;
    const fr = g.fresh = { cid, base, url, outline, matches, epoch: frameEpoch, doc: d, before: built ? [] : [...d.querySelectorAll(OUTLINE)], acted: -Infinity, changed: t0, asked: 0, timer: 0 };
    // Checked again on the asynchronous drawn reply: a timer's last check cannot authorize a later swap.
    fr.current = () => {
      try {
        const bd = base ? base.el.contentDocument : document;
        const here = base ? frames.get(cid) === base && showing === cid : !showing && ctx.courseId() === cid && (frames.get(cid) === g || (spare.get(cid) || []).includes(g));
        return fr.epoch === frameEpoch && allowed() && !base?.dirty && !g.dirty && !fr.edited && performance.now() - t0 <= 20000 && g.el.isConnected && g.el.contentDocument === fr.doc
          && here && (base?.item || !items.get(cid)?.open) && matches(bd);
      } catch { return false; }
    };
    const docs = [document];
    try { if (base?.el.contentDocument) docs.push(base.el.contentDocument); } catch { /* gone */ }
    const act = () => { fr.acted = performance.now(); };
    const edit = (e) => { if (e.isTrusted) fr.edited = true; };
    const EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
    const EDITS = ['input', 'change', 'submit'];
    for (const doc of docs) for (const ev of EVENTS) doc.addEventListener(ev, act, { capture: true, passive: true });
    for (const doc of docs) for (const ev of EDITS) doc.addEventListener(ev, edit, true);
    const mo = new MutationObserver(() => { fr.changed = performance.now(); });
    mo.observe(d.body, { subtree: true, childList: true });
    fr.off = () => {
      clearTimeout(fr.timer); clearTimeout(fr.settle); mo.disconnect();
      for (const doc of docs) {
        for (const ev of EVENTS) doc.removeEventListener(ev, act, { capture: true });
        for (const ev of EDITS) doc.removeEventListener(ev, edit, true);
      }
      if (g.fresh === fr) g.fresh = null;
    };
    if (!built && !g.adopting) post(g, { gzCtab: 'route', url: fr.url }); // (a standby taken is routed by its adoption)
    const step = () => {
      if (g.fresh !== fr) return;
      const now = performance.now();
      let gd = null; try { gd = g.el.contentDocument; } catch { /* gone */ }
      // Moved on (another item, page or tab), or too long: the fresh copy goes.
      if (!fr.current()) return dropFresh(cid, g);
      if (fr.asked && now - fr.asked > 3000) fr.asked = 0;
      // Drawn anew and settled, the student still: its Glaze readies itself as shown (visible), then says so (finishFresh).
      if (!fr.asked && now - fr.acted > QUIET && now - fr.changed > 300 && matches(gd) && !loading(gd.body) && (!g.cold || g.uid === who && g.accountDoc === gd)
        && [...gd.querySelectorAll(outline ? OUTLINE : '.routed-page, .bb-course-navigation')].some((e) => shown(e) && !fr.before.includes(e))) { fr.asked = now; post(g, { gzCtab: 'visible', on: true }); }
      fr.timer = setTimeout(step, 100);
    };
    fr.timer = setTimeout(step, 100);
  };
  // At the same scroll, still unmoved: in its place in one frame. Else hidden again, for the next still moment.
  const finishFresh = (cid, g) => {
    const fr = g.fresh, base = fr.base;
    if (!fr.current() || !fr.matches(g.el.contentDocument) || g.cold && (g.uid !== who || g.accountDoc !== g.el.contentDocument)) return dropFresh(cid, g);
    // Told it shows, its Glaze marks it up again: swapped once that is done (300 ms quiet, 2 s at most), never shifting on screen.
    const now = performance.now();
    if (fr.asked && now - Math.max(fr.changed, fr.asked) < 300 && now - fr.asked < 2000) {
      clearTimeout(fr.settle);
      fr.settle = setTimeout(() => { if (g.fresh === fr && fr.asked) finishFresh(cid, g); }, 100);
      return;
    }
    let from = null, to = null; try { from = outlineScroller(base ? base.el.contentDocument : document); to = outlineScroller(g.el.contentDocument); } catch { /* gone */ }
    const top = from ? from.scrollTop : 0;
    if (to) to.scrollTop = top;
    if (performance.now() - fr.acted < QUIET || !to || Math.abs(to.scrollTop - top) > 1) { fr.asked = 0; post(g, { gzCtab: 'visible', on: false }); return; }
    fr.off();
    Object.assign(g, { item: base?.item || null, cold: false, adopting: null, ready: true, url: fr.url, at: Date.now() });
    if (base) {
      const focused = document.activeElement === base.el;
      spare.set(cid, (spare.get(cid) || []).filter((x) => x !== g && x !== base));
      frames.set(cid, g);
      showEl(g, true);
      showEl(base, false);
      post(base, { gzCtab: 'visible', on: false });
      retire(base);
      if (focused) g.el.focus({ preventScroll: true });
    } else {
      const old = frames.get(cid);
      spare.set(cid, (spare.get(cid) || []).filter((f) => f !== g));
      if (old && old !== g) spare.set(cid, [...(spare.get(cid) || []), old]);
      frames.set(cid, g);
      show(cid);
    }
  };
  const dropFresh = (cid, g) => {
    g.fresh?.off();
    post(g, { gzCtab: 'visible', on: false });
    if (g.dirty) return;
    if (frames.get(cid) === g) { if (showing === cid) return; frames.delete(cid); } else spare.set(cid, (spare.get(cid) || []).filter((x) => x !== g));
    retire(g);
  };
  // A frame no longer needed: the next standby if there is none (its Glaze goes back to waiting), else gone.
  const retire = (f) => {
    clearTimeout(f.coldTimer);
    f.el.style.zIndex = '';
    showEl(f, false);
    let doc = null; try { doc = f.el.contentDocument; } catch { /* another site */ }
    if (standby || !ahead() || framed || !doc || f.uid !== who) { f.el.remove(); return; }
    f.el.name = `gz-ctab:${STANDBY}`;
    try { f.el.contentWindow.name = f.el.name; } catch { /* gone */ }
    post(f, { gzCtab: 'demote' });
    const s = { at: Date.now(), el: f.el, loaded: doc, uid: f.uid, accountDoc: f.accountDoc, timer: 0 };
    standbyCheck(s);
    standby = s;
  };
  // A tab's outline shown again after STALE hidden: renewed beside it by the standby, as after an item.
  const staleCheck = (cid, f) => {
    const url = f ? pathOf(f) : location.pathname + (location.search || '');
    if (!L.validId(cid, ctx.site) || ctx.site !== 'ultra' || !on || signedOut || f?.dirty || !url || acts(url) || (spare.get(cid) || []).some((g) => g.fresh || g.cold)) return;
    try { if ((f ? f.el.contentDocument : document)?.querySelector?.('iframe') || !f && ctx.holding?.()) return; } catch { return; }
    const outline = L.outlineOf(url.split('?')[0]) === cid;
    if (outline && (!keeping() || items.get(cid)?.open)) return;
    let g = take(cid, url, tabs.find((x) => x.cid === cid));
    const cold = !g;
    if (!g) {
      if ([...spare.values()].flat().length >= KEPT) return;
      g = live({ el: frameEl(cid, url, f?.el.title || t('Course')), at: Date.now(), url, ready: false, cold: true, epoch: frameEpoch });
      g.coldTimer = setTimeout(() => { if (g.cold && !g.fresh && (spare.get(cid) || []).includes(g)) dropFresh(cid, g); }, 20000);
      g.el.addEventListener('load', () => {
        clearTimeout(g.coldTimer);
        if (!(spare.get(cid) || []).includes(g)) return;
        if (g.epoch !== frameEpoch) return dropFresh(cid, g);
        freshen(cid, g, f, true, url);
        if (!g.fresh) dropFresh(cid, g);
      }, { once: true });
    }
    guardFrame(cid, g);
    spare.set(cid, [...(spare.get(cid) || []), g]);
    if (cold) host.prepend(g.el);
    else { post(g, { gzCtab: 'adopt', cid, url }); freshen(cid, g, f, false, url); }
  };
  // (In a tab's frame) to an address of its own course in place, from the page around it.
  const routeHere = (url, push) => {
    if (!framed || framed === STANDBY || typeof url !== 'string' || url.length >= 1300 || !url.startsWith('/') || !L.owns(url.split(/[?#]/)[0], framed)) return;
    try { history[push ? 'pushState' : 'replaceState'](null, '', location.origin + url); dispatchEvent(new PopStateEvent('popstate', { state: null })); } catch { /* left as it is */ }
  };
  // (In a frame let go of) back to being the standby, on its light page.
  const demoteHere = () => {
    if (!framed || framed === STANDBY) return;
    framed = STANDBY; itemMode = false; awayFrom = ''; last = undefined; lastPath = ''; restored = false;
    try { window.name = `gz-ctab:${STANDBY}`; } catch { /* the page around named it too */ }
    try { history.replaceState(null, '', location.origin + STANDBY_AT); dispatchEvent(new PopStateEvent('popstate', { state: null })); } catch { /* stays where it is */ }
  };
  // (In an item frame) Ultra going back to the outline (its close): stopped here, unseen, and the page around closes it.
  const onItemNav = (e) => {
    if (!itemMode || !['push', 'replace'].includes(e.navigationType)) return;
    let u; try { u = new URL(e.destination.url); } catch { return; }
    if (u.origin !== location.origin || L.outlineOf(u.pathname) !== framed) return;
    if (e.cancelable) e.preventDefault();
    itemMode = false;
    html.toggleAttribute('data-gz-ctab-framed', true);
    toTop('itemback');
  };
  // The stand-in over a frame still loading (sketched at this window size and menu width), else the frame as it loads: the
  // sketch's boxes in their colours and corners, its lines of text as bars, its course name, over the page's own background.
  const picture = (cid, f) => {
    unpicture(true);
    const s = snaps.get(cid);
    const put = (snap) => {
      // Shown as it loads, unless it is an adopted standby still on its own page (adopting shows it once routed).
      // (Its copy up, it shows as it is: copyFrom.)
      if (showing !== cid || frames.get(cid) !== f || f.ready || f.slow || pic || !fits(snap, f.url) || (!!f.copied && f.copied === f.el.contentDocument)) { if (showing === cid && !f.ready && !pic && !f.adopting) f.el.style.visibility = ''; return; }
      const box = document.createElement('div');
      box.className = 'gz-ctabs-pic';
      // A Canvas frame sits inside the navigation's room; the sketch is of the whole window, so it moves by that room.
      const view = ctx.site === 'canvas' && html.hasAttribute('data-gz-navbar') ? host.getBoundingClientRect() : { x: 0, y: 0 };
      // Blurred, with a spinner over it: a sketch of the page, not the page, until the page itself is ready.
      const root = box.attachShadow({ mode: 'closed' });
      const style = document.createElement('style'), spinner = document.createElement('div'), page = document.createElement('div');
      style.textContent = `.p{position:absolute;top:${-view.y}px;left:${-view.x}px;width:${innerWidth}px;height:${innerHeight}px;filter:blur(6px) brightness(.9);user-select:none}.p>div{position:absolute;overflow:hidden;white-space:nowrap}
.s{position:absolute;top:50%;left:50%;width:2.25rem;height:2.25rem;margin:-1.125rem;box-sizing:border-box;border-radius:50%;border:3px solid color-mix(in srgb,var(--gz-ink,#fff) 25%,transparent);border-top-color:var(--gz-accent,#6fdcff);animation:r .8s linear infinite}
@keyframes r{to{transform:rotate(1turn)}}:host([data-still]) .s{animation:none}`;
      page.className = 'p'; page.setAttribute('aria-hidden', 'true');
      for (const d of L.drawn(snap)) {
        const e = document.createElement('div');
        e.style.cssText = `left:${d.x}px;top:${d.y}px;width:${d.w}px;height:${d.h}px;` + (d.text ? `color:${d.ink};font:600 ${d.size}px/${d.line}px var(--gz-font-head,var(--gz-font,sans-serif))` : `background:${d.bg};border-radius:${d.r}px`);
        if (d.text) e.textContent = d.text;
        page.append(e);
      }
      spinner.className = 's'; spinner.setAttribute('role', 'progressbar'); spinner.setAttribute('aria-label', t('Loading…'));
      root.append(style, spinner);
      root.prepend(page);
      if (html.getAttribute('data-gz-motion') === 'off') box.toggleAttribute('data-still', true);
      for (const ev of ['wheel', 'pointerdown', 'touchstart']) box.addEventListener(ev, () => { f.el.style.visibility = ''; unpicture(); }, { passive: true });
      pic = box;
      host?.append(box);
    };
    if (s) put(s);
    else if (cid === PAGE) put(null);
    else send({ op: 'get', cid }).then((r) => { if (r?.snap?.cid === cid) { keep(r.snap); put(r.snap); } else put(null); });
  };
  const unpicture = (now = false) => {
    const p = pic;
    pic = null;
    if (!p) return;
    if (now || html.getAttribute('data-gz-motion') === 'off' || !p.isConnected) return p.remove();
    p.style.opacity = '0';
    setTimeout(() => p.remove(), 300);
  };
  // ---- a course page's copy in a tab's frame (Ultra) -----------------------------------------------------------------
  // A course page's instant copy (courses/page/instant.js) paints in the frame on screen while it loads, which then shows at
  // once with it, in place of its stand-in. The standby and frames kept hidden (ahead of a click, an outline under an item,
  // a fresh outline) are never told to. A frame says whether it has one up ('copy' on) as its visit starts and as it is
  // shown or hidden ('visible'), and is told whether it is that frame (picked).
  const copyFrom = (cid, f, has) => {
    const picked = ctx.site === 'ultra' && !!on && !framed && showing === cid && frames.get(cid) === f && !f.ready;
    let doc = null; try { doc = f.el.contentDocument; } catch { /* another site */ }
    f.copied = has ? doc : null;
    post(f, { gzCtab: 'copy', picked });
    if (picked && has) { unpicture(); f.el.style.visibility = ''; hoist(); }
  };
  const show = async (cid) => {
    const me = ++showTurn;
    if (ctx.site === 'canvas') wait(cid);
    if (cid === showing) { if (ctx.site === 'canvas') wait(''); return; }
    // A picture of what goes under, if one is being taken (the press on a tab starts one), finishes first: taken after the
    // switch, it would be of the wrong page.
    if (shooting) await Promise.race([shooting, new Promise((r) => setTimeout(r, 200))]);
    if (me !== showTurn || (cid && !on)) return;
    const back = !!showing && !cid && (document.activeElement?.localName === 'iframe' || strip?.contains(document.activeElement));
    if (cid) hostIn();
    if (cid && !frames.has(cid) && !room()) { if (ctx.site === 'canvas') wait(''); return; }
    const f = cid && (frames.get(cid) || open(cid));
    if (cid && !f) { if (ctx.site === 'canvas') wait(''); return; }
    if (ctx.site === 'canvas') wait('');
    drawerOff();
    globalThis.GZ_DOCREVIEW?.restoreChrome();
    nudge();
    const previous = showing;
    showing = cid;
    if (ctx.site === 'ultra') {
      if (cid && !previous) pageAway = Date.now();
      if (!cid && previous && Date.now() - pageAway > STALE) staleCheck(ctx.courseId(), null);
    }
    shownFrom = location.pathname + location.search;
    for (const [k, g] of [...frames]) if (g.away && k !== cid) drop(k, true);
    for (const [k, g] of frames) {
      if (k === cid) g.at = Date.now();
      g.el.style.visibility = k === cid && g.ready ? '' : 'hidden';
      g.el.inert = k !== cid;
      g.cmd = '';
      g.el.contentWindow?.postMessage({ gzCtab: 'visible', on: k === cid && g.ready }, location.origin);
    }
    // Kept beside another course (its outline under an item not yet drawn): never on screen with this one.
    for (const [k, a] of spare) if (k !== cid) for (const g of a) { g.el.style.visibility = 'hidden'; g.el.inert = true; }
    if (host) { host.toggleAttribute('data-on', !!cid); lay(); }
    if (f?.ready) nudge(f);
    clearSlow();
    unpicture(true);
    if (f && !f.ready) { if (f.slow) slowFrame(cid, f); else picture(cid, f); }
    html.toggleAttribute('data-gz-ctab-framed', !!cid);
    hoist();
    ctx.scene();
    for (const n of ['GZ_SIDEBAR_UI', 'GZ_WIDGETS_UI', 'GZ_DOCREVIEW']) globalThis[n]?.cover?.();
    globalThis.GZ_PET_WORLD?.refresh();
    try {
      if (cid) { sessionStorage.setItem('gz-ctabs-shown', cid); if (ctx.site === 'ultra') sessionStorage.setItem('gz-ctabs-from', shownFrom); }
      else { sessionStorage.removeItem('gz-ctabs-shown'); sessionStorage.removeItem('gz-ctabs-from'); }
    } catch { /* blocked */ }
    keepPage();
    // Keyboard focus goes with it: into the frame (over one not drawn yet, to its tab), or back to this page's strip.
    if (f && strip?.parentElement === host) { if (!strip.contains(document.activeElement)) (list.querySelector(`[data-course-id="${cid}"]`) || f.el).focus({ preventScroll: true }); }
    else if (f) f.el.focus();
    else if (back) list?.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
    draw();
    later();
  };
  // The frame on screen before it has drawn its own strip: under its picture, blank, or slow. This page's strip goes over
  // it until then (place), in reach. Over a drawn frame it stays drawn under it (extras.css), out of reach: the frame has its own.
  const bare = () => {
    const f = !framed && showing && frames.get(showing);
    if (!f || f.ready) return false;
    try { return !!pic || f.el.style.visibility === 'hidden' || !shown(f.el.contentDocument?.getElementById('gz-ctabs')); } catch { return true; }
  };
  const hoist = () => {
    if (!strip || framed) return;
    const over = bare(), had = strip.contains(document.activeElement);
    strip.inert = !!showing && !over;
    if (over !== (strip.parentElement === host)) place();
    // Its focus goes on into the frame now drawn, as a pick of a drawn frame takes it there.
    if (had && strip.inert) frames.get(showing)?.el.focus();
  };
  // A tab: its frame, or this page when it is that course. From a frame, the pick goes to the page around it.
  const visit = (cid) => {
    const x = tabs.find((y) => y.cid === cid);
    if (!x) return;
    if (preview) { demo = cid; drawn = ''; return draw(); }
    if (framed) return toTop('visit', { cid });
    if (ctx.site === 'canvas' && cid === closedCourse) closedCourse = '';
    x.at = Date.now();
    save();
    const f = frames.get(cid);
    if (ctx.site === 'canvas' && f?.away) return openAt(cid, L.target(x, P().place));
    const g = ctx.site === 'canvas' && next.get(cid);
    if (g?.go) {
      stamp(cid, g.url);
      g.key = entry(); g.turn = turnHere();
      if (!awaitDrawn(cid, g)) reveal(cid);
      return;
    }
    if (cid === showing && f?.slow && !f.ready && !f.dirty && !(spare.get(cid) || []).some((s) => s.dirty) && !next.get(cid)?.dirty) { drop(cid, true); showing = ''; }
    // This page's own course is itself, unless its frame stayed for unsaved work (pass).
    const target = cid === ctx.courseId() && cid !== showing && !(ctx.site === 'canvas' ? frames.has(cid) : itemAt(cid)?.open || frames.get(cid)?.dirty || (spare.get(cid) || []).some((s) => s.dirty) || next.get(cid)?.dirty) ? '' : cid;
    if (ctx.site === 'canvas') stamp(target, target ? pathOf(f) || L.target(x, P().place) : location.pathname + location.search);
    reveal(target);
  };
  if (!framed && !preview) addEventListener('message', (e) => {
    // Which frame: one on screen or hidden, an earlier page of one (spare), or the next one loading.
    const all = [...frames, ...[...spare].flatMap(([k, a]) => a.map((f) => [k, f])), ...next];
    const [from, src] = (e.origin === location.origin && typeof e.data?.gzCtab === 'string' && all.find(([, f]) => f.el.contentWindow === e.source)) || [];
    if (!from || !on) return;
    const { gzCtab: op, cid, url } = e.data;
    const id = L.validId(cid, ctx.site) ? cid : null;
    // A frame's earlier page, or its next one loading: hidden, so only what it holds and who is signed in there count.
    if (frames.get(from) !== src) {
      // A hidden or replaced page's sidebar asks nothing.
      if (op === 'sidebar') relay(from, src, e.data);
      else if (op === 'timer') relayTimer(from, src, e.data);
      else if (op === 'loaded') src.el.contentWindow.postMessage({ gzCtab: 'visible', on: false }, location.origin);
      else if (op === 'signout' && ctx.site === 'canvas') { send({ op: 'drop', signout: true }); revoke(); }
      else if (op === 'account' && L.validId(e.data.uid, ctx.site)) {
        if (who && e.data.uid !== who) { send({ op: 'drop', signout: true }); revoke(); }
        else { src.uid = e.data.uid; try { src.accountDoc = src.el.contentDocument; } catch { /* gone */ } }
      }
      return;
    }
    if (op === 'review') { relayReview(from, src, e); return; }
    if (op === 'sidebar') { relay(from, src, e.data); return; }
    if (op === 'timer') { relayTimer(from, src, e.data); return; }
    if (op === 'drawer') { if (e.data.on === true && from === showing) drawerOn(src); else if (drawerFrom === src) drawerOff(); return; }
    if (ctx.site === 'canvas' && from !== showing && ['visit', 'shut', 'pin', 'move', 'go', 'warm', 'open', 'away'].includes(op)) return;
    if (op === 'visit' && id) visit(id);
    else if (op === 'shut' && id) shut(id, e.data.keys === true);
    else if (op === 'account' && L.validId(e.data.uid, ctx.site)) {
      if (who && e.data.uid !== who) { send({ op: 'drop', signout: true }); revoke(); }
      else {
        const f = frames.get(from); let doc = null; try { doc = f.el.contentDocument; } catch { /* gone */ }
        if (f.accountDoc !== doc && drawerFrom === f) drawerOff();
        if (f.accountDoc !== doc && f.ready) { f.ready = false; watch(from, f); }
        f.uid = e.data.uid; f.accountDoc = doc;
      }
      globalThis.GZ_PET_WORLD?.refresh();
    }
    else if (op === 'signout' && ctx.site === 'canvas') { send({ op: 'drop', signout: true }); revoke(); }
    else if (op === 'pin' && id) pinTab(id);
    else if (op === 'move' && id && Number.isInteger(e.data.to)) moveTab(id, e.data.to);
    else if (op === 'place' && e.data.uid === who) {
      const x = tabs.find((x) => x.cid === from), kept = L.clean([{ cid: from, path: e.data.path, top: e.data.top }], ctx.site)[0];
      if (x && kept && (x.path !== kept.path || x.top !== kept.top)) { x.path = kept.path; x.top = kept.top; save(); }
    }
    else if (op === 'loaded') {
      const w = frames.get(from).el.contentWindow;
      w.postMessage({ gzCtab: 'visible', on: from === showing && frames.get(from).ready }, location.origin);
      if (ctx.site === 'canvas' && from === showing) w.postMessage({ gzCtab: 'loading', cid: waiting }, location.origin);
      globalThis.GZ_PET_WORLD?.refresh();
    }
    else if (op === 'drawn' && from === showing && src.ready) {
      try { src.live = src.el.contentDocument; } catch { /* gone */ }
      if (src.cmd) { cmdTo(src, src.cmd === 'open'); src.cmd = ''; }
    }
    else if (op === 'moved' && from === showing) { globalThis.GZ_PET_WORLD?.refresh(); nudge(src, true); later(700); keepPage(); if (ctx.site === 'canvas' || from === PAGE) globalThis.GZ_NAVBAR_UI?.sync(); }
    // A link to a page of its own (go), or pressed (warm): turned to by this page (turnTo), the one it leaves kept.
    else if ((op === 'go' || op === 'warm') && ctx.site === 'canvas' && typeof url === 'string' && url.length < 1300) {
      const u = canvasURL(url), c = u && (u.match(/^\/courses\/(\d+)/)?.[1] || PAGE);
      if (c === from && pageable(split(u)[0])) { if (op === 'warm') turnTo(from, u, true); else if (from === showing) { if (from === PAGE) openPage(u); else openAt(from, u); } }
    }
    else if (op === 'open' && ctx.site !== 'canvas' && from === showing && typeof url === 'string' && url.length < 1300) {
      let u; try { u = new URL(url, location.origin); } catch { return; }
      const cid = L.courseOf(u.pathname, u.search);
      if (u.origin === location.origin && cid) openAt(cid, u.pathname + u.search + u.hash);
    }
    else if (op === 'open' && ctx.site === 'canvas' && from === showing && typeof url === 'string' && url.length < 1300) {
      const u = canvasURL(url), c = u && u.match(/^\/courses\/(\d+)/)?.[1];
      if (c && c !== from) openAt(c, u);
      else if (u && !c && from !== PAGE && pageable(split(u)[0])) openPage(u);
    }
    // A hidden page leaving its course waits until it is shown again (it then says so anew).
    else if (op === 'away' && from === showing && typeof url === 'string' && url.length < 1300 && /^\/(?!\/)/.test(url)) {
      // Canvas: another course's page goes to that course's frame, a page outside a course to the page frame; the frame
      // that left stays on screen until the next one shows.
      const u = ctx.site === 'canvas' && canvasURL(url), c = u && u.match(/^\/courses\/(\d+)/)?.[1];
      if (c && c !== from) { frames.get(from).away = true; openAt(c, u); }
      else if (u && !c && from !== PAGE && pageable(split(u)[0])) { frames.get(from).away = true; openPage(u); }
      else { drop(from); show(''); route(url); }
    }
  });
  // In a tab's frame on Ultra, a link out of its course opens in the page around it, never in the frame: an Ultra page
  // through the page's own router, another of this site's pages as a load there, another site in a new tab. (Canvas
  // routes its course links itself.) Links the page opens in a new tab or window keep doing that.
  if (framed && !preview && ctx.site !== 'canvas') document.addEventListener('click', (e) => {
    if (!on || !e.isTrusted || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.composedPath().find((n) => n instanceof HTMLAnchorElement && n.hasAttribute('href'));
    if (!a || a.target && a.target !== '_self' || a.hasAttribute('download')) return;
    // Ultra uses fragment-only and empty hrefs for native actions; its CDN <base> makes a.href look external.
    const href = a.getAttribute('href').trim();
    if (!href || href.startsWith('#')) return;
    let u;
    try { u = new URL(a.href, location.href); } catch { return; }
    if (!/^https?:$/.test(u.protocol) || u.href.split('#')[0] === location.href.split('#')[0]) return;
    const own = u.origin === location.origin;
    // Its own course's pages (and Ultra's redirects into them) stay in the frame.
    // So do its panels that Ultra puts under another page (an announcement opens at /ultra/stream/announcement-detail?courseId=…).
    const ids = ['course_id', 'courseId'].flatMap((k) => u.searchParams.getAll(k));
    const redirect = u.pathname === '/ultra/redirect' && ids.every((id) => !id || id === framed);
    // A query cannot override another course's path; only redirects tolerate empty course identifiers.
    const panel = /^\/ultra\//.test(u.pathname) && !u.pathname.startsWith('/ultra/courses/') && ids.length > 0 && ids.every((id) => id === framed);
    if (own && (u.pathname.startsWith(`/ultra/courses/${framed}/`) || u.pathname === `/ultra/courses/${framed}` || redirect || panel)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (own) toTop('away', { url: u.pathname + u.search + u.hash });
    else window.open(u.href, '_blank', 'noopener');
  }, true);
  // ---- unsaved work (in a tab's frame) -----------------------------------------------------------------------------
  // Text the student typed that is still in a field: a textarea, a text-like input (not a search box) or a contenteditable,
  // in this page or a same-origin document embedded in it, holding other text than before their first key there (a form
  // sent holds what it sent). Another site's embed (a tool) counts once the student has gone into it, until it navigates;
  // a Writer box (Glaze's own frame) by the site's editor under it, which Writer keeps in step until it is sent. Answered
  // whenever the page around asks (workIn), so a filter picked, a box ticked or a search typed never counts.
  let frameWork = null;
  const trackWork = (enable) => {
    if (!framed || preview || enable === !!frameWork) return;
    if (!enable) {
      frameWork.stop();
      frameWork = null;
      delete document.__gzCourseTabWork;
      return;
    }
    const controller = new AbortController(), signal = controller.signal, capture = { capture: true, signal };
    let focusTimer;
    const TEXT = new Set(['text', 'email', 'url', 'tel', 'password', 'number']);
    const typed = new Map(); // field → its text before the student's first key
    const before = new WeakMap(); // a proposed native edit only counts once its trusted input arrives
    const submissions = new WeakMap();
    // A later listener can cancel the submit. Use the submitted value only after dispatch ends.
    const finishSubmit = (f) => {
      const s = submissions.get(f);
      if (!s || s.event.eventPhase) return;
      submissions.delete(f);
      if (!s.event.defaultPrevented) {
        if (writers.has(f)) typed.set(f, s.value);
        else typed.delete(f);
      }
    };
    const into = new Set(); // another site's embeds the student went into
    const writers = new WeakSet(); // the site's editors under a Writer box
    const watched = new WeakSet();
    const textOf = (el) => {
      if (el.localName === 'input' && el.type === 'file') return el.files?.length ? 'selected' : '';
      return (el.isContentEditable ? el.textContent : el.value) ?? '';
    };
    const fieldOf = (e) => {
      const el = e.composedPath?.()[0] || e.target;
      if (!el || el.closest?.('#gz-cmd')) return null;
      if (el.localName === 'textarea') return searchBox(el) ? null : el;
      if (el.localName === 'input') return TEXT.has(el.type) && !searchBox(el) ? el : null;
      if (!el?.isContentEditable) return null;
      let host = el;
      while (host.parentElement?.isContentEditable) host = host.parentElement;
      return searchBox(host) ? null : host;
    };
    // In this page still: connected, in documents whose frames are connected, up to this one.
    const alive = (n) => {
      if (!n.isConnected) return false;
      for (let d = n.ownerDocument; d !== document;) {
        const frame = d?.defaultView?.frameElement;
        if (!frame?.isConnected || frame.contentDocument !== d) return false;
        d = frame.ownerDocument;
      }
      return true;
    };
    const watchWriter = (frame) => {
      if (!frame.matches('[data-gz-writer-frame]')) return false;
      try {
        const src = new URL(frame.src, location.href), writer = new URL(chrome.runtime.getURL('writer.html'));
        if (src.protocol !== writer.protocol || src.host.toLowerCase() !== writer.host.toLowerCase() || src.pathname !== writer.pathname) return false;
      } catch { return false; }
      const root = (frame.closest('dialog.gz-writer-window') || frame).nextElementSibling;
      if (root?.matches('[data-gz-writer]')) {
        const ed = root.querySelector('.ql-editor') || root.querySelector('iframe')?.contentDocument?.body || root.querySelector('textarea');
        if (ed) {
          if (!typed.has(ed)) typed.set(ed, textOf(ed));
          writers.add(ed);
        }
      }
      return true;
    };
    // Focus can move between sibling embeds without blurring the outer window again.
    let focusedTool;
    const activeTool = () => {
      let d = document;
      for (;;) {
        let a = d.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        if (a?.localName !== 'iframe') return;
        let inner = null; try { inner = a.contentDocument; } catch { /* another site */ }
        if (watchWriter(a)) return;
        if (inner) { watchDoc(inner); d = inner; continue; }
        let own = false; try { own = a.src.toLowerCase().startsWith(chrome.runtime.getURL('').toLowerCase()); } catch { /* reloaded */ }
        return !own && !PLAYER.test(a.src) && !VIEWER.test(a.src) ? a : null;
      }
    };
    const went = () => {
      const a = activeTool();
      if (a && a !== focusedTool && !into.has(a)) {
        into.add(a);
        a.addEventListener('load', () => into.delete(a), { once: true, signal });
      }
      focusedTool = a;
    };
    const watchDoc = (d) => {
      if (!d || watched.has(d)) return;
      watched.add(d);
      // Input in a child document does not bubble to this one. Cover editors already loaded and
      // their replacement documents before the first key, including focus moving between siblings.
      const watchFrame = (el) => {
        if (el?.localName !== 'iframe') return;
        try { if (!watchWriter(el)) watchDoc(el.contentDocument); } catch { /* cross-origin tool */ }
      };
      d.addEventListener('load', (e) => {
        const el = e.target;
        if (el?.localName !== 'iframe') return;
        watchFrame(el);
        if (activeTool() === el) focusedTool = el;
      }, capture);
      for (const el of d.querySelectorAll?.('iframe') || []) watchFrame(el);
      const rememberBefore = (e) => {
        const f = e.isTrusted && fieldOf(e);
        if (f) { finishSubmit(f); before.set(f, textOf(f)); }
      };
      d.addEventListener('focusin', rememberBefore, capture);
      d.addEventListener('beforeinput', rememberBefore, capture);
      d.addEventListener('input', (e) => {
        const f = e.isTrusted && fieldOf(e);
        if (!f) return;
        finishSubmit(f);
        const was = typed.get(f) ?? before.get(f) ?? (f.isContentEditable ? '' : f.defaultValue ?? '');
        const value = textOf(f);
        before.set(f, value);
        if (value === was && !writers.has(f)) typed.delete(f);
        else typed.set(f, was);
      }, capture);
      d.addEventListener('change', (e) => {
        const f = e.composedPath?.()[0] || e.target;
        if (!e.isTrusted || f?.localName !== 'input' || f.type !== 'file') return;
        finishSubmit(f);
        if (f.files?.length) typed.set(f, '');
        else typed.delete(f);
      }, capture);
      d.addEventListener('submit', (e) => {
        if (!e.isTrusted || (e.submitter?.getAttribute('formmethod') || e.target.method)?.toLowerCase() === 'dialog') return;
        for (const f of typed.keys()) {
          if (f.form === e.target && f.name && !f.matches?.(':disabled')) submissions.set(f, { event: e, value: textOf(f) });
        }
      }, capture);
      d.defaultView?.addEventListener('blur', () => {
        focusedTool = null;
        clearTimeout(focusTimer);
        focusTimer = setTimeout(went);
      }, { signal });
    };
    const work = () => {
      went();
      const n = new Map(), out = [];
      for (const f of typed.keys()) {
        if (!alive(f)) { typed.delete(f); continue; }
        finishSubmit(f);
        if (!typed.has(f)) continue;
        if (textOf(f) === typed.get(f)) {
          if (!writers.has(f)) typed.delete(f);
          continue;
        }
        const k = writers.has(f) ? 'writer' : f.isContentEditable ? 'contenteditable' : f.localName === 'textarea' ? 'textarea' : `input:${f.type}`;
        n.set(k, (n.get(k) || 0) + 1);
      }
      for (const a of into) {
        if (!alive(a)) { into.delete(a); continue; }
        n.set('embed', (n.get('embed') || 0) + 1);
      }
      const unmirrored = globalThis.GZ_WRITER?.unmirrored?.();
      if (unmirrored) n.set('writer-unmirrored', unmirrored);
      for (const [kind, c] of n) out.push({ kind, n: c });
      return out;
    };
    watchDoc(document);
    document.__gzCourseTabWork = work;
    // On the document only where the page around can't read this world (Firefox): kinds and counts, which the site has.
    document.addEventListener('gz-ctab:ask', () => {
      let shared = false; try { shared = typeof window.top.document.__gzCourseTabEdited === 'function'; } catch { /* another site */ }
      if (!shared) document.dispatchEvent(new CustomEvent('gz-ctab:held', { detail: JSON.stringify(work()) }));
    }, { signal });
    frameWork = { read: work, stop() { controller.abort(); clearTimeout(focusTimer); } };
  };
  if (framed && !preview) {
    let hidAt = 0; // since when the page around has said this frame is hidden ('drawn' says for how long)
    // What the student does here, said as it happens for a problem report; unsaved work is work(), asked for.
    for (const event of ['input', 'change', 'submit']) document.addEventListener(event, (e) => {
      if (!on || !e.isTrusted || e.target?.closest?.('#gz-cmd')) return;
      try { window.top.document.__gzCourseTabEdited?.(document, event, fieldKind(e)); } catch { /* owner navigated */ }
    }, true);
    addEventListener('message', (e) => {
      if (e.origin !== location.origin || e.source !== window.top) return;
      if (e.data?.gzCtab === 'visible' && typeof e.data.on === 'boolean') {
        told = e.data.on;
        html.toggleAttribute('data-gz-ctab-framed', !e.data.on); ctx.scene();
        for (const n of ['GZ_SIDEBAR_UI', 'GZ_WIDGETS_UI', 'GZ_DOCREVIEW']) globalThis[n]?.cover?.();
        // A hidden page may have left its course while its navigation request was ignored. Its palette goes with it.
        if (e.data.on) { awayFrom = ''; pass(); toTop('drawn', { hid: hidAt ? Date.now() - hidAt : 0 }); hidAt = 0; } else { hidAt ||= Date.now(); globalThis.GZ_CMD?.close(); }
      }
      // As Ctrl+K here would, or as Glaze's bar's Search does on its own page (open).
      else if (e.data?.gzCtab === 'palette' && ctx.on()) { if (e.data.open === true) ctx.need('navigation/page/palette.js', () => globalThis.GZ_CMD).then(() => GZ_CMD.open(), () => {}); else ctx.askCmd(); }
      else if (e.data?.gzCtab === 'sidebar:ack' && Number.isSafeInteger(e.data.n)) acked(e.data);
      else if (e.data?.gzCtab === 'timer:ack' && Number.isSafeInteger(e.data.n)) acked(e.data, 'timer');
      else if (e.data?.gzCtab === 'note' && typeof e.data.text === 'string' && e.data.text.length <= 500) say(e.data.text);
      else if (e.data?.gzCtab === 'loading' && (e.data.cid === '' || L.validId(e.data.cid, ctx.site))) { waiting = e.data.cid; mark(); }
    });
    toTop('loaded');
  }
  // Ultra routes without reloading: the address goes in history, and the page hears it as Forward. Absolute: Ultra's
  // <base href> is its CDN, another origin.
  const route = (url) => {
    // Ultra's own router knows only its /ultra pages: anything else here (an older /webapps page, a tool) loads.
    if (ctx.site === 'canvas' || !/^\/ultra(\/|$)/.test(url)) { location.assign(location.origin + url); return; }
    try { history.pushState(null, '', location.origin + url); dispatchEvent(new PopStateEvent('popstate', { state: null })); } catch { location.assign(location.origin + url); }
  };
  const otherCourse = (bar, cid) => [...bar.querySelectorAll('a[href*="/courses/_"]')].some((a) => !a.getAttribute('href').includes(`/courses/${cid}/`));
  // In a tab's frame, its scroll put back once when the page first comes (an outline's is navigation/page/place.js's), until it
  // holds; anything the student does first ends it. The page around waits for it (data-gz-placing).
  const scrollerOf = (el, content = false) => {
    let n = 0;
    for (let p = content ? el : el?.parentElement; p && p !== document.body && n++ < 30; p = p.parentElement) if (/^(auto|scroll|overlay)$/.test(getComputedStyle(p).overflowY) && (content || p.scrollHeight > p.clientHeight)) return p;
    return document.scrollingElement;
  };
  const pageScroller = () => {
    // Canvas discussions own a second drawer inside #content; the course row belongs to the outer drawer.
    const discussion = ctx.site === 'canvas' && document.getElementById('discussion-drawer-layout');
    if (discussion) return discussion;
    const main = routedMain(routed());
    return main ? scrollerOf(main, true) : scrollerOf(strip);
  };
  let restored = false;
  const scrollBack = (top) => {
    if (ctx.site === 'ultra' && /^\/ultra\/courses\/_\d+_\d+\/outline\/?$/.test(location.pathname)) return;
    const t0 = Date.now();
    let steady = 0;
    html.setAttribute('data-gz-placing', '');
    const step = () => {
      const sc = pageScroller();
      if (!ctx.on() || !sc || ctx.acted() > t0 || Date.now() - t0 > 2500 || steady >= 3) return html.removeAttribute('data-gz-placing');
      if (Math.abs(sc.scrollTop - top) < 2) steady++;
      else { steady = 0; sc.scrollTop = top; }
      setTimeout(step, 100);
    };
    step();
  };

  // ---- closing, pinning, moving ---------------------------------------------------------------------------------
  // A tab closed by its keys hands focus to the next one. Leaving the closed course's page can take the strip away with
  // its bar, and focus with it, until place() puts it back: then too, within a few seconds and before anything else is
  // done, with focus nowhere.
  let handTo = null;
  const handOn = () => {
    if (!handTo) return;
    if (Date.now() - handTo.at > 3000 || ctx.acted() > handTo.at) { handTo = null; return; }
    if (strip?.isConnected && [null, document.body].includes(document.activeElement)) list.querySelector(`[data-course-id="${handTo.cid}"]`)?.focus({ preventScroll: true });
  };
  const shut = (cid, keys) => {
    if (framed) return toTop('shut', { cid, keys: !!keys });
    const cur = showing || here() || (closedCourse && waiting);
    const r = L.close(tabs, cid);
    tabs = r.tabs;
    snaps.delete(cid);
    drop(cid);
    send({ op: 'forget', cid });
    save();
    if (cid === cur) {
      if (preview) demo = r.next;
      // Leave the closed course's route; an existing next frame keeps its native state.
      else if (cid === ctx.courseId()) {
        if (ctx.site === 'canvas') {
          closedCourse = cid;
          if (r.next) visit(r.next); else route('/courses');
        } else {
          const n = tabs.find((y) => y.cid === r.next);
          if (frames.has(r.next)) { route('/ultra/course'); visit(r.next); }
          else route(n ? L.target(n, P().place) : '/ultra/course');
        }
      }
      else if (r.next) visit(r.next);
      else if (ctx.site === 'canvas' && closedCourse) route('/courses');
    }
    draw();
    if (keys) { handTo = { cid: r.next, at: Date.now() }; handOn(); }
    if (!tabs.length) flag();
  };
  // A pin or a move said in the strip's word, as the widgets say theirs: a screen reader reads neither a focused tab's
  // new name nor its new place by itself.
  const fullOf = (cid) => rowsOf().find((r) => r.cid === cid)?.full;
  const pinTab = (cid) => {
    if (framed) return toTop('pin', { cid });
    tabs = L.pin(tabs, cid, !tabs.find((x) => x.cid === cid)?.pin); save(); draw();
    const name = fullOf(cid);
    if (name) say(t(tabs.find((x) => x.cid === cid)?.pin ? '{name}, pinned' : '{name}, unpinned', { name }));
  };
  const moveTab = (cid, to) => {
    if (framed) return toTop('move', { cid, to });
    tabs = L.move(tabs, cid, to); save(); draw();
    const name = fullOf(cid);
    if (name) say(t('{name} moved to {n} of {all}.', { name, n: tabs.findIndex((x) => x.cid === cid) + 1, all: tabs.length }));
  };
  const tabOf = (e) => e.target instanceof Element && e.target.closest('.gz-ctab');
  let dragged = -Infinity;
  const onClick = (e) => {
    const el = tabOf(e);
    if (!el || (e.type === 'auxclick' && e.button !== 1) || (e.type === 'click' && e.button)) return;
    e.preventDefault();
    e.stopPropagation();
    if (performance.now() - dragged < 400) return;
    const cid = el.dataset.courseId;
    if (e.type === 'auxclick' || e.target.closest('.gz-ctab-x')) shut(cid);
    else if (e.target.closest('.gz-ctab-pin')) pinTab(cid);
    else visit(cid);
  };
  // A tablist: arrows and Home/End move the focus, Enter or Space opens, Delete (or Backspace) closes, P pins, Shift and
  // an arrow moves the tab. Nothing with Ctrl, Alt or Cmd: those are the browser's (Ctrl+Tab, Ctrl+W). A pinned tab has
  // no close button, and Delete leaves it too: P unpins it first.
  const onKey = (e) => {
    const el = tabOf(e);
    if (!el || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = [...list.children];
    const i = all.indexOf(el);
    const cid = el.dataset.courseId;
    const fwd = getComputedStyle(list).direction === 'rtl' ? -1 : 1;
    let to = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const d = (e.key === 'ArrowRight' ? 1 : -1) * fwd;
      if (e.shiftKey) { moveTab(cid, i + d); list.querySelector(`[data-course-id="${cid}"]`)?.focus(); } else to = all[(i + d + all.length) % all.length];
    } else if (e.key === 'Home') to = all[0];
    else if (e.key === 'End') to = all.at(-1);
    else if (e.key === 'Enter' || e.key === ' ') visit(cid);
    else if (e.key === 'Delete' || e.key === 'Backspace') { if (!el.hasAttribute('data-pin')) shut(cid, true); }
    else if (e.key === 'p' || e.key === 'P') { pinTab(cid); list.querySelector(`[data-course-id="${cid}"]`)?.focus(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (to) { for (const o of all) o.tabIndex = o === to ? 0 : -1; to.focus(); }
  };
  // Dragging a tab: past 6 px it follows the pointer through its own group (pinned or not).
  let drag = null;
  const onDown = (e) => {
    const el = tabOf(e);
    if (el && !e.button && !e.target.closest('.gz-ctab-x, .gz-ctab-pin')) {
      drag = { el, cid: el.dataset.courseId, x: e.clientX, id: e.pointerId, on: false };
      // About to leave what is on screen for another course's: its picture, now, before anything changes.
      if (!preview && el.dataset.courseId !== (showing || here())) shoot();
    }
  };
  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.on) {
      if (Math.abs(e.clientX - drag.x) < 6) return;
      drag.on = true;
      try { drag.el.setPointerCapture(e.pointerId); } catch { /* gone */ }
    }
    const all = [...list.children];
    const i = all.indexOf(drag.el);
    let to = i;
    const rtl = all.length > 1 && all[0].getBoundingClientRect().left > all.at(-1).getBoundingClientRect().left;
    for (const [j, o] of all.entries()) {
      if (o === drag.el || o.hasAttribute('data-pin') !== drag.el.hasAttribute('data-pin')) continue;
      const r = o.getBoundingClientRect();
      if (j < i && (rtl ? e.clientX > r.left + r.width / 2 : e.clientX < r.left + r.width / 2)) { to = j; break; }
      if (j > i && (rtl ? e.clientX < r.left + r.width / 2 : e.clientX > r.left + r.width / 2)) to = j;
    }
    if (to !== i) moveTab(drag.cid, to);
    else draw();
  };
  const onUp = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.on) dragged = performance.now();
    drag = null;
    draw();
  };

  // ---- the passes -----------------------------------------------------------------------------------------------
  const onStore = (c, area) => {
    const fence = ctx.site === 'ultra' && area === 'local' && (c.ultraCopyFence || c[`ultraCopyFence:${location.origin}`]);
    if (ctx.site === 'ultra' && fence) {
      if (fence.newValue?.retire !== false) return revoke();
      frameEpoch++; unStandby();
      for (const f of frames.values()) f.stale = true;
    }
    if (area === 'sync' && c.tabs) readPrefs().then(() => { pass(); standbyLater(); });
    // Another of this browser's tabs changed the list: taken, with this page's own course as this page knows it.
    if (area === 'local' && who && c[key()] && !preview) {
      const got = L.clean(c[key()].newValue?.tabs, ctx.site);
      if (JSON.stringify(got) === JSON.stringify(tabs)) return;
      const was = tabs, mine = tabs.filter((x) => x.cid === ctx.courseId() || (ctx.site === 'canvas' && frames.has(x.cid)));
      tabs = got.map((x) => { const live = mine.find((y) => y.cid === x.cid); return live ? { ...x, path: live.path, top: live.top } : x; });
      // A course closed there (closed, or the least recently used there at its cap) whose frame here holds unsaved work, which
      // that tab can't know of: the frame stays, and its tab comes back, past the cap rather than closing another.
      const kept = [];
      const unsaved = (id) => !!frames.get(id)?.dirty || (spare.get(id) || []).some((s) => s.dirty) || !!next.get(id)?.dirty;
      for (const cid of [...frames.keys()]) {
        if (cid === PAGE || tabs.some((x) => x.cid === cid)) continue; // (the page frame has no tab)
        if (!unsaved(cid)) { drop(cid); continue; }
        const x = was.find((y) => y.cid === cid) || { cid, at: Date.now() };
        tabs.push(x);
        kept.push(x);
      }
      // Reserve room for every edited document before applying the existing hard bound. Even a pinned, clean tab must
      // yield at that bound; L.open can otherwise reject the restore or evict an earlier restored dirty tab.
      if (tabs.length > L.MAX) {
        const gone = new Set(tabs.filter((x) => !unsaved(x.cid)).sort((a, b) => Number(a.pin) - Number(b.pin) || a.at - b.at).slice(0, tabs.length - L.MAX).map((x) => x.cid));
        tabs = tabs.filter((x) => !gone.has(x.cid));
        for (const cid of gone) if (frames.has(cid)) drop(cid);
      }
      tabs = L.order(tabs);
      if (kept.length) {
        const x = kept[0], c = ctx.courseList()[x.cid] || {};
        say('{name} has unsaved work, so its tab stays open.', 'remoteClose', { name: labelFor(x.cid, c.name || x.name || c.code || x.code || t('Course'), c.code || x.code) });
        save();
      }
      if (ctx.site === 'canvas' && closedCourse && !showing && !waiting && !tabs.length) { route('/courses'); return; }
      pass();
    }
  };
  // Where the page frame is, for a reload of this browser tab (start): its page now, which moves without this page.
  const keepPage = () => {
    let u = '';
    try { const d = showing === PAGE && frames.get(PAGE)?.el.contentDocument; u = d ? L.outside(d.location.pathname, d.location.search) : ''; } catch { /* gone */ }
    try { if (u) sessionStorage.setItem('gz-ctabs-page', u); } catch { /* blocked */ } // (gz-ctabs-shown says whether it shows)
  };
  // A frame's page going (another page of the frame, or the frame let go of): its watch on the page around ends with it, or
  // that page would keep this whole page alive. Restored from the back/forward cache, it watches again.
  const onHide = () => { if (on) { saveNow(); keepPage(); } navWatch?.disconnect(); navWatch = null; };
  const onShow = (e) => { if (e.persisted && on) { if (framed) { listen(false); listen(true); } else onVisibility(); } };
  const onResize = () => {
    if (on) flag();
    if (ctx.site !== 'canvas') place();
    lay();
    navRoom();
    inView();
    if (ctx.site === 'canvas') {
      // A picture made at the old viewport no longer fits; keep the live frame through the resize.
      if (pic) { const f = frames.get(showing); if (f) f.el.style.visibility = ''; unpicture(true); }
      place();
    }
  };
  let navWatch = null;
  // In a Canvas tab's frame: the room Glaze's bar takes on the page around (its words there, and the window's width),
  // which this frame, filling the window under the bar, keeps too (canvas.css). An Ultra tab's frame starts where that room
  // ends, past the rail's gutter: the floating bars in it start at its edge (coursetabs.css --gz-float-start). The bar
  // publishes its room on the page's <html data-gz-navroom="left top"> (navbar.js room()): reading the page's computed
  // style here made the page restyle mid-route, from every tab's frame.
  const navRoom = () => {
    if (!framed) return;
    let left = '', top = '';
    try {
      const root = parent.document.documentElement, room = root.getAttribute('data-gz-navroom');
      if (room) [left, top] = room.split(' ').map((n) => `${n}px`);
      else if (root.getAttribute('data-gz-navbar')) {
        // Before the lazy navbar starts, only the first-paint CSS knows its room.
        const style = parent.getComputedStyle(root);
        left = style.getPropertyValue('--gz-navbar-left').trim();
        top = style.getPropertyValue('--gz-navbar-top').trim();
      }
    } catch { return; }
    if (ctx.site !== 'canvas') {
      const v = parseFloat(left) > 0 ? '0px' : '';
      if (html.style.getPropertyValue('--gz-float-start') !== v) { if (v) html.style.setProperty('--gz-float-start', v); else html.style.removeProperty('--gz-float-start'); }
      return;
    }
    for (const [k, v] of [['--gz-navbar-left', left], ['--gz-navbar-top', top]]) {
      if (html.style.getPropertyValue(k) !== v) { if (v) html.style.setProperty(k, v); else html.style.removeProperty(k); }
    }
  };
  const onVisibility = () => {
    const yes = document.visibilityState === 'visible';
    if (yes) for (const frame of frames.values()) frame.resumeWatch?.();
    const f = frames.get(showing);
    if (ctx.site === 'ultra') {
      if (!yes) tabAway = Date.now();
      else if (!showing && Date.now() - tabAway > STALE) staleCheck(ctx.courseId(), null);
      if (f?.ready) post(f, { gzCtab: 'visible', on: yes });
      if (yes) standbyLater();
    }
    if (!yes) nudge(); else if (f?.ready) nudge(f);
  };
  const listen = (yes) => {
    const f = yes ? 'addEventListener' : 'removeEventListener';
    document[f]('visibilitychange', onVisibility);
    document[f]('scroll', onScroll, { capture: true, passive: true });
    document[f]('click', onLeave, true);
    document[f]('keydown', onLeave, true);
    document[f]('pointerdown', onLeave, true);
    if (ctx.site === 'canvas') { globalThis[f]('click', onCourseLink); document[f]('pointerdown', onPress, true); if (!framed && !preview) globalThis[f]('popstate', onPop); }
    if (ctx.site !== 'canvas') { for (const t of ['pointerdown', 'pointerover', 'pointerout']) document[f](t, onPoint, { capture: true, passive: true }); globalThis[f]('message', onAhead); }
    if (ctx.site !== 'canvas') { document[f]('click', onItemClick, true); globalThis[f]('popstate', onItemPop, true); globalThis.navigation?.[f]?.('navigate', onItemNav); }
    globalThis[f]('pagehide', onHide);
    globalThis[f]('pageshow', onShow);
    globalThis[f]('resize', onResize);
    // A parent bar can change without any mutation in this course's document.
    navWatch?.disconnect(); navWatch = null;
    if (yes && framed) try {
      navWatch = new MutationObserver(() => { bar.place(); navRoom(); });
      navWatch.observe(parent.document.documentElement, { attributes: true, attributeFilter: ['data-gz-navbar', 'data-gz-navroom'] });
      navRoom();
    } catch { /* inaccessible parent: the strip stays above */ }
    try { if (chrome.runtime?.id) chrome.storage.onChanged[yes ? 'addListener' : 'removeListener'](onStore); } catch { /* reloaded */ }
  };
  const start = () => {
    const turn = showTurn;
    readPrefs().then(() => { drawn = ''; pass(); });
    if (preview) { tabs = L.order(DEMO.map((x) => ({ ...x }))); loaded = true; return; }
    // A reload while a tab's frame was on screen: that tab again.
    // Restore only over the address that frame covered. A new native destination (such as New Message) owns its page.
    const was = (() => { try { return framed || (ctx.site === 'ultra' && sessionStorage.getItem('gz-ctabs-from') !== location.pathname + location.search) ? '' : sessionStorage.getItem('gz-ctabs-shown'); } catch { return ''; } })();
    const wasPage = (() => { try { return was === PAGE && ctx.site === 'canvas' ? L.outside(...split(sessionStorage.getItem('gz-ctabs-page') || '')) : null; } catch { return null; } })();
    ctx.me().then((uid) => {
      if (!on) return;
      if (!L.validId(uid, ctx.site)) { loaded = true; pass(); return; }
      who = uid;
      if (framed) toTop('account', { uid });
      hello().then(() => {
        if (!on || signedOut || who !== uid) return;
        local((s) => s.get(key(), (r) => {
          if (!on || signedOut || who !== uid) return;
          const kept = L.clean(r?.[key()]?.tabs, ctx.site);
          tabs = [...kept, ...tabs.filter((x) => !kept.some((y) => y.cid === x.cid))];
          loaded = true;
          last = undefined;
          pass();
          if (showTurn !== turn) return; // a selection made while storage loaded takes precedence over the restore
          if (was && (ctx.site === 'canvas' || was !== ctx.courseId()) && tabs.some((x) => x.cid === was)) reveal(was);
          else if (wasPage) openPage(wasPage);
        }));
      });
    }, () => { loaded = true; pass(); }); // no account: this page's list only, kept nowhere
  };
  let awayFrom = '';
  const pass = () => {
    if (!on) return;
    observeView();
    const cid = here();
    // In a tab's frame, its page leaving its course (another course, a page outside one): the page around goes there.
    if (framed && !preview && (framed === PAGE ? !!cid : cid !== framed)) {
      // Ultra's redirect into this frame's own course (a link the frame keeps, below) is on its way there, not away; so is a
      // panel of its course that Ultra opens under another page (an announcement: /ultra/stream/announcement-detail?courseId=…).
      if (ctx.site !== 'canvas' && /^\/ultra\//.test(location.pathname)) {
        const q = new URLSearchParams(location.search);
        const ids = ['course_id', 'courseId'].flatMap((k) => q.getAll(k));
        const redirect = location.pathname === '/ultra/redirect' && ids.every((id) => !id || id === framed);
        const panel = !cid && !location.pathname.startsWith('/ultra/courses/') && ids.length > 0 && ids.every((id) => id === framed);
        if (redirect) return;
        if (panel) { under = location.pathname; return; }
        // Closing such a panel, Ultra goes to the page it opened it under (/ultra/stream): the frame goes back to where it
        // was in its course instead, in place of that page in history.
        if (under && !ids.length && under.startsWith(location.pathname + '/')) {
          under = '';
          const to = location.origin + (lastPath || `/ultra/courses/${framed}/outline`);
          try { history.replaceState(null, '', to); dispatchEvent(new PopStateEvent('popstate', { state: null })); } catch { location.replace(to); }
          return;
        }
      }
      const url = location.pathname + location.search + (ctx.site === 'canvas' ? location.hash || '' : '');
      if (awayFrom !== url) { awayFrom = url; toTop('away', { url }); }
      return;
    }
    under = '';
    // This page going somewhere itself while a frame covers it (its menu, Back): it is what shows now. Ultra keeps one
    // copy of a course, this page's; Canvas keeps the frame's earlier pages too, including work left in them. On Ultra a
    // course whose frame holds unsaved work is that frame instead, shown when this page goes there (moving within it too).
    const unsaved = (id) => !!frames.get(id)?.dirty || (spare.get(id) || []).some((s) => s.dirty) || !!next.get(id)?.dirty;
    if (showing && location.pathname + location.search !== shownFrom && !(ctx.site !== 'canvas' && showing === cid && unsaved(cid))) show('');
    if (ctx.site !== 'canvas' && !framed && cid && !showing && frames.has(cid) && waiting !== cid && !frames.get(cid).item) {
      if (!unsaved(cid)) drop(cid);
      else {
        // Said once it shows, in the frame: this page's strip is under it then.
        const x = tabs.find((y) => y.cid === cid);
        show(cid).then(() => { if (showing === cid) say('{name} has unsaved work, so it stays where it was.', 'nativeRoute', { name: labelFor(cid, x?.name || t('Course'), x?.code) }); });
      }
    }
    if (cid && !preview && loaded && !showing) {
      if (cid !== last || !tabs.some((x) => x.cid === cid)) visitTab(cid);
      notePlace(cid);
      if (framed && !restored && atView()) {
        restored = true;
        const x = tabs.find((y) => y.cid === cid);
        if (P().place && x?.top && x.path === location.pathname + location.search) scrollBack(x.top);
      }
    }
    if (cid !== last || lastPath !== location.pathname + location.search) { last = cid; if (framed) moved(); }
    lastPath = location.pathname + location.search;
    flag();
    place();
    draw();
    lay();
    if (cid && !preview && !showing) later();
  };
  let under = ''; // (pass) the address of a panel of the frame's course open under another page
  const sync = (want) => {
    if (gone) return;
    if (signedOut) want = false;
    trackWork(!!want);
    if (!want) {
      stopAhead();
      stopKeeping();
      nudge();
      html.removeAttribute('data-gz-ctabs');
      keepClear(null);
      measureRow(null);
      if (!on) return;
      globalThis.GZ_DOCREVIEW?.restoreChrome();
      on = false;
      listen(false);
      clearTimeout(capTimer);
      capTimer = 0;
      clearTimeout(sayTimer);
      saveNow();
      strip?.remove();
      aside?.remove();
      if (strip) strip.inert = false; // (left by a frame on screen)
      sizes?.disconnect(); sized = []; lastBar = undefined;
      // Every tab's frame stops; this page shows again.
      for (const k of [...frames.keys()]) drop(k);
      unpicture(true);
      clearSlow();
      showing = '';
      waiting = '';
      host?.remove();
      host = null;
      html.removeAttribute('data-gz-ctab-framed');
      ctx.scene();
      try { sessionStorage.removeItem('gz-ctabs-shown'); sessionStorage.removeItem('gz-ctabs-from'); } catch { /* blocked */ }
      // Switched off (Glaze or the tabs): nothing of the courses is kept in memory any more.
      snaps.clear();
      send({ op: 'drop' });
      try { sessionStorage.removeItem('gz-ctabs'); } catch { /* blocked */ }
      return;
    }
    if (!on) {
      on = true;
      // Its sheet comes in with content.js's (SHEETS). A page whose content script predates the sheet (an unpacked
      // extension changed on disk but not reloaded) would show the frames unstyled, in the page's flow: link it here.
      if (!preview && !document.querySelector('link[href$="/navigation/page/coursetabs.css"]')) (document.head || html).append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: chrome.runtime.getURL('navigation/page/coursetabs.css') }));
      if (!strip) make();
      document.body.append(aside); // outside #site-wrap, which a shown frame hides
      listen(true);
      if (!prefs && !loaded) start();
      else { hello().then(() => { if (!on || signedOut) return; drawn = ''; local((s) => s.get(key(), (r) => { if (who) tabs = L.clean(r?.[key()]?.tabs, ctx.site); pass(); })); }); }
    }
    pass();
    standbyLater();
  };
  const revoke = () => {
    saveNow();
    who = null;
    signedOut = true;
    sync(false);
    tabs = [];
    loaded = false;
    globalThis.GZ_PET_WORLD?.stop();
  };
  const invalidate = (next) => {
    if (next <= epoch) return;
    epoch = next;
    snaps.clear();
    unpicture(true);
  };
  const hello = async () => {
    const r = await send({ op: 'hello' });
    if (r?.stale) return revoke();
    if (r?.ok && Number.isSafeInteger(r.epoch)) invalidate(r.epoch);
  };
  // One listener for this document, including while the feature is off; never added by a route or toggle.
  if (!preview) chrome.runtime.onMessage.addListener((m, s, reply) => {
    if (m?.type !== 'glaze:tabs-state' || s.id !== chrome.runtime.id || s.tab || m.site !== location.origin || !Number.isSafeInteger(m.epoch) || m.epoch <= 0) return;
    if (who && m.uid !== who) revoke();
    else invalidate(m.epoch);
    reply({ ok: true });
  });
  // Glaze restarted under an open page (an update, Safari registering it again) runs this file there again, in a world of
  // its own: the old copy's strip, frames and marks stay in the page. A working copy keeps the page and its unsaved work;
  // only a copy cut off from the extension lets go. A page script can fire this event too.
  const TAKE = 'gz-ctabs-take';
  let gone = false;
  const letGo = (e) => {
    try { if (chrome.runtime?.id) { e.preventDefault(); return; } } catch { /* reloaded */ }
    gone = true;
    trackWork(false);
    ++showTurn;
    stopAhead();
    stopKeeping();
    nudge();
    removeEventListener(TAKE, letGo);
    clearTimeout(saveTimer); clearTimeout(capTimer); clearTimeout(sayTimer);
    if (on) { on = false; listen(false); }
    sizes?.disconnect(); keepClear(null); measureRow(null); drawerOff(); unpicture(true); clearSlow();
    strip?.remove(); aside?.remove(); host?.remove(); host = null;
    frames.clear(); spare.clear(); next.clear(); showing = ''; waiting = '';
  };
  if (!preview) {
    if (!dispatchEvent(new Event(TAKE, { cancelable: true }))) gone = true;
  }
  if (!preview && !gone) {
    for (const e of document.querySelectorAll('#gz-ctabs, #gz-ctabs-say, #gz-ctabs-frames')) e.remove();
    html.removeAttribute('data-gz-placing');
    html.style.removeProperty('--gz-ctabs-row');
    if (!framed && html.hasAttribute('data-gz-ctab-framed')) {
      html.removeAttribute('data-gz-ctab-framed');
      ctx.scene();
      for (const n of ['GZ_SIDEBAR_UI', 'GZ_WIDGETS_UI', 'GZ_DOCREVIEW']) globalThis[n]?.cover?.();
    }
    trackWork(true); // protect edits even before the first sync or window load
    if (!framed) document.__gzCourseTabEdited = edited;
    addEventListener(TAKE, letGo);
  }
  // The editor's preview has this file as a <script> after content.js, so its first ask may come before the file is in:
  // here it follows the editor's edits itself.
  if (preview) {
    const follow = () => setTimeout(() => sync(ctx.on() && !!ctx.settings().enhance.tabs && (ctx.tabsPreview?.() ?? true)));
    addEventListener('message', (e) => { if (e.data?.gzPreview) follow(); });
    follow();
  }
  // For Glaze's own navigation bar, which can hold the tabs (hosted): the rows it draws and what its tabs do.
  const bar = {
    rows: () => (on && !framed && !signedOut ? rowsOf() : []),
    visit: (cid) => { if (on && tabs.some((x) => x.cid === cid)) visit(cid); },
    shut: (cid) => { if (on && tabs.some((x) => x.cid === cid)) shut(cid); },
    pin: (cid) => { if (on && tabs.some((x) => x.cid === cid)) pinTab(cid); },
    move: (cid, to) => { if (on && tabs.some((x) => x.cid === cid) && Number.isInteger(to)) moveTab(cid, to); },
    // A press on one of the bar's links: its page starts loading (Canvas, in a frame that runs; Ultra, a course tab's
    // frame), ahead of the click.
    warm: (href) => {
      if (!on) return;
      if (ctx.site === 'canvas') return warm(href);
      let u; try { u = new URL(String(href), location.origin); } catch { return; }
      const cid = u.origin === location.origin && L.courseOf(u.pathname, u.search);
      if (cid) warmTab(cid);
    },
    // Back to the page under the tabs (a frame was showing), as picking the page's own item would.
    leave: () => { if (on && showing) show(''); },
    signout: () => { if (on) signOut(); },
    // The bar began or stopped holding the tabs: the strip and its first-paint word follow.
    place: () => { if (on) flag(); place(); },
    // The document of the course tab's frame on screen (for its course menu), or null when this page is what shows.
    doc: () => {
      const f = on && !framed && showing && frames.get(showing);
      try { const d = f?.el.contentDocument; return d?.location.origin === location.origin ? d : null; } catch { return null; }
    },
    // An address of this site: in a course's frame when a frame is on screen and it is a course page (on Canvas any
    // course's, through its own frame; on Ultra the shown course's), else on this page, as a click on it here would go.
    open: (href, options) => {
      let u; try { u = new URL(String(href), location.origin); } catch { return false; }
      if (!on || u.origin !== location.origin) return false;
      // Palette selections are explicit destinations. A native load avoids tearing down a large outline through
      // a history-only route that can report success while the old content is still on screen.
      if (ctx.site === 'ultra' && options?.native) {
        const cid = L.courseOf(u.pathname, u.search);
        if (cid) {
          const url = u.pathname + u.search + u.hash;
          if (framed) { if (url.length >= 1300) return false; toTop('open', { url }); return true; }
          // Use the frame owner's normal load lifecycle and unsaved-work guard for the visible course too.
          if (showing === cid) { openAt(cid, url); return true; }
          if (showing || cid !== ctx.courseId()) { openAt(cid, url); return true; }
          return false; // the caller performs native navigation in this document, with its normal unload guards
        }
      }
      const page = L.safe(u.pathname, u.search) || (ctx.site === 'canvas' ? L.outside(u.pathname, u.search) : null), url = page && page + (ctx.site === 'canvas' ? u.hash : ''), cid = url && (ctx.site === 'canvas' ? u.pathname.match(/^\/courses\/(\d+)(?:\/|$)/)?.[1] : showing);
      if (framed) {
        const mine = cid ? cid === framed : framed === PAGE;
        if (ctx.site !== 'canvas' || !url || /\/files\/\d+\/download/.test(u.pathname)
          || (!cid && !pageable(u.pathname)) || (mine && page === location.pathname + location.search)) return false;
        toTop(mine ? 'go' : 'open', { url });
        return true;
      }
      if (ctx.site === 'canvas' && url && !/\/files\/\d+\/download/.test(u.pathname) && goes(cid || '', u.pathname)) {
        if (u.hash) {
          if (showing && page === pathOf(frames.get(showing)).split('#')[0]) {
            try { frames.get(showing).el.contentWindow.location.hash = u.hash; return true; } catch { return false; }
          }
          if (!showing && page === location.pathname + location.search) return false;
        }
        if (cid) openAt(cid, url); else openPage(url);
        return true;
      }
      if (ctx.site !== 'canvas' && showing && cid && L.owns(u.pathname, cid)) {
        try { frames.get(showing).el.contentWindow.location.assign(location.origin + url); } catch { return false; }
        return true;
      }
      if (showing) show('');
      route(u.pathname + u.search + u.hash);
      return true;
    },
  };
  // For a problem report: the caps, and each frame's course, role, readiness, how long since it was shown, what part of
  // its course it is on (the word after the course's id), and whether and why it counts as unsaved work. No text or names.
  const reportAreas = new Set([...L.TOOLS.map((path) => path.split('/')[0]),
    ...('ultra gradebook content assessment assessments assignments discussion discussions discussion_topics document learning-module file ' +
      'files folders pages modules submissions quizzes syllabus dashboard users profile settings stream').split(' ')]);
  globalThis.GZ_DIAG?.state?.('coursetabs', () => {
    if (preview) return null;
    if (framed) return frameWork && { held: frameWork.read() };
    const now = Date.now();
    const area = (f) => {
      const p = pathOf(f).split(/[?#]/)[0].split('/');
      const section = p[1] === 'ultra' && p[2] === 'courses' ? p[4] : p[1] === 'courses' ? p[3] : p[1];
      return reportAreas.has(section) ? section : section ? 'other' : '';
    };
    return { site: ctx.site, on, caps: { LIVE, KEEP, KEPT }, course: ctx.courseId() || '', showing, waiting, standby: !!standby,
      frames: allFrames().map(([cid, f, role]) => {
        const held = workIn(f);
        return { cid, role, ready: !!f.ready, shown: showing === cid && frames.get(cid) === f, age: now - f.at,
          area: area(f), dirty: !!held.length, ...(held.length && { held }), ...(f.edits && { edits: f.edits }) };
      }) };
  });
  // Only the frames this page still holds for this course. Where the runtime can't name a frame,
  // content.js's document id is readable on the same-origin window in Glaze's isolated world.
  const seat = (cid) => {
    const ids = [];
    if (!on || framed || !L.validId(cid, 'ultra')) return ids;
    for (const f of [frames.get(cid), ...(spare.get(cid) || []), next.get(cid)]) {
      const el = f?.el;
      if (!el?.isConnected || el.parentElement !== host || el.name !== `gz-ctab:${cid}`) continue;
      try {
        const win = el.contentWindow;
        const id = typeof chrome.runtime.getFrameId === 'function' ? chrome.runtime.getFrameId(win) : win.__gzDoc;
        if ((Number.isInteger(id) && id > 0) || (typeof id === 'string' && id)) ids.push(id);
      } catch { /* a frame that has left the site */ }
    }
    return ids;
  };
  return { sync, held, petSurface, bar, visible, palette, sidebar: askSidebar, timer: askTimer, drawer, seat, showing: () => showing, frames: () => frames.size, revoked: () => signedOut, snapshots: () => snaps.size };
})();

GZ_CTABS;
