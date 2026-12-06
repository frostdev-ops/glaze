// Safari's background page has no charset, so its scripts decode as windows-1252 unless they start with a UTF-8 byte
// order mark (tools/build/safari-utf8.js says why).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '../..');
const resources = path.join(root, 'safari/Glaze/Glaze Extension/Resources');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const scripts = (dir, pre = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
  ? scripts(path.join(dir, e.name), `${pre}${e.name}/`) : e.name.endsWith('.js') ? [`${pre}${e.name}`] : []));
const wide = (buf) => buf.some((b) => b > 0x7f);

test('every script Safari bundles with a byte past ASCII starts with a UTF-8 byte order mark', () => {
  const bad = scripts(resources).filter((f) => { const b = fs.readFileSync(path.join(resources, f)); return wide(b) && !b.subarray(0, 3).equals(BOM); });
  assert.deepEqual(bad, []);
  for (const f of ['navigation/navlayout.js', 'writer/writer-sources.js', 'ai/text.js']) assert.ok(fs.readFileSync(path.join(resources, f)).subarray(0, 3).equals(BOM), f);
});

test('staging marks each script past ASCII once and leaves the rest as they were', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-safari-utf8-'));
  try {
    fs.copyFileSync(path.join(root, 'extension/manifest.json'), path.join(dir, 'manifest.json'));
    fs.mkdirSync(path.join(dir, 'core'));
    const files = { 'core/wide.js': Buffer.from("const C = { а: 'a' };\n"), 'core/plain.js': Buffer.from('const a = 1;\n'),
      'core/marked.js': Buffer.concat([BOM, Buffer.from("const e = 'é';\n")]), 'core/notes.txt': Buffer.from('café\n') };
    for (const [f, b] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), b);
    execFileSync('sh', [path.join(root, 'tools/build/safari-manifest.sh'), path.join(dir, 'manifest.json')]);
    const read = (f) => fs.readFileSync(path.join(dir, f));
    assert.deepEqual(read('core/wide.js'), Buffer.concat([BOM, files['core/wide.js']]));
    for (const f of ['core/plain.js', 'core/marked.js', 'core/notes.txt']) assert.deepEqual(read(f), files[f], f);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the checkout itself is never marked', () => {
  const manifest = path.join(root, 'extension/manifest.json');
  const before = fs.readFileSync(path.join(root, 'extension/navigation/navlayout.js'));
  const copy = fs.readFileSync(manifest);
  try {
    execFileSync('sh', [path.join(root, 'tools/build/safari-manifest.sh'), manifest]);
    assert.deepEqual(fs.readFileSync(path.join(root, 'extension/navigation/navlayout.js')), before);
  } finally { fs.writeFileSync(manifest, copy); }
});
