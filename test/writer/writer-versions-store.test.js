// Version histories (writerVersions:<k>) live in the worker's file store (documents/doc-files.js history, v:<k> in glaze-docs),
// not storage.local, so no page hears a history change. A list from before the move is read where it is, joined with the
// store's, and moved (copy, read back, then delete) at start; a stop at any step loses nothing. Backups carry them both ways.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../../extension/documents/doc-files.js');
const PA = require('../../extension/writer/writer-papers.js');
const B = require('../../extension/background/backup.js');
const { fakeIDB } = require('../helpers/fake-idb.cjs');
globalThis.GZ_WRITER_STYLES = require('../../extension/writer/writer-styles.js');

const K = PA.keyOf({ school: 'bb.school.test', user: '_900_1', course: '_101_1', content: '_7_1' });
const VK = `writerVersions:${K}`, PK = `writerPaper:${K}`;
const doc = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const words = (n, w = 'word') => Array.from({ length: n }, () => w).join(' ');
// storage.local in memory, with every key a write or a removal touched (what onChanged would deliver).
const local = (data = {}) => {
  const touched = [];
  return { data, touched,
    get: async (k) => structuredClone(k === null ? data : Object.fromEntries([].concat(k).filter((x) => x in data).map((x) => [x, data[x]]))),
    set: async (o) => { touched.push(...Object.keys(o)); Object.assign(data, structuredClone(o)); },
    remove: async (ks) => { for (const k of [].concat(ks)) if (k in data) { touched.push(k); delete data[k]; } },
    getKeys: async () => Object.keys(data) };
};
const setup = (data) => {
  const { indexedDB, IDBKeyRange } = fakeIDB(), db = F.idb(indexedDB, 'glaze-docs', IDBKeyRange), l = local(data);
  const files = F.store(db), history = F.history(db, l);
  const rows = () => indexedDB.dbs.get('glaze-docs')?.get('files') || new Map();
  return { db, l, files, history, rows };
};
const legacyList = (n, at = 1e12) => Array.from({ length: n }, (_, i) => ({ id: `old-${i}`, at: at - i * 1000, reason: 'auto', kind: 'paper', words: 1, bytes: 30, doc: doc(`old ${i}`) }));

test('a save that keeps a version writes it to the file store; storage.local never holds a history', async () => {
  const s = setup(), clock = { t: 1e12 };
  const P = PA.open(s.l, () => clock.t, { versions: () => 40, files: s.files, history: s.history });
  await P.save(K, { doc: doc(words(10)) }, { reason: 'submit' });
  for (let i = 0; i < 4; i++) { clock.t += 11 * 60e3; await P.save(K, { doc: doc(words(200 * (i + 1))) }); }
  assert.ok(!s.l.touched.some((k) => k.startsWith('writerVersions:')), `storage.local writes: ${[...new Set(s.l.touched)]}`);
  const list = await P.versions(K);
  assert.ok(list.length >= 4, `${list.length} versions`);
  assert.equal(s.rows().get(`v:${K}`).length, list.length);
  assert.ok((await P.version(K, list[0].id)).doc);
  await P.remove(K);
  assert.equal(s.rows().has(`v:${K}`), false, 'removing the paper removes its versions');
  assert.deepEqual(await P.versions(K), []);
});

test('a history from before the move reads where it is, and the next write takes it into the store whole', async () => {
  const old = legacyList(3);
  const s = setup({ [PK]: { key: K, kind: 'paper', doc: doc(words(10)), revision: 1, updated: 1e12 }, [VK]: old }), clock = { t: 2e12 };
  const P = PA.open(s.l, () => clock.t, { versions: () => 40, files: s.files, history: s.history });
  assert.deepEqual((await P.versions(K)).map((v) => v.id), old.map((v) => v.id));
  await P.save(K, { doc: doc(words(500)) });
  const ids = (await P.versions(K)).map((v) => v.id);
  for (const v of old) assert.ok(ids.includes(v.id), `${v.id} kept`);
  assert.equal(ids.length, 4);
  assert.equal(VK in s.l.data, false, 'storage.local no longer holds it');
  assert.equal(s.rows().get(`v:${K}`).length, 4);
});

test('the move copies, reads back, then deletes; again it does nothing', async () => {
  const old = legacyList(5), s = setup({ [VK]: old });
  assert.equal(await s.history.move(VK), true);
  assert.equal(VK in s.l.data, false);
  assert.deepEqual(s.rows().get(`v:${K}`), old);
  assert.equal(await s.history.move(VK), false);
  assert.deepEqual(s.rows().get(`v:${K}`), old);
});

