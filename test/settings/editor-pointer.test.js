// The student's pointer in the editor (settings/editor-pointer.js, Look › Pointer): the switch, one card per choice the setting
// takes, what each shows, and that choosing, uploading and removing write only the student's settings (extras) and their
// picture on this device, never the Look's parts; the Look's own pointer and cursor effect, which write only the Look's.
// In a VM with a small stand-in DOM and storage; how it looks is the headless check's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const G = require('../../extension/content/defaults.js');
const L = require('../../extension/looks/lookx.js');
const P = require('../../extension/settings/editor-pointer.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');
const tick = () => new Promise((r) => setTimeout(r));

class El {
  constructor(tag) { Object.assign(this, { tagName: tag.toUpperCase(), children: [], attrs: {}, style: {}, dataset: {}, on: {}, hidden: false, disabled: false, checked: false }); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  append(...kids) { for (const k of kids) { const c = typeof k === 'string' ? { text: k } : k; c.parentElement = this; this.children.push(c); } }
  replaceWith(next) { const p = this.parentElement; p.children[p.children.indexOf(this)] = next; next.parentElement = p; this.parentElement = null; }
  replaceChildren(...kids) { this.children = []; this.append(...kids); }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  fire(t, e = {}) { for (const f of this.on[t] || []) f({ type: t, isTrusted: true, ...e }); }
  click() { this.fire('click'); }
  focus() { this.focused = true; }
  get textContent() { return this._text ?? this.children.map((c) => c.text ?? c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  all(test) { return [this, ...this.children.filter((c) => c instanceof El).flatMap((c) => c.all(test))].filter(test); }
  querySelector(sel) {
    const focus = sel.match(/^\[data-focus="(.+)"\]$/)?.[1];
    return this.all((n) => n !== this && (focus ? n.dataset.focus === focus || n.attrs['data-focus'] === focus : n.tagName === sel.toUpperCase()))[0] || null;
  }
}
class Option extends El { constructor(text, value, d, selected) { super('option'); Object.assign(this, { text, value, selected }); } }

// The editor page with the section's static parts, the settings `s` and storage.local holding `local`.
const editor = (s, local = {}, extra = {}) => {
  const ids = Object.fromEntries(['pointer-tiles', 'pointer-body', 'pointer-own', 'pointer-pick', 'pointer-remove', 'pointer-file', 'pointer-anim-look', 'x-pointer'].map((id) => [id, new El(['pointer-tiles', 'pointer-body', 'pointer-own', 'x-pointer'].includes(id) ? 'div' : 'p')]));
  const reset = new El('button');
  const saved = [], previews = [], hints = [], changed = [], reads = [];
  let picked = null;
  const context = vm.createContext({
    console, JSON, Object, Array, String, Promise, setTimeout, Option, CSS: { escape: (x) => x }, ...extra,
    ...Object.fromEntries(['GZ_COLORS', 'GZ_SPEC', 'GZ_SYNC_BYTES', 'GZ_SYNC_ITEM_MAX'].map((k) => [k, G[k]])),
    // What the libraries load in node when the page's globals are not there (defaults.js, looks/lookparts.js).
    require: (f) => require(path.resolve(__dirname, '../../extension/looks', f)),
    document: {
      createElement: (tag) => (tag === 'canvas' ? Object.assign(new El('canvas'), { getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/png;base64,cGljdHVyZQ==' }) : new El(tag)),
      createElementNS: (ns, tag) => Object.assign(new El(tag), { namespaceURI: ns }),
      getElementById: (id) => ids[id] || null,
      querySelector: (sel) => (sel === '[data-reset-section="look/pointer"]' ? reset : null),
    },
    createImageBitmap: async (f) => { if (f.bad) throw new Error('no'); return { width: 64, height: 48, close() {} }; },
    chrome: {
      runtime: { lastError: null },
      storage: {
        local: {
          get: (k, cb) => {
            const result = Object.fromEntries([].concat(k).filter((x) => x in local).map((x) => [x, local[x]]));
            const answer = () => cb(result);
            reads.push(answer);
            setTimeout(() => { if (!context.holdReads) answer(); });
          },
          set: (v, cb) => setTimeout(() => { for (const [k, x] of Object.entries(v)) { changed.push(k); local[k] = x; } cb?.(); }),
          remove: (k, cb) => setTimeout(() => { delete local[k]; changed.push(k); cb?.(); }),
        },
        onChanged: { addListener: (f) => { context.storageChanged = f; } },
      },
    },
  });
  context.globalThis = context;
  for (const f of ['looks/motionx.js', 'looks/lookparts.js', 'looks/lookx.js', 'settings/editor-x.js', 'settings/editor-xmotion.js', 'settings/editor-pointer.js']) vm.runInContext(read(f), context);
  ids['pointer-file'].click = () => { picked = 'asked'; };
  context.GZ_EDITOR_X.mount({ s, t: (k, v) => (v ? k.replace(/\{(\w+)\}/g, (_, n) => v[n]) : k), frame: { contentWindow: null },
    // Kept as plain JSON: what the VM's realm made compares by value here.
    save: (keys, soon, parts) => saved.push(JSON.parse(JSON.stringify([keys, parts ?? null]))), preview: () => previews.push(JSON.stringify(s.extras)), hint: (...a) => hints.push(JSON.parse(JSON.stringify(a))) });
  const cards = () => ids['pointer-tiles'].children;
  const card = (v) => cards().find((c) => c.attrs['data-pointer'] === v);
  const part = (v, f) => card(v).children.find(f);
  const radio = (v) => part(v, (c) => c.tagName === 'INPUT');
  const shows = (v) => part(v, (c) => c.className === 'pt-stage').children.map((c) => c.src || (c.tagName === 'SVG' ? 'system' : c.className === 'pt-none' ? 'none' : '?'));
  const said = (v) => { const d = part(v, (c) => c.className === 'desc'); return d.hidden ? '' : d.textContent; };
  const choose = (v) => { const r = radio(v); r.checked = true; r.fire('change'); };
  // The Look's own controls under This Look's pointer: a select by its label.
  const lookSelect = (label) => ids['x-pointer'].all((n) => n.tagName === 'LABEL' && n.children[0]?.textContent === label)[0]?.children[1];
  return { ids, reset, cards, card, radio, shows, said, choose, lookSelect, saved, previews, hints, changed, reads, local, context, picked: () => picked, render: () => context.GZ_EDITOR_X.render() };
};
const settings = (extras = {}, parts = { x: { pointer: 'pumpkin', cursor: { kind: 'flicker' } } }) => ({ ...G.GZ_SANITIZE({ extras }), parts: structuredClone(parts) });

test('a card for every choice the setting takes, in its order, each a radio in one group named for the setting', async () => {
  assert.deepEqual(P.TILES(), G.GZ_SPEC.extras.pointer[1]);
  const e = editor(settings({}), { cursorImg: 'data:image/png;base64,b25l' });
  await tick();
  assert.deepEqual(e.cards().map((c) => c.attrs['data-pointer']), G.GZ_SPEC.extras.pointer[1]);
  for (const c of e.cards()) {
    const [input, stage, name] = c.children;
    assert.deepEqual([c.tagName, input.tagName, input.type, input.name, input.value], ['LABEL', 'INPUT', 'radio', 'extras.pointer', c.attrs['data-pointer']]);
    assert.ok('data-local' in input.attrs, 'the module keeps it in line, not the page\'s generic radios');
    assert.equal(stage.attrs['aria-hidden'], 'true', 'the pictures are decoration: the name says it');
    assert.equal(name.tagName, 'B');
    assert.ok(name.textContent.length > 1);
  }
  // Names: the two that are not sets, the sets' own names, the picture.
  assert.deepEqual(['look', 'lava', 'neon', 'own'].map((v) => e.card(v).children[2].textContent), ["The Look's pointer", 'Lava', 'Neon', 'Your own picture']);
  assert.equal(e.card('off'), undefined, 'the system\'s is the switch, not a card');
});

test('each card shows its pointer: a set\'s arrow and hand, the system\'s drawn, the Look\'s what the Look wears', async () => {
  const e = editor(settings());
  await tick();
  for (const set of Object.keys(L.CURSORS)) {
    const ext = L.CURSORS[set].svg ? 'svg' : 'png';
    assert.deepEqual(e.shows(set), [`assets/art/cursors/${set}/default.${ext}`, `assets/art/cursors/${set}/pointer.${ext}`], set);
    for (const f of e.shows(set)) assert.ok(fs.existsSync(path.join(__dirname, '../../extension', f)), f);
    assert.match(e.card(set).style.cursor, new RegExp(`^url\\("assets/art/cursors/${set}/pointer\\.${ext}"\\) \\d+ \\d+.*, pointer$`), `${set}: hovering wears its hand`);
  }
  assert.deepEqual(e.shows('look'), e.shows('pumpkin'), 'the Look\'s card: the Look\'s set');
  assert.equal(e.said('look'), 'Pumpkin');
  assert.deepEqual(e.shows('own'), ['none']);
  assert.equal(e.said('own'), 'Choose a picture…');
  assert.equal(e.card('own').tagName, 'BUTTON', 'nothing to wear yet: a button that asks for one, which the arrow keys pass by');
  assert.equal(e.radio('own'), undefined);
  assert.equal(e.ids['pointer-own'].hidden, true, 'Replace and Remove only once there is a picture');
  assert.equal(e.ids['pointer-anim-look'].textContent, "This Look's: Flicker");
  // A Look without a pointer, or any parts: the Look's card shows the system's.
  const bare = editor(settings({}, null));
  assert.deepEqual(bare.shows('look'), ['system', 'system']);
  assert.equal(bare.said('look'), 'System pointer');
  assert.equal(bare.ids['pointer-anim-look'].textContent, 'This Look has no pointer animation.');
});

test('a set\'s pictures load when its card is on screen, not when Settings opens', async () => {
  const e = editor(settings());
  await tick();
  let sets = 0;
  for (const c of e.cards()) {
    const stage = c.children.find((x) => x.className === 'pt-stage');
    for (const img of stage.children.filter((x) => x.tagName === 'IMG' && !x.src.startsWith('data:'))) { sets++; assert.equal(img.loading, 'lazy', img.src); }
  }
  assert.ok(sets >= 2 * Object.keys(L.CURSORS).length, 'every set\'s arrow and hand');
  assert.match(read('settings/editor-pointer.js'), /el\('img', \{ loading: 'lazy', src, alt: ''/, 'loading is set before src, which starts the fetch');
});

test('a card wears its hand as the cursor once it is on screen: the cursor images are fetched with the style', async () => {
  let report; const watched = [];
  const e = editor(settings(), {}, { IntersectionObserver: class { constructor(f) { report = f; } observe(el) { watched.push(el); } unobserve() {} } });
  await tick();
  assert.deepEqual(watched.map((el) => el.attrs['data-pointer']).sort(), P.TILES().sort(), 'every card is watched');
  assert.equal(e.card('aqua').style.cursor || '', '', 'not drawn yet: nothing fetched');
  report([{ isIntersecting: false, target: e.card('neon') }]);
  assert.equal(e.card('neon').style.cursor || '', '', 'a card out of view stays plain');
  report([{ isIntersecting: true, target: e.card('aqua') }]);
  assert.match(e.card('aqua').style.cursor, /^url\("assets\/art\/cursors\/aqua\/pointer\.png"\) \d+ \d+.*, pointer$/);
  assert.equal(e.card('lava').style.cursor || '', '');
  // Once on screen it follows the state: the Look's card changes what it wears with the Look.
  e.context.GZ_EDITOR_X.render();
  assert.equal(e.card('lava').style.cursor || '', '', 'a render does not draw the cards still out of view');
});

test('choosing a card saves the student\'s setting alone and shows it in the preview; the Look stays as it was', async () => {
  const s = settings(), look = structuredClone(s.parts);
  const e = editor(s);
  await tick();
  assert.equal(e.radio('look').checked, true, 'the Look\'s, by default');
  e.choose('lava');
  assert.equal(s.extras.pointer, 'lava');
  assert.deepEqual(e.saved, [[['extras'], null]], 'the settings\' extras, never the Look\'s parts');
  assert.deepEqual(e.previews, [JSON.stringify(s.extras)], 'the preview has it before the save');
  assert.deepEqual(s.parts, look);
  assert.deepEqual(e.cards().filter((c) => c.children[0].checked).map((c) => c.attrs['data-pointer']), ['lava']);
  e.choose('rose');
  assert.equal(s.extras.pointer, 'rose');
  // Another Look is worn: the choice stays, and the Look's card follows the new Look.
  s.parts = { x: { pointer: 'ghost' } };
  e.render();
  assert.equal(s.extras.pointer, 'rose');
  assert.equal(e.radio('rose').checked, true);
  assert.deepEqual(e.shows('look'), e.shows('ghost'));
  assert.equal(e.said('look'), 'Ghost');
  // A reset or another tab changes the setting: the cards follow it.
  s.extras.pointer = 'look';
  e.render();
  assert.equal(e.radio('look').checked, true);
  assert.equal(e.saved.length, 2, 'following the state saves nothing');
});

test('their own picture: chosen, it is kept on this computer and becomes the pointer; removed, the Look\'s comes back', async () => {
  const s = settings(), look = structuredClone(s.parts);
  const e = editor(s);
  await tick();
  e.card('own').click();
  assert.equal(e.picked(), 'asked', 'its card opens the file chooser');
  assert.equal(s.extras.pointer, 'look', 'and chooses nothing yet');
  const file = e.ids['pointer-file'];
  file.files = [{ type: 'image/png', size: 100 }];
  file.fire('change');
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(e.local.cursorImg, 'data:image/png;base64,cGljdHVyZQ==', 'scaled, as PNG, in storage.local');
  assert.equal(s.extras.pointer, 'own');
  assert.deepEqual(e.saved, [[['extras'], null]]);
  assert.deepEqual(s.parts, look, 'never a Look part');
  assert.deepEqual(e.shows('own'), [e.local.cursorImg, e.local.cursorImg]);
  assert.equal(e.card('own').tagName, 'LABEL');
  assert.equal(e.radio('own').checked, true);
  assert.equal(e.said('own'), '');
  assert.equal(e.card('own').style.cursor, `url("${e.local.cursorImg}") 0 0, pointer`);
  assert.equal(e.ids['pointer-own'].hidden, false);
  e.ids['pointer-pick'].click();
  assert.equal(e.picked(), 'asked', 'Replace picture… opens the file chooser');
  // A file that isn't a picture: said, and nothing changes.
  file.files = [{ type: 'image/png', size: 100, bad: true }];
  file.fire('change');
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(e.hints, [["That file isn't a picture Glaze can read.", true]]);
  assert.equal(s.extras.pointer, 'own');
  // Removed: gone from storage; the pointer is the Look's again, and focus goes to the card that asks for one.
  e.ids['pointer-remove'].click();
  for (let i = 0; i < 3; i++) await tick();
  assert.ok(!('cursorImg' in e.local));
  assert.equal(s.extras.pointer, 'look');
  assert.equal(e.radio('look').checked, true);
  assert.equal(e.card('own').tagName, 'BUTTON');
  assert.equal(e.card('own').focused, true);
  assert.equal(e.ids['pointer-own'].hidden, true);
  assert.deepEqual(s.parts, look);
});

test('pointer uploads refuse other types and files over 5 MiB before decoding', async () => {
  const s = settings(), e = editor(s);
  await tick();
  let decoded = 0;
  e.context.createImageBitmap = async () => { decoded++; return { width: 64, height: 48, close() {} }; };
  for (const f of [{ type: 'image/gif', size: 100 }, { type: 'image/svg+xml', size: 100 }, { type: '', size: 100 },
    { type: 'image/png', size: 5 * 1024 * 1024 + 1 }, { type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }]) {
    e.ids['pointer-file'].files = [f];
    e.ids['pointer-file'].fire('change');
    for (let i = 0; i < 3; i++) await tick();
  }
  assert.equal(decoded, 0, 'accept= is only a file chooser hint; invalid files must never reach the decoder');
  assert.equal(e.hints.length, 5);
  assert.ok(e.hints.every((h) => h[1] === true));
  assert.deepEqual(e.changed, []);
  assert.equal(s.extras.pointer, 'look');
  for (const type of ['image/png', 'image/jpeg']) {
    e.ids['pointer-file'].files = [{ type, size: 5 * 1024 * 1024 }];
    e.ids['pointer-file'].fire('change');
    for (let i = 0; i < 3; i++) await tick();
  }
  assert.equal(decoded, 2, 'both promised formats at the size boundary are accepted');
  assert.equal(s.extras.pointer, 'own');
});

test('a pending upload cannot undo a later removal, pointer choice or upload', async () => {
  for (const action of ['remove', 'choose', 'upload']) {
    const s = settings({ pointer: 'own' }), e = editor(s, { cursorImg: 'data:image/png;base64,b25l' });
    await tick();
    const pending = [];
    let closed = 0;
    e.context.createImageBitmap = () => new Promise((resolve) => pending.push(() => resolve({ width: 64, height: 48, close() { closed++; } })));
    const upload = () => { e.ids['pointer-file'].files = [{ type: 'image/png', size: 100 }]; e.ids['pointer-file'].fire('change'); };
    upload();
    if (action === 'remove') e.ids['pointer-remove'].click();
    else if (action === 'choose') e.choose('lava');
    else upload();
    for (let i = 0; i < 3; i++) await tick();
    pending[0]();
    for (let i = 0; i < 3; i++) await tick();
    assert.deepEqual(e.changed, action === 'remove' ? ['cursorImg'] : [], `${action}: the superseded decode must not write`);
    assert.equal(s.extras.pointer, action === 'remove' ? 'look' : action === 'choose' ? 'lava' : 'own');
    assert.equal(closed, 1, 'even a superseded bitmap is released');
    if (action === 'upload') {
      pending[1]();
      for (let i = 0; i < 3; i++) await tick();
      assert.deepEqual(e.changed, ['cursorImg'], 'the newest upload can still finish');
      assert.equal(closed, 2);
    }
  }
});

test('a picture added or removed in another tab shows here; one that is no bitmap data URL is not shown', async () => {
  const s = settings({ pointer: 'aqua' });
  const e = editor(s, { cursorImg: 'data:image/png;base64,b25l' });
  await tick();
  assert.deepEqual(e.shows('own'), ['data:image/png;base64,b25l', 'data:image/png;base64,b25l'], 'read from storage when the page opens');
  e.context.storageChanged({ cursorImg: { newValue: 'data:image/png;base64,dHdv' } }, 'local');
  assert.deepEqual(e.shows('own'), ['data:image/png;base64,dHdv', 'data:image/png;base64,dHdv']);
  e.context.storageChanged({ cursorImg: { newValue: 'javascript:alert(1)' } }, 'local');
  assert.deepEqual(e.shows('own'), ['none']);
  e.context.storageChanged({ cursorImg: { newValue: 'data:image/png;base64,dHdv' } }, 'sync');
  assert.deepEqual(e.shows('own'), ['none'], 'only this device\'s storage');
  assert.equal(s.extras.pointer, 'aqua', 'a picture arriving does not choose it');
});

test('an initial picture read cannot overwrite a newer storage change in the editor', () => {
  for (const next of ['data:image/png;base64,dHdv', undefined]) {
    const e = editor(settings(), { cursorImg: 'data:image/png;base64,b25l' });
    e.context.holdReads = true;
    e.context.storageChanged({ cursorImg: { newValue: next } }, 'local');
    e.reads[0]();
    assert.deepEqual(e.shows('own'), next ? [next, next] : ['none']);
    assert.equal(e.ids['pointer-own'].hidden, !next);
  }
});

test('the section: the switch in its heading, a body with the cards, the picture\'s controls and the animation switch, and the Look\'s pointer', () => {
  const html = read('options.html');
  const section = html.split('data-editor-section="look/pointer"')[1].split('</section>')[0];
  const cut = section.indexOf('</div>\n'), heading = section.slice(0, cut), rest = section.slice(cut);
  assert.match(heading, /<input type="checkbox" role="switch" data-key="extras\.pointerOn" aria-label="Custom pointer">/);
  const [body, more] = rest.split('<details class="more">');
  assert.match(body, /<div id="pointer-body" class="stack">/);
  assert.match(body, /id="pointer-tiles" data-setting-owner="extras\.pointer"/);
  assert.match(body, /<input type="checkbox" data-key="extras\.pointerAnim"/);
  assert.match(body, /<button type="button" id="pointer-pick" aria-describedby="pointer-own-note">Replace picture…<\/button>/);
  assert.match(body, /<input type="file" id="pointer-file" accept="image\/png,image\/jpeg" hidden>/);
  assert.match(more, /^<summary>This Look's pointer<\/summary>\n<div id="x-pointer" class="group"><\/div>\n<\/details>/);
  // The picture is asked for here only: the old routes to it are gone.
  assert.doesNotMatch(html, /id="cursor-(pick|file|img|own|note)"/);
  assert.doesNotMatch(read('settings/options.js'), /cursorImg/);
  assert.doesNotMatch(read('settings/editor-xmotion.js'), /Pointers, stickers and rotation/);
  // The Look's pointer offers the student's own picture only to a Look that wears it already.
  assert.match(read('settings/editor-pointer.js'), /MX\(\)\.POINTERS\.filter\(\(k\) => k !== 'own' \|\| v === 'own'\)/);
});

test('the switch: off hides the cards and the animation switch and keeps the choice; on shows them again', async () => {
  const s = settings({ pointer: 'lava' });
  const e = editor(s);
  await tick();
  assert.equal(e.ids['pointer-body'].hidden, false);
  // options.js saves the switch (data-key) and asks the builders to follow.
  s.extras.pointerOn = false;
  e.render();
  assert.equal(e.ids['pointer-body'].hidden, true);
  assert.equal(s.extras.pointer, 'lava');
  assert.equal(e.ids['x-pointer'].hidden, false, 'the Look\'s pointer stays reachable');
  s.extras.pointerOn = true;
  e.render();
  assert.equal(e.ids['pointer-body'].hidden, false);
  assert.equal(e.radio('lava').checked, true);
  assert.deepEqual(e.saved, [], 'following the state saves nothing');
});

test('This Look\'s pointer: the Look\'s set and cursor effect, written to the Look\'s parts alone', async () => {
  const s = settings({ pointer: 'aqua' }), extras = structuredClone(s.extras);
  const e = editor(s);
  await tick();
  const set = e.lookSelect('Pointer');
  assert.equal(set.value ?? set.children.find((o) => o.selected)?.value, 'pumpkin');
  assert.ok(!set.children.some((o) => o.value === 'own'), 'the student\'s picture is offered only to a Look that wears it');
  set.value = 'lava';
  set.fire('change');
  assert.equal(s.parts.x.pointer, 'lava');
  assert.deepEqual(e.saved.at(-1), [['parts'], ['pointer']]);
  const effect = e.lookSelect('Cursor effect');
  assert.equal(effect.children.find((o) => o.selected)?.value, 'flicker');
  effect.value = '';
  effect.fire('change');
  assert.equal(s.parts.x.cursor, undefined);
  assert.deepEqual(e.saved.at(-1), [['parts'], ['cursor']]);
  assert.deepEqual(s.extras, extras, 'the student\'s settings stay as they were');
  // The Look's card follows the Look's set.
  assert.deepEqual(e.shows('look'), e.shows('lava'));
});

test('Reset section takes the Look\'s pointer and cursor effect out too, after the section\'s own save', async () => {
  const s = settings({ pointer: 'aqua' }, { x: { pointer: 'pumpkin', cursor: { kind: 'flicker' }, type: { kind: 'ink' } } });
  const e = editor(s);
  await tick();
  e.reset.fire('click', { isTrusted: false });
  assert.deepEqual(e.saved, [], 'only a person\'s click');
  e.reset.fire('click');
  assert.deepEqual(JSON.parse(JSON.stringify(s.parts)), { x: { type: { kind: 'ink' } } }, 'the Look\'s typing effect is Motion\'s, and stays');
  assert.deepEqual(e.saved, [[['parts'], ['pointer']], [['parts'], ['cursor']], [['parts'], ['pointer', 'cursor']]]);
  assert.equal(e.lookSelect('Pointer').children.find((o) => o.selected)?.value, '');
});

test('a synced own-picture choice without this device’s picture still offers the file chooser', async () => {
  const s = settings({ pointer: 'own' }), e = editor(s);
  await tick();
  assert.equal(e.card('own').tagName, 'BUTTON', 'no local picture: the card must let the student supply one');
  assert.equal(e.radio('own'), undefined);
  e.card('own').click();
  assert.equal(e.picked(), 'asked');
  assert.equal(s.extras.pointer, 'own', 'the synced choice is kept while the picture is missing');
  e.ids['pointer-file'].files = [{ type: 'image/jpeg', size: 100 }];
  e.ids['pointer-file'].fire('change');
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(e.radio('own').checked, true);
  e.context.storageChanged({ cursorImg: { newValue: undefined } }, 'local');
  assert.equal(e.card('own').tagName, 'BUTTON', 'removing the selected picture in another tab leaves a way to replace it');
});
