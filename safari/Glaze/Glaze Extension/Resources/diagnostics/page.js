// A diagnostic report's look at a school page (diagnostics/report.js page): the worker runs this file in the page's frames
// (scripting.executeScript, the isolated world), then GZ_DIAG_PAGE.read(outline) in each. Never any text: the viewport, the
// color scheme, which of Glaze's parts are on the page (its data-gz-* marks, its gz- ids and classes, its own frames), and,
// only when the student ticks it, the page's structure as nested [tag, id, classes, role, children].
var GZ_DIAG_PAGE = globalThis.GZ_DIAG_PAGE || (() => {
  const MAX_NODES = 6000, MAX_DEPTH = 40, MAX_CLASSES = 8;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BR', 'WBR']);
  // Attribute names, custom element names, IDs and class names can all contain a student's text.
  const words = (s) => new Set(s.split(' '));
  const TAGS = words('a abbr address area article aside audio b blockquote body button canvas caption code col colgroup dd details dialog div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input label legend li main math nav ol option p picture pre progress section select small source span strong sub summary sup svg table tbody td textarea tfoot th thead time tr u ul video');
  const ROLES = words('alert application article banner button cell checkbox columnheader combobox complementary contentinfo dialog document feed form grid gridcell group heading img link list listbox listitem log main menu menubar menuitem navigation note option presentation progressbar radio radiogroup region row rowgroup rowheader search separator status switch tab table tablist tabpanel textbox toolbar tooltip tree treeitem');
  const PARTS = words('gz-root gz-w gz-navbar gz-writer gz-wr gz-sidebar gz-tabs gz-card gz-modal gz-panel gz-nav gz-rail gz-dash gz-settings gz-pv gz-rime');
  // Page authors control selector names. Keep known layout words and numeric selector families only.
  const SELECTORS = words('card ic-app ic-app-header active disabled hidden selected base-grades-course-tile ng-scope course-element-card element-card tile active-course course-banner application wrapper main content header course-_#_# course-list-course-_#_# card__#_# col_#');
  const MARKS = words('data-gz-dark data-gz-navbar data-gz-writer data-gz-theme data-gz-look data-gz-ready data-gz-page data-gz-sidebar data-gz-tabs data-glaze');
  const FRAMES = words('writer.html options.html papers.html popup.html reader.html quick.html');
  const part = (s) => {
    if (typeof s !== 'string' || !s.startsWith('gz-')) return '';
    const prefix = s.split('-', 2).join('-');
    return PARTS.has(prefix) ? prefix : '';
  };
  const code = (s) => {
    if (typeof s !== 'string' || s.length > 48) return '';
    const shape = s.replace(/\d+/g, '#');
    return SELECTORS.has(shape) ? shape : part(s);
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
  const read = (withOutline) => {
    const top = window.top === window;
    const out = {
      top,
      viewport: { w: innerWidth, h: innerHeight },
      scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      glaze: glaze(document),
    };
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
  return { read, outline, glaze };
})();
if (typeof module !== 'undefined') module.exports = GZ_DIAG_PAGE;
