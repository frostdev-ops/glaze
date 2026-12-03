// Safari's and Firefox's event page loads only what a wake needs (background/event-page.js, background/lazy-routes.js,
// tools/build/event-page.js). Each case runs the generated list in a vm page: the manifest's scripts in order, then whatever
// the shim appends as <script async=false>, one at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../tools/build/event-page.js');

const { eventPage, settle, read, source } = require('../fixtures/event-page.js');

// ---- stage 1: the catalogues ----------------------------------------------------------------------------------------

test('the event page lists no catalogue; Glaze\'s error log, core/i18n.js and the routes come before the shim', () => {
  const list = E.scripts(source);
  assert.deepEqual(list.filter((f) => f.startsWith('i18n/')), []);
  assert.deepEqual(list.slice(0, 4), ['diagnostics/capture.js', 'background/lazy-routes.js', 'core/i18n.js', 'background/event-page.js']);
  assert.equal(list.at(-1), 'background/background.js');
  assert.equal(new Set(list).size, list.length, 'each script once');
});

test('the shim loads only the UI language\'s catalogue, and none in English', async () => {
  for (const [lang, want] of [['en-US', []], ['de-DE', ['i18n/de.js']], ['pt-PT', ['i18n/pt-BR.js']], ['es-MX', ['i18n/es.js']], ['ja', []]]) {
    const p = eventPage({ lang });
    await settle();
    assert.deepEqual(p.appended, want, lang);
    assert.deepEqual(Object.keys(p.eval('globalThis.GZ_LANGS || {}')), want.map((f) => f.slice(5, -3)), lang);
    assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), [], lang);
  }
});

test('a German conflict copy is titled in German', async () => {
  const p = eventPage({ lang: 'de-DE' });
  await settle();
  assert.equal(p.eval("conflictTitle('Essay')"), 'Essay (Konfliktkopie)');
});

test('cold Notes and Drive copies use the UI language at the time of the conflict', async () => {
  const p = eventPage({ lang: 'de-DE', gated: false });
  p.eval('sessions(); GZ_DRIVE_SYNC.create = (env) => env;');
  const copy = () => p.eval("GZ_SHARING.ADAPTERS.collection.copyOf({ title: 'Essay' }, 'html', '<p>draft</p>')");
  const drive = p.eval('openDriveSync()');
  const german = await Promise.all([copy(), drive.copyName('Essay')]);
  assert.equal(german[0].title, 'Essay (Konfliktkopie)');
  assert.equal(german[0].html, '<p>draft</p>');
  assert.equal(german[1], 'Essay (Drive-Kopie)');
  p.ctx.chrome.i18n.getUILanguage = () => 'fr-CA';
  const french = await Promise.all([copy(), drive.copyName('Essay')]);
  assert.equal(french[0].title, 'Essay (copie en conflit)');
  assert.equal(french[1], 'Essay (copie Drive)');
  assert.deepEqual(p.appended, ['i18n/de.js', 'i18n/fr.js']);
});

test('a Rime wake in the page\'s language is worded in it, its catalogue loaded first', async () => {
  const p = eventPage({ lang: 'en-US', gated: false });
  await settle();
  const env = { on: async () => true, now: () => Date.UTC(2026, 10, 1), local: p.areas.local, alarms: { create() {}, clear() {} } };
  p.ctx.env = env;
  const said = await p.eval("GZ_AI_RIME_WAKES.tools(env).find((t) => t.name === 'wake_create')").summarize({ at: '2026-11-02 21:00', say: 'Lab' }, { locale: 'de', zone: 'UTC' });
  assert.ok(p.appended.includes('i18n/de.js'), 'the wake asked for German');
  assert.match(said, /^Zurückkommen am .*„Lab“$/);
});

test('creating, listing and cancelling a time reminder need no translated text', async () => {
  const p = eventPage({ lang: 'en-US', gated: false });
  p.ctx.env = { on: async () => true, now: () => Date.UTC(2026, 10, 1), local: p.areas.local, alarms: { create() {}, clear() {} } };
  const tools = p.eval('GZ_AI_RIME_WAKES.tools(env)');
  const ctx = { locale: 'de', zone: 'UTC' };
  const run = (name, args) => tools.find((t) => t.name === name).run(args, ctx);
  const wake = await run('wake_create', { at: '2026-11-02 21:00', say: 'Lab' });
  assert.equal((await run('wakes_list', {})).items[0].id, wake.id);
  assert.equal((await run('wake_cancel', { id: wake.id })).cancelled, wake.id);
  assert.deepEqual(p.appended, []);
});

