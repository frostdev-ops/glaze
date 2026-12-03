// A fake browser for diagnostics/report.js: storage areas (local, sync, session) over plain objects, IndexedDB databases
// over a Map ({ name: { store: { key: value } } }), tabs, scripting, permissions, alarms and the runtime, each call recorded.
const later = (f) => setImmediate(f);

const area = (data, { bytes = true } = {}) => ({
  data,
  get: async (k) => {
    if (k === null || k === undefined) return structuredClone(data);
    const keys = Array.isArray(k) ? k : [k];
    return Object.fromEntries(keys.filter((x) => Object.hasOwn(data, x)).map((x) => [x, structuredClone(data[x])]));
  },
  getKeys: async () => Object.keys(data),
  set: async (patch) => { Object.assign(data, structuredClone(patch)); },
  remove: async (k) => { for (const x of [].concat(k)) delete data[x]; },
  ...(bytes && { getBytesInUse: async (k) => (k === null ? Object.keys(data) : [].concat(k)).reduce((n, x) => n + x.length + JSON.stringify(data[x] ?? null).length, 0) }),
});

const fakeIDB = (dbs) => ({
  databases: async () => Object.keys(dbs).map((name) => ({ name, version: 1 })),
  open: (name) => {
    const r = { result: null, error: null, transaction: { abort() {} } };
    later(() => {
      if (!dbs[name]) { r.onupgradeneeded?.(); return; }
      const stores = dbs[name];
      r.result = {
        objectStoreNames: { contains: (s) => Object.hasOwn(stores, s) },
        close() {},
        transaction: (s) => ({
          objectStore: () => {
            const ask = (f) => { const q = {}; later(() => { q.result = structuredClone(f()); q.onsuccess?.(); }); return q; };
            return { get: (k) => ask(() => stores[s][k]), getAll: () => ask(() => Object.values(stores[s])), count: () => ask(() => Object.keys(stores[s]).length) };
          },
        }),
      };
      r.onsuccess?.();
    });
    return r;
  },
});

// o: { local, sync, session, idb, tabs, scripts, alarms, permissions, manifest, protocol, self, frames(tabId) → results }
const fakeChrome = (o = {}) => {
  const log = { tabMessages: [], runtimeMessages: [], executed: [] };
  const protocol = o.protocol || 'chrome-extension:';
  const chrome = {
    runtime: {
      id: 'glaze',
      getURL: (p = '') => `${protocol}//glazeid/${p}`,
      getManifest: () => ({ version: '4.0.13', ...o.manifest }),
      sendMessage: async (m) => { log.runtimeMessages.push(m); return { ok: true }; },
    },
    i18n: { getUILanguage: () => 'en-US' },
    management: { getSelf: async () => ('self' in o ? o.self : { installType: 'development' }) },
    storage: { local: area(o.local || {}), sync: area(o.sync || {}), session: area(o.session || {}, { bytes: false }) },
    permissions: {
      getAll: async () => o.permissions || { permissions: ['storage'], origins: ['https://*.instructure.com/*'] },
      contains: async (p) => !!o.collect && !!p.data_collection,
    },
    tabs: {
      query: async (q = {}) => (o.tabs || []).filter((t) => q.windowId === undefined || t.windowId === q.windowId),
      sendMessage: async (id, m) => { log.tabMessages.push({ id, m }); return { ok: true }; },
    },
    scripting: {
      getRegisteredContentScripts: async () => o.scripts || [],
      executeScript: async (x) => { log.executed.push(x); return x.func ? (o.frames ? o.frames(x.target.tabId, x.args) : []) : []; },
    },
    alarms: { getAll: async () => o.alarms || [] },
  };
  return { chrome, log };
};

module.exports = { area, fakeIDB, fakeChrome };
