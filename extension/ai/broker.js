// The AI harness's broker (docs/ai-harness.md), in the worker: the one place a model is asked, and the only one that holds
// the connections (a provider's key, an endpoint's address and key). A feature asks over a runtime port named 'glaze:ai'
// (background/background.js checks who opened it: Glaze's own pages, or Glaze in a frame of a site it runs on, never a quiz's page).
//   page → { id, op: 'run', feature, task, input }  { id, op: 'cancel' }  { id, op: 'status', feature }
//          { id, op: 'confirm', confirmId, approve }  { id, op: 'warm', feature, task, input }  { id, op: 'count', feature, task, input }
//   worker → the run's events, each { id, type, … } (ai/loop.js: thinking, text_delta, says, note, step_start, step,
//          pending, usage, reply), then { id, type: 'end', output?, pending?, steps?, meta } or { id, type: 'error', error,
//          reference?, status? }. status → { id, type: 'status', on, allowed, ready?, why?, provider?, caps?, to? }. confirm →
//          { id, type: 'confirmed', result } | { id, type: 'declined' } | { id, type: 'error', error, note }. warm → { id,
//          type: 'warmed', ok }: a task with warm: true has its first request built as a run's would be and the provider
//          readies a session for its instructions (ai/providers.js warm), admitted as a run is; nothing is asked of the
//          model, counted or recorded.
// A run is checked here before anything is sent: Glaze and AI on, the feature allowed (ai/settings.js), the task known,
// a model chosen for the feature (its own, else the overall one: ai/settings.js resolve) on a connection whose settings
// are clean, the model one its catalog lists (ai/models.js select; unverified when no list could be had), what the task needs within what the provider and catalog say, the browser holding the connection's
// host, the input within LIMIT, one run at a time for a tab's feature and LIMIT.perMinute of them (a task's rate may say
// otherwise: its own perMinute, and supersede, where a new run of it cancels the one in flight). Every request goes out
// through a fetch pinned to the connection's host and to the generation it was admitted on: a connection changed mid-run
// sends nothing more ('changed'). A closed port cancels its runs and drops what waits for a confirm (keep the port open while
// a run is in flight: its state dies with the worker). A page is told codes, never a provider's words, an address or a key.
// A run takes the effort the student set for its model when the model takes it (ai/models.js efforts), else its task's
// own, and in Advanced the feature's tuning (ai/settings.js tuning). Each run leaves one row in storage.local aiCalls
// (ai/failure.js record: the last 40, metadata only; provider: the connection's id, the on-device model's provider on
// this device), one refused before admission too when its provider can be named; a supersede task's runs share one row a minute per tab and feature, with
// their count. The sender check (env.allowed) may refuse one message with a code (the writer's 'attempt', or 'timeout' past
// LIMIT.sender) instead of the whole port. A port's messages are taken in the order sent.
// A connection's catalog is kept for LIMIT.listed per generation, and a changed connection drops it and the providers'
// warm sessions (release).
// Settings (options.html, its top frame) keeps the connections with 'glaze:ai-config' (config below). An older Settings'
// store is read as ai/settings.js migrate gives it, and written back so before Settings changes a connection (upgrade).
// Classic script: the worker imports it on first use; module.exports for node.
var GZ_AI_BROKER = globalThis.GZ_AI_BROKER || (() => {
  const R = () => (typeof GZ_AI_REQUEST !== 'undefined' ? GZ_AI_REQUEST : require('./request.js'));
  const P = () => (typeof GZ_AI_PROVIDERS !== 'undefined' ? GZ_AI_PROVIDERS : require('./providers.js'));
  const T = () => (typeof GZ_AI_TASKS !== 'undefined' ? GZ_AI_TASKS : require('./task.js'));
  const A = () => (typeof GZ_AI_SETTINGS !== 'undefined' ? GZ_AI_SETTINGS : require('./settings.js'));
  const F = () => (typeof GZ_AI_FAILURE !== 'undefined' ? GZ_AI_FAILURE : require('./failure.js'));
  const E = () => (typeof GZ_AI_ENDPOINT !== 'undefined' ? GZ_AI_ENDPOINT : require('./endpoint.js'));
  const M = () => (typeof GZ_AI_MODELS !== 'undefined' ? GZ_AI_MODELS : require('./models.js'));
  const L = () => (typeof GZ_AI_LOOP !== 'undefined' ? GZ_AI_LOOP : require('./loop.js'));
  const V = () => (typeof GZ_AI_VISUAL_CACHE !== 'undefined' ? GZ_AI_VISUAL_CACHE : require('./visual-cache.js'));
  // message: a run's input as JSON (characters); perMinute: runs a tab's feature may start in a minute; all: every tab's;
  // test, catalog: how long Settings' Test and a run's catalog lookup may take; sender: a message's sender check.
  // rated: every tab's runs of tasks with their own rate; listed: how long a connection's catalog is kept for its runs;
  // keepalive: the longest silent gap between port messages while Chrome's local model is working.
  const LIMIT = { message: 16 << 20, perMinute: 6, all: 30, rated: 240, test: 20000, catalog: 8000, sender: 5000, listed: 3600000, unlisted: 60000, keepalive: 20000 };
  const FEATURE = /^[a-z][a-z0-9-]{0,31}$/;
  const CALLS = 'aiCalls';
  const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

  // ---- the connections ------------------------------------------------------------------------------------------------
  // The worker's own IndexedDB (glaze-ai, store vault): no page's script can read it, unlike storage.local, and it is in no
  // Back up file. 'connections': { [id]: { provider, generation, …its settings } }; 'models:…': kept catalogs.
  const vault = (idb = globalThis.indexedDB) => {
    let db = null;
    const open = () => (db ||= new Promise((resolve, reject) => {
      const r = idb.open('glaze-ai', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames?.contains?.('vault')) r.result.createObjectStore('vault'); };
      r.onerror = () => reject(r.error);
      r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); db = null; }; resolve(r.result); };
    }).catch((e) => { db = null; throw e; }));
    const tx = async (mode, f) => {
      const t = (await open()).transaction('vault', mode), r = f(t.objectStore('vault'));
      let value;
      r.onsuccess = () => { value = r.result; };
      await new Promise((resolve, reject) => { t.oncomplete = resolve; t.onerror = t.onabort = () => reject(t.error); });
      return value;
    };
    return { get: (k) => tx('readonly', (s) => s.get(k)), set: (k, v) => tx('readwrite', (s) => s.put(v, k)).then(() => true, () => false), remove: (k) => tx('readwrite', (s) => s.delete(k)).then(() => true, () => false) };
  };
  const CONNECTIONS = 'connections';
  const stored = async (env) => { const v = await env.vault.get(CONNECTIONS); return isObj(v) ? v : {}; };
  // The connections, and the settings with them, as ai/settings.js migrate reads an older Settings' store.
  const connections = async (env) => A().migrate(undefined, await stored(env)).connections;
  const view = async (env) => { const [raw, all] = await Promise.all([env.settings(), stored(env)]); const m = A().migrate(raw, all); return { s: m.settings, all: m.connections }; };
  // Outline has its own consent switch, but always uses Feedback's connection, model, effort and tuning.
  const opted = (s, m) => ['writer.outline', 'writer.sources'].includes(m.task) ? m.feature === 'writing' && s[m.task === 'writer.outline' ? 'outline' : 'sources'] === true : s.features[m.feature] === true;
  // A stored connection, usable: → { id, p, cfg, generation } or null. An endpoint's name is Settings' alone.
  const usable = (id, rec) => {
    const p = isObj(rec) && A().PROVIDERS.includes(rec.provider) ? P().get(rec.provider) : null;
    const { provider: _, name: __, ...raw } = isObj(rec) ? rec : {};
    const cfg = p && p.config(raw);
    return cfg ? { id, p, cfg, generation: rec.generation } : null;
  };
  // The connection a feature runs on with its model (ai/settings.js resolve) and, in Advanced, the context its tuning
  // gives: → { id, p, cfg, generation, sel, tune, kept? } or null.
  const using = async (s, feature, all) => {
    const sel = A().resolve(s, feature);
    if (!sel || !E().ID.test(sel.use)) return null;
    const conn = await connection(sel.use, all);
    if (conn?.p.id === 'openai' && !sel.model) return null;
    const tune = A().tuning(s, feature);
    const cfg = conn && conn.p.config({ ...conn.cfg, ...(conn.p.id === 'openai' && { model: sel.model }), ...(tune.context && { context: tune.context }) });
    return cfg ? { ...conn, cfg, sel, tune } : null;
  };
  // A connection by its id: On this device resolved (onDevice), Glaze's own model ('local') kept or not, any other as kept.
  const connection = async (id, all) => (id === 'device' ? onDevice(all) : id === 'local' ? usable('local', all.local || { provider: 'local' }) : usable(id, all[id]));
  // A row's provider: an endpoint's connection id ('openrouter', one the student added), or the provider of a model on this
  // computer.
  const shown = (use) => (use.p.id === 'openai' ? use.id : use.p.id);
  // What the student set that a run's requests take (ai/task.js over): the effort when the model takes it (takes:
  // ai/models.js efforts), and in Advanced the feature's temperature, output and timeout.
  const over = (use, takes = []) => ({ ...(use.sel.effort && takes.includes(use.sel.effort) && { effort: use.sel.effort }),
    ...Object.fromEntries(['temperature', 'maxTokens', 'timeoutMs'].filter((k) => use.tune[k] !== undefined).map((k) => [k, use.tune[k]])) });
  // "On this device" (Settings' 'device' connection) is one choice: Apple Intelligence where Safari offers it, unless this
  // Mac can't run it (off, too old a macOS, no Apple silicon) and the browser's own model can; else the browser's model.
  const onDevice = async (all) => {
    const dev = usable('device', all.device || { provider: 'device' });
    const mac = A().PROVIDERS.includes('apple') && usable('apple', all.apple || { provider: 'apple', model: 'on-device' });
    if (!mac) return dev;
    // Kept under Settings' id (a change to it reaches runs on either); its own generation keeps the catalogs apart.
    const apple = { ...mac, id: 'device', generation: `apple:${mac.generation || ''}`, kept: { device: all.device?.generation, apple: mac.generation } };
    const st = await mac.p.status(mac.cfg, {}).catch(() => ({ state: 'unavailable' }));
    if (st.state !== 'unavailable' || !['off', 'os', 'device'].includes(st.reason) || !dev) return apple;
    return (await dev.p.status(dev.cfg, {}).catch(() => ({ state: 'unavailable' }))).state === 'unavailable' ? apple : dev;
  };
  // The provider a run would go to, named from the stored connection alone (nothing asked of it); '' when there is none.
  // On this device is Settings' one choice, whichever model it resolves to.
  const named = async (env, feature) => {
    try {
      const { s, all } = await view(env), sel = A().resolve(s, feature), use = sel && sel.use !== 'device' && await connection(sel.use, all);
      return sel?.use === 'device' ? 'device' : use ? shown(use) : '';
    } catch { return ''; }
  };
  // Whether the browser holds the connection's host (a provider that goes nowhere holds none).
  const reaches = async (env, { p, cfg }) => !p.origin || !!await env.reach(p.origin(cfg).replace(/\*$/, ''));
  // The connection's host only, and only while the connection is the one admitted: a request anywhere else, or after the
  // address or key changed, is refused before it is made.
  // A connection On this device resolved to Apple is held by both stored records it came from (use.kept).
  const unchanged = async (env, use, signal) => {
    const all = await F().wait(() => connections(env), signal);
    if (Object.entries(use.kept || { [use.id]: use.generation }).some(([id, g]) => all[id]?.generation !== g)) throw R().error('changed');
  };
  const pinned = (env, use) => async (url, init) => {
    let u;
    try { u = new URL(url); } catch { throw new TypeError('address'); }
    if (!use.p.origin || u.origin !== new URL(use.cfg.base).origin) throw new TypeError('host');
    await unchanged(env, use, init?.signal);
    const response = await F().wait(() => env.fetch(url, init), init?.signal);
    try { await unchanged(env, use, init?.signal); } catch (e) { response.body?.cancel?.().catch(() => {}); throw e; }
    return response;
  };
  const cache = (env) => ({ get: (k) => env.vault.get(k), set: (k, v) => env.vault.set(k, v) });
  // The connection's catalog, if one can be had quickly; null otherwise (the model is then unverified). Kept per vault (the
  // worker's one) and connection generation for LIMIT.listed, so a run asks for it once an hour, not every time; one that
  // failed or timed out only for LIMIT.unlisted, so one slow answer doesn't leave the model unverified for the hour.
  const listed = new WeakMap(); // env.vault → Map(`${id}|${generation}` → { at, list })
  const unlist = (env, id) => { for (const k of listed.get(env.vault)?.keys() || []) if (k.startsWith(`${id}|`)) listed.get(env.vault).delete(k); };
  // fresh: read it again whatever is kept (Glaze's own model for a task that may carry pictures, below).
  const catalog = async (env, use, signal, now = Date.now(), fresh = false) => {
    if (!use.p.catalog) return null;
    if (!listed.has(env.vault)) listed.set(env.vault, new Map());
    const kept = listed.get(env.vault), k = `${use.id}|${use.generation || ''}`, was = kept.get(k);
    if (!fresh && was && now - was.at < (was.failed ? LIMIT.unlisted : LIMIT.listed)) return was.list;
    const t = F().deadline(LIMIT.catalog), s = F().anySignal([signal, t.signal]);
    let list, failed = false;
    try { list = await F().wait(() => use.p.catalog(use.cfg, { fetch: pinned(env, use), cache: cache(env), signal: s.signal }), s.signal); failed = list?.source === 'cache'; } catch { list = null; failed = true; } finally { t.done(); s.done(); }
    // No selected local text model yet: a download or a recovered store read must be discovered on the next run.
    if (!signal?.aborted && (use.p.id !== 'local' || list?.models.some((m) => typeof m.weights === 'string'))) {
      kept.set(k, { at: now, list, ...(failed && { failed }) }); if (kept.size > 16) kept.delete(kept.keys().next().value);
    } else if (use.p.id === 'local') kept.delete(k);
    return list;
  };

  // The cfg a task runs with on a connection, given its catalog: → { chosen (M().select's), cfg }. Glaze's own model: the
  // window of the text model its catalog chose, which then runs the text requests (weights); a task that only reads pictures
  // plans for the picture model's. Advanced's context replaces the window, but never past that model's own (a Glaze-tuned
  // model's chosen size or 64K default; a stock one's 16,000, which its caps hold anyway). Throws as select does, or 'pictures'/'assets'.
  const sized = (use, list, task) => {
    const pics = task.caps?.images === true;
    const chosen = M().select(use.cfg.model, list, { tools: !!task.tools, images: pics });
    const known = list?.models.find((x) => x.id === chosen.model), planned = (pics && known?.pictures?.context?.inputLimit) || chosen.caps.context;
    if (use.p.id === 'local' && (pics ? !known?.pictures?.context?.inputLimit : typeof known?.weights !== 'string')) {
      throw F().modelFailure({ category: 'provider-unavailable', reason: pics ? 'pictures' : 'assets' });
    }
    const ceiling = use.p.id === 'local' ? (pics ? known.pictures.context : known.context)?.window : undefined;
    const context = use.cfg.context ? (Number.isSafeInteger(ceiling) && ceiling > 0 ? Math.min(use.cfg.context, ceiling) : use.cfg.context) : planned;
    const cfg = { ...use.cfg, ...(context && { context }), ...(chosen.caps.images !== undefined && use.cfg.images === undefined && { images: chosen.caps.images }),
      ...(typeof known?.weights === 'string' && { weights: known.weights }),
      ...(use.p.id === 'local' && { ...(use.sel.effort !== undefined && { effort: use.sel.effort }), ...(typeof known?.reasoning === 'boolean' && { reasoning: known.reasoning }) }) };
    return { chosen, cfg };
  };
  // Ask's earlier capability check can precede a model change or use a different catalog. Memory-bearing requests must
  // match the final pinned weights before the provider counts, warms or runs them. Other requests keep their own path.
  const memoryReady = async (use, cfg, input) => {
    if (use.p.id !== 'local' || (input?.recall === undefined && !(Array.isArray(input?.tools) && input.tools.some((name) => typeof name === 'string' && name.startsWith('memory_'))))) return;
    let version;
    try { version = await use.p.memoryVersion?.(cfg); } catch { /* unavailable is not a supported capability */ }
    if (version !== 1) throw R().error('caps');
  };

  // ---- limits shared by every port ------------------------------------------------------------------------------------
  const inflight = new Map(); // `${who}|${feature}` (a supersede task: `…|${task}`) → AbortController
  const runs = new Map(); // Current slots by shipped feature, bounded independently of tabs and untrusted messages.
  const endRun = (control) => {
    if (!control || inflight.get(control.key) !== control) return;
    inflight.delete(control.key);
    if (!runs.has(control.feature)) return;
    const left = runs.get(control.feature) - 1;
    if (left) runs.set(control.feature, left); else runs.delete(control.feature);
  };
  const admitted = new Map(); // controller → the connection admitted for a run or confirmation
  // A connection changed or removed: its runs end ('changed'), its kept catalog goes, and so do the providers' warm sessions.
  const revoke = (id, env) => {
    for (const [control, use] of admitted) if (use.id === id || Object.hasOwn(use.kept || {}, id)) control.abort(R().error('changed'));
    if (env) unlist(env, id);
    for (const name of P().list()) { try { P().get(name).release?.(); } catch { /* its own */ } }
  };
  const starts = new Map(); // the same key, and '' for all ('|rated' for tasks with their own rate) → start times in the last minute
  const often = (key, now, max = LIMIT.perMinute, all = '') => {
    const recent = (k) => { const l = (starts.get(k) || []).filter((t) => now - t < 60000); starts.set(k, l); return l; };
    if (recent(key).length >= max || recent(all).length >= (all ? LIMIT.rated : LIMIT.all)) return true;
    starts.get(key).push(now); starts.get(all).push(now);
    return false;
  };
  // A supersede task's call record: one row a minute per tab and feature, `${who}|${feature}` → the row.
  const tallies = new Map();
  const tally = async (env, key, row, failed) => {
    for (const [k, t] of tallies) if (row.startedAt - t.startedAt >= 60000) tallies.delete(k);
    let t = tallies.get(key);
    if (!t) tallies.set(key, t = { id: F().reference(), feature: row.feature, startedAt: row.startedAt, count: 0, ms: 0 });
    const was = t.id;
    t.count++; t.ms += row.ms;
    for (const k of ['reason', 'context', 'tokens', 'actual', 'limit', 'phase']) delete t[k];
    Object.assign(t, F().diagnostic(row));
    Object.assign(t, { task: row.task, provider: row.provider, model: row.model, state: row.state, category: row.category, status: row.status, ...(failed && { id: row.id }) });
    if (row.usage) t.usage = { input: (t.usage?.input || 0) + (row.usage.input || 0), output: (t.usage?.output || 0) + (row.usage.output || 0) };
    await F().record(env.local, CALLS, { ...t }, was !== t.id ? was : undefined);
  };

  // ---- a port ---------------------------------------------------------------------------------------------------------
  // env: { allowed({ op, feature }) (a promise of true, false or a code: background/background.js's sender check; false closes the
  // port, a code refuses only that message), who (the sender's tab), settings() (storage.local ai),
  // enabled() (Glaze's switch), vault (get, set, remove), local (storage.local: get, set; the call record), reach(url),
  // fetch, task(id), tools?, now? }.
  const connect = (port, env) => {
    const mine = new Map(); // run id → AbortController
    const confirms = new Map(); // parked calls (ai/loop.js), for this port only
    let closed = false;
    ports++;
    const close = () => { if (closed) return; closed = true; ports--; for (const c of mine.values()) c.abort(new DOMException('Closed', 'AbortError')); mine.clear(); confirms.clear(); };
    const post = (m) => { if (closed) return; try { port.postMessage(m); } catch { close(); } };
    // A model on this computer can be silent past Chrome's 30-second worker idle cutoff (the Prompt API's, and Glaze's own
    // engine reading a long prompt). An open port alone does not keep it alive (Chrome 114+); messages do. Keep only an
    // admitted run on a model that downloads to this computer (a provider with prepare: device, local) alive, within its
    // existing task deadline.
    const keepAlive = (id, signal) => {
      let timer;
      const stop = () => { clearTimeout(timer); signal.removeEventListener('abort', stop); };
      const tick = () => {
        if (closed || signal.aborted) return stop();
        post({ id, type: 'keepalive' });
        if (!closed && !signal.aborted) timer = setTimeout(tick, LIMIT.keepalive);
      };
      if (!signal.aborted && !closed) { signal.addEventListener('abort', stop, { once: true }); timer = setTimeout(tick, LIMIT.keepalive); }
      return stop;
    };
    const allowed = (what = {}) => Promise.resolve().then(() => typeof env.allowed === 'function' ? env.allowed(what) : env.allowed)
      .then((ok) => (ok === true || (typeof ok === 'string' && R().CODES.includes(ok)) ? ok : false), () => false);
    // The sender check within LIMIT.sender: one that never settles refuses its message as a timeout instead of holding
    // every later message on the port.
    const bounded = (what) => { let t; return Promise.race([allowed(what), new Promise((r) => { t = setTimeout(r, LIMIT.sender, 'timeout'); })]).finally(() => clearTimeout(t)); };
    const forget = (id) => {
      for (const [key, parked] of confirms) if (id === undefined || parked.runId === id) { confirms.delete(key); if (confirms.current === key) confirms.current = null; }
    };
    port.onDisconnect.addListener(close);
    // One message at a time through the sender check and the task's lookup, so a run sent after another starts after it (a
    // supersede task's newer run is the one that stays); the runs themselves go on together.
    let order = Promise.resolve();
    port.onMessage.addListener((m) => {
      const feature = isObj(m) ? (m.op === 'confirm' ? confirms.get(m.confirmId)?.feature : m.feature) : undefined;
      const what = { op: isObj(m) && typeof m.op === 'string' ? m.op : '', ...(typeof feature === 'string' && { feature }) };
      order = order.then(() => bounded(what)).then(async (ok) => {
        if (!ok) { close(); try { port.disconnect(); } catch { /* gone */ } return; }
        if (closed) return;
        const id = Number.isSafeInteger(m?.id) ? m.id : null;
        if (ok !== true && m?.op !== 'cancel') {
          if (m?.op === 'status' && id !== null && ok !== 'timeout') return post({ id, type: 'status', ...recordStatus(m, { on: (await statusNow(m, env)).on, allowed: false, why: ok }) });
          if (m?.op === 'run' && id !== null && typeof m.feature === 'string' && FEATURE.test(m.feature) && typeof m.task === 'string' && T().ID.test(m.task)) {
            const def = await Promise.resolve().then(() => env.task(m.task)).catch(() => null);
            unrun(m, def, { id: F().reference(), task: m.task, feature: m.feature, startedAt: (env.now || Date.now)(), state: ok, ms: 0 }).catch(() => {});
          }
          return post({ id, type: 'error', error: ok });
        }
        const def = m?.op === 'run' && typeof m.task === 'string' ? await Promise.resolve().then(() => env.task(m.task)).catch(() => null) : undefined;
        if (!closed) handle(m, def).catch(() => post({ id, type: 'error', error: 'failed' }));
      }).catch(() => {});
    });
    // A run refused before admission leaves a row too, when its provider can be named: without one, Activity showed
    // nothing of a frame whose runs never started (Safari, 2026-10-27).
    const unrun = async (m, def, row) => {
      row.provider ||= await named(env, m.feature);
      if (!row.provider || !env.local) return;
      await (def?.id === m.task && def.rate?.supersede ? tally(env, `${env.who}|${m.feature}|${m.task}`, row, false) : F().record(env.local, CALLS, row));
    };
    const handle = async (m, def) => {
      if (!isObj(m) || !Number.isSafeInteger(m.id) || m.id < 0) return post({ id: null, type: 'error', error: 'request' });
      // A cancelled run gives up its place at once: a run sent right after the cancel is not refused busy.
      if (m.op === 'cancel') { const c = mine.get(m.id); c?.abort(new DOMException('Cancelled', 'AbortError')); endRun(c); forget(m.id); return; }
      if (m.op === 'status') return post({ id: m.id, type: 'status', ...await status(m, env) });
      if (m.op === 'run') return run(m, def);
      if (m.op === 'confirm') return confirm(m);
      if (m.op === 'warm') return warmUp(m);
      if (m.op === 'count') return countUp(m);
      post({ id: m.id, type: 'error', error: 'request' });
    };
    const warmUp = async (m) => {
      const done = (ok) => post({ id: m.id, type: 'warmed', ok });
      if (mine.has(m.id) || typeof m.feature !== 'string' || !FEATURE.test(m.feature) || typeof m.task !== 'string' || !T().ID.test(m.task)
        || Object.keys(m).some((k) => !['id', 'op', 'feature', 'task', 'input'].includes(k))) return post({ id: m.id, type: 'error', error: 'request' });
      let size;
      try { size = JSON.stringify(m.input ?? null).length; } catch { return done(false); }
      if (size > LIMIT.message) return done(false);
      const control = new AbortController(), deadline = F().deadline(LIMIT.catalog), both = F().anySignal([control.signal, deadline.signal]);
      mine.set(m.id, control);
      try {
        const { task, use } = await F().wait(() => admit(m), both.signal);
        if (task.warm !== true || typeof use.p.warm !== 'function') return done(false);
        // A connection changed while it reads the catalog ends it (revoke), as it ends a run.
        admitted.set(control, use);
        // Built as the run's would be: for the window and model its catalog gives (sized).
        const { cfg } = sized(use, await catalog(env, use, both.signal, (env.now || Date.now)()), task);
        await memoryReady(use, cfg, m.input);
        const req = T().prepare(task, m.input, { provider: use.p, cfg, over: over(use) });
        done(!!req && !both.signal.aborted && await P().warm(use.p, req, cfg, { signal: both.signal }));
      } catch { done(false); } finally { mine.delete(m.id); admitted.delete(control); deadline.done(); both.done(); }
    };
    // count: a run's request as it would go (built for the window and model its catalog gives), measured before it is sent:
    // → { id, type: 'end', used (its prompt tokens: the provider's count, else the estimate), exact, window (the context the
    // provider runs with), reserve (the answer's max tokens) }, or { id, type: 'end' } when it can't be measured.
    const countUp = async (m) => {
      const done = (r) => post({ id: m.id, type: 'end', ...(r || {}) });
      if (mine.has(m.id) || typeof m.feature !== 'string' || !FEATURE.test(m.feature) || typeof m.task !== 'string' || !T().ID.test(m.task)
        || Object.keys(m).some((k) => !['id', 'op', 'feature', 'task', 'input'].includes(k))) return post({ id: m.id, type: 'error', error: 'request' });
      let size;
      try { size = JSON.stringify(m.input ?? null).length; } catch { return done(); }
      if (size > LIMIT.message) return done();
      const control = new AbortController(), deadline = F().deadline(LIMIT.catalog), both = F().anySignal([control.signal, deadline.signal]);
      mine.set(m.id, control);
      try {
        const { task, use } = await F().wait(() => admit(m), both.signal);
        admitted.set(control, use);
        const { cfg } = sized(use, await catalog(env, use, both.signal, (env.now || Date.now)()), task);
        await memoryReady(use, cfg, m.input);
        const req = T().prepare(task, m.input, { provider: use.p, cfg, over: over(use) });
        const n = req && !both.signal.aborted ? await P().count(use.p, req, cfg, { signal: both.signal }) : null;
        const window = P().caps(use.p, use.p.config(cfg)).context;
        done(n && window ? { used: n.tokens, exact: n.exact, window, reserve: T().reserved(use.p, req, window, cfg, n.tokens) } : null);
      } catch { done(); } finally { mine.delete(m.id); admitted.delete(control); deadline.done(); both.done(); }
    };
    // Admission: → { s, task, use } or throws a code.
    const admit = async (m) => {
      if (!await env.enabled()) throw R().error('off');
      const { s, all } = await view(env);
      if (!s.on) throw R().error('off');
      if (!opted(s, m)) throw R().error('feature');
      const task = await env.task(m.task);
      if (!task) throw R().error('task');
      const use = await using(s, m.feature, all);
      if (!use) throw R().error('setup');
      // A task that tells the student where its text goes runs only to the host the feature showed (status's to).
      if (task.disclose && use.p.origin && m.to !== dest(use)) throw R().error('changed');
      if (!await reaches(env, use)) throw R().error('permission');
      return { s, task, use };
    };
    const run = async (m, def) => {
      const fail = (e) => post({ id: m.id, type: 'error', error: R().code(e), ...F().diagnostic(e), ...(typeof e?.raw === 'string' && { raw: e.raw }), ...(e?.reference && { reference: e.reference }), ...(e?.status && { status: e.status }) });
      if (mine.has(m.id) || typeof m.feature !== 'string' || !FEATURE.test(m.feature) || typeof m.task !== 'string' || !T().ID.test(m.task)
        || Object.keys(m).some((k) => !['id', 'op', 'feature', 'task', 'input', 'to'].includes(k))
        || (m.to !== undefined && (typeof m.to !== 'string' || m.to.length > 300))) return fail(R().error('request'));
      let size;
      try { size = JSON.stringify(m.input ?? null).length; } catch { return fail(R().error('input')); }
      if (size > LIMIT.message) return fail(R().error('size'));
      // def: the task as the message order saw it. A supersede task holds its own place per task; any other, the feature's.
      const rate = def?.id === m.task ? def.rate : undefined;
      const key = rate?.supersede ? `${env.who}|${m.feature}|${m.task}` : `${env.who}|${m.feature}`;
      if (inflight.has(key) && !rate?.supersede) return fail(R().error('busy'));
      inflight.get(key)?.abort(new DOMException('Superseded', 'AbortError'));
      const feature = A().FEATURES.includes(m.feature) ? m.feature : undefined;
      if (feature && !inflight.has(key)) runs.set(feature, (runs.get(feature) || 0) + 1);
      const control = Object.assign(new AbortController(), { key, feature });
      forget();
      inflight.set(key, control); mine.set(m.id, control);
      const now = env.now || Date.now, row = { id: F().reference(), task: m.task, feature: m.feature, startedAt: now(), state: 'running' }, first = row.id;
      let stopKeepAlive;
      try {
        const admission = F().deadline(LIMIT.catalog), signal = F().anySignal([control.signal, admission.signal]);
        let accepted;
        try { accepted = await F().wait(() => admit(m), signal.signal); } finally { admission.done(); signal.done(); }
        const { task, use } = accepted;
        admitted.set(control, use);
        if (typeof use.p.prepare === 'function') stopKeepAlive = keepAlive(m.id, control.signal);
        row.provider = shown(use);
        if (use.p.id === 'openai') row.model = use.cfg.model;
        // Glaze's own picture download may finish in its host after Settings' prepare answered (four minutes), with no
        // connection change: a task that may carry pictures reads its catalog again; others (the gray text) keep theirs.
        const list = await catalog(env, use, control.signal, now(), use.p.id === 'local' && (task.caps.images === true || task.id === 'writer.feedback'));
        const { chosen, cfg } = sized(use, list, task);
        if (use.p.id === 'local' && typeof cfg.weights === 'string') row.model = cfg.weights;
        await memoryReady(use, cfg, m.input);
        // Ask's outer router can race a model change or this broker's cached catalog. Check the pinned weights before
        // any Rime tool or fired turn reaches the model, including requests on the ordinary AI port.
        if (task.id === 'agent.tools' && use.p.id === 'local') {
          const agent = typeof GZ_AI_TASK_AGENT_TOOLS !== 'undefined' ? GZ_AI_TASK_AGENT_TOOLS : require('./tasks/agent-tools.js');
          const own = m.input?.fired !== undefined || (Array.isArray(m.input?.tools) && m.input.tools.some((n) => agent.OWN.includes(n)));
          if (own && (!use.p.toolsLevel || await use.p.toolsLevel(cfg) < 3)) throw R().error('changed');
        }
        const takes = use.p.id === 'openai' ? M().efforts(use.cfg.base, use.cfg.model, list?.models.find((x) => x.id === use.cfg.model)) : [];
        if (rate ? often(`${env.who}|${m.feature}|${m.task}`, now(), rate.perMinute || LIMIT.perMinute, '|rated') : often(key, now())) throw R().error('often');
        if (control.signal.aborted) throw Object.assign(R().error('cancelled'), { category: 'cancelled' });
        const remember = (id) => { const parked = confirms.get(id); if (parked) Object.assign(parked, { runId: m.id, feature: m.feature, task: m.task, to: m.to, use }); };
        // Bind visual reuse to the worker's live account/assignment authority. Source pixels and the draft are never
        // persisted; cache keys fingerprint the complete assignment and this admitted connection generation.
        const imageCache = async (input, signal) => {
          if (!['writer.image', 'writer.feedback'].includes(task.id) || typeof env.visualScope !== 'function' || !env.local) return null;
          const raw = m.input?.context, a = raw?.assignment;
          if (task.id !== 'writer.image' && !(Array.isArray(a?.files) && a.files.some((f) => f?.image?.data))) return null;
          const scope = await env.visualScope();
          if (!scope || signal.aborted) return null;
          const paper = raw?.paper;
          if (!paper || paper.user !== scope.account || paper.school?.toLowerCase() !== scope.school?.toLowerCase() || `${paper.course}/${paper.content}` !== scope.assignment) return null;
          const prompt = typeof raw?.prompt === 'string' ? raw.prompt : raw?.prompt?.text || '';
          const context = { assignment: { title: a?.title || '', instructions: a?.instructions || '', description: a?.description || '', rubric: a?.rubric || null,
            files: (Array.isArray(a?.files) ? a.files : []).filter((f) => typeof f?.text === 'string').map((f) => ({ name: f.name || '', text: f.text, incomplete: f.incomplete === true })) },
            prompt: [a?.instructions, a?.description].includes(prompt) ? '' : prompt, provider: use.p.id, model: use.cfg.model || '', generation: use.generation || '' };
          return V().create({ store: env.local, scope, context, signal });
        };
        const out = await T().run(task, m.input, { provider: use.p, cfg, signal: control.signal, fetch: pinned(env, use), tools: env.tools, confirms, imageCache, over: over(use, takes),
          emit: (ev) => { if (control.signal.aborted || closed) return; if (ev.pending) remember(ev.pending.confirmId); post({ ...ev, id: m.id, ...(ev.id !== undefined && { event: ev.id }) }); } });
        await unchanged(env, use, control.signal);
        if (out.pending) remember(out.pending.confirmId);
        Object.assign(row, { state: out.pending ? 'pending' : 'completed', usage: out.meta.usage, steps: out.meta.rounds, parts: out.meta.parts });
        post({ id: m.id, type: 'end', ...(out.output !== undefined && { output: out.output }), ...(out.pending && { pending: out.pending }), ...(out.steps && { steps: out.steps }),
          meta: { ...out.meta, ...(chosen.unverified && { unverified: true }) } });
      } catch (e) {
        const err = control.signal.aborted && R().code(e) !== 'timeout' ? (R().code(control.signal.reason) === 'changed' ? R().error('changed') : Object.assign(R().error('cancelled'), { category: 'cancelled' })) : e;
        forget(m.id);
        if (Array.isArray(m.input?.steps)) row.toolSteps = m.input.steps.length;
        Object.assign(row, { state: R().code(err), ...F().diagnostic(err), ...(err?.category && { category: err.category }), ...(err?.status && { status: err.status }), ...(err?.reference && { id: err.reference }) });
        fail(err);
        if (!row.provider) row.provider = await named(env, m.feature);
      } finally {
        stopKeepAlive?.();
        endRun(control);
        mine.delete(m.id); admitted.delete(control);
        row.ms = now() - row.startedAt;
        if (row.provider && env.local) await (rate?.supersede ? tally(env, `${env.who}|${m.feature}|${m.task}`, row, row.id !== first) : F().record(env.local, CALLS, row));
      }
    };
    // The student's answer to a pending call: claimed once, the run's admission checked again (it may only have narrowed),
    // then the tool runs, or doesn't. Glaze's H1 tools are proposals: their run gives what the page then shows or does.
    const confirm = async (m) => {
      if (typeof m.approve !== 'boolean' || mine.has(m.id)) return post({ id: m.id, type: 'error', error: 'request' });
      let parked;
      try { parked = L().claimConfirm(confirms, m.confirmId, env.now || Date.now); } catch { return post({ id: m.id, type: 'error', error: 'request' }); }
      if (!m.approve) return post({ id: m.id, type: 'declined' });
      const control = new AbortController(), timer = F().deadline(LIMIT.test), both = F().anySignal([control.signal, timer.signal]);
      mine.set(m.id, control);
      const revision = env.revision?.();
      try {
        if (closed || await F().wait(() => allowed({ op: 'confirm', feature: parked.feature }), both.signal) !== true) throw R().error('permission');
        const { task, use } = await F().wait(() => admit(parked), both.signal);
        if (use.id !== parked.use?.id || use.generation !== parked.use.generation) throw R().error('changed');
        admitted.set(control, use);
        const tools = env.tools || (typeof GZ_AI_TOOLS !== 'undefined' ? GZ_AI_TOOLS : require('./tools.js'));
        if (!task.tools?.includes(parked.tool.name) || tools.get(parked.tool.name) !== parked.tool) throw R().error('tool');
        await unchanged(env, use, both.signal);
        if (closed || env.revision?.() !== revision) throw R().error('changed');
        const result = await F().wait(() => parked.tool.run(structuredClone(parked.args), { signal: both.signal }), both.signal);
        post({ id: m.id, type: 'confirmed', result: JSON.parse(L().output(result)) });
      } catch (e) { post({ id: m.id, type: 'error', error: R().code(control.signal.aborted ? control.signal.reason : e) }); }
      finally { mine.delete(m.id); admitted.delete(control); timer.done(); both.done(); }
    };
    return { close };
  };
  // What a feature may know before it offers AI: whether it is on and allowed, and, when it is, whether a run could start
  // (ready, else why) on which provider and with what caps, and the host a connection that goes over the network sends to
  // (to: the dialog says where the text goes). No path, model or key, and nothing fetched.
  // Where a connection that goes over the network sends: its address's host and port, never its path; '' on this device.
  const dest = (use) => { if (!use.p.origin) return ''; try { return new URL(use.cfg.base).host; } catch { return new URL(use.p.origin(use.cfg).replace(/\*$/, '')).host; } };
  // What a report shows (diagnostics/capture.js GZ_DIAG.state 'ai'): ports open, runs under way by feature, and each
  // feature's last status answer.
  let ports = 0;
  const said = new Map();
  const status = async (m, env) => recordStatus(m, await statusNow(m, env));
  const recordStatus = (m, r) => {
    if (A().FEATURES.includes(m.feature)) {
      // Providers can return explanatory text. Only the broker's known reason codes and Rime's pending catalog go in a report.
      const knownReason = r.reason && (r.reason === 'pending' || Object.hasOwn(F().REASONS, r.reason));
      said.set(m.feature, { at: Date.now(), on: !!r.on, allowed: !!r.allowed, ...(r.ready !== undefined && { ready: !!r.ready }),
        ...(r.why && { why: r.why }), ...(knownReason && { reason: r.reason }), ...(r.provider && { provider: r.provider }) });
    }
    return r;
  };
  globalThis.GZ_DIAG?.state?.('ai', () => {
    const now = Date.now();
    const recent = (pool) => (starts.get(pool) || []).filter(t => now - t < 60000).length;
    return { ports, runs: Object.fromEntries(runs), admitted: admitted.size, lastMinute: recent('') + recent('|rated'), status: Object.fromEntries(said) };
  });
  const statusNow = async (m, env) => {
    if (typeof m.feature !== 'string' || !FEATURE.test(m.feature)) return { on: false, allowed: false, why: 'request' };
    const { s, all } = await view(env);
    const on = s.on && await env.enabled();
    if (!on || !opted(s, m)) return { on, allowed: false };
    const use = await using(s, m.feature, all);
    if (!use) return { on, allowed: true, ready: false, why: 'setup' };
    let ready = await reaches(env, use), why = ready ? undefined : 'permission', reason, images;
    if (ready && (typeof use.p.prepare === 'function' || use.p.id === 'apple')) {
      const st = await use.p.status(use.cfg, {}).catch(() => ({ state: 'unavailable' }));
      ready = st.state === 'ready';
      if (!ready) why = ['download', 'downloading'].includes(st.state) ? st.state : 'unavailable';
      if (why === 'unavailable' && typeof st.reason === 'string') reason = st.reason;
      if (typeof st.caps?.images === 'boolean') images = st.caps.images;
    }
    // A stable writing configuration identity contains only model selection and tuning, never the connection cfg.
    const identity = m.feature === 'writing' ? JSON.stringify([use.p.id, use.id, use.cfg.model || '', use.generation || '',
      Object.keys(use.tune).sort().map((key) => [key, use.tune[key]]), use.sel.effort || '']) : undefined;
    // Glaze's own model: the window its text model runs with (sized; its catalog reads only this computer's store).
    let cfg = use.cfg;
    if (ready && use.p.id === 'local') { try { cfg = sized(use, await catalog(env, use, undefined, (env.now || Date.now)()), {}).cfg; } catch { /* its caps' */ } }
    return { on, allowed: true, ready, ...(why && { why }), ...(reason && { reason }), provider: use.p.id,
      caps: { ...P().caps(use.p, cfg), ...(typeof images === 'boolean' && { images }) }, ...(identity && { identity }), ...(use.p.origin && { to: dest(use) }) };
  };

  // ---- Settings' connections (background/background.js 'glaze:ai-config', from options.html's top frame only) ------------------
  //   { op: 'get' } → { ok, connections: { [id]: { provider, name?, …settings without the key, key: masked or '', origin,
  //     reach?: false (the browser doesn't hold its host) } }, providers }
  //   { op: 'set', id, cfg: { provider, name?, …settings } } → { ok, origin } | { ok: false, error: 'setup', note }. A
  //     preset's id (ai/settings.js PRESETS) is always at its preset's address; any other an endpoint the student named.
  //     A cfg with no key keeps the kept one, but only for the same address: a key never follows a changed address. A new
  //     address or key is a new generation. A model is the settings' (ai/settings.js), never a connection's.
  //   { op: 'remove', id } → { ok }
  //   { op: 'test', id } → { ok, state, reason?, status?, reference?, source? }: the provider's status (its key checked), once
  //     its host is held.
  //   { op: 'models', id } → { ok, models: [{ id, name, efforts, … }], source, at } | { ok: false, error }: its catalog, for a
  //     model picker, each model with the efforts it takes (ai/models.js efforts; [] for none).
  //   { op: 'test', provider: 'device' } → { ok, state, reason? }: a provider with a model on this computer, before any
  //     connection uses it. { op: 'prepare', provider: 'device' } (from a click) → { ok, state, reason? } once its model is
  //     downloaded and loaded; meanwhile env.say({ type: 'glaze:ai-config', event: 'progress', provider, loaded: 0..1 }).
  //     Not queued: a download takes minutes. Its one-time message channel holds the worker until the reply (the
  //     provider's four-minute deadline is below Chrome's five-minute limit). A crash still needs Settings' next 'test'.
  //     Glaze's own model (provider 'local'): 'test' also says its picture download (pictures: { state, size, progress? });
  //     'prepare' and 'delete' with part: 'pictures' fetch or remove that download only, its progress events with part.
  const local = (m, env) => {
    const p = typeof m.provider === 'string' && A().PROVIDERS.includes(m.provider) ? P().get(m.provider) : null;
    const cfg = p && typeof p.prepare === 'function' && p.config({});
    if (!cfg || (m.part !== undefined && (m.part !== 'pictures' || p.id !== 'local' || m.op === 'test'))) return Promise.resolve({ ok: false, error: 'setup' });
    const part = m.part === 'pictures' ? { part: 'pictures' } : {};
    // Glaze's own model also says its size, tier and the tiers there are (Settings' card), and how far a download is.
    const n = (v) => Number.isSafeInteger(v) && v > 0;
    const done = (st) => ({ ok: true, state: ['ready', 'download', 'downloading', 'unavailable'].includes(st?.state) ? st.state : 'unavailable', ...(typeof st?.reason === 'string' && { reason: st.reason }),
      ...(st?.stale === true && { stale: true }),
      ...(n(st?.size) && { size: st.size }), ...(n(st?.tier) && { tier: st.tier }), ...(Number.isFinite(st?.progress) && { progress: Math.min(1, Math.max(0, st.progress)) }),
      ...(Array.isArray(st?.tiers) && { tiers: st.tiers.filter((x) => n(x?.tier) && n(x?.size)).map((x) => ({ tier: x.tier, size: x.size, ...(typeof x.name === 'string' && x.name && { name: x.name }) })) }),
      ...(isObj(st?.pictures) && ['ready', 'download', 'downloading'].includes(st.pictures.state) && n(st.pictures.size) && { pictures: { state: st.pictures.state, size: st.pictures.size,
        ...(Number.isFinite(st.pictures.progress) && { progress: Math.min(1, Math.max(0, st.pictures.progress)) }) } }) });
    const failed = () => ({ ok: true, state: 'unavailable', reason: 'failed' });
    // The kept connection's settings (Glaze's own model's tier), as a run would take them.
    const kept = async () => { const rec = env.vault ? (await stored(env).catch(() => ({})))[p.id] : null; const c = isObj(rec) && rec.provider === p.id && p.config((({ provider: _, ...r }) => r)(rec)); return c || cfg; };
    if (m.op === 'test') return kept().then((c) => p.status(c, {})).then(done, failed);
    if (m.op === 'delete') return typeof p.remove === 'function' ? kept().then((c) => p.remove(c, part)).then(done, failed).finally(() => revoke(p.id, env)) : Promise.resolve({ ok: false, error: 'setup' });
    // A model just downloaded may take more than the catalog kept from before said (pictures, too).
    return kept().then((c) => p.prepare(c, { ...part, onProgress: (loaded) => { try { env.say?.({ type: 'glaze:ai-config', event: 'progress', provider: p.id, ...part, loaded }); } catch { /* no page listening */ } } })
      .then(done, failed)).finally(() => { if (env.vault) listed.delete(env.vault); });
  };
  let turn = Promise.resolve();
  const queued = (f) => { const next = turn.then(f, f); turn = next.catch(() => {}); return next; };
  // An older Settings' store written back as ai/settings.js migrate reads it, the settings first and under Settings' own
  // lock (settings/editor-ai.js write), the connections only once the settings read back hold every model: written alone they
  // still find the model in the connections; the connections alone would lose it. → true once the store is in its shape.
  const upgrade = async (env) => {
    const save = async () => {
      const m = A().migrate(await env.settings(), await stored(env));
      if (!m.changed.settings && !m.changed.connections) return true;
      if (m.changed.settings && !await env.local.set({ [A().KEY]: m.settings })) return false;
      return m.changed.connections && !A().migrate(await env.settings(), await stored(env)).changed.settings ? m : !m.changed.connections;
    };
    const m = await (globalThis.navigator?.locks?.request ? navigator.locks.request('glaze:ai-settings', save) : save());
    return typeof m === 'boolean' ? m : env.vault.set(CONNECTIONS, m.connections);
  };
  const NAME = /^[^\p{Cc}\p{Bidi_Control}]{1,40}$/u;
  const config = (m, env, { keepExisting = false } = {}) => (['prepare', 'test', 'delete'].includes(m?.op) && m.id === undefined ? local(m, env) : queued(async () => {
    // What a write keeps: until the store is in its shape, an older connection as it is, its model too.
    const done = await upgrade(env).catch(() => false), kept = await stored(env), all = A().migrate(undefined, kept).connections, base = done ? all : kept;
    if (m?.op === 'get') {
      const out = {};
      for (const [id, rec] of Object.entries(all)) {
        const use = usable(id, rec);
        if (!use) continue;
        const { key, generation: _, ...settings } = use.cfg;
        const held = !use.p.origin || await reaches(env, use).catch(() => false);
        out[id] = { provider: use.p.id, ...(typeof rec.name === 'string' && { name: rec.name }), ...settings, key: key ? E().mask(key) : '', ...(use.p.origin && { origin: use.p.origin(use.cfg) }), ...(!held && { reach: false }) };
      }
      return { ok: true, connections: out, providers: A().PROVIDERS.filter((id) => P().get(id)) };
    }
    if (typeof m?.id !== 'string' || !E().ID.test(m.id)) return { ok: false, error: 'setup', note: 'A connection name is 1 to 40 lowercase letters, digits or dashes.' };
    if (m.op === 'set') {
      if (!isObj(m.cfg) || !A().PROVIDERS.includes(m.cfg.provider) || !P().get(m.cfg.provider)) return { ok: false, error: 'setup', note: 'Choose a provider.' };
      const { provider, name, ...cfg0 } = m.cfg, kind = A().kind(m.id);
      const given = provider === 'openai' ? (({ model: _, ...rest }) => rest)(cfg0) : cfg0;
      if (kind === 'preset' && provider !== 'openai') return { ok: false, error: 'setup', note: 'Choose a provider.' };
      if (name !== undefined && (kind !== 'custom' || typeof name !== 'string' || !NAME.test(name.trim()))) return { ok: false, error: 'setup', note: 'Name the endpoint.' };
      const raw = kind === 'preset' ? { ...given, base: A().PRESETS[m.id].base } : given;
      if (provider === 'openai') { try { E().parse(raw.base); } catch (e) { return { ok: false, error: 'setup', note: e.message }; } }
      const p = P().get(provider), before = usable(m.id, all[m.id]);
      // Setup only ensures an on-device connection exists. Preserve an existing connection's Settings tuning, including
      // when Settings saved it after the wizard last read its list; this check shares the vault's write queue.
      if (keepExisting && before?.p === p) return { ok: true };
      const same = before && before.p === p && E().normalize(before.cfg.base) === E().normalize(raw.base);
      let cfg = p.config({ ...raw, ...(!Object.hasOwn(raw, 'key') && same && before.cfg.key && { key: before.cfg.key }) });
      if (!cfg) return { ok: false, error: 'setup', note: 'Check the address, the model and the key.' };
      const { generation: __, ...settings } = cfg;
      const sameLocal = provider !== 'local' || (before?.cfg.tier === settings.tier && before?.cfg.context === settings.context && before?.cfg.window === settings.window);
      const generation = same && sameLocal && before.cfg.key === settings.key && before.generation ? before.generation : E().generation();
      const older = provider === 'openai' && typeof base[m.id]?.model === 'string' ? { model: base[m.id].model } : {};
      if (!await env.vault.set(CONNECTIONS, { ...base, [m.id]: { provider, ...(name !== undefined && { name: name.trim() }), ...settings, ...older, generation } })) return { ok: false, error: 'write' };
      if (before?.generation !== generation) revoke(m.id, env);
      return { ok: true, ...(p.origin && { origin: p.origin(cfg) }) };
    }
    if (m.op === 'remove') { const { [m.id]: _, ...rest } = base; const ok = await env.vault.set(CONNECTIONS, rest); if (ok) revoke(m.id, env); return { ok }; }
    const use = await connection(m.id, all);
    if (!use) return { ok: false, error: 'setup' };
    if (m.op === 'test') {
      if (!await reaches(env, use)) return { ok: true, state: 'unavailable', reason: 'permission' };
      const timer = F().deadline(LIMIT.test);
      let st;
      try { st = await F().wait(() => use.p.status(use.cfg, { fetch: pinned(env, use), cache: cache(env), signal: timer.signal }), timer.signal); }
      catch { st = { state: 'unavailable', reason: 'failed' }; } finally { timer.done(); }
      return { ok: true, state: ['ready', 'download', 'downloading', 'unavailable'].includes(st?.state) ? st.state : 'unavailable', ...(typeof st?.reason === 'string' && { reason: st.reason }), ...(Number.isInteger(st?.status) && { status: st.status }), ...(typeof st?.reference === 'string' && { reference: st.reference }), ...(st?.source && { source: st.source }), ...(st?.unverified && { unverified: true }), ...(m.id === 'device' && { provider: use.p.id }) };
    }
    if (m.op === 'models') {
      if (!await reaches(env, use)) return { ok: false, error: 'permission' };
      if (!use.p.catalog) return { ok: false, error: 'setup' };
      const timer = F().deadline(LIMIT.catalog);
      try {
        const c = await F().wait(() => use.p.catalog(use.cfg, { fetch: pinned(env, use), cache: cache(env), signal: timer.signal }), timer.signal);
        return { ok: true, models: c.models.map((x) => ({ ...x, efforts: use.p.id === 'openai' ? M().efforts(use.cfg.base, x.id, x) : [] })), source: c.source, at: c.at };
      } catch (e) { return { ok: false, error: F().modelFailure(e).category }; } finally { timer.done(); }
    }
    return { ok: false, error: 'op' };
  }));

  return { LIMIT, CONNECTIONS, CALLS, vault, connect, status, config, _reset: () => { inflight.clear(); runs.clear(); starts.clear(); tallies.clear(); } };
})();
if (typeof module !== 'undefined') module.exports = GZ_AI_BROKER; else GZ_AI_BROKER;
