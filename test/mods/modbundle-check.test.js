const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const source = fs.readFileSync(path.join(__dirname, '../../checks/mods/modbundle-check.js'), 'utf8');

test('worker shutdown waits for both Settings previews to finish initialization', async () => {
  const frames = Object.fromEntries(['preview', 'backdrop'].map((id) => [id, {
    getAttribute: () => 'preview.html',
    contentDocument: { URL: 'about:blank', readyState: 'complete', documentElement: { dataset: {} } },
  }]));
  const editor = { waitForFunction: (ready) => {
    assert.equal(ready(), false, 'src assigned while the empty documents are still current');
    for (const frame of Object.values(frames)) frame.contentDocument.URL = 'chrome-extension://fixture/preview.html';
    assert.equal(ready(), false, 'documents loaded while preview scripts are still initializing');
    for (const id of Object.keys(frames)) {
      frames[id].contentDocument.documentElement.dataset.previewReady = 'true';
      assert.equal(ready(), id === 'backdrop', id);
    }
  } };
  const start = source.indexOf('await editor.waitForFunction(');
  const end = source.indexOf("await cdp.send('ServiceWorker.enable')", start);
  await vm.runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
    editor, document: { getElementById: (id) => frames[id] },
  });
});

const workerURL = 'chrome-extension://fixture/background/background.js';
const version = (runningStatus, fields) => ({ scriptURL: workerURL, versionId: '1', status: 'activated', runningStatus, ...fields });

async function runRestart({ initial = [version('running')], stopped = [version('stopped')], onList } = {}) {
  const cdp = new EventEmitter(), lists = [], stops = [];
  const report = (...versions) => cdp.emit('ServiceWorker.workerVersionUpdated', { versions });
  cdp.send = async (command, params) => {
    if (command === 'ServiceWorker.enable') return report(...initial);
    assert.ok(['ServiceWorker.stopAllWorkers', 'ServiceWorker.stopWorker'].includes(command), command);
    stops.push(params);
    report(...stopped);
  };
  const send = async (message) => {
    lists.push(message.op);
    onList?.(report);
    return { ok: true, mods: [{ id: 'installed' }] };
  };
  let passed, now = 0;
  const start = source.indexOf('const cdp = await context.newCDPSession(editor)');
  const end = source.indexOf('const ask = ', start);
  const poll = source.slice(source.indexOf('const until = '), source.indexOf('\n(async () => {'));
  const run = vm.runInNewContext(`${poll}\n(async () => { let r; ${source.slice(start, end)} })()`, {
    sw: { url: () => workerURL }, editor: { waitForFunction: async () => {} }, send,
    context: { newCDPSession: async () => cdp }, check: (_name, pass) => { passed = pass; },
    Date: { now: () => now }, setTimeout: (fn, ms) => {
      // The list reply is immediate. Advance the clock only for lifecycle polling.
      if (ms < 15000) { now += ms; return setImmediate(fn); }
    },
  });
  const error = await run.then(() => null, (reason) => reason);
  return { passed, lists, stops, error };
}

test('a list reply can arrive before the restart notification on the CDP session', async () => {
  const result = await runRestart({ onList: (report) => setImmediate(() => report(version('running'))) });
  assert.equal(result.passed, true);
});

test('a worker already stopped when CDP attaches can restart for the list', async () => {
  const result = await runRestart({
    initial: [version('stopped')], stopped: [], onList: (report) => report(version('running')),
  });
  assert.equal(result.passed, true);
  assert.deepEqual(result.lists, ['list']);
});

test('the check must observe the tested worker stop before sending the list', async () => {
  for (const stopped of [
    [],
    [version('stopped', { scriptURL: 'chrome-extension://other/background/background.js' })],
    [version('stopped', { versionId: '2', status: 'redundant' })],
  ]) {
    const result = await runRestart({ stopped, onList: (report) => report(version('running')) });
    assert.deepEqual(result.lists, [], JSON.stringify(stopped));
    assert.match(result.error?.message, /stopped/);
  }
});

test('a running notification from a different version cannot prove a restart', async () => {
  const result = await runRestart({ onList: (report) => report(version('running', { versionId: '2' })) });
  assert.ok(!result.passed);
  assert.deepEqual(result.lists, ['list']);
});

test('a stop and restart both reported before the stop command returns are retained', async () => {
  const result = await runRestart({ stopped: [version('stopped'), version('running')] });
  assert.equal(result.passed, true);
});
