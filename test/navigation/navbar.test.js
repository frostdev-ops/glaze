// Glaze's own navigation bar: the model (navigation/navbar.js), its settings, the worker's pin write and the page hooks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const G = require('../../extension/content/defaults.js');
const L = require('../../extension/navigation/navlayout.js');
const NI = require('../../extension/navigation/nav-items.js');
const M = require('../../extension/navigation/navbar.js');

const read = (f) => fs.readFileSync(require.resolve(`../../extension/${f}`), 'utf8');
const ULTRA = ['profile', 'institution-page', 'stream', 'course', 'organization', 'calendar', 'messages', 'grades', 'tools', 'logout', 'glaze']
  .map((id) => ({ id, label: id === 'profile' ? 'Alex Example' : id[0].toUpperCase() + id.slice(1), href: `https://school.test/ultra/${id}`, active: id === 'course', badge: id === 'messages' ? '3' : '' }));
const ids = (list) => list.map((i) => i.id);

test('the default bar: the places, a divider, the rest; the account and signing out at the foot; Glaze settings opt-in', () => {
  const m = M.build({ native: ULTRA });
  assert.deepEqual(m.groups.map((g) => [g.id, ids(g.items)]), [['main', ['institution-page', 'stream', 'course', 'organization', 'calendar', 'messages', 'grades']], ['more', ['tools']]]);
  assert.equal(m.account.id, 'profile'); assert.equal(m.account.label, 'Alex Example'); assert.equal(m.signout.id, 'logout');
  assert.ok(!m.items.some((i) => i.id === 'glaze'), "Ultra's own Glaze settings item isn't the bar's");
  assert.equal(m.items.find((i) => i.id === 'messages').badge, '3');
  assert.equal(m.items.find((i) => i.id === 'messages').icon, 'inbox');
  assert.deepEqual(ids(m.tabs), ['institution-page', 'course', 'calendar', 'messages']);
  assert.deepEqual(m.sheet.map((g) => ids(g.items)), [['stream', 'organization', 'grades'], ['tools']]);
  assert.deepEqual(m.slots, { top: [], bottom: [] });
});

test('a site missing a tab fills mobile from what comes first; badges are short', () => {
  const m = M.build({ native: [{ id: 'dashboard', label: 'Dashboard' }, { id: 'calendar', label: 'Calendar' }, { id: 'grades', label: 'Grades', badge: 120 }, { id: 'help', label: 'Help' }] });
  assert.deepEqual(ids(m.tabs), ['dashboard', 'calendar', 'grades', 'help']);
  assert.equal(m.items.find((i) => i.id === 'grades').badge, '99+');
  assert.deepEqual(m.sheet, []);
});

test("a worn Look's layout orders, groups, hides and icons the bar; the student's own choices win where they set one", () => {
  const look = L.clean({ groups: [{ label: 'Study', items: ['calendar', 'course', 'w:clock'] }], hidden: ['stream', 'tools'], icons: { calendar: 'star' }, links: [{ id: 'library0000a', n: 'Library', u: 'https://library.test/', i: 'book' }] });
  let m = M.build({ native: ULTRA, look });
  assert.deepEqual(m.groups.map((g) => [g.label, ids(g.items)]), [['Study', ['calendar', 'course', 'institution-page', 'organization', 'messages', 'grades', 'link:library0000a']]]);
  assert.equal(m.items.find((i) => i.id === 'calendar').icon, 'star');
  assert.equal(m.items.find((i) => i.id === 'stream').hidden, true);
  const prefs = M.clean({ items: { stream: { hidden: false, label: 'Feed', icon: 'chat' }, calendar: { icon: 'calendar' } } });
  m = M.build({ native: ULTRA, look, prefs });
  const stream = m.items.find((i) => i.id === 'stream');
  assert.deepEqual([stream.hidden, stream.label, stream.icon], [false, 'Feed', 'chat']);
  assert.equal(m.items.find((i) => i.id === 'calendar').icon, 'calendar');
  assert.ok(ids(m.groups[0].items).includes('stream'));
});

test("the student's older rail items (navItems) still hide, order and add links while no layout groups the bar", () => {
  const legacy = NI.clean({ hidden: ['organization'], order: ['grades', 'course'], links: [{ id: 'aaaaaaaaaaaa', n: 'Wiki', u: 'https://wiki.test/', i: 'globe', tab: true }] });
  const m = M.build({ native: ULTRA, legacy });
  assert.deepEqual(ids(m.groups[0].items), ['grades', 'course', 'institution-page', 'stream', 'calendar', 'messages']);
  assert.deepEqual(ids(m.groups[1].items), ['tools', 'link:aaaaaaaaaaaa']);
  const wiki = m.items.find((i) => i.id === 'link:aaaaaaaaaaaa');
  assert.deepEqual([wiki.href, wiki.tab, wiki.icon], ['https://wiki.test/', true, 'globe']);
});

test("the student's own groups, tabs and Glaze items", () => {
  const prefs = M.clean({ groups: [{ label: 'Daily', items: ['messages', 'glaze:notes', 'calendar'] }, { items: ['grades', 'profile'] }], tabs: ['grades', 'messages', 'logout'], glaze: ['notes', 'search', 'bogus'] });
  assert.deepEqual(prefs.groups, [{ label: 'Daily', items: ['messages', 'glaze:notes', 'calendar'] }, { items: ['grades'] }], 'the foot is not placeable');
  assert.deepEqual(prefs.tabs, ['grades', 'messages']);
  assert.deepEqual(prefs.glaze, ['notes', 'search']);
  const m = M.build({ native: ULTRA, prefs, names: { notes: 'Notizen' } });
  assert.deepEqual(m.groups.map((g) => ids(g.items)), [['messages', 'glaze:notes', 'calendar', 'institution-page', 'stream', 'course', 'organization', 'tools'], ['grades', 'glaze:search']]);
  const notes = m.items.find((i) => i.id === 'glaze:notes');
  assert.deepEqual([notes.label, notes.action, notes.href], ['Notizen', 'notes', undefined]);
  assert.equal(m.items.find((i) => i.id === 'glaze:search').label, 'Search');
  assert.deepEqual(ids(m.tabs).slice(0, 2), ['grades', 'messages']);
  assert.equal(M.build({ native: ULTRA }).items.some((i) => i.id.startsWith('glaze:')), false, 'none by default');
});