test('a missing catalogue falls back to English for a wake and permits a later retry', async () => {
  const p = eventPage({ gated: false });
  const head = p.ctx.document.head, append = head.append;
  head.append = (el) => setImmediate(() => el.onerror());
  p.ctx.env = { on: async () => true, now: () => Date.UTC(2026, 10, 1) };
  const summarize = p.eval("GZ_AI_RIME_WAKES.tools(env).find((t) => t.name === 'wake_create').summarize");
  const args = { at: '2026-11-02 21:00', say: 'Lab' }, ctx = { locale: 'de', zone: 'UTC' };
  assert.match(await summarize(args, ctx), /^Come back /);
  head.append = append;
  assert.match(await summarize(args, ctx), /^Zurückkommen /);
});

test('Writer feedback attempts the draft catalogue and can proceed if it is unavailable', async () => {
  const p = eventPage({ gated: false });
  const requested = [];
  p.ctx.document.head.append = (el) => { requested.push(el.src); setImmediate(() => el.onerror()); };
  const task = p.eval('GZ_AI_TASK_WRITER_FEEDBACK.task');
  const input = task.input({ text: 'Der Text und die Frage sind in der deutschen Sprache.', context: { assignment: { instructions: 'Discuss the reading.' } } });
  assert.equal(input.lang, 'de');
  assert.equal(await task.orchestrate(input, { text: p.ctx.GZ_AI_TEXT, caps: {}, fits: () => true }), undefined);
  assert.deepEqual(requested, [p.ctx.chrome.runtime.getURL('i18n/de.js')]);
});

// The worker ran to its end: the browser holds its listeners, or with the gate on the page holds them for it.
const ranToEnd = (p) => (p.eval('GZ_LAZY.gated') ? p.events['runtime.onMessage'].length === 1 && p.ctx.chrome.runtime.onMessage.hasListeners()
  : p.events['runtime.onMessage'].length > 40);

test('the page holds its listed scripts however getManifest() names them', async () => {
  for (const gated of [true, false]) for (const listed of [(f) => `/${f}`, (f) => `safari-web-extension://glaze/${f}`]) {
    const p = eventPage({ listed, gated });
    await settle();
    assert.equal(p.eval('GZ_LAZY.gated'), gated);
    assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), [], listed('x'));
    assert.ok(ranToEnd(p), 'the worker ran to its end');
  }
});

test('a manifest URL with different extension host casing still identifies the same listed script', () => {
  for (const gated of [true, false]) {
    const p = eventPage({ listed: (f) => `safari-web-extension://GLAZE/${f}`, gated });
    assert.equal(p.eval('GZ_LAZY.gated'), gated);
    assert.ok(ranToEnd(p));
    assert.doesNotThrow(() => p.ctx.importScripts('safari-web-extension://GLAZE/core/site.js'));
    assert.throws(() => p.ctx.importScripts('safari-web-extension://other/core/site.js'), /not loaded/);
  }
});

// ---- stage 2: the docx and sheets builders --------------------------------------------------------------------------

const BUILDERS = ['vendor/pm.js', 'writer/writer-schema.js', 'writer/writer-color.js', 'writer/writer-docx.js', 'writer/writer-objects-docx.js', 'writer/writer-format.js',
  'writer/writer-submit.js', 'documents/sheets/sheet-model.js', 'documents/sheets/sheet-numfmt.js', 'documents/sheets/sheet-formula.js', 'documents/sheets/sheet-xlsx.js', 'documents/sheets/sheet-data.js'];

test('the event page lists none of the docx and sheets builders', () => {
  const list = E.scripts(source), ungated = E.scripts(source, { gated: false });
  assert.deepEqual(BUILDERS.filter((f) => list.includes(f) || ungated.includes(f)), []);
  for (const f of ['writer/writer-styles.js', 'writer/writer-papers.js', 'core/zip.js', 'core/doctext.js']) {
    assert.ok(ungated.includes(f), `${f} is still used without a stage 1–2 hook`);
    assert.ok(list.includes(f) || Object.values(R.groups).some((g) => g.stage > 2 && g.files.includes(f)), `${f} is listed or loads with a routed group`);
  }
});

