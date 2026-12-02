// Glaze Writer's Ultra adapter: which of Ultra's Quill boxes Glaze's editor stands in for, as what, and what goes with
// each one (its send button, what it answers). Pure: elements in, values out; writer/page/writer.js does the rest. Shapes
// from the owner's Ultra (4001.2.0, probed 2026-10-27 and 2026-10-28, read-only); a box whose shape wasn't seen there stays
// Ultra's own.
// Classic script, loaded on demand (writer/page/writer.js); module.exports for node.
var GZ_WRITER_ULTRA = globalThis.GZ_WRITER_ULTRA || (() => {
  const EDITOR = '.ql-editor[contenteditable="true"]';
  // A box's whole editor (toolbar, text, word count): what Glaze's editor takes the place of. Its Post or Send stays.
  const rootOf = (ed) => ed.closest('bb-rich-text-editor') || ed.closest('react-editor-wrapper') || ed.closest('.bb-editor-root') || ed.closest('.ql-container');
  const ATTEMPT = /^\/ultra\/courses\/(_\d+_\d+)\/(?:.*\/)?assessment\/(_\d+_\d+)\/attempt(?:\/|$)/;
  // An attempt page's course and content ids, or null.
  const attemptAt = (path) => { const m = ATTEMPT.exec(path || ''); return m ? { course: m[1], content: m[2] } : null; };
  // An attempt's kind from the course's gradebook rows (content-ultra.js bookFor): 'test', 'assignment', or '' while
  // unknown. assessmentSubtype is the field courses/ultra.js reads for tests (not yet seen live).
  const attemptKind = (rows, content) => {
    const cols = (Array.isArray(rows) ? rows : []).filter((r) => r?.column?.contentId === content).map((r) => r.column);
    return cols.some((c) => c.assessmentSubtype === 'Test') ? 'test' : cols.length && cols.every((c) => c.assessmentSubtype === 'Assignment') ? 'assignment' : '';
  };
  const ASSIGNMENT = 'bb-assignment-attempt-authoring-panel[ng-if="assessmentAttempt.contentData.courseContent.isAssignment()"]';
  const SUBMISSION = 'bb-editorassignment-attempt-authoring-submission';
  // Ultra turns the submission editor off (contenteditable false) for the moment it saves the attempt's files, an upload or
  // a removal (live Ultra 4001.4, 2026-11-14): off, it is still the assignment's, though never taken new (boxes) or written.
  const editable = (ed) => !!ed && ed.closest?.(EDITOR) === ed;
  const submission = (ed) => editable(ed) || (ed?.id === SUBMISSION && ed.closest?.('.ql-editor') === ed);
  // The attempt page's kind: a test where Ultra draws its attempt canvas or the gradebook says Test, an assignment where it
  // draws its guarded React panel and submission editor (a template shell alone proves nothing), else ''. Live columns carry no assessmentSubtype
  // (owner's Ultra, 2026-10-27), so the page decides.
  const pageKind = (doc, rows, content) => {
    if (doc?.querySelector?.('bb-attempt-canvas') || attemptKind(rows, content) === 'test') return 'test';
    return submission(doc?.querySelector?.(ASSIGNMENT)?.querySelector(`#${SUBMISSION}`)) ? 'assignment' : '';
  };

  // Kinds: 'post' | 'reply' | 'message' | 'journal' | 'assignment' | 'test', else 'unknown' (left to Ultra). An attempt is
  // an assignment where Ultra draws its React authoring panel (it renders only for assignments) and a test in its attempt
  // canvas, where the AI stays off; attempt: the page's kind, including a test seen earlier while Ultra was rendering this
  // assessment. A journal is its new entry, which has no form. Submission comments ('comment') weren't seen, and editing a
  // post or an entry is Ultra's: 'unknown' for now.
  const KINDS = ['post', 'reply', 'message', 'journal', 'assignment', 'test', 'comment', 'unknown'];
  const JOURNAL = 'journal-responses-panel[analytics-id="course.content.journal"]';
  const POST_EDITOR = 'bb-rich-text-editor[analytics-id="components.directives.discussion.message.onEditorClick"]';
  const kindOf = (ed, { path = '', attempt = '' } = {}) => {
    // Ultra can turn a managed composer read-only as it posts. It is still the same box through that transition.
    if (!submission(ed) && !ed?.matches?.('[data-gz-writer="post"] .ql-editor')) return 'unknown';
    if (attemptAt(path)) {
      if (ed.closest('bb-attempt-canvas')) return 'test';
      return ed.id === SUBMISSION && ed.closest(ASSIGNMENT) ? (attempt === 'test' || pageKind(top(ed)) === 'test' ? 'test' : 'assignment') : 'unknown';
    }
    if (ed.id === 'message-reply' && ed.closest('.message-reply-panel')) return 'message';
    if (/\/journal\/_\d+_\d+(?:\/|$)/.test(path) && ed.closest(JOURNAL)) return ed.closest('.new-comment .response') && !ed.closest('form') ? 'journal' : 'unknown';
    if (!/\/discussion\//.test(path) || !ed.closest('form.text-editor-form')) return 'unknown';
    if (ed.closest('.reply-input-wrapper')) return ed.closest('.comment-and-reply') ? 'reply' : 'unknown';
    return !ed.closest('.comment-and-reply') && ed.closest(POST_EDITOR) ? 'post' : 'unknown';
  };
  // An assignment's attempt is a paper (paper mode: pages, formats, a .docx at submit); every other box writes compose,
  // which Ultra's Quill keeps exactly.
  const MODE = { assignment: 'paper' };
  // A quick look before a frame opens: a box with Ultra's embeds or extra formats stays native. It passes everything
  // compose itself writes (Quill's indent and alignment classes, its code blocks and cursor), so a box Writer has synced
  // stays Writer's; the frame's own check (writer/writer-schema.js loses) has the last word.
  const TAGS = new Set('P BR STRONG B EM I U S STRIKE DEL SUP SUB A H3 H4 OL UL LI PRE CODE SPAN'.split(' '));
  const CLASS = { P: /^(ql-indent-[1-8]|ql-align-(center|right|justify))$/, H3: null, H4: null, LI: null, PRE: /^ql-syntax$/, SPAN: /^ql-cursor$/ };
  CLASS.H3 = CLASS.H4 = CLASS.LI = CLASS.P;
  const classes = (e) => { const c = (e.getAttribute('class') || '').split(/\s+/).filter(Boolean); return !c.length || (!!CLASS[e.tagName] && c.every((k) => CLASS[e.tagName].test(k))); };
  // Ultra's own markup for what Writer writes (live Ultra 4001.4, 2026-11-14): alignment as a style where Quill writes a
  // class, and a link as its own blot (target, tabindex, class wants-props-update; "#" for one written as a bare address,
  // Writer's way until then). A paper takes such a dead link back, its stored copy rewriting it; a post would lose it.
  const ALIGN = /^text-align:\s*(center|right|justify);?$/, ALIGNED = new Set(['P', 'H3', 'H4', 'LI']), ULTRA_LINK = 'wants-props-update';
  const styled = (e) => { const s = (e.getAttribute('style') || '').trim(); return !s || (ALIGNED.has(e.tagName) && ALIGN.test(s)); };
  const linkOk = (e, paper) => {
    const href = e.getAttribute('href') || '', cls = (e.getAttribute('class') || '').trim();
    if (Object.keys(e.dataset || {}).some((k) => /^bb/.test(k)) || e.hasAttribute('data-mce-href') || (cls && cls !== ULTRA_LINK)) return false;
    return /^(https?:|mailto:|tel:\+?\d)/i.test(href) || (paper && href === '#' && cls === ULTRA_LINK);
  };
  const canEdit = (ed, { paper = false } = {}) => [...ed.querySelectorAll('*')].every((e) => TAGS.has(e.tagName) && styled(e) &&
    (e.tagName === 'A' ? linkOk(e, paper) : classes(e)) && !e.hasAttribute('dir') && !e.hasAttribute('start'));


  const top = (e) => { while (e.parentNode) e = e.parentNode; return e; };
  // The button that sends the box: Post or Reply (js-text-editor-save) in its form, Send in a message's panel, an
  // attempt's Submit (an assignment's in its panel's footer; a test's footer is drawn twice, outside the canvas).
  const sendOf = (ed, kind) => {
    if (kind === 'post' || kind === 'reply') return ed.closest('form.text-editor-form')?.querySelector('button.js-text-editor-save') || null;
    if (kind === 'message') return ed.closest('.message-reply-container')?.querySelector('button[data-analytics-id="components.directives.messages.courseConversation.sendMessage.button"]') || null;
    if (kind === 'journal') return ed.closest('.response')?.querySelector('.panel-editor-controls button[data-analytics-id="course.content.journal.newEntry.edit.save.button"]') || null;
    if (kind === 'assignment') return ed.closest('bb-assignment-attempt-authoring-panel')?.querySelector('button[data-analytics-id="assignment.attempt.authoring.footer.submit"]') || null;
    if (kind === 'test') return top(ed).querySelector('button[analytics-id="course.content.assessment.footer.buttons.submit"]');
    return null;
  };
  // Whether Ultra lets it send now: it disables Post, Reply and Submit while the box is empty.
  const enabled = (b) => !!b && !b.disabled && !b.hasAttribute('disabled') && b.getAttribute('aria-disabled') !== 'true';

  const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const discussionOf = (ed) => ed.closest('#full-discussions, .course-discussion');
  // Compare the full body across Ultra's composer and rendered post. Keep line boundaries across markup changes and fold
  // whitespace within each line as Ultra displays it.
  const BLOCK = new Set(['P', 'LI', 'PRE', 'DIV', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const postText = (body) => {
    const parts = [];
    const endLine = () => { if (parts.length && parts.at(-1) !== '\n') parts.push('\n'); };
    const visit = (node) => {
      if (node.nodeType === 3) { parts.push(node.data); return; }
      if (node.nodeName === 'BR') { parts.push('\n'); return; }
      const block = BLOCK.has(node.nodeName);
      if (block) endLine();
      for (const child of node.childNodes) visit(child);
      if (block) endLine();
    };
    visit(body);
    return parts.join('').replace(/\ufeff/g, '').split(/\r?\n/).map(squash).filter(Boolean).join('\n');
  };
  const publishedPost = (discussion, before, account, text) => /^_\d+_\d+$/.test(account) &&
    [...discussion.querySelectorAll('bb-message[message-mode="view"] .ql-editor[contenteditable="false"]')].some((body) => {
      if (body.closest('.is-message-draft, .draft-message-container, .soft-deleted')) return false;
      const thread = body.closest('.comment-and-reply'), view = body.closest('bb-message'), entry = body.closest('[message-id]');
      const id = entry?.getAttribute('message-id');
      if (!/^_\d+_\d+$/.test(id) || before.has(id) || !thread?.classList.contains('comment-level-0') || !thread.contains(entry)) return false;
      const mine = [...view.querySelectorAll(`.user-info.message_user${account}`)].some((author) => author.closest('bb-message') === view && !author.closest('.ql-editor'));
      return mine && postText(body) === text;
    });
  const postClosed = (form) => !!form?.querySelector('.panel-editor-controls.ng-hide, .panel-editor-controls[aria-hidden="true"]');
  const REPLY_TO = 'Reply to message from ';
  const replyTo = (ed) => { const thread = ed.closest('.comment-and-reply'); return thread?.getAttribute('message-id') || thread?.querySelector('[message-id]')?.getAttribute('message-id') || ''; };
  // A read-only Quill's text, a line per paragraph, heading or list item.
  const textOf = (ed) => {
    const blocks = ed ? [...ed.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, pre')] : [];
    return (blocks.length ? blocks.map((b) => squash(b.textContent)).filter(Boolean).join('\n') : squash(ed?.textContent)).slice(0, 20000);
  };
  // What the box answers, read off the page: for a reply, the post (its message id, author and text; the author from the
  // post's Reply button, whose label names them: English only, '' elsewhere); for an assignment, its instructions; for a
  // journal, its prompt.
  const PROMPTS = { assignment: '#bb-editorassignment-attempt-authoring-instructions', journal: 'form#prompt-editor .ql-editor[contenteditable="false"]' };
  const contextOf = (ed, kind) => {
    if (PROMPTS[kind]) {
      const text = textOf(top(ed).querySelector(PROMPTS[kind]));
      return text ? { prompt: text } : {};
    }
    if (kind !== 'reply') return {};
    const thread = ed.closest('.comment-and-reply');
    const post = [thread, ...thread.querySelectorAll('[message-id]')].find((e) => e.getAttribute('message-id'));
    if (!post) return {};
    const body = [...post.querySelectorAll('.ql-editor')].find((e) => e.getAttribute('contenteditable') === 'false' && !e.closest('.reply-input-wrapper'));
    const label = [...thread.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')).find((l) => l.startsWith(REPLY_TO)) || '';
    return { post: { id: post.getAttribute('message-id'), author: squash(label.slice(REPLY_TO.length)).slice(0, 120), text: textOf(body) } };
  };

  // Every writable Quill box under `root` that Glaze's editor can stand in for, as
  // { editor, container, root, kind, mode, send, context, identity }.
  const boxes = (root, at = {}, skip = () => false) => [...root.querySelectorAll(EDITOR)].map((editor) => {
    if (skip(editor)) return null;
    const kind = kindOf(editor, at), container = editor.closest('.ql-container');
    // A new Post is Writer's once Ultra's click has activated it: its toolbar drawn and its controls shown (a toolbar
    // alone can appear first). Empty, it would collapse when the frame takes focus; writer/page/writer.js keeps that blur
    // from Ultra. Replies arrive activated already.
    if (kind === 'post') {
      const controls = editor.closest('form').querySelector('.panel-editor-controls');
      if (!rootOf(editor).querySelector('.bb-editor-toolbar') || (controls && (controls.getAttribute('aria-hidden') === 'true' || controls.className.split(/\s+/).includes('ng-hide')))) return null;
    }
    // A journal's new entry opens on a click too, drawing its toolbar and its Cancel and Post; Cancel removes them again.
    if (kind === 'journal' && (!rootOf(editor).querySelector('.bb-editor-toolbar') || !sendOf(editor, kind))) return null;
    if (kind === 'unknown' || !container || !canEdit(editor, { paper: MODE[kind] === 'paper' })) return null;
    const context = contextOf(editor, kind);
    return { editor, container, root: rootOf(editor), kind, mode: MODE[kind] || 'compose', send: sendOf(editor, kind), context, identity: kind === 'reply' ? context.post?.id || '' : '' };
  }).filter(Boolean);

  // What writer/page/writer.js asks of a site (writer/writer-canvas.js answers the same): the box's container (it carries
  // data-gz-writer-id, how writer/writer-main.js finds the box), what the box answers (a reply's post: the same box can be
  // put to another), its native HTML and text, writing Writer's document in (Quill ops through writer-main.js; without ops,
  // the box holds it already), Ultra's own edits to it, the caret Ultra's Quill had, and the native editor's name.
  const containerOf = (ed) => ed.closest('.ql-container');
  const identity = (ed, kind) => (kind === 'reply' ? replyTo(ed) : '');
  const read = (ed) => ({ html: ed.innerHTML, text: ed.textContent });
  const write = (box, html, delta, main) => (delta ? main('set', { id: box.id, delta }) : [{ ok: box.editor.innerHTML === html, html: box.editor.innerHTML }]);
  const watch = (box, fn, observe) => observe(box.editor, fn);
  const selection = (box, main) => main('get', { id: box.id }).find((r) => r?.ok && r.html === box.editor.innerHTML && r.selection)?.selection;
  const NATIVE = 'Blackboard editor';

  return { EDITOR, KINDS, NATIVE, boxes, kindOf, editable, rootOf, containerOf, identity, sendOf, enabled, contextOf, replyTo, discussionOf, postText, publishedPost, postClosed, canEdit, read, write, watch, selection, attemptAt, attemptKind, pageKind };
})();
if (typeof module !== 'undefined') module.exports = GZ_WRITER_ULTRA;
GZ_WRITER_ULTRA;