test("Glaze's Documents item: opt-in, drawn when on, and its click opens Documents beside the bar (its own tab in Settings' preview)", async () => {
  const E = require('../../extension/settings/editor-navbar.js');
  // Off until the student turns it on, a fresh device too (its one item is Glaze settings).
  assert.deepEqual(M.clean({}).glaze, []);
  assert.deepEqual(M.initial(undefined, undefined, true).glaze, ['settings']);
  assert.ok(!M.build({ native: ULTRA, prefs: M.initial(undefined, undefined, true) }).items.some((i) => i.id === 'glaze:documents'));
  const prefs = M.clean({ glaze: ['documents', 'notes'], groups: [{ items: ['glaze:documents', 'calendar'] }], tabs: ['glaze:documents'] });
  assert.deepEqual([prefs.glaze, prefs.groups[0].items, prefs.tabs], [['notes', 'documents'], ['glaze:documents', 'calendar'], ['glaze:documents']], 'placeable like the other Glaze items');
  const m = M.build({ native: ULTRA, prefs: M.clean({ glaze: ['documents'] }) });
  const item = m.items.find((i) => i.id === 'glaze:documents');
  assert.deepEqual([item.label, item.icon, item.action, item.href], ['Documents', 'documents', 'documents', undefined]);
  assert.ok(ids(m.groups.at(-1).items).includes('glaze:documents'), 'with the links and Glaze items, in the last group');
  assert.equal(M.build({ native: ULTRA, prefs: M.clean({ glaze: ['documents'] }), names: { documents: 'Dokumente' } }).items.find((i) => i.id === 'glaze:documents').label, 'Dokumente');
  // A drawing of its own: the Notes item's page is not Documents'.
  assert.ok(M.PICKS.includes('documents') && M.MOD_PICKS.includes('documents'));
  assert.notEqual(M.ICONS.documents, M.ICONS.notes);
  // Settings → Navigation lists it where the bar puts it, by the name it is given.
  const row = E.rows({ glaze: ['documents'] }, { names: (id) => (id === 'glaze:documents' ? 'Dokumente' : id) }).flatMap((g) => g.items).find((i) => i.id === 'glaze:documents');
  assert.deepEqual([row.name, row.icon, row.hidden], ['Dokumente', 'documents', false]);
  // The page's bar names it in the page's language.
  const src = read('navigation/page/navbar.js');
  const names = vm.runInNewContext(`(${src.match(/names: (\{ notes: t\('Notes'\)[^}]*\})/)[1]})`, { t: (k) => `«${k}»` });
  assert.equal(names.documents, '«Documents»');
  // Its click, the student's own only: Documents as a page of the site, as Settings opens (settings/page/settingspage.js); its own
  // tab, which the worker opens (background/background.js 'papers'), in Settings' preview of the bar or where the page can't hold it.
  for (const [isPreview, opens, want] of [[false, true, [['open', '', 'papers']]], [true, true, ['papers']], [false, false, [['open', '', 'papers'], 'papers']]]) {
    const sent = [];
    const ctx = { send: (m) => sent.push(m), isPreview, arranged: () => null, goNative() {}, site: { home: () => 'home' },
      X: { need: async (file, ready) => { sent.push(['need', file]); return ready(); } },
      GZ_SETTINGS_PAGE: { open: async (...a) => { sent.push(['open', ...a]); return opens; } } };
    const glaze = vm.runInNewContext(`${src.slice(src.indexOf('  const glaze = (what, e) => {'), src.indexOf("  // The site's own item:"))} glaze`, ctx);
    glaze('documents', { isTrusted: false });
    glaze('documents');
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    assert.deepEqual(sent, [], 'a mod\'s nav.go or a scripted click opens nothing');
    glaze('documents', { isTrusted: true });
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    assert.deepEqual(JSON.parse(JSON.stringify(sent.filter((x) => x[0] !== 'need'))), want, JSON.stringify({ isPreview, opens }));
    if (!isPreview) assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), ['need', 'settings/page/settingspage.js']);
  }
  // Picking it while Settings or Documents is open doesn't leave first: it takes Settings' place, or stays.
  assert.match(src, /!\['glaze:settings', 'glaze:documents'\]\.includes\(target\.dataset\.id\) && !\['customize',[^\n]*GZ_SETTINGS_PAGE\?\.close\(\)/);
  // Open, it is where you are: its item is marked, the site's are not.
  const marking = src.slice(src.indexOf('    const glazePage = '), src.indexOf('    // Glaze\'s widgets load with the first one turned on'));
  for (const [showing, active] of [['papers', 'glaze:documents'], ['settings', 'glaze:settings'], ['', null]]) {
    const items = [{ id: 'glaze:settings' }, { id: 'glaze:documents' }, { id: 'course' }];
    vm.runInNewContext(`${marking.replace(/const native = [\s\S]*?(?=    if \(glazePage\))/, '')}`, { globalThis: { GZ_SETTINGS_PAGE: { showing: () => showing } }, model: { items } });
    assert.deepEqual(items.filter((i) => i.active).map((i) => i.id), active ? [active] : [], showing);
  }
});

test("navbarItems cleaning drops what doesn't fit and is idempotent", () => {
  const raw = {
    items: { course: { label: `  ${'x'.repeat(80)}‮ `, icon: 'nope', hidden: 'yes' }, 'link:bad': { hidden: true }, __proto__: { hidden: true }, 'mod:countdown.next': { hidden: true }, calendar: { icon: 'star', hidden: true } },
    groups: [...Array(12)].map((_, i) => ({ label: 'g'.repeat(40), items: ['course', 'calendar', 'nonsense', i] })),
    tabs: 'course', glaze: 'notes', links: [{ id: 'aaaaaaaaaaaa', n: 'A', u: 'javascript:alert(1)' }, { id: 'bbbbbbbbbbbb', n: 'B', u: 'https://b.test/' }],
  };
  const c = M.clean(raw);
  assert.equal(c.items.course.label.length, 40); assert.ok(!('icon' in c.items.course) && !('hidden' in c.items.course));
  assert.deepEqual(c.items.calendar, { icon: 'star', hidden: true });
  assert.deepEqual(c.items['mod:countdown.next'], { hidden: true });
  assert.ok(!('link:bad' in c.items));
  assert.equal(c.groups.length, 8); assert.deepEqual(c.groups[0].items, ['course', 'calendar']); assert.deepEqual(c.groups[1].items, []);
  assert.equal(c.groups[0].label.length, 24);
  assert.deepEqual([c.tabs, c.glaze, ids(c.links)], [[], [], ['bbbbbbbbbbbb']]);
  assert.deepEqual(M.clean(c), c);
  assert.deepEqual(M.clean(null), M.clean());
});

