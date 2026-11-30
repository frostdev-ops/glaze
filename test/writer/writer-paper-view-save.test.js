const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const I = require('../../extension/core/i18n.js');
const PA = require('../../extension/writer/writer-papers.js');
const source = fs.readFileSync(process.env.WRITER_PAPER_SOURCE || require.resolve('../../extension/writer/frame/writer-paper.js'), 'utf8');
const start = source.indexOf('    const setView = async '), end = source.indexOf('    // Settings → Writer → Full writer changed', start);
const code = source.slice(start, end);
// Said when the last save was refused by the cap on documents (the saving block's capping and notSaved, over the page's `capped`); '' in a source without it.
const NOT_SAVED = source.includes('    const notSaved = ') ? source.slice(source.indexOf('    const capping = '), source.indexOf('\n', source.indexOf('    const notSaved = '))) : '';

test('full → compact refuses to project when the paper or its view version cannot be saved', async () => {
  for (const fail of [1, 2]) {
    let calls = 0, projected = false;
    const view = { props: { editable: () => true }, hasFocus: () => true, setProps(o) { Object.assign(this.props, o); }, focus() {} };
    const ctx = vm.createContext({ boxEl: {}, parked: null, compact: false, key: 'paper', loaded: true, switching: null, flushing: null, holding: false, dirty: true,
      view, mine: [], root: { inert: false }, document: { activeElement: null }, caretY: () => 20, SET: { patch() { throw Error('preference changed before the save'); }, now: () => ({ full: true }) },
      save: async () => { calls++; return calls === fail ? null : {}; }, projectSoon: () => { projected = true; } });
    vm.runInContext(code + '\nglobalThis.run = () => setView(false, { save: true });', ctx);
    await ctx.run();
    assert.equal(ctx.compact, false);
    assert.equal(projected, false);
    assert.equal(ctx.root.inert, false);
    assert.equal(view.props.editable(), true);
    assert.equal(calls, fail);
  }
});

// The compact bar's line and the hold, as writer-paper.js has them (from the line's element to setView), over stand-ins.
const flushCtx = ({ save, project, capped = false }) => {
  const messages = [], doc = {}, view = { props: { editable: () => true }, state: { doc }, setProps(o) { Object.assign(this.props, o); } };
  const el = (cls = '') => ({ inert: false, textContent: '', title: '', dataset: {}, children: [], classList: { contains: (c) => cls.split(' ').includes(c) }, toggleAttribute(n, on) { this[n] = on; }, focus() { this.focused = (this.focused || 0) + 1; }, getClientRects: () => [1] });
  const bar = el('gw-bar'), body = el(), full = el('gp-full');
  const ctx = vm.createContext({ view, parked: null, compact: true, loaded: true, holding: false, switching: null, flushing: null, projecting: false,
    root: { inert: false }, boxEl: { children: [body, bar] }, host: { say: (m) => messages.push(m) }, save, project, matchesOpening: () => false, setView() {}, queueMicrotask,
    h: () => el(), t: (k, v) => I.t(k, v, 'en'), switches: [full], PA, capped });
  vm.runInContext(`${NOT_SAVED}\n${source.slice(source.indexOf('    const said = boxEl ?'), start)}\nglobalThis.begin = flush; globalThis.end = resume; globalThis.line = () => said; globalThis.soon = projectSoon;`, ctx);
  bar.children = [ctx.line(), full];
  return { ctx, messages, view, body, bar, full, line: ctx.line() };
};
const PROJECTED = { html: '<p>Last edit.</p>', text: 'Last edit.', delta: [{ insert: 'Last edit.\n' }] };

for (const action of ['change', 'submit', 'save']) test(`compact: a failed ${action} sync does not suppress the next matching projection`, async () => {
  const page = require('../helpers/writer-content.cjs')({ fixture: 'attempt', helper: 'fail',
    pathname: '/ultra/courses/_101_1/assessment/_7_1/attempt/create' });
  await page.start();
  page.emit({ type: 'view', full: false });
  const f = flushCtx({ save: async () => ({}), project: () => PROJECTED });
  f.ctx.host.say = (message) => page.emit(message);
  if (action === 'change') {
    f.ctx.soon();
    await new Promise(setImmediate);
  } else {
    const id = action === 'submit' ? 'assignment.attempt.authoring.footer.submit' : 'course.content.assessment.footer.buttons.saveAndClose';
    const button = page.doc.querySelector(`[data-analytics-id="${id}"]`);
    page.doc.dispatchEvent({ type: 'click', target: button, preventDefault() {}, stopImmediatePropagation() {} });
    const { request } = page.ports[0].sent.at(-1);
    await f.ctx.begin(request, action);
    const resume = page.ports[0].sent.at(-1);
    assert.equal(resume.reason, 'text');
    f.ctx.end(request, resume.reason);
  }
  assert.equal(page.sets.length, 1);
  assert.notEqual(page.native().editor.innerHTML, PROJECTED.html);
  page.helper('ok');
  // An edit to a paper-only attribute, or a return from full view, produces the same compact HTML.
  f.ctx.soon();
  await new Promise(setImmediate);
  assert.equal(page.native().editor.innerHTML, PROJECTED.html);
  assert.equal(page.clicks.length, 0);
  f.ctx.soon();
  await new Promise(setImmediate);
  assert.equal(page.sets.length, 2, 'the verified copy needs no third native write');
});

