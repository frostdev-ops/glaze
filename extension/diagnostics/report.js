// A diagnostic report (docs/diagnostics.md; schema 1), built in the worker for Settings → About → Report a problem
// (settings/editor-report.js, background.js 'glaze:diag-report'). Settings asks twice: context (which school page the report
// is about: the page Settings is framed in, or else the school tab the student came from) and build. Everything here reads
// status, counts and sizes, never a secret or the student's text: what the store holds of those goes to redact.js as known
// strings, which the last pass replaces wherever they turn up. Then fit() keeps it ≤ 1 MiB: the oldest logs go first, then
// the page's outline. Classic script for the worker, loaded on demand; module.exports for node.
var GZ_DIAG_REPORT = globalThis.GZ_DIAG_REPORT || (() => {
  const R = typeof GZ_DIAG_REDACT !== 'undefined' ? GZ_DIAG_REDACT : require('./redact.js');
  const LIMIT = 1 << 20, SUMMARY = 4000, CONTACT = 120, FLUSH_WAIT = 1500, SAMPLE_WAIT = 1100;
  const COLLECT = ['technicalAndInteraction'];
  const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
  const str = (v) => (typeof v === 'string' ? v : '');
  const num = (v) => (Number.isFinite(v) ? v : undefined);
  const safe = async (f, fallback = null) => { try { return await f(); } catch { return fallback; } };
  const within = (p, ms) => Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => setTimeout(r, ms, null))]);
  const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
  const MODEL = /^(?:gpt-[0-9]+(?:\.[0-9]+)?(?:-(?:luna|terra|mini|nano|pro|chat|latest))*|o[134](?:-mini|-pro)?|on-device|lfm3-vl-2b-q4_k_m|mmproj-lfm3-vl-2b-f16|openai\/gpt-oss-(?:20|120)b)$/;
  const model = (v) => MODEL.test(str(v)) ? v : v ? 'custom' : '';
  const choice = (words) => { const allowed = new Set(words.split(' ')); return (v) => allowed.has(v) ? v : (v == null || v === '') ? undefined : 'other'; };
  const fields = (v, spec) => Object.fromEntries(Object.entries(spec).filter(([k]) => v?.[k] !== undefined).map(([k, read]) => [k, read(v[k])]));
  const bool = (v) => typeof v === 'boolean' ? v : undefined;
  const tierOf = (v) => v === 'auto' ? v : num(v);
  const featureNames = ['syllabus', 'completion', 'writing', 'ask'];
  const status = choice('ok auth quota denied timeout failed invalid cancelled pending error ready running completed account busy setup connect host network stale offline current installed updated refused paused permission disconnected connected connecting exited old-helper not-installed off replay hash signature changed provider-unavailable request-rejected invalid-response connection-lost');
  const task = choice('wording chat.compact syllabus.read writer.image writer.outline writer.cite writer.sources writer.decide writer.complete writer.requirements writer.review writer.feedback study.help agent.tools');
  const permission = choice('courses todo grades nav.read documents documents.read nav.items nav.layout agents network');


  // ---- glaze: version, browser, engine, system, how it was installed, language, time zone.
  const browserOf = (ua) => {
    const v = (re) => ua.match(re)?.[1];
    return v(/Edg\/(\d+)/) ? `Edge ${v(/Edg\/(\d+)/)}` : v(/Firefox\/(\d+)/) ? `Firefox ${v(/Firefox\/(\d+)/)}`
      : v(/Chrome\/(\d+)/) ? `Chrome ${v(/Chrome\/(\d+)/)}` : v(/Version\/([\d.]+).*Safari\//) ? `Safari ${v(/Version\/([\d.]+).*Safari\//)}` : 'Unknown';
  };
  const engineOf = (ua, scheme) => (scheme === 'moz-extension:' || /Firefox\//.test(ua) ? 'gecko' : scheme === 'safari-web-extension:' || !/Chrome\//.test(ua) ? 'webkit' : 'chromium');
  const osOf = async (ua, nav) => {
    const hi = await safe(() => within(nav?.userAgentData?.getHighEntropyValues?.(['platformVersion']), 500));
    const pv = str(hi?.platformVersion), platform = str(hi?.platform || nav?.userAgentData?.platform);
    if (pv && /mac/i.test(platform)) return `macOS ${pv.split('.').slice(0, 2).join('.')}`;
    if (pv && /win/i.test(platform)) return parseInt(pv, 10) >= 13 ? 'Windows 11' : 'Windows 10';
    const ios = ua.match(/(?:iPhone|iPad|iPod).*? OS (\d+)[_.](\d+)/);
    if (ios) return `iOS ${ios[1]}.${ios[2]}`;
    const android = ua.match(/Android (\d+(?:\.\d+)?)/);
    if (android) return `Android ${android[1]}`;
    if (pv && platform) return `${platform} ${pv}`;
    return /CrOS/.test(ua) ? 'ChromeOS' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Unknown';
  };
  // Store, unpacked or Safari's app. Chrome and Edge say by the manifest's update_url and the install type; Firefox by the
  // install type. Safari's two apps differ only in the Mac app's agent bridge, so agent access's link (storage.session
  // mcpLink) tells them apart once it has been on; iOS has only the App Store.
  const channelOf = async (c, ua, scheme) => {
    const self = await safe(() => within(c.management?.getSelf?.(), 500));
    if (self?.installType === 'development') return 'unpacked';
    if (scheme === 'safari-web-extension:') {
      if (/iPhone|iPad|iPod/.test(ua)) return 'safari-appstore';
      const link = (await safe(() => c.storage.session.get('mcpLink')))?.mcpLink?.state;
      return link === 'not-installed' ? 'safari-appstore' : ['connected', 'old-helper', 'exited', 'connecting'].includes(link) ? 'safari-dmg' : 'other';
    }
    if (scheme === 'moz-extension:') return self?.installType === 'normal' ? 'firefox-amo' : 'other';
    const update = str(c.runtime.getManifest().update_url);
    if (/edge\.microsoft\.com/.test(update) || (/Edg\//.test(ua) && self?.installType === 'normal' && !update.includes('google'))) return /Edg\//.test(ua) ? 'edge-store' : 'other';
    if (/google\.com/.test(update) || self?.installType === 'normal') return 'chrome-store';
    return update ? 'other' : 'unpacked';
  };
  const glaze = async (c, nav) => {
    const ua = str(nav?.userAgent), scheme = new URL(c.runtime.getURL('')).protocol;
    let timezone = '';
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* none */ }
    return {
      version: str(c.runtime.getManifest().version), browser: browserOf(ua), engine: engineOf(ua, scheme), os: await osOf(ua, nav),
      channel: await channelOf(c, ua, scheme), language: str(nav?.language || c.i18n?.getUILanguage?.()), timezone,
    };
  };

  // The GPU the browser names (WebGL's unmasked renderer where it gives it; Firefox's own RENDERER is already that), from a
  // 1x1 context given back at once.
  const gpu = (ua) => {
    let gl;
    try {
      const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : globalThis.document?.createElement('canvas');
      let webgl = 2;
      gl = canvas?.getContext('webgl2');
      if (!gl) { webgl = 1; gl = canvas?.getContext('webgl'); }
      if (!gl) return undefined;
      const info = /Firefox\//.test(ua) ? null : gl.getExtension('WEBGL_debug_renderer_info');
      return { webgl, renderer: str(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).slice(0, 200), vendor: str(gl.getParameter(info ? info.UNMASKED_VENDOR_WEBGL : gl.VENDOR)).slice(0, 100) };
    } catch { return undefined; } finally {
      try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* context already gone */ }
    }
  };

  // ---- environment: what Settings measured of the screen, and the device's memory, cores, GPU and storage.
  const environment = async (env, nav) => {
    const page = isObj(env) ? env : {};
    const n = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v * 100) / 100 : undefined);
    const est = await safe(() => within(nav?.storage?.estimate?.(), 1000));
    return {
      screen: isObj(page.screen) ? { w: n(page.screen.w, 1e5), h: n(page.screen.h, 1e5) } : undefined,
      viewport: isObj(page.viewport) ? { w: n(page.viewport.w, 1e5), h: n(page.viewport.h, 1e5) } : undefined,
      dpr: n(page.dpr, 16), scheme: ['dark', 'light'].includes(page.scheme) ? page.scheme : undefined,
      contrast: ['more', 'less', 'no-preference'].includes(page.contrast) ? page.contrast : undefined,
      reducedMotion: typeof page.reducedMotion === 'boolean' ? page.reducedMotion : undefined,
      memory: num(nav?.deviceMemory), cores: num(nav?.hardwareConcurrency), online: typeof nav?.onLine === 'boolean' ? nav.onLine : undefined,
      storage: est ? { usage: num(est.usage), quota: num(est.quota) } : undefined,
      gpu: gpu(str(nav?.userAgent)),
    };
  };

  // ---- the store, read once: every area's keys, and the values the sections count from.
  const keysOf = async (area) => (typeof area?.getKeys === 'function' ? area.getKeys() : Object.keys(await area.get(null)));
  // Key → its group: up to the first ':', '|' or space (what follows is an origin, a user or a course).
  const groups = new Set('ai aiCalls aiModelUpdates canvas moodle ultra diag draft todo notes notesIdx classes writerPaper writerPapers writerVersions writerSheet writerPresets rimeMemory rimeMaterial mcp mcpCalls mcpLink mcpDocSalt google driveSync gcal mods mod modAuthor shareOn shareRelay seenCourses seenGrades gradescope gpaTerms remind syllabus settingsAction landed courseLooks courses looks enabled preset presets colors look bg nav motion'.split(' '));
  const databases = new Set('glaze-docs glaze-media glaze-notes glaze-backup-staging glaze-ai glaze-sharing glaze-mcp glaze-mcp-settings'.split(' '));
  const prefixOf = (k) => {
    const p = k.split(/[:|\s]/, 1)[0];
    return groups.has(p) ? p : 'other';
  };
  const storage = async (c) => {
    const out = {};
    for (const name of ['local', 'sync', 'session']) {
      const area = c.storage?.[name];
      if (!area) continue;
      const keys = await safe(() => keysOf(area), []);
      const groups = {};
      for (const k of keys) (groups[prefixOf(k)] ||= []).push(k);
      const sized = {};
      const measure = typeof area.getBytesInUse === 'function';
      for (const [p, list] of Object.entries(groups)) {
        let size = measure ? await safe(() => area.getBytesInUse(list)) : null;
        if (!Number.isFinite(size)) {
          size = 0;
          for (let i = 0; i < list.length; i += 25) {
            const got = await safe(() => area.get(list.slice(i, i + 25)), {});
            for (const [k, v] of Object.entries(got || {})) size += new TextEncoder().encode(k).byteLength + bytes(v);
          }
        }
        sized[p] = { count: list.length, bytes: size };
      }
      const inUse = measure ? await safe(() => area.getBytesInUse(null)) : null;
      out[name] = { keys: keys.length, ...(Number.isFinite(inUse) && { bytes: inUse }), groups: sized };
    }
    const dbs = await safe(() => within(globalThis.indexedDB?.databases?.(), 1000));
    if (Array.isArray(dbs)) out.indexedDB = dbs.map((d) => str(d?.name)).filter((name) => databases.has(name)).sort();
    return out;
  };

  // Only schema-declared fields can contribute values. A short sidebar title is still student text.
  const settings = (raw) => {
    const spec = typeof GZ_SPEC !== 'undefined' ? GZ_SPEC : require('../content/defaults.js').GZ_SPEC;
    const countOnly = (v) => isObj(v) ? { '[other keys]': Object.keys(v).length }
      : Array.isArray(v) ? `[list, ${v.length} items]` : typeof v === 'string' ? `[text, ${v.length} chars]` : null;
    const field = (v, rule) => {
      if (isObj(rule) && isObj(v)) return group(v, rule);
      if (rule === 'bool' && typeof v === 'boolean') return v;
      if (Array.isArray(rule) && (rule.includes(v) || (typeof rule[0] === 'number' && Number.isFinite(v)))) return v;
      if (rule === 'hex' && /^#[0-9a-f]{6}$/i.test(str(v))) return v;
      return countOnly(v);
    };
    const group = (v, rules) => Object.fromEntries(Object.entries(rules).filter(([k]) => Object.hasOwn(v, k))
      .map(([k, [, rule]]) => [k, field(v[k], rule)]));
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (Object.hasOwn(spec, k) && isObj(v)) out[k] = group(v, spec[k]);
      else if (['enabled', 'footer'].includes(k) && typeof v === 'boolean') out[k] = v;
      else if (k === 'version' && Number.isFinite(v)) out[k] = v;
      else if (k === 'courses' && isObj(v)) out.courses = group(v, {
        names: [], colors: [], tinted: [], looks: [], harmonize: [null, 'bool'], tint: [null, 'bool'], strength: [null, [0, 100]],
      });
      else if (k === 'apiKey') out.apiKey = '[secret]';
      else if (['links', 'navItems', 'presets', 'courseLooks', 'colors', 'preset'].includes(k)) out[k] = countOnly(v);
    }
    return out;
  };

  // One IndexedDB store's record, or its count, without creating a database that isn't there.
  const idb = async (name, store, op, key) => {
    if (!globalThis.indexedDB) return null;
    // Opening an absent database starts an upgrade. Aborting that transaction leaves it absent.
    let timer;
    const read = new Promise((ok, no) => {
      const open = globalThis.indexedDB.open(name);
      open.onerror = () => no(open.error);
      open.onupgradeneeded = () => { open.transaction.abort(); ok(null); };
      open.onsuccess = () => {
        const db = open.result;
        try {
          if (!db.objectStoreNames.contains(store)) { db.close(); return ok(null); }
          const s = db.transaction(store, 'readonly').objectStore(store);
          const q = op === 'count' ? s.count() : op === 'all' ? s.getAll() : s.get(key);
          q.onsuccess = () => { db.close(); ok(q.result); };
          q.onerror = () => { db.close(); no(q.error); };
        } catch (e) { db.close(); no(e); }
      };
    });
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('database timeout')), 3000); });
    return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
  };

  // ---- features, and the known secrets and texts the redaction looks for.
  const PRESETS = ['openai', 'anthropic', 'gemini', 'openrouter', 'xai', 'mistral', 'groq', 'deepseek', 'device', 'apple', 'local'];
  const connId = (id) => (PRESETS.includes(id) ? id : 'custom');
  const hasCode = (m) => !!m?.hooks || ['tiles', 'rail', 'nav', 'background'].some((k) => [].concat(m?.ui?.[k] || []).some((x) => x?.file));
  const features = async (c, known) => {
    const local = c.storage.local;
    const keys = await safe(() => keysOf(local), []);
    const get = async (k) => (await safe(() => local.get(k), {}))?.[k];
    const count = (p) => keys.filter((k) => k.startsWith(p)).length;
    const secret = (...v) => { for (const x of v) if (typeof x === 'string' && x) known.secrets.push(x); };
    const text = (...v) => { for (const x of v) if (typeof x === 'string' && x) known.texts.push(x.slice(0, 200)); };
    const out = {};

    // AI: the switches and the models chosen, each connection by kind (a custom endpoint as custom), whether it has a key,
    // and the last calls' outcomes.
    const ai = await get('ai');
    const vault = await idb('glaze-ai', 'vault', 'get', 'connections');
    const conns = isObj(vault) ? Object.entries(vault) : [];
    for (const [id, v] of conns) if (isObj(v)) {
      secret(v.key, v.apiKey, v.token);
      if (v.base && connId(id) === 'custom') {
        secret(v.base);
        try { secret(new URL(v.base).host); } catch { /* malformed endpoint */ }
      }
    }
    const privateKeys = (await keysOf(local)).filter((k) => /^modChannelOwn:[a-z2-7]{16}$/.test(k));
    const privateLocal = await local.get(['diag:sent', 'google', 'driveSync', 'modAuthor', 'mcpInstance', ...privateKeys]);
    const { google, driveSync: drive, modAuthor: author } = privateLocal;
    secret(google?.sub, drive?.token, author?.d, author?.k);
    for (const entry of Array.isArray(privateLocal['diag:sent']) ? privateLocal['diag:sent'] : []) secret(entry?.token);
    const session = await c.storage.session?.get(['mcpDocSalt', 'googlePick']);
    secret(session?.mcpDocSalt, session?.googlePick?.state, session?.googlePick?.sub, privateLocal.mcpInstance);
    secret(await idb('glaze-mcp-settings', 'settings', 'get', 'mcpInstance'));
    const apps = await idb('glaze-mcp', 'apps', 'all');
    for (const app of Array.isArray(apps) ? apps : []) {
      if (/^[a-z2-7]{16}$/.test(str(app?.id))) secret(app.id);
      text(app?.exe, app?.name);
    }
    const sessions = await idb('glaze-sharing', 'sessions', 'all');
    const channelKeys = await idb('glaze-sharing', 'vault', 'all');
    for (const collection of [sessions, channelKeys, privateKeys.map((k) => privateLocal[k])]) {
      for (const entry of Array.isArray(collection) ? collection : []) {
        const st = entry?.st || entry;
        secret(st?.seed, st?.secret, st?.pub, st?.del, st?.key, st?.sid);
      }
    }
    known.complete = true;
    const use = (m) => (isObj(m) ? { use: connId(str(m.use)), model: model(m.model), ...(m.effort !== undefined && { effort: choice('none minimal low medium high')(m.effort) }) } : undefined);
    const calls = await get('aiCalls');
    out.ai = {
      on: ai?.on === true, mode: ai?.mode === 'advanced' ? 'advanced' : 'simple', features: fields(ai?.features, Object.fromEntries(featureNames.map((k) => [k, bool]))),
      model: use(ai?.model), models: isObj(ai?.models) ? Object.fromEntries(featureNames.filter((k) => isObj(ai.models[k])).map((k) => [k, use(ai.models[k])])) : {},
      memory: ai?.memory !== false, updates: ai?.updates !== false,
      connections: conns.map(([id, v]) => ({ id: connId(id), provider: connId(v?.provider), key: !!(v?.key || v?.apiKey),
        ...(v?.base && { endpoint: /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(v.base) ? 'this computer' : 'remote' }),
        ...(v?.model && { model: model(v.model) }), ...(v?.tier !== undefined && { tier: tierOf(v.tier) }) })),
      calls: (Array.isArray(calls) ? calls : []).slice(-10).map((r) => ({ ...fields(r, { task, feature: choice(featureNames.join(' ')), state: status, category: status, status: num, startedAt: num, ms: num, steps: num }),
        provider: connId(str(r?.provider)), model: model(r?.model) })),
    };
    // Rime: the update check, and what the model folder holds.
    const updates = await get('aiModelUpdates');
    const rime = { updates: isObj(updates) ? fields(updates, { checked: num, listed: num, result: status }) : null };
    await safe(async () => {
      const top = await (await globalThis.navigator?.storage?.getDirectory?.())?.getDirectoryHandle('glaze-models');
      if (!top) return;
      const models = [];
      for await (const [name, h] of top.entries()) {
        if (name === '~rime') rime.downloaded = true;
        if (h.kind !== 'directory' || models.length >= 10) continue;
        for await (const [tag, t] of h.entries()) {
          if (models.length >= 10) break;
          if (t.kind !== 'directory') continue;
          const ready = await safe(() => t.getFileHandle('ready').then(() => true), false);
          models.push({ id: model(name), tag: /^[a-f0-9]{16}-\d{1,12}$/.test(tag) ? tag : 'other', ready });
        }
      }
      rime.models = models;
    });
    const tier = conns.find(([id]) => id === 'local')?.[1]?.tier;
    if (tier !== undefined) rime.tier = tierOf(tier);
    out.rime = rime;
    // Google: connected or not, how, and each sync's state and last problem.
    const gcal = await get('gcal');
    text(google?.email, drive?.account, gcal?.owner);
    const calendarLast = (last) => isObj(last)
      ? Object.values(last).reduce((latest, at) => Number.isFinite(at) && (latest === undefined || at > latest) ? at : latest, undefined)
      : num(last);
    out.google = {
      connected: !!google, ...(google && { flow: choice('native chrome web')(google.flow) }),
      drive: isObj(drive) ? fields(drive, { on: bool, off: bool, last: num, problem: status, fails: num, busy: (v) => bool(v) ?? num(v) }) : null,
      calendar: isObj(gcal) ? { connected: !!gcal.cal, ...fields(gcal, { at: num, last: calendarLast, error: status }) } : null,
    };
    // Share sessions: how many, and the relay's host; their keys and delete tokens only as strings to look for.
    const { shareRelay } = await safe(() => c.storage.sync.get('shareRelay'), {}) || {};
    let relay = 'share.frostdev.io';
    try { if (shareRelay) relay = new URL(shareRelay).host; } catch { relay = '[text]'; }
    out.sharing = { on: (await get('shareOn')) === true, sessions: Array.isArray(sessions) ? sessions.length : 0, relay };
    // Mods: each one's id, version, switch, kind and permissions.
    const ids = await get('mods');
    const mods = [];
    for (const id of (Array.isArray(ids) ? ids : []).slice(0, 50)) {
      if (typeof id !== 'string' || !/^[a-z2-7]{16}$/.test(id)) continue;
      const rec = await get(`mod:${id}`);
      if (!isObj(rec)) continue;
      const perms = (Array.isArray(rec.manifest?.permissions) ? rec.manifest.permissions : []).map((p) => str(p?.id || p)).filter(Boolean);
      mods.push({ id, version: str(rec.version || rec.manifest?.version).match(/^\d{1,10}\.\d{1,10}\.\d{1,10}(?=$|[-+])/)?.[0] || 'other', enabled: rec.enabled !== false, kind: hasCode(rec.manifest) ? 'code' : 'declarative',
        source: choice('file code link gallery dev builder')(rec.source), permissions: perms.map(permission), granted: Object.keys(isObj(rec.grants) ? rec.grants : {}).filter((g) => rec.grants[g] === true).map(permission),
        ...(rec.dev && { dev: true }), ...(rec.blocked && { blocked: true }) });
    }
    out.mods = mods;
    // Agent access: on or off (both its switch and the consent the worker keeps), its link's state, and how many apps.
    const mcp = await get('mcp');
    const consent = await safe(() => idb('glaze-mcp-settings', 'settings', 'get', 'on'));
    const link = (await safe(() => c.storage.session.get('mcpLink'), {}))?.mcpLink;
    out.agents = { on: mcp?.on === true && consent === true, link: str(link?.state) ? status(link.state) : null,
      apps: (Array.isArray(apps) ? apps : []).filter((a) => isObj(a) && !(isObj(a.declined) && a.declined.pair !== undefined)).length };
    // Writer and the planner: how many of each, never what they say (their titles only as text to look for).
    const papers = await get('writerPapers');
    for (const p of Array.isArray(papers) ? papers : []) text(p?.title, p?.course);
    let tasks = 0, notes = 0, classes = 0;
    for (const k of keys.filter((k) => /^(todo|notesIdx|classes):/.test(k)).slice(0, 200)) {
      const v = await get(k);
      if (k.startsWith('todo:')) for (const t of Array.isArray(v?.tasks) ? v.tasks : []) { tasks++; text(t?.title); }
      if (k.startsWith('notesIdx:')) for (const n of Object.values(isObj(v?.notes) ? v.notes : {})) { notes++; text(n?.title, n?.folder, n?.course); }
      if (k.startsWith('classes:')) for (const cl of Array.isArray(v?.courses) ? v.courses : []) { classes++; text(cl?.name, cl?.code); }
    }
    // Histories migrated to glaze-docs are merged with their legacy rows by version id.
    const paperKeys = keys.filter((k) => k.startsWith('writerPaper:')).map((k) => k.slice('writerPaper:'.length));
    let versions = 0;
    for (const key of paperKeys) {
      const current = await idb('glaze-docs', 'files', 'get', 'v:' + key);
      const legacy = await get('writerVersions:' + key);
      const ids = new Set();
      for (const list of [current, legacy]) {
        if (Array.isArray(list)) for (const entry of list) if (typeof entry?.id === 'string') ids.add(entry.id);
      }
      versions += ids.size;
    }
    const sheets = Array.isArray(papers) ? papers.filter((p) => p?.kind === 'sheet').length : 0;
    out.writer = { papers: paperKeys.length, versions, sheets, drafts: count('draft:') - count('draft:pending:') };
    out.planner = { tasks, notes, classes, dashNotes: count('notes:'), gpaTerms: count('gpaTerms:'), reminders: count('remind:'), syllabi: count('syllabus:') };
    out.memory = { records: count('rimeMemory:'), material: count('rimeMaterial:') };
    // Course names Glaze has seen and the student's nicknames: only as text to look for.
    const seen = await get('seenCourses');
    for (const v of Object.values(isObj(seen) ? seen : {})) text(v?.name, v?.code);
    const gs = await get('gradescope');
    text(gs?.acct?.name);
    for (const v of Object.values(isObj(gs?.map) ? gs.map : {})) text(v?.name);
    const { courses } = await safe(() => c.storage.sync.get('courses'), {}) || {};
    for (const v of Object.values(isObj(courses?.names) ? courses.names : {})) text(v);
    return out;
  };

  // ---- sites, permissions, background.
  const webOrigin = (input) => {
    try { const url = new URL(input); return /^https?:$/.test(url.protocol) ? url.origin : ''; } catch { return ''; }
  };
  const matchPattern = (s) => {
    if (s === '<all_urls>' || s === '*://*/*') return s;
    const origin = webOrigin(s);
    if (!origin) return '';
    const path = new URL(s).pathname;
    return origin + (['/ultra', '/ultra/*'].includes(path) ? path : '/*');
  };
  const scriptId = (s) => {
    if (['gz-gcal', 'gz-notes-home', 'gz-pearson', 'gz-pearson-launch', 'gz-gradescope', 'gz-detect'].includes(s)) return s;
    const lms = /^(canvas:|moodle:|ultra:)/.exec(str(s))?.[0] || '';
    const origin = webOrigin(str(s).slice(lms.length));
    return origin ? lms + origin : 'other';
  };
  const sites = async (c) => {
    const got = await safe(() => c.storage.local.get(['canvas', 'moodle', 'ultra']), {}) || {};
    const list = (v) => (Array.isArray(v) ? v.map(webOrigin).filter(Boolean) : []);
    return { canvas: list(got.canvas), moodle: list(got.moodle), ultra: list(got.ultra) };
  };
  const permissions = async (c) => {
    const p = await safe(() => c.permissions.getAll(), {}) || {};
    return { permissions: p.permissions || [], origins: (p.origins || []).map(matchPattern).filter(Boolean), ...(p.data_collection && { data_collection: p.data_collection }) };
  };
  // The worker's features' state (GZ_DIAG.state), when any registered.
  const stateOf = (d) => { let s; try { s = d?.states?.(); } catch { s = null; } return isObj(s) && Object.keys(s).length ? { state: s } : {}; };
  const background = async (c, env) => {
    const scripts = await safe(() => c.scripting.getRegisteredContentScripts(), []) || [];
    const alarms = await safe(() => c.alarms.getAll(), []) || [];
    const wakes = num(await env.wakes);
    return {
      kind: env.kind || 'worker', uptime: Number.isFinite(env.started) ? Math.max(0, (env.now?.() ?? Date.now()) - env.started) : undefined,
      boot: num(env.boot), wakes,
      contentScripts: scripts.map((s) => ({ id: scriptId(s.id), matches: (s.matches || []).map(matchPattern).filter(Boolean) })),
      ...stateOf(globalThis.GZ_DIAG),
      alarms: alarms.map((a) => ({ name: str(a.name).startsWith('gz-rime:wake:') ? 'gz-rime:wake' : choice('gz-models:check gz-models:daily gz-models:start gz-rime:tick')(a.name), at: a.scheduledTime, ...(a.periodInMinutes && { every: a.periodInMinutes }) })),
    };
  };

  // ---- the page: which tab, and what's on it.
  // The school page a report is about: the page Settings is framed in, or, for Settings in its own tab, the school tab the
  // student opened it from, else the one they used last in that window.
  const contextTab = async (s, c, siteOf) => {
    const school = async (tab) => (tab && typeof tab.url === 'string' ? await safe(() => siteOf(tab)) : null);
    if (s.frameId > 0) return s.tab && (await school(s.tab)) ? s.tab : null;
    if (!Number.isInteger(s.tab?.windowId) || s.tab.windowId < 0) return null;
    const tabs = await safe(() => c.tabs.query({ windowId: s.tab.windowId }), []) || [];
    const found = [];
    for (const t of tabs) if (t.id !== s.tab?.id && await school(t)) found.push(t);
    return found.find((t) => t.id === s.tab?.openerTabId)
      || found.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0) || b.id - a.id)[0] || null;
  };
  // Exact names for the manifest's wildcard artwork, from the same catalogs that select the files on the page.
  const pageFiles = (loadable) => {
    const files = [...(loadable || [])], looks = globalThis.GZ_LX, pets = globalThis.GZ_PET_SPRITES;
    if (looks) {
      for (const id of looks.BUNDLED.keys()) files.push(looks.file(id));
      for (const [set, cursor] of Object.entries(looks.CURSORS)) {
        for (const kind of ['default', 'pointer']) {
          const base = 'assets/art/cursors/' + set + '/' + kind;
          files.push(base + '.png');
          if (cursor.svg) files.push(base + '.svg', base + '@2x.png');
        }
      }
    }
    if (pets) for (const id of ['study-buddy', ...Object.keys(pets.BUILTIN)]) {
      const { path, reactions } = pets.picture(id);
      files.push(path, reactions);
    }
    return files;
  };
  const page = async (c, tab, site, { outline, framed, loadable }) => {
    let u;
    try { u = new URL(tab.url); } catch { return null; }
    const out = { lms: site.kind, origin: u.origin, route: R.route(u.pathname), frame: framed ? 'embedded' : 'tab' };
    let target = { tabId: tab.id, allFrames: true };
    const execute = async details => {
      try { return await c.scripting.executeScript({ target, ...details }); }
      catch (error) {
        if (!target.allFrames) throw error;
        target = { tabId: tab.id, allFrames: false };
        return c.scripting.executeScript({ target, ...details });
      }
    };
    const ran = await safe(async () => {
      await execute({ files: ['diagnostics/page.js'] });
      // A second of animation frames in each frame on screen, read with the rest.
      const scope = { origin: site.origin, files: pageFiles(loadable) };
      const sampling = await safe(() => execute({ func: (scope) => location.origin === scope.origin ? globalThis.GZ_DIAG_PAGE?.sample?.(scope.files) ?? null : null, args: [scope] }), []);
      if ((Array.isArray(sampling) ? sampling : []).some((r) => r?.result === 'sampling')) await new Promise((r) => setTimeout(r, SAMPLE_WAIT));
      return execute({ func: (o, scope) => location.origin === scope.origin ? globalThis.GZ_DIAG_PAGE?.read(o, scope.files) ?? null : null, args: [outline === true, scope] });
    }, null);
    const results = (Array.isArray(ran) ? ran : []).filter((r) => isObj(r?.result));
    const top = results.find((r) => r.frameId === 0)?.result || results.find((r) => r.result.top)?.result;
    out.frames = results.length;
    if (top) {
      out.viewport = top.viewport; out.scheme = top.scheme;
      const merge = (field) => {
        const all = {};
        for (const r of results) for (const [k, n] of Object.entries(r.result.glaze?.[field] || {})) all[k] = (all[k] || 0) + n;
        return all;
      };
      out.glaze = { root: top.glaze?.root || [], marks: merge('marks'), parts: merge('parts'), frames: merge('frames') };
      if (top.state) out.state = top.state;
      if (isObj(top.perf)) out.perf = top.perf;
      const has = (v) => isObj(v) && Object.keys(v).length > 0;
      const framed = results.filter(r => r.result !== top && (has(r.result.state) || has(r.result.perf)));
      if (framed.length > 20) {
        // Preserve the feature evidence older reports kept when many frames also have performance data.
        const feature = r => Object.keys(r.result.state || {}).some(k => k !== 'scene');
        framed.sort((a, b) => Number(feature(b)) - Number(feature(a)));
        framed.length = 20;
      }
      if (framed.length) out.frameStates = framed.map(r => ({ frame: r.frameId,
        ...(has(r.result.state) && { state: r.result.state }), ...(has(r.result.perf) && { perf: r.result.perf }) }));
      if (outline && top.outline) { out.outline = top.outline; out.outlineNodes = top.outlineNodes; if (top.outlineCut) out.outlineCut = true; }
    } else out.unread = true;
    return out;
  };

  // The injected reader owns one sample per document. Another Settings tab may build a report at the same time.
  const pageReads = new Map();
  const readPage = async (c, tab, site, options) => {
    const read = (pageReads.get(tab.id) || Promise.resolve()).then(() => page(c, tab, site, options));
    const done = read.catch(() => {});
    pageReads.set(tab.id, done);
    try { return await read; } finally { if (pageReads.get(tab.id) === done) pageReads.delete(tab.id); }
  };

  // ---- logs: every open school tab and extension page writes what it holds now (C's 'glaze:diag-flush'), then the store.
  const contexts = new Set('background settings popup welcome writer papers reader quick offscreen preview page:canvas page:ultra page:moodle page:other'.split(' '));
  // A message and stack as C's capture kept them, Glaze's own file addresses as package paths; the last pass (redact.js)
  // still takes every known secret and student text, email, query and token out of them before anyone sees them.
  const local = (v, base, max) => str(v).slice(0, max).split(base).join('/');
  // Older captures could store a rendered value as the key or a browser exception as the reason.
  const storedNotice = (message) => {
    if (typeof GZ_I18N === 'undefined' && typeof importScripts === 'function') importScripts('../core/i18n.js');
    const words = typeof GZ_I18N !== 'undefined' ? GZ_I18N : require('../core/i18n.js');
    const known = key => /^\[text, [1-9]\d{0,8} chars\]$/.test(key) || words.knownKey(key);
    const body = message.slice('notice: '.length);
    if (words.noticeStatus(body)) return null;
    if (known(body)) return message; // A template can itself end in parentheses.
    const split = body.endsWith(')') ? body.lastIndexOf(' (') : -1;
    const key = split < 0 ? body : body.slice(0, split);
    if (words.noticeStatus(key)) return null;
    const reason = split < 0 ? '' : words.noticeReason(body.slice(split + 2, -1));
    return `notice: ${known(key) ? key : `[text, ${key.length} chars]`}${reason}`;
  };
  const logs = async (c, siteOf) => {
    const tabs = await safe(() => c.tabs.query({}), []) || [];
    const waits = [];
    for (const t of tabs) {
      if (!t?.url || !(await safe(() => siteOf(t)))) continue;
      // A broadcast can be acknowledged by a child before its owner writes a refusal.
      // Keep the broadcast for every listener and wait for the owner explicitly.
      const message = { type: 'glaze:diag-flush' };
      waits.push(within(c.tabs.sendMessage(t.id, message), FLUSH_WAIT),
        within(c.tabs.sendMessage(t.id, message, { frameId: 0 }), FLUSH_WAIT));
    }
    waits.push(within(c.runtime.sendMessage({ type: 'glaze:diag-flush' }), FLUSH_WAIT));
    if (typeof globalThis.GZ_DIAG?.flush === 'function') waits.push(within(globalThis.GZ_DIAG.flush(), FLUSH_WAIT));
    await Promise.all(waits);
    const keys = await safe(() => keysOf(c.storage.local), []);
    const diag = keys.filter((k) => k === 'diag:bg' || k.startsWith('diag:p:'));
    const got = diag.length ? await safe(() => c.storage.local.get(diag), {}) : {};
    const out = [];
    for (const [k, rec] of Object.entries(got || {})) {
      if (!isObj(rec) || !Array.isArray(rec.entries)) continue;
      const ctx = k === 'diag:bg' ? 'background' : str(rec.ctx) || 'other';
      for (const e of rec.entries) {
        if (!isObj(e) || !Number.isFinite(e.t) || !Number.isFinite(new Date(e.t).getTime())) continue;
        const base = c.runtime.getURL(''), message = local(e.m, base, 2000);
        const notice = message.startsWith('notice: '), stack = !notice && local(e.s, base, 4000);
        const safeMessage = notice ? storedNotice(message) : message;
        if (safeMessage === null) continue;
        const context = contexts.has(e.c) ? e.c : contexts.has(ctx) ? ctx : 'other';
        out.push({ t: e.t, l: ['error', 'warn', 'info'].includes(e.l) ? e.l : 'info', c: context, m: safeMessage,
          ...(stack && { s: stack }), ...(Number.isInteger(e.n) && e.n > 1 && { n: e.n }) });
      }
    }
    return out.sort((a, b) => a.t - b.t);
  };

  // ---- size: ≤ LIMIT as UTF-8 JSON. The oldest logs go first, then the outline's deepest levels, then the outline.
  const prune = (node, depth) => (Array.isArray(node) ? [node[0], node[1], node[2], node[3], depth <= 0 ? [] : (node[4] || []).map((k) => prune(k, depth - 1))] : node);
  const deepest = (node) => (Array.isArray(node) && node[4]?.length ? 1 + Math.max(...node[4].map(deepest)) : 0);
  const fit = (report, limit = LIMIT) => {
    const r = structuredClone(report);
    const s = r.sections || (r.sections = {});
    let size = bytes(r);
    if (size <= limit) return r;
    const trimmed = s.trimmed = {};
    if (Array.isArray(s.logs) && s.logs.length) {
      trimmed.logs = 0;
      let over = bytes(r) - limit, drop = 0;
      while (over > 0 && drop < s.logs.length) over -= bytes(s.logs[drop++]) + 1;
      s.logs = s.logs.slice(drop);
      trimmed.logs = drop;
      size = bytes(r);
      while (size > limit && s.logs.length) {
        s.logs.shift();
        trimmed.logs++;
        size = bytes(r);
      }
    }
    if (size > limit && s.page?.outline) {
      for (let d = deepest(s.page.outline) - 1; d >= 0 && size > limit; d--) {
        s.page.outline = prune(s.page.outline, d);
        trimmed.outline = `depth ${d}`;
        size = bytes(r);
      }
      if (size > limit) { delete s.page.outline; trimmed.outline = 'dropped'; size = bytes(r); }
    }
    // Last, whole sections, the largest first, never the header.
    while (size > limit) {
      const [name] = Object.entries(s).filter(([k]) => k !== 'trimmed' && !trimmed.sections?.includes(k)).sort((a, b) => bytes(b[1]) - bytes(a[1]))[0] || [];
      if (!name) break;
      s[name] = { trimmed: true };
      (trimmed.sections ||= []).push(name);
      size = bytes(r);
    }
    if (size > limit) throw new RangeError('Report exceeds size limit');
    return r;
  };

  const input = (v) => str(v).replace(/\r\n?/g, '\n').trim();
  const isFirefox = (c) => new URL(c.runtime.getURL('')).protocol === 'moz-extension:';
  // Settings' two asks. m: { op: 'context' } → { ok, tab, page: { lms, origin } | null, collect }; { op: 'build', summary,
  // contact, outline, tab, env } → { ok, report }. s: the sender (Settings: its own tab, or the frame that claimed its ticket).
  // env: { chrome, siteOf(tab) → { kind, origin } | null, started, kind, now?, navigator? }.
  const answer = async (m, s, env) => {
    const c = env.chrome, nav = env.navigator || globalThis.navigator, siteOf = env.siteOf;
    if (m?.op === 'context') {
      const tab = await contextTab(s, c, siteOf);
      const site = tab ? await safe(() => siteOf(tab)) : null;
      const collect = !isFirefox(c) || !!(await safe(() => c.permissions.contains({ data_collection: COLLECT }), false));
      return { ok: true, tab: site ? tab.id : null, page: site ? { lms: site.kind, origin: site.origin } : null, collect };
    }
    if (m?.op !== 'build') return { ok: false, error: 'op' };
    const summary = input(m.summary), contact = input(m.contact);
    if (summary.length > 2 * SUMMARY || contact.length > CONTACT) return { ok: false, error: 'length' };
    if (!summary) return { ok: false, error: 'summary' };
    // The tab Settings named, only when it is the one context gives now.
    let tab = null;
    if (Number.isInteger(m.tab)) {
      const now = await contextTab(s, c, siteOf);
      if (now?.id === m.tab) tab = now;
    }
    const site = tab ? await safe(() => siteOf(tab)) : null;
    const known = { secrets: [], texts: [] };
    const sections = {};
    const run = async (name, f) => { sections[name] = await safe(f, { error: 'unread' }); };
    await run('environment', () => environment(m.env, nav));
    await run('permissions', () => permissions(c));
    await run('sites', () => sites(c));
    try {
      const all = await c.storage.sync.get(null);
      R.secretsIn(all, null, known.secrets);
      sections.settings = settings(all);
    } catch { return { ok: false, error: 'redaction' }; }
    await run('features', () => features(c, known));
    if (!known.complete) return { ok: false, error: 'redaction' };
    await run('storage', () => storage(c));
    await run('background', () => background(c, env));
    if (tab && site && (!m.origin || site.origin === m.origin)) await run('page', () => readPage(c, tab, site, { loadable: env.loadable, outline: m.outline === true && m.origin === site.origin, framed: s.frameId > 0 }));
    await run('logs', () => logs(c, siteOf));
    const report = { schema: 1, summary, contact, created: new Date(env.now?.() ?? Date.now()).toISOString(), glaze: await glaze(c, nav), sections };
    const clean = R.report(report, known, { schemaKeys: true });
    clean.summary = clean.summary.slice(0, SUMMARY);
    return { ok: true, report: fit(clean) };
  };

  return { LIMIT, COLLECT, answer, fit, bytes, contextTab, prefixOf, browserOf, engineOf };
})();
if (typeof module !== 'undefined') module.exports = GZ_DIAG_REPORT;
