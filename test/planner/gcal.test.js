// Google Calendar sync (planner/gcal.js) against a local mock of Google's API (checks/mocks/gcal-mock.js, 127.0.0.1 only): connect,
// create, incremental update, delete, the conflict rule, 401 token refresh, 429 backoff, link another device, disconnect.
// Nothing here reaches Google: every request is checked to go to the mock.
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../../extension/planner/gcal.js');
const M = require('../../checks/mocks/gcal-mock.js');

const SRC = 'https://canvas.test/3';
const DAY = 864e5;
const NOW = Date.parse('2026-10-15T14:00:00Z');
const FROM = Date.parse('2026-10-15T04:00:00Z'), FIRST = '2026-10-15';
const due = Date.parse('2026-10-20T03:59:00Z');
const EVENTS = [
  { uid: 'canvas.test/assignment/1@glaze', summary: 'Lab 1', description: 'Biology', url: 'https://canvas.test/courses/7/assignments/1', start: due },
  { uid: 'canvas.test/assignment/2@glaze', summary: 'Holiday', description: 'Biology', start: '2026-10-22', end: '2026-10-23' },
  { uid: 'canvas.test/on/assignment%3A1@glaze', summary: 'Do: Lab 1', start: '2026-10-17', end: '2026-10-18', plan: 'on', key: 'assignment:1' },
  { uid: 'canvas.test/session/assignment%3A1/1@glaze', summary: 'Focus: Lab 1', start: NOW + DAY, end: NOW + DAY + 50 * 6e4, plan: 'session', key: 'assignment:1' },
  { uid: 'x/class/7/2026-10-19/540@glaze', summary: 'BIO 101', location: 'Hall 2', start: Date.parse('2026-10-19T13:00:00Z'), end: Date.parse('2026-10-19T13:50:00Z') },
];

// The worker's env, pointed at the mock: no real waits (each is recorded), and a fetch that refuses anything else.
const env = (mock, more = {}) => {
  const e = { waits: [], dropped: [], sent: [], api: mock.api, tok: 'tok-1' };
  Object.assign(e, {
    fetch: (url, init) => {
      assert.ok(url.startsWith(`http://127.0.0.1:${mock.port}/`), `only the mock: ${url}`);
      e.sent.push(init);
      return fetch(url, init);
    },
    sleep: async (ms) => { e.waits.push(ms); },
    token: async () => e.tok,
    drop: async (t) => { e.dropped.push(t); e.tok = e.next || e.tok; },
  }, more);
  return e;
};
const withMock = (name, f) => test(name, async () => {
  const mock = await M.start();
  try { await f(mock); } finally { await mock.stop(); }
});
const run = (e, cal, st, events = EVENTS, more = {}) => G.sync(e, cal, st, { src: SRC, events, from: FROM, first: FIRST, whole: true }, more);
const writes = (mock) => mock.log.filter(([m]) => m !== 'GET');

test('until: token acquisition and Retry-After cannot start writes past the deadline', async () => {
  for (const slow of ['token', 'backoff']) {
    let clock = 0, tokens = 0;
    const sent = [], waits = [], saved = [];
    const st = G.fresh();
    const r = await run({
      now: () => clock,
      token: async () => { if (++tokens === 2 && slow === 'token') clock = 21000; return 'token'; },
      drop: async () => {},
      sleep: async (ms) => { waits.push(ms); clock += ms; },
      fetch: async (url, init) => {
        sent.push([init.method, clock]);
        return init.method === 'GET' ? Response.json({ items: [], nextSyncToken: 's1' })
          : Response.json({}, { status: 429, headers: { 'retry-after': '60' } });
      },
    }, 'c', st, EVENTS.slice(0, 1), { until: 20000, save: async () => saved.push(structuredClone(st)) });
    assert.deepEqual(r, { wrote: 0, more: true });
    assert.ok(sent.every(([, at]) => at < 20000), `${slow}: no request after expiry`);
    if (slow === 'token') assert.deepEqual(sent.map(([method]) => method), ['GET']);
    else assert.ok(clock <= 20000, `Retry-After was bounded: ${waits}`);
    assert.equal(saved.at(-1).sync, 's1');
  }
});

test('until: a stalled request is aborted and earlier writes are saved before returning more', async () => {
  let posts = 0, aborted = false;
  const st = G.fresh(), saved = [];
  const r = await run({
    token: async () => 'token', drop: async () => {}, sleep: async () => {},
    fetch: async (url, init) => {
      if (init.method === 'GET') return Response.json({ items: [], nextSyncToken: 's1' });
      if (++posts === 1) return Response.json({ etag: 'first' });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 150);
        init.signal?.addEventListener('abort', () => { aborted = true; clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
      });
      return Response.json({ etag: 'late' });
    },
  }, 'c', st, EVENTS.slice(0, 2), { until: Date.now() + 75, save: async () => saved.push(structuredClone(st)) });
  assert.equal(aborted, true);
  assert.deepEqual(r, { wrote: 1, more: true });
  assert.equal(Object.keys(saved.at(-1).map).length, 1);
});

withMock('connect makes one calendar named Glaze; the account label is its dataOwner; requests carry no cookies and follow no redirect', async (mock) => {
  const e = env(mock);
  const c = await G.connect(e, 'America/New_York');
  assert.match(c.cal, /@group\.calendar\.google\.com$/);
  assert.equal(c.owner, 'student@example.edu');
  assert.deepEqual([...mock.calendars.values()].map((x) => [x.summary, x.timeZone]), [['Glaze', 'America/New_York']]);
  assert.deepEqual([e.sent[0].credentials, e.sent[0].redirect, e.sent[0].headers.authorization], ['omit', 'error', 'Bearer tok-1']);
});

withMock('create: every event once, with an id from the account and UID; deadlines end at the due time; no reminders; shown as free', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  const r = await run(e, cal, st);
  assert.deepEqual(r, { wrote: 5, more: false });
  const live = mock.live(cal);
  assert.equal(live.length, 5);
  assert.ok(live.every((x) => /^[0-9a-f]{64}$/.test(x.id) && x.transparency === 'transparent' && x.reminders.useDefault === false && !x.reminders.overrides));
  const lab = live.find((x) => x.summary === 'Lab 1');
  assert.deepEqual([lab.start.dateTime, lab.end.dateTime], [new Date(due - 30 * 6e4).toISOString(), new Date(due).toISOString()]);
  assert.equal(lab.description, 'Biology\n\nhttps://canvas.test/courses/7/assignments/1');
  assert.deepEqual(live.find((x) => x.summary === 'Holiday').start, { date: '2026-10-22' });
  assert.equal(live.find((x) => x.summary === 'BIO 101').location, 'Hall 2');
  assert.ok(st.sync, 'a cursor for next time');
  assert.equal(Object.keys(st.map).length, 5);
  const plan = Object.values(st.map).find((m) => m.k === 'on');
  assert.deepEqual([plan.i, plan.v], ['assignment:1', '2026-10-17']);
  // Another Canvas account on the same site gets its own events, never the first one's.
  const other = await G.sync(e, cal, st, { src: 'https://canvas.test/4', events: EVENTS.slice(0, 1), from: FROM, first: FIRST, whole: true });
  assert.equal(other.wrote, 1);
  assert.equal(mock.live(cal).length, 6);
});

withMock('incremental: nothing changed costs one read; one changed item is one update; a removed one is deleted; past ones stay as history', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  await run(e, cal, st);
  mock.log.length = 0;
  assert.deepEqual(await run(e, cal, st), { wrote: 0, more: false });
  assert.deepEqual(mock.log.map(([m]) => m), ['GET']);
  assert.match(mock.log[0][1], /syncToken=s\d+/);
  mock.log.length = 0;
  const renamed = EVENTS.map((x) => (x.summary === 'Lab 1' ? { ...x, summary: 'Lab 1 (revised)' } : x));
  assert.equal((await run(e, cal, st, renamed)).wrote, 1);
  assert.deepEqual(writes(mock).map(([m]) => m), ['PUT']);
  assert.ok(mock.live(cal).some((x) => x.summary === 'Lab 1 (revised)'));
  // Our own writes come back in the next listing, and are recognized by their etags: nothing more is written.
  mock.log.length = 0;
  assert.equal((await run(e, cal, st, renamed)).wrote, 0);
  // The holiday gone from Canvas: deleted. A day later the range starts after the class: it's history, left alone.
  mock.log.length = 0;
  const fewer = renamed.filter((x) => x.summary !== 'Holiday');
  assert.equal((await run(e, cal, st, fewer)).wrote, 1);
  assert.deepEqual(writes(mock).map(([m]) => m), ['DELETE']);
  assert.ok(!mock.live(cal).some((x) => x.summary === 'Holiday'));
  const later = Date.parse('2026-10-21T04:00:00Z');
  const r = await G.sync(e, cal, st, { src: SRC, events: [], from: later, first: '2026-10-21', whole: true });
  assert.ok(mock.live(cal).some((x) => x.summary === 'BIO 101') && mock.live(cal).some((x) => x.summary === 'Lab 1 (revised)'), 'past events stay');
  assert.equal(r.wrote, 0);
  assert.ok(Object.values(st.map).every((m) => m.removed), 'past events are forgotten; only Glaze removal markers remain');
});

