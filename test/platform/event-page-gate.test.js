// Safari's and Firefox's event page loads only what a wake needs (background/event-page.js, background/lazy-routes.js,
// tools/build/event-page.js). Each case runs the generated list in a vm page: the manifest's scripts in order, then whatever
// the shim appends as <script async=false>, one at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../tools/build/event-page.js');

const { eventPage, settle, read, source } = require('../fixtures/event-page.js');

// ---- stage 1: the catalogues ----------------------------------------------------------------------------------------

test('the event page lists no catalogue; core/i18n.js and the routes come before the shim', () => {
  const list = E.scripts(source);
  assert.deepEqual(list.filter((f) => f.startsWith('i18n/')), []);
  assert.deepEqual(list.slice(0, 3), ['background/lazy-routes.js', 'core/i18n.js', 'background/event-page.js']);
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

test('a Rime wake in the page\'s language is worded in it, its catalogue loaded first', async () => {
  const p = eventPage({ lang: 'en-US' });
  await settle();
  const env = { on: async () => true, now: () => Date.UTC(2026, 10, 1), local: p.areas.local, alarms: { create() {}, clear() {} } };
  p.ctx.env = env;
  const said = await p.eval("GZ_AI_RIME_WAKES.tools(env).find((t) => t.name === 'wake_create')").summarize({ at: '2026-11-02 21:00', say: 'Lab' }, { locale: 'de', zone: 'UTC' });
  assert.ok(p.appended.includes('i18n/de.js'), 'the wake asked for German');
  assert.match(said, /^Zurückkommen am .*„Lab“$/);
});

test('Writer\'s feedback loads its paper\'s language before wording comments', () => {
  const src = read('ai/tasks/writer-feedback.js');
  const orchestrate = src.slice(src.indexOf('const orchestrate = async (inp'), src.indexOf('const orchestrate = async (inp') + 400);
  assert.match(orchestrate, /if \(globalThis\.GZ_LAZY\) await GZ_LAZY\.need\(`i18n:\$\{inp\.lang\}`\);/);
});

// ---- stage 2: the docx and sheets builders --------------------------------------------------------------------------

const BUILDERS = ['vendor/pm.js', 'writer/writer-schema.js', 'writer/writer-color.js', 'writer/writer-docx.js', 'writer/writer-objects-docx.js', 'writer/writer-format.js',
  'writer/writer-submit.js', 'documents/sheets/sheet-model.js', 'documents/sheets/sheet-numfmt.js', 'documents/sheets/sheet-formula.js', 'documents/sheets/sheet-xlsx.js', 'documents/sheets/sheet-data.js'];

test('the event page lists none of the docx and sheets builders', () => {
  const list = E.scripts(source);
  assert.deepEqual(BUILDERS.filter((f) => list.includes(f)), []);
  for (const f of ['writer/writer-styles.js', 'writer/writer-papers.js', 'core/zip.js', 'core/doctext.js']) assert.ok(list.includes(f), `${f} is still used without a hook`);
});

// Drive's push of a paper and a spreadsheet from a page that holds neither builder: each loads its own, then builds.
test('Drive builds a paper\'s .docx and a sheet\'s .xlsx in a page that loaded neither builder', async () => {
  const p = eventPage();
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

test('a backup restores papers in a page that loaded no Writer schema', async () => {
  const p = eventPage();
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
  assert.deepEqual(p.ctx.seen, ['glaze:fast'], 'both listeners, in order, with nothing loaded');
  assert.equal(p.ctx.SLOW, undefined);
});

test('a deferred message waits for its group, then each listener in order; one reply, and undefined when nobody answers', async () => {
  const p = gatePage(`chrome.runtime.onMessage.addListener((m, s, reply) => { seen.push('a:' + globalThis.SLOW); if (m.op === 'sync') reply('sync'); });
    chrome.runtime.onMessage.addListener((m, s, reply) => { seen.push('b'); if (m.op === 'late') { setTimeout(() => reply('late'), 5); return true; } if (m.op === 'then') return Promise.resolve('then'); if (m.op === 'sync') reply('second'); });`);
  assert.equal(await p.send({ type: 'glaze:slow', op: 'sync' }), 'sync');
  assert.deepEqual(p.ctx.seen, ['loaded', 'a:1', 'b'], 'the group ran first');
  assert.equal(await p.send({ type: 'glaze:slow', op: 'late' }), 'late');
  assert.equal(await p.send({ type: 'glaze:slow', op: 'then' }), 'then');
  assert.equal(await p.send({ type: 'glaze:slow', op: 'none' }), undefined);
  assert.equal(p.ctx.SLOW, 1, 'loaded once');
  assert.deepEqual(p.logged.filter(([k]) => k === 'error' || k === 'load'), []);
});

test('while a group loads, every later event waits its turn behind it', async () => {
  const p = gatePage(`chrome.runtime.onMessage.addListener((m) => { seen.push(m.type); });
    chrome.storage.onChanged.addListener((c, area) => { seen.push('storage:' + Object.keys(c)); });
    chrome.alarms.onAlarm.addListener((a) => { seen.push('alarm:' + a.name + ':' + globalThis.SLOW); });`);
  const first = p.send({ type: 'glaze:slow' });
  p.fire('storage.onChanged', { other: { newValue: 1 } }, 'local');
  const fast = p.send({ type: 'glaze:fast' });
  assert.deepEqual(p.ctx.seen, [], 'nothing jumps the queue');
  await first; await fast; await settle();
  p.fire('alarms.onAlarm', { name: 'a:1' });
  await settle();
  assert.deepEqual(p.ctx.seen, ['loaded', 'glaze:slow', 'storage:other', 'glaze:fast', 'alarm:a:1:1']);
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
  assert.deepEqual(p.ctx.seen, []);
  await settle();
  assert.deepEqual(p.ctx.seen, ['loaded', 'connect:1:glaze', 'm:1', 'm:2', 'gone']);
  assert.deepEqual(c.replies, ['echo:1', 'echo:2'], 'its posts reach the page');
  const d = p.connect('slow'); d.post(3);
  assert.deepEqual(p.ctx.seen.slice(-2), ['connect:1:glaze', 'm:3'], 'a group already in: the real port, at once');
});

test('start-up and install wait for every group', async () => {
  const p = gatePage(`chrome.runtime.onStartup.addListener(() => { seen.push('startup:' + globalThis.SLOW); });`);
  p.fire('runtime.onStartup');
  await settle();
  assert.deepEqual(p.ctx.seen, ['loaded', 'startup:1']);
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

test('the list is the head, the worker\'s eager imports and every group not yet deferred, in the worker\'s order', () => {
  const head = [...E.HEAD, ...E.eager(source)];
  const of = (gated) => new Set([...head, ...Object.values(R.groups).filter((g) => g.stage > 2 && !gated).flatMap((g) => g.files.flatMap((f) => [f, ...(R.nested[f] || [])])), E.WORKER]);
  assert.deepEqual(new Set(E.scripts(source)), of(false));
  assert.deepEqual(new Set(E.scripts(source, { gated: true })), of(true));
  assert.equal(E.DEFER_GATED_GROUPS, false, 'stages 3–4 stay in the list until the Safari rig answers');
  const order = E.imports(source).filter((f) => E.scripts(source).includes(f));
  assert.deepEqual(E.scripts(source).filter((f) => order.includes(f) && !E.HEAD.includes(f)), [...new Set(order)].filter((f) => !E.HEAD.includes(f)));
});

// Every route's event, from each kind of page that may send it, through the gate with stages 3–4 left out of the list:
// nothing a listener reaches is used before it loads. stripped: the same with no route loading anything, to show the
// replay reaches what the routes load.
const ORIGIN = 'safari-web-extension://glaze';
const SENDERS = [
  ...['options.html', 'writer.html', 'papers.html', 'documents.html'].map((f, i) => ({ id: 'glaze', url: `${ORIGIN}/${f}`, origin: ORIGIN, frameId: 0, documentId: `d${i}`, tab: { id: 10 + i, url: `${ORIGIN}/${f}` } })),
  { id: 'glaze', url: `${ORIGIN}/papers.html`, origin: ORIGIN, frameId: 3, documentId: 'df', tab: { id: 20, url: 'https://school.instructure.com/courses/1' } },
  { id: 'glaze', url: 'https://school.instructure.com/courses/1', origin: 'https://school.instructure.com', frameId: 0, documentId: 'dc', tab: { id: 30, url: 'https://school.instructure.com/courses/1' } },
  { id: 'glaze', url: 'https://bb.school.edu/ultra/course', origin: 'https://bb.school.edu', frameId: 0, documentId: 'du', tab: { id: 31, url: 'https://bb.school.edu/ultra/course' } },
  { id: 'glaze', url: 'https://frostdev.io/glaze/gallery/', origin: 'https://frostdev.io', frameId: 0, documentId: 'dg', tab: { id: 32, url: 'https://frostdev.io/glaze/gallery/' } },
];
const OPS = [undefined, 'status', 'list', 'get', 'set', 'state', 'peek', 'connect', 'updates', 'read', 'open', 'widget', 'commit', 'apps', 'grant', 'forget', 'sync', 'here'];
const stored = () => ({
  local: { ai: { on: true, features: { ask: true, writer: true }, wakes: true, memory: true }, mcp: { on: true }, driveSync: { on: true, account: 'a@school.edu' },
    google: { email: 'a@school.edu' }, canvas: ['school.instructure.com'], ultra: ['bb.school.edu'], lookHistory: [], lookFavorites: [] },
  sync: { enabled: true, enhance: {} },
});
const replay = async ({ stripped = false } = {}) => {
  const routes = stripped ? { ...R, messages: Object.fromEntries(Object.keys(R.messages).map((k) => [k, []])), rules: [], ports: Object.fromEntries(Object.keys(R.ports).map((k) => [k, []])),
    alarms: Object.fromEntries(Object.keys(R.alarms).map((k) => [k, []])), storage: [] } : undefined;
  const p = eventPage({ gated: true, ...stored(), ...(routes && { files: { 'background/lazy-routes.js': `var GZ_LAZY_ROUTES = ${JSON.stringify(routes)};` } }) });
  const fire = p.fire;
  p.fire = (...a) => { try { fire(...a); } catch { /* logged */ } };
  await settle();
  for (const type of [...Object.keys(R.messages), undefined]) for (const s of SENDERS) for (const op of OPS) {
    const m = typeof type === 'string' && !type.startsWith('glaze:') ? type : { type, op, id: 1, on: true, files: ['mods/page/mods.js'], key: 'k', gallery: { code: 'x' } };
    p.send(m, s).catch(() => {});
  }
  for (const s of SENDERS) p.send({ galleryMod: { id: 'm' } }, s).catch(() => {});
  await settle(60);
  for (const name of Object.keys(R.ports)) for (const s of SENDERS) { try { const c = p.connect(name, s); for (const op of OPS) c.post({ id: 1, op, ticket: 't' }); } catch { /* logged */ } }
  for (const prefix of Object.keys(R.alarms)) p.fire('alarms.onAlarm', { name: `${prefix}x` });
  for (const r of R.storage) for (const k of r.keys) p.fire('storage.onChanged', { [k]: { newValue: {}, oldValue: null } }, r.area);
  p.fire('storage.onChanged', { google: { newValue: { email: 'b@school.edu' }, oldValue: { email: 'a@school.edu' } }, 'writerPaper:k': { newValue: {} } }, 'local');
  for (const f of p.win.online || []) try { f(); } catch { /* logged */ }
  await settle(60);
  if (!stripped) { p.fire('runtime.onStartup'); p.fire('runtime.onInstalled', { reason: 'update' }); p.fire('permissions.onAdded', { origins: [] }); await settle(60); }
  return [...new Set(p.logged.filter(([k, what]) => k === 'error' && what === 'Glaze: used before it loaded:').map(([, , f]) => f))];
};

test('replaying every route through the gate, nothing is used before it loads', async () => {
  assert.deepEqual(await replay(), []);
});

test('the replay reaches what the routes load', async () => {
  const missed = await replay({ stripped: true });
  for (const f of ['ai/broker.js', 'sharing/sessions.js', 'looks/media.js', 'background/google.js', 'documents/doc-files.js', 'writer/writer-papers.js', 'mods/blocklist.js'])
    assert.ok(missed.some((x) => x.split(', ').includes(f)), `${f}: the replay never reaches it (${missed.join(' | ')})`);
});
