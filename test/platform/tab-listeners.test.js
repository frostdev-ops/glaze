// Safari wakes Glaze's background for every event of a type it has a listener for, from any tab on any site (WebKit keeps
// the types across unloads and forgets one when its last listener goes). The real background/background.js in a vm
// (test/helpers/worker-env.cjs): a cold start listens to no tabs.* or windows.* event, each listener lives only while its
// state does, and AI's attempt evidence is still refused after a URL change, a reload, a closed or replaced tab, or an
// unload in between.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const worker = require('../helpers/worker-env.cjs');
const { fakeIDB } = require('../helpers/fake-idb.cjs');

const EXT = 'chrome-extension://x';
const ULTRA = 'https://school.blackboard.com';
const COURSE = `${ULTRA}/ultra/courses/_101_1/outline`;
const ATTEMPT = `${ULTRA}/ultra/courses/_101_1/assessment/_7_1/attempt/create?courseId=_101_1`;
const OTHER = `${ULTRA}/ultra/courses/_101_1/assessment/_8_1/attempt/create?courseId=_101_1`;

// Every tabs.* and windows.* event the worker touches, counted: `live()` → { 'tabs.onRemoved': 1, ... } of listeners held now.
const recording = () => {
  const lists = {};
  const event = (name) => {
    const list = (lists[name] ||= []);
    return { addListener: (f) => list.push(f), removeListener: (f) => { const i = list.indexOf(f); if (i >= 0) list.splice(i, 1); }, hasListener: (f) => list.includes(f) };
  };
  const wrap = (api, base) => new Proxy(base, { get: (o, k) => (typeof k === 'string' && /^on[A-Z]/.test(k) ? (o[k] ||= event(`${api}.${k}`)) : o[k]) });
  const before = (context) => {
    context.chrome.tabs = wrap('tabs', context.chrome.tabs);
    context.chrome.windows = wrap('windows', {});
  };
  return { before, lists };
};
const listening = (w, lists = {}) => {
  const out = {};
  const add = (name, n) => { if (n) out[name] = (out[name] || 0) + n; };
  add('tabs.onRemoved', w.removed.length); add('tabs.onUpdated', w.updated.length); add('tabs.onReplaced', w.replaced.length);
  for (const [name, list] of Object.entries(lists)) if (list) add(name, list.length);
  return out;
};
// `windows`: a chrome.windows of recorded events only (the cold start); every other run has none, as before.
const env = ({ windows = false, ...more } = {}) => {
  const r = recording();
  const w = worker({ globals: fakeIDB(), ...more, before: (context) => { r.before(context); if (!windows) delete context.chrome.windows; } });
  w.lists = r.lists;
  return w;
};

test('a cold start listens to no tab or window event, in Chrome and in Safari, with or without state a previous worker left', async () => {
  const left = { aiAttempts: { [`5|top-doc`]: { page: `${ULTRA}/ultra/courses/_101_1/assessment/_7_1/attempt/create?courseId=_101_1`, kind: 'assignment', frameId: 0, documentId: 'top-doc' } },
    aiHosts: { '5|3': { frameId: 0, documentId: 'top-doc' } }, googlePick: { state: 's', tab: 41, sub: 'u', at: Date.now() },
    'landed:5': 1, 'settingsFrame:5': { frameId: 2 }, 'papersFrame:5': { frameId: 4 }, 'settingsAction:6': { action: { kind: 'code', code: 'x' }, until: Date.now() + 60000 } };
  for (const base of ['chrome-extension://x/', 'safari-web-extension://x/']) {
    for (const session of [{}, left]) {
      const why = `${base} ${Object.keys(session).length ? 'after a previous worker' : 'fresh'}`;
      const w = env({ windows: true, base, open: new Set([1]), store: { sync: { version: 2, enabled: true, enhance: {} }, local: { ultra: [] }, session: structuredClone(session) } });
      assert.deepEqual(listening(w, w.lists), {}, why);
      await w.settle();
      assert.deepEqual(listening(w, w.lists), {}, `${why}, its tabs closed`);
    }
    // A Settings or Documents frame still claimed in an open tab: its tab's closing is listened for once the session is read.
    const w = env({ windows: true, base, open: new Set([5]), store: { sync: { version: 2, enabled: true, enhance: {} }, local: { ultra: [] }, session: structuredClone(left) } });
    assert.deepEqual(listening(w, w.lists), {});
    await w.settle();
    assert.deepEqual(listening(w, w.lists), { 'tabs.onRemoved': 1 }, base);
  }
});

// ---- restore, Settings' actions, landing, frames, Notes share panels ---------------------------------------------------
const editor = { id: 'glaze', frameId: 0, url: `${EXT}/options.html`, origin: EXT, tab: { id: 2, url: `${EXT}/options.html` } };

test('a restore under way listens for its tab closing only until it ends', async () => {
  const w = env();
  await w.send({ type: 'glaze:backup', restore: {} }, editor); // loads the backup library
  let cleared = 0;
  w.context.GZ_BACKUP.scratch = async () => ({ get: async () => undefined, put: async () => {}, clear: async () => { cleared++; }, close: () => {} });
  const send = (r) => w.send({ type: 'glaze:backup', restore: r }, editor);
  assert.deepEqual(listening(w), {});
  const { token } = await send({ op: 'begin' });
  assert.deepEqual(listening(w), { 'tabs.onRemoved': 1 });
  assert.deepEqual(await send({ op: 'abort', token }), { ok: true });
  assert.deepEqual(listening(w), {});
  const again = await send({ op: 'begin' });
  assert.ok(again.token);
  for (const f of [...w.removed]) f(2);
  await w.settle();
  assert.deepEqual(listening(w), {}, 'its tab closed: the restore is dropped, and so is the listener');
  assert.equal((await send({ op: 'stage', token: again.token, action: 'own', value: {} })).error, 'bad');
  assert.ok(cleared >= 3);
});

