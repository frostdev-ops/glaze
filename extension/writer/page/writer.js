// Glaze Writer (enhance.writer), loaded on demand: content.js loads this once an Ultra editor box is on the page or
// written in, and hands it each pass. Every box writer/writer-ultra.js knows gets Glaze's editor (writer.html) in a frame in
// its place. Ultra's own editor stays in the page, hidden, and is kept in step through writer/writer-main.js in the page's
// world (the frame's Quill ops, written as they are), so Ultra's Post, Reply, Send and Submit send what was written and
// its word count and drafts follow. A box holding what Writer can't keep (an attachment, a table, maths, right-to-left
// text…) stays Blackboard's, untouched: the frame checks before anything is written. Ctrl/Cmd+Enter
// in the frame clicks Post, Reply or Send when Ultra allows it (never an attempt's Submit). ⋯ → Blackboard editor gives
// the box back, to Ultra and to draft backup (writer/page/drafts.js skips boxes marked data-gz-writer). Whatever fails leaves
// Ultra's editor, or keeps the draft in Writer until a native write succeeds. An assignment's paper is the exception, below.
// What differs by site (which boxes, their send buttons, reading and writing the native editor) comes from the site's
// adapter, loaded on demand: writer/writer-ultra.js or writer/writer-canvas.js. On Canvas (writer/writer-main-canvas.js in
// the page's world) the frame writes Canvas's dialect or the Inbox's text, every send button waits for the frame's
// document as it is now (holdSend), Assignments 2's Submit also for the draft Canvas saves to hold it, and ⋯ → Insert from
// Canvas gives the box back and runs Canvas's own tool.
// Classic script, through GZ_CTX; a second injection keeps the first.
var GZ_WRITER = globalThis.GZ_WRITER || (() => {
  const X = globalThis.GZ_CTX;
  if (!X) return null; // a frame-only injection can outlive its document
  const ADAPTERS = { ultra: ['writer/writer-ultra.js', () => globalThis.GZ_WRITER_ULTRA], canvas: ['writer/writer-canvas.js', () => globalThis.GZ_WRITER_CANVAS] };
  const A = () => ADAPTERS[X.site]?.[1]();
  const html = document.documentElement;
  const boxes = new Map(); // Ultra's editor → its box
  let activeCurrent = null, pinnedCurrent = null;
  // Keep the exact box selected before Ask takes focus. A later editor update invalidates the pin, including a
  // same-frame document replacement; no visibility/focus ranking across all open documents is used.
  const current = () => {
    const p = pinnedCurrent;
    return p && boxes.get(p.box.editor) === p.box && sameBox(p.box) && p.box.frame === p.frame && p.box.frame?.isConnected &&
      p.box.askBinding?.token === p.token && p.box.askBinding?.revision === p.revision ? { token: p.token, revision: p.revision } : null;
  };
  const pinCurrent = () => {
    const focused = [...boxes.values()].filter((b) => b.frame === document.activeElement);
    const b = focused.length === 1 ? focused[0] : null;
    if (focused.length) activeCurrent = b && b.askBinding && sameBox(b) && b.frame?.isConnected && boxes.get(b.editor) === b ? { box: b, frame: b.frame, ...b.askBinding } : null;
    pinnedCurrent = activeCurrent;
    return current();
  };
  for (const event of ['pointerdown', 'focusin']) document.addEventListener(event, (e) => {
    if (!e.isTrusted || e.target?.closest?.('#gz-ask, .gz-ask-chat, #gz-cmd')) return;
    if (![...boxes.values()].some((b) => b.frame === e.target)) { activeCurrent = null; pinnedCurrent = null; }
  }, true);
  const declined = new WeakSet(); // editors given back to Blackboard's editor: Ultra's from then on, on this page
  const orphans = new Map(); // destination → what Writer held, unsynced, of a box whose editor the site took away (10 s)
  const orphanKey = (b, s) => JSON.stringify([s.path, b.identity, ...(b.mode === 'plain' ? [s.name, s.subject, [...(s.to || [])].sort()] : [])]);
  const failed = new WeakMap(); // editor → when its frame last failed to open; tried again a minute later
  let gaveBack = 0;
  const SENDS = new Set(['post', 'reply', 'message', 'journal']);
  // A paper (an assignment's attempt) in its full view (Settings → Writer → Full writer) is a page of its own: as tall as the
  // window allows, whatever its text; it stays in Writer's storage and never goes into Ultra's editor (the submit step
  // attaches it as a .docx). In its compact view (the default) the frame is a box as compose's, growing with its text, and
  // the paper's compose projection goes into Ultra's editor as a post's does, for Ultra's own Submit (writer-paper.js).
  // The frame says which (view) and asks for the full height while a sheet is open over the box (room).
  const PAPER_HEIGHT = 'max(640px, calc(100vh - 120px))';
  const paged = (box) => box.mode === 'paper' && (box.full || box.room);
  const FRAME_RETRIES = 2;
  const on = () => X.on() && Object.hasOwn(ADAPTERS, X.site) && X.settings().enabled !== false && !!X.settings().enhance?.writer;

  // The Look as the frame wears it: the palette, radius and font on <html>, light or dark, and the motion level; and its
  // surfaces (looks/page/surfaces.css), resolved: the page's ground (transparent over a background), the glass mix and edges.
  // Glass only over a background: on a solid one the panels stay opaque, as the mockups draw them. An unset opacity is opaque.
  const TOKENS = [...GZ_COLORS.map(([k]) => k), '--gz-radius', '--gz-font', '--gz-ground', '--gz-surface-paint', '--gz-surface-paint-2', '--gz-surface-opacity', '--gz-glass-mix', '--gz-border-line', '--gz-border-strong'];
  const look = () => {
    const cs = getComputedStyle(html), bg = html.getAttribute('data-gz-bg'), glass = !!bg && bg !== 'solid';
    const value = (k) => (k === '--gz-glass-mix' && !glass ? '100%' : cs.getPropertyValue(k).trim() || (k === '--gz-surface-opacity' ? '100%' : ''));
    return { tokens: Object.fromEntries(TOKENS.map((k) => [k, value(k)]).filter(([, v]) => v)), dark: html.hasAttribute('data-gz-dark-theme'), glass, motion: html.getAttribute('data-gz-motion') || 'off' };
  };
  let worn = '';
  new MutationObserver(() => {
    if (!boxes.size) return;
    const l = look(), key = JSON.stringify(l);
    if (key === worn) return;
    worn = key;
    for (const box of boxes.values()) { box.port?.postMessage({ type: 'look', look: l }); if (box.frame) box.frame.style.colorScheme = l.dark ? 'dark' : 'light'; }
  }).observe(html, { attributes: true, attributeFilter: ['style', 'data-gz-dark-theme', 'data-gz-motion', 'data-gz-bg'] });

  // writer/writer-main.js, in the page's world: its answer comes back inside the dispatch, or not at all. Every answer for
  // the id is kept, since the page can add its own: what counts is the one the native editor bears out.
  const main = (op, m) => {
    const got = [];
    const hear = (e) => { try { const d = JSON.parse(e.detail); if (d?.id === m.id) got.push(d); } catch { /* not ours */ } };
    document.addEventListener('gz-writer:done', hear);
    try { document.dispatchEvent(new CustomEvent(`gz-writer:${op}`, { detail: JSON.stringify(m) })); } finally { document.removeEventListener('gz-writer:done', hear); }
    return got;
  };
  const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // ---- a box's life: asked for, opened, written in, given back -------------------------------------------------------
  const drafts = () => X.need('writer/drafts.js', () => globalThis.GZ_DRAFTS).then(() => X.need('writer/page/drafts.js', () => globalThis.GZ_DRAFT_UI));
  const remember = (box) => {
    clearTimeout(box.backup);
    if (!box.snapshot) return;
    const s = box.snapshot;
    if (globalThis.GZ_DRAFT_UI?.keep) GZ_DRAFT_UI.keep(s, true);
    else drafts().then(() => GZ_DRAFT_UI.keep(s, true), () => {});
  };
  // An assignment's paper is the same when Ultra numbers its attempt in the address (/attempt/create → /attempt/_N_1).
  const samePath = (box) => {
    if (box.path === location.pathname) return true;
    const was = box.mode === 'paper' && A().attemptAt(box.path), now = was && A().attemptAt(location.pathname);
    return !!now && now.course === was.course && now.content === was.content;
  };
  const sameBox = (box) => samePath(box) && box.editor.isConnected && box.root === A().rootOf(box.editor) &&
    box.container === A().containerOf(box.editor) && box.editor.id === box.editorId &&
    (!box.postForm || box.editor.closest('form') === box.postForm) &&
    A().kindOf(box.editor, { path: location.pathname, attempt: box.kind === 'test' ? 'test' : '' }) === box.kind &&
    A().identity(box.editor, box.kind) === box.identity;
  // Ultra can finish collapsing an empty native composer after its replacement has taken focus. Once Writer is ready,
  // its own Cancel ends that session; a native blur must leave both the Writer and its native Post action reachable.
  const clearBottomPost = (box) => {
    if (box.bottomPost?.getAttribute('data-gz-writer-bottom-post') === box.id) box.bottomPost.removeAttribute('data-gz-writer-bottom-post');
    box.bottomPost = null;
  };
  const postControls = (box) => {
    if (box.postForm?.getAttribute('data-gz-writer-post') !== box.id) return;
    const controls = box.postForm?.querySelector('.panel-editor-controls');
    if (controls?.getAttribute('aria-hidden') === 'true') { box.hiddenControls = controls; controls.setAttribute('aria-hidden', 'false'); }
    const composer = box.postForm?.closest('bb-message.comment-post-editor'), wrapper = composer?.parentElement;
    const bottom = wrapper && wrapper.closest('.comment-post-wrapper') === wrapper && controls?.querySelector('button.js-text-editor-save') ? composer : null;
    if (bottom !== box.bottomPost) {
      clearBottomPost(box);
      box.bottomPost = bottom;
      bottom?.setAttribute('data-gz-writer-bottom-post', box.id);
    }
  };
  const releasePost = (box, post) => {
    if (post.request) box.port?.postMessage({ type: 'post:release', request: post.request });
    post.request = null;
  };
  const endPost = (box, closing = false) => {
    const post = box.postSend;
    if (!post) return;
    box.postSend = null;
    box.sending = false;
    clearTimeout(post.timer);
    post.observer.disconnect();
    if (!closing) releasePost(box, post);
  };
  const samePost = (box, post) => box.postSend === post && boxes.get(box.editor) === box && sameBox(box) &&
    post.discussion === A().discussionOf(box.editor) && post.search === location.search;
  // Native Quill ordinarily clears and collapses on success. Ultra can also publish a new view while its hidden Quill
  // keeps the old text. A new top-level view in the same discussion must match the author and the full submitted body.
  const checkPost = (box, changes = [], viewChanged = false) => {
    const post = box.postSend;
    if (!post) return;
    if (!samePost(box, post)) { endPost(box); return; }
    const button = A().sendOf(box.editor, box.kind);
    post.sawDisabled ||= !!button && !A().enabled(button) || changes.some((m) => m.target === post.button &&
      ((m.attributeName === 'disabled' && m.oldValue !== null) || (m.attributeName === 'aria-disabled' && m.oldValue === 'true')));
    const closed = A().postClosed(box.postForm);
    post.confirmed ||= (closed && !squash(A().read(box.editor).text)) || (viewChanged && A().publishedPost(post.discussion, post.before, post.account, post.text));
    if (!post.confirmed) return;
    if (post.edited) {
      // Ultra can collapse the composer after the student has moved on to another draft. Its own activation takes the
      // newer draft back into its model so native Post works again.
      if (closed && !post.reactivating) { post.reactivating = true; box.root.click(); }
      if (post.reactivating && A().editable(box.editor) && !A().postClosed(box.postForm)) { endPost(box); sync(box, box.latest); }
      return;
    }
    if (post.request || !box.ready || !box.port) return;
    // The frame verifies and briefly holds the same document while the native composer is reset.
    post.request = crypto.randomUUID();
    post.verifyBy = Date.now() + 4000;
    box.port.postMessage({ type: 'flush', request: post.request, postHtml: post.html });
  };
  const startPost = (box, button) => {
    const discussion = box.ready && box.postForm && A().discussionOf(box.editor), text = discussion && A().postText(box.editor);
    if (!text) return false;
    endPost(box);
    const post = box.postSend = { button, discussion, text, html: box.latest, native: box.editor.innerHTML, search: location.search,
      account: box.askOwner?.split('/').at(-1) || '', before: new Set([...discussion.querySelectorAll('[message-id]')].map((e) => e.getAttribute('message-id'))) };
    post.observer = new MutationObserver((changes) => {
      const viewChanged = changes.some((m) => !box.postForm.contains(m.target) && (m.type !== 'attributes' ||
        ['message-id', 'message-mode', 'contenteditable'].includes(m.attributeName) ||
        (m.attributeName === 'class' && m.target.closest('.comment-and-reply'))));
      checkPost(box, changes, viewChanged);
    });
    post.observer.observe(discussion, { childList: true, subtree: true, characterData: true, attributeOldValue: true,
      attributeFilter: ['message-id', 'message-mode', 'contenteditable', 'class', 'aria-hidden', 'disabled', 'aria-disabled'] });
    post.timer = setTimeout(() => {
      const action = samePost(box, post) && A().sendOf(box.editor, box.kind);
      // Allow a slow request while Ultra keeps its action disabled. Stop observing if it never settles.
      if (action && !post.confirmed && !A().enabled(action)) post.timer = setTimeout(() => endPost(box), 100000);
      else endPost(box);
    }, 20000);
    if (!post.account) Promise.resolve().then(() => X.account()).then((account) => {
      if (box.postSend === post) { post.account = String(account); checkPost(box, [], true); }
    }, () => {});
    return true;
  };
  const finishPost = (box, post, verified) => {
    if (!samePost(box, post) || Date.now() >= post.verifyBy) { endPost(box); return; }
    if (verified !== true || post.edited || box.latest !== post.html) {
      releasePost(box, post);
      post.edited = true;
      checkPost(box);
      return;
    }
    let native = A().read(box.editor);
    if (squash(native.text)) {
      if (native.html !== post.native) { endPost(box); return; }
      main('reset-post', { id: box.id, html: post.native });
      native = A().read(box.editor);
    }
    const blank = !squash(native.text), empty = blank ? native.html : '<p><br></p>';
    box.snapshot = { ...box.destination, html: empty, text: '', at: Date.now() };
    if (blank) { endPost(box, true); drop(box); return; }
    // A box kept read-only by Ultra may refuse the reset. Keep its stale copy hidden until the site resets it.
    box.latest = empty;
    box.delta = [{ insert: '\n' }];
    box.text = '';
    box.postReset = box.unsynced = true;
    box.port?.postMessage({ type: 'html', html: empty });
    endPost(box);
    remember(box);
  };
  // An assignment's paper key (writer/writer-papers.js keyOf: the school, the student, the course and the assignment), as
  // writer/writer-context-assignment.js builds it, from the student's id alone, so the frame opens the student's paper rather
  // than a stand-in while the rest of the context is read. null when the id isn't known within a few seconds.
  const askOwnerOf = async () => {
    const origin = location.origin;
    let timer;
    try {
      const uid = await Promise.race([Promise.resolve().then(() => X.account()).then(String), new Promise((resolve) => { timer = setTimeout(resolve, 1500, ''); })]);
      return uid.length <= 40 && /^_\d+_\d+$/.test(uid) ? `${origin}/${uid}` : null;
    } catch { return null; }
    finally { clearTimeout(timer); }
  };
  const paperOf = async () => {
    const a = A().attemptAt(location.pathname);
    const uid = a ? await Promise.race([Promise.resolve().then(() => X.account()).then(String), new Promise((r) => setTimeout(r, 5000, ''))]).catch(() => '') : '';
    return /^_\d+_\d+$/.test(uid) ? { school: location.host.toLowerCase(), user: uid, course: a.course, content: a.content, url: location.origin + location.pathname } : null;
  };
  let seq = 0;
  const mount = async (b) => {
    const native = A().read(b.editor);
    const box = { ...b, id: `gzw-${Date.now().toString(36)}-${(seq++).toString(36)}`, frame: null, port: null, text: squash(native.text), latest: native.html, delta: null, path: location.pathname, editorId: b.editor.id, destination: X.draftAt(b.editor), display: null,
      full: b.mode === 'paper' && X.settings().writer?.full === true, room: false, px: 0 };
    boxes.set(b.editor, box);
    const owner = box.mode === 'compose' && SENDS.has(box.kind) ? askOwnerOf() : Promise.resolve(null);
    try { await drafts(); if (!await GZ_DRAFT_UI.ready(b.editor)) { declined.add(b.editor); drop(box); return; } } catch { drop(box); return; }
    if (boxes.get(b.editor) !== box || !sameBox(box)) { drop(box); return; }
    box.askOwner = await owner;
    if (boxes.get(b.editor) !== box || !sameBox(box)) { drop(box); return; }
    // Canvas redrew this box's editor while Writer held words it hadn't taken (a React remount): Writer opens with them, and
    // writes them in. Else an empty Rich Content Editor box gets the copy Glaze kept of it offered back in the frame.
    const key = orphanKey(b, box.destination), orphan = orphans.get(key);
    orphans.delete(key);
    if (orphan && orphan.kind === b.kind && Date.now() - orphan.at < 10000 && !squash(native.text)) { box.latest = orphan.html; box.snapshot = orphan.snapshot; box.recovered = box.carried = box.owns = true; }
    else if (A().HOLD && b.mode === 'compose' && !squash(native.text)) {
      box.offer = await Promise.resolve(globalThis.GZ_DRAFT_UI?.offer?.(b.editor)).catch(() => null);
      if (boxes.get(b.editor) !== box || !sameBox(box)) { drop(box); return; }
    }
    if (b.mode === 'paper') {
      const paper = await paperOf();
      if (boxes.get(b.editor) !== box || !sameBox(box)) { drop(box); return; }
      if (paper) box.context = { ...box.context, paper };
    }
    b.root.setAttribute('data-gz-writer', b.kind);
    b.container.setAttribute('data-gz-writer-id', box.id);
    if (!on()) { drop(box); return; }
    open(box);
  };
  const open = (box) => {
    let src;
    try { src = chrome.runtime.getURL('writer.html'); } catch { recover(box, false, 'extension'); return; }
    const f = Object.assign(document.createElement('iframe'), { className: 'gz-writer', title: X.t('Glaze Writer') });
    f.setAttribute('data-gz-writer-frame', box.kind);
    // Out of sight until it says it's ready, then in the box's place at the box's height: the frame's 3px each side
    // holds its focus ring.
    box.room = false;
    f.style.cssText = `display:block;border:0;width:calc(100% + 6px);margin:-3px;height:${paged(box) ? PAPER_HEIGHT : `${Math.max(120, Math.round(box.root.getBoundingClientRect().height)) + 6}px`};background:transparent;color-scheme:${html.hasAttribute('data-gz-dark-theme') ? 'dark' : 'light'};position:absolute;opacity:0;pointer-events:none`;
    const ch = new MessageChannel();
    box.frame = f;
    box.ready = false;
    box.port = ch.port1;
    ch.port1.onmessage = ({ data }) => { if (boxes.get(box.editor) === box && box.frame === f && box.port === ch.port1 && data && typeof data.type === 'string') hear(box, data); };
    box.wait = setTimeout(() => reopen(box), 15000);
    // Only to Glaze's own origin (spelled out: URL.origin of an extension scheme is "null" in some engines), so a frame
    // the page navigated elsewhere gets nothing. Lowercase, as the frame's origin is: Safari's getURL keeps its UUID
    // uppercase (background/background.js OWN_ORIGIN).
    const origin = src.slice(0, src.indexOf('/', src.indexOf('://') + 3)).toLowerCase();
    let offered = false, transferred = false;
    const hello = async (e) => {
      if (boxes.get(box.editor) !== box || box.frame !== f || offered || box.ready || e.source !== f.contentWindow || e.origin !== origin || e.data?.type !== 'glaze:writer:hello') return;
      offered = true;
      // The initial about:blank/srcdoc load belongs to the LMS. Only Writer itself, after all its scripts load, can
      // ask for a pass. Keep it out of the URL and never offer it to an inherited or navigated document.
      const pass = crypto.randomUUID();
      const ok = await Promise.resolve().then(() => chrome.runtime.sendMessage({ type: 'glaze:writer', op: 'job', pass })).then((r) => r?.ok === true, () => false);
      if (boxes.get(box.editor) !== box || box.frame !== f || box.port !== ch.port1) return;
      if (!ok || !sameBox(box) || !on()) { recover(box, false, !ok ? 'refused' : !on() ? 'off' : 'moved'); return; }
      if (!f.isConnected) { reopen(box); return; }
      try { f.contentWindow.postMessage({ type: 'glaze:writer', pass }, origin, [ch.port2]); transferred = true; }
      catch { reopen(box); }
    };
    box.unhello = () => { removeEventListener('message', hello); if (!transferred) ch.port2.close(); };
    addEventListener('message', hello);
    f.addEventListener('load', () => {
      if (boxes.get(box.editor) !== box || box.frame !== f) return;
      if (offered || box.ready) { reopen(box); return; }
    });
    f.addEventListener('error', () => { if (box.frame === f) reopen(box); });
    // The parent origin is public; it lets the boot signal use an exact target even with an empty referrer.
    f.src = `${src}?host=${encodeURIComponent(location.origin)}`;
    if (box.mode === 'paper' && !f.showPopover && typeof HTMLDialogElement !== 'undefined') {
      // Mount the legacy top-layer host before connecting the iframe. Moving a live frame into
      // a dialog later would reload it. The closed host has no layout box.
      const dialog = box.sheetDialog = document.createElement('dialog');
      dialog.className = 'gz-writer-window';
      dialog.setAttribute('aria-label', f.title);
      dialog.addEventListener('cancel', (e) => e.preventDefault()); // the sheet handles Escape
      dialog.append(f);
      box.root.before(dialog);
    } else box.root.before(f);
  };
  // A crashed or navigated frame gets a fresh one-use channel, initialized from Writer's buffered document.
  const retire = (box) => {
    endPost(box);
    endFlush(box);
    box.keeping?.();
    clearTimeout(box.flushWait?.timer);
    box.flushWait = null;
    box.askBinding = null;
    if (activeCurrent?.box === box) activeCurrent = null;
    if (pinnedCurrent?.box === box) pinnedCurrent = null;
    if (box.lifted) lift(box, false);
    if (box.focused) focusMode(box, false);
    clearTimeout(box.wait);
    box.unhello?.();
    box.unhello = null;
    box.observer?.disconnect();
    box.errors?.disconnect();
    box.port?.close();
    box.port = null;
    box.frame?.remove();
    box.sheetDialog?.remove();
    box.sheetDialog = null;
    box.frame = null;
    box.ready = false;
  };
  const reopen = (box) => {
    if (box.reopening || boxes.get(box.editor) !== box) return;
    box.reopening = true;
    remember(box);
    retire(box);
    box.reopening = false;
    box.recovered = true;
    box.reopens = (box.reopens || 0) + 1;
    if (box.reopens <= FRAME_RETRIES && sameBox(box) && on()) { open(box); return; }
    recover(box, false, 'frame');
  };
  const recover = (box, preserveNative = false, why = '') => {
    if (boxes.get(box.editor) !== box) return;
    failed.set(box.editor, Date.now());
    remember(box);
    retire(box);
    // A paper lives in Writer's storage, out of reach now: Ultra's editor comes back as it was, and a reload brings Writer.
    const dropNow = box.mode === 'paper' || !box.snapshot || !sameBox(box);
    const native = dropNow || preserveNative;
    if (native) gaveBack++;
    globalThis.GZ_DIAG?.log('warn', `Writer: a ${box.mode} ${box.kind} box ${native ? "went back to the site's editor" : 'opened the recovery editor'} (${why}, reopened ${box.reopens || 0})`);
    if (dropNow) { drop(box); return; }
    // Even an invalidated extension keeps the student's plain text available to copy or hand back. Never insert it as HTML.
    const wrap = document.createElement('div'), field = document.createElement('textarea'), back = document.createElement('button');
    field.setAttribute('data-gz-writer-recovery', '');
    field.setAttribute('aria-label', X.t('Glaze Writer'));
    field.value = box.snapshot?.text || A().read(box.editor).text;
    if (preserveNative) field.readOnly = true;
    field.style.cssText = 'display:block;width:100%;min-height:190px;font:inherit;color:inherit;background:transparent';
    back.type = 'button';
    back.textContent = X.t(A().NATIVE);
    back.addEventListener('click', () => { if (preserveNative) { wrap.remove(); A().focus?.(box.editor); } else giveBack(box, true); });
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); } });
    field.addEventListener('input', () => {
      if (preserveNative) return;
      const lines = field.value.replace(/\r\n?/g, '\n').split('\n'), wrap = document.createElement('div');
      // Canvas's rich editor collapses runs of spaces (TinyMCE's parser): those go in as no-break spaces, as the frame's do.
      const kept = (l) => (X.site !== 'canvas' || box.mode === 'plain' ? l : l.replace(/^ | $| (?= )|(?<= ) /g, '\u00a0'));
      for (const l of lines) { const p = document.createElement('p'); if (l) p.textContent = kept(l); else p.append(document.createElement('br')); wrap.append(p); }
      box.snapshot = { ...box.destination, html: wrap.innerHTML, text: field.value, at: Date.now() };
      sync(box, box.snapshot.html, [{ insert: `${lines.join('\n')}\n` }]); remember(box);
    });
    wrap.append(field, back);
    // Canvas restored another document while Writer held an unsynced copy: keep that copy available to copy, beside
    // Canvas's visible editor. Neither this field nor a later Submit may replace the restored document.
    if (preserveNative) { drop(box); declined.add(box.editor); } else box.frame = wrap;
    if (box.root.isConnected) box.root.before(wrap); else document.body.append(wrap);
    if (!preserveNative) field.focus();
  };
  // The frame is up: it takes the box's text and place, and the box hides (still in the page, still synced).
  const swap = (box) => {
    clearTimeout(box.wait);
    box.unhello?.();
    box.unhello = null;
    const ed = box.editor, f = box.frame, typing = box.root.contains(document.activeElement) || !!A().focuses?.(box.kind);
    const l = look();
    worn = JSON.stringify(l);
    const native = A().read(ed);
    // Before the first swap the student can still type in the visible native box while a frame restarts.
    if (!box.recovered || !box.owns && (box.mode === 'paper' || A().HOLD && !box.snapshot)) { box.latest = native.html; box.delta = null; }
    else if (box.mode === 'paper' && native.html !== box.nativeHTML) box.unsynced = true;
    if (box.mode === 'paper') box.openingHTML = box.unsynced ? null : native.html;
    box.nativeHTML = native.html;
    box.ready = box.owns = true;
    const selection = typing && box.mode === 'compose' && !box.recovered ? A().selection?.(box, main) : null;
    if (box.mode === 'paper') box.context = { ...box.context, recovery: location.origin + location.pathname };
    const offer = box.offer && { html: box.offer.html, text: GZ_DRAFT_UI.offerText(box.offer) };
    box.port.postMessage({ type: 'init', site: X.site, mode: box.mode, kind: box.kind, askOwner: box.askOwner, html: box.latest, selection, placeholder: ed.getAttribute('data-placeholder') || '', look: l, context: box.context, locale: X.locale(), ...(offer && { offer }), ...(box.mode === 'paper' && box.unsynced && { projectionPending: true }) });
    if (box.carried) { box.carried = false; sync(box, box.latest, null); }
    if (X.site === 'ultra' && ['post', 'reply', 'message', 'journal'].includes(box.kind)) X.need('writer/writer-context-discussion.js', () => globalThis.GZ_WRITER_CONTEXT_DISCUSSION).then(() => globalThis.GZ_WRITER_CONTEXT_DISCUSSION?.watch(box, X), () => {});
    // A Canvas reply's targets, as Ultra's discussions have theirs: what its prompt states (writer/writer-target.js), for the
    // compose bar's ring. The rest of its context came with the box (writer/writer-canvas.js contextOf).
    const target = X.site === 'canvas' && !box.context?.requirements && box.context?.prompt?.text && A().targetOf?.(box);
    if (target) X.need('writer/writer-target.js', () => globalThis.GZ_WRITER_TARGET).then(() => {
      const T = globalThis.GZ_WRITER_TARGET;
      if (!T || boxes.get(ed) !== box || !box.port) return;
      // Canvas escaped its extracted text for the AI's rich-text reader; the target parser takes plain text.
      const prompt = box.context.prompt.text.replace(/&(amp|lt|gt);/g, (_, k) => ({ amp: '&', lt: '<', gt: '>' })[k]);
      box.context = { ...box.context, requirements: T.forKind(T.parse(prompt, { lang: X.locale?.() }), target) };
      box.port.postMessage({ type: 'context', context: box.context });
    }, () => {});
    if (X.site === 'ultra' && box.kind === 'reply') X.need('writer/page/writer-quote.js', () => globalThis.GZ_WRITER_QUOTE).then(() => globalThis.GZ_WRITER_QUOTE?.arm(box), () => {});
    box.display ||= [box.root.style.getPropertyValue('display'), box.root.style.getPropertyPriority('display')];
    box.root.style.setProperty('display', 'none', 'important');
    for (const k of ['position', 'opacity', 'pointer-events']) f.style.removeProperty(k);
    if (!typing && l.motion !== 'off' && !matchMedia('(prefers-reduced-motion: reduce)').matches) f.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
    if (typing) { f.focus(); box.port.postMessage({ type: 'focus' }); }
    if (box.kind === 'post') {
      box.postForm = box.editor.closest('form');
      box.postForm?.setAttribute('data-gz-writer-post', box.id);
    }
    postControls(box);
    if (box.mode === 'paper') { X.need('writer/writer-context-assignment.js', () => globalThis.GZ_WRITER_CONTEXT_ASSIGNMENT).then(() => GZ_WRITER_CONTEXT_ASSIGNMENT.send(X, box, () => boxes.get(ed) === box)).catch(() => {}); return; }
    // The site changing its own editor (a post sent and cleared, its saved draft put back): the frame shows it. Its text,
    // not its markup, says so: the native editor tidies markup after each sync.
    const observe = (el, fn) => { const o = new MutationObserver(fn); o.observe(el, { childList: true, subtree: true, characterData: true }); return o; };
    // Canvas's errors line filling (an empty Text Entry): it meant to focus its editor, which is Writer's frame now.
    const errors = A().errorsOf?.(ed);
    if (errors) (box.errors = new MutationObserver(() => { if (errors.textContent.trim() && box.frame === f && boxes.get(ed) === box) { f.focus(); box.port?.postMessage({ type: 'focus' }); } })).observe(errors, { childList: true, subtree: true, characterData: true });
    box.observer = A().watch(box, () => {
      if (box.postSend) { checkPost(box); return; }
      if (!sameBox(box)) return;
      const native = A().read(ed);
      if (box.postReset && !squash(native.text)) { drop(box); return; }
      // On Canvas the box can stop being editable with its text unchanged (the Inbox's field disabled while it translates).
      const paper = { paper: box.mode === 'paper' };
      if (native.html === box.nativeHTML && (!A().HOLD || A().canEdit(ed, paper))) return;
      if (!A().canEdit(ed, paper)) { if (A().HOLD && box.unsynced) recover(box, false, 'locked'); else drop(box); return; }
      if (box.unsynced) return;
      const now = squash(native.text);
      if (now === box.text) return;
      if (box.snapshot && !box.sending && !A().restoring?.(ed)) { box.unsynced = true; return; }
      remember(box);
      box.text = now;
      box.latest = box.nativeHTML = native.html;
      box.delta = null;
      box.posted = box.kind === 'post' && box.sending && !now;
      box.sending = false;
      box.port.postMessage({ type: 'html', html: native.html });
    }, observe, main);
  };
  const hear = (box, m) => {
    if (m.type === 'ask:binding') {
      if (typeof m.token !== 'string' || !/^[a-f0-9]{32}$/.test(m.token) || !Number.isSafeInteger(m.revision) || m.revision < 0) {
        box.askBinding = null;
        if (box.frame === document.activeElement) { activeCurrent = null; pinnedCurrent = null; }
        return;
      }
      box.askBinding = { token: m.token, revision: m.revision };
      if (m.focused === true && box.frame === document.activeElement) activeCurrent = { box, frame: box.frame, ...box.askBinding };
      return;
    }
    if (m.type === 'ready' && !box.ready) swap(box);
    else if (m.type.startsWith('submit:')) { if (box.mode === 'paper') X.need('writer/writer-submit.js', () => globalThis.GZ_WRITER_SUBMIT_LIB).then(() => X.need('writer/page/writer-submit.js', () => globalThis.GZ_WRITER_SUBMIT)).then(() => boxes.get(box.editor) === box && GZ_WRITER_SUBMIT.hear(box, m, X, () => boxes.get(box.editor) === box && sameBox(box)), () => {}); }
    else if (m.type === 'attachments') { if (box.mode === 'paper') X.need('writer/writer-context-assignment.js', () => globalThis.GZ_WRITER_CONTEXT_ASSIGNMENT).then(() => GZ_WRITER_CONTEXT_ASSIGNMENT.attachments(X, box, m, () => boxes.get(box.editor) === box && sameBox(box)), () => {}); }
    else if (m.type === 'compact:flushed') {
      const f = box.flushing;
      if (!f || m.request !== f.request) return;
      if (Date.now() - f.at >= 60000) { endFlush(box, 'save'); return; }
      // Saved: Ultra's own button goes on with the text (Ultra may have drawn its footer again meanwhile), or the compact
      // bar says why not. A paper too long for Ultra's box: the frame has said so and focused Full writer itself (focusing
      // the frame from here would put its focus back on its body).
      let why = null, on = false;
      try {
        if (m.ok === true) {
          const b = flushButton(box, f);
          if (box.full || !sameBox(box) || !b) why = 'page';
          else if (typeof m.html !== 'string' || !Array.isArray(m.delta) || !sync(box, m.html, m.delta, m.matchesOpening === true)) why = 'text';
          else on = true;
        } else if (m.reason === 'page') why = 'page';
      } finally {
        if (on) {
          f.waiting = true;
          f.text = box.text;
          turnOn(box, f, Date.now());
        } else endFlush(box, why);
      }
    }
    else if (m.type === 'view' || m.type === 'room') { if (box.mode === 'paper') { if (m.type === 'view') box.viewedOn = box.port; view(box, m); } }
    else if (box.mode === 'paper' && box.full) { if (m.type === 'focus-mode') focusMode(box, m.on === true); else if (m.type === 'lift') lift(box, m.on === true); else if (m.type === 'native') { drop(box); declined.add(box.editor); } }
    else if (m.type === 'height' && Number.isFinite(m.px)) { box.px = Math.max(40, Math.min(20000, Math.round(m.px))); if (!paged(box) && !box.focused) box.frame.style.height = `${box.px}px`; }
    else if (m.type === 'change' && typeof m.html === 'string' && typeof m.text === 'string') {
      // A compact paper is in Writer's storage already: Ultra's editor takes its text, the draft backup nothing.
      // The Inbox's copy goes where the message is going now (course, recipients, subject), not where it was when Writer opened.
      if (box.mode !== 'paper') {
        box.snapshot = { ...(box.mode === 'plain' ? X.draftAt(box.editor) : box.destination), html: m.html, text: m.text, at: Date.now() };
        clearTimeout(box.backup);
        box.backup = setTimeout(() => remember(box), 1000);
      }
      sync(box, m.html, Array.isArray(m.delta) ? m.delta : null, box.mode === 'paper' && m.matchesOpening === true);
    }
    else if (m.type === 'send') send(box);
    else if (m.type === 'flushed') flushed(box, m);
    else if (m.type === 'insert' && typeof m.tool === 'string') insert(box, m.tool);
    // The frame lost the focus: if it went into the site's editor hidden under Writer (Canvas focuses a reply's RCE a second
    // after it opens), Writer takes it back.
    else if (m.type === 'blur') setTimeout(() => { if (A().HOLD && box.ready && box.frame?.isConnected && box.root.contains(document.activeElement)) { box.frame.focus(); box.port?.postMessage({ type: 'focus' }); } });
    else if (m.type === 'offer') { if (box.offer) globalThis.GZ_DRAFT_UI?.settle?.(box.offer); box.offer = null; }
    else if (m.type === 'native' && typeof m.reason === 'string' && m.reason) refuse(box);
    else if (m.type === 'native') giveBack(box, true);
  };
  // A paper's view (full or compact) or a sheet's room over its compact box: the frame's height; on a switch, the page
  // scrolled by what it moved the caret (from, to: its top in the frame before and after), so its line stays where it was
  // on screen; a full frame or a sheet's room brought into sight.
  const view = (box, m) => {
    if (m.type === 'view') endFlush(box);
    const was = box.full, switched = m.type === 'view' && !box.lifted && !box.room && Number.isFinite(m.from) && Number.isFinite(m.to);
    if (m.type === 'room') box.room = m.on === true;
    else { box.full = m.full === true; if (Number.isFinite(m.px)) box.px = Math.max(40, Math.min(20000, Math.round(m.px))); }
    if (!box.full && box.lifted) lift(box, false);
    const f = box.frame;
    if (!f || box.focused || box.lifted) return;
    const top = f.getBoundingClientRect().top;
    if (paged(box) || box.px) f.style.height = paged(box) ? PAPER_HEIGHT : `${box.px}px`;
    if (switched && was && !box.full) scroller(f)?.scrollBy?.(0, m.to - m.from + f.getBoundingClientRect().top - top);
    else if (paged(box) && (m.type === 'room' ? box.room : switched && !was)) f.scrollIntoView?.({ block: 'nearest' });
  };
  const scroller = (el) => {
    for (let e = el.parentElement; e; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight) return e; }
    return document.scrollingElement;
  };
  // A page-world reply is untrusted. Check the native editor too, and keep Writer's copy on every failure.
  // An explicit body keeps fragment-leading whitespace and head-like elements in the text being verified.
  const sameText = (native, h) => new DOMParser().parseFromString('<body>' + h, 'text/html').body.textContent === native.text;
  // h: what the frame shows; d: its Quill ops, or null when it came from Ultra's editor (which then already holds it).
  const sync = (box, h, d = h === box.latest ? box.delta : null, matchesOpening = false) => {
    if (!sameBox(box)) { box.latest = h; box.delta = d; box.unsynced = true; return false; }
    if (matchesOpening && !box.unsynced) {
      const native = A().read(box.editor);
      if (native.html === box.openingHTML) return adopt(box, native);
    }
    if (h !== box.latest) {
      if (box.postSend) { box.postSend.edited = true; releasePost(box, box.postSend); }
      box.postReset = false; box.posted = false; box.sending = false; clearTimeout(box.retry); box.retry = null;
    }
    if (!box.unsynced && h === box.latest) { const was = A().read(box.editor); if (box.nativeHTML === was.html && sameText(was, h)) return true; }
    box.latest = h;
    box.delta = d;
    const said = A().write(box, h, d, main), native = A().read(box.editor);
    const ok = said.some((r) => r?.ok && r.html === native.html) && sameText(native, h);
    box.unsynced = !ok;
    if (ok) { box.text = squash(native.text); box.nativeHTML = native.html; }
    return ok;
  };
  // The site's editor as it is, taken as the box's document.
  const adopt = (box, native = A().read(box.editor)) => {
    if (native.html !== box.latest) { endPost(box); box.posted = false; box.sending = false; clearTimeout(box.retry); box.retry = null; }
    box.latest = box.nativeHTML = native.html;
    box.delta = null;
    box.unsynced = false;
    box.text = squash(native.text);
    return true;
  };
  // A send Writer pressed is in flight until the box changes. On Canvas only for a moment: Canvas shows its own sends within
  // a render (Reply off while it submits, the Inbox's spinner over its dialog), and one it refused (no recipient, a failed
  // request) leaves the box as it was, to be sent again.
  const SENT_WAIT = 1000;
  const inFlight = (box) => !!A().busy?.(box.editor) || (box.postSend
    ? !!box.postSend.request || (!box.postSend.sawDisabled && !box.postSend.confirmed)
    : !!box.sending && (!A().HOLD || Date.now() - (box.sentAt || 0) < SENT_WAIT));
  const markSend = (box, button) => {
    remember(box);
    if (box.kind !== 'post' || !A().discussionOf || !startPost(box, button)) globalThis.GZ_DRAFT_UI?.sent?.(box.editor);
    box.sending = true;
  };
  // Ctrl/Cmd+Enter: Post, Reply or Send, once, when Ultra allows it (its Angular may enable the button a moment after
  // the edit that fills the box).
  const send = (box, until = Date.now() + 1000) => {
    if (Date.now() >= until || inFlight(box) || box.retry || box.path !== location.pathname || !SENDS.has(box.kind) || A().kindOf(box.editor, { path: location.pathname }) !== box.kind || !sync(box, box.latest)) return;
    const b = A().sendOf(box.editor, box.kind);
    if (b?.isConnected && A().enabled(b)) {
      if (A().HOLD) { holdSend(box, b); return; }
      markSend(box, b);
      try { passing = b; b.click(); } finally { passing = null; }
    }
    else if (box.text) box.retry = setTimeout(() => { box.retry = null; if (boxes.get(box.editor) === box) send(box, until); }, 60);
  };
  // A compact native action must read the frame's current document, not merely its last delivered change. The frame
  // saves and holds editing until the native click is dispatched (its bar says Saving…). A lost save gives editing back
  // after a minute with a visible failure; its late acknowledgement can never dispatch Ultra's button.
  let passing = null;
  // The flush's button, or the one Ultra drew in its place.
  const flushButton = (box, f) => (f.button.isConnected ? f.button : [...box.editor.closest('bb-assignment-attempt-authoring-panel')?.querySelectorAll('button[data-analytics-id]') || []].find((x) => x.getAttribute('data-analytics-id') === f.id));
  // Saved and in Ultra's box: Ultra turns its button on once it has drawn that text, so the flush (Saving…, the button
  // busy) lasts until it does, SUBMIT_ON at most, then Ultra's own button goes once.
  const SUBMIT_ON = 15000;
  const turnOn = (box, f, since) => {
    if (box.flushing !== f) return;
    const b = flushButton(box, f);
    if (box.full || !sameBox(box) || !b) { endFlush(box, 'page'); return; }
    if (Date.now() - f.at >= 60000) { endFlush(box, 'save'); return; }
    if (Date.now() - since >= SUBMIT_ON) { endFlush(box, f.action === 'submit' ? 'submit' : 'page'); return; }
    if (A().enabled(b)) {
      // Its words, not its markup: Ultra's Quill tidies markup after a sync.
      if (squash(A().read(box.editor).text) !== f.text) { endFlush(box, 'text'); return; }
      try { passing = b; b.click(); } finally { passing = null; endFlush(box); }
      return;
    }
    setTimeout(() => turnOn(box, f, since), 100);
  };
  const endFlush = (box, reason = null) => {
    const f = box.flushing;
    if (!f) return;
    clearTimeout(f.timer);
    box.flushing = null;
    box.port?.postMessage({ type: 'compact:resume', request: f.request, ...(reason && { reason }) });
  };
  // Canvas: a box's send button (Submit, Reply, Send) waits for the frame's document as it is now, which goes into Canvas's
  // editor and is checked there, then is pressed again. If the frame doesn't answer in a few seconds or Canvas's editor
  // doesn't take the text, nothing is sent and the frame's bar says so. A button several boxes share (a quiz's Submit Quiz
  // sends every essay) waits for each of them and is pressed once.
  const FLUSH_WAIT = 3000;
  const holds = (box, b) => (A().sends?.(box.editor, box.kind) || [A().sendOf(box.editor, box.kind)]).includes(b);
  const holdSend = (group, b) => {
    group = [].concat(group);
    if (group.some((box) => box.flushWait || inFlight(box) || box.keeping)) return; // pressed again: the first press goes on
    const pending = new Set(group), failed = new Set(), destinations = new Map(group.map((box) => [box, orphanKey(box, X.draftAt(box.editor))]));
    const still = (box) => boxes.get(box.editor) === box && sameBox(box) && holds(box, b) && orphanKey(box, X.draftAt(box.editor)) === destinations.get(box);
    // Until Writer's frame has first stood in for the box, Canvas's visible editor holds its words, and Writer takes them as
    // they are (nothing to write back). A frame opening again after that still owns its buffered copy.
    const syncCurrent = (box) => (box.owns || box.snapshot ? sync(box, box.latest, null) : adopt(box));
    const press = () => {
      if (group.some(inFlight)) return;
      for (const x of group) { remember(x); globalThis.GZ_DRAFT_UI?.sent?.(x.editor); if (SENDS.has(x.kind)) { x.sending = true; x.sentAt = Date.now(); } }
      try { passing = b; b.click(); } finally { passing = null; }
    };
    let keepTimer = null;
    const endKeep = () => {
      clearTimeout(keepTimer);
      for (const x of group) if (x.keeping === endKeep) x.keeping = null;
    };
    // Assignments 2's Submit sends the draft Canvas saves a second after the box's last change, not the box, and keeps
    // itself off while it saves: the press waits, SUBMIT_ON at most, until that draft holds every box's text as it is now
    // (the adapter's kept), seen on two looks a moment apart so that Canvas's page has drawn it, then goes. A draft Canvas
    // doesn't save in that time holds the press, with the reason shown.
    const keep = (since = Date.now(), seen = false) => {
      if (!group.every(still)) { endKeep(); return; }
      for (const x of group) x.keeping = endKeep;
      if (Date.now() - since >= SUBMIT_ON) { endKeep(); for (const x of group) x.port?.postMessage({ type: 'held' }); return; }
      if (!group.every(syncCurrent)) { endKeep(); for (const x of group) x.port?.postMessage({ type: 'held' }); return; }
      const now = b.isConnected && A().enabled(b) && group.every((x) => A().kept(x, main));
      if (now && seen) { endKeep(); press(); return; }
      keepTimer = setTimeout(() => keep(since, now), 100);
    };
    const settle = (box, ok) => {
      if (!pending.delete(box)) return;
      if (!ok) failed.add(box);
      if (pending.size) return;
      for (const x of failed) x.port?.postMessage({ type: 'held' });
      if (failed.size || !group.every(still)) return;
      if (group.some((x) => A().drafts?.(x.editor))) { keep(); return; }
      if (!b.isConnected || !A().enabled(b)) return;
      // An earlier frame can edit again while another is answering. Its native copy must still hold the current text.
      for (const x of group) if (!syncCurrent(x)) { x.port?.postMessage({ type: 'held' }); return; }
      if (!b.isConnected || !A().enabled(b) || !group.every(still)) return;
      press();
    };
    for (const box of group) {
      const go = (ok) => { clearTimeout(box.flushWait?.timer); box.flushWait = null; settle(box, ok); };
      if (!box.ready || !box.port) { go(syncCurrent(box)); continue; }
      const request = crypto.randomUUID();
      box.flushWait = { request, go, at: Date.now(), timer: setTimeout(() => { if (box.flushWait?.request === request) go(false); }, FLUSH_WAIT) };
      box.port.postMessage({ type: 'flush', request });
    }
  };
  const flushed = (box, m) => {
    if (box.postSend?.request && m.request === box.postSend.request) { finishPost(box, box.postSend, m.post); return; }
    const w = box.flushWait;
    if (!w || m.request !== w.request) return;
    if (Date.now() - w.at >= FLUSH_WAIT) { w.go(false); return; }
    w.go(typeof m.html === 'string' && sync(box, m.html, null));
  };
  // ⋯ → Insert from Canvas: the box goes back to Canvas with Writer's text, and Canvas's tool runs at its end.
  const insert = (box, tool) => {
    const command = A().TOOLS?.[tool];
    if (!command || !sync(box, box.latest, null)) return;
    const id = box.id;
    drop(box);
    declined.add(box.editor);
    box.container.setAttribute('data-gz-writer-id', id);
    try { main('canvas-exec', { id, command }); } finally { box.container.removeAttribute('data-gz-writer-id'); }
    globalThis.GZ_DRAFT_UI?.write({ type: 'input', target: box.editor });
  };
  // Canvas moving focus into its hidden editor (its empty-text check focuses the RCE's frame): Writer takes it.
  document.addEventListener('focusin', (e) => {
    if (!A()?.HOLD || !(e.target instanceof Element)) return;
    for (const box of boxes.values()) if (box.ready && box.frame?.isConnected && box.frame !== e.target && box.root.contains(e.target)) { box.frame.focus(); return; }
  }, true);
  // A normal native Post/Reply/Send has the same flush and clear lifecycle as the shortcut.
  document.addEventListener('click', (e) => {
    const b = e.target?.closest?.('button');
    if (!b || b === passing || globalThis.GZ_WRITER_SUBMIT?.passing?.(b)) return;
    if (boxes.size && A()?.HOLD) {
      const group = [...boxes.values()].filter((box) => sameBox(box) && holds(box, b));
      if (group.length && A().enabled(b)) { e.preventDefault(); e.stopImmediatePropagation(); holdSend(group, b); return; }
    }
    // Ultra collapses an empty new-post editor on Cancel without removing its node. Release the empty frame too,
    // so its next click can activate the native composer again.
    if (b.getAttribute('ng-click') === 'messageControl.onCancelClick()') {
      for (const box of boxes.values()) if (box.kind === 'post' && !box.text && sameBox(box) && box.editor.closest('form')?.contains(b)) drop(box);
    }
    for (const box of boxes.values()) if (SENDS.has(box.kind) && sameBox(box) && A().sendOf(box.editor, box.kind) === b && A().enabled(b)) {
      if ((box.postSend && inFlight(box)) || !sync(box, box.latest)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      markSend(box, b);
    }
    // An attempt's Submit and Save and Close send its box: a compact paper's last edit goes in first; a full paper's
    // press waits for its submit step (writer/page/writer-submit.js) while the frame isn't up to have one.
    for (const box of boxes.values()) {
      if (box.mode !== 'paper' || !/\.footer\..*(?:submit|saveAndClose)$/.test(b.getAttribute('data-analytics-id') || '') || !box.editor.closest('bb-assignment-attempt-authoring-panel')?.contains(b) || !sameBox(box)) continue;
      if (box.full && globalThis.GZ_WRITER_SUBMIT?.armed?.(box)) continue;
      e.preventDefault(); e.stopImmediatePropagation();
      hold(box, b);
      return;
    }
  }, true);
  // Disabled native buttons emit no click. Before the submit module is armed, keep the same pointer intent too;
  // compact's saved paper can turn Ultra's empty box's Submit on once the frame has loaded and flushed it.
  let heldDown = null;
  const disabledAt = (e, includeArmed = false) => {
    for (const box of boxes.values()) {
      if (box.mode !== 'paper' || !sameBox(box) || (!includeArmed && box.full && globalThis.GZ_WRITER_SUBMIT?.armed?.(box))) continue;
      const buttons = box.editor.closest('bb-assignment-attempt-authoring-panel')?.querySelectorAll('button[data-analytics-id]') || [];
      for (const b of buttons) {
        if (!/\.footer\..*(?:submit|saveAndClose)$/.test(b.getAttribute('data-analytics-id') || '') || A().enabled(b)) continue;
        const r = b.getBoundingClientRect();
        if (r.right > r.left && r.bottom > r.top && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return { box, b };
      }
    }
    return null;
  };
  document.addEventListener('pointerdown', (e) => { heldDown = e.button === 0 ? disabledAt(e) : null; }, true);
  document.addEventListener('pointerup', (e) => {
    const was = heldDown; heldDown = null;
    if (!was || e.button !== 0 || disabledAt(e, true)?.b !== was.b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    hold(was.box, was.b, e.type);
  }, true);
  document.addEventListener('pointercancel', () => { heldDown = null; }, true);
  // Ultra's button, held until the frame can take it, marked busy meanwhile: while the frame opens or reopens there's no
  // frame to save the paper, and Ultra's box may not hold its last words (a full paper's, none). Compact: the frame's
  // save asked (compact:flush) once it is up and has said its view (a view ends a flush asked before it), asked again of
  // a frame that reopened before answering; a press while one is asked waits on that one (the bar says Saving…). Full:
  // pressed again once the submit step has the box; if it never takes it, fail without pressing Ultra's stale box. A box
  // Writer gives back holds nothing: Ultra's editor is there again to press.
  const HOLD_ARM = 5000;
  const hold = (box, b, type = 'click') => {
    // Once saved, a newer native action replaces the earlier enable wait (Save and Close must not leave Submit pending).
    if (box.flushing?.waiting) endFlush(box);
    if (box.flushing && Date.now() - box.flushing.at >= 60000) endFlush(box, 'save');
    if (box.flushing || (box.held && !box.held.request)) return;
    const id = b.getAttribute('data-analytics-id'), action = /submit$/.test(id) ? 'submit' : 'save';
    const busy = (x, on) => { if (!x) return; if (on) { x.setAttribute('aria-busy', 'true'); x.style.setProperty('cursor', 'progress'); } else { x.removeAttribute('aria-busy'); x.style.removeProperty('cursor'); } };
    if (box.held) busy(box.held.button, false);
    const p = box.held = { button: b, request: null, port: null, up: null, at: Date.now() };
    const button = () => [...box.editor.closest('bb-assignment-attempt-authoring-panel')?.querySelectorAll('button[data-analytics-id]') || []].find((x) => x.getAttribute('data-analytics-id') === id);
    const end = () => { if (box.held === p) box.held = null; if (p.button) busy(p.button, false); };
    const fail = () => { end(); box.port?.postMessage({ type: 'submit:unavailable', action }); };
    const step = () => {
      if (box.held !== p) return;
      if (boxes.get(box.editor) !== box || !sameBox(box)) { end(); return; }
      const x = button();
      if (x !== p.button) { if (p.button) busy(p.button, false); p.button = x; if (x) busy(x, true); }
      if (p.request && box.flushing?.request === p.request) { setTimeout(step, 100); return; } // the frame saves it
      if (p.request && box.port === p.port) { end(); return; } // answered: Ultra's button went, or the bar says why
      if (Date.now() - p.at >= 60000) { fail(); return; }
      if (box.full && x) {
        if (p.port !== box.port) { p.port = box.port; p.up = null; }
        if (globalThis.GZ_WRITER_SUBMIT?.armed?.(box)) { end(); GZ_WRITER_SUBMIT.press(box, x, type); return; }
        if (!box.ready || !box.port) p.up = null;
        else if (Date.now() - (p.up ??= Date.now()) > HOLD_ARM) { fail(); return; }
      } else if (!box.full && x && box.ready && box.port && box.viewedOn === box.port) {
        p.request = crypto.randomUUID(); p.port = box.port;
        box.flushing = { request: p.request, button: x, id, action, at: Date.now(), timer: setTimeout(() => {
          if (box.flushing?.request === p.request) endFlush(box, 'save');
        }, 60000) };
        box.port.postMessage({ type: 'compact:flush', request: p.request, action });
      }
      setTimeout(step, 100);
    };
    busy(b, true);
    step();
  };
  // Ultra collapses an empty new Post when its editor loses focus, and the frame taking the typing is such a loss. While
  // the frame stands in, the hidden editor's blur never reaches Ultra (live Ultra, 2026-10-28).
  for (const type of ['blur', 'focusout']) addEventListener(type, (e) => {
    if (!(e.target instanceof Node)) return;
    for (const box of boxes.values()) if (box.kind === 'post' && box.ready && box.root.contains(e.target)) { e.stopImmediatePropagation(); return; }
  }, true);
  // Focus and the submit sheet share one frame and one place in the page. Either can finish first.
  const paperWindow = (box) => {
    const f = box.frame;
    if (box.focused || box.lifted) {
      if (box.windowSlot || !f?.isConnected) return;
      const hold = document.createElement('div');
      hold.setAttribute('aria-hidden', 'true');
      hold.style.cssText = `display:block;margin:-3px;height:${PAPER_HEIGHT}`;
      (box.sheetDialog || f).before(hold);
      box.windowSlot = { style: f.style.cssText, hold };
      f.style.cssText += ';position:fixed;inset:0;width:100%;height:100dvh;margin:0;padding:0;z-index:2147483647';
    } else if (box.windowSlot) {
      if (f) {
        f.style.cssText = box.windowSlot.style;
        f.style.colorScheme = html.hasAttribute('data-gz-dark-theme') ? 'dark' : 'light';
      }
      box.windowSlot.hold.remove();
      box.windowSlot = null;
    }
  };
  // Focus adds its own dim until the frame ends Focus or the dim is clicked.
  const focusMode = (box, on) => {
    const f = box.frame;
    if (!f || !!box.focused === on) return;
    if (on) {
      const dim = box.focused = document.createElement('div');
      dim.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(2,6,12,.66)';
      dim.addEventListener('click', () => { box.port?.postMessage({ type: 'focus-mode', on: false }); focusMode(box, false); });
      document.body.append(dim);
    } else {
      box.focused.remove();
      box.focused = null;
    }
    paperWindow(box);
    if (on && !box.lifted) f.focus();
  };
  const lift = (box, on) => {
    if (!!box.lifted === on || (on && (box.reopening || !box.ready || !box.frame?.isConnected))) return;
    const f = box.frame;
    box.lifted = on;
    if (!on && box.sheetDialog?.open) box.sheetDialog.close();
    if (!on && box.sheetPopover) {
      f?.removeAttribute('popover'); // also closes the popover, including during frame retirement
      box.sheetPopover = false;
    }
    paperWindow(box);
    // Ultra's sliding panels can establish a fixed containing block. The top layer escapes it
    // without moving the iframe, which would reload the paper and sever the submit channel.
    if (on && f.showPopover && !f.hasAttribute('popover')) {
      f.setAttribute('popover', 'manual');
      try { f.showPopover(); box.sheetPopover = true; }
      catch { f.removeAttribute('popover'); }
    } else if (on && box.sheetDialog?.isConnected) box.sheetDialog.showModal();
  };
  // The frame out and Ultra's editor back, as it was.
  const drop = (box) => {
    if (boxes.get(box.editor) !== box) return;
    if (box.lifted) lift(box, false);
    if (box.focused) focusMode(box, false);
    remember(box);
    boxes.delete(box.editor);
    globalThis.GZ_WRITER_SUBMIT?.disarm?.(box);
    globalThis.GZ_WRITER_CONTEXT_DISCUSSION?.unwatch(box);
    globalThis.GZ_WRITER_QUOTE?.disarm(box);
    for (const b of box.openers?.values() || []) b.remove();
    clearTimeout(box.retry);
    retire(box);
    if (box.display) box.root.style.setProperty('display', ...box.display);
    if (box.display && !box.display[0]) box.root.style.removeProperty('display');
    box.root.removeAttribute('data-gz-writer');
    box.container.removeAttribute('data-gz-writer-id');
    if (box.postForm?.getAttribute('data-gz-writer-post') === box.id) box.postForm.removeAttribute('data-gz-writer-post');
    if (box.bottomPost) clearBottomPost(box);
    if (box.hiddenControls?.className.split(/\s+/).includes('ng-hide')) box.hiddenControls.setAttribute('aria-hidden', 'true');
  };
  // The frame found what it can't keep in the box (writer/writer-schema.js loses) before writing anything: the box stays
  // Blackboard's as it is, nothing synced.
  const refuse = (box) => {
    if (box.snapshot) { giveBack(box, false); return; }
    drop(box);
    declined.add(box.editor);
  };
  // Back to Blackboard's editor, which this editor then stays.
  const giveBack = (box, focus) => {
    if (!sync(box, box.latest)) return;
    gaveBack++;
    drop(box);
    declined.add(box.editor);
    if (focus) (A().focus || ((ed) => ed.focus()))(box.editor);
    globalThis.GZ_DRAFT_UI?.write({ type: 'input', target: box.editor }); // drafts keep what it holds from now
  };
  const dropAll = () => { for (const box of [...boxes.values()]) { if (box.unsynced && sameBox(box) && box.frame?.isConnected && !sync(box, box.latest)) { remember(box); continue; } drop(box); } };
  const unmirrored = () => [...boxes.values()].filter((box) => box.unsynced && box.snapshot?.text).length;
  addEventListener('beforeunload', (e) => { if (unmirrored()) { e.preventDefault(); e.returnValue = ''; } });
  addEventListener('pagehide', () => { for (const box of boxes.values()) remember(box); });
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'sync' && (c.enabled?.newValue === false || c.enhance?.newValue?.writer === false)) dropAll();
  });

  // An attempt's kind, from the page Ultra draws and its gradebook (writer/writer-ultra.js pageKind). This document,
  // including a course tab's frame, tells the worker, which keeps AI off tests (background/background.js
  // 'glaze:attempt-kind'). Once the worker has it, each frame on the page is told ('ai'): one that asked before asks again.
  let told = null;
  // A canvas can disappear while Ultra redraws. Once seen as a test, this assessment stays one for this document,
  // including /attempt/create becoming a persisted attempt. A different assignment remains eligible.
  const tests = new Set();
  const submissions = new WeakMap(); // a rendered submission editor belongs to the assessment where it was seen
  const attempt = () => {
    const a = A().attemptAt(location.pathname);
    if (!a) { told = null; return ''; }
    let rows;
    try { rows = X.bookFor(a.course)?.results; } catch { /* no gradebook yet */ }
    const assessment = `${a.course}|${a.content}`;
    let kind = A().pageKind(document, rows, a.content);
    if (kind === 'assignment') {
      const editor = document.querySelector('#bb-editorassignment-attempt-authoring-submission');
      if (submissions.has(editor) && submissions.get(editor) !== assessment) kind = '';
      else submissions.set(editor, assessment);
    }
    if (kind === 'test') tests.add(assessment);
    if (tests.has(assessment)) kind = 'test';
    const page = location.origin + location.pathname + (location.search || '');
    const key = `${page}|${kind}`;
    if (told?.key !== key) {
      const report = told = { key, kind: kind || 'unknown' };
      // Send from the route just sampled, before yielding. Only this report's acknowledgement can wake a frame;
      // a refusal or a disconnected worker leaves the next observer pass free to try again.
      (async () => {
        try {
          const r = await chrome.runtime.sendMessage({ type: 'glaze:attempt-kind', kind: report.kind, page });
          if (told !== report) return;
          if (!r?.ok) { told = null; return; }
          for (const b of boxes.values()) b.port?.postMessage({ type: 'ai' });
        } catch { if (told === report) told = null; }
      })();
    }
    return kind;
  };
  // content.js's pass: boxes gone or unframed go, new ones open.
  const pass = () => {
    if (!on()) { dropAll(); return; }
    for (const box of [...boxes.values()]) {
      if (!sameBox(box)) { if (A()?.HOLD && box.unsynced && box.mode !== 'paper' && box.path === location.pathname) orphans.set(orphanKey(box, box.snapshot || box.destination), { kind: box.kind, html: box.latest, snapshot: box.snapshot, at: Date.now() }); drop(box); }
      // Canvas asks whether to restore its autosave: the box is Canvas's, holding what Writer gave it (never shown, nothing).
      else if (A()?.restoring?.(box.editor)) {
        if (box.unsynced) recover(box, true, 'restored');
        else {
          adopt(box); // Canvas may already have restored it before this observer pass.
          if (box.owns || box.snapshot) giveBack(box, false); else { drop(box); declined.add(box.editor); }
        }
      }
      else if (box.kind === 'post' && (!box.display || box.posted) && !box.text && box.editor.closest('form')?.querySelector('.panel-editor-controls.ng-hide, .panel-editor-controls[aria-hidden="true"]')) drop(box);
      else if (box.kind === 'journal' && !A().sendOf(box.editor, 'journal')) drop(box); // its Cancel, or the entry sent
      else if (box.frame && !box.frame.isConnected) { if (box.unsynced || box.mode === 'paper') reopen(box); else drop(box); }
      // An attached PDF, deck or spreadsheet: Open in Glaze beside its link while its switch is on
      // (writer/writer-context-assignment.js).
      else if (box.mode === 'paper' && (box.files?.length || box.openers?.size)) globalThis.GZ_WRITER_CONTEXT_ASSIGNMENT?.decorate(X, box);
      if (box.postSend) checkPost(box);
      postControls(box);
    }
    if (!A()) { X.need(...ADAPTERS[X.site]).then(() => on() && pass(), () => {}); return; }
    const at = { path: location.pathname, attempt: attempt() };
    if (A().attemptAt(at.path) && !at.attempt) return;
    for (const b of A().boxes(document, at, (ed) => boxes.has(ed) || declined.has(ed) || Date.now() - (failed.get(ed) || 0) < 60000)) mount(b);
  };
  globalThis.GZ_DIAG?.state?.('writer', () => {
    const sample = [];
    for (const b of boxes.values()) {
      sample.push({ kind: b.kind, mode: b.mode, frame: b.frame?.tagName === 'IFRAME' && b.frame.isConnected, ready: !!b.ready,
        reopens: b.reopens || 0, recovered: !!b.recovered, unsynced: !!b.unsynced, owns: !!b.owns, sending: !!b.sending, posting: !!b.postSend, flushing: !!b.flushing, held: !!b.held,
        full: !!b.full, room: !!b.room, paper: !!b.context?.paper, ask: !!b.askBinding });
      if (sample.length === 20) break;
    }
    return { on: on(), site: X.site, adapter: !!A(), attempt: told?.kind ?? null,
      tests: tests.size, orphans: orphans.size, gaveBack, boxes: sample };
  });
  return { pass, drop: dropAll, pinCurrent, current, unmirrored };
})();

GZ_WRITER;