// Drive's push of a paper and a spreadsheet from a page that holds neither builder: each loads its own, then builds.
test('Drive builds a paper\'s .docx and a sheet\'s .xlsx in a page that loaded neither builder', async () => {
  const p = eventPage({ gated: false });
  await settle();
  p.eval('GZ_DRIVE_SYNC.create = (e) => { globalThis.driveEnv = e; return {}; }; openDriveSync();');
  const env = p.ctx.driveEnv;
  assert.deepEqual(BUILDERS.filter((f) => p.ran.includes(f)), [], 'nothing built yet');
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] };
  const paper = await env.exportOf('k', { kind: 'paper', doc, title: 'Essay', format: 'mla9' }, {});
  assert.match(paper.name, /\.docx$/);
  assert.ok(paper.bytes.length > 1000);
  const M = require('../../extension/documents/sheets/sheet-model.js'), SD = require('../../extension/documents/sheets/sheet-data.js');
  const wb = M.workbook(); wb.sheets[0].rows.set(0, new Map([[0, { v: 1 }]]));
  const { book, parts } = JSON.parse(JSON.stringify((({ book, parts }) => ({ book, parts: Object.fromEntries([...parts].map(([n, rows]) => [n, { rows }])) }))(SD.split(wb))));
  const sheet = await env.exportOf('s', { kind: 'sheet', book, title: 'Grades' }, parts);
  assert.match(sheet.name, /^Grades\.xlsx$/);
  assert.ok(sheet.bytes.length > 1000);
  assert.ok(await env.pack({ book }, parts), 'a sheet packs for its sidecar');
  assert.deepEqual(BUILDERS.filter((f) => !p.ran.includes(f)), [], 'each builder loaded on its push');
  assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), []);
});

test('a builder retries from the first missing prerequisite without running dependent scripts early', async () => {
  const p = eventPage();
  const head = p.ctx.document.head, append = head.append;
  head.append = (el) => {
    if (el.src.endsWith('/vendor/pm.js')) setImmediate(() => el.onerror());
    else append(el);
  };
  const need = (...groups) => p.ctx.GZ_LAZY.need(...groups);
  const failed = await Promise.allSettled([need('docx'), need('backup-papers')]);
  assert.ok(failed.every((r) => r.status === 'rejected' && /vendor\/pm.js/.test(r.reason.message)));
  await settle();
  assert.ok(!p.ran.includes('writer/writer-schema.js'), 'the schema must not execute without ProseMirror');
  head.append = append;
  await Promise.all([need('docx'), need('backup-papers')]);
  assert.equal(p.ran.filter((f) => f === 'writer/writer-schema.js').length, 1);
  assert.ok(p.ctx.GZ_WRITER_SCHEMA.paper);
  assert.deepEqual(p.logged.filter(([k]) => k === 'load'), []);
});

test('a backup restores papers in a page that loaded no Writer schema', async () => {
  const p = eventPage({ gated: false });
  await settle();
  assert.ok(!p.ran.includes('vendor/pm.js'));
  p.ctx.io = { local: p.areas.local, sync: p.areas.sync, files: { has: async () => false, put: async () => {} } };
  await p.eval('GZ_BACKUP.apply({ papers: {} }, io)').catch(() => {});
  assert.ok(p.ran.includes('vendor/pm.js') && p.ran.includes('writer/writer-schema.js'), 'the schema loaded before the papers were read');
  assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), []);
});

// ---- the gate (stages 3–4) --------------------------------------------------------------------------------------------

