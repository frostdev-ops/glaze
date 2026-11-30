const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const page = require('../helpers/writer-submit-page.cjs');

test('review: replayed or renewed sheet runs cannot click Ultra Submit twice, even after footer remount', async () => {
  const p = page();
  await p.go();
  assert.equal(p.clicks.length, 1);
  const old = p.button(), fresh = old.cloneNode(true);
  fresh.setAttribute('data-analytics-id', old.getAttribute('data-analytics-id'));
  fresh.getClientRects = () => [{}]; old.replaceWith(fresh);
  await p.go();
  await p.go({ run: 2 });
  assert.equal(p.clicks.length, 1, 'the native submit was already dispatched for this attempt');
});

test('review: worker serializes a durable attempt claim across tabs and worker restarts', async () => {
  const make = require('../helpers/worker-env.cjs');
  const worker = (opts) => make({ ...opts, ...(process.env.WRITER_SUBMIT_WORKER_SOURCE && { background: require('node:fs').readFileSync(process.env.WRITER_SUBMIT_WORKER_SOURCE, 'utf8') }) });
  const store = { sync: { enabled: true, enhance: { writer: true } }, local: { ultra: [] }, session: {} };
  const w = worker({ store });
  const url = 'https://school.blackboard.com/ultra/courses/_101_1/assessment/_7_1/attempt/create';
  const sender = (id) => ({ id: 'glaze', url, frameId: 0, documentId: `doc-${id}`, tab: { id, url } });
  const m = { type: 'glaze:writerSubmit', op: 'claim', token: 'a'.repeat(36), user: '_900_1' };
  w.context.chrome.tabs.get = async (id) => sender(id).tab;
  w.context.chrome.scripting.executeScript = async ({ target }) => [{ frameId: 0, documentId: `doc-${target.tabId}`, result: { href: url, origin: 'https://school.blackboard.com', ancestors: [], attemptKind: 'assignment' } }];
  assert.equal((await w.send({ type: 'glaze:attempt-kind', kind: 'assignment' }, sender(1))).ok, true);
  await w.send({ type: 'glaze:attempt-kind', kind: 'assignment' }, sender(2));
  const both = await Promise.all([w.send(m, sender(1)), w.send({ ...m, token: 'b'.repeat(36) }, sender(2))]);
  assert.equal(both.filter((r) => r?.ok).length, 1, 'only one tab may attach and submit');
  const winner = both[0]?.ok ? 1 : 2, token = winner === 1 ? m.token : 'b'.repeat(36);
  assert.equal((await w.send({ ...m, op: 'commit', token }, sender(winner))).ok, true);
  const restarted = worker({ store });
  assert.equal((await restarted.send({ ...m, token: 'c'.repeat(36) }, sender(2))).ok, false, 'a dispatched attempt stays fenced after MV3 restart');
  assert.equal((await restarted.send(m, { ...sender(4), id: 'other' })).ok, false);
});

test('review: an edited retry never submits cached bytes or uploads a second copy', async () => {
  const p = page({ enabled: false });
  await p.go();
  await p.tick(16000);
  assert.equal(p.uploads.length, 1);
  p.setEnabled(true);
  await p.go({ run: 2, bytes: new Uint8Array([9, 8, 7]).buffer });
  assert.equal(p.clicks.length, 0, 'the listed bytes belong to the earlier paper');
  assert.equal(p.uploads.length, 1, 'changed bytes require review in Blackboard, never a second attachment');
});

test('review: a timed-out upload is not repeated when the student retries', async () => {
  const p = page({ listed: false });
  await p.go(); await p.tick(31000);
  await p.go({ run: 2 });
  assert.equal(p.uploads.length, 1, 'the first upload may still finish in Ultra');
  assert.equal(p.clicks.length, 0);
});

test('review: a pre-existing filename is a conflict', async () => {
  const existing = page(); existing.addRow('Rivera_Essay2.docx');
  await existing.go();
  assert.equal(existing.uploads.length, 0, 'do not add a second same-named attachment');
  assert.equal(existing.clicks.length, 0);
});