withMock('conflict rule: an edited deadline is written over, a deleted one stays deleted; a moved or deleted plan moves or clears the plan here', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  await run(e, cal, st);
  const id = (summary) => mock.live(cal).find((x) => x.summary === summary).id;
  const lab = id('Lab 1'), hol = id('Holiday'), on = id('Do: Lab 1'), focus = id('Focus: Lab 1');
  mock.edit(cal, lab, { summary: 'my own title' });
  mock.del(cal, hol);
  mock.edit(cal, on, { start: { date: '2026-10-19' }, end: { date: '2026-10-20' } });
  const moved = NOW + 2 * DAY;
  mock.edit(cal, focus, { start: { dateTime: new Date(moved).toISOString() }, end: { dateTime: new Date(moved + 25 * 6e4).toISOString() } });
  const got = [];
  await run(e, cal, st, EVENTS, { plans: async (x) => { got.push(...x); return true; } });
  assert.equal(mock.calendars.get(cal).events.get(lab).summary, 'Lab 1', 'Canvas wins');
  assert.equal(mock.calendars.get(cal).events.get(hol).status, 'cancelled', 'not recreated');
  assert.ok(st.gone.includes(hol));
  assert.equal(mock.calendars.get(cal).events.get(on).start.date, '2026-10-19', 'the moved plan is left as the student put it');
  assert.deepEqual(got.map((x) => x.edits), [[['on', 'assignment:1', '2026-10-19']], [['dropSession', 'assignment:1', { at: NOW + DAY, min: 50 }], ['addSession', 'assignment:1', { at: moved, min: 25 }]]]);
  // Applied only while the plan here is what Glaze last wrote: a newer change here wins.
  const data = { tasks: [], items: { 'assignment:1': { on: '2026-10-17', sessions: [{ at: NOW + DAY, min: 50 }] } } };
  assert.deepEqual(G.still(data, got), [...got[0].edits, ...got[1].edits]);
  assert.deepEqual(G.still({ tasks: [], items: { 'assignment:1': { on: '2026-10-18' } } }, got), []);
  // Deleting a plan's event clears the plan.
  mock.del(cal, on);
  const gone = [];
  await run(e, cal, st, EVENTS, { plans: async (x) => { gone.push(...x); return true; } });
  assert.deepEqual(gone.map((x) => x.edits), [[['on', 'assignment:1', null]]]);
  // The deleted deadline is still not written, even though the page still has it.
  assert.equal(mock.calendars.get(cal).events.get(hol).status, 'cancelled');
});

withMock('401: Chrome forgets the refused token and the request goes once more with a fresh one; refused again, the run stops as auth', async (mock) => {
  const e = env(mock, { next: 'tok-2' });
  const { cal } = await G.connect(e);
  mock.tokens.clear();
  mock.tokens.add('tok-2');
  const st = G.fresh();
  assert.equal((await run(e, cal, st)).wrote, 5);
  assert.deepEqual(e.dropped, ['tok-1']);
  mock.tokens.clear();
  await assert.rejects(run(e, cal, G.fresh()), (x) => x.code === 'auth');
  // No token at all (Chrome would need to ask): auth, before any request.
  const n = mock.log.length;
  await assert.rejects(run(env(mock, { token: async () => { throw new Error('OAuth2 not granted or revoked.'); } }), cal, G.fresh()), (x) => x.code === 'auth');
  assert.equal(mock.log.length, n);
});

withMock('429 and 5xx: backoff (Retry-After when given), then success; five failures in a row stop the run as busy; other 403s are not retried', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  e.waits.length = 0;
  mock.fail(1, 429, { headers: { 'retry-after': '3' } });
  mock.fail(2, 503);
  const st = G.fresh();
  assert.equal((await run(e, cal, st)).wrote, 5);
  const backoff = e.waits.filter((w) => w !== 150);
  assert.equal(backoff[0], 3000);
  // The same request's second and third tries: 2 s and 4 s, each with up to a second of jitter.
  assert.ok(backoff[1] >= 2000 && backoff[1] <= 3000 && backoff[2] >= 4000 && backoff[2] <= 5000, `exponential with jitter: ${backoff}`);
  assert.ok(e.waits.filter((w) => w === 150).length >= 5, 'requests spaced out');
  mock.fail(1, 403, { reason: 'rateLimitExceeded' });
  assert.equal((await run(e, cal, st, EVENTS.map((x) => ({ ...x, summary: `${x.summary}!` })))).wrote, 5);
  mock.fail(5, 500);
  await assert.rejects(run(e, cal, st), (x) => x.code === 'busy');
  mock.fail(1, 403, { reason: 'forbidden' });
  const n = mock.log.length;
  await assert.rejects(run(e, cal, st), (x) => x.code === 'denied');
  assert.equal(mock.log.length, n + 1);
});

withMock('an expired cursor (410) lists everything again and carries on', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  await run(e, cal, st);
  mock.expire();
  mock.log.length = 0;
  assert.equal((await run(e, cal, st)).wrote, 0);
  assert.deepEqual(mock.log.map(([m, p]) => [m, /syncToken/.test(p)]), [['GET', true], ['GET', false]]);
});

withMock('sync query: full and incremental listings preserve showDeleted, including after a cursor expires', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  await run(e, cal, st);
  await run(e, cal, st);
  mock.expire();
  await run(e, cal, st);
  const listings = mock.log.filter(([m, p]) => m === 'GET' && p.includes('/events?'));
  assert.ok(listings.some(([, p]) => p.includes('syncToken=')));
  for (const [, p] of listings) assert.equal(new URL(p, mock.api).searchParams.get('showDeleted'), 'true', p);
});

withMock('link another device: the code opens the same calendar, and that device\'s events land on the same ones, not duplicates', async (mock) => {
  const a = env(mock);
  const { cal } = await G.connect(a);
  await run(a, cal, G.fresh());
  const b = env(mock);
  assert.equal(G.code(cal.split('@')[0]), cal, 'the short form works too');
  assert.deepEqual(await G.link(b, cal.split('@')[0]), { cal, owner: 'student@example.edu' });
  const st = G.fresh();
  assert.equal((await run(b, cal, st)).wrote, 5);
  assert.equal(mock.live(cal).length, 5, 'no duplicates');
  assert.ok(mock.log.filter(([m]) => m === 'POST').length >= 5 && mock.log.some(([m]) => m === 'PUT'), 'taken ids are updated instead');
  // The first device sees the second's identical copies as its own: nothing to rewrite.
  mock.log.length = 0;
  const first = G.fresh();
  await run(a, cal, first);
  mock.log.length = 0;
  assert.equal((await run(a, cal, first)).wrote, 0);
  await assert.rejects(G.link(b, 'not a code'), (x) => x.code === 'code');
  await assert.rejects(G.link(b, 'c_0000000000@group.calendar.google.com'), (x) => x.code === 'missing');
  mock.foreign('their@group.calendar.google.com');
  await assert.rejects(G.link(b, 'their@group.calendar.google.com'), (x) => x.code === 'denied', 'a calendar Glaze did not make is out of reach');
});

// Codex, 4.0.1: a newly linked device has no deletion history, and a full listing leaves cancelled events out.
withMock('link another device: a deadline deleted in Google stays deleted on the linked device', async (mock) => {
  const a = env(mock);
  const { cal } = await G.connect(a);
  await run(a, cal, G.fresh());
  const lab = mock.live(cal).find((x) => x.summary === 'Lab 1').id;
  mock.del(cal, lab);
  const b = env(mock);
  await G.link(b, cal);
  const st = G.fresh();
  await run(b, cal, st);
  assert.ok(!mock.live(cal).some((x) => x.id === lab), 'not put back');
  assert.ok(st.gone.includes(lab) && !(lab in st.map));
  assert.equal(mock.live(cal).length, 4);
});

withMock('export choices: events Glaze removed return when selected again, including after a worker restart', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  let st = G.fresh();
  await run(e, cal, st);
  const omitted = EVENTS.filter((x) => x.summary !== 'Lab 1' && !x.plan);
  await run(e, cal, st, omitted);
  assert.equal(mock.live(cal).length, 2);
  st = G.fresh(JSON.parse(JSON.stringify(st)));
  const edits = [];
  await run(e, cal, st, EVENTS, { plans: async (x) => { edits.push(...x); return true; } });
  assert.deepEqual(mock.live(cal).map((x) => x.summary).sort(), EVENTS.map((x) => x.summary).sort());
  assert.deepEqual(edits, [], 'Glaze removing an unselected plan is not a student deleting that plan');
  assert.deepEqual(st.gone, [], 'only student deletions suppress deadlines');
  await run(e, cal, st, omitted);
  mock.log.length = 0;
  await run(e, cal, st, omitted);
  assert.equal(writes(mock).length, 0, 'an acknowledged Glaze removal is not deleted again');
  st = G.fresh(JSON.parse(JSON.stringify(st)));
  await run(e, cal, st);
  assert.equal(mock.live(cal).length, EVENTS.length, 'restoring also works after reading the deletion cursor');
  await run(e, cal, st, omitted);
  const later = Date.parse('2026-10-25T04:00:00Z');
  await G.sync(e, cal, st, { src: SRC, events: [], from: later, first: '2026-10-25', whole: true });
  st = G.fresh(JSON.parse(JSON.stringify(st)));
  mock.expire();
  await G.sync(e, cal, st, { src: SRC, events: [{ ...EVENTS[0], start: later + DAY }], from: later, first: '2026-10-25', whole: true });
  assert.ok(mock.live(cal).some((x) => x.summary === 'Lab 1'), 'a rescheduled deadline also returns after its old date and a full cursor refresh');
});

withMock('link another device: deleted deadlines survive a sync for another school account and a worker restart', async (mock) => {
  const a = env(mock);
  const { cal } = await G.connect(a);
  await run(a, cal, G.fresh());
  const lab = mock.live(cal).find((x) => x.summary === 'Lab 1').id;
  mock.del(cal, lab);
  const b = env(mock);
  let st = G.fresh();
  let saved;
  await G.sync(b, cal, st, { src: 'https://other.test/7', events: [], from: FROM, first: FIRST, whole: true }, {
    save: async () => { saved = JSON.parse(JSON.stringify(st)); },
  });
  st = G.fresh(saved);
  await run(b, cal, st);
  assert.ok(!mock.live(cal).some((x) => x.id === lab), 'advancing the shared calendar cursor must not lose another account deletion');
  assert.ok(st.gone.includes(lab));
});

withMock('link another device: a deleted deadline outside the first export survives a later range expansion', async (mock) => {
  const a = env(mock);
  const { cal } = await G.connect(a);
  await run(a, cal, G.fresh());
  const lab = mock.live(cal).find((x) => x.summary === 'Lab 1').id;
  mock.del(cal, lab);
  const b = env(mock);
  let saved;
  const st = G.fresh();
  await assert.rejects(run(b, cal, st, [], { save: async () => { saved = JSON.parse(JSON.stringify(st)); throw new Error('worker stopped'); } }), /worker stopped/);
  await run(b, cal, G.fresh(saved));
  assert.ok(!mock.live(cal).some((x) => x.id === lab), 'the deletion must be durable whenever its cursor is saved');
});

