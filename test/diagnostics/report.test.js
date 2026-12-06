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
  chrome.tabs.sendMessage = async (id, m, target) => { order.push(`tab ${id}`); log.tabMessages.push({ id, m, target }); local['diag:p:bbbbbbbbbbbb'] = { v: 1, ctx: 'page:canvas', entries: [{ t: 25, l: 'info', c: 'page:canvas', m: 'flushed' }] }; return { ok: true }; };
  const r = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.deepEqual(log.tabMessages.map(({ id, m, target }) => [id, m.type, target]), [[5, 'glaze:diag-flush', undefined], [5, 'glaze:diag-flush', { frameId: 0 }]], 'school tabs only');
  assert.deepEqual(log.runtimeMessages, [{ type: 'glaze:diag-flush' }], 'and the extension pages');
  assert.deepEqual(r.report.sections.logs, [
    { t: 5, l: 'warn', c: 'background', m: 'early' }, { t: 20, l: 'error', c: 'settings', m: 'no c here', s: 'at x' },
    { t: 25, l: 'info', c: 'page:canvas', m: 'flushed' }, { t: 30, l: 'error', c: 'background', m: 'late', n: 3 }]);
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

// What failed stays readable: the message and stack (Glaze's files by path), with what the store holds of the student's
// text and secrets, emails and tokens taken out by the last pass.
test('exported logs keep the message and stack, scrubbed, and an unknown context as its record\'s', async () => {
  const { chrome } = fakeChrome({ local: { 'diag:bg': { entries: [
    { t: 123, l: 'error', c: 'student-login', m: 'TypeError: Cannot read properties of null (reading \'click\') for pat@example.edu', s: 'at fn (chrome-extension://glazeid/background/background.js:10:5)' },
  ] } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.deepEqual(report.sections.logs, [{ t: 123, l: 'error', c: 'background', m: 'TypeError: Cannot read properties of null (reading \'click\') for [email]', s: 'at fn (/background/background.js:10:5)' }]);
});

test('building a report rechecks stored notices from before the template and reason checks', async () => {
  const raw = 'Jane Smith could not open Essay.docx';
  const messages = [
    `notice: ${raw} (read)`,
    'notice: Not saved (Quota refused /Users/Jane/Essay.docx)',
    'notice: Not saved: {error} (write)',
    'notice: [text, 44 chars] (HTTP 503)',
    'notice: {title} (conflict copy)',
    'storage write timed out',
  ];
  const { chrome } = fakeChrome({ local: { 'diag:p:aaaaaaaaaaaa': { v: 1, ctx: 'writer', entries:
    messages.map((m, i) => ({ t: i + 1, l: 'warn', m, ...(i === 0 && { s: raw }) })) } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.deepEqual(report.sections.logs.map(e => e.m), [
    `notice: [text, ${raw.length} chars] (read)`, 'notice: Not saved', ...messages.slice(2),
  ]);
  assert.equal(report.sections.logs[0].s, undefined);
});

// contract §4: what features registered with GZ_DIAG.state, read as the report is built.
test('state: the page\'s features (top frame, then framed pages that have any) and the worker\'s', async () => {
  const a = { id: 5, windowId: 1, url: `${SCHOOL}/courses/123/assignments/9` };
  const tabs = { caps: { live: 4 }, frames: [{ cid: '_1_1', dirty: true, why: 'change:select' }] };
  const frames = () => [top({ state: { coursetabs: tabs } }), { frameId: 4, result: { top: false, glaze: {}, state: { writer: { open: 1 } } } }, { frameId: 6, result: { top: false, glaze: {}, state: {} } }];
  const { chrome } = fakeChrome({ tabs: [settingsTab, a], frames });
  globalThis.GZ_DIAG = { states: () => ({ drive: { syncing: false } }) };
  try {
    const r = await REPORT.answer({ op: 'build', summary: 'It broke', tab: 5, outline: false }, own, { chrome, siteOf, navigator: nav });
    assert.deepEqual(r.report.sections.page.state, { coursetabs: tabs });
    assert.deepEqual(r.report.sections.page.frameStates, [{ frame: 4, state: { writer: { open: 1 } } }]);
    assert.deepEqual(r.report.sections.background.state, { drive: { syncing: false } });
  } finally { delete globalThis.GZ_DIAG; }
});

test('an immediate report includes the owner notice when a child answers the broadcast first', async () => {
  const tab = { id: 5, windowId: 1, url: SCHOOL + '/courses/1' }, local = {};
  const { chrome } = fakeChrome({ local, tabs: [tab] });
  chrome.tabs.sendMessage = async (_, message, target) => {
    if (message.type === 'glaze:diag-flush' && target?.frameId === 0) {
      await new Promise(setImmediate);
      local['diag:p:aaaaaaaaaaaa'] = { entries: [{ t: 25, c: 'page:canvas', l: 'warn', m: `notice: ${TABS_FULL} (room)` }] };
    }
    return { ok: true };
  };
  const r = await REPORT.answer({ op: 'build', summary: 'Course refused' }, own, { chrome, siteOf });
  assert.ok(r.report.sections.logs.some((e) => e.m === `notice: ${TABS_FULL} (room)`));
});

// The owner's case: a course-tab refusal reaches the report with the rule that refused and what each frame holds.
const TABS_FULL = 'Close a course tab before opening another to keep your unsaved work.';
test('a course-tab refusal keeps its rule in the notice and its counts and frames beside it', async () => {
  const entries = [
    { t: 1, l: 'warn', c: 'page:ultra', m: `notice: ${TABS_FULL} (room)` },
    { t: 1, l: 'warn', c: 'page:ultra', m: 'coursetabs: refused (room: 4 of LIVE 4 frames; unsaved: _102_1 live select, _103_1 live checkbox)' },
    ...['canKeep', 'item'].map((rule, i) => ({ t: 2 + i, l: 'warn', c: 'page:ultra', m: `notice: ${TABS_FULL} (${rule})` })),
    ...['visitTab', 'openAt', 'openPage', 'remoteClose', 'nativeRoute'].map((rule, i) => ({ t: 5 + i, l: 'warn', c: 'page:ultra', m: `notice: Close or unpin a tab to open another course tab. (${rule})` })),
  ];
  const { chrome } = fakeChrome({ local: { 'diag:p:aaaaaaaaaaaa': { v: 1, ctx: 'page:ultra', entries } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.deepEqual(report.sections.logs.map((e) => e.m), entries.map((e) => e.m));
});

test('older Writer progress and successful resize notices do not appear in a report', async () => {
  const messages = ['Reading…', 'Saved (write)', 'The picture was made smaller to fit the paper.', 'That picture could not be read.'];
  const entries = messages.map((text, i) => ({ t: i + 1, l: 'warn', c: 'writer', m: 'notice: ' + text }));
  const { chrome } = fakeChrome({ local: { 'diag:p:aaaaaaaaaaaa': { v: 1, ctx: 'writer', entries } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.deepEqual(report.sections.logs.map(e => e.m), ['notice: That picture could not be read.']);
});

// Speed (docs/diagnostics.md): the page's frames sample a second of animation frames before they are read, the page's and
// each Glaze frame's perf go in, the GPU the browser names, and the worker's start and wakes.
test('perf: frames sample first, then the page and its Glaze frames give their speed', async () => {
  const a = { id: 5, windowId: 1, url: `${SCHOOL}/courses/123/assignments/9` };
  const perf = { dom: 900, glaze: { n: 2, ms: 600, files: [{ path: 'vendor/three.js', n: 2, q: 2, ms: 600, max: 310, as: 'other' }] }, frames: { n: 58, p50: 16.7, p95: 33.4, max: 50, ms: 1000 } };
  const calls = [];
  const frames = (_, args) => {
    calls.push([args.length, Date.now()]);
    if (args.length === 1) return [{ frameId: 0, result: 'sampling' }, { frameId: 4, result: 'hidden' }];
    return [top({ perf }), { frameId: 4, result: { top: false, glaze: {}, perf: { dom: 40, frames: { hidden: true } } } }, { frameId: 6, result: { top: false, glaze: {} } }];
  };
  const { chrome } = fakeChrome({ tabs: [settingsTab, a], frames });
  const r = await REPORT.answer({ op: 'build', summary: 'Glaze is laggy', tab: 5, outline: false }, own, { chrome, siteOf, navigator: nav });
  assert.deepEqual(calls.map(([n]) => n), [1, 2], 'sample, then read');
  assert.ok(calls[1][1] - calls[0][1] >= 1000, `read ${calls[1][1] - calls[0][1]} ms after the sample started`);
  assert.deepEqual(r.report.sections.page.perf, perf);
  assert.deepEqual(r.report.sections.page.frameStates, [{ frame: 4, perf: { dom: 40, frames: { hidden: true } } }]);
});

test('perf: no frame sampling, no wait', async () => {
  const a = { id: 5, windowId: 1, url: `${SCHOOL}/courses/1` };
  const frames = (_, args) => (args.length === 1 ? [{ frameId: 0, result: 'hidden' }] : [top()]);
  const { chrome } = fakeChrome({ tabs: [settingsTab, a], frames });
  const at = Date.now();
  await REPORT.answer({ op: 'build', summary: 'x', tab: 5 }, own, { chrome, siteOf, navigator: nav });
  assert.ok(Date.now() - at < 900);
});

test('perf: the GPU the browser names, and the worker\'s start, uptime and wakes', async () => {
  const made = [];
  globalThis.OffscreenCanvas = class {
    getContext(kind) {
      made.push(kind);
      if (kind !== 'webgl2') return null;
      return { RENDERER: 1, VENDOR: 2, getExtension: (n) => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 3, UNMASKED_VENDOR_WEBGL: 4 } : n === 'WEBGL_lose_context' ? { loseContext: () => made.push('lost') } : null),
        getParameter: (p) => ({ 1: 'WebKit WebGL', 2: 'WebKit', 3: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 4: 'Google Inc. (Apple)' })[p] };
    }
  };
  try {
    const { chrome } = fakeChrome({ session: { 'diag:wakes': 6 } });
    const r = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: { ...nav, deviceMemory: 8 }, started: 1000, now: () => 61000, boot: 412, wakes: Promise.resolve(7) });
    assert.deepEqual(r.report.sections.environment.gpu, { webgl: 2, renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', vendor: 'Google Inc. (Apple)' });
    assert.equal(r.report.sections.environment.memory, 8);
    assert.deepEqual(made, ['webgl2', 'lost'], 'its context is given back');
    const b = r.report.sections.background;
    assert.deepEqual([b.uptime, b.boot, b.wakes], [60000, 412, 7]);
  } finally { delete globalThis.OffscreenCanvas; }
  const { chrome } = fakeChrome();
  const r = await REPORT.answer({ op: 'build', summary: 'x' }, own, { chrome, siteOf, navigator: nav });
  assert.equal(r.report.sections.environment.gpu, undefined, 'no canvas, no GPU');
});

test('GPU collection releases its context when reading the renderer throws', async (t) => {
  let released = 0;
  globalThis.OffscreenCanvas = class {
    getContext() { return {
      getExtension: name => name === 'WEBGL_lose_context' ? { loseContext() { released++; } } : null,
      getParameter() { throw Error('context lost'); },
    }; }
  };
  t.after(() => { delete globalThis.OffscreenCanvas; });
  const { chrome } = fakeChrome();
  const { report } = await REPORT.answer({ op: 'build', summary: 'lag' }, own, { chrome, siteOf, navigator: nav });
  assert.equal(report.sections.environment.gpu, undefined);
  assert.equal(released, 1);
});

test('simultaneous builds cannot replace each other’s page reader mid-sample', async () => {
  const tab = { id: 5, windowId: 1, url: SCHOOL + '/courses/1' };
  const { chrome } = fakeChrome({ tabs: [settingsTab, tab] });
  let reader = 0;
  const order = [];
  chrome.scripting.executeScript = async ({ files, args }) => {
    if (files) { order.push('inject'); reader++; return []; }
    if (args.length === 1) { order.push('sample'); return [{ frameId: 0, result: 'sampling' }]; }
    order.push('read');
    return [top({ perf: { dom: reader } })];
  };
  const build = () => REPORT.answer({ op: 'build', summary: 'lag', tab: 5 }, own, { chrome, siteOf, navigator: nav });
  const reports = await Promise.all([build(), build()]);
  assert.deepEqual(order, ['inject', 'sample', 'read', 'inject', 'sample', 'read']);
  assert.deepEqual(reports.map(r => r.report.sections.page.perf.dom).sort(), [1, 2]);
});

test('perf-only and scene-only frames cannot displace existing feature snapshots at the frame limit', async () => {
  const tab = { id: 5, windowId: 1, url: SCHOOL + '/courses/1' };
  const frames = () => [top(), ...Array.from({ length: 20 }, (_, i) => ({
    frameId: i + 1, result: { perf: { dom: 40 }, ...(i % 2 && { state: { scene: { on: false } } }) },
  })), { frameId: 21, result: { state: { writer: { open: 1 } }, perf: { dom: 100 } } }];
  const { chrome } = fakeChrome({ tabs: [settingsTab, tab], frames });
  const { report } = await REPORT.answer({ op: 'build', summary: 'lag', tab: 5 }, own, { chrome, siteOf, navigator: nav });
  const framed = report.sections.page.frameStates;
  assert.equal(framed.length, 20);
  assert.deepEqual(framed.find(f => f.frame === 21)?.state, { writer: { open: 1 } });
});

test('a child frame losing permission during collection still returns the selected top page', async () => {
  const tab = { id: 5, windowId: 1, url: SCHOOL + '/courses/1' };
  const { chrome } = fakeChrome({ tabs: [settingsTab, tab] });
  chrome.scripting.executeScript = async ({ files, args, target }) => {
    if (files || args?.length === 1) return [];
    if (target.allFrames) throw Error('frame no longer accessible');
    return [top({ perf: { dom: 312 } })];
  };
  const { report } = await REPORT.answer({ op: 'build', summary: 'lag', tab: 5 }, own, { chrome, siteOf, navigator: nav });
  assert.equal(report.sections.page.perf?.dom, 312);
});

test('report readers recognize bundled artwork from the installed catalogs behind manifest wildcards', async (t) => {
  globalThis.GZ_LX = require('../../extension/looks/lookx.js');
  globalThis.GZ_PET_SPRITES = require('../../extension/pet/petsprites.js');
  t.after(() => { delete globalThis.GZ_LX; delete globalThis.GZ_PET_SPRITES; });
  const tab = { id: 5, windowId: 1, url: SCHOOL + '/courses/1' };
  const { chrome, log } = fakeChrome({ tabs: [settingsTab, tab] });
  await REPORT.answer({ op: 'build', summary: 'lag', tab: 5 }, own, { chrome, siteOf, navigator: nav });
  const scope = log.executed.find(call => call.func).args[0];
  for (const file of ['assets/art/stickers/study/coffee.webp', 'assets/art/pets/cat/sprites.webp', 'assets/art/cursors/aurora/default@2x.png']) {
    assert.ok(scope.files.includes(file), file);
  }
});