test('a kind handoff stops a queued compact projection and a pending flush', async () => {
  const a = flushCtx({ save: async () => ({}), project: () => PROJECTED });
  a.ctx.soon();
  a.ctx.parked = { holding: true };
  await new Promise(setImmediate);
  assert.equal(a.messages.length, 0, 'a queued microtask cannot project the outgoing paper');
  let done;
  const b = flushCtx({ save: () => new Promise((r) => { done = r; }), project: () => PROJECTED });
  const pending = b.ctx.begin('late', 'submit');
  b.ctx.parked = { holding: true };
  done({}); await pending;
  assert.ok(!b.messages.some((m) => m.ok === true), 'a flush cannot submit the outgoing paper after a handoff');
});

for (const saved of [false, true]) test(`a paper replaced ${saved ? 'while the footer waits' : 'during the save'} cancels the old action and projects the replacement`, async () => {
  let finish;
  const f = flushCtx({ save: () => new Promise((resolve) => { finish = resolve; }), project: (doc) => doc.projection });
  f.view.state.doc.projection = PROJECTED;
  const pending = f.ctx.begin('held', 'submit');
  if (saved) { finish({}); await pending; }
  const replacement = { html: '<p>New revision.</p>', text: 'New revision.', delta: [{ insert: 'New revision.\n' }] };
  f.view.state.doc = { projection: replacement };
  f.ctx.soon(); // a stored revision replaced the editor state while typing was held
  if (!saved) { finish({}); await pending; }
  const cancellation = f.messages.at(-1);
  assert.equal(cancellation?.reason, 'page');
  f.ctx.end(cancellation.request, 'page');
  await new Promise(setImmediate);
  assert.deepEqual(f.messages.slice(-2).map((m) => [m.type, m.ok, m.html]), [
    ['compact:flushed', false, undefined], ['change', undefined, replacement.html],
  ]);
  assert.equal(f.view.props.editable(), true);
  assert.equal(f.line.textContent, 'The attempt page changed. Nothing was submitted.');
});

test('restoring a file version mounts its viewer before touching the paper document', async () => {
  let mounted = false;
  const begin = source.indexOf('    const restore = async (id) => {'), end = source.indexOf('    const open2 = ', begin);
  const ctx = vm.createContext({ save: async () => true, key: 'paper', store: { restore: async () => ({ paper: { kind: 'pdf', doc: null } }) },
    paper: null, keep: false, outlineSaved: null, hand: async (p) => { mounted = p.kind === 'pdf'; return mounted; },
    setFormat: async () => {}, ST: { get: () => ({}) }, setDoc: () => assert.fail('file version parsed as paper'), toast() {}, t: (s) => s });
  vm.runInContext(source.slice(begin, end) + '\nglobalThis.restoreVersion = restore;', ctx);
  await ctx.restoreVersion('pdf');
  assert.equal(mounted, true);
});

test('compact flush: the save first, however long; the box held and the bar saying Saving… until the page answers', async () => {
  for (const early of [false, true]) {
    let release;
    const saved = new Promise((r) => { release = r; });
    const { ctx, messages, view, body, full, line } = flushCtx({ save: () => saved, project: () => PROJECTED });
    const pending = ctx.begin('request', 'submit');
    assert.equal(view.props.editable(), false);
    assert.equal(ctx.root.inert, true);
    assert.equal(body.inert && full.inert, true, 'the box and the bar\'s controls take no input');
    assert.equal(line.inert, false, 'the bar\'s line stays out of the hold, so it is read out');
    assert.equal(line.textContent, 'Saving…');
    assert.equal(messages.length, 0, 'no acknowledgement before the save');
    if (early) ctx.end('request'); // the page let go first (its frame went, or the view changed)
    release({}); await pending;
    if (early) assert.equal(messages.length, 0, 'a save the page no longer waits on never sends Ultra\'s button');
    else {
      assert.equal(messages[0].ok, true);
      assert.equal(view.props.editable(), false, 'editing remains held until the parent dispatches the click');
      ctx.end('request');
    }
    assert.equal(view.props.editable(), true);
    assert.equal(ctx.root.inert, false);
    assert.equal(body.inert || full.inert, false);
    assert.equal(line.textContent, '', 'Saving… goes once Ultra\'s button has gone');
  }
});