withMock('deletion history: discovering another deleted deadline does not evict an earlier student deletion', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  await run(e, cal, G.fresh(), EVENTS.slice(0, 2));
  const lab = mock.live(cal).find((x) => x.summary === 'Lab 1').id;
  for (const x of mock.live(cal)) mock.del(cal, x.id);
  let st = G.fresh({ gone: [lab, ...Array.from({ length: 999 }, (_, i) => String(i).padStart(64, '0'))] });
  await run(e, cal, st, EVENTS.slice(0, 2));
  assert.equal(mock.live(cal).length, 0, 'an older deletion must not be recreated to make room for a newly discovered one');
  st = G.fresh(JSON.parse(JSON.stringify(st)));
  await run(e, cal, st, EVENTS.slice(0, 2));
  assert.equal(mock.live(cal).length, 0, 'the full deletion history survives a worker restart');
});

// Disconnect is this device only (owner, 2026-10-31): Google's grant, which Drive shares, is never revoked.
withMock('disconnect: the calendar deleted if asked; nothing can revoke the grant', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  await run(e, cal, G.fresh());
  await G.remove(e, cal);
  assert.ok(!mock.calendars.has(cal));
  await G.remove(e, cal); // already gone: fine
  assert.equal(G.revoke, undefined);
  assert.doesNotMatch(read('planner/gcal.js'), /oauth2\.googleapis\.com\/revoke|REVOKE/);
  assert.deepEqual(mock.revoked, []);
});

withMock('a big first fill goes in runs of 150, and says when there is more', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const many = Array.from({ length: 200 }, (_, i) => ({ uid: `u${i}@glaze`, summary: `Item ${i}`, start: NOW + i * 36e5 }));
  const st = G.fresh();
  assert.deepEqual(await run(e, cal, st, many), { wrote: 150, more: true });
  assert.deepEqual(await run(e, cal, st, many), { wrote: 50, more: false });
  assert.equal(mock.live(cal).length, 200);
});

// Safari unloads the worker about 30 s after the page's message (background/background.js GCAL_SAFARI_RUN): a run there
// stops starting writes at its time and says more, and one Safari ended anyway before its last save writes nothing twice.
withMock('until: a run stops writing at its time, saves what it wrote and says more; a run cut before its save duplicates nothing', async (mock) => {
  const many = Array.from({ length: 40 }, (_, i) => ({ uid: `canvas.test/assignment/${100 + i}@glaze`, summary: `Quiz ${i}`, start: due + i * 6e4 }));
  let t = 0;
  const e = env(mock, { now: () => t });
  const { cal } = await G.connect(e);
  const st = G.fresh();
  // Each write takes a second here; the run may start writes until 12 s.
  const timed = { ...e, fetch: (u, init) => { if (init.method !== 'GET') t += 1000; return e.fetch(u, init); } };
  const r1 = await run(timed, cal, st, many, { until: 12e3 });
  assert.deepEqual(r1, { wrote: 12, more: true });
  assert.equal(mock.live(cal).length, 12);
  // Cut: Safari ends the next run after its writes but before its save (the state stays as the first run left it).
  const saved = structuredClone(st), cut = structuredClone(st);
  t = 0;
  const r2 = await run(timed, cal, cut, many, { until: 20e3, save: async () => {} });
  assert.deepEqual(r2, { wrote: 20, more: true });
  assert.equal(mock.live(cal).length, 32);
  // The next worker starts from what was saved: the events already in Google are updated in place, never made twice.
  t = 0;
  const r3 = await run(timed, cal, saved, many);
  assert.deepEqual(r3, { wrote: 28, more: false });
  assert.equal(mock.live(cal).length, 40, 'each event once');
  assert.equal(new Set(mock.live(cal).map((x) => x.id)).size, 40);
  assert.deepEqual(await run(timed, cal, saved, many), { wrote: 0, more: false }, 'in step');
  assert.deepEqual(await run(e, cal, G.fresh(), many.slice(0, 3)).then((r) => r.more), false, 'no until: Chrome\'s runs as before');
});

test('what a page sends is checked: no uid, no times, an end before the start, or a plan on the wrong kind of event', async () => {
  for (const bad of [null, {}, { uid: 'a', start: 'soon' }, { uid: 'a', start: '2026-10-20', end: '2026-10-19' }, { uid: 'a', start: NaN }, { uid: 'x'.repeat(501), start: NOW }]) {
    assert.equal(await G.prep(SRC, bad), null, JSON.stringify(bad));
  }
  const w = await G.prep(SRC, { uid: 'a', start: NOW, end: NOW + 6e5, plan: 'on', key: 'assignment:1', url: 'javascript:alert(1)' });
  assert.deepEqual([w.k, w.i, w.body.description], ['', '', ''], 'a timed event is not a "do on" day; only http(s) links');
  assert.equal((await G.prep(SRC, { uid: 'a', start: NOW })).id, (await G.prep(SRC, { uid: 'a', start: NOW + 1 })).id, 'the id follows the UID');
  assert.notEqual((await G.prep(SRC, { uid: 'a', start: NOW })).id, (await G.prep('https://canvas.test/4', { uid: 'a', start: NOW })).id);
});

test('Google only: the addresses, the one scope, and the manifest\'s client asking for exactly it', () => {
  assert.equal(G.API, 'https://www.googleapis.com/calendar/v3');
  assert.equal(G.REVOKE, undefined);
  assert.equal(G.SCOPE, 'https://www.googleapis.com/auth/calendar.app.created');
  const m = require('../../extension/manifest.json');
  assert.deepEqual(m.oauth2.scopes, [G.SCOPE]);
  assert.match(m.oauth2.client_id, /^\d+-\w+\.apps\.googleusercontent\.com$/);
  assert.ok(m.optional_permissions.includes('identity'));
  assert.ok(!m.permissions.includes('identity') && !m.permissions.includes('identity.email') && !('key' in m), 'optional, never identity.email, no dev key');
});

// ---- the worker's side (background/background.js 'glaze:gcal'), with Chrome's identity API stubbed and Google's addresses
// mapped onto the mock (anything else is refused) ----
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '../../extension', f), 'utf8');
// on: the build-time switch (planner/gcal.js ON) as the worker's copy has it; off is a build that leaves Google sync out.
const SWITCH = /\n {2}const ON = (?:true|false);\n/;
const switched = (src, on) => { assert.match(src, SWITCH); return src.replace(SWITCH, `\n  const ON = ${on};\n`); };
// failSet(patch): a storage write that fails, as a full disk or a quota does. identity.hold: what getAuthToken waits on.
// safari: the worker as Safari loads it (safari-web-extension:, no identity API), its handler (handler()) answering
// sendNativeMessage, and background/google-config.js native as given.
const worker = (mock, { on = true, drive = false, local = {}, sync = { enabled: true }, failSet = () => false, safari = null, native = true } = {}) => {
  const store = { local, sync };
  // As chrome.storage: a read is served when it's asked (hooks.read runs after that, while the answer is on its way, as a
  // change landing then would), and every change is heard through onChanged.
  const heard = [], hooks = {};
  const fire = (name, c) => { for (const f of heard) f(c, name); };
  const area = (name, s) => ({
    get: async (k) => {
      const v = structuredClone(k == null ? s : Object.fromEntries([].concat(k).filter((x) => x in s).map((x) => [x, s[x]])));
      await hooks.read?.(name, [].concat(k ?? []));
      return v;
    },
    set: async (v) => {
      if (failSet(v)) throw new Error('QUOTA_BYTES quota exceeded');
      const c = Object.fromEntries(Object.keys(v).map((k) => [k, { oldValue: s[k], newValue: structuredClone(v[k]) }]));
      Object.assign(s, structuredClone(v));
      fire(name, c);
    },
    remove: async (k) => { const c = {}; for (const x of [].concat(k)) { c[x] = { oldValue: s[x] }; delete s[x]; } fire(name, c); },
  });
  const listeners = [], asked = [];
  let registered = [];
  const identity = {
    cleared: 0, removed: [],
    asked: 0, hold: null,
    getAuthToken: async ({ interactive, scopes }) => {
      assert.equal(interactive, false, 'the worker never prompts');
      assert.deepEqual(scopes && [...scopes], [G.SCOPE], 'Calendar asks for its own scope only, never the manifest\'s list (Drive\'s are there too)'); // the worker's array is of the vm's realm
      identity.asked++;
      await identity.hold;
      return { token: 'tok-1', grantedScopes: [G.SCOPE] };
    },
    removeCachedAuthToken: async ({ token }) => { identity.removed.push(token); },
    clearAllCachedAuthTokens: async () => { identity.cleared++; },
  };
  const permissions = { contains: async () => true, remove: async () => true };
  const context = vm.createContext({
    URL, URLSearchParams, console, TextEncoder, TextDecoder, structuredClone, Promise, Date, AbortController, crypto: globalThis.crypto, atob, btoa, navigator: {},
    // Shorten pacing/backoff, but keep the worker's 20 s deadline on the same clock as Date.now().
    setTimeout: (f, ms) => setTimeout(f, ms >= 10000 ? ms : Math.min(ms, 1)), clearTimeout,
    fetch: (url, init) => {
      asked.push(url);
      assert.ok(url.startsWith(`${G.API}/`), `only Google Calendar's address: ${url}`);
      return fetch(url.replace(G.API, mock.api), init);
    },
    importScripts: (...files) => {
      for (const f of files) {
        let src = f === '../planner/gcal.js' ? switched(read(`background/${f}`), on) : f === 'google.js' ? switched(read(`background/${f}`), drive) : read(`background/${f}`);
        if (f === 'google-config.js') { assert.match(src, /\n {2}native: (?:true|false),\n/); src = src.replace(/\n {2}native: (?:true|false),\n/, `\n  native: ${native},\n`); }
        vm.runInContext(src, context);
      }
    },
    chrome: {
      runtime: { id: 'glaze', getURL: (f = '') => `${safari ? 'safari-web-extension' : 'chrome-extension'}://x/${f}`, getManifest: () => require('../../extension/manifest.json'), onMessage: { addListener: (f) => listeners.push(f) },
        ...(safari && { sendNativeMessage: (app, m) => safari.native(app, m) }),
        onInstalled: { addListener: (f) => (listeners.installed ||= []).push(f) }, onStartup: { addListener() {} }, onConnect: { addListener() {} } },
      storage: { local: area('local', store.local), sync: area('sync', store.sync), onChanged: { addListener: (f) => heard.push(f) } },
      ...(!safari && { identity }),
      permissions, // the student granted every host (Chrome)
      tabs: { query: async () => [], create: async (o) => { (safari?.tabs || []).push(o); return { id: 9 }; } },
      scripting: {
        getRegisteredContentScripts: async () => registered,
        registerContentScripts: async (l) => { registered.push(...l); },
        unregisterContentScripts: async ({ ids } = {}) => { registered = ids ? registered.filter((s) => !ids.includes(s.id)) : []; },
      },
    },
  });
  vm.runInContext(read('background/background.js'), context);
  const send = (m, sender) => new Promise((res) => { for (const f of listeners) f(structuredClone(m), sender, (r) => res(structuredClone(r))); });
  // change(): a change made elsewhere (the popup, the editor), heard as Chrome tells it.
  const change = (name, patch) => { const c = Object.fromEntries(Object.keys(patch).map((k) => [k, { oldValue: store[name][k], newValue: patch[k] }])); Object.assign(store[name], patch); fire(name, c); };
  return { store, identity, permissions, asked, send, hooks, change, registered: () => registered, install: () => { for (const f of listeners.installed) f(); } };
};
// What the page sends with its batch (planner/calexport.js consent), worked out from the worker's storage as it is now.
const D = require('../../extension/content/defaults.js');
const T = require('../../extension/planner/todo.js');
const X = require('../../extension/planner/calexport.js');
const consentOf = (w, who = SITE_SRC) => { const z = D.GZ_SANITIZE(w.store.sync); return X.consent(z, z.todo, w.store.local.gradescope, who); };
// Settings in a tab of its own: the top frame, which Drive's connect and disconnect now require (background.js driveEditor).
const EDITOR = { id: 'glaze', frameId: 0, url: 'chrome-extension://x/options.html#gcal' };
const PAGE = { id: 'glaze', tab: { id: 4 }, frameId: 0, url: 'https://school.instructure.com/courses/7' };
const SITE_SRC = 'https://school.instructure.com/3';
const settle = (ms = 30) => new Promise((res) => setTimeout(res, ms));

