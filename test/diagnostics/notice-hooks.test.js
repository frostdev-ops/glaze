// Each shared message helper logs a refusal or failure it shows (GZ_I18N.notice, contract §4), and never a success.
// Each helper runs alone: its definition, cut from its file, in a context with stand-in elements.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const i18n = fs.readFileSync(path.join(__dirname, '../../extension/core/i18n.js'), 'utf8');
const src = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');
// The statement that starts with `head`, through the line where its brackets close.
const cut = (f, head) => {
  const s = src(f), i = s.indexOf(head);
  assert.ok(i >= 0, `${f}: ${head}`);
  let depth = 0, j = i;
  for (; j < s.length; j++) {
    const c = s[j];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === '\n' && depth === 0 && j > i) break;
  }
  return s.slice(i, j);
};
const el = () => ({ textContent: '', title: '', hidden: false, dataset: {}, classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
  setAttribute() {}, removeAttribute() {}, getBoundingClientRect() {}, toggleAttribute() {}, append() {}, remove() {}, focus() {}, querySelector() { return this.kid; } });
// Runs the helper `head` from `file` with `globals`, then `act` (code, with t() and the helper in scope); returns what was logged.
const run = (file, head, act, globals = {}) => {
  const got = [];
  const ctx = vm.createContext({ Intl, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: (f) => f(), document: { createElement: el, querySelector: () => null, body: el() },
    chrome: { i18n: { getMessage: require('../helpers/notice-locale.cjs') } }, GZ_DIAG: { log: (l, m) => got.push(`${l} ${m}`) }, ...globals });
  vm.runInContext(i18n, ctx);
  vm.runInContext(`var t = (k, v) => GZ_I18N.t(k, v); ${globals.preamble || ''}\n${cut(file, head)}\n${act}`, ctx);
  return got;
};
const NOT_SAVED = 'notice: Not saved. Try again in a moment.';
const box = el(), $ = () => box;

