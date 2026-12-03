// Settings → AI (settings/editor-ai.js) on stand-in elements, with the worker's real broker (ai/broker.js config) over a
// stand-in store and server, the real core/site.js asking for hosts, and a stand-in device provider: off by default, the
// switches and models in storage.local ai, the providers' cards and their drawer, Connect asking for exactly the provider's
// host from the click, a key never shown in clear, the model picker, the effort a model takes, a feature's own model,
// Advanced's endpoints and tuning, an older store as Settings shows it, the device's states and download, the activity
// list (metadata only), and every word in every language.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const I = require('../../extension/core/i18n.js');
const AS = require('../../extension/ai/settings.js');
const B = require('../../extension/ai/broker.js');
const M = require('../../extension/ai/models.js');
require('../../extension/ai/providers/openai.js');
const D = require('../../extension/ai/providers/device.js');
require('../../extension/ai/providers/local.js');

const root = path.join(__dirname, '../../extension');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const OPTIONS_TAG = '<script src="core/i18n-boot.js" data-then="settings/options.js planner/notes.js sharing/sessions-ui.js">'; // Settings' own script, run through the boot once its language catalogue is in (core/i18n-boot.js)
const settle = async () => { for (let i = 0; i < 80; i++) await new Promise(setImmediate); };
const KEY = 'sk-live-ABCDEF0123456789';
const MASKED = 'sk-l••••6789';
const OWNER = 'sk-or-v1-0000synthetic0000000000000000000000000000000000000000000000';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const listing = (ids) => json({ data: ids.map((id) => ({ id })) });
// The servers by address: OpenAI's and Groq's lists, anything else a short list.
const SERVERS = async (url) => (url.startsWith('https://api.openai.com/') ? listing(['gpt-5', 'gpt-5-mini', 'gpt-4.1'])
  : url.startsWith('https://api.groq.com/') ? listing(['llama-3.3-70b-versatile', 'openai/gpt-oss-120b']) : listing(['m-1', 'm-2', 'm-3']));
const kept = (id, more = {}) => ({ provider: 'openai', base: AS.PRESETS[id].base, key: `${id}-key-0123456789`, generation: `g-${id}`, ...more });

// page({ ai, calls, conns, granted, device, providers, features, server }): Settings with the AI tab mounted.
//   conns: the worker's kept connections; device(m, gesture): the device provider's worker side; server(url, init): the
//   providers' servers.
const page = ({ ai, calls, conns, unheld = false, granted = true, device, local: own, providers, features, embedded = false, save = true, shared, locks, server = SERVERS, ladder, gpu, deviceMemory } = {}) => {
  const ids = new Map(), sent = [], asked = [], reads = [], logs = [], onChanged = shared?.listeners || [], onMessage = [], held = new Set(), vault = new Map(), fetched = [], docOn = {};
  if (conns) vault.set('connections', structuredClone(conns));
  const data = shared?.data || { ...(ai && { ai: structuredClone(ai) }), ...(calls && { aiCalls: structuredClone(calls) }) };
  let gesture = false;
  const doc = { activeElement: null };
  const walk = (e) => (e && typeof e === 'object' ? [e, ...e.children.flatMap(walk)] : []);
  const el = (tag = 'div') => {
    const e = { tagName: tag.toUpperCase(), children: [], textContent: '', value: '', type: '', id: '', hidden: false, disabled: false, checked: false, className: '', attrs: {}, on: {},
      style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
      classList: {
        toggle: (c, on) => { const set = new Set(e.className.split(/\s+/).filter(Boolean)); if (on ?? !set.has(c)) set.add(c); else set.delete(c); e.className = [...set].join(' '); },
        contains: (c) => e.className.split(/\s+/).includes(c),
      },
      append(...k) { this.children.push(...k); }, replaceChildren(...k) { this.children = k; },
      setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(type, f) { (this.on[type] ||= []).push(f); }, focus() { doc.activeElement = this; }, select() { this.selected = true; },
      querySelector() { return walk(this).slice(1).find((x) => x.tagName === 'INPUT' || (x.tagName === 'BUTTON' && x.classList.contains('primary'))) || null; } };
    return e;
  };
  // An element the page has, by id: drawn by the editor first, else the page's own.
  const byId = (id) => {
    for (const r of ids.values()) { const f = walk(r).slice(1).find((x) => x.id === id); if (f) return f; }
    if (!ids.has(id)) { const e = el(); e.id = id; ids.set(id, e); }
    return ids.get(id);
  };
  Object.assign(doc, { createElement: el, getElementById: byId, addEventListener: (type, f) => (docOn[type] ||= []).push(f) });
  const changed = (patch) => { for (const f of onChanged) f(patch, 'local'); };
  const local = {
    get: async (keys) => { reads.push(keys); return structuredClone(Object.fromEntries([].concat(keys).filter((k) => Object.hasOwn(data, k)).map((k) => [k, data[k]]))); },
    set: async (patch) => { Object.assign(data, structuredClone(patch)); changed(Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { newValue: structuredClone(v) }]))); },
    remove: async (keys) => { for (const k of [].concat(keys)) delete data[k]; changed(Object.fromEntries([].concat(keys).map((k) => [k, {}]))); },
  };
  const env = {
    settings: async () => structuredClone(data.ai), local: { set: async (v) => { await local.set(v); return true; } },
    vault: { get: async (k) => structuredClone(vault.get(k)), set: async (k, v) => { if (!save) return false; vault.set(k, structuredClone(v)); return true; }, remove: async (k) => vault.delete(k) },
    reach: async (url) => { const u = new URL(url); return held.has(`${u.protocol}//${u.hostname}/*`); },
    fetch: async (url, init) => { fetched.push([url, init?.headers]); return server(url, init); },
    say: (m) => { for (const f of onMessage) f(m, { id: 'glaze' }); },
  };
  if (conns && !unheld) for (const c of Object.values(conns)) if (c.base) { const u = new URL(c.base); held.add(`${u.protocol}//${u.hostname}/*`); }
  const chrome = {
    runtime: {
      id: 'glaze', getManifest: () => ({ host_permissions: ['https://*.instructure.com/*'] }),
      sendMessage: async (m) => {
        sent.push(structuredClone(m));
        if (m.type === 'glaze:allow') return { ok: true };
        if (m.type !== 'glaze:ai-config') return undefined;
        if (device && (m.id === 'device' || m.provider === 'device')) return device(m, gesture);
        if (own && (m.id === 'local' || m.provider === 'local')) return own(m, gesture);
        const r = await B.config(m, env);
        return m.op === 'get' && providers ? { ...r, providers } : r;
      },
      onMessage: { addListener: (f) => onMessage.push(f) },
    },
    storage: { local, onChanged: { addListener: (f) => onChanged.push(f) } },
    permissions: { request: ({ origins }) => { asked.push([[...origins], gesture]); if (granted) origins.forEach((o) => held.add(o)); return Promise.resolve(granted); } },
  };
  const settings = { ...AS, ...(providers && { PROVIDERS: [...new Set([...AS.PROVIDERS, ...providers])] }), ...(features && { FEATURES: features, clean: (raw) => ({ ...AS.clean(raw), features: Object.fromEntries(features.map((f) => [f, raw?.features?.[f] === true])) }) }) };
  const window = {}; window.top = embedded ? {} : window;
  const ctx = vm.createContext({ chrome, window, navigator: { locks, ...(gpu && { gpu }), ...(deviceMemory && { deviceMemory }) }, ...(ladder && { GZ_AI_LADDER: ladder }), document: doc, URL, Promise, Date, Number, Array, Object, Math, Map, Set, structuredClone, setTimeout, clearTimeout,
    GZ_AI_FAILURE: require('../../extension/ai/failure.js'), GZ_AI_SETTINGS: settings, GZ_AI_ENDPOINT: require('../../extension/ai/endpoint.js') });
  vm.runInContext(read('core/site.js'), ctx);
  vm.runInContext(read('i18n/de.js'), ctx);
  vm.runInContext(read('core/i18n.js'), ctx);
  ctx.GZ_DIAG = { log: (level, message) => logs.push([level, message]) };
  vm.runInContext(read('settings/editor-ai.js'), ctx);
  ctx.GZ_AIEDIT.mount({ t: (k, v) => ctx.GZ_I18N.t(k, v, 'en'), when: (at) => `@${at}`, pct: (x) => `${Math.round(x * 100)}%` });
  const $ = (id) => doc.getElementById(id);
  const target = (x) => (typeof x === 'string' ? $(x) : x);
  const fire = (x, type, more = {}) => { const e = target(x); gesture = true; try { return Promise.all((e.on[type] || []).map((f) => f({ isTrusted: true, target: e, currentTarget: e, preventDefault() {}, ...more }))); } finally { gesture = false; } };
  // Every word and value on the page, to look for what must never be there.
  const all = (e = null) => (e ? [e.textContent, e.value, ...e.children.flatMap((k) => all(k))] : [...ids.values()].flatMap((x) => all(x)));
  const p = {
    $, data, sent, asked, reads, logs, held, vault, fetched, doc, all, local, fire, walk,
    ops: () => sent.filter((m) => m.type === 'glaze:ai-config').map((m) => m.op),
    click: async (x) => { await fire(x, 'click'); await settle(); },
    change: async (x, checked) => { target(x).checked = checked; fire(x, 'change'); await settle(); },
    type: async (x, value) => { target(x).value = value; fire(x, 'input'); await settle(); },
    key: async (x, key) => { fire(x, 'keydown', { key }); await settle(); },
    outside: async () => { for (const f of docOn.pointerdown || []) f({ target: { closest: () => null } }); await settle(); },
    progress: async (m, sender = { id: 'glaze' }) => { for (const f of onMessage) f({ type: 'glaze:ai-config', event: 'progress', provider: 'device', ...m }, sender); await settle(); },
    note: () => walk(byId('ai-drawer')).find((x) => x.className === 'note'),
    // The page's parts: a provider's card, a button by its words, a feature's row and its parts.
    card: (name) => $('ai-providers').children.find((b) => b.children[1]?.textContent === name),
    cards: () => $('ai-providers').children.map((b) => b.children[1].textContent),
    button: (words, within) => walk(within || { children: [...ids.values()] }).find((x) => x.tagName === 'BUTTON' && text(x) === words),
    row: (id) => $('ai-feature-list').children.find((w) => walk(w).some((x) => x.id === `ai-pick-${id}`)),
    stops: (id) => { const e = p.walk(p.row(id)).find((x) => x.className === 'ai-effort' || x.className === 'ai-effort unset'); return e ? e.children[1].children : null; },
    options: () => $('ai-pick-list').children.map((li) => li.children[0]?.textContent ?? li.textContent),
    side: () => walk(p.row(p.picking())).find((x) => x.className === 'side').children,
    picking: () => ['model', ...AS.FEATURES].find((r) => $(`ai-pick-${r}`).attrs['aria-expanded'] === 'true'),
  };
  return p;
};
// An element's words, its children's too, as a screen reader has them (a provider's mark is decoration).
const text = (e) => (e && typeof e === 'object' && e.attrs?.['aria-hidden'] !== 'true' ? `${e.textContent}${e.children.map(text).join('')}` : '');
const open = async (opts) => { const p = page(opts); await settle(); return p; };
const shown = (e) => !e.hidden;
test.beforeEach(() => { B._reset(); M._reset(); D._reset(); });

test('off by default: the switch is off, only it shows, and the worker is asked for nothing but the kept connections', async () => {
  const p = await open();
  assert.equal(p.$('ai-on').checked, false);
  for (const id of ['ai-connection', 'ai-features', 'ai-activity', 'ai-mode']) assert.equal(p.$(id).hidden, true, id);
  assert.deepEqual(p.ops(), ['get']);
  assert.deepEqual(p.asked, []);
  assert.deepEqual(p.data, {}, 'opening Settings writes nothing');
  assert.match(read('options.html'), /<input type="checkbox" role="switch" id="ai-on" aria-label="Use AI" data-local>/, 'the switch is not checked in the page');
  assert.deepEqual(AS.clean(undefined), { on: false, outline: true, sources: true, wakes: true, updates: true, memory: true, mode: 'simple', model: { use: null, model: '' }, models: {}, tune: {}, features: { syllabus: false, completion: false, writing: false, ask: false } });
});