test("Settings' one-time actions need no tab listener: an expired one goes when another is opened", async () => {
  const w = env();
  let next = 60;
  Object.assign(w.context.chrome.tabs, { create: async () => ({ id: next++ }), update: async () => {}, remove: async () => {} });
  w.store.session['settingsAction:7'] = { action: { kind: 'code', code: 'old' }, until: Date.now() - 1 };
  w.store.session['settingsAction:8'] = { action: { kind: 'code', code: 'live' }, until: Date.now() + 60000 };
  await vm.runInContext('openSettingsTab', w.context)({ id: 1, index: 0, windowId: 1 }, '#looks', { kind: 'code', code: 'new' });
  await w.settle();
  assert.deepEqual(listening(w, w.lists), {});
  assert.deepEqual(Object.keys(w.store.session).filter((k) => k.startsWith('settingsAction:')).sort(), ['settingsAction:60', 'settingsAction:8']);
});

test("a claimed frame listens for its tab closing only while one is held; one closed unheard goes at the next read of the tabs", async () => {
  const open = new Set([5, 9]);
  const w = env({ open, store: { sync: { version: 2, enabled: true, enhance: {} }, local: { ultra: [] },
    session: { 'settingsFrame:5': { frameId: 2 }, 'papersFrame:6': { frameId: 4 }, 'landed:6': 1, 'landed:9': 1, 'ultraMine:x': 1 } } });
  await w.settle();
  const FRAMED = vm.runInContext('FRAMED', w.context);
  assert.equal(FRAMED.settings.has(5), true, 'read back from the session');
  assert.equal(FRAMED.papers.has(6), false, 'tab 6 closed while no worker listened');
  assert.equal('papersFrame:6' in w.store.session, false);
  assert.deepEqual(listening(w, w.lists), { 'tabs.onRemoved': 1 }, 'a claim is held');
  await vm.runInContext('claimFrame', w.context)({ id: 'glaze', frameId: 3, documentId: 'd', url: `${EXT}/options.html`, tab: { id: 9 } });
  await w.settle();
  assert.deepEqual(Object.keys(w.store.session).sort(), ['landed:9', 'settingsFrame:5', 'settingsFrame:9', 'ultraMine:x'], "a landing's marker of a closed tab goes at the next claim");
  for (const id of [5, 9]) { open.delete(id); for (const f of [...w.removed]) f(id); }
  await w.settle();
  assert.equal(FRAMED.settings.size + FRAMED.papers.size, 0);
  assert.deepEqual(listening(w, w.lists), {}, 'no claim left');
  assert.deepEqual(Object.keys(w.store.session), ['ultraMine:x']);
  // A tab list without the claiming tab is not trusted to prune anything.
  w.store.session['landed:1'] = 1;
  await vm.runInContext('claimFrame', w.context)({ id: 'glaze', frameId: 3, documentId: 'e', url: `${EXT}/options.html`, tab: { id: 9 } });
  await w.settle();
  assert.equal(w.store.session['landed:1'], 1);
});

test("a Notes share panel's tickets and ports listen for their tab closing only while one is held", async () => {
  const KEY = 'notesIdx:https://school.instructure.com/5';
  const lms = { id: 'glaze', frameId: 0, url: 'https://school.instructure.com/courses/1', origin: 'https://school.instructure.com', tab: { id: 9, url: 'https://school.instructure.com/courses/1' } };
  const panel = { id: 'glaze', frameId: 4, url: `${EXT}/sharing/quick.html`, origin: EXT, tab: { id: 9 } };
  const w = env({ globals: { ...fakeIDB(), GZ_SESSIONS: { make: () => ({ handle: async () => ({ ok: true }), connect: () => () => {}, stop() {}, changed() {} }) } } });
  const { ticket } = await w.send({ type: 'glaze:quick-ticket', key: KEY, note: '' }, lms);
  assert.ok(ticket);
  assert.deepEqual(listening(w), { 'tabs.onRemoved': 1 });
  const { port, say, close } = w.connect('glaze:quick', panel);
  say({ ticket });
  await w.settle();
  assert.equal(port.posted[0]?.ok, true);
  assert.deepEqual(listening(w), { 'tabs.onRemoved': 1 }, 'the panel holds it now');
  close();
  assert.deepEqual(listening(w), {});
  // A ticket never claimed: its tab closing.
  await w.send({ type: 'glaze:quick-ticket', key: KEY, note: '' }, lms);
  assert.deepEqual(listening(w), { 'tabs.onRemoved': 1 });
  for (const f of [...w.removed]) f(9);
  assert.deepEqual(listening(w), {}, 'its tab closed');
});