const cases = [
  ['Settings: A.hint', 'settings/options.js', 'const hint = (msg, err = false, undo = null) => {',
    `hint(t('Saved')); hint(t("{file} isn't a JSON file.", { file: 'Jane.zip' }), 'json'); hint(t('Not saved. Try again in a moment.'), true);`,
    { $, hintTimer: 0, undoHeld: false }, ["warn notice: {file} isn't a JSON file. (json)", `warn ${NOT_SAVED}`]],
  ['the popup', 'settings/popup.js', 'const hint = (msg, fail) =>',
    `hint(t('Auto light/dark is on. Picking a palette turns it off.')); hint(''); hint(t('Not saved. Try again in a moment.'), 'wear');`,
    { $ }, [`warn ${NOT_SAVED} (wear)`]],
  ['setup: failed', 'settings/setup.js', 'const failed = (why) =>', `failed('write'); failed(new Error('x'));`,
    { toast: (x) => { box.textContent = x; }, toastEl: box }, [`warn ${NOT_SAVED} (write)`, `warn ${NOT_SAVED}`]],
  ['welcome: tell', 'settings/welcome.js', 'const tell = (text, hosts = [], why) => {', `tell(t("Can't reach {host}", { host: 'school.edu' }), [], 'failed');`,
    { error: el(), note: el(), picks: { replaceChildren() {} }, bar: el(), arrow: el(), $ }, ["warn notice: Can't reach {host} (failed)"]],
  ['welcome AI: say', 'settings/setup-ai.js', 'const say = (text, why) => { note = text;', `say(t('Enter a key.')); say(t('Key refused'), 'request-rejected');`,
    { render() {}, preamble: 'let note;' }, ['warn notice: Enter a key.', 'warn notice: Key refused (request-rejected)']],
  ['Settings → widget builder: say', 'settings/editor-widget.js', 'const say = (text, err = false) =>', `say(t('Saved')); say(t('Glaze couldn’t do that.'), true);`,
    { $ }, ['warn notice: Glaze couldn’t do that.']],
  ['Settings → mods: say', 'settings/editor-mods.js', 'const say = (el, text, err = false) =>', `say(box, t('Installed {name}.', { name: 'Jane' })); say(box, t('That mod file is damaged, or isn\\'t a Glaze mod.'), true);`,
    { box }, ["warn notice: That mod file is damaged, or isn't a Glaze mod."]],
  ['Settings → AI: say', 'settings/editor-ai.js', 'const say = (text, err = false) => {', `say(t('Saved')); say(t('Could not save. Try again.'), true); say('Key refused · HTTP 401', 'request-rejected 401');`,
    { $: () => ({ querySelector: () => null }), render() {}, preamble: 'let said;' }, ['warn notice: Could not save. Try again.', 'warn notice: [text, 22 chars] (request-rejected 401)']],
  ['Settings → sites: addSaid', 'settings/editor-sites.js', 'const addSaid = (text = \'\', hosts = [], why) => {', `addSaid(); addSaid(t('Not a web address'));`,
    { $: () => ({ ...el(), replaceChildren() {} }) }, ['warn notice: Not a web address']],
  ['Settings → AI memory: say', 'settings/editor-memory.js', 'const say = (text = \'\', why) =>', `say(); say(t('This memory changed. Reload it before saving.'), 'conflict');`,
    { $ }, ['warn notice: This memory changed. Reload it before saving. (conflict)']],
  ['Settings → Look background: say', 'settings/editor-xbg.js', 'const say = (box, text, fail) =>', `say(box, t('Checking the file…')); say(box, t('Couldn’t read that file.'), 'read');`,
    { box }, ['warn notice: Couldn’t read that file. (read)']],
  ['share panel: say', 'sharing/quick.js', 'const say = (k, vars, err = false, report = err) =>', `say('Copied.'); say('Could not copy the invite. Try again.', {}, true);`,
    { $ }, ['warn notice: Could not copy the invite. Try again.']],
  ['Settings → sharing: say', 'sharing/sessions-ui.js', 'const say = (k, err = false) =>', `say('Saved'); say('Could not finish. Your local copies are kept. Try again.', 'HTTP 503');`,
    { $ }, ['warn notice: Could not finish. Your local copies are kept. Try again. (HTTP 503)']],
  ['Writer: toast', 'writer/frame/writer-paper.js', 'const toast = (text, act = null, choices = null, fail = \'\') => {',
    `toast(t('Version restored')); toast(t('Documents is full ({n}). Delete or export some to save a new one.', { n: 500 }), null, null, 'cap'); toast(t('The .docx could not be made.'), null, null, true);`,
    { h: el, btn: el, preamble: 'let toastTimer = 0;' }, ['warn notice: Documents is full ({n}). Delete or export some to save a new one. (cap)', 'warn notice: The .docx could not be made.']],
  ['Writer: the save state', 'writer/frame/writer-paper.js', 'const setState = ', `setState('Saving…'); setState('Saved'); setState('Not saved', 'quota');`,
    { state: el() }, ['warn notice: Not saved (quota)']],
  ['Writer: the box line', 'writer/frame/writer-paper.js', 'const tell = (kind, text = \'\') => {',
    `tell('saved', 'x'); tell('long', t('Too long for Ultra’s text box. Use Full writer.')); tell('long', t('Too long for Ultra’s text box. Use Full writer.'));`,
    { said: el(), switches: [], preamble: "let saying = '';" }, ['warn notice: Too long for Ultra’s text box. Use Full writer. (long)']],
  ['Writer: citation lookup', 'writer/frame/writer-cite.js', 'const say = (msg, bad) =>', `say(t('Looking up…')); say(t('Nothing found. Fill it in below.'), true);`,
    { status: el() }, ['warn notice: Nothing found. Fill it in below.']],
  ['Documents: say', 'documents/papers.js', 'const say = (text, fail) =>', `say(t('Deleted')); say(t('That file could not be read.'), 'open');`,
    { motion: () => ({ say() {} }), said: el() }, ['warn notice: That file could not be read. (open)']],
  ['Documents: notSaved', 'documents/papers.js', 'const notSaved = (e) =>', `notSaved(new Error('too many documents')); notSaved(new Error('quota'));`,
    { FULL: 'Documents is full ({n}). Delete or export some to save a new one.', FULL_N: { n: 500 } },
    ['warn notice: Documents is full ({n}). Delete or export some to save a new one. (cap)', `warn ${NOT_SAVED}`]],
  ['spreadsheets: say', 'documents/sheets/sheet-grid.js', 'const say = (text, fail) =>', `say(t('{n} replaced', { n: 3 })); say(t('A workbook holds 100 sheets.'), 'cap-sheets');`,
    { said: el(), preamble: 'let sayTimer = 0;' }, ['warn notice: A workbook holds 100 sheets. (cap-sheets)']],
  ['To Do: note', 'planner/page/todo.js', 'const note = (text, fail) =>', `note(t('Done')); note(t("Couldn't refresh your To Do from Canvas."), 'refresh');`,
    { line: el() }, ["warn notice: Couldn't refresh your To Do from Canvas. (refresh)"]],
  ['course notes: fail', 'planner/page/notes.js', 'const fail = (r) =>', `fail({ error: 'big' }); fail(null);`,
    { ERR: { big: "That's too big for a note." } }, ["warn notice: That's too big for a note. (big)", "warn notice: Couldn't save. Try again in a moment."]],
  ['classes: say', 'planner/page/classes.js', 'const say = (text, alert) =>', `say(t('Reading…')); say(t('This calendar is too big to read.'), true);`,
    { box: { querySelector: () => el() } }, ['warn notice: This calendar is too big to read.']],
  ['stickers: say', 'looks/page/lookx.js', 'const say = (text, fail) =>', `say(t('{name} placed.', { name: 'Cat' })); say(t('Not saved. Try again in a moment.'), 'drop');`,
    { status: el() }, [`warn ${NOT_SAVED} (drop)`]],
  ['course cards: say', 'courses/page/cards.js', 'const say = (text, why) =>', `say(''); say(t('Not saved. Try again in a moment.'), 'write');`,
    { ed: { note: el() } }, [`warn ${NOT_SAVED} (write)`]],
  ['course cards: told', 'courses/page/cards.js', 'const told = (r) => {', `told({ ok: true }); told({ ok: false, error: 'link' });`,
    { SAID: {} }, ['warn notice: Use an https:// link to an image. (link)']],
  ['announcements: tell', 'courses/page/announce-read.js', 'const tell = (p, text, error = false) =>',
    `tell({ status: el() }, t('Marked as read')); tell({ status: el() }, t('Could not mark all announcements as read. Try again.'), true);`,
    { el }, ['warn notice: Could not mark all announcements as read. Try again.']],
  ['the sidebar: status', 'navigation/page/sidebar.js', 'const status = (text) => {', `status(t("Couldn't save. Try again."));`,
    { note: el(), preamble: 'let noteTimer = 0;' }, ["warn notice: Couldn't save. Try again."]],
  ['course menu: menuNote', 'navigation/page/coursemenu.js', 'const menuNote = (text) =>', `menuNote(''); menuNote(t('Too much to sync. Shorten a nickname or clear one.'));`,
    { menu: { note: el() } }, ['warn notice: Too much to sync. Shorten a nickname or clear one.']],
  ['the consent prompt: say', 'settings/page/consent.js', 'const say = (text) =>', `say(t('Click this button directly to continue.'));`,
    { note: el() }, ['warn notice: Click this button directly to continue.']],
  ['the buddy: play', 'pet/page/petworld.js', 'const play = (state, message = \'\') => {', `play('happy', 'x'); play('failed', t('Couldn’t save your buddy. Try again.'));`,
    { player: null, actor: el(), cheer: el(), preamble: 'let lastMotion, reaction;' }, ['warn notice: Couldn’t save your buddy. Try again.']],
];