withMock('worker: only the editor connects; a page syncs only its own site\'s account; plans moved in Google reach Better To Do; Glaze off stops it', async (mock) => {
  const w = worker(mock);
  const sync = (more = {}) => w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w), ...more }, PAGE);
  assert.deepEqual(await sync(), { ok: false, error: 'off' }, 'not connected');
  assert.deepEqual(await sync({ whole: undefined }), { ok: false, error: 'sender' }, 'a batch that doesn\'t say whether it was read whole is refused');
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'connect' }, PAGE), { ok: false, error: 'sender' });
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'connect', tz: 'America/New_York' }, EDITOR), { ok: true });
  await settle();
  const cal = w.store.local.gcal.cal;
  assert.ok(mock.calendars.has(cal));
  assert.equal(w.store.local.gcal.owner, 'student@example.edu');
  const reg = structuredClone(w.registered().find((s) => s.id === 'gz-gcal'));
  assert.deepEqual([reg.js, reg.matches, reg.excludeMatches], [['planner/page/gcal.js'], ['https://*.instructure.com/*', 'https://*.blackboard.com/ultra', 'https://*.blackboard.com/ultra/*'], ['https://canvadocs.instructure.com/*']]);
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR), { ok: false, error: 'connected' }, 'one calendar per connection');
  assert.deepEqual(await sync({ src: 'https://other.instructure.com/3' }), { ok: false, error: 'sender' });
  assert.deepEqual(await sync({ src: SITE_SRC, from: 'soon' }), { ok: false, error: 'sender' });
  // The plans the page's events carry are the ones Better To Do holds (a page's plan that isn't there any more is skipped).
  const key = `todo:${SITE_SRC}`;
  w.store.local[key] = { tasks: [], items: { 'assignment:1': { on: '2026-10-17', sessions: [{ at: NOW + DAY, min: 50 }] } } };
  assert.deepEqual(await sync(), { ok: true, wrote: 5, more: false });
  assert.equal(mock.live(cal).length, 5);
  assert.ok(w.store.local.gcal.last[SITE_SRC] > 0 && w.store.local.gcal.error === '');
  assert.equal(Object.keys(w.store.local.gcalSync.map).length, 5);
  // The student moves the "do on" day in Google Calendar: Better To Do's plan follows, through the broker.
  const on = mock.live(cal).find((x) => x.summary === 'Do: Lab 1').id;
  mock.edit(cal, on, { start: { date: '2026-10-21' }, end: { date: '2026-10-22' } });
  assert.equal((await sync()).ok, true);
  assert.equal(w.store.local[key].items['assignment:1'].on, '2026-10-21');
  // Glaze turned off: nothing is written.
  w.store.sync.enabled = false;
  assert.deepEqual(await sync(), { ok: false, error: 'off' });
  assert.ok(w.asked.every((u) => u.startsWith('https://www.googleapis.com/') || u.startsWith('https://oauth2.googleapis.com/')));
});

withMock('worker: disconnect deletes the calendar when asked, clears Chrome\'s tokens and every trace here, revokes nothing; a run under way keeps nothing', async (mock) => {
  const w = worker(mock);
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const cal = w.store.local.gcal.cal;
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'disconnect', drop: true }, PAGE), { ok: false, error: 'sender' });
  mock.fail(3, 503); // a run in backoff when Disconnect comes
  const running = w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE);
  while (!mock.log.some(([m, p]) => m === 'GET' && p.includes('/events'))) await settle(1);
  const bye = await w.send({ type: 'glaze:gcal', op: 'disconnect', drop: true }, EDITOR);
  assert.deepEqual(await running, { ok: false, error: 'stopped' });
  assert.deepEqual(bye, { ok: true });
  await settle();
  assert.ok(!mock.calendars.has(cal));
  assert.deepEqual(mock.revoked, []);
  assert.equal(w.identity.cleared, 1);
  assert.ok(!('gcal' in w.store.local) && !('gcalSync' in w.store.local));
  assert.ok(!w.registered().some((s) => s.id === 'gz-gcal'));
  // A calendar that can't be deleted: nothing changes, and the student can try again or keep it.
  mock.tokens.add('tok-1');
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  mock.fail(5, 500);
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'disconnect', drop: true }, EDITOR), { ok: false, error: 'busy' });
  assert.ok(w.store.local.gcal?.cal);
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'disconnect' }, EDITOR), { ok: true });
  assert.deepEqual(mock.revoked, []);
  assert.equal(mock.calendars.size, 1, 'kept, as chosen');
});

withMock('worker: Calendar\'s disconnect while Drive is connected through Chrome drops only Calendar\'s state: Chrome\'s cache and identity stay', async (mock) => {
  const w = worker(mock, { drive: true }); // Drive in this build, connected through Chrome's own client as Calendar is
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const cal = w.store.local.gcal.cal;
  w.store.local.google = { email: 'student@school.edu', flow: 'chrome', at: NOW }; // Drive connected (background/google.js)
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'disconnect', drop: true }, EDITOR), { ok: true });
  assert.ok(!mock.calendars.has(cal), 'the calendar still goes, as chosen');
  assert.deepEqual([mock.revoked, w.identity.cleared, w.identity.removed], [[], 0, []]);
  assert.ok(!('gcal' in w.store.local) && !('gcalSync' in w.store.local));
  assert.deepEqual(w.store.local.google, { email: 'student@school.edu', flow: 'chrome', at: NOW }, 'Drive\'s record stays');
});

withMock('worker: Calendar\'s and Drive\'s Disconnects at once, in either order: the last one gives identity back, once', async (mock) => {
  for (const first of ['gcal', 'google']) {
    const w = worker(mock, { drive: true });
    mock.tokens.add('tok-1');
    await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
    let removed = 0;
    w.permissions.remove = async () => { removed++; return true; };
    w.store.local.google = { email: 'student@school.edu', sub: '1', flow: 'web', at: NOW }; // Drive connected too
    const cal = () => w.send({ type: 'glaze:gcal', op: 'disconnect' }, EDITOR), drive = () => w.send({ type: 'glaze:google', op: 'disconnect' }, EDITOR);
    const [c, d] = first === 'gcal' ? await Promise.all([cal(), drive()]) : (([x, y]) => [y, x])(await Promise.all([drive(), cal()]));
    assert.deepEqual([c, d], [{ ok: true }, { ok: true }]);
    assert.equal(removed, 1, `${first} first`);
    assert.deepEqual(mock.revoked, []);
    assert.ok(!('gcal' in w.store.local) && !('google' in w.store.local));
  }
});

test('Calendar releases identity before replying so Settings cannot remove a later Drive connection permission', async () => {
  const w = worker({ api: G.API }, { local: { gcal: { gen: 'g', cal: 'calendar', last: {} } } });
  w.identity.getAuthToken = async () => { throw new Error('signed out'); };
  let permissionHeld = true, close, removed = 0;
  w.permissions.remove = async () => { removed++; permissionHeld = false; return true; };
  const nodes = {
    '#gcal-bye': { returnValue: 'ok', addEventListener: (_, f) => { close = f; } },
    '#gcal-drop': { checked: false }, '#gcal-connect': { focus() {} },
  };
  const source = read('settings/options.js');
  const start = source.indexOf("$('#gcal-bye').addEventListener('close'");
  const end = source.indexOf('chrome.storage.onChanged.addListener', start);
  vm.runInNewContext(source.slice(start, end), {
    $: (s) => nodes[s], chrome: { permissions: w.permissions }, t: (s) => s, hint() {}, gcalRender() {},
    gcalOp: async (m) => {
      const result = await w.send({ type: 'glaze:gcal', ...m }, EDITOR);
      // A queued Drive Connect completes before the reply reaches Settings.
      permissionHeld = true;
      w.store.local.google = { email: 'student@school.edu', sub: '1', flow: 'chrome', at: NOW };
      return result;
    },
  });
  await close();
  assert.equal(removed, 1, 'the worker releases the old permission');
  assert.equal(permissionHeld, true, 'the old Calendar reply must not remove Drive\'s new permission');
});

