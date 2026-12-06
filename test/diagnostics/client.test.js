// Settings' end of a report (settings/editor-report.js): Send and Delete against a stand-in frostdev.io, the sent list
// kept for Delete, and the GitHub issue naming a sent report.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../extension/settings/editor-report.js');

const REF = 'gr_abcdefghijk2', TOKEN = 'A'.repeat(40) + '_-9';
const stub = (status, json, calls = []) => Object.assign(async (url, init) => {
  calls.push({ url, init });
  if (status === 'down') throw new TypeError('Failed to fetch');
  return { status, json: async () => { if (json === undefined) throw new SyntaxError('no JSON'); return json; } };
}, { calls });

test('Send posts the report as JSON to the one endpoint, without credentials, with the extension Origin, and takes the reference and token', async () => {
  const fetch = stub(201, { ok: true, ref: REF, token: TOKEN });
  const report = { schema: 1, summary: 'x', sections: {} };
  assert.deepEqual(await E.submit(report, { fetch }), { ok: true, ref: REF, token: TOKEN });
  const [{ url, init }] = fetch.calls;
  assert.equal(url, 'https://frostdev.io/glaze/reports/api/submit');
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(init.body), report);
  assert.equal(init.credentials, 'omit');
  // Safari skips CORS for a granted host by sending the POST no-cors, and a no-cors POST under 'no-referrer' says Origin: null,
  // which frostdev.io refuses ("An extension Origin is required."). 'strict-origin' sends the extension's Origin and, from an
  // extension page, still no Referer (checked in WKWebView with Safari's CORS-disabling patterns, 2026-12-06).
  assert.equal(init.referrerPolicy, 'strict-origin');
});

test('Send shows what the server said, as it said it', async () => {
  assert.deepEqual(await E.submit({}, { fetch: stub(422, { error: 'Invalid report', problems: { summary: 'required', contact: 'not an email' } }) }),
    { ok: false, status: 422, error: 'Invalid report · summary: required · contact: not an email' });
  assert.deepEqual(await E.submit({}, { fetch: stub(429, { error: 'Too many reports today' }) }), { ok: false, status: 429, error: 'Too many reports today' });
  assert.deepEqual(await E.submit({}, { fetch: stub(413) }), { ok: false, status: 413, error: 'HTTP 413' });
  assert.deepEqual(await E.submit({}, { fetch: stub(201, { ok: true, ref: 'nope', token: TOKEN }) }), { ok: false, status: 201, error: 'HTTP 201' }, 'a malformed answer is no success');
  assert.deepEqual(await E.submit({}, { fetch: stub('down') }), { ok: false, network: true });
});

test('Delete sends the reference and token; gone already counts as deleted', async () => {
  const fetch = stub(200, { ok: true });
  assert.deepEqual(await E.remove(REF, TOKEN, { fetch }), { ok: true });
  assert.equal(fetch.calls[0].url, 'https://frostdev.io/glaze/reports/api/delete');
  assert.deepEqual(JSON.parse(fetch.calls[0].init.body), { ref: REF, token: TOKEN });
  assert.deepEqual(await E.remove(REF, TOKEN, { fetch: stub(404, { error: 'Not found' }) }), { ok: true });
  assert.deepEqual(await E.remove(REF, TOKEN, { fetch: stub(503, { error: 'Busy' }) }), { ok: false, status: 503, error: 'Busy' });
  assert.deepEqual(await E.remove(REF, TOKEN, { fetch: stub('down') }), { ok: false, network: true });
});

for (const [action, status, target, expected] of [
  ['Send', 422, 'report-error', 'Couldn’t send the report.'],
  ['Delete', 503, 'report-status', 'Couldn’t delete the report.'],
]) {
  test(`${action} shows server details and gives diagnostics only the operation and HTTP status`, async () => {
    const { editor } = require('../helpers/report-editor.cjs');
    const notices = [];
    const reply = { error: 'Private student name', problems: { summary: 'Private draft text' } };
    const get = await editor({ firefox: false, fetch: stub(status, reply),
      storage: { local: { get: async () => ({ [E.SENT]: [{ ref: REF, token: TOKEN, sent: 1 }] }) } },
      globals: { GZ_I18N: { notice: (...args) => notices.push(args) } } });
    const button = action === 'Send' ? get('report-send') : get('report-sent').children[0].children[1];
    await button.fire('click');
    assert.equal(get(target).textContent, 'Private student name · summary: Private draft text');
    assert.deepEqual(notices, [[expected, `HTTP ${status}`]]);
  });
}

test('the sent list: newest first, at most 20, only well-formed rows', () => {
  let list = [];
  for (let i = 0; i < 25; i++) list = E.record(list, { ref: `gr_${'a'.repeat(11)}${'234567abcdefghijklmnopqrstuvwxyz'[i]}`, token: TOKEN, sent: i });
  assert.equal(list.length, 20);
  assert.equal(list[0].sent, 24);
  assert.deepEqual(E.sentList([{ ref: REF, token: TOKEN, sent: 1, extra: 1 }, { ref: 'x', token: TOKEN, sent: 1 }, null, 'no']), [{ ref: REF, token: TOKEN, sent: 1 }]);
  assert.equal(E.record([{ ref: REF, token: TOKEN, sent: 1 }], { ref: REF, token: TOKEN, sent: 2 }).length, 1, 'one row per report');
});