for (const [name, file, head, act, globals, want] of cases) {
  test(`${name} logs what failed, as its template, and nothing else`, () => {
    assert.deepEqual(run(file, head, act, globals), want);
  });
}

// globalThis.GZ_I18N?.notice?.(…) skips its arguments where i18n.js isn't loaded: what the student sees is never set inside them.
test('no notice call sets anything in its arguments', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
  const bad = [];
  for (const f of walk(path.join(__dirname, '../../extension'))) {
    const s = fs.readFileSync(f, 'utf8');
    for (let i = s.indexOf('notice?.('); i >= 0; i = s.indexOf('notice?.(', i + 1)) {
      let depth = 0, j = i + 'notice?.'.length;
      for (; j < s.length; j++) { if ('([{'.includes(s[j])) depth++; else if (')]}'.includes(s[j]) && --depth === 0) break; }
      if (/[\w\]] = [^=]|\+\+|\bsay\(|\btoast\(/.test(s.slice(i, j))) bad.push(`${path.relative(path.join(__dirname, '../..'), f)}: ${s.slice(i, i + 80)}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('a failure still reaches the student when the extension context or diagnostic sink is unavailable', () => {
  for (const dependencies of [
    { GZ_DIAG: {}, chrome: {} },
    { GZ_DIAG: { log() { throw Error('sink unavailable'); } }, chrome: {} },
    { GZ_DIAG: { log() {} }, chrome: { i18n: { getMessage() { throw Error('Extension context invalidated'); } } } },
    { GZ_DIAG: undefined },
  ]) {
    const note = el();
    run('settings/page/consent.js', 'const say = (text) =>',
      `say(t('Click this button directly to continue.'));`, { note, ...dependencies });
    assert.equal(note.textContent, 'Click this button directly to continue.');
  }
});
