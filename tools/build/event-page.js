#!/usr/bin/env node
// The background as an event page, for Safari and Firefox (tools/build/package-firefox.sh): diagnostics/capture.js, the routes, core/i18n.js and
// background/event-page.js (GZ_LAZY and a strict importScripts), then every script background/background.js imports by name,
// in order and once, except a deferred group's (background/lazy-routes.js), then the worker itself. Safari's service worker
// can't start again late in a long session: restarted in a web process without its page, its importScripts go to the network
// process, which can't load the extension's files (-1002), until Safari quits (WebKit main a4740a5a,
// WebLoaderStrategy::tryLoadingUsingURLSchemeHandler); a background page loads its scripts through its own view.
// A script an import imports in turn must be imported by background.js too (test/firefox/background-imports.test.js).
//   node tools/build/event-page.js <manifest.json> <background.js> [--non-persistent]   rewrites the manifest in place
const fs = require('fs');
const path = require('path');
const ROUTES = require('../../extension/background/lazy-routes.js');

const SHIM = 'background/event-page.js', WORKER = 'background/background.js';
const HEAD = ['diagnostics/capture.js', 'background/lazy-routes.js', 'core/i18n.js', SHIM];
// Stages 3 and 4 (AI, agents, documents, Drive, sharing, planner, mods, media) leave the list too: the shim's gate holds
// each event a wake brings until the groups its route names have loaded. Off, the page loads them all and only stages 1–2
// wait for a hook.
const DEFER_GATED_GROUPS = true;
// The scripts the worker names in its importScripts calls, as paths from the package root.
const imports = (source) => [...String(source).matchAll(/importScripts\(([^)]*)\)/g)]
  .flatMap(([, args]) => [...args.matchAll(/'([^']+)'/g)].map(([, f]) => path.posix.join('background', f)));
// The worker's own top-level imports: what Chrome loads at every start, too.
const eager = (source) => imports(String(source).split('\n').filter((l) => l.startsWith('importScripts(')).join('\n'));
// What only deferred groups name: a file the worker imports at its top or in any group the page still loads stays.
const deferred = (source, { gated = DEFER_GATED_GROUPS } = {}) => {
  const filesOf = (g) => g.files.flatMap((f) => [f, ...(ROUTES.nested[f] || [])]);
  const out = (g) => g.stage <= 2 || gated;
  const kept = new Set([...HEAD, ...eager(source), ...Object.values(ROUTES.groups).filter((g) => !out(g)).flatMap(filesOf)]);
  return new Set(Object.values(ROUTES.groups).filter(out).flatMap(filesOf).filter((f) => !kept.has(f)));
};
const scripts = (source, o) => {
  const later = deferred(source, o);
  return [...new Set([...HEAD, ...imports(source).filter((f) => f !== WORKER && !later.has(f))]), WORKER];
};
const background = (source, { persistent, gated } = {}) => ({ scripts: scripts(source, { gated }), ...(persistent === false && { persistent: false }) });

if (require.main === module) {
  const [file, worker, flag] = process.argv.slice(2);
  if (!file || !worker || (flag && flag !== '--non-persistent')) {
    console.error('usage: node tools/build/event-page.js <manifest.json> <background.js> [--non-persistent]');
    process.exit(2);
  }
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  m.background = background(fs.readFileSync(worker, 'utf8'), { persistent: flag ? false : undefined });
  fs.writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`);
}

module.exports = { SHIM, WORKER, HEAD, DEFER_GATED_GROUPS, imports, eager, deferred, scripts, background };
