const test = require('node:test');
const assert = require('node:assert/strict');
const content = require('../helpers/writer-content.cjs');

test('Writer ignores inherited blank loads and grants a pass only after its own frame boots', async () => {
  const c = content(); c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  const frame = c.native().root.previousElementSibling;
  frame.dispatchEvent({ type: 'load' });
  assert.equal(c.offers.length, 0, 'initial about:blank/srcdoc load must not target the LMS origin');
  assert.equal(c.messages.filter((m) => m.op === 'job').length, 0, 'a blank frame has no one-use pass');
  const hello = { type: 'message', source: frame.contentWindow, origin: 'chrome-extension://x', data: { type: 'glaze:writer:hello' } };
  c.doc.dispatchEvent({ ...hello, origin: c.location.origin });
  c.doc.dispatchEvent({ ...hello, source: {} });
  await new Promise(setImmediate);
  assert.equal(c.offers.length, 0, 'neither the page nor another frame can request a channel');
  c.doc.dispatchEvent(hello); await new Promise(setImmediate);
  assert.equal(c.offers.length, 1);
  assert.equal(c.offers[0].origin, 'chrome-extension://x');
  assert.equal(c.offers[0].data.pass, c.messages.find((m) => m.op === 'job').pass);
  c.doc.dispatchEvent(hello); await new Promise(setImmediate);
  assert.equal(c.offers.length, 1, 'a boot receives one fresh pass and port');
});

test('Safari: Writer boots from the lowercase origin its uppercase extension address stands for, and only from it', async () => {
  // Safari's runtime.getURL keeps the extension's UUID uppercase; the frame's origin (event.origin) has it lowercase.
  const c = content();
  c.ctx.chrome.runtime.getURL = (s) => `safari-web-extension://0A1B2C3D-4E5F-6789-ABCD-EF0123456789/${s}`;
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  const frame = c.native().root.previousElementSibling, own = 'safari-web-extension://0a1b2c3d-4e5f-6789-abcd-ef0123456789';
  assert.ok(frame.src.startsWith('safari-web-extension://0A1B2C3D-4E5F-6789-ABCD-EF0123456789/writer.html'), 'the frame loads the address getURL gives');
  const hello = { type: 'message', source: frame.contentWindow, origin: own, data: { type: 'glaze:writer:hello' } };
  c.doc.dispatchEvent({ ...hello, origin: 'safari-web-extension://ffffffff-4e5f-6789-abcd-ef0123456789' });
  c.doc.dispatchEvent({ ...hello, origin: c.location.origin });
  c.doc.dispatchEvent({ ...hello, source: {} });
  c.doc.dispatchEvent({ ...hello, data: { type: 'glaze:writer' } });
  await new Promise(setImmediate);
  assert.equal(c.offers.length, 0, 'another extension, the page, another frame and another message type get nothing');
  c.doc.dispatchEvent(hello); await new Promise(setImmediate);
  assert.equal(c.offers.length, 1, 'Writer\'s own frame gets its pass');
  assert.equal(c.offers[0].origin, own, 'targeted at the origin as Safari compares it');
  assert.equal(c.offers[0].transfer.length, 1);
});

test('a stale boot acknowledgement and retired port cannot initialize a replacement frame', async () => {
  const c = content({ helper: 'fail' }); await c.start();
  const frame = c.native().root.previousElementSibling, old = c.ports[0];
  c.emit({ type: 'change', html: '<p>Retain this draft</p>', text: 'Retain this draft' });
  frame.dispatchEvent({ type: 'load' }); await new Promise(setImmediate);
  const next = c.native().root.previousElementSibling;
  old.onmessage({ data: { type: 'ready' } });
  old.onmessage({ data: { type: 'change', html: '<p>stale</p>', text: 'stale' } });
  await c.boot(next);
  const port = c.ports.at(-1); port.onmessage({ data: { type: 'ready' } });
  assert.equal(port.sent.find((m) => m.type === 'init')?.html, '<p>Retain this draft</p>');
  assert.equal(old.sent.filter((m) => m.type === 'init').length, 1, 'retired channel is ignored');
});

