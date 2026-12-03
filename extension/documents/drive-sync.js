// Sync to Google Drive: Glaze's documents kept in step with a folder named Glaze in the student's own Google Drive, in the worker
// (background/background.js), with drive.file only (documents/drive.js; Glaze sees only the files it made); everything else
// Glaze keeps rides the same runs (env.more: background/drive-store.js). A setting, offered only while Drive is connected
// (settings/options.js), turned on when Drive connects unless the student turned it off (off); its state is this device's:
// storage.local driveSync { on, off, account, folder, token (the Changes API's page token), again (when the documents are listed once more), last, problem, wait, fails, busy }, a record per document
// (driveSyncDoc:<h>: its key, its two files and the copy's head revision, what each side held when they last agreed) and each file's document
// (driveSyncFile:<id>). h: the first 32 hex digits of the key's SHA-256, the tag both files carry (appProperties key).
// Each document is two files in the folder: its kind's file (.docx, .xlsx, .pdf, .pptx, written by the worker's own export:
// appProperties { glaze: 'file', key: h, sum, b (its bytes' SHA-256) }) and a JSON copy of the document and its record ({ glaze: 'document', v: 1,
// key, kind, record, parts (a spreadsheet's cells), file, fileRev }: appProperties { glaze: 'doc', key: h, sum, rev }).
// sum: the SHA-256 of what the copy holds (canon below), so each side's change is told by content: here, the record's
// revision moved and its sum is not the one last agreed; in Drive, the copy's sum is not the one last agreed. Glaze's own
// uploads come back through the Changes API with the sum already agreed, and change nothing. The kind's file is Glaze's
// while its head revision is the one Glaze wrote (fileRev); one whose head moved with Glaze's sum still on it was edited
// outside Glaze; one found with no copy naming it (a push stopped between the two) is Glaze's only while Drive's checksum of
// its bytes is b.
// The rules:
//   changed here only: pushed (the kind's file first, then its copy). Changed in Drive only: taken (papers.save).
//   Changed on both sides: both kept, nothing overwritten unseen. This device's stays current; Drive's becomes a version in
//     writerVersions (a paper, a deck, a spreadsheet's packed workbook), or, for a PDF (one copy, no versions), a document
//     of its own named "<title> (Drive copy)" (so is one too big to be a version); then this device's is pushed.
//   Met for the first time on both (a second device joining): as Restore, the later edited (updated) stays current and the
//     other is kept beside it as above; Trash on either side (either file in Drive's trash) as moved on both: restored
//     wins. Two copies of one document (first syncs that overlapped): the lowest id is kept.
//   A .docx or .xlsx edited outside Glaze is never overwritten: it stays in Drive as it is (glaze: 'kept') and Glaze writes
//     a new file beside it. A .pdf or .pptx edited outside Glaze is the document's new content, as a change in Drive.
//   Trash: a document trashed or restored in Glaze moves its two files into or out of Drive's trash; a file trashed or
//     restored in Drive moves the document into or out of Glaze's Trash (both changed: restored wins). A document deleted
//     for good here (Delete forever, Trash's 30 days, Clear) has its files trashed in Drive; a file deleted for good in Drive
//     (a 404, or removed from the changes) puts the document in Trash here. No document is ever deleted for good by Glaze.
// When: turning it on uploads every document and takes Drive's (a full pass, the page token taken first, the documents
// listed once more a minute later for any Drive's search didn't show yet; runs stay full until one completes); then each run
// reads the changes since its token and pushes the documents saved since (driveSyncDirty, marked by the worker as they are
// written), each push 5 s after the last save (WAIT.push). Runs start when it is turned on, when the browser starts or
// comes back online, and when Documents or Writer opens (at most every 30 s). One run at a time and one document at a
// time (Web Locks where there are, else a queue). Drive's busy answers (rate limits, 429, 5xx) are retried 5 times with
// growing waits in a run, then the run stops and the next waits a minute, doubling to an hour; Glaze's own requests never
// ask the student to sign in. The account: bound when turned on; another account connected stops Sync, forgets this
// account's state and touches nothing on either side (documents/drive.js stops a client the moment its account changes).
// A file larger than one request (documents/drive.js SMALL) never holds a run up: the run's own pass stages it (an upload's
// bytes, or a download to come) and goes on to the rest, the change list's token moving past it; the run's last step sends
// it in chunks, as far as the worker's life allows, and a later run goes on from where Drive says it stands (transfers below).
// A document or record past what a transfer carries (a JSON copy over MAX_JSON, a PDF's or deck's file over FILE_MAX: more
// than another device could bring) is never sent or brought: it stays on the device, marked too large (storage.local
// driveSyncLarge { docs: { key }, recs: { 'area:key' } }, which Documents and Settings show), and its last copy in Drive, if
// any, stays as it was; nothing is trashed or deleted for it. With transfers off (env.staged unset, as 4.0.1's builds ran),
// the same holds past one request (BIG).
// Nothing goes anywhere but Google Drive.
// Classic script for the worker; module.exports for node.
var GZ_DRIVE_SYNC = globalThis.GZ_DRIVE_SYNC || (() => {
  const STATE = 'driveSync', DOC = 'driveSyncDoc:', FILE = 'driveSyncFile:', DIRTY = 'driveSyncDirty', WAITING = 'driveSyncWaiting', AWAY = 'driveSyncAway', MOVES = 'driveSyncMoves', LARGE = 'driveSyncLarge';
  const FOLDER = 'application/vnd.google-apps.folder', JSON_TYPE = 'application/json', NAME = 'Glaze';
  const KINDS = ['paper', 'sheet', 'pdf', 'slides'], FILES = ['pdf', 'slides'];
  const EXT = { paper: '.docx', sheet: '.xlsx', pdf: '.pdf', slides: '.pptx' };
  // What a record carries that is this device's own, never synced or compared.
  const STRIP = ['key', 'revision', 'titled', 'edited', 'lastVersion', 'parts', 'partDrops', 'drive', 'trashed', 'updated'];
  // copy: how long a file that moved on waits for its JSON copy (tries, or ms since first seen) before it stands alone.
  // again: how long after a full pass the next run lists the documents once more (Drive's search may not show a file made just
  // before the pass's page token yet, and its change came before that token). lag: how long a new file whose upload's answer
  // never came may stay out of Drive's search before another is made.
  const WAIT = { push: 5000, pull: 30e3, retry: [1000, 2000, 4000, 8000, 16000], run: 60e3, most: 3600e3, copy: { tries: 3, ms: 10 * 60e3 }, again: 60e3, lag: 60e3 };
  const MAX_JSON = 64e6;
  // Larger than this, a transfer waits for the run's last step (documents/drive.js SMALL: an upload past it goes resumable);
  // the stage keeps its bytes in pieces of up to PIECE, each at its offset.
  const BIG = 5 << 20, PIECE = 8 << 20;
  // The largest file a document's transfer brings (a PDF's or deck's, as the file store keeps it: documents/doc-files.js MAX).
  const FILE_MAX = 50e6;
  const HASH = /^[0-9a-f]{32}$/, SUM = /^[0-9a-f]{64}$/, PART = /^\d{1,9}:\d{1,5}$/;
  // Why a run stopped that only the student can fix (Settings says how); every other reason is tried again later.
  const STOP = new Set(['auth', 'connect', 'account', 'setup', 'off', 'permission', 'scope', 'browser', 'unsupported', 'quota', 'folder']);
  // Why one document is passed over while the rest go on: its copy unreadable, too large, or refused by Drive.
  const SKIP = new Set(['bad', 'type', 'size', 'denied']);
  // Structured diagnostics retain only codes from Drive and Sync. Adapters can attach arbitrary text to an error's why.
  const REPORT_REASONS = new Set([...STOP, ...SKIP, 'cancel', 'state', 'picker', 'offline', 'network', 'missing', 'busy',
    'export', 'sender', 'stale', 'large', 'pending', 'trashed', 'later']);
  const reportReason = (why) => typeof why === 'string' && why.length <= 16 && REPORT_REASONS.has(why) ? why : 'other';
  class Fail extends Error { constructor(why) { super(why); this.why = why; } }
  const P = () => globalThis.GZ_WRITER_PAPERS || require('../writer/writer-papers.js');

  // JSON with every object's keys in order: the same document, the same text, on every device.
  const canon = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
  const strip = (rec) => Object.fromEntries(Object.entries(rec || {}).filter(([k, v]) => !STRIP.includes(k) && v !== undefined));
  const syncable = (key) => typeof key === 'string' && !key.startsWith('recovery:') && P().valid(key);
  const kindOf = (rec) => (typeof rec?.kind === 'string' && rec.kind) || 'paper';
  const body = (key, rec, parts) => ({ key, kind: kindOf(rec), record: strip(rec), ...(kindOf(rec) === 'sheet' && { parts: parts || {} }) });
  const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  const whyOf = (e) => (e instanceof Fail || typeof e?.why === 'string' ? e.why : 'stale');
  const byId = (a, b) => (a.id < b.id ? -1 : 1);

  // The one folder of a kind every device keeps: Glaze in My Drive (tag 'root') and its Data and Backups (background/
  // drive-store.js). Devices that each made one at once converge on the lowest id: what another holds moves into it, and
  // the emptied one, tagged 'merged', is put away in Glaze/Data (hide), never into Drive's trash (which would take any file
  // of the student's in it along). mine: the one this device holds, counted before Drive's search shows it, and followed
  // when merged (what was put there since moves too). D: a run's Drive (create's D). → the folder's id
  const converge = async (D, { parent = null, tag, name, mine = null, hide = null }) => {
    const ok = (f) => !!f && f.mimeType === FOLDER && !f.trashed && f.appProperties?.glaze === tag && (!parent || (f.parents || []).includes(parent));
    const live = (await D((c) => c.find(`${parent ? `'${parent}' in parents and ` : ''}mimeType='${FOLDER}' and appProperties has { key='glaze' and value='${tag}' } and trashed=false`, { pageSize: 100 }))).files.filter(ok);
    let held = null;
    if (mine && !live.some((f) => f.id === mine)) {
      held = await D((c) => c.file(mine)).catch((e) => { if (e.why === 'missing') return null; throw e; });
      if (ok(held)) { live.push(held); held = null; }
    }
    live.sort(byId);
    const win = live[0] || await D((c) => c.folder({ name, mimeType: FOLDER, ...(parent && { parents: [parent] }), appProperties: { glaze: tag } }));
    for (const f of [...live.slice(1), ...(held && !held.trashed && held.appProperties?.glaze === 'merged' ? [held] : [])]) {
      // Each child moved, until none is left that Glaze can see (drive.file: the student's own stay where they are).
      for (let n = 0; n < 100; n++) {
        const r = await D((c) => c.find(`'${f.id}' in parents and trashed=false`, { pageSize: 100 }));
        const kids = r.files.filter((x) => (x.parents || []).includes(f.id));
        if (!kids.length) break;
        for (const x of kids) await D((c) => c.patch(x.id, {}, undefined, { add: win.id, remove: [f.id] }));
      }
      if (f.appProperties?.glaze === 'merged') continue;
      const into = hide ? await hide(win.id) : win.id;
      await D((c) => c.patch(f.id, { appProperties: { glaze: 'merged' } }, undefined, { add: into, remove: f.parents || [] }));
    }
    return win.id;
  };

  // env: { drive(active) (a documents/drive.js client, interactive: false, with active checked by its allowed hook), account() (the connected
  // account's email, background/google.js account), store (storage.local: get, set, remove, keys), papers (writer/writer-papers.js in
  // the worker's queue: get, list, save, trash, untrash, keep), parts(key, record) (a spreadsheet's stored parts, each
  // without its rev), files { has(hash), put(bytes, type) → ref } (documents/doc-files.js), exportOf(key, record, parts) →
  // { name, mime, bytes } or null, pack(record, parts) → a spreadsheet version's gz, hash(text) → SHA-256 hex,
  // copyName(title), now, sleep, random, locks (navigator.locks or null), timer(fn, ms) → cancel, stage (transfers' bytes:
  // documents/doc-files.js idb's get, keys, entries, write; none: every transfer in one request), alive() → stop (keeps the
  // worker up while transfers go; none on Safari), staged (true: a transfer past BIG goes through the stage, in the run's last
  // step; otherwise, as in 4.0.1, it is never made: 'large') }
  const create = (env) => {
    const now = env.now || Date.now, S = env.store;
    const sleep = env.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const random = env.random || Math.random;
    const timer = env.timer || ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
    const locks = env.locks === undefined ? globalThis.navigator?.locks || null : env.locks;
    // Everything else Glaze keeps (background/drive-store.js): its hooks run in these same runs, after the documents.
    const more = env.more || null;
    // Staged transfers (background/background.js sets env.staged). Off: an item past BIG stays on the device ('large'), and any
    // a build that staged left is let go.
    const staging = env.staged === true;
    // What a report shows of this worker's runs (diagnostics/capture.js GZ_DIAG.state 'drive').
    const seen = { runs: 0, running: 0, waitingPushes: 0, last: null, skipped: {} };
    const chains = new Map();
    const queued = (name, fn) => {
      const p = (chains.get(name) || Promise.resolve()).then(fn, fn), tail = p.catch(() => {});
      chains.set(name, tail);
      tail.then(() => { if (chains.get(name) === tail) chains.delete(name); });
      return p;
    };
    const held = (name, fn) => (locks ? locks.request(`glaze-drive-sync:${name}`, () => fn()) : queued(name, fn));

    // ---- this device's state
    const state = async () => ({ on: false, ...((await S.get(STATE))[STATE] || {}) });
    const setState = (patch, valid = () => true) => held('state', async () => {
      const was = await state();
      if (!valid()) return was;
      const next = { ...was, ...patch }; await S.set({ [STATE]: next }); return next;
    });
    const docOf = async (h) => (await S.get(DOC + h))[DOC + h] || null;
    const putDoc = async (h, d, was) => {
      const ids = [d.json, d.file].filter(Boolean), gone = [was?.json, was?.file].filter((id) => id && !ids.includes(id));
      await S.set({ [DOC + h]: d, ...Object.fromEntries(ids.map((id) => [FILE + id, h])) });
      if (gone.length) await S.remove(gone.map((id) => FILE + id));
      return d;
    };
    const dropDoc = (h, was) => S.remove([DOC + h, ...[was?.json, was?.file].filter(Boolean).map((id) => FILE + id)]);
    const forget = async () => {
      const keys = (await S.keys()).filter((k) => k.startsWith(DOC) || k.startsWith(FILE) || k === DIRTY || k === WAITING || k === AWAY || k === MOVES || k === LARGE);
      if (keys.length) await S.remove(keys);
      // The transfers' store unopenable (IndexedDB refused): nothing of the old account's can be read from it either, and the
      // account's state goes regardless.
      if (stage) { try { const ks = await stage.keys(''); if (ks.length) await stage.write([], ks); } catch (e) { console.warn('Sync to Google Drive: transfers not cleared', e?.why || e); } }
      await more?.forget();
    };
    const hk = async (key) => (await env.hash(key)).slice(0, 32);
    const bytesSum = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
    // The documents saved since they were last pushed: key → a count, so a save during a push keeps its mark.
    const mark = (key) => held('dirty', async () => { const m = (await S.get(DIRTY))[DIRTY] || {}; m[key] = (m[key] || 0) + 1; await S.set({ [DIRTY]: m }); });
    const unmark = (key, n) => held('dirty', async () => { const m = (await S.get(DIRTY))[DIRTY] || {}; if (m[key] === n) { delete m[key]; await S.set({ [DIRTY]: m }); } });
    // An item too large to sync (kind 'docs': a document's key; 'recs': a record's 'area:key'), marked or no longer.
    const tooLarge = (kind, id, on) => held('large', async () => {
      const m = (await S.get(LARGE))[LARGE] || {}, set = { ...(m[kind] || {}) };
      if (!!set[id] === on) return;
      if (on) set[id] = true; else delete set[id];
      await S.set({ [LARGE]: { ...m, [kind]: set } });
    });

    // ---- Drive, through this run's client: busy answers waited out and asked again, up to WAIT.retry's tries.
    let client = null, stopped = 0, runStop = 0, runAccount = null;
    const active = async () => {
      if (!(await state()).on || runStop !== stopped) throw new Fail('off');
      if (await Promise.resolve().then(env.account).catch(() => null) !== runAccount) throw new Fail('connect');
    };
    const D = async (fn) => {
      for (let i = 0; ; i++) {
        try {
          await active();
          const value = await fn(client);
          await active();
          return value;
        } catch (e) {
          if (e?.why !== 'busy' || i >= WAIT.retry.length) throw e;
          await sleep(Math.round(WAIT.retry[i] * (1 + random() / 4)));
        }
      }
    };
    const meta = async (id) => { try { return await D((c) => c.file(id)); } catch (e) { if (e.why === 'missing') return { id, removed: true }; throw e; } };
    // → false when the file is gone from Drive for good
    const trashTo = async (id, on) => { if (!id) return true; try { await D((c) => c.patch(id, { trashed: on })); return true; } catch (e) { if (e.why !== 'missing') throw e; return false; } };

    // ---- transfers larger than one request. env.stage (IndexedDB glaze-drive in the worker: '<slot>@<offset>' → a piece)
    // keeps an upload's bytes and a download's so far; storage.local driveSyncMoves { slot: { dir, tag, size, owner, since,
    // … } } what each is: an upload's target and metadata, the SHA-256 of its bytes (b), its resumable session (documents/
    // drive.js put keep: the session's address, what Drive confirmed) and what Drive's answer is written into (commit); a
    // download's file, revision, what has come (at) and whether it is whole (done). A run's own pass never sends one: up and
    // down stage it and say 'pending' (that document or record waits; the rest goes on). The run's last step (transfers)
    // sends them, oldest first, as far as the worker's life allows.
    // An upload is its owner's push stopped at that request: Drive's answer is written where the push would have written it
    // (a document's link, a record's) as it comes, in the run's last step, and until then the document or record is held as
    // the push left it (holds: its sync waits, keeping only what a meeting named for its next step). A download is a read
    // that its owner, met again, finds whole in the stage, kept until the owner is met without waiting on it.
    const stage = env.stage || null;
    // Whether the stage opens (IndexedDB can be refused: a private window, no room): asked once a worker, the first time a
    // transfer would use it; refused, every transfer goes in one go within the worker's life, as with no stage.
    let opens = null;
    const usable = async () => {
      if (!stage) return false;
      if (opens === null) { try { await stage.keys('\u0001'); opens = true; } catch (e) { console.warn('Sync to Google Drive: no stage for transfers', e?.why || e); opens = false; } }
      return opens;
    };
    const moves = async () => (await S.get(MOVES))[MOVES] || {};
    const moveOf = async (slot) => (await moves())[slot] || null;
    const setMove = (slot, t) => held('moves', async () => {
      const m = await moves();
      if (t) m[slot] = t; else if (m[slot]) delete m[slot]; else return;
      await S.set({ [MOVES]: m });
    });
    const patchMove = (slot, patch) => held('moves', async () => { const m = await moves(); if (!m[slot]) return; m[slot] = { ...m[slot], ...patch }; await S.set({ [MOVES]: m }); });
    const at12 = (n) => String(n).padStart(12, '0');
    const unstage = async (slot) => { const ks = await stage.keys(`${slot}@`); if (ks.length) await stage.write([], ks); };
    // Keep the owner recorded for as long as any staged bytes can remain after a worker stops.
    const dropMove = async (slot) => { if (await usable()) await unstage(slot); await setMove(slot, null); };
    // Nothing more to send or bring, its owner still to be met with what meetings named (due): its bytes let go, its record kept.
    const owe = async (slot) => { if (await usable()) await unstage(slot); await patchMove(slot, { due: true, session: null }); };
    // Each piece its own copy: IndexedDB would keep a view's whole buffer.
    const staged = async (slot, bytes) => {
      const puts = [];
      for (let a = 0; a < bytes.length; a += PIECE) puts.push([`${slot}@${at12(a)}`, bytes.slice(a, a + PIECE)]);
      const keep = new Set(puts.map(([k]) => k));
      await stage.write(puts, (await stage.keys(`${slot}@`)).filter((k) => !keep.has(k)));
    };
    // The staged bytes, 0 to size in order, or null when any is missing (the stage cleared under it).
    const unstaged = async (slot, size) => {
      const out = new Uint8Array(size);
      let n = 0;
      for (const [k, v] of await stage.entries(`${slot}@`)) {
        if (n === size) break;
        if (Number(k.slice(slot.length + 1)) !== n || !(v?.length > 0) || n + v.length > size) return null;
        out.set(v, n); n += v.length;
      }
      return n === size ? out : null;
    };
    // o: { id (the file to update, or null), meta (for an update), create (for a new file, in its folder), mime }: as put
    // sends it, a new file when the one to update is gone (gone(): told first, so a later worker goes on with the new one;
    // null: 'missing' instead).
    const send = async (o, bytes, keep = null, gone = async () => {}) => {
      if (o.id) {
        try { return await D((c) => c.put({ id: o.id, meta: o.meta, mime: o.mime, bytes, keep, match: o.match ?? null })); } catch (e) { if (e.why !== 'missing' || !gone) throw e; }
        await keep?.drop(); await gone();
      }
      return D((c) => c.put({ meta: o.create, mime: o.mime, bytes, keep }));
    };
    // An upload of this content (tag) to slot, aimed at the file target (undefined: whichever make chooses). make() → { bytes,
    // id, rev (the revision it is aimed at), sum (the Glaze sum it is aimed at), meta, create, mime, info } or null (nothing
    // to send). Small: sent now. Large: staged, 'pending'; commit { doc: h, set: 'file' | 'json', link } or { rec: h, link }:
    // the link its owner writes with Drive's answer (commit below). Without one (the day's snapshot) the answer waits on the
    // transfer for its owner's next call, which takes it. → { file (Drive's answer), info } or null
    const up = async (slot, tag, target, make, owner, commit = null) => {
      if (!staging) {
        const m = await make();
        if (!m) return null;
        if (m.bytes.length > BIG) throw new Fail('large');
        return { file: await send(m, m.bytes), info: m.info ?? null };
      }
      const t = await moveOf(slot);
      if (t?.dir === 'up' && !t.commit && t.tag === tag && (t.file || target === undefined || (t.aim ?? null) === (target ?? null))) {
        if (t.file) { await dropMove(slot); return { file: t.file, info: t.info ?? null }; }
        throw new Fail('pending');
      }
      // One owed a meeting (due) gives way to this push, which keeps what meetings named for it.
      if (t?.due) owner = { ...owner, ...(t.owner?.R && !owner?.R && { R: t.owner.R }), ...(t.owner?.E && !owner?.E && { E: t.owner.E }) };
      // An inline push leaves that meeting for the run's last step; only another staged push takes it over.
      if (t && !t.due) await dropMove(slot);
      const m = await make();
      if (!m) return null;
      if (m.bytes.length <= BIG || !await usable()) return { file: await send(m, m.bytes), info: m.info ?? null };
      // Keep the owed owner until setMove replaces it, including a stop before the new bytes have been staged.
      if (t?.due) await unstage(slot);
      await setMove(slot, { dir: 'up', tag, aim: target === undefined ? m.id ?? null : target ?? null, size: m.bytes.length, b: await bytesSum(m.bytes), id: m.id ?? null, rev: m.rev ?? null,
        sum: m.sum ?? null, match: m.match ?? null, meta: m.meta, create: m.create, mime: m.mime, info: m.info ?? null, owner, since: now(), session: null, file: null, commit });
      await staged(slot, m.bytes);
      throw new Fail('pending');
    };
    // A download of file f (its metadata: id, size, headRevisionId), at most max bytes. Small, or of no size Drive gives:
    // read now. Large: 'pending' until brought into the stage by ranges, then read from there. Its tag is the file's id,
    // revision and size: one replaced meanwhile starts over. → Uint8Array
    const down = async (slot, f, max, owner) => {
      const size = Number(f?.size);
      if (!staging) {
        if (Number.isSafeInteger(size) && size > BIG) throw new Fail('large');
        return D((c) => c.media(f.id, Math.min(max, BIG))).catch((e) => { throw e?.why === 'size' ? new Fail('large') : e; });
      }
      if (!Number.isSafeInteger(size) || size <= BIG || typeof f.headRevisionId !== 'string' || !await usable()) return D((c) => c.media(f.id, max));
      if (size > max) throw new Fail('size');
      const tag = `${f.id}:${f.headRevisionId}:${size}`, t = await moveOf(slot);
      // A copy's or record's read of another file of the same document or record, at a lower id and out of Drive's trash
      // (two devices' first uploads that overlapped): every device keeps that one, so its read goes on and its owner is met
      // with it, as meeting both in turn would end.
      if (t?.dir === 'down' && t.id !== f.id && t.id < f.id && (slot.startsWith('r:') || slot.endsWith(':json'))) {
        const Z = await meta(t.id);
        if (!Z.removed && Z.trashed === false) throw new Fail('pending');
      }
      if (t?.dir === 'down' && t.tag === tag) {
        if (!t.done) throw new Fail('pending');
        const bytes = await unstaged(slot, size);
        if (bytes) return bytes;
        await dropMove(slot);
      } else if (t) await dropMove(slot);
      await setMove(slot, { dir: 'down', tag, id: f.id, rev: f.headRevisionId, size, max, at: 0, step: PIECE, owner, since: now(), done: false });
      throw new Fail('pending');
    };
    // The whole downloads starting with prefix let go: their owner, met again in the run's last step with the copy and file
    // the read was for, no longer waits (it took them, or no longer needs them). Never on another meeting, which may not be
    // the one the read was for (a run stopped after its change page moved on).
    const settle = async (prefix) => { for (const [slot, t] of Object.entries(await moves())) if (slot.startsWith(prefix) && t.dir === 'down' && t.done) await dropMove(slot); };
    // An upload of h's (a document's: its file or JSON copy) on its way: h is held until Drive's answer is written. A
    // meeting meanwhile leaves the copy it named (another device's, out of Drive's trash, at the lowest id) and its file on
    // the transfer, for the owner's next step. → whether h is held
    const holds = async (slots, hint = {}, own = null) => {
      if (!staging) return false;
      const m = await moves(), mine = slots.filter((s) => m[s]?.dir === 'up' && m[s].commit && !m[s].due);
      if (!mine.length) return false;
      // Another file named for it counts only out of Drive's trash, as a meeting would weigh it (lowest id first).
      const R = hint.R?.id && hint.R.id !== own && !hint.R.removed && hint.R.trashed !== true ? hint.R.id : null, E = hint.E?.id || null;
      if (R || E) {
        await held('moves', async () => {
          const n = await moves();
          for (const s of mine) {
            if (!n[s]) continue;
            const o = n[s].owner || {};
            n[s] = { ...n[s], owner: { ...o, ...(R && { R: o.R && o.R !== own && o.R < R ? o.R : R }), ...(E && { E }) } };
          }
          await S.set({ [MOVES]: n });
        });
      }
      return true;
    };
    const docHeld = async (h, hint) => holds([`u:${h}:file`, `u:${h}:json`], hint, (await docOf(h))?.json || null);
    // Drive's answer to a staged upload, written where its owner's push writes it: a document's link (its file, then its
    // copy), or a record's (background/drive-store.js commit); then the transfer is let go. Written again (a worker stopped
    // between the two), it says the same.
    // Its revision is Glaze's only while the file holds these very bytes: an answer asked again later (the worker stopped
    // before writing it) names the file as it is then, perhaps edited outside Glaze since, which is then no revision of
    // Glaze's (none recorded: the next meeting tells the edit as one).
    // bytes: what was sent, for a record's link (its value as both sides agree), when the stage still holds them.
    const commit = async (slot, t, file, bytes = null) => {
      const c = t.commit, sum = String(file.sha256Checksum || '').toLowerCase(), rev = !sum || !t.b || sum === t.b ? file.headRevisionId || null : null;
      if (c.doc) {
        await putDoc(c.doc, { ...c.link, ...(c.set === 'file' ? { file: file.id, fh: rev } : { json: file.id, jh: rev }) }, await docOf(c.doc));
        if (c.set === 'file') await unwait(`up:${c.doc}`);
      } else if (c.rec) await more.commit(c.rec, c.link, file, bytes);
      await owe(slot);
    };
    // One upload sent: its session kept on its record between requests and workers, and Drive's answer written down. A
    // document's whose file is gone from Drive goes back to the document ('missing'), which goes to Trash as a file deleted
    // for good in Drive does; a record's or the snapshot's goes into a new file.
    const sendMove = async (slot, t) => {
      const bytes = await unstaged(slot, t.size);
      if (!bytes) throw new Fail('missing');
      const keep = { get: async () => (await moveOf(slot))?.session || null, set: (session) => patchMove(slot, { session }), drop: () => patchMove(slot, { session: null }) };
      const file = await send(t, bytes, keep, t.owner?.doc ? null : () => patchMove(slot, { id: null, aim: null }));
      if (t.commit) await commit(slot, t, file, bytes);
      else await patchMove(slot, { file, session: null });
    };
    // An upload's target as Drive holds it now, before any of its bytes go in this run. → 'send'; 'landed' (it holds these
    // very bytes: this upload's, its answer lost, or the same content); or 'gone' (in Drive's trash, moved out, no longer
    // Glaze's for its owner, or changed since it was staged: by another device, or outside Glaze).
    const aimed = async (t, folder) => {
      // The folder it belongs in as it is now: the Glaze folder for a document's, Glaze/Data for a record's (replaced since
      // it was staged, Drive's trash say: a new file goes into the new one, an update only into a file there).
      const home = t.owner?.doc ? folder : t.owner?.rec ? (await state()).data || null : null;
      if (!t.id) {
        if (home && t.create?.parents?.[0] !== home) return { as: 'gone' };
        // A new file, while another device made one for the same document or record since it was staged: that one is met
        // first, never a second made beside it.
        const role = t.create?.appProperties?.glaze, key = t.owner?.rec || t.owner?.doc;
        if (!home || !key || !['rec', 'doc', 'file'].includes(role)) return { as: 'send' };
        const r = await D((c) => c.find(`'${home}' in parents and appProperties has { key='key' and value='${key}' } and appProperties has { key='glaze' and value='${role}' } and trashed=false`, { pageSize: 10 }));
        const other = r.files.filter((f) => f.appProperties?.key === key && f.appProperties?.glaze === role && f.trashed !== true).sort(byId)[0];
        return other ? { as: 'gone', R: role === 'file' ? null : other } : { as: 'send' };
      }
      const F = await meta(t.id);
      if (F.removed) return { as: 'send' }; // send's own answer: a new file, or 'missing' for a document's
      const file = t.owner?.doc ? (t.meta?.appProperties?.glaze === 'file' ? 'file' : 'doc') : null;
      const ours = F.trashed === false && (!home || (F.parents || []).includes(home)) && (t.owner?.doc ? F.appProperties?.glaze === file && F.appProperties?.key === t.owner.doc
        : t.owner?.rec ? F.appProperties?.glaze === 'rec' && F.appProperties?.key === t.owner.rec : true);
      // Landed: its bytes and what it sets on the file (name, Glaze's properties) are Drive's now.
      const set = t.meta || {}, props = Object.entries(set.appProperties || {});
      if (ours && !!t.b && String(F.sha256Checksum || '').toLowerCase() === t.b && (!set.name || F.name === set.name)
        && props.every(([k, v]) => (v === null ? F.appProperties?.[k] === undefined : F.appProperties?.[k] === String(v)))) return { as: 'landed', F };
      if (!ours || (t.rev && F.headRevisionId !== t.rev) || (t.sum && F.appProperties?.sum !== t.sum)) return { as: 'gone' };
      return { as: 'send' };
    };
    // One download brought in by ranges, each piece kept as it comes; a file whose revision or size moved meanwhile, or that
    // is gone, is given back to its owner to ask anew ('missing'). One in Drive's trash still reads (a first meeting weighs it).
    const bringMove = async (slot, t) => {
      const same = (f) => !f.removed && f.headRevisionId === t.rev && Number(f.size) === t.size;
      if (!same(await meta(t.id))) throw new Fail('missing');
      let at = t.at || 0, step = t.step || PIECE;
      if (t.sending) step = Math.max(256 << 10, Math.floor(step / 2));
      while (at < t.size) {
        const to = Math.min(t.size, at + step) - 1, began = Date.now();
        await patchMove(slot, { step, sending: true });
        const r = await D((c) => c.part(t.id, at, to, t.max));
        if (r.whole) {
          if (r.bytes.length !== t.size) throw new Fail('missing');
          await staged(slot, r.bytes); at = t.size;
        } else {
          if (!r.bytes.length) throw new Fail('bad');
          await stage.write([[`${slot}@${at12(at)}`, r.bytes.slice()]]); at += r.bytes.length;
        }
        const took = Date.now() - began;
        step = took > 15000 ? Math.max(256 << 10, step / 2) : took < 5000 ? Math.min(PIECE, step * 2) : step;
        await patchMove(slot, { at, step, sending: false });
      }
      if (!same(await meta(t.id))) throw new Fail('missing');
      await patchMove(slot, { done: true });
    };
    // The run's last step. Each transfer on its way, oldest first: sent or brought in, then handed back to its owner (a
    // document's next step, a record, the day's snapshot). One its owner no longer wants is let go. An upload whose target
    // changed since it was staged, a file gone, or one replaced, goes back to its owner to ask anew; one Drive refuses as
    // it stands is passed over (a snapshot's day skipped). env.alive keeps the worker up meanwhile where it can (not Safari:
    // there the next run goes on). Staged bytes no transfer names (a worker stopped between the two) are let go first.
    const transfers = async (folder) => {
      if (!staging || !stage) return;
      const named = new Set(Object.keys(await moves()).map((s) => `${s}@`));
      if (!named.size) return;
      const open = await usable();
      if (open) {
        const loose = (await stage.keys('')).filter((k) => !named.has(k.slice(0, k.lastIndexOf('@') + 1)));
        if (loose.length) await stage.write([], loose);
      }
      // Its owner met again, with what meetings named meanwhile; the transfer let go only once that meeting has run, so a
      // worker stopped first (or a run failing there) meets it again in the next run's last step.
      const meet = async (slot, t) => {
        if (!t.due) await owe(slot);
        const r = await replay(t.owner, folder);
        if ((await moveOf(slot))?.due) await dropMove(slot);
        return r;
      };
      const stop = env.alive?.() || null, tries = new Map();
      try {
        for (;;) {
          // Whole downloads last: each owner is met once every piece it waits for has come.
          const [slot, t] = Object.entries(await moves()).filter(([k]) => (tries.get(k) || 0) < 3)
            .sort(([, a], [, b]) => (!!a.done - !!b.done) || (a.since || 0) - (b.since || 0))[0] || [];
          if (!slot) return;
          tries.set(slot, (tries.get(slot) || 0) + 1);
          try {
            // Without IndexedDB the owner goes again in one go, still owed until its replay succeeds.
            if (!open || t.due) { await meet(slot, t); continue; }
            if (t.dir === 'up' && t.owner?.doc) {
              const key = t.owner.key || (await docOf(t.owner.doc))?.key, rec = key ? await env.papers.get(key) : null;
              // Trashed or deleted here since it was staged: let go, and the document, no longer held, says so in Drive.
              if (!rec || P().trashed(rec)) { await meet(slot, t); continue; }
            }
            // A download its owner no longer asks for (a picture whose note went, a copy replaced since) is let go before any
            // of its bytes come: its owner, met again, waits on this transfer ('pending') or no longer does.
            if (t.dir === 'down' && !t.done) {
              const r = await replay(t.owner, folder), still = await moveOf(slot);
              if (still?.tag !== t.tag || still.done) continue;
              if (r !== 'pending') { await dropMove(slot); continue; }
            }
            if (t.dir === 'up' && t.owner?.rec && more?.current && !await more.current(t.owner, t.tag)) { await meet(slot, t); continue; }
            if (t.dir === 'up' && !t.file) {
              const a = await aimed(t, folder);
              if (a.as === 'gone') {
                if (a.R) {
                  // Search may show this upload's own landed file before the lower one already named by a change.
                  const named = t.owner?.R && t.owner.R < a.R.id ? await meta(t.owner.R) : null;
                  const R = named && !named.removed && named.trashed === false ? named : a.R;
                  await patchMove(slot, { owner: { ...t.owner, R: R.id } });
                }
                await meet(slot, (await moveOf(slot)) || t);
                continue;
              }
              if (a.as === 'landed' && t.commit) await commit(slot, t, a.F, t.commit.rec ? await unstaged(slot, t.size) : null);
              else await sendMove(slot, t);
            } else if (t.dir === 'down' && !t.done) await bringMove(slot, t);
          } catch (e) {
            if (e?.why === 'missing') { await meet(slot, t); continue; }
            if (SKIP.has(e?.why) || (t.owner?.snap && e?.why === 'quota')) {
              console.warn('Sync to Google Drive: passed over a transfer', slot, e.why);
              seen.skipped[e.why] = (seen.skipped[e.why] || 0) + 1;
              await dropMove(slot);
              if (e.why === 'denied' && t.owner?.doc && t.owner.key) await mark(t.owner.key);
              if (e.why !== 'denied' && t.owner?.key) await held('dirty', async () => { const m = (await S.get(DIRTY))[DIRTY] || {}; if (m[t.owner.key]) { delete m[t.owner.key]; await S.set({ [DIRTY]: m }); } });
              if (t.owner?.snap || t.owner?.rec) await more?.failed?.(t.owner, e.why, hooks(folder));
              continue;
            }
            throw e;
          }
          const left = await moveOf(slot);
          if (left?.due) { await meet(slot, left); continue; } // its answer written (commit)
          await replay(t.owner, folder);
          // The day's snapshot takes its answer as it is met; one not taken (its day over) is let go.
          const after = await moveOf(slot);
          if (after?.tag === t.tag && after.file) await dropMove(slot);
        }
      } finally { stop?.(); }
    };
    // A transfer's owner again: a document (by its tag, with the copy and file a meeting named), or one of background/
    // drive-store.js's. Met without waiting, its whole downloads are let go.
    const replay = async (owner, folder) => {
      let result;
      if (owner?.doc) {
        const d = await docOf(owner.doc), hint = { folder };
        if (owner.R) { const R = await meta(owner.R); if (!R.removed || R.id === d?.json) hint.R = R; }
        if (owner.E) { const E = await meta(owner.E); if (!E.removed || E.id === d?.file) hint.E = E; }
        result = await one(owner.key || null, owner.doc, hint);
      } else if (owner && more?.replay) result = await more.replay(owner, hooks(folder));
      if (result !== 'pending') await settle(owner?.doc ? `d:${owner.doc}:` : owner?.rec ? `r:${owner.rec}` : '\u0000');
      return result;
    };

    // ---- the documents here
    const local = async (key) => {
      const rec = await env.papers.get(key);
      if (!rec || !KINDS.includes(kindOf(rec))) return null;
      return { rec, parts: kindOf(rec) === 'sheet' ? await env.parts(key, rec) : null };
    };
    const sumOf = (key, l) => env.hash(canon(body(key, l.rec, l.parts)));
    const dirty = async (key, l, d) => (l.rec.revision || 0) !== d.rev && (await sumOf(key, l)) !== d.lsum;

    // A JSON copy from Drive, checked: Glaze's, for the document its tag names (h, and key when known), of a known kind; a
    // PDF's or deck's bytes brought into the file store from its file when they aren't here, checked against the record's hash.
    // owner: the transfer's, when the copy or its file is too large to come in one request (down). F: its file's metadata,
    // when read already.
    const fetchCopy = async (R, h, key, owner, F) => finish(await readCopy(R, h, key, owner), h, owner, F);
    const readCopy = async (R, h, key, owner) => {
      const sum = R.appProperties?.sum;
      if (!SUM.test(sum || '')) throw new Fail('bad');
      const bytes = await down(`d:${h}:json`, R, MAX_JSON, owner);
      let j;
      try { j = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Fail('bad'); }
      if (j?.glaze !== 'document' || j.v !== 1 || !syncable(j.key) || (key && j.key !== key) || (await hk(j.key)) !== h || !KINDS.includes(j.kind)
        || !j.record || typeof j.record !== 'object' || Array.isArray(j.record) || kindOf(j.record) !== j.kind) throw new Fail('bad');
      if (j.kind === 'sheet' && (!j.parts || typeof j.parts !== 'object' || !Object.keys(j.parts).every((n) => PART.test(n) && Array.isArray(j.parts[n]?.rows)))) throw new Fail('bad');
      return { ...j, sum, file: typeof j.file === 'string' ? j.file : null };
    };
    // lost: its file deleted for good, a PDF's or deck's bytes already here (the caller checked): nothing to bring.
    const finish = async (j, h, owner, F, lost = false) => {
      const record = { ...strip(j.record), kind: j.kind };
      const replacement = FILES.includes(j.kind) && !lost ? await bring(record.file, j.file, j.sum, j.fileRev, h, owner, F) : null;
      if (replacement) Object.assign(record, { file: replacement.ref, size: replacement.ref.size });
      return { key: j.key, kind: j.kind, record, parts: j.kind === 'sheet' ? j.parts : null, file: j.file, updated: Number.isFinite(j.updated) ? j.updated : 0,
        fileRev: replacement?.rev || (typeof j.fileRev === 'string' ? j.fileRev : null), external: !!replacement,
        sum: replacement ? await env.hash(canon(body(j.key, record, null))) : j.sum };
    };
    // A file in Drive's trash is the document in Trash there ('trashed': the caller decides), never unreadable.
    const bring = async (ref, id, sum, rev, h, owner, F) => {
      if (!P().isRef(ref)) throw new Fail('bad');
      if (typeof id !== 'string') throw new Fail('bad');
      const E = F?.id === id ? F : await meta(id);
      if (E.removed) throw new Fail('bad');
      if (E.trashed) throw new Fail('trashed');
      const external = E.headRevisionId && E.headRevisionId !== rev && E.appProperties?.sum === sum
        && E.appProperties?.glaze === 'file' && E.appProperties?.key === h;
      if (!external && await env.files.has(ref.hash)) return null;
      const bytes = await down(`d:${h}:file`, E, FILE_MAX, owner);
      const got = await env.files.put(bytes, (external ? E.mimeType : ref.type) || '');
      // A new device has no earlier mapping or change event for an external replacement. Bring that side in now.
      if (external) return { ref: { hash: got.hash, size: got.size, type: got.type }, rev: E.headRevisionId };
      // The file moved on since the copy was written: its next copy is on its way, and the next run takes both. One that
      // never comes (its device stopped between the two) holds the document back only so long: then the file's own bytes
      // are Drive's side, as a replacement made outside Glaze is.
      if (got.hash !== ref.hash) {
        if (!await waited(h)) throw new Fail('stale');
        await unwait(h);
        return { ref: { hash: got.hash, size: got.size, type: got.type }, rev: E.headRevisionId };
      }
      await unwait(h);
      return null;
    };
    // A copy's file seen moved on: how many times and since when (storage.local driveSyncWaiting { h: { n, since } }). → waited long enough
    const waited = (h) => held('waiting', async () => {
      const m = (await S.get(WAITING))[WAITING] || {}, w = m[h] = { n: (m[h]?.n || 0) + 1, since: m[h]?.since || now() };
      await S.set({ [WAITING]: m });
      return w.n >= WAIT.copy.tries || now() - w.since >= WAIT.copy.ms;
    });
    const unwait = (h) => held('waiting', async () => { const m = (await S.get(WAITING))[WAITING]; if (m?.[h]) { delete m[h]; await S.set({ [WAITING]: m }); } });
    // A new file's upload under way for h (driveSyncWaiting 'up:<h>' until its answer comes): a push that finds no file by its
    // tag afterwards waits for Drive's search before making another.
    const uploading = (h) => held('waiting', async () => { const m = (await S.get(WAITING))[WAITING] || {}; if (!m[`up:${h}`]) { m[`up:${h}`] = { n: 0, since: now() }; await S.set({ [WAITING]: m }); } });
    // A Glaze file whose bytes are still the ones Glaze wrote on it (b, against Drive's checksum).
    const unchanged = (F) => !!F?.appProperties?.b && String(F.sha256Checksum || '').toLowerCase() === F.appProperties.b;
    // Drive's side written here as the document's current state. → the record and its parts as written.
    const take = async (key, l, got) => {
      const { paper } = await env.papers.save(key, got.record, { reason: l && kindOf(l.rec) !== got.kind ? 'import' : 'auto', base: l ? l.rec.revision || 0 : 0, expectedRevision: l?.rec.revision || 0, rename: true,
        ...(got.kind === 'sheet' && { parts: got.parts, drop: Object.keys(l?.rec.parts || {}).filter((n) => !Object.hasOwn(got.parts, n)), changed: true }) });
      return { rec: paper, parts: got.kind === 'sheet' ? got.parts : null };
    };
    // Drive's side of a conflict kept beside this device's: a version, or a document of its own (a PDF's, and one too big
    // to be a version: writer/writer-papers.js keep's RangeError).
    // The copy's key comes from the document and Drive's side, and it is marked before it is saved: a worker stopped between
    // the save and the conflict's record meets the same conflict again and finds that copy, never making a second one, and
    // the copy goes up though its save's storage event was never heard.
    const keepOther = async (key, l, got) => {
      const apart = async () => {
        const name = env.copyName(String(got.record.title || l?.rec.title || (got.kind === 'pdf' ? 'PDF' : '')));
        const title = globalThis.GZ_LAZY ? await name : name;
        const record = { ...got.record, title, named: true }, wanted = canon(body(key, record, got.parts));
        let seed = `copy:${await hk(key)}:${canon(body(key, { ...got.record, kind: got.kind }, got.parts))}`;
        for (;;) {
          const x = await env.hash(seed);
          const k = `doc:${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-${(8 | (parseInt(x[16], 16) & 3)).toString(16)}${x.slice(17, 20)}-${x.slice(20, 32)}`;
          await mark(k);
          const rec = await env.papers.get(k);
          if (!rec) { await env.papers.save(k, record, { reason: 'auto', expectedRevision: 0, ...(got.kind === 'sheet' && { parts: got.parts, changed: true }) }); return; }
          const parts = kindOf(rec) === 'sheet' ? await env.parts(k, rec) : null;
          if (canon(body(key, rec, parts)) === wanted) { if (P().trashed(rec)) await env.papers.untrash(k); return; }
          // The student edited the saved copy after the stopped run. Keep those edits, and use another stable key for
          // Drive's original side; an unchanged retry follows these same keys and never makes a duplicate.
          seed = `copy:${x}:${canon(body(k, rec, parts))}`;
        }
      };
      if (got.kind === 'pdf') return apart();
      try {
        if (got.kind === 'sheet') await env.papers.keep(key, { kind: 'sheet', gz: await env.pack(got.record, got.parts), cells: got.record.cells });
        else await env.papers.keep(key, got.record);
      } catch (e) { if (!(e instanceof RangeError)) throw e; await apart(); }
    };

    // This device's side kept as a version before Drive's is taken (a first meeting where Drive's was edited later).
    const keepMine = async (key, l) => {
      if (kindOf(l.rec) === 'sheet') await env.papers.keep(key, { kind: 'sheet', gz: await env.pack(l.rec, l.parts), cells: l.rec.cells });
      else await env.papers.keep(key, l.rec);
    };

    // This device's document up: its kind's file (a new one when it has none, or the one it had is gone), then its copy.
    // Either one larger than a request goes in the run's last step (up: 'pending'), the copy only once the file is there.
    const push = async (key, h, l, d, folder) => {
      const kind = kindOf(l.rec), b = body(key, l.rec, l.parts), sum = await env.hash(canon(b)), owner = { doc: h, key };
      // Its file or JSON copy past what a transfer carries (in 4.0.1, past one request): it stays here, its last copy in Drive
      // as it was. Told before anything is exported or written (the copy as its push would write it, with room for the ids
      // it names).
      const most = staging ? { file: FILE_MAX, copy: MAX_JSON, out: 4 * FILE_MAX } : { file: BIG, copy: BIG, out: BIG };
      if ((FILES.includes(kind) && Number(l.rec.file?.size ?? l.rec.size) > most.file)
        || new TextEncoder().encode(JSON.stringify({ glaze: 'document', v: 1, ...b, file: 'x'.repeat(64), fileRev: 'x'.repeat(64), updated: 1e13 })).length > most.copy) throw new Fail('large');
      let ex = await env.exportOf(key, l.rec, l.parts);
      if (ex?.bytes?.length > most.out) throw new Fail('large');
      // No file to make here (a PDF's bytes still in its record from before the file store, or gone from this device) and
      // Drive's copy already this one: nothing new to send unless the recorded file still needs its JSON copy.
      if (!ex && d?.json && d.rsum === sum && d.lsum === sum && !d.unsent) return d;
      const base = (ex?.name || `${safe(l.rec.title) || 'Untitled'}${EXT[kind]}`).replace(/\.[^.]+$/, '');
      let file = d?.file || null, fh = d?.fh || null, already = false;
      if ((ex || d?.unsent) && file && d?.json) {
        // Exporting may take time. An outside edit or move since sync checked the file must be reconciled before this
        // upload, even when it fits in one request. A staged upload checks again just before its bytes are sent.
        const F = await meta(file);
        if (F.removed || F.trashed || F.appProperties?.glaze !== 'file' || F.appProperties?.key !== h || (Array.isArray(F.parents) && !F.parents.includes(folder))) return sync(key, h, { E: F, folder });
        if (F.headRevisionId && F.headRevisionId !== fh) {
          if (F.appProperties?.sum === d.fsum || rewritten(F)) return sync(key, h, { E: F, folder });
          // Already this content as Glaze wrote it (an upload of this device's whose answer never came): not sent again,
          // and its copy names the revision Drive holds.
          if (F.appProperties?.sum === sum && unchanged(F)) { fh = F.headRevisionId; already = true; }
          else {
            // Another Glaze's file reached Drive before its JSON. Give that copy time to arrive, then preserve the raw
            // export in Data if its worker never finishes. Detach durably before writing a file of our own.
            if (!await waited(h)) throw new Fail('stale');
            await mark(key); await away([file], h);
            const next = await tagKept(h, await putDoc(h, { ...d, file: null, fh: null, fsum: null, keep: file }, d));
            await unwait(h);
            return push(key, h, l, next, folder);
          }
        }
      }
      // No copy yet, or no file of its own: the file a push left before it stopped (recorded below, or found by its tag when
      // Drive's answer never came), written into only while it is as Glaze wrote it: its head revision the one recorded, or,
      // found by its tag, its bytes' SHA-256 the one Glaze wrote on it (b). One edited outside Glaze since, or in Drive's
      // trash, is kept as it is, and a new file goes beside it; a second one as Glaze wrote it is put away as a losing copy's.
      // Found by its tag in Drive's trash too: one as Glaze wrote it is put away (the student restoring it later finds it in
      // Glaze/Data, never a second file beside the document's), one edited outside Glaze kept as it is.
      if ((ex || d?.unsent) && (!file || !d?.json)) {
        const known = file;
        const found = known ? [await meta(known)] : (await D((c) => c.find(`'${folder}' in parents and appProperties has { key='key' and value='${h}' } and appProperties has { key='glaze' and value='file' }`, { pageSize: 10 })))
          .files.filter((f) => f.appProperties?.key === h && f.appProperties?.glaze === 'file').sort(byId);
        file = null; fh = null;
        for (const F of found) {
          if (F.removed || F.appProperties?.glaze !== 'file' || F.appProperties?.key !== h || (Array.isArray(F.parents) && !F.parents.includes(folder))) continue;
          const glazes = F.id === d?.file ? !!F.headRevisionId && F.headRevisionId === d.fh : unchanged(F), same = F.trashed === false && glazes;
          if (same && !file) { file = F.id; fh = F.headRevisionId || null; }
          else if (glazes) await putAway(F.id, folder);
          else await D((c) => c.patch(F.id, { appProperties: { glaze: 'kept', sum: null } }));
        }
        // Nothing found at all, though a new file's upload went less than WAIT.lag ago (its answer never came): Drive's search may
        // not show it yet, so no second file is made beside it until then.
        const went = !found.length && (await S.get(WAITING))[WAITING]?.[`up:${h}`];
        if (went && now() - (went.since || 0) < WAIT.lag) throw new Fail('stale');
        // Past it, a new file is made, and the folder is listed once more a minute later for the first, should it show then.
        if (went) { const st = await state(); if (!st.again || st.again > now() + WAIT.again) await setState({ again: now() + WAIT.again }); }
      }
      // Its file already holds this content as Glaze wrote it, recorded by a push that stopped before its copy went (unsent):
      // not sent again, only the copy.
      const have = already || (!!d?.unsent && !!file && file === d.file && !!fh && fh === d.fh && d.fsum === sum);
      if (ex && !have) {
        if (!file) await uploading(h);
        // Recorded before the copy goes: a push that stops between the two meets this file's revision next time, so an edit
        // made outside Glaze meanwhile is told from Glaze's own, and sends the copy then (unsent), which may still name a file
        // that is gone, though both sides otherwise read as agreed. A staged upload's answer is written so as it comes.
        const link = { ...(d || { key, h, kind, json: null, jh: null, rsum: null, lsum: null, rev: -1, trashed: false }), fsum: sum, unsent: true };
        const r = await up(`u:${h}:file`, sum, d?.file || d?.json ? file : undefined, async () => {
          const meta = { name: ex.name, appProperties: { glaze: 'file', key: h, sum, b: await bytesSum(ex.bytes) } };
          return { bytes: ex.bytes, id: file, rev: fh, meta, create: { ...meta, mimeType: ex.mime, parents: [folder] }, mime: ex.mime, info: { name: ex.name } };
        }, owner, { doc: h, set: 'file', link });
        if (r) {
          file = r.file.id; fh = r.file.headRevisionId || null;
          await unwait(`up:${h}`);
          await putDoc(h, { ...link, file, fh }, d);
        }
      }
      // updated: Last edited where it was pushed, for a first meeting's later-edited rule (not in the sum: no change by itself).
      const text = JSON.stringify({ glaze: 'document', v: 1, ...b, file, fileRev: fh, updated: Number.isFinite(l.rec.updated) ? l.rec.updated : 0 });
      const copy = { name: `${base}.glaze.json`, appProperties: { glaze: 'doc', key: h, sum, rev: String(l.rec.revision || 0) } };
      const link = { key, h, kind, file, fh, fsum: sum, rsum: sum, lsum: sum, rev: l.rec.revision || 0, trashed: false };
      const r = await up(`u:${h}:json`, await env.hash(text), d?.json || null,
        async () => ({ bytes: new TextEncoder().encode(text), id: d?.json || null, rev: d?.jh ?? null, meta: copy, create: { ...copy, mimeType: JSON_TYPE, parents: [folder] }, mime: JSON_TYPE }), owner, { doc: h, set: 'json', link });
      return putDoc(h, { ...link, json: r.file.id, jh: r.file.headRevisionId || null }, d);
    };
    // Drive's side kept here, recorded before this device's goes up: what follows (and a retry after a push that failed) meets
    // only this device's change, never keeping Drive's side a second time. R: the copy whose side was kept, or null.
    // jh: the copy's head revision as last read or written here (a copy written again with the same sum names its file anew).
    const kept = async (h, d, R) => putDoc(h, { ...d, ...(R && { rsum: R.appProperties?.sum, jh: R.headRevisionId || null }) }, await docOf(h));
    const agreed = async (key, h, R, got, l, d) => putDoc(h, { key, h, kind: got.kind, json: R.id, jh: R.headRevisionId || null, file: got.file, fh: got.fileRev, fsum: got.sum, rsum: got.sum,
      lsum: await sumOf(key, l), rev: l.rec.revision || 0, trashed: false }, d);

    // One document, both sides. R: its JSON copy's metadata from Drive (undefined: not known yet; null: Drive has none;
    // { removed }: deleted for good, or out of reach); E: its kind's file's, when a change named it; files: a full pass's
    // listing of the documents' own files (id → metadata).
    const sync = async (key, h, { R, E, folder, files = null }) => {
      if (!(await state()).on) throw new Fail('off');
      // As this run met it, should a transfer it needs go on in the run's last step (replay).
      const owner = { doc: h, key: key || null, ...(R?.id && { R: R.id }), ...(E?.id && { E: E.id }) };
      let d = await docOf(h), gone = null, revive = false;
      // Met before with one of Drive's two files in its trash and nothing here to restore (meet below): met afresh. Its link
      // stays until this meeting writes another, so a run stopped midway meets it again rather than never.
      if (d?.meet) {
        if (!R?.id || R.removed) R = await meta(d.json);
        d = null; E = undefined;
      }
      key ||= d?.key || null;
      if (key && !syncable(key)) return;
      let l = key ? await local(key) : null;
      let lt = !!l && P().trashed(l.rec);
      // Another device's copy of the same document. One made while this device made its own (first syncs that overlapped):
      // every device keeps the lowest id, met as a first meeting; any other is not this one's. One live while this device's
      // copy is in Drive's trash and the document in Trash (another device that never saw that copy sent the document up
      // again): restored wins, this device's copy comes out of the trash and the other device then meets it as the lowest id.
      // None linked yet (this device's first push stopped before its copy's answer came): met below as its own or another's.
      if (d?.json && R?.id && R.id !== d.json && !R.removed) {
        if (R.id < d.json && !R.trashed) {
          gone = d;
          await away([gone.json, gone.file], h);
          await dropDoc(h, d); d = null;
          await putAway(gone.json, folder); await away([gone.json], null);
        } else {
          revive = d.trashed === true && R.trashed === false;
          R = undefined;
        }
      }
      const named = E;
      if (d && E && E.id !== d.file) E = undefined;
      if (R === undefined) R = d?.json ? await meta(d.json) : d || (!lt && l) ? await lookup(h, folder) : null;
      // This device's first push stopped before its copy's answer came (its file recorded): a copy naming that file is its own,
      // as Drive took it, and linked so; another device's is met as a first meeting, this device's file put away as a losing
      // copy's is.
      // Both sides agreed on what that push sent (fsum): a copy changed since is another device's change, and this device's
      // own is weighed against what it sent, never taken as one not yet sent.
      if (d && !d.json && R && !R.removed) {
        const j = await readCopy(R, h, key, owner);
        if (j.file && j.file === d.file) d = await putDoc(h, { ...d, json: R.id, jh: R.headRevisionId || null, rsum: d.fsum ?? j.sum, lsum: d.fsum ?? null, rev: -1, unsent: false }, d);
        else { gone = d; await away([gone.file], h); await dropDoc(h, d); d = null; }
      }
      // This device's copy moved out of the Glaze folder (put away by the device whose copy it was, as above, or moved by
      // the student): no longer the document's; the folder's copy is, met as a first meeting, or this device's goes up anew.
      if (d && R && !R.removed && R.id === d.json && Array.isArray(R.parents) && !R.parents.includes(folder)) {
        await dropDoc(h, d); d = null;
        R = !lt && l ? await lookup(h, folder) : null;
      }

      if (!d) {
        // Its copy gone for good: another one live (a device that sent it up again) is the document's now, here or not.
        if (R?.removed) R = await lookup(h, folder);
        if (!R) { if (l && !lt) await push(key, h, l, null, folder); return; }
        // In Drive's trash and in Trash here, or never here: nothing to meet. Met by its tag alone, its copy says whether this
        // device holds it (a download stopped before its link was kept, say).
        if (R.trashed && (lt || (!l && key))) return;
        let j = await readCopy(R, h, key, owner);
        // Met by its tag alone (Drive's changes) while this device holds that document too, unlinked (written before its first
        // push, or its link let go): a first meeting with this device's own, never a download over it.
        if (!key && await env.papers.get(j.key)) return sync(j.key, h, { R, folder, files });
        // Trash, as for a document both sides moved: restored wins. Drive's side is in its trash when either file is; this
        // device's restores it, the file first (a device meeting it between finds both out). One in Trash here comes out when
        // Drive's is live. With nothing here to restore, a copy out of the trash beside a file still in it waits, linked
        // (meet) so that either file's next change meets it again.
        // Its file deleted for good in Drive (lost) weighs as Drive's side in Trash, as it does for a linked document: one
        // live here is restored, its own file going up again (a PDF's or deck's other side only from bytes this device
        // holds); one in Trash here has its copy follow into Drive's trash; with nothing here, nothing is taken.
        const F = j.file ? (files?.get(j.file) || await meta(j.file)) : null, ft = !!F && !F.removed && F.trashed === true, lost = !!F?.removed;
        if (R.trashed || ft || lost) {
          if (!l || lt) {
            if (ft && !R.trashed) await putDoc(h, { key: j.key, h, kind: j.kind, json: R.id, file: j.file, meet: true }, null);
            else if (lost && lt && !R.trashed) await trashTo(R.id, true);
            return;
          }
          if (ft) await trashTo(j.file, false);
          if (R.trashed) await trashTo(R.id, false);
          R = { ...R, trashed: false, explicitlyTrashed: false };
        } else if (lt) { await env.papers.untrash(key); l = await local(key); lt = false; }
        let restore = null;
        if (lost) {
          // Once its replacement lands, a retry must finish this restoration, not follow the copy's deleted file again.
          restore = { key, h, kind: kindOf(l.rec), json: R.id, jh: R.headRevisionId || null, file: null, fh: null, fsum: null,
            rsum: j.sum, lsum: null, rev: -1, trashed: false };
          const ref = j.record?.file;
          if (FILES.includes(j.kind) && !(P().isRef(ref) && await env.files.has(ref.hash))) return push(key, h, l, restore, folder);
          j = { ...j, file: null, fileRev: null };
        }
        const got = await finish(j, h, owner, ft ? { ...F, trashed: false } : F, lost);
        if (lost) got.external = true; // sent up again below, with a file of its own
        // A first meeting must also give the document a file in Glaze when its copy still names a file moved elsewhere
        // (or one another device let go). Its bytes can be read above, but that id must never be adopted or written again.
        if (F && !lost && (F.appProperties?.glaze !== 'file' || F.appProperties?.key !== h || (Array.isArray(F.parents) && !F.parents.includes(folder)))) {
          got.file = null; got.fileRev = null; got.external = true;
        }
        if (gone?.file) { if (gone.file !== got.file) await putAway(gone.file, folder); await away([gone.file], null); }
        // A whole link, should this device's own push of it wait for the run's last step: its key, and Drive's copy as met.
        const source = { key: key || got.key, h, kind: l ? kindOf(l.rec) : got.kind, jh: R.headRevisionId || null, rsum: j.sum, lsum: null, rev: -1, trashed: false, ...restore, json: R.id, file: got.file, fh: got.fileRev, fsum: got.sum };
        // Marked before it is written: a worker stopped before its link lands meets it again on the next run, never leaving a
        // document here that no run goes back to.
        if (!l) { await mark(got.key); const now2 = await take(got.key, null, got); if (got.external) return push(got.key, h, now2, source, folder); await agreed(got.key, h, R, got, now2, null); return; }
        if ((await sumOf(key, l)) !== got.sum) {
          // Both hold it, as with Restore: the later edited stays current, the other kept beside it (a PDF: both documents).
          if (got.kind !== 'pdf' && got.kind === kindOf(l.rec) && got.updated > (l.rec.updated || 0)
            && await keepMine(key, l).then(() => true, (e) => { if (e instanceof RangeError) return false; throw e; })) {
            const now2 = await take(key, l, got);
            if (got.external) return push(key, h, now2, source, folder);
            await agreed(key, h, R, got, now2, null);
            return;
          }
          await keepOther(key, l, got);
          await kept(h, { key, h, kind: kindOf(l.rec), ...source, lsum: null, rev: -1, trashed: false }, R);
          return sync(key, h, { folder });
        }
        if (got.external) return push(key, h, l, source, folder);
        await agreed(key, h, R, got, l, null);
        return;
      }

      // A file let go as edited outside Glaze (below) whose mark didn't land, the run stopping between: marked now.
      if (d.keep) d = await tagKept(h, d);
      // Follow a same-content copy's new file before weighing Trash or deletion: the old kept file is no longer this
      // document's. Its change must not move the replacement into Trash, nor supply bytes for it. So too for a copy with new
      // content beside the file this device knew deleted for good (another device kept it and wrote a file of its own).
      if (R && !R.removed && (R.appProperties?.sum === d.rsum || E?.removed) && R.headRevisionId && R.headRevisionId !== d.jh) {
        const j = await readCopy(R, h, key, owner);
        const moved = !!j.file && (j.file !== d.file || (j.fileRev ?? null) !== (d.fh ?? null));
        // This device's own new file, its copy not yet sent (another device wrote the document one at the same time): put
        // away as a losing copy's, recorded before its link goes.
        if (moved && d.unsent && d.file && d.file !== j.file) await away([d.file], h);
        d = await putDoc(h, { ...d, jh: R.headRevisionId, ...(moved && { file: j.file, fh: j.fileRev ?? null, fsum: j.sum }) }, d);
        if (moved) E = named?.id === d.file ? named : files?.get(d.file) || await meta(d.file);
      }
      // Deleted for good in Drive, either file: into Trash here, the other file into Drive's trash. Its file deleted for good
      // while its copy came out of Drive's trash (in Trash on both sides before): restored wins, with a file of its own again.
      if (E?.removed && R && !R.removed && R.trashed === false && d.trashed === true) { d = await putDoc(h, { ...d, file: null, fh: null, fsum: null }, d); E = undefined; }
      // Its copy deleted for good while another device's is live (one that sent the document up again meanwhile): that one is
      // the document's now, met as a first meeting (restored wins), never left behind with the document in Trash here.
      if (R?.removed) { const other = await lookup(h, folder); if (other && !other.trashed && other.id !== d.json) { await dropDoc(h, d); return sync(key, h, { R: other, folder, files }); } }
      if (R?.removed || E?.removed) {
        if (l && !lt) await env.papers.trash(key);
        if (R?.removed) { await trashTo(d.file, true); await dropDoc(h, d); return; }
        await trashTo(d.json, true);
        await putDoc(h, { ...d, file: null, fh: null, trashed: true }, d);
        return;
      }
      if (!R) { // a document this device knew whose copy it can no longer find: up again as new
        if (l && !lt) await push(key, h, l, { ...d, json: null }, folder);
        // Deleted for good here before its copy ever went (a first push stopped between its file and its copy): its file
        // into Drive's trash, as for one whose copy went.
        else if (!l) { if (!d.trashed) await trashTo(d.file, true); await dropDoc(h, d); }
        return;
      }
      // Deleted for good here: Drive's files into Drive's trash, never further. One restored in Drive meanwhile comes back.
      if (!l) {
        if (d.trashed && R.trashed === false) { await dropDoc(h, d); return sync(null, h, { R, folder }); }
        if (!d.trashed) { await trashTo(d.json, true); await trashTo(d.file, true); }
        await dropDoc(h, d);
        return;
      }

      // Trash: each side's move since they last agreed; both moved apart, restored wins.
      const was = d.trashed === true, rt = typeof R.trashed === 'boolean' ? R.trashed : null, et = E && typeof E.trashed === 'boolean' ? E.trashed : null;
      const there = revive ? false : [rt, et].find((x) => x !== null && x !== was);
      let to = was;
      if (lt !== was && there !== undefined) to = lt && there;
      else if (lt !== was) to = lt;
      else if (there !== undefined) to = there;
      // Out of Trash here because Drive's side came back (restored wins): its content is weighed as at a first meeting below.
      const revived = !!d.revived || (lt && !to);
      if (to !== was || (rt !== null && rt !== to) || (et !== null && et !== to)) {
        // Keep the first-meeting comparison across a stopped restore or a staged download, before untrash changes the
        // local record. Only agreed/push clears this marker once the content has been reconciled.
        if (lt && !to && !d.revived) d = await putDoc(h, { ...d, revived: true }, d);
        if (to !== lt) await (to ? env.papers.trash(key) : env.papers.untrash(key));
        // Into Drive's trash the copy first, out of it the file first: a device meeting the document between the two moves
        // never finds its copy out of the trash with its file still in it.
        // Restored, its file deleted for good meanwhile: the document gets a file of its own again (as one with none).
        const moves = [[rt !== to, d.json], [!!d.file && et !== to, d.file]];
        let lost = false;
        for (const [go, id] of to ? moves : moves.reverse()) if (go && !await trashTo(id, to) && !to && id === d.file) lost = true;
        d = await putDoc(h, { ...d, trashed: to, ...(lost && { file: null, fh: null, fsum: null }) }, d);
        if (to) return;
        l = await local(key);
      }
      if (to) return;

      // Content.
      const ldirty = await dirty(key, l, d), rdirty = R.appProperties?.sum !== d.rsum;
      let force = !d.file || !!d.unsent;
      if (d.file && !E && ldirty) E = await meta(d.file);
      if (E?.removed) { await env.papers.trash(key); await trashTo(d.json, true); await putDoc(h, { ...d, file: null, fh: null, trashed: true }, d); return; }
      if (E && E.headRevisionId && E.headRevisionId !== d.fh && (E.appProperties?.sum === d.fsum || rewritten(E)) && E.appProperties?.glaze === 'file'
        && E.appProperties?.key === h && (!Array.isArray(E.parents) || E.parents.includes(folder))) {
        if (FILES.includes(d.kind || kindOf(l.rec))) {
          // A PDF or deck replaced in Drive: its new bytes are Drive's side.
          const copy = rdirty ? await linkedCopy(R, h, key, owner) : null;
          if (rdirty && !copy) return;
          const bytes = await down(`d:${h}:file`, E, FILE_MAX, owner), ref = await env.files.put(bytes, E.mimeType || '');
          const base = rdirty ? copy.record : strip(l.rec);
          const got = { kind: kindOf(l.rec), record: { ...base, kind: kindOf(l.rec), file: { hash: ref.hash, size: ref.size, type: ref.type }, size: ref.size }, parts: null, file: d.file, fileRev: E.headRevisionId, sum: null };
          if (ldirty) await keepOther(key, l, got);
          else l = await take(key, l, got);
          return push(key, h, l, await kept(h, { ...d, fh: E.headRevisionId }, rdirty ? R : null), folder);
        }
        // A .docx or .xlsx edited outside Glaze stays as it is; the document gets a file of its own again.
        // Detach durably before any more Drive writes: a failed upload or stopped worker must never reuse this id.
        // Once marked kept, its change no longer names a Glaze file. Retain a local retry before detaching so a lost
        // answer (or stopped worker) cannot leave the document without a file and no change left to repair it.
        await mark(key);
        d = await tagKept(h, await putDoc(h, { ...d, file: null, fh: null, fsum: null, keep: d.file }, d));
        force = true;
      } else if (E && !E.removed && E.id === d.file && (E.appProperties?.glaze !== 'file' || E.appProperties?.key !== h || (Array.isArray(E.parents) && !E.parents.includes(folder)))) {
        // One another device kept so (or anything else no longer Glaze's file): never written again.
        await putDoc(h, { ...d, file: null, fh: null, fsum: null }, d);
        Object.assign(d, { file: null, fh: null, fsum: null });
        force = true;
      }
      if (rdirty) {
        const got = await linkedCopy(R, h, key, owner);
        if (!got) return;
        // Both changed to the same thing (another device took what this one pushed only halfway): nothing to keep apart, unless
        // the file it names is no longer this document's Glaze file as that copy wrote it (let go above as edited outside
        // Glaze): then a file of its own goes up.
        if (ldirty && (await sumOf(key, l)) === got.sum) {
          if (!force || !got.file || got.external || await adopt(got, h, folder)) { await agreed(key, h, R, got, l, d); return; }
          return push(key, h, l, { ...d, json: R.id, jh: R.headRevisionId || null }, folder);
        }
        // Then this device's goes up as a change of its own, into the file Drive's copy names (another device may have left
        // the one this device knew) and as that file stands (edited outside Glaze since: kept as it is).
        if (ldirty) { await keepOther(key, l, got); await kept(h, { ...d, ...(got.file && { file: got.file, fh: got.fileRev, fsum: got.sum }) }, R); return sync(key, h, { folder }); }
        // Brought back from Trash here by Drive's side, which holds an older edit than this device's (another device back on its
        // account sending its own older copy up, say): never taken over this one. Both kept, this device's current and sent
        // up, Drive's beside it, as at a first meeting.
        if (revived && got.updated < (l.rec.updated || 0) && (await sumOf(key, l)) !== got.sum) {
          await keepOther(key, l, got);
          await kept(h, { ...d, ...(got.file && { file: got.file, fh: got.fileRev, fsum: got.sum }), lsum: null, rev: -1 }, R);
          return sync(key, h, { folder });
        }
        const now2 = await take(key, l, got);
        if (force && got.file && !got.external && await adopt(got, h, folder)) { await agreed(key, h, R, got, now2, d); return; }
        if (force || got.external) return push(key, h, now2, { ...d, json: R.id, jh: R.headRevisionId || null }, folder);
        await agreed(key, h, R, got, now2, d);
        return;
      }
      if (ldirty || force) await push(key, h, l, d, folder);
    };
    // A Glaze file whose bytes are no longer the ones Glaze wrote on it (b, against Drive's checksum when it gives one): edited
    // outside Glaze whatever sum it carries, as after an upload Drive took whose answer never came (its sum there, its
    // revision unknown here).
    const rewritten = (F) => !!F?.appProperties?.b && !!F.sha256Checksum && String(F.sha256Checksum).toLowerCase() !== F.appProperties.b;
    // No Glaze file of its own here (none yet, or the one it had is no longer Glaze's): the one Drive's copy names, while it is
    // still this document's Glaze file and not edited outside Glaze since that copy was written. Never a new one beside it.
    // One edited outside since is kept as it is, and a new one goes up. → whether it is the document's
    const adopt = async (got, h, folder) => {
      const F = await meta(got.file);
      const ours = !F.removed && F.trashed === false && F.appProperties?.glaze === 'file' && F.appProperties?.key === h && (!Array.isArray(F.parents) || F.parents.includes(folder));
      const outside = !!F.headRevisionId && F.headRevisionId !== got.fileRev && (F.appProperties?.sum === got.sum || rewritten(F));
      if (ours && !outside) return true;
      if (ours && !FILES.includes(got.kind)) await D((c) => c.patch(got.file, { appProperties: { glaze: 'kept', sum: null } }));
      return false;
    };
    // A file let go as edited outside Glaze, recorded on the document (keep) until Glaze's properties on it say so: never the
    // document's file again, nor counted as one. → the document's record
    const tagKept = async (h, d) => {
      try { await D((c) => c.patch(d.keep, { appProperties: { glaze: 'kept', sum: null } })); } catch (e) { if (e?.why !== 'missing') throw e; }
      return putDoc(h, { ...d, keep: null }, d);
    };
    // Drive's copy of a linked document, unless the file it names is in Drive's trash: that file's own change (later in the
    // changes, or a full pass) moves the document into Trash or back; till then nothing is taken. → the copy, or null
    const linkedCopy = (R, h, key, owner) => fetchCopy(R, h, key, owner).catch((e) => { if (e?.why === 'trashed') return null; throw e; });
    // A copy that lost to another of the same document, put away in Glaze/Data: out of the folder the student browses and
    // every search, so no device links to it anew, and never in Drive's trash, so a device still linked to it loses nothing
    // (it writes there until the folder's copy changes, then meets that one).
    const putAway = async (id, folder) => {
      const f = id ? await meta(id) : null;
      if (!f || f.removed || !(f.parents || []).includes(folder)) return;
      const data = await converge(D, { parent: folder, tag: 'data', name: 'Data' });
      await D((c) => c.patch(id, {}, undefined, { add: data, remove: [folder] }));
    };
    // A losing copy's files still to be put away (storage.local driveSyncAway: id → its document's tag), recorded before its
    // link goes, so a run that stopped first finishes the move on the next. h null: done.
    const away = (ids, h) => held('away', async () => {
      const m = (await S.get(AWAY))[AWAY] || {};
      for (const id of ids.filter(Boolean)) { if (h) m[id] = h; else delete m[id]; }
      await S.set({ [AWAY]: m });
    });
    // Those whose document met the folder's copy since: each moved unless it is that copy's own (a file both shared); one
    // whose document hasn't yet waits.
    const tidy = async (folder) => {
      for (const [id, h] of Object.entries((await S.get(AWAY))[AWAY] || {})) {
        const d = await docOf(h);
        if (!d) continue;
        if (id !== d.json && id !== d.file) await putAway(id, folder);
        await away([id], null);
      }
    };
    // The JSON copy Drive holds for h, if another device made one first: one out of Drive's trash first, then the oldest id
    // (one in the trash is weighed as Trash, never sent up again beside).
    const lookup = async (h, folder) => {
      const r = await D((c) => c.find(`'${folder}' in parents and appProperties has { key='key' and value='${h}' } and appProperties has { key='glaze' and value='doc' }`, { pageSize: 10 }));
      return r.files.filter((f) => f.appProperties?.key === h).sort((a, b) => (!!a.trashed - !!b.trashed) || (a.id < b.id ? -1 : 1))[0] || null;
    };
    // A document Drive's copy of can't be read is passed over; one that met a write here or a file still moving
    // (stale, or the paper store's refusal) is marked to be tried again next run. Drive's own trouble stops the run.
    // → 'pending' for one whose file waits for the run's last step.
    const one = (key, h, hint) => held(`doc:${h}`, async () => (await docHeld(h, hint) ? 'pending' : sync(key, h, hint))).then(async (r) => {
      const k = key || (await docOf(h))?.key;
      if (k && r !== 'pending') await tooLarge('docs', k, false);
      return r;
    }, async (e) => {
      // Too large to sync: passed over, marked while this device holds it.
      if (e?.why === 'large') { const k = key || (await docOf(h))?.key; if (k && await env.papers.get(k)) await tooLarge('docs', k, true); return; }
      if (e?.why === 'pending') return 'pending';
      // Refused by Drive for a reason it doesn't name as busy or full (denied): passed over this run, still marked if it was
      // changed here, so it goes up once Drive takes it.
      if (SKIP.has(e?.why)) {
        console.warn('Sync to Google Drive: passed over', h, e.why);
        seen.skipped[e.why] = (seen.skipped[e.why] || 0) + 1;
        const k = e.why === 'denied' && (key || (await docOf(h))?.key);
        if (k) await mark(k);
        return;
      }
      if (e instanceof Fail ? e.why !== 'stale' : typeof e?.why === 'string') throw e;
      console.warn('Sync to Google Drive: again next run', h, e);
      const k = key || (await docOf(h))?.key;
      if (k) await mark(k);
      else throw e; // A first download raced a local save: keep its change page available for the next run.
    });

    // ---- the folder: the one Glaze made (found by its tag, so a second device finds the first's), or a new one.
    const folderOf = async (st) => {
      let mine = st.folder || null;
      if (mine) {
        const f = await meta(mine);
        // In Drive's trash (the student's doing; one merged into another is followed instead): Sync stops and says so.
        if (!f.removed && f.trashed && f.appProperties?.glaze !== 'merged') throw new Fail('folder');
        if (f.removed) {
          // Gone for good: everything goes up again into a new one; nothing here goes to Trash for it.
          await forget();
          await setState({ folder: null, token: null });
          mine = null;
        }
      }
      // Another device's made at the same time: the one with the lowest id, its own put away in that one's Data.
      const id = await converge(D, { tag: 'root', name: NAME, mine, hide: (w) => converge(D, { parent: w, tag: 'data', name: 'Data' }) });
      if (id !== mine) await setState({ folder: id });
      return id;
    };

    // Everything, both sides: the first run, and again whenever the page token is lost.
    // Every JSON copy in the folder, in Drive's trash too (a first meeting weighs it as Trash, never sending the document up
    // again beside it): per document, one out of the trash first, then the lowest id. → h → its metadata
    const copies = async (folder) => {
      const remote = new Map();
      let page = null;
      do {
        const r = await D((c) => c.find(`'${folder}' in parents and appProperties has { key='glaze' and value='doc' }`, { pageToken: page }));
        for (const f of r.files) {
          const k = f.appProperties?.key, was = HASH.test(k || '') && remote.get(k);
          if (HASH.test(k || '') && (!was || (!!was.trashed !== !!f.trashed ? !f.trashed : f.id < was.id))) remote.set(k, f);
        }
        page = r.nextPageToken || null;
      } while (page);
      return remote;
    };
    const full = async (st) => {
      const folder = await folderOf(st);
      const token = await D((c) => c.startToken());
      const dirt = (await S.get(DIRTY))[DIRTY] || {};
      const remote = await copies(folder);
      let page = null;
      // Each document's own file too, in Drive's trash or not: one trashed or edited while no change could say so (Sync off,
      // or the token lost) is met as its change would have been.
      const own = new Map();
      do {
        const r = await D((c) => c.find(`'${folder}' in parents and appProperties has { key='glaze' and value='file' }`, { pageToken: page }));
        for (const f of r.files) own.set(f.id, f);
        page = r.nextPageToken || null;
      } while (page);
      // A missing list entry may be search lag or a permanent deletion: ask for the linked file before taking a new token.
      const E = async (d) => d?.file ? own.get(d.file) || await meta(d.file) : undefined;
      const seen = new Set(), waiting = new Set();
      for (const row of await env.papers.list()) {
        if (!syncable(row.key) || !KINDS.includes(row.kind || 'paper')) continue;
        const h = await hk(row.key);
        seen.add(h);
        const d = await docOf(h);
        const R = remote.get(h) || null;
        if (await one(row.key, h, { R: R || (d?.json ? undefined : null), E: await E(d), folder, files: own }) === 'pending') waiting.add(row.key);
      }
      // One only Drive holds, in its trash and never linked here: nothing to meet (each device's own were met above).
      for (const [h, R] of remote) if (!seen.has(h)) { seen.add(h); const d = await docOf(h); if (d || !R.trashed) await one(null, h, { R, E: await E(d), folder, files: own }); }
      for (const k of (await S.keys()).filter((x) => x.startsWith(DOC))) if (!seen.has(k.slice(DOC.length))) await one(null, k.slice(DOC.length), { E: await E(await docOf(k.slice(DOC.length))), folder, files: own });
      for (const F of own.values()) await held(`doc:${F.appProperties?.key}`, () => stray(F, folder));
      for (const [k, n] of Object.entries(dirt)) if (!waiting.has(k)) await unmark(k, n);
      if (more) await more.full(hooks(folder));
      await setState({ token, again: now() + WAIT.again });
    };
    // The copies listed again, once, WAIT.again after a full pass: one Drive's search didn't show then (made just before that
    // pass's page token, so its change never comes either) is met now, as that pass would have; one this device is linked to
    // already is passed over. The records too (background/drive-store.js recheck).
    const recheck = async (folder) => {
      for (const [h, R] of await copies(folder)) { const d = await docOf(h); if (d ? d.json !== R.id : !R.trashed) await one(null, h, { R, folder }); }
      for (const F of await owns(folder)) await stray(F, folder);
      if (more?.recheck) await more.recheck(hooks(folder));
      await setState({ again: 0 });
    };
    // Every document's own file in the folder, in Drive's trash too.
    const owns = async (folder) => {
      const out = [];
      let page = null;
      do {
        const r = await D((c) => c.find(`'${folder}' in parents and appProperties has { key='glaze' and value='file' }`, { pageToken: page }));
        out.push(...r.files);
        page = r.nextPageToken || null;
      } while (page);
      return out;
    };
    // A Glaze file of a document beside the one its copy names (an upload whose answer never came while Drive's search didn't
    // show it, an old file the student restored from Drive's trash): while the copy is the one this device agreed with, as
    // Glaze wrote it it is put away in Glaze/Data (a losing copy's), and edited outside Glaze it is kept as it is.
    const stray = async (F, folder) => {
      const h = F?.appProperties?.key, d = HASH.test(h || '') ? await docOf(h) : null;
      // One whose upload is on its way: its answer, once written, may name this very file.
      if (d && await docHeld(h)) return;
      if (!d?.json || !d.file || F.id === d.file || F.removed || F.trashed !== false || F.appProperties?.glaze !== 'file' || !(F.parents || []).includes(folder)) return;
      const R = await meta(d.json);
      if (R.removed || R.trashed !== false || R.appProperties?.sum !== d.rsum || (d.jh && R.headRevisionId !== d.jh)) return;
      if (unchanged(F)) await putAway(F.id, folder);
      else await D((c) => c.patch(F.id, { appProperties: { glaze: 'kept', sum: null } }));
    };
    // What changed in Drive since the token, a page at a time, each page's documents done before the token moves past it.
    const pull = async (st, folder) => {
      let token = st.token;
      for (;;) {
        let r;
        try { r = await D((c) => c.changes(token)); } catch (e) { if (e.why === 'bad' || e.why === 'missing') { await setState({ token: null }); return full(await state()); } throw e; }
        const docs = new Map(), at = (h) => (docs.has(h) ? docs.get(h) : docs.set(h, {}).get(h));
        for (const c of r.changes) {
          if (c?.changeType && c.changeType !== 'file') continue;
          const f = c?.file;
          if (c?.removed || !f) {
            const h = typeof c?.fileId === 'string' && (await S.get(FILE + c.fileId))[FILE + c.fileId];
            const d = h && await docOf(h);
            if (d?.json === c.fileId) at(h).R = { id: c.fileId, removed: true };
            else if (d?.file === c.fileId) at(h).E = { id: c.fileId, removed: true };
            continue;
          }
          const h = f.appProperties?.key, role = f.appProperties?.glaze;
          if (!HASH.test(h || '') || !['doc', 'file'].includes(role)) continue;
          if (role === 'doc' && f.mimeType === JSON_TYPE) {
            const x = at(h), out = (g) => Array.isArray(g?.parents) && !g.parents.includes(folder);
            // Two copies in one page: one out of Drive's trash, then the lower id, in the folder; one of this device's own moved
            // out of it, when nothing else came.
            if (!out(f)) { if (!x.R || x.R.id === f.id || out(x.R) || (!f.trashed && !x.R.removed && (x.R.trashed || f.id < x.R.id))) x.R = f; }
            else if (!x.R && (await S.get(FILE + f.id))[FILE + f.id] === h) x.R = f;
          }
          else if (role === 'file') { at(h).E = f; (at(h).files ||= []).push(f); }
        }
        for (const [h, { files, ...x }] of docs) {
          const d = await docOf(h);
          if (!d && !x.R) continue;
          await one(null, h, { ...x, folder });
          for (const f of files || []) await held(`doc:${h}`, () => stray(f, folder));
        }
        if (more) await more.changes(r.changes, hooks(folder));
        token = r.nextPageToken || r.newStartPageToken;
        await setState({ token });
        if (!r.nextPageToken) return;
      }
    };
    // The documents saved here since their last push.
    const sweep = async (folder) => {
      for (const [key, n] of Object.entries((await S.get(DIRTY))[DIRTY] || {})) {
        if (syncable(key) && await one(key, await hk(key), { folder }) === 'pending') continue; // still marked till it lands
        await unmark(key, n);
      }
    };

    // Marks for documents no longer here (deleted while no run met them, or once their link went) let go: Settings never
    // counts them.
    const prune = async () => {
      for (const k of Object.keys((await S.get(LARGE))[LARGE]?.docs || {})) if (!await env.papers.get(k)) await tooLarge('docs', k, false);
    };
    const hooks = (folder) => ({ D, folder, state: setState, up, down, large: (id, on) => tooLarge('recs', id, on),
      move: { get: moveOf, drop: dropMove, hold: (slot, R, own) => holds([slot], { R }, own) } });
    // ---- runs. o.full: everything (turning it on); o.push: only what was saved here.
    const runNow = async (o = {}) => {
      runStop = stopped;
      let st = await state();
      if (!st.on) return { ok: false, why: 'off' };
      const who = await Promise.resolve().then(env.account).catch(() => null);
      if (!who) { await setState({ problem: 'connect', busy: 0 }); return { ok: false, why: 'connect' }; }
      if (st.account && st.account !== who) {
        await forget();
        await S.set({ [STATE]: { on: false, off: true, problem: 'account' } });
        return { ok: false, why: 'account' };
      }
      // The wait holds off saves' runs; a start, Documents or Writer opening, or coming back online tries at once after a
      // run that only failed to reach Drive.
      if (!o.full && st.wait && now() < st.wait && !(o.poke && st.problem === 'network')) return { ok: false, why: 'later' };
      if (!st.account) st = await setState({ account: who });
      runAccount = who;
      client = env.drive(active);
      await setState({ busy: now() });
      try {
        if (!staging) for (const slot of Object.keys(await moves())) await dropMove(slot);
        if (o.full || !st.folder || !st.token) await full(st);
        else {
          const folder = await folderOf(st);
          // Another Glaze took this one's place (one made at the same time, or the old one restored from Drive's trash): what
          // was in it before this device's page token never comes as a change, so everything is met again, as on a first run.
          if (folder !== st.folder) await full(await state());
          else {
            if (!o.push) await pull(await state(), folder);
            if (!o.push && st.again && now() >= st.again) await recheck(folder);
          }
        }
        await sweep((await state()).folder);
        await tidy((await state()).folder);
        if (more) await more.sweep(hooks((await state()).folder));
        await prune();
        await transfers((await state()).folder);
        await setState({ last: now(), problem: null, fails: 0, wait: 0, busy: 0 });
        return { ok: true };
      } catch (e) {
        const why = whyOf(e), was = await state();
        if (why === 'off') { await setState({ busy: 0 }); return { ok: false, why }; }
        if (why === 'stale') console.warn('Sync to Google Drive:', e);
        const fails = (was.fails || 0) + 1;
        await setState({ problem: why, busy: 0, fails, wait: now() + Math.min(WAIT.most, WAIT.run * 2 ** (fails - 1)) });
        return { ok: false, why };
      } finally { client = null; }
    };
    const tracked = async (o) => {
      const at = now(), kind = o.full ? 'full' : o.push ? 'push' : o.poke ? 'poke' : 'run';
      seen.runs++; seen.running++;
      try { const r = await runNow(o); seen.last = { at, ms: now() - at, kind, ok: !!r?.ok, ...(r?.why && { why: reportReason(r.why) }) }; return r; }
      catch (e) { seen.last = { at, ms: now() - at, kind, ok: false, why: reportReason(whyOf(e)) }; throw e; }
      finally { seen.running--; }
    };
    const run = async (o = {}) => {
      let waiting = !!o.push;
      if (waiting) seen.waitingPushes++;
      try {
        return await held('run', () => {
          if (waiting) { seen.waitingPushes--; waiting = false; }
          return tracked(o);
        });
      } finally {
        if (waiting) seen.waitingPushes--; // The lock request failed before its callback ran.
      }
    };

    // Settings' switch. On: bound to the account connected now, and a full run. → that run's answer, or { ok: true } off.
    let switching = 0;
    const set = async (on) => {
      const request = ++switching;
      if (!on) { stopped++; await setState({ on: false, off: true, busy: 0 }); cancel?.(); cancel = null; return { ok: true }; }
      const who = await Promise.resolve().then(env.account).catch(() => null);
      if (request !== switching) return { ok: false, why: 'off' };
      if (!who) return { ok: false, why: 'connect' };
      // Enabling, including a deliberate account switch, waits for the previous run before replacing its bookkeeping.
      return held('run', async () => {
        if (request !== switching) return { ok: false, why: 'off' };
        const st = await state(), changed = st.account && st.account !== who;
        if (changed) await forget();
        // No page token until this full pass completes: what was saved here while off (never marked) goes up on a later full
        // pass if this one stops short, never left behind by a run reading only the changes since a token from before.
        await setState({ ...(changed && { folder: null, data: null, moving: null, backups: null, snap: null, snapSkip: null, last: null }),
          token: null, again: 0, on: true, off: false, account: who, problem: null, wait: 0, fails: 0 }, () => request === switching);
        if (request !== switching) return { ok: false, why: 'off' };
        return tracked({ full: true });
      });
    };
    // A document written here (the worker's storage listener): pushed once saving pauses.
    let cancel = null;
    const touched = async (key) => {
      if (!syncable(key) || !(await state()).on) return;
      await mark(key);
      await nudge();
    };
    // Something else Glaze keeps changed (background/drive-store.js stamps it): a push once saving pauses.
    const nudge = async () => {
      if (!(await state()).on) return;
      cancel?.();
      cancel = timer(() => { cancel = null; return run({ push: true }); }, WAIT.push);
    };
    // Documents or Writer opened, the browser started or came online: a run, at most every WAIT.pull.
    let poked = 0;
    const poke = async () => {
      if (now() - poked < WAIT.pull || !(await state()).on) return null;
      poked = now();
      return run({ poke: true });
    };
    // busy: a run under way (one a stopped worker left counts for two minutes at most).
    const status = async () => { const s = await state(); return { on: !!s.on, last: s.last || null, problem: s.problem || null, busy: !!s.busy && now() - s.busy < 120e3 }; };
    globalThis.GZ_DIAG?.state?.('drive', () => ({ runs: seen.runs, running: seen.running > 0, pushQueued: !!cancel || seen.waitingPushes > 0, staging, last: seen.last, skipped: { ...seen.skipped } }));
    return { set, run, touched, nudge, poke, status };
  };

  return { STATE, DOC, FILE, DIRTY, MOVES, WAIT, KINDS, BIG, Fail, canon, strip, body, converge, create };
})();
if (typeof module !== 'undefined') module.exports = GZ_DRIVE_SYNC;