test('Settings\' Calendar sign-in asks Chrome for Calendar\'s scope only', () => {
  const src = read('settings/options.js');
  const sign = src.slice(src.indexOf('const gcalSignIn = async (fresh) => {'), src.indexOf('// Only a person\'s click or key, while the page has their activation'));
  assert.match(sign, /GZ_GCAL_AUTH\.token\(\{ interactive: true, scopes: \[GZ_GCAL\.SCOPE\] \}\)/);
  assert.match(sign, /const scope = GZ_GCAL\.SCOPE;/);
  assert.doesNotMatch(sign, /getManifest\(\)\.oauth2/);
});

test('Settings leaves Calendar identity cleanup to the worker grant queue', () => {
  const src = read('settings/options.js');
  const bye = src.slice(src.indexOf("$('#gcal-bye').addEventListener('close'"), src.indexOf("chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.gcal)"));
  assert.doesNotMatch(bye, /permissions\.remove/);
});

// ---- the build-time switch (planner/gcal.js ON): on in the repo and the Chrome package since 4.0.1 ----
test('switch off (a build that leaves it out): no settings section, no sync, no page script, even with a connection left', async () => {
  assert.equal(G.ON, true, 'planner/gcal.js ON is on since 4.0.1');
  // The section is hidden in the page itself, and only the switch shows it; the editor loads the switch.
  assert.match(read('options.html'), /<div class="group" id="gcal" hidden>/);
  assert.match(read('options.html'), /<script src="planner\/gcal\.js"><\/script>[\s\S]*<script src="core\/i18n-boot\.js" data-then="settings\/options\.js /);
  const js = read('settings/options.js');
  const gate = js.indexOf('if (GZ_GCAL.ON) {');
  assert.ok(gate > 0 && js.indexOf("$('#gcal').hidden = false") > gate && js.indexOf("type: 'glaze:gcal'") > gate, 'everything for it sits behind the switch');
  assert.ok(!/gcal|Google Calendar/i.test(read('navigation/page/palette.js')), 'no palette entry');
  const mock = await M.start();
  try {
    const w = worker(mock, { on: false, local: { gcal: { gen: 'g', cal: 'c_1@group.calendar.google.com', last: {} }, canvas: [] } });
    for (const [m, sender] of [[{ op: 'connect' }, EDITOR], [{ op: 'disconnect' }, EDITOR], [{ op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true }, PAGE]]) {
      assert.deepEqual(await w.send({ type: 'glaze:gcal', ...m }, sender), { ok: false, error: 'off' }, m.op);
    }
    w.install();
    await settle();
    assert.ok(!w.registered().some((s) => s.id === 'gz-gcal'), 'planner/page/gcal.js never registered');
    const on = worker(mock, { local: { gcal: { gen: 'g', cal: 'c_1@group.calendar.google.com', last: {} }, canvas: [], ultra: ['https://bb.school.edu'] } });
    on.install();
    await settle();
    assert.ok(on.registered().some((s) => s.id === 'gz-gcal'), 'and with the switch on, the same install registers it');
    assert.ok(['https://bb.school.edu/ultra', 'https://bb.school.edu/ultra/*'].every((p) => on.registered().find((s) => s.id === 'gz-gcal').matches.includes(p)), 'an approved Ultra site\'s pages too');
    assert.deepEqual([w.asked, mock.log], [[], []], 'no request at all');
  } finally { await mock.stop(); }
});

// ---- review (Codex, W13): each failed before its fix ----
const eventWrites = (mock) => mock.log.filter(([m, p]) => m !== 'GET' && p.includes('/events'));
const holdToken = (w) => { let open; w.identity.hold = new Promise((r) => { open = r; }); return () => { w.identity.hold = null; open(); }; };
const until = async (f) => { for (let i = 0; i < 500 && !f(); i++) await settle(2); assert.ok(f(), 'timed out'); };

withMock('review: a plan deleted in Google stays deleted, in the same run and from a page that read the plan before', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  const data = T.clean({ tasks: [], items: { 'assignment:1': { on: '2026-10-17', sessions: [{ at: NOW + DAY, min: 50 }] } } });
  const opts = { plans: async (x) => { for (const ed of G.still(data, x)) T.edit(data, ed); return true; }, mine: async () => T.clean(data) };
  await run(e, cal, st, EVENTS, opts);
  const id = (summary) => mock.live(cal).find((x) => x.summary === summary).id;
  const on = id('Do: Lab 1'), focus = id('Focus: Lab 1');
  mock.del(cal, on);
  mock.del(cal, focus);
  // EVENTS still has both plans: what a page read before the deletion came back.
  await run(e, cal, st, EVENTS, opts);
  assert.deepEqual(T.clean(data).items, {}, 'the plans are cleared here');
  await run(e, cal, st, EVENTS, opts);
  assert.deepEqual([mock.calendars.get(cal).events.get(on).status, mock.calendars.get(cal).events.get(focus).status], ['cancelled', 'cancelled'], 'and not recreated');
  // Planned again here, it goes back.
  T.edit(data, ['on', 'assignment:1', '2026-10-17']);
  await run(e, cal, st, EVENTS, opts);
  assert.equal(mock.calendars.get(cal).events.get(on).status, 'confirmed');
});

withMock('review: Glaze turned off while the token is awaited: the run stops and writes nothing', async (mock) => {
  const w = worker(mock);
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const open = holdToken(w);
  const n = w.identity.asked;
  const running = w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE);
  await until(() => w.identity.asked > n);
  w.store.sync.enabled = false;
  open();
  assert.deepEqual(await running, { ok: false, error: 'stopped' });
  assert.deepEqual(eventWrites(mock), []);
  assert.ok(!mock.log.some(([, p]) => p.includes('/events')), 'not even a read');
  assert.ok(!w.store.local.gcal.last[SITE_SRC], 'nor its own state');
});

withMock('review: syncs in flight and queued when Disconnect comes stop, and nothing is written after', async (mock) => {
  const w = worker(mock);
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const cal = w.store.local.gcal.cal;
  const open = holdToken(w);
  const n = w.identity.asked;
  const sync = () => w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE);
  const a = sync();
  await until(() => w.identity.asked > n);
  const b = sync();
  await settle();
  const bye = w.send({ type: 'glaze:gcal', op: 'disconnect' }, EDITOR);
  open();
  assert.deepEqual([await a, await b], [{ ok: false, error: 'stopped' }, { ok: false, error: 'stopped' }]);
  assert.deepEqual(await bye, { ok: true });
  assert.deepEqual(eventWrites(mock), []);
  assert.equal(mock.live(cal).length, 0);
  assert.ok(!('gcal' in w.store.local) && !('gcalSync' in w.store.local));
});

withMock('review: a plan change that can\'t be written here isn\'t taken as done: the next run tries again, and Google keeps the move', async (mock) => {
  const key = `todo:${SITE_SRC}`;
  let full = false;
  const w = worker(mock, { local: { [key]: { tasks: [], items: { 'assignment:1': { on: '2026-10-17' } } } }, failSet: (v) => full && key in v });
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const cal = w.store.local.gcal.cal;
  const sync = () => w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE);
  assert.equal((await sync()).ok, true);
  const on = mock.live(cal).find((x) => x.summary === 'Do: Lab 1').id;
  mock.edit(cal, on, { start: { date: '2026-10-21' }, end: { date: '2026-10-22' } });
  const cursor = w.store.local.gcalSync.sync;
  full = true;
  assert.deepEqual(await sync(), { ok: false, error: 'local' });
  assert.equal(w.store.local[key].items['assignment:1'].on, '2026-10-17');
  assert.equal(w.store.local.gcalSync.sync, cursor, 'the cursor stays where it was');
  assert.equal(mock.calendars.get(cal).events.get(on).start.date, '2026-10-21');
  full = false;
  assert.equal((await sync()).ok, true);
  assert.equal(w.store.local[key].items['assignment:1'].on, '2026-10-21', 'the move lands here on the next run');
  assert.equal(mock.calendars.get(cal).events.get(on).start.date, '2026-10-21', 'and is never written over from here');
});

// The page's own compose (planner/page/calexport.js, as planner/page/gcal.js calls it), reading the same storage as the worker.
const composer = (store) => {
  const get = (area) => (keys, cb) => { const all = structuredClone(store[area]); cb(keys === null ? all : Object.fromEntries([keys].flat().filter((k) => k in all).map((k) => [k, all[k]]))); };
  const planner = [{ plannable_type: 'assignment', plannable_id: '1', course_id: '7', context_name: 'Biology', plannable: { title: 'Lab 1' }, plannable_date: '2026-10-20T03:59:00Z', html_url: '/courses/7/assignments/1' }];
  const c = vm.createContext({
    TextEncoder, URL, Date: class extends Date { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } },
    location: { origin: 'https://school.instructure.com', host: 'school.instructure.com' },
    chrome: { runtime: {}, storage: { sync: { get: get('sync') }, local: { get: get('local') } } },
    fetch: async (url) => ({ ok: true, headers: { get: () => null }, text: async () => JSON.stringify(url.includes('start_date=2026-10-15') ? planner : []) }),
    GZ_CTX: { t: (k, v = {}) => k.replace(/\{(\w+)\}/g, (_, x) => v[x]), need: async () => {}, settings: () => D.GZ_SANITIZE(store.sync),
      profile: async () => ({ id: '3', time_zone: 'America/New_York' }), canvasCourses: async () => [{ id: '7', name: 'Biology' }] },
  });
  vm.runInContext('globalThis.globalThis = this; Date.UTC = Object.getPrototypeOf(Date).UTC; Date.parse = Object.getPrototypeOf(Date).parse;', c);
  for (const f of ['core/color.js', 'looks/fonts.js', 'looks/surfaces.js', 'content/defaults.js', 'planner/todo.js', 'planner/ics.js', 'planner/calexport.js', 'planner/gradescope.js', 'planner/classes.js', 'planner/page/calexport.js']) vm.runInContext(read(f), c);
  return () => c.GZ_CAL_UI.compose(null, () => true);
};

