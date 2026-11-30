// GZ_CTABS.seat(course): the worker's proof that a frame is one of the page's own course tabs (background/background.js
// ctabFrame): the frames this copy of Glaze made and still holds for that course, by runtime frame id where the browser
// names one, else by content.js's document id. The whole of navigation/page/coursetabs.js over a stand-in Ultra page.
const test = require('node:test');
const assert = require('node:assert/strict');
const { page, glaze, settle, origin, L } = require('../helpers/coursetabs-page.cjs');

const course = '_53708_1';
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

test('a held course frame is identified by its runtime frame id or its isolated document', async () => {
  const { g, el } = await opened();
  el.contentWindow.__gzDoc = 'first';
  assert.deepEqual([...g.api.seat(course)], ['first']);
  el.contentWindow = { __gzDoc: 'replacement' };
  assert.deepEqual([...g.api.seat(course)], ['replacement']);
  g.chrome.runtime.getFrameId = (win) => win === el.contentWindow ? 24 : -1;
  assert.deepEqual([...g.api.seat(course)], [24]);
  el.name = 'gz-ctab:_99_1';
  assert.deepEqual([...g.api.seat('_99_1')], [], 'a rename cannot change which course owns it');
  assert.deepEqual([...g.api.seat(course)], []);
});

test('an element the page made, named and placed as a course tab, is none of Glaze\'s', async () => {
  const { p, g, el } = await opened();
  el.contentWindow.__gzDoc = 'owned';
  const fake = p.doc.createElement('iframe');
  fake.name = el.name;
  fake.contentWindow.__gzDoc = 'unowned';
  el.parentElement.append(fake);
  assert.deepEqual([...g.api.seat(course)], ['owned']);
  el.remove();
  assert.deepEqual([...g.api.seat(course)], [], 'the owned element is gone');
});

test('no seats for a malformed course or from a copy of Glaze inside a course tab', async () => {
  const { g } = await opened();
  assert.deepEqual([...g.api.seat('standby')], []);
  const p = page(), framed = glaze(p, {}, (c) => { c.GZ_CTX = { ...c.GZ_CTX, tabFrame: course }; c.top = {}; c.parent = c.top; });
  assert.deepEqual([...framed.api.seat(course)], []);
});