test('a move stopped at any step loses no version, and the next one finishes it', async () => {
  const old = legacyList(4);
  // Each step of move fails once: the write, the read back, the delete.
  for (const step of ['write', 'verify', 'remove']) {
    const s = setup({ [VK]: old });
    const real = { write: s.db.write, get: s.db.get, remove: s.l.remove };
    let armed = true;
    if (step === 'write') s.db.write = async (...a) => { if (armed) { armed = false; throw new Error('stopped'); } return real.write(...a); };
    if (step === 'verify') s.db.get = async (k) => { const v = await real.get(k); if (armed && v) { armed = false; return v.slice(1); } return v; };
    if (step === 'remove') s.l.remove = async (...a) => { if (armed) { armed = false; throw new Error('stopped'); } return real.remove(...a); };
    await assert.rejects(s.history.move(VK), `${step}: the stop is reported`);
    const P = PA.open(s.l, () => 3e12, { versions: () => 40, history: F.history(s.db, s.l) });
    assert.deepEqual((await P.versions(K)).map((v) => v.id), old.map((v) => v.id), `${step}: every version still reads, once each`);
    assert.equal(await F.history(s.db, s.l).move(VK), true, `${step}: the next move does the rest`);
    assert.equal(VK in s.l.data, false);
    assert.deepEqual(s.rows().get(`v:${K}`).map((v) => v.id), old.map((v) => v.id));
  }
});

test('a list in both places (a stop between a write and its cleanup) reads joined, by version id', async () => {
  const s = setup({ [VK]: legacyList(3) });
  await s.db.write([[`v:${K}`, [{ id: 'new-0', at: 2e12, reason: 'auto', kind: 'paper', bytes: 30, doc: doc('new') }, legacyList(3)[0]]]]);
  const P = PA.open(s.l, () => 3e12, { versions: () => 40, history: F.history(s.db, s.l) });
  assert.deepEqual((await P.versions(K)).map((v) => v.id), ['new-0', 'old-0', 'old-1', 'old-2']);
});

test('where the worker\'s IndexedDB does not open, the history stays in storage.local as before', async () => {
  const l = local(), db = F.idb({ open: () => { throw new Error('private mode'); } }, 'glaze-docs');
  const P = PA.open(l, () => 1e12, { versions: () => 40, history: F.history(db, l) });
  await P.save(K, { doc: doc(words(10)) }, { reason: 'submit' });
  assert.ok(l.data[VK].length >= 1);
  assert.equal((await P.versions(K)).length, l.data[VK].length);
});

test('a backup from before the move restores its versions into the store, and Back up… reads them from it', async () => {
  const s = setup(), clock = { t: 1e12 };
  const record = { key: K, kind: 'paper', title: 'Essay', doc: doc('Restored text.'), revision: 3, updated: 1e12 };
  const versions = [{ id: 'b-1', at: 9e11, reason: 'submit', kind: 'paper', doc: doc('Sent text.') }, { id: 'b-2', at: 8e11, reason: 'auto', kind: 'paper', doc: doc('Draft.') }];
  assert.deepEqual(await B.apply({ papers: { [PK]: record, [VK]: versions } }, { local: s.l, files: s.files, versions: s.history }), { ok: true });
  assert.ok(s.l.data[PK], 'the record is restored');
  assert.equal(VK in s.l.data, false, 'its history is not in storage.local');
  assert.deepEqual(s.rows().get(`v:${K}`).map((v) => v.id), ['b-1', 'b-2']);
  // Back up… (settings/options.js): storage.local plus the store's histories, packed as before.
  const P = PA.open(s.l, () => clock.t, { versions: () => 40, files: s.files, history: s.history });
  const all = { ...s.l.data };
  for (const k of await P.histories()) all[`writerVersions:${k}`] = await P.history(k);
  const entries = B.pack({ settings: {}, tasks: { tasks: {}, pets: {} }, local: all });
  const manifest = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === B.MANIFEST).data));
  const files = manifest.papers.map((p) => p.key);
  assert.ok(files.includes(VK), `backup lists ${files}`);
  const out = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === manifest.papers.find((p) => p.key === VK).file).data));
  assert.deepEqual(out.map((v) => v.id), ['b-1', 'b-2']);
});

test('a staged restore publishes versions into the store only once it commits', async () => {
  const s = setup();
  const record = { key: K, kind: 'paper', title: 'Essay', doc: doc('Restored text.'), revision: 3, updated: 1e12 };
  const versions = [{ id: 'b-1', at: 9e11, reason: 'auto', kind: 'paper', doc: doc('Draft.') }];
  const sync = local();
  const r = await B.atomic([{ action: 'own', value: { papers: { [PK]: record, [VK]: versions } } }], { local: s.l, sync, files: s.files, versions: s.history });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(s.rows().get(`v:${K}`).map((v) => v.id), ['b-1']);
  assert.equal(VK in s.l.data, false);
});