test('a pending pass for a navigated document is never offered to its replacement', async () => {
  const c = content(), pending = [];
  c.ctx.chrome.runtime.sendMessage = (m) => {
    c.messages.push(m);
    return m.op === 'job' ? new Promise((resolve) => pending.push({ m, resolve })) : Promise.resolve({ ok: true });
  };
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  const frame = c.native().root.previousElementSibling;
  await c.boot(frame);
  frame.dispatchEvent({ type: 'load' });
  const next = c.native().root.previousElementSibling;
  await c.boot(next);
  assert.equal(pending.length, 2);
  assert.notEqual(pending[0].m.pass, pending[1].m.pass, 'each actual boot gets a new one-use pass');
  pending[0].resolve({ ok: true }); await new Promise(setImmediate);
  assert.equal(c.offers.length, 0, 'the retired boot cannot offer a stale pass');
  pending[1].resolve({ ok: true }); await new Promise(setImmediate);
  assert.equal(c.offers.length, 1);
  assert.equal(c.offers[0].frame, next);
  c.ctx.GZ_WRITER.drop();
  assert.equal(c.doc.root.listeners.filter((l) => l.type === 'message').length, 0, 'dropping boxes releases all pending bootstrap listeners');
});

test('failed Writer boots stop retrying and keep the buffered draft available', async () => {
  const c = content({ helper: 'fail' }); await c.start();
  const b = c.native();
  c.emit({ type: 'change', html: '<p>Keep after blocked reloads</p>', text: 'Keep after blocked reloads' });
  b.root.previousElementSibling.dispatchEvent({ type: 'load' }); await new Promise(setImmediate);
  for (let n = 0; n < 5; n++) { c.tick(15000); await new Promise(setImmediate); }
  assert.equal(c.doc.querySelectorAll('iframe.gz-writer').length, 1, 'only the unrelated reply frame remains');
  assert.equal(c.doc.querySelector('textarea[data-gz-writer-recovery]')?.value, 'Keep after blocked reloads');
  const opened = c.ports.length;
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.equal(c.ports.length, opened, 'a failed boot does not loop on observer passes');
});

test('a removed paper frame reopens the same stored paper without writing into Ultra', async () => {
  const c = content({ fixture: 'attempt' }); await c.start();
  const before = c.ports[0].sent.find((m) => m.type === 'init'), native = c.native().editor.innerHTML;
  c.doc.querySelector('iframe.gz-writer').remove(); c.ctx.GZ_WRITER.pass();
  await c.boot(c.doc.querySelector('iframe.gz-writer'));
  const port = c.ports.at(-1); port.onmessage({ data: { type: 'ready' } });
  const after = port.sent.find((m) => m.type === 'init');
  assert.deepEqual(after.context.paper, before.context.paper);
  assert.equal(after.context.recovery, before.context.recovery, 'session recovery remains tied to the same paper');
  assert.equal(c.native().editor.innerHTML, native);
  assert.equal(c.sets.length, 0, 'paper recovery never writes a blank native document into the stored paper');
});

test('cancelling an empty post releases Writer so the next native activation remains reachable', async () => {
  const c = content(); await c.start();
  const b = c.native(), frame = b.root.previousElementSibling;
  const cancel = b.editor.closest('form').querySelector('button[ng-click="messageControl.onCancelClick()"]');
  c.doc.dispatchEvent({ type: 'click', target: cancel });
  assert.ok(!frame.isConnected, 'empty Cancel leaves no stale Writer frame over the collapsed native composer');
  assert.notEqual(b.root.style.display, 'none');
});

test('Ultra collapsing its empty native post during the focus handoff keeps the ready Writer', async () => {
  const c = content(); await c.start();
  const b = c.native(), frame = b.root.previousElementSibling;
  const controls = b.editor.closest('form').querySelector('.form-buttons');
  controls.className += ' panel-editor-controls ng-hide';
  controls.setAttribute('aria-hidden', 'true');
  c.ctx.GZ_WRITER.pass();
  assert.ok(frame.isConnected, 'a native blur is not a request to close Writer');
  assert.equal(b.root.style.display, 'none');
  assert.equal(controls.getAttribute('aria-hidden'), 'false', 'native Post actions stay in the accessibility tree');
  c.emit({ type: 'change', html: '<p>My discussion post</p>', text: 'My discussion post' });
  assert.equal(b.editor.textContent, 'My discussion post');
  assert.ok(frame.isConnected, 'typing still reaches the native editor after its empty collapse');
  c.ctx.GZ_WRITER.drop();
  assert.equal(controls.getAttribute('aria-hidden'), 'true', 'hand-back restores the collapsed native controls');
});

