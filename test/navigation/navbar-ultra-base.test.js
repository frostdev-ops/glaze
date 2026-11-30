// Ultra's pages carry a <base href> on its CDN, so a drawer link's resolved address (a.href) is the CDN's, not the site's.
// The navigation bar's Ultra adapter (navigation/page/navbar.js GZ_NAVBAR_ULTRA) takes each link's own attribute and
// resolves it against the page's address: items open, read as current and are kept on the site (audit 2026-11-11 N3).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '../../extension/navigation/page/navbar.js'), 'utf8');
const SITE = 'https://school.blackboard.com', CDN = 'https://d1x2y3.cloudfront.net/ultra/';
const plain = (v) => JSON.parse(JSON.stringify(v));
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

// A drawer with Courses, Grades and Sign Out (none with drawer: false); `base`: the document's base address, as the browser
// resolves a.href; `account`: who Ultra says is signed in; `kept`: storage.local, shared by two students' pages.
const adapter = (base, { drawer = true, account = '_1_1', kept = {}, profile = null, origin = SITE, glaze = false } = {}) => {
  let sets = 0;
  const link = (href, label) => ({ label, getAttribute: (k) => (k === 'href' ? href : null), get href() { return new URL(href, base).href; },
    querySelector: () => null, matches: () => false });
  const links = drawer ? [link('/ultra/course', 'Courses'), link('/ultra/grades', 'Grades'), ...(profile ? [link('/ultra/profile', profile)] : []), link('#', 'Sign Out'), ...(glaze ? [link('#glaze', 'Glaze settings')] : [])] : [];
  const root = { querySelectorAll: () => links, closest: () => null };
  const events = new Map();
  const document = { addEventListener: (type, fn) => events.set(type, fn), querySelector: () => (drawer ? root : null), createTreeWalker: (a) => { let n = 0; return { nextNode: () => (n++ ? null : { data: a.label, parentElement: { closest: () => null } }) }; } };
  const location = { origin, protocol: new URL(origin).protocol, href: `${origin}/ultra/course`, pathname: '/ultra/course' };
  const ctx = vm.createContext({ document, location, URL, NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    chrome: { storage: { local: { get: (k, cb) => cb(structuredClone(Object.fromEntries([k].flat().filter((x) => x in kept).map((x) => [x, kept[x]])))), set: (o) => { sets++; Object.assign(kept, structuredClone(o)); }, remove: (k) => { for (const x of [k].flat()) delete kept[x]; } } } }, MutationObserver: class { observe() {} disconnect() {} },
    GZ_NAV: require('../../extension/navigation/nav.js') });
  const Ultra = vm.runInContext(`${src.slice(src.indexOf('function GZ_NAVBAR_ULTRA(X) {'), src.indexOf('if (typeof module'))}\nGZ_NAVBAR_ULTRA;`, ctx);
  return { site: Ultra({ t: (s) => s, settings: () => ({ enhance: {} }), account: async () => (typeof account === 'function' ? account() : account) }), kept,
    drawer: (on) => { drawer = on; }, sets: () => sets, go: (p) => { location.pathname = p; location.href = `${origin}${p}`; }, refresh: (detail) => events.get('glaze:ultra-refresh')?.({ detail }) };
};

for (const [name, base] of [['a <base> on another origin', CDN], ['no <base>', `${SITE}/ultra/course`]]) {
  test(`Ultra's drawer links take the site's addresses with ${name}`, async () => {
    const { site, kept } = adapter(base);
    await settle();
    const items = plain(site.read());
    assert.deepEqual(items.map((i) => [i.id, i.href, i.id === 'logout' || i.active]), [
      ['course', `${SITE}/ultra/course`, true],
      ['grades', `${SITE}/ultra/grades`, false],
      ['logout', `${SITE}/ultra/#`, true],
    ]);
    await settle();
    assert.deepEqual(plain(kept[`navbarSeen:${SITE}:_1_1`]), [{ id: 'course', label: 'Courses', path: '/ultra/course' }, { id: 'grades', label: 'Grades', path: '/ultra/grades' }],
      'kept for the pages without a drawer');
  });
}

