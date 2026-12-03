// Drive the Settings report controls through their registered handlers, with deferred permission and network replies.
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../extension/settings/editor-report.js'), 'utf8');
const element = () => ({
  value: '', textContent: '', children: [], disabled: false, listeners: {},
  addEventListener(name, f) { this.listeners[name] = f; },
  fire(name) { return this.listeners[name]?.({ preventDefault() {} }); },
  append(...kids) { this.children.push(...kids); },
  replaceChildren(...kids) { this.children = kids; },
  setAttribute() {}, focus() {}, checkValidity() { return true; },
  click() {}, remove() {}, showModal() { this.open = true; }, close() { this.open = false; this.fire('close'); },
});
const editor = async ({ request, collect = false, firefox = true, ownTabAt = null, fetch, storage, locks = { request: (_, fn) => fn() }, globals = {}, message } = {}) => {
  const nodes = new Map();
  const get = (id) => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  get('report-link').href = 'https://github.com/frostdev-ops/glaze/issues/new';
  const document = { body: element(), getElementById: get, createElement: element, createTextNode: (textContent) => ({ textContent }) };
  const chrome = {
    runtime: { sendMessage: async (m) => {
      if (message) { const result = await message(m); if (result !== undefined) return result; }
      if (m.op === 'context') return { ok: true, tab: null, collect };
      if (m.op === 'build') return { ok: true, report: { schema: 1, summary: m.summary, sections: {} } };
      return { ok: true };
    } },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, onChanged: { addListener() {} }, ...storage },
    permissions: request && { request },
  };
  const ctx = { module: {}, document, chrome, fetch, navigator: { locks }, location: { protocol: firefox ? 'moz-extension:' : 'chrome-extension:' }, URL, screen: {}, innerWidth: 1000, innerHeight: 800, devicePixelRatio: 1, matchMedia: () => ({ matches: false }), ...globals };
  vm.runInNewContext(source, ctx);
  ctx.module.exports.mount({ t: (v) => v, when: String, ownTabAt });
  await new Promise(setImmediate);
  get('report-summary').value = 'problem';
  await get('report').fire('submit');
  return get;
};
module.exports = { editor };