test('a successful native Post releases Writer when Ultra clears and collapses the submitted composer', async () => {
  const c = content(); await c.start();
  const b = c.native(), form = b.editor.closest('form'), frame = b.root.previousElementSibling;
  const controls = form.querySelector('.form-buttons');
  controls.className += ' panel-editor-controls';
  const html = '<p>My submitted post</p>';
  c.emit({ type: 'change', html, text: 'My submitted post' });
  b.send.disabled = false; b.send.removeAttribute('disabled');
  c.doc.dispatchEvent({ type: 'click', target: b.send });
  b.editor.innerHTML = '<p><br></p>';
  b.send.disabled = true;
  controls.className += ' ng-hide'; controls.setAttribute('aria-hidden', 'true');
  c.mutate(b.editor); c.ctx.GZ_WRITER.pass();
  const flush = c.ports[0].sent.find((m) => m.type === 'flush');
  assert.equal(flush?.postHtml, html, 'Writer verifies the frame document before discarding it');
  c.emit({ type: 'flushed', request: flush.request, post: true });
  assert.equal(frame.isConnected, false, 'the completed Post must return ownership to the collapsed native composer');
  assert.equal(form.hasAttribute('data-gz-writer-post'), false, 'native actions are no longer forced visible');
  assert.equal(controls.getAttribute('aria-hidden'), 'true');
  assert.notEqual(b.root.style.display, 'none');
});

test('a post cancelled while Writer is still loading releases the pending frame', async () => {
  const c = content(); c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  const b = c.native(), frame = b.root.previousElementSibling;
  const controls = b.editor.closest('form').querySelector('.form-buttons');
  controls.className += ' panel-editor-controls ng-hide';
  controls.setAttribute('aria-hidden', 'true');
  c.ctx.GZ_WRITER.pass();
  assert.ok(!frame.isConnected);
});

test('an empty ready post can reopen its frame after Ultra has collapsed its native editor', async () => {
  const c = content(); await c.start();
  const b = c.native(), controls = b.editor.closest('form').querySelector('.form-buttons');
  controls.className += ' panel-editor-controls ng-hide'; controls.setAttribute('aria-hidden', 'true');
  const previous = b.root.previousElementSibling;
  previous.dispatchEvent({ type: 'load' }); c.ctx.GZ_WRITER.pass();
  const next = b.root.previousElementSibling;
  assert.ok(next.isConnected && next !== previous);
  await c.boot(next); c.ports.at(-1).onmessage({ data: { type: 'ready' } });
  assert.equal(controls.getAttribute('aria-hidden'), 'false');
  c.ctx.GZ_WRITER.drop();
});

test('a focused native caret is passed to Writer before hiding its editor', async () => {
  const c = content(), b = c.native();
  b.editor.innerHTML = '<p>A</p>';
  c.doc.activeElement = b.editor;
  c.doc.addEventListener('gz-writer:get', (e) => {
    const m = JSON.parse(e.detail);
    c.doc.dispatchEvent(new CustomEvent('gz-writer:done', { detail: JSON.stringify({ id: m.id, ok: true, html: b.editor.innerHTML, selection: { index: 1, length: 0 } }) }));
  });
  await c.start();
  assert.deepEqual(JSON.parse(JSON.stringify(c.ports[0].sent.find((m) => m.type === 'init').selection)), { index: 1, length: 0 });
});

test('mounting Writer while the native editor has typing focus does not animate', async () => {
  const c = content(), b = c.native(), animations = [];
  c.doc.documentElement.setAttribute('data-gz-motion', 'subtle');
  c.ctx.matchMedia = () => ({ matches: false });
  c.doc.activeElement = b.editor;
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  const frames = c.doc.querySelectorAll('iframe.gz-writer');
  for (const frame of frames) frame.animate = () => animations.push(frame);
  for (const port of c.ports) port.onmessage({ data: { type: 'ready' } });
  assert.ok(!animations.includes(frames[0]), 'the active typing surface appears immediately');
  assert.ok(animations.includes(frames[1]), 'an idle editor still follows the Look motion level');
});

