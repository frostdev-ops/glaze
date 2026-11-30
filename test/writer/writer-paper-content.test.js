// Glaze Writer's content side with an assignment's paper (writer/page/writer.js, paper mode). Full (Settings → Writer → Full
// writer): the frame is a page of its own, nothing it says is written into Ultra's editor or draft backup, Focus fills the
// window, and the assignment's context builder is asked once the frame is up. Compact (the default): the frame grows with
// its box, the paper's projection goes into Ultra's editor (never the draft backup), a switch resizes it and keeps the
// caret's line on screen, a sheet takes the paper's height, and Ultra's Submit sends the last edit first.
const test = require('node:test');
const assert = require('node:assert/strict');
const content = require('../helpers/writer-content.cjs');

const paper = async (full = true) => {
  const c = content({ fixture: 'attempt', writer: { full } });
  c.location.pathname = '/ultra/courses/_101_1/assessment/_7_1/attempt/create';
  const sent = [];
  c.ctx.GZ_WRITER_CONTEXT_ASSIGNMENT = { send: async (X, box, alive) => { sent.push({ box, alive: alive() }); } };
  await c.start();
  await new Promise(setImmediate);
  return { c, sent, box: c.native(), frame: c.native().root.previousElementSibling };
};

test('an assignment mounts in paper mode, as tall as the window allows, and asks for its context', async () => {
  const { c, sent, frame } = await paper();
  assert.equal(frame.getAttribute('data-gz-writer-frame'), 'assignment');
  assert.equal(c.ports[0].sent[0].mode, 'paper');
  assert.match(frame.style.cssText, /height:\s*max\(640px, calc\(100vh - 120px\)\)/);
  c.emit({ type: 'height', px: 200 });
  assert.match(frame.style.cssText, /max\(640px/, 'its own height reports don\'t shrink it');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].alive, true);
});

test('a paper never goes into Ultra\'s editor or draft backup', async () => {
  const { c, box } = await paper();
  const before = box.editor.innerHTML;
  c.emit({ type: 'change', html: '<p>Alex Rivera</p><p>A whole paper.</p>', text: 'Alex Rivera\nA whole paper.', words: 5, delta: null });
  c.tick(1000);
  assert.equal(box.editor.innerHTML, before);
  assert.equal(c.sets.length, 0, 'no page-world write');
  assert.equal(c.kept.length, 0, 'no draft copy');
  c.mutate(box.editor);
  assert.ok(!c.ports[0].sent.some((m) => m.type === 'html'), 'Ultra\'s editor changing doesn\'t overwrite the paper');
});

test('Focus: the frame fills the window over a dim until the frame ends it', async () => {
  const { c, frame } = await paper();
  const was = frame.style.cssText;
  c.emit({ type: 'focus-mode', on: true });
  assert.match(frame.style.cssText, /position:\s*fixed/);
  assert.match(frame.style.cssText, /z-index:\s*2147483647/);
  const dim = c.doc.body.children.at(-1);
  assert.match(dim.style.cssText, /position:\s*fixed/);
  c.emit({ type: 'focus-mode', on: false });
  assert.equal(frame.style.cssText, was);
  assert.ok(!dim.isConnected);
});

test('the submit sheet lifts the frame to the window and gives its place back', async () => {
  const { c, frame } = await paper();
  const was = frame.style.cssText, hidden = () => [...frame.parentNode.children].filter((e) => e.getAttribute('aria-hidden') === 'true').length, none = hidden();
  c.emit({ type: 'lift', on: true });
  assert.match(frame.style.cssText, /position:\s*fixed/);
  assert.match(frame.style.cssText, /z-index:\s*2147483647/);
  const hold = frame.previousElementSibling;
  assert.ok(hold && hold !== frame.nextElementSibling && hold.style.cssText.includes('margin:-3px'), 'a hold keeps its place in the page');
  c.emit({ type: 'lift', on: true });
  assert.equal(hidden(), none + 1, 'asked twice, one hold');
  c.emit({ type: 'lift', on: false });
  assert.equal(frame.style.cssText, was);
  assert.ok(!hold.isConnected && hidden() === none);
});

test('the submit sheet leaves Focus\'s window alone and a compact box asks for none', async () => {
  const { c, frame } = await paper();
  c.emit({ type: 'focus-mode', on: true });
  const focused = frame.style.cssText;
  c.emit({ type: 'lift', on: true });
  assert.equal(frame.style.cssText, focused, 'in Focus the frame already fills the window');
  c.emit({ type: 'lift', on: false });
  assert.equal(frame.style.cssText, focused, 'and Focus keeps it');
  const compact = await paper(false);
  const was = compact.frame.style.cssText;
  compact.c.emit({ type: 'lift', on: true });
  assert.equal(compact.frame.style.cssText, was);
});

