// The folder peek ("5 items · 0 done", enhance.previews) over Glaze's sidebar, in the real unpacked extension on the synthetic
// Ultra outline (test/fixtures/ultra-course.html) with the To Do widget docked. The pointer rests on a collapsed folder row; the
// peek, placed beside the row, lands over the sidebar's To Do card. Under the default Look and two glass/light Looks it has an
// opaque surface (computed background alpha 255 of 255), stands above everything of the sidebar's in stacking, and is on top at points
// inside the card (its pointer-events are lifted for the hit test: a peek takes no clicks). Evidence: one screenshot per Look.
// NODE_PATH=<playwright> nice -n 10 node checks/courses/ultra-folder-peek-check.js [evidence directory]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const env = require('../../tools/dev/check-env.js'), root = path.resolve(process.env.EXT || path.join(__dirname, '../../extension'));
const ext = require('../../tools/dev/check-env.js').staged(root, ['https://bb.school.test/*']);
const G = require(path.join(ext, 'content/defaults.js'));
const site = 'https://bb.school.test', uid = '_42_1';
const fx = (f) => fs.readFileSync(path.join(__dirname, '../../test/fixtures', f), 'utf8');
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'glaze-folder-peek'));
const id = [...crypto.createHash('sha256').update(ext).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const results = [], errors = [];
const check = (v, label) => { assert.ok(v, label); results.push(label); console.log(`ok ${label}`); };
const until = async (fn, label, ms = 15000) => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 80))) {
    if (await fn()) return;
    if (Date.now() > end) throw Error(`${label} timed out`);
  }
};