test('Writer keeps the full draft and frame when native sync and browser insertion both fail', async () => {
  const c = content({ helper: 'fail' }); await c.start();
  const b = c.native(), frame = b.root.previousElementSibling;
  c.emit({ type: 'change', html: '<p>Keep every word.</p>', text: 'Keep every word.', words: 3 });
  assert.ok(frame.isConnected, 'the only copy is still editable in Writer');
  assert.equal(b.root.style.display, 'none', 'a failed native write cannot hand the box back');
  c.emit({ type: 'native' });
  assert.ok(frame.isConnected, 'hand-back also waits for a confirmed native write');
});

test('a forged page-world success cannot release Writer when the native editor did not change', async () => {
  const c = content({ helper: 'spoof' }); await c.start();
  const frame = c.native().root.previousElementSibling;
  c.emit({ type: 'change', html: '<p>Unsynced draft</p>', text: 'Unsynced draft', words: 2 });
  c.emit({ type: 'native' });
  assert.ok(frame.isConnected, 'forged gz-writer:done is not proof of native content');
  assert.equal(c.clicks.length, 0);
});

test('one Writer send stays single while Ultra enables its button asynchronously', async () => {
  const c = content(); await c.start();
  const b = c.native();
  c.emit({ type: 'change', html: '<p>Send once</p>', text: 'Send once', words: 2 });
  c.emit({ type: 'send' }); c.emit({ type: 'send' });
  b.send.removeAttribute('disabled');
  c.tick(60);
  assert.equal(c.clicks.length, 1, 'two pending shortcuts must not click twice');
  c.emit({ type: 'send' });
  assert.equal(c.clicks.length, 1, 'the same draft is already sending');
});

test('a reused native button cannot turn Writer\'s shortcut into an attempt Submit', async () => {
  const c = content(); await c.start();
  const b = c.native();
  c.emit({ type: 'change', html: '<p>Draft</p>', text: 'Draft', words: 1 });
  b.send.removeAttribute('disabled');
  b.send.textContent = 'Submit';
  c.location.pathname = '/ultra/courses/_101_1/assessment/_8_1/attempt/_31_1';
  c.emit({ type: 'send' }); c.tick(60);
  assert.equal(c.clicks.length, 0, 'kind and button must be resolved for the current route');
});

test('an unsolicited native clear cannot erase what the student wrote in Writer', async () => {
  const c = content(); await c.start(); const b = c.native();
  c.emit({ type: 'change', html: '<p>Still writing</p>', text: 'Still writing', words: 2 });
  c.ports[0].sent.length = 0;
  b.editor.innerHTML = '<p><br></p>'; c.mutate(b.editor);
  assert.equal(c.ports[0].sent.filter((m) => m.type === 'html').length, 0, 'only a clear after sending may clear Writer');
  c.emit({ type: 'native' });
  assert.equal(b.editor.textContent, 'Still writing', 'hand-back restores the retained draft');
});

test('a reply node reused for another post never receives the previous post\'s Writer draft', async () => {
  const c = content(); await c.start(); const b = c.native(1);
  c.emit({ type: 'change', html: '<p>For the original post</p>', text: 'For the original post', words: 4 }, 1);
  b.editor.closest('.comment-and-reply').querySelector('[message-id]').setAttribute('message-id', '_999_1');
  b.editor.innerHTML = '<p>New destination</p>';
  c.emit({ type: 'change', html: '<p>Original draft plus one</p>', text: 'Original draft plus one', words: 4 }, 1);
  assert.equal(b.editor.textContent, 'New destination', 'stale frame cannot write into a reused node');
  c.ctx.GZ_WRITER.pass();
  assert.ok(c.kept.some((s) => s.near === '_201_1' && s.text === 'Original draft plus one'), 'backup uses the original destination');
});

test('losing a failed-sync frame journals its complete text before releasing the box', async () => {
  const c = content({ helper: 'fail' }); await c.start(); const b = c.native();
  c.emit({ type: 'change', html: '<p>Recover after a crash</p>', text: 'Recover after a crash', words: 4 });
  b.root.previousElementSibling.remove(); c.ctx.GZ_WRITER.pass();
  assert.ok(c.kept.some((s) => s.html === '<p>Recover after a crash</p>'), 'draft backup receives the frame\'s text, not the stale native text');
});