test('a page reads versions through the worker, never from storage.local', async (t) => {
  const was = globalThis.chrome, sent = [];
  t.after(() => { globalThis.chrome = was; });
  const l = local({ [VK]: legacyList(2) });
  globalThis.chrome = { storage: { local: l }, runtime: { sendMessage: async (m) => { sent.push(m); return { ok: true, value: m.op === 'versions' ? [{ id: 'w-1' }] : m.op === 'histories' ? [K] : { id: 'w-1', doc: doc('x') } }; } } };
  const P = PA.open();
  assert.deepEqual(await P.versions(K), [{ id: 'w-1' }]);
  assert.equal((await P.version(K, 'w-1')).id, 'w-1');
  assert.deepEqual(await P.histories(), [K]);
  await P.history(K);
  assert.deepEqual(sent.map((m) => [m.type, m.op]), [['glaze:writerPapers', 'versions'], ['glaze:writerPapers', 'version'], ['glaze:writerPapers', 'histories'], ['glaze:writerPapers', 'history']]);
});

test('the worker keeps Writer\'s versions in its file store, answers reads, and moves old histories at start', async () => {
  const idb = fakeIDB(), old = legacyList(3);
  const w = require('../helpers/worker-env.cjs')({ globals: idb, store: { sync: { version: 2, enabled: true, enhance: {} }, local: { ultra: [], [VK]: old, writerPapers: [{ key: K }] }, session: {} } });
  const heard = [];
  w.changed.push((c, area) => { if (area === 'local') heard.push(...Object.keys(c)); });
  const writer = { id: 'glaze', frameId: 0, url: 'chrome-extension://x/writer.html', origin: 'chrome-extension://x', tab: { id: 3 } };
  for (const f of w.installed) f({ reason: 'update' });
  for (let i = 0; i < 10; i++) await w.settle();
  assert.equal(VK in w.store.local, false, 'the old history left storage.local');
  assert.equal(w.store.local.versionsMoved, true);
  assert.deepEqual(idb.indexedDB.dbs.get('glaze-docs').get('files').get(`v:${K}`).map((v) => v.id), old.map((v) => v.id));
  let r = await w.send({ type: 'glaze:writerPapers', op: 'save', args: [K, { doc: doc(words(10)) }, { reason: 'submit' }] }, writer);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!heard.some((k) => k.startsWith('writerVersions:')), `storage changes: ${heard}`);
  r = await w.send({ type: 'glaze:writerPapers', op: 'versions', args: [K] }, writer);
  assert.equal(r.ok, true);
  const ids = r.value.map((v) => v.id);
  for (const v of old) assert.ok(ids.includes(v.id), `${v.id} kept`);
  const settingsTab = { id: 'glaze', frameId: 0, url: 'chrome-extension://x/options.html', origin: 'chrome-extension://x', tab: { id: 4 } };
  assert.deepEqual((await w.send({ type: 'glaze:writerPapers', op: 'histories', args: [] }, settingsTab)).value, [K]);
  assert.equal((await w.send({ type: 'glaze:writerPapers', op: 'history', args: [K] }, settingsTab)).value.length, ids.length);
  assert.deepEqual(await w.send({ type: 'glaze:writerPapers', op: 'history', args: [K] }, { ...settingsTab, frameId: 2 }), { ok: false, error: 'sender' });
});

test('a refused record write or a worker stop before publication leaves every prior version intact', async () => {
  const before = legacyList(2), s = setup({ [PK]: { key: K, kind: 'paper', doc: doc('old'), updated: 1, revision: 1 } });
  await s.history.set({ [VK]: before });
  const P = PA.open(s.l, () => 2e12, { versions: () => 2, history: s.history });
  const set = s.l.set;
  let stopped;
  s.l.set = async (values) => {
    if (!Object.hasOwn(values, PK)) return set(values);
    const cold = F.history(s.db, s.l);
    stopped = (await cold.get(VK))[VK];
    throw Error('quota');
  };
  await assert.rejects(P.save(K, { doc: doc('new') }, { reason: 'submit' }), /quota/);
  assert.deepEqual(stopped, before, 'restart between the history write and the record commit');
  assert.deepEqual(await P.history(K), before);
  assert.equal((await P.get(K)).revision, 1);
});

