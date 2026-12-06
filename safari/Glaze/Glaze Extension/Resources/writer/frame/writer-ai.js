// Glaze Writer's AI in its frame (writer.html, after writer.js): the gray text that finishes the sentence being typed
// (writer.complete), the AI chip in the bar with "Check with AI" (writer.review → GZ_WRITER_ISSUES 'ai') and, for an
// assignment, Feedback (writer.feedback; feedbackView(container) is what the paper's Feedback tab mounts, compose shows it
// over the chip), and the autocorrect's ambiguous calls (GZ_WRITER_PROOF.decide → writer.decide). Glaze never drafts: the
// gray text only finishes the current word and sentence, feedback is comments only (docs/ai-harness.md, Writer).
// Nothing is asked, and no port opened, unless the student turned AI and that feature on in Settings → AI; nothing at all
// in a test's box. Every run goes through the worker's 'glaze:ai' port, which judges this frame by the page it sits in.
// The rules the gray text follows (fits, nextWord, consume, pause) are plain functions, for node tests.
var GZ_WRITER_AI = globalThis.GZ_WRITER_AI || (() => {
  // ---- the gray text's rules -----------------------------------------------------------------------------------------
  // The same place ai/tasks/writer-complete.js fits() takes: the caret right after a word or one space after it, in a
  // sentence of at least three words, with only white space after it in its line.
  const WORD = /[\p{L}\p{N}\p{M}]/u;
  // The word at the end of s: letters, digits, and an apostrophe or hyphen inside it (or one after it), found backward,
  // since a pattern anchored only at the end tries every start of a long run of letters. → [word] or null.
  const caretWord = (s) => {
    const size = (j) => (j > 1 && (s.charCodeAt(j - 1) & 0xfc00) === 0xdc00 && (s.charCodeAt(j - 2) & 0xfc00) === 0xd800 ? 2 : 1);
    const letter = (j) => j > 0 && WORD.test(s.slice(j - size(j), j)), mark = (j) => j > 0 && "'’-".includes(s[j - 1]);
    let i = s.length;
    if (mark(i)) i--;
    if (!letter(i)) return null;
    for (;;) { while (letter(i)) i -= size(i); if (mark(i) && letter(i - 1)) i--; else break; }
    return [s.slice(i)];
  };
  const sentence = (before) => {
    const s = before.split('\n').pop();
    let at = 0;
    for (const m of s.matchAll(/[.!?…。！？]+["'”’)\]]*\s*/gu)) at = m.index + m[0].length;
    return s.slice(at);
  };
  // An open quotation in the caret's paragraph: straight double quotes by parity, the others by more openers than closers.
  // A ’ before a letter or digit (don’t, ’90s) is an apostrophe, and so is one closing nothing (students’).
  const inQuote = (s) => {
    const p = s.slice(s.lastIndexOf('\n') + 1), n = (re) => (p.match(re) || []).length;
    // A straight single quote opens before a letter, closes after a word, and is otherwise an apostrophe.
    let single = false;
    for (const m of p.matchAll(/'/g)) {
      const left = WORD.test(p[m.index - 1] || ''), right = WORD.test(p[m.index + 1] || '');
      if (!left && /\p{L}/u.test(p[m.index + 1] || '')) single = true;
      else if (single && !right) single = false;
    }
    return single || n(/"/g) % 2 === 1 || n(/“/g) > n(/”/g) || n(/«/g) > n(/»/g) || n(/‘/g) > n(/’(?![\p{L}\p{N}])/gu);
  };
  const word = (before) => (/[^ ] $/.test(before) ? before.slice(0, -1) : before);
  const fits = (before, after = '') => typeof before === 'string' && !inQuote(before) && !!caretWord(word(before)) && !/^[^\S\n]*[^\s]/.test(after)
    && sentence(word(before)).split(/\s+/).filter((w) => WORD.test(w)).length >= 3;
  // Document and suggestion caps count UTF-16 units; discard a low surrogate exposed at their start.
  const tailText = (s, n) => s.slice(-n).replace(/^[\uDC00-\uDFFF]/, '');
  // The next word of the gray text, with the space before it: what ⌥→ takes.
  const nextWord = (ghost) => /^\s*\S+/.exec(ghost)?.[0] || '';
  // What is left of the gray text once `typed` is typed at its place, or null when it isn't its start (quotes as the
  // editor's smart quotes write them count as the same).
  const fold = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const consume = (ghost, typed) => (typed && fold(ghost).startsWith(fold(typed)) ? ghost.slice(typed.length) || null : null);
  // The pause before it asks: about 500 ms, shorter as the student takes the gray text, longer as they pass it by.
  const PAUSE = { min: 250, max: 1000 };
  const pause = (score) => Math.round(Math.min(PAUSE.max, Math.max(PAUSE.min, 900 - 800 * score)));
  const learn = (score, took) => score * 0.8 + (took ? 0.2 : 0);
  // The pause Advanced's tuning set for the gray text (Settings → AI, ai/settings.js TUNE), else the adaptive one.
  const wait = (s, score) => { const p = s?.mode === 'advanced' ? s.tune?.completion?.pause : undefined; return Number.isSafeInteger(p) && p >= 100 && p <= 2000 ? p : pause(score); };
  // The connection's name on the chip.
  const providerName = (st, t) => (st?.provider === 'device' ? t('Chrome on-device AI') : st?.provider === 'apple' ? t('Apple Intelligence') : st?.provider === 'local' ? t('Rime') : st?.to || t('Endpoint'));
  // The models on this computer (ai/settings.js HERE): no model id, and a status that can change without the student.
  const HERE = ['device', 'apple', 'local'];
  // The text on each side of the caret at head that the gray text is asked with; the footnotes follow the draft.
  const around = (doc, head) => {
    const tx = (globalThis.GZ_WRITER_SCHEMA || require('../writer-schema.js')).text(doc, { notes: true }), off = tx.offsetAt(head);
    return { before: tailText(tx.text.slice(0, off), 1e6), after: tx.text.slice(off, off + 4001) };
  };
  const api = { fits, sentence, tailText, nextWord, consume, pause, wait, learn, providerName, around };
  const D = typeof GZ_AI_FAILURE !== 'undefined' ? GZ_AI_FAILURE : typeof require === 'function' ? require('../../ai/failure.js') : null;
  const reasonText = (e) => D?.explain(e) || '';

  const F = globalThis.GZ_WRITER_FRAME;
  if (!F || typeof document === 'undefined') return api;
  const t = (k, v) => F.t(k, v);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const KEYS = mac ? '⌘⇧K' : 'Ctrl+Shift+K';

  // ---- the port ------------------------------------------------------------------------------------------------------
  let port = null, asked = 0, generation = 0;
  const safariPort = (() => { try { return /^safari-web-extension:/i.test(chrome.runtime.getURL('')); } catch { return false; } })();
  const waits = new Map(); // message id → its answer's handler
  const hangUp = () => {
    const p = port;
    port = null;
    for (const w of [...waits.values()]) w({ type: 'error', error: 'connection-lost' });
    waits.clear();
    try { p?.disconnect(); } catch { /* gone */ }
  };
  // → the answer that ends message m: a status, an end or an error; .id is its id. ms: an error 'timeout' after that long.
  const ask = (m, ms, progress) => {
    // Safari can retire an idle worker without disconnecting its old port. Start a fresh batch when nobody is waiting;
    // never replace a connection with pending requests or replay an inference that may already have executed.
    if (safariPort && port && !waits.size) hangUp();
    const id = ++asked;
    return Object.assign(new Promise((resolve) => {
      const late = ms && setTimeout(() => {
        const finish = waits.get(id); if (!finish) return;
        finish({ type: 'error', error: 'timeout' });
        try { port?.postMessage({ id, op: 'cancel' }); } catch { /* disconnected */ }
      }, ms);
      waits.set(id, (a) => { if (['status', 'end', 'error', 'warmed'].includes(a?.type)) { clearTimeout(late); waits.delete(id); resolve(a); } else progress?.(a); });
      try {
        if (!port) {
          const p = port = chrome.runtime.connect({ name: 'glaze:ai' });
          p.onMessage.addListener((a) => { if (port === p) waits.get(a?.id)?.(a); });
          p.onDisconnect.addListener(() => { if (port === p) hangUp(); });
        }
        port.postMessage({ id, ...m });
      } catch { waits.delete(id); resolve({ type: 'error', error: 'failed' }); }
    }), { id });
  };
  const cancel = (id) => { const w = waits.get(id); if (!w) return; w({ type: 'error', error: 'cancelled' }); try { port?.postMessage({ id, op: 'cancel' }); } catch { /* gone */ } };
  const run = (feature, task, input) => {
    if (!ok(feature)) return Object.assign(Promise.resolve({ type: 'error', error: 'off' }), { id: 0 });
    const gen = generation, r = ask({ op: 'run', feature, task, input }, task === 'writer.feedback' ? 310000 : task === 'writer.image' ? 130000 : undefined, task === 'writer.feedback' ? (a) => {
      if (a?.type === 'note' && gen === generation && fb.state === 'running' && ['evidence', 'criterion', 'summary'].includes(a.stage)) {
        fb.progress = { stage: a.stage, part: Number.isSafeInteger(a.part) ? a.part : 0, parts: Number.isSafeInteger(a.parts) ? a.parts : 0 }; paint();
      }
    } : undefined);
    return Object.assign(r.then((a) => gen === generation && ok(feature) ? a : { type: 'error', error: 'changed' }), { id: r.id });
  };

  // ---- what may run --------------------------------------------------------------------------------------------------
  // status per feature: the broker's answer, or null when Settings → AI says no (then nothing is asked).
  const status = { completion: null, writing: null };
  let outlineIdentity = '';
  const outlineListeners = new Set();
  const outlineChanged = () => { for (const fn of outlineListeners) try { fn(); } catch (e) { console.error(e); } };
  const ok = (f) => !quiet() && status[f]?.allowed === true && status[f]?.ready === true;
  const quiet = () => F.kind() === 'test' || F.context()?.kind === 'test' || !F.editor();
  // What Settings → AI said at the last check (null until it answers), whether a check is under way, since when the worker
  // has refused this attempt for its kind, and the model's download (0 to 1, from the worker's progress, or null).
  let checked = 0, said = null, checking = false, attemptSince = 0, loaded = null, attemptTimer = 0;
  // Why Feedback can't ask now: '' when it can; 'checking' | 'ai-off' | 'off' (the feature) | 'setup' | 'permission' |
  // 'download' | 'downloading' | 'apple-off' (Apple Intelligence is off in System Settings) | 'device' (the chosen on-device
  // model can't run here) | 'unverified' (the worker didn't
  // answer for this page) | 'attempt' (an attempt the worker hasn't been told is an assignment: it goes once the page says
  // so, else after 10 s) | 'unavailable'.
  const why = () => {
    if (ok('writing')) return '';
    if (F.kind() === 'test' || F.context()?.kind === 'test') return 'attempt';
    if (quiet() || checking || !said) return 'checking';
    if (said.on !== true) return 'ai-off';
    if (said.features?.writing !== true) return 'off';
    const st = status.writing;
    if (!st) return 'unverified';
    if (!st.allowed) return st.why === 'attempt' ? (Date.now() - attemptSince < 10000 ? 'checking' : 'attempt') : st.why ? 'unavailable' : 'off';
    if (st.why === 'unavailable' && st.provider === 'apple' && st.reason === 'off') return 'apple-off';
    if (st.why === 'unavailable' && HERE.includes(st.provider)) return 'device';
    return ['setup', 'permission', 'download', 'downloading'].includes(st.why) ? st.why : 'unavailable';
  };
  const invalidate = () => {
    generation++;
    status.completion = status.writing = null;
    outlineIdentity = '';
    stopImagePrefetch();
    outlineChanged();
    stopFlight();
    warmedAt = 0;
    hangUp();
    if (view()) clear(view());
    fb.done?.(); feedbackTurn++; feedbackRead?.(); feedbackRead = null;
    Object.assign(fb, { state: 'idle', criteria: [], place: null, done: null, grade: null, stale: false, error: '' });
    reviewing = false;
    render();
  };
  // A status ask that got no status (the port closed, the worker's check timed out) or a refusal for the attempt's kind
  // (the worker's word may still be on its way) asks again in this generation, after each of AGAIN's pauses: with none,
  // the gray text stayed off while Feedback, asked a moment later, ran (Safari, 2026-10-27).
  const ASK = { status: 30000 }, AGAIN = [500, 1000, 2000, 4000, 8000];
  const settled = (st) => st?.type === 'status' && !(st.allowed === false && st.why === 'attempt')
    && !(HERE.includes(st.provider) && !st.ready && ['unavailable', 'downloading'].includes(st.why));
  const again = (f, gen, n = 0) => setTimeout(async () => {
    if (gen !== generation || quiet()) return;
    const st = await ask({ op: 'status', feature: f }, ASK.status);
    if (gen !== generation || quiet()) return;
    if (st?.type === 'status') { status[f] = st; warmUp(); render(); scheduleImagePrefetch(); }
    if (!settled(st) && n + 1 < AGAIN.length) again(f, gen, n + 1);
  }, AGAIN[n]);
  const refresh = async () => {
    checking = true;
    invalidate(); // close admission before either asynchronous read can yield
    const gen = generation;
    checked = Date.now();
    let s = null;
    try { s = (await chrome.storage.local.get('ai'))?.ai; } catch { /* no storage */ }
    if (gen !== generation || quiet()) return;
    // Whether a model is chosen for the feature is the worker's to say (status why 'setup'): an older store names it apart.
    const want = (f) => s?.on === true && s.features?.[f] === true;
    for (const f of ['completion', 'writing']) {
      const st = want(f) ? await ask({ op: 'status', feature: f }, ASK.status) : null;
      if (gen !== generation || quiet()) return;
      status[f] = st?.type === 'status' ? st : null;
      if (want(f) && !settled(st)) again(f, gen);
    }
    // Outline and Sources have their own consent. Resolve their safe cache identity without enabling Feedback's
    // status or any other writing task when its feature switch is off.
    const selection = s?.models?.writing?.use ? s.models.writing : s?.model;
    const configured = !!selection?.use && (!!selection.model || HERE.includes(selection.use)) || !!s?.use;
    const independent = s?.on === true && configured && (s.outline !== false ? 'writer.outline' : s.sources !== false ? 'writer.sources' : '');
    if (!want('writing') && independent) {
      const st = await ask({ op: 'status', feature: 'writing', task: independent }, ASK.status);
      if (gen !== generation || quiet()) return;
      outlineIdentity = typeof st?.identity === 'string' ? st.identity : '';
    }
    warmUp();
    said = s && typeof s === 'object' ? s : {};
    checking = false;
    outlineChanged();
    clearTimeout(attemptTimer);
    if (status.writing?.why === 'attempt') {
      attemptSince ||= Date.now();
      attemptTimer = setTimeout(paint, Math.max(0, attemptSince + 10000 - Date.now()) + 50);
    } else attemptSince = 0;
    if (status.writing?.why !== 'downloading') loaded = null;
    render();
    scheduleImagePrefetch();
  };
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.ai) refresh(); }); } catch { /* no storage */ }
  const recover = () => { if (!checking && !quiet() && Date.now() - checked > 5000 && HERE.includes(status.writing?.provider) && !status.writing.ready) refresh(); };
  addEventListener('focus', recover);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopImagePrefetch(); if (fb.state === 'running') stopFeedback(); }
    else { recover(); scheduleImagePrefetch(); }
  });
  addEventListener('pagehide', () => { imagesDestroyed = true; stopImagePrefetch(); if (fb.state === 'running') stopFeedback(); });
  addEventListener('pageshow', () => { imagesDestroyed = false; recover(); scheduleImagePrefetch(); });

  // ---- the editor --------------------------------------------------------------------------------------------------
  const { Plugin, PluginKey, TextSelection } = GZ_PM.state;
  const { Decoration, DecorationSet } = GZ_PM.view;
  const { Mapping } = GZ_PM.transform;
  const S = GZ_WRITER_SCHEMA;
  const view = () => F.editor()?.view || null;
  // text() uses a newline for both a paragraph boundary and a hard break. A hard break cannot end a quotation's guard:
  // read the caret's actual textblock, with its inline breaks as spaces.
  const quoted = ($head) => inQuote($head.parent.textBetween(0, $head.parentOffset, '', ' ').replace(/\n/g, ' '));
  const KEY = new PluginKey('gz-writer-ai');
  // Mappings since a run began, so its offsets land where the words are now (review issues, feedback passages).
  const trackers = new Set();
  const track = () => { const m = new Mapping(); trackers.add(m); return { m, done: () => trackers.delete(m) }; };
  let score = 0.5, timer = 0, flight = 0, shown = 0;
  // The sentences as the gray text shown here would have finished them, the newest 40: the model is told them and the task
  // refuses them again (ai/tasks/writer-complete.js input past). In memory only, for one document: a new editor state
  // (another paper) or a document replaced whole (the page's own text, a version restored) starts it again.
  const past = [];
  // The gray text's model, readied as the box opens, on focus a minute later, and every 90 s while focused, so the first
  // pause is as quick as the next (the owner, 2026-10-27; ai/broker.js op warm: nothing is asked of the model). After a
  // space and mid-word it reads different instructions (ai/tasks/writer-complete.js), so both are readied.
  const WARM = { again: 60000 };
  let warmedAt = 0, keeping = 0;
  const warmUp = (now = false) => {
    if (!ok('completion') || (!now && Date.now() - warmedAt < WARM.again)) return;
    warmedAt = Date.now();
    const base = { after: '', mode: F.mode() === 'paper' ? 'paper' : 'compose', kind: F.kind(), context: F.context() };
    for (const before of ['Words to warm with ', 'Words to warm with']) ask({ op: 'warm', feature: 'completion', task: 'writer.complete', input: { ...base, before } });
  };
  const stopFlight = () => { clearTimeout(timer); timer = 0; if (flight) { cancel(flight); flight = 0; } };
  const set = (v, g) => v.dispatch(v.state.tr.setMeta(KEY, g).setMeta('addToHistory', false));
  const clear = (v) => { if (KEY.getState(v.state)) set(v, null); };
  const dismissCompletion = () => {
    const v = view();
    if (!v || !KEY.getState(v.state)) return false;
    score = learn(score, false); set(v, null);
    return true;
  };
  // The gray text: its words, then the Tab keycap, faded in when it first shows and never while typing into it.
  const ghostDom = (g) => () => {
    const s = document.createElement('span');
    s.className = g.fresh ? 'gz-ghost gz-in' : 'gz-ghost';
    s.setAttribute('aria-hidden', 'true');
    const k = document.createElement('kbd');
    k.className = 'gz-k';
    k.textContent = 'Tab';
    s.append(g.text, k);
    return s;
  };
  const take = (v, g, text) => {
    const rest = g.text.slice(text.length);
    const tr = v.state.tr.insertText(text, g.pos);
    tr.setSelection(TextSelection.create(tr.doc, g.pos + text.length)).setMeta(KEY, rest ? { ...g, pos: g.pos + text.length, text: rest, fresh: false } : null);
    if (!rest) score = learn(score, true);
    v.dispatch(tr.scrollIntoView());
  };
  const plugin = new Plugin({
    key: KEY,
    state: {
      init: () => { past.length = 0; return null; },
      apply(tr, g, old, now) {
        if (tr.steps.some((st, i) => st.slice && st.from === 0 && st.to === tr.docs[i].content.size)) past.length = 0;
        const meta = tr.getMeta(KEY);
        if (meta !== undefined) return meta;
        if (!g) return null;
        if (tr.docChanged) {
          // Typed at its place, the same characters: what's left of it stays, a step on.
          const start = tr.mapping.map(g.pos, -1), end = tr.mapping.map(g.pos, 1);
          if (start === g.pos && end > start && now.doc.content.size - old.doc.content.size === end - start && now.selection.empty && now.selection.head === end) {
            const rest = consume(g.text, now.doc.textBetween(start, end));
            if (rest) return { ...g, pos: end, text: rest, fresh: false };
            if (fold(g.text) === fold(now.doc.textBetween(start, end))) { score = learn(score, true); return null; }
          }
          score = learn(score, false);
          return null;
        }
        if (!now.selection.eq(old.selection)) { score = learn(score, false); return null; }
        return g;
      },
    },
    appendTransaction(trs) { for (const m of trackers) for (const tr of trs) m.appendMapping(tr.mapping); return null; },
    props: {
      decorations(state) {
        const g = KEY.getState(state);
        return g ? DecorationSet.create(state.doc, [Decoration.widget(g.pos, ghostDom(g), { side: 1, ignoreSelection: true, key: `gz-ghost${g.id}:${g.fresh ? 1 : 0}:${g.text}` })]) : null;
      },
      handleKeyDown(v, e) {
        // Cancel before the browser handles the key, without waiting for ProseMirror's document/selection transaction:
        // a reply in that gap must not insert a widget at the native input's caret.
        // Modifier keys alone do not start an edit and must not interrupt a completion's pause.
        if (!['Shift', 'Alt', 'Control', 'Meta', 'CapsLock', 'Fn', 'AltGraph'].includes(e.key)) stopFlight();
        if ((mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
          if (!ok('writing')) return false;
          review();
          return true;
        }
        const g = KEY.getState(v.state);
        if (!g) return false;
        const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
        if (e.key === 'Tab' && plain) { take(v, g, g.text); return true; }
        if (e.key === 'ArrowRight' && !e.shiftKey && (mac ? e.altKey && !e.ctrlKey && !e.metaKey : e.ctrlKey && !e.altKey && !e.metaKey)) { take(v, g, nextWord(g.text)); return true; }
        if (e.key === 'Escape') return dismissCompletion();
        if (['Shift', 'Alt', 'Control', 'Meta', 'CapsLock', 'Fn', 'AltGraph'].includes(e.key) || (e.key.length === 1 && !e.ctrlKey && !e.metaKey)) return false;
        score = learn(score, false);
        set(v, null);
        return false;
      },
      handleDOMEvents: {
        // Dictation, replacement text, paste and touch keyboards need not send keydown. Leave their native input alone.
        beforeinput: () => { stopFlight(); return false; },
        compositionstart: (v) => { stopFlight(); clear(v); return false; },
        blur: (v) => { stopFlight(); clear(v); clearInterval(keeping); keeping = 0; return false; },
        focus: () => { recover(); warmUp(); clearInterval(keeping); keeping = setInterval(() => warmUp(true), 90000); return false; },
      },
    },
    // A change to the text starts the pause again; any change at all ends the run in flight.
    view: () => ({
      update(v, prev) {
        if (v.state.doc === prev.doc && v.state.selection.eq(prev.selection)) return;
        stopFlight();
        if (v.state.doc !== prev.doc && fb.grade && !fb.stale) { fb.stale = true; paint(); }
        if (v.state.doc !== prev.doc && !KEY.getState(v.state) && ok('completion')) timer = setTimeout(complete, wait(said, score));
      },
      destroy: () => { stopFlight(); clearInterval(keeping); keeping = 0; imagesDestroyed = true; stopImagePrefetch(); if (fb.state === 'running') stopFeedback(); },
    }),
  });

  // ---- the gray text -------------------------------------------------------------------------------------------------
  const live = document.createElement('div');
  live.className = 'gz-sr';
  live.setAttribute('aria-live', 'polite');
  const say = (s) => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = s; }); };
  const complete = async () => {
    timer = 0;
    const v = view();
    if (!v || !ok('completion') || v.composing || !v.hasFocus() || KEY.getState(v.state)) return;
    const st = v.state, { selection } = st;
    if (!selection.empty || !selection.$head.parent.isTextblock || selection.$head.parent.type.spec.code || quoted(selection.$head)) return;
    const { before, after } = around(st.doc, selection.head);
    if (!fits(before, after)) return;
    const r = run('completion', 'writer.complete', { before, after, mode: F.mode() === 'paper' ? 'paper' : 'compose', kind: F.kind(), context: F.context(), past: past.slice() });
    flight = r.id;
    const end = await r;
    if (flight !== r.id) return;
    flight = 0;
    if (end.type !== 'end' || typeof end.output !== 'string') { if (['attempt', 'feature', 'off', 'setup', 'permission'].includes(end.error)) refresh(); return; }
    const now = v.state;
    if (now.doc !== st.doc || !now.selection.eq(selection) || v.composing || !v.hasFocus()) return;
    set(v, { pos: selection.head, text: end.output, fresh: true, id: ++shown });
    if (past.push(tailText(`${sentence(before)}${end.output}`, 600)) > 40) past.shift();
    say(t('Suggestion: {text}', { text: end.output.trim() }));
  };

  // Why the gray text isn't showing at the caret now, from the frame's console: GZ_WRITER_AI.gate().
  const gate = () => {
    const v = view();
    if (!v) return 'no editor';
    if (!ok('completion')) return `not allowed: ${JSON.stringify(status.completion)}`;
    if (v.composing) return 'composing';
    if (!v.hasFocus()) return 'no focus';
    const st = v.state, { selection } = st;
    if (!selection.empty) return 'a selection';
    if (!selection.$head.parent.isTextblock || selection.$head.parent.type.spec.code) return 'not at this caret';
    if (quoted(selection.$head)) return 'in a quotation';
    const { before, after } = around(st.doc, selection.head);
    if (!fits(before, after)) return 'not at this caret';
    return KEY.getState(st) ? 'showing' : flight ? 'asking' : timer ? 'waiting for the pause' : 'ready: type a letter or a space';
  };

  // ---- Check with AI -----------------------------------------------------------------------------------------------
  const KINDS = { spelling: 'spelling', grammar: 'grammar', punctuation: 'grammar', style: 'style', clarity: 'style' };
  let reviewing = false;
  // Offsets of a run's text (S.text of the doc it read) → positions now, or null when those words have changed since.
  // edit: a range a suggestion replaces, so never one holding a footnote mark or picture, nor one a mark or picture was put into
  // since. Check the leaves themselves: a character used to stand for one could also be literal text in the quote.
  const placer = (doc, m, edit = false) => {
    const tx = S.text(doc);
    return (start, end, quote) => {
      const at = edit ? tx.range(start, end) : { from: tx.posAt(start), to: tx.posAt(end, -1) };
      if (!at) return null;
      const from = m.map(at.from, 1), to = m.map(at.to, -1), v = view();
      if (!v || to <= from) return null;
      let blocked = false;
      const leaf = edit ? (n) => { if (n.type.name !== 'hard_break') blocked = true; return ''; } : undefined;
      const words = v.state.doc.textBetween(from, to, '\n', leaf);
      return !blocked && words === quote ? { from, to } : null;
    };
  };
  const review = async () => {
    const v = view();
    if (!v || !ok('writing') || reviewing) return;
    const doc = v.state.doc, text = S.text(doc, { notes: true }).text;
    if (!text.trim()) return;
    const tr = track(), gen = generation;
    reviewing = true;
    render();
    const end = await run('writing', 'writer.review', { text, mode: F.mode() === 'paper' ? 'paper' : 'compose', kind: F.kind(), context: F.context() });
    if (gen !== generation) { tr.done(); return; }
    reviewing = false;
    render();
    try {
      if (end.type !== 'end' || !Array.isArray(end.output?.issues)) { say(t("AI couldn't check it.")); return; }
      const place = placer(doc, tr.m, true);
      const issues = end.output.issues.map((i, n) => { const at = place(i.start, i.end, i.quote); return at && { ...at, source: 'ai', kind: KINDS[i.kind] || 'style', message: i.message, suggestions: i.suggestions, sure: false, id: `ai-${n}-${at.from}` }; }).filter(Boolean);
      globalThis.GZ_WRITER_ISSUES?.set('ai', issues);
      say(issues.length ? t('AI found {n} issues.', { n: issues.length }) : t('AI found no issues.'));
    } finally { tr.done(); }
  };

  // ---- Feedback ----------------------------------------------------------------------------------------------------
  // One result for the frame, shown by every mounted view.
  const fb = { state: 'idle', criteria: [], place: null, done: null, grade: null, stale: false, error: '' };
  const views = new Set();
  const assignment = () => { const a = F.context()?.assignment; return !!a && !!(a.instructions || a.description || a.rubric || a.files?.length); };
  // The paper's layout, as writer.feedback tells the model the .docx is laid out.
  const layout = () => {
    const paper = globalThis.GZ_WRITER_PAPER?.current(), f = paper?.look?.() || paper?.format();
    if (!f) return null;
    let mixed = false;
    view()?.state.doc.descendants?.((n) => {
      if (n.attrs?.line != null || n.attrs?.lineExact != null || n.attrs?.lineAtLeast != null) mixed = true;
      if (n.marks?.some((m) => m.type.name === 'text_style' && ((m.attrs.font && m.attrs.font !== f.font) || (m.attrs.size && m.attrs.size !== f.size)))) mixed = true;
    });
    const customHeader = f.setup && !(f.setup.own && f.setup.headers?.default == null);
    const parts = customHeader ? [...(f.setup.headers?.default || []), ...(f.setup.headers?.first || [])] : [];
    const header = customHeader ? (parts.some((p) => p.runs?.some((r) => r.text?.trim() || r.field)) ? 'custom' : 'none') : f.header.text;
    return { format: f.label, font: f.font, size: f.size, line: f.line, margin: f.margins.every((m) => m === f.margins[0]) ? f.margins[0] : null, header, ...(mixed && { mixed: true }) };
  };
  const layoutChanged = () => { if (fb.grade && !fb.stale && fb.layoutKey !== JSON.stringify(layout())) { fb.stale = true; paint(); } };
  // The assignment's attached files, read by the page for image preparation or Feedback (writer/writer-context-assignment.js
  // attachments): [{ name, text } | { name, image }], none after two minutes. Pictures aren't read for a model known not to
  // take them.
  let asks = 0;
  const files = new Map(); // ask id → its answer's handler
  F.handle?.('attachments', (m) => { const list = Array.isArray(m.files) ? [...m.files] : []; if (m.incomplete === true) list.incomplete = true; files.get(m.id)?.(list); });
  const attachments = () => { let stop; const request = new Promise((resolve) => {
    const id = ++asks, end = (v) => { clearTimeout(timer); files.delete(id); resolve(v); }, timer = setTimeout(() => end([]), 120000);
    files.set(id, end); stop = () => end([]);
    try { F.say({ type: 'attachments', id, images: status.writing?.caps?.images !== false }); } catch { end([]); }
  }); return Object.assign(request, { stop: () => stop() }); };
  const attachmentContext = (ctx, named, read) => {
    const provided = read.length ? read : (Array.isArray(named) ? named : []);
    const incomplete = ctx?.assignment?.incomplete === true || read.incomplete === true || provided.some((p) => p.incomplete === true);
    return { context: { ...ctx, assignment: { ...ctx.assignment, files: provided, ...(incomplete && { incomplete: true }) } },
      unreadFiles: (Array.isArray(named) ? named : []).filter((f) => !provided.some((p) => (p.id && f.id ? p.id === f.id : p.name === f.name) && !p.incomplete && (p.text?.trim() || p.image?.data))).map((f) => f.name || 'File') };
  };
  // The worker owns validated visual readings and their persistent cache. This frame only schedules one preparation per
  // assignment/model/layout snapshot and joins it before Feedback, so opening Feedback cannot read the same pixels twice.
  // No draft text, editor transaction, or page-supplied description participates in this background preparation.
  let imageTimer = 0, imagePrefetch = null, imagesDestroyed = false;
  const imageTried = new Set();
  const namedImages = (ctx) => (Array.isArray(ctx?.assignment?.files) ? ctx.assignment.files : []).filter((f) => f?.image === true && typeof f.name === 'string' && f.name.trim());
  const imageReady = () => !imagesDestroyed && !document.hidden && !checking && said?.on === true && said.features?.writing === true
    && F.mode() === 'paper' && F.context()?.kind === 'assignment' && ok('writing') && status.writing?.caps?.images === true && namedImages(F.context()).length > 0;
  const imageKey = () => {
    try { return JSON.stringify({ context: F.context(), paper: layout(), model: said?.models?.writing?.use ? said.models.writing : said?.model || said?.use,
      provider: status.writing?.provider, selected: status.writing?.model, to: status.writing?.to }); } catch { return ''; }
  };
  const stopImagePrefetch = () => {
    clearTimeout(imageTimer); imageTimer = 0;
    const old = imagePrefetch; imagePrefetch = null;
    if (!old) return;
    old.stopped = true; old.read?.stop(); cancel(old.job);
  };
  const prefetchImages = () => {
    clearTimeout(imageTimer); imageTimer = 0;
    if (!imageReady()) return null;
    const key = imageKey();
    if (!key) return null;
    if (imagePrefetch?.key === key && !imagePrefetch.stopped) return imagePrefetch;
    stopImagePrefetch();
    if (imageTried.has(key)) return null;
    const ctx = F.context(), named = namedImages(ctx), paper = layout();
    const work = imagePrefetch = { key, gen: generation, read: null, job: 0, stopped: false, promise: null };
    const current = () => imagePrefetch === work && !work.stopped && work.gen === generation && imageReady() && imageKey() === key;
    work.promise = (async () => {
      const reading = work.read = attachments(), read = await reading;
      work.read = null;
      if (!current()) return [];
      const { context } = attachmentContext(ctx, ctx.assignment.files, read), seen = new Set();
      for (const file of read) {
        if (!current()) return [];
        const attachment = file && named.find((f) => (f.id && file.id ? f.id === file.id : f.name === file.name));
        if (!attachment || seen.has(attachment) || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.image?.mime) || typeof file.image?.data !== 'string' || !file.image.data) continue;
        seen.add(attachment);
        const job = run('writing', 'writer.image', { name: file.name, image: { mime: file.image.mime, data: file.image.data }, context, paper });
        work.job = job.id;
        await job;
        work.job = 0;
      }
      if (!current()) return [];
      imageTried.add(key);
      return read;
    })();
    return work;
  };
  const scheduleImagePrefetch = () => {
    clearTimeout(imageTimer); imageTimer = 0;
    if (!imageReady()) { stopImagePrefetch(); return; }
    const key = imageKey();
    if (imagePrefetch && imagePrefetch.key !== key) stopImagePrefetch();
    if (!key || imagePrefetch?.key === key || imageTried.has(key)) return;
    imageTimer = setTimeout(prefetchImages, 400);
  };
  let feedbackTurn = 0, feedbackRead = null;
  const stopFeedback = () => {
    feedbackTurn++; feedbackRead?.(); feedbackRead = null; cancel(fb.job); fb.done?.();
    Object.assign(fb, { state: 'idle', job: 0, done: null, progress: null }); paint();
  };
  const feedback = async () => {
    const v = view();
    if (!v || !ok('writing') || fb.state === 'running' || !assignment()) return;
    const doc = v.state.doc, text = S.text(doc, { notes: true }).text;
    if (!text.trim()) return;
    fb.done?.();
    const tr = track(), gen = generation, turn = ++feedbackTurn;
    Object.assign(fb, { state: 'running', criteria: [], place: null, done: tr.done, grade: null, stale: false, error: '', progress: null, job: 0 });
    paint();
    const paper = F.mode() === 'paper', ctx = F.context(), named = ctx?.assignment?.files;
    const prefetch = prefetchImages();
    const reading = prefetch?.promise || (Array.isArray(named) && named.length ? attachments() : null);
    feedbackRead = prefetch ? stopImagePrefetch : reading?.stop || null;
    const read = reading ? await reading : [];
    if (gen !== generation || turn !== feedbackTurn) { tr.done(); return; }
    if (!ok('writing') || document.hidden || (prefetch && (prefetch.stopped || prefetch.key !== imageKey()))) { stopFeedback(); return; }
    feedbackRead = null;
    const { context, unreadFiles } = attachmentContext(ctx, named, read);
    const layoutSnapshot = paper ? layout() : null, layoutKey = JSON.stringify(layoutSnapshot);
    const job = run('writing', 'writer.feedback', { text, mode: paper ? 'paper' : 'compose', kind: F.kind(), context, unreadFiles, ...(paper ? { paper: layoutSnapshot, grade: true } : {}) });
    fb.job = job.id; const end = await job;
    if (gen !== generation || turn !== feedbackTurn || fb.job !== job.id) { tr.done(); return; }
    if (end.type !== 'end' || !Array.isArray(end.output?.criteria)) { tr.done(); Object.assign(fb, { state: 'error', done: null, error: end.error || 'invalid-response', detail: D?.diagnostic(end) || {} }); if (fb.error !== 'cancelled') globalThis.GZ_I18N?.notice?.(t("AI couldn't give feedback."), fb.error); paint(); return; }
    Object.assign(fb, { state: 'done', criteria: end.output.criteria, place: placer(doc, tr.m), grade: end.output.grade || null, reason: end.output.reason || null, layoutKey, stale: v.state.doc !== doc || layoutKey !== JSON.stringify(paper ? layout() : null) });
    paint();
  };
  const STATUS = { met: ['Met', 'var(--gz-ok)', '{n} met'], partly: ['Partly', 'var(--gz-warn)', '{n} partly'], missing: ['Missing', 'var(--gz-err)', '{n} missing'] };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const show = (q) => {
    const at = fb.place?.(q.start, q.end, q.quote), v = view();
    if (!at || !v) return false;
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, at.from, at.to)).scrollIntoView());
    v.focus();
    return true;
  };
  // Settings → AI, in a tab the worker opens: Firefox gives this frame no tabs API, and Safari kills the page when it calls one.
  const settings = () => {
    try { Promise.resolve(chrome.runtime.sendMessage({ type: 'glaze:settings-at', hash: '#ai/setup' })).catch(() => {}); } catch { /* gone */ }
  };
  const draw = (box) => {
    box.textContent = '';
    const panel = panels.get(box);
    if (panel) panel.pages = [];
    box.setAttribute('aria-busy', String(fb.state === 'running'));
    const no = why();
    if (no) {
      const host = status.writing?.to || '';
      const say = {
        checking: () => t('Checking whether AI can run here…'),
        'ai-off': () => t('AI is off. Turn it on in Settings → AI.'),
        off: () => t('Feedback is off. Turn it on in Settings → AI.'),
        setup: () => t('No AI model is chosen. Choose one in Settings → AI.'),
        permission: () => (host ? t('Glaze needs permission to reach {host}. Allow it in Settings → AI.', { host }) : t('AI isn’t available right now.')),
        download: () => t('The on-device model isn’t downloaded. Download it in Settings → AI.'),
        downloading: () => (loaded === null ? t('Downloading the model…') : t('Downloading the model: {pct}', { pct: `${Math.round(loaded * 100)}%` })),
        'apple-off': () => t('Apple Intelligence is off. Turn it on in System Settings.'),
        device: () => reasonText(status.writing) ? t(reasonText(status.writing)) : t('{provider} is unavailable. Choose another model in Settings → AI.', { provider: providerName(status.writing, t) }),
        unverified: () => t('Glaze couldn’t confirm this page may use AI. Reload the page to try again.'),
        attempt: () => t('AI is only available on confirmed assignments, never on tests.'),
      }[no];
      box.append(el('p', 'gz-fb-note', say ? say() : t('AI isn’t available right now.')));
      if (['device', 'downloading'].includes(no)) {
        const retry = el('button', 'gz-fb-run', t('Try again')); retry.type = 'button'; retry.addEventListener('click', refresh); box.append(retry);
      }
      if (['ai-off', 'off', 'setup', 'permission', 'download', 'device'].includes(no)) {
        const go = el('button', 'gz-fb-run', t('Settings'));
        go.type = 'button';
        go.addEventListener('click', settings);
        box.append(go);
      }
      return;
    }
    if (!assignment()) { box.append(el('p', 'gz-fb-note', t('No instructions or rubric to check against.'))); return; }
    const run = (text, primary) => {
      const b = el('button', primary ? 'gz-fb-run' : 'gz-fb-run gz-fb-ghost');
      b.type = 'button';
      if (fb.state === 'running') { b.disabled = true; b.append(el('span', 'gz-spin')); }
      b.append(text);
      b.addEventListener('click', feedback);
      return b;
    };
    if (fb.state === 'error') {
      const card = el('div', 'gz-fb-error'), top = el('div', 'gz-fb-top'), dot = el('span', 'gz-dot');
      dot.style.background = 'var(--gz-err)';
      top.append(dot, el('span', 'gz-fb-msg', t("AI couldn't give feedback.")));
      const reason = { timeout: t('Timed out'), 'connection-lost': t('Connection lost'), 'provider-unavailable': t('Unavailable'), 'request-rejected': t('Refused'),
        cancelled: t('Cancelled'), permission: t('Glaze isn’t allowed to reach this address.'), setup: t('Choose a model'), busy: t('Running'), often: t('Not ready'),
        'invalid-response': t('Unreadable answer'), check: t('No usable answer'), refusal: t('No usable answer'), size: t('The document is too large.'), limit: t('The document is too large.') }[fb.error] || t('No usable answer');
      const detail = reasonText(fb.detail) ? t(reasonText(fb.detail)) : reason;
      const counts = Number.isSafeInteger(fb.detail?.actual) && Number.isSafeInteger(fb.detail?.limit) ? (fb.detail.reason === 'response-limit' ? t('{n} bytes', { n: `${fb.detail.actual}/${fb.detail.limit}` }) : `${fb.detail.actual}/${fb.detail.limit}`)
        : Number.isSafeInteger(fb.detail?.tokens) && Number.isSafeInteger(fb.detail?.context) ? t('{n} tokens', { n: `${fb.detail.tokens}/${fb.detail.context}` }) : '';
      card.append(top, el('p', 'gz-fb-note', detail + (counts ? ` (${counts})` : '')), run(t('Try again'), true));
      box.append(card);
      return;
    }
    // The head: what came back (or how many criteria it reads), and the run button.
    const head = el('div', 'gz-fb-head'), sum = el('div', 'gz-fb-sum');
    head.append(sum);
    box.append(head);
    if (fb.state === 'idle') { sum.textContent = t('Not run yet'); head.append(run(t('Get feedback'), true)); return; }
    if (fb.state === 'running') {
      const a = F.context()?.assignment, n = a?.rubric?.criteria?.length || a?.criteria?.length;
      if (n) sum.textContent = t('Criteria: {n}', { n });
      const stage = fb.progress?.stage;
      const reading = stage === 'criterion' && fb.progress.parts > 0 ? t('Checking criterion {n} of {total}…', { n: fb.progress.part, total: fb.progress.parts }) : stage === 'evidence' ? t('Reading assignment material…') : stage === 'summary' ? t('Summarizing feedback…') : t('Reading your draft…');
      head.append(run(reading, false));
      const stop = el('button', 'gz-fb-run gz-fb-ghost', t('Cancel')); stop.type = 'button';
      stop.addEventListener('click', stopFeedback); head.append(stop);
      for (const lines of [3, 3, 2]) { const k = el('div', 'gz-fb-skel'); k.setAttribute('aria-hidden', 'true'); for (let i = 0; i < lines; i++) k.append(el('i')); box.append(k); }
      return;
    }
    if (!fb.grade && fb.reason?.key) box.append(el('p', 'gz-fb-note', t(fb.reason.key, fb.reason.vars)));
    for (const [status, [, colour, count]] of Object.entries(STATUS)) {
      const n = fb.criteria.filter((c) => c.status === status).length;
      if (!n) continue;
      const part = el('span'), dot = el('span', 'gz-dot');
      dot.style.background = colour;
      part.append(dot, t(count, { n }));
      sum.append(part);
    }
    head.append(run(t('Check again'), false));
    if (fb.grade) {
      const card = el('section', 'gz-fb-grade');
      card.append(el('h3', '', t('Grade as is')));
      if (fb.stale) card.append(el('p', 'gz-fb-note', t('Draft changed after this assessment. Check again to grade the current version.')), run(t('Check again'), true));
      else {
        const g = fb.grade, number = (n) => new Intl.NumberFormat(document.documentElement?.lang || undefined, { maximumFractionDigits: 2 }).format(n);
        const score = Number.isFinite(g.earned) && Number.isFinite(g.total) && g.total > 0 && g.earned >= 0 && g.earned <= g.total ? `${number(g.earned)}/${number(g.total)}` : '';
        card.append(el('strong', 'gz-fb-score', score ? t('Estimated grade: {score}', { score }) : t('Score unavailable')));
        if (!score) card.append(el('p', 'gz-fb-comment', g.reason?.key ? t(g.reason.key, g.reason.vars) : t('The assessment did not provide enough detail to verify a score.')));
        if (g.summary) card.append(el('p', 'gz-fb-comment', g.summary));
      }
      box.append(card);
    }
    if (!fb.criteria.length) box.append(el('p', 'gz-fb-note', t('No criteria to check.')));
    const pageAt = panel?.pageAt;
    fb.criteria.forEach((c, i) => {
      const card = el('div', 'gz-fb-item'), top = el('div', 'gz-fb-top');
      const [word] = STATUS[c.status] || STATUS.partly;
      card.style.animationDelay = `${Math.min(i, 5) * 30}ms`;
      top.append(el('span', `gz-fb-chip ${STATUS[c.status] ? c.status : 'partly'}`, t(word)));
      const l = c.level;
      if (l?.label) top.append(el('span', 'gz-fb-level', l.value != null && l.points != null ? `${l.label} · ${l.value}/${l.points}` : l.label));
      if (c.score && !fb.stale && !(l?.value === c.score.earned && l?.points === c.score.total)) top.append(el('span', 'gz-fb-level', `${c.score.earned}/${c.score.total}`));
      card.append(top, el('div', 'gz-fb-crit', c.label));
      if (c.comment) card.append(el('p', 'gz-fb-comment', c.comment));
      for (const q of c.quotes) {
        const b = el('button', 'gz-fb-quote');
        b.type = 'button';
        b.append(el('q', 'gz-fb-qtext', q.quote));
        if (pageAt) {
          const label = el('small', 'gz-fb-page');
          const update = () => {
            const at = fb.place?.(q.start, q.end, q.quote), page = at && pageAt(at.from);
            const text = page ? t('p. {n}', { n: page }) : '';
            if (label.hidden !== !page) label.hidden = !page;
            if (label.textContent !== text) label.textContent = text;
          };
          panel.pages.push(update);
          update();
          b.append(label);
        }
        b.addEventListener('click', () => { if (!show(q)) b.classList.add('gz-gone'); });
        card.append(b);
      }
      box.append(card);
    });
  };
  const paint = () => { for (const box of views) { const focused = box.contains(document.activeElement); draw(box); if (focused) box.focus({ preventScroll: true }); } };
  // The Feedback panel, in any container (the paper's side panel tab, with opts.pageAt(pos) for its passages' pages;
  // compose's popover over the chip). updatePages() follows pagination without replacing the focused passage button.
  // → { el, updatePages, destroy }.
  const panels = new WeakMap(); // a panel → its page mapper and page labels
  const feedbackView = (container, opts = {}) => {
    const box = el('div', 'gz-fb');
    box.tabIndex = -1;
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', t('Feedback'));
    box.setAttribute('aria-live', 'polite');
    container.append(box);
    const panel = { ...opts, pages: [] };
    panels.set(box, panel);
    views.add(box);
    recover();
    draw(box);
    return { el: box, updatePages: () => { for (const update of panel.pages) update(); }, destroy: () => { panel.pages = []; panels.delete(box); views.delete(box); box.remove(); } };
  };

  // ---- the chip, its menu and the ⋯ entry --------------------------------------------------------------------------
  const chip = el('button', 'gz-ai-chip');
  chip.type = 'button';
  chip.setAttribute('aria-haspopup', 'menu');
  chip.setAttribute('aria-expanded', 'false');
  const dot = el('span', 'gz-dot'), name = el('span', 'gz-ai-name');
  chip.append(dot, name);
  const menu = el('div', 'pop menu gz-ai-menu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  const item = (cls, fn) => { const b = el('button', cls); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.addEventListener('click', () => { shut(); chip.focus(); fn(); }); menu.append(b); return b; };
  const checkItem = item('gz-ai-check', review), fbItem = item('gz-ai-fb', () => openFeedback());
  const pop = el('div', 'pop gz-ai-pop');
  pop.hidden = true;
  pop.tabIndex = -1;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', t('Feedback'));
  let moreItem = null, fbView = null;
  const label = (b, text, keys) => { b.textContent = text; if (keys) b.append(el('span', 'gz-keys', keys)); };
  // Shown by a fade and scale (writer.css .pop), hidden at once.
  const open = (p) => { p.hidden = false; p.getBoundingClientRect(); p.setAttribute('data-open', ''); };
  const shut = () => {
    for (const p of [menu, pop]) { p.hidden = true; p.removeAttribute('data-open'); }
    chip.setAttribute('aria-expanded', 'false');
    chip.setAttribute('aria-haspopup', 'menu');
    fbView?.destroy();
    fbView = null;
  };
  const place = (p) => {
    const r = chip.getBoundingClientRect();
    p.style.left = `${Math.max(3, Math.min(r.left, innerWidth - p.offsetWidth - 3))}px`;
    p.style.bottom = `${innerHeight - r.top + 6}px`;
    p.style.maxHeight = `${Math.max(80, r.top - 9)}px`; // the frame is as tall as the box: above the chip, within it
  };
  const render = () => {
    const slot = F.slot('ai');
    const st = status.writing?.allowed ? status.writing : status.completion;
    const on = !quiet() && !!st?.allowed && (st.ready === true || ['download', 'downloading'].includes(st.why));
    if (moreItem) { moreItem.hidden = !ok('writing'); label(moreItem, t('Check with AI'), KEYS); }
    paint();
    if (!on) { chip.remove(); shut(); return; }
    name.textContent = providerName(st, t);
    chip.toggleAttribute('data-ready', ok('completion') || ok('writing'));
    chip.toggleAttribute('data-busy', reviewing || fb.state === 'running');
    chip.title = reviewing ? t('Checking…') : name.textContent;
    label(checkItem, t('Check with AI'), KEYS);
    label(fbItem, t('Feedback'));
    checkItem.hidden = !ok('writing');
    fbItem.hidden = !ok('writing') || !assignment();
    if (slot && chip.parentNode !== slot) slot.append(chip);
  };
  const openFeedback = () => {
    if (!assignment() || !ok('writing')) return;
    shut();
    fbView = feedbackView(pop);
    chip.setAttribute('aria-expanded', 'true');
    chip.setAttribute('aria-haspopup', 'dialog');
    open(pop);
    place(pop);
    pop.focus({ preventScroll: true });
    if (fb.state === 'idle') feedback();
  };
  chip.addEventListener('click', () => {
    if (!menu.hidden || !pop.hidden) { shut(); return; }
    if (Date.now() - checked > 30000) refresh();
    if (checkItem.hidden && fbItem.hidden) return;
    chip.setAttribute('aria-expanded', 'true');
    open(menu);
    place(menu);
    menu.querySelector('[role="menuitem"]:not([hidden])')?.focus();
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('[role="menuitem"]:not([hidden])')], i = items.indexOf(document.activeElement);
    if (e.key === 'Tab') { shut(); chip.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); shut(); chip.focus(); } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); }
  });
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); shut(); chip.focus(); } });
  document.addEventListener('pointerdown', (e) => { if ((!menu.hidden || !pop.hidden) && !menu.contains(e.target) && !pop.contains(e.target) && !chip.contains(e.target)) shut(); }, true);
  document.addEventListener('focusin', (e) => { if ((!menu.hidden || !pop.hidden) && !menu.contains(e.target) && !pop.contains(e.target) && e.target !== chip) shut(); });
  addEventListener('resize', () => { if (!menu.hidden) place(menu); if (!pop.hidden) place(pop); });

  // ---- the autocorrect's calls -------------------------------------------------------------------------------------
  // → { verdict: 'apply'|'suggest'|'keep', choice: index }, or null without an answer, in at most 5 s.
  // The index names the caller's candidate, even when the task deduplicates candidates; keep has choice -1.
  const decide = async ({ text, from, to, suggestions, context } = {}) => {
    if (!ok('writing') || typeof text !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to > text.length
      || !Array.isArray(suggestions) || !suggestions.length) return null;
    let a = 0, b = text.length;
    for (const m of text.slice(0, from).matchAll(/[.!?…]["'”’)\]]*\s+|\n/gu)) a = m.index + m[0].length;
    const tail = /[.!?…]["'”’)\]]*(?=\s|$)|\n/u.exec(text.slice(to));
    if (tail) b = to + tail.index + (tail[0] === '\n' ? 0 : tail[0].length);
    a = Math.max(a, to - 900); b = Math.min(b, Math.max(to, a + 1000));
    const candidates = suggestions.slice(0, 5).map(String);
    const r = run('writing', 'writer.decide', { sentence: text.slice(a, b), from: from - a, to: to - a, suggestions: candidates,
      context: context && typeof context === 'object' ? context : F.context() });
    const late = setTimeout(() => cancel(r.id), 5000);
    const end = await r;
    clearTimeout(late);
    if (end.type !== 'end' || !end.output) return null;
    const { verdict, choice } = end.output;
    if (verdict === 'keep') return { verdict, choice: -1 };
    const index = candidates.indexOf(choice);
    return ['apply', 'suggest'].includes(verdict) && index >= 0 ? { verdict, choice: index } : null;
  };
  const hook = () => { try { if (globalThis.GZ_WRITER_PROOF && GZ_WRITER_PROOF.decide !== decide) GZ_WRITER_PROOF.decide = decide; } catch { /* not settable */ } };

  // ---- for the other streams: requirements read from a prompt, a page's citation details ------------------------------
  // → the task's output, or null when AI may not or didn't answer.
  const ask1 = async (task, input) => { if (!ok('writing')) return null; const end = await run('writing', task, input); return end.type === 'end' ? end.output ?? null : null; };
  const requirements = (prompt) => ask1('writer.requirements', { prompt });
  const cite = ({ text, url } = {}) => ask1('writer.cite', { text, ...(url && { url }) });
  const outlineInfo = () => {
    const sel = said?.models?.writing?.use ? said.models.writing : said?.model;
    const configured = !!sel?.use && (!!sel.model || HERE.includes(sel.use)) || !!said?.use;
    const available = !quiet() && !checking && said?.on === true && configured;
    // The worker supplies only stable, safe model/config fields. Page generations still cancel current work, while
    // this identity lets saved section labels survive a reload and invalidates them when the connection changes.
    return { available, enabled: available && said?.outline !== false, generation, identity: outlineIdentity || status.writing?.identity || '' };
  };
  const outline = async (input, { signal, identity = outlineInfo().identity } = {}) => {
    if (!outlineInfo().enabled || F.mode() !== 'paper' || signal?.aborted) return null;
    const gen = generation;
    const query = ask({ op: 'status', feature: 'writing', task: 'writer.outline' }, ASK.status), stopQuery = () => cancel(query.id);
    signal?.addEventListener('abort', stopQuery, { once: true });
    const st = await query;
    signal?.removeEventListener('abort', stopQuery);
    if (gen !== generation || !outlineInfo().enabled || signal?.aborted) return null;
    if (typeof st?.identity === 'string' && st.identity !== outlineInfo().identity) {
      outlineIdentity = st.identity;
      outlineChanged();
    }
    // Availability can choose a different native model without a settings generation. Rebuild the controller's cache
    // namespace first; do not send old labels to the replacement or save its labels under the previous identity.
    if (identity !== outlineInfo().identity || signal?.aborted) return null;
    if (!st?.allowed || !st?.ready) throw Object.assign(new Error('outline unavailable'), { error: st?.why || st?.error, ...D?.diagnostic(st) });
    if (identity && st?.identity !== identity) throw Object.assign(new Error('outline identity unavailable'), { error: 'connection-lost' });
    const job = ask({ op: 'run', feature: 'writing', task: 'writer.outline', input: { ...input, kind: F.kind(), context: F.context() } }, 100000);
    const stop = () => cancel(job.id);
    signal?.addEventListener('abort', stop, { once: true });
    try { const end = await job; if (gen !== generation || identity !== outlineInfo().identity || !outlineInfo().enabled || signal?.aborted) return null; if (end.type !== 'end') throw Object.assign(new Error('outline failed'), { error: end.error, ...D?.diagnostic(end) }); return end.output ?? null; }
    finally { signal?.removeEventListener('abort', stop); }
  };
  const setOutline = async (enabled) => {
    const save = async () => { const raw = (await chrome.storage.local.get('ai'))?.ai || {}; await chrome.storage.local.set({ ai: { ...raw, outline: enabled === true } }); };
    try { if (navigator.locks?.request) await navigator.locks.request('glaze:ai-settings', save); else await save(); return true; } catch { return false; }
  };
  const followOutline = (fn) => { outlineListeners.add(fn); return () => outlineListeners.delete(fn); };
  const sourcesInfo = () => { const info = outlineInfo(); return { ...info, enabled: info.available && said?.sources !== false }; };
  const setSourcesAI = async (enabled) => {
    const save = async () => { const raw = (await chrome.storage.local.get('ai'))?.ai || {}; await chrome.storage.local.set({ ai: { ...raw, sources: enabled === true } }); };
    try { if (navigator.locks?.request) await navigator.locks.request('glaze:ai-settings', save); else await save(); return true; } catch { return false; }
  };
  const extractSource = async (text, { signal } = {}) => {
    if (!sourcesInfo().enabled || signal?.aborted) return null;
    const gen = generation, statusJob = ask({ op: 'status', feature: 'writing', task: 'writer.sources' }, ASK.status);
    const stop = () => cancel(statusJob.id); signal?.addEventListener('abort', stop, { once: true });
    const st = await statusJob; signal?.removeEventListener('abort', stop);
    if (gen !== generation || signal?.aborted || !sourcesInfo().enabled) return null;
    if (!st.allowed || !st.ready) throw Object.assign(new Error('sources unavailable'), { error: st.why || st.error, ...D?.diagnostic(st) });
    const url = globalThis.GZ_WRITER_BIBLIOGRAPHY?.address(text);
    const job = ask({ op: 'run', feature: 'writing', task: 'writer.sources', input: { text, ...(url && { url }) } }, 65000);
    const abort = () => cancel(job.id); signal?.addEventListener('abort', abort, { once: true });
    try { const end = await job; if (gen !== generation || signal?.aborted || !sourcesInfo().enabled) return null; if (end.type !== 'end') throw Object.assign(new Error('sources failed'), { error: end.error, ...D?.diagnostic(end) }); return end.output ?? null; }
    finally { signal?.removeEventListener('abort', abort); }
  };

  // Source identity can arrive after the box opens. Enriching it or re-sending the same context must not cancel a
  // ruling. Keep complete assignment material here too: unread attachment identities are absent from the AI cleaner.
  const contextState = () => {
    const c = F.context();
    return { data: JSON.stringify([GZ_AI_WRITER.clean(c), c?.assignment]), key: GZ_WRITER_SOURCES.keyOf(c) };
  };
  let lastContext = null;
  F.on('ready', () => {
    imagesDestroyed = false;
    if (F.kind() === 'test') return;
    document.body.append(menu, pop, live);
    F.plugin(plugin);
    moreItem = F.item(t('Check with AI'), review);
    moreItem.hidden = true;
    hook();
    lastContext = contextState();
    refresh();
  });
  F.on('context', () => {
    const next = contextState();
    const changed = !lastContext || lastContext.data !== next.data || lastContext.key && lastContext.key !== next.key;
    lastContext = next;
    if (changed) refresh();
  });
  // The page's word that the worker now knows this attempt's kind: a frame that asked before then asks again.
  F.handle?.('ai', refresh);
  // The model's download, as the worker tells Settings: its progress here too, and a new check once it's in.
  try {
    chrome.runtime.onMessage?.addListener((m) => {
      if (m?.type !== 'glaze:ai-config' || m.event !== 'progress' || typeof m.loaded !== 'number' || status.writing?.why !== 'downloading') return;
      loaded = Math.min(1, Math.max(0, m.loaded));
      if (loaded >= 1) refresh(); else paint();
    });
  } catch { /* no runtime */ }
  return Object.assign(api, { feedbackView, feedback, review, decide, requirements, cite, outline, outlineInfo, setOutline, followOutline, sourcesInfo, extractSource, setSourcesAI, allowed: ok, refresh, recover, layoutChanged, dismissCompletion, gate });
})();
if (typeof module !== 'undefined') module.exports = GZ_WRITER_AI;
