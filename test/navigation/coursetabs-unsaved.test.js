// Unsaved work in a course tab's frame (navigation/page/coursetabs.js): text the student typed that is still in a field,
// asked of the frame's own Glaze whenever the page around needs room, never a flag left set by any edit. A filter picked,
// a box ticked, a search typed or a form sent doesn't keep a frame; typed text, Writer's unsent box and a tool the student
// went into do, and the refusal keeps its words. The owner's report (2026-12-03): "cannot open course tab… despite not
// having any unfinished work"; the page itself: checks/diagnostics/coursetabs-report-check.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { page, glaze, settle, origin, L } = require('../helpers/coursetabs-page.cjs');

const NOTICE = 'Close a course tab before opening another to keep your unsaved work.';
class CustomEvent { constructor(type, o) { this.type = type; this.detail = o?.detail; } }

// ---- in a tab's frame: what its Glaze answers ----
const inFrame = () => {
  const p = page();
  p.doc.dispatchEvent = p.fire;
  p.doc.defaultView = { addEventListener: p.on };
  const g = glaze(p, {}, (c) => { c.GZ_CTX.tabFrame = '_2_1'; c.CustomEvent = CustomEvent; c.URL = URL; });
  const ask = () => JSON.parse(JSON.stringify(p.doc.__gzCourseTabWork()));
  // A field of this page; the student's keys are a beforeinput, the text changing, then an input.
  const field = (localName, more = {}) => ({ localName, type: localName === 'input' ? 'text' : undefined, value: '', defaultValue: '', isConnected: true, ownerDocument: p.doc,
    getAttribute: () => null, closest: () => null, ...more });
  const key = (el, text, trusted = true) => {
    const e = { isTrusted: trusted, target: el, composedPath: () => [el] };
    p.fire({ type: 'beforeinput', ...e });
    if ('textContent' in el && el.isContentEditable) el.textContent = text; else el.value = text;
    p.fire({ type: 'input', ...e });
  };
  return { p, g, ask, field, key };
};

test('a filter picked, a box ticked, a radio chosen or a search typed is no unsaved work', () => {
  const { p, ask, field, key } = inFrame();
  const select = field('select'), tick = field('input', { type: 'checkbox' }), radio = field('input', { type: 'radio' });
  for (const el of [select, tick, radio]) for (const type of ['input', 'change']) p.fire({ type, isTrusted: true, target: el, composedPath: () => [el] });
  key(field('input', { type: 'search' }), 'week 3');
  key(field('input', { placeholder: 'Search content' }), 'week 3');
  key(field('input', { getAttribute: (k) => (k === 'aria-label' ? 'Filter by name' : null) }), 'quiz');
  assert.deepEqual(ask(), []);
});

test('a field only named like a search box (research, a researcher\'s name) is a field: its typed text counts', () => {
  const { ask, field, key } = inFrame();
  key(field('input', { name: 'research' }), 'Topic');
  key(field('input', { id: 'researcherName', placeholder: 'Researched by' }), 'Me');
  key(field('input', { id: 'courseSearch' }), 'week 3');
  assert.deepEqual(ask(), [{ kind: 'input:text', n: 2 }]);
});

test('typed text still in a textarea, a text input or a contenteditable is unsaved work; cleared or removed, it is not', () => {
  const { ask, field, key } = inFrame();
  const area = field('textarea'), line = field('input', { type: 'email' });
  const host = field('div', { isContentEditable: true, textContent: '', parentElement: { isContentEditable: false } });
  const inner = field('p', { isContentEditable: true, parentElement: host });
  key(area, 'My answer');
  key(line, 'me@school.test');
  key(host, 'A reply');
  assert.deepEqual(ask(), [{ kind: 'textarea', n: 1 }, { kind: 'input:email', n: 1 }, { kind: 'contenteditable', n: 1 }]);
  // A key in a paragraph inside the editor is the editor's.
  key(inner, 'more');
  assert.deepEqual(ask().find((x) => x.kind === 'contenteditable'), { kind: 'contenteditable', n: 1 });
  area.value = ''; line.isConnected = false; host.textContent = '';
  assert.deepEqual(ask(), [], 'text cleared (a post sent), a field gone');
});

