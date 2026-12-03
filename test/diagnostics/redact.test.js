// A diagnostic report never carries a secret or the student's own text (diagnostics/redact.js, report.js): a store seeded
// with every kind the contract names, then the whole report's JSON searched for each of them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeChrome, fakeIDB } = require('../helpers/diag-env.cjs');
const R = require('../../extension/diagnostics/redact.js');
const REPORT = require('../../extension/diagnostics/report.js');

const SECRETS = {
  aiKey: 'sk-proj-SEEDEDaiKEY0123456789abcdefABCDEF',
  shortAiKey: 'gsk_s3cr3t9',
  customBase: 'https://llm.private-lab.example/v1',
  refresh: '1//0gSEEDEDrefreshTOKEN-abc123XYZ',
  shareSeed: 'SEEDEDshareSEED0123456789abcdefghijklmnopq',
  shareDel: 'SEEDEDdeleteTOKEN9876543210zyxwvutsrqponml',
  shareSid: 'sidSEEDED0123456789abcdef',
  modAuthorD: 'SEEDEDprivateJWKd0123456789abcdefghijklmnop',
  driveToken: 'drivePAGEtoken42',
  googleSub: '109876543210987654321',
  mcpSalt: 'SEEDEDsalt0123456789abcdefABCDEF0123456789',
  pairing: 'pair-SEEDED-7777',
};
const CONTENT = {
  course: 'Organic Chemistry II', nickname: 'Orgo Nightmare', paper: 'My Essay On Kant', note: 'Lecture seven notes', task: 'Finish lab report alpha',
  memory: 'The student prefers flashcards', grade: '87.5 / 100', email: 'student.person@school.edu', classCode: 'CHEM-2402',
  gsName: 'Pat Student', gsCourse: 'Physics Lab Gradescope',
};

const seeded = () => {
  const local = {
    ai: { on: true, mode: 'advanced', features: { completion: true, ask: false }, model: { use: 'openai', model: 'gpt-6-luna' }, models: { ask: { use: 'my-lab', model: 'lab-model' } } },
    aiCalls: [{ task: 'wording', feature: 'completion', provider: 'openai', model: 'gpt-6-luna', state: 'error', category: 'auth', status: 401, startedAt: 1, ms: 30 }],
    google: { email: CONTENT.email, sub: SECRETS.googleSub, flow: 'chrome', at: 5 },
    driveSync: { on: true, token: SECRETS.driveToken, account: CONTENT.email, last: 9, problem: 'quota', fails: 2 },
    gcal: { cal: 'calid@group.calendar.google.com', owner: CONTENT.email, last: 3, error: 'denied' },
    shareOn: true,
    mods: ['abcdefghijklmnop'],
    'mod:abcdefghijklmnop': { id: 'abcdefghijklmnop', version: '1.2.0', enabled: true, manifest: { hooks: {}, permissions: [{ id: 'courses' }] }, grants: { courses: true }, source: 'file', files: { 'a.js': 'Y29kZQ==' } },
    modAuthor: { kty: 'OKP', d: SECRETS.modAuthorD, x: 'pub' },
    mcp: { on: true },
    writerPapers: [{ title: CONTENT.paper, course: CONTENT.course, url: 'https://x.blackboard.com/ultra/courses/_1_1/outline?token=abc' }],
    'writerPaper:doc:1': { title: CONTENT.paper, html: '<p>Kant said</p>' },
    'todo:https://x.instructure.com/7': { tasks: [{ id: 1, title: CONTENT.task, notes: 'secret notes' }] },
    'notesIdx:https://x.instructure.com/7': { notes: { a: { title: CONTENT.note, course: CONTENT.course } } },
    'classes:https://x.instructure.com/7': { courses: [{ id: 1, name: CONTENT.course, code: CONTENT.classCode }] },
    'rimeMemory:https://x.instructure.com/7|m-1': { text: CONTENT.memory },
    seenCourses: { a: { name: CONTENT.course, code: CONTENT.classCode } },
    seenGrades: { a: CONTENT.grade },
    gradescope: { acct: { id: 1, name: CONTENT.gsName }, map: { 9: { to: 'canvas:x/1', name: CONTENT.gsCourse } } },
    canvas: ['https://x.instructure.com/*'],
    'diag:bg': { v: 1, entries: [
      { t: 10, l: 'error', c: 'background', m: `AI call failed with key ${SECRETS.aiKey} for ${CONTENT.email}` },
      { t: 11, l: 'warn', c: 'background', m: `Drive token ${SECRETS.driveToken} and share ${SECRETS.shareDel} and ${SECRETS.shortAiKey}` },
    ] },
    'diag:p:abcdefabcdef': { v: 1, ctx: 'page:canvas', origin: 'https://x.instructure.com', route: '/courses/:id', started: 1, entries: [
      { t: 12, l: 'error', c: 'page:canvas', m: `Could not save "${CONTENT.paper}" for ${CONTENT.course} at https://x.instructure.com/courses/1?access_token=${SECRETS.refresh}#frag`, s: `at ${SECRETS.pairing}` },
      { t: 13, l: 'info', c: 'page:canvas', m: `task ${CONTENT.task}; nickname ${CONTENT.nickname}; ${SECRETS.mcpSalt}; ${CONTENT.gsCourse}` },
    ] },
  };
  const sync = {
    enabled: true, courses: { names: { _1_1: CONTENT.nickname }, colors: { _1_1: '#ff0000' } }, shareRelay: 'https://share.frostdev.io',
    links: [{ name: 'My portal', url: 'https://portal.example/?sid=1' }], look: { font: 'Inter' }, apiKey: SECRETS.shortAiKey, pairing: SECRETS.pairing,
  };
  const session = { mcpDocSalt: SECRETS.mcpSalt, mcpLink: { state: 'connected' } };
  const idb = {
    'glaze-ai': { vault: { connections: { openai: { provider: 'openai', key: SECRETS.aiKey }, 'my-lab': { provider: 'openai', key: SECRETS.shortAiKey, base: SECRETS.customBase, model: 'lab-model' } } } },
    'glaze-sharing': { sessions: { s1: { st: { sid: SECRETS.shareSid, seed: SECRETS.shareSeed, del: SECRETS.shareDel, title: CONTENT.note } } } },
    'glaze-mcp': { apps: { a: { id: 'a', name: 'Claude', exe: '/Users/pat/bin/app', grants: { courses: true } } } },
    'glaze-mcp-settings': { settings: { on: true } },
  };
  return { local, sync, session, idb };
};

