// Settings → About → Report a problem against the real worker: a school page open in another tab (a synthetic Canvas page
// served by routing) gives the layout tick its site; Review… shows the whole report; Send posts it to frostdev.io's
// endpoint (fulfilled here: the posted body's shape, Origin and the scrubbed log are checked); the reference shows with
// the GitHub link naming it; Delete sends the reference and its token; with the endpoint unreachable, Send says so and Save
// file still downloads the report. Shoots the review dialog. No network.
// NODE_PATH=<playwright> nice -n 10 node checks/diagnostics/report-check.js [shots folder]
const { chromium } = require('playwright');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const env = require('../../tools/dev/check-env.js');
const root = fs.realpathSync(process.env.EXT || path.join(__dirname, '../../extension'));
const lock = require('../../tools/dev/check-env.js').lockPath();
const shots = process.argv[2] ? path.resolve(process.argv[2]) : '';
const SCHOOL = 'https://glaze-check.instructure.com';
const API = 'https://frostdev.io/glaze/reports/api/';
const REF = 'gr_abcdefghijk2', TOKEN = `${'T'.repeat(40)}_-9`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let context, scratch, held = false, total = 0, failed = 0, page;
const check = async (name, test) => {
  total++;
  try { await test(); console.log(`ok ${name}`); }
  catch (e) { failed++; console.error(`FAIL ${name}: ${e.stack}`); if (shots) await page?.screenshot({ path: path.join(shots, `failed-${name}.png`), fullPage: true }).catch(() => {}); }
};
const until = async (what, f, timeout = 15000) => {
  for (const end = Date.now() + timeout; ;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(100);
  }
};