withMock('review (P1): the Gradescope answer taken back while the token is awaited: the batch composed under it is never sent', async (mock) => {
  const ACCT = 'a'.repeat(24);
  const gradescope = {
    acct: { id: ACCT, name: 'Sam' }, map: { 11: { to: 'canvas:https://school.instructure.com/7', name: 'BIO' } },
    courses: { 11: { at: NOW, bad: 0, rows: [{ id: '55', title: 'HW 3', due: Date.parse('2026-10-20T03:59:00Z'), late: null, sub: false, graded: false, score: null, points: 10, lateSub: false }] } },
    bind: { [SITE_SRC]: { id: ACCT, show: true } },
  };
  const w = worker(mock, { local: { gradescope }, sync: { version: 2, enabled: true, enhance: { gradescope: true } } });
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const cal = w.store.local.gcal.cal;
  const compose = composer(w.store);
  const send = (c) => w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: c.events, from: c.from, first: c.first, whole: true, consent: c.consent }, PAGE);
  const c = await compose();
  assert.ok(c.events.some((e) => e.summary === 'HW 3') && await c.recheck(), 'composed and rechecked while the answer was yes');
  const open = holdToken(w);
  const n = w.identity.asked;
  const running = send(c);
  await until(() => w.identity.asked > n);
  w.store.local.gradescope.bind[SITE_SRC].show = false; // "Not here", as planner/gradescope.js keeps it
  open();
  assert.deepEqual(await running, { ok: false, error: 'stopped' });
  assert.deepEqual(eventWrites(mock), [], 'neither HW 3 nor anything else from that batch');
  // The page's next batch is composed without it, and goes.
  const next = await compose();
  assert.ok(!next.events.some((e) => e.summary === 'HW 3'));
  assert.equal((await send(next)).ok, true);
  assert.deepEqual(mock.live(cal).map((e) => e.summary), ['Lab 1']);
});

// Blackboard Ultra pages are a source too (B2): the page composes from Ultra's due items (courses/ultra.js page.due, as
// content-ultra.js gives them: links whole, on the site), and the worker takes the batch only from an Ultra page of that
// account's own site.
const ULTRA = 'https://bb.example.edu', ULTRA_SRC = `${ULTRA}/_900_1`;
const ultraComposer = (store) => {
  const get = (area) => (keys, cb) => { const all = structuredClone(store[area]); cb(keys === null ? all : Object.fromEntries([keys].flat().filter((k) => k in all).map((k) => [k, all[k]]))); };
  const items = [{ type: 'assignment', id: '_603_1', cid: '_101_1', course: 'Biology', title: 'Lab 1', at: Date.parse('2026-10-20T03:59:00Z'), allDay: false, sub: null, ov: null,
    url: `${ULTRA}/ultra/redirect?redirectType=nautilus&courseId=_101_1&contentId=_1003_1` }];
  const asked = [];
  const c = vm.createContext({
    TextEncoder, URL, Date: class extends Date { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } },
    location: { origin: ULTRA, host: 'bb.example.edu' },
    chrome: { runtime: {}, storage: { sync: { get: get('sync') }, local: { get: get('local') } } },
    fetch: async () => { throw new Error('an Ultra page asks courses/ultra.js, never Canvas'); },
    GZ_ULTRA: { page: { due: async (from, to) => { asked.push([from, to]); return { items: items.filter((i) => i.at >= from && i.at < to), complete: true }; } } },
    GZ_CTX: { site: 'ultra', t: (k, v = {}) => k.replace(/\{(\w+)\}/g, (_, x) => v[x]), need: async () => {}, settings: () => D.GZ_SANITIZE(store.sync),
      profile: async () => ({ id: '_900_1', time_zone: 'America/New_York' }), canvasCourses: async () => [{ id: '_101_1', name: 'Biology' }] },
  });
  vm.runInContext('globalThis.globalThis = this; Date.UTC = Object.getPrototypeOf(Date).UTC; Date.parse = Object.getPrototypeOf(Date).parse;', c);
  for (const f of ['core/color.js', 'looks/fonts.js', 'looks/surfaces.js', 'content/defaults.js', 'planner/todo.js', 'planner/ics.js', 'planner/calexport.js', 'planner/gradescope.js', 'planner/classes.js', 'planner/page/calexport.js']) vm.runInContext(read(f), c);
  return { compose: () => c.GZ_CAL_UI.compose(null, () => true), asked };
};

withMock('Ultra pages sync too: the page composes from Ultra\'s due items, and the worker takes it from an Ultra page of that account\'s site only', async (mock) => {
  const w = worker(mock);
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const cal = w.store.local.gcal.cal;
  const { compose, asked } = ultraComposer(w.store);
  const c = await compose();
  assert.ok(asked.length > 0);
  assert.deepEqual(JSON.parse(JSON.stringify(c.events.map((e) => [e.summary, e.url]))), [['Lab 1', `${ULTRA}/ultra/redirect?redirectType=nautilus&courseId=_101_1&contentId=_1003_1`]]);
  const page = { id: 'glaze', tab: { id: 5 }, frameId: 0, url: `${ULTRA}/ultra/course` };
  const send = (src, sender) => w.send({ type: 'glaze:gcal', op: 'sync', src, events: c.events, from: c.from, first: c.first, whole: true, consent: consentOf(w, src) }, sender);
  assert.deepEqual(await send(ULTRA_SRC, page), { ok: false, error: 'sender' }, 'a host Glaze has not found Ultra on');
  w.change('local', { ultra: [ULTRA] }); // as the worker keeps it once content-ultra.js says Glaze found Ultra there
  assert.deepEqual(await send('https://other.example.edu/_900_1', page), { ok: false, error: 'sender' }, "another site's account");
  assert.deepEqual(await send(ULTRA_SRC, { ...page, url: 'http://bb.example.edu/ultra/course' }), { ok: false, error: 'sender' }, 'not over https');
  assert.deepEqual(await send(ULTRA_SRC, { ...page, url: `${ULTRA}/webapps/login/` }), { ok: false, error: 'sender' }, 'not an Ultra page');
  assert.equal((await send(ULTRA_SRC, page)).ok, true);
  assert.deepEqual(mock.live(cal).map((e) => e.summary), ['Lab 1']);
  assert.ok(w.store.local.gcal.last[ULTRA_SRC] > 0);
  // The page side runs there too, by the site's part and its _N_N account (planner/page/gcal.js).
  assert.match(read('planner/page/gcal.js'), /ctx\.site !== 'canvas' && ctx\.site !== 'ultra'/);
});

// ---- Codex's fix verification (W13): a change while a guard's own read is on its way. Each failed before its fix. ----
withMock('review (P1, late await): Glaze turned off while the last read before an event POST is on its way: nothing is posted', async (mock) => {
  // The read right before the first POST: counted on a run with nothing changed, then the change lands during it.
  const lastRead = async (flip) => {
    const w = worker(mock);
    await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
    const cal = w.store.local.gcal.cal;
    const from = mock.log.length;
    const posted = () => mock.log.slice(from).some(([m, p]) => m === 'POST' && p.includes('/events'));
    const listed = () => mock.log.slice(from).some(([m, p]) => m === 'GET' && p.includes('/events'));
    let n = 0;
    w.hooks.read = async (name, keys) => {
      if (name !== 'local' || !keys.includes('gcal') || !listed() || posted()) return;
      if (++n === flip) w.change('sync', { enabled: false });
    };
    const r = await w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS.slice(0, 1), from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE);
    return { r, n, live: mock.live(cal).map((e) => e.summary), enabled: w.store.sync.enabled };
  };
  const dry = await lastRead(0);
  assert.deepEqual([dry.r.ok, dry.live], [true, ['Lab 1']], 'nothing changed: Lab 1 goes');
  assert.ok(dry.n >= 1);
  const got = await lastRead(dry.n);
  assert.deepEqual(got, { r: { ok: false, error: 'stopped' }, n: dry.n, live: [], enabled: false });
});

withMock('review (P1, late await): Glaze turned off while the broker reads Better To Do: the plan moved in Google is not applied', async (mock) => {
  const key = `todo:${SITE_SRC}`;
  const w = worker(mock, { local: { [key]: { tasks: [], items: { 'assignment:1': { on: '2026-10-17' } } } } });
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  const cal = w.store.local.gcal.cal;
  const sync = () => w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE);
  assert.equal((await sync()).ok, true);
  const on = mock.live(cal).find((x) => x.summary === 'Do: Lab 1').id;
  mock.edit(cal, on, { start: { date: '2026-10-21' }, end: { date: '2026-10-22' } });
  let armed = true;
  w.hooks.read = async (name, keys) => { if (armed && name === 'local' && keys.includes(key)) { armed = false; w.change('sync', { enabled: false }); } };
  const r = await sync();
  assert.equal(armed, false, 'the change landed during that read');
  assert.deepEqual({ r, enabled: w.store.sync.enabled, localOn: w.store.local[key].items['assignment:1'].on }, { r: { ok: false, error: 'stopped' }, enabled: false, localOn: '2026-10-17' });
  assert.equal(mock.calendars.get(cal).events.get(on).start.date, '2026-10-21', 'and Google keeps the move for when Glaze is back on');
});