test('embedded Settings does not initialize AI controls or read its connections and activity', async () => {
  const p = await open({ embedded: true, ai: { on: true, model: { use: 'device' } }, calls: [{ startedAt: 1, feature: 'syllabus', provider: 'device', state: 'completed' }] });
  assert.deepEqual(p.ops(), []);
  assert.deepEqual(p.reads, []);
  assert.deepEqual(p.$('ai-feature-list').children, []);
  await p.change('ai-on', false);
  assert.equal(p.data.ai.on, true, 'the gated frame has no AI change handlers');
});

test('the switch, the mode and the models are kept in storage.local ai, cleaned; the features stay off until each is turned on', async () => {
  const p = await open();
  await p.change('ai-on', true);
  assert.deepEqual(p.data.ai, { on: true, outline: true, sources: true, wakes: true, updates: true, memory: true, mode: 'simple', model: { use: null, model: '' }, models: {}, tune: {}, features: { syllabus: false, completion: false, writing: false, ask: false } });
  assert.ok(shown(p.$('ai-connection')) && shown(p.$('ai-features')) && shown(p.$('ai-mode')));
  assert.equal(p.$('ai-mode-simple').checked, true);
  // The overall model first, then each feature: the gray text, Feedback, then the rest.
  assert.deepEqual(p.$('ai-feature-list').children.map((w) => text(w.children[0].children[0])), ['Default', 'Tab completion', 'Feedback', 'Syllabus import', 'Ask Rime']);
  assert.equal(p.$('ai-feature-syllabus').checked, false, 'off until the student turns it on');
  p.$('ai-feature-syllabus').focus();
  await p.change('ai-feature-syllabus', true);
  assert.deepEqual(p.data.ai.features, { syllabus: true, completion: false, writing: false, ask: false });
  assert.equal(p.doc.activeElement, p.$('ai-feature-syllabus'), 'the row drawn again keeps the focus on its switch');
  await p.change('ai-mode-advanced', true);
  assert.equal(p.data.ai.mode, 'advanced');
  await p.change('ai-on', false);
  assert.deepEqual({ ...p.data.ai, features: p.data.ai.features.syllabus }, { on: false, outline: true, sources: true, wakes: true, updates: true, memory: true, mode: 'advanced', model: { use: null, model: '' }, models: {}, tune: {}, features: true }, 'off keeps the choices');
  assert.equal(p.$('ai-connection').hidden, true);
  assert.equal(p.$('ai-mode').hidden, true);
});

test('features turned on in quick succession are all kept: no switch is written over by one still saving', async () => {
  const p = await open({ ai: { on: true } });
  const boxes = AS.FEATURES.map((f) => p.$(`ai-feature-${f}`));
  for (const b of boxes) { b.checked = true; p.fire(b, 'change'); }
  await settle();
  assert.deepEqual(p.data.ai.features, { syllabus: true, completion: true, writing: true, ask: true });
  assert.deepEqual(AS.FEATURES.map((f) => p.$(`ai-feature-${f}`).checked), [true, true, true, true]);
});

test('AI outline defaults on under Feedback and can be opted out independently', async () => {
  const p = await open({ ai: { on: true, model: { use: 'openai', model: 'gpt-5' }, features: { writing: false } }, conns: { openai: kept('openai') } });
  assert.equal(p.$('ai-outline').checked, true);
  await p.change('ai-outline', false);
  assert.equal(p.data.ai.outline, false);
  assert.equal(p.data.ai.features.writing, false);
  assert.equal(p.data.ai.model.model, 'gpt-5');
});

test('features are one row each, from ai/settings.js FEATURES, after the overall model', async () => {
  const p = await open({ ai: { on: true, features: { syllabus: true } }, features: ['syllabus', 'notes'] });
  assert.deepEqual(p.$('ai-feature-list').children.map((w) => text(w.children[0].children[0])), ['Default', 'Syllabus import', 'notes']);
  assert.deepEqual([p.$('ai-feature-syllabus').checked, p.$('ai-feature-notes').checked], [true, false]);
  await p.change('ai-feature-notes', true);
  assert.deepEqual(p.data.ai.features, { syllabus: true, notes: true });
});

test('the providers\' cards: on this device first where the browser has a model, then each provider by name; endpoints in Advanced only', async () => {
  const p = await open({ ai: { on: true } });
  assert.deepEqual(p.cards(), ['Chrome on-device AI', 'Rime', 'OpenAI', 'Anthropic', 'Google Gemini', 'OpenRouter', 'xAI', 'Mistral', 'Groq', 'DeepSeek']);
  const none = await open({ ai: { on: true }, providers: ['openai'] });
  assert.equal(none.cards()[0], 'OpenAI', 'no model on this device: no card for it');
  const adv = await open({ ai: { on: true, mode: 'advanced' }, conns: { 'custom-1': { provider: 'openai', name: 'Ollama', base: 'http://localhost:11434/v1', generation: 'g' } } });
  assert.deepEqual(adv.cards().slice(-2), ['Ollama', 'Endpoint']);
  const simple = await open({ ai: { on: true }, conns: { 'custom-1': { provider: 'openai', name: 'Ollama', base: 'http://localhost:11434/v1', generation: 'g' } } });
  assert.ok(!simple.cards().includes('Ollama') && !simple.cards().includes('Endpoint'));
  // Each card is a button that says whether its drawer is open.
  const card = p.card('OpenAI');
  assert.deepEqual([card.tagName, card.attrs['aria-expanded'], card.attrs['aria-controls']], ['BUTTON', 'false', 'ai-drawer']);
  await p.click(card);
  assert.equal(p.card('OpenAI').attrs['aria-expanded'], 'true');
  assert.equal(p.$('ai-fold').hidden, false);
  assert.equal(p.doc.activeElement, p.$('ai-key'), 'the key field takes the focus');
  await p.click(p.card('OpenAI'));
  assert.equal(p.$('ai-fold').hidden, true);
});

test('Connect asks for exactly the provider\'s host from the click, then keeps the key in the worker; it comes back only masked', async () => {
  const p = await open({ ai: { on: true } });
  await p.click(p.card('OpenAI'));
  const drawer = p.$('ai-drawer');
  assert.equal(p.$('ai-key').type, 'password');
  assert.equal(p.$('ai-key').attrs.dir, 'ltr');
  const get = p.walk(drawer).find((x) => x.tagName === 'A');
  assert.deepEqual([text(get), get.href, get.target, get.rel], ['Get a key ↗', AS.PRESETS.openai.keys, '_blank', 'noopener noreferrer']);
  p.$('ai-key').value = KEY;
  await p.click(p.button('Connect', drawer));
  assert.deepEqual(p.asked, [[['https://api.openai.com/*'], true]], 'one prompt, for that host, inside the click');
  const set = p.sent.find((m) => m.op === 'set');
  assert.deepEqual(set, { type: 'glaze:ai-config', op: 'set', id: 'openai', cfg: { provider: 'openai', key: KEY } });
  assert.ok(p.sent.findIndex((m) => m.type === 'glaze:allow') < p.sent.indexOf(set), 'the worker hears it is a feature\'s host first');
  assert.deepEqual(p.ops(), ['get', 'set', 'get', 'test', 'models']);
  assert.deepEqual((({ generation: _, ...c }) => c)(p.vault.get('connections').openai), { provider: 'openai', base: 'https://api.openai.com/v1', key: KEY }, 'at the provider\'s own address, the key in the worker');
  assert.deepEqual([AS.clean(p.data.ai).model, AS.clean(p.data.ai).models], [{ use: 'openai', model: 'gpt-5' }, { completion: { use: 'openai', model: 'gpt-5-mini' } }], 'a first key fills in its provider\'s models');
  assert.ok(!p.all().some((x) => String(x).includes(KEY)), 'the key is nowhere on the page');
  assert.ok(p.walk(p.$('ai-drawer')).some((x) => x.textContent === MASKED));
  assert.deepEqual([p.card('OpenAI').children[2].className, p.card('OpenAI').children[2].textContent], ['st ok', 'Connected']);
  assert.ok(p.button('Replace key', p.$('ai-drawer')) && p.button('Remove', p.$('ai-drawer')));
  // A key typed into another provider's drawer goes there only.
  await p.click(p.card('Groq'));
  p.$('ai-key').value = 'gsk_0123456789abcdef';
  await p.click(p.button('Connect', p.$('ai-drawer')));
  assert.deepEqual(p.asked.at(-1), [['https://api.groq.com/*'], true]);
  assert.equal(p.vault.get('connections').groq.base, 'https://api.groq.com/openai/v1');
  assert.deepEqual(AS.clean(p.data.ai).model, { use: 'openai', model: 'gpt-5' }, 'a second key changes no model chosen');
});

test('Enter in the key field connects from its own key press, and an empty key asks for one before any prompt', async () => {
  const p = await open({ ai: { on: true } });
  await p.click(p.card('OpenAI'));
  await p.click(p.button('Connect', p.$('ai-drawer')));
  assert.deepEqual(p.asked, []);
  assert.equal(text(p.$('ai-drawer')).includes('Enter a key.'), true);
  assert.equal(p.doc.activeElement, p.$('ai-key'));
  p.$('ai-key').value = KEY;
  await p.key('ai-key', 'Enter');
  assert.deepEqual(p.asked, [[['https://api.openai.com/*'], true]], 'the key press is the student\'s');
  assert.equal(p.vault.get('connections').openai.key, KEY);
});

test('a refused host is said and checks nothing; the card isn\'t shown connected', async () => {
  const p = await open({ ai: { on: true }, granted: false });
  await p.click(p.card('OpenAI'));
  p.$('ai-key').value = KEY;
  await p.click(p.button('Connect', p.$('ai-drawer')));
  const said = p.walk(p.$('ai-drawer')).find((x) => x.className === 'err-t');
  assert.equal(said.textContent, 'Glaze isn’t allowed to reach \u2068api.openai.com\u2069.');
  assert.equal(said.attrs.role, 'alert');
  assert.ok(!p.ops().includes('test') && !p.ops().includes('models'), 'nothing is fetched without the host');
  assert.notEqual(p.card('OpenAI').children[2].className, 'st ok');
  assert.ok(!p.all().some((x) => String(x).includes(KEY)));
});

test('a key kept for a host the browser never granted isn\'t shown Connected after a reload; Allow asks for that host from the click, then checks it', async () => {
  const p = await open({ ai: { on: true }, conns: { openai: kept('openai') }, unheld: true });
  assert.notEqual(p.card('OpenAI').children[2].className, 'st ok');
  assert.notEqual(p.card('OpenAI').children[2].textContent, 'Connected');
  await p.click(p.card('OpenAI'));
  const allow = p.button('Allow \u2068api.openai.com\u2069', p.$('ai-drawer'));
  assert.ok(allow, JSON.stringify(p.walk(p.$('ai-drawer')).filter((x) => x.tagName === 'BUTTON').map(text)));
  await p.click(allow);
  assert.deepEqual(p.asked, [[['https://api.openai.com/*'], true]], 'one prompt, for that host, inside the click');
  assert.ok(p.ops().includes('test'));
  assert.deepEqual([p.card('OpenAI').children[2].className, p.card('OpenAI').children[2].textContent], ['st ok', 'Connected']);
});