test('a report from a store seeded with every secret and the student\'s text carries none of them', async () => {
  const s = seeded();
  globalThis.indexedDB = fakeIDB(s.idb);
  const tab = { id: 3, windowId: 1, url: 'https://x.instructure.com/courses/1?secret=1', lastAccessed: 5 };
  const { chrome } = fakeChrome({ ...s, tabs: [{ id: 2, windowId: 1, url: 'chrome-extension://glazeid/options.html' }, tab],
    frames: () => [{ frameId: 0, result: { top: true, viewport: { w: 1, h: 1 }, scheme: 'dark', glaze: { marks: {}, parts: {}, frames: {}, root: [] }, outline: ['body', CONTENT.email, '', '', []] } }] });
  try {
    const r = await REPORT.answer({ op: 'build', summary: `Writer broke on ${CONTENT.paper}; mail ${CONTENT.email}; key ${SECRETS.aiKey}`, contact: 'me@reply.example', outline: true, tab: 3 },
      { id: 'glaze', frameId: 0, tab: { id: 2, windowId: 1 }, url: 'chrome-extension://glazeid/options.html' },
      { chrome, siteOf: (t) => (t.url.startsWith('https://x.instructure.com/') ? { kind: 'canvas', origin: 'https://x.instructure.com' } : null), started: 0, navigator: { userAgent: 'Chrome/143', language: 'en-US' } });
    assert.equal(r.ok, true);
    const json = JSON.stringify(r.report);
    for (const [name, v] of Object.entries(SECRETS)) assert.ok(!json.includes(v), `secret ${name} reached the report`);
    for (const [name, v] of Object.entries(CONTENT)) {
      if (name === 'paper') continue; // the student wrote it in the summary themselves
      assert.ok(!json.includes(v), `${name} reached the report`);
    }
    // Outside the summary the paper's title is gone too; the summary keeps it but loses the email and the key.
    const { summary, ...rest } = r.report;
    assert.ok(!JSON.stringify(rest).includes(CONTENT.paper));
    assert.match(summary, /My Essay On Kant/);
    assert.match(summary, /\[email\]/);
    assert.equal(r.report.contact, 'me@reply.example', 'the contact keeps its email');
    assert.ok(!json.includes('secret=1') && !json.includes('#frag') && !json.includes('access_token'), 'queries and fragments go');
    assert.ok(!json.includes('Kant said') && !json.includes('secret notes') && !json.includes('Y29kZQ=='), 'no paper, note or mod code');
    // What a maintainer needs stays.
    const f = r.report.sections.features;
    assert.deepEqual(f.ai.connections.map((c) => [c.id, c.key]), [['openai', true], ['custom', true]]);
    assert.equal(f.ai.calls[0].status, 401);
    assert.equal(f.sharing.sessions, 1);
    assert.equal(f.mods[0].kind, 'code');
    assert.equal(f.agents.apps, 1);
    assert.equal(f.planner.tasks, 1);
    assert.equal(r.report.sections.logs.length, 4);
    assert.equal(r.report.sections.settings.apiKey, '[secret]');
    assert.equal(r.report.sections.settings.courses.colors['[other keys]'], 1);
  } finally { delete globalThis.indexedDB; }
});