test('a field\'s own text before the first key is no unsaved work, and untrusted events never count', () => {
  const { ask, field, key } = inFrame();
  const edit = field('textarea', { value: 'Saved post', defaultValue: '' });
  key(edit, 'Saved post!');
  assert.deepEqual(ask(), [{ kind: 'textarea', n: 1 }]);
  edit.value = 'Saved post';
  assert.deepEqual(ask(), [], 'back to what the page gave it');
  key(field('textarea'), 'scripted', false);
  assert.deepEqual(ask(), []);
});

test('a sent form\'s text is no unsaved work until typed in again', () => {
  const { p, ask, field, key } = inFrame();
  const form = { contains: (x) => x === title };
  const title = field('input', { form, name: 'title' });
  key(title, 'Draft title');
  assert.equal(ask().length, 1);
  p.fire({ type: 'submit', isTrusted: true, target: form, composedPath: () => [form] });
  assert.deepEqual(ask(), []);
  key(title, 'Draft title, v2');
  assert.deepEqual(ask(), [{ kind: 'input:text', n: 1 }]);
});

const frameEl = (p, src, more = {}) => {
  const on = {};
  return { localName: 'iframe', src, ownerDocument: p.doc, isConnected: true, contentDocument: null, matches: () => false, closest: () => null,
    addEventListener: (t, f) => { on[t] = f; }, load: () => on.load?.(), ...more };
};

test('another site\'s embed counts once the student went into it, until it navigates; a video player or Glaze\'s own frame never', () => {
  const { p, ask } = inFrame();
  const tool = frameEl(p, 'https://lti.tool.test/launch?x=1');
  p.doc.activeElement = frameEl(p, 'https://www.youtube.com/embed/abc');
  p.fire({ type: 'blur' }); p.clock.tick(1);
  p.doc.activeElement = frameEl(p, 'safari-web-extension://glaze/options.html');
  p.fire({ type: 'blur' }); p.clock.tick(1);
  assert.deepEqual(ask(), []);
  assert.deepEqual(ask(), [], 'an embed on the page, never gone into, is nothing');
  p.doc.activeElement = tool;
  p.fire({ type: 'blur' }); p.clock.tick(1);
  assert.deepEqual(ask(), [{ kind: 'embed', n: 1 }], 'the report counts tools without disclosing their potentially personal subdomains');
  tool.load();
  assert.deepEqual(ask(), [], 'navigated: what was in it is gone already');
});

test('a read-only document viewer gone into (to scroll a file) is no unsaved work; a tool on the same hosts\' other paths is', () => {
  const { p, ask } = inFrame();
  for (const src of ['https://canvadocs.instructure.com/1/sessions/abc/view?theme=dark', 'https://iad.canvadocs.instructure.com/1/sessions/x/view',
    'https://view.officeapps.live.com/op/embed.aspx?src=x', 'https://docs.google.com/viewer?url=x', 'https://docs.google.com/gview?url=x',
    'https://drive.google.com/file/d/abc/preview', 'https://app.box.com/embed/s/abc', 'https://onedrive.live.com/embed?resid=x']) {
    p.doc.activeElement = frameEl(p, src);
    p.fire({ type: 'blur' }); p.clock.tick(1);
    assert.deepEqual(ask(), [], src);
  }
  p.doc.activeElement = frameEl(p, 'https://docs.google.com/document/d/abc/edit');
  p.fire({ type: 'blur' }); p.clock.tick(1);
  assert.deepEqual(ask(), [{ kind: 'embed', n: 1 }], 'a Google Doc open for editing still counts');
});