// Audit 2026-11-11 N4: Ultra's drawer names the signed-in student (its profile item); what a page without the drawer draws
// from is kept per student, as Moodle's is, so another student on this browser never sees it.
test("Ultra's last-seen items are kept per student: another student's page without the drawer never shows them", async () => {
  const kept = {};
  const a = adapter(CDN, { kept, profile: 'Ada Lovelace' });
  await settle(); a.site.read(); await settle();
  assert.deepEqual(Object.keys(kept), [`navbarSeen:${SITE}:_1_1`]);
  assert.ok(kept[`navbarSeen:${SITE}:_1_1`].some((i) => i.label === 'Ada Lovelace'));
  // Another student, on a course page opened at its own address (no drawer): Ultra's usual items.
  const b = adapter(CDN, { kept, drawer: false, account: '_2_1' });
  await settle();
  assert.ok(!plain(b.site.read()).some((i) => i.label === 'Ada Lovelace'));
  // The same student again: their own.
  const again = adapter(CDN, { kept, drawer: false });
  await settle();
  assert.ok(plain(again.site.read()).some((i) => i.label === 'Ada Lovelace'));
  // Kept before, per site only: never read, and gone once this student's are kept.
  const old = { [`navbarSeen:${SITE}`]: [{ id: 'profile', label: 'Someone else', path: '/ultra/profile' }] };
  const c = adapter(CDN, { kept: old, drawer: false, account: '_3_1' });
  await settle();
  assert.ok(!plain(c.site.read()).some((i) => i.label === 'Someone else'));
  const d = adapter(CDN, { kept: old });
  await settle(); d.site.read(); await settle();
  assert.deepEqual(Object.keys(old), [`navbarSeen:${SITE}:_1_1`]);
});

test("an Ultra identity refresh clears the previous student's navigation in a retained document", async () => {
  let uid = '_1_1';
  const a = adapter(CDN, { profile: 'Ada Lovelace', account: () => uid });
  await settle(); a.site.read(); await settle();
  assert.ok(a.kept[`navbarSeen:${SITE}:_1_1`].some((i) => i.label === 'Ada Lovelace'));
  a.drawer(false);
  uid = '_2_1';
  a.refresh({ identity: true });
  assert.ok(!plain(a.site.read()).some((i) => i.label === 'Ada Lovelace'), 'private items clear before the new identity answers');
  await settle();
  assert.ok(!plain(a.site.read()).some((i) => i.label === 'Ada Lovelace'), 'the new account never inherits the old cache');
});

test('an old Ultra account answer cannot load private navigation after identity invalidation', async () => {
  let answer;
  let current = new Promise((r) => { answer = r; });
  const kept = { [`navbarSeen:${SITE}:_1_1`]: [{ id: 'profile', label: 'Ada Lovelace', path: '/ultra/profile' }] };
  const a = adapter(CDN, { drawer: false, kept, account: () => current });
  await settle();
  current = Promise.resolve('_2_1');
  a.refresh({ identity: true });
  await settle();
  answer('_1_1');
  await settle();
  assert.ok(!plain(a.site.read()).some((i) => i.label === 'Ada Lovelace'));
});

// Settings' preview draws Ultra's bar on an extension page: nobody is signed in there, and asking would fetch /users/me from
// the extension's own address (a failed request and a console error on every Settings open; the gate's sites check).
test('in Settings\' preview the adapter asks for no account and keeps nothing', async () => {
  let asked = 0;
  const a = adapter('chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html', { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', account: () => { asked++; return '_1_1'; } });
  await settle();
  assert.ok(plain(a.site.read()).length >= 2, 'the preview still reads its drawer');
  await settle();
  assert.equal(asked, 0);
  assert.deepEqual(Object.keys(a.kept), []);
});

// Glaze's own drawer item (href #glaze, content-ultra.js) resolves to whichever page is open: kept with the rest, every route
// rewrote navbarSeen (and every frame listening to storage heard it). Only Ultra's own pages are kept.
test("an in-app route doesn't rewrite the last-seen items: Glaze's own item is never kept", async () => {
  const a = adapter(CDN, { glaze: true });
  await settle(); a.site.read(); await settle();
  assert.deepEqual(plain(a.kept[`navbarSeen:${SITE}:_1_1`]).map((i) => i.id), ['course', 'grades']);
  const writes = a.sets();
  a.go('/ultra/grades');
  a.site.read(); await settle();
  a.go('/ultra/courses/_101_1/outline');
  a.site.read(); await settle();
  assert.equal(a.sets(), writes, 'the same drawer on another page is not written again');
});