test("mods' items go to their slot or the group they name, else the last group", () => {
  const mods = [{ owner: 'a', id: 'mod:a.top', label: 'Top', slot: 'top' }, { owner: 'a', id: 'mod:a.main', label: 'Main', group: 'main', icon: 'star', badge: 2 }, { owner: 'a', id: 'mod:a.any', label: 'Any', icon: 'bogus' }, { owner: 'b', id: 'nope', label: 'Bad id' }];
  const m = M.build({ native: ULTRA, mods });
  assert.deepEqual(ids(m.slots.top), ['mod:a.top']);
  assert.equal(m.groups[0].items.at(-1).id, 'mod:a.main');
  assert.equal(m.groups.at(-1).items.at(-1).id, 'mod:a.any');
  assert.equal(m.items.find((i) => i.id === 'mod:a.any').icon, 'link');
  assert.equal(m.items.find((i) => i.id === 'mod:a.main').badge, '2');
  assert.ok(!m.items.some((i) => i.id === 'nope'));
  assert.equal(M.build({ native: ULTRA, mods, prefs: M.clean({ items: { 'mod:a.top': { hidden: true } } }) }).slots.top.length, 0, 'the student can hide a mod item');
});

test('the model accepts the longest mod API id', () => {
  const id = `mod:${'a'.repeat(48)}.${'b'.repeat(32)}`;
  const m = M.build({ mods: [{ owner: 'a', id, label: 'Longest' }] });
  assert.ok(m.items.some((i) => i.id === id));
});

test('mobile keeps mod slot items reachable', () => {
  const m = M.build({ native: ULTRA, mods: [{ owner: 'a', id: 'mod:a.top', label: 'Top', slot: 'top' }, { owner: 'a', id: 'mod:a.bottom', label: 'Bottom', slot: 'bottom' }] });
  const mobile = [...m.tabs, ...m.sheet.flatMap((g) => g.items)];
  for (const key of ['mod:a.top', 'mod:a.bottom']) assert.equal(mobile.filter((i) => i.id === key).length, 1, key);
});

test('on by default: a floating rail, open on wide windows; Look codes carry how it looks, not whether it is on', async () => {
  assert.equal(M.railOpen('auto', 1280), true); assert.equal(M.railOpen('auto', 1279), false);
  assert.equal(M.railOpen('open', 900), true); assert.equal(M.railOpen('icons', 2000), false);
  const DEF = { on: true, place: 'rail', style: 'float', rail: 'auto', course: 'same', cmenu: true, tabs: true, peek: true, badges: true, brand: 'glaze' };
  assert.deepEqual(G.GZ_SANITIZE({}).navbar, DEF);
  assert.deepEqual(G.GZ_SANITIZE({ navbar: { on: 1, place: 'side', style: 'glass', rail: 'wide', course: 'gone', brand: 'school' } }).navbar, { ...DEF, brand: 'school' });
  for (const icon of M.PICKS) assert.match(M.ICONS[icon], /^[Mm][\d.\s,a-zA-Z-]+$/, icon);
  assert.ok(NI.ICONS.every((i) => M.PICKS.includes(i)), "every link icon a Look may give is one of the bar's");
  const S = require('../../extension/sharing/share.js');
  const s = G.GZ_SANITIZE({ navbar: { on: false, place: 'top', style: 'embed', course: 'icons', tabs: false } });
  const got = await S.decode(await S.encode(s, {}, null));
  assert.deepEqual(got.navbar, { place: 'top', style: 'embed', course: 'icons', tabs: false }, 'only what differs from the default, never on');
  assert.deepEqual((await S.decode(await S.encode(G.GZ_SANITIZE({}), {}, null))).navbar, {});
  const raw = (o) => S.PREFIX + Buffer.from(require('node:zlib').deflateRawSync(Buffer.from(JSON.stringify({ c: G.GZ_COLORS.map(([v]) => G.GZ_DEFAULTS.colors[v].slice(1)).join(''), ...o })))).toString('base64url');
  for (const v of [{ on: false }, { place: 'left' }, { style: 1 }, []]) await assert.rejects(S.decode(raw({ v })), JSON.stringify(v));
  assert.deepEqual((await S.decode(raw({ v: { place: 'top' } }))).navbar, { place: 'top' });
});