test('Writer\'s box counts while the site\'s editor under it holds other text than when the student went in, until it is sent', () => {
  const { p, ask, field } = inFrame();
  const ed = field('div', { isContentEditable: true, textContent: '' });
  const root = { matches: (s) => s === '[data-gz-writer]', querySelector: (s) => (s === '.ql-editor' ? ed : null) };
  p.doc.activeElement = frameEl(p, 'safari-web-extension://glaze/writer.html?host=x', { matches: (s) => s === '[data-gz-writer-frame]', nextElementSibling: root });
  p.fire({ type: 'blur' }); p.clock.tick(1);
  assert.deepEqual(ask(), []);
  ed.textContent = 'Typed in Writer, kept in step';
  assert.deepEqual(ask(), [{ kind: 'writer', n: 1 }]);
  ed.textContent = '';
  assert.deepEqual(ask(), [], 'posted: the site cleared its editor');
});

test('focus gone straight from one embed into Writer still counts when asked; a tool that navigated stays let go of', () => {
  const { p, ask, field } = inFrame();
  const tool = frameEl(p, 'https://lti.tool.test/launch');
  p.doc.activeElement = tool;
  p.fire({ type: 'blur' }); p.clock.tick(1);
  tool.load();
  assert.deepEqual(ask(), [], 'still focused, but navigated');
  // From the tool into Writer: no document here is blurred.
  const ed = field('div', { isContentEditable: true, textContent: '' });
  const root = { matches: (s) => s === '[data-gz-writer]', querySelector: (s) => (s === '.ql-editor' ? ed : null) };
  p.doc.activeElement = frameEl(p, 'safari-web-extension://glaze/writer.html', { matches: (s) => s === '[data-gz-writer-frame]', nextElementSibling: root });
  assert.deepEqual(ask(), []);
  ed.textContent = 'Typed in Writer';
  assert.deepEqual(ask(), [{ kind: 'writer', n: 1 }]);
});

test('text typed in a same-origin embedded document (an editor\'s own frame) counts, and goes with that frame', () => {
  const { p, ask } = inFrame();
  const events = new Map();
  const innerDoc = { activeElement: null, addEventListener: (t, f) => events.set(t, f) };
  const holder = frameEl(p, 'about:blank', { contentDocument: innerDoc });
  innerDoc.defaultView = { frameElement: holder, addEventListener() {} };
  p.doc.activeElement = holder;
  p.fire({ type: 'blur' }); p.clock.tick(1);
  const body = { localName: 'body', isContentEditable: true, textContent: '', isConnected: true, ownerDocument: innerDoc, parentElement: { isContentEditable: false } };
  const e = { isTrusted: true, target: body, composedPath: () => [body] };
  events.get('beforeinput')(e); body.textContent = 'Essay'; events.get('input')(e);
  assert.deepEqual(ask(), [{ kind: 'contenteditable', n: 1 }]);
  holder.isConnected = false;
  assert.deepEqual(ask(), []);
});

// ---- the page around: room for a fifth course ----
const course = (i) => `_${i}_1`;
const around = (answers) => {
  const p = page(), logs = [];
  let state = null;
  const local = { [L.storeKey(origin, '_9_1')]: { tabs: [1, 2, 3, 4, 5, 6].map((i) => ({ cid: course(i), at: i })) } };
  const g = glaze(p, local, (c) => { c.CustomEvent = CustomEvent; c.GZ_DIAG = { log: (l, m) => logs.push([l, m]), state: (k, f) => { if (k === 'coursetabs') state = f; } }; });
  // Each frame's document answers as its Glaze would.
  const make = p.doc.createElement;
  p.doc.createElement = (t) => {
    const el = make(t);
    if (el.tagName === 'IFRAME') {
      el.contentDocument = { __gzCourseTabWork: () => answers(el.name.slice(8)) };
    }
    return el;
  };
  const frames = () => p.doc.querySelectorAll('iframe').map((e) => e.name.slice(8));
  const said = () => p.doc.root.all().some((e) => e.textContent === NOTICE);
  return { p, g, logs, frames, said, state: () => JSON.parse(JSON.stringify(state())) };
};
const fill = async (a) => {
  a.g.api.sync(true);
  await settle();
  for (const i of [2, 3, 4, 5]) {
    a.g.api.bar.visit(course(i));
    await settle();
    // What the student did there, as its frame says it.
    const el = a.p.doc.querySelectorAll('iframe').find((e) => e.name === `gz-ctab:${course(i)}`);
    for (const why of [{ ev: 'change', kind: 'select' }, { ev: 'change', kind: 'checkbox' }, { ev: 'input', kind: 'search' }, { ev: 'submit', kind: 'form' }])
      a.p.doc.__gzCourseTabEdited(el.contentDocument, why.ev, why.kind);
  }
};

