// The report builder (diagnostics/report.js) against a fake browser: which page a report is about, each section, the live
// flush before the logs are read, and the 1 MiB fit.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeChrome } = require('../helpers/diag-env.cjs');
const REPORT = require('../../extension/diagnostics/report.js');

const SCHOOL = 'https://x.instructure.com';
const siteOf = (t) => (t.url.startsWith(`${SCHOOL}/`) ? { kind: 'canvas', origin: SCHOOL } : null);
const settingsTab = { id: 1, windowId: 1, url: 'chrome-extension://glazeid/options.html' };
const own = { id: 'glaze', frameId: 0, tab: settingsTab, url: 'chrome-extension://glazeid/options.html' };
const nav = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', language: 'en-US' };
const top = (extra = {}) => ({ frameId: 0, result: { top: true, viewport: { w: 1200, h: 800 }, scheme: 'light', glaze: { root: ['data-gz-dark'], marks: { 'data-gz-navbar': 1 }, parts: { 'gz-w': 2 }, frames: {} }, ...extra } });

test('context: Settings framed in a school page is about that page; in its own tab, the school tab it came from, else the last used', async () => {
  const a = { id: 5, windowId: 1, url: `${SCHOOL}/courses/1`, lastAccessed: 10 }, b = { id: 6, windowId: 1, url: `${SCHOOL}/courses/2`, lastAccessed: 20 };
  const other = { id: 7, windowId: 2, url: `${SCHOOL}/courses/3`, lastAccessed: 99 }, plain = { id: 8, windowId: 1, url: 'https://news.example/', lastAccessed: 50 };
  const { chrome } = fakeChrome({ tabs: [settingsTab, a, b, other, plain] });
  const env = { chrome, siteOf, navigator: nav };
  assert.deepEqual(await REPORT.answer({ op: 'context' }, own, env), { ok: true, tab: 6, page: { lms: 'canvas', origin: SCHOOL }, collect: true });
  assert.equal((await REPORT.answer({ op: 'context' }, { ...own, tab: { ...settingsTab, openerTabId: 5 } }, env)).tab, 5, 'the opener first');
  assert.equal((await REPORT.answer({ op: 'context' }, { id: 'glaze', frameId: 3, tab: a }, env)).tab, 5, 'the page around the frame');
  assert.deepEqual(await REPORT.answer({ op: 'context' }, { id: 'glaze', frameId: 3, tab: plain }, env), { ok: true, tab: null, page: null, collect: true });
  const lone = fakeChrome({ tabs: [settingsTab] }).chrome;
  assert.equal((await REPORT.answer({ op: 'context' }, own, { chrome: lone, siteOf })).page, null);
});

test('context: Firefox says whether the technical data collection consent is held', async () => {
  for (const collect of [false, true]) {
    const { chrome } = fakeChrome({ protocol: 'moz-extension:', collect, tabs: [] });
    assert.equal((await REPORT.answer({ op: 'context' }, own, { chrome, siteOf })).collect, collect);
  }
});

