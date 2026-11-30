// GZ_CTABS.seat: the worker's proof that a frame is one of the page's own course tabs (background/background.js ctabFrame).
// The frame's document marks the element holding it; only an element this copy of Glaze made and holds answers, with its
// course, and the mark goes either way. The whole of navigation/page/coursetabs.js over a stand-in Ultra page.
const test = require('node:test');
const assert = require('node:assert/strict');
const { page, glaze, settle, origin, L } = require('../helpers/coursetabs-page.cjs');

const course = '_53708_1', mark = 'a'.repeat(32), attr = `data-gz-seat-${mark}`;
const opened = async () => {
  const p = page(), local = { [L.storeKey(origin, '_9_1')]: { tabs: [{ cid: course, at: 1 }] } };
  const g = glaze(p, local);
  g.api.sync(true);
  await settle();
  g.api.bar.visit(course);
  await settle();
  const el = p.doc.querySelectorAll('iframe').find((e) => e.name === `gz-ctab:${course}`);
  assert.ok(el, 'the course tab\'s frame');
  return { p, g, el };
};

test('a course tab\'s own frame, marked from inside, answers with its course, and the mark goes', async () => {
  const { g, el } = await opened();
  el.setAttribute(attr, '');
  assert.equal(g.api.seat(mark), course);
  assert.equal(el.hasAttribute(attr), false);
  assert.equal(g.api.seat(mark), '', 'a mark proves once');
});

test('an element the page made, named and placed as a course tab, is none of Glaze\'s', async () => {
  const { p, g, el } = await opened();
  const fake = p.doc.createElement('iframe');
  fake.name = `gz-ctab:${course}`;
  el.parentElement.append(fake);
  fake.setAttribute(attr, '');
  assert.equal(g.api.seat(mark), '');
  assert.equal(fake.hasAttribute(attr), false, 'the mark goes from it too');
});

test('no answer for a malformed mark, nor from a copy of Glaze inside a course tab', async () => {
  const { g, el } = await opened();
  el.setAttribute('data-gz-seat-x', '');
  assert.equal(g.api.seat('x'), '');
  const p = page(), framed = glaze(p, {}, (c) => { c.GZ_CTX = { ...c.GZ_CTX, tabFrame: course }; c.top = {}; c.parent = c.top; });
  assert.equal(typeof framed.api.seat, 'function');
  assert.equal(framed.api.seat(mark), '');
});
