const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const I = require('../../extension/core/i18n.js');
const D = require('../../extension/content/defaults.js');
const F = require('../../extension/looks/fonts.js');
const N = require('../../extension/settings/news.js');
const P = require('../../extension/looks/parts.js');
const XP = require('../../extension/looks/lookparts.js');
const X = require('../../extension/settings/editor-x.js');
const BG = require('../../extension/settings/editor-xbg.js');
const M = require('../../extension/settings/editor-xmotion.js');
const MX = require('../../extension/looks/motionx.js');
const PTR = require('../../extension/settings/editor-pointer.js');
const XE = require('../../extension/settings/editor-xparts.js');
const PET = require('../../extension/pet/pet.js');

const root = path.join(__dirname, '../../extension');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const LANGS = globalThis.GZ_LANGS;
const files = fs.readdirSync(path.join(root, 'i18n'));
const squash = (s) => s.replace(/\s+/g, ' ').trim();
// The code Glaze ships to a browser (not the catalogues, which every key appears in, nor the tests).
// ai/ shows its words through the model, apart from Ask Rime's tools (ai/agent/), whose sentences the student reads.
const NOT_CODE = /^(vendor|i18n|_locales|assets|fonts|icons)\/|^ai\/(?!agent\/)|^mods\/(boot|host)\./;
const CODE = fs.readdirSync(root, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => /\.(js|html)$/.test(f) && !NOT_CODE.test(f)).sort();
// Preserve quoted URLs while dropping comments; literal tables are evidence for dynamic callers, not proof of reachability.
const withoutComments = (js) => js.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, q) => q ? m : ' ');
const literalsOf = (js) => [...withoutComments(js).matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].filter((m) => !m[2].includes('${')).map((m) => m[2].replace(/\\(.)/g, '$1'));