test('the GitHub issue names the report just sent, once', () => {
  const href = 'https://github.com/frostdev-ops/glaze/issues/new?labels=bug&body=Hello%0A-+Glaze%3A+4.0.13';
  const once = E.issue(href, REF);
  assert.equal(new URL(once).searchParams.get('body'), `Hello\n- Glaze: 4.0.13\n- Report: ${REF}`);
  assert.equal(new URL(E.issue(once, 'gr_zzzzzzzzzzzz')).searchParams.get('body'), 'Hello\n- Glaze: 4.0.13\n- Report: gr_zzzzzzzzzzzz');
  assert.equal(new URL(once).searchParams.get('labels'), 'bug');
});

test('Send reserves the reviewed report before waiting for Firefox consent, and fails closed without consent', async () => {
  const { editor } = require('../helpers/report-editor.cjs');
  let release;
  const consent = new Promise((resolve) => { release = resolve; });
  const fetch = stub(201, { ok: true, ref: REF, token: TOKEN });
  const get = await editor({ request: () => consent, fetch });
  const first = get('report-send').fire('click'), second = get('report-send').fire('click');
  release(true);
  await Promise.all([first, second]);
  assert.equal(fetch.calls.length, 1);
  const missing = await editor({ fetch, collect: true });
  await missing('report-send').fire('click');
  assert.equal(fetch.calls.length, 1);
});


test('a frame hands a redacted draft to its own Settings tab without publishing or using a shared draft slot', async () => {
  const { editor } = require('../helpers/report-editor.cjs');
  const actions = [], fetch = stub(201, { ok: true, ref: REF, token: TOKEN }), writes = [];
  const get = await editor({ firefox: false, fetch, ownTabAt: (...args) => { actions.push(args); return true; },
    message: (m) => m.op === 'build' ? { ok: true, report: { schema: 1, summary: '[secret]', contact: '', sections: {} } } : undefined,
    storage: { session: { get: async () => ({}), set: async (v) => writes.push(v) } } });
  await get('report-send').fire('click');
  assert.equal(fetch.calls.length, 0);
  assert.equal(writes.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), [['#about/glaze', { kind: 'report', summary: '[secret]', contact: '' }]]);
});


test('two Settings tabs retain both deletion receipts when sends finish together', async () => {
  const { editor } = require('../helpers/report-editor.cjs');
  const { area } = require('../helpers/diag-env.cjs');
  const local = area({});
  const locks = { tail: Promise.resolve(), request(name, fn) { const job = this.tail.then(fn); this.tail = job.catch(() => {}); return job; } };
  const refs = [REF, 'gr_zzzzzzzzzzzz'];
  const tabs = await Promise.all(refs.map((ref) => editor({ firefox: false, storage: { local }, locks, fetch: stub(201, { ok: true, ref, token: TOKEN }) })));
  await Promise.all(tabs.map((get) => get('report-send').fire('click')));
  assert.deepEqual(local.data[E.SENT].map((r) => r.ref).sort(), refs);
});


test('a storage failure after submission leaves the report deletable without sending it again', async () => {
  const { editor } = require('../helpers/report-editor.cjs');
  const requests = [];
  const saved = await editor({ firefox: false, fetch: async (url, init) => {
    requests.push([url, JSON.parse(init.body)]);
    return { status: url.endsWith('/submit') ? 201 : 200, json: async () => ({ ok: true, ref: REF, token: TOKEN }) };
  }, storage: { local: { get: async () => ({}), set: async () => { throw new Error('quota'); } } } });
  await saved('report-send').fire('click');
  await saved('report-send').fire('click');
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal(saved('report-ref').textContent, REF);
  const button = saved('report-sent').children[0].children[1];
  await button.fire('click');
  assert.deepEqual(requests[1][1], { ref: REF, token: TOKEN });
  assert.equal(saved('report-link').href.includes(REF), false);
});


test('receipt fields must be strings and the receipt date must render', async () => {
  const r = await E.submit({}, { fetch: stub(201, { ok: true, ref: [REF], token: [TOKEN] }) });
  assert.equal(r.ok, false);
  assert.deepEqual(E.sentList([{ ref: [REF], token: TOKEN, sent: 1 }, { ref: REF, token: TOKEN, sent: 1e100 }]), []);
});


test('Save file writes the exact bounded JSON bytes used by Send', async () => {
  const { editor } = require('../helpers/report-editor.cjs');
  let saved;
  const report = { schema: 1, summary: 'text', created: '2026-12-03T10:00:00Z', sections: { logs: [] } };
  const get = await editor({ message: (m) => m.op === 'build' ? { ok: true, report } : undefined,
    globals: { Blob, URL: class extends URL { static createObjectURL(blob) { saved = blob; return 'blob:test'; } }, setTimeout() {} } });
  get('report-save').fire('click');
  assert.equal(await saved.text(), JSON.stringify(report));
});


test('review displays the schema number that the saved and sent payloads contain', async () => {
  const { editor } = require('../helpers/report-editor.cjs');
  const get = await editor();
  assert.match(JSON.stringify(get('report-body').children), /"textContent":"schema"/);
});


test('deleting a report from another tab clears its reference and GitHub issue link', async () => {
  const { editor } = require('../helpers/report-editor.cjs');
  const { area } = require('../helpers/diag-env.cjs');
  let changed;
  const local = area({});
  const get = await editor({ firefox: false, fetch: stub(201, { ok: true, ref: REF, token: TOKEN }),
    storage: { local, onChanged: { addListener(fn) { changed = fn; } } } });
  await get('report-send').fire('click');
  const oldValue = local.data[E.SENT];
  await local.set({ [E.SENT]: [] });
  changed({ [E.SENT]: { oldValue, newValue: [] } }, 'local');
  await new Promise(setImmediate);
  assert.equal(get('report-ref-row').hidden, true);
  assert.ok(!new URL(get('report-link').href).searchParams.get('body')?.includes(REF));
});