test('where the bar is: the placement, the course state, the style and the room it keeps', () => {
  const n = G.GZ_SANITIZE({}).navbar;
  const L1 = (o, ctx) => M.layout({ ...n, ...o }, ctx);
  assert.deepEqual(L1({}, { width: 1440 }), { place: 'rail', open: true, style: 'float', tabs: true, menu: false, left: 272, top: 0, words: 'rail auto float tabs' });
  assert.deepEqual(L1({}, { width: 1100 }), { place: 'rail', open: false, style: 'float', tabs: true, menu: false, left: 96, top: 0, words: 'rail auto float tabs' });
  assert.equal(L1({ style: 'embed' }, { width: 1440 }).left, 248);
  assert.equal(L1({ style: 'embed', rail: 'icons' }, { width: 1440 }).left, 72);
  assert.deepEqual(L1({ place: 'top' }, { width: 1440 }), { place: 'top', open: false, style: 'float', tabs: true, menu: false, left: 0, top: 80, words: 'top float tabs' });
  assert.equal(L1({ place: 'top', style: 'embed' }).top, 56);
  assert.equal(L1({}, { width: 1440, rail: 'icons' }).left, 96, 'a pin just picked wins until storage says so');
  assert.deepEqual(L1({ course: 'icons' }, { width: 1440, course: true }), { place: 'rail', open: false, style: 'float', tabs: true, menu: false, left: 96, top: 0, words: 'rail icons float tabs' });
  assert.equal(L1({ course: 'icons' }, { width: 1440, course: true, rail: 'open' }).open, false, 'icons inside a course whatever the pin');
  assert.equal(L1({ course: 'top' }, { course: true }).place, 'top');
  assert.deepEqual(L1({ course: 'hide' }, { course: true }), { place: 'none', open: false, style: 'float', tabs: false, menu: false, left: 0, top: 0, words: 'none float' });
  assert.equal(L1({ course: 'hide' }, { course: false }).place, 'rail', 'only inside a course');
  assert.equal(L1({ tabs: true }, { tabs: false }).words, 'rail auto float', 'no course tabs to hold');
  assert.deepEqual([L1({}, { width: 800 }).left, L1({ place: 'top' }, { width: 800 }).top], [0, 0], 'a phone keeps no side or top room');
  // A course's own menu (Canvas, Moodle): a top bar takes a second row for it; the rail holds it as a group.
  assert.deepEqual([L1({ place: 'top' }, { width: 1440, course: true, menu: true }).top, L1({ place: 'top' }, { width: 1440, course: true, menu: true }).words], [124, 'top float tabs menu']);
  assert.equal(L1({}, { width: 1440, course: true, menu: true }).words, 'rail auto float tabs menu');
  assert.equal(L1({ place: 'top', cmenu: false }, { width: 1440, course: true, menu: true }).top, 80, 'turned off, no second row');
  assert.equal(L1({ place: 'top' }, { width: 1440, course: false, menu: true }).menu, false, 'only inside a course');
  assert.equal(L1({ course: 'hide' }, { course: true, menu: true }).menu, false, 'nor with the bar hidden there');
  assert.deepEqual(['home', 'modules', 'assignments', 'quizzes', 'discussions', 'grades', 'people', 'files', 'syllabus', 'announcements', 'zoom', 'outcomes', 'settings', 'mystery'].map((k) => M.courseIcon(k)),
    ['home', 'layers', 'pencil', 'quiz', 'chat', 'grades', 'people', 'folder', 'book', 'megaphone', 'video', 'star', 'gear', 'doc']);
  assert.equal(M.courseIcon('', 'Participants'), 'people', 'by its name where the key says nothing');
  // theme.css reserves the same room at first paint, from the same words.
  const css = read('content/theme.css');
  for (const [rule, px] of [['html[data-gz-navbar~="rail"] { --gz-navbar-left', 96], ['html[data-gz-navbar~="rail"][data-gz-navbar~="embed"] { --gz-navbar-left', 72], ['html[data-gz-navbar~="rail"][data-gz-navbar~="open"] { --gz-navbar-left', 272],
    ['html[data-gz-navbar~="rail"][data-gz-navbar~="open"][data-gz-navbar~="embed"] { --gz-navbar-left', 248], ['html[data-gz-navbar~="top"] { --gz-navbar-top', 80], ['html[data-gz-navbar~="top"][data-gz-navbar~="embed"] { --gz-navbar-top', 56],
    ['html[data-gz-navbar~="rail"][data-gz-navbar~="auto"] { --gz-navbar-left', 272], ['html[data-gz-navbar~="rail"][data-gz-navbar~="auto"][data-gz-navbar~="embed"] { --gz-navbar-left', 248]]) assert.ok(css.includes(`${rule}: ${px}px; }`), rule);
  for (const rule of ['#main-content-inner { padding-inline-start: var(--gz-navbar-left) !important; }', '#main-content { box-sizing: border-box; padding-top: var(--gz-navbar-top) !important; }',
    'html[data-gz-navbar] .inner-wrap > section.course,\n  html[data-gz-navbar] .inner-wrap > :where(.routed-page):is(.routed-page, section.course) { box-sizing: border-box; padding-inline-start: var(--gz-navbar-left) !important; padding-top: var(--gz-navbar-top) !important; }',
    '#gz-ctabs-frames { inset-inline-start: var(--gz-navbar-left); top: var(--gz-navbar-top); }', 'html[data-gz-ctabs~="nav"] #gz-ctabs { display: none !important; }']) assert.ok(css.includes(rule), rule);
  // A course is padded for the bar inside its own height (and is itself a .route-view-container on Ultra), so its cap
  // leaves the bar's room in, footer or not: taken twice, the page stopped a bar's height above the footer.
  for (const rule of ['html[data-gz-navbar][data-gz-footer] .inner-wrap > section.course,\nhtml[data-gz-navbar][data-gz-footer] .inner-wrap > :where(.routed-page):is(.routed-page, section.course) {\n  max-height: calc(100vh - var(--gz-footer-h)) !important;',
    'html[data-gz-navbar]:not([data-gz-footer]) .inner-wrap > section.course,\n  html[data-gz-navbar]:not([data-gz-footer]) .inner-wrap > :where(.routed-page):is(.routed-page, section.course) { max-height: 100vh !important; }']) assert.ok(css.includes(rule), rule);
  assert.ok(css.indexOf('html[data-gz-navbar][data-gz-footer] .inner-wrap >') > css.indexOf('html[data-gz-footer] .route-view-container'), 'after the general cap, so it wins');
});

test('full-window Ultra layers offset their content and keep their covering edges', () => {
  const css = read('content/theme.css');
  const selector = 'html[data-gz-navbar] .bb-offcanvas-panel.screen:not(.peek, :is(.peek, .peek-panel__content-wrapper, .ms-Panel-main, .bb-offcanvas-panel.screen) *) > .bb-offcanvas-panel-wrap';
  assert.ok(css.includes(`${selector} { inset-inline-start: var(--gz-navbar-left) !important; top: var(--gz-navbar-top) !important; width: auto !important; }`));
  assert.ok(css.match(/@media \(min-width: 900px\) \{[\s\S]*?\n\}/g).some((block) => block.includes(selector)), 'desktop room stays in the existing navbar guard');
  assert.ok(css.includes('margin-inline-start: 48px !important; width: calc(100% - 48px) !important;'));
  // Below 900px the bar runs along the bottom, under a slide-out (a peek) as much as a full-window layer.
  const mobile = 'html[data-gz-navbar]:not([data-gz-navbar~="none"]):not([data-gz-review-immersive]) .bb-offcanvas-panel:is(.screen, .peek):not(:is(.peek, .peek-panel__content-wrapper, .ms-Panel-main, .bb-offcanvas-panel.screen) *) > .bb-offcanvas-panel-wrap';
  assert.ok(css.includes(`${mobile} { bottom: calc(96px + env(safe-area-inset-bottom, 0px)) !important; }`));
  assert.ok(css.match(/@media \(max-width: 899\.98px\) \{[\s\S]*?\n\}/g).some((block) => block.includes(mobile)), 'bottom room is mobile only');
  assert.doesNotMatch(css, /html\[data-gz-navbar\] \.bb-offcanvas-panel[^{}>]* \{[^}]*inset-inline-start/);
});

test("below 900px, what Ultra fixes along the window's bottom stands on the bar, not under it", () => {
  const css = read('content/theme.css');
  const mobile = css.match(/@media \(max-width: 899\.98px\) \{[\s\S]*?\n\}/g).find((block) => block.includes('--gz-navbar-bottom'));
  assert.ok(mobile, 'the bar\'s bottom room is worded once, for narrow windows');
  const on = 'html[data-gz-navbar]:not([data-gz-navbar~="none"]):not([data-gz-review-immersive])';
  assert.ok(mobile.includes(`${on} { --gz-navbar-bottom: calc(96px + env(safe-area-inset-bottom, 0px)); }`));
  assert.ok(mobile.includes('html[data-gz-navbar][data-gz-footer]:not([data-gz-navbar~="none"]):not([data-gz-review-immersive]) { --gz-navbar-bottom: calc(96px + var(--gz-footer-h) + env(safe-area-inset-bottom, 0px)); }'),
    'the footer under the bar counts too: the lift is from the window\'s bottom');
  // Action bars and the help button: lifted the whole room, not just the footer's. Window-high layers (MUI's dialogs over the
  // bar, backdrops) and slide-outs (their wrapper clears it) keep their edges.
  const fixed = '[data-gz-fixed-bottom]:not([data-gz-vh], .bb-offcanvas-panel)';
  const lift = `${on} :where(.pagehelp-directive):is(.pagehelp-directive, ${fixed}),\n  ${on} ${fixed} { bottom: var(--gz-navbar-bottom) !important; max-height: calc(100vh - var(--gz-navbar-bottom)) !important; }`;
  assert.ok(mobile.includes(lift));
  assert.ok(css.indexOf(lift) > css.indexOf('html[data-gz-footer] .pagehelp-directive, html[data-gz-footer] [data-gz-fixed-bottom] {'), "after the footer's lift, which it replaces");
});