// ---- Safari's Google Picker, Download all's Allow --------------------------------------------------------------------
test("Safari's pick under way listens for its tab closing only while it waits, and a worker woken later checks the tab itself", async () => {
  const base = 'safari-web-extension://x/', closed = [];
  let made;
  const globals = { GZ_GOOGLE_CONFIG: {}, GZ_GOOGLE: { ON: true, flowOf: () => 'native', create: (e) => { made = e; return { picked: async () => ({ ok: false, why: 'pending' }), closed: async (tab) => { closed.push(tab); } }; } } };
  const writer = { id: 'glaze', frameId: 0, url: `${base}writer.html`, tab: { id: 3 } };
  const w = env({ base, globals });
  await w.send({ type: 'glaze:google', op: 'picked', state: 's' }, writer);
  assert.deepEqual(listening(w), {});
  await made.hold.set({ state: 's', tab: 41, sub: 'u', at: Date.now() });
  assert.deepEqual(listening(w), { 'tabs.onRemoved': 1 });
  for (const f of [...w.removed]) f(40);
  for (const f of [...w.removed]) f(41);
  await w.settle();
  assert.deepEqual(closed, [41]);
  await made.hold.set({ state: 's', tab: 41, sub: 'u', at: Date.now(), done: true, files: [] });
  assert.deepEqual(listening(w), {});
  await made.hold.set(null);
  assert.deepEqual(listening(w), {});
  // Woken with a pick still under way: the first read listens again, and a tab that closed meanwhile is a cancel.
  const store = structuredClone(w.store);
  store.session.googlePick = { state: 's', tab: 42, sub: 'u', at: Date.now() };
  const again = env({ base, globals, store });
  again.context.chrome.tabs.get = async (id) => { throw new Error(`No tab with id: ${id}`); };
  await again.send({ type: 'glaze:google', op: 'picked', state: 's' }, writer);
  assert.deepEqual(listening(again), {});
  await made.hold.get();
  await again.settle();
  assert.deepEqual(listening(again), { 'tabs.onRemoved': 1 });
  assert.deepEqual(closed, [41, 42]);
});

test("Download all's Allow listens to its tabs only while an ask waits", async () => {
  const CDN = 'files.cdn.example.net';
  const w = env({ store: { sync: { version: 2, enabled: true, enhance: {} }, local: { ultra: [] }, session: { [`allow https://${CDN}/*`]: { until: Date.now() + 60000 } } } });
  const sender = { id: 'glaze', url: 'https://school.instructure.com/courses/1/modules', origin: 'https://school.instructure.com', frameId: 0, tab: { id: 7 } };
  const { port, say, close } = w.connect('canvas-zip', sender);
  say({ type: 'file', url: `https://${CDN}/file.pdf` });
  await w.settle();
  assert.equal(port.posted.find((m) => m.type === 'ask')?.host, CDN);
  assert.deepEqual(listening(w), { 'tabs.onRemoved': 1, 'tabs.onUpdated': 1, 'tabs.onReplaced': 1 });
  close();
  assert.deepEqual(listening(w), {});
});

// ---- AI's attempt evidence -------------------------------------------------------------------------------------------
// The tab's page is w.page and its top document w.topDocument, read live (as test/ai/ai-worker.test.js does); a tab in
// w.closed is gone.
const live = (w) => {
  w.closed = new Set();
  w.context.chrome.tabs.get = async (id) => { if (w.closed.has(id)) throw new Error(`No tab with id: ${id}`); return { id, url: w.page }; };
  w.context.chrome.scripting.executeScript = async ({ target }) => {
    if (w.closed.has(target.tabId)) throw new Error('No tab');
    const doc = w.topDocument || 'top-doc';
    if (target.documentIds && target.documentIds[0] !== doc) throw new Error('No document');
    if (target.frameIds && target.frameIds[0] !== 0) throw new Error('an extension frame is never scripted');
    return [{ frameId: 0, documentId: doc, result: { href: w.page, origin: new URL(w.page).origin, ancestors: [], attemptKind: 'assignment' } }];
  };
  return w;
};
const store = () => ({ sync: { version: 2, enabled: true, enhance: {} }, local: { ultra: [], ai: { on: true, model: { use: 'main', model: 'gpt-x' }, features: { completion: true, writing: true } } }, session: {} });
const ai = (s = store()) => { const w = live(env({ store: s })); w.page = ATTEMPT; return w; };
const restart = (w) => { const again = live(env({ store: structuredClone(w.store) })); again.page = w.page; again.topDocument = w.topDocument; again.closed = new Set(w.closed); return again; };
const frame = (extra = {}) => ({ id: 'glaze', frameId: 3, documentId: 'writer-doc', url: `${EXT}/writer.html`, origin: EXT, tab: { id: 5, url: ATTEMPT }, ...extra });
const top = (url = ATTEMPT, extra = {}) => ({ id: 'glaze', frameId: 0, documentId: 'top-doc', url, origin: new URL(url).origin, tab: { id: 5, url }, ...extra });
const seat = (w) => vm.runInContext('aiFrameHost', w.context)(frame(), top(w.page));
const ask = async (w, sender = frame()) => {
  const { port, say } = w.connect('glaze:ai', sender);
  say({ id: 1, op: 'status', feature: 'completion' });
  await w.settle();
  return port.hungUp ? 'hung up' : port.posted[0]?.allowed === true ? 'allowed' : port.posted[0]?.why;
};
const report = (w, kind = 'assignment', sender = top(w.page)) => w.send({ type: 'glaze:attempt-kind', kind }, sender);
const allowedOn = async (w) => { await seat(w); assert.deepEqual(await report(w), { ok: true }); assert.equal(await ask(w), 'allowed'); };
const AI_EVENTS = { 'tabs.onRemoved': 1, 'tabs.onUpdated': 1, 'tabs.onReplaced': 1 };
const revisions = (w) => vm.runInContext('aiRevisions.size', w.context);

test("AI's tab listeners come with the first evidence and go with the last; revisions go with it", async () => {
  const w = ai();
  assert.deepEqual(listening(w), {});
  await allowedOn(w);
  assert.deepEqual(listening(w), AI_EVENTS);
  for (const f of [...w.updated]) f(8, { url: 'https://example.com/' }); // another tab's navigation
  for (const f of [...w.updated]) f(9, { url: 'https://example.org/' });
  assert.equal(revisions(w), 0, 'a tab without evidence keeps no revision');
  for (const f of [...w.removed]) f(5);
  assert.deepEqual(listening(w), {});
  assert.equal(revisions(w), 0);
  assert.deepEqual([w.store.session.aiAttempts, w.store.session.aiHosts], [{}, {}]);
});