test('a refused key is said on the drawer, its card and every model on it, never the server\'s words', async () => {
  const server = async (url) => (url.startsWith('https://api.openai.com/') ? json({ error: { message: 'invalid api key sk-live-ABCDEF0123456789' } }, 401) : SERVERS(url));
  const p = await open({ ai: { on: true, model: { use: 'openai', model: 'gpt-5' } }, server });
  await p.click(p.card('OpenAI'));
  p.$('ai-key').value = KEY;
  await p.click(p.button('Connect', p.$('ai-drawer')));
  assert.equal(p.walk(p.$('ai-drawer')).find((x) => x.className === 'err-t').textContent, 'Key refused · HTTP 401');
  assert.deepEqual(p.logs, [['warn', 'notice: Key refused · HTTP {status} (request-rejected 401)']]);
  assert.ok(p.$('ai-key').classList.contains('bad'));
  assert.deepEqual([p.card('OpenAI').children[2].className, p.card('OpenAI').children[2].textContent], ['st bad', 'Key refused']);
  const dot = p.walk(p.$('ai-pick-model')).find((x) => x.className === 'dot');
  assert.deepEqual([dot.attrs.role, dot.attrs['aria-label']], ['img', 'Key refused']);
  assert.ok(!p.all().some((x) => /invalid api key/.test(String(x))), 'no upstream text');
  // A run refused for its key says so too, before any Test this session.
  const later = await open({ ai: { on: true }, conns: { openai: kept('openai') }, calls: [{ id: 'r', startedAt: 5, feature: 'writing', provider: 'openai', model: 'gpt-5', state: 'request-rejected', category: 'request-rejected', status: 403 }] });
  assert.equal(later.card('OpenAI').children[2].className, 'st bad');
  const fine = await open({ ai: { on: true }, conns: { openai: kept('openai') }, calls: [{ id: 'r', startedAt: 5, feature: 'writing', provider: 'openai', state: 'timeout', category: 'timeout' }] });
  assert.equal(fine.card('OpenAI').children[2].className, 'st ok', 'a timeout is no refused key');
});

test('Replace key keeps a new key in its place; Remove takes the connection and every model chosen on it', async () => {
  const p = await open({ ai: { on: true, model: { use: 'openai', model: 'gpt-5' }, models: { writing: { use: 'openai', model: 'gpt-5-mini' }, completion: { use: 'groq', model: 'llama-3.3-70b-versatile' } } },
    conns: { openai: kept('openai'), groq: kept('groq') } });
  await p.click(p.card('OpenAI'));
  await p.click(p.button('Replace key', p.$('ai-drawer')));
  assert.equal(p.doc.activeElement, p.$('ai-key'));
  assert.equal(p.$('ai-key').value, '', 'the kept key is never read back');
  p.$('ai-key').value = 'sk-other-1234567890';
  await p.click(p.button('Connect', p.$('ai-drawer')));
  assert.equal(p.vault.get('connections').openai.key, 'sk-other-1234567890');
  assert.notEqual(p.vault.get('connections').openai.generation, 'g-openai', 'a new key is a new generation');
  assert.ok(p.walk(p.$('ai-drawer')).some((x) => x.textContent === 'sk-o••••7890'));
  assert.ok(!p.all().some((x) => String(x).includes('sk-other-1234567890')));
  await p.click(p.button('Remove', p.$('ai-drawer')));
  assert.equal(p.vault.get('connections').openai, undefined);
  assert.deepEqual(p.data.ai.model, { use: null, model: '' });
  assert.deepEqual(p.data.ai.models, { completion: { use: 'groq', model: 'llama-3.3-70b-versatile' } });
  assert.equal(p.$('ai-fold').hidden, true);
  assert.equal(p.card('OpenAI').children[2].className, 'st');
});

test('a key being typed, and a search, keep their words and the focus when a call is recorded in another tab', async () => {
  const p = await open({ ai: { on: true }, conns: { openai: kept('openai') } });
  await p.click(p.card('Groq'));
  const field = p.$('ai-key');
  field.value = 'gsk_half-typ';
  await p.local.set({ aiCalls: [{ id: 'r', startedAt: 9, feature: 'writing', provider: 'openai', model: 'gpt-5', state: 'completed' }] }); await settle();
  assert.equal(p.$('ai-key'), field, 'the same field');
  assert.deepEqual([field.value, p.doc.activeElement], ['gsk_half-typ', field]);
  assert.equal(p.$('ai-calls').children.length, 1, 'the activity shows the call');
  await p.click('ai-pick-model');
  await p.click(p.side().find((b) => text(b) === 'OpenAI'));
  await p.type('ai-pick-search', 'gpt');
  const search = p.$('ai-pick-search');
  await p.local.set({ aiCalls: [] }); await settle();
  assert.deepEqual([p.$('ai-pick-search'), search.value, p.doc.activeElement], [search, 'gpt', search]);
});

test('a rejected save removes the submitted key from the page', async () => {
  const p = await open({ ai: { on: true }, save: false });
  await p.click(p.card('OpenAI'));
  p.$('ai-key').value = KEY;
  await p.click(p.button('Connect', p.$('ai-drawer')));
  assert.equal(p.walk(p.$('ai-drawer')).find((x) => x.className === 'err-t').textContent, 'Could not save. Try again.');
  assert.ok(!p.all().some((x) => String(x).includes(KEY)), 'the submitted key is no longer readable from an input');
  assert.equal(p.vault.size, 0);
});

test('the model picker lists each connected provider\'s catalog; search, arrows and Enter choose; Escape and a click outside close it', async () => {
  const p = await open({ ai: { on: true, features: { completion: true, writing: true } }, conns: { openai: kept('openai'), groq: kept('groq') } });
  assert.deepEqual(text(p.$('ai-pick-model')), 'Choose a model');
  assert.deepEqual([text(p.$('ai-pick-writing')), p.$('ai-pick-writing').className], ['Same as default', 'ai-pick same']);
  await p.click('ai-pick-model');
  assert.equal(p.picking(), 'model');
  assert.equal(p.$('ai-pick-model').attrs['aria-haspopup'], 'dialog');
  assert.deepEqual(p.side().map(text), ['Chrome on-device AI', 'Rime', 'OpenAI', 'Groq'], 'the overall model is always one: no "Same as default"');
  assert.equal(p.doc.activeElement, p.$('ai-pick-search'));
  await p.click(p.side()[2]);
  assert.deepEqual(p.options(), ['gpt-4.1', 'gpt-5', 'gpt-5-mini']);
  assert.equal(p.$('ai-pick-list').attrs.role, 'listbox');
  await p.type('ai-pick-search', 'mini');
  assert.deepEqual(p.options(), ['gpt-5-mini']);
  await p.key('ai-pick-search', 'ArrowDown');
  assert.equal(p.$('ai-pick-search').attrs['aria-activedescendant'], 'ai-opt-0');
  await p.key('ai-pick-search', 'Enter');
  assert.deepEqual(p.data.ai.model, { use: 'openai', model: 'gpt-5-mini' });
  assert.equal(p.picking(), undefined);
  assert.equal(p.doc.activeElement, p.$('ai-pick-model'), 'focus goes back to the button');
  assert.equal(text(p.$('ai-pick-model')), 'gpt-5-mini · OpenAI');
  // A feature on its own model, then back on the overall one.
  await p.click('ai-pick-completion');
  assert.equal(text(p.side()[0]), 'Same as default');
  await p.click(p.side().find((b) => text(b) === 'Groq'));
  await p.click(p.$('ai-pick-list').children.find((li) => text(li) === 'llama-3.3-70b-versatile'));
  assert.deepEqual(p.data.ai.models, { completion: { use: 'groq', model: 'llama-3.3-70b-versatile' } });
  assert.equal(text(p.$('ai-pick-completion')), 'llama-3.3-70b-versatile · Groq');
  assert.equal(text(p.$('ai-pick-writing')), 'Same as default');
  await p.click('ai-pick-completion');
  await p.key(p.walk(p.row('completion')).find((x) => x.className === 'ai-picker'), 'Escape');
  assert.equal(p.picking(), undefined);
  assert.equal(p.doc.activeElement, p.$('ai-pick-completion'));
  await p.click('ai-pick-completion');
  await p.outside();
  assert.equal(p.picking(), undefined, 'a click outside closes it');
  await p.click('ai-pick-completion');
  await p.click(p.side()[0]);
  assert.deepEqual(p.data.ai.models, {});
  // A search that finds nothing says so.
  await p.click('ai-pick-model');
  await p.type('ai-pick-search', 'zzz');
  assert.deepEqual(p.options(), ['No models']);
});

test('the model on this device is listed at once, and needs no model id', async () => {
  const device = async (m) => (m.op === 'set' ? { ok: true } : { ok: true, state: 'ready' });
  const p = await open({ ai: { on: true }, device });
  await p.click('ai-pick-model');
  assert.deepEqual(p.options(), ['Chrome on-device AI'], 'the picker opens on it, its one model there');
  await p.click(p.side()[0]);
  assert.deepEqual(p.options(), ['Chrome on-device AI']);
  await p.click(p.$('ai-pick-list').children[0]);
  assert.deepEqual(p.data.ai.model, { use: 'device', model: '' });
  assert.equal(text(p.$('ai-pick-model')), 'Chrome on-device AI');
  assert.equal(p.stops('model'), null, 'no effort to set');
});

test('the effort slider shows the levels a model takes, and hides for a model that takes none or isn\'t known', async () => {
  const server = async (url) => (url.startsWith('https://api.groq.com/') ? json({}, 500) : SERVERS(url));
  const p = await open({ ai: { on: true, model: { use: 'openai', model: 'gpt-5' }, models: { completion: { use: 'openai', model: 'gpt-4.1' }, writing: { use: 'groq', model: 'llama-3.3-70b-versatile' } }, features: { completion: true, writing: true } },
    conns: { openai: kept('openai'), groq: kept('groq') }, server });
  const stops = p.stops('model');
  assert.deepEqual(stops.map(text), ['Default', 'Minimal', 'Low', 'Medium', 'High']);
  assert.ok(p.walk(p.row('model')).some((x) => x.className === 'ai-effort'), 'the current default has a visible thumb');
  assert.deepEqual(stops.map((b) => [b.attrs.role, b.attrs['aria-checked'], b.tabIndex]), [['radio', 'true', 0], ['radio', 'false', -1], ['radio', 'false', -1], ['radio', 'false', -1], ['radio', 'false', -1]]);
  assert.equal(p.walk(p.row('model')).find((x) => x.className.startsWith('ai-effort')).attrs.role, 'radiogroup');
  assert.equal(p.stops('completion'), null, 'gpt-4.1 takes no effort');
  assert.equal(p.stops('writing'), null, 'a catalog that didn\'t answer: not known, so hidden');
  assert.equal(p.stops('syllabus'), null, 'a feature on the overall model takes its effort, set on its row');
  await p.click(stops[2]);
  assert.deepEqual(p.data.ai.model, { use: 'openai', model: 'gpt-5', effort: 'low' });
  assert.equal(p.stops('model')[2].attrs['aria-checked'], 'true');
  assert.equal(p.doc.activeElement, p.$('ai-effort-model-low'));
  await p.key(p.stops('model')[2], 'ArrowRight');
  assert.equal(p.data.ai.model.effort, 'medium');
  await p.click(p.stops('model')[3]);
  assert.deepEqual(p.data.ai.model, { use: 'openai', model: 'gpt-5' }, 'the chosen level again gives the task its own');
  // Another model drops the effort, the same one keeps it.
  await p.click('ai-pick-model');
  await p.click(p.side().find((b) => text(b) === 'OpenAI'));
  await p.click(p.$('ai-pick-list').children.find((li) => text(li) === 'gpt-5-mini'));
  await p.click(p.stops('model')[4]);
  assert.deepEqual(p.data.ai.model, { use: 'openai', model: 'gpt-5-mini', effort: 'high' });
  await p.click('ai-pick-model');
  await p.click(p.$('ai-pick-list').children.find((li) => text(li) === 'gpt-5-mini'));
  assert.equal(p.data.ai.model.effort, 'high', 'the same model keeps its effort');
  await p.click('ai-pick-model');
  await p.click(p.$('ai-pick-list').children.find((li) => text(li) === 'gpt-5'));
  assert.deepEqual(p.data.ai.model, { use: 'openai', model: 'gpt-5' }, 'another model drops it');
});