test('review: unrelated properties dialogs are never saved', async () => {
  const p = page({ listed: false });
  const { El } = require('../stand-in-dom.js');
  const dialog = new El('div', p.doc), save = new El('button', p.doc);
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-labelledby', 'file-properties-dialog-title');
  save.setAttribute('data-analytics-id', 'editor.modelEditAttachment.dialogFooter.save.button');
  dialog.append(save); p.doc.body.append(dialog);
  await p.go();
  assert.equal(p.clicks.includes(save), false, 'a dialog from another attachment is not this run');
});

test('review: hand-back while the React input mounts stops every later upload', async () => {
  const p = page(); const area = p.input.parentElement;
  p.input.remove(); await p.go();
  p.own(false); area.append(p.input); await p.tick(2000);
  assert.equal(p.uploads.length, 0, 'ownership must be rechecked after waiting for the input');
  assert.equal(p.clicks.length, 0);
});

test('review: changed native text while Submit enables never sends a partial note', async () => {
  const p = page({ enabled: false });
  await p.go({ note: 'The whole note.' });
  p.setText('The whole'); p.setEnabled(true); await p.tick();
  assert.equal(p.clicks.length, 0, 'verify the native text again immediately before Submit');
});

test('review: Save and Close replies are correlated, including timers and double clicks', async () => {
  const p = page(); const L = require('../../extension/writer/writer-submit.js'), b = L.footer(p.box.editor).save;
  b.disabled = false; b.removeAttribute('disabled'); b.className = '';
  p.fire(b, 'click'); p.fire(b, 'click');
  const saves = p.sent.filter((m) => m.type === 'submit:save');
  assert.equal(saves.length, 1, 'coalesce a second Save and Close while saving');
  p.hear({ type: 'submit:saved', request: 'stale', ok: true });
  assert.equal(p.clicks.length, 0, 'an earlier save reply must not release this close');
  p.hear({ type: 'submit:saved', request: saves[0].request, ok: true });
  assert.equal(p.clicks.length, 1);
  assert.equal(p.uploads.length, 0);
});

test('review: cancelling the sheet while upload runs prevents the final native click', async () => {
  const p = page({ listed: false });
  await p.go(); p.hear({ type: 'submit:cancel', run: 1 });
  p.addRow('Rivera_Essay2.docx'); await p.tick();
  assert.equal(p.clicks.length, 0);
});

test('review: replacing a listed row with the same name does not prove the original upload', async () => {
  const p = page({ enabled: false }); await p.go(); await p.tick(16000);
  const L = require('../../extension/writer/writer-submit.js');
  L.listings(L.areaOf(p.box.editor), 'Rivera_Essay2.docx')[0].remove();
  p.addRow('Rivera_Essay2.docx'); p.setEnabled(true); await p.go({ run: 2 });
  assert.equal(p.clicks.length, 0, 'a replacement same-named file has unknown bytes');
});

test('review: an empty note selection on retry cannot submit the previous note', async () => {
  const p = page({ enabled: false }); await p.go({ note: 'An earlier note.' }); await p.tick(16000);
  p.setEnabled(true); await p.go({ run: 2, note: '' });
  assert.equal(p.clicks.length, 0, 'the stale note must be reviewed or removed first');
});

test('review: changing the paper identity during upload cannot submit the earlier paper', async () => {
  const p = page({ listed: false }); await p.go();
  p.box.context.paper = { ...p.box.context.paper, user: '_901_1' };
  p.addRow('Rivera_Essay2.docx'); await p.tick();
  assert.equal(p.clicks.length, 0, 'the transaction belongs to the original student and paper');
});

test('review: a frame for a different paper cannot upload into this attempt', async () => {
  const p = page(); await p.go({ key: 'school.blackboard.com|_900_1|_101_1|_99_1' });
  assert.equal(p.uploads.length, 0);
  assert.equal(p.clicks.length, 0);
});

test('review: a cancellation arriving before a delayed go still revokes that run', async () => {
  const p = page(); p.hear({ type: 'submit:cancel', run: 1 }); await p.go();
  assert.equal(p.uploads.length, 0);
  assert.equal(p.clicks.length, 0);
});

test('handIn honours here even when an identical file was already listed', async () => {
  const p = page(), file = { name: 'one.pdf', mime: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) };
  assert.equal(await p.ctx.GZ_WRITER_SUBMIT.handIn(p.box, file), null);
  assert.equal(await p.ctx.GZ_WRITER_SUBMIT.handIn(p.box, file, () => false), 'page');
  assert.equal(p.uploads.length, 1);
});

