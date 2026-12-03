// What Glaze keeps of its own errors (diagnostics/capture.js), in storage.local: the background's diag:bg and a page's
// diag:p:<id>. Kept 7 days, the newest 60 pages, 512 KB for every diag:* key together. Pruned when the browser starts, when a
// page starts a record, and with each diag:bg write; only diag:bg and diag:p:* are ever changed (diag:sent is the report's).
// Classic script for the worker; module.exports for node.
var GZ_DIAG_STORE = globalThis.GZ_DIAG_STORE || (() => {
  const BG = 'diag:bg', PAGE = 'diag:p:', AGE = 7 * 864e5, PAGES = 60, BYTES = 512 << 10, MAX = 200;
  const ours = (k) => k === BG || k.startsWith(PAGE);
  // Only structural LMS segments belong in a report. Page slugs and filenames can be student-authored.
  const paths = new Set(('ultra courses course outline file files content assignments assignment assessments attempt grades gradebook discussions ' +
    'discussion_topics announcements modules items pages wiki users self groups quizzes syllabus calendar dashboard stream messages ' +
    'settings edit preview download submissions rubric rubrics my mod user grade report resource mod_resource pluginfile.php ' +
    'index.php view.php profile.php login logout.php').split(' '));
  const route = path => path.split('/').map((part, i, parts) =>
    !part || paths.has(part) && parts[i - 1] !== 'pages' ? part : ':id').join('/').slice(0, 300);
  // Browsers without storage.getKeys keep just the key names in extension-origin IndexedDB.
  // Discover pre-index records once. Publish new names before local.set so a stopped worker cannot orphan a page.
  const directory = async (value) => {
    if (!globalThis.indexedDB) return;
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('glaze-diagnostic-directory', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('index');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('index', value ? 'readwrite' : 'readonly');
        const store = tx.objectStore('index'), request = value ? store.put(value, 'keys') : store.get('keys');
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  };
  const snapshot = async (area, discover) => {
    let keys, indexed;
    if (area.getKeys) keys = await area.getKeys();
    else if (!discover) indexed = await directory().catch(() => undefined);
    if (indexed) keys = [BG, 'diag:sent', ...indexed];
    // Nothing indexed yet: diag:bg alone, never all of storage, unless a page's first write asks to discover.
    else if (!keys && !discover) keys = [BG, 'diag:sent'];
    const all = keys ? await area.get(keys.filter(k => k.startsWith('diag:'))) : await area.get(null);
    return { got: Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('diag:'))), indexed };
  };
  const bytes = (k, v) => new TextEncoder().encode(JSON.stringify({ [k]: v })).length;
  const newest = (rec) => Math.max(rec.started || 0, ...rec.entries.map((e) => e.t));
  let turn = Promise.resolve();
  const serial = (f) => (turn = turn.then(f, f));
  let resetAt;
  const session = () => globalThis.chrome?.storage?.session;
  const cutoff = async () => resetAt ??= (await session()?.get('diag:resetAt'))?.['diag:resetAt'] || 0;
  // add: the background's entries not stored yet, oldest first.
  const commit = (area, add = [], now = Date.now(), discover = false, page) => serial(async () => {
    const { got, indexed } = await snapshot(area, discover), mine = Object.keys(got);
    const after = await cutoff();
    const fresh = (list) => (Array.isArray(list) ? list.filter((e) => e && e.t > after && e.t >= now - AGE) : []);
    const bg = fresh(got[BG]?.entries).map((e) => ({ ...e }));
    for (const e of fresh(add)) {
      const p = bg[bg.length - 1];
      if (p && p.l === e.l && p.c === e.c && p.m === e.m) Object.assign(p, { t: e.t, n: (p.n || 1) + (e.n || 1) });
      else bg.push({ ...e });
    }
    bg.splice(0, bg.length - MAX);
    const records = { ...got };
    if (page) records[page.key] = page.record;
    const recentFirst = (a, b) => newest(b.rec) - newest(a.rec) || Number(b.k === page?.key) - Number(a.k === page?.key);
    const pages = Object.keys(records).filter(k => k.startsWith(PAGE)).map(k => ({
      k, rec: { ...records[k], entries: fresh(records[k]?.entries).slice(-100) }
    })).filter(p => p.rec.entries.length).sort(recentFirst).slice(0, PAGES);
    if (bg.length) pages.push({ k: BG, rec: { v: 1, entries: bg } });

    let room = BYTES;
    for (const k of mine) if (!ours(k)) room -= bytes(k, got[k]);
    const set = {}, kept = new Set();
    for (const { k, rec } of pages.sort(recentFirst)) {
      const entries = rec.entries;
      let size = bytes(k, rec);
      if (size > room) {
        // Find the longest suffix that fits, including the record's metadata and JSON delimiters.
        let lo = 1, hi = entries.length;
        while (lo < hi) {
          const mid = Math.floor((lo + hi) / 2);
          if (bytes(k, { ...rec, entries: entries.slice(mid) }) > room) lo = mid + 1;
          else hi = mid;
        }
        rec.entries = entries.slice(lo);
        if (!rec.entries.length) continue;
        size = bytes(k, rec);
      }
      room -= size;
      kept.add(k);
      if (JSON.stringify(rec) !== JSON.stringify(got[k])) set[k] = rec;
    }
    const drop = mine.filter(k => ours(k) && !kept.has(k));
    if (drop.length) await area.remove(drop);
    if (!area.getKeys && globalThis.indexedDB) {
      const next = [...mine.filter(k => !ours(k) && k !== 'diag:sent'), ...[...kept].filter(k => k !== BG)].sort();
      if (JSON.stringify(next) !== JSON.stringify(indexed)) await directory(next);
    }
    if (Object.keys(set).length) await area.set(set);
  });
  const reset = (area) => serial(async () => {
    const now = Date.now();
    await session()?.set({ 'diag:resetAt': now });
    resetAt = now;
    const keys = Object.keys((await snapshot(area, true)).got), drop = keys.filter(ours);
    if (drop.length) await area.remove(drop);
    if (!area.getKeys) await directory(keys.filter(k => !ours(k) && k !== 'diag:sent').sort());
  });
  // Share the writer's queue with worker startup, browser startup and installation.
  const watch = (C) => {
    C.runtime.onMessage?.addListener((m, sender, reply) => {
      if (m?.type !== 'glaze:diag-page') return;
      const { key, ctx, started, entries } = m;
      let url;
      try { url = new URL(sender.url); } catch { reply({ ok: false }); return; }
      const school = sender.tab && /^https?:$/.test(url.protocol);
      const extensionPage = { '/options.html': 'settings', '/popup.html': 'popup', '/settings/welcome.html': 'welcome', '/writer.html': 'writer',
        '/papers.html': 'papers', '/reader.html': 'reader', '/sharing/quick.html': 'quick', '/ai/local/host.html': 'offscreen', '/preview.html': 'preview' }[url.pathname];
      const context = name => school ? /^page:(ultra|canvas|moodle|other)$/.test(name) :
        !!extensionPage && name === extensionPage && sender.url.toLowerCase().startsWith(C.runtime.getURL('').toLowerCase());
      const allowed = context(ctx) && Array.isArray(entries) && entries.length > 0 && entries.length <= 100 && entries.every(e =>
        e && Number.isFinite(e.t) && context(e.c) && ['error', 'warn', 'info'].includes(e.l) && typeof e.m === 'string' && e.m.length <= 2000 &&
        (e.s === undefined || typeof e.s === 'string' && e.s.length <= 4000) && (e.n === undefined || Number.isSafeInteger(e.n) && e.n > 0) &&
        Object.keys(e).every(k => ['t', 'l', 'c', 'm', 's', 'n'].includes(k)));
      if (sender.id !== C.runtime.id || !allowed || !/^diag:p:[a-z2-7]{12}$/.test(key) || !Number.isFinite(started)) { reply({ ok: false }); return; }
      const record = { v: 1, ctx, started, entries };
      if (school) {
        record.origin = url.origin;
        record.route = route(url.pathname);
      }
      commit(C.storage.local, [], Date.now(), false, { key, record })
        .then(() => reply({ ok: true }), () => reply({ ok: false }));
      return true;
    });
    let pruning;
    const prune = () => pruning ||= commit(C.storage.local).catch(() => {}).finally(() => { pruning = null; });
    C.runtime.onStartup.addListener(prune);
    C.runtime.onInstalled.addListener(prune);
    if (!C.storage.local.getKeys) C.storage.onChanged?.addListener((changes, area) => {
      if (area === 'local' && Object.keys(changes).some(k => k.startsWith('diag:') && !ours(k) && k !== 'diag:sent' &&
        changes[k].newValue !== undefined && changes[k].oldValue === undefined)) commit(C.storage.local, [], Date.now(), true).catch(() => {});
    });
    // Worker wakes are frequent (Safari's every ~30 s of use): prune at a wake only where keys list cheaply.
    if (C.storage.local.getKeys || globalThis.indexedDB) prune();
  };
  const saveBackground = async (area, queue) => {
    const batch = queue.splice(0);
    try { await commit(area, batch); } catch (error) {
      queue.unshift(...batch);
      queue.splice(0, queue.length - MAX);
      throw error;
    }
  };
  return { commit, reset, watch, saveBackground };
})();
if (typeof module !== 'undefined') module.exports = GZ_DIAG_STORE;
