// An extension page's own scripts, run once its language's catalogue is in. The tag stands where they were and names them in
// data-then, in order. Only the browser's language loads (i18n/<lang>.js), none in English, so a page speaks its language
// from its first word: GZ_I18N.page() and every t() run after the catalogue, never before it.
(() => {
  const then = document.currentScript.dataset.then.split(' ');
  const run = () => { for (const src of then) document.body.append(Object.assign(document.createElement('script'), { src, async: false })); };
  const file = GZ_I18N.file(GZ_I18N.ui());
  if (!file || globalThis.GZ_LANGS?.[file.slice(5, -3)]) { run(); return; }
  document.head.append(Object.assign(document.createElement('script'), { src: file, onload: run, onerror: run }));
})();