test('build: a page section only for the tab context names now, with its outline only when ticked', async () => {
  const a = { id: 5, windowId: 1, url: `${SCHOOL}/courses/123/assignments/9?x=1` };
  const outline = ['body', '', 'ic-app', '', [['div', 'gz-root', 'gz-w', 'region', []]]];
  const frames = (tab, [withOutline]) => [top(withOutline ? { outline, outlineNodes: 2 } : {}), { frameId: 4, result: { top: false, glaze: { marks: { 'data-gz-navbar': 2 }, parts: {}, frames: { 'writer.html': 1 } } } }];
  const { chrome, log } = fakeChrome({ tabs: [settingsTab, a], frames });
  const env = { chrome, siteOf, navigator: nav };
  let r = await REPORT.answer({ op: 'build', summary: 'It broke', tab: 5, outline: false }, own, env);
  const p = r.report.sections.page;
  assert.deepEqual({ ...p, glaze: undefined }, { lms: 'canvas', origin: SCHOOL, route: '/courses/:id/assignments/:id', frame: 'tab', frames: 2, viewport: { w: 1200, h: 800 }, scheme: 'light', glaze: undefined });
  assert.deepEqual(p.glaze, { root: ['data-gz-dark'], marks: { 'data-gz-navbar': 3 }, parts: { 'gz-w': 2 }, frames: { 'writer.html': 1 } });
  assert.equal(p.outline, undefined);
  assert.deepEqual(log.executed[0], { target: { tabId: 5, allFrames: true }, files: ['diagnostics/page.js'] });
  r = await REPORT.answer({ op: 'build', summary: 'It broke', tab: 5, origin: SCHOOL, outline: true }, own, env);
  assert.deepEqual(r.report.sections.page.outline, outline);
  r = await REPORT.answer({ op: 'build', summary: 'It broke', tab: 99, outline: true }, own, env);
  assert.equal(r.report.sections.page, undefined, 'a tab context doesn\'t give is never read');
  assert.deepEqual(await REPORT.answer({ op: 'build', summary: '  ' }, own, env), { ok: false, error: 'summary' });
});

test('build: every open school tab and extension page flushes before the logs are read, newest last, each with its context', async () => {
  const a = { id: 5, windowId: 1, url: `${SCHOOL}/courses/1` }, plain = { id: 8, windowId: 1, url: 'https://news.example/' };
  const local = {
    'diag:bg': { v: 1, entries: [{ t: 30, l: 'error', c: 'background', m: 'late', n: 3 }, { t: 5, l: 'warn', c: 'background', m: 'early' }] },
    'diag:p:aaaaaaaaaaaa': { v: 1, ctx: 'settings', started: 1, entries: [{ t: 20, l: 'error', m: 'no c here', s: 'at x' }] },
    'diag:sent': [{ ref: 'gr_aaaaaaaaaaaa', token: 't'.repeat(43), sent: 1 }],
  };
  const { chrome, log } = fakeChrome({ local, tabs: [settingsTab, a, plain] });
  const order = [];
  chrome.tabs.sendMessage = async (id, m) => { order.push(`tab ${id}`); log.tabMessages.push({ id, m }); local['diag:p:bbbbbbbbbbbb'] = { v: 1, ctx: 'page:canvas', entries: [{ t: 25, l: 'info', c: 'page:canvas', m: 'flushed' }] }; return { ok: true }; };
  const r = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.deepEqual(log.tabMessages, [{ id: 5, m: { type: 'glaze:diag-flush' } }], 'school tabs only');
  assert.deepEqual(log.runtimeMessages, [{ type: 'glaze:diag-flush' }], 'and the extension pages');
  assert.deepEqual(r.report.sections.logs, [
    { t: 5, l: 'warn', c: 'background', m: '[text]' }, { t: 20, l: 'error', c: 'settings', m: '[text]' },
    { t: 25, l: 'info', c: 'page:canvas', m: '[text]' }, { t: 30, l: 'error', c: 'background', m: '[text]', n: 3 }]);
  assert.ok(!JSON.stringify(r.report).includes('gr_aaaaaaaaaaaa'), 'the sent list is no log');
});

test('build: a tab that never answers the flush doesn\'t hold the report', async () => {
  const { chrome } = fakeChrome({ tabs: [{ id: 5, windowId: 1, url: `${SCHOOL}/courses/1` }] });
  chrome.tabs.sendMessage = () => new Promise(() => {});
  const at = Date.now();
  const r = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.equal(r.ok, true);
  assert.ok(Date.now() - at < 4000);
});