test('an empty editor with a recovery copy stays native so draft recovery is available', async () => {
  const c = content({ recovery: true }); await c.start();
  assert.equal(c.doc.querySelectorAll('iframe.gz-writer').length, 0, 'Writer must not hide the recovery offer');
  assert.equal(c.doc.querySelectorAll('[data-gz-writer]').length, 0);
});

test('a test-shaped attempt reports test even if its gradebook cache says assignment', async () => {
  const c = content({ fixture: 'test' }); await c.start();
  assert.deepEqual(c.messages.filter((m) => m.type === 'glaze:attempt-kind').map((m) => m.kind), ['test']);
});

test('a course-tab attempt reports its own kind from the child document', async () => {
  const c = content({ fixture: 'attempt' });
  c.ctx.top = {};
  await c.start();
  assert.deepEqual(c.messages.filter((m) => m.type === 'glaze:attempt-kind').map((m) => m.kind), ['assignment']);
});

test('an attempt report follows query navigation as well as its path', async () => {
  const c = content({ fixture: 'attempt' });
  c.location.search = '?courseId=_101_1';
  await c.start();
  c.location.search = '?courseId=_101_1&view=attempt';
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  const reports = c.messages.filter((m) => m.type === 'glaze:attempt-kind');
  assert.deepEqual(reports.map((m) => m.page), [c.location.origin + c.location.pathname + '?courseId=_101_1', c.location.origin + c.location.pathname + c.location.search]);
});

test('an attempt is an assignment by Ultra\'s authoring panel, and the report is revoked once its gradebook says Test', async () => {
  const c = content({ fixture: 'attempt' });
  c.location.pathname = '/ultra/courses/_101_1/assessment/_7_1/attempt/create';
  c.ctx.GZ_CTX.bookFor = () => ({ results: [{ column: { contentId: '_7_1' } }] }); // the live shape: no subtype
  await c.start();
  c.ctx.GZ_CTX.bookFor = () => ({ results: [{ column: { contentId: '_7_1', assessmentSubtype: 'Test' } }] }); c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.deepEqual(c.messages.filter((m) => m.type === 'glaze:attempt-kind').map((m) => m.kind), ['assignment', 'test']);
});

test('once the worker has the attempt\'s kind, each Writer frame on the page is told to ask about AI again', async () => {
  const c = content({ fixture: 'attempt' });
  c.location.pathname = '/ultra/courses/_101_1/assessment/_7_1/attempt/create';
  c.ctx.GZ_CTX.bookFor = () => ({ results: [{ column: { contentId: '_7_1', assessmentSubtype: 'Assignment' } }] });
  // The worker answers once the frame is up and has asked already (it records the kind after several awaits).
  const send = c.ctx.chrome.runtime.sendMessage, held = [];
  c.ctx.chrome.runtime.sendMessage = (m) => (m?.type === 'glaze:attempt-kind' ? new Promise((r) => held.push(() => r(send(m)))) : send(m));
  await c.start(); await new Promise(setImmediate);
  assert.ok(c.ports.length, 'the paper frame is up');
  assert.equal(c.ports.some((p) => p.sent.some((m) => m.type === 'ai')), false, 'nothing before the worker has the kind');
  held.forEach((f) => f()); for (let i = 0; i < 4; i++) await new Promise(setImmediate);
  assert.deepEqual(c.messages.filter((m) => m.type === 'glaze:attempt-kind').map((m) => m.kind), ['assignment']);
  assert.ok(c.ports.every((p) => p.sent.some((m) => m.type === 'ai')), 'every frame re-checks its AI status');
});

test('a late test canvas revokes an assignment and its disappearance cannot grant AI again', async () => {
  const c = content({ fixture: 'attempt' });
  c.ctx.GZ_CTX.bookFor = () => undefined;
  await c.start();
  const canvas = c.doc.createElement('bb-attempt-canvas');
  c.doc.body.append(canvas); c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  canvas.remove(); c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.deepEqual(c.messages.filter((m) => m.type === 'glaze:attempt-kind').map((m) => m.kind), ['assignment', 'test']);
  // Ultra can change /attempt/create to a persisted attempt on the same assessment.
  c.location.pathname = c.location.pathname.replace('_31_1', '_32_1');
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.equal(c.messages.filter((m) => m.type === 'glaze:attempt-kind').at(-1).kind, 'test');
});

