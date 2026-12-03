// The owner's course-tab case, read from a problem report alone (docs/diagnostics.md "Feature state and notices"). On the
// synthetic Ultra course (test/fixtures/ultra-course.html), four course tabs, in each a filter picked, a box ticked, a search
// typed or a form sent, then a fifth course: it opens, and if Glaze refused it instead, the report built as Settings builds
// it ('glaze:diag-report') names the refusal and each frame's reason. Then unsent text typed in four tabs: the fifth is
// refused and the report names the frames holding text. Each report is saved to the evidence folder.
// NODE_PATH=<playwright> nice -n 10 node checks/diagnostics/coursetabs-report-check.js [evidence folder]
const { chromium } = require('playwright');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const env = require('../../tools/dev/check-env.js');
const ext = require('../../tools/dev/check-env.js').staged(process.env.EXT || path.join(__dirname, '../../extension'), ['https://bb.school.test/*']);
const site = 'https://bb.school.test', uid = '_42_1';
const G = require(path.join(ext, 'content/defaults.js'));
const html = fs.readFileSync(path.join(__dirname, '../../test/fixtures/ultra-course.html'), 'utf8');
const id = [...crypto.createHash('sha256').update(ext).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-ctab-report-'));
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'glaze-ctab-report-evidence'));
const lock = require('../../tools/dev/check-env.js').lockPath();
const NOTICE = 'Close a course tab before opening another to keep your unsaved work.';
const COMPLAINT = "When swapping course tabs in Blackboard I get the message 'Close a course tab before opening another to keep your unsaved work' though I have no unfinished work.";
const cids = [101, 102, 103, 104, 105, 106].map((n) => `_${n}_1`);
let page, checks = 0, held = false;
const errors = [], failures = [];
const ok = (v, label) => { if (v) { console.log(`ok   ${label}`); checks++; } else { failures.push(label); console.error(`FAIL ${label}`); } return !!v; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (read, accepts, label, ms = 20000) => { let v; const end = Date.now() + ms; do { v = await read(); if (accepts(v)) return v; await pause(150); } while (Date.now() < end); throw Error(`${label} (last: ${JSON.stringify(v)})`); };

// The document on screen: the page, or the course frame over it.
const onScreen = () => page.evaluate(() => {
  const box = document.getElementById('gz-ctabs-frames');
  const f = [...document.querySelectorAll('#gz-ctabs-frames > iframe')].find((e) => box?.hasAttribute('data-on') && e.style.visibility !== 'hidden' && e.style.display !== 'none' && !e.inert);
  return f ? f.name : 'top';
});
// Whether the refusal shows in any of this tab's documents.
const noticeShown = () => page.evaluate((n) => {
  const frames = document.querySelectorAll('#gz-ctabs-frames[data-on] > iframe:not([inert])');
  const docs = [document, ...[...frames].filter((f) => f.checkVisibility({ visibilityProperty: true })).map((f) => f.contentDocument)];
  return docs.some((d) => d && [...d.querySelectorAll('#gz-ctabs-say, #gz-ctabs .gz-ctabs-note')]
    .some((el) => el.textContent === n && el.checkVisibility({ visibilityProperty: true })));
}, NOTICE);
const pick = async (cid) => {
  const end = Date.now() + 20000;
  for (;;) {
    const on = await onScreen();
    const root = on === 'top' ? page : page.frameLocator(`#gz-ctabs-frames > iframe[name="${on}"]`);
    try { await root.locator(`#gz-ctabs [data-course-id="${cid}"]`).first().click({ timeout: 1000 }); return; }
    catch (e) { if (Date.now() > end) throw e; }
  }
};
const frame = (cid) => page.frameLocator(`#gz-ctabs-frames > iframe[name="gz-ctab:${cid}"]`);
// Controls of a course page, added to a frame's own document; everything the check does with them is a real press or key.
const controls = (cid) => frame(cid).locator('body').evaluate((body) => {
  const box = document.createElement('form');
  box.id = 'probe';
  box.innerHTML = '<select id="probe-filter" size="3"><option value="all" selected>All</option><option value="w1">Week 1</option><option value="w2">Week 2</option></select>'
    + '<label><input id="probe-tick" type="checkbox"> Show hidden</label><input id="probe-search" type="search" aria-label="Search content">'
    + '<input id="probe-name" name="title" type="text" aria-label="Title"><textarea id="probe-text" aria-label="Notes"></textarea><button id="probe-send">Save</button>';
  // A real POST answered with 204 leaves the submitted controls in this document.
  box.method = 'post';
  box.action = location.origin + '/probe-save';
  box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483646;background:#fff;padding:4px;display:flex;gap:4px';
  body.append(box);
});
const report = async (opts, name) => {
  const c = await opts.evaluate(() => chrome.runtime.sendMessage({ type: 'glaze:diag-report', op: 'context' }));
  const r = await opts.evaluate((m) => chrome.runtime.sendMessage({ type: 'glaze:diag-report', ...m }), { op: 'build', summary: COMPLAINT, contact: '', outline: false, tab: c?.tab ?? null, origin: c?.page?.origin, env: {} });
  if (!r?.ok) throw Error(`no report: ${JSON.stringify({ c, r })}`);
  fs.writeFileSync(path.join(out, name), JSON.stringify(r.report, null, 2));
  return r.report;
};
const notices = (r, since = 0) => (r.sections.logs || []).filter((e) => e.l === 'warn' && e.t >= since && e.m.startsWith(`notice: ${NOTICE}`));
// What the refusal held, logged beside the notice (the notice itself keeps only its rule).
const refusals = (r, since = 0) => (r.sections.logs || []).filter((e) => e.l === 'warn' && e.t >= since && e.m.startsWith('coursetabs: refused ('));
const states = (r) => r.sections.page?.state?.coursetabs;
(async () => {
  let ctx;
  try {
    const deadline = Date.now() + 20 * 60 * 1000;
    while (!held) {
      try { fs.mkdirSync(lock); held = true; }
      catch (e) {
        if (e.code !== 'EEXIST') throw e;
        if (Date.now() >= deadline) throw Error(`timed out waiting for ${lock}`);
        await pause(1000);
      }
    }
    fs.writeFileSync(path.join(lock, 'owner'), `${process.pid}\ncoursetabs-report-check\n`);
    fs.mkdirSync(out, { recursive: true });
    await require('../../tools/dev/wait-for-browser.js')();
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      ...require('../../tools/dev/check-env.js').chromeLaunch(), headless: true, viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce',
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking', '--renderer-process-limit=1'],
    });
    env.noFirstRun(ctx);
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.protocol === 'chrome-extension:') return route.continue();
      if (u.origin === site && u.pathname === '/probe-save' && route.request().method() === 'POST') return route.fulfill({ status: 204 });
      if (u.origin === site && u.pathname.startsWith('/ultra')) return route.fulfill({ contentType: 'text/html', body: html });
      if (u.origin === site && u.pathname.endsWith('/users/me')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: uid }), headers: { 'cache-control': 'no-store' } });
      if (u.origin === site && u.pathname.includes('/learn/api/')) return route.fulfill({ contentType: 'application/json', body: '{"results":[]}' });
      if (u.origin === 'https://cdn.school.test' && u.pathname.endsWith('.css')) return route.fulfill({ contentType: 'text/css', body: '' });
      return route.abort();
    });
    const opts = await ctx.newPage();
    await opts.goto(`chrome-extension://${id}/options.html`);
    await env.installed(opts);
    // Standby and kept Course Content off: each tab's frame is a fresh load of its course (ultra-standby-check.js covers those).
    const settings = { ...G.GZ_DEFAULTS, navbar: { ...G.GZ_DEFAULTS.navbar, on: false }, motion: { level: 'off' }, enhance: Object.fromEntries(Object.keys(G.GZ_DEFAULTS.enhance).map((k) => [k, k === 'tabs'])), tabs: { ...G.GZ_SANITIZE({}).tabs, ahead: false, keep: false } };
    await opts.evaluate(async ({ settings, site, uid, cids }) => {
      await chrome.storage.sync.clear(); await chrome.storage.sync.set(settings);
      await chrome.storage.local.set({ ultra: [site], [`ctabs:${site}:${uid}`]: { tabs: cids.map((cid, i) => ({ cid, name: `Synthetic course ${i + 1}`, path: `/ultra/courses/${cid}/outline`, top: 0, at: i, pin: false })) } });
    }, { settings, site, uid, cids });
    await env.ultraReady(opts);

    // Four tabs, each used as the student says, then a fifth course.
    const open4 = async (use) => {
      // A tab of its own each time: what one tab keeps (its frames, its session) never carries into the next.
      await page?.close();
      page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`${site}/ultra/courses/${cids[0]}/outline`);
      await page.locator(`#gz-ctabs [data-course-id="${cids[1]}"]`).waitFor();
      for (const [i, cid] of cids.slice(1, 5).entries()) {
        await pick(cid);
        await wait(onScreen, (n) => n === `gz-ctab:${cid}`, `${cid} on screen`);
        await frame(cid).locator('#gz-ctabs').first().waitFor();
        await controls(cid);
        await use(frame(cid), i);
      }
      await pick(cids[5]);
      return wait(async () => ({ refused: await noticeShown(), on: await onScreen() }), (s) => s.refused || s.on === `gz-ctab:${cids[5]}`, 'the fifth course opens or is refused');
    };
    const OWNER = ['a filter picked', 'a box ticked', 'a search typed', 'a form sent'];
    const owner = await open4(async (f, i) => {
      if (i === 0) {
        const select = f.locator('#probe-filter');
        await select.press('ArrowDown');
        ok(await select.inputValue() === 'w1', 'the student changed the filter');
      }
      else if (i === 1) await f.locator('#probe-tick').click();
      else if (i === 2) { await f.locator('#probe-search').click(); await page.keyboard.type('week 3'); }
      else { await f.locator('#probe-name').click(); await page.keyboard.type('Draft title'); await Promise.all([
        page.waitForResponse((r) => r.url() === site + '/probe-save' && r.status() === 204), page.keyboard.press('Enter'),
      ]); }
    });
    const a = await report(opts, 'owner-report.json');
    await page.screenshot({ path: path.join(out, 'owner.png') });
    const st = states(a);
    ok(st && Array.isArray(st.frames), 'the report carries the course tabs\' state');
    ok(st?.caps?.LIVE === 4, 'the state names the cap of live frames (4)');
    if (owner.refused) {
      ok(notices(a).some((e) => e.m === `notice: ${NOTICE} (room)`) && refusals(a).some((e) => /\(room: 4 of LIVE 4 frames/.test(e.m)), 'the report\'s log names the refusal and the rule that made it (room, 4 of 4)');
      const live = (st?.frames || []).filter((f) => f.role === 'live');
      for (const [i, cid] of cids.slice(1, 5).entries()) {
        const f = live.find((x) => x.cid === cid);
        ok(f?.dirty === true && !!(f.why || f.held), `the report says why ${cid} (${OWNER[i]}) counted as unsaved: ${JSON.stringify(f?.why || f?.held)}`);
      }
    }
    ok(!owner.refused && owner.on === `gz-ctab:${cids[5]}`, `a fifth course opens after ${OWNER.join(', ')} in four tabs`);
    ok(!owner.refused || notices(a).length > 0, 'a refusal shown is a refusal logged');
    if (!owner.refused) {
      ok(notices(a).length === 0, 'no refusal in the report\'s log');
      const live = (st?.frames || []).filter((f) => f.role === 'live');
      ok(live.length === 4 && cids.slice(2).every((cid) => live.some((f) => f.cid === cid && f.dirty === false)),
        'the four expected clean frames remain, including the fifth course that opened');
      // The least recently shown (the filter's) gave way; the others' edits stay, as kinds.
      const kinds = (cid) => (st?.frames || []).find((f) => f.cid === cid)?.edits?.map((w) => w.kind) || [];
      ok(!kinds(cids[1]).length && kinds(cids[2]).includes('checkbox') && kinds(cids[3]).includes('search') && kinds(cids[4]).includes('form'),
        `the report keeps what was done in the frames still open, as kinds (${JSON.stringify(cids.slice(1, 5).map(kinds))})`);
    }

    // Unsent text in four tabs: still refused, and the report says which frames hold it.
    const since = Date.now();
    const typed = await open4(async (f) => { await f.locator('#probe-text').click(); await page.keyboard.type('My answer, not sent yet'); });
    const b = await report(opts, 'typed-report.json');
    await page.screenshot({ path: path.join(out, 'typed.png') });
    ok(typed.refused && typed.on !== `gz-ctab:${cids[5]}`, 'with unsent text in four tabs a fifth course is refused');
    const tb = states(b);
    const hold = (tb?.frames || []).filter((f) => f.role === 'live' && f.dirty === true);
    ok(hold.length === 4 && cids.slice(1, 5).every((cid) => hold.some((f) => f.cid === cid && f.held?.some((h) => h.kind === 'textarea'))), `the report names the four frames holding text (${JSON.stringify(hold.map((f) => [f.cid, f.held || f.why]))})`);
    ok(refusals(b, since).some((e) => /\(room: 4 of LIVE 4 frames/.test(e.m) && cids.slice(1, 5).every((cid) => e.m.includes(cid))), 'the logged refusal lists the frames holding work');
    const text = JSON.stringify([a, b]);
    ok(!/My answer|Draft title|week 3|Synthetic course/.test(text), 'neither report holds the typed text or a course name');
    ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  } catch (e) { failures.push(e.message); console.error(e); }
  finally {
    await ctx?.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
    if (held) fs.rmSync(lock, { recursive: true, force: true });
  }
  console.log(`${failures.length ? 'FAILED' : 'passed'}; ${checks} checks, ${failures.length} failures; evidence in ${out}`);
  process.exitCode = failures.length ? 1 : 0;
})();