test('glaze: browser, engine, system and how it was installed', async () => {
  const cases = [
    [{ self: { installType: 'development' } }, nav, { browser: 'Chrome 143', engine: 'chromium', channel: 'unpacked' }],
    [{ self: { installType: 'normal' }, manifest: { update_url: 'https://clients2.google.com/service/update2/crx' } }, nav, { channel: 'chrome-store' }],
    [{ self: { installType: 'normal' }, manifest: { update_url: 'https://edge.microsoft.com/extensionwebstorebase/v1/crx' } }, { ...nav, userAgent: `${nav.userAgent} Edg/143.0` }, { browser: 'Edge 143', channel: 'edge-store' }],
    [{ protocol: 'moz-extension:', self: { installType: 'normal' } }, { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0' }, { browser: 'Firefox 146', engine: 'gecko', channel: 'firefox-amo', os: 'macOS' }],
    [{ protocol: 'safari-web-extension:', self: null }, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1' }, { browser: 'Safari 26.1', engine: 'webkit', channel: 'safari-appstore', os: 'iOS 26.1' }],
    [{ protocol: 'safari-web-extension:', self: null, session: { mcpLink: { state: 'connected' } } }, { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15' }, { channel: 'safari-dmg' }],
    [{ protocol: 'safari-web-extension:', self: null }, { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15' }, { channel: 'other' }],
    [{}, { ...nav, userAgentData: { platform: 'macOS', getHighEntropyValues: async () => ({ platform: 'macOS', platformVersion: '27.2.0' }) } }, { os: 'macOS 27.2' }],
  ];
  for (const [o, n, want] of cases) {
    const { chrome } = fakeChrome({ tabs: [], ...o });
    const r = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: n });
    for (const [k, v] of Object.entries(want)) assert.equal(r.report.glaze[k], v, `${k} for ${n.userAgent}`);
    assert.equal(r.report.glaze.version, '4.0.13');
  }
});

test('sections: permissions, sites, settings, storage by key group, background', async () => {
  const { chrome } = fakeChrome({
    tabs: [], local: { canvas: ['https://x.instructure.com/*'], ultra: ['https://bb.school.edu'], 'todo:https://x/1': { tasks: [] }, 'todo:https://x/2': { tasks: [] }, writerPapers: [] },
    sync: { enabled: true, motion: { level: 'subtle' } }, scripts: [{ id: 'ultra:https://bb.school.edu', matches: ['https://bb.school.edu/ultra/*'], js: ['a.js'] }],
    alarms: [{ name: 'gz-models:check', scheduledTime: 99, periodInMinutes: 1440 }],
  });
  const r = await REPORT.answer({ op: 'build', summary: 'x', env: { screen: { w: 1920, h: 1080 }, dpr: 2, scheme: 'dark', junk: 'no' } }, own, { chrome, siteOf, navigator: { ...nav, hardwareConcurrency: 8, deviceMemory: 16 }, started: 1000, now: () => 6000 });
  const s = r.report.sections;
  assert.deepEqual(s.sites, { canvas: ['https://x.instructure.com'], moodle: [], ultra: ['https://bb.school.edu'] });
  assert.deepEqual(s.permissions, { permissions: ['storage'], origins: ['https://*.instructure.com/*'] });
  assert.deepEqual(s.settings, { enabled: true, motion: { level: 'subtle' } });
  assert.deepEqual(s.storage.local.groups.todo, { count: 2, bytes: s.storage.local.groups.todo.bytes });
  assert.equal(s.storage.local.keys, 5);
  assert.equal(s.storage.session.keys, 0);
  assert.deepEqual(s.background, { kind: 'worker', uptime: 5000, contentScripts: [{ id: 'ultra:https://bb.school.edu', matches: ['https://bb.school.edu/ultra/*'] }], alarms: [{ name: 'gz-models:check', at: 99, every: 1440 }] });
  assert.deepEqual(s.environment, { screen: { w: 1920, h: 1080 }, dpr: 2, scheme: 'dark', memory: 16, cores: 8 });
  assert.equal(r.report.created, new Date(6000).toISOString());
});

test('fit: ≤ 1 MiB as UTF-8; the oldest logs go first, then the outline\'s deepest levels', () => {
  const logs = Array.from({ length: 3000 }, (_, i) => ({ t: i, l: 'error', c: 'background', m: `é${'x'.repeat(600)}${i}` }));
  const deep = (d) => (d ? ['div', '', '', '', [deep(d - 1), deep(d - 1)]] : ['span', '', '', '', []]);
  const big = { schema: 1, summary: 's', contact: '', glaze: {}, sections: { logs, page: { lms: 'canvas', outline: deep(3) } } };
  let r = REPORT.fit(big);
  assert.ok(REPORT.bytes(r) <= REPORT.LIMIT, 'fits');
  assert.equal(r.sections.logs.at(-1).t, 2999, 'the newest stay');
  assert.ok(r.sections.logs.length > 1000 && r.sections.logs.length < 3000);
  assert.equal(r.sections.trimmed.logs, 3000 - r.sections.logs.length);
  assert.deepEqual(r.sections.page.outline, deep(3), 'the outline stays while the logs make room');
  assert.equal(big.sections.logs.length, 3000, 'the input is untouched');

  const huge = { ...big, sections: { logs: [], page: { outline: deep(16) } } };
  r = REPORT.fit(huge, 200000);
  assert.ok(REPORT.bytes(r) <= 200000);
  assert.match(r.sections.trimmed.outline, /^depth \d+$/);
  assert.equal(r.sections.page.outline[0], 'div');
  const small = { schema: 1, summary: 's', sections: { logs: [{ t: 1, l: 'info', c: 'x', m: 'y' }] } };
  assert.deepEqual(REPORT.fit(small), small, 'what fits stays as it is');
});

test('fit counts the trimming receipt in the serialized size', () => {
  const entry = { m: 'x'.repeat(100) };
  const r = { schema: 1, sections: { logs: [entry, entry, entry] } };
  const limit = REPORT.bytes({ schema: 1, sections: { logs: [entry, entry] } });
  const fitted = REPORT.fit(r, limit);
  assert.ok(REPORT.bytes(fitted) <= limit);
  assert.equal(fitted.sections.trimmed.logs, 2);
});


test('layout consent follows the labelled origin across tab reuse and late navigation', async () => {
  const tab = { id: 5, windowId: 1, url: SCHOOL + '/courses/3' };
  const { chrome } = fakeChrome({ tabs: [settingsTab, tab] });
  let reads = 0;
  chrome.scripting.executeScript = async ({ func, args }) => {
    if (!func) return [];
    const vm = require('node:vm');
    const result = vm.runInNewContext('(' + func + ')(...args)', {
      args, location: { origin: 'https://different.example' },
      GZ_DIAG_PAGE: { read() { reads++; return { top: true, outline: ['body'] }; } },
    });
    return [{ frameId: 0, result }];
  };
  for (const origin of ['https://old.example', SCHOOL]) {
    const r = await REPORT.answer({ op: 'build', tab: 5, origin, outline: true, summary: 'x' }, own, { chrome, siteOf, navigator: nav });
    assert.equal(r.report.sections.page?.outline, undefined);
  }
  assert.equal(reads, 0);
});


test('exported logs keep diagnostic categories without arbitrary student text or stack arguments', async () => {
  const { chrome } = fakeChrome({ local: { 'diag:bg': { entries: [
    { t: 123, l: 'error', c: 'student-login', m: 'TypeError: My paper earned 87.5 / 100', s: 'unseen assignment body\nat fn (chrome-extension://glazeid/background/background.js:10:5)' },
  ] } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  const logs = JSON.stringify(report.sections.logs);
  assert.doesNotMatch(logs, /student-login|My paper|87\.5|assignment body/);
  assert.match(logs, /TypeError/);
  assert.match(logs, /10:5/);
});


test('storage inventory groups unknown keys and database names without revealing them', async () => {
  const { fakeIDB } = require('../helpers/diag-env.cjs');
  globalThis.indexedDB = fakeIDB({ 'glaze-ai': { vault: {} }, 'PrivateNotebook': {} });
  try {
    const { chrome } = fakeChrome({ local: { 'PrivateNotebook': 1, constructor: 2, 'todo:example': 3 } });
    const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
    assert.equal(report.sections.storage.local?.keys, 3);
    assert.equal(report.sections.storage.local.groups.other.count, 2);
    assert.doesNotMatch(JSON.stringify(report), /PrivateNotebook/);
  } finally { delete globalThis.indexedDB; }
});


test('Writer counts saved drafts under the key prefix used by the draft store', async () => {
  const { chrome } = fakeChrome({ local: { 'draft:canvas-rce:example': {}, draftsSetting: true, draftsExtra: false } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.equal(report.sections.features.writer.drafts, 1);
});


test('a student title matching a schema field cannot remove sections from review', async () => {
  const { chrome } = fakeChrome({ local: { writerPapers: [{ title: 'sections' }, { title: 'glaze' }] } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'report' }, own, { chrome, siteOf, navigator: nav });
  assert.ok(report.sections && report.glaze);
  assert.ok(report.sections.features.writer);
  assert.ok(!Object.hasOwn(report, '[text]'));
});


test('site and registration metadata do not carry student URL paths or dynamic alarm labels', async () => {
  const path = '/PrivateNotebook';
  const { chrome } = fakeChrome({ local: { canvas: [SCHOOL + path, 'not a site'] },
    scripts: [{ id: SCHOOL + path, matches: [SCHOOL + path + '/*'] }],
    alarms: [{ name: 'gz-rime:wake:PrivateNotebook', scheduledTime: 1 }] });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.doesNotMatch(JSON.stringify(report.sections), /PrivateNotebook|not a site/);
  assert.ok(report.sections.sites.canvas.includes(SCHOOL));
});


test('storage groups retain s in their names and split keys on whitespace', () => {
  assert.equal(REPORT.prefixOf('canvas'), 'canvas');
  assert.equal(REPORT.prefixOf('courses example'), 'courses');
});


test('Writer reports logical spreadsheets and versions across the old and current stores', async () => {
  const { fakeIDB } = require('../helpers/diag-env.cjs');
  globalThis.indexedDB = fakeIDB({ 'glaze-docs': { files: { 'v:a': [{ id: 'u' }, { id: 'v' }] } } });
  try {
    const { chrome } = fakeChrome({ local: { writerPapers: [{ key: 'a', kind: 'sheet' }],
      'writerPaper:a': {}, 'writerSheet:a:1:1': {}, 'writerSheet:a:1:2': {}, 'writerVersions:a': [{ id: 'u' }, { id: 'legacy' }] } });
    const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
    assert.equal(report.sections.features.writer.sheets, 1);
    assert.equal(report.sections.features.writer.versions, 3);
  } finally { delete globalThis.indexedDB; }
});


test('a frame result cannot attach a layout when the named site has no layout consent', async () => {
  const tab = { id: 5, windowId: 1, url: SCHOOL + '/courses/1' };
  const { chrome } = fakeChrome({ tabs: [tab], frames: () => [top({ outline: ['body', '', '', '', []], outlineNodes: 1 })] });
  const { report } = await REPORT.answer({ op: 'build', tab: 5, origin: SCHOOL, outline: false, summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.equal(report.sections.page.outline, undefined);
  assert.equal(report.sections.page.outlineNodes, undefined);
});


test('Settings without a window cannot silently choose a school tab from another window', async () => {
  const { chrome } = fakeChrome({ tabs: [{ id: 6, windowId: 2, url: SCHOOL + '/courses/1' }] });
  const result = await REPORT.answer({ op: 'context' }, { ...own, tab: { id: 1 } }, { chrome, siteOf, navigator: nav });
  assert.equal(result.page, null);
});
