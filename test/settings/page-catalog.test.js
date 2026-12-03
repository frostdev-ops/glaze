// Settings and the popup load only the browser's language catalogue (i18n/<lang>.js), none in English, and run their own
// scripts once it is in (core/i18n-boot.js): a page in German never draws a word in English first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');
const CODES = ['de', 'es', 'fr', 'nl', 'pt-BR'];

// The page in a VM: core/i18n.js, then the boot tag, in the head (no `then`) and at the end of the body (with it), as the pages
// hold them. → what the boot put in the head and the body, in order, and the pending mark on <html>.
const page = (lang, { loaded = [], document = {} } = {}) => {
  const head = [], body = [], root = { dataset: {} };
  const context = vm.createContext({
    chrome: { i18n: { getUILanguage: () => lang } }, GZ_LANGS: Object.fromEntries(loaded.map((c) => [c, {}])), NodeFilter: { SHOW_TEXT: 4 },
    document: { currentScript: null, documentElement: root, createElement: () => ({}), head: { append: (s) => head.push(s) }, body: { append: (s) => body.push(s) }, ...document },
  });
  vm.runInContext(read('core/i18n.js'), context);
  const tag = (then) => { context.document.currentScript = { dataset: then ? { then } : {} }; vm.runInContext(read('core/i18n-boot.js'), context); };
  return { head, body, root, context, tag, srcs: (list) => list.map((s) => s.src), pending: () => 'i18nPending' in root.dataset };
};
const boot = (lang, { then = 'settings/popup.js', ...o } = {}) => { const p = page(lang, o); p.tag(); p.tag(then); return p; };

test('English paints at once: nothing is marked pending, whatever the head and the end of the body hold', () => {
  for (const lang of ['en-US', 'en-GB', 'ja', '']) {
    const p = page(lang);
    p.tag();
    assert.equal(p.pending(), false, `${lang}: no mark after the head's tag`);
    p.tag('settings/popup.js');
    assert.equal(p.pending(), false, lang);
    assert.deepEqual(p.head, [], lang);
  }
  for (const f of ['options.html', 'popup.html']) assert.ok(!/data-i18n-pending/.test(read(f)), `${f}: the page is not marked in its markup`);
});

test('a language with a catalogue is marked pending from the head, before any paint, and the catalogue is asked for once', () => {
  const p = page('de-DE');
  p.tag();
  assert.equal(p.pending(), true, 'marked by the head\'s tag');
  assert.deepEqual(p.srcs(p.head), ['i18n/de.js'], 'asked for at once, not when the body ends');
  p.tag('settings/options.js planner/notes.js');
  assert.deepEqual(p.srcs(p.head), ['i18n/de.js'], 'the end of the body does not ask again');
  assert.deepEqual(p.body, [], 'nothing of the page runs before the catalogue is in');
  p.head[0].onload();
  assert.deepEqual(p.srcs(p.body), ['settings/options.js', 'planner/notes.js']);
  assert.ok(p.body.every((s) => s.async === false), 'in order, not as each arrives');
});

test('a catalogue that arrives before the end of the body lets the page run at once, and one that never does lets it run anyway', () => {
  const early = page('fr');
  early.tag();
  early.head[0].onload();
  early.tag('settings/popup.js');
  assert.deepEqual(early.srcs(early.body), ['settings/popup.js']);
  const failed = page('fr');
  failed.tag();
  failed.head[0].onerror();
  failed.tag('settings/popup.js');
  assert.deepEqual(failed.srcs(failed.head), ['i18n/fr.js'], 'not asked for again');
  assert.deepEqual(failed.srcs(failed.body), ['settings/popup.js']);
  const late = page('fr');
  late.tag(); late.tag('settings/popup.js');
  late.head[0].onerror();
  assert.deepEqual(late.srcs(late.body), ['settings/popup.js']);
});

test('the end of the body alone does the whole job, and a catalogue already in is not loaded again', () => {
  const alone = page('nl');
  alone.tag('settings/popup.js');
  assert.deepEqual(alone.srcs(alone.head), ['i18n/nl.js']);
  assert.deepEqual(alone.body, []);
  alone.head[0].onload();
  assert.deepEqual(alone.srcs(alone.body), ['settings/popup.js']);
  const there = boot('es-MX', { loaded: ['es'] });
  assert.deepEqual(there.head, []);
  assert.equal(there.pending(), false, 'nothing to wait for');
  assert.deepEqual(there.srcs(there.body), ['settings/popup.js']);
});