test('evidence is refused after a URL change, also when the tab comes back to the attempt', async () => {
  const w = ai();
  await allowedOn(w);
  w.page = COURSE;
  for (const f of [...w.updated]) f(5, { url: COURSE });
  w.page = ATTEMPT;
  assert.equal(await ask(w), 'attempt', 'it must be said again');
  // Without the event (any browser that is late with it): the live page is not the attempt the evidence names.
  await report(w);
  w.page = OTHER;
  assert.equal(await ask(w), 'attempt');
});

test('evidence is refused after a pushState URL change, and kept through a fragment change', async () => {
  const w = ai();
  await allowedOn(w);
  for (const f of [...w.updated]) f(5, { url: `${ATTEMPT}#top`, status: 'loading' });
  assert.equal(await ask(w), 'allowed', 'the same page');
  const pushed = `${ULTRA}/ultra/courses/_101_1/assessment/_7_1/overview`;
  w.page = pushed;
  for (const f of [...w.updated]) f(5, { url: pushed, status: 'loading' });
  assert.notEqual(await ask(w), 'allowed');
  w.page = ATTEMPT;
  for (const f of [...w.updated]) f(5, { url: ATTEMPT, status: 'loading' });
  assert.equal(await ask(w), 'attempt');
});

test('evidence is refused after a reload at the same URL', async () => {
  const w = ai();
  await allowedOn(w);
  w.topDocument = 'reloaded';
  for (const f of [...w.updated]) f(5, { status: 'loading' });
  assert.notEqual(await ask(w), 'allowed');
  assert.deepEqual(await report(w, 'assignment', top(ATTEMPT, { documentId: 'reloaded' })), { ok: true });
  assert.equal(await ask(w), 'hung up', "the writer's seat was the replaced document's");
});

test('evidence is refused after its tab closes or is replaced, and the listeners go', async () => {
  for (const end of ['close', 'replace']) {
    const w = ai();
    await allowedOn(w);
    w.closed.add(5);
    if (end === 'close') for (const f of [...w.removed]) f(5);
    else for (const f of [...w.replaced]) f(6, 5);
    assert.deepEqual(listening(w), {}, end);
    w.closed.delete(5); // even a tab that answers under that id again gets nothing
    assert.equal(await ask(w), 'hung up', end);
    assert.equal(await report(w).then(() => ask(w)), 'hung up', `${end}: no seat either`);
  }
});

test('a worker that unloads and wakes refuses evidence the tab moved past meanwhile, and listens again for what is left', async () => {
  // Unchanged: read back, allowed, listening again.
  const w = ai();
  await allowedOn(w);
  const same = restart(w);
  assert.deepEqual(listening(same), {}, 'cold start');
  assert.equal(await ask(same), 'allowed');
  assert.deepEqual(listening(same), AI_EVENTS);
  // A URL change while unloaded: no event reached any worker.
  const moved = restart(w);
  moved.page = OTHER;
  assert.equal(await ask(moved), 'attempt');
  moved.page = ATTEMPT;
  assert.equal(await ask(moved), 'attempt', "back on the attempt, the top page's evidence went with the URL it no longer had");
  // A reload while unloaded.
  const reloaded = restart(w);
  reloaded.topDocument = 'reloaded';
  assert.notEqual(await ask(reloaded), 'allowed');
  // A tab closed (or replaced) while unloaded: nothing of it is read back, and nothing listens for it.
  const gone = restart(w);
  gone.closed.add(5);
  assert.equal(await ask(gone), 'hung up');
  await gone.settle();
  assert.deepEqual(listening(gone), {});
  assert.deepEqual([gone.store.session.aiAttempts, gone.store.session.aiHosts], [{}, {}]);
});

test('a report under way is fenced by a navigation, with listeners from its start', async () => {
  const w = ai();
  const get = w.context.chrome.storage.sync.get;
  let release;
  w.context.chrome.storage.sync.get = (key) => (key === 'enabled' ? new Promise((r) => { release = () => r({ enabled: true }); }) : get(key));
  const pending = report(w);
  await w.settle();
  assert.deepEqual(listening(w), AI_EVENTS);
  for (const f of [...w.updated]) f(5, { url: `${ULTRA}/ultra/courses/_101_1/assessment/_7_1/attempt/_9_1` });
  release();
  w.context.chrome.storage.sync.get = get;
  assert.deepEqual(await pending, { ok: false });
  await seat(w);
  assert.equal(await ask(w), 'attempt');
});

test('a restored assignment report needs the pinned page to still show an assignment', async () => {
  const first = ai();
  await allowedOn(first);
  const submit = { type: 'glaze:writerSubmit', op: 'claim', user: '_900_1', token: crypto.randomUUID() };
  for (const kind of ['', 'test', 'assignment']) {
    const w = restart(first);
    // A history round trip while asleep can leave the same document and URL showing different content.
    const script = w.context.chrome.scripting.executeScript;
    w.context.chrome.scripting.executeScript = async (args) => {
      const frames = await script(args);
      frames[0].result.attemptKind = kind;
      return frames;
    };
    const permitted = kind === 'assignment';
    assert.equal(await ask(w), permitted ? 'allowed' : 'attempt', kind || 'unclassified');
    assert.equal(await vm.runInContext('aiSender', w.context)(top(), { op: 'status', feature: 'ask' }), permitted);
    assert.deepEqual(await w.send(submit, top()), { ok: permitted });
  }
});