// A page of the shim and one script of listeners, with group 'slow' (x/slow.js) left out of its list.
const ROUTES = {
  groups: { slow: { stage: 3, files: ['x/slow.js'] } }, nested: {}, bundles: {}, rules: [], storage: [{ area: 'local', keys: ['k'], groups: ['slow'] }],
  messages: { 'glaze:slow': ['slow'], 'glaze:fast': [] }, ports: { slow: ['slow'] }, alarms: { 'a:': ['slow'] },
};
const gatePage = (listeners) => eventPage({ scripts: ['background/event-page.js', 'x/listeners.js'], routes: ROUTES,
  files: { 'x/slow.js': 'globalThis.SLOW = (globalThis.SLOW || 0) + 1; seen.push("loaded");', 'x/listeners.js': `globalThis.seen = []; ${listeners}` } });

test('the gate holds one real listener per event and passes a type nothing defers straight through', async () => {
  const p = gatePage(`chrome.runtime.onMessage.addListener((m, s, reply) => { if (m.type === 'glaze:fast') reply('now'); });
    chrome.runtime.onMessage.addListener((m) => { seen.push(m.type); });`);
  for (const e of ['runtime.onMessage', 'runtime.onConnect', 'alarms.onAlarm', 'storage.onChanged', 'runtime.onStartup', 'runtime.onInstalled', 'permissions.onAdded', 'permissions.onRemoved']) assert.equal(p.events[e]?.length, 1, e);
  assert.equal(await p.send({ type: 'glaze:fast' }), 'now');
  assert.deepEqual([...p.ctx.seen], ['glaze:fast'], 'both listeners, in order, with nothing loaded');
  assert.equal(p.ctx.SLOW, undefined);
});

test('worker registration still reaches the gate after collection of weakly cached native wrappers', async () => {
  require('node:v8').setFlagsFromString('--expose-gc');
  const collect = require('node:vm').runInNewContext('gc');
  // WebKit caches JS wrappers weakly. The native event retains its registered callback.
  const p = eventPage({ scripts: ['x/native.js', 'background/event-page.js'], routes: ROUTES,
    files: { 'x/slow.js': 'globalThis.SLOW = 1;', 'x/native.js': `
      const nativeAdd = chrome.runtime.onMessage.addListener;
      let cached;
      Object.defineProperty(chrome.runtime, 'onMessage', { get() {
        const held = cached?.deref();
        if (held) return held;
        const wrapper = { addListener: nativeAdd };
        cached = new WeakRef(wrapper);
        return wrapper;
      } });` } });
  await settle(1);
  collect();
  p.eval("chrome.runtime.onMessage.addListener((m, s, reply) => reply(globalThis.SLOW));");
  assert.equal(p.events['runtime.onMessage'].length, 1);
  assert.equal(await p.send({ type: 'glaze:slow' }), 1);
});

test('a deferred message waits for its group, then each listener in order; one reply, and undefined when nobody answers', async () => {
  const p = gatePage(`chrome.runtime.onMessage.addListener((m, s, reply) => { seen.push('a:' + globalThis.SLOW); if (m.op === 'sync') reply('sync'); });
    chrome.runtime.onMessage.addListener((m, s, reply) => { seen.push('b'); if (m.op === 'late') { setTimeout(() => reply('late'), 5); return true; } if (m.op === 'then') return Promise.resolve('then'); if (m.op === 'sync') reply('second'); });`);
  assert.equal(await p.send({ type: 'glaze:slow', op: 'sync' }), 'sync');
  assert.deepEqual([...p.ctx.seen], ['loaded', 'a:1', 'b'], 'the group ran first');
  assert.equal(await p.send({ type: 'glaze:slow', op: 'late' }), 'late');
  assert.equal(await p.send({ type: 'glaze:slow', op: 'then' }), 'then');
  assert.equal(await p.send({ type: 'glaze:slow', op: 'none' }), undefined);
  assert.equal(p.ctx.SLOW, 1, 'loaded once');
  assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), []);
});

test('a failed route closes the pending request or port without invoking unready listeners', async () => {
  const p = gatePage(`chrome.runtime.onMessage.addListener((m, s, reply) => { seen.push(m.type); reply('ran'); });
    chrome.runtime.onConnect.addListener(() => seen.push('connect'));`);
  const head = p.ctx.document.head, append = head.append;
  head.append = (el) => setImmediate(() => el.onerror());
  const answer = p.send({ type: 'glaze:slow' });
  const c = p.connect('slow');
  const next = p.send({ type: 'glaze:fast' });
  assert.equal(await answer, undefined);
  assert.equal(await next, 'ran');
  assert.equal(c.port.closed, true);
  assert.deepEqual([...p.ctx.seen], ['glaze:fast']);
  head.append = append;
  assert.equal(await p.send({ type: 'glaze:slow' }), 'ran');
  assert.deepEqual([...p.ctx.seen], ['glaze:fast', 'loaded', 'glaze:slow']);
});

