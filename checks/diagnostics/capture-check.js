// Glaze's own error log (diagnostics/capture.js), headless, in Chromium with the real extension and a synthetic Canvas course page,
// no outside network. What Glaze's isolated world logs or throws there (a script of Glaze's own, run by the worker through
// chrome.scripting) lands in that page's diag:p:<id>, scrubbed; what the worker logs or throws lands in diag:bg; what the page's
// own world logs or throws does not land anywhere. The page answers glaze:diag-flush. Chromium never fires unhandledrejection in an
// isolated world (a listener there of the probe's own heard nothing, 2026-12-03), so a page's rejections are checked in the worker.
// NODE_PATH=<installed playwright> nice node checks/diagnostics/capture-check.js [evidence directory]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const env = require('../../tools/dev/check-env.js');
const site = 'https://school.instructure.com';
const ext = require('../../tools/dev/check-env.js').staged(process.env.EXT || path.join(__dirname, '../../extension'), []);
// A script of Glaze's own (a new file in the staged copy, never the source) for the worker to run in the page's isolated world.
fs.writeFileSync(path.join(ext, 'diag-probe.js'), `console.warn('diag probe warn', 'jane.doe@school.edu', '${site}/x?token=s3cret');
setTimeout(() => { throw new Error('diag probe isolated'); });
`);
const fixture = (f) => fs.readFileSync(path.join(__dirname, '../../test/fixtures', f), 'utf8');
const id = [...crypto.createHash('sha256').update(ext).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-diag-capture-'));
const out = process.argv[2];
const until = async (fn, what, ms = 15000) => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    const v = await fn().catch(() => false);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
};
const results = [];
const check = (value, message) => { assert.ok(value, message); results.push(message); console.log(`ok ${message}`); };
let stored = {};
(async () => {
  let ctx;
  try {
    await require('../../tools/dev/wait-for-browser.js')();
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      ...require('../../tools/dev/check-env.js').chromeLaunch(), headless: true, viewport: { width: 1280, height: 860 },
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking'],
    });
    env.noFirstRun(ctx);
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.protocol === 'chrome-extension:') return route.continue();
      if (u.origin === site && u.pathname === '/courses/12') return route.fulfill({ contentType: 'text/html', body: fixture('canvas-course-home.html') });
      if (u.origin === site && u.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: '[]' });
      if (u.origin === site) return route.fulfill({ contentType: 'text/css', body: '' });
      return route.abort();
    });
    const opts = await ctx.newPage();
    await opts.goto(`chrome-extension://${id}/options.html`);
    await env.installed(opts);
    const worker = ctx.serviceWorkers().find((w) => w.url().startsWith(`chrome-extension://${id}/`)) || await ctx.waitForEvent('serviceworker');
    const diag = () => opts.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('diag:')));
    });
    check(Object.keys(await diag()).length === 0, 'a new profile keeps no log');

    const page = await ctx.newPage();
    await page.goto(`${site}/courses/12?session=abc#top`);
    await until(() => page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href.endsWith('/content/canvas.css'))), 'Glaze themes the Canvas page');
    // The page's own world: never Glaze's.
    await page.evaluate(() => { console.error('diag probe page console'); setTimeout(() => { throw new Error('diag probe page world'); }); Promise.reject(new Error('diag probe page rejection')); });
    // Glaze's isolated world, and the worker.
    const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/*` }))[0].id, site);
    await worker.evaluate((t) => chrome.scripting.executeScript({ target: { tabId: t }, files: ['diag-probe.js'] }), tab);
    await worker.evaluate(() => { console.error('diag probe worker console'); setTimeout(() => { throw new Error('diag probe worker throw'); }); Promise.reject(new Error('diag probe worker rejection')); });
    const flush = () => worker.evaluate((t) => chrome.tabs.sendMessage(t, { type: 'glaze:diag-flush' }), tab);
    check((await flush())?.ok === true, 'the page answers glaze:diag-flush with { ok: true }');
    // Each pass asks the page to write what it has, so its uncaught error and rejection are in once they have happened.
    stored = await until(async () => {
      await flush();
      const d = stored = await diag(), p = Object.keys(d).find((k) => k.startsWith('diag:p:'));
      const bg = d['diag:bg']?.entries || [];
      return p && d[p].entries.length >= 2 && bg.some((e) => /worker throw/.test(e.m)) && bg.some((e) => /worker rejection/.test(e.m)) && d;
    }, 'both logs in storage');
    const [key] = Object.keys(stored).filter((k) => k.startsWith('diag:p:'));
    const rec = stored[key], text = JSON.stringify(rec);
    check(/^diag:p:[a-z2-7]{12}$/.test(key) && Object.keys(stored).filter((k) => k.startsWith('diag:p:')).length === 1, `one record for the page (${key})`);
    check(rec.v === 1 && rec.ctx === 'page:canvas' && rec.origin === site && rec.route === '/courses/:id', `named page:canvas, its origin and its route with ids replaced (${rec.ctx} ${rec.origin} ${rec.route})`);
    check(rec.entries.some((e) => e.l === 'warn' && /^diag probe warn \[email\] https:\/\/school\.instructure\.com\/x$/.test(e.m)), 'Glaze\'s console.warn is kept, scrubbed (no email, no query)');
    check(rec.entries.some((e) => e.l === 'error' && /diag probe isolated/.test(e.m) && /diag-probe\.js/.test(e.s || '')), 'an uncaught error thrown in Glaze\'s isolated world is kept with its stack');
    check(!/page world|page console|page rejection/.test(text), 'nothing from the page\'s own world');
    check(!/s3cret|jane\.doe/.test(JSON.stringify(stored)), 'no secret in storage');
    const bg = stored['diag:bg'].entries;
    check(bg.some((e) => e.c === 'background' && e.m === 'diag probe worker console'), 'the worker\'s console.error is kept in diag:bg');
    check(bg.some((e) => e.c === 'background' && /diag probe worker throw/.test(e.m)), 'an uncaught error in the worker is kept in diag:bg');
    check(bg.some((e) => e.m === 'Unhandled rejection: diag probe worker rejection'), 'an unhandled rejection in the worker is kept in diag:bg');
    console.log(JSON.stringify({ checks: results.length }, null, 2));
  } finally {
    await ctx?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'results.json'), `${JSON.stringify({ checks: results, stored }, null, 2)}\n`); }
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
