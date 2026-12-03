// A diagnostic report's look at a school page (diagnostics/report.js page): the worker runs this file in the page's frames
// (scripting.executeScript, the isolated world), then GZ_DIAG_PAGE.read(outline) in each. Never any text: the viewport, the
// color scheme, which of Glaze's parts are on the page (its data-gz-* marks, its gz- ids and classes, its own frames), and,
// only when the student ticks it, the page's structure as nested [tag, id, classes, role, children].
var GZ_DIAG_PAGE = globalThis.GZ_DIAG_PAGE || (() => {
  const MAX_NODES = 6000, MAX_DEPTH = 40, MAX_CLASSES = 8;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BR', 'WBR']);
  // Glaze's marks on the page, by name: how many elements carry each.
  const glaze = (doc) => {
    const marks = {}, parts = {}, frames = {};
    const count = (o, k) => { if (Object.keys(o).length < 200 || o[k]) o[k] = (o[k] || 0) + 1; };
    for (const el of doc.querySelectorAll('*')) {
      for (const a of el.getAttributeNames()) if (/^data-(gz|glaze)\b/.test(a)) count(marks, a);
      const id = el.id || '';
      if (/^gz-/.test(id)) count(parts, id.split('-').slice(0, 2).join('-'));
      for (const c of el.classList || []) if (/^gz-/.test(c)) count(parts, c.split('-').slice(0, 2).join('-'));
      if (el.tagName === 'IFRAME') {
        try {
          const u = new URL(el.src, location.href);
          if (/-extension:$/.test(u.protocol)) count(frames, u.pathname.slice(1));
        } catch { /* no address */ }
      }
    }
    return { marks, parts, frames, root: doc.documentElement.getAttributeNames().filter((a) => /^data-(gz|glaze)\b/.test(a)) };
  };
  // The structure, no text: [tag, id, classes, role, children].
  const outline = (root) => {
    let n = 0;
    const walk = (el, depth) => {
      if (++n > MAX_NODES || SKIP.has(el.tagName)) return null;
      const kids = [];
      if (depth < MAX_DEPTH && el.tagName !== 'svg' && el.tagName !== 'SVG') {
        for (const c of el.children) { const k = walk(c, depth + 1); if (k) kids.push(k); }
      }
      return [el.tagName.toLowerCase(), el.id || '', [...(el.classList || [])].slice(0, MAX_CLASSES).join(' '), el.getAttribute('role') || '', kids];
    };
    const tree = walk(root, 0);
    return { tree, nodes: Math.min(n, MAX_NODES), cut: n > MAX_NODES };
  };
  const read = (withOutline) => {
    const top = window.top === window;
    const out = {
      top,
      viewport: { w: innerWidth, h: innerHeight },
      scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      glaze: glaze(document),
    };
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
