// An extension page's language catalogue (i18n/<lang>.js): only the browser's, none in English. In the head, a tag without
// data-then asks for it at once and, for a language that has one, marks the page pending so no English word paints before
// GZ_I18N.page() translates it (core/ui.css). The tag at the end of the body names the page's own scripts in data-then and
// runs them, in order, once the catalogue is in: every t() speaks the page's language from its first word.
(() => {
  const g = globalThis, file = GZ_I18N.file(GZ_I18N.ui()), then = document.currentScript.dataset.then;
  // undefined: not asked for yet; an array: on its way, with what waits for it; false: in, or failed.
  if (g.GZ_I18N_QUEUE === undefined && file && !g.GZ_LANGS?.[file.slice(5, -3)]) {
    g.GZ_I18N_QUEUE = [];
    document.documentElement.dataset.i18nPending = '';
    const done = () => { const waiting = g.GZ_I18N_QUEUE; g.GZ_I18N_QUEUE = false; for (const f of waiting) f(); };
    document.head.append(Object.assign(document.createElement('script'), { src: file, onload: done, onerror: done }));
  }
  if (!then) return;
  const run = () => { for (const src of then.split(' ')) (document.body || document.documentElement).append(Object.assign(document.createElement('script'), { src, async: false })); };
  if (g.GZ_I18N_QUEUE) g.GZ_I18N_QUEUE.push(run); else run();
})();
