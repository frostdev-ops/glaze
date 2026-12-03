// Glaze's own words in other languages. Classic script; module.exports for node.
//
// The English text is the key: t('Restore') is English as written, and each i18n/<lang>.js maps it
// to that language. A value is a string or, for a count, CLDR plural forms ({ one, other, … }) picked
// by Intl.PluralRules on vars.n. {name} fills from vars (numbers through Intl.NumberFormat);
// {name|lower} lowercases what fills it. Anything missing falls back to English.
var GZ_I18N = (() => {
  // English forms for keys that count. The key is the 'other' form.
  const EN = Object.fromEntries([
    ['{n} items · {done} done', '{n} item · {done} done'],
    ['Course progress: {done} of {n} items complete', 'Course progress: {done} of {n} item complete'],
    ['{n} new', '{n} new'],
    ['{n} new items', '{n} new item'],
    ['{n} new grades: open the gradebook', '{n} new grade: open the gradebook'],
    ['{n} new items: open the course', '{n} new item: open the course'],
    ['{n} new items: show them', '{n} new item: show it'],
    ['{got} of {n} points', '{got} of {n} point'],
    ['With those scores: {pct} overall.', 'With that score: {pct} overall.'],
    ['Out of reach: full marks on the {n} items left would make {pct}.', 'Out of reach: full marks on the {n} item left would make {pct}.'],
    ["You'd need about {pct} on each of the {n} items left.", "You'd need about {pct} on the item left."],
    ['Saved {n} files', 'Saved {n} file'],
    ['{n} failed', '{n} failed'],
    ['{n} unopened left out', '{n} unopened left out'],
    ['{n} fonts', '{n} font'],
    ['{n} settings', '{n} setting'],
    ['Downloads {fonts} (web fonts).', 'Downloads {fonts} (a web font).'],
    ['Hides {n} parts of your school pages: {parts}.', 'Hides {n} part of your school pages: {parts}.'],
    ['Makes {n} parts of your school pages see-through: {parts}.', 'Makes {n} part of your school pages see-through: {parts}.'],
    ['Changes how {n} parts of your school pages look: {parts}.', 'Changes how {n} part of your school pages looks: {parts}.'],
    ['Brings {n} course card styles for your Canvas Dashboard.', 'Brings {n} course card style for your Canvas Dashboard.'],
    ['{n} card styles from a theme take turns on the cards that have no style of their own.', '{n} card style from a theme takes turns on the cards that have no style of their own.'],
    ['{name}: {n} layers.', '{name}: {n} layer.'],
    ['Layers {n} animated backgrounds.', 'Layers {n} animated background.'],
    ['Changes {n} animations.', 'Changes {n} animation.'],
    ['Plays effects for {n} events.', 'Plays effects for {n} event.'],
    ['{n} checks open', '{n} check open'],
    ['{n} pages', '{n} page'],
    ['{n} words', '{n} word'],
    ['{n} papers', '{n} paper'],
    ['{n} documents', '{n} document'],
    ['{n} slides', '{n} slide'],
    ['{n} papers and documents', '{n} paper or document'],
    ["{n} paragraphs aren't double-spaced", "{n} paragraph isn't double-spaced"],
    ["{n} paragraphs have other line spacing", "{n} paragraph has other line spacing"],
    ['At least {n} words', 'At least {n} word'],
    ['At most {n} words', 'At most {n} word'],
    ['Reply to {n} classmates', 'Reply to {n} classmate'],
    ['Cite {n} sources', 'Cite {n} source'],
    ['{n} issues', '{n} issue'],
    ['AI found {n} issues.', 'AI found {n} issue.'],
    ['Quotes of {n} words or more go in a block quote', 'Quotes of {n} word or more go in a block quote'],
    ['{n} tokens', '{n} token'],
    ['{n} models', '{n} model'],
  ].map(([other, one]) => [other, { one, other }]));

  // The languages Glaze has besides English, one catalogue each in i18n/. Pages can load their own on demand.
  const CODES = ['de', 'es', 'fr', 'nl', 'pt-BR'];
  const base = (l) => l.split('-')[0].toLowerCase();
  const canon = (tag) => { try { return Intl.getCanonicalLocales(tag || 'en')[0] || 'en'; } catch { return 'en'; } };
  // A language Glaze has, in any region: es-MX gets es; pt-PT gets pt-BR.
  const codeOf = (loc) => (CODES.includes(loc) ? loc : CODES.find((k) => base(k) === base(loc)));
  // The catalogue a page in `tag` needs: 'i18n/de.js', or null in English and in a language Glaze doesn't have.
  const file = (tag) => { const c = codeOf(canon(tag)); return c ? `i18n/${c}.js` : null; };

  // tag → [the locale Intl formats in, its catalogue]. Without one, English: words and numbers then stay one language.
  const picked = new Map();
  const pick = (tag) => {
    if (picked.has(tag)) return picked.get(tag);
    const loc = canon(tag);
    const code = codeOf(loc);
    const cat = code && globalThis.GZ_LANGS?.[code];
    const out = cat ? [loc, cat] : [base(loc) === 'en' ? loc : 'en', {}];
    // A catalogue that is still on its way isn't remembered as English.
    if (cat || !code) picked.set(tag, out);
    return out;
  };
  const locale = (tag) => pick(tag)[0];

  const memo = (make) => { const m = new Map(); return (k) => { if (!m.has(k)) m.set(k, make(k)); return m.get(k); }; };
  const plurals = memo((loc) => new Intl.PluralRules(loc));
  const nums = memo((loc) => new Intl.NumberFormat(loc, { maximumFractionDigits: 2 }));
  const pcts = memo((loc) => new Intl.NumberFormat(loc, { style: 'percent', maximumFractionDigits: 2 }));
  const num = (x, tag) => nums(locale(tag)).format(x);
  // 0-100 → "82.45%", "82,45 %".
  const pct = (x, tag) => pcts(locale(tag)).format(x / 100);

  // Recent answers → their keys, so a notice is logged as its template, without the names and numbers filled in.
  const said = new Map();
  const t = (key, vars = {}, tag) => {
    const [loc, cat] = pick(tag);
    let m = cat[key] ?? EN[key] ?? key;
    if (typeof m === 'object') m = m[plurals(key in cat ? loc : 'en').select(vars.n)] ?? m.other;
    const out = m.replace(/\{(\w+)(\|lower)?\}/g, (s, k, low) => {
      if (!(k in vars)) return s;
      const v = typeof vars[k] === 'number' ? num(vars[k], tag) : String(vars[k]);
      return low ? v.toLocaleLowerCase(loc) : v;
    });
    if (said.size > 63) said.delete(said.keys().next().value);
    said.set(out, key);
    return out;
  };
  // A caller can pass a storage exception or a remote error as its reason. Keep only Glaze's codes.
  let reasons;
  const noticeReason = (why) => {
    if (typeof why !== 'string' || !why || why.length > 40) return '';
    reasons ??= new Set(`ai array-part attach big bounds build busy cancel cancelled cap cap-cells cap-sheets
      changed chart check claimed classes conflict connection-lost contact converting count decode delete download
      downloading drive drop error exists export extension failed file format formula full fullscreen gone held import
      incomplete invalid invalid-response json large last-sheet limit link list load locked long made many media missing
      name navigated network next none not-found often open page partial pass pdf pdf:empty pdf:too-big permission
      preview provider-unavailable quota range read read-only redirect reference refresh refusal refused removed
      request-rejected restore review rule save scale setup signature size steps submit summary sync terms text
      timeout timer type unavailable unconfirmed upload wear write Error TypeError RangeError QuotaExceededError
      PdfTooManyPagesError PdfTooLargeError PdfClosedError PdfInvalidError PdfLockedError PdfPasswordError
      PdfProtectedError PdfSignedError PdfWriteError PdfXfaError`.split(/\s+/));
    const known = reasons.has(why) || /^(?:own tab|no request|none saved|course changed|too many documents|viewer:(?:init|kind|error|draw|read))$/.test(why)
      || /^(?:(?:HTTP |pdf:|(?:request-rejected|provider-unavailable|invalid-response) )[1-5]\d{2}|[1-9]\d{0,2} courses)$/.test(why);
    return known ? ` (${why})` : '';
  };
  // A message shown about something Glaze couldn't do, for a diagnostic report (diagnostics/capture.js).
  const notice = (text, why) => {
    if (text) globalThis.GZ_DIAG?.log('warn', `notice: ${said.get(text) ?? `[text, ${String(text).length} chars]`}${noticeReason(why)}`);
  };

  // The browser's own language, for the editor and the popup.
  const ui = () => { try { return chrome.i18n.getUILanguage(); } catch { return navigator.language; } };

  // An extension page's own text, in `tag`: text nodes, titles, placeholders and aria-labels whose
  // English is a key. translate="no" keeps a subtree as it is.
  const page = (tag = ui()) => {
    const d = document;
    d.documentElement.lang = locale(tag);
    const say = (s) => {
      const k = s.trim().replace(/\s+/g, ' ');
      const v = k && t(k, {}, tag);
      return !k || v === k ? s : s.match(/^\s*/)[0] + v + s.match(/\s*$/)[0];
    };
    const kept = (el) => el.closest('[translate="no"], script, style');
    const walk = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!kept(n.parentElement)) n.data = say(n.data);
    for (const el of d.body.querySelectorAll('[title], [placeholder], [aria-label]')) {
      if (kept(el)) continue;
      for (const a of ['title', 'placeholder', 'aria-label']) if (el.hasAttribute(a)) el.setAttribute(a, say(el.getAttribute(a)));
    }
    d.title = say(d.title);
    delete d.documentElement.dataset.i18nPending;
  };

  return { EN, CODES, file, t, notice, locale, num, pct, ui, page };
})();

if (typeof module !== 'undefined') {
  const dir = require('path').join(__dirname, '../i18n');
  for (const f of require('fs').readdirSync(dir)) require(`${dir}/${f}`);
  module.exports = GZ_I18N;
}