test('handIn accepts byte views and returns codes for unreadable or failed dispatches', async () => {
  const p = page(), file = { name: 'one.pdf', mime: 'application/pdf', bytes: new Uint16Array(new Uint8Array([8, 9, 10, 11, 12, 13]).buffer, 2, 2) };
  assert.equal(await p.ctx.GZ_WRITER_SUBMIT.handIn(p.box, file), null);
  assert.deepEqual([...new Uint8Array(await p.uploads[0].arrayBuffer())], [10, 11, 12, 13]);
  assert.equal(await p.ctx.GZ_WRITER_SUBMIT.handIn(p.box, null), 'file');
  const bytes = new ArrayBuffer(3); structuredClone(bytes, { transfer: [bytes] });
  assert.equal(await p.ctx.GZ_WRITER_SUBMIT.handIn(p.box, { ...file, bytes }), 'file');
  const q = page(); q.input.dispatchEvent = () => { throw new Error('input gone'); };
  assert.equal(await q.ctx.GZ_WRITER_SUBMIT.handIn(q.box, file), 'review');
  assert.equal(q.clicks.length, 0);
});

test('a partial attachment failure names the failed file and every possible retained upload', async () => {
  const p = page({ listed: false });
  p.input.addEventListener('change', () => { if (p.uploads.length === 1) p.addRow(p.uploads[0].name); });
  await p.go({ files: [{ name: 'Notes.pdf', mime: 'application/pdf', bytes: new Uint8Array([4]).buffer }] });
  await p.tick(31000);
  assert.equal(p.clicks.length, 0);
  const failure = p.sent.filter((m) => m.type === 'submit:done').at(-1);
  assert.equal(failure.error, 'attach');
  assert.equal(failure.file, 'Notes.pdf');
  assert.deepEqual([...failure.retained], ['Rivera_Essay2.docx', 'Notes.pdf']);
});

test('replacing an earlier attachment while the last file uploads never proves the original bytes', async () => {
  const p = page({ listed: false });
  p.input.addEventListener('change', () => { if (p.uploads.length === 1) p.addRow(p.uploads[0].name); });
  await p.go({ files: [{ name: 'Notes.pdf', mime: 'application/pdf', bytes: new Uint8Array([4]).buffer }] });
  require('../../extension/writer/writer-submit.js').listings(require('../../extension/writer/writer-submit.js').areaOf(p.box.editor), 'Rivera_Essay2.docx')[0].remove();
  p.addRow('Rivera_Essay2.docx'); p.addRow('Notes.pdf'); await p.tick();
  assert.equal(p.clicks.length, 0);
});

test('compact attachment retries reuse the note once and reject earlier text changes', async () => {
  const p = page({ enabled: false }); let writes = 0;
  p.doc.addEventListener('gz-writer:append', (e) => {
    const m = JSON.parse(e.detail); writes++;
    p.setText(p.box.editor.textContent + '\n\n' + m.text + '\n');
    p.doc.dispatchEvent(new CustomEvent('gz-writer:done', { detail: JSON.stringify({ id: m.id, ok: true }) }));
  });
  p.setText('Original draft\n');
  const message = { name: null, bytes: null, append: true, note: 'Attached: Notes.pdf', files: [{ name: 'Notes.pdf', mime: 'application/pdf', bytes: new Uint8Array([4]).buffer }] };
  await p.go(structuredClone(message)); await p.tick(16000);
  await p.go({ ...structuredClone(message), run: 2 }); await p.tick(16000);
  assert.equal(writes, 1);
  p.setText('Changed draft\n\nAttached: Notes.pdf\n'); p.setEnabled(true);
  await p.go({ ...structuredClone(message), run: 3 });
  assert.equal(p.clicks.length, 0);
});

test('the page harness waits for an actual asynchronous digest before asserting native effects', async () => {
  let release, settled = false;
  const p = page({ hash: async (...args) => { await new Promise((r) => { release = r; }); return crypto.subtle.digest(...args); } });
  const going = p.go().then(() => { settled = true; });
  while (!release) await new Promise(setImmediate);
  assert.equal(settled, false);
  release(); await going;
  assert.equal(p.clicks.length, 1);
});

