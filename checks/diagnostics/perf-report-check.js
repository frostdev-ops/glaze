// A "Glaze is laggy" report, read from the report alone (docs/diagnostics.md): on the synthetic Ultra course
// (test/fixtures/ultra-course.html) wearing a 3D scene, with a course tab open over it, the report built as Settings builds
// it ('glaze:diag-report') carries the page's speed (navigation timing, element count, Glaze's own files by package path,
// long tasks and frames where Chromium has them), the course frame's, the scene's state, the GPU and the worker's start
// and wakes, and no course name. The report and a screenshot go to the evidence folder.
// NODE_PATH=<playwright> nice -n 10 node checks/diagnostics/perf-report-check.js [evidence folder]
const { chromium } = require('playwright');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const env = require('../../tools/dev/check-env.js');
const ext = require('../../tools/dev/check-env.js').staged(process.env.EXT || path.join(__dirname, '../../extension'), ['https://bb.school.test/*']);
const site = 'https://bb.school.test', uid = '_42_1';
const G = require(path.join(ext, 'content/defaults.js'));
const html = fs.readFileSync(path.join(__dirname, '../../test/fixtures/ultra-course.html'), 'utf8');
const id = [...crypto.createHash('sha256').update(ext).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-perf-report-'));
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'glaze-perf-report-evidence'));
const lock = require('../../tools/dev/check-env.js').lockPath();
let checks = 0, held = false;
const failures = [], errors = [];
const ok = (v, label) => { if (v) { console.log(`ok   ${label}`); checks++; } else { failures.push(label); console.error(`FAIL ${label}`); } return !!v; };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, label, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw Error(`timed out: ${label}`); await pause(150); } };
const num = (v) => Number.isFinite(v);
(async () => {
  let ctx;
  try {
    const deadline = Date.now() + 20 * 60 * 1000;
    while (!held) {
      try { fs.mkdirSync(lock); held = true; }
      catch (e) { if (e.code !== 'EEXIST') throw e; if (Date.now() >= deadline) throw Error(`timed out waiting for ${lock}`); await pause(1000); }
    }
    fs.writeFileSync(path.join(lock, 'owner'), `${process.pid}\nperf-report-check\n`);
    fs.mkdirSync(out, { recursive: true });
    await require('../../tools/dev/wait-for-browser.js')();
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      ...require('../../tools/dev/check-env.js').chromeLaunch(), headless: true, viewport: { width: 1280, height: 800 },
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking', '--renderer-process-limit=1', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    env.noFirstRun(ctx);
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.protocol === 'chrome-extension:') return route.continue();
      if (u.origin === site && u.pathname.startsWith('/ultra')) return route.fulfill({ contentType: 'text/html', body: html });
      if (u.origin === site && u.pathname.endsWith('/users/me')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: uid }), headers: { 'cache-control': 'no-store' } });
      if (u.origin === site && u.pathname.includes('/learn/api/')) return route.fulfill({ contentType: 'application/json', body: '{"results":[]}' });
      if (u.origin === 'https://cdn.school.test' && u.pathname.endsWith('.css')) return route.fulfill({ contentType: 'text/css', body: '' });
      return route.abort();
    });
    const opts = await ctx.newPage();
    await opts.goto(`chrome-extension://${id}/options.html`);
    await env.installed(opts);
    // The student's case: Hearthside's 3D scene, animating, with glass; course tabs on, each opened cold.
    const settings = { ...G.GZ_DEFAULTS, bg: { ...G.GZ_DEFAULTS.bg, kind: 'scene', scene: 'hearth', intensity: 60 }, navbar: { ...G.GZ_DEFAULTS.navbar, on: false },
      enhance: Object.fromEntries(Object.keys(G.GZ_DEFAULTS.enhance).map((k) => [k, k === 'tabs'])), tabs: { ...G.GZ_SANITIZE({}).tabs, ahead: false, keep: false } };
    await opts.evaluate(async ({ settings, site, uid }) => {
      await chrome.storage.sync.clear(); await chrome.storage.local.clear(); await chrome.storage.sync.set(settings);
      await chrome.storage.local.set({ ultra: [site], [`ctabs:${site}:${uid}`]: { tabs: [1, 2].map((i) => ({ cid: `_10${i}_1`, name: `Synthetic course ${i}`, path: `/ultra/courses/_10${i}_1/outline`, top: 0, at: i, pin: false })) } });
    }, { settings, site, uid });
    await env.ultraReady(opts);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${site}/ultra/courses/_101_1/outline`);
    await page.locator('#gz-ctabs [data-course-id="_102_1"]').waitFor();
    await until(() => page.evaluate(() => !!document.getElementById('gz-scene')), 'the page draws its scene');
    await page.locator('#gz-ctabs [data-course-id="_102_1"]').click();
    const frame = await until(() => Promise.resolve(page.frames().find((f) => f.name() === 'gz-ctab:_102_1')), 'the course frame');
    await frame.waitForSelector('#gz-ctabs');
    await pause(1500);
    await page.bringToFront();
    await page.screenshot({ path: path.join(out, 'page.png') });
    const c = await opts.evaluate(() => chrome.runtime.sendMessage({ type: 'glaze:diag-report', op: 'context' }));
    const at = Date.now();
    const r = await opts.evaluate((m) => chrome.runtime.sendMessage({ type: 'glaze:diag-report', ...m }), { op: 'build', summary: 'Glaze is laggy', contact: '', outline: false, tab: c?.tab ?? null, origin: c?.page?.origin, env: {} });
    const took = Date.now() - at;
    if (!r?.ok) throw Error(`no report: ${JSON.stringify({ c, r })}`);
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(r.report, null, 2));
    const s = r.report.sections, p = s.page?.perf, files = p?.glaze?.files || [];
    console.log(`report built in ${took} ms`);
    ok(s.page?.lms === 'ultra' && c?.tab, 'the report is about the course page');
    ok(typeof s.environment?.gpu?.renderer === 'string' && s.environment.gpu.renderer.length > 0, `the GPU the browser names: ${JSON.stringify(s.environment?.gpu)}`);
    ok(num(p?.nav?.ttfb) && num(p?.nav?.dcl) && num(p?.nav?.load), `navigation timing: ${JSON.stringify(p?.nav)}`);
    ok(p?.dom > 50, `the page's element count: ${p?.dom}`);
    // Chromium lists no extension's loads in a page's timeline, nor names its scripts in a long animation frame: the report
    // claims none rather than a zero, and the scene reports its own module import attempts.
    ok(p?.glaze === undefined || files.every((f) => /^[\w./-]+$/.test(f.path) && num(f.n) && num(f.ms)), `Glaze's own files by package path where listed: ${JSON.stringify(p?.glaze ?? 'none listed')}`);
    ok(p?.longtask && num(p.longtask.n) && p?.loaf && num(p.loaf.n) && p?.event && num(p.event.n), `Chromium's long tasks, long animation frames (script time by whose) and slow events summarized: ${JSON.stringify({ longtask: p?.longtask, loaf: p?.loaf, event: p?.event })}`);
    ok(p?.frames && (p.frames.hidden === true || p.frames.n > 0), `a second of frames, or hidden: ${JSON.stringify(p?.frames)}`);
    const scene = s.page?.state?.scene;
    ok(scene?.kind === 'scene' && scene.name === 'hearth' && scene.on === true && Number.isInteger(scene.imports) && scene.imports >= 1 && Array.isArray(scene.pending), `the scene's state: ${JSON.stringify(scene)}`);
    ok(scene && 'running' in scene && 'level' in scene && 'scale' in scene && num(scene.three), 'with the scene\'s own info (loop, guard level, scale, three.js\'s load time)');
    const framed = (s.page?.frameStates || []).filter((f) => f.perf);
    ok(framed.some(f => {
      const child = f.state?.scene;
      return child?.kind === 'scene' && (child.through || (child.on && child.imports >= 1));
    }), 'the course frame reports sharing the page background or drawing its own scene');
    ok(framed.length >= 1 && framed.every((f) => num(f.perf.dom)), `the course frame's speed: ${JSON.stringify(framed.map((f) => ({ frame: f.frame, dom: f.perf.dom, files: f.perf.glaze?.files?.map((x) => `${x.path}×${x.n}`), frames: f.perf.frames, scene: f.state?.scene })))}`);
    ok(num(s.background?.boot) && s.background?.wakes >= 1 && num(s.background?.uptime), `the worker's start ${s.background?.boot} ms, ${s.background?.wakes} wakes, up ${s.background?.uptime} ms`);
    const text = JSON.stringify(r.report);
    ok(!/Synthetic course|bb\.school\.test\/ultra\/courses|chrome-extension:\/\//.test(text), 'no course name, page address or extension address in the report');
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