test('a submit claim verifies the reported document is still at the requested page', async () => {
  const w = ai();
  await allowedOn(w);
  const submit = { type: 'glaze:writerSubmit', op: 'claim', user: '_900_1', token: crypto.randomUUID(), page: ATTEMPT };
  w.page = OTHER;
  assert.deepEqual(await w.send(submit, top()), { ok: false });
  w.page = ATTEMPT;
  w.topDocument = 'new-document';
  assert.deepEqual(await w.send(submit, top()), { ok: false });
});

test('a tab event during a live AI read invalidates the sampled page for this request', async () => {
  for (const client of ['writer', 'ask', 'report', 'submit']) {
    const w = ai();
    if (client === 'writer' || client === 'ask') w.page = COURSE;
    if (client === 'writer') await seat(w);
    if (client === 'submit') await allowedOn(w);
    const script = w.context.chrome.scripting.executeScript;
    let resume;
    w.context.chrome.scripting.executeScript = async (args) => {
      const sample = await script(args);
      if (args.func) await new Promise((r) => { resume = r; });
      return sample;
    };
    const sender = top(w.page);
    const run = client === 'report' ? report(w) : client === 'submit'
      ? w.send({ type: 'glaze:writerSubmit', op: 'claim', user: '_900_1', token: crypto.randomUUID() }, sender)
      : vm.runInContext('aiSender', w.context)(client === 'writer' ? frame() : sender, { op: 'status', feature: client === 'writer' ? 'writing' : 'ask' });
    await w.settle();
    assert.equal(typeof resume, 'function');
    w.page = OTHER;
    const change = client === 'report' || client === 'submit' ? { status: 'loading' } : { url: OTHER };
    for (const f of [...w.updated]) f(5, change);
    resume();
    const result = await run;
    assert.equal(result?.ok ?? result, false, client);
    assert.equal(revisions(w), 0, 'the completed read releases its navigation revision');
  }
});

test('a tab closed while AI restores its session cannot recover its seat from a delayed read or claim', async () => {
  const first = ai();
  await allowedOn(first);
  for (const claim of [false, true]) {
    const w = restart(first);
    const get = w.context.chrome.tabs.get;
    let resume;
    w.context.chrome.tabs.get = async (id) => {
      const tab = await get(id);
      await new Promise((r) => { resume = r; });
      return tab;
    };
    const pending = claim ? seat(w) : vm.runInContext('aiKept', w.context)();
    await w.settle();
    for (const f of [...w.removed]) f(5);
    resume();
    await pending;
    assert.equal(vm.runInContext('aiHosts.size + aiAttempts.size', w.context), 0);
    assert.deepEqual(listening(w), {});
    assert.deepEqual([w.store.session.aiAttempts, w.store.session.aiHosts], [{}, {}]);
  }
});

test('a rejected first report releases the last AI listener and revision', async () => {
  const w = ai();
  w.topDocument = 'replacement';
  assert.deepEqual(await report(w), { ok: false });
  assert.deepEqual(listening(w), {});
  assert.equal(revisions(w), 0);
});

test('a commit arriving during hydration fences the other attempt pages already open at dispatch', async () => {
  const first = ai(), msg = { type: 'glaze:writerSubmit', token: crypto.randomUUID(), user: '_900_1' };
  const sibling = top(ATTEMPT, { tab: { id: 6, url: ATTEMPT } });
  await allowedOn(first);
  assert.deepEqual(await report(first, 'assignment', sibling), { ok: true });
  assert.deepEqual(await first.send({ ...msg, op: 'claim' }, top()), { ok: true });

  const w = restart(first), get = w.context.chrome.tabs.get;
  let resume;
  w.context.chrome.tabs.get = async (id) => {
    if (id === 6) await new Promise((r) => { resume = r; });
    return get(id);
  };
  const loading = vm.runInContext('aiKept', w.context)();
  await w.settle();
  const commit = w.send({ ...msg, op: 'commit' }, top());
  const later = top(ATTEMPT, { tab: { id: 7, url: ATTEMPT } });
  const fresh = report(w, 'assignment', later);
  resume();
  await loading;
  assert.deepEqual(await commit, { ok: true });
  assert.deepEqual(await fresh, { ok: true });
  const claim = { ...msg, token: crypto.randomUUID(), op: 'claim' };
  assert.deepEqual(await w.send(claim, sibling), { ok: false });
  assert.deepEqual(await w.send(claim, later), { ok: true });
});

test('closing the restore tab during scratch setup releases the disk and admits the next restore', async () => {
  const w = env(), send = () => w.send({ type: 'glaze:backup', restore: { op: 'begin' } }, editor);
  await w.send({ type: 'glaze:backup', restore: {} }, editor);
  let open, closed = 0;
  const disk = { clear: async () => {}, close: () => { closed++; } };
  w.context.GZ_BACKUP.scratch = () => new Promise((r) => { open = () => r(disk); });
  const pending = send();
  await w.settle();
  for (const f of [...w.removed]) f(editor.tab.id);
  open();
  await pending;
  await w.settle();
  assert.equal(closed, 1);
  assert.deepEqual(listening(w), {});
  w.context.GZ_BACKUP.scratch = async () => disk;
  assert.ok((await send()).token);
});

test('a Notes ticket being authorized when its tab closes leaves nothing to claim or watch', async () => {
  const w = env(), origin = 'https://campus.example.edu', url = origin + '/ultra/courses/_1_1/outline';
  const sender = { id: 'glaze', frameId: 0, origin, url, tab: { id: 9, url } };
  const get = w.context.chrome.storage.local.get;
  let resume, open = true;
  w.context.chrome.tabs.get = async (id) => { if (!open) throw Error('tab closed'); return { id, url }; };
  w.context.chrome.storage.local.get = (k) => k === 'ultra' ? new Promise((r) => { resume = () => r({ ultra: [origin] }); }) : get(k);
  const request = w.send({ type: 'glaze:quick-ticket', key: 'notesIdx:' + origin + '/5', note: '' }, sender);
  await w.settle();
  open = false;
  for (const f of [...w.removed]) f(9);
  resume();
  assert.deepEqual(await request, { ok: false });
  assert.equal(vm.runInContext('quickTickets.size', w.context), 0);
  assert.deepEqual(listening(w), {});
});