test('the page\'s scripts are put in the body when there is one, the page otherwise', () => {
  const root = { dataset: {}, appended: [] };
  const p = page('en', { document: { body: null, documentElement: Object.assign(root, { append: (s) => root.appended.push(s) }) } });
  p.tag('settings/popup.js');
  assert.deepEqual(root.appended.map((s) => s.src), ['settings/popup.js']);
});

test('a page in German stays unseen until it is translated or has fallen back to English', () => {
  assert.match(read('core/ui.css'), /html\[data-i18n-pending\] body\s*\{\s*visibility:\s*hidden;/);
  for (const available of [true, false]) {
    const label = { data: 'Apply', parentElement: { closest: () => null } };
    const nodes = [label];
    const p = page('de', { document: { title: 'Apply', body: { append() {}, querySelectorAll: () => [] }, createTreeWalker: () => ({ nextNode: () => nodes.shift() }) } });
    p.tag();
    assert.equal(p.pending(), true, 'unseen while the catalogue loads');
    if (available) vm.runInContext(read(p.head[0].src), p.context);
    p.head[0][available ? 'onload' : 'onerror']();
    assert.equal(p.pending(), true, 'and until the entry script translates the page');
    vm.runInContext('GZ_I18N.page()', p.context);
    assert.equal(label.data, available ? 'Anwenden' : 'Apply');
    assert.equal(p.root.lang, available ? 'de' : 'en');
    assert.equal(p.pending(), false, 'the translated or fallback page is seen');
  }
});

test('a one-use Notes offer reaches Sharing even if its script is still loading when the worker replies', async () => {
  const source = read('settings/options.js');
  const action = source.slice(source.indexOf("  if (!embedded) chrome.runtime.sendMessage({ type: 'glaze:settings-action'"), source.indexOf('// ---- Look rotation'));
  for (const sharingLoaded of [false, true]) {
    const offered = [], routes = [], listeners = [];
    const note = { kind: 'notes', key: 'course', note: 'n1' };
    const receive = (a) => offered.push(a);
    const context = vm.createContext({ embedded: false, editor: { show: (route) => routes.push(route) },
      chrome: { runtime: { sendMessage: async () => ({ action: note }) } },
      addEventListener(type, fn, options) { assert.equal(type, 'load'); assert.equal(options.once, true); listeners.push(fn); },
    });
    if (sharingLoaded) context.GZ_SESSION_OFFER = receive;
    await vm.runInContext(action, context);
    assert.deepEqual(routes, ['sharing/sessions']);
    if (sharingLoaded) assert.deepEqual(offered, [note]);
    context.GZ_SESSION_OFFER = receive;
    for (const listener of listeners) listener();
    assert.deepEqual(offered, [note], 'the worker consumes this note when it replies');
  }
});

test('each language loads its own catalogue, a region the language\'s', () => {
  for (const [tag, code] of [['de', 'de'], ['es-419', 'es'], ['fr-CA', 'fr'], ['nl-BE', 'nl'], ['pt-PT', 'pt-BR'], ['pt-BR', 'pt-BR']]) {
    assert.deepEqual(boot(tag).head.map((s) => s.src), [`i18n/${code}.js`], tag);
  }
});

test('popup.html and options.html hold no catalogue tag: the head starts the language, their own scripts run through the boot at the end, in their order', () => {
  for (const [page, then] of [['popup.html', 'settings/popup.js'], ['options.html', 'settings/options.js planner/notes.js sharing/sessions-ui.js']]) {
    const html = read(page), head = html.slice(0, html.indexOf('</head>')), tags = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    for (const code of CODES) assert.ok(!html.includes(`i18n/${code}.js`), `${page}: i18n/${code}.js loads on demand`);
    assert.equal(tags.at(-1), `<script src="core/i18n-boot.js" data-then="${then}">`, page);
    assert.equal(tags.filter((t) => t === '<script src="core/i18n.js">').length, 1, `${page}: core/i18n.js once`);
    const inHead = [...head.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    assert.deepEqual(inHead, ['<script src="diagnostics/capture.js">', '<script src="core/i18n.js">', '<script src="core/i18n-boot.js">'], `${page}: the head's scripts: Glaze's error log first, the library, then the boot that starts the language before the body is parsed`);
    for (const file of then.split(' ')) assert.ok(!html.includes(`<script src="${file}"></script>`), `${page}: ${file} comes from the boot`);
    assert.ok(fs.existsSync(path.join(__dirname, '../../extension', 'core/i18n-boot.js')));
  }
});