// Codex B2 (finding 4): a batch the page couldn't read whole (Ultra's calendar cut short: whole: false) is no proof that
// what's missing from it is gone. Its future events stay; a whole batch later deletes them as before.
withMock('review (B2): a partial batch deletes nothing for being missing from it; a whole one does', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  await run(e, cal, st);
  assert.equal(mock.live(cal).length, 5);
  const some = EVENTS.slice(0, 1);
  await G.sync(e, cal, st, { src: SRC, events: some, from: FROM, first: FIRST, whole: false });
  assert.equal(mock.live(cal).length, 5, 'nothing deleted after a partial read');
  assert.ok(!mock.log.some(([m]) => m === 'DELETE'));
  await G.sync(e, cal, st, { src: SRC, events: some, from: FROM, first: FIRST, whole: true });
  assert.deepEqual(mock.live(cal).map((x) => x.summary), ['Lab 1']);
});

test('review (B2): the page tells the worker whether its batch was read whole, and the worker accepts only a yes or no', async () => {
  const sent = [];
  const run1 = (whole) => new Promise((done) => {
    const c = vm.createContext({
      window: {}, setTimeout: (f) => { if (sent.length) return; setTimeout(f, 0); }, clearTimeout,
      location: { origin: 'https://bb.example.edu' }, Date,
      chrome: {
        storage: { local: { get: async () => ({ gcal: { cal: 'c_1@group.calendar.google.com', last: {} } }) }, onChanged: { addListener() {} } },
        runtime: { id: 'glaze', sendMessage: async (m) => { sent.push(m); done(); return { ok: true }; } },
      },
      GZ_CTX: { site: 'ultra', on: () => true, settings: () => ({ enabled: true }), profile: async () => ({ id: '_900_1' }), need: async () => {} },
      GZ_CAL_UI: { compose: async () => ({ events: [], from: FROM, first: FIRST, consent: '[]', recheck: async () => true, ...(whole !== undefined && { whole }) }) },
    });
    c.window.top = c.window;
    c.globalThis = c;
    vm.runInContext(read('planner/page/gcal.js'), c);
  });
  await run1(false);
  await run1(true);
  await run1(undefined); // a Canvas page's compose has no whole: its reads are whole
  assert.deepEqual(sent.map((m) => [m.src, m.whole]), [['https://bb.example.edu/_900_1', false], ['https://bb.example.edu/_900_1', true], ['https://bb.example.edu/_900_1', true]]);
  assert.match(read('background/background.js'), /typeof m\.whole !== 'boolean'\) return \{ ok: false, error: 'sender' \}/); // an omitted flag is refused, never taken as whole
});

withMock('review (B2 residual): a batch that doesn\'t say it was read whole deletes nothing for being missing', async (mock) => {
  const e = env(mock);
  const { cal } = await G.connect(e);
  const st = G.fresh();
  await run(e, cal, st);
  assert.equal(mock.live(cal).length, 5);
  await G.sync(e, cal, st, { src: SRC, events: EVENTS.slice(0, 1), from: FROM, first: FIRST });
  assert.equal(mock.live(cal).length, 5, 'no flag: nothing deleted');
  assert.ok(!mock.log.some(([m]) => m === 'DELETE'));
});

withMock('worker: with Drive switched off in this build, Calendar\'s disconnect clears Chrome\'s cache and gives identity back, whatever Drive record is left', async (mock) => {
  const w = worker(mock); // Drive's build switch off (background/google.js ON)
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  let removed = 0;
  w.permissions.remove = async () => { removed++; return true; };
  w.store.local.google = { email: 'student@school.edu', sub: '1', flow: 'chrome', at: NOW }; // left by a build with Drive on
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'disconnect' }, EDITOR), { ok: true });
  assert.deepEqual([mock.revoked, w.identity.cleared, removed], [[], 1, 1]);
});

withMock('worker: Drive connected through the web client: Calendar\'s disconnect clears Chrome\'s cache, revokes nothing and leaves identity to Drive', async (mock) => {
  const w = worker(mock, { drive: true });
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  let removed = 0;
  w.permissions.remove = async () => { removed++; return true; };
  w.store.local.google = { email: 'student@school.edu', sub: '1', flow: 'web', at: NOW }; // Chrome's rare fallback (background/google.js)
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'disconnect' }, EDITOR), { ok: true });
  assert.deepEqual([mock.revoked, w.identity.cleared], [[], 1], 'Chrome\'s cache cleared: Drive\'s web sign-in doesn\'t use it');
  assert.equal(removed, 0, 'identity stays: Drive\'s web sign-in needs it');
  assert.deepEqual(w.store.local.google, { email: 'student@school.edu', sub: '1', flow: 'web', at: NOW }, 'Drive stays connected');
});

withMock('worker: Drive\'s disconnect through the web client leaves Calendar its identity, Chrome\'s cache and the grant', async (mock) => {
  const w = worker(mock, { drive: true });
  await w.send({ type: 'glaze:gcal', op: 'connect' }, EDITOR);
  let removed = 0;
  w.permissions.remove = async () => { removed++; return true; };
  w.store.local.google = { email: 'student@school.edu', sub: '1', flow: 'web', at: NOW };
  assert.deepEqual(await w.send({ type: 'glaze:google', op: 'disconnect' }, EDITOR), { ok: true });
  assert.equal(removed, 0, 'identity stays while Calendar is connected');
  assert.deepEqual([mock.revoked, w.identity.cleared], [[], 0], 'Calendar\'s grant and Chrome\'s cache untouched');
  assert.ok(!('google' in w.store.local) && w.store.local.gcal?.cal);
});

// ---- Safari: Calendar signs in through the Glaze app, with a grant of its own in the extension's handler ----
// The handler as a stand-in (safari/Glaze/Glaze Extension/GlazeGoogle.swift): Calendar's grant and Drive's, apart.
const handler = (mock) => {
  const h = { sent: [], tabs: [], grants: {}, pending: {}, answered: {}, minted: 0, opened: true };
  h.native = async (app, m) => {
    assert.equal(app, 'io.frostdev.Glaze');
    if (!String(m?.type).startsWith('google.')) return {}; // the Mac app's update check
    h.sent.push(JSON.parse(JSON.stringify(m))); // out of the worker's realm
    const f = m.feature || 'drive';
    if (m.type === 'google.status') return { ok: true, email: h.grants[f] ? 'student@example.edu' : null, sub: h.grants[f] ? 'S1' : null, pending: !!h.pending[f] };
    if (m.type === 'google.connect') { h.pending[f] = true; h.answered[f] = false; return { ok: true, pending: true, open: `io.frostdev.glaze-google://signin?state=s&for=${f}`, opened: h.opened }; }
    if (m.type === 'google.finish') {
      if (!h.pending[f]) return { ok: false, why: 'signin' };
      if (!h.answered[f]) return { ok: false, why: 'pending' };
      h.pending[f] = false; h.grants[f] = true;
      return { ok: true, email: 'student@example.edu', sub: 'S1' };
    }
    if (m.type === 'google.token') {
      if (!h.grants[f]) return { ok: false, why: 'signin' };
      const token = `tok-native-${++h.minted}`;
      mock.tokens.add(token);
      return { ok: true, token, expiresAt: Date.now() + 3599e3 };
    }
    if (m.type === 'google.drop') return { ok: true };
    if (m.type === 'google.disconnect') { const had = !!h.grants[f]; delete h.grants[f]; delete h.pending[f]; return { ok: true, had }; }
    throw new Error(m.type);
  };
  return h;
};
const SAFARI_EDITOR = { id: 'glaze', url: 'safari-web-extension://x/options.html#gcal' };

test('Safari: Calendar Disconnect must confirm native deletion, including with native sign-in switched off', async () => {
  const h = handler({ tokens: new Set() });
  const real = h.native;
  let fail = true;
  h.grants = { drive: true, calendar: true };
  h.native = (app, m) => m.type === 'google.disconnect' && fail ? Promise.reject(new Error('native host unavailable')) : real(app, m);
  const local = { gcal: { cal: 'c@group.calendar.google.com', gen: 'G' }, gcalSync: { gen: 'G' } };
  const w = worker({}, { safari: h, native: false, local });
  const bye = () => w.send({ type: 'glaze:gcal', op: 'disconnect', drop: false }, SAFARI_EDITOR);
  assert.deepEqual(await bye(), { ok: false, error: 'network' });
  assert.ok(local.gcal && local.gcalSync, 'the user can retry Disconnect');
  fail = false;
  assert.deepEqual(await bye(), { ok: true });
  assert.deepEqual(h.grants, { drive: true });
  assert.equal(local.gcal, undefined);
  assert.equal(local.gcalSync, undefined);
});

withMock('Safari: Connect signs in through the Glaze app with Calendar\'s own grant, makes the calendar with the handler\'s token, syncs, and Disconnect forgets only Calendar\'s grant', async (mock) => {
  const h = handler(mock), w = worker(mock, { safari: h });
  h.grants.drive = true; // Drive connected on this device already
  const op = (o, sender = SAFARI_EDITOR) => w.send({ type: 'glaze:gcal', ...o }, sender);
  assert.deepEqual(await op({ op: 'here' }, PAGE), { ok: false, error: 'sender' }, 'Settings only');
  assert.deepEqual(await op({ op: 'here' }), { ok: true, pending: false, signed: false });
  assert.deepEqual(await op({ op: 'signin' }), { ok: false, error: 'pending' });
  assert.deepEqual(await op({ op: 'here' }), { ok: true, pending: true, signed: false });
  h.answered.calendar = true;
  assert.deepEqual(await op({ op: 'finish' }), { ok: true });
  assert.deepEqual(h.sent.filter((m) => m.feature !== 'calendar'), [], 'every Calendar message names its feature');
  assert.deepEqual(h.tabs, [], 'the Mac handler opened the app itself');
  assert.deepEqual(await op({ op: 'connect', tz: 'America/New_York' }), { ok: true });
  const cal = w.store.local.gcal.cal;
  assert.ok(mock.calendars.has(cal));
  w.store.local[`todo:${SITE_SRC}`] = { tasks: [], items: { 'assignment:1': { on: '2026-10-17', sessions: [{ at: NOW + DAY, min: 50 }] } } };
  const sync = () => w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, { ...PAGE, url: 'https://school.instructure.com/courses/7' });
  assert.deepEqual(await sync(), { ok: true, wrote: 5, more: false });
  assert.equal(h.minted, 1, 'the run\'s requests share one held token');
  assert.deepEqual(await op({ op: 'disconnect', drop: false }), { ok: true });
  assert.deepEqual(h.sent.filter((m) => m.type === 'google.disconnect'), [{ type: 'google.disconnect', feature: 'calendar' }]);
  assert.deepEqual({ ...h.grants }, { drive: true }, 'Drive stays connected');
  assert.equal(w.store.local.gcal, undefined);
  assert.deepEqual(mock.revoked, [], 'nothing revoked');
  assert.equal(w.identity.asked, 0, 'no identity API in Safari');
});