test('an assignment panel retained while navigating to another assessment cannot grant its AI access', async () => {
  const c = content({ fixture: 'attempt' });
  c.ctx.GZ_CTX.bookFor = () => undefined;
  await c.start();
  c.location.pathname = '/ultra/courses/_101_1/assessment/_99_1/attempt/create';
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.equal(c.messages.filter((m) => m.type === 'glaze:attempt-kind').at(-1).kind, 'unknown');
  assert.equal(c.doc.querySelectorAll('iframe.gz-writer').length, 0, 'the stale submission editor stays native');
  c.doc.querySelector('bb-assignment-attempt-authoring-panel').remove();
  require('../fixture-dom.js').parse(require('node:fs').readFileSync(require.resolve('../fixtures/ultra-writer-attempt.html'), 'utf8'), c.doc);
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.equal(c.messages.filter((m) => m.type === 'glaze:attempt-kind').at(-1).kind, 'assignment', 'a freshly rendered assignment remains eligible');
});

test('a refused or failed kind report is retried on the next pass without a DOM change', async () => {
  for (const reject of [false, true]) {
    const c = content({ fixture: 'attempt' }), send = c.ctx.chrome.runtime.sendMessage;
    let reports = 0;
    c.ctx.chrome.runtime.sendMessage = (m) => {
      if (m.type === 'glaze:attempt-kind' && ++reports === 1) return reject ? Promise.reject(Error('worker asleep')) : Promise.resolve({ ok: false });
      return send(m);
    };
    await c.start();
    c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
    assert.equal(reports, 2, `rejected: ${reject}`);
    assert.ok(c.ports.every((p) => p.sent.some((m) => m.type === 'ai')), 'the successful retry wakes both feature checks');
  }
});

test('a kind sampled on one route is never sent from a later route in a microtask', async () => {
  const c = content({ fixture: 'attempt' }), sent = [];
  c.ctx.chrome.runtime.sendMessage = async (m) => { if (m.type === 'glaze:attempt-kind') sent.push([c.location.pathname, m.kind]); return { ok: true }; };
  const original = c.location.pathname;
  c.ctx.GZ_WRITER.pass();
  c.location.pathname = '/ultra/courses/_101_1/assessment/_99_1/attempt/create';
  await new Promise(setImmediate);
  assert.ok(sent.every(([path]) => path === original), 'runtime sender must be the page whose kind was sampled');
});

test('an old same-key acknowledgement cannot wake AI after a later report was refused', async () => {
  const c = content({ fixture: 'attempt' }), pending = [];
  c.ctx.chrome.runtime.sendMessage = (m) => m.type === 'glaze:attempt-kind' ? new Promise((resolve) => pending.push(resolve)) : Promise.resolve({ ok: true });
  await c.start();
  const panel = c.doc.querySelector('bb-assignment-attempt-authoring-panel');
  panel.remove(); c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  c.doc.body.append(panel); c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.equal(pending.length, 3);
  for (const p of c.ports) p.sent.length = 0;
  pending[2]({ ok: false }); await new Promise(setImmediate);
  pending[0]({ ok: true }); await new Promise(setImmediate);
  assert.equal(c.ports.some((p) => p.sent.some((m) => m.type === 'ai')), false, 'only the current report can wake the frame');
  pending[1]({ ok: true }); await new Promise(setImmediate);
});

test('unchanged Writer boxes do not rescan their document bodies on every page observer pass', async () => {
  const c = content(); await c.start();
  let walks = 0;
  for (const b of [c.native(), c.native(1)]) {
    const all = b.editor.querySelectorAll.bind(b.editor);
    b.editor.querySelectorAll = (s) => { if (s === '*') walks++; return all(s); };
  }
  for (let n = 0; n < 20; n++) c.ctx.GZ_WRITER.pass();
  assert.equal(walks, 0, 'unchanged editor subtrees are already classified');
});