// The peek as the student sees it: its surface, its z-order against the sidebar, and what is on top inside the To Do card.
const MEASURE = () => {
  const peek = document.getElementById('gz-peek'), card = document.querySelector('[data-gz-sidebar-host] .gz-w'), host = document.querySelector('[data-gz-sidebar-host]');
  if (!peek || !card || !host) return { missing: [!peek && 'peek', !card && 'card', !host && 'sidebar'].filter(Boolean).join() };
  // A colour's alpha, whatever syntax the browser answers in: drawn on a clear 1×1 canvas and read back (0-255).
  const alpha = (c) => { const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); g.fillStyle = c; g.fillRect(0, 0, 1, 1); return g.getImageData(0, 0, 1, 1).data[3]; };
  const cs = getComputedStyle(peek), r = peek.getBoundingClientRect(), c = card.getBoundingClientRect();
  const over = { l: Math.max(r.left, c.left), t: Math.max(r.top, c.top), r: Math.min(r.right, c.right), b: Math.min(r.bottom, c.bottom) };
  const w = over.r - over.l, h = over.b - over.t;
  let sidebarZ = 0;
  for (let e = card; e && e !== document.documentElement; e = e.parentElement) { const z = parseInt(getComputedStyle(e).zIndex, 10); if (Number.isFinite(z)) sidebarZ = Math.max(sidebarZ, z); }
  const points = w > 0 && h > 0 ? [[0.1, 0.1], [0.9, 0.1], [0.5, 0.5], [0.1, 0.9], [0.9, 0.9]].map(([x, y]) => [over.l + w * x, over.t + h * y]) : [];
  peek.style.pointerEvents = 'auto';
  const hits = points.map(([x, y]) => peek.contains(document.elementFromPoint(x, y)));
  peek.style.removeProperty('pointer-events');
  return { alpha: alpha(cs.backgroundColor), color: cs.backgroundColor, z: parseInt(cs.zIndex, 10), sidebarZ, bodyChild: peek.parentElement === document.body, overlap: [Math.round(w), Math.round(h)], hits, running: peek.getAnimations().length };
};

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-folder-peek-'));
  fs.mkdirSync(out, { recursive: true });
  let ctx;
  try {
    await require('../../tools/dev/wait-for-browser.js')();
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), { ...require('../../tools/dev/check-env.js').chromeLaunch(), headless: true, viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce',
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking'] });
    env.noFirstRun(ctx);
    ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
    const json = (route, body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.protocol === 'chrome-extension:') return route.continue();
      if (route.request().method() !== 'GET') return route.abort();
      if (u.origin === site && u.pathname.startsWith('/ultra')) return route.fulfill({ contentType: 'text/html', body: fx('ultra-course.html') });
      if (u.origin === site && u.pathname.endsWith('/users/me')) return json(route, { id: uid });
      if (u.origin === site && /\/contents\/[^/]+\/children$/.test(u.pathname)) return route.fulfill({ contentType: 'application/json', body: fx('ultra-children.json') });
      if (u.origin === site && u.pathname.includes('/learn/api/')) return json(route, { results: [] });
      if (u.hostname === 'cdn.school.test') return route.fulfill({ contentType: 'text/css', body: '' });
      return route.abort();
    });
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await env.installed(worker);
    const opts = await ctx.newPage();
    await opts.goto(`chrome-extension://${id}/options.html`);
    for (const [name, look] of [['default', null], ['Aurora Night', 'Aurora Night'], ['Library', 'Library']]) {
      const base = { ...G.GZ_DEFAULTS, navbar: { ...G.GZ_DEFAULTS.navbar, on: true, tabs: false, rail: 'icons' },
        enhance: Object.fromEntries(Object.keys(G.GZ_DEFAULTS.enhance).map((k) => [k, ['sidebar', 'notes', 'widgets', 'todo', 'previews'].includes(k)])) };
      const L = look && G.GZ_LOOKS.find((l) => l.name === look);
      assert.ok(!look || L, `${look} is one of Glaze's Looks`);
      const settings = { ...base, ...(L ? G.GZ_LOOK_APPLY(base, L) : {}), motion: { ...base.motion, level: 'off' } };
      await opts.evaluate(async ({ settings, site, uid }) => {
        await chrome.storage.sync.clear(); await chrome.storage.local.clear(); await chrome.storage.session.clear();
        await chrome.storage.sync.set(settings);
        await chrome.storage.local.set({ ultra: [site], [`sidebar:ultra:${site}/${uid}`]: { v: 1, rev: 1, mig: 1, open: true, dock: [{ id: 'todo' }], dest: { todo: 'dock' } } });
      }, { settings, site, uid });
      await env.ultraReady(opts);
      const page = await ctx.newPage();
      await page.goto(`${site}/ultra/courses/_101_1/outline`);
      await page.locator('#folder-title-_8130_1').waitFor();
      await until(() => page.evaluate(() => !!document.querySelector('[data-gz-sidebar-host] .gz-w')), `${name}: the To Do card is drawn in the sidebar`);
      await page.locator('[data-content-id="_8130_1"]').hover();
      await until(() => page.evaluate(() => !!document.getElementById('gz-peek')), `${name}: the peek opens on the resting pointer`);
      await until(() => page.evaluate(() => document.getElementById('gz-peek').getAnimations().length === 0), `${name}: the peek is at rest`);
      const m = await page.evaluate(MEASURE);
      console.log(name, JSON.stringify(m));
      await page.screenshot({ path: path.join(out, `peek-${name.toLowerCase().replace(/\W+/g, '-')}.png`) });
      check(!m.missing && m.overlap[0] > 40 && m.overlap[1] > 40, `${name}: the peek lands over the sidebar's To Do card (${m.missing || m.overlap.join('×')} px shared)`);
      check(m.alpha === 255, `${name}: the peek's surface is opaque (background ${m.color}, alpha ${m.alpha}/255)`);
      check(m.bodyChild && m.z > m.sidebarZ, `${name}: the peek stands above the sidebar in stacking (z-index ${m.z}, the sidebar's highest ${m.sidebarZ})`);
      check(m.hits.length === 5 && m.hits.every(Boolean), `${name}: the peek is on top at every point it shares with the card (${m.hits.join()})`);
      await page.close();
    }
    check(errors.length === 0, `no page errors (${errors.join('; ')})`);
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ passed: true, checks: results }, null, 2) + '\n');
    console.log(JSON.stringify({ checks: results.length }));
  } finally {
    await ctx?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'failure.txt'), `${e.stack}\n`); process.exitCode = 1; });
