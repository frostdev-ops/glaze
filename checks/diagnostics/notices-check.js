// Notices on a school page (core/i18n.js GZ_I18N.notice, contract §4), headless, in Chromium with the real extension and a synthetic
// Canvas course page, no outside network. A page feature's message helper reaches GZ_I18N through globalThis in Glaze's isolated world
// (it may run where i18n.js isn't loaded); what it shows about a failure lands in the page's diag:p:<id> as its English template, the
// name it filled in left out.
// NODE_PATH=<installed playwright> nice node checks/diagnostics/notices-check.js [evidence directory]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const env = require('../../tools/dev/check-env.js');
const site = 'https://school.instructure.com';
const ext = require('../../tools/dev/check-env.js').staged(process.env.EXT || path.join(__dirname, '../../extension'), []);
const fixture = (f) => fs.readFileSync(path.join(__dirname, '../../test/fixtures', f), 'utf8');
const id = [...crypto.createHash('sha256').update(ext).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-diag-notices-'));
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
let entries = [];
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
    const page = await ctx.newPage();
    await page.goto(`${site}/courses/12`);
    await until(() => page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href.endsWith('/content/canvas.css'))), 'Glaze themes the Canvas page');
    const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/*` }))[0].id, site);
    const probe = await worker.evaluate(async (t) => {
      const [frame] = await chrome.scripting.executeScript({ target: { tabId: t, frameIds: [0] }, func: () => {
        globalThis.GZ_I18N?.notice?.(GZ_I18N.t('Not saved: {error}', { error: 'Jane Doe' }), 'write');
        return globalThis.GZ_DIAG?.entries().at(-1);
      } });
      return frame.result;
    }, tab);
    assert.ok(probe?.m?.startsWith('notice:'), 'the isolated top frame emitted a notice');
    entries = await until(async () => {
      await worker.evaluate((t) => chrome.tabs.sendMessage(t, { type: 'glaze:diag-flush' }, { frameId: 0 }), tab);
      const all = await opts.evaluate(async () => chrome.storage.local.get(null));
      const match = Object.entries(all).find(([key, rec]) =>
        key.startsWith('diag:p:') && rec?.ctx === 'page:canvas' && rec.origin === site && rec.route === '/courses/:id' &&
        rec.entries?.some((entry) => entry.t === probe.t && entry.m === probe.m && entry.c === probe.c));
      return match?.[1].entries;
    }, 'the notice in the page\'s log');
    const notices = entries.filter((e) => /^notice:/.test(e.m));
    check(notices.length === 1 && notices[0].l === 'warn' && notices[0].c === 'page:canvas', `one warn entry from page:canvas (${notices.length})`);
    check(notices[0].m === 'notice: Not saved: {error} (write)', `logged as its template with its reason (${notices[0].m})`);
    check(!/Jane/.test(JSON.stringify(entries)), 'the name it filled in stays out');
    console.log(JSON.stringify({ checks: results.length }, null, 2));
  } finally {
    await ctx?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'results.json'), `${JSON.stringify({ checks: results, entries }, null, 2)}\n`); }
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