test('the full paper and its placeholder follow the same height when the viewport resizes', async () => {
  const { c, frame } = await paper();
  frame.box = { height: 880 }; // 1000px viewport at open
  const responsive = height(frame);
  c.emit({ type: 'lift', on: true });
  assert.equal(height(frame.previousElementSibling), responsive, 'the slot must still grow and shrink while Submit is open');
  c.emit({ type: 'lift', on: false });
  assert.equal(height(frame), responsive);
});

test('the submit frame fits the visible viewport with mobile browser bars and classic scrollbars', async () => {
  const { c, frame } = await paper();
  c.emit({ type: 'lift', on: true });
  const last = (property) => [...frame.style.cssText.matchAll(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`, 'g'))].at(-1)[1];
  assert.equal(last('height'), '100dvh', 'browser bars reduce the height available for the sheet actions');
  assert.equal(last('width'), '100%', 'the viewport containing block excludes the scrollbar gutter');
});

test('closing the submit sheet keeps a Look applied while it was open', async () => {
  const { c, frame } = await paper();
  // Reflect the colorScheme property in cssText as CSSStyleDeclaration does.
  Object.defineProperty(frame.style, 'colorScheme', {
    get() { return /color-scheme:\s*(dark|light)/.exec(this.cssText)?.[1]; },
    set(value) { this.cssText = this.cssText.replace(/color-scheme:\s*(dark|light)/, `color-scheme:${value}`); },
  });
  c.emit({ type: 'lift', on: true });
  c.doc.documentElement.setAttribute('data-gz-dark-theme', '');
  c.mutate(c.doc.documentElement);
  assert.equal(frame.style.colorScheme, 'dark');
  c.emit({ type: 'lift', on: false });
  assert.equal(frame.style.colorScheme, 'dark', 'the restored frame must still agree with the current Look');
});

test('a transformed attempt panel cannot contain the lifted frame, including across a frame replacement', async () => {
  const { c, frame, box } = await paper();
  const parent = frame.parentElement;
  parent.style.transform = 'translateY(96px)';
  // The top layer uses the viewport as the containing block without reparenting the live iframe.
  let shown = false;
  frame.showPopover = () => { assert.equal(frame.getAttribute('popover'), 'manual'); shown = true; };
  frame.hidePopover = () => { shown = false; };
  c.emit({ type: 'lift', on: true });
  assert.equal(frame.parentElement, parent);
  assert.ok(shown);
  const hold = frame.previousElementSibling;
  frame.dispatchEvent({ type: 'error' });
  const fresh = box.root.previousElementSibling;
  assert.ok(!hold.isConnected && !frame.isConnected && fresh !== frame);
  await c.boot(fresh);
  c.emit({ type: 'ready' }, 1);
  c.emit({ type: 'lift', on: true }, 1);
  const nextHold = fresh.previousElementSibling;
  c.emit({ type: 'lift', on: false }, 0);
  assert.ok(nextHold.isConnected);
  c.emit({ type: 'lift', on: false }, 1);
  assert.ok(!nextHold.isConnected && !fresh.hasAttribute('popover'));
});

test('a browser without popovers can lift the original paper out of a transformed panel and hand it back', async () => {
  const c = content({ fixture: 'attempt', writer: { full: true } });
  c.ctx.HTMLDialogElement = c.ctx.Element;
  await c.start();
  const frame = c.doc.querySelector('iframe.gz-writer');
  frame.closest('bb-assignment-attempt-authoring-panel').style.transform = 'translateY(96px)';
  c.emit({ type: 'lift', on: true });
  const dialog = frame.closest('dialog');
  assert.ok(dialog?.open, 'the same iframe must be in the document top layer on older browsers too');
  const hold = dialog.previousElementSibling;
  assert.equal(hold.getAttribute('aria-hidden'), 'true', 'the placeholder stays outside the top layer');
  c.emit({ type: 'lift', on: false });
  assert.ok(!dialog.open && !hold.isConnected && frame.isConnected && c.ports.length === 1);
  c.emit({ type: 'lift', on: true });
  c.emit({ type: 'native' });
  assert.ok(!dialog.isConnected && !frame.isConnected);
});

test('a lifted frame that goes takes its hold with it', async () => {
  const { c, box, frame } = await paper();
  c.emit({ type: 'lift', on: true });
  const hold = frame.previousElementSibling;
  c.emit({ type: 'native' });
  assert.ok(!frame.isConnected && !hold.isConnected);
  assert.ok(!box.root.hasAttribute('data-gz-writer'));
});

test('leaving Focus while Submit is open keeps the sheet over the footer', async () => {
  const { c, frame } = await paper(), was = frame.style.cssText;
  c.emit({ type: 'focus-mode', on: true });
  c.emit({ type: 'lift', on: true });
  c.emit({ type: 'focus-mode', on: false });
  assert.match(frame.style.cssText, /position:\s*fixed/);
  c.emit({ type: 'lift', on: false });
  assert.equal(frame.style.cssText, was);
});

test('Focus entered during a sheet restores the in-flow paper after both close', async () => {
  const { c, frame } = await paper(), was = frame.style.cssText;
  c.emit({ type: 'lift', on: true });
  const hold = frame.previousElementSibling;
  c.emit({ type: 'focus-mode', on: true });
  c.emit({ type: 'lift', on: false });
  assert.match(frame.style.cssText, /position:\s*fixed/);
  c.emit({ type: 'focus-mode', on: false });
  assert.equal(frame.style.cssText, was);
  assert.ok(!hold.isConnected);
});

test('submitting in Focus gives the window back for the native confirmation', async () => {
  const { c, frame } = await paper(), was = frame.style.cssText;
  const s = require('../helpers/writer-submit-sheet.cjs')();
  s.api.focus = (on) => c.emit({ type: 'focus-mode', on });
  s.api.focus(true);
  await s.open();
  c.emit({ type: 'lift', on: true });
  s.builds[0].resolve();
  await s.flush();
  s.click('.gs-primary');
  await s.flush();
  const { run } = s.messages.find((m) => m.type === 'submit:go');
  s.handles['submit:done']({ run, ok: true });
  await s.flush();
  assert.ok(!s.ctx.GZ_WRITER_SUBMIT_SHEET.opened());
  c.emit({ type: 'lift', on: false });
  assert.equal(frame.style.cssText, was, 'Ultra must receive the next confirmation click');
});

test('switching to compact with Submit open releases the window and honors the compact height', async () => {
  const { c, frame } = await paper();
  c.emit({ type: 'lift', on: true });
  const hold = frame.previousElementSibling;
  c.emit({ type: 'view', full: false, px: 280 });
  assert.ok(!hold.isConnected, 'the full paper releases its place as soon as the view changes');
  c.emit({ type: 'room', on: true });
  c.emit({ type: 'lift', on: false });
  assert.doesNotMatch(frame.style.cssText, /position:\s*fixed/);
  assert.equal(height(frame), PAPER);
  c.emit({ type: 'room', on: false });
  assert.equal(height(frame), '280px');
});

test('an open sheet follows Full writer settings even when the sheet stays in the body', () => {
  const source = require('node:fs').readFileSync(require.resolve('../../extension/writer/frame/writer-paper.js'), 'utf8');
  const begin = source.indexOf('    // A sheet over the compact box'), end = source.indexOf('    await load();', begin);
  const body = {}, html = { dataset: { view: 'full' } }, watches = [], messages = [];
  let open = false;
  const ctx = {
    compact: false, boxEl: {}, host: { say: (m) => messages.push({ ...m }) },
    document: { body, documentElement: html, querySelector: (selector) => open && selector.includes('.gs-layer') },
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe(target, options) { watches.push({ target, options, fn: this.fn }); }
    },
  };
  require('node:vm').runInNewContext(source.slice(begin, end), ctx);
  const mutate = (target, type) => {
    for (const w of watches) {
      if (w.target === target && w.options[type] && (type !== 'attributes' || !w.options.attributeFilter || w.options.attributeFilter.includes('data-view'))) w.fn([]);
    }
  };
  open = true;
  mutate(body, 'childList');
  assert.deepEqual(messages.splice(0), [{ type: 'lift', on: true }]);
  ctx.compact = true;
  html.dataset.view = 'compact';
  mutate(html, 'attributes');
  assert.deepEqual(messages.splice(0), [{ type: 'room', on: true }, { type: 'lift', on: false }]);
  ctx.compact = false;
  html.dataset.view = 'full';
  mutate(html, 'attributes');
  assert.deepEqual(messages.splice(0), [{ type: 'room', on: false }, { type: 'lift', on: true }]);
  open = false;
  mutate(body, 'childList');
  assert.deepEqual(messages.splice(0), [{ type: 'lift', on: false }]);

  // writer-kinds mounts PDF, Slides and Sheets full-screen over a parked compact paper.
  ctx.compact = true;
  html.dataset.doc = 'pdf';
  open = true;
  mutate(body, 'childList');
  assert.deepEqual(messages, [{ type: 'lift', on: true }], 'the active file viewer owns the sheet layout');
});

test('"Blackboard editor" from a paper gives the box back as it was, writing nothing', async () => {
  const { c, box, frame } = await paper();
  const before = box.editor.innerHTML;
  c.emit({ type: 'native' });
  assert.ok(!frame.isConnected);
  assert.ok(!box.root.hasAttribute('data-gz-writer') && !box.container.hasAttribute('data-gz-writer-id'));
  assert.equal(box.editor.innerHTML, before);
  assert.equal(c.sets.length, 0);
});

// ---- the compact box ----------------------------------------------------------------------------------------------------
const PAPER = 'max(640px, calc(100vh - 120px))';
const ops = (text) => [{ insert: `${text}\n` }];
// The frame's height as last set: its style's own (the stand-in keeps it apart from cssText), else the one it opened with.
const height = (f) => f.style.height || /height:([^;]+)/.exec(f.style.cssText)?.[1];

test('an assignment opens compact by default: a box as tall as Ultra\'s, then as tall as the frame says', async () => {
  const { c, frame } = await paper(false);
  assert.equal(c.ports[0].sent[0].mode, 'paper', 'still the paper');
  assert.notEqual(height(frame), PAPER);
  c.emit({ type: 'view', full: false });
  c.emit({ type: 'height', px: 318 });
  assert.equal(height(frame), '318px');
});

test('compact: the paper\'s projection goes into Ultra\'s editor as a post\'s does, never into the draft backup', async () => {
  const { c, box } = await paper(false);
  c.emit({ type: 'view', full: false });
  c.emit({ type: 'change', html: '<p>Memory is a debt.</p>', text: 'Memory is a debt.', delta: ops('Memory is a debt.') });
  assert.equal(c.sets.length, 1);
  assert.equal(box.editor.innerHTML, '<p>Memory is a debt.</p>');
  c.tick(1000);
  assert.equal(c.kept.length, 0, 'the paper is in Writer\'s storage');
});

test('a switch to the full view takes the paper\'s height and writes nothing more; back, the box\'s height and its text again', async () => {
  const { c, box, frame } = await paper(false);
  c.emit({ type: 'view', full: false });
  c.emit({ type: 'change', html: '<p>One.</p>', text: 'One.', delta: ops('One.') });
  c.emit({ type: 'view', full: true, from: 400, to: 200 });
  assert.equal(height(frame), PAPER);
  c.emit({ type: 'height', px: 6 });
  assert.equal(height(frame), PAPER, 'a full paper\'s height reports don\'t shrink it');
  c.emit({ type: 'change', html: '<p>Two.</p>', text: 'Two.', delta: ops('Two.') });
  assert.equal(box.editor.innerHTML, '<p>One.</p>', 'the pages never write into Ultra\'s editor');
  c.emit({ type: 'view', full: false, px: 260, from: 120, to: 480 });
  assert.equal(height(frame), '260px');
  c.emit({ type: 'change', html: '<p>Three.</p>', text: 'Three.', delta: ops('Three.') });
  assert.equal(box.editor.innerHTML, '<p>Three.</p>');
});

test('compact: a sheet over the box takes the paper\'s height while it is open', async () => {
  const { c, frame } = await paper(false);
  c.emit({ type: 'view', full: false });
  c.emit({ type: 'height', px: 280 });
  c.emit({ type: 'room', on: true });
  assert.equal(height(frame), PAPER);
  c.emit({ type: 'height', px: 300 });
  assert.equal(height(frame), PAPER, 'the box growing meanwhile waits');
  c.emit({ type: 'room', on: false });
  assert.equal(height(frame), '300px');
});

test('compact: Submit and Save and Close wait for a fresh, saved frame snapshot, however slow, and say why one didn\'t go', async () => {
  for (const action of ['submit', 'save']) {
    const { c, box } = await paper(false);
    c.emit({ type: 'view', full: false }); // the frame's own, once its editor is up
    const button = c.doc.querySelector(`[data-analytics-id="assignment.attempt.authoring.footer.${action === 'save' ? 'saveAndClose' : action}"]`) || c.doc.querySelector('[data-analytics-id="course.content.assessment.footer.buttons.saveAndClose"]');
    assert.ok(button, action);
    const click = () => { const e = { type: 'click', target: button, preventDefault() { this.held = true; }, stopImmediatePropagation() {} }; c.doc.dispatchEvent(e); return e; };
    const flushes = () => c.ports[0].sent.filter((m) => m.type === 'compact:flush').length;
    c.emit({ type: 'change', html: '<p>Earlier.</p>', text: 'Earlier.', delta: ops('Earlier.') });
    assert.equal(click().held, true, 'native action waits even when the previous projection synced');
    const request = c.ports[0].sent.at(-1).request;
    assert.equal(c.ports[0].sent.at(-1).type, 'compact:flush');
    assert.equal(c.ports[0].sent.at(-1).action, action, 'the frame is told which of Ultra\'s buttons waits');
    c.emit({ type: 'compact:flushed', request: 'stale', ok: true, html: '<p>Wrong.</p>', text: 'Wrong.', delta: ops('Wrong.') });
    assert.equal(c.clicks.length, 0);
    c.emit({ type: 'compact:flushed', request, ok: true, html: '<p>Last keystroke.</p>', text: 'Last keystroke.', delta: ops('Last keystroke.') });
    assert.equal(box.editor.innerHTML, '<p>Last keystroke.</p>');
    assert.deepEqual(c.clicks, [button]);
    assert.deepEqual({ ...c.ports[0].sent.at(-1) }, { type: 'compact:resume', request });
    click();
    const failed = c.ports[0].sent.at(-1).request;
    c.helper('fail');
    c.emit({ type: 'compact:flushed', request: failed, ok: true, html: '<p>Unsynced.</p>', text: 'Unsynced.', delta: ops('Unsynced.') });
    assert.equal(c.clicks.length, 1, 'failed native sync never clicks');
    assert.deepEqual({ ...c.ports[0].sent.at(-1) }, { type: 'compact:resume', request: failed, reason: 'text' }, 'and the frame is told why');
    c.helper('ok');
    // A slow save: Ultra's button stays held past what was once a 4 s bound, a second press waits on the same save, and the
    // reply, whenever it comes, sends Ultra's button once.
    click();
    const slow = c.ports[0].sent.at(-1).request, asked = flushes();
    for (const ms of [4000, 15000]) c.tick(ms);
    assert.equal(click().held, true);
    assert.equal(flushes(), asked, 'no second save is asked for while one runs');
    assert.equal(c.clicks.length, 1);
    c.emit({ type: 'compact:flushed', request: slow, ok: true, html: '<p>After a slow save.</p>', text: 'After a slow save.', delta: ops('After a slow save.') });
    assert.equal(box.editor.innerHTML, '<p>After a slow save.</p>');
    assert.deepEqual(c.clicks, [button, button], 'the slow save still sends Ultra\'s button, once');
    // The frame's own refusal (too long for Ultra's box, or not saved): nothing clicked, the frame says it in its bar.
    click();
    const long = c.ports[0].sent.at(-1).request;
    c.emit({ type: 'compact:flushed', request: long, ok: false, reason: 'long' });
    assert.equal(c.clicks.length, 2);
    assert.deepEqual({ ...c.ports[0].sent.at(-1) }, { type: 'compact:resume', request: long });
  }
});

test('compact: a reformatted Ultra echo never writes HTML back into the paper; a crashed frame reopens from storage', async () => {
  const { c, box, frame } = await paper(false);
  c.emit({ type: 'change', html: '<p>Projected.</p>', text: 'Projected.', delta: ops('Projected.') });
  box.editor.innerHTML = '<div><span>Projected.</span></div>';
  c.mutate(box.editor);
  assert.ok(!c.ports[0].sent.some((m) => m.type === 'html'));
  frame.remove(); c.ctx.GZ_WRITER.pass();
  const fresh = box.root.previousElementSibling;
  await c.boot(fresh); c.emit({ type: 'ready' }, 1);
  assert.equal(c.ports[1].sent[0].mode, 'paper');
  assert.ok(!c.ports[1].sent.some((m) => m.type === 'html'), 'only the paper store supplies the authoritative document');
});

test('compact: a lost save times out visibly at 60 s, ignores late replies and permits a fresh retry for either action', async () => {
  for (const action of ['submit', 'saveAndClose']) {
    const { c } = await paper(false);
    c.emit({ type: 'view', full: false }); // the frame's own, once its editor is up
    const button = [...c.doc.querySelectorAll("button[data-analytics-id]")].find((b) => b.getAttribute("data-analytics-id").endsWith(`.${action}`));
    const click = () => c.doc.dispatchEvent({ type: 'click', target: button, preventDefault() {}, stopImmediatePropagation() {} });
    click();
    const first = c.ports[0].sent.at(-1).request;
    c.tick(60000);
    assert.deepEqual({ ...c.ports[0].sent.at(-1) }, { type: 'compact:resume', request: first, reason: 'save' });
    click();
    const retry = c.ports[0].sent.at(-1).request;
    assert.notEqual(retry, first);
    c.emit({ type: 'compact:flushed', request: first, ok: true, html: '<p>Old.</p>', delta: ops('Old.') });
    assert.equal(c.clicks.length, 0);
    c.emit({ type: 'compact:flushed', request: retry, ok: true, html: '<p>Retry.</p>', delta: ops('Retry.') });
    assert.deepEqual(c.clicks, [button]);
    const last = c.ports[0].sent.at(-1);
    c.tick(60000);
    assert.equal(c.ports[0].sent.at(-1), last, 'success cancels its deadline');
  }
});

test('compact: a footer redrawn during the save sends the replacement button once for either action', async () => {
  for (const action of ['submit', 'saveAndClose']) {
    const { c } = await paper(false);
    c.emit({ type: 'view', full: false }); // the frame's own, once its editor is up
    const button = [...c.doc.querySelectorAll("button[data-analytics-id]")].find((b) => b.getAttribute("data-analytics-id").endsWith(`.${action}`)), parent = button.parentElement;
    c.doc.dispatchEvent({ type: 'click', target: button, preventDefault() {}, stopImmediatePropagation() {} });
    const request = c.ports[0].sent.at(-1).request;
    const replacement = c.doc.createElement('button');
    replacement.setAttribute('data-analytics-id', button.getAttribute('data-analytics-id'));
    button.remove(); parent.append(replacement);
    c.emit({ type: 'compact:flushed', request, ok: true, html: '<p>Current.</p>', delta: ops('Current.') });
    assert.deepEqual(c.clicks, [replacement]);
  }
});

test('compact: Blackboard editor gives the box back holding the paper\'s text', async () => {
  const { c, box, frame } = await paper(false);
  c.emit({ type: 'view', full: false });
  c.emit({ type: 'change', html: '<p>Kept.</p>', text: 'Kept.', delta: ops('Kept.') });
  c.emit({ type: 'native' });
  assert.ok(!frame.isConnected);
  assert.equal(box.editor.innerHTML, '<p>Kept.</p>');
});


test('compact: the file sheet owns its native click and text, without a second compact flush', async () => {
  const { c, box } = await paper(false);
  const button = c.doc.querySelector('[data-analytics-id="assignment.attempt.authoring.footer.submit"]');
  c.ctx.GZ_WRITER_SUBMIT = { passing: (b) => b === button };
  box.editor.innerHTML = '<p>Explicit submission note.</p>';
  const e = { type: 'click', target: button, preventDefault() { this.held = true; }, stopImmediatePropagation() {} };
  c.doc.dispatchEvent(e);
  assert.equal(!!e.held, false);
  assert.equal(box.editor.innerHTML, '<p>Explicit submission note.</p>');
  assert.ok(!c.ports[0].sent.some((m) => m.type === 'compact:flush'));
});

test('compact: native Submit cannot bypass the flush while a crashed frame is reopening', async () => {
  const { c, box, frame } = await paper(false);
  c.emit({ type: 'change', html: '<p>Earlier projection.</p>', text: 'Earlier projection.', delta: ops('Earlier projection.') });
  frame.remove(); c.ctx.GZ_WRITER.pass();
  const button = c.doc.querySelector('[data-analytics-id="assignment.attempt.authoring.footer.submit"]');
  const e = { type: 'click', target: button, preventDefault() { this.held = true; }, stopImmediatePropagation() {} };
  c.doc.dispatchEvent(e);
  assert.equal(e.held, true, 'the replacement must load the saved paper before native submission is available');
  assert.equal(box.editor.innerHTML, '<p>Earlier projection.</p>');
  assert.ok(!c.ports[1].sent.some((m) => m.type === 'compact:flush'), 'never ask an uninitialized frame to flush');
});
