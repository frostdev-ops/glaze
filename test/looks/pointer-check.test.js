const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');

test('the pointer check visits lazy pictures and hovers the card whose cursor it inspects', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../checks/looks/pointer-check.js'), 'utf8');
  const start = source.indexOf('\n', source.indexOf("check('Motion no longer has"));
  const checks = source.slice(start, source.indexOf('    const unnamed', start));
  const images = [{ complete: false, naturalWidth: 0 }, { complete: false, naturalWidth: 0 }];
  const lava = { cursor: 'pointer' };
  const page = {
    evaluate: (fn) => fn(),
    locator(selector) {
      assert.equal(selector, '#pointer-tiles img');
      return { all: async () => images.map((i) => ({
        scrollIntoViewIfNeeded: async () => Object.assign(i, { complete: true, naturalWidth: 32 }),
      })) };
    },
    hover: async (selector) => { assert.equal(selector, '[data-pointer="lava"]'); lava.cursor = 'url("assets/art/cursors/lava/pointer.svg"), pointer'; },
  };
  const results = [];
  await vm.runInNewContext(`(async () => {${checks}})()`, { page, until: (fn) => fn(),
    check: (name, ok) => results.push([name, ok]), getComputedStyle: (el) => el,
    document: { querySelectorAll: () => images, querySelector: (sel) => sel.includes('lava') ? lava : null },
  });
  assert.equal(results.length, 3);
  for (const [name, ok] of results) assert.ok(ok, name);
});

// Exercise the real check's startup and failure cleanup without launching a browser.
const run = async (lock) => {
  let launches = 0, locked = false;
  const errors = [], proc = { argv: ['node', 'pointer-check.js'], pid: process.pid, exitCode: 0 };
  const dir = path.resolve(__dirname, '../../checks/looks');
  const context = vm.createContext({
    __dirname: dir, process: proc, URL, setTimeout,
    console: { log() {}, error: (e) => errors.push(String(e)) },
    require: (name) => {
      if (name === 'playwright') return { chromium: { launchPersistentContext: async () => {
        launches++;
        locked = fs.existsSync(path.join(lock, 'owner'));
        throw new Error('synthetic launch failure');
      } } };
      if (name === '../../tools/dev/check-env.js') return { lockPath: () => lock, chromeLaunch: () => ({}), staged: (src) => src };
      if (name === '../../tools/dev/wait-for-browser.js') return async () => {};
      return require(name.startsWith('.') ? path.resolve(dir, name) : name);
    },
  });
  vm.runInContext(fs.readFileSync(path.join(dir, 'pointer-check.js'), 'utf8'), context);
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r));
  return { launches, locked, errors, proc };
};

test('pointer check refuses a held heavy lock and preserves its owner', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-pointer-lock-test-')), lock = path.join(tmp, 'lock');
  try {
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner'), 'another check');
    const r = await run(lock);
    assert.equal(r.launches, 0, 'checking running processes alone cannot serialize simultaneous launches');
    assert.equal(fs.readFileSync(path.join(lock, 'owner'), 'utf8'), 'another check');
    assert.equal(r.proc.exitCode, 1);
    assert.match(r.errors.join(' '), /EEXIST/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('pointer check holds the heavy lock at launch and releases it after failure', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-pointer-lock-test-')), lock = path.join(tmp, 'lock');
  try {
    const r = await run(lock);
    assert.equal(r.launches, 1);
    assert.equal(r.locked, true);
    assert.equal(fs.existsSync(lock), false);
    assert.equal(r.proc.exitCode, 1);
    assert.match(r.errors.join(' '), /synthetic launch failure/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