withMock('Safari on iPhone and iPad: the sign-in opens in a tab the student taps; without the app group, or before Safari\'s sign-in is switched on, Calendar isn\'t offered', async (mock) => {
  const h = handler(mock);
  h.opened = false;
  const w = worker(mock, { safari: h });
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'signin' }, SAFARI_EDITOR), { ok: false, error: 'pending' });
  assert.deepEqual(JSON.parse(JSON.stringify(h.tabs)), [{ url: 'io.frostdev.glaze-google://signin?state=s&for=calendar' }]);
  const off = worker(mock, { safari: handler(mock), native: false });
  assert.deepEqual(await off.send({ type: 'glaze:gcal', op: 'here' }, SAFARI_EDITOR), { ok: false, error: 'browser' });
  assert.deepEqual(await off.send({ type: 'glaze:gcal', op: 'signin' }, SAFARI_EDITOR), { ok: false, error: 'browser' });
  const bare = handler(mock);
  bare.native = async () => ({ ok: false, why: 'setup' });
  assert.deepEqual(await worker(mock, { safari: bare }).send({ type: 'glaze:gcal', op: 'here' }, SAFARI_EDITOR), { ok: false, error: 'setup' });
  assert.deepEqual(await worker(mock).send({ type: 'glaze:gcal', op: 'here' }, EDITOR), { ok: false, error: 'browser' }, 'Chrome signs in its own way');
});

withMock('Safari: a grant Google took back stops the run with auth (Settings asks to sign in again); Google unreachable from the handler is busy', async (mock) => {
  const h = handler(mock), w = worker(mock, { safari: h });
  h.grants.calendar = true;
  assert.deepEqual(await w.send({ type: 'glaze:gcal', op: 'connect' }, SAFARI_EDITOR), { ok: true });
  const sync = () => w.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE);
  const real = h.native;
  h.native = async (app, m) => (m.type === 'google.token' ? { ok: false, why: 'network' } : real(app, m));
  // A fresh worker holds no token: it asks the handler.
  const w2 = worker(mock, { safari: h, local: w.store.local });
  assert.deepEqual(await w2.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE), { ok: false, error: 'busy' });
  h.native = async (app, m) => (m.type === 'google.token' ? { ok: false, why: 'revoked' } : real(app, m));
  const w3 = worker(mock, { safari: h, local: w.store.local });
  assert.deepEqual(await w3.send({ type: 'glaze:gcal', op: 'sync', src: SITE_SRC, events: EVENTS, from: FROM, first: FIRST, whole: true, consent: consentOf(w) }, PAGE), { ok: false, error: 'auth' });
  assert.equal(w3.store.local.gcal.error, 'auth');
  void sync;
});

test('Safari: the worker gives each run a time to stop writing by, well inside Safari\'s 30 s; Chrome\'s runs have none', () => {
  const src = read('background/background.js');
  const budget = Number(/const GCAL_SAFARI_RUN = (\d+)e3;/.exec(src)?.[1]);
  assert.ok(budget > 0 && budget <= 25, `${budget} s`);
  assert.match(src, /until: SAFARI \? Date\.now\(\) \+ GCAL_SAFARI_RUN : 0/);
});

test('the page asks again a minute later when Safari ended the worker before it answered, three times in a row at most', () => {
  const src = read('planner/page/gcal.js');
  assert.match(src, /const LOST = \/\^safari-web-extension:\/\.test\(chrome\.runtime\.getURL\?\.\(''\) \|\| ''\) \? 45e3 : 0;/);
  assert.match(src, /if \(!chrome\.runtime\?\.id \|\| \+\+lost > 3\) return;\n\s+next = 6e4; again = true;/);
});

test('Safari: a worker channel closed without a reply retries in a minute and ignores the last-run timestamp', async () => {
  const timers = new Map(), sent = [];
  let id = 0;
  const gcal = { cal: 'c', last: {} };
  const window = {}; window.top = window;
  vm.runInNewContext(read('planner/page/gcal.js'), {
    window, location: { origin: 'https://canvas.test' }, Date,
    setTimeout: (f, ms) => { timers.set(++id, { f, ms }); return id; }, clearTimeout: (n) => timers.delete(n),
    chrome: {
      runtime: { id: 'glaze', getURL: () => 'safari-web-extension://x/', sendMessage: async (m) => { sent.push(m); return undefined; } },
      storage: { local: { get: async () => ({ gcal }) }, onChanged: { addListener() {} } },
    },
    GZ_CTX: { site: 'canvas', on: () => true, settings: () => ({ enabled: true }), profile: async () => ({ id: 3 }), need: async () => {} },
    GZ_CAL_UI: { compose: async () => ({ events: [], recheck: async () => true }) },
  });
  const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
  await flush();
  assert.equal(sent.length, 1);
  gcal.last[SRC] = Date.now(); // The lost worker may have saved its timestamp before its channel closed.
  for (let n = 0; n < 3; n++) {
    assert.deepEqual([...timers.values()].map((t) => t.ms), [60000], 'the reply timeout is cleared and one retry is scheduled');
    const [key, timer] = [...timers][0]; timers.delete(key); timer.f(); await flush();
  }
  assert.equal(sent.length, 4);
  assert.deepEqual([...timers.values()].map((t) => t.ms), [15 * 60000], 'three rapid retries, then the normal interval');
});

// Settings' Calendar section (settings/options.js) in Safari, in a VM: the worker's answers scripted, every element a stub.
const calendarSettings = async ({ here = { ok: true, pending: false, signed: false }, answers = {}, gcal = null } = {}) => {
  const src = read('settings/options.js');
  const block = src.slice(src.indexOf('  if (GZ_GCAL.ON) {'), src.indexOf('  // ---- Google Drive (background/google.js'));
  const els = {}, sent = [], hints = [], asked = [];
  const el = (id) => (els[id] ||= { id, hidden: true, textContent: '', value: '', checked: false, listeners: {}, focus() {}, select() {}, setAttribute() {}, showModal() {},
    addEventListener(type, f) { (this.listeners[type] ||= []).push(f); } });
  const chrome = {
    runtime: { lastError: undefined, sendMessage: (m, reply) => { sent.push(structuredClone(m)); const r = m.op === 'here' ? here : (answers[m.op] || []).shift() || { ok: true }; setTimeout(() => reply(r), 0); } },
    storage: { local: { get: (k, cb) => setTimeout(() => cb({ gcal }), 0) }, onChanged: { addListener() {} } },
    permissions: { request: async (p) => { asked.push(p); return true; } },
  };
  vm.runInNewContext(block, {
    GZ_GCAL: { ON: true, SCOPE: G.SCOPE }, GZ_GCAL_AUTH: { token: async () => { asked.push('getAuthToken'); return 'x'; } }, chrome, $: el, $$: () => [],
    t: (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m)), hint: (text, bad = false) => hints.push([text, bad]), when: () => 'now',
    location: { protocol: 'safari-web-extension:' }, navigator: {}, Intl, Date,
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  await settle();
  return { els, sent, hints, asked, settle, click: async (id) => { for (const f of el(id).listeners.click) await f({ isTrusted: true }); await settle(); } };
};

test('Settings in Safari: Calendar\'s Connect signs in through the Glaze app, waits on finish, then makes the calendar; never Chrome\'s sign-in', async () => {
  const s = await calendarSettings({ answers: { signin: [{ ok: false, error: 'pending' }], finish: [{ ok: false, error: 'pending' }, { ok: true }], connect: [{ ok: true }] } });
  assert.deepEqual([s.els['#gcal-other'].hidden, s.els['#gcal-off'].hidden], [true, false], 'Connect shown, not the export note');
  await s.click('#gcal-connect');
  assert.deepEqual(s.sent.map((m) => m.op), ['here', 'signin', 'finish', 'finish', 'connect']);
  assert.deepEqual(s.asked, [], 'no identity permission, no getAuthToken');
  assert.deepEqual(s.hints, [['Connected.', false]]);
  const no = await calendarSettings({ answers: { signin: [{ ok: false, error: 'scope' }] } });
  await no.click('#gcal-connect');
  assert.deepEqual(no.hints, [["Glaze needs the calendar access on Google's screen. Connect again and leave it ticked.", true]]);
  assert.ok(!no.sent.some((m) => m.op === 'connect'), 'no calendar without the grant');
  // Back from the app to a new Settings: the sign-in finishes quietly, and Connect then makes the calendar without another.
  const back = await calendarSettings({ here: { ok: true, pending: true, signed: false }, answers: { finish: [{ ok: true }], connect: [{ ok: true }] } });
  await back.click('#gcal-connect');
  assert.deepEqual(back.sent.map((m) => m.op), ['here', 'finish', 'connect']);
  // Reconnect after Google refused the grant always signs in afresh.
  const again = await calendarSettings({ here: { ok: true, pending: false, signed: true }, gcal: { cal: 'c@group.calendar.google.com', error: 'auth', last: {} }, answers: { signin: [{ ok: true }], retry: [{ ok: true }] } });
  await again.click('#gcal-reconnect');
  assert.deepEqual(again.sent.map((m) => m.op), ['here', 'signin', 'retry']);
  // Not offered (the app group unreachable, or Safari's sign-in not switched on): the export note, nothing else.
  const off = await calendarSettings({ here: { ok: false, error: 'browser' } });
  assert.deepEqual([off.els['#gcal-other'].hidden, off.els['#gcal-off'].hidden, off.els['#gcal-on'].hidden], [false, true, true]);
});