test('a refused history deletion keeps the paper and its history recoverable together', async () => {
  const before = legacyList(2), s = setup(), P = PA.open(s.l, () => 2e12, { history: s.history });
  await P.save(K, { doc: doc('Kept') });
  await s.history.set({ [VK]: before });
  const record = await P.get(K);
  s.db.write = async () => { throw Error('disk unavailable'); };
  await assert.rejects(P.remove(K), /unavailable/);
  assert.deepEqual(await P.get(K), record);
  assert.deepEqual(await P.history(K), before);
  assert.deepEqual((await P.list()).map((row) => row.key), [K]);
});

test('a temporary database outage cannot export an empty history or overwrite versions after recovery', async () => {
  const before = legacyList(2), s = setup();
  await s.history.set({ [VK]: before });
  let available = false;
  s.db.ready = async () => available;
  const H = F.history(s.db, s.l);
  await assert.rejects(H.get(null));
  await assert.rejects(H.keys());
  await assert.rejects(H.get(VK));
  available = true;
  assert.deepEqual((await F.history(s.db, s.l).get(VK))[VK], before);
});

test('after the local commit, a stopped promotion is recoverable for both a save and a permanent removal', async () => {
  for (const removing of [false, true]) {
    const s = setup(), P = PA.open(s.l, () => 2e12, { history: s.history });
    await P.save(K, { doc: doc('A') });
    const write = s.db.write;
    const method = removing ? 'remove' : 'set', localWrite = s.l[method];
    s.l[method] = async (values) => {
      await localWrite(values);
      if (removing ? values.includes(PK) : PK in values) s.db.write = async () => { throw Error('stopped after commit'); };
    };
    if (removing) await P.remove(K);
    else await P.save(K, { doc: doc('B') }, { reason: 'submit' });
    s.db.write = write;
    const cold = PA.open(s.l, () => 2e12, { history: F.history(s.db, s.l) });
    if (removing) {
      assert.equal(await cold.get(K), null);
      assert.deepEqual(await cold.list(), []);
      assert.deepEqual(await cold.history(K), []);
    } else {
      assert.ok((await cold.history(K)).some((v) => v.reason === 'submit' && v.doc.content[0].content[0].text === 'B'));
    }
  }
});

test('the restored paper and its staged versions become visible at the same local commit', async () => {
  const s = setup(), record = { key: K, kind: 'paper', title: 'Essay', doc: doc('Restored'), updated: 1 };
  const set = s.l.set, before = legacyList(1);
  let visible;
  s.l.set = async (values) => {
    await set(values);
    if (PK in values) visible = (await F.history(s.db, s.l).get(VK))[VK];
  };
  const r = await B.atomic([{ action: 'own', value: { papers: { [PK]: record, [VK]: before } } }],
    { local: s.l, sync: local(), versions: s.history });
  assert.equal(r.ok, true);
  assert.deepEqual(visible?.map((v) => v.id), ['old-0']);
});

test('startup moves unindexed legacy histories on browsers without storage.getKeys', async () => {
  const idb = fakeIDB(), old = legacyList(1);
  const w = require('../helpers/worker-env.cjs')({ globals: idb, store: { sync: {}, local: { [VK]: old, writerPapers: [] }, session: {} } });
  await Promise.all(w.startup.map((f) => f()));
  assert.equal(w.store.local.versionsMoved, true);
  assert.equal(VK in w.store.local, false);
  assert.deepEqual(idb.indexedDB.dbs.get('glaze-docs').get('files').get(`v:${K}`), old);
});

test('a legacy history added after an empty read remains visible on the next read and save', async () => {
  const s = setup();
  assert.deepEqual(await s.history.get(VK), {});
  const before = legacyList(2);
  await s.l.set({ [VK]: before });
  assert.deepEqual((await s.history.get(VK))[VK], before);
  const P = PA.open(s.l, () => 2e12, { history: s.history });
  await P.save(K, { doc: doc('first') });
  assert.deepEqual((await P.history(K)).slice(1).map((v) => v.id), before.map((v) => v.id));
  assert.equal(VK in s.l.data, false);
});

test('a stop before remove or purge deletes the records still leaves their versions reachable from Documents', async () => {
  for (const purge of [false, true]) {
    const s = setup(), P = PA.open(s.l, () => 2e12, { history: s.history });
    await P.save(K, { doc: doc('Kept') });
    if (purge) {
      s.l.data[PK].trashed = 1;
      s.l.data.writerPapers[0].trashed = 1;
    }
    const remove = s.l.remove;
    let listed;
    s.l.remove = async (names) => {
      if (![].concat(names).includes(PK)) return remove(names);
      assert.ok(s.l.data[PK]);
      listed = s.l.data.writerPapers.some((row) => row.key === K);
      throw Error('stopped');
    };
    await assert.rejects(purge ? P.purge() : P.remove(K), /stopped/);
    assert.equal(listed, true);
    assert.ok((await P.history(K)).length);
  }
});