// ---- an attempt inside a course tab (navigation/page/coursetabs.js): Course tabs on, an assignment opened from the outline
// lands in the course tab's frame (live 2026-11-30: frame 24), never the tab's page. Its Submit, claim, review and the AI's
// attempt evidence count from Glaze's own course-tab frame only (test/helpers/ctab-tab.cjs).
const ctab = (() => {
  const ULTRA = 'https://school.blackboard.com';
  const at = {
    STREAM: `${ULTRA}/ultra/stream`, OUTLINE: `${ULTRA}/ultra/courses/_101_1/outline`,
    ATTEMPT: `${ULTRA}/ultra/courses/_101_1/assessment/_7_1/attempt/create`, TEST: `${ULTRA}/ultra/courses/_101_1/assessment/_8_1/attempt/_31_1`,
  };
  const world = (frames = { 24: { doc: 'ctab-doc', href: at.ATTEMPT, loadedAt: at.OUTLINE } }) => {
    const make = require('../helpers/worker-env.cjs');
    const store = { sync: { enabled: true, enhance: { writer: true } }, local: { ultra: [] }, session: {} };
    const w = make({ store });
    return { w, store, ...require('../helpers/ctab-tab.cjs')(w, { top: { url: at.STREAM, doc: 'top-doc' }, frames }) };
  };
  const submit = (op, token, page = at.ATTEMPT) => ({ type: 'glaze:writerSubmit', op, token, user: '_900_1', page });
  const kind = (k, page = at.ATTEMPT) => ({ type: 'glaze:attempt-kind', kind: k, page });
  return { ...at, world, submit, kind, token: () => crypto.randomUUID() };
})();

test('a course tab\'s frame on an assignment claims, commits and reviews its Submit, its sender still naming where it loaded', async () => {
  const { w, sender, tab } = ctab.world();
  assert.deepEqual(await w.send(ctab.kind('assignment'), sender(24)), { ok: true }, 'the frame\'s evidence that this is an assignment');
  const a = ctab.token();
  assert.deepEqual(await w.send(ctab.submit('claim', a), sender(24)), { ok: true }, 'the claim from the course tab');
  tab.frames[31] = { doc: 'sibling-doc', href: ctab.ATTEMPT };
  for (const op of ['release', 'commit']) assert.deepEqual(await w.send(ctab.submit(op, a), sender(31)), { ok: false }, op);
  assert.deepEqual(await w.send(ctab.submit('commit', a), sender(24)), { ok: true }, 'its dispatch is recorded');
  assert.deepEqual(await w.send(ctab.submit('reopen', a), sender(31)), { ok: false }, 'only the dispatching document may reopen');
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token()), sender(24)), { ok: false }, 'and fences the attempt');
  assert.equal([...tab.frames[24].element.attrs.keys()].length, 0, 'no mark is left on the course tab');
  // Another course tab's attempt: a run that may have uploaded, then the student's review in Blackboard's editor.
  tab.frames[30] = { doc: 'ctab-doc-2', href: ctab.ATTEMPT.replace('_7_1', '_9_1'), name: 'gz-ctab:_101_1' };
  const page = tab.frames[30].href, b = ctab.token();
  assert.deepEqual(await w.send(ctab.kind('assignment', page), sender(30)), { ok: true });
  assert.deepEqual(await w.send(ctab.submit('claim', b, page), sender(30)), { ok: true });
  assert.deepEqual(await w.send(ctab.submit('review', b, page), sender(30)), { ok: true }, 'the review from the frame that ran it');
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token(), page), sender(30)), { ok: true }, 'the attempt is free again');
});

