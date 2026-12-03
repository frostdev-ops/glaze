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
  globalThis.location = { href: 'https://x.instructure.com/courses/1' };
  try {
    const root = node('HTML', { attrs: { 'data-gz-dark': '', lang: 'en' }, kids: [
      node('NAV', { id: 'gz-navbar-main', attrs: { 'data-gz-navbar': '1' } }),
      node('DIV', { cls: ['gz-w-tile', 'other'], attrs: { 'data-gz-navbar': '' } }),
      node('IFRAME', { src: 'chrome-extension://abc/writer.html?pass=1' }),
      node('IFRAME', { src: 'https://lti.example/tool' }),
    ] });
    const doc = { documentElement: root, querySelectorAll: () => all(root) };
    assert.deepEqual(P.glaze(doc), { marks: { 'data-gz-dark': 1, 'data-gz-navbar': 2 }, parts: { 'gz-navbar': 1, 'gz-w': 1 }, frames: { 'writer.html': 1 }, root: ['data-gz-dark'] });
  } finally { delete globalThis.location; }
});