test('four tabs used without typing anything leave room: a fifth course opens, the least recently shown frame giving way', async () => {
  const a = around(() => []);
  await fill(a);
  assert.deepEqual(a.frames().sort(), [2, 3, 4, 5].map(course));
  a.g.api.bar.visit(course(6));
  await settle();
  assert.equal(a.said(), false, 'no refusal');
  assert.equal(a.frames().includes(course(6)), true, 'the fifth course\'s frame');
  assert.equal(a.frames().includes(course(2)), false, 'the least recently shown frame let go');
  assert.equal(a.logs.some(([, m]) => m.startsWith('notice:')), false);
  const st = a.state();
  assert.equal(st.frames.every((f) => f.dirty === false && !f.held), true);
  assert.deepEqual(st.frames.find((f) => f.cid === course(3)).edits.map((w) => w.kind), ['select', 'checkbox', 'search', 'form'], 'what was done there, for a report');
});

test('four frames holding typed text still refuse a fifth course, in the same words, and the report names them', async () => {
  let typed = true;
  const a = around(() => (typed ? [{ kind: 'textarea', n: 1 }] : []));
  await fill(a);
  a.g.api.bar.visit(course(6));
  await settle();
  assert.equal(a.said(), true, NOTICE);
  assert.deepEqual(a.frames().sort(), [2, 3, 4, 5].map(course), 'no frame holding text is let go');
  const notice = a.logs.find(([l, m]) => l === 'warn' && m.startsWith(`notice: ${NOTICE}`));
  assert.equal(notice?.[1], `notice: ${NOTICE} (room)`, 'the notice keeps its rule alone');
  const refusal = a.logs.find(([l, m]) => l === 'warn' && m.startsWith('coursetabs: refused'));
  assert.equal(refusal?.[1], 'coursetabs: refused (room: 4 of LIVE 4 frames; unsaved: _2_1 live textarea, _3_1 live textarea, _4_1 live textarea, _5_1 live textarea)');
  const st = a.state();
  assert.deepEqual(st.frames.map((f) => [f.cid, f.dirty, f.held]), [2, 3, 4, 5].map((i) => [course(i), true, [{ kind: 'textarea', n: 1 }]]));
  // Asked each time: once the text is sent, the frames make room again.
  typed = false;
  a.g.api.bar.visit(course(6));
  await settle();
  assert.equal(a.frames().includes(course(6)), true);
});

test('the document answers page events only where the page around can\'t read Glaze\'s world, and then with kinds and counts alone', () => {
  const { p, field, key } = inFrame();
  key(field('textarea'), 'Local draft');
  const replies = [];
  p.on('gz-ctab:held', (event) => replies.push(event.detail));
  p.doc.__gzCourseTabEdited = () => {}; // the page around shares Glaze's world (Chrome, Safari)
  p.fire({ type: 'gz-ctab:ask' });
  assert.deepEqual(replies, []);
  delete p.doc.__gzCourseTabEdited;
  p.fire({ type: 'gz-ctab:ask' });
  assert.deepEqual(replies, ['[{"kind":"textarea","n":1}]']);
});

test('page messages cannot add field names to the report or local edit log', async () => {
  const a = around(() => []);
  await fill(a);
  const el = a.p.doc.querySelectorAll('iframe')[0];
  a.p.fire({ type: 'message', origin, source: el.contentWindow,
    data: { gzCtab: 'edited', why: { ev: 'input', kind: 'personal-label' } } });
  assert.doesNotMatch(JSON.stringify([a.state(), a.logs]), /personal-label/);
});