(async () => {
  try {
    while (!held) {
      try { fs.mkdirSync(lock); held = true; } catch (e) { if (e.code !== 'EEXIST') throw e; await pause(1000); }
    }
    fs.writeFileSync(path.join(lock, 'owner'), `${process.pid}\nreport-check\n`);
    if (shots) fs.mkdirSync(shots, { recursive: true });
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-report-'));
    const ext = require('../../tools/dev/check-env.js').staged(root, [], scratch);
    await require('../../tools/dev/wait-for-browser.js')();
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      ...require('../../tools/dev/check-env.js').chromeLaunch(), headless: true, viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, reducedMotion: 'reduce', acceptDownloads: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--disable-background-networking',
        '--proxy-server=http://127.0.0.1:0', '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-quic'],
    });
    env.noFirstRun(context);
    // The endpoint: 'up' answers as frostdev.io does, 'down' is unreachable.
    let endpoint = 'up';
    const posted = [];
    await context.route('**/*', async (r) => {
      const req = r.request(), url = new URL(req.url());
      if (url.protocol === 'chrome-extension:') return r.continue();
      if (url.origin === SCHOOL) {
        return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><head><title>Course</title></head><body><div id="application" class="ic-app"><header role="banner"><nav>Courses</nav></header><main id="content"><h1>Assignment one</h1><p>Organic Chemistry II</p></main></div></body></html>' });
      }
      if (req.url().startsWith(API)) {
        if (endpoint === 'down') return r.abort('connectionrefused');
        posted.push({ url: req.url(), method: req.method(), headers: await req.allHeaders(), body: req.postData() });
        return req.url().endsWith('/submit')
          ? r.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ok: true, ref: REF, token: TOKEN }) })
          : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      }
      return r.abort();
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const base = `chrome-extension://${new URL(worker.url()).host}`;
    const version = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')).version;

    // A school page in one tab, Settings in the next.
    const school = await context.newPage();
    await school.goto(`${SCHOOL}/courses/4412/assignments/9?module_item_id=77`, { waitUntil: 'domcontentloaded' });
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (e) => { errors.push(e.message); console.error(`[page error] ${e.message}`); });
    await page.goto(`${base}/options.html#about/glaze`, { waitUntil: 'domcontentloaded' });
    await page.locator('#report-summary').waitFor({ state: 'visible', timeout: 30000 });
    await env.installed(page);
    // Glaze's own log, with an email in it: the report must carry it scrubbed.
    await page.evaluate(() => chrome.storage.local.set({ 'diag:bg': { v: 1, entries: [{ t: Date.now() - 5000, l: 'error', c: 'background', m: 'sync failed for pat.student@example.edu' }] } }));

    await check('the school tab gives the layout tick its site', async () => {
      await until('the tick', () => page.locator('#report-page').isVisible());
      assert.equal(await page.locator('#report-outline-label').innerText(), 'Include the layout of glaze-check.instructure.com');
      assert.equal(await page.locator('#report-outline').isChecked(), false, 'off by default');
    });

    await check('Review… needs what went wrong, then shows the whole report', async () => {
      await page.locator('#report-review').click();
      await until('the ask', async () => /what went wrong/i.test(await page.locator('#report-status').innerText()));
      assert.equal(await page.locator('#report-dialog').evaluate((d) => d.open), false);
      await page.locator('#report-summary').fill('The grade calculator shows NaN on this assignment.');
      await page.locator('#report-contact').fill('reply@example.edu');
      await page.locator('#report-outline').check();
      await page.locator('#report-review').click();
      await until('the dialog', () => page.locator('#report-dialog').evaluate((d) => d.open));
      const sections = await page.locator('#report-body summary').allInnerTexts();
      for (const s of ['Glaze', 'Device', 'Permissions', 'School sites', 'Settings', 'Features', 'Storage', 'Background', 'This page']) assert.ok(sections.includes(s), `${s} in ${sections}`);
      assert.ok(sections.some((s) => /^Log \(\d+\)$/.test(s)), 'the log, counted');
      const text = await page.locator('#report-body').innerText();
      assert.match(text, /The grade calculator shows NaN/);
      assert.ok(!text.includes('pat.student@example.edu'), 'the log\'s email is scrubbed before review');
      await page.locator('#report-body details').filter({ hasText: 'This page' }).first().locator(':scope > summary').click();
      const pageText = await page.locator('#report-body details').filter({ hasText: 'This page' }).first().innerText();
      assert.match(pageText, /\/courses\/:id\/assignments\/:id/);
      if (shots) {
        await page.locator('#report-body details').filter({ hasText: 'Features' }).first().locator(':scope > summary').click();
        await pause(150);
        await page.screenshot({ path: path.join(shots, 'report-review.png') });
      }
    });

    await check('Send posts the report to frostdev.io from Glaze\'s origin, and the reference shows', async () => {
      await page.locator('#report-send').click();
      await until('the post', () => posted.length === 1);
      const [p] = posted;
      assert.equal(p.url, `${API}submit`);
      assert.equal(p.method, 'POST');
      assert.match(p.headers.origin, /^chrome-extension:\/\/[a-p]{32}$/);
      assert.match(p.headers['content-type'], /^application\/json/);
      assert.equal(p.headers.cookie, undefined);
      const r = JSON.parse(p.body);
      assert.equal(r.schema, 1);
      assert.equal(r.summary, 'The grade calculator shows NaN on this assignment.');
      assert.equal(r.contact, 'reply@example.edu');
      assert.equal(r.glaze.version, version);
      assert.equal(r.glaze.engine, 'chromium');
      assert.equal(r.glaze.channel, 'unpacked');
      assert.ok(Buffer.byteLength(p.body) <= 1 << 20);
      assert.equal(r.sections.page.lms, 'canvas');
      assert.equal(r.sections.page.origin, SCHOOL);
      assert.equal(r.sections.page.route, '/courses/:id/assignments/:id');
      assert.ok(Array.isArray(r.sections.page.outline), 'the ticked outline');
      assert.ok(!p.body.includes('Organic Chemistry') && !p.body.includes('Assignment one') && !p.body.includes('module_item_id'), 'no page text or query');
      assert.ok(r.sections.logs.some((e) => e.m === 'sync failed for [email]'));
      assert.ok(!p.body.includes('pat.student@example.edu'));
      await until('the reference', () => page.locator('#report-ref-row').isVisible());
      assert.equal(await page.locator('#report-ref').innerText(), REF);
      assert.equal(await page.locator('#report-dialog').evaluate((d) => d.open), false);
      assert.match(new URL(await page.locator('#report-link').getAttribute('href')).searchParams.get('body'), new RegExp(`- Report: ${REF}$`));
      const sent = await page.evaluate(async () => (await chrome.storage.local.get('diag:sent'))['diag:sent']);
      assert.deepEqual(sent.map((x) => [x.ref, x.token]), [[REF, TOKEN]]);
      assert.equal(await page.locator('#report-sent li').count(), 1);
    });

    await check('Delete sends the reference and its token, and forgets the report', async () => {
      await page.locator('#report-sent li button').click();
      await until('the delete', () => posted.length === 2);
      assert.equal(posted[1].url, `${API}delete`);
      assert.match(posted[1].headers.origin, /^chrome-extension:\/\//);
      assert.deepEqual(JSON.parse(posted[1].body), { ref: REF, token: TOKEN });
      await until('the list to empty', async () => (await page.locator('#report-sent li').count()) === 0);
      assert.deepEqual(await page.evaluate(async () => (await chrome.storage.local.get('diag:sent'))['diag:sent']), []);
      assert.equal(await page.locator('#report-ref-row').isVisible(), false);
    });

    await check('with frostdev.io unreachable, Send says so and Save file downloads the report', async () => {
      endpoint = 'down';
      await page.locator('#report-summary').fill('Offline report.');
      await page.locator('#report-review').click();
      await until('the dialog', () => page.locator('#report-dialog').evaluate((d) => d.open));
      await page.locator('#report-send').click();
      await until('the error', async () => (await page.locator('#report-error').innerText()) === 'Couldn’t reach frostdev.io.');
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#report-save').click()]);
      assert.match(download.suggestedFilename(), /^glaze-report-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/);
      const saved = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      assert.equal(saved.schema, 1);
      assert.equal(saved.summary, 'Offline report.');
      assert.ok(saved.sections.logs.length >= 1);
      await page.locator('#report-cancel').click();
      assert.equal(await page.locator('#report-dialog').evaluate((d) => d.open), false);
    });

    await check('no page errors', async () => { assert.deepEqual(errors, []); });
  } finally {
    await context?.close().catch(() => {});
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    if (held) fs.rmSync(lock, { recursive: true, force: true });
  }
  console.log(`${total - failed}/${total} problem report browser checks passed`);
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
