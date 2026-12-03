// A page or worker that already has the log-only collector keeps it on reinjection.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = (file) => fs.readFileSync(require.resolve('../../extension/' + file), 'utf8');
const legacy = { log() {}, entries: () => [], flush: async () => true };

for (const [file, probe, expected] of [
  ['writer/page/writer.js', (ui) => ui.current(), null],
  ['writer/page/writer-submit.js', (ui) => ui.armed({}), false],
  ['courses/page/instant.js', (ui) => ui.now(), null],
  ['navigation/page/sidebar.js', (ui) => ui.failed(), false],
  ['planner/page/todo.js', (ui) => ui.cmds().length, 0],
]) {
  test(file + ' starts with the previous collector', () => {
    const page = vm.createContext({
      GZ_DIAG: legacy, GZ_CTX: { site: 'ultra' }, GZ_COLORS: [], location: { origin: 'https://school.example' },
      document: { documentElement: {}, addEventListener() {} }, addEventListener() {},
      MutationObserver: class { observe() {} }, chrome: { storage: { onChanged: { addListener() {} } } },
    });
    vm.runInContext(read('diagnostics/capture.js'), page);
    assert.equal(page.GZ_DIAG, legacy);
    assert.equal(probe(vm.runInContext(read(file), page)), expected);
  });
}

for (const [file, probe, expected] of [
  ['ai/broker.js', async (broker) => (await broker.status({}, {})).why, 'request'],
  ['ai/providers/local.js', (local) => local.caps({}).local, true],
  ['documents/drive-sync.js', async (drive) => (await drive.create({ store: { get: async () => ({}) } }).status()).on, false],
  ['sharing/sessions.js', async (sessions) => (await sessions.make({ db: { all: async () => [] } }).keys()).length, 0],
]) {
  test(file + ' starts with the previous collector', async (t) => {
    globalThis.GZ_DIAG = legacy;
    t.after(() => { delete globalThis.GZ_DIAG; });
    assert.equal(await probe(require('../../extension/' + file)), expected);
  });
}