test('a course frame whose Glaze has not answered yet (still loading) is no unsaved work: a fifth course opens', async () => {
  const a = around(() => []);
  await fill(a);
  for (const el of a.p.doc.querySelectorAll('iframe')) el.contentDocument = { location: new URL(el.src), body: { childElementCount: 1 } };
  a.g.api.bar.visit(course(6));
  await settle();
  assert.equal(a.said(), false, 'no refusal for frames that could hold nothing yet');
  assert.ok(a.frames().includes(course(6)));
  assert.ok(a.state().frames.every((f) => !f.dirty && !f.held));
});

test('a frame answering through its document (an engine whose worlds share no expandos) is read too', async () => {
  const a = around(() => []);
  await fill(a);
  let held = [{ kind: 'textarea', n: 1 }];
  for (const el of a.p.doc.querySelectorAll('iframe')) {
    const on = new Map();
    el.contentDocument = { addEventListener: (k, f) => on.set(k, f), removeEventListener: (k) => on.delete(k),
      dispatchEvent: (e) => { if (e.type === 'gz-ctab:ask') on.get('gz-ctab:held')?.({ detail: JSON.stringify(held) }); return true; } };
  }
  a.g.api.bar.visit(course(6));
  await settle();
  assert.equal(a.said(), true, NOTICE);
  assert.deepEqual(a.frames().sort(), [2, 3, 4, 5].map(course));
  assert.deepEqual(a.state().frames.map((f) => f.held), [2, 3, 4, 5].map(() => held));
  held = [];
  a.g.api.bar.visit(course(6));
  await settle();
  assert.ok(a.frames().includes(course(6)), 'answered nothing held: room made');
});

test('report areas retain known LMS sections and omit custom route names', async () => {
  const a = around(() => []);
  await fill(a);
  const paths = ['/ultra/courses/_2_1/outline', '/ultra/courses/_3_1/personal-journal', '/private-portfolio', '/courses/5/discussion_topics/17'];
  paths.forEach((path, i) => {
    const el = a.p.doc.querySelectorAll('iframe').find((f) => f.name === `gz-ctab:${course(i + 2)}`);
    el.contentDocument.location = new URL(path, origin);
  });
  assert.deepEqual(a.state().frames.map((f) => f.area), ['outline', 'other', 'other', 'discussion_topics']);
  const items = ['assessment', 'document', 'learning-module', 'discussion'];
  for (const el of a.p.doc.querySelectorAll('iframe')) {
    const i = Number(el.name.match(/_(\d+)_1/)[1]) - 2;
    el.contentDocument.location = new URL('/ultra/courses/' + course(i + 2) + '/' + items[i] + '/_84_1', origin);
  }
  assert.deepEqual(a.state().frames.map((f) => f.area), items);
});

test('palette queries and multiline search controls cannot hold a course open', () => {
  const { ask, field, key } = inFrame();
  key(field('input', { closest: (s) => s === '#gz-cmd' ? {} : null }), 'Go to a course');
  key(field('textarea', { getAttribute: (a) => a === 'role' ? 'searchbox' : null }), 'library');
  key(field('div', { isContentEditable: true, textContent: '', closest: (s) => s.includes('[role="search"]') ? {} : null }), 'papers');
  assert.deepEqual(ask(), []);
});

test('replacing an editor document releases its fields and tools even while their nodes are connected', () => {
  const { p, ask, field } = inFrame();
  const handlers = new Map();
  const doc = { addEventListener: (t, f) => handlers.set(t, f) };
  const holder = frameEl(p, 'about:blank', { contentDocument: doc });
  const tool = frameEl(p, 'https://tool.school.test/', { ownerDocument: doc });
  doc.defaultView = { frameElement: holder, addEventListener() {} };
  p.doc.activeElement = holder;
  doc.activeElement = tool;
  p.fire({ type: 'blur' }); p.clock.tick(1);
  const f = field('textarea', { ownerDocument: doc });
  handlers.get('beforeinput')({ target: f, isTrusted: true });
  f.value = 'Draft';
  handlers.get('input')({ target: f, isTrusted: true });
  assert.equal(ask().length, 2);
  holder.contentDocument = { addEventListener() {} };
  doc.defaultView = null;
  assert.deepEqual(ask(), []);
});

