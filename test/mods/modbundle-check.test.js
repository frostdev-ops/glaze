const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const file = path.join(__dirname, '../../checks/mods/modbundle-restart.js');
const source = new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file });
const workerURL = 'chrome-extension://fixture/background/background.js';
const version = (runningStatus, fields) => ({ scriptURL: workerURL, versionId: '1', status: 'activated', runningStatus, ...fields });

function fixture({ initial = [version('running')], stopped = [version('stopped')], onList = (report) => report(version('running')),
  document, waitForFunction = async () => {} } = {}) {
  const cdp = new EventEmitter(), lists = [], stops = [];
  const report = (...versions) => cdp.emit('ServiceWorker.workerVersionUpdated', { versions });
  cdp.send = async (command, params) => {
    if (command === 'ServiceWorker.enable') return report(...initial);
    assert.equal(command, 'ServiceWorker.stopWorker');
    stops.push(params.versionId);
    report(...stopped);
  };
  cdp.detach = async () => {};
  const reply = { ok: true, mods: [{ id: 'installed' }] };
  const send = async (message) => {
    lists.push(message.op);
    onList(report);
    return reply;
  };
  const module = {}, deadlines = new Set();
  let now = 0;
  source.runInNewContext({ module, document, Date: { now: () => now }, clearTimeout: (fn) => deadlines.delete(fn), setTimeout: (fn, ms) => {
    // The list reply is immediate. Advance the clock only for lifecycle polling.
    if (ms < 15000) { now += ms; return setImmediate(fn); }
    deadlines.add(fn);
    return fn;
  } });
  const run = () => module.exports({ newCDPSession: async () => cdp }, { waitForFunction }, workerURL, send);
  return { run, reply, lists, stops, deadlines };
}

test('worker shutdown waits for both Settings previews to finish initialization', async () => {
  const frames = Object.fromEntries(['preview', 'backdrop'].map((id) => [id, {
    getAttribute: () => 'preview.html',
    contentDocument: { URL: 'about:blank', readyState: 'complete', documentElement: { dataset: {} } },
  }]));
  let checked = false;
  const f = fixture({ document: { getElementById: (id) => frames[id] }, waitForFunction: (ready) => {
    assert.deepEqual(f.stops, []);
    assert.equal(ready(), false, 'src assigned while the empty documents are still current');
    for (const frame of Object.values(frames)) frame.contentDocument.URL = 'chrome-extension://fixture/preview.html';
    assert.equal(ready(), false, 'documents loaded while preview scripts are still initializing');
    for (const id of Object.keys(frames)) {
      frames[id].contentDocument.documentElement.dataset.previewReady = 'true';
      assert.equal(ready(), id === 'backdrop', id);
    }
    checked = true;
  } });
  assert.equal(await f.run(), f.reply);
  assert.ok(checked);
});

test('a list reply can arrive before the restart notification on the CDP session', async () => {
  const f = fixture({ onList: (report) => setImmediate(() => report(version('running'))) });
  assert.equal(await f.run(), f.reply);
  assert.deepEqual(f.stops, ['1']);
});

test('a worker already stopped when CDP attaches can restart for the list', async () => {
  const f = fixture({ initial: [version('stopped')], stopped: [] });
  assert.equal(await f.run(), f.reply);
  assert.deepEqual(f.lists, ['list']);
  assert.deepEqual(f.stops, []);
});

test('the check must observe the tested worker stop before sending the list', async () => {
  for (const stopped of [
    [],
    [version('stopped', { scriptURL: 'chrome-extension://other/background/background.js' })],
    [version('stopped', { versionId: '2', status: 'redundant' })],
  ]) {
    const f = fixture({ stopped });
    await assert.rejects(f.run(), /report stopped/);
    assert.deepEqual(f.lists, [], JSON.stringify(stopped));
  }
});

test('a running notification from a different version cannot prove a restart', async () => {
  const f = fixture({ onList: (report) => report(version('running', { versionId: '2' })) });
  await assert.rejects(f.run(), /report running/);
  assert.deepEqual(f.lists, ['list']);
});

test('a stop and restart both reported before the stop command returns are retained', async () => {
  const f = fixture({ stopped: [version('stopped'), version('running')], onList() {} });
  assert.equal(await f.run(), f.reply);
});

test('settling the list request releases its 15-second deadline', async () => {
  const answered = fixture();
  assert.equal(await answered.run(), answered.reply);
  assert.equal(answered.deadlines.size, 0, 'successful reply');
  const refused = fixture({ onList: () => { throw Error('port closed'); } });
  await assert.rejects(refused.run(), /port closed/);
  assert.equal(refused.deadlines.size, 0, 'rejected request');
});