test('a frame that isn\'t one of Glaze\'s course tabs gives no attempt evidence and claims nothing, even with evidence on record', async () => {
  const foreign = {
    'a frame of Ultra\'s own in the page': { owned: false, name: '' },
    'a page-made frame named as a course tab': { owned: false },
    'a frame inside a course tab': { parent: 24 },
    'an LTI tool': { href: 'https://tool.example.com/ultra/courses/_101_1/assessment/_7_1/attempt/create' },
    'a course tab of a page with Glaze off': { top: { on: false } },
    'a course tab of a page without Glaze': { top: { glaze: false } },
    'a frame with no document id': { doc: undefined },
  };
  for (const [why, f] of Object.entries(foreign)) {
    const { top: change = {}, ...frame } = f;
    const { w, sender, tab } = ctab.world({ 24: { doc: 'ctab-doc', href: ctab.ATTEMPT, loadedAt: ctab.OUTLINE }, 31: { doc: 'other-doc', href: ctab.ATTEMPT, ...frame } });
    Object.assign(tab.top, change);
    assert.deepEqual(await w.send(ctab.kind('assignment', tab.frames[31].href), sender(31)), { ok: false }, `${why}: no evidence`);
    // As if it had been recorded: the claim's own check still refuses it.
    if (tab.frames[31].doc) await vm.runInContext('(k, v) => { aiHydrated = true; aiAttempts.set(k, v); }', w.context)(`5|${tab.frames[31].doc}`,
      { page: tab.frames[31].href, kind: 'assignment', frameId: 31, documentId: tab.frames[31].doc });
    const t = ctab.token();
    assert.deepEqual(await w.send(ctab.submit('claim', t, tab.frames[31].href), sender(31)), { ok: false }, `${why}: no claim`);
    assert.deepEqual(await w.send(ctab.submit('review', t, tab.frames[31].href), sender(31)), { ok: false }, `${why}: no review`);
  }
});

test('a course tab\'s frame on a test gets no AI for its Writer and claims no Submit', async () => {
  const { w, sender, tab } = ctab.world({ 24: { doc: 'ctab-doc', href: ctab.TEST, kind: 'test', loadedAt: ctab.OUTLINE } });
  const writer = { id: 'glaze', frameId: 40, documentId: 'writer-doc', url: 'chrome-extension://x/writer.html', origin: 'chrome-extension://x', tab: { id: 5, url: ctab.STREAM } };
  await vm.runInContext('aiFrameHost', w.context)(writer, sender(24));
  assert.deepEqual(await w.send(ctab.kind('test', ctab.TEST), sender(24)), { ok: true });
  const ai = (feature) => vm.runInContext('aiSender', w.context)(writer, { op: 'run', feature });
  for (const feature of ['completion', 'writing']) assert.equal(await ai(feature), 'attempt', `${feature}: a test is never known to be an assignment`);
  assert.deepEqual(await w.send(ctab.kind('assignment', ctab.TEST), sender(24)), { ok: false }, 'the live test cannot give assignment evidence');
  assert.notEqual(w.store.session.aiAttempts?.['5|ctab-doc']?.kind, 'assignment');
  for (const feature of ['completion', 'writing']) assert.equal(await ai(feature), 'attempt', feature);
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token(), ctab.TEST), sender(24)), { ok: false });
  // The same course tab on an assignment: Writer's AI may run there.
  Object.assign(tab.frames[24], { href: ctab.ATTEMPT, kind: 'assignment', doc: 'ctab-doc-2' });
  await vm.runInContext('aiFrameHost', w.context)(writer, sender(24));
  assert.deepEqual(await w.send(ctab.kind('assignment'), sender(24)), { ok: true });
  assert.equal(await ai('writing'), true, 'Writer\'s AI on an assignment in a course tab');
});

test('a course tab\'s attempt evidence holds for its own document at its own page only, across the frame\'s navigations', async () => {
  const { w, sender, tab } = ctab.world();
  const f = tab.frames[24];
  assert.deepEqual(await w.send(ctab.kind('assignment'), sender(24)), { ok: true });
  // Ultra routes the frame in-app to a test: the same document, another page.
  Object.assign(f, { href: ctab.TEST, kind: 'test' });
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token(), ctab.TEST), sender(24)), { ok: false }, 'the test claims nothing');
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token(), ctab.ATTEMPT), sender(24)), { ok: false }, 'nor the address the evidence was for');
  // A load in the frame, back on the assignment: a new document in the same frame id.
  const old = sender(24);
  Object.assign(f, { href: ctab.ATTEMPT, kind: 'assignment', doc: 'ctab-doc-next' });
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token()), old), { ok: false }, 'the old document is gone');
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token()), sender(24)), { ok: false }, 'the new document has not reported');
  assert.deepEqual(await w.send(ctab.kind('assignment'), sender(24)), { ok: true });
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token()), sender(24)), { ok: true }, 'its own report admits it');
  // Nor does a course tab's evidence count for the tab's page, or the page's for a course tab.
  assert.deepEqual(await w.send(ctab.submit('claim', ctab.token()), { ...sender(0), url: ctab.ATTEMPT }), { ok: false });
});