test('an embedded editor tracks the first key after load, before any deferred focus check', () => {
  const { p, ask, field } = inFrame();
  const events = new Map();
  const doc = { addEventListener: (t, listener) => events.set(t, listener) };
  const holder = frameEl(p, 'about:blank', { contentDocument: doc });
  doc.defaultView = { frameElement: holder, addEventListener() {} };
  p.fire({ type: 'load', target: holder });
  const area = field('textarea', { ownerDocument: doc });
  events.get('beforeinput')?.({ isTrusted: true, target: area });
  area.value = 'First edit';
  events.get('input')?.({ isTrusted: true, target: area });
  assert.deepEqual(ask(), [{ kind: 'textarea', n: 1 }]);
});

test('moving straight into a second tool protects it even without a second outer blur', () => {
  const { p, ask } = inFrame();
  const first = frameEl(p, 'https://tool.school.test/one');
  const second = frameEl(p, 'https://tool.school.test/two');
  p.doc.activeElement = first;
  p.fire({ type: 'blur' }); p.clock.tick(1);
  p.doc.activeElement = second;
  assert.deepEqual(ask(), [{ kind: 'embed', n: 2 }]);
  first.load(); second.load();
  assert.deepEqual(ask(), [], 'a still-focused tool has left the document that held work');
  p.doc.activeElement = null;
  ask();
  p.doc.activeElement = second;
  assert.deepEqual(ask(), [{ kind: 'embed', n: 1 }]);
});

test('a canceled submit and controls omitted from a native submission keep their edits', () => {
  const { p, ask, field, key } = inFrame();
  const form = { contains: () => true };
  const title = field('input', { name: 'title', form });
  const other = field('textarea', { name: 'notes', form: {} });
  const unnamed = field('textarea', { form });
  for (const f of [title, other, unnamed]) key(f, 'An unsent draft');
  const event = { type: 'submit', isTrusted: true, target: form, eventPhase: 1, defaultPrevented: false };
  p.fire(event);
  event.defaultPrevented = true; // a later validation listener refused the save
  event.eventPhase = 0;
  assert.deepEqual(ask(), [{ kind: 'input:text', n: 1 }, { kind: 'textarea', n: 2 }]);
  p.fire({ ...event, defaultPrevented: false });
  assert.deepEqual(ask(), [{ kind: 'textarea', n: 2 }]);
});

test('prevented keystrokes, undone edits and a submitted form repopulated by the LMS stay clean', () => {
  const { p, ask, field, key } = inFrame();
  const form = {}, f = field('input', { form, name: 'title' });
  p.fire({ type: 'beforeinput', target: f, isTrusted: true }); // canceled, no input follows
  f.value = 'An LMS update';
  assert.deepEqual(ask(), []);
  key(f, 'Edited');
  key(f, 'An LMS update');
  f.value = 'Another LMS update';
  assert.deepEqual(ask(), []);
  key(f, 'Sent');
  p.fire({ type: 'submit', target: form, isTrusted: true });
  f.value = ''; // a successful send clears and reuses the same control
  assert.deepEqual(ask(), []);
  key(f, 'Next edit');
  assert.equal(ask().length, 1);
});

test('Writer captures its opening text before the first focus query', () => {
  const { p, ask, field } = inFrame();
  const ed = field('div', { isContentEditable: true, textContent: 'Original' });
  const root = { matches: () => true, querySelector: () => ed };
  const writer = frameEl(p, 'safari-web-extension://glaze/writer.html?host=x', {
    matches: (s) => s === '[data-gz-writer-frame]', nextElementSibling: root,
  });
  p.fire({ type: 'load', target: writer });
  ed.textContent = 'Edited in Writer';
  assert.deepEqual(ask(), [{ kind: 'writer', n: 1 }]);
  ed.textContent = 'Original';
  assert.deepEqual(ask(), []);
});