test('a reloaded Writer frame reopens with its buffered HTML even when native sync is unavailable', async () => {
  const c = content({ helper: 'fail' }); await c.start(); const b = c.native();
  c.emit({ type: 'change', html: '<p>Short draft</p>', text: 'Short draft', words: 2 });
  const frame = b.root.previousElementSibling;
  frame.dispatchEvent({ type: 'load' }); await new Promise(setImmediate);
  assert.equal(c.ports[0].closed, true, 'retire the channel to the lost frame');
  const p = c.ports.at(-1); p.onmessage({ data: { type: 'ready' } });
  assert.equal(p.sent.find((m) => m.type === 'init')?.html, '<p>Short draft</p>', 'recovery uses the buffered Writer document');
  assert.equal(b.root.style.display, 'none');
});

test('if a lost frame cannot get a new pass, its draft stays in a plain recovery editor', async () => {
  const c = content({ helper: 'fail' }); await c.start(); const b = c.native();
  c.emit({ type: 'change', html: '<p>Keep me</p>', text: 'Keep me', words: 2 });
  c.ctx.chrome.runtime.sendMessage = async () => ({ ok: false });
  b.root.previousElementSibling.dispatchEvent({ type: 'load' }); await new Promise(setImmediate);
  await c.boot(b.root.previousElementSibling);
  assert.equal(c.doc.querySelector('textarea[data-gz-writer-recovery]')?.value, 'Keep me');
});

test('an invalidated extension throwing before a new frame pass still exposes the buffered text', async () => {
  const c = content({ helper: 'fail' }); await c.start(); const b = c.native();
  c.emit({ type: 'change', html: '<p>Keep me</p>', text: 'Keep me', words: 2 });
  c.ctx.chrome.runtime.sendMessage = () => { throw Error('Extension context invalidated.'); };
  b.root.previousElementSibling.dispatchEvent({ type: 'load' }); await new Promise(setImmediate);
  await c.boot(b.root.previousElementSibling);
  assert.equal(c.doc.querySelector('textarea[data-gz-writer-recovery]')?.value, 'Keep me');
});

test('a box the frame refuses (content Writer can\'t keep) stays Blackboard\'s exactly as it was, with nothing written', async () => {
  const c = content(); await c.start();
  const b = c.native(), before = b.editor.innerHTML, frame = b.root.previousElementSibling;
  c.emit({ type: 'native', reason: 'attachment format' });
  assert.ok(!frame.isConnected, 'the frame goes');
  assert.notEqual(b.root.style.display, 'none', 'Ultra\'s editor is back in view');
  assert.ok(!b.root.hasAttribute('data-gz-writer'));
  assert.equal(b.editor.innerHTML, before, 'its HTML is untouched');
  assert.equal(c.sets.length, 0, 'nothing was ever written into it');
  const opened = c.ports.length;
  c.ctx.GZ_WRITER.pass(); await new Promise(setImmediate);
  assert.equal(c.ports.length, opened, 'and it isn\'t taken over again on later passes');
});

test('a refusal after the student wrote in Writer still hands their words back first', async () => {
  const c = content(); await c.start();
  const b = c.native();
  c.emit({ type: 'change', html: '<p>Written first</p>', text: 'Written first', words: 2 });
  c.emit({ type: 'native', reason: 'limit' });
  assert.equal(b.editor.textContent, 'Written first');
  assert.ok(!b.root.previousElementSibling?.matches?.('iframe.gz-writer'));
});

test('a page answering after the real write, with a wrong claim, can\'t make a confirmed write look failed', async () => {
  const c = content(); await c.start();
  const b = c.native(), frame = b.root.previousElementSibling;
  c.doc.addEventListener('gz-writer:set', (e) => { const m = JSON.parse(e.detail); c.doc.dispatchEvent(new CustomEvent('gz-writer:done', { detail: JSON.stringify({ id: m.id, ok: false }) })); });
  c.emit({ type: 'change', html: '<p>Written for real</p>', text: 'Written for real', words: 3 });
  c.emit({ type: 'native' });
  assert.ok(!frame.isConnected, 'the box goes back: the native editor holds the words');
  assert.equal(b.editor.textContent, 'Written for real');
});

test('send waits beyond one enable tick without rewriting the same native document', async () => {
  const c = content(); await c.start(); const b = c.native(1);
  c.emit({ type: 'change', html: '<p>Reply after rendering</p>', text: 'Reply after rendering', words: 3 }, 1);
  const written = c.sets.length;
  c.emit({ type: 'send' }, 1); c.tick(60);
  b.send.removeAttribute('disabled');
  c.tick(60);
  assert.equal(c.clicks.length, 1, 'an asynchronous native enable must not lose the shortcut');
  assert.equal(c.sets.length, written, 'polling must not reset native enablement by rewriting Quill');
  c.emit({ type: 'send' }, 1);
  assert.equal(c.clicks.length, 1);
});