test('a canceled Download All cannot publish an Allow wait after asynchronous setup', async () => {
  const origin = 'https://school.instructure.com', host = 'files.cdn.example.net';
  for (const end of ['disconnect', 'navigate', 'replace']) {
    const w = env();
    const sender = { id: 'glaze', url: origin + '/courses/1/modules', origin, frameId: 0, tab: { id: 7 } };
    const { port, say, close } = w.connect('canvas-zip', sender);
    let resume;
    w.context.chrome.storage.session.set = () => new Promise((r) => { resume = r; });
    say({ type: 'file', url: 'https://' + host + '/file.pdf' });
    await w.settle();
    assert.equal(typeof resume, 'function');
    if (end === 'disconnect') close();
    if (end === 'navigate') for (const f of [...w.updated]) f(7, { status: 'loading' });
    if (end === 'replace') for (const f of [...w.replaced]) f(8, 7);
    resume();
    await w.settle();
    assert.deepEqual(port.posted.map((m) => m.type), end === 'disconnect' ? [] : ['error'], end);
    assert.equal(vm.runInContext('allowWaits.size', w.context), 0, end);
    assert.deepEqual(listening(w), {}, end);
  }
});

test('a Picker close during the first hold write is delivered for the active picker only', async () => {
  let hold, finish;
  const closed = [], base = 'safari-web-extension://x/';
  const w = env({ base, globals: { GZ_GOOGLE_CONFIG: {}, GZ_GOOGLE: { ON: true, flowOf: () => 'native',
    create: (e) => { hold = e.hold; return { picked: async () => ({}), closed: async (tab) => { closed.push(tab); } }; } } } });
  await w.send({ type: 'glaze:google', op: 'picked', state: 's' }, { id: 'glaze', url: base + 'writer.html' });
  const set = w.context.chrome.storage.session.set;
  w.context.chrome.storage.session.set = (v) => new Promise((r) => { finish = () => r(set(v)); });
  const saving = hold.set({ state: 's', tab: 41, sub: 'u', at: Date.now() });
  for (const id of [40, 41]) for (const f of [...w.removed]) f(id);
  await w.settle();
  finish();
  await saving;
  assert.deepEqual(closed, [41]);
});

test('a failed Picker hold write releases a new listener and preserves a previously saved hold', async () => {
  const base = 'safari-web-extension://x/';
  let hold;
  const w = env({ base, globals: { GZ_GOOGLE_CONFIG: {}, GZ_GOOGLE: { ON: true, flowOf: () => 'native',
    create: (e) => { hold = e.hold; return { picked: async () => ({}) }; } } } });
  await w.send({ type: 'glaze:google', op: 'picked' }, { id: 'glaze', url: base + 'writer.html' });
  const area = w.context.chrome.storage.session, set = area.set;
  area.set = async () => { throw Error('unavailable'); };
  const pick = { state: 's', tab: 41, sub: 'u', at: Date.now() };
  await assert.rejects(hold.set(pick));
  assert.deepEqual(listening(w), {});
  area.set = set;
  await hold.set(pick);
  area.remove = async () => { throw Error('unavailable'); };
  await assert.rejects(hold.set(null));
  assert.deepEqual(listening(w), { 'tabs.onRemoved': 1 });
});

test('a stale Ask sender snapshot cannot erase evidence for the pinned live assignment', async () => {
  const w = ai();
  await allowedOn(w);
  const gate = vm.runInContext('aiSender', w.context);
  await gate(top(OTHER), { op: 'status', feature: 'ask' });
  assert.equal(await ask(w), 'allowed');
  assert.equal(await gate(top(), { op: 'status', feature: 'ask' }), true);
});

test('Ask rechecks the report after the live site approval read', async () => {
  const w = ai(), origin = 'https://campus.example.edu';
  w.page = ATTEMPT.replace(ULTRA, origin);
  w.store.local.ultra = [origin];
  assert.deepEqual(await report(w), { ok: true });

  const get = w.context.chrome.storage.local.get, script = w.context.chrome.scripting.executeScript;
  let liveRead = false, resume;
  w.context.chrome.scripting.executeScript = async (args) => {
    const result = await script(args);
    liveRead ||= !!args.func;
    return result;
  };
  w.context.chrome.storage.local.get = (k) => {
    if (k !== 'ultra' || !liveRead) return get(k);
    w.context.chrome.storage.local.get = get;
    return new Promise((r) => { resume = () => r({ ultra: [origin] }); });
  };
  const request = vm.runInContext('aiSender', w.context)(top(w.page), { op: 'status', feature: 'ask' });
  await w.settle();
  assert.equal(typeof resume, 'function');
  assert.deepEqual(await report(w, 'unknown'), { ok: true });
  resume();
  assert.equal(await request, false);
});

test('the Safari worker bundled by Xcode also starts without tab listeners', async () => {
  const fs = require('node:fs');
  const background = fs.readFileSync(require.resolve('../../safari/Glaze/Glaze Extension/Resources/background/background.js'), 'utf8');
  const w = env({ base: 'safari-web-extension://x/', windows: true, background });
  await w.settle();
  assert.deepEqual(listening(w, w.lists), {});
});