test('checking a course-tab document leaves no public mark, including when the top page cannot answer', async () => {
  for (const interrupted of [true, false]) {
    const { w, sender, tab, element } = ctab.world();
    const el = element(tab.frames[24]), seen = new Set();
    const script = w.context.chrome.scripting.executeScript;
    w.context.chrome.scripting.executeScript = async (args) => {
      if (interrupted && args.target.frameIds?.[0] === 0) throw Error('top page unavailable');
      const result = await script(args);
      for (const name of el.attrs.keys()) seen.add(name);
      return result;
    };
    assert.deepEqual(await w.send(ctab.kind('assignment'), sender(24)), { ok: !interrupted });
    assert.equal(el.attrs.size, 0, 'no leftover attribute');
    assert.equal(seen.size, 0, 'the page never sees a credential in the DOM');
  }
});

for (const op of ['report', 'claim', 'review']) test(`a course-tab ${op} checks the document and route after the owner lookup`, async () => {
  for (const change of [{ doc: 'replacement' }, { href: ctab.TEST, kind: 'test' }, { kind: 'test' }, { name: 'gz-ctab:standby' }]) {
    const { w, sender, tab } = ctab.world();
    const from = sender(24), token = ctab.token();
    if (op !== 'report') assert.deepEqual(await w.send(ctab.kind('assignment'), from), { ok: true });
    if (op === 'review') assert.deepEqual(await w.send(ctab.submit('claim', token), from), { ok: true });
    const script = w.context.chrome.scripting.executeScript;
    w.context.chrome.scripting.executeScript = async (args) => {
      const result = await script(args);
      if (args.target.frameIds?.[0] === 0) Object.assign(tab.frames[24], change);
      return result;
    };
    const m = op === 'report' ? ctab.kind('assignment') : ctab.submit(op, token);
    assert.deepEqual(await w.send(m, from), { ok: false }, JSON.stringify(change));
    if (op === 'report') assert.equal(w.store.session.aiAttempts?.['5|ctab-doc']?.kind === 'assignment', false);
  }
});

test('a course tab can only authorize the course Glaze holds it for', async () => {
  const { w, sender, tab } = ctab.world();
  const other = ctab.ATTEMPT.replace('_101_1', '_102_1');
  tab.frames[24].href = other;
  assert.deepEqual(await w.send(ctab.kind('assignment', other), sender(24)), { ok: false });
});

test('a framed claim and review recheck the top page after it routes to an assessment', async () => {
  for (const op of ['claim', 'review']) {
    const { w, sender, tab } = ctab.world();
    const token = ctab.token();
    assert.deepEqual(await w.send(ctab.kind('assignment'), sender(24)), { ok: true });
    if (op === 'review') assert.deepEqual(await w.send(ctab.submit('claim', token), sender(24)), { ok: true });
    tab.top.url = ctab.TEST;
    assert.deepEqual(await w.send(ctab.submit(op, token), sender(24)), { ok: false }, op);
  }
});

test('stored assignment evidence stops admitting AI when the course tab returns to standby', async () => {
  const { w, sender, tab } = ctab.world();
  const f = tab.frames[24];
  f.loadedAt = ctab.STREAM.replace('/stream', '/profile');
  const writer = { id: 'glaze', frameId: 40, documentId: 'writer-doc', url: 'chrome-extension://x/writer.html', origin: 'chrome-extension://x', tab: sender(24).tab };
  await vm.runInContext('aiFrameHost', w.context)(writer, sender(24));
  const gate = vm.runInContext('aiSender', w.context);
  assert.deepEqual(await w.send(ctab.kind('assignment'), sender(24)), { ok: true }, 'adopted from the profile');
  const token = ctab.token();
  assert.deepEqual(await w.send(ctab.submit('claim', token), sender(24)), { ok: true });
  const features = ['writing', 'completion'];
  assert.deepEqual(await Promise.all(features.map((feature) => gate(writer, { op: 'run', feature }))), [true, true]);
  assert.equal(await gate(sender(24), { op: 'run', feature: 'ask' }), true);
  f.name = 'gz-ctab:standby';
  for (const feature of features) assert.equal(await gate(writer, { op: 'run', feature }), 'attempt', feature);
  assert.equal(await gate(sender(24), { op: 'run', feature: 'ask' }), false);
  assert.deepEqual(await w.send(ctab.submit('release', token), sender(24)), { ok: true }, 'the document can settle its own claim');
});