test("Ultra's first paint words the bar as the model does, for each setting, in and out of a course", () => {
  const src = read('content/content-ultra.js');
  const line = src.match(/ {4}const b = I\.settings\.navbar, c = [^\n]+\n[^\n]+/)[0];
  const first = (navbar, path, tabs = true) => {
    const attrs = {};
    vm.runInNewContext(line, { I: { settings: { navbar, enhance: { tabs } }, setAttr: (k, v) => { attrs[k] = v; } }, location: { pathname: path }, globalThis: {} });
    return attrs['data-gz-navbar'];
  };
  const n = G.GZ_SANITIZE({}).navbar;
  for (const o of [{}, { style: 'embed' }, { rail: 'icons' }, { place: 'top' }, { course: 'icons' }, { course: 'top' }, { course: 'hide' }, { tabs: false }]) {
    for (const path of ['/ultra/course', '/ultra/courses/_1_1/outline']) {
      const s = { ...n, ...o }, want = M.layout(s, { course: path.startsWith('/ultra/courses/'), width: 1440 }).words.split(' ');
      const got = first(s, path).split(' ');
      // The first paint may name the rail state of a top bar; theme.css only reads it beside `rail`.
      assert.deepEqual(got.filter((w) => !(want[0] === 'top' && ['auto', 'open', 'icons'].includes(w))), want, JSON.stringify([o, path]));
    }
  }
  assert.equal(first({ ...n, on: false }, '/ultra/course'), false);
  assert.equal(first(n, '/ultra/course', false), 'rail auto float', 'without course tabs, nothing to hold');
});

test('the editor may change navbar fields; Ultra and Moodle top frames may only pin their rail', async () => {
  const source = read('background/background.js');
  const DEF = G.GZ_SANITIZE({}).navbar;
  const store = { navbar: { on: true, rail: 'auto', brand: 'school' } };
  const ctx = vm.createContext({ GZ_SANITIZE: G.GZ_SANITIZE, fromEditor: (s) => s.editor === true, fromWelcome: (s) => s.welcome === true, fromUltra: async (s) => s.ultra === true, fromMoodle: async (s) => s.moodle === true, fromCanvas: async (s) => s.canvas === true });
  const h = vm.runInContext(`({${source.match(/\n {2}navbar: \{([\s\S]*?)\n {2}\},/)[1]}})`, ctx);
  assert.equal(await h.allow({ patch: { rail: 'open' } }, { ultra: true, frameId: 0 }), true);
  assert.equal(await h.allow({ patch: { rail: 'icons' } }, { editor: true }), true);
  assert.equal(await h.allow({ patch: { rail: 'icons' } }, { moodle: true, frameId: 0 }), true);
  assert.equal(await h.allow({ patch: { on: false } }, { moodle: true, frameId: 0 }), false);
  assert.equal(await h.allow({ patch: { rail: 'icons' } }, { moodle: true, frameId: 1 }), false);
  assert.equal(await h.allow({ patch: { rail: 'open' } }, { canvas: true, frameId: 0 }), true);
  assert.equal(await h.allow({ patch: { rail: 'open' } }, { canvas: true, frameId: 1 }), false);
  for (const [m, s] of [[{ patch: { rail: 'open' } }, { ultra: true, frameId: 2 }], [{ patch: { rail: 'open' } }, { frameId: 0 }], [{ patch: { on: false } }, { ultra: true, frameId: 0 }],
    [{ patch: { rail: 'open', on: false } }, { ultra: true, frameId: 0 }], [{ patch: { rail: 'auto' } }, { ultra: true, frameId: 0 }], [{ patch: ['open'] }, { editor: true }], [{}, { editor: true }],
    [{ patch: {} }, { editor: true }], [{ patch: { badges: 'false' } }, { editor: true }], [{ patch: { unknown: true } }, { editor: true }]]) assert.equal(await h.allow(m, s), false, JSON.stringify([m, s]));
  assert.equal(await h.allow({ patch: { rail: 'auto', badges: false } }, { editor: true }), true);
  // Glaze's first screen turns the bar on or off and sets its place, rail and style, one at a time, and nothing else.
  for (const patch of [{ on: false }, { place: 'top' }, { rail: 'open' }, { style: 'embed' }]) assert.equal(await h.allow({ patch }, { welcome: true }), true, JSON.stringify(patch));
  for (const patch of [{ on: false, rail: 'open' }, { on: 'false' }, { rail: 'peek' }, { course: 'hide' }, { badges: false }]) assert.equal(await h.allow({ patch }, { welcome: true }), false, JSON.stringify(patch));
  const sync = { get: async () => structuredClone(store), set: async (p) => { Object.assign(store, p); return true; } };
  assert.equal((await h.run({ patch: { rail: 'icons' } }, { sync })).ok, true);
  assert.deepEqual(store.navbar, { ...DEF, rail: 'icons', brand: 'school' });
  await h.run({ patch: { badges: false } }, { sync });
  assert.deepEqual(store.navbar, { ...DEF, rail: 'icons', badges: false, brand: 'school' });
  assert.match(source, /'navigation\/page\/navbar\.js'\) \? \['navigation\/nav\.js', 'navigation\/nav-items\.js', 'navigation\/navlayout\.js', 'navigation\/navbar\.js'\]/, 'the model loads with the bar');
  assert.ok(require('../../extension/manifest.json').web_accessible_resources.some((w) => w.resources.includes('navigation/page/navbar.css')), 'the shadow root can load its sheet');
});