test('Advanced adds an endpoint of the student\'s own: its name, address and key, Ollama\'s address a click away', async () => {
  const p = await open({ ai: { on: true } });
  assert.equal(p.button('Endpoint', p.$('ai-providers')), undefined);
  await p.change('ai-mode-advanced', true);
  await p.click(p.card('Endpoint'));
  for (const id of ['ai-ep-name', 'ai-ep-base', 'ai-ep-key']) assert.equal(p.$(id).tagName, 'INPUT', id);
  assert.equal(p.$('ai-ep-key').type, 'password');
  assert.equal(p.$('ai-ep-base').attrs['aria-label'], 'Address');
  // An address that is no endpoint is refused before any prompt.
  await p.type('ai-ep-base', 'ftp://example.com');
  await p.click(p.button('Save', p.$('ai-drawer')));
  assert.deepEqual(p.asked, []);
  assert.equal(p.walk(p.$('ai-drawer')).find((x) => x.className === 'err-t').textContent, 'Use an https address, or http on localhost or 127.0.0.1.');
  assert.equal(p.doc.activeElement, p.$('ai-ep-base'));
  assert.equal(p.$('ai-ep-base').value, 'ftp://example.com', 'what was typed stays to be corrected');
  await p.click(p.button('Ollama', p.$('ai-drawer')));
  assert.deepEqual([p.$('ai-ep-name').value, p.$('ai-ep-base').value], ['Ollama', 'http://localhost:11434/v1']);
  await p.click(p.button('Save', p.$('ai-drawer')));
  assert.deepEqual(p.asked, [[['http://localhost/*'], true]]);
  assert.deepEqual(p.sent.find((m) => m.op === 'set'), { type: 'glaze:ai-config', op: 'set', id: 'custom-1', cfg: { provider: 'openai', name: 'Ollama', base: 'http://localhost:11434/v1', key: '' } });
  assert.deepEqual(p.cards().slice(-2), ['Ollama', 'Endpoint']);
  assert.equal(p.card('Ollama').attrs['aria-expanded'], 'true', 'its drawer stays open');
  assert.ok(text(p.$('ai-drawer')).includes('3 models'));
  // Its key: kept masked, left masked kept, emptied removed.
  p.$('ai-ep-key').value = KEY;
  await p.click(p.button('Save', p.$('ai-drawer')));
  assert.equal(p.vault.get('connections')['custom-1'].key, KEY);
  assert.equal(p.$('ai-ep-key').value, MASKED);
  await p.click(p.button('Save', p.$('ai-drawer')));
  assert.equal(Object.hasOwn(p.sent.filter((m) => m.op === 'set').at(-1).cfg, 'key'), false, 'the masked key is not sent back');
  assert.equal(p.vault.get('connections')['custom-1'].key, KEY);
  p.$('ai-ep-key').value = '';
  await p.click(p.button('Save', p.$('ai-drawer')));
  assert.equal(p.vault.get('connections')['custom-1'].key, undefined);
  assert.ok(!p.all().some((x) => String(x).includes(KEY)));
  // It is a provider in every picker, and Simple hides it.
  await p.click('ai-pick-model');
  assert.ok(p.side().map(text).includes('Ollama'));
  await p.key(p.walk(p.row('model')).find((x) => x.className === 'ai-picker'), 'Escape');
  await p.change('ai-mode-simple', true);
  assert.ok(!p.cards().includes('Ollama'));
  assert.equal(p.$('ai-fold').hidden, true);
  // A second endpoint takes the next id, named by its host when unnamed.
  await p.change('ai-mode-advanced', true);
  await p.click(p.card('Endpoint'));
  p.$('ai-ep-base').value = 'https://llm.example.edu/v1';
  await p.click(p.button('Save', p.$('ai-drawer')));
  assert.deepEqual(p.sent.filter((m) => m.op === 'set').at(-1).cfg, { provider: 'openai', name: 'llm.example.edu', base: 'https://llm.example.edu/v1', key: '' });
  assert.equal(p.sent.filter((m) => m.op === 'set').at(-1).id, 'custom-2');
});

test('Advanced\'s tuning: each feature\'s sliders at its task\'s own until moved, the pause the gray text\'s alone, Reset; Simple shows none and keeps them', async () => {
  const p = await open({ ai: { on: true, mode: 'advanced', model: { use: 'openai', model: 'gpt-5' }, features: { completion: true } }, conns: { openai: kept('openai') } });
  assert.equal(p.walk(p.row('model')).some((x) => x.className === 'ai-tune'), false, 'the overall model has no tuning of its own');
  const ranges = (row) => p.walk(p.row(row)).filter((x) => x.type === 'range').map((x) => x.id);
  assert.deepEqual(ranges('completion'), ['ai-tune-completion-temperature', 'ai-tune-completion-maxTokens', 'ai-tune-completion-context', 'ai-tune-completion-timeoutMs', 'ai-tune-completion-pause']);
  assert.deepEqual(ranges('writing'), ['ai-tune-writing-temperature', 'ai-tune-writing-maxTokens', 'ai-tune-writing-context', 'ai-tune-writing-timeoutMs']);
  const temp = p.$('ai-tune-completion-temperature');
  assert.deepEqual([temp.attrs['aria-valuetext'], temp.classList.contains('unset')], ['Default', true]);
  temp.value = '2';
  await p.fire(temp, 'change'); await settle();
  p.$('ai-tune-completion-pause').value = '5';
  await p.fire('ai-tune-completion-pause', 'change'); await settle();
  assert.deepEqual(p.data.ai.tune, { completion: { temperature: 0.2, pause: 350 } });
  assert.equal(p.$('ai-tune-completion-temperature').attrs['aria-valuetext'], '0.2');
  assert.equal(p.$('ai-tune-completion-pause').attrs['aria-valuetext'], '350 ms');
  const reset = p.button('Reset', p.row('completion'));
  assert.equal(reset.disabled, false);
  assert.equal(p.button('Reset', p.row('writing')).disabled, true);
  await p.change('ai-mode-simple', true);
  assert.equal(p.walk(p.$('ai-feature-list')).some((x) => x.className === 'ai-tune'), false);
  assert.deepEqual(p.data.ai.tune, { completion: { temperature: 0.2, pause: 350 } }, 'kept for Advanced');
  await p.change('ai-mode-advanced', true);
  await p.click(p.button('Reset', p.row('completion')));
  assert.deepEqual(p.data.ai.tune, {});
});

