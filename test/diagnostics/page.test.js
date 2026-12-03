// What diagnostics/page.js reads of a school page: Glaze's marks and parts, its own frames, and an outline with no text.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../extension/diagnostics/page.js');

const node = (tagName, { id = '', cls = [], attrs = {}, src, kids = [], text = '' } = {}) => ({
  tagName, id, src, textContent: text, children: kids, classList: cls,
  getAttribute: (a) => attrs[a] ?? null, getAttributeNames: () => Object.keys(attrs),
});
const all = (n) => [n, ...n.children.flatMap(all)];

test('the outline is tags, ids, classes and roles, never text, scripts or an svg\'s insides', () => {
  const body = node('BODY', { kids: [
    node('DIV', { id: 'gz-root', cls: ['gz-w', 'card'], attrs: { role: 'region' }, text: 'Organic Chemistry', kids: [node('SPAN', { text: 'Grade 87' })] }),
    node('SCRIPT', { text: 'var secret' }),
    node('svg', { kids: [node('path')] }),
  ] });
  const o = P.outline(body);
  assert.deepEqual(o.tree, ['body', '', '', '', [['div', 'gz-root', 'gz-w card', 'region', [['span', '', '', '', []]]], ['svg', '', '', '', []]]]);
  assert.ok(!JSON.stringify(o).includes('Organic') && !JSON.stringify(o).includes('87') && !JSON.stringify(o).includes('secret'));
});

test('Glaze\'s marks, parts and frames on the page, counted', () => {
  globalThis.chrome = { runtime: { getURL: (file) => 'chrome-extension://abc/' + file } };
  globalThis.location = { href: 'https://x.instructure.com/courses/1' };
  try {
    const root = node('HTML', { attrs: { 'data-gz-dark': '', lang: 'en' }, kids: [
      node('NAV', { id: 'gz-navbar-main', attrs: { 'data-gz-navbar': '1' } }),
      node('DIV', { cls: ['gz-w-tile', 'other'], attrs: { 'data-gz-navbar': '' } }),
      node('IFRAME', { src: 'chrome-extension://abc/writer.html?pass=1' }),
      node('IFRAME', { src: 'chrome-extension://other/writer.html' }),
      node('IFRAME', { src: 'https://lti.example/tool' }),
    ] });
    const doc = { documentElement: root, querySelectorAll: () => all(root) };
    assert.deepEqual(P.glaze(doc), { marks: { 'data-gz-dark': 1, 'data-gz-navbar': 2 }, parts: { 'gz-navbar': 1, 'gz-w': 1 }, frames: { 'writer.html': 1 }, root: ['data-gz-dark'] });
  } finally { delete globalThis.location; delete globalThis.chrome; }
});


test('page metadata keeps student identifiers out of the outline, marks and extension frame names', () => {
  const privateName = 'personal-lab-journal';
  const root = node('BODY', { attrs: { ['data-gz-' + privateName]: '' }, kids: [
    node('CUSTOM-' + privateName.toUpperCase(), { id: 'Personal Lab Journal', cls: ['personal.lab@journal', '1personal', 'p'.repeat(49), 'gz-card-personal-lab-journal', privateName], attrs: { role: privateName } }),
    node('SECTION', { id: 'JaneDoe23', cls: ['team-JaneDoe', 'LabJournal'] }),
    node('IFRAME', { src: 'chrome-extension://other/' + privateName + '.html' }),
  ] });
  const doc = { documentElement: root, querySelectorAll: () => all(root) };
  assert.doesNotMatch(JSON.stringify([P.outline(root), P.glaze(doc)]), /personal|ppp|JaneDoe|LabJournal/i);
});

test('the outline keeps ids and classes that look like code, each run of digits as #', () => {
  const body = node('BODY', { kids: [
    node('DIV', { id: 'course-_29341_1', cls: ['base-grades-course-tile', 'ng-scope', 'col_12', 'card__384_1', 'x'.repeat(48), 'y'.repeat(49), 'é-class', 'a b'] }),
  ] });
  assert.deepEqual(P.outline(body).tree[4][0].slice(1, 3), ['course-_#_#', 'base-grades-course-tile ng-scope col_# card__#_#']);
});


test('outline cut reports depth truncation and counts only exported nodes', () => {
  let body = node('DIV');
  for (let i = 0; i < 50; i++) body = node('DIV', { kids: [body] });
  assert.equal(P.outline(body).cut, true);
  assert.equal(P.outline(node('BODY', { kids: [node('SCRIPT'), node('P')] })).nodes, 2);
});


test('a form control named id cannot interrupt layout collection', () => {
  const root = node('HTML', { kids: [node('FORM', { id: node('INPUT') })] });
  assert.deepEqual(P.glaze({ documentElement: root, querySelectorAll: () => all(root) }).parts, {});
  assert.equal(P.outline(root).tree[4][0][0], 'form');
});

test('read() carries the features\' state registered in this frame', () => {
  globalThis.chrome = { runtime: { getURL: (file) => 'chrome-extension://abc/' + file } };
  globalThis.location = { href: 'https://x.instructure.com/courses/1' };
  const root = node('HTML', { kids: [node('BODY')] });
  Object.assign(globalThis, { window: {}, innerWidth: 800, innerHeight: 600, matchMedia: () => ({ matches: false }),
    document: { documentElement: root, body: root.children[0], querySelectorAll: () => all(root) }, GZ_DIAG: { states: () => ({ coursetabs: { frames: [] } }) } });
  globalThis.window.top = globalThis.window;
  try {
    assert.deepEqual(P.read(false).state, { coursetabs: { frames: [] } });
    delete globalThis.GZ_DIAG;
    assert.equal(P.read(false).state, undefined, 'no capture, no state');
  } finally { for (const k of ['location', 'chrome', 'window', 'innerWidth', 'innerHeight', 'matchMedia', 'document', 'GZ_DIAG']) delete globalThis[k]; }
});

test('reinjecting the report reader replaces a previously loaded outline policy', () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const root = node('DIV', { id: 'JaneDoe', cls: ['ng-scope'] });
  const ctx = vm.createContext({ GZ_DIAG_PAGE: { outline: el => ({ tree: [el.tagName, el.id] }) } });
  vm.runInContext(fs.readFileSync(require.resolve('../../extension/diagnostics/page.js'), 'utf8'), ctx);
  const tree = ctx.GZ_DIAG_PAGE.outline(root).tree;
  assert.equal(tree[1], '');
  assert.equal(tree[2], 'ng-scope');
});
