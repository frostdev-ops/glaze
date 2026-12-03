// Drive and the picture tool send status through Writer's current surface (a paper or another document kind).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const block = (file, start, end) => {
  const source = fs.readFileSync(require.resolve('../../extension/' + file), 'utf8');
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, file);
  return source.slice(a, b);
};
const paper = block('writer/frame/writer-paper.js', 'notify: ', ', version:');
const kind = block('writer/frame/writer-kinds.js', 'notify: ', ', focus:');
const drive = block('documents/drive.js', 'const items = (api, bring)', 'return { home, items');
const objects = 'writer/frame/writer-objects.js';
const forward = block(objects, 'const notify = ', '\n');
const insert = block(objects, 'let loading = false;', 'const pickImage = ');

function surface(property) {
  const shown = [], warnings = [];
  const context = vm.createContext({
    t: (s) => s, GZ_I18N: { notice: (s) => warnings.push(s) },
    v: { say: (s) => shown.push(s) },
    toast: (s, act, choices, fail) => { shown.push(s); if (fail) warnings.push(s); },
  });
  return { api: vm.runInContext('({' + property + '})', context), warnings, shown };
}

for (const [name, property] of [['paper', paper], ['document viewer', kind]]) {
  test('Drive progress stays out of the ' + name + ' warning log while a failed read appears', async () => {
    const { api, warnings, shown } = surface(property);
    let failure = false;
    const item = vm.runInNewContext(drive + '\nitems(api, bring)[0]', {
      api, connected: true, picker: true, t: (s) => s,
      location: { pathname: '/writer.html' }, pick: async () => [{ id: 'doc' }],
      client: () => ({ open: async () => { if (failure) throw Error(); return { name: 'Essay.docx' }; } }),
      fileName: (s) => s, bring() {}, says: () => 'That file could not be read.', fail: () => 'network',
    });
    await item.run();
    failure = true;
    await item.run();
    assert.deepEqual(shown, ['Reading…', 'Reading…', 'That file could not be read.']);
    assert.deepEqual(warnings, ['That file could not be read.']);
  });
}

test('a resized picture and a refused picture both show a message and only the refusal warns', async () => {
  const { api, warnings, shown } = surface(paper);
  const load = vm.runInNewContext(forward + '\n' + insert + '\nloadImage', {
    PAPER: () => api, view: { focus() {} }, paperMode: true,
    L: { IMAGE: { types: ['image/png'] }, fitImage: () => ({ reencode: true, smaller: true, width: 200 }) },
    createImageBitmap: async () => ({}), encode: async () => ({}), dataURL: async () => 'image',
    content: () => 500, run: () => true,
  });
  await load({ type: 'image/png', size: 1000 });
  await load({ type: 'text/plain', size: 10 });
  assert.deepEqual(shown, ['The picture was made smaller to fit the paper.', 'That file is not a picture Writer can hold.']);
  assert.deepEqual(warnings, ['That file is not a picture Writer can hold.']);
});