test('while a group loads, every later event waits its turn behind it', async () => {
  const p = gatePage(`chrome.runtime.onMessage.addListener((m) => { seen.push(m.type); });
    chrome.storage.onChanged.addListener((c, area) => { seen.push('storage:' + Object.keys(c)); });
    chrome.alarms.onAlarm.addListener((a) => { seen.push('alarm:' + a.name + ':' + globalThis.SLOW); });`);
  const first = p.send({ type: 'glaze:slow' });
  p.fire('storage.onChanged', { other: { newValue: 1 } }, 'local');
  const fast = p.send({ type: 'glaze:fast' });
  assert.deepEqual([...p.ctx.seen], [], 'nothing jumps the queue');
  await first; await fast; await settle();
  p.fire('alarms.onAlarm', { name: 'a:1' });
  await settle();
  assert.deepEqual([...p.ctx.seen], ['loaded', 'glaze:slow', 'storage:other', 'glaze:fast', 'alarm:a:1:1']);
});

test('a deferred port is a stand-in: what the page posts and its disconnect arrive once the group has run', async () => {
  const p = gatePage(`chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'slow') return;
    seen.push('connect:' + globalThis.SLOW + ':' + port.sender.id);
    port.onMessage.addListener((m, from) => { seen.push('m:' + m); from.postMessage('echo:' + m); });
    port.onDisconnect.addListener(() => seen.push('gone'));
  });`);
  const c = p.connect('slow');
  c.post(1); c.post(2); c.disconnect();
  assert.deepEqual([...p.ctx.seen], []);
  await settle();
  assert.deepEqual([...p.ctx.seen], ['loaded', 'connect:1:glaze', 'm:1', 'm:2', 'gone']);
  assert.deepEqual(c.replies, ['echo:1', 'echo:2'], 'its posts reach the page');
  const d = p.connect('slow'); d.post(3);
  assert.deepEqual([...p.ctx.seen].slice(-2), ['connect:1:glaze', 'm:3'], 'a group already in: connect and message arrive at once');
});

test('a waiting port delivers messages and disconnect in order with other queued events', async () => {
  const p = gatePage(`chrome.runtime.onConnect.addListener((port) => {
    seen.push('connect');
    port.onMessage.addListener((m) => seen.push(m));
    port.onDisconnect.addListener(() => seen.push('gone'));
  });
  chrome.storage.onChanged.addListener(() => seen.push('storage'));`);
  const c = p.connect('slow');
  c.post('first');
  p.fire('storage.onChanged', {}, 'local');
  c.post('second');
  c.disconnect();
  await p.send({ type: 'glaze:fast' });
  assert.deepEqual([...p.ctx.seen], ['loaded', 'connect', 'first', 'storage', 'second', 'gone']);
});

test('an already connected port respects a later storage event waiting on a cold group', async () => {
  const p = gatePage(`chrome.runtime.onConnect.addListener((port) => {
    seen.push('connect');
    port.onMessage.addListener((m) => seen.push(m));
    port.onDisconnect.addListener(() => seen.push('gone'));
  });
  chrome.storage.onChanged.addListener(() => seen.push('storage'));`);
  const c = p.connect('fast');
  c.post('first');
  assert.deepEqual([...p.ctx.seen], ['connect', 'first']);
  p.fire('storage.onChanged', { k: { newValue: false } }, 'local');
  c.post('second');
  c.disconnect();
  await p.send({ type: 'glaze:fast' });
  assert.deepEqual([...p.ctx.seen], ['connect', 'first', 'loaded', 'storage', 'second', 'gone']);
});

test('start-up and install wait for every gated group', async () => {
  const p = gatePage(`chrome.runtime.onStartup.addListener(() => { seen.push('startup:' + globalThis.SLOW); });`);
  p.fire('runtime.onStartup');
  await settle();
  assert.deepEqual([...p.ctx.seen], ['loaded', 'startup:1']);
});