test('an acknowledged downgrade survives an older session write and a worker restart', async () => {
  const w = ai();
  await seat(w);
  const area = w.context.chrome.storage.session, set = area.set;
  let resume;
  area.set = (snapshot) => {
    if (snapshot.aiAttempts?.['5|top-doc']?.kind !== 'assignment') return set(snapshot);
    return new Promise((r) => { resume = () => r(set(snapshot)); });
  };
  const assignment = report(w);
  await w.settle();
  assert.equal(typeof resume, 'function');
  const downgrade = report(w, 'unknown');
  await w.settle();
  assert.equal(await ask(w), 'attempt');
  resume();
  await assignment;
  assert.deepEqual(await downgrade, { ok: true });
  assert.equal(await ask(restart(w)), 'attempt');
});

test('a completed reload retires dead document pins and the listeners they were keeping awake', async () => {
  const w = ai();
  await allowedOn(w);
  const reads = [], script = w.context.chrome.scripting.executeScript;
  w.context.chrome.scripting.executeScript = (args) => { reads.push(args.target.tabId); return script(args); };
  for (const f of [...w.updated]) f(9, { status: 'complete' });
  await w.settle();
  assert.deepEqual(reads, []);
  for (const f of [...w.updated]) f(5, { status: 'complete' });
  await w.settle();
  assert.deepEqual(listening(w), AI_EVENTS, 'a completion on the same document keeps its seat and report');
  w.topDocument = 'reloaded';
  for (const f of [...w.updated]) f(5, { status: 'complete' });
  await w.settle();
  assert.deepEqual(listening(w), {});
  assert.deepEqual(w.store.session.aiAttempts, {});
  assert.notEqual(await ask(w), 'allowed', "the seat stays, refused while its document isn't the tab's");
});

test("a Writer seat alone keeps no tab listener: Ultra's page outlives every route, and its seat is read live at use", async () => {
  const w = ai();
  w.page = COURSE;
  await vm.runInContext('aiFrameHost', w.context)(frame({ tab: { id: 5, url: COURSE } }), top(COURSE));
  await w.settle();
  assert.deepEqual(listening(w), {}, 'a seat on a course page');
  assert.equal(await ask(w, frame({ tab: { id: 5, url: COURSE } })), 'allowed');
  w.page = ATTEMPT;
  assert.deepEqual(await report(w), { ok: true });
  assert.deepEqual(listening(w), AI_EVENTS, 'attempt evidence');
  w.page = COURSE;
  for (const f of [...w.updated]) f(5, { url: COURSE });
  await w.settle();
  assert.deepEqual(listening(w), {}, 'the attempt left, the seat stays');
  assert.equal(await ask(w, frame({ tab: { id: 5, url: COURSE } })), 'allowed');
});

test("a load completing elsewhere doesn't retire a seat whose document may come back from the back-forward cache", async () => {
  const w = ai();
  await allowedOn(w);
  w.page = COURSE;
  for (const f of [...w.updated]) f(5, { url: COURSE });
  w.topDocument = 'course-doc'; // the attempt's document waits in the cache, where no script reaches it
  for (const f of [...w.updated]) f(5, { status: 'complete' });
  await w.settle();
  w.page = ATTEMPT;
  w.topDocument = 'top-doc'; // Back
  for (const f of [...w.updated]) f(5, { url: ATTEMPT });
  assert.equal(await ask(w), 'attempt', 'the attempt must be said again');
  assert.deepEqual(await report(w), { ok: true });
  assert.equal(await ask(w), 'allowed', "Writer's frame came back with its page");
});