test("Ultra's part marks first paint from the setting and loads the bar only when it is on; the old rail steps aside", () => {
  const ultra = read('content/content-ultra.js');
  assert.match(ultra, /const reserveLayout = \(\) => \{\n    if \(\(!isPreview && window\.top !== window\) \|\| globalThis\.GZ_NAVBAR_UI\?\.live\(\)\) return;\n    const b = I\.settings\.navbar, [^\n]*\n    I\.setAttr\('data-gz-navbar', !!b\?\.on && /);
  assert.match(ultra, /if \(globalThis\.GZ_NAVBAR_UI \|\| \(I\.links\.length && I\.settings\?\.navbar\?\.on\)\) need\('navigation\/page\/navbar\.js'/);
  assert.match(read('navigation/page/nav.js'), /let on = X\.on\(\) && X\.settings\(\)\.enabled && !\(X\.site === 'ultra' && X\.settings\(\)\.navbar\?\.on\) && !\(X\.site === 'moodle' && X\.settings\(\)\.navbar\?\.on\);/);
});

// The renderer's API: mods add, change and remove only their own items, and nothing unsafe gets through.
test("a mod's items are checked: name, icon, address, badge, place; one owner can't touch another's", () => {
  const noop = () => {};
  const ctx = vm.createContext({ GZ_NAV_LAYOUT: L, GZ_NAV_ITEMS: NI, GZ_NAVBAR: M, GZ_NAV: require('../../extension/navigation/nav.js'), URL,
    location: { href: 'https://school.test/ultra/course', origin: 'https://school.test' }, addEventListener: noop, document: { addEventListener: noop }, requestAnimationFrame: noop,
    chrome: { runtime: { id: 'x' }, storage: { onChanged: { addListener: noop } } },
    GZ_CTX: { site: 'ultra', t: (k) => k, locale: () => 'en', on: () => false, settings: () => ({ enabled: true, navbar: { on: false } }), parts: () => null, setVar: noop } });
  const ui = vm.runInContext(read('navigation/page/navbar.js'), ctx);
  assert.equal(ui.add('countdown', { id: 'next', label: 'Next due', icon: 'star', href: 'https://school.test/ultra/calendar', badge: 3, group: 'main' }), true);
  for (const bad of [{ id: 'Next', label: 'x' }, { id: 'a', label: '' }, { id: 'a', label: 'x'.repeat(41) }, { id: 'a', label: 'x', href: 'javascript:alert(1)' }, { id: 'a', label: 'x', href: 'http://plain.test/' },
    ...['blob:https://school.test/id', 'https://user:pass@due.test/', 'https://due.test/', 'https://school.test.evil.test/', null, 1, {}].map((href) => ({ id: 'a', label: 'x', href })),
    { id: 'a', label: 'x', icon: 'skull' }, { id: 'a', label: 'x', badge: 'toolong' }, { id: 'a', label: 'x', slot: 'side' }, null]) assert.equal(ui.add('countdown', bad), false, JSON.stringify(bad));
  assert.equal(ui.add('Bad Owner', { id: 'a', label: 'x' }), false);
  assert.equal(ui.update('other', 'next', { label: 'Hijack' }), false);
  assert.equal(ui.remove('other', 'next'), false);
  assert.equal(ui.update('countdown', 'next', { label: 'Due soon', href: 'javascript:1' }), false);
  assert.equal(ui.update('countdown', 'next', { label: 'Due soon' }), true);
  for (let i = 0; i < 8; i++) ui.add('many', { id: `i${i}`, label: `Item ${i}` });
  assert.equal(ui.add('many', { id: 'i8', label: 'Ninth' }), false, 'at most eight a mod');
  assert.equal(ui.remove('countdown', 'next'), true);
  // Nothing a mod adds passes for Glaze's own items (NAV-8): not their icons, nor their names, however spelled.
  for (const bad of [{ id: 'a', label: 'Glaze settings', icon: 'glaze' }, { id: 'a', label: 'Glaze settings' }, { id: 'a', label: ' SIGN  out ' }, { id: 'a', label: 'Abmelden' }, { id: 'a', label: 'Log-out' },
    { id: 'a', label: 'Due', icon: 'glaze' }, { id: 'a', label: 'Due', icon: 'signout' }]) assert.equal(ui.add('countdown', bad), false, JSON.stringify(bad));
  assert.equal(ui.add('countdown', { id: 'next', label: 'Next due', icon: 'gear' }), true);
  assert.equal(ui.update('countdown', 'next', { label: 'Glaze  Settings' }), false);
  assert.equal(ui.update('countdown', 'next', { icon: 'signout' }), false);
});

test('a navbar control saves only its edit, preserving a pin from another tab', () => {
  const stored = { navbar: { ...G.GZ_SANITIZE().navbar, rail: 'open' } }, sent = [];
  const ctx = vm.createContext({ s: G.GZ_SANITIZE(), clearTimeout() {}, addEventListener() {}, hint() {}, syncSettings() {}, t: (k) => k, chrome: {
    runtime: { sendMessage: (m, cb) => { sent.push(m); Object.assign(stored.navbar, m.patch); cb({ ok: true }); } },
    storage: { sync: { set: (patch, cb) => { Object.assign(stored, patch); cb(); } } },
  } });
  vm.runInContext(read('core/ui.js') + '\nglobalThis.UI = GZ_UI;', ctx);
  const editor = read('settings/options.js');
  vm.runInContext(editor.slice(editor.indexOf('  const pending = new Set()'), editor.indexOf('  // Relay preference')) + "\nset('navbar.badges', false); save(['navbar']);", ctx);
  assert.equal(stored.navbar.rail, 'open');
  assert.equal(stored.navbar.badges, false);
  assert.equal(JSON.stringify(sent), JSON.stringify([{ type: 'glaze:navbar', patch: { badges: false } }]));
});

test('a navbar edit batched with Look parts merges in the worker queue too', async () => {
  const stored = { navbar: { ...G.GZ_SANITIZE().navbar, rail: 'icons' } };
  const ctx = vm.createContext({ GZ_SANITIZE: G.GZ_SANITIZE, fromWelcome: () => false, GZ_XPARTS: { write: async (_area, _parts, patch) => { Object.assign(stored, patch); return true; } } });
  const source = read('background/background.js');
  const h = vm.runInContext(`({${source.match(/\n {2}look: \{([\s\S]*?)\n {2}\},/)[1]}})`, ctx);
  assert.equal((await h.run({ patch: { navbar: { badges: false } } }, { sync: { get: async () => structuredClone(stored) } })).ok, true);
  assert.equal(stored.navbar.rail, 'icons');
  assert.equal(stored.navbar.badges, false);
});

test("the editor lists every item where the bar puts it, hidden ones too, with the phone's tabs", () => {
  const E = require('../../extension/settings/editor-navbar.js');
  const ids = (gs) => gs.map((g) => g.items.map((i) => i.id));
  // Every LMS's items (WP-N2, NAV-4): Ultra's, Canvas's and Moodle's, in the default groups' order.
  assert.deepEqual(ids(E.rows({})), [['institution-page', 'dashboard', 'home', 'stream', 'course', 'organization', 'groups', 'calendar', 'messages', 'notifications', 'grades'], ['tools', 'history', 'help', 'admin']]);
  assert.deepEqual(E.rows({}).flatMap((g) => g.items).filter((i) => i.tab).map((i) => i.id), ['institution-page', 'dashboard', 'course', 'calendar', 'messages'], "each LMS's four: Ultra's Institution page, Canvas's and Moodle's Dashboard");
  const prefs = { items: { stream: { hidden: true, label: 'Feed' }, tools: { icon: 'star' } }, groups: [{ label: 'Daily', items: ['calendar', 'stream'] }, { items: [] }, { items: ['tools'] }], tabs: ['calendar'], glaze: ['notes'], links: [{ id: 'aaaaaaaaaaaa', n: 'Wiki', u: 'https://wiki.test/' }] };
  const gs = E.rows(prefs);
  assert.deepEqual(gs.map((g) => g.label), ['Daily', '', '']);
  assert.deepEqual(ids(gs), [['calendar', 'stream', 'institution-page', 'dashboard', 'home', 'course', 'organization', 'groups', 'messages', 'notifications', 'grades', 'history', 'help', 'admin'], [], ['tools', 'link:aaaaaaaaaaaa', 'glaze:notes']], 'an empty group stays to drop into');
  const stream = gs[0].items[1];
  assert.deepEqual([stream.hidden, stream.name], [true, 'Feed'], 'hidden, still listed in its place');
  assert.equal(gs[2].items[0].icon, 'star');
  assert.equal(gs[2].items[1].own, true, "the student's own link can be removed here");
  assert.equal(gs.flatMap((g) => g.items).filter((i) => i.tab)[0].id, 'calendar');
  assert.equal(E.rows({ glaze: ['todo'] }, { names: (id) => id === 'glaze:todo' ? 'Tareas' : id }).flatMap((g) => g.items).find((i) => i.id === 'glaze:todo').name, 'Tareas');
  assert.match(read('options.html'), /<script src="navigation\/navbar\.js"><\/script>\s*<script src="settings\/editor-navbar\.js"><\/script>/);
});

test('course tabs show in the bar when it holds them, and at "only in the navigation" their strip steps aside', () => {
  const src = read('navigation/page/coursetabs.js');
  assert.deepEqual(require('../../extension/navigation/coursetabs.js') && require('../../extension/content/defaults.js').GZ_SPEC.tabs.at, ['auto', ['auto', 'above', 'between', 'below', 'nav']]);
  assert.match(src, /\(framed \? parent\.document : document\)\.documentElement\.getAttribute\('data-gz-navbar'\)/, "a tab's frame asks the page around it");
  assert.match(src, /P\(\)\.at !== 'nav' \? P\(\)\.at : navHolds\(\) \? 'nav' : 'above'\);/, "'nav' is the strip's 'above' where no bar holds the tabs");
  assert.match(src, /const hosted = \(\) => at\(\) === 'nav';/);
  assert.match(src, /if \(hosted\(\)\) \{ keepClear\(null\); strip\.remove\(\); return; \}/);
  assert.match(src, /v = a === 'nav' \? a : /, 'the first paint keeps no room for a strip');
  assert.match(src, /if \(!framed\) globalThis\.GZ_NAVBAR_UI\?\.sync\(\);/, 'the bar redraws when the tabs change');
  for (const k of ['rows', 'visit', 'shut', 'pin', 'move', 'leave', 'place']) assert.match(src, new RegExp(`\\n    ${k}[:,]`), k);
  assert.match(read('content/theme.css'), /html\[data-gz-ctabs~="nav"\] \{ --gz-ctabs-h: 0px !important; \}/, "and the strip's room with it");
});

const itemEditor = (set) => {
  const source = read('settings/editor-navbar.js');
  const status = { textContent: '' };
  const ctx = vm.createContext({ GZ_NAVBAR: M, TextEncoder, MAX_BYTES: 8000, M: () => M, $: () => status,
    t: (s) => s, hint() {}, render() {}, load() {}, chrome: { storage: { sync: { set } } } });
  vm.runInContext(source.slice(source.indexOf('    let prefs ='), source.indexOf('    // The order of every group'))
    + '\nglobalThis.edit = write; globalThis.current = () => prefs;', ctx);
  return { edit: ctx.edit, current: () => JSON.parse(JSON.stringify(ctx.current())), status };
};

test('navigation item writes count UTF-8 bytes before attempting sync', async () => {
  let calls = 0;
  const editor = itemEditor(async () => { calls++; });
  const next = M.clean({ items: Object.fromEntries(Array.from({ length: 44 }, (_, i) => [`mod:unicode.item${i}`, { label: '🦊'.repeat(40) }])) });
  assert.ok(JSON.stringify({ navbarItems: next }).length < 8000);
  assert.ok(new TextEncoder().encode(JSON.stringify({ navbarItems: next })).length > 8192);
  assert.equal(await editor.edit(next), false);
  assert.equal(calls, 0);
  assert.deepEqual(editor.current(), M.clean(), 'an oversize edit leaves the stored model alone');
});

test('a failed navigation item write restores the last saved choices', async () => {
  const editor = itemEditor(async () => { throw Error('quota'); });
  assert.equal(await editor.edit({ items: { course: { label: 'Unsaved' } } }), false);
  assert.deepEqual(editor.current(), M.clean());
  assert.equal(editor.status.textContent, 'Not saved. Try again in a moment.');
});

test('queued navigation item writes restore the last successful edit if the next fails', async () => {
  let calls = 0;
  const editor = itemEditor(async () => { if (++calls === 2) throw Error('quota'); });
  const kept = M.clean({ items: { course: { label: 'Saved name' } } });
  const first = editor.edit(kept), second = editor.edit({ ...kept, glaze: ['notes'] });
  assert.deepEqual(await Promise.all([first, second]), [true, false]);
  assert.deepEqual(editor.current(), kept);
});

// What a stylesheet says under one media query (`@media print`, `@media (max-height: 420px)`…): the inside of those blocks,
// comments gone, spacing squeezed.
const media = (file, query) => {
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  for (let i = css.indexOf(query); i !== -1; i = css.indexOf(query, i + 1)) {
    if (!/^\s*\{/.test(css.slice(i + query.length))) continue;
    let depth = 0, j = css.indexOf('{', i);
    const from = j + 1;
    for (; j < css.length; j++) { if (css[j] === '{') depth++; else if (css[j] === '}' && --depth === 0) break; }
    out += `${css.slice(from, j).replace(/\s+/g, ' ').replace(/\s*([{};])\s*/g, '$1').replace(/:\s+/g, ':')}\n`;
  }
  return out;
};
const printed = (file) => media(file, '@media print');
test("printed, a page is the site's own: none of Glaze's fixed parts on every sheet, and no room kept for them", () => {
  // The bar in its shadow root (the phone's bottom bar, the rail, the Skip link), the course tabs' strip, the footer on
  // Ultra (fixed) and Canvas (in the page), floating tiles and the pet out on the page; the sidebar's buttons already.
  assert.match(printed('navigation/page/navbar.css'), /:host\{display:none !important;?\}/);
  assert.match(printed('navigation/page/coursetabs.css'), /#gz-ctabs\{display:none !important;?\}/);
  assert.match(printed('content/theme.css'), /html\[data-gz-footer\] #gz-footer\{display:none !important;?\}/);
  assert.match(printed('content/canvas.css'), /#gz-footer\{display:none !important;?\}/);
  assert.match(printed('core/page/apps.css'), /#gz-float\{display:none !important;?\}/);
  assert.match(printed('core/page/apps.css'), /\.gz-game-world\{display:none ?!important;?\}/);
  assert.match(printed('navigation/page/sidebar.css'), /\.gz-sb-own[^{]*\{display:none !important;?\}/);
  assert.match(read('navigation/page/sidebar.js'), /className: 'gz-sb-btn gz-sb-launch gz-sb-own'/, 'the Sidebar button is one of them');
  // The room: the bar's (set inline by navigation/page/navbar.js once drawn, so !important), the strip's and the footer's.
  assert.match(printed('content/theme.css'), /html\[data-gz-navbar\]\{--gz-navbar-left:0px !important;--gz-navbar-top:0px !important;--gz-navbar-bottom:0px !important;?\}/);
  assert.match(printed('content/theme.css'), /html\[data-gz-footer\]\{--gz-footer-h:0px !important;?\}/);
  assert.match(printed('content/canvas.css'), /html\[data-gz-navbar\]\{--gz-navbar-left:0px !important;--gz-navbar-top:0px !important;?\}/);
  assert.match(printed('navigation/page/coursetabs.css'), /html\[data-gz-ctabs\]\{--gz-ctabs-h:0px !important;?\}/);
  // The phone bar's room under the page: reset after the rule that keeps it, so the reset wins.
  const on = 'html[data-gz-navbar]:not([data-gz-navbar~="none"])';
  const room = [`${on} :where(body):is(body, #main-content-inner)`, `${on} #main-content-inner`, `${on} :where(.inner-wrap > section.course):is(.inner-wrap > section.course, #main-content-inner)`,
    `${on} :where(.inner-wrap > .routed-page):is(.inner-wrap > .routed-page, #main-content-inner)`].join(',\n  ');
  for (const [file, sel] of [['content/theme.css', `${room} {`],
    ['content/canvas.css', 'html[data-gz-navbar]:not([data-gz-navbar~="none"]) body {']]) {
    const css = read(file), screen = css.search(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^}]*padding-bottom: calc\\(96px`));
    assert.ok(screen > 0 && css.lastIndexOf(`${sel} padding-bottom: 0 !important; }`) > screen, `${file}: the print reset comes after the room it resets`);
  }
});

test('a window 420px tall or less (a phone on its side, 400% zoom) keeps more of itself: no footer, a lower, shorter bar, no second row of tabs', () => {
  const short = '@media (max-height: 420px)', phone = '@media (max-width: 899.98px) and (max-height: 420px)';
  // Ultra's fixed footer goes, and the room kept for it with it (the bar's raise reads the same variable).
  assert.match(media('content/theme.css', short), /html\[data-gz-footer\]\{--gz-footer-h:0px;?\}/);
  assert.match(media('content/theme.css', short), /html\[data-gz-footer\] #gz-footer\{display:none !important;?\}/);
  // The bar: 6px from the bottom, 44px tabs (64px in all, from 84px), after the phone rules it changes so it wins.
  const bar = media('navigation/page/navbar.css', phone);
  assert.match(bar, /\.tabs\{bottom:calc\(6px \+ env\(safe-area-inset-bottom, 0px\)\);?\}/);
  assert.match(bar, /:host\(\[data-footer\]\) \.tabs\{bottom:calc\(6px \+ var\(--gz-footer-h, 2rem\) \+ env\(safe-area-inset-bottom, 0px\)\);?\}/);
  assert.match(bar, /\.tab, \.pill\{height:44px;?\}/);
  const css = read('navigation/page/navbar.css');
  assert.ok(css.indexOf(phone) > css.indexOf('@media (max-width: 899.98px) {'));
  const top = 6 + 44 + 2 * 6 + 2; // gap, tab, the bar's padding and border
  // What stands on the bar comes down with it, still clear of it: Ultra's bars and the sidebar's opener.
  for (const [file, v] of [['content/theme.css', '--gz-navbar-bottom'], ['navigation/page/sidebar.css', '--gz-sb-bottom']]) {
    const room = Number(media(file, phone).match(new RegExp(`${v}:calc\\((\\d+)px`))?.[1]);
    assert.ok(room > top && room < 96, `${file} ${v}: ${room}`);
  }
  // The opener stays, smaller: it is the sidebar drawer's only way in.
  assert.match(media('navigation/page/sidebar.css', short), /\.gz-sb-edge, \.gz-sb-launch\{padding:0\.2rem 0\.7rem !important;font-size:0\.8rem;?\}/);
  assert.doesNotMatch(media('navigation/page/sidebar.css', short), /display:none/);
  // The course tabs' strip goes only where the bar holds the tabs too (its words say `tabs`).
  const tabs = media('navigation/page/coursetabs.css', short);
  assert.match(tabs, /html\[data-gz-navbar~="tabs"\]\[data-gz-ctabs\]\{--gz-ctabs-h:0px !important;?\}/);
  assert.match(tabs, /html\[data-gz-navbar~="tabs"\] #gz-ctabs\{display:none !important;?\}/);
  assert.equal(M.layout(G.GZ_SANITIZE({}).navbar, { width: 812, course: true }).words.split(' ').includes('tabs'), true, 'by default the bar holds them');
});

test("what focus scrolls to stops clear of the bar on Ultra too, in the boxes Ultra scrolls inside its app (WCAG 2.4.11)", () => {
  // Ultra scrolls inside its app (its main column, a course's panel, a routed page, a box the window's height), not the page.
  // One selector per box (Chrome files each under its id or class), each at the list's specificity (an id's).
  const each = (scope) => ['#main-content', '#main-content-inner', ...['.panel-wrap', '.route-view-container', '.routed-page', '[data-gz-vh]'].map((b) => `:where(${b}):is(${b}, #main-content)`)].map((b) => `${scope} ${b}`);
  const css = read('content/theme.css'), on = 'html[data-gz-navbar]:not([data-gz-navbar~="none"]):not([data-gz-review-immersive])';
  assert.ok(css.includes(`${['html[data-gz-navbar]', ...each('html[data-gz-navbar]')].join(',\n')} { scroll-padding-top: var(--gz-navbar-top); }`), 'under the top bar');
  // A phone: the page by the bar's whole room (the footer under it too); the app's boxes end at the footer, so by the bar's.
  const phone = media('content/theme.css', '@media (max-width: 899.98px)'), boxes = each(on).join(', ');
  assert.ok(phone.includes(`${on}{scroll-padding-bottom:var(--gz-navbar-bottom);}`));
  assert.ok(phone.includes(`${boxes}{scroll-padding-bottom:calc(96px + env(safe-area-inset-bottom, 0px));}`));
  assert.ok(media('content/theme.css', '@media (max-width: 899.98px) and (max-height: 420px)').includes(`${boxes}{scroll-padding-bottom:calc(72px + env(safe-area-inset-bottom, 0px));}`),
    'and the lower, shorter bar of a short window');
});