test('startup and install keep hook-only export and restore builders deferred', async () => {
  for (const event of ['runtime.onStartup', 'runtime.onInstalled']) {
    const p = eventPage({ gated: true });
    p.fire(event, { reason: 'update' });
    // This reply follows the startup listeners in the gate's queue, regardless of how many files loaded.
    await p.send({ type: 'glaze:driveSync', op: 'set', on: false });
    assert.deepEqual(BUILDERS.filter((f) => p.appended.includes(f)), [], event);
  }
});

test('with nothing routed left out of the list, the gate stays out of the way', () => {
  const p = eventPage({ scripts: ['background/event-page.js', 'x/slow.js', 'x/listeners.js'], routes: ROUTES,
    files: { 'x/slow.js': '', 'x/listeners.js': 'globalThis.f = () => {}; chrome.runtime.onMessage.addListener(f);' } });
  assert.deepEqual(p.events['runtime.onMessage'], [p.ctx.f], 'the browser holds the listener itself');
});

// ---- the routes, against the real worker ------------------------------------------------------------------------------

const R = require('../../extension/background/lazy-routes.js');
const path = require('node:path');
const pkg = (f) => path.posix.join('background', f);
// Each runtime loader's literal list (Chrome's install-time caching aside), as paths from the package root.
const loaders = () => source.split('\n').filter((l) => !l.includes("addEventListener?.('install'")).flatMap((l) => [...l.matchAll(/importScripts\(([^)]*)\)/g)])
  .map(([, args]) => [...args.matchAll(/'([^']+)'/g)].map(([, f]) => pkg(f))).filter((l) => l.length);
const groupFiles = (g) => R.groups[g].files;
const expand = (names) => names.flatMap((n) => (n.startsWith('@') ? R.bundles[n] : [n]));

test('each group is a loader\'s literal list, and every lazy loader is a group', () => {
  const eager = new Set([...E.HEAD, ...E.eager(source)]);
  const lists = loaders().filter((l) => !l.every((f) => eager.has(f)));
  const BROKER_FILES = new Function(`${source.slice(source.indexOf('const BROKER_FILES = {'), source.indexOf('const brokerFiles = new Set();'))}
    ${source.split('\n').filter((l) => /^BROKER_FILES\.\w+ = /.test(l)).join('\n')}; return BROKER_FILES;`)();
  const backup = read('background/backup.js'), at = backup.indexOf("const files = ['vendor/pm.js'");
  const named = [...lists, ...Object.values(BROKER_FILES).map((l) => l.map(pkg)), [...backup.slice(at, backup.indexOf('];', at)).matchAll(/'([^']+)'/g)].map(([, f]) => f)];
  const seen = new Set();
  for (const l of named) {
    const same = Object.keys(R.groups).filter((n) => JSON.stringify(groupFiles(n)) === JSON.stringify(l));
    assert.ok(same.length, `no group is ${l.join(' ')}`);
    for (const g of same) seen.add(g);
  }
  for (const [name, files] of Object.entries(BROKER_FILES)) assert.deepEqual(groupFiles(`broker:${name}`), files.map(pkg), name);
  assert.deepEqual(Object.keys(R.groups).filter((g) => !seen.has(g)), [], 'every group is some loader\'s list');
  assert.deepEqual(groupFiles('i18n'), ['de', 'es', 'fr', 'nl', 'pt-BR'].map((c) => `i18n/${c}.js`));
});

test('every script the worker names is eager or in a group, and what a group\'s file imports in turn is nested', () => {
  const known = new Set([...E.HEAD, ...E.eager(source), ...Object.values(R.groups).flatMap((g) => g.files), ...Object.values(R.nested).flat()]);
  assert.deepEqual(E.imports(source).filter((f) => !known.has(f) && f !== E.WORKER), []);
  const held = new Set(E.scripts(source, { gated: true }));
  for (const f of new Set(Object.values(R.groups).flatMap((g) => g.files))) {
    const inner = [...read(f).matchAll(/importScripts\(([^)]*)\)/g)].flatMap(([, a]) => [...a.matchAll(/'([^']+)'/g)].map(([, x]) => pkg(x))).filter((x) => !x.startsWith('background/i18n/'));
    for (const x of inner) assert.ok(held.has(x) || (R.nested[f] || []).includes(x), `${f} imports ${x}: held, or nested under ${f}`);
  }
  for (const n of Object.values(R.bundles).flat()) assert.ok(Object.hasOwn(R.groups, n), n);
  for (const n of [...Object.values(R.messages), ...Object.values(R.ports), ...Object.values(R.alarms), ...R.storage.map((r) => r.groups), ...R.rules.map((r) => r.groups)].flat())
    assert.ok(Object.hasOwn(R.groups, n) || Object.hasOwn(R.bundles, n), `${n} is a group or a bundle`);
});

test('every message type, port name, alarm and broker name the worker answers has a route', () => {
  const p = eventPage();
  const all = [source, read('background/pearson.js'), read('background/pearson-embed.js')].join('\n');
  const types = new Set([...all.matchAll(/m\??\.type [!=]== '([^']+)'/g)].map(([, t]) => t).filter((t) => t.startsWith('glaze:')));
  for (const n of p.eval('Object.keys(BROKER)')) types.add(`glaze:${n}`);
  for (const [, t] of all.matchAll(/(?<!typeof )\bm [!=]== '([^']+)'/g)) types.add(t);
  assert.deepEqual([...types].filter((t) => !Object.hasOwn(R.messages, t)), []);
  const ports = new Set([...source.matchAll(/(?<!typeof [\w?.]+)\.name [!=]== '([^']+)'/g)].map(([, n]) => n));
  assert.deepEqual([...ports].filter((n) => !Object.hasOwn(R.ports, n)), []);
  const alarms = new Set([...source.matchAll(/name\?\.startsWith\('([^']+)'\)/g)].map(([, n]) => n));
  assert.deepEqual([...alarms].sort(), Object.keys(R.alarms).sort());
});

test('no onMessage listener is async: its promise would answer every message', () => {
  for (const f of new Set([...E.scripts(source), ...Object.values(R.groups).flatMap((g) => g.files)])) {
    assert.doesNotMatch(read(f), /onMessage\??\.addListener\(\s*async\b/, f);
  }
});

test('the list is the head and the worker\'s eager imports, in the worker\'s order, with every routed group deferred', async () => {
  const head = [...E.HEAD, ...E.eager(source)];
  const of = (gated) => new Set([...head, ...Object.values(R.groups).filter((g) => g.stage > 2 && !gated).flatMap((g) => g.files.flatMap((f) => [f, ...(R.nested[f] || [])])), E.WORKER]);
  assert.deepEqual(new Set(E.scripts(source)), of(true));
  assert.deepEqual(new Set(E.scripts(source, { gated: false })), of(false));
  assert.equal(E.DEFER_GATED_GROUPS, true, 'stages 3–4 leave the list');
  const p = eventPage();
  assert.equal(p.eval('GZ_LAZY.gated'), true, 'so the gate is on');
  assert.ok(p.events['runtime.onMessage'].length < 40, 'and the browser holds the shim\'s listener in place of the worker\'s');
  const sender = { id: 'glaze', url: 'safari-web-extension://glaze/options.html', origin: 'safari-web-extension://glaze', frameId: 0, documentId: 'd0', tab: { id: 10, url: 'safari-web-extension://glaze/options.html' } };
  await settle();
  assert.deepEqual(R.groups['broker:mods'].files.filter((f) => p.appended.includes(f)), [], 'the mods broker waits for its message');
  assert.deepEqual(JSON.parse(JSON.stringify(await p.send({ type: 'glaze:mods', op: 'list' }, sender))), { ok: true, mods: [] }, 'a routed message reaches the worker\'s listener');
  assert.deepEqual(R.groups['broker:mods'].files.filter((f) => !p.appended.includes(f)), [], 'once its group loaded');
  const order = E.imports(source).filter((f) => E.scripts(source).includes(f));
  assert.deepEqual(E.scripts(source).filter((f) => order.includes(f) && !E.HEAD.includes(f)), [...new Set(order)].filter((f) => !E.HEAD.includes(f)));
});

const { replay } = require('../fixtures/event-page.js');

test('active Drive sync skips route resolution when the manifest already holds its groups', async () => {
  const p = eventPage({ gated: false, local: { driveSync: { on: true } } });
  const calls = [];
  const need = p.ctx.GZ_LAZY.need;
  p.ctx.GZ_LAZY.need = (...names) => { calls.push(...names); return need(...names); };
  assert.equal(await p.eval('driveSyncOn()'), p.ctx.GZ_GOOGLE.ON);
  assert.deepEqual(calls, []);
});

test('a Google account change leaves Drive asleep when automatic sync was turned off', async () => {
  const p = eventPage({ gated: true, local: { driveSync: { off: true } } });
  p.fire('storage.onChanged', { google: { newValue: { email: 'student@example.edu' } } }, 'local');
  await settle();
  assert.ok(!p.appended.includes('background/google.js'), 'an opt-out must be checked before opening Google');
  assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), []);
});

test('a cold route cannot delay revocation for work already in progress', async () => {
  const p = eventPage();
  await p.ctx.GZ_LAZY.need('memory');
  const account = 'https://school.example/42';
  const store = p.eval('rimeMemory()'), lease = store.lease(account);
  const run = p.eval('const activeCalendar = { heard: false }; gcalRuns.add(activeCalendar); activeCalendar');
  const controller = p.eval("const activeMod = new AbortController(); modPending.set('a', [activeMod]); activeMod");
  p.eval("globalThis.stopped = []; sessionsWorker = { stop() { stopped.push('sharing'); }, changed() {} };");
  p.ctx.GZ_AI_MODEL_UPDATES = { stop() { p.ctx.stopped.push('update'); } };
  const sites = p.eval('siteLists');
  const pending = p.send({ type: 'glaze:bb-preview' });
  p.fire('storage.onChanged', { ai: { newValue: { on: false, updates: false } }, canvas: {}, shareOn: { newValue: false } }, 'local');
  p.fire('storage.onChanged', { enabled: { newValue: false } }, 'sync');
  const before = p.eval('aiRevision');
  p.fire('permissions.onRemoved', { origins: [] });
  assert.deepEqual({
    memory: store.validateLease(account, lease), staleSites: p.eval('siteLists') === sites,
    calendar: run.heard, mod: controller.signal.aborted, stopped: [...p.ctx.stopped].sort(),
    permissionRevoked: p.eval('aiRevision') > before,
  }, { memory: false, staleSites: false, calendar: true, mod: true, stopped: ['sharing', 'update'], permissionRevoked: true });
  await pending;
  await p.send({ type: 'fixture:drain' });
});

test('replaying every route through the gate, nothing is used before it loads', async () => {
  assert.deepEqual(await replay(), []);
});

test('the route replay reports a failed script even when the gate handles the failed wake', async (t) => {
  const fs = require('node:fs'), original = fs.readFileSync;
  let failed = false;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (!failed && String(file).endsWith('/ai/broker.js')) {
      failed = true;
      throw Error('fixture script unavailable');
    }
    return original(file, ...args);
  });
  const errors = await replay();
  assert.ok(failed);
  assert.ok(errors.some((e) => e.includes('ai/broker.js') && e.includes('fixture script unavailable')), errors.join('\n'));
});

test('the replay reaches what the routes load', () => {
  // With nothing loaded, the worker's promise chains throw where the browser would log them: a process of its own.
  const missed = JSON.parse(require('node:child_process').execFileSync(process.execPath, ['--unhandled-rejections=none', '-e',
    `require(${JSON.stringify(require.resolve('../fixtures/event-page.js'))}).replay({ stripped: true }).then((r) => { console.log(JSON.stringify(r)); process.exit(0); })`], { encoding: 'utf8' }));
  for (const f of ['ai/broker.js', 'ai/memory-manager.js', 'agents/writer.js', 'sharing/sessions.js', 'looks/media.js', 'mods/modbroker.js', 'background/google.js', 'documents/drive.js',
    'documents/doc-files.js', 'writer/writer-papers.js', 'writer/writer-lookup.js', 'planner/classes.js', 'writer/drafts.js'])
    assert.ok(missed.some((x) => x.split(', ').includes(f)), `${f}: the replay never reaches it (${missed.join(' | ')})`);
});