test('compact flush: why Ultra\'s button didn\'t go stays in the bar — not saved, too long (Full writer offered and focused), or the page\'s reason', async () => {
  const notSaved = flushCtx({ save: async () => null, project: () => PROJECTED });
  await notSaved.ctx.begin('a', 'submit');
  assert.deepEqual({ ...notSaved.messages[0] }, { type: 'compact:flushed', request: 'a', ok: false, reason: 'save' });
  assert.equal(notSaved.line.textContent, 'The paper could not be saved. Nothing was submitted.');
  assert.equal(notSaved.view.props.editable(), true, 'the box is the student\'s again at once');
  const close = flushCtx({ save: async () => null, project: () => PROJECTED });
  await close.ctx.begin('b', 'save');
  assert.equal(close.line.textContent, 'Not saved. Try again in a moment.', 'Save and Close says it in its own words');
  const long = flushCtx({ save: async () => ({}), project: () => null });
  await long.ctx.begin('c', 'submit');
  assert.deepEqual({ ...long.messages[0] }, { type: 'compact:flushed', request: 'c', ok: false, reason: 'long' });
  assert.equal(long.line.textContent, 'Too long for Ultra’s text box. Use Full writer.');
  assert.equal(long.full['data-offer'], true);
  assert.equal(long.full.focused, 1);
  const page = flushCtx({ save: async () => ({}), project: () => PROJECTED });
  await page.ctx.begin('d', 'submit');
  page.ctx.end('d', 'text');
  assert.equal(page.line.textContent, 'The text didn’t go into Ultra’s text box. Nothing was submitted.');
  // The next edit that fits clears it; a paper past the limit says so as it is typed, and nothing goes to Ultra's box.
  let fits = true;
  const typing = flushCtx({ save: async () => ({}), project: () => (fits ? PROJECTED : null) });
  typing.ctx.soon(); await new Promise(setImmediate);
  assert.equal(typing.messages.at(-1).type, 'change');
  fits = false;
  typing.ctx.soon(); await new Promise(setImmediate);
  assert.equal(typing.line.textContent, 'Too long for Ultra’s text box. Use Full writer.');
  assert.equal(typing.messages.length, 1, 'no change goes to Ultra past the limit');
  fits = true;
  typing.ctx.soon(); await new Promise(setImmediate);
  assert.equal(typing.line.textContent, '');
  assert.equal(typing.full['data-offer'], false);
});

test('a view preference already stored by another frame does not leave an unmatched own-change marker', async () => {
  let patches = 0;
  const ctx = vm.createContext({ boxEl: {}, parked: null, compact: true, key: 'paper', loaded: true, switching: null, flushing: null,
    view: { hasFocus: () => false }, document: { activeElement: null }, caretY: () => null, mine: [],
    SET: { now: () => ({ full: true }), patch: () => { patches++; return Promise.resolve(); } } });
  const prefix = source.slice(start, source.indexOf('      if (focus) setFocus(false);', start));
  vm.runInContext(prefix + '\n}; globalThis.run = () => setView(true, { save: true });', ctx);
  await ctx.run();
  assert.equal(patches, 0);
  assert.equal(ctx.mine.length, 0);
});

test('compact: an expired or rejected save releases editing with a visible failure and never acknowledges a late save', async () => {
  for (const action of ['save', 'submit']) {
    let resolve;
    const f = flushCtx({ save: () => new Promise((r) => { resolve = r; }), project: () => PROJECTED });
    const pending = f.ctx.begin('lost', action);
    f.ctx.end('lost', 'save');
    assert.equal(f.line.textContent, action === 'save' ? 'Not saved. Try again in a moment.' : 'The paper could not be saved. Nothing was submitted.');
    assert.equal(f.view.props.editable(), true);
    assert.equal(f.body.inert || f.full.inert || f.ctx.root.inert, false);
    resolve({}); await pending;
    assert.equal(f.messages.length, 0);
    const rejected = flushCtx({ save: async () => { throw Error('worker gone'); }, project: () => PROJECTED });
    await rejected.ctx.begin('rejected', action);
    assert.equal(rejected.view.props.editable(), true);
    assert.equal(rejected.messages[0].ok, false);
    assert.notEqual(rejected.line.textContent, 'Saving…');
  }
});

test('compact: Save and Close, refused because Documents is full, says so; every other failed save keeps its line', async () => {
  const FULL = 'Documents is full (2,000). Delete or export some to save a new one.';
  for (const [capped, action, line] of [[true, 'save', FULL], [false, 'save', 'Not saved. Try again in a moment.'],
    [true, 'submit', 'The paper could not be saved. Nothing was submitted.'], [false, 'submit', 'The paper could not be saved. Nothing was submitted.']]) {
    const f = flushCtx({ save: async () => null, project: () => PROJECTED, capped });
    await f.ctx.begin('a', action);
    assert.equal(f.line.textContent, line, `flush: ${action}, capped ${capped}`);
  }
});

test('compact: a timed-out save never reuses an earlier document-cap refusal', async () => {
  for (const capped of [true, false]) {
    let finish;
    const f = flushCtx({ save: () => new Promise((resolve) => { finish = resolve; }), project: () => PROJECTED, capped });
    const pending = f.ctx.begin('timeout', 'save');
    assert.equal(f.line.textContent, 'Saving…');
    f.ctx.end('timeout', 'save');
    assert.equal(f.line.textContent, 'Not saved. Try again in a moment.', `prior cap refusal: ${capped}`);
    assert.equal(f.view.props.editable(), true);
    finish({});
    await pending;
    assert.deepEqual(f.messages, [], 'a late success cannot close the page after the timeout');
  }
});