test('the last pass: emails, URL queries and fragments, long tokens and secret-named fields', () => {
  const out = R.report({ schema: 1, summary: 'x', contact: 'a@b.co', sections: { logs: [{ m: 'mail a.b@c.org at https://h.example/p?q=1#f with eyJhbGciOiJIUzI1NiJ9abcdef and keep-a-long-host-name-here.example' }],
    features: { token: 'abc', refreshToken: 'zzz', count: 3, on: true } } });
  assert.equal(out.sections.logs[0].m, 'mail [email] at https://h.example/p with [token] and keep-a-long-host-name-here.example');
  assert.deepEqual(out.sections.features, { token: '[secret]', refreshToken: '[secret]', count: 3, on: true });
  assert.equal(out.contact, 'a@b.co');
});

test('settings values pass only when safe', () => {
  assert.deepEqual(R.value({ on: true, n: 2.5, c: '#a0b0c0', e: 'dark', words: 'My own words here', long: 'x'.repeat(30), list: [1, 'Hello World'], key: 'k' }),
    { on: true, n: 2.5, c: '#a0b0c0', e: 'dark', words: '[text, 17 chars]', long: '[text, 30 chars]', list: [1, '[text, 11 chars]'], key: '[secret]' });
});

test('a route keeps the page kind and loses ids and file names', () => {
  assert.equal(R.route('/ultra/courses/_123_1/outline'), '/ultra/courses/:id/outline');
  assert.equal(R.route('/courses/4412/files/9/My%20Essay.pdf?download=1'), '/courses/:id/files/:id/:name');
  assert.equal(R.route('/mod/forum/view.php'), '/mod/forum/view.php');
});

test('credential redaction covers short values, nested credentials, contact and URL authority', () => {
  const out = R.report({ summary: 'key xyz at https://pat:pw@school.example/p?q=x[y]#tail or Bearer tiny', contact: 'xyz@reply.example',
    sections: { credentials: { account: 'Pat', codes: ['ant'] }, apiKeys: ['abc'], key: true } }, { secrets: ['xyz'] });
  assert.doesNotMatch(JSON.stringify(out), /xyz|Pat|ant|abc|pat:pw|\[y\]|tail|tiny/);
  assert.equal(out.sections.key, true);
  assert.equal(R.report({ contact: 'me@reply.example' }).contact, 'me@reply.example');
  assert.equal(R.report({ contact: 'private note' }).contact, '');
});



test('a custom OpenAI-compatible connection and the local delete receipt stay private in the summary', async () => {
  const s = seeded();
  const token = 'a'.repeat(43);
  s.local['diag:sent'] = [{ ref: 'gr_aaaaaaaaaaaa', token, sent: 1 }];
  globalThis.indexedDB = fakeIDB(s.idb);
  try {
    const { chrome } = fakeChrome(s);
    const r = await REPORT.answer({ op: 'build', summary: 'failed for ' + SECRETS.customBase + ' with ' + token }, {}, { chrome });
    assert.ok(!r.report.summary.includes(SECRETS.customBase));
    assert.ok(!r.report.summary.includes(token));
  } finally { delete globalThis.indexedDB; }
});


