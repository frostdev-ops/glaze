// Settings and the popup load only the browser's language catalogue (i18n/<lang>.js), none in English, and run their own
// scripts once it is in (core/i18n-boot.js): a page in German never draws a word in English first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');
const CODES = ['de', 'es', 'fr', 'nl', 'pt-BR'];

// The page in a VM: core/i18n.js, then the boot tag with `then`. → what it put in the head and the body, in order.
const boot = (lang, { loaded = [], then = 'settings/popup.js', document = {} } = {}) => {
  const head = [], body = [];
  const context = vm.createContext({
    chrome: { i18n: { getUILanguage: () => lang } }, GZ_LANGS: Object.fromEntries(loaded.map((c) => [c, {}])),
    document: { currentScript: { dataset: { then } }, createElement: () => ({}), head: { append: (s) => head.push(s) }, body: { append: (s) => body.push(s) }, ...document },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  vm.runInContext(read('core/i18n.js'), context);
  vm.runInContext(read('core/i18n-boot.js'), context);
  return { head, body, context, srcs: (list) => list.map((s) => s.src) };
};

test('the static English controls stay hidden until the page translates them or selects its fallback', () => {
  for (const page of ['options.html', 'popup.html']) {
    assert.match(read(page), /<html\b[^>]*\bdata-i18n-pending\b[^>]*>/, page);
    assert.match(read(page), /href="core\/ui\.css"/);
  }
  assert.match(read('core/ui.css'), /html\[data-i18n-pending\] body\s*\{\s*visibility:\s*hidden;/);
  for (const available of [true, false]) {
    const root = { dataset: { i18nPending: '' } };
    const label = { data: 'Apply', parentElement: { closest: () => null } };
    const doc = { documentElement: root, title: 'Apply', body: { append() {}, querySelectorAll: () => [] },
      createTreeWalker() { const nodes = [label]; return { nextNode: () => nodes.shift() }; } };
    const b = boot('de', { document: doc });
    if (available) vm.runInContext(read(b.head[0].src), b.context);
    b.head[0][available ? 'onload' : 'onerror']();
    assert.ok('i18nPending' in root.dataset, 'the entry script has not translated the page yet');
    vm.runInContext('GZ_I18N.page()', b.context);
    assert.equal(label.data, available ? 'Anwenden' : 'Apply');
    assert.equal(root.lang, available ? 'de' : 'en');
    assert.ok(!('i18nPending' in root.dataset), 'the translated or fallback controls are visible');
  }
});

test('in German the page waits for de.js, then runs its scripts in their order', () => {
  const b = boot('de-DE', { then: 'settings/options.js planner/notes.js' });
  assert.deepEqual(b.srcs(b.head), ['i18n/de.js']);
  assert.deepEqual(b.body, [], 'nothing of the page runs before the catalogue is in');
  b.head[0].onload();
  assert.deepEqual(b.srcs(b.body), ['settings/options.js', 'planner/notes.js']);
  assert.ok(b.body.every((s) => s.async === false), 'in order, not as each arrives');
});

test('a catalogue that fails to load does not keep the page from running', () => {
  const b = boot('fr');
  b.head[0].onerror();
  assert.deepEqual(b.srcs(b.body), ['settings/popup.js']);
});

test('English loads no catalogue and a language Glaze lacks loads none', () => {
  for (const lang of ['en-US', 'en', 'ja', '']) {
    const b = boot(lang);
    assert.deepEqual(b.head, [], lang);
    assert.deepEqual(b.srcs(b.body), ['settings/popup.js'], lang);
  }
});

test('a catalogue already in is not loaded again', () => {
  const b = boot('es-MX', { loaded: ['es'] });
  assert.deepEqual(b.head, []);
  assert.deepEqual(b.srcs(b.body), ['settings/popup.js']);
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

test('popup.html and options.html hold no catalogue tag: their own scripts run through the boot, last, in their order', () => {
  for (const [page, then] of [['popup.html', 'settings/popup.js'], ['options.html', 'settings/options.js planner/notes.js sharing/sessions-ui.js']]) {
    const html = read(page), tags = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    for (const code of CODES) assert.ok(!html.includes(`i18n/${code}.js`), `${page}: i18n/${code}.js loads on demand`);
    assert.equal(tags.at(-1), `<script src="core/i18n-boot.js" data-then="${then}">`, page);
    assert.ok(tags.indexOf('<script src="core/i18n.js">') > -1 && tags.indexOf('<script src="core/i18n.js">') < tags.length - 1, `${page}: after core/i18n.js`);
    for (const file of then.split(' ')) assert.ok(!html.includes(`<script src="${file}"></script>`), `${page}: ${file} comes from the boot`);
    assert.ok(fs.existsSync(path.join(__dirname, '../../extension', 'core/i18n-boot.js')));
  }
});