test('editing cancels a pending send rather than posting the newer draft', async () => {
  const c = content(); await c.start(); const b = c.native(1);
  c.emit({ type: 'change', html: '<p>First draft</p>', text: 'First draft', words: 2 }, 1);
  c.emit({ type: 'send' }, 1);
  c.emit({ type: 'change', html: '<p>Still editing</p>', text: 'Still editing', words: 2 }, 1);
  b.send.removeAttribute('disabled'); c.tick(60);
  assert.equal(c.clicks.length, 0, 'new text requires a new send gesture');
});

test('a pending send expires and is cancelled when its box closes', async () => {
  const c = content(); await c.start(); const b = c.native(1);
  let now = 10000;
  c.ctx.Date = class extends Date { static now() { return now; } };
  c.emit({ type: 'change', html: '<p>Wait briefly</p>', text: 'Wait briefly', words: 2 }, 1);
  c.emit({ type: 'send' }, 1);
  now += 1001; b.send.removeAttribute('disabled'); c.tick(60);
  assert.equal(c.clicks.length, 0, 'a stale shortcut cannot send later');
  b.send.setAttribute('disabled', ''); c.emit({ type: 'send' }, 1);
  c.emit({ type: 'native' }, 1);
  assert.equal([...c.timers.values()].filter((t) => t.ms === 60).length, 0);
});

test('an assignment\'s paper frame opens with its key, so it loads the student\'s paper and never a stand-in', async () => {
  const c = content({ fixture: 'attempt', pathname: '/ultra/courses/_101_1/assessment/_7_1/attempt/create' }); await c.start();
  const init = c.ports[0]?.sent.find((m) => m.type === 'init');
  assert.equal(init?.mode, 'paper');
  assert.deepEqual({ ...init.context.paper }, { school: 'school.blackboard.com', user: '_900_1', course: '_101_1', content: '_7_1', url: 'https://school.blackboard.com/ultra/courses/_101_1/assessment/_7_1/attempt/create' });
});

test('a paper frame still opens, under a stand-in key, when the student\'s id is unknown', async () => {
  const c = content({ fixture: 'attempt', pathname: '/ultra/courses/_101_1/assessment/_7_1/attempt/create', account: async () => { throw new Error('401'); } }); await c.start();
  const init = c.ports[0]?.sent.find((m) => m.type === 'init');
  assert.equal(init?.mode, 'paper');
  assert.equal(init.context.paper, undefined);
});

test('a paper whose frame can\'t come back gives Ultra its editor back as it was, never a text field of Ultra\'s own text', async () => {
  const c = content({ fixture: 'attempt', pathname: '/ultra/courses/_101_1/assessment/_7_1/attempt/create' }); await c.start();
  const b = c.native(), frame = c.doc.querySelector('iframe.gz-writer');
  assert.equal(b.root.style.display, 'none');
  c.ctx.chrome.runtime.sendMessage = async () => { throw new Error('Extension context invalidated.'); };
  frame.dispatchEvent({ type: 'load' });
  await c.boot(c.doc.querySelector('iframe.gz-writer'));
  assert.ok(!c.doc.querySelector('[data-gz-writer-recovery]'), 'the paper is in Writer\'s storage, not Ultra\'s box');
  assert.ok(!c.doc.querySelector('iframe.gz-writer'));
  assert.notEqual(b.root.style.display, 'none', 'Ultra\'s own editor is back');
});

test('an assignment\'s paper keeps its frame when Ultra numbers the attempt in its address', async () => {
  const c = content({ fixture: 'attempt', pathname: '/ultra/courses/_101_1/assessment/_7_1/attempt/create' }); await c.start();
  const frame = c.doc.querySelector('iframe.gz-writer');
  c.location.pathname = '/ultra/courses/_101_1/assessment/_7_1/attempt/_31_1';
  c.ctx.GZ_WRITER.pass();
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.ok(frame.isConnected, 'the same paper, the same frame');
  assert.equal(c.doc.querySelectorAll('iframe.gz-writer').length, 1);
});
