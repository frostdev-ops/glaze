// What Writer tells a diagnostic report (GZ_DIAG.state 'writer' and 'writerSubmit', docs/diagnostics.md): each box's
// kind, mode and frame state, and the last submit's end; never what the student wrote, the page's names or addresses.
const test = require('node:test');
const assert = require('node:assert/strict');
const content = require('../helpers/writer-content.cjs');
const submitPage = require('../helpers/writer-submit-page.cjs');

const snap = (diag, k) => JSON.parse(JSON.stringify(diag.states.get(k)()));
const clean = (s, words) => { const j = JSON.stringify(s); for (const w of words) assert.ok(!j.includes(w), `${w} stays out`); };

test('writer: each box by kind and mode, its frame ready and what it holds unsent, never the text', async () => {
  const c = content();
  await c.start();
  c.emit({ type: 'change', html: '<p>My seeded essay sentence</p>', text: 'My seeded essay sentence' });
  const s = snap(c.diag, 'writer');
  assert.equal(s.on, true);
  assert.equal(s.site, 'ultra');
  assert.equal(s.gaveBack, 0);
  assert.equal(s.boxes.length, c.doc.querySelectorAll('iframe.gz-writer').length);
  for (const b of s.boxes) {
    assert.ok(/^[a-z]+$/.test(b.kind) && /^[a-z]+$/.test(b.mode), JSON.stringify(b));
    assert.deepEqual([b.frame, b.ready, b.reopens], [true, true, 0]);
  }
  clean(s, ['seeded essay', '_101_1', '_9_1', 'school.blackboard.com', 'chrome-extension']);
});

test('writer: a box the worker refused a pass goes back to the site\'s editor, counted and logged with why', async () => {
  const c = content();
  c.ctx.chrome.runtime.sendMessage = async () => ({ ok: false });
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  await c.boot(c.doc.querySelector('iframe.gz-writer'));
  await new Promise(setImmediate);
  assert.equal(snap(c.diag, 'writer').gaveBack, 1);
  const warn = c.diag.logs.find(([l, m]) => l === 'warn' && m.startsWith('Writer:'));
  assert.ok(warn && warn[1].includes('(refused, reopened 0)'), JSON.stringify(c.diag.logs));
});

test('writerSubmit: idle at first, then the last run\'s end and its code, logged; no file name or text', async () => {
  const p = submitPage();
  assert.deepEqual(snap(p.diag, 'writerSubmit'), { running: false, armed: 1, giving: false, last: null });
  await p.go({ key: 'another|paper' });
  const s = snap(p.diag, 'writerSubmit');
  assert.equal(s.running, false);
  assert.deepEqual({ ok: s.last.ok, error: s.last.error }, { ok: false, error: 'page' });
  assert.ok(p.diag.logs.some(([l, m]) => l === 'warn' && m === 'Writer submit: stopped before Submit (page)'));
  clean(s, ['Rivera', '_900_1']);
});

test('writer stops pulling boxes once the twenty report slots are full', async () => {
  const c = content();
  await c.start();
  // Model a discussion with many open editors and count the iterator reads made by the report alone.
  const maps = require('node:vm').runInContext('Map.prototype', c.ctx);
  const values = maps.values;
  let visited = 0;
  maps.values = function* () {
    for (const box of values.call(this)) {
      for (let copy = 0; copy < 100; copy++) {
        visited++;
        yield box;
      }
    }
  };
  const s = snap(c.diag, 'writer');
  assert.equal(s.boxes.length, 20);
  assert.equal(visited, 20);
  assert.ok(Buffer.byteLength(JSON.stringify(s)) < 32768);
});

test('a retained draft in the recovery textarea is neither a live frame nor a handback', async () => {
  const c = content({ helper: 'fail' });
  await c.start();
  const b = c.native();
  c.emit({ type: 'change', html: '<p>Private draft</p>', text: 'Private draft' });
  c.ctx.chrome.runtime.sendMessage = async () => ({ ok: false });
  b.root.previousElementSibling.dispatchEvent({ type: 'load' });
  await new Promise(setImmediate);
  await c.boot(b.root.previousElementSibling);
  assert.equal(c.doc.querySelector('[data-gz-writer-recovery]').value, 'Private draft');
  assert.equal(b.root.style.display, 'none');
  const s = snap(c.diag, 'writer');
  assert.deepEqual([s.boxes.find((box) => box.kind === b.kind).frame, s.gaveBack], [false, 0]);
  assert.ok(c.diag.logs.some(([, m]) => m.includes('recovery editor (refused, reopened 1)')));
  clean([s, c.diag.logs], ['Private draft']);
});

test('Writer counts a requested handback once the native editor has the draft', async () => {
  const c = content({ helper: 'fail' });
  await c.start();
  const b = c.native();
  c.emit({ type: 'change', html: '<p>My draft</p>', text: 'My draft' });
  c.emit({ type: 'native' });
  assert.equal(b.root.style.display, 'none');
  assert.equal(snap(c.diag, 'writer').gaveBack, 0);
  c.helper('ok');
  c.emit({ type: 'native' });
  assert.equal(b.editor.textContent, 'My draft');
  assert.equal(snap(c.diag, 'writer').gaveBack, 1);
});

test('an unclassified attempt reports the exact kind sent to the worker, even with a private query', async () => {
  const c = content({ pathname: '/ultra/courses/_101_1/assessment/_8_1/attempt/_31_1' });
  c.location.search = '?session=private|account';
  await c.start();
  const sent = c.messages.find((message) => message.type === 'glaze:attempt-kind');
  assert.equal(sent.kind, 'unknown');
  const s = snap(c.diag, 'writer');
  assert.equal(s.attempt, sent.kind);
  clean(s, ['private', 'account', 'school.blackboard.com', '_31_1']);
});

test('writerSubmit releases its armed count when Writer drops the last paper', async () => {
  const c = content({ fixture: 'attempt' });
  const submit = require.resolve('../../extension/writer/page/writer-submit.js');
  require('node:vm').runInContext(require('node:fs').readFileSync(submit, 'utf8'), c.ctx);
  await c.start();
  c.emit({ type: 'submit:arm' });
  await new Promise(setImmediate);
  assert.equal(snap(c.diag, 'writerSubmit').armed, 1);
  c.ctx.GZ_WRITER.drop();
  assert.equal(snap(c.diag, 'writer').boxes.length, 0);
  assert.equal(snap(c.diag, 'writerSubmit').armed, 0);
});