// The English Glaze writes, as far as it can be found: the pages' own text, the first argument of
// every t() or tr() call, and the tables shown through t(). Lists inside code (content.js's page names, say)
// are kept honest by every language having the same keys.
const fromHtml = (html) => {
  const h = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<(\w+)\b[^>]*translate="no"[^>]*>[\s\S]*?<\/\1>/g, '');
  const out = [...h.matchAll(/>([^<]+)</g)].map((m) => squash(m[1]));
  for (const [tag] of h.matchAll(/<[^>]+>/g)) if (!/translate="no"/.test(tag)) for (const m of tag.matchAll(/\s(?:title|placeholder|aria-label)="([^"]*)"/g)) out.push(squash(m[1]));
  return out.filter((s) => /\p{L}/u.test(s));
};
const fromJs = (js, calls = /\b(?:t|tr)\s*\(/g) => {
  js = withoutComments(js);
  const out = [];
  for (const m of js.matchAll(calls)) {
    // The argument after the matched prefix, up to a comma or bracket at its own depth; every plain string in it.
    let depth = 0;
    const start = m.index + m[0].length;
    let i = start;
    for (let q = null; i < js.length; i++) {
      const c = js[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
      if (c === "'" || c === '"' || c === '`') q = c;
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c) && depth-- === 0) break;
      else if (c === ',' && depth === 0) break;
    }
    // Not what a value is compared with: t(kind === 'items' ? …).
    const arg = js.slice(start, i);
    for (const s of arg.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)) {
      if (!s[2].includes('${') && !/[=!]==\s*$/.test(arg.slice(0, s.index))) out.push(s[2].replace(/\\(.)/g, '$1'));
    }
  }
  return out.filter(Boolean);
};
// And every feature loaded on demand (<area>/page/*.js), which writes through GZ_CTX.t.
const JS = ['sharing/quick.js', 'agents/approve-page.js', 'settings/welcome.js', 'settings/setup.js', 'settings/setup-nav.js', 'settings/setup-ai.js', 'sharing/sessions-ui.js', 'content/content.js', 'content/content-ultra.js', 'content/content-canvas.js', 'settings/options.js', 'settings/editor-search.js', 'settings/editor-sites.js', 'settings/editor-visual.js', 'settings/popup.js', 'core/ui.js', 'core/page.js', 'pet/petlibrary.js', 'pet/petsprites.js', 'planner/todo.js', 'courses/ultra.js', 'settings/editor-x.js', 'settings/editor-xbg.js', 'settings/editor-xmotion.js', 'settings/editor-pointer.js', 'settings/editor-xparts.js', 'settings/editor-mods.js', 'settings/editor-widget.js', 'settings/editor-navbar.js', 'settings/editor-ai.js', 'settings/editor-writer.js', 'settings/editor-report.js', 'looks/parts.js', 'looks/lookparts.js', ...fs.readdirSync(root, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => /^[a-z]+\/page\/[^/]+\.js$/.test(f)).sort()];
// Glaze Writer's frame (writer.html, papers.html) and the libraries whose words it shows. writer/writer-docx.js's t() reads
// a run's marks, so only its warnings and refusals are words (below).
const WRITER = ['writer/frame/writer.js', 'documents/papers.js', 'documents/sheets/sheet-kind.js', 'documents/sheets/sheet-grid.js', 'documents/sheets/sheet-chart.js', 'documents/pdf/pdf-kind.js', 'documents/pdf/pdf-tools.js', 'documents/pdf/pdf-sign.js', 'documents/pdf/pdf-pages.js', 'documents/slides/slides-kind.js', 'agents/writer-mcp.js', ...fs.readdirSync(path.join(root, 'writer/frame')).filter((f) => /^writer-.+\.js$/.test(f)).map((f) => `writer/frame/${f}`), ...fs.readdirSync(path.join(root, 'writer')).filter((f) => /^writer-.+\.js$/.test(f) && f !== 'writer-docx.js').map((f) => `writer/${f}`)];
JS.push(...WRITER);
// The capitalised strings of a `const NAME = …;` table (its labels and messages, not its ids, CSS or numbers).
const tableOf = (f, ...names) => {
  const js = withoutComments(read(f));
  return names.flatMap((name) => {
    const at = js.indexOf(`const ${name} = `);
    assert.ok(at >= 0, `${f} has no table ${name}`);
    let i = at, depth = 0;
    for (let q = null; i < js.length; i++) {
      const c = js[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
      if (c === "'" || c === '"' || c === '`') q = c;
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      else if ((c === ';' || c === '\n') && depth === 0 && i > at + name.length + 9) break;
    }
    return literalsOf(js.slice(at, i)).filter((s) => /^\p{Lu}/u.test(s));
  });
};
const writerWords = [
  ...tableOf('writer/frame/writer.js', 'LABELS'), ...tableOf('writer/frame/writer-cite.js', 'TYPES', 'FIELDS'), ...tableOf('writer/frame/writer-ai.js', 'STATUS'),
  ...tableOf('writer/frame/writer-submit.js', 'SAYS'), ...tableOf('writer/frame/writer-proof.js', 'LABEL'),
  // The PDF tools' names, colours and the reason a file refuses them (documents/pdf/pdf-tools.js).
  ...tableOf('documents/pdf/pdf-tools.js', 'SHAPES', 'INKS', 'MARKS', 'TOOLS', 'NO_TOOLS'), ...tableOf('documents/pdf/pdf-kind.js', 'SIGNED', 'PROTECTED', 'PAGE_SAYS'),
  ...tableOf('writer/frame/writer-paper.js', 'SPACING', 'KIND', 'STYLES', 'REASONS'), ...tableOf('writer/writer-format.js', 'ROWS', 'names'),
  ...tableOf('ai/tasks/writer-feedback.js', 'GRADE_REASONS', 'COMMENTS'), ...tableOf('ai/failure.js', 'REASONS', 'ERRORS'),
  // Labels handed to the paper chrome's helpers, which translate them.
  ...fromJs(read('writer/frame/writer-paper.js'), /\b(?:mark\('\w+',|row\(|setState\()\s*/g),
  ...[...read('writer/frame/writer-paper.js').matchAll(/\['\w+', '([A-Z][^']*)'\]/g)].map((m) => m[1]),
  // Format messages (the frame translates each issue's key) and the list titles they name.
  ...fromJs(read('writer/writer-format.js'), /\badd\('\w+',\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*/g),
  ...Object.values(require('../../extension/writer/writer-styles.js').FORMATS).map((f) => f.list.title), ...Object.values(require('../../extension/writer/writer-cite.js').TITLES),
  // .docx import warnings and the refusals worded for students.
  ...[...read('writer/writer-docx.js').matchAll(/\b(?:warn|RangeError)\('((?:[^'\\]|\\.)+)'\)/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).filter((s) => /^[A-Z]/.test(s)),
];
// Tables and generated labels reach t() through variables, not literal arguments.
const tableWords = [
  ...Object.values(PET.DECOR).map((item) => item.name), ...Object.values(PET.HABITATS),
  ...['ultra', 'canvas', 'moodle'].flatMap((site) => P.list(site).map((p) => p.label)),
  ...fromJs(read('looks/lookparts.js'), /\badd\s*\(/g),
  ...Object.values(XP.KIND_WORD), ...Object.values(XE.NAMES),
  ...BG.EXAMPLES.map(([, label]) => label), ...BG.KINDS.map(([, label]) => label), ...BG.PRESETS.map(([label]) => label), ...BG.MEDIA_KINDS.map(([, label]) => label), ...BG.MEDIA_FITS.map(([, label]) => label),
  ...Object.values(M.MOMENTS), ...Object.values(M.EVENTS), ...Object.values(M.KEYS).map(([label]) => label),
  ...[M.ENTER, ...Object.values(M.PRESETS)].flatMap((ps) => Object.values(ps).map(([label]) => label)),
  ...[...MX.SHAPES, ...MX.MARKS, ...MX.KINDS, ...MX.CURSORS, ...Object.keys(MX.EASES), ...XP.BLENDS].map(X.tokenName),
  ...Object.values(M.POINTERS), ...Object.values(M.TYPES), ...Object.values(PTR.NAMES),
  // Ultra's own gradebook categories, named in the what-if calculator (planner/page/grades.js).
  ...Object.values(require('../../extension/planner/gradecalc.js').ULTRA_CATS),
  // A chart Glaze doesn't draw shows its kind in a frame (documents/sheets/sheet-chart-xml.js, through documents/sheets/sheet-chart.js's t()).
  ...require('../../extension/documents/sheets/sheet-chart-xml.js').WORDS,
  // Ask Rime's tool cards (ai/page/ask-chat.js STEPS), shown through t() by the tool's name.
  ...tableOf('ai/page/ask-chat.js', 'STEPS'),
  // The setup wizard's feature slides and motion levels (settings/setup.js), shown through t().
  ...tableOf('settings/setup.js', 'FEATURES', 'LEVELS'),
  // The Navigation step's choices and Glaze's own items (settings/setup-nav.js), shown through t().
  ...tableOf('settings/setup-nav.js', 'PLACES', 'RAILS', 'STYLES', 'NAMES'),
];
const used = new Set([
  ...tableWords, ...writerWords,
  ...fromJs(read('settings/editor-xparts.js'), /\bheading\([^,]+,\s*/g),
  ...[...read('settings/editor-xparts.js').matchAll(/const (?:WIDGETS|ICONS|PLACES|GROUPS|ACTS|STYLE|SHADOWS) = ([^\n]+);/g)].flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((s) => s[1])),
  // Shader diagnostics are translated when the editor groups them by line.
  ...fromJs(read('looks/glsl.js'), /\b(?:e\([^,]+,|bad\(|message:)\s*/g),
  ...fromJs(read('looks/scene.js'), /\bmessage:\s*/g),
  ...['sharing/quick.html', 'agents/approve.html', 'options.html', 'popup.html', 'settings/welcome.html'].flatMap((f) => fromHtml(read(f))),
  ...JS.flatMap((f) => fromJs(read(f))),
  // Helpers that translate their own label argument (t() inside add() and check()).
  ...fromJs(read('courses/page/docreview.js'), /\badd\('button',\s*[^,]+,\s*/g),
  ...fromJs(read('settings/editor-navbar.js'), /\bcheck\(/g),
  // A mod bundle's refusals are translated by the editor's t(error.why, error.vars) (settings/editor-mods.js).
  ...fromJs(read('mods/modbundle.js'), /\bfail\(/g),
  // Import failures are translated by the editor's t(error.message).
  ...['pet/petsprites.js', 'pet/petlibrary.js'].flatMap((f) => [...read(f).matchAll(/(?:Error|error)\('([^']+)'\)/g)].map((m) => m[1])),
  ...D.GZ_COLORS.map(([, label]) => label),
  ...D.GZ_TABS.map(([, label]) => label),
  ...D.GZ_SIDEBAR_KINDS.map(([, label]) => label),
  ...D.GZ_CONTRAST(D.GZ_DEFAULTS.colors).map((r) => r.label),
  ...Object.values(N.NOTES).flat(),
]);
const keys = new Set(Object.values(LANGS).flatMap((c) => Object.keys(c)));
const vars = (s) => new Set([...s.matchAll(/\{(\w+)(?:\|lower)?\}/g)].map((m) => m[1]));

test('coverage reads t and tr calls, including member calls and conditional keys', () => {
  assert.deepEqual(fromJs(`t('A'); tr ('B'); X.tr("C"); ctx.t(kind === 'items' ? 'D' : 'E', { n: 2 }); tr(label);`), ['A', 'B', 'C', 'D', 'E']);
});

test('every language has every key, and nothing else', () => {
  assert.deepEqual(Object.keys(LANGS).sort(), ['de', 'es', 'fr', 'nl', 'pt-BR']);
  for (const [lang, cat] of Object.entries(LANGS)) {
    for (const k of keys) assert.ok(k in cat, `${lang} is missing "${k}"`);
    for (const k of used) assert.ok(k in cat, `${lang} is missing "${k}"`);
  }
});

test('every key is still used', () => {
  // A key is used when it is a whole string literal somewhere in the shipped code (a table, a helper's label, a
  // page), not when its text happens to occur inside a longer string: "Extras" is inside many sentences.
  const literals = new Set(CODE.flatMap((f) => literalsOf(read(f).replace(/<!--[\s\S]*?-->/g, ''))));
  for (const k of keys) assert.ok(used.has(k) || literals.has(k), `"${k}" is in no t() or tr() call, page or table`);
});

test('review: stale-key evidence ignores comments and substrings but retains dynamic table literals', () => {
  const source = `const labels = { a: 'Live', b: "Canvas" }; t(labels[k]); // 'Stale'
    /* t('Also stale') */ t('Live longer'); const url = 'https://school.test/';`;
  const literals = new Set(literalsOf(source));
  assert.ok(literals.has('Live') && literals.has('Canvas') && literals.has('https://school.test/'));
  assert.ok(!literals.has('Stale') && !literals.has('Also stale') && !literals.has('longer'));
  assert.deepEqual(fromJs(source), ['Live longer']);
});

test('no shipped file points at a DECISIONS.md the repo does not have', () => {
  // A comment that cites a file the repo lacks sends the reader nowhere: say what it means instead.
  for (const f of [...CODE, ...files.map((x) => `i18n/${x}`), '../test/planner/gcal.test.js', '../test/planner/gradecalc-parity.test.js']) assert.ok(!read(f).includes('DECISIONS.md'), `${f} cites DECISIONS.md`);
});

test('translations keep their placeholders, and counts have an other form', () => {
  for (const [lang, cat] of Object.entries(LANGS)) {
    for (const [k, v] of Object.entries(cat)) {
      const want = vars(k);
      for (const form of typeof v === 'string' ? [v] : (assert.ok(v.other, `${lang}: "${k}" has no other form`), Object.values(v))) {
        assert.ok(form.trim(), `${lang}: "${k}" is empty`);
        const got = vars(form);
        assert.deepEqual([...got].filter((x) => !want.has(x)), [], `${lang}: "${form}" has a placeholder "${k}" doesn't`);
        assert.deepEqual([...want].filter((x) => (x !== 'n' || typeof v === 'string') && !got.has(x)), [], `${lang}: "${form}" drops a placeholder of "${k}"`);
      }
    }
  }
  for (const [k, v] of Object.entries(I.EN)) assert.equal(v.other, k);
});

test('every count key has English singular and plural forms', () => {
  // English is the key itself, so a count key with no EN entry prints its plural for every number: "1 fonts".
  const counts = new Set(Object.values(LANGS).flatMap((cat) => Object.keys(cat).filter((k) => typeof cat[k] === 'object')));
  for (const k of counts) {
    assert.ok(I.EN[k]?.one && I.EN[k]?.other, `core/i18n.js EN has no singular and plural for "${k}"`);
  }
  assert.equal(I.t('{n} fonts', { n: 1 }), '1 font');
  assert.equal(I.t('{n} fonts', { n: 2 }), '2 fonts');
  assert.equal(I.t('Changes {n} animations.', { n: 1 }), 'Changes 1 animation.');
  assert.equal(I.t('{name}: {n} layers.', { n: 1, name: 'Sky' }), 'Sky: 1 layer.');
});

test('review: one card style still applies to all unstyled cards', () => {
  assert.equal(I.t('{n} card styles from a theme take turns on the cards that have no style of their own.', { n: 1 }), '1 card style from a theme takes turns on the cards that have no style of their own.');
});

test('review: all English count forms select one only for one and preserve interpolation and locale fallback', () => {
  const fill = (text, values, loc) => text.replace(/\{(\w+)\}/g, (_, k) => typeof values[k] === 'number' ? new Intl.NumberFormat(loc, { maximumFractionDigits: 2 }).format(values[k]) : values[k]);
  for (const [key, forms] of Object.entries(I.EN)) for (const n of [0, 1, 2, 1.5, 1234]) {
    const values = { n, done: 1, got: 1, pct: '50%', name: 'Sky', parts: 'Header', fonts: 'Inter' };
    const expected = forms[n === 1 ? 'one' : 'other'];
    for (const loc of ['en', 'en-GB', 'ja', 'invalid tag']) assert.equal(I.t(key, values, loc), fill(expected, values, loc.startsWith('en') ? loc : 'en'), `${key} n=${n} ${loc}`);
  }
});

test('every catalogue is loaded wherever Glaze speaks', () => {
  // On the LMS, only the page's own, on demand (content.js words(), background/background.js LOADABLE); Settings and the
  // popup load the browser's through core/i18n-boot.js (test/settings/page-catalog.test.js); the share panel has them all.
  const content = require('../../extension/manifest.json').content_scripts.flatMap((c) => c.js);
  assert.deepEqual(I.CODES, files.map((f) => f.replace(/\.js$/, '')), 'GZ_I18N.CODES lists i18n/');
  for (const f of files) {
    assert.ok(!content.includes(`i18n/${f}`), `manifest: i18n/${f} loads on demand, not with every page`);
    assert.ok(read('background/background.js').includes(`'i18n/${f}'`), `background/background.js LOADABLE: i18n/${f}`);
    assert.ok(read('sharing/quick.html').includes(`<script src="../i18n/${f}"></script>`), `sharing/quick.html: i18n/${f}`);
  }
  assert.equal(I.file('de-AT'), 'i18n/de.js');
  assert.equal(I.file('pt-PT'), 'i18n/pt-BR.js');
  for (const tag of ['en', 'en-GB', 'ja', '', undefined, 'not a locale!']) assert.equal(I.file(tag), null, String(tag));
  assert.ok(content.indexOf('core/i18n.js') < content.indexOf('core/page.js'));
  assert.ok(read('preview.html').includes('<script src="core/i18n.js"></script>'));
});

test('lookup, placeholders and plurals', () => {
  assert.equal(I.t('Restore'), 'Restore');
  assert.equal(I.t('Restore', {}, 'de'), LANGS.de.Restore);
  assert.equal(I.t('Saved {n} files', { n: 1 }), 'Saved 1 file');
  assert.equal(I.t('Saved {n} files', { n: 3 }), 'Saved 3 files');
  assert.equal(I.t('Saved {n} files', { n: 1234 }, 'de'), LANGS.de['Saved {n} files'].other.replace('{n}', '1.234'));
  // French counts 0 as one.
  assert.equal(I.t('Saved {n} files', { n: 0 }, 'fr'), LANGS.fr['Saved {n} files'].one.replace('{n}', '0'));
  assert.equal(I.t('Turn on {name|lower}', { name: 'Score bars' }), 'Turn on score bars');
  assert.equal(I.t('Graded · {mark}', {}), 'Graded · {mark}', 'a missing value stays visible');
});

test('Look part descriptions use singular and plural catalogue forms', () => {
  for (const key of ['{name}: {n} layers.', 'Layers {n} animated backgrounds.', 'Changes {n} animations.', 'Plays effects for {n} events.', 'Hides {n} parts of your school pages: {parts}.', 'Makes {n} parts of your school pages see-through: {parts}.', 'Changes how {n} parts of your school pages look: {parts}.']) {
    for (const lang of I.CODES) {
      const cat = LANGS[lang];
      for (const n of [1, 2]) {
        const form = n === 1 ? cat[key].one : cat[key].other;
        assert.equal(I.t(key, { n, name: 'Example' }, lang), form.replace('{n}', String(n)).replace('{name}', 'Example'));
      }
    }
  }
});

test('fallback: a region gets its language, anything else English', () => {
  assert.equal(I.t('Restore', {}, 'es-MX'), LANGS.es.Restore);
  assert.equal(I.t('Restore', {}, 'pt-PT'), LANGS['pt-BR'].Restore);
  assert.equal(I.t('Restore', {}, 'nl-BE'), LANGS.nl.Restore);
  for (const l of ['ar-SA', 'ja', 'en-GB', 'not a locale!', '', undefined]) assert.equal(I.t('Restore', {}, l), 'Restore', String(l));
  assert.equal(I.locale('es-MX'), 'es-MX');
  assert.equal(I.locale('ar-SA'), 'en', 'numbers stay with the words');
  assert.equal(I.locale('en-GB'), 'en-GB');
  // A key no language has yet is English everywhere.
  assert.equal(I.t('Not a key {n}', { n: 2 }, 'de'), 'Not a key 2');
});

test('numbers and percentages in the language', () => {
  assert.equal(I.pct(82.45), '82.45%');
  assert.equal(I.pct(82.45, 'de'), '82,45 %');
  assert.equal(I.num(18.5, 'fr'), '18,5');
});

// The stores take the name and summary from the manifest. The name says what Glaze is for ("for Canvas, Blackboard & Moodle"),
// never that it belongs to them; toolbars and menus show the short name.
test('the manifest name and description are localized and fit the stores', () => {
  const m = require('../../extension/manifest.json');
  assert.equal(m.name, '__MSG_name__');
  assert.equal(m.default_locale, 'en');
  assert.equal(m.short_name, 'Glaze');
  assert.equal(m.action.default_title, 'Glaze');
  assert.equal(m.description, '__MSG_description__');
  const dirs = fs.readdirSync(path.join(root, '_locales')).sort();
  assert.deepEqual(dirs, ['de', 'en', 'es', 'fr', 'nl', 'pt_BR']);
  const FOR = { de: 'für', es: 'para', fr: 'pour', nl: 'voor', pt_BR: 'para' };
  for (const d of dirs) {
    const msgs = JSON.parse(read(`_locales/${d}/messages.json`));
    if (d !== 'en') assert.deepEqual(Object.keys(msgs), ['name', 'description'], d);
    const name = msgs.name.message;
    assert.ok(name.length <= 75, `${d}: Chrome Web Store allows 75 characters in a name (${name.length})`);
    assert.match(name, /^Glaze ?: /, d);
    for (const site of ['Canvas', 'Blackboard', 'Moodle']) assert.ok(name.includes(site), `${d}: ${site}`);
    assert.ok(name.split(' ').includes(FOR[d] || 'for'), `${d}: "${FOR[d] || 'for'}" keeps the sites as what Glaze works with`);
    assert.ok(msgs.description.message.length <= 132, `${d}: Chrome Web Store allows 132 characters`);
  }
});

test('the browser can identify exactly the packaged English templates for notices', () => {
  const { name, description, notice_reasons, notice_status, ...messages } = JSON.parse(read('_locales/en/messages.json'));
  const keys = [];
  for (const [id, { message }] of Object.entries(messages)) {
    assert.doesNotMatch(message.replaceAll('$$', ''), /\$/, 'literal dollars in native locale messages must be doubled');
    for (const key of message.replaceAll('$$', () => '$').split('\n')) {
      assert.ok(key && !/[\r\n\u2028\u2029]/u.test(key), 'each template occupies one line');
      assert.equal(id, `notice_templates_${key.charCodeAt(0) % 64}`);
      keys.push(key);
    }
  }
  for (const status of notice_status.message.split('\n')) assert.ok(Object.hasOwn(LANGS.de, status), status);
  const english = Object.keys(LANGS.de).sort();
  assert.equal(keys.length, english.length, 'regenerate with node tools/build/notice-vocabulary.js');
  assert.deepEqual(keys.sort(), english);
});

test('the native vocabulary escapes literal dollars and rejects ambiguous line boundaries', () => {
  const { noticeVocabulary } = require('../../tools/build/notice-vocabulary.js');
  const key = 'Cost: $10 or $$credit$';
  assert.equal(noticeVocabulary([key]).notice_templates_3.message, 'Cost: $$10 or $$$$credit$$');
  for (const invalid of ['', 'one\ntwo', 'one\rtwo', 'one\u2028two', 'one\u2029two']) {
    assert.throws(() => noticeVocabulary([invalid]), /nonempty line/);
  }
});

test('no catalogue lists the same English key twice', () => {
  for (const f of files) {
    const keys = [...read(`i18n/${f}`).matchAll(/^\s*(['"])((?:(?!\1)[^\\]|\\.)+)\1\s*:/gm)].map((m) => m[2].replace(/\\(.)/g, '$1'));
    const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
    assert.deepEqual(dup, [], `${f} repeats ${dup.join(', ')}`);
  }
});

test('widget labels distinguish the 4.0 GPA from an ordinary grade average', () => {
  for (const cat of Object.values(LANGS)) {
    assert.match(cat['GPA (4.0 scale)'], /GPA/);
    assert.match(cat['Grades — shows your grades and GPA, on this device only.'], /GPA/);
  }
  assert.equal(LANGS.nl['Today’s to-dos by time'], 'Taken van vandaag, gesorteerd op tijd');
  assert.match(LANGS.nl['Only this key can update the widgets you share; keep a backup of it.'], /alleen/);
});