test('settings report typed switches and counts without exporting labels, link names or arbitrary map keys', async () => {
  const { chrome } = fakeChrome({ sync: { sidebar: { title: 'Orchid', style: 'glasshouse', heading: true },
    links: [{ name: 'PrivatePortal', url: 'home' }], presets: [{ name: 'Garden' }], courses: { tinted: ['BIO101'] },
    navItems: { PrivateSection: { title: 'Botany' } }, motion: { level: 'subtle' } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'ok' }, {}, { chrome });
  assert.doesNotMatch(JSON.stringify(report.sections.settings), /Orchid|glasshouse|PrivatePortal|Garden|BIO101|PrivateSection|Botany/);
  assert.equal(report.sections.settings.sidebar.heading, true);
  assert.equal(report.sections.settings.motion.level, 'subtle');
});


test('school routes remove short page slugs, usernames and file names of every type', () => {
  assert.equal(R.route('/courses/10/pages/field-journal'), '/courses/:id/pages/:name');
  assert.doesNotMatch(R.route('/users/pat/files/MyPaper.md'), /pat|MyPaper/);
});


test('free-form feature values cannot travel under diagnostic status or model fields', async () => {
  const privateText = 'PrivateNotebook';
  const { chrome } = fakeChrome({ local: { ai: { model: { use: 'my-lab', model: privateText }, models: { [privateText]: {} }, features: { [privateText]: true } },
    aiModelUpdates: { result: { reason: privateText } }, aiCalls: [{ task: privateText, status: { label: privateText } }],
    driveSync: { problem: privateText }, gcal: { error: privateText }, mods: ['abcdefghijklmnop'],
    'mod:abcdefghijklmnop': { source: privateText, manifest: { permissions: [privateText] } } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, {}, { chrome });
  assert.ok(!JSON.stringify(report.sections.features).includes(privateText));
});


test('an existing credential vault remains readable without database enumeration, and read failures stop the export', async () => {
  const s = seeded();
  const vault = fakeIDB(s.idb);
  delete vault.databases;
  globalThis.indexedDB = vault;
  try {
    const { chrome } = fakeChrome(s);
    const m = { op: 'build', summary: 'check ' + SECRETS.shortAiKey };
    delete chrome.storage.sync.data.apiKey;
    const first = await REPORT.answer(m, {}, { chrome });
    assert.ok(first.ok && !first.report.summary.includes(SECRETS.shortAiKey));
    vault.open = () => { throw new Error('unavailable'); };
    const failed = await REPORT.answer(m, {}, { chrome });
    assert.ok(!failed.ok && !failed.report);
  } finally { delete globalThis.indexedDB; }
});


test('redaction does not let replacements or partial credentials escape the summary limit', async () => {
  const key = 'hiddenword';
  const { chrome } = fakeChrome({ sync: { apiKey: key, token: 'xy' } });
  const build = async (summary) => (await REPORT.answer({ op: 'build', summary }, {}, { chrome })).report;
  const clipped = await build('a '.repeat(1998) + key);
  assert.ok(!clipped.summary.includes('hidd'));
  const expanded = await build('xy '.repeat(1300));
  assert.ok(expanded.summary.length <= 4000);
});


test('known text resembling a URL scheme cannot disable query redaction, including fragment-only links', () => {
  const r = R.report({ summary: 'https://school.example/p?q=private-answer#secret', sections: { text: 'https://school.example/p#private-answer' } }, { texts: ['https'], secrets: ['school'] });
  assert.ok(!JSON.stringify(r).includes('private-answer'));
});


test('credential field variants, relative query strings and local mail addresses are redacted', () => {
  const sync = { clientSecret: 'smallpin', private_key: { material: 'shortseed' }, oauthToken: 'passphrase' };
  const r = R.report({ summary: 'smallpin shortseed passphrase pat@campus /course/view.php?q=my-answer#page', sections: sync }, { secrets: R.secretsIn(sync) });
  assert.doesNotMatch(JSON.stringify(r), /smallpin|shortseed|passphrase|pat@campus|my-answer/);
});


test('successful Calendar sync exports its last time without the source account or a spurious error', async () => {
  const { chrome } = fakeChrome({ local: { gcal: { cal: 'private', last: { 'PrivateNotebook': 91, 'AnotherAccount': 40 }, error: '' } } });
  const { report } = await REPORT.answer({ op: 'build', summary: 'x' }, {}, { chrome });
  const calendar = report.sections.features.google.calendar;
  assert.ok(!calendar.error);
  assert.equal(calendar.last, 91);
  assert.ok(!JSON.stringify(calendar).includes('PrivateNotebook'));
});


test('the report summary redacts Agents pairing IDs and pending Google authorization state', async () => {
  const session = { googlePick: { state: 'pendingState', sub: 'accountNumber' } };
  const apps = { a: { id: 'abcdefghijklmnop', name: 'Client', exe: '/app' } };
  globalThis.indexedDB = fakeIDB({ 'glaze-mcp': { apps }, 'glaze-mcp-settings': { settings: { mcpInstance: 'instanceKey' } } });
  try {
    const { chrome } = fakeChrome({ session });
    const { report } = await REPORT.answer({ op: 'build', summary: 'pendingState accountNumber abcdefghijklmnop instanceKey' }, {}, { chrome });
    assert.doesNotMatch(report.summary, /pendingState|accountNumber|abcdefghijklmnop|instanceKey/);
  } finally { delete globalThis.indexedDB; }
});