// ---- the event page (Safari, Firefox) --------------------------------------------------------------------------------
// WebKit keeps every listener type the page held when it unloaded, for good (a torn-down page never removes one), so an
// event page adds no tabs.* or windows.* listener at any moment: what those listeners cleaned is checked at use instead.
// `adds`: every tabs.* listener the page ever added, including one removed since.
const eventPage = (more = {}) => {
  const w = env({ ...more, globals: { ...fakeIDB(), document: {}, ...more.globals } });
  w.adds = [];
  for (const name of ['onRemoved', 'onUpdated', 'onReplaced']) {
    const e = w.context.chrome.tabs[name], add = e.addListener;
    e.addListener = (f) => { w.adds.push(name); add(f); };
  }
  return w;
};
const pageAi = (s = store()) => { const w = live(eventPage({ store: s })); w.page = ATTEMPT; return w; };
const pageRestart = (w) => { const again = live(eventPage({ store: structuredClone(w.store) })); again.page = w.page; again.topDocument = w.topDocument; again.closed = new Set(w.closed); return again; };
const until = async (fn, what, ms = 4000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('an event page never adds a tab or window listener: AI evidence, a Writer seat, a claimed frame, a restore, a Notes ticket, a pick, an Allow wait', async () => {
  const KEY = 'notesIdx:https://school.instructure.com/5';
  const canvas = 'https://school.instructure.com';
  const lms = { id: 'glaze', frameId: 0, url: `${canvas}/courses/1`, origin: canvas, tab: { id: 9, url: `${canvas}/courses/1` } };
  let made;
  const globals = { GZ_SESSIONS: { make: () => ({ handle: async () => ({ ok: true }), connect: () => () => {}, stop() {}, changed() {} }) },
    GZ_GOOGLE_CONFIG: {}, GZ_GOOGLE: { ON: true, flowOf: () => 'native', create: (e) => { made = e; return { picked: async () => ({ ok: false, why: 'pending' }), closed: async () => {} }; } } };
  for (const base of ['chrome-extension://x/', 'safari-web-extension://x/']) {
    const w = live(eventPage({ base, open: new Set([2, 5, 7, 9]), globals, store: { ...store(), session: { [`allow https://files.cdn.example.net/*`]: { until: Date.now() + 60000 } } } }));
    w.page = ATTEMPT;
    const none = (why) => { assert.deepEqual(listening(w, w.lists), {}, `${base} ${why}`); assert.deepEqual(w.adds, [], `${base} ${why}: never added`); };
    await allowedOn(w); none('assignment evidence and a seat');
    assert.deepEqual(await report(w, 'test'), { ok: true }); none('test evidence');
    await vm.runInContext('claimFrame', w.context)({ id: 'glaze', frameId: 3, documentId: 'd', url: `${EXT}/options.html`, tab: { id: 9 } });
    await w.settle(); none('a claimed frame');
    await w.send({ type: 'glaze:backup', restore: {} }, editor);
    w.context.GZ_BACKUP.scratch = async () => ({ get: async () => undefined, put: async () => {}, clear: async () => {}, close: () => {} });
    assert.ok((await w.send({ type: 'glaze:backup', restore: { op: 'begin' } }, editor)).token); none('a restore');
    const { ticket } = await w.send({ type: 'glaze:quick-ticket', key: KEY, note: '' }, lms);
    assert.ok(ticket); none('a Notes ticket');
    const { say } = w.connect('glaze:quick', { id: 'glaze', frameId: 4, url: `${EXT}/sharing/quick.html`, origin: EXT, tab: { id: 9 } });
    say({ ticket }); await w.settle(); none('a Notes panel');
    if (base.startsWith('safari')) {
      await w.send({ type: 'glaze:google', op: 'picked', state: 's' }, { id: 'glaze', frameId: 0, url: `${base}writer.html`, tab: { id: 3 } });
      await made.hold.set({ state: 's', tab: 41, sub: 'u', at: Date.now() }); none('a pick');
    }
    const zip = w.connect('canvas-zip', { id: 'glaze', url: `${canvas}/courses/1/modules`, origin: canvas, frameId: 0, tab: { id: 7 } });
    zip.say({ type: 'file', url: 'https://files.cdn.example.net/file.pdf' });
    await w.settle();
    assert.equal(zip.port.posted.find((m) => m.type === 'ask')?.host, 'files.cdn.example.net');
    none('an Allow wait');
    zip.close();
  }
});

test('on an event page, AI evidence is still refused after a URL change, a reload, a closed tab and an unload, with no tab event heard', async () => {
  const w = pageAi();
  await allowedOn(w);
  w.page = OTHER;
  assert.equal(await ask(w), 'attempt', 'another attempt in the same document');
  w.page = ATTEMPT;
  assert.equal(await ask(w), 'attempt', 'back on the attempt: it must be said again');
  assert.deepEqual(await report(w), { ok: true });
  w.page = ATTEMPT;
  w.topDocument = 'reloaded';
  assert.notEqual(await ask(w), 'allowed', 'a reload');
  assert.deepEqual(await report(w, 'assignment', top(ATTEMPT, { documentId: 'reloaded' })), { ok: true });
  assert.equal(await ask(w), 'hung up', "the writer's seat was the replaced document's");
  const v = pageAi();
  await allowedOn(v);
  v.closed.add(5);
  assert.equal(await ask(v), 'hung up', 'a closed or replaced tab');
  const woken = pageRestart(v);
  assert.equal(await ask(woken), 'hung up', 'woken after its tab closed');
  assert.deepEqual([woken.store.session.aiAttempts, woken.store.session.aiHosts], [{}, {}]);
  assert.deepEqual([...w.adds, ...v.adds, ...woken.adds], []);
});

test('on an event page, a restore whose tab closed unheard is ended by the next one that begins', async () => {
  const w = eventPage();
  w.context.chrome.tabs.get = async (id) => { if (id === 2) throw new Error(`No tab with id: ${id}`); return { id }; };
  await w.send({ type: 'glaze:backup', restore: {} }, editor);
  let cleared = 0, closed = 0;
  w.context.GZ_BACKUP.scratch = async () => ({ get: async () => undefined, put: async () => {}, clear: async () => { cleared++; }, close: () => { closed++; } });
  w.context.chrome.tabs.get = async (id) => ({ id });
  const first = await w.send({ type: 'glaze:backup', restore: { op: 'begin' } }, editor);
  assert.ok(first.token);
  w.context.chrome.tabs.get = async (id) => { if (id === 2) throw new Error(`No tab with id: ${id}`); return { id }; };
  const other = { ...editor, tab: { id: 12, url: `${EXT}/options.html` } };
  const next = await w.send({ type: 'glaze:backup', restore: { op: 'begin' } }, other);
  assert.ok(next.token, 'not busy: the closed tab\'s restore ended');
  assert.ok(closed >= 1 && cleared >= 3);
  assert.deepEqual(w.adds, []);
});

test("on an event page, Safari's pick whose tab closed is a cancel at the page's next read", async () => {
  const base = 'safari-web-extension://x/', closed = [];
  let made;
  const globals = { GZ_GOOGLE_CONFIG: {}, GZ_GOOGLE: { ON: true, flowOf: () => 'native', create: (e) => { made = e; return { picked: async () => ({ ok: false, why: 'pending' }), closed: async (tab) => { closed.push(tab); } }; } } };
  const w = eventPage({ base, globals });
  w.context.chrome.tabs.get = async (id) => ({ id });
  await w.send({ type: 'glaze:google', op: 'picked', state: 's' }, { id: 'glaze', frameId: 0, url: `${base}writer.html`, tab: { id: 3 } });
  await made.hold.set({ state: 's', tab: 41, sub: 'u', at: Date.now() });
  await made.hold.get();
  await w.settle();
  assert.deepEqual(closed, [], 'its tab is open');
  w.context.chrome.tabs.get = async (id) => { throw new Error(`No tab with id: ${id}`); };
  await made.hold.get();
  await w.settle();
  assert.deepEqual(closed, [41]);
  assert.deepEqual(w.adds, []);
});