test('Writer work that has not reached the native Canvas editor still protects the course', async () => {
  const writer = await require('../helpers/writer-canvas-page.cjs')({ fixture: 'inbox', helper: 'fail' });
  const { g, ask } = inFrame();
  g.c.GZ_WRITER = writer.ctx.GZ_WRITER;
  writer.emit({ type: 'change', html: '<p>Unsent</p>', text: 'Unsent' });
  assert.equal(writer.box().editor.value, '');
  assert.deepEqual(ask(), [{ kind: 'writer-unmirrored', n: 1 }]);
  writer.helper('ok');
  writer.emit({ type: 'change', html: '<p>Unsent</p>', text: 'Unsent' });
  assert.equal(writer.box().editor.value, 'Unsent');
  assert.deepEqual(ask(), [], 'the private write failure has cleared');
});

test('an unsent file selection keeps its frame without disclosing the filename', () => {
  const { p, ask, field } = inFrame();
  const form = {}, f = field('input', { type: 'file', form, name: 'attachment', files: [{ name: 'Private essay.pdf' }] });
  p.fire({ type: 'change', isTrusted: true, target: f });
  assert.deepEqual(ask(), [{ kind: 'input:file', n: 1 }]);
  f.files = [];
  assert.deepEqual(ask(), []);
  f.files = [{ name: 'Replacement.pdf' }];
  p.fire({ type: 'change', isTrusted: true, target: f });
  p.fire({ type: 'submit', isTrusted: true, target: form });
  assert.deepEqual(ask(), []);
});

test('refusing an explicit destination in a dirty course logs the rule without its course label', async () => {
  const a = around(() => [{ kind: 'textarea', n: 1 }]);
  a.g.c.URL = URL;
  await fill(a);
  assert.ok(a.g.api.bar.open('/ultra/courses/_5_1/grades', { native: true }));
  assert.ok(a.logs.some(([level, msg]) => level === 'warn' && msg === 'notice: {name} has unsaved work, so it stays where it was. (openAt)'));
});

test('disabling course tabs releases the work reader and stops recording edits until re-enabled', () => {
  const { p, g, ask, field, key } = inFrame();
  const f = field('textarea');
  key(f, 'Before disable');
  assert.equal(ask().length, 1);
  g.api.sync(false);
  assert.equal(p.doc.__gzCourseTabWork, undefined);
  key(f, 'While disabled');
  g.c.GZ_CTX.courseId = () => '_2_1';
  g.api.sync(true);
  assert.deepEqual(ask(), []);
  key(f, 'New edit');
  assert.deepEqual(ask(), [{ kind: 'textarea', n: 1 }]);
});

test('a tool navigation before the deferred blur read releases the previous document', () => {
  const { p, ask } = inFrame();
  const tool = frameEl(p, 'https://tool.school.test/task');
  p.doc.activeElement = tool;
  p.fire({ type: 'blur' });
  p.fire({ type: 'load', target: tool });
  tool.load();
  p.clock.tick(1);
  assert.deepEqual(ask(), []);
});

test('a site iframe with a Writer marker still protects its own tool document', () => {
  const { p, ask } = inFrame();
  p.doc.activeElement = frameEl(p, 'https://tool.school.test/writer.html', { matches: () => true });
  assert.deepEqual(ask(), [{ kind: 'embed', n: 1 }]);
});

test('an input-only edit uses the text that was present when the editor received focus', () => {
  const { p, ask, field } = inFrame();
  const editor = field('div', { isContentEditable: true, textContent: 'Existing paragraph' });
  p.fire({ type: 'focusin', isTrusted: true, target: editor });
  editor.textContent = '';
  p.fire({ type: 'input', isTrusted: true, target: editor });
  assert.deepEqual(ask(), [{ kind: 'contenteditable', n: 1 }], 'deleting existing content is still an edit');
  editor.textContent = 'Existing paragraph';
  p.fire({ type: 'input', isTrusted: true, target: editor });
  assert.deepEqual(ask(), []);
});