test('the owner\'s older endpoint shows as OpenRouter connected with its key, its model the overall one, the features as they were', async () => {
  const routed = read('../test/fixtures/openrouter-models.json');
  const server = async (url) => (url === M.OPENROUTER ? new Response(routed, { headers: { 'content-type': 'application/json' } }) : json({ data: { label: 'x' } }));
  const p = await open({ ai: { on: true, use: 'endpoint', features: { syllabus: true, completion: true, writing: true } }, server,
    conns: { endpoint: { provider: 'openai', base: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v4.1-flash-1017', key: OWNER, generation: 'g-1' } } });
  assert.deepEqual(p.data.ai, { on: true, outline: true, sources: true, wakes: true, updates: true, memory: true, mode: 'simple', model: { use: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' }, models: {}, tune: {}, features: { syllabus: true, completion: true, writing: true, ask: false } });
  assert.deepEqual(p.vault.get('connections'), { openrouter: { provider: 'openai', base: 'https://openrouter.ai/api/v1', key: OWNER, generation: 'g-1' } });
  assert.equal(p.card('OpenRouter').children[2].className, 'st ok');
  assert.equal(text(p.$('ai-pick-model')), 'DeepSeek: DeepSeek V4.1 Flash 1017 · OpenRouter');
  assert.deepEqual(p.stops('model').map(text), ['Off', 'Low', 'High'], 'the efforts its catalog lists');
  assert.deepEqual(AS.FEATURES.map((f) => text(p.$(`ai-pick-${f}`))), ['Same as default', 'Same as default', 'Same as default', 'Same as default']);
  assert.ok(!p.all().some((x) => String(x).includes(OWNER)));
  await p.click(p.card('OpenRouter'));
  assert.ok(p.walk(p.$('ai-drawer')).some((x) => x.textContent === 'sk-o••••0000'));
});

test('on this device: its status from the worker, a download the student starts, its progress, and why it can\'t run', async () => {
  let state = 'download';
  const device = async (m) => (m.op === 'set' ? { ok: true } : ['test', 'prepare'].includes(m.op) ? { ok: true, state, ...(state === 'unavailable' && { reason: 'browser' }) } : { ok: false, error: 'op' });
  const p = await open({ ai: { on: true }, device });
  const note = () => p.walk(p.$('ai-drawer')).find((x) => x.className === 'note');
  await p.click(p.card('Chrome on-device AI'));
  assert.deepEqual(p.sent.filter((m) => m.id === 'device' || m.provider === 'device').map((m) => m.op), ['set', 'test']);
  assert.deepEqual([note().textContent, note().attrs.role], ['Needs a download', 'status']);
  state = 'downloading';
  await p.click(p.button('Download', p.$('ai-drawer')));
  assert.deepEqual(p.sent.find((m) => m.op === 'prepare'), { type: 'glaze:ai-config', op: 'prepare', provider: 'device' });
  assert.equal(p.button('Download', p.$('ai-drawer')), undefined);
  await p.progress({ loaded: 0.42 });
  const bar = () => p.walk(p.$('ai-drawer')).find((x) => x.tagName === 'PROGRESS');
  assert.equal(note().textContent, '42%');
  assert.equal(bar().value, 0.42);
  assert.equal(bar().attrs['aria-label'], 'Chrome on-device AI');
  assert.deepEqual([p.card('Chrome on-device AI').children[2].textContent, p.card('Chrome on-device AI').children[3].className], ['42%', 'bar']);
  await p.progress({ loaded: 0.9 }, { id: 'someone-else' });
  assert.equal(bar().value, 0.42, 'only Glaze\'s own messages');
  await p.progress({ loaded: 50, total: 100 });
  assert.equal(note().textContent, '50%');
  state = 'ready';
  await p.progress({ loaded: 1 });
  assert.equal(note().textContent, 'Ready');
  assert.equal(bar(), undefined);
  assert.equal(p.card('Chrome on-device AI').children[2].className, 'st ok');
});

test('the shipped device provider drives progress and completion through the real broker', async () => {
  let finish, notify;
  globalThis.LanguageModel = {
    availability: async () => 'downloadable',
    create: ({ monitor }) => {
      monitor({ addEventListener: (name, f) => { notify = f; }, removeEventListener() {} });
      return new Promise((r) => { finish = () => r({ contextWindow: 4096, destroy() {} }); });
    },
  };
  try {
    const p = await open({ ai: { on: true } });
    await p.click(p.card('Chrome on-device AI'));
    assert.equal(p.vault.get('connections').device.provider, 'device');
    await p.click(p.button('Download', p.$('ai-drawer')));
    notify({ loaded: 0.42 }); await settle();
    const note = () => p.walk(p.$('ai-drawer')).find((x) => x.className === 'note');
    assert.equal(note().textContent, '42%');
    finish(); await settle();
    assert.equal(note().textContent, 'Ready', 'prepare is authoritative even if availability lags');
  } finally { finish?.(); await settle(); delete globalThis.LanguageModel; D._reset(); }
});

test('activation keeps Download available and retries prepare directly from the next click', async () => {
  let attempts = 0;
  const p = await open({ ai: { on: true, model: { use: 'device' } }, device: async (m, gesture) => {
    if (m.op === 'prepare') {
      assert.equal(gesture, true, 'prepare is dispatched before yielding the click');
      return ++attempts === 1 ? { ok: true, state: 'download', reason: 'activation' } : { ok: true, state: 'ready' };
    }
    return m.op === 'set' ? { ok: true } : { ok: true, state: 'download' };
  } });
  await p.click(p.card('Chrome on-device AI'));
  await p.click(p.button('Download', p.$('ai-drawer')));
  const note = () => p.walk(p.$('ai-drawer')).find((x) => x.className === 'note');
  assert.equal(note().textContent, 'Click Download to continue');
  await p.click(p.button('Download', p.$('ai-drawer')));
  assert.equal(attempts, 2);
  assert.equal(note().textContent, 'Ready');
});

test('an unavailable device model distinguishes browser, generic availability and timeout failures', async () => {
  const p = await open({ ai: { on: true, model: { use: 'device' } } });
  await p.click(p.card('Chrome on-device AI'));
  assert.equal(p.walk(p.$('ai-drawer')).find((x) => x.className === 'note').textContent, 'Not available in this browser');
  for (const [reason, said] of [['device', 'The browser reports that the model is unavailable for this device or session.'], ['timeout', 'Not available: The on-device model did not respond in time.']]) {
    const q = await open({ ai: { on: true, model: { use: 'device' } }, device: async (m) => (m.op === 'set' ? { ok: true } : { ok: true, state: 'unavailable', reason }) });
    await q.click(q.card('Chrome on-device AI'));
    assert.equal(q.walk(q.$('ai-drawer')).find((x) => x.className === 'note').textContent, said);
    assert.equal(q.button('Download', q.$('ai-drawer')), undefined);
  }
});

test('On this device is one card: Apple Intelligence on a Mac that has it, Chrome on-device AI elsewhere', async () => {
  const markup = read('options.html') + read('settings/editor-ai.js');
  assert.doesNotMatch(markup, /ai-use-apple|ai-choice-apple|id="ai-apple/, 'no separate Apple choice');
  let st = { state: 'ready' };
  const mac = await open({ ai: { on: true, model: { use: 'device' } }, providers: ['openai', 'device', 'apple'], device: async (m) => (m.op === 'set' ? { ok: true } : { ok: true, ...st, provider: 'apple' }) });
  assert.equal(mac.cards()[0], 'Apple Intelligence');
  assert.equal(text(mac.$('ai-pick-model')), 'Apple Intelligence');
  await mac.click(mac.card('Apple Intelligence'));
  assert.equal(mac.walk(mac.$('ai-drawer')).find((x) => x.className === 'note').textContent, 'Ready');
  st = { state: 'unavailable', reason: 'off' };
  await mac.click(mac.card('Apple Intelligence')); await mac.click(mac.card('Apple Intelligence'));
  assert.equal(mac.walk(mac.$('ai-drawer')).find((x) => x.className === 'note').textContent, 'Apple Intelligence is off');
  st = { state: 'download' };
  await mac.click(mac.card('Apple Intelligence')); await mac.click(mac.card('Apple Intelligence'));
  assert.equal(mac.button('Download', mac.$('ai-drawer')), undefined, 'nothing to download from here');
  // Safari without Apple Intelligence on this Mac: the browser's model, if it has one.
  const other = await open({ ai: { on: true, model: { use: 'device' } }, providers: ['openai', 'device', 'apple'], device: async (m) => (m.op === 'set' ? { ok: true } : { ok: true, state: 'download', provider: 'device' }) });
  assert.equal(other.cards()[0], 'Chrome on-device AI');
  const t = (k, v) => I.t(k, v, 'en'), E = require('../../extension/settings/editor-ai.js');
  assert.equal(E.appleText({ state: 'unavailable', reason: 'os' }, t), 'Not available on this device');
  assert.equal(E.appleText({ state: 'unavailable', reason: 'native' }, t), 'Not available: Glaze could not reach the Apple Intelligence native handler.');
  assert.equal(E.providerName('apple', t), 'Apple Intelligence');
  assert.equal(AS.clean({ on: true, use: 'apple' }).model.use, 'device', 'a saved Apple Intelligence choice is On this device now');
});

test('a first key suggests its provider\'s newest main and fast models; nothing chosen elsewhere changes, no feature turns on', () => {
  const pick = (id, ids, s = AS.clean({})) => AS.suggest(s, id, ids);
  // The newest of a family, its alias before a dated snapshot, never a Pro or a Grok 4.20.
  assert.deepEqual(pick('openai', ['gpt-5.6-terra', 'gpt-6.1-terra', 'gpt-6.1-terra-pro', 'gpt-5.6-luna', 'gpt-6-luna']), { model: { use: 'openai', model: 'gpt-6.1-terra' }, models: { completion: { use: 'openai', model: 'gpt-6-luna' } } });
  assert.deepEqual(pick('anthropic', ['claude-sonnet-4-5-20250929', 'claude-sonnet-5-5', 'claude-sonnet-5-5-20260928', 'claude-haiku-4-5', 'claude-haiku-5-5', 'claude-opus-5-5']).models.completion.model, 'claude-haiku-5-5');
  assert.equal(pick('anthropic', ['claude-sonnet-4-5-20250929', 'claude-sonnet-5-5', 'claude-sonnet-5-5-20260928']).model.model, 'claude-sonnet-5-5');
  assert.deepEqual(pick('gemini', ['models/gemini-3.8-flash', 'models/gemini-flash-latest', 'models/gemini-3.5-flash-lite']), { model: { use: 'gemini', model: 'models/gemini-flash-latest' }, models: { completion: { use: 'gemini', model: 'models/gemini-3.5-flash-lite' } } });
  assert.deepEqual(pick('xai', ['grok-4.20', 'grok-4.7', 'grok-4.6', 'grok-build-0.1']), { model: { use: 'xai', model: 'grok-4.7' }, models: {} });
  assert.deepEqual(pick('openrouter', ['~openai/gpt-terra-latest', '~deepseek/deepseek-flash-latest', 'openai/gpt-6.1-terra']).models.completion.model, '~deepseek/deepseek-flash-latest');
  assert.equal(pick('deepseek', ['deepseek-flash', 'deepseek-pro']).model.model, 'deepseek-flash');
  assert.equal(pick('openai', ['gpt-4o-audio-preview', 'dall-e-3']), null, 'nothing it knows: nothing chosen');
  assert.equal(pick('custom-1', ['llama3']), null, 'an endpoint of the student\'s own: their choice');
  // On this device stays the overall model; only Feedback, which its model can't do, moves.
  const device = AS.clean({ on: true, model: { use: 'device' } });
  assert.deepEqual(pick('openai', ['gpt-6.1-terra', 'gpt-6-luna'], device), { model: device.model, models: { writing: { use: 'openai', model: 'gpt-6.1-terra' } } });
  const own = AS.clean({ on: true, model: { use: 'groq', model: 'openai/gpt-oss-120b' }, models: { writing: { use: 'device' } } });
  assert.deepEqual(pick('openai', ['gpt-6.1-terra', 'gpt-6-luna'], own).models, { writing: { use: 'openai', model: 'gpt-6.1-terra' } });
  assert.equal(pick('openai', ['gpt-6.1-terra', 'gpt-6-luna'], AS.clean({ model: { use: 'groq', model: 'openai/gpt-oss-120b' } })), null, 'another provider\'s model stays');
  assert.equal(pick('openai', ['gpt-6.1-terra'], AS.clean({ model: { use: 'openai', model: 'gpt-4.1' } })), null, 'the student\'s own pick stays');
  for (const s of [AS.clean({}), device]) assert.deepEqual(AS.clean({ ...s, ...pick('openai', ['gpt-6.1-terra', 'gpt-6-luna'], s) }).features, s.features);
});

test('a first key on a Mac moves Feedback off Apple Intelligence: the warning goes, and the overall model stays on this device', async () => {
  const p = await open({ ai: { on: true, model: { use: 'device' } }, providers: ['openai', 'device', 'apple'], device: async (m) => (m.op === 'set' ? { ok: true } : { ok: true, state: 'ready', provider: 'apple' }) });
  assert.ok(p.$('ai-warn-writing').textContent);
  await p.click(p.card('OpenAI'));
  p.$('ai-key').value = KEY;
  await p.click(p.button('Connect', p.$('ai-drawer')));
  assert.deepEqual([AS.clean(p.data.ai).model, AS.clean(p.data.ai).models], [{ use: 'device', model: '' }, { writing: { use: 'openai', model: 'gpt-5' } }]);
  assert.equal(text(p.$('ai-pick-writing')), 'gpt-5 · OpenAI');
  assert.equal(p.walk({ children: p.$('ai-feature-list').children }).find((x) => x.className === 'ai-warn'), undefined);
});

test('Feedback on Apple Intelligence says it will likely fail; on another model or Chrome\'s, nothing', async () => {
  const WARN = 'Apple Intelligence isn’t capable enough for Feedback and will likely fail.';
  const warns = (p) => p.walk({ children: p.$('ai-feature-list').children }).filter((x) => x.className === 'ai-warn');
  const on = (provider) => async (m) => (m.op === 'set' ? { ok: true } : { ok: true, state: 'ready', provider });
  const mac = { providers: ['openai', 'device', 'apple'], device: on('apple'), conns: { openai: kept('openai') } };
  // Through the default model, and as Feedback's own.
  for (const ai of [{ on: true, model: { use: 'device' } }, { on: true, model: { use: 'openai', model: 'gpt-5' }, models: { writing: { use: 'device' } } }]) {
    const p = await open({ ...mac, ai });
    const [w] = warns(p);
    assert.equal(warns(p).length, 1);
    assert.equal(w.textContent, WARN);
    assert.ok(p.walk(p.row('writing')).includes(w), 'under Feedback');
    assert.equal(p.$('ai-pick-writing').attrs['aria-describedby'], w.id);
  }
  const own = await open({ ...mac, ai: { on: true, model: { use: 'device' }, models: { writing: { use: 'openai', model: 'gpt-5' } } } });
  assert.deepEqual(warns(own), [], 'Feedback on its own model');
  assert.equal(own.$('ai-pick-writing').attrs['aria-describedby'], undefined);
  const chrome = await open({ ai: { on: true, model: { use: 'device' } }, providers: ['openai', 'device'], device: on('device') });
  assert.deepEqual(warns(chrome), [], 'Chrome on-device AI');
  for (const l of Object.keys(globalThis.GZ_LANGS)) assert.notEqual(I.t(WARN, {}, l), WARN, l);
});

test('activity: the recent calls, newest first, feature · provider · model, metadata only, and Clear', async () => {
  const calls = [
    { id: 'r1', task: 'syllabus.read', feature: 'syllabus', provider: 'openai', state: 'completed', startedAt: 1000, ms: 900, usage: { input: 1200, output: 34 }, prompt: 'secret words', key: KEY, base: 'https://api.example.com' },
    { id: 'r2', task: 'syllabus.read', feature: 'syllabus', provider: 'device', state: 'request-rejected', category: 'request-rejected', status: 400, startedAt: 2000 },
    { id: 'r3', task: 'writer.feedback', feature: 'writing', provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017', state: 'completed', startedAt: 3000, ms: 1, count: 12 },
    { id: 'r4', task: 'writer.complete', feature: 'completion', provider: 'custom-1', model: 'qwen2.5-coder:7b', state: 'timeout', category: 'timeout', startedAt: 4000 },
  ];
  const p = await open({ calls, conns: { 'custom-1': { provider: 'openai', name: 'Ollama', base: 'http://localhost:11434/v1', generation: 'g' } } });
  assert.ok(shown(p.$('ai-activity')), 'a record shows with AI off too, so it can be cleared');
  const lines = p.$('ai-calls').children.map((li) => li.children.map((x) => x.textContent).join(' | '));
  assert.deepEqual(lines, ['Tab completion · Ollama · qwen2.5-coder:7b | @4000 · Timed out', 'Feedback · OpenRouter · deepseek/deepseek-v4.1-flash-1017 | @3000 · ×12 · Done',
    'Syllabus import · Chrome on-device AI | @2000 · Refused (HTTP 400)', 'Syllabus import · Endpoint | @1000 · 1,234 tokens · Done']);
  assert.ok(p.$('ai-calls').children[0].children[1].classList.contains('bad'), 'a failure stands out');
  assert.ok(!p.all().some((x) => /secret words|api\.example\.com|localhost|sk-live/.test(String(x))), 'nothing but metadata');
  assert.equal(p.$('ai-calls-empty').hidden, true);
  await p.click('ai-calls-clear');
  assert.equal(p.data.aiCalls, undefined);
  assert.deepEqual(p.$('ai-calls').children, []);
  assert.equal(p.$('ai-calls-empty').hidden, false);
  assert.equal(p.$('ai-calls-clear').disabled, true);
  assert.equal(p.$('ai-activity').hidden, true, 'off and empty: out of the way');
  assert.ok(!p.fetched.length && !p.asked.length, 'nothing is sent anywhere');
});

test('the page: an AI tab before Privacy and data, kept out of embedded Settings, every id once, labelled controls and its scripts first', () => {
  const html = read('options.html'), js = read('settings/editor-ai.js'), opts = read('settings/options.js');
  const tabs = [...html.matchAll(/data-editor-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(tabs.indexOf('ai'), tabs.indexOf('backup') - 1);
  assert.match(opts, /\['ai', 'AI'\]/, 'embedded Settings sends it to a tab of its own');
  assert.match(opts, /GZ_AIEDIT\.mount\(/);
  // The page's own ids once each; the ones the editor draws, never in the page.
  const drawn = new Set([...js.matchAll(/\bid: '([\w-]+)'|\.id = '([\w-]+)'/g)].map((m) => m[1] || m[2]));
  const used = new Set([...js.matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]).filter((id) => !drawn.has(id)));
  assert.ok(used.size >= 14, String([...used]));
  for (const id of used) assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
  for (const id of drawn) assert.equal(html.split(`id="${id}"`).length - 1, 0, id);
  const order = ['core/site.js', 'ai/settings.js', 'ai/endpoint.js', 'settings/editor-ai.js', 'settings/options.js'].map((f) => html.indexOf(f === 'settings/options.js' ? OPTIONS_TAG : `<script src="${f}"></script>`));
  assert.ok(order.every((i) => i > 0) && order.every((i, k) => !k || i > order[k - 1]), String(order));
  const panel = html.slice(html.indexOf('<div id="panel-ai"'), html.indexOf('<div id="panel-backup"'));
  for (const [, tag] of panel.matchAll(/(<input[^>]*>)/g)) assert.match(tag, /data-local/, tag);
  assert.match(panel, /id="ai-said" role="status" aria-live="polite"/);
  assert.match(panel, /class="seg ai-mode" id="ai-mode" role="radiogroup" aria-labelledby="heading-ai-setup"/);
  assert.match(panel, /id="ai-providers" role="group" aria-labelledby="ai-providers-head"/);
  // Keys are typed hidden and kept left to right; the address too.
  assert.equal((js.match(/type: 'password'/g) || []).length, 2);
  assert.ok((js.match(/setAttribute\('dir', 'ltr'\)/g) || []).length >= 4);
  // Quick and plain motion: none where the student or the system asks for less.
  const css = html.slice(html.indexOf('/* Settings → AI'), html.indexOf('.site-add {'));
  for (const sel of [/html\[data-gz-motion="off"\] :is\(\.ai-fold, \.ai-picker, \.ai-tune \.g\) \{ animation: none; \}/, /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.ai-prov, \.ai-prov \.bar i, \.ai-effort \.fill, \.ai-effort \.thumb \{ transition: none; \}/]) assert.match(css, sel);
  // Words reach the page as text only.
  for (const word of ['innerHTML', 'outerHTML', 'insertAdjacentHTML']) assert.ok(!js.includes(word), word);
});

test('every word of Settings → AI is in every language', () => {
  const html = read('options.html'), js = read('settings/editor-ai.js').replace(/\/\/[^\n]*/g, '');
  const panel = html.slice(html.indexOf('<div id="panel-ai"'), html.indexOf('<div id="panel-backup"'));
  const fromHtml = [...panel.replace(/<(\w+)[^>]*translate="no"[^>]*>[\s\S]*?<\/\1>/g, '').matchAll(/>([^<]+)</g)].map((m) => m[1].replace(/\s+/g, ' ').trim()).filter((s) => /\p{L}/u.test(s));
  const fromJs = [...js.matchAll(/\bt\('((?:\\.|[^'\\])*)'/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
  const words = new Set([...fromHtml, ...fromJs, 'AI', 'Use AI']);
  assert.ok(words.size > 60, `${words.size} words`);
  for (const [lang, cat] of Object.entries(globalThis.GZ_LANGS)) for (const w of words) assert.ok(w in cat, `${lang}: "${w}"`);
  assert.equal(I.t('{n} tokens', { n: 1 }), '1 token');
  assert.equal(I.t('{n} models', { n: 1 }), '1 model');
  assert.equal(I.t('{n} models', { n: 3 }), '3 models');
  assert.equal(I.t('{n} models', { n: 1 }, 'de'), '1 Modell');
});

test('the helpers: a download\'s progress, the record\'s rows, a refused key and the tuning\'s words', () => {
  const E = require('../../extension/settings/editor-ai.js'), t = (k, v) => I.t(k, v, 'en');
  assert.equal(E.progress({ loaded: 0.5 }), 0.5);
  assert.equal(E.progress({ loaded: 30, total: 60 }), 0.5);
  assert.equal(E.progress({ progress: 2 }), 1);
  assert.equal(E.progress({}), null);
  assert.deepEqual(E.rows([null, { startedAt: 'x' }, { id: 'a', startedAt: 5, feature: 'syllabus', provider: 'openrouter', model: 'm/1', state: 'completed', prompt: 'no' }]),
    [{ at: 5, feature: 'syllabus', provider: 'openrouter', model: 'm/1', state: 'completed', reference: 'a' }]);
  assert.equal(E.refused([{ startedAt: 2, provider: 'groq', state: 'completed' }, { startedAt: 1, provider: 'groq', category: 'request-rejected', status: 401 }], 'groq'), false, 'its newest run went through');
  assert.equal(E.refused([{ startedAt: 1, provider: 'groq', category: 'request-rejected', status: 401 }], 'groq'), true);
  assert.equal(E.refused([{ startedAt: 1, provider: 'groq', category: 'request-rejected', status: 400 }], 'groq'), false, 'a refused request is no refused key');
  assert.deepEqual([E.tuneText('temperature', 0.2, t), E.tuneText('maxTokens', 4096, t), E.tuneText('context', 32000, t), E.tuneText('context', 1000000, t), E.tuneText('timeoutMs', 4000, t), E.tuneText('pause', 350, t)],
    ['0.2', '4,096', '32K', '1M', '4 s', '350 ms']);
  assert.deepEqual(AS.EFFORTS.map((e) => E.effortName(e, t)), ['Off', 'Minimal', 'Low', 'Medium', 'High']);
  assert.deepEqual(Object.keys(E.CARDS), Object.keys(AS.PRESETS), 'a card for every provider Glaze knows by name');
  for (const [k, stops] of Object.entries(E.STOPS)) for (const v of stops) assert.ok(v >= AS.TUNE[k][0] && v <= AS.TUNE[k][1], `${k} ${v}`);
});

for (const op of ['get', 'set']) test(`a failed Settings ${op} is reported and later changes still save`, async () => {
  const p = await open({ ai: { on: false, model: { use: 'openai', model: 'gpt-5' } } });
  const original = p.local[op];
  p.local[op] = async () => { p.local[op] = original; throw Error('synthetic storage failure'); };
  p.$('ai-on').checked = true;
  await assert.doesNotReject(p.fire('ai-on', 'change'));
  await settle();
  assert.deepEqual([p.$('ai-said').textContent, p.$('ai-said').hidden], ['Could not save. Try again.', false]);
  assert.equal(p.$('ai-on').checked, false, 'the failed change does not look saved');
  await p.change('ai-on', true);
  await p.change('ai-feature-writing', true);
  assert.equal(p.data.ai.on, true);
  assert.equal(p.data.ai.features.writing, true, 'a failed write never poisons the queue');
  assert.equal(p.$('ai-said').hidden, true, 'a later save clears it');
});

test('two Settings tabs preserve simultaneous feature changes in the same extension origin', async () => {
  const shared = { data: { ai: { on: true, model: { use: 'openai', model: 'gpt-5' } } }, listeners: [] };
  let turn = Promise.resolve();
  const locks = { request: (name, save) => { assert.equal(name, 'glaze:ai-settings'); const next = turn.then(save); turn = next.catch(() => {}); return next; } };
  const a = await open({ shared, locks }), b = await open({ shared, locks });
  const first = a.$('ai-feature-syllabus'), last = b.$('ai-feature-writing');
  first.checked = true; last.checked = true;
  a.fire(first, 'change'); b.fire(last, 'change');
  await settle();
  assert.deepEqual(shared.data.ai.features, { syllabus: true, completion: false, writing: true, ask: false });
  assert.equal(a.$('ai-feature-syllabus').checked, true); assert.equal(b.$('ai-feature-writing').checked, true);
});


test('saving a changed endpoint refreshes its picker catalog and drops its previous test result', async () => {
  const p = await open({ ai: { on: true, mode: 'advanced', model: { use: 'custom-1', model: 'old-model' } },
    conns: { 'custom-1': { provider: 'openai', name: 'Local', base: 'https://old.example/v1', generation: 'old' } },
    server: async (url) => listing(url.startsWith('https://old.example/') ? ['old-model'] : ['new-model']) });
  await p.click(p.card('Local'));
  await p.type('ai-ep-base', 'https://new.example/v1');
  await p.click(p.button('Save', p.$('ai-drawer')));
  await p.click('ai-pick-model');
  await p.click(p.side().find((b) => text(b) === 'Local'));
  assert.deepEqual(p.options(), ['new-model'], 'the previous address must not supply the new address\'s models');
  assert.ok(p.fetched.some(([url]) => url === 'https://new.example/v1/models'));
});


test('Same as default returns keyboard focus to the feature model button', async () => {
  const p = await open({ ai: { on: true, model: { use: 'openai', model: 'gpt-5' }, models: { writing: { use: 'openai', model: 'gpt-4.1' } } }, conns: { openai: kept('openai') } });
  await p.click('ai-pick-writing');
  const same = p.side()[0];
  same.focus();
  await p.click(same);
  assert.deepEqual(p.data.ai.models, {});
  assert.equal(p.doc.activeElement, p.$('ai-pick-writing'));
});


test('device progress preserves a key being typed in another provider drawer', async () => {
  const p = await open({ ai: { on: true } });
  await p.click(p.card('Groq'));
  const field = p.$('ai-key');
  await p.type(field, 'gsk_partially-typed');
  field.focus();
  await p.progress({ loaded: 0.42 });
  assert.equal(p.$('ai-key'), field, 'unrelated device progress must not replace the key field');
  assert.equal(field.value, 'gsk_partially-typed');
  assert.equal(p.doc.activeElement, field);
});


test('the current effort has a checked stop and a thumb before an override is saved', async () => {
  const p = await open({ ai: { on: true, model: { use: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' }, models: { completion: { use: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' } } },
    conns: { openrouter: kept('openrouter') }, server: async () => json(require('../fixtures/openrouter-models.json')) });
  const current = (row) => p.stops(row).filter((b) => b.attrs['aria-checked'] === 'true').map(text);
  assert.deepEqual(current('model'), ['High'], 'the catalog states this model defaults to High');
  assert.deepEqual(current('completion'), ['Off'], 'completion requests no reasoning unless overridden');
  const slider = p.walk(p.row('model')).find((x) => x.attrs.role === 'radiogroup');
  assert.equal(slider.classList.contains('unset'), false);
  assert.equal(slider.style.props['--i'], '2');
  assert.equal(p.data.ai.model.effort, undefined, 'showing the default never saves an override');
  await p.click(p.stops('model')[1]);
  assert.deepEqual(current('model'), ['Low']);
  await p.click(p.stops('model')[1]);
  assert.deepEqual(current('model'), ['High'], 'resetting returns to the effective default');
  assert.equal(p.data.ai.model.effort, undefined);
});


test('Activity names a preset OpenAI call as OpenAI rather than a custom endpoint', async () => {
  const p = await open({ calls: [{ id: 'preset', startedAt: 1, feature: 'writing', provider: 'openai', model: 'gpt-5', state: 'completed' }] });
  assert.equal(p.$('ai-calls').children[0].children[0].textContent, 'Feedback · OpenAI · gpt-5');
});


test('completion does not label its unsupported task effort as the provider default', async () => {
  const p = await open({ ai: { on: true, models: { completion: { use: 'openrouter', model: 'openai/gpt-5' } } },
    conns: { openrouter: kept('openrouter') }, server: async () => json(require('../fixtures/openrouter-models.json')) });
  assert.deepEqual(p.stops('completion').filter((b) => b.attrs['aria-checked'] === 'true').map(text), ['Default'], 'the task asks none; the provider default Medium is not sent');
  assert.equal(p.data.ai.models.completion.effort, undefined);
});

test('Glaze\'s own model is a card after On this device, where the browser offers it; Safari\'s list has none', async () => {
  const p = await open({ ai: { on: true }, providers: ['openai', 'device', 'local'] });
  assert.deepEqual(p.cards(), ['Chrome on-device AI', 'Rime', 'OpenAI', 'Anthropic', 'Google Gemini', 'OpenRouter', 'xAI', 'Mistral', 'Groq', 'DeepSeek']);
  assert.equal(p.card('Rime').children[0].attrs['data-p'], 'local');
  const safari = await open({ ai: { on: true }, providers: ['openai', 'device', 'apple'] });
  assert.ok(!safari.cards().includes('Rime'));
});

test('Glaze\'s model\'s card: its state and size, Download from the click, its progress, Delete; nothing downloads without the click', async () => {
  const TIERS = [{ tier: 1, size: 1099627808, name: 'Rime <Q4>' }, { tier: 2, size: 1846238496 }];
  let state = 'download', tier, deleted = 0;
  const sent = [];
  const local = async (m, gesture) => {
    sent.push({ op: m.op, gesture, ...(m.cfg && { cfg: m.cfg }) });
    if (m.op === 'set') { tier = m.cfg.tier; return { ok: true }; }
    if (m.op === 'delete') { deleted++; state = 'download'; }
    if (['test', 'prepare', 'delete'].includes(m.op)) return { ok: true, state, size: tier === 2 ? TIERS[1].size : TIERS[0].size, tier: tier || 1, tiers: TIERS };
    return { ok: false, error: 'op' };
  };
  const p = await open({ ai: { on: true }, providers: ['openai', 'device', 'local'], local, conns: { local: { provider: 'local', generation: 'g' } } });
  assert.deepEqual(sent, [], 'opening Settings asks nothing of it');
  await p.click(p.card('Rime'));
  assert.deepEqual(sent.map((m) => m.op), ['test', 'updates'], 'its state (the connection is kept) and its version');
  assert.deepEqual([p.note().textContent, p.note().attrs.role], ['Needs a download · 1.1 GB', 'status']);
  assert.equal(p.button('Delete', p.$('ai-drawer')), undefined);
  assert.equal(p.$('ai-local-tier').tagName, 'DIV', 'no size choice in Simple');
  state = 'downloading';
  await p.click(p.button('Download', p.$('ai-drawer')));
  assert.deepEqual(sent.at(-1), { op: 'prepare', gesture: true }, 'prepare is sent from the click itself');
  assert.equal(p.button('Download', p.$('ai-drawer')), undefined);
  for (const f of [0.25]) await p.progress({ provider: 'local', loaded: f });
  assert.equal(p.note().textContent, '25% · 1.1 GB');
  const bar = () => p.walk(p.$('ai-drawer')).find((x) => x.tagName === 'PROGRESS');
  assert.deepEqual([bar().value, bar().attrs['aria-label']], [0.25, 'Rime']);
  assert.deepEqual([p.card('Rime').children[2].textContent, p.card('Rime').children[3].className], ['25%', 'bar']);
  await p.progress({ loaded: 0.9 }, { id: 'glaze' });
  assert.equal(bar().value, 0.25, 'the browser\'s model\'s progress is not this one\'s');
  assert.ok(p.button('Delete', p.$('ai-drawer')), 'a download can be stopped and deleted');
  state = 'ready';
  await p.progress({ provider: 'local', loaded: 1 });
  assert.equal(p.note().textContent, 'Ready · 1.1 GB');
  assert.equal(p.card('Rime').children[2].className, 'st ok');
  await p.click(p.button('Delete', p.$('ai-drawer')));
  assert.equal(deleted, 1);
  assert.equal(p.note().textContent, 'Needs a download · 1.1 GB');
  // Advanced: the size to use, Auto by default; a choice is the connection's.
  await p.change('ai-mode-advanced', true);
  const pick = p.$('ai-local-tier');
  assert.deepEqual([pick.tagName, pick.attrs['aria-label'], pick.children.map((o) => o.textContent)], ['SELECT', 'Model size', ['Auto', 'Rime <Q4> · 1.1 GB', '1.8 GB']]);
  pick.value = '2'; p.fire(pick, 'change'); await settle();
  assert.ok(sent.some((m) => m.op === 'set' && m.cfg.tier === 2 && m.gesture === true), JSON.stringify(sent));
  assert.equal(p.note().textContent, 'Needs a download · 1.8 GB');
});

test('Rime\'s card: its version, an update downloading with its progress, and Update automatically in Advanced, on by default', async () => {
  let update = { version: 'r6', progress: 0.4 };
  const sent = [];
  const local = async (m) => {
    sent.push(m.op);
    if (m.op === 'updates') return { ok: true, auto: true, version: 'r5', ...(update && { update }) };
    return { ok: true, state: 'ready', size: 1099627808, tier: 1, tiers: [{ tier: 1, size: 1099627808 }] };
  };
  const p = await open({ ai: { on: true }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
  await p.click(p.card('Rime'));
  assert.ok(sent.includes('updates'));
  assert.equal(p.note().textContent, 'Ready · r5 · 1.1 GB');
  const row = () => p.$('ai-local-update');
  assert.equal(text(row()), 'Update' + 'r6 · 40%');
  const bar = () => p.walk(row()).length && p.walk(p.$('ai-drawer')).filter((x) => x.tagName === 'PROGRESS').at(-1);
  assert.deepEqual([bar().value, bar().attrs['aria-label']], [0.4, 'Update']);
  await p.progress({ provider: 'local', part: 'update', version: 'r6', loaded: 0.75 });
  assert.equal(text(row()), 'Update' + 'r6 · 75%');
  assert.equal(p.note().textContent, 'Ready · r5 · 1.1 GB', 'the model in use stays ready while its update downloads');
  update = null;
  await p.progress({ provider: 'local', part: 'update', done: true });
  assert.equal(row().tagName, 'DIV', 'no update row once it is done');
  assert.equal(p.$('ai-local-auto').tagName, 'DIV', 'the switch is Advanced\'s');
  await p.change('ai-mode-advanced', true);
  const auto = p.$('ai-local-auto');
  assert.deepEqual([auto.tagName, auto.type, auto.checked], ['INPUT', 'checkbox', true]);
  assert.equal(text(p.walk(p.$('ai-drawer')).find((x) => x.children.includes(auto))), 'Update automatically');
  await p.change(auto, false);
  assert.equal(p.data.ai.updates, false);
  assert.equal(p.$('ai-local-auto').checked, false);
});

test('a download that ends Ready shows the version it brought', async () => {
  let state = 'download';
  const local = async (m) => {
    if (m.op === 'updates') return { ok: true, auto: true, ...(state === 'ready' && { version: 'r5' }) };
    if (m.op === 'prepare') state = 'ready';
    return { ok: true, state, size: 1099627808, tier: 1, tiers: [{ tier: 1, size: 1099627808 }] };
  };
  const p = await open({ ai: { on: true }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
  await p.click(p.card('Rime'));
  await p.click(p.button('Download', p.$('ai-drawer')));
  await settle();
  assert.equal(p.note().textContent, 'Ready · r5 · 1.1 GB');
});

test('Rime\'s card before its signed list: Not available yet, no Download, no size or switch; the list arriving offers Download', async () => {
  let listed = false, state = 'download';
  const sent = [];
  const local = async (m) => {
    sent.push(m.op);
    if (m.op === 'updates') return { ok: true, auto: true };
    if (!listed) return { ok: true, state: 'unavailable', reason: 'pending' };
    return { ok: true, state, size: 1099627232, tier: 1, tiers: [{ tier: 1, size: 1099627232, name: 'Rime Q4_K_M' }, { tier: 4, size: 1846237920, name: 'Rime Q8_0' }] };
  };
  const p = await open({ ai: { on: true, mode: 'advanced' }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
  await p.click(p.card('Rime'));
  assert.deepEqual(sent, ['test', 'updates']);
  assert.equal(p.note().textContent, 'Not available yet');
  assert.equal(p.button('Download', p.$('ai-drawer')), undefined);
  assert.equal(p.button('Delete', p.$('ai-drawer')), undefined);
  for (const id of ['ai-local-tier', 'ai-local-window', 'ai-local-auto', 'ai-local-pictures']) assert.equal(p.$(id).tagName, 'DIV', id);
  listed = true;
  await p.progress({ provider: 'local', part: 'list' });
  assert.equal(p.note().textContent, 'Needs a download · 1.1 GB');
  assert.ok(p.button('Download', p.$('ai-drawer')));
  assert.equal(p.$('ai-local-tier').tagName, 'SELECT');
  assert.equal(p.$('ai-local-auto').tagName, 'DIV', 'Update automatically shows once a model is here');
  state = 'ready';
  await p.progress({ provider: 'local', part: 'list' });
  assert.equal(p.$('ai-local-auto').tagName, 'INPUT');
});

test('a first list arriving during the opening status read keeps Download after that older read finishes', async () => {
  let finishOpening, reads = 0;
  const available = { ok: true, state: 'download', size: 1099627232, tier: 1, tiers: [{ tier: 1, size: 1099627232 }] };
  const local = async (m) => {
    if (m.op === 'updates') return { ok: true, auto: true };
    if (m.op === 'test' && ++reads === 1) return new Promise((resolve) => { finishOpening = resolve; });
    return available;
  };
  const p = await open({ ai: { on: true }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
  await p.click(p.card('Rime'));
  assert.equal(typeof finishOpening, 'function');
  await p.progress({ provider: 'local', part: 'list' });
  assert.ok(p.button('Download', p.$('ai-drawer')));
  finishOpening({ ok: true, state: 'unavailable', reason: 'pending' });
  await settle();
  assert.equal(p.note().textContent, 'Needs a download · 1.1 GB');
  assert.ok(p.button('Download', p.$('ai-drawer')), 'the opening snapshot cannot undo the list event');
});

test('a list refresh started before Download cannot replace the active download with its older status', async () => {
  let finishRefresh, finishDownload, reads = 0;
  const available = { ok: true, state: 'download', size: 1099627232, tier: 1, tiers: [{ tier: 1, size: 1099627232 }] };
  const local = async (m) => {
    if (m.op === 'updates') return { ok: true, auto: true };
    if (m.op === 'prepare') return new Promise((resolve) => { finishDownload = resolve; });
    if (m.op === 'test' && ++reads === 2) return new Promise((resolve) => { finishRefresh = resolve; });
    return available;
  };
  const p = await open({ ai: { on: true }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
  await p.click(p.card('Rime'));
  await p.progress({ provider: 'local', part: 'list' });
  assert.equal(typeof finishRefresh, 'function');
  await p.click(p.button('Download', p.$('ai-drawer')));
  await p.progress({ provider: 'local', loaded: 0.25 });
  finishRefresh(available);
  await settle();
  try {
    assert.equal(p.note().textContent, '25% · 1.1 GB');
    assert.equal(p.button('Download', p.$('ai-drawer')), undefined);
  } finally {
    finishDownload({ ok: true, state: 'ready' });
    await settle();
  }
});

test('Rime\'s context size in Advanced: 64K by default, stepped down to what this computer holds, 4K to 128K offered, refusals with why, kept with the tier', async () => {
  const sent = [];
  const local = async (m) => {
    sent.push({ op: m.op, ...(m.cfg && { cfg: { ...m.cfg } }) });
    if (m.op === 'set') { kept?.set('connections', { local: { ...m.cfg } }); return { ok: true }; } // as the worker keeps it
    if (m.op === 'updates') return { ok: true, auto: true };
    return { ok: true, state: 'ready', size: 1099627200, tier: 3, tiers: [{ tier: 1, size: 1099627200 }, { tier: 3, size: 1427637696 }] };
  };
  let kept = null;
  const ladder = require('../../extension/ai/local/ladder.js');
  const p = await open({ ai: { on: true, mode: 'advanced' }, providers: ['local'], local, conns: { local: { provider: 'local', tier: 3 } },
    ladder, gpu: { requestAdapter: async () => ({ features: new Set() }) }, deviceMemory: 4 });
  kept = p.vault;
  await p.click(p.card('Rime'));
  await settle();
  const pick = p.$('ai-local-window');
  assert.deepEqual([pick.tagName, pick.attrs['aria-label']], ['SELECT', 'Context size']);
  const opts = pick.children.map((o) => [o.value, o.textContent, o.disabled, o.selected]);
  assert.deepEqual(opts.map((o) => o[0]), ['4096', '8192', '16384', '32768', '65536', '131072']);
  const shown = ladder.defaultWindow({ size: 1099627200 }, { f16: false, deviceMemory: 4 });
  assert.ok(shown > 4096 && shown < 65536, String(shown));
  assert.deepEqual(opts.filter((o) => o[3]).map((o) => o[0]), [String(shown)], 'the size it runs at, nothing saved');
  const want = Object.fromEntries(ladder.windows({ size: 1099627200 }, { f16: false, deviceMemory: 4 }).map((w) => [String(w.size), w.refused]));
  for (const [value, words, disabled] of opts) {
    const why = want[value];
    assert.equal(disabled, !!why, value);
    assert.equal(words, why === 'memory' ? `${value / 1024}K · Too large for this computer` : why === 'no-f16' ? `${value / 1024}K · Needs a GPU with f16` : `${value / 1024}K`, value);
  }
  assert.ok(Object.values(want).includes('no-f16') && Object.values(want).includes('memory'), JSON.stringify(want));
  pick.value = '8192'; p.fire(pick, 'change'); await settle();
  assert.deepEqual(sent.filter((m) => m.op === 'set').at(-1).cfg, { provider: 'local', tier: 3, window: 8192 }, 'the tier stays');
  const tier = p.$('ai-local-tier');
  tier.value = '1'; p.fire(tier, 'change'); await settle();
  assert.deepEqual(sent.filter((m) => m.op === 'set').at(-1).cfg, { provider: 'local', tier: 1, window: 8192 }, 'the size stays');
  const now = p.$('ai-local-window');
  now.value = '4096'; p.fire(now, 'change'); await settle();
  assert.deepEqual(sent.filter((m) => m.op === 'set').at(-1).cfg, { provider: 'local', tier: 1, window: 4096 }, '4K is kept once chosen');
  assert.deepEqual(p.$('ai-local-window').children.filter((o) => o.selected).map((o) => o.value), ['4096']);
});

test('Rime context refusals use the high-performance GPU that runs the model', async () => {
  const p = await open({ ai: { on: true, mode: 'advanced' }, providers: ['local'],
    conns: { local: { provider: 'local', tier: 4 } }, ladder: require('../../extension/ai/local/ladder.js'), deviceMemory: 4,
    gpu: { requestAdapter: async (opts) => ({ features: new Set(opts?.powerPreference === 'high-performance' ? ['shader-f16'] : []) }) },
    local: async (m) => m.op === 'updates' ? { ok: true, auto: true }
      : { ok: true, state: 'ready', size: 1846237888, tier: 4, tiers: [{ tier: 4, size: 1846237888 }] } });
  await p.click(p.card('Rime'));
  const size = p.$('ai-local-window').children.find((o) => o.value === '16384');
  assert.equal(size.disabled, false, '16K fits the engine GPU at f16');
  assert.equal(size.textContent, '16K', 'the low-power GPU cannot add a no-f16 refusal');
});

test('a late Rime memory probe cannot replace the current tier context refusals', async () => {
  let kept, release, calls = 0, hold = false;
  const adapter = { features: new Set() };
  const pending = new Promise((resolve) => { release = resolve; });
  const gpu = { requestAdapter: () => ++calls === 1 ? pending : hold ? new Promise(() => {}) : Promise.resolve(adapter) };
  const local = async (m) => {
    if (m.op === 'set') { kept.set('connections', { local: { ...m.cfg } }); return { ok: true }; }
    if (m.op === 'updates') return { ok: true, auto: true };
    const tier = kept.get('connections').local.tier;
    return { ok: true, state: 'ready', tier, size: tier === 4 ? 1846237888 : 1099627200,
      tiers: [{ tier: 1, size: 1099627200 }, { tier: 4, size: 1846237888 }] };
  };
  const p = await open({ ai: { on: true, mode: 'advanced' }, providers: ['local'], local, gpu, deviceMemory: 4,
    conns: { local: { provider: 'local', tier: 1 } }, ladder: require('../../extension/ai/local/ladder.js') });
  kept = p.vault;
  await p.click(p.card('Rime'));
  const pick = p.$('ai-local-tier');
  pick.value = '4';
  p.fire(pick, 'change');
  await settle();
  const size = () => p.$('ai-local-window').children.find((o) => o.value === '32768');
  assert.equal(size().disabled, true, '32K does not fit the current Q8 tier');
  assert.equal(size().textContent, '32K · Too large for this computer');
  hold = true;
  const before = calls;
  release(adapter);
  await settle();
  assert.equal(size().disabled, true, 'the old Q4 result cannot enable 32K for Q8');
  assert.equal(size().textContent, '32K · Too large for this computer');
  assert.equal(calls, before, 'an old result cannot start another probe for the current tier');
});

test('Rime keeps tier and context changes made while the other choice is saving', async (t) => {
  for (const [first, second, expected] of [
    [['tier', '3'], ['window', '8192'], { tier: 3, window: 8192 }],
    [['window', '8192'], ['tier', '3'], { tier: 3, window: 8192 }],
    [['tier', '3'], ['window', '4096'], { tier: 3, window: 4096 }],
    [['window', '8192'], ['tier', ''], { window: 8192 }],
  ]) await t.test(`${first.join('=')} then ${second.join('=')}`, async () => {
    let release, kept, writes = 0;
    const pending = new Promise((resolve) => { release = resolve; });
    const local = async (m) => {
      if (m.op === 'set') {
        if (++writes === 1) await pending;
        kept.set('connections', { local: { ...m.cfg } });
        return { ok: true };
      }
      if (m.op === 'updates') return { ok: true, auto: true };
      return { ok: true, state: 'ready', size: 1099627200, tier: 1, tiers: [{ tier: 1, size: 1099627200 }, { tier: 3, size: 1427637696 }] };
    };
    const p = await open({ ai: { on: true, mode: 'advanced' }, providers: ['local'], local,
      conns: { local: { provider: 'local', tier: 1, window: 32768 } }, ladder: require('../../extension/ai/local/ladder.js') });
    kept = p.vault;
    await p.click(p.card('Rime'));
    for (const [field, value] of [first, second]) {
      const pick = p.$(`ai-local-${field}`);
      pick.value = value;
      p.fire(pick, 'change');
      await settle();
    }
    assert.equal(writes, 1, 'the first save is still pending');
    release();
    await settle();
    assert.deepEqual(kept.get('connections').local, { provider: 'local', ...expected });
    assert.equal(writes, 2, 'both choices are saved');
  });
});

test('Update automatically is kept in ai settings, on unless turned off', () => {
  assert.equal(AS.clean({}).updates, true);
  assert.equal(AS.clean({ updates: false }).updates, false);
  assert.equal(AS.clean({ updates: 'no' }).updates, true);
  assert.equal(AS.DEFAULTS.updates, true);
});

for (const state of ['download', 'unavailable']) test(`old stock files have a Delete button while Rime is ${state}`, async () => {
  let stale = true, deleted = 0;
  const local = async (m) => {
    if (m.op === 'delete') { stale = false; deleted++; }
    return { ok: true, state, ...(state === 'unavailable' && { reason: 'webgpu' }), ...(stale && { stale: true }) };
  };
  const p = await open({ ai: { on: true }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
  await p.click(p.card('Rime'));
  const remove = p.button('Delete', p.$('ai-drawer'));
  assert.ok(remove, 'old weights must be removable without downloading Rime first');
  await p.click(remove);
  assert.equal(deleted, 1);
  assert.equal(p.button('Delete', p.$('ai-drawer')), undefined, 'the button clears when the old files are gone');
  assert.ok(!p.ops().includes('prepare'));
});

test('long local downloads leave Downloading after completion or failure without another progress event', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const terminal of ['ready', 'download']) {
    let state = 'download', prepares = 0;
    const local = async (m) => {
      if (m.op === 'prepare') { prepares++; state = 'downloading'; }
      return { ok: true, state, size: 1099627808 };
    };
    const p = await open({ ai: { on: true }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
    await p.click(p.card('Rime'));
    await p.click(p.button('Download', p.$('ai-drawer')));
    // The last byte event can precede verification and the host's terminal result.
    if (terminal === 'ready') await p.progress({ provider: 'local', loaded: 1 });
    state = terminal;
    t.mock.timers.tick(5000); await settle();
    assert.match(p.note().textContent, terminal === 'ready' ? /^Ready/ : /^Needs a download/);
    assert.equal(prepares, 1, 'checking progress never starts another download');
    assert.equal(!!p.button('Download', p.$('ai-drawer')), terminal === 'download');
  }
});

test('Glaze\'s model in the picker needs no model id; a download that stopped says why and keeps Download; Activity names it', async () => {
  const local = async (m) => (m.op === 'set' ? { ok: true } : { ok: true, state: 'download', reason: 'quota', size: 1099627808, tiers: [{ tier: 1, size: 1099627808 }] });
  const p = await open({ ai: { on: true, model: { use: 'local', model: '' } }, providers: ['openai', 'device', 'local'], local,
    calls: [{ id: 'r1', startedAt: 5, task: 'writer.complete', feature: 'completion', provider: 'local', state: 'completed' }] });
  assert.equal(text(p.$('ai-pick-model')), 'Rime');
  await p.click(p.card('Rime'));
  assert.equal(p.note().textContent, 'There isn’t enough free space for the model. · 1.1 GB');
  assert.ok(p.button('Download', p.$('ai-drawer')));
  await p.click('ai-pick-completion');
  assert.deepEqual(p.side().map((b) => text(b)), ['Same as default', 'Chrome on-device AI', 'Rime']);
  assert.match(text(p.$('ai-calls').children[0]), /^Tab completion · Rime/);
  const t = (k, v) => I.t(k, v, 'en'), E = require('../../extension/settings/editor-ai.js');
  assert.equal(E.localText({ state: 'unavailable', reason: 'webgpu' }, t, String), 'This browser has no WebGPU, which Glaze’s on-device model needs.');
  assert.equal(E.localText({ state: 'unavailable', reason: 'browser' }, t, String), 'Not available in this browser');
  assert.equal(E.gb(1846238496, t), '1.8 GB');
});

test('a failed picture download keeps its failure reason beside its own Download button', async () => {
  for (const reason of ['quota', 'network']) {
    const local = async (m) => m.op === 'prepare'
      ? { ok: true, state: 'download', reason }
      : { ok: true, state: 'ready', size: 1100000000, pictures: { state: 'download', size: 1500000000 } };
    const p = await open({ ai: { on: true }, providers: ['local'], local, conns: { local: { provider: 'local' } } });
    await p.click(p.card('Rime'));
    await p.click(p.button('Download', p.$('ai-local-pictures')));
    assert.ok(p.sent.some((m) => m.op === 'prepare' && m.part === 'pictures'));
    assert.match(text(p.$('ai-local-pictures')), reason === 'quota' ? /enough free space/ : /lost its connection/);
    assert.ok(p.button('Download', p.$('ai-local-pictures')));
    assert.equal(p.note().textContent, 'Ready · 1.1 GB', 'the text model remains ready');
  }
});
