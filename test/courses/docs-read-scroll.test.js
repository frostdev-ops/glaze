// A document's reading bar (courses/page/docs.js) follows its scroll once a frame: each measure reads the scroller's
// layout, and scroll events can come several times a frame from every scroller on the page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../extension/courses/page/docs.js'), 'utf8');

test("the reading bar is measured once a frame, not in each scroll event", () => {
  const start = source.indexOf('  const onRead = () => {'), end = source.indexOf('  const setFocus = ', start);
  assert.ok(start > 0 && end > start);
  const frames = [], set = [];
  const sc = { scrollTop: 0, scrollHeight: 2000, clientHeight: 500 };
  const c = vm.createContext({ readBar: {}, ultra: true, focusAt: { parentElement: sc }, document: { scrollingElement: sc }, getComputedStyle: () => ({}),
    setVar: (k, v) => set.push([k, v]), GZ_PAGE: { readShare: (t, h, c) => t / (h - c) },
    requestAnimationFrame: (f) => frames.push(f), cancelAnimationFrame() {} });
  const onScroll = vm.runInContext(`${source.slice(start, end)}\nonScroll;`, c);
  sc.scrollTop = 300; onScroll(); onScroll(); onScroll();
  assert.equal(set.length, 0, 'not in the scroll event');
  assert.equal(frames.length, 1, 'one frame asked for');
  frames.shift()();
  assert.deepEqual(set, [['--gz-read', 0.2]]);
  onScroll(); assert.equal(frames.length, 1, 'the next scroll asks for the next frame');
  c.focusAt.parentElement = null; // Ultra removed its document before the queued paint.
  frames.shift()();
  assert.equal(set.length, 1, 'the detached document has no scroller to measure');
  assert.match(source, /document\.addEventListener\('scroll', onScroll, \{ capture: true, passive: true \}\)/);
});
