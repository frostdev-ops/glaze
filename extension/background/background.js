importScripts('../diagnostics/capture.js');
importScripts('../diagnostics/store.js');
importScripts('../courses/download.js', '../courses/seen.js', '../core/color.js', '../looks/fonts.js', '../looks/surfaces.js', '../content/defaults.js', '../looks/lookset.js', '../looks/history.js', '../courses/cards.js', '../navigation/nav.js', '../navigation/nav-items.js', '../navigation/navlayout.js', '../navigation/navbar.js', '../looks/motionx.js', '../looks/parts.js', '../navigation/nav-store.js', '../planner/todo.js', '../pet/petbrain.js', '../pet/pet.js', '../pet/petsprites.js', '../planner/remind.js', '../core/widgets.js', '../navigation/sidebar.js', '../looks/lookparts.js', '../sharing/share.js', '../looks/lookx.js', '../looks/looks.js', '../planner/gradescope.js', '../core/doctext.js', '../courses/folders.js', '../planner/notes.js', '../planner/calexport.js', '../planner/gcal.js', '../planner/gcal-auth.js', '../core/site.js', '../navigation/coursetabs.js');

importScripts('../pearson/notation.js','../pearson/native.js','../background/pearson.js');
importScripts('../pearson/embed.js', '../background/pearson-embed.js');

// Cache packaged broker scripts at install; parse them on first use rather than every worker wake.
const BROKER_FILES = {
  classes: ['../planner/classes.js'], syllabus: ['../planner/classes.js', '../planner/syllabus.js'],
  gpa: ['../planner/gradecalc.js'], whatif: ['../planner/gradecalc.js'], gpaterms: ['../planner/gradecalc.js', '../planner/gpa.js'],
  insights: ['../planner/gradecalc.js', '../planner/insights.js'], pet: ['../planner/gradecalc.js', '../planner/insights.js'], petSprites: ['../looks/media.js'], drafts: ['../writer/drafts.js'],
};
const brokerFiles = new Set();
const brokerIn = (name) => {
  for (const file of BROKER_FILES[name] || []) if (!brokerFiles.has(file)) { importScripts(file); brokerFiles.add(file); }
};
globalThis.addEventListener?.('install', () => importScripts('../planner/gradecalc.js', '../planner/gpa.js', '../planner/insights.js', '../planner/classes.js', '../planner/syllabus.js'));

// The storage broker: writes that must not race between tabs, sites and the editor run here, one at a time, in one
// queue. Page-origin locks wouldn't do: two schools' Canvas sites and the editor page share this storage. Each kind
// of write ('glaze:<name>') names who may ask for it and what it does, given { sync, local }; each area's get gives
// what is stored, and set and remove say whether they worked.
const keysOf = async (a) => (typeof chrome.storage[a].getKeys === 'function' ? chrome.storage[a].getKeys() : Object.keys(await chrome.storage[a].get(null)));
const brokerArea = (area) => ({
  get: (keys) => chrome.storage[area].get(keys),
  set: (patch) => chrome.storage[area].set(patch).then(() => true, () => false),
  remove: (keys) => chrome.storage[area].remove(keys).then(() => true, () => false),
});
// Who asks: Glaze's own editor page, or a content script in a tab on a Canvas site Glaze runs on.
const fromEditor = (s) => s.id === chrome.runtime.id && typeof s.url === 'string' && s.url.split(/[?#]/)[0] === chrome.runtime.getURL('options.html');
// Glaze's first screen (settings/welcome.html), in its own tab: it puts on a built-in Look or Glaze's own theme, and sets up
// Glaze's navigation (look, navbar and navbarItems, below).
const fromWelcome = (s) => s?.id === chrome.runtime.id && typeof s.url === 'string' && s.url.split(/[?#]/)[0] === chrome.runtime.getURL('settings/welcome.html')
  && (s.origin === undefined || ownOrigin(s.origin)) && Number.isInteger(s.tab?.id) && s.frameId === 0;
// The extension's origin, as a sender's origin gives it: Safari lowercases its UUID there (and in location.origin), while
// getURL keeps it uppercase. Chrome's and Firefox's ids are lowercase already.
const OWN_ORIGIN = chrome.runtime.getURL('').replace(/\/$/, '').toLowerCase();
const ownOrigin = (o) => typeof o === 'string' && o.toLowerCase() === OWN_ORIGIN;
// The sites Glaze runs on: is `u` on an LMS (`kind`: canvas, moodle or ultra) the student approved? Each LMS's own hosts
// (defaults.js GZ_BUILT_IN: *.instructure.com, *.moodlecloud.com, *.blackboard.com) are Glaze's from the start. Anywhere
// else, what a page looks like proves nothing (its markup is its own, and any site can serve an /ultra/ address): only the
// student's yes (settings/page/consent.js, 'glaze:consent') puts a site on its LMS's list in storage.local, `canvas` and
// `moodle` by `https://host/*`, `ultra` by origin. The lists are the approvals, so the sites on them before Glaze asked
// stay approved. Registration, the broker's page checks (fromCanvas, fromUltra, fromMoodle), mods and code on demand all
// ask here; Settings lists and removes them.
const siteKey = (kind, u) => (kind === 'ultra' ? u.origin : `${u.origin}/*`);
const granted = (pattern) => (async () => chrome.permissions.contains({ origins: [pattern] }))().catch(() => false);
// Whether the worker may fetch `url`: the manifest holds every site (Safari), or the browser holds its host (a required host,
// a grant for it, or the every-site grant). Anywhere else a fetch fails on CORS, so the features that go there ask the student
// first (Download all, Gradescope, Look media, mods' network hosts, a channel's relay) and the worker checks here before each.
const reachable = async (url) => {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (chrome.runtime.getManifest().host_permissions?.includes('<all_urls>')) return true;
  return /^https?:$/.test(u.protocol) && await granted(`${u.protocol}//${u.hostname}/*`);
};
const GZ_LOCAL_DEV = (kind, u) => u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(u.hostname) && /^(canvas|moodle)$/.test(kind);
// A local Canvas or Moodle (GZ_LOCAL_DEV) on a host Glaze holds: a scratch build's manifest entry, with or without
// its port, or the optional localhost / 127.0.0.1 grant. Never Safari's <all_urls>: no dev build.
const localHeld = async (u) => {
  const m = chrome.runtime.getManifest();
  for (const p of [`http://${u.hostname}/*`, ...(u.port ? [`${u.origin}/*`] : [])]) {
    if (m.host_permissions?.includes(p) || (m.optional_host_permissions?.includes(p) && await granted(p))) return true;
  }
  return false;
};
// Each kind's list (storage.local canvas, moodle, ultra), read once and kept until it changes: its change event, and the
// worker's own approve and forget as they write, drop it. A failed read isn't kept.
let siteLists = new Map(); // kind -> current storage read; replacement invalidates pending decisions
const dropSiteLists = () => { siteLists = new Map(); };
let siteWrite; // approve, forget and reset serialize their writes
const writeSiteLists = async (write) => {
  dropSiteLists();
  siteWrite = write;
  try { await write; } finally { siteWrite = null; }
};
const approved = async (kind, u) => {
  if (!/^https?:$/.test(u.protocol)) return false;
  if (GZ_LOCAL_DEV(kind, u)) return localHeld(u);
  if (u.protocol !== 'https:') return false;
  if (GZ_BUILT_IN(kind, u)) return true;
  for (;;) {
    if (siteWrite) { await siteWrite.catch(() => {}); continue; }
    const read = siteLists.get(kind) || chrome.storage.local.get(kind);
    siteLists.set(kind, read);
    try {
      const lists = await read;
      if (siteLists.get(kind) === read) return Array.isArray(lists[kind]) && lists[kind].includes(siteKey(kind, u));
    } catch {
      if (siteLists.get(kind) === read) siteLists.delete(kind);
      return false;
    }
  }
};
const canvasSite = (u) => approved('canvas', u);
const fromCanvas = async (s) => {
  if (s.id !== chrome.runtime.id || !s.tab) return null;
  let u;
  try { u = new URL(addressOf(s)); } catch { return null; }
  return /^https?:$/.test(u.protocol) && await canvasSite(u) ? u.origin : null;
};
// An Ultra page: a content script in a tab on an https address under /ultra (the manifest's Ultra match), on an Ultra site
// the student approved (approved: Blackboard's own hosts, or storage.local `ultra`), by its origin. The address alone isn't
// proof, as a school's own Canvas host isn't (fromCanvas).
// A sender's address. A course tab's frame (navigation/page/coursetabs.js) reports about:blank, the address of its first, empty
// document: its own origin, with its tab's page on that origin, stands in.
const addressOf = (s) => (s.frameId > 0 && s.url === 'about:blank' && /^(?:https:\/\/[^/]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)$/.test(s.origin || '') && s.tab?.url?.startsWith(`${s.origin}/`) ? s.tab.url : s.url);
const ultraAt = (s) => {
  if (s.id !== chrome.runtime.id || !s.tab) return null;
  try { const u = new URL(addressOf(s)); return u.protocol === 'https:' && /^\/ultra(\/|$)/.test(u.pathname) ? u.origin : null; } catch { return null; }
};
// A course tab's live frame (navigation/page/coursetabs.js) is an Ultra page of its own: a frame of a tab whose page is on the
// same Ultra site counts as that page.
const ultraPage = (s) => s.frameId === 0 || (s.frameId > 0 && !!ultraAt(s) && !!s.tab?.url?.startsWith(`${ultraAt(s)}/`));
const fromUltra = async (s) => {
  const o = ultraAt(s);
  return o && await approved('ultra', new URL(o)) ? o : null;
};
// A page of an approved Moodle, in any frame Glaze is in; its top frame (fromMoodle) may pin its navigation, through the
// same narrow broker edit as Ultra.
const moodleAt = async (s) => {
  if (s.id !== chrome.runtime.id || !s.tab) return null;
  let u;
  try { u = new URL(addressOf(s)); } catch { return null; }
  return await approved('moodle', u) ? u.origin : null;
};
const fromMoodle = (s) => (s.frameId === 0 ? moodleAt(s) : null);
// A page of any site Glaze runs on, in a frame Glaze is in (its top frame, a course tab's): what the student does there
// (the command palette's Look, rotation, opening Settings) and the code it loads. Never a tab where only content/detect.js runs.
// Which site's page asks, and its kind: what its patches to the shared seen keys may touch (BROKER.seen).
const seenSite = async (s) => {
  const ultra = ultraPage(s) && await fromUltra(s), canvas = !ultra && await fromCanvas(s), moodle = !ultra && !canvas && await moodleAt(s);
  return ultra ? { kind: 'ultra', origin: ultra } : canvas ? { kind: 'canvas', origin: canvas } : moodle ? { kind: 'moodle', origin: moodle } : null;
};
const lmsPage = async (s) => (await fromCanvas(s)) || (await fromUltra(s)) || (await moodleAt(s));
// Glaze's own pages: the popup, the editor and the frames it opens.
const fromGlaze = (s) => s.id === chrome.runtime.id && typeof s.url === 'string' && s.url.startsWith(chrome.runtime.getURL('')) && extensionOrigin(s);
// Gradescope (planner/gradescope.js), with Glaze on (enabled, the master switch) and enhance.gradescope on: its own pages (the
// top frame of a tab on www.gradescope.com: who's signed in, placings, what was read, the bar), a Canvas page (what it read
// for a Gradescope course placed with one of its own site's courses, and its own accounts' answer to "show it here?"),
// and the editor.
const switchOn = (k) => Promise.resolve().then(() => chrome.storage.sync.get(['enabled', 'enhance']))
  .then(async (raw) => { const { freshDefaults } = await chrome.storage.local.get('freshDefaults'); const s = GZ_SANITIZE(raw, freshDefaults?.fresh === true); return s.enabled && s.enhance[k]; }).catch(() => false);
const gradescopeOn = () => switchOn('gradescope');
// Pearson (pearson/*): any of its three switches, with Glaze on.
const PEARSON_SWITCHES = ['pearsonViewer', 'pearsonEmbed', 'pearsonMath'];
const pearsonOn = async () => (await Promise.all(PEARSON_SWITCHES.map(switchOn))).some(Boolean);
const fromGradescope = (s) => s.id === chrome.runtime.id && !!s.tab && s.frameId === 0 && typeof s.url === 'string' && s.url.startsWith(`${GZ_GRADESCOPE.HOST}/`);
const gradescopeFor = async (gid, s) => {
  const site = await fromCanvas(s), ultra = await fromUltra(s);
  const { gradescope } = await chrome.storage.local.get(GZ_GRADESCOPE.KEY);
  const to = GZ_GRADESCOPE.clean(gradescope).map[gid]?.to;
  return (site && to?.startsWith(`canvas:${site}/`)) || (ultra && to?.startsWith(`ultra:${ultra}/`)) ? to : null;
};
// Frames the worker trusts, by what for. Course tabs and Glaze's pages in an LMS tab are frames, so a plain "top frame"
// check refuses them:
// - 'settings': Settings in a tab of its own (the top frame), or the Settings frame of an LMS tab that claimed its one-use
//   ticket (glaze:settings-claim). Only the writes that hold no keys or grants ask: Sharing, Mods and Backup are gated in that
//   frame, and the worker keeps them to the editor's own tab.
// - 'papers': Documents (papers.html) in a tab of its own, or the Documents frame of an LMS tab whose document claimed its
//   one-use pass (glaze:papers). A document opened there loads in that frame as its next document, with a pass of its own.
// - 'download': a course page's top frame, or a course tab's frame of a page on its own site (courses/download.js).
// A claimed frame is remembered by its tab, frame and document in session storage as well (this worker sleeps while Settings
// stays open), until the tab closes: heard while some claim is held, else dropped by the next read of the live tabs
// (pruneTabs). Without a document id (some browsers), the frame in that tab is what is known.
const FRAMED = { settings: new Map(), papers: new Map() }; // what for -> tab id -> { frameId, documentId? }
const FRAMED_PAGE = { settings: 'options.html', papers: 'papers.html' };
// Safari wakes the background for every event of a type it listens to, from any tab on any site, and keeps every type the
// page held when it unloaded for good (WebKit never forgets one a torn-down page held). So an event page (Safari, Firefox,
// which has a document) never listens to a tabs.* or windows.* event: what those cleaned is checked at use. Chrome's
// worker listens only while some state needs it. tabWatch(event, f)(on) adds or removes f.
const EVENT_PAGE = typeof document !== 'undefined' || new URL(chrome.runtime.getURL('')).protocol === 'safari-web-extension:';
const tabWatch = (event, f) => {
  if (EVENT_PAGE) return () => {};
  let on = false;
  return (want) => {
    const e = chrome.tabs?.[event];
    if (!e || !want === !on) return;
    if (want) { e.addListener(f); on = true; } else if (e.removeListener) { e.removeListener(f); on = false; }
  };
};
const frameKey = (what, tab) => `${what}Frame:${tab}`;
const settingsFrameKey = (tab) => frameKey('settings', tab);
let settingsRestoreDone = !chrome.storage?.session;
const changedFrameKeys = new Set(); // claims made while the startup snapshot is outstanding
const settingsFramesLoaded = settingsRestoreDone ? Promise.resolve() : new Promise((resolve) => {
  const restored = [];
  const finish = () => {
    for (const [frames, tab, f] of restored) if (f.pending && frames.get(tab) === f) frames.delete(tab);
    settingsRestoreDone = true;
    changedFrameKeys.clear();
    clearTimeout(timer);
    framedWatched();
    resolve();
  };
  const timer = setTimeout(finish, 1500);
  Promise.resolve().then(() => chrome.storage.session.get(null)).then(async (all) => {
    if (settingsRestoreDone) return;
    for (const [k, saved] of Object.entries(all || {})) {
      const [, what, tab] = /^(settings|papers)Frame:(\d+)$/.exec(k) || [];
      if (!what || changedFrameKeys.has(k) || FRAMED[what].has(+tab) || !Number.isInteger(saved?.frameId) || saved.frameId <= 0
        || (saved.documentId !== undefined && typeof saved.documentId !== 'string')) continue;
      const f = { ...saved, pending: true };
      FRAMED[what].set(+tab, f);
      restored.push([FRAMED[what], +tab, f, k]);
    }
    if (restored.length) {
      framedWatched();
      const tabs = await chrome.tabs.query({});
      if (settingsRestoreDone) return;
      const live = new Set(tabs.map((t) => t.id)), gone = [];
      for (const [frames, tab, f, key] of restored) {
        if (frames.get(tab) !== f) continue;
        if (live.has(tab)) delete f.pending;
        else gone.push(key);
      }
      if (gone.length) chrome.storage.session.remove(gone).catch(() => {});
    }
    finish();
  }).catch(finish);
});
const framedWatch = tabWatch('onRemoved', (id) => {
  chrome.storage.session?.remove([`landed:${id}`, ...Object.keys(FRAMED).map((what) => frameKey(what, id))]).catch(() => {});
  for (const frames of Object.values(FRAMED)) frames.delete(id);
  framedWatched();
});
function framedWatched() { framedWatch(Object.values(FRAMED).some((frames) => frames.size > 0)); }
const claimFrame = async (s, what = 'settings') => {
  if (!Number.isInteger(s.frameId) || s.frameId <= 0 || !Number.isInteger(s.tab?.id)
    || (s.origin !== undefined && !ownOrigin(s.origin))) throw Error('sender');
  const frames = FRAMED[what], key = frameKey(what, s.tab.id);
  const f = { frameId: s.frameId, ...(s.documentId && { documentId: s.documentId }), pending: true };
  if (!settingsRestoreDone) changedFrameKeys.add(key);
  frames.set(s.tab.id, f);
  framedWatched();
  try {
    const { pending, ...saved } = f;
    await chrome.storage.session?.set({ [key]: saved });
    if (frames.get(s.tab.id) !== f) {
      if (!frames.has(s.tab.id)) await chrome.storage.session?.remove(key);
      throw Error('closed');
    }
    delete f.pending;
  } catch (e) {
    if (frames.get(s.tab.id) === f) {
      frames.delete(s.tab.id);
      framedWatched();
      // A failed overwrite may have left the former document's grant in storage.
      await chrome.storage.session?.remove(key);
    }
    throw e;
  }
  pruneTabs(s.tab.id).catch(() => {});
};
// Session keys of tabs that closed unheard (landings, claimed frames), with the claims in memory: only against a tab list
// that holds the tab asking, so a list the browser cut short prunes nothing.
const pruneTabs = async (own) => {
  const area = chrome.storage.session;
  if (!area) return;
  // Only entries that predate the tab snapshot can be absent from it.
  const keys = typeof area.getKeys === 'function' ? await area.getKeys() : Object.keys(await area.get(null) || {});
  const candidates = [];
  for (const key of keys) {
    const match = /^(landed|settingsFrame|papersFrame):(\d+)$/.exec(key);
    if (!match) continue;
    const tab = Number(match[2]), frames = FRAMED[match[1].replace(/Frame$/, '')], claim = frames?.get(tab);
    if (!claim?.pending) candidates.push({ key, tab, frames, claim });
  }
  const tabs = await chrome.tabs?.query?.({});
  if (!Array.isArray(tabs) || !tabs.some((t) => t.id === own)) return;
  const live = new Set(tabs.map((t) => t.id)), gone = [];
  for (const { key, tab, frames, claim } of candidates) {
    if (live.has(tab) || frames?.get(tab) !== claim) continue;
    frames?.delete(tab);
    gone.push(key);
  }
  framedWatched();
  if (gone.length) await area.remove(gone);
};
const trustedFrame = (s, purpose) => {
  if (purpose === 'download') return GZ_DOWNLOAD.sender(s, chrome.runtime.id);
  if (!Object.hasOwn(FRAMED, purpose)) return false;
  if (s.frameId === 0) return true;
  if (!Number.isInteger(s.frameId) || !Number.isInteger(s.tab?.id) || s.id !== chrome.runtime.id || typeof s.url !== 'string'
    || s.url.split(/[?#]/)[0] !== chrome.runtime.getURL(FRAMED_PAGE[purpose])) return false;
  if (s.origin !== undefined && !ownOrigin(s.origin)) return false; // when the browser says, it must be ours
  const f = FRAMED[purpose].get(s.tab.id);
  return !!f && !f.pending && f.frameId === s.frameId && f.documentId === s.documentId;
};
const BROKER = {
  // Look and parts writes share rotation's queue, including a palette that clears the previous Look's parts.
  look: {
    // A setting's key: GZ_DEFAULTS's, or one a library adds to GZ_SPEC after defaults.js (todo, widgets, remind, tabs),
    // which Reset everything sends with the rest.
    allow: async (m, s) => {
      if (!m.patch || typeof m.patch !== 'object' || Array.isArray(m.patch) || Object.keys(m.patch).some((k) => !Object.hasOwn(GZ_DEFAULTS, k) && !Object.hasOwn(GZ_SPEC, k) && k !== 'card')) return false;
      if (m.partKeys !== undefined && (!fromEditor(s) || !Array.isArray(m.partKeys) || !m.partKeys.length || new Set(m.partKeys).size !== m.partKeys.length || m.partKeys.some((k) => !['bg', 'anim', 'fx', 'cursor', 'pointer', 'type', 'nav', 'rules'].includes(k)))) return false;
      if (fromEditor(s) || (s.id === chrome.runtime.id && s.url?.split(/[?#]/)[0] === chrome.runtime.getURL('popup.html'))) return true;
      const theme = (keys) => m.parts === null && (m.look === undefined || GZ_LOOKS.some((L) => L.name === m.look)) && Object.keys(m.patch).every((k) => keys.includes(k));
      if (fromWelcome(s)) return theme(['version', 'colors', 'preset', 'auto', 'look', 'bg']);
      // A page (the command palette's Look): only one of a site Glaze runs on. It names a built-in Look for that Look's own
      // parts, or none.
      return theme(['version', 'colors', 'preset', 'auto', 'look', 'bg', 'card']) && !!await lmsPage(s);
    },
    run: async (m, area, sender) => {
      let parts = m.look !== undefined ? GZ_LOOK_PARTS(GZ_LOOKS.find((L) => L.name === m.look)) : m.parts == null ? null : GZ_XPARTS.bundle(m.parts);
      let patch = { ...m.patch };
      if (fromWelcome(sender)) {
        const s = GZ_SANITIZE(await area.sync.get(null));
        const L = m.look === undefined ? { colors: GZ_DEFAULTS.colors, palette: GZ_DEFAULTS.preset, look: {}, bg: {} } : GZ_LOOKS.find((l) => l.name === m.look);
        const { auto, ...rest } = GZ_LOOK_APPLY(s, L);
        patch = { version: 2, ...rest, ...(m.look !== undefined && { auto }) };
      }
      if (m.parts != null && (!parts || !GZ_XPARTS.same(parts, m.parts))) return { ok: false, error: 'bad' };
      // Builder edits merge in this queue, so another editor's background or motion parts survive.
      if (m.partKeys) {
        const current = await GZ_XPARTS.fromStored((await area.sync.get('lookX')).lookX, area.local);
        if (current === undefined) return { ok: false, error: 'unavailable' };
        const x = { ...current?.x };
        for (const key of m.partKeys) { if (parts?.x && Object.hasOwn(parts.x, key)) x[key] = parts.x[key]; else delete x[key]; }
        parts = { ...(Object.keys(x).length && { x }), ...(current?.m && { m: current.m }) };
        if (!Object.keys(parts).length) parts = null;
      }
      if (Object.hasOwn(patch, 'navbar')) patch.navbar = GZ_SANITIZE({ navbar: { ...(await area.sync.get('navbar')).navbar, ...patch.navbar } }).navbar;
      if (Object.hasOwn(patch, 'nav')) {
        const nav = patch.nav;
        if (!nav || typeof nav !== 'object' || Array.isArray(nav)) return { ok: false, error: 'bad' };
        delete patch.nav;
        const r = await GZ_NAV_STORE.change({ nav }, { ...area, sync: { ...area.sync,
          set: (navPatch) => GZ_XPARTS.write(area, parts, { ...patch, ...navPatch }) } });
        return r.ok ? { ok: true } : r;
      }
      return { ok: await GZ_XPARTS.write(area, parts, patch) };
    },
  },
  // A kept Look (looks/looks.js) put on by its id from the popup or the command palette, as the editor's "Use this theme" puts on
  // its code: palette, look, background, navigation, the bar's and the sidebar's looks, card look and styles, and its parts,
  // through the same write as the editor's (look, above). One gone, or one Glaze won't wear (GZ_XPARTS.outside), isn't.
  // 'build': Settings, having changed the kept Looks, wakes the worker to bring the catalogue up to date (catalogue, below), where
  // a browser wouldn't wake it for the storage change alone. 'parts': a course page wearing a Look of its own (GZ_COURSE_LOOK_ID)
  // asks for that Look's parts, as storage's lookX gives the theme's: a built-in's own, a kept one's from its code.
  looks: {
    allow: async (m, s) => (m.op === 'build' && fromGlaze(s))
      || (['keep', 'remove'].includes(m.op) && fromEditor(s) && trustedFrame(s, 'settings') && (s.origin === undefined || ownOrigin(s.origin))
        && (m.op === 'keep' ? !!GZ_CATALOG.kept(m.favorite) && m.favorite.code.length <= 20000 : GZ_CATALOG.ID.test(m.id)))
      || (['wear', 'parts'].includes(m.op) && typeof m.id === 'string'
        && (GZ_CATALOG.ID.test(m.id) || (m.op === 'parts' && GZ_LOOKS.some((L) => L.name === m.id))) && (fromGlaze(s) || !!await lmsPage(s))),
    run: async (m, area) => {
      if (m.op === 'build') return catalogue().then(() => ({ ok: true }));
      const L = m.op === 'parts' && GZ_LOOKS.find((l) => l.name === m.id);
      if (L) return { ok: true, parts: GZ_LOOK_PARTS(L) };
      if (m.op === 'keep' || m.op === 'remove') {
        const { lookFavorites, rotateLooks } = await area.local.get(['lookFavorites', 'rotateLooks']);
        const favorites = GZ_HISTORY.favorites(lookFavorites);
        if (m.op === 'keep') await area.local.set({ lookFavorites: GZ_HISTORY.favor(favorites, GZ_CATALOG.kept(m.favorite)) });
        else {
          const f = GZ_CATALOG.keptAll(favorites).find((e) => e.id === m.id);
          if (!f) return { ok: false, error: 'gone' };
          const s = GZ_SANITIZE(await area.sync.get(['courses', 'courseLooks']));
          GZ_CATALOG.move(s);
          if (GZ_CATALOG.unmap(s.courses, m.id, s.courseLooks) && !await area.sync.set({ version: 2, courses: s.courses, courseLooks: s.courseLooks })) return { ok: false, error: 'write' };
          if (!await area.local.set({ lookFavorites: favorites.filter((e) => e.code !== f.code), rotateLooks: GZ_CATALOG.ids(rotateLooks, favorites).filter((id) => id !== m.id) })) return { ok: false, error: 'write' };
        }
        await catalogue();
        return { ok: true };
      }
      const e = GZ_CATALOG.keptAll((await area.local.get('lookFavorites')).lookFavorites).find((f) => f.id === m.id);
      const got = e && await GZ_SHARE.decode(e.code).then((g) => (GZ_XPARTS.outside(g.parts).length ? null : g), () => null);
      if (!got) return { ok: false, error: 'gone' };
      if (m.op === 'parts') return { ok: true, parts: got.parts };
      const raw = await area.sync.get(null), s = GZ_SANITIZE(raw);
      if (got.cards.length && !(await GZ_CARDS.change({ set: got.cards }, area))?.ok) return { ok: false };
      return BROKER.look.run({ parts: got.parts, patch: { version: 2, ...GZ_LX.wearCode(s, got), card: GZ_CARDS.settings({ ...GZ_CARDS.settings(raw.card), ...got.card }) } }, area);
    },
  },
  courseName: {
    allow: (m, s) => fromEditor(s) && trustedFrame(s, 'settings') && ownOrigin(s.origin)
      && /^_\d+_\d+$/.test(m.id) && typeof m.name === 'string' && m.name.length <= GZ_NICK_MAX * 2,
    run: async (m, { sync }) => {
      const courses = GZ_SANITIZE(await sync.get('courses')).courses;
      GZ_COURSE_EDIT.name(courses, m.id, m.name);
      if (GZ_SYNC_BYTES('courses', courses) > GZ_SYNC_ITEM_MAX) return { ok: false };
      return { ok: await sync.set({ courses }), courses };
    },
  },
  widgetTimer: {
    allow: async (m, s) => ['toggle', 'reset', 'advance'].includes(m.op) && (fromEditor(s) || (s.frameId === 0 && !!await fromCanvas(s)) || (ultraPage(s) && !!await fromUltra(s))) && (await chrome.storage.sync.get('enabled')).enabled !== false,
    run: (m, area) => GZ_NAV_STORE.timer(m.op, area),
  },
  folders: {
    allow: async (m, s) => typeof m.key === 'string' && GZ_FOLDERS.KEY.test(m.key) && ((ultraPage(s) && m.key.startsWith(`hiddenFolders:${await fromUltra(s)}/_`))
      || m.key.startsWith(`hiddenFolders:${await fromCanvas(s)}/`) && /\/\d+\/\d+$/.test(m.key)) && await switchOn('hideFolders'),
    run: (m, area) => GZ_FOLDERS.change(m, area),
  },
  pet: {
    allow: async (m, s) => typeof m.key === 'string' && GZ_PET.KEY.test(m.key) && m.key.startsWith(`pet:${(await fromCanvas(s)) || (await fromUltra(s))}/`) && await switchOn('pet'),
    run: (m, area) => GZ_PET.change(m, area),
  },
  petSprites: {
    allow: async (m, s) => (fromEditor(s) && trustedFrame(s, 'settings') && ownOrigin(s.origin)) || (['list', 'get'].includes(m.op) && typeof m.key === 'string' && GZ_PET.KEY.test(m.key)
      && m.key.startsWith(`pet:${(await fromCanvas(s)) || (await fromUltra(s))}/`) && await switchOn('pet')),
    run: (m, area) => GZ_PET_SPRITES.change(m, area),
  },
  gradescope: {
    allow: async (m, s) => fromEditor(s) || (await gradescopeOn() && ((fromGradescope(s) && m.op !== 'bind')
      || (m.op === 'rows' && !!await gradescopeFor(m.gid, s)) || (m.op === 'bind' && typeof m.key === 'string' && m.key.startsWith(`${(await fromCanvas(s)) || (await fromUltra(s))}/`)))),
    run: (m, area) => GZ_GRADESCOPE.change(m, area),
  },
  // Course cards (courses/cards.js change). A Canvas page saves one course of its own site; the editor does the rest.
  cards: {
    allow: async (m, s) => fromEditor(s) || (!!m.key && !m.ultra && !m.nav && !m.set && !m.replace && !m.reset && GZ_CARDS.KEY.test(m.key) && (m.key.startsWith(`canvas:${await fromCanvas(s)}/`) || (m.key.startsWith(`ultra:${await fromUltra(s)}/`) && s.frameId === 0))),
    run: (m, area) => m.ultra || m.key?.startsWith('ultra:') ? GZ_CARDS.ultraChange(m, area) : m.nav ? GZ_NAV_STORE.change(m, area) : GZ_CARDS.change(m, area),
  },
  // Canvas's native rail: the editor may upload a picture; a Canvas command changes settings only.
  nav: {
    allow: async (m, s) => !!m.nav && typeof m.nav === 'object' && !Array.isArray(m.nav)
      && (fromEditor(s) || (!m.image && !m.logoImage && !m.items && !m.nav.i && !m.nav.li && !!await fromCanvas(s))),
    run: (m, area) => GZ_NAV_STORE.change({ nav: m.nav, image: m.image, logoImage: m.logoImage, items: m.items }, area),
  },
  // Glaze's own navigation bar (navigation/navbar.js): a Canvas, Ultra or Moodle page pins its rail; the editor changes only its edited fields.
  navbar: {
    allow: async (m, s) => {
      if (!m.patch || typeof m.patch !== 'object' || Array.isArray(m.patch) || !Object.keys(m.patch).length) return false;
      if (fromEditor(s)) { const n = GZ_SANITIZE({ navbar: m.patch }).navbar; return Object.keys(m.patch).every((k) => Object.hasOwn(n, k) && n[k] === m.patch[k]); }
      // The first screen: the bar on or off, its place, its rail or its style, one at a time.
      if (fromWelcome(s)) {
        const [k, ...more] = Object.keys(m.patch);
        return !more.length && ['on', 'place', 'rail', 'style'].includes(k) && GZ_SANITIZE({ navbar: m.patch }).navbar[k] === m.patch[k];
      }
      return Object.keys(m.patch).length === 1 && ['open', 'icons'].includes(m.patch.rail) && s.frameId === 0 && (!!await fromUltra(s) || !!await fromCanvas(s) || !!await fromMoodle(s));
    },
    run: async (m, { sync }) => {
      const navbar = GZ_SANITIZE({ navbar: { ...(await sync.get('navbar')).navbar, ...m.patch } }).navbar;
      return { ok: await sync.set({ navbar }) };
    },
  },
  // The first screen picks Glaze's own items in the bar (navigation/navbar.js GLAZE): only those, merged into the latest stored
  // items as Settings reads them.
  navbarItems: {
    allow: (m, s) => fromWelcome(s) && Array.isArray(m.glaze) && new Set(m.glaze).size === m.glaze.length && m.glaze.every((g) => GZ_NAVBAR.GLAZE.includes(g)),
    run: async (m, { sync, local }) => {
      const [r, { freshDefaults }] = await Promise.all([sync.get(['navbarItems', 'navItems']), local.get('freshDefaults')]);
      const prefs = GZ_NAVBAR.initial(r.navbarItems, r.navItems, freshDefaults ? freshDefaults.fresh === true : true);
      return { ok: await sync.set({ navbarItems: GZ_NAVBAR.clean({ ...prefs, glaze: m.glaze }) }) };
    },
  },
  // The first screen changes one switch at a time against the latest stored group.
  setup: {
    allow: async (m, s) => {
      if (!fromWelcome(s)) return false;
      const switches = ['enhance.sidebar', 'enhance.widgets', 'enhance.todo', 'enhance.dashboard', 'enhance.notes', 'enhance.writer',
        'enhance.palette', 'enhance.search', 'enhance.keys', 'enhance.newgrades', 'enhance.scores', 'enhance.calc', 'enhance.instant',
        'enhance.prefetch', 'enhance.feedback', 'enhance.pet', 'enhance.streak', 'enhance.remind', 'enhance.remindExam', 'enhance.remindPlan',
        'enhance.remindClass', 'motion.followSystem', 'extras.pointerAnim'];
      const choices = { 'motion.level': ['off', 'subtle', 'expressive'], 'writer.format': ['mla9', 'apa7', 'chicago17', 'plain'] };
      return switches.includes(m.key) ? typeof m.value === 'boolean' : Object.hasOwn(choices, m.key) && choices[m.key].includes(m.value);
    },
    run: async (m, { sync }) => {
      const [group, key] = m.key.split('.');
      const raw = (await sync.get(group))[group];
      const current = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      return { ok: await sync.set({ [group]: { ...current, [key]: m.value } }) };
    },
  },
  // Better To Do's own data (planner/todo.js change). A Canvas or Ultra page edits its own site's accounts' lists; only the
  // editor restores a backup.
  todo: {
    allow: async (m, s) => (fromEditor(s) ? !!m.restore && m.key === undefined && s.frameId === 0
      : !m.restore && typeof m.key === 'string' && GZ_TODO.STORE_KEY.test(m.key) && m.key.startsWith(`todo:${(await fromCanvas(s)) || (await fromUltra(s))}/`)),
    run: async (m, area, sender) => {
      if (m.cache && ultraAt(sender)) {
        const origin = await fromUltra(sender), state = await copyState();
        if (!origin || m.cache.epoch !== `${state.all}/${state.sites[origin] || ''}` || (await chrome.storage.sync.get('enabled')).enabled === false) return { ok: false, error: 'stale' };
      }
      // A Canvas planner answer brings its site's due list (planner/todo.js publishIn): kept per site, as content.js keeps it.
      let target = { ...area, local: { ...area.local, set: (patch) => area.local.set(dueBySite(patch)) } };
      const pets = m.restore?.pets === undefined ? {} : GZ_PET.backup(m.restore.pets);
      if (!pets) return { ok: false, error: 'bad' };
      const taskKeys = Object.keys(m.restore?.tasks || {}).filter((key) => GZ_TODO.STORE_KEY.test(key));
      const petKeys = [...new Set([...Object.keys(pets), ...taskKeys.map((key) => `pet:${key.slice(5)}`)])];
      if (petKeys.length) {
        const existing = await area.local.get([...petKeys, ...taskKeys]);
        for (const key of petKeys) {
          if (!existing[key] && !pets[key]) continue;
          const tk = `todo:${key.slice(4)}`;
          pets[key] = GZ_PET.merge(existing[key], pets[key] ?? existing[key], Object.hasOwn(m.restore.tasks || {}, tk) ? { before: existing[tk], after: m.restore.tasks[tk] } : null);
          if (!pets[key]) return { ok: false, error: 'history' };
        }
      }
      if (m.restore) {
        const parts = m.restore.parts == null ? null : GZ_XPARTS.bundle(m.restore.parts);
        if (m.restore.parts != null && (!parts || !GZ_XPARTS.same(parts, m.restore.parts))) return { ok: false, error: 'bad' };
        // Keep the existing task rollback, with the Look and its parts committed by the same sync.set.
        target = { ...area, sync: { ...area.sync, set: (patch) => GZ_XPARTS.write(area, parts, patch) } };
      }
      const r = await (m.restore ? GZ_FOLDERS.restore(m.restore, target, GZ_TODO, pets) : GZ_TODO.change(m, target));
      if (r.ok && m.restore && !await area.local.set({ freshDefaults: { fresh: false, pending: false } })) return { ...r, cleanup: false };
      return r.ok && m.restore && !await GZ_NAV_STORE.cleanup(area) ? { ...r, cleanup: false } : r;
    },
  },
  // Dashboard notes (core/widgets.js saveNote): a Canvas or Ultra page writes its own site's accounts' notes; the newest typing wins.
  notes: {
    allow: async (m, s) => typeof m.key === 'string' && GZ_WIDGETS.NOTES_KEY.test(m.key) && m.key.startsWith(`notes:${(await fromCanvas(s)) || (await fromUltra(s))}/`),
    run: (m, { local }) => GZ_WIDGETS.saveNote(m, local),
  },
  // What a site's pages have seen (courses/seen.js): a Canvas, Ultra or Moodle page's patch to the keys every site's tabs
  // share, merged here one at a time over what is stored, for that site's own entries only. A read that fails writes nothing.
  seen: {
    allow: async (m, s) => GZ_SEEN.KEYS.includes(m.key) && !!await seenSite(s),
    run: async (m, { local }, s) => {
      const site = await seenSite(s);
      if (!site) return { ok: false };
      const r = await local.get(m.key === 'seenCourses' ? m.key : [m.key, 'seenCourses']);
      const patch = GZ_SEEN.merge(r[m.key], m, { ...site, courses: r.seenCourses });
      return { ok: !!patch && await local.set(patch) };
    },
  },
  // Where you were in a course (core/widgets.js placeChange, navigation/page/place.js): the top frame of a Canvas page, or an Ultra
  // page, changes its own site's courses. Each tab's change is applied to what is stored when its turn comes, so two tabs
  // scrolling different courses keep both.
  place: {
    allow: async (m, s) => {
      if (typeof m.cid !== 'string' || m.cid.length > 200 || !GZ_WIDGETS.PLACE_CID.test(m.cid)) return false;
      const canvas = m.cid.startsWith('canvas:');
      const site = canvas ? s.frameId === 0 && (await fromCanvas(s)) : ultraPage(s) && (await fromUltra(s));
      return !!site && (!canvas || m.cid.startsWith(`canvas:${site}/`)) && await switchOn('place');
    },
    run: (m, { local }) => GZ_WIDGETS.placeChange(m, local),
  },
  // Reminders and the streak (planner/remind.js change): what a page has seen, snoozed or muted, for its own site's accounts
  // (Canvas or Ultra).
  remind: {
    allow: async (m, s) => typeof m.key === 'string' && GZ_REMIND.STORE_KEY.test(m.key) && m.key.startsWith(`remind:${(await fromCanvas(s)) || (await fromUltra(s))}/`),
    run: (m, area) => GZ_REMIND.change(m, area),
  },
  // Draft backup (writer/drafts.js change): an Ultra page, or the top frame of a Canvas page, keeps and sweeps its own site's
  // copies (GZ_DRAFTS.owner: the kind and origin a key names). Each tab's change is applied to what is stored when its turn
  // comes, so two tabs on one editor keep both.
  drafts: (() => {
    globalThis.addEventListener?.('install', () => importScripts('../writer/drafts.js'));
    const site = async (s) => {
      const ultra = ultraPage(s) && await fromUltra(s), canvas = !ultra && s.frameId === 0 && await fromCanvas(s);
      return ultra ? { site: 'ultra', origin: ultra } : canvas ? { site: 'canvas', origin: canvas } : null;
    };
    const owns = (key, at) => { const o = GZ_DRAFTS.owner(key); return !!o && o.site === at.site && o.origin === at.origin; };
    return {
      allow: async (m, s) => {
        const at = await switchOn('drafts') && await site(s);
        if (!at) return false;
        if (m.sweep !== undefined) return Array.isArray(m.sweep) && m.sweep.length <= 5000 && m.sweep.every((k) => typeof k === 'string' && k.startsWith('draft:'));
        return typeof m.key === 'string' && m.key.length <= 2000 && !m.key.startsWith('draft:pending:') && owns(m.key, at);
      },
      run: async (m, { local }, s) => {
        const at = await switchOn('drafts') && await site(s);
        if (!at) return { ok: false, error: 'sender' };
        // Path-only Ultra keys (draft:/ultra/…) predate sites in keys: an Ultra page may sweep them.
        if (m.sweep) return GZ_DRAFTS.sweep(m.sweep.filter((k) => owns(k, at) || (at.site === 'ultra' && k.startsWith('draft:/ultra/'))), local);
        return owns(m.key, at) ? GZ_DRAFTS.change(m, { ...local, ...(chrome.storage.local.getKeys && { keys: () => chrome.storage.local.getKeys() }) }) : { ok: false, error: 'sender' };
      },
    };
  })(),
  // Class schedules (planner/classes.js change): a Canvas or Ultra page saves, edits and deletes its own site's accounts' classes.
  classes: {
    allow: async (m, s) => typeof m.key === 'string' && GZ_CLASSES.STORE_KEY.test(m.key) && m.key.startsWith(`classes:${(await fromCanvas(s)) || (await fromUltra(s))}/`),
    run: (m, area) => GZ_CLASSES.change(m, area),
  },
  // What-if scores on Canvas and Ultra (planner/gradecalc.js applyWhatIf): a page changes its own site's records only. Every tab's
  // changes and clears meet here, so a change made before a Clear all in another tab can't bring records back.
  // Stickers (looks/lookx.js): one change at a time to a page's placements (apply, on what is stored now, so two tabs'
  // changes both land), which only a page of that origin makes; the student's own sticker pictures, which every site may
  // show; and the editor's Reset everything, which leaves a watermark (stkCleared): a change made before it, still on
  // its way, is dropped instead of bringing a sticker back. Changes and pictures carry `at`, when they were made.
  stickers: {
    allow: (m, s) => {
      if (m.reset === true) return fromEditor(s);
      if (s.id !== chrome.runtime.id || !s.tab) return false;
      if (typeof m.key !== 'string') return true;
      try { return m.key.length < 2100 && GZ_LX.PAGE_KEY.test(m.key) && m.key.startsWith(`stk:${new URL(addressOf(s)).origin}/`); } catch { return false; }
    },
    run: async (m, { local }) => {
      if (m.reset === true) {
        const gone = Object.keys(await local.get(null)).filter(GZ_LX.RESET);
        return { ok: await local.set({ stkCleared: Date.now() }) && (!gone.length || await local.remove(gone)) };
      }
      const { stkCleared = 0 } = await local.get('stkCleared');
      if (typeof m.drop === 'string' && GZ_LX.ID.test(m.drop)) return { ok: await local.remove(`stkImg:${m.drop}`) };
      if (!(Number.isFinite(m.at) && m.at > stkCleared)) return { ok: false, error: 'cleared' };
      if (typeof m.key === 'string') {
        const list = GZ_LX.apply((await local.get(m.key))[m.key], m);
        return { ok: await (list.length ? local.set({ [m.key]: list }) : local.remove(m.key)) };
      }
      if (typeof m.img !== 'string' || !GZ_LX.DATA.test(m.img)) return { ok: false };
      // The cap counts the pictures stored, not a list of them that a failed write could leave behind.
      if (!GZ_LX.roomFor(await local.get(null), m.img.length)) return { ok: false, error: 'cap' };
      const id = crypto.randomUUID();
      return await local.set({ [`stkImg:${id}`]: m.img }) ? { ok: true, id } : { ok: false, error: 'write' };
    },
  },
  // Look rotation (looks/lookx.js turn): every open LMS tab asks when the turn is due, and the queue lets the first change
  // the Look; the rest find nothing due. `now`: the student asked for the next Look (the command palette).
  rotate: {
    allow: async (m, s) => fromGlaze(s) || !!await lmsPage(s),
    run: async (m, { sync, local }) => {
      const s = GZ_SANITIZE(await sync.get(null));
      const { rotateState, rotateLooks, lookFavorites } = await local.get(['rotateState', 'rotateLooks', 'lookFavorites']);
      // Ticked by id (looks/looks.js); a tick from before ids, by its code, is its kept Look's.
      const kept = GZ_CATALOG.keptAll(lookFavorites);
      const list = GZ_LX.rotation(GZ_CATALOG.ids(rotateLooks, lookFavorites), GZ_LOOKS.filter((L) => !L.old).map((L) => L.name), kept.map((f) => f.id));
      // The account's last turn (storage.sync, written with the Look it wore): a turn another device made is this device's own.
      const last = (await sync.get(GZ_LX.SHARED))[GZ_LX.SHARED];
      const r = GZ_LX.turn(rotateState, Date.now(), s.extras, list, m.now === true, last);
      if (r.wear >= 0) {
        const L = GZ_LOOKS.find((l) => l.name === list[r.wear]);
        const lookX = (await sync.get('lookX')).lookX;
        // A favorite that no longer decodes is passed over: its turn goes by unworn.
        // Favorites are saved only from the outside-code offer. Recheck old entries that predate its safety limits;
        // the student's own worn Look and history are separate and keep their full editing freedom.
        const got = L ? null : await GZ_SHARE.decode(kept.find((f) => f.id === list[r.wear])?.code).then((g) => GZ_XPARTS.outside(g.parts).length ? null : g).catch(() => null);
        const patch = L ? GZ_LOOK_APPLY(s, L) : got && GZ_LX.wearCode(s, got);
        // Decoding takes a moment, and the editor and popup write outside this queue: if rotation was turned off or
        // changed, or the student changed the theme meanwhile, this turn is dropped rather than worn over their choice.
        if (!L) {
          const now = GZ_SANITIZE(await sync.get(null));
          const { rotateState: st } = await local.get('rotateState');
          const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
          if (!same(now.extras, s.extras) || !same(st, rotateState) || !same(GZ_HISTORY.theme(now), GZ_HISTORY.theme(s)) || !same((await sync.get('lookX')).lookX, lookX)) return { ok: false, error: 'changed' };
        }
        // Another device can turn to the same Look while this one decodes: its shared deadline still wins.
        if (JSON.stringify((await sync.get(GZ_LX.SHARED))[GZ_LX.SHARED]) !== JSON.stringify(last)) return { ok: false, error: 'changed' };
        // The Look's parts go in with it, in the same write: a built-in Look its own, and a code brings its own or none.
        if (patch && !await GZ_XPARTS.write({ sync, local }, (L ? GZ_LOOK_PARTS(L) : got?.parts) || null, { version: 2, ...patch, ...(r.state.turned && { [GZ_LX.SHARED]: GZ_LX.shared(r.state) }) })) return { ok: false };
        if (!patch) r.state.turned = false;
      }
      return { ok: r.state === rotateState || await local.set({ rotateState: r.state }) };
    },
  },
  // What a syllabus said (planner/syllabus.js tidy), per Canvas or Ultra site, user and course: a page keeps or deletes its own
  // site's.
  syllabus: {
    allow: async (m, s) => typeof m.key === 'string' && GZ_SYLLABUS.KEY.test(m.key) && m.key.startsWith(`syllabus:${(await fromCanvas(s)) || (await fromUltra(s))}/`),
    // Applied in the order they were made (m.at), whatever order they arrive in: an older save or one from before a
    // delete is dropped (planner/syllabus.js change).
    run: async (m, { local }) => {
      if (m.rec !== null && !GZ_SYLLABUS.tidy(m.rec)) return { ok: false, error: 'bad' };
      const next = GZ_SYLLABUS.change((await local.get(m.key))[m.key], m);
      if (!next) return { ok: false, error: 'stale' };
      return { ok: await local.set({ [m.key]: next }), rec: GZ_SYLLABUS.tidy(next) };
    },
  },
  // The GPA's per-course choices (sync gpaCourses), its one writer: the Dashboard's GPA table and syllabus import each send
  // one course's change (planner/gradecalc.js patchGpa), applied to what is stored when its turn comes, so changes to two
  // courses, from two tabs, both stay. A Canvas page sets its own site's canvas: courses; an Ultra page, its ultra: ones.
  gpa: {
    allow: async (m, s) => {
      const site = await fromCanvas(s);
      const bb = !site && await fromUltra(s);
      const own = site ? `canvas:${site}/` : bb && `ultra:${bb}/`;
      return !!own && typeof m.key === 'string' && m.key.startsWith(own) && !!m.patch && typeof m.patch === 'object';
    },
    run: async (m, { sync }) => {
      const r = GZ_GRADECALC.patchGpa((await sync.get('gpaCourses')).gpaCourses, m.key, m.patch);
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: await sync.set({ gpaCourses: r.prefs }), prefs: r.prefs };
    },
  },
  whatif: {
    allow: async (m, s) => {
      const canvas = await fromCanvas(s);
      const site = canvas || (await fromUltra(s));
      const own = site && typeof m.key === 'string' && m.key.startsWith(`whatIf:${site}:`) && /^\w{1,40}$/.test(m.key.slice(`whatIf:${site}:`.length));
      // 'legacy': Glaze 2.2's Ultra scores, from an Ultra page only.
      return !!own && ['course', 'grade', 'clear', ...(canvas ? [] : ['legacy'])].includes(m.op) && Number.isFinite(m.at) && (m.op === 'clear' || /^(\d{1,20}|_\d{1,20}_\d{1,20})$/.test(String(m.cid)));
    },
    run: async (m, { local }) => {
      // Moved and taken out of the old store (whatIf) in one turn of this queue, against the record's last Clear all
      // (planner/gradecalc.js moveLegacy). A read that fails throws, so nothing changes; a write that fails stops there,
      // leaving the old store whole for the next try.
      if (m.op === 'legacy') {
        const got = await local.get([m.key, 'whatIfCleared', 'whatIf']);
        const marks = got.whatIfCleared && typeof got.whatIfCleared === 'object' ? got.whatIfCleared : {};
        const r = GZ_GRADECALC.moveLegacy(m, got[m.key], got.whatIf, marks[m.key] || 0);
        if (r.moved.length && !await local.set({ [m.key]: r.all })) return { ok: false };
        return { ok: await (r.legacy ? local.set({ whatIf: r.legacy }) : local.remove('whatIf')), moved: r.moved };
      }
      const got = await local.get([m.key, 'whatIfCleared']);
      const marks = got.whatIfCleared && typeof got.whatIfCleared === 'object' ? got.whatIfCleared : {};
      const r = GZ_GRADECALC.applyWhatIf(m, got[m.key], marks[m.key] || 0);
      // A clear is first the time it was asked for, kept: without it a change made earlier could bring records back
      // after a restart, so if it can't be kept nothing is cleared, and the page says so.
      if (r.cleared !== (marks[m.key] || 0)) {
        const { [m.key]: _, ...rest } = marks;
        if (!await local.set({ whatIfCleared: { ...Object.fromEntries(Object.entries(rest).slice(-49)), [m.key]: r.cleared } })) return { ok: false };
      }
      const ok = Object.keys(r.all).length ? await local.set({ [m.key]: r.all }) : await local.remove(m.key);
      return { ok };
    },
  },
  // Past terms and the GPA goal (planner/gpa.js change): a page changes its own site's records only.
  gpaterms: {
    // The account after the site, and nothing more: a site's own prefix is also the start of the same host on a port.
    allow: async (m, s) => { const site = `gpaTerms:${(await fromCanvas(s)) || (await fromUltra(s))}:`; return typeof m.key === 'string' && GZ_GPA.KEY.test(m.key) && m.key.startsWith(site) && /^\w{1,40}$/.test(m.key.slice(site.length)) && Number.isFinite(m.at); },
    run: async (m, { local }) => {
      const rec = GZ_GPA.change((await local.get(m.key))[m.key], m);
      return rec ? { ok: await local.set({ [m.key]: rec }) } : { ok: false, error: 'stale' };
    },
  },
  // Insights' saved term summary (planner/insights.js change): a page keeps or clears its own site's accounts' record.
  insights: {
    allow: async (m, s) => typeof m.key === 'string' && GZ_INSIGHTS.KEY.test(m.key) && m.key.startsWith(`insights:${(await fromCanvas(s)) || (await fromUltra(s))}/`),
    run: (m, { local }) => GZ_INSIGHTS.change(m, local),
  },
};
// The notes app's bodies, pictures and attachments (planner/notes.js run): this extension's own IndexedDB, which only the worker
// opens; no school page can. Keys are <origin>/<uid>/<id>, so each site's and account's are apart.
let notesDb = null;
const idbDone = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const notesOpen = () => (notesDb ||= new Promise((res, rej) => {
  const r = indexedDB.open('glaze-notes', 1);
  r.onupgradeneeded = () => { for (const s of ['bodies', 'files', 'blobs']) r.result.createObjectStore(s); };
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); notesDb = null; }; res(r.result); };
  r.onerror = () => rej(r.error);
}).catch((e) => { notesDb = null; throw e; }));
// One transaction per call; its answer once the transaction has committed.
const notesTx = async (store, mode, f) => {
  const tx = (await notesOpen()).transaction(store, mode);
  const out = f(tx.objectStore(store));
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
  return out;
};
const NOTES_DB = {
  get: (s, k) => notesTx(s, 'readonly', (st) => idbDone(st.get(k))),
  put: (s, k, v) => notesTx(s, 'readwrite', (st) => { st.put(v, k); }),
  del: (s, keys) => notesTx(s, 'readwrite', (st) => { for (const k of keys) st.delete(k); }),
  scan: (s, prefix) => notesTx(s, 'readonly', (st) => {
    const range = prefix ? IDBKeyRange.bound(prefix, `${prefix}\uffff`) : undefined;
    return Promise.all([idbDone(st.getAllKeys(range)), idbDone(st.getAll(range))]).then(([k, v]) => k.map((x, i) => [x, v[i]]));
  }),
  keys: (s, prefix) => notesTx(s, 'readonly', (st) => idbDone(st.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)))),
  estimate: () => navigator.storage?.estimate?.(),
};
// The files kept for Looks' backgrounds (looks/media.js), by hash: their own IndexedDB, which only the worker opens. Pages get a
// file through 'glaze:keptFile'; storage.local keeps only their index.
let mediaDb = null;
const mediaOpen = () => (mediaDb ||= new Promise((res, rej) => {
  const r = indexedDB.open('glaze-media', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files');
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); mediaDb = null; }; res(r.result); };
  r.onerror = () => rej(r.error);
}).catch((e) => { mediaDb = null; throw e; }));
const mediaTx = async (mode, f) => {
  const tx = (await mediaOpen()).transaction('files', mode);
  const out = f(tx.objectStore('files'));
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
  return out;
};
const MEDIA_FILES = {
  get: (h) => mediaTx('readonly', (st) => idbDone(st.get(h))),
  put: (h, v) => mediaTx('readwrite', (st) => { st.put(v, h); }),
  del: (hs) => mediaTx('readwrite', (st) => { for (const h of hs) st.delete(h); }),
  keys: () => mediaTx('readonly', (st) => idbDone(st.getAllKeys())),
};
// Documents' files (documents/doc-files.js): a PDF's or deck's bytes by hash, in their own IndexedDB, glaze-docs, which only the
// worker opens. writer.html, papers.html and Settings' backup put and get them over its port, a chunk at a time; the paper
// store (openPapers) tells it which files each document holds.
globalThis.addEventListener?.('install', () => importScripts('../documents/doc-files.js'));
let docFiles = null, docDb = null, docHistory = null;
const openDocDb = () => {
  if (!docDb) { if (!globalThis.GZ_DOC_FILES) importScripts('../documents/doc-files.js'); docDb = GZ_DOC_FILES.idb(globalThis.indexedDB, 'glaze-docs'); }
  return docDb;
};
const openDocFiles = () => (docFiles ||= (openDocDb(), GZ_DOC_FILES.store(docDb)));
// The papers' version histories, in the same database (documents/doc-files.js history).
const openHistory = () => (docHistory ||= (openDocDb(), GZ_DOC_FILES.history(docDb, chrome.storage.local)));
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'glaze:docFiles') return;
  const s = p.sender || {}, page = s.url?.split(/[?#]/)[0], papers = page === chrome.runtime.getURL('papers.html'), framed = papers && s.frameId !== 0;
  // The pages the paper store answers (glaze:writerPapers), and Settings' own tab for Back up… and Restore.
  if (s.id !== chrome.runtime.id || (s.origin !== undefined && !ownOrigin(s.origin))
    || !(page === chrome.runtime.getURL('writer.html') || (papers && (framed || !!s.tab)) || (page === chrome.runtime.getURL('options.html') && s.frameId === 0 && !!s.tab))) return p.disconnect();
  const files = openDocFiles();
  GZ_DOC_FILES.serve(p, files, framed ? settingsFramesLoaded.then(() => trustedFrame(s, 'papers')) : Promise.resolve(true));
});
// The widgets' layout (core/widgets.js change): a Canvas or Ultra page's changes, applied to what is stored then, so two
// tabs' changes never undo each other (B7b).
BROKER.widgetLayout = {
  allow: async (m, s) => {
    if (!Array.isArray(m.ops) || m.ops.length > (['cdash', 'dash'].includes(m.fill) ? 128 : 64)) return false;
    if (fromEditor(s)) return true;
    const canvas = s.frameId === 0 && (await fromCanvas(s));
    const site = canvas || (ultraPage(s) && (await fromUltra(s)));
    if (!site || (await chrome.storage.sync.get('enabled')).enabled === false) return false;
    if (m.fill !== undefined && (s.frameId !== 0 || m.fill !== (canvas ? 'cdash' : 'dash') || m.ops.some((o) => o?.s !== m.fill))) return false;
    // Course cards: only the page's own site's, Canvas's on its Dashboard, Ultra's on its two boards.
    const courses = m.ops.filter((o) => typeof o?.id === 'string' && o.id.startsWith('course:'));
    return !courses.length || (s.frameId === 0 && (canvas || site === await fromUltra(s)) && courses.every((o) => {
      const c = GZ_WIDGETS.course(o.id);
      return c?.origin === site && c.canvas === !!canvas && (canvas ? o.s === 'cdash' : ['courses', 'dash'].includes(o.s));
    }));
  },
  run: async (m, area) => {
    const before = await area.local.get(['widgetLayout', 'freshDefaults', 'earlyWidgetEdits', 'starterTouched']);
    // A content script can run before onInstalled. Until its reason is known, retain the old defaults and remember
    // only explicit edits; installation can then choose its baseline without losing those edits.
    let early = before.earlyWidgetEdits;
    if (!before.freshDefaults && !before.widgetLayout) {
      early = { ops: {} };
      const { enhance } = await area.sync.get('enhance');
      if (!await area.local.set({ widgetLayout: GZ_WIDGETS.kept(enhance?.widgets), earlyWidgetEdits: early })) return { ok: false, error: 'write' };
    }
    if (!await defaultEdits(m, area)) return { ok: false, error: 'write' };
    const base = !early || before.freshDefaults ? area.local : { ...area.local, set: async (patch) => {
      const lay = patch.widgetLayout, ops = { ...early.ops };
      for (const o of m.ops) {
        const tile = (o.s === 'canvas' ? lay.tiles : lay.boards[o.s] || []).find((t) => t.id === o.id);
        if (tile || (o.remove && GZ_WIDGETS.course(o.id))) ops[`${o.s}:${o.id}`] = tile ? { s: o.s, id: o.id, set: tile } : { s: o.s, id: o.id, remove: true };
      }
      early = { ...early, ops: Object.fromEntries(Object.entries(ops).slice(-1024)), ...(m.more && { more: { ...early.more, ...m.more } }), ...(m.widths && { widths: lay.widths }), ...(typeof m.music === 'string' && { music: lay.music }),
        ...(m.ops.some((o) => o.s === 'canvas' && (o.move || o.to)) && { order: lay.tiles.map((t) => t.id) }) };
      return area.local.set({ ...patch, earlyWidgetEdits: early });
    } };
    // A deliberate edit of a Dashboard board that is still the starter seed ends the synced starter flags' hold on it
    // (resumeDefaults), in the same write as the edit. Edits before the install event say the same (resumeDefaults).
    const legacy = before.widgetLayout?.starter === true && !Array.isArray(before.starterTouched) && !before.freshDefaults?.pending && !early;
    const edited = legacy ? ['dash', 'cdash'] : before.widgetLayout?.starter === true && !m.fill
      ? ['dash', 'cdash'].filter((b) => m.ops.some((o) => o?.s === b) && !before.starterTouched?.includes(b)) : [];
    const local = !edited.length ? base : { ...base, set: (patch) => base.set(patch.widgetLayout
      ? { ...patch, starterTouched: [...(before.starterTouched || []), ...edited] } : patch) };
    const r = await GZ_WIDGETS.change(m, local);
    await resumeDefaults(true);
    return r.ok ? { ...r, layout: (await area.local.get('widgetLayout')).widgetLayout } : r;
  },
};
// The sidebar's record (navigation/sidebar.js change): a page's field-level changes to its own site's account's record, applied
// to what is stored then. Canvas's top frame only (a course tab's frame goes through its top); Ultra's pages and their
// course tabs' frames, as for the layout. The record's lms must be the sender's.
BROKER.sidebar = {
  allow: async (m, s) => {
    const at = GZ_SIDEBAR.parse(m.key);
    if (!at || !GZ_SIDEBAR.ops(m.ops)) return false;
    const site = at.lms === 'canvas' ? s.frameId === 0 && (await fromCanvas(s)) : ultraPage(s) && (await fromUltra(s));
    return site === at.origin && (await chrome.storage.sync.get('enabled')).enabled !== false;
  },
  run: async (m, { local, sync }, s) => {
    const at = GZ_SIDEBAR.parse(m.key);
    // Ask the exact document's existing identity reader in Glaze's isolated world, inside the write queue. A key from
    // an old account, a signed-out page or a replaced document cannot migrate or edit another account's record.
    const target = s.documentId ? { tabId: s.tab.id, documentIds: [s.documentId] } : { tabId: s.tab.id, frameIds: [s.frameId] };
    const check = chrome.scripting.executeScript({ target, func: async (lms, origin, uid) => {
      const c = globalThis.GZ_CTX;
      const here = () => (globalThis.origin || location.origin) === origin && globalThis.GZ_CTX === c && c?.site === lms && c.on();
      return here() && String(await c.account()) === uid && here();
    }, args: [at.lms, at.origin, at.uid] }).then((r) => r?.[0]?.result === true, () => false);
    // A suspended document or slow identity read must not hold every other storage write in the queue.
    let timer;
    const same = await Promise.race([check, new Promise((res) => { timer = setTimeout(() => res(false), 1500); })])
      .finally(() => clearTimeout(timer));
    if (!same) return { ok: false, error: 'sender' };
    if (!(await local.get('freshDefaultAccount')).freshDefaultAccount
      && !await local.set({ freshDefaultAccount: m.key })) return { ok: false, error: 'write' };
    if (!await defaultEdits(m, { local, sync })) return { ok: false, error: 'write' };
    const r = await GZ_SIDEBAR.change(m, local, sync, { settings: false });
    await resumeDefaults(true);
    return r.ok ? { ...r, rec: (await local.get(m.key))[m.key] } : r;
  },
};
BROKER.notesapp = {
  allow: async (m, s) => typeof m.key === 'string' && GZ_NOTES.KEY.test(m.key) && m.key.startsWith(`notesIdx:${(await fromCanvas(s)) || (await fromUltra(s))}/`),
  run: (m, area) => GZ_NOTES.run(m, area, NOTES_DB).catch(() => ({ ok: false, error: 'db' })),
};
// Only Settings' own top frame can stage or commit a backup. Uploads live in a scratch database and carry a
// document-bound token; each commit replays against current storage inside the broker's write queue.
BROKER_FILES.backup = ['../ai/memory.js', '../planner/gradecalc.js', '../planner/insights.js', '../planner/gpa.js', '../planner/classes.js', '../sharing/relay.js', '../sharing/sharing.js', '../sharing/sessions.js', 'backup.js'];
globalThis.addEventListener?.('install', () => importScripts('../ai/memory.js', 'backup.js'));
BROKER.backup = (() => {
  let pending = null;
  const ownerOf = (s) => `${s.tab?.id}:${s.documentId || s.url}`;
  // Its tab closing ends a restore under way, listened for only while one is.
  const watch = tabWatch('onRemoved', (id) => {
    (brokerTurn ||= GZ_CARDS.queue())(() => pending?.tab === id && close()).catch(() => {});
  });
  const close = async () => {
    const p = pending; pending = null; watch(false);
    if (p) try { await p.disk.clear(); } finally { p.disk.close(); p.release?.(); if (p.committing) sessionsWorker?.changed(); }
  };
  return {
    allow: async (m, s) => {
      if (!fromEditor(s) || s.frameId !== 0 || (s.origin !== undefined && !ownOrigin(s.origin))
        || !m.restore || typeof m.restore !== 'object' || JSON.stringify(m.restore).length > (32 << 20)) return false;
      if (m.restore.op !== 'commit') return true;
      const p = pending;
      if (!p || p.committing || p.owner !== ownerOf(s) || p.token !== m.restore.token) return false;
      p.committing = true; p.at = Date.now();
      sessionGeneration++; sessionsWorker?.stop();
      // Reserve the sessions queue before taking the storage queue: an in-flight sync may need that storage queue
      // to finish. Later session operations wait until the complete backup commits or rolls back.
      return new Promise((resolve) => {
        (sessionTurn ||= GZ_CARDS.queue())(() => {
          if (pending !== p) { resolve(false); return; }
          return new Promise((release) => { p.release = release; resolve(true); });
        });
      });
    },
    run: async (m, area, sender) => {
      const r = m.restore, owner = ownerOf(sender);
      if (!r.op) return GZ_BACKUP.apply(r, { ...area, files: openDocFiles(), versions: openHistory() });
      if (pending && Date.now() - pending.at > 10 * 60e3) await close();
      // An event page doesn't hear its tab close: a restore whose tab is gone ends when another begins.
      if (pending && r.op === 'begin' && Number.isInteger(pending.tab) && chrome.tabs?.get
        && !await chrome.tabs.get(pending.tab).then(() => true, () => false)) await close();
      if (r.op === 'begin') {
        if (pending) return { ok: false, error: 'busy' };
        const tab = sender.tab?.id;
        watch(true);
        let disk;
        try {
          // The request may have waited in the broker queue while the tab closed.
          if (Number.isInteger(tab) && chrome.tabs?.get) await chrome.tabs.get(tab);
          disk = await GZ_BACKUP.scratch();
          await disk.clear();
          pending = { disk, owner, tab, token: crypto.randomUUID(), at: Date.now(), count: 0, size: 0 };
          return { ok: true, token: pending.token };
        } finally {
          if (!pending) { watch(false); disk?.close(); }
        }
      }
      if (!pending || r.token !== pending.token || owner !== pending.owner) return { ok: false, error: 'bad' };
      const p = pending;
      p.at = Date.now();
      if (r.op === 'abort') { await close(); return { ok: true }; }
      if (r.op === 'stage') {
        if (p.committing) return { ok: false, error: 'busy' };
        if (!['own', 'settings', 'send'].includes(r.action) || ++p.count > 40000 || (p.size += JSON.stringify(r.value).length) > (768 << 20)) { await close(); return { ok: false, error: 'big' }; }
        await p.disk.put(`command:${p.count}`, { action: r.action, value: r.value });
        return { ok: true };
      }
      if (r.op !== 'commit') return { ok: false, error: 'bad' };
      try {
        const db = GZ_SESSIONS.database();
        const shares = { ...db, keys: async (s) => (await db.all(s)).map((r) => r.st.sid), del: async (s, ks) => { for (const k of ks) await db.del(s, k); } };
        const steps = (async function* () { for (let i = 1; i <= p.count; i++) yield await p.disk.get(`command:${i}`); })();
        return await GZ_BACKUP.atomic(steps, { ...area, notes: NOTES_DB, shares, files: openDocFiles(), versions: openHistory(), sessions: (env) => GZ_SESSIONS.make(env),
          settings: async (v, target) => {
            const result = await BROKER.todo.run({ restore: v.restore }, target);
            if (!result.ok) return result;
            for (const c of v.cards) { const r = await BROKER.cards.run(c, target); if (!r.ok) return r; }
            return result;
          },
        }, p.disk);
      } finally { await close(); }
    },
  };
})();
// Mods (mods/modbundle.js): only the editor's own top frame installs, lists or changes them, and every bundle is read
// and checked again here, whatever the editor showed. Nothing here runs a mod's code.
BROKER_FILES.mods = ['../core/zip.js', '../mods/modapi.js', '../mods/modwidget.js', '../ai/schema.js', '../mods/modtools.js', '../mods/modbundle.js', '../mods/blocklist.js']; // a bundle's widget blocks are checked with modwidget.js, its tools with modtools.js
BROKER_FILES.modwidget = ['../planner/gradecalc.js']; // a widget's GPA
globalThis.addEventListener?.('install', () => importScripts('../core/zip.js', '../mods/modapi.js', '../mods/modwidget.js', '../ai/schema.js', '../mods/modtools.js', '../mods/modbundle.js'));
BROKER.mods = {
  allow: (m, s) => fromEditor(s) && s.frameId === 0 && ownOrigin(s.origin) && GZ_MODBUNDLE.OPS.includes(m.op),
  run: (m, area) => GZ_MODBUNDLE.change(m, area),
};
// Media for a Look (looks/media.js): the files this computer keeps for a Look's video, animated picture or Lottie animation
// (MEDIA_FILES, indexed in storage.local `lookMediaIndex`) are put, listed, kept, dropped and reset only by the editor, which
// sends the bytes; every one is read again here before it is kept.
BROKER_FILES.media = ['../looks/media.js'];
globalThis.addEventListener?.('install', () => importScripts('../looks/media.js'));
BROKER.media = {
  allow: (m, s) => fromEditor(s) && trustedFrame(s, 'settings') && ['put', 'list', 'drop', 'keep', 'touch', 'reset'].includes(m.op),
  run: async (m, area) => {
    const store = { ...area, files: MEDIA_FILES };
    // Settings can open before the update event finishes, or after a failed migration. Discover legacy files there too.
    if (['list', 'reset'].includes(m.op)) await migrateMedia(store);
    return GZ_MEDIA.change(m, store, { decode: GZ_SHARE.decode });
  },
};
// Background reads also belong to live same-site course frames. This grants no editor writes or mod authority.
const backgroundPage = async (s) => {
  if (!Number.isInteger(s.frameId) || s.frameId < 0) return null;
  const site = await fromLms({ ...s, url: addressOf(s), frameId: 0 });
  return site && (s.frameId === 0 || s.tab?.url?.startsWith(`${site}/`)) ? site : null;
};
// Resolve only this document's Look, never the files assigned to other courses or tabs. Sender URLs can predate SPA
// navigation (or still be about:blank); Moodle keeps its course and installation path in two small DOM fields. Pin the
// current-page read to the sending document where supported, and fail closed if it has gone. No page-supplied id grants a file.
const backgroundParts = async (s, area) => {
  const settings = GZ_SANITIZE(await area.sync.get(['courses', 'courseLooks']));
  const theme = async () => GZ_XPARTS.fromStored((await area.sync.get('lookX')).lookX, area.local);
  if (!Object.keys(settings.courses.looks).length && !Object.keys(settings.courseLooks).length) return theme();
  let u = new URL(addressOf(s)), key;
  const [current] = await chrome.scripting.executeScript({ target: { tabId: s.tab.id,
    ...(s.documentId ? { documentIds: [s.documentId] } : { frameIds: [s.frameId] }) }, func: () => ({
    href: location.href,
    moodle: document.body?.className.match(/\bcourse-(?!1\b)(\d+)/)?.[1],
    styles: document.querySelector('link[href*="/theme/styles"]')?.href,
  }) });
  const at = new URL(current.result.href);
  if (at.origin !== u.origin || !await fromLms({ ...s, frameId: 0, url: at.href })) throw Error('sender');
  u = at;
  if (await approved('moodle', u) && current.result.moodle && current.result.styles) {
    const base = new URL(current.result.styles.split('/theme/')[0]);
    if (base.origin === u.origin) key = `moodle:${base.href.replace(/\/$/, '')}/${current.result.moodle}`;
  }
  const ultra = /^\/ultra\/courses\/(_\d+_\d+)\//.exec(u.pathname)?.[1];
  const canvas = /^\/courses\/(\d+)(?:\/|$)/.exec(u.pathname)?.[1];
  key ||= ultra || (canvas && `canvas:${u.origin}/${canvas}`);
  const favorites = GZ_CATALOG.keptAll((await area.local.get('lookFavorites')).lookFavorites);
  const id = GZ_COURSE_LOOK_ID(settings, key, favorites);
  const builtin = GZ_LOOKS.find((l) => l.name === id);
  if (builtin) return GZ_LOOK_PARTS(builtin);
  const kept = id && favorites.find((f) => f.id === id);
  const got = kept && await GZ_SHARE.decode(kept.code).catch(() => null);
  if (got && !GZ_XPARTS.outside(got.parts).length) return got.parts;
  return theme();
};
// A kept file for a page's background (looks/scene-media.js): as it was kept (checked and named when it was put), for the file
// the worn Look names only; the editor and its preview frame may have any. Read outside the broker's queue: only a file an
// older Glaze kept in storage.local, moving over, takes a turn.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:keptFile') return;
  (async () => {
    if (!globalThis.GZ_MEDIA) importScripts('../looks/media.js');
    const area = { sync: brokerArea('sync'), local: brokerArea('local'), files: MEDIA_FILES };
    if (!fromPreview(s) && (!await backgroundPage(s) || GZ_MEDIA.fileOf((await backgroundParts(s, area))?.x?.bg?.media?.src) !== m.h)) return { ok: false, error: 'sender' };
    return GZ_MEDIA.change({ op: 'file', h: m.h }, area, { queue: (f) => (brokerTurn ||= GZ_CARDS.queue())(f) });
  })().then(reply, () => reply({ ok: false, error: 'failed' }));
  return true;
});
// Kept files no Look names any more go (looks/media.js collect): when the worker starts or Glaze updates (after files an
// older Glaze kept in storage.local have moved), once history has recorded a Look change, and when favorites change. Not
// while a Look change is still resting before history records it: the Look it left may still be on its way into history.
const mediaHistory = new Set(); // snapshots queued for history still own the files of the Look just left
const migrateMedia = async (area) => {
  let keys;
  if (chrome.storage.local.getKeys) keys = await chrome.storage.local.getKeys();
  else {
    // Older browsers cannot enumerate keys cheaply. Move known files lazily; leave unseen legacy copies intact.
    const named = await GZ_MEDIA.uses(area, GZ_SHARE.decode);
    keys = [...new Set([...Object.keys(await GZ_MEDIA.index(area.local)), ...named.now, ...named.saved])].map((h) => `${GZ_MEDIA.KEY}${h}`);
  }
  return GZ_MEDIA.migrate(area, keys);
};
const sweepMedia = (update = false) => (brokerTurn ||= GZ_CARDS.queue())(async () => {
  if (!globalThis.GZ_MEDIA) importScripts('../looks/media.js');
  const local = brokerArea('local'), area = { sync: brokerArea('sync'), local, files: MEDIA_FILES };
  if (update) await migrateMedia(area);
  if (!before && !mediaHistory.size) return GZ_MEDIA.collect(area, { decode: GZ_SHARE.decode });
}).catch(() => {});
// The editor and its preview frame: Glaze's own pages, trusted with any address the editor shows, and with installed mods' parts.
const fromPreview = (s) => s.id === chrome.runtime.id && typeof s.url === 'string' && [chrome.runtime.getURL('options.html'), chrome.runtime.getURL('preview.html')].includes(s.url.split(/[?#]/)[0]);
const mediaDownloads = new Map(); // shared only while loading; never a cache of completed base64 files
// A file for a page's background from an address (looks/scene-media.js), for the address the worn Look or an eligible installed mod
// names as `type`, and no other; the editor's preview may try any address the editor is showing. A fetch with no cookies, no
// referrer, no redirect and a size cap, so it is not in the broker's queue, which a slow host would hold up.
const mediaFetch = async (s, op, type) => {
  if (!globalThis.GZ_MEDIA) importScripts('../looks/media.js');
  const free = fromPreview(s);
  const site = free ? null : await backgroundPage(s);
  if (!free && !site) return { ok: false, error: 'sender' };
  const area = { sync: brokerArea('sync'), local: brokerArea('local'), files: MEDIA_FILES };
  const allow = async (src) => {
    const worn = free ? null : (await backgroundParts(s, area))?.x?.bg?.media;
    if (free || (worn?.src === src && worn.type === type)) return true;
    if (!globalThis.GZ_MODBROKER) importScripts('../mods/modapi.js', '../mods/modwidget.js', '../mods/modbroker.js');
    const answer = await GZ_MODBROKER.page({ op: 'parts' }, { site, local: area.local,
      blocklist: async () => (await area.local.get('modsBlocklist')).modsBlocklist?.list });
    return (answer.parts || []).some((p) => p.bg?.media?.type === type && p.bg.media.src === src);
  };
  const env = { fetch: (u, i) => fetch(u, i), allow };
  // Kept Lottie returns before the loader's network allow check; apply the same worn-source boundary here too.
  if (op.op === 'lottie' && typeof op.src === 'string' && op.src.startsWith('file:') && !await allow(op.src)) return { ok: false, error: 'bad' };
  // An address on a host the browser doesn't hold would fail on CORS: refused here instead. The editor asks for a link's host
  // as it takes it (settings/editor-xbg.js), and a mod's install for its background's (settings/editor-mods.js).
  if (op.op === 'lottie' && typeof op.src === 'string' && /^https:/.test(op.src) && await allow(op.src) && !await reachable(op.src)) return { ok: false, error: 'host' };
  if (op.op !== 'remote') return GZ_MEDIA.change(op, area, env);
  if (!['video', 'image'].includes(type) || GZ_XPARTS.MEDIA.url(op.src) !== op.src || !await allow(op.src)) return { ok: false, error: 'bad' };
  if (!await reachable(op.src)) return { ok: false, error: 'host' };
  const key = `${type}\n${op.src}`;
  if (mediaDownloads.has(key)) return mediaDownloads.get(key);
  // Per-file caps still multiply by open tabs. Admit at most two distinct downloads, with no waiting queue retaining callers.
  if (mediaDownloads.size >= 2) return { ok: false, error: 'network' };
  const task = GZ_MEDIA.change(op, area, { ...env, allow: async () => true }).finally(() => mediaDownloads.delete(key));
  mediaDownloads.set(key, task);
  return task;
};
// A Lottie animation for a page's background: the cleaned JSON of a kept file, or of the address allowed above.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:lottie') return;
  mediaFetch(s, { op: 'lottie', src: m.src }, 'lottie').then(reply, () => reply({ ok: false, error: 'failed' }));
  return true;
});
// A video or an animated picture at an address, fetched here and cleaned like a kept file (looks/media.js remote), so the page
// plays a checked copy under the same size, frame and pixel limits and never loads the address itself.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:remoteMedia') return;
  mediaFetch(s, { op: 'remote', src: m.src, kind: m.kind }, m.kind).then(reply, () => reply({ ok: false, error: 'failed' }));
  return true;
});
// Share keys and relay traffic are confined to the worker, Settings and the Notes share panel. Loading this broker
// for a backup never connects: the device-local consent switch and a live surface are checked separately.
// MV3 caches imports during install; later worker starts still load these modules only when needed.
globalThis.addEventListener?.('install', () => importScripts('../sharing/relay.js', '../sharing/sharing.js', '../sharing/sessions.js'));
let sessionsWorker = null;
let sessionGeneration = 0;
// One session operation at a time, in a queue of its own: a sync talks to the relay for a while, and the storage
// broker's queue mustn't wait on it. Reads and writes of Notes, To Do, the Look and media take broker turns.
let sessionTurn = null;
// origin is optional in MessageSender: when the browser gives it, it must be the extension's own.
const extensionOrigin = (s) => s.origin === undefined || ownOrigin(s.origin);
const sessionFrame = (s) => s.frameId === 0 && extensionOrigin(s);
// Settings (options.html, top frame) owns every operation. The Notes share panel (sharing/quick.html) is an extension
// frame inside a Notes view: the LMS page around it cannot read its keys, and it gets only the ops a quick share needs,
// for one Notes account and note. Tickets never travel in URLs. A panel consumes one on a runtime port; that port,
// rather than a reusable frameId (documentId is absent in some browsers), owns the opening's authority.
const fromSessions = (s) => fromEditor(s) && sessionFrame(s);
const quickTickets = new Map(); // unclaimed ticket -> { tab, key, note, at }
const quickPanels = new Set(); // live, authenticated ports; a new opening revokes the old one
// A closed tab's Notes share panel tickets and ports, while any are held (an expired ticket goes at the next event).
const quickWatch = tabWatch('onRemoved', (id) => {
  for (const [k, t] of quickTickets) if (t.tab === id) quickTickets.delete(k);
  for (const p of quickPanels) if (p.tab === id) p.revoke();
  quickWatched();
});
const quickWatched = () => {
  for (const [k, t] of quickTickets) if (Date.now() - t.at > 120000) quickTickets.delete(k);
  quickWatch(quickTickets.size > 0 || quickPanels.size > 0);
};
let quickTicketTurn = null;
const quickFrame = (s) => s?.id === chrome.runtime.id && Number.isInteger(s.frameId) && s.frameId > 0
  && extensionOrigin(s) && s.url === chrome.runtime.getURL('sharing/quick.html') && typeof s.tab?.id === 'number';
const QUICK_OPS = new Set(['list', 'create', 'join', 'link', 'attach', 'leave', 'delete', 'sync', 'resume']);
const SESSION_OPS = new Set(['list', 'read', 'create', 'join', 'link', 'attach', 'useLook', 'pause', 'resume', 'sync', 'leave', 'delete', 'expiry', 'reupload', 'exportKeys', 'importKeys', 'backupNotes', 'notesRead', 'notesGetFile', 'notesFile', 'notesImport', 'relaySave', 'relayTest']);
const SESSION_NETWORK = new Set(['create', 'join', 'resume', 'sync', 'reupload', 'expiry', 'delete', 'relayTest']);
// Conflict copies are created here, not by a page with catalogues. Read the current UI language for each copy; imports
// use packaged catalogues. An event page can still be loading the language chosen for this copy.
let sessionWords = null;
globalThis.addEventListener?.('install', () => {
  if (typeof GZ_I18N === 'undefined') importScripts('../core/i18n.js');
  importScripts('../i18n/de.js', '../i18n/es.js', '../i18n/fr.js', '../i18n/nl.js', '../i18n/pt-BR.js');
});
const copyTitle = (title, key) => {
  try {
    if (!sessionWords) { if (typeof GZ_I18N === 'undefined') importScripts('../core/i18n.js'); sessionWords = GZ_I18N; }
    const lang = chrome.i18n.getUILanguage(), file = sessionWords.file(lang);
    const translated = () => sessionWords.t(key, { title }, lang);
    if (file && /^i18n\/(de|es|fr|nl|pt-BR)\.js$/.test(file) && !globalThis.GZ_LANGS?.[file.slice(5, -3)]) {
      if (globalThis.GZ_LAZY) return GZ_LAZY.need(`i18n:${lang}`).then(translated, translated);
      importScripts(`../${file}`);
    }
    return translated();
  } catch { return key.replace('{title}', () => title); }
};
const conflictTitle = (title) => copyTitle(title, '{title} (conflict copy)');
const sessions = () => {
  if (!sessionsWorker) {
    if (!globalThis.GZ_MEDIA) importScripts('../looks/media.js'); // a Look share carries its media file
    importScripts('../sharing/relay.js', '../sharing/sharing.js', '../sharing/sessions.js');
    GZ_SHARING.ADAPTERS.notes.conflictTitle = conflictTitle;
    // getKeys (where the browser has it) names the Notes and To Do accounts without reading the rest of local storage.
    sessionsWorker = GZ_SESSIONS.make({ local: Object.assign(brokerArea('local'), chrome.storage.local.getKeys && { getKeys: () => chrome.storage.local.getKeys() }), sync: brokerArea('sync'), notes: NOTES_DB, keptFiles: MEDIA_FILES,
      offerLook: async (code, name, media) => { await chrome.storage.local.set({ galleryOffer: { code, name, ...(media && { media }) } }); openEditor(); return true; },
      enqueue: (f) => (brokerTurn ||= GZ_CARDS.queue())(f), serial: (f) => (sessionTurn ||= GZ_CARDS.queue())(f), notify: () => { for (const p of sessionPorts) { try { p.postMessage({ changed: true }); } catch {} } } });
  }
  return sessionsWorker;
};
const sessionPorts = new Set();
BROKER.sessions = {
  allow: (m, s) => {
    delete m.scope; // only the worker scopes a call, from the panel's ticket
    if (!SESSION_OPS.has(m.op) || JSON.stringify(m).length > (32 << 20)) return false;
    return fromSessions(s);
  },
  interrupt: (m) => { if (['pause', 'leave', 'delete', 'importKeys'].includes(m.op)) { sessionGeneration++; sessionsWorker?.stop(); } },
  run: async (m) => {
    if (m.op === 'backupNotes') return { ok: true, data: await sessions().backupNotes(m.key) };
    return sessions().handle(m);
  },
};
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'glaze:quick') return;
  if (!quickFrame(p.sender)) return p.disconnect();
  let closed = false, scope = null, disconnect;
  const cleanup = () => {
    if (closed) return;
    closed = true; quickPanels.delete(panel); sessionPorts.delete(p); quickWatched();
    const release = disconnect; disconnect = null; release?.();
  };
  // Local disconnect may notify only the other endpoint. Release our state explicitly, in either browser behavior.
  const close = () => { cleanup(); try { p.disconnect(); } catch {} };
  const panel = { tab: p.sender.tab.id, revoke: close };
  p.onDisconnect.addListener(cleanup);
  p.onMessage.addListener((m) => {
    if (closed) return;
    const reply = (r) => { if (!closed) { try { p.postMessage({ id: m?.id, ...r }); } catch { close(); } } };
    if (!scope) {
      const t = typeof m?.ticket === 'string' && quickTickets.get(m.ticket);
      if (!t || t.tab !== panel.tab || Date.now() - t.at > 120000) { reply({ ok: false, error: 'sender' }); close(); return; }
      quickTickets.delete(m.ticket); // consumed, including on browsers without documentId
      scope = { id: m.ticket, key: t.key, note: t.note };
      quickPanels.add(panel); sessionPorts.add(p); quickWatched();
      disconnect = sessions().connect();
      reply({ ok: true });
      return;
    }
    if (m?.online === true) { sessionsWorker?.changed(); return; }
    if (m?.op === 'settings' && Number.isSafeInteger(m.id)) {
      openSettingsTab(p.sender.tab, '#sharing/sessions', { kind: 'notes', key: scope.key, note: scope.note })
        .then(() => reply({ ok: true }), () => reply({ ok: false }));
      return;
    }
    if (!m || !Number.isSafeInteger(m.id) || !QUICK_OPS.has(m.op) || JSON.stringify(m).length > (32 << 20)) { reply({ ok: false, error: 'sender' }); return; }
    const request = { ...m, scope }; // ignore every client-supplied scope
    BROKER.sessions.interrupt(request);
    const generation = sessionGeneration;
    (sessionTurn ||= GZ_CARDS.queue())(() => closed || (generation !== sessionGeneration && SESSION_NETWORK.has(request.op))
      ? { ok: false, error: 'off' } : sessions().handle(request)).then(reply, (e) => reply({ ok: false, error: ['confirmation', 'unsupported', 'many'].includes(e?.message) ? e.message : 'write' }));
  });
});
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'glaze:sessions') return;
  let closed = false, ready = false, disconnect;
  p.onMessage.addListener((m) => { if (ready && m?.online === true) sessionsWorker?.changed(); });
  p.onDisconnect.addListener(() => { closed = true; sessionPorts.delete(p); disconnect?.(); });
  Promise.resolve().then(async () => {
    const s = p.sender;
    const page = fromSessions(s);
    if (!page && !(s.id === chrome.runtime.id && ((s.frameId === 0 && (await fromCanvas(s))) || (ultraPage(s) && (await fromUltra(s)))))) return p.disconnect();
    if (closed) return;
    if (page) sessionPorts.add(p); // LMS ports receive no session information or keys.
    disconnect = sessions().connect(); ready = true;
  }).catch(() => p.disconnect());
});
(globalThis.GZ_LAZY?.storageFence || chrome.storage.onChanged).addListener((ch, area) => {
  if (area === 'local' && ch.shareOn && ch.shareOn.newValue !== true) sessionsWorker?.stop();
});
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'sync' && ch.shareRelay) for (const p of sessionPorts) { try { p.postMessage({ changed: true }); } catch {} }
  if (!sessionsWorker) return;
  // Named, so only the shares of what changed sync: a Notes or To Do account's key, or 'look' for the Look's settings.
  const keys = area === 'local' ? Object.keys(ch).filter((k) => GZ_NOTES.KEY.test(k) || GZ_TODO.STORE_KEY.test(k))
    : area === 'sync' && ['colors', 'look', 'bg', 'nav', 'card', 'cards', 'lookX'].some((k) => k in ch) ? ['look'] : [];
  if (keys.length) sessionsWorker.changed(keys);
});
// A Notes share panel's ticket: only for a known top-frame LMS caller, and only for a Notes account on its own site.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:quick-ticket') return;
  (quickTicketTurn ||= GZ_CARDS.queue())(async () => {
    if (!((s.frameId === 0 && (await fromCanvas(s))) || (ultraPage(s) && (await fromUltra(s)))) || typeof s.tab?.id !== 'number') return { ok: false };
    if (typeof m.key !== 'string' || !GZ_NOTES.KEY.test(m.key) || !m.key.startsWith(`notesIdx:${new URL(addressOf(s)).origin}/`)) return { ok: false };
    if (typeof m.note !== 'string' || (m.note && !GZ_NOTES.ID.test(m.note))) return { ok: false };
    for (const [k, t] of quickTickets) if (Date.now() - t.at > 120000 || t.tab === s.tab.id) quickTickets.delete(k);
    for (const p of quickPanels) if (p.tab === s.tab.id) p.revoke();
    while (quickTickets.size >= 20) quickTickets.delete(quickTickets.keys().next().value);
    const ticket = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    quickTickets.set(ticket, { tab: s.tab.id, key: m.key, note: m.note, at: Date.now() });
    quickWatched();
    // A close during the preceding site check may have gone unheard. From here the ticket has a listener.
    try { if (chrome.tabs?.get) await chrome.tabs.get(s.tab.id); }
    catch { quickTickets.delete(ticket); quickWatched(); }
    return quickTickets.has(ticket) ? { ok: true, ticket } : { ok: false };
  }).then(reply, () => reply({ ok: false }));
  return true;
});
// Settings as a page of an LMS tab (settings/page/settingspage.js): a one-use ticket for that tab's top frame, claimed by the
// Settings frame it opens there. Settings shows nothing in a frame without one, so another site framing it gets a blank page.
// The frame that claimed it is the one trustedFrame accepts for Settings' own writes.
const settingsTickets = new Map(); // ticket -> { tab, at }
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:settings-ticket' && m?.type !== 'glaze:settings-claim') return;
  (async () => {
    for (const [k, t] of settingsTickets) if (Date.now() - t.at > 60000) settingsTickets.delete(k);
    if (m.type === 'glaze:settings-ticket') {
      if (s.id !== chrome.runtime.id || s.frameId !== 0 || typeof s.tab?.id !== 'number') return { ok: false };
      if (!((await fromCanvas(s)) || (ultraPage(s) && (await fromUltra(s))) || (typeof fromMoodle === 'function' && await fromMoodle(s)))) return { ok: false };
      while (settingsTickets.size >= 20) settingsTickets.delete(settingsTickets.keys().next().value);
      const ticket = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      settingsTickets.set(ticket, { tab: s.tab.id, at: Date.now() });
      return { ok: true, ticket };
    }
    const t = typeof m.ticket === 'string' && settingsTickets.get(m.ticket);
    if (!t || !fromEditor(s) || s.frameId === 0 || s.tab?.id !== t.tab) return { ok: false };
    settingsTickets.delete(m.ticket);
    await claimFrame(s); // this frame, as this document, may now save what trustedFrame(…, 'settings') lets Settings save
    return { ok: true };
  })().then(reply, () => reply({ ok: false }));
  return true;
});
// A tab opened for a page in tab `tab`: next to it, and the browser goes back to it when it closes.
// In the sender's own window: Chrome refuses an opener from another, and the student may have switched windows since.
const beside = (tab) => ({ openerTabId: tab.id, ...(Number.isInteger(tab.windowId) && { windowId: tab.windowId }), ...(Number.isInteger(tab.index) && { index: tab.index + 1 }) });
// Pending controls travel through session storage to one worker-opened Settings tab, never through a page-controlled URL.
const settingsActionKey = (id) => `settingsAction:${id}`;
const cleanSettingsAction = (a) => {
  if (a === undefined) return undefined;
  if (a?.kind === 'report' && typeof a.summary === 'string' && a.summary.length <= 4000 && typeof a.contact === 'string' && a.contact.length <= 120)
    return { kind: 'report', summary: a.summary, contact: a.contact };
  if (a?.kind === 'code' && typeof a.code === 'string' && a.code.length <= 80000) return { kind: 'code', code: a.code };
  if (a?.kind === 'media' && ['video', 'image', 'lottie'].includes(a.mediaKind) && typeof a.src === 'string' && a.src.length <= 2048
    && GZ_SITE.address(a.src)?.origin.startsWith('https://')) return { kind: 'media', src: a.src, mediaKind: a.mediaKind };
  return null;
};
const openSettingsTab = async (tab, hash, action) => {
  const own = await chrome.tabs.create({ url: action ? 'about:blank' : chrome.runtime.getURL('options.html') + hash, ...beside(tab) });
  if (action) try {
    if (!chrome.storage.session) throw Error('storage');
    await chrome.storage.session.set({ [settingsActionKey(own.id)]: { action, until: Date.now() + 60000 } });
    // An action its tab never read (closed first) expires: it goes now, with no tab listener to wake Safari's background.
    chrome.storage.session.get(null).then((all) => {
      const old = Object.keys(all || {}).filter((k) => /^settingsAction:\d+$/.test(k) && !(all[k]?.until > Date.now()));
      return old.length && chrome.storage.session.remove(old);
    }).catch(() => {});
    await chrome.tabs.update(own.id, { url: chrome.runtime.getURL('options.html') + hash });
  } catch (e) {
    await chrome.storage.session?.remove(settingsActionKey(own.id)).catch(() => {});
    await chrome.tabs.remove(own.id).catch(() => {}); throw e;
  }
};
let settingsActionTurn = Promise.resolve();
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type === 'glaze:settings-action') {
    if (!fromEditor(s) || !sessionFrame(s) || !Number.isInteger(s.tab?.id)) { reply({ ok: false }); return; }
    settingsActionTurn = settingsActionTurn.catch(() => {}).then(async () => {
      const key = settingsActionKey(s.tab.id), got = (await chrome.storage.session?.get(key))?.[key];
      await chrome.storage.session?.remove(key);
      return { ok: true, ...(got?.until > Date.now() && { action: got.action }) };
    });
    settingsActionTurn.then(reply, () => reply({ ok: false })); return true;
  }
  if (m?.type !== 'glaze:settings-tab') return;
  settingsFramesLoaded.then(async () => {
    const hash = typeof m.hash === 'string' && /^(#[a-z][a-z-]*(\/[a-z-]+)?)?$/.test(m.hash) ? m.hash : null;
    const action = cleanSettingsAction(m.action);
    if (hash === null || action === null || !fromEditor(s) || !(s.frameId > 0) || !trustedFrame(s, 'settings')) return { ok: false };
    await openSettingsTab(s.tab, hash, action);
    return { ok: true };
  }).then(reply, () => reply({ ok: false }));
  return true;
});
// Opening Settings (Sharing, a Notes account's backup, or the navigation bar's own section) conveys no keys. A source account is a selection hint for its Notes backup; Export still needs a
// trusted click there after its key warning. Only known top-frame LMS callers and the editor may ask.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:sessions-open') return;
  (async () => {
    if (!fromEditor(s) && !((s.frameId === 0 && (await fromCanvas(s))) || (ultraPage(s) && (await fromUltra(s))))) return { ok: false };
    const key = typeof m.key === 'string' && GZ_NOTES.KEY.test(m.key) && (fromEditor(s) || m.key.startsWith(`notesIdx:${new URL(addressOf(s)).origin}/`)) ? m.key : '';
    // The navigation bar's "Customize navigation" opens its own section instead.
    const at = m.section === 'navigation/bar' ? '#navigation/bar' : '#sharing/sessions';
    await chrome.tabs.create({ url: chrome.runtime.getURL('options.html') + (key ? `?notes=${encodeURIComponent(key)}#backup/notes` : at) });
    return { ok: true };
  })().then(reply, () => reply({ ok: false }));
  return true;
});
// The Dashboard's opt-in landing (courses/page/dashboard.js), once in a tab: the first ask from an Ultra tab gets first: true,
// and the tab is remembered in this worker's session storage (in memory, gone when the browser closes, never the page's).
let brokerTurn = null;
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:landed') return;
  (brokerTurn ||= GZ_CARDS.queue())(async () => {
    if (s.frameId !== 0 || !Number.isInteger(s.tab?.id) || !chrome.storage.session || !await fromUltra(s)) return { first: false };
    const settings = GZ_SANITIZE(await chrome.storage.sync.get(['enabled', 'enhance', 'widgets']));
    if (!settings.enabled || !settings.enhance.dashboard || !settings.widgets.land) return { first: false };
    const k = `landed:${s.tab.id}`;
    if ((await chrome.storage.session.get(k))[k]) return { first: false };
    await chrome.storage.session.set({ [k]: 1 });
    pruneTabs(s.tab.id).catch(() => {});
    return { first: true };
  })
    .then(reply, () => reply({ first: false }));
  return true;
});
// An Ultra site's student and memberships (courses/ultra.js page), as a page there last read them: kept in this worker's
// session storage (gone when the browser closes, never the page's) for the site's other pages and course-tab frames.
// get, put (a fresh read, dated when requested), touch, and serialized local saves under the page's purge lease.
const ultraStoreAt = new Map();
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:ultraMine') return;
  (brokerTurn ||= GZ_CARDS.queue())(async () => {
    const origin = ultraPage(s) && await fromUltra(s);
    if (!origin) return null;
    const k = `ultraMine:${origin}`, now = Date.now();
    const had = chrome.storage.session ? (await chrome.storage.session.get(k))[k] || null : null;
    if (m.op === 'get') return had;
    const state = await copyState(), epoch = `${state.all}/${state.sites[origin] || ''}`;
    if (m.op === 'begin') {
      const keys = ['ultraCopyFence', `ultraCopyFence:${origin}`], fences = await chrome.storage.local.get(keys);
      return m.fence === keys.map((key) => fences[key]?.epoch || '').join('/') ? { epoch } : null;
    }
    if (m.op === 'invalidate') { await purgeUltra(origin, false, true); return { ok: true }; }
    const settings = await chrome.storage.sync.get('enabled');
    if (settings.enabled === false) return null;
    const id = /^_\d+_\d+$/;
    if (m.op === 'touch') { if (had && had.uid === m.uid) await chrome.storage.session.set({ [k]: { ...had, at: now } }); return null; }
    if (m.op === 'week') {
      const keys = [`dueWeek:${origin}`, 'ultraCopyFence', `ultraCopyFence:${origin}`], saved = await chrome.storage.local.get(keys);
      const floor = Math.max(saved.ultraCopyFence?.at || 0, saved[`ultraCopyFence:${origin}`]?.at || 0);
      if (!Number.isFinite(m.at) || m.at <= floor || m.at > now + 60000 || !Array.isArray(m.list) || m.list.length > 200 || JSON.stringify(m.list).length > 1e5 || saved[keys[0]]?.at > m.at) return null;
      await chrome.storage.local.set({ [keys[0]]: { at: m.at, list: m.list } });
      return null;
    }
    if (m.epoch !== epoch) return null;
    if (m.op === 'save') {
      if (!Number.isFinite(m.at) || m.at > now + 60000 || !m.value || typeof m.value !== 'object') return null;
      const key = m.key, v = m.value;
      if (key === `ultraMe:${origin}`) {
        if (!id.test(v.uid) || v.courses && (!Array.isArray(v.courses) || JSON.stringify(v.courses).length > 1e6)) return null;
        const clock = `ultraStoreAt:${origin}`, prev = chrome.storage.session ? (await chrome.storage.session.get(clock))[clock] || 0 : ultraStoreAt.get(origin) || 0;
        if (prev > m.at) return null;
        const was = (await chrome.storage.local.get(key))[key];
        await chrome.storage.local.set({ [key]: { ...v, ...(was?.uid === v.uid && !v.courses && { courses: was.courses }) } });
        if (chrome.storage.session) await chrome.storage.session.set({ [clock]: m.at }); else ultraStoreAt.set(origin, m.at);
      } else if (typeof key === 'string' && key.startsWith(`ultraBooks:${origin}/`) && id.test(key.slice(key.lastIndexOf('/') + 1))) {
        const all = { ...(await chrome.storage.local.get(key))[key] };
        for (const [cid, book] of Object.entries(v)) if (id.test(cid) && Array.isArray(book?.rows) && Number.isFinite(book.at) && book.at <= now + 60000 && !(all[cid]?.at > book.at)) all[cid] = book;
        const rows = Object.entries(all).filter(([, book]) => now - book.at < 30 * 864e5).sort((a, b) => b[1].at - a[1].at).slice(0, 30);
        while (rows.length && JSON.stringify(rows).length > 2e6) rows.pop();
        await chrome.storage.local.set({ [key]: Object.fromEntries(rows) });
      }
      return null;
    }
    if (!chrome.storage.session) return null;
    const v = m.op === 'put' && m.mine;
    if (!v || !id.test(v.uid) || !Array.isArray(v.mem) || v.mem.length > 2000 || JSON.stringify(v.mem).length > 4e6
      || !Number.isFinite(v.read) || v.read > now + 60000 || had?.read > v.read) return null;
    await chrome.storage.session.set({ [k]: { uid: v.uid, mem: v.mem, complete: v.complete !== false, read: v.read, at: now } });
    return null;
  }).then(reply, () => reply(null));
  return true;
});
// Ultra's instant copies of Grades, Courses and Activity (courses/instant.js, storage.local ultraCopy:<origin>/<uid>/<kind>),
// and of a course's pages (ultraCopy:<origin>/<uid>/<kind>/<course>, from its top page or a course tab's frame; the
// COURSE_COPIES newest a site and student, by ultraCopy:<origin>/<uid>/index): a site's go when its student signs out (its
// top page says so: 'glaze:ultraCopy' drop), every one with the switch off.
const COPY_KINDS = ['grades', 'courses', 'stream'], COURSE_COPY_KINDS = ['outline', 'announcements', 'gradebook'], COURSE_COPIES = 48;
// A copy that shows what is kept already isn't written again (each write reaches every frame listening to storage) until its
// stamp is COPY_RESTAMP old. Small visit timestamps survive worker restarts under the same lease.
const COPY_RESTAMP = 864e5;
const copyKeys = async (origin) => (chrome.storage.local.getKeys ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null)))
  .filter((k) => k.startsWith(origin ? `ultraCopy:${origin}/` : 'ultraCopy:'));
// Saves and purges share the broker queue. A visit holds a generation, invalidated on sign-out or switch-off, so a
// delayed idle/pagehide save in another tab cannot recreate grades after a purge, even after the worker restarts.
let copyEpochs = null;
const copyState = async () => {
  copyEpochs ||= { all: crypto.randomUUID(), sites: {} };
  if (!chrome.storage.session) return copyEpochs;
  const { ultraCopyEpochs: saved } = await chrome.storage.session.get('ultraCopyEpochs');
  if (saved?.all && saved.sites) return saved;
  await chrome.storage.session.set({ ultraCopyEpochs: copyEpochs });
  return copyEpochs;
};
// Whether Ultra was used here: a visit's lease this session, a fence, Ultra's own data kept or an open approved page.
// An open page may still be waking the worker for its first lease when Settings purges it. A student who never used Ultra
// gets no fence from a site removal, Reset or the switch, so those add nothing to storage.
const ultraUsed = async (origin) => {
  if (!chrome.storage.session || (await chrome.storage.session.get('ultraCopyEpochs')).ultraCopyEpochs) return true;
  const keys = chrome.storage.local.getKeys ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null));
  if (keys.some((k) => k === 'ultraCopyFence' || ['ultraCopyFence:', 'ultraCopy:', 'ultraMe:', 'ultraBooks:'].some((p) => k.startsWith(origin ? `${p}${origin}` : p)))) return true;
  try {
    for (const tab of await chrome.tabs.query({})) {
      const site = await fromUltra({ id: chrome.runtime.id, tab, frameId: 0, url: tab.url });
      if (site && (!origin || site === origin)) return true;
    }
    return false;
  } catch { return true; } // Unknown open visits still need a fence.
};
// seen: the caller knows Ultra was used (a page of the site asked, or it checked before dropping Ultra's data itself).
const purgeCopies = async (origin, retire = true, seen = false) => {
  const used = seen || await ultraUsed(origin);
  // Unused: no lease was ever handed out to retire, and the next visit draws fresh epochs.
  if (!used) { copyEpochs = null; return; }
  const state = await copyState();
  if (origin) state.sites[origin] = crypto.randomUUID();
  else { state.all = crypto.randomUUID(); state.sites = {}; }
  copyEpochs = state;
  if (chrome.storage.session) await chrome.storage.session.set({ ultraCopyEpochs: state });
  if (chrome.storage.session) {
    const prefix = origin ? `ultraCopy:${origin}/` : 'ultraCopy:';
    const clocks = (await keysOf('session')).filter((k) => k.startsWith(prefix));
    if (clocks.length) await chrome.storage.session.remove(clocks);
  }
  const drop = await copyKeys(origin);
  if (drop.length) await chrome.storage.local.remove(drop);
  // Content scripts cannot read session storage. Notify every open visit, even if no copy was saved yet, so an old
  // read cannot paint after a purge. Sign-out/Reset retire the document; the switch can be turned on again there.
  await chrome.storage.local.set({ [origin ? `ultraCopyFence:${origin}` : 'ultraCopyFence']: { epoch: origin ? state.sites[origin] : state.all, retire, at: Date.now() } });
};
const purgeUltra = async (origin, retire = true, seen = false) => {
  await purgeCopies(origin, retire, seen);
  if (origin) ultraStoreAt.delete(origin); else ultraStoreAt.clear();
  const all = await chrome.storage.local.get(null);
  const belongs = (key, prefix, end = '') => (origin ? end ? key.startsWith(`${prefix}${origin}${end}`) : key === `${prefix}${origin}` : key.startsWith(prefix));
  const drop = Object.keys(all).filter((key) => belongs(key, 'ultraMe:') || belongs(key, 'ultraBooks:', '/') || belongs(key, 'dueWeek:'));
  if (typeof all.todoCache?.key === 'string' && belongs(all.todoCache.key, 'todo:', '/')) drop.push('todoCache');
  if (drop.length) await chrome.storage.local.remove(drop);
  if (chrome.storage.session) {
    const session = await chrome.storage.session.get(null);
    await chrome.storage.session.remove(Object.keys(session).filter((key) => belongs(key, 'ultraMine:') || belongs(key, 'ultraStoreAt:')));
  }
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:ultraCopy') return;
  (brokerTurn ||= GZ_CARDS.queue())(async () => {
    const top = s.frameId === 0, origin = ultraPage(s) && await fromUltra(s);
    if (!origin) return null;
    if (m.op === 'drop') { if (!top) return null; await purgeUltra(origin, true, true); return { ok: true }; }
    if (!['begin', 'put'].includes(m.op) || (m.op === 'put' && !top && !COURSE_COPY_KINDS.includes(m.record?.kind))) return null;
    const settings = await chrome.storage.sync.get(['enabled', 'enhance']);
    if (settings.enabled === false || settings.enhance?.instant === false) return { ok: false };
    const state = await copyState(), epoch = `${state.all}/${state.sites[origin] || ''}`;
    if (m.op === 'begin') {
      const keys = ['ultraCopyFence', `ultraCopyFence:${origin}`], fences = await chrome.storage.local.get(keys);
      if ((m.fence ?? '/') !== keys.map((k) => fences[k]?.epoch || '').join('/')) return { ok: false };
      return { epoch };
    }
    const r = m.record, course = COURSE_COPY_KINDS.includes(r?.kind);
    if (m.epoch !== epoch || r?.v !== 1 || typeof r.uid !== 'string' || !/^_\d+_\d+$/.test(r.uid) || !(course || COPY_KINDS.includes(r.kind))
      || (course ? typeof r.course !== 'string' || !/^_\d+_\d+$/.test(r.course) : r.course !== undefined)
      || !Number.isFinite(r.at) || !Array.isArray(r.nodes) || JSON.stringify(r).length > 201024) return { ok: false };
    const prefix = `ultraCopy:${origin}/${r.uid}/`, key = prefix + r.kind + (course ? `/${r.course}` : '');
    const ik = prefix + 'index', vk = prefix + 'visits', clocks = chrome.storage.session || chrome.storage.local;
    const saved = await chrome.storage.local.get(course ? [key, ik] : key), was = saved[key], index = { ...saved[ik] };
    const visits = (await clocks.get(vk))[vk] || {};
    if (Math.max(was?.at || 0, visits[key] || 0, index[key] || 0) > r.at) return { ok: true, kept: false };
    const rec = { v: 1, uid: r.uid, kind: r.kind, ...(course && { course: r.course }), at: r.at, full: !!r.full, nodes: r.nodes };
    const same = was?.v === rec.v && was.uid === rec.uid && was.kind === rec.kind && was.course === rec.course && was.full === rec.full
      && r.at - was.at < COPY_RESTAMP && JSON.stringify(was.nodes) === JSON.stringify(rec.nodes);
    if (course) {
      // Preserve the eviction order even across browser sessions. For an unchanged page already newest,
      // only the lease needs the new timestamp to reject a late write from another tab.
      const newest = Object.hasOwn(index, key) && Object.values(index).every((at) => at <= index[key]);
      if (!same || !Object.hasOwn(index, key) || (!newest && r.at > index[key])) {
        for (const k of Object.keys(index)) index[k] = Math.max(index[k], visits[k] || 0);
        index[key] = r.at;
        const old = Object.keys(index).sort((a, b) => index[b] - index[a]).slice(COURSE_COPIES);
        for (const k of old) delete index[k];
        const kept = Object.hasOwn(index, key);
        if (old.length) await chrome.storage.local.remove(old);
        await chrome.storage.local.set({ ...(!same && kept && { [key]: rec }), [ik]: index });
        const remaining = Object.fromEntries(Object.entries(visits).filter(([k]) => !Object.hasOwn(index, k) && !old.includes(k)));
        if (Object.keys(remaining).length !== Object.keys(visits).length) await clocks.set({ [vk]: remaining });
        return { ok: true, kept };
      }
    } else if (!same) {
      await chrome.storage.local.set({ [key]: rec });
      return { ok: true };
    }
    if (r.at > Math.max(was.at, visits[key] || 0, index[key] || 0)) await clocks.set({ [vk]: { ...visits, [key]: r.at } });
    return { ok: true, ...(course && { kept: true }) };
  }).then(reply, () => reply(null));
  return true;
});
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'sync' && c.enabled?.newValue === false) (brokerTurn ||= GZ_CARDS.queue())(() => purgeUltra(null, false)).catch(() => {});
  else if (area === 'sync' && c.enhance?.newValue?.instant === false) (brokerTurn ||= GZ_CARDS.queue())(() => purgeCopies(null, false)).catch(() => {});
});
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const name = typeof m?.type === 'string' && m.type.startsWith('glaze:') ? m.type.slice(6) : '';
  if (!Object.hasOwn(BROKER, name)) return;
  const h = BROKER[name];
  const ready = ['courseName', 'media', 'petSprites'].includes(name) && sender.frameId !== 0 ? settingsFramesLoaded : Promise.resolve();
  ready.then(() => { brokerIn(name); return h.allow(m, sender); }).then((ok) => {
    if (!ok) return { ok: false, error: 'sender' };
    h.interrupt?.(m);
    const generation = sessionGeneration;
    if (name === 'sessions') return (sessionTurn ||= GZ_CARDS.queue())(() => generation !== sessionGeneration && SESSION_NETWORK.has(m.op)
      ? { ok: false, error: 'off' } : h.run(m));
    return (brokerTurn ||= GZ_CARDS.queue())(async () => {
      await resumeDefaults();
      return h.run(m, { sync: brokerArea('sync'), local: brokerArea('local') }, sender);
    });
  })
    .then(reply, () => reply({ ok: false, error: 'write' }));
  return true;
});

// The command palette's "Glaze settings": a content script can't open the editor itself. Only from a site Glaze runs on, or
// its own pages.
// openOptionsPage reuses an open editor tab; when Chrome refuses it, a new tab (as the popup does).
const openEditor = () => {
  const tab = () => chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
  try { Promise.resolve(chrome.runtime.openOptionsPage()).catch(tab); } catch { tab(); }
};
chrome.runtime.onMessage.addListener((m, s) => { if (m === 'options') Promise.resolve(fromGlaze(s) || lmsPage(s)).then((ok) => { if (ok) openEditor(); }, () => {}); });
// Settings at a section, for a Glaze page framed in a site with no Settings claim (Writer's AI setup, the Notes share panel's
// sessions): Safari kills the page whose extension frame calls tabs itself. Opening Settings conveys no keys.
const SETTINGS_AT = new Set(['#ai/setup', '#sharing/sessions']);
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:settings-at') return;
  if (!fromGlaze(s) || !SETTINGS_AT.has(m.hash)) { reply({ ok: false }); return; }
  Promise.resolve(chrome.tabs.create({ url: chrome.runtime.getURL('options.html') + m.hash, ...(s.tab && beside(s.tab)) }))
    .then(() => reply({ ok: true }), () => reply({ ok: false }));
  return true;
});
// Writer's Documents (papers.html), from the palette or Glaze's bar: the same senders.
chrome.runtime.onMessage.addListener((m, s) => { if (m === 'papers') Promise.resolve(fromGlaze(s) || lmsPage(s)).then((ok) => { if (ok) return chrome.tabs.create({ url: chrome.runtime.getURL('papers.html') }); }).catch(() => {}); });

// The manifest's content script entries, each file by its path in the package: Firefox's getManifest gives each one as its
// full address. entryWith: the entry that runs `file`.
const packaged = (f) => (f.startsWith(chrome.runtime.getURL('')) ? f.slice(chrome.runtime.getURL('').length) : f);
const contentScripts = () => chrome.runtime.getManifest().content_scripts.map((c) => ({ ...c, js: (c.js || []).map(packaged) }));
const entryWith = (file) => contentScripts().find((c) => c.js.includes(file));

// "Use this Look in Glaze" on the gallery (looks/gallery.js): the code waits in storage.local for the editor,
// which previews it and asks. Only from the gallery's own pages, where the manifest runs that script.
// A pattern ending in /* takes that folder and below; any other is that one page.
const GALLERY = entryWith('looks/gallery.js')?.matches || [];
const onGallery = (url) => {
  let here;
  try { const u = new URL(url); here = u.origin + u.pathname; } catch { return false; }
  return GALLERY.some((p) => (p.endsWith('/*') ? here.startsWith(p.slice(0, -1)) : here === p));
};
const onModGallery = (url) => onGallery(url) && /^\/glaze\/mods(\/|$)/.test(new URL(url).pathname);
chrome.runtime.onMessage.addListener((m, { url, frameId }) => {
  const g = m?.gallery;
  if (!g || m.galleryMod || frameId !== 0 || !onGallery(url) || onModGallery(url)) return;
  const text = (v, max) => (typeof v === 'string' && v.length <= max ? v : '');
  // The editor checks the code itself (sharing/share.js); this only keeps the sizes sane.
  const name = (v, max) => text(v, max).replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim();
  const offer = { code: text(g.code, GZ_SHARE.MAX_CODE2), name: name(g.name, 40), author: name(g.author, 39) };
  if (offer.code) galleryMedia(offer.code).catch(() => null).then((media) => chrome.storage.local.set({ galleryOffer: media ? { ...offer, media } : offer })).then(openEditor, console.warn);
});
// A gallery Look whose background is a file (`file:<h>`) this computer doesn't keep: that one file, from the gallery's fixed
// address (looks/media.js fromGallery), kept as the editor's are (put: cleaned again, named by its hash, under the total cap)
// but pending: the editor previews the Look with it, and lets it go unless the student uses the Look. → the offer's
// `media`: { h, pending? } when the file is here, { h, error } when it isn't ('full': no room); null for no file. Any
// failure still offers the Look.
const galleryMedia = async (code) => {
  if (!code.startsWith(GZ_SHARE.PREFIX2)) return null; // only a glaze2 code has parts
  const m = (await GZ_SHARE.decode(code)).parts?.x?.bg?.media;
  if (!globalThis.GZ_MEDIA) importScripts('../looks/media.js');
  const h = m && GZ_MEDIA.fileOf(m.src), area = { sync: brokerArea('sync'), local: brokerArea('local'), files: MEDIA_FILES };
  if (!h) return null;
  const had = (await GZ_MEDIA.index(area.local))[h];
  if (had && GZ_MEDIA.kindOf(had.t) === m.type) return { h, ...(had.p && { pending: true }) };
  const got = await GZ_MEDIA.fromGallery(h, m.type, { fetch: (u, i) => fetch(u, i) });
  if (!got.ok) return { h, error: got.error };
  const r = await (brokerTurn ||= GZ_CARDS.queue())(() => GZ_MEDIA.change({ op: 'put', kind: m.type, b64: got.b64, expect: h, pending: true }, area, { decode: GZ_SHARE.decode }));
  return r.ok ? { h, pending: true } : { h, error: r.error };
};

// "Use in Glaze" on the gallery's mod pages: { id, hash } only. The worker downloads that exact bundle (mods/modbundle.js
// offer: Glaze's only request to the gallery), and the editor opens on its install prompt; nothing installs until the
// student says so there.
chrome.runtime.onMessage.addListener((m, s) => {
  const g = m?.galleryMod;
  if (!g || Object.keys(m).length !== 1 || s.id !== chrome.runtime.id || s.frameId !== 0 || !s.tab || !onModGallery(s.url)) return;
  brokerIn('mods');
  GZ_MODBUNDLE.offer(g, { fetch: (u, i) => fetch(u, i), blocked })
    .then((modOffer) => (brokerTurn ||= GZ_CARDS.queue())(() => chrome.storage.local.set({ modOffer })))
    .then(openEditor, console.warn);
});

// Looks history (looks/history.js), whatever changed the theme: the popup, the editor, Ctrl+K on a course page,
// another computer through sync. A burst of edits (a color being dragged) counts once, when it has rested for
// 4 seconds. The theme from before the burst goes in too, so "Previous Look" always has the one that was left.
// Clearing goes through here as well ('clear-history'): it cancels the burst still resting, and its write
// queues behind any recording already under way, so nothing cleared comes back. The next change starts afresh.
let before = null, beforeAt = 0, rest = 0;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !['lookX', ...GZ_HISTORY.KEYS].some((k) => k in changes)) return;
  if (!before) beforeAt = Date.now();
  before ||= chrome.storage.sync.get(null).then((now) => ({ ...now, ...Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.oldValue])) }));
  clearTimeout(rest);
  rest = setTimeout(() => {
    // This burst's snapshot goes with its own write: a later burst may start before the queue gets here.
    const left = before;
    const started = beforeAt;
    mediaHistory.add(left);
    before = null;
    serial(async () => {
      // A recording that fails still lets go of the files it held: one snapshot kept here would stop every later sweep.
      try {
        const was = await left;
        const [now, { lookHistory }] = await Promise.all([chrome.storage.sync.get(null), chrome.storage.local.get('lookHistory')]);
        const at = Date.now();
        // Each theme with the parts it wore (lookX). The theme left, whose parts were in this computer's local storage, can
        // no longer be told apart from the new ones: it isn't added again, having been recorded when it was worn.
        const local = brokerArea('local');
        const [wasParts, nowParts] = await Promise.all([GZ_XPARTS.fromStored(was.lookX, local), GZ_XPARTS.fromStored(now.lookX, local)]);
        const list = GZ_HISTORY.entries(lookHistory);
        // An editor checkpoint captured edits made during this burst. Keep it ahead of the older burst origin.
        const prior = wasParts === undefined || list[0]?.at >= started ? list : GZ_HISTORY.add(list, { ...was, parts: wasParts }, at);
        await chrome.storage.local.set({ lookHistory: GZ_HISTORY.add(prior, { ...now, parts: nowParts ?? null }, at) });
      } finally { mediaHistory.delete(left); }
      sweepMedia();
    });
  }, 4000);
});
// The editor snapshots unsaved extras before replacing a Look. Share the history/clear queue, rather than racing a
// read-modify-write from options.js. A queued checkpoint owns its media until its history entry has landed.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:history-checkpoint') return;
  if (!fromEditor(s) || !trustedFrame(s, 'settings')) { reply({ ok: false, error: 'sender' }); return; }
  let theme;
  try {
    if (!m.theme || typeof m.theme !== 'object' || JSON.stringify(m.theme).length > GZ_XPARTS.MAX_JSON + (16 << 10)) throw Error();
    theme = GZ_HISTORY.theme(m.theme);
  } catch { reply({ ok: false, error: 'bad' }); return; }
  const token = {}, at = Date.now();
  mediaHistory.add(token);
  serial(async () => {
    try {
      const { lookHistory } = await chrome.storage.local.get('lookHistory');
      await chrome.storage.local.set({ lookHistory: GZ_HISTORY.add(GZ_HISTORY.entries(lookHistory), theme, at) });
      return { ok: true };
    } finally { mediaHistory.delete(token); if (!before) sweepMedia(); }
  }).then((r) => reply(r || { ok: false, error: 'write' }));
  return true;
});
chrome.runtime.onMessage.addListener((m, { url }) => {
  if (m !== 'clear-history' || !String(url).startsWith(chrome.runtime.getURL(''))) return;
  clearTimeout(rest);
  before = null;
  mediaHistory.clear(); // explicitly clearing history also releases its queued snapshots
  serial(() => chrome.storage.local.set({ lookHistory: [] }));
});
// History and favorites name kept files too: once either has changed, and no Look change is still resting, files neither
// they nor the worn Look name can go.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.lookHistory || changes.lookFavorites) && !before) sweepMedia();
  if (area === 'local' && changes.lookFavorites) catalogue();
});
// The Looks catalogue (looks/looks.js): the kept Looks' codes decoded here, once, into storage.local lookCatalog for every page
// to read. Again whenever they change, and on install and start-up for a change made while the worker was away; one Glaze
// won't wear (GZ_XPARTS.outside) is left out, as rotation passes it over. One build at a time, each from what is stored then.
let catalogTurn = Promise.resolve();
const catalogue = () => (catalogTurn = catalogTurn.then(async () => {
  const local = chrome.storage.local, { lookFavorites, [GZ_CATALOG.KEY]: was } = await local.get(['lookFavorites', GZ_CATALOG.KEY]);
  if (!was && !GZ_HISTORY.favorites(lookFavorites).length) return;
  // Earlier catalogues admitted private picture hosts. Recheck their codes once, even if no favorite changed.
  const checked = was?.publicImages === true;
  if (checked && was.sig === GZ_CATALOG.sig(lookFavorites ?? null)) return;
  const cat = await GZ_CATALOG.build(lookFavorites, (code) => GZ_SHARE.decode(code).then((g) => (GZ_XPARTS.outside(g.parts).length ? null : g)), checked ? was : null);
  await local.set({ [GZ_CATALOG.KEY]: { ...cat, publicImages: true } });
}).catch(console.warn));

// Canvas on a school's own domain (canvas.school.edu) can't be matched by address, nor can Moodle off MoodleCloud. Once the student
// approved such a site (approved, above), Glaze goes onto its host for good, so its pages are themed from the first paint as
// on *.instructure.com. Its LMS's list in storage.local is what registers it again: not every browser honors
// persistAcrossSessions, and an update may clear registrations or change Glaze's file list.
// Each LMS's own first content script (entryWith, above): Canvas's is the manifest's for *.instructure.com, Moodle's the same
// without Canvas's part (content-canvas.js). A host on both lists gets Canvas's, which holds all of Moodle's.
const canvasEntry = () => entryWith('content/content-canvas.js');
const glaze = (lms) => canvasEntry().js.filter((f) => lms === 'canvas' || f !== 'content/content-canvas.js');
// Browser match patterns cannot name a port. The content startup and every worker trust check still use the exact origin.
const hostOf = (site) => `${new URL(site).protocol}//${new URL(site).hostname}`;
const script = (id, lms) => ({ id, matches: [`${hostOf(id)}/*`], js: glaze(lms), runAt: 'document_start', allFrames: true, persistAcrossSessions: true });
// Ultra on a school's own host: where the manifest's Ultra entry takes Blackboard's hosts only, each approved Ultra site gets
// that entry's script on its /ultra pages. Safari's entry takes /ultra on every host, so there it would run twice.
const ultraEntry = () => entryWith('content/content-ultra.js');
const ultraEverywhere = () => ultraEntry().matches.some((p) => p.startsWith('https://*/'));
const ultraScript = (origin) => ({ id: `ultra:${origin}`, matches: [`${hostOf(origin)}/ultra`, `${hostOf(origin)}/ultra/*`], js: ultraEntry().js, runAt: 'document_start', allFrames: true, persistAcrossSessions: true });
// A listed site on its LMS's own host (an approval from before that host was built in) has the manifest's entry already;
// an entry that is no address gets nothing.
const builtInHost = (kind, site) => { try { return GZ_BUILT_IN(kind, new URL(`https://${new URL(site).hostname}`)); } catch { return true; } };
// Storage and registration change one at a time: two tabs can report the same host together.
let queue = Promise.resolve();
const serial = (f) => (queue = queue.then(f).catch(console.warn));
// Where Glaze holds every https site but its manifest has no detector (Chrome, Edge, Firefox with All sites, or an all-site
// grant kept from before 3.4.0), it registers content/detect.js itself, so the question (settings/page/consent.js) asks on each
// school's pages as Safari's does. The built-in hosts have Glaze already.
const DETECTOR = 'gz-detect';
const staticDetector = () => contentScripts().some((c) => c.js.length === 1 && c.js[0] === 'content/detect.js');
const builtInHosts = () => (chrome.runtime.getManifest().host_permissions || []).filter((p) => /^https:\/\/\*\.[^/]+\/\*$/.test(p) && LMS.some((k) => GZ_BUILT_IN(k, new URL(p.replace('*.', 'x.').slice(0, -1)))));
const detector = () => ({ id: DETECTOR, matches: [ALL_SITES], excludeMatches: builtInHosts(), js: ['content/detect.js'], runAt: 'document_start', persistAcrossSessions: true });
// What a registration does, as the browser hands it back: Chrome fills in its defaults and sorts its match patterns,
// Firefox leaves them out and names each file by its full address.
const shape = (s) => JSON.stringify([[...s.matches || []].sort(), [...s.excludeMatches || []].sort(), (s.js || []).map((f) => packaged(f).replace(/^\//, '')), s.css || [],
  s.runAt || 'document_idle', !!s.allFrames, s.persistAcrossSessions !== false, s.world || 'ISOLATED', !!s.matchOriginAsFallback]);
// The registrations become `want` (`have`: what is registered, by id) with none of them missing at any moment, as a page can
// load between any two calls: a changed one is updated in place, then the missing ones added, then the rest removed. A
// browser without updateContentScripts replaces each changed one on its own.
const reconcile = async (want, have, still = async () => true) => {
  const changed = want.filter((s) => have.has(s.id) && shape(have.get(s.id)) !== shape(s));
  let replace = changed, current = have;
  if (changed.length && chrome.scripting.updateContentScripts) {
    await chrome.scripting.updateContentScripts(changed.map((s) => {
      const next = { ...s };
      // Updates retain omitted fields. Reset old values, but do not send newer API fields to browsers that never had them.
      for (const [k, v] of Object.entries({ js: [], css: [], excludeMatches: [], runAt: 'document_idle', allFrames: false,
        persistAcrossSessions: true, world: 'ISOLATED', matchOriginAsFallback: false }))
        if (s[k] === undefined && have.get(s.id)[k] !== undefined) next[k] = v;
      return next;
    }));
    // Chromium can resolve an update while retaining the old world. Replace only ids whose update did not take.
    current = new Map((await chrome.scripting.getRegisteredContentScripts({ ids: changed.map((s) => s.id) })).map((s) => [s.id, s]));
    replace = changed.filter((s) => !current.has(s.id) || shape(current.get(s.id)) !== shape(s));
  }
  for (const s of replace) {
    if (current.has(s.id)) await chrome.scripting.unregisterContentScripts({ ids: [s.id] });
    await chrome.scripting.registerContentScripts([s]);
  }
  const todo = want.filter((s) => !have.has(s.id));
  if (todo.length) await chrome.scripting.registerContentScripts(todo);
  const gone = [...have.keys()].filter((id) => !want.some((s) => s.id === id));
  if (gone.length && await still()) await chrome.scripting.unregisterContentScripts({ ids: gone });
};
// What a pass decides from: the lists and the switches whose changes start one (below).
const passInputs = () => Promise.all([chrome.storage.local.get(['canvas', 'moodle', 'ultra']), chrome.storage.sync.get(['enabled', 'enhance']).catch(() => null)]);
const ensure = async () => {
  const [stored, switches] = await passInputs(), read = JSON.stringify([stored, switches]);
  // A write since this pass read them (the second of a restore's two writes) has a pass of its own coming. Acting on the
  // earlier read would unregister sites the lists name again, and a page loading before that pass would get no Glaze.
  const still = async () => JSON.stringify(await passInputs()) === read;
  const on = await glazeOn();
  // Only sites whose host Glaze holds: without <all_urls> each is a grant the student can take back (on Firefox a built-in
  // host too). The lists stay, so a grant later brings everything back.
  const everywhere = !!chrome.runtime.getManifest().host_permissions?.includes('<all_urls>');
  const held = async (list) => (everywhere ? list : (await Promise.all(list.map(async (site) => {
    try { return await granted(`${hostOf(site)}/*`) ? site : null; } catch { return null; }
  }))).filter(Boolean));
  const listed = (kind) => (Array.isArray(stored[kind]) ? stored[kind] : []);
  const own = (kind) => listed(kind).filter((site) => !builtInHost(kind, site));
  const canvas = on ? await held(listed('canvas')) : [], sites = on ? await held([...new Set([...own('canvas'), ...own('moodle')])]) : [];
  // Ultra sites stay registered while Glaze is off, as the manifest's Ultra entry does: content.js keeps to the switch.
  const ultra = ultraEverywhere() ? [] : [...new Set((await held(own('ultra'))).map(hostOf))].map(ultraScript);
  const detect = !staticDetector() && await granted(ALL_SITES);
  // Gradescope's own pages get Glaze only while Glaze and enhance.gradescope are on (planner/gradescope.js, planner/page/gradescope.js).
  const gs = await gradescopeOn() && await reachable(GZ_GRADESCOPE.HOST);
  // Pearson's homework and launch pages likewise, only while a Pearson switch is on and all three of its hosts are held.
  const pearsonAccess = (await Promise.all(GZ_PEARSON_EMBED_LIB.hosts.map(reachable))).every(Boolean);
  const pe = await pearsonOn() && pearsonAccess;
  // The notes app's Course notes button (planner/page/notes-home.js) on Canvas sites' course pages, only while Glaze and Notes
  // are on, so the first content script carries nothing for it, for the sites known now.
  const notes = await switchOn('notes') && notesHome(canvas);
  // Google Calendar sync's page side (planner/page/gcal.js) on Canvas sites' and Blackboard Ultra's top frames, only while
  // connected, so the first content script carries nothing for it, for the sites known now.
  const first = canvasEntry();
  const gcal = GZ_GCAL.ON && (await chrome.storage.local.get('gcal')).gcal?.cal && { id: GCAL_PAGE, js: ['planner/page/gcal.js'], runAt: 'document_idle', persistAcrossSessions: true,
    excludeMatches: first.exclude_matches || [], matches: [...new Set([...first.matches, ...canvas, ...ultraEntry().matches, ...ultra.flatMap((s) => s.matches)])] };
  // A site taken off its list (Settings' Sites, Reset everything), or whose host was taken back, loses its registration here.
  const have = new Map((await chrome.scripting.getRegisteredContentScripts()).map((s) => [s.id, s]));
  if (!await still()) return;
  // Unregistering does not remove scripts already in a document. Those documents follow this device's grant too.
  // Written only when it changes, so a new install or Reset everything (no access, nothing stored) writes nothing.
  if (((await chrome.storage.local.get('pearsonAccess')).pearsonAccess === true) !== pearsonAccess) await chrome.storage.local.set({ pearsonAccess });
  await reconcile([...sites.map((id) => script(id, canvas.includes(id) ? 'canvas' : 'moodle')), ...ultra, ...detect ? [detector()] : [], ...gs ? [GRADESCOPE] : [], ...pe ? PEARSON : [], ...notes ? [notes] : [], ...gcal ? [gcal] : []], have, still);
  // Notes turned on: course homes already open get its button now (notesHomeInto), not at their next load.
  if (notes && !have.has(NOTES_HOME)) await notesHomeInto(notes);
};
const GCAL_PAGE = 'gz-gcal';
// The hook into open tabs' top frames on its own sites' course pages (or the tabs named), never an excluded host; it checks
// the path and the switch itself.
const notesHomeInto = async (s, tabs) => {
  for (const t of tabs || await Promise.resolve().then(() => chrome.tabs.query({ url: s.matches })).catch(() => [])) {
    if (s.excludeMatches.some((p) => String(t.url).startsWith(p.slice(0, -1)))) continue;
    await chrome.scripting.executeScript({ target: { tabId: t.id, frameIds: [0] }, files: s.js }).catch(() => {});
  }
};
const NOTES_HOME = 'gz-notes-home';
const notesHome = (canvas) => {
  const first = canvasEntry();
  return { id: NOTES_HOME, js: ['planner/page/notes-home.js'], runAt: 'document_idle', persistAcrossSessions: true, excludeMatches: first.exclude_matches || [],
    matches: [...new Set([...first.matches, ...canvas.map((p) => `${new URL(p).protocol}//${new URL(p).hostname}/*`)].map((p) => p.replace(/\/\*$/, '/courses/*')))] };
};
// What the manifest's Pearson entries were until Pearson became a grant the switches ask for.
const PEARSON = [
  { id: 'gz-pearson', matches: ['https://mylab.pearson.com/Student/PlayerHomework.aspx*', 'https://mylab.pearson.com/Student/OverviewHomework.aspx*',
    'https://tdx.acs.pearson.com/assignment/assignmentplayer.aspx*', 'https://tdx.acs.pearson.com/Player/Player.aspx*'],
  css: ['content/motion.css', 'looks/page/surfaces.css', 'looks/page/lookx.css', 'vendor/mathlive/mathlive-static.css', 'content/pearson.css', 'pearson/embed.css'],
  js: ['core/color.js', 'core/i18n.js', 'core/motion.js', 'looks/fonts.js', 'looks/surfaces.js', 'content/defaults.js', 'core/ui.js', 'looks/lookx.js',
    'looks/lookparts.js', 'looks/motionx.js', 'pearson/adapter.js', 'content/pearson.js', 'pearson/embed.js', 'pearson/embedded.js'],
  runAt: 'document_start', allFrames: true, persistAcrossSessions: true },
  { id: 'gz-pearson-launch', matches: ['https://socket.pearsoned.com/uiservice/opener*'], css: ['pearson/embed.css'], js: ['pearson/embed.js', 'pearson/launch.js'],
    runAt: 'document_start', allFrames: true, persistAcrossSessions: true },
];
const GRADESCOPE = { id: 'gz-gradescope', matches: ['https://www.gradescope.com/*'], js: ['diagnostics/capture.js', 'core/color.js', 'core/i18n.js', 'looks/fonts.js', 'looks/surfaces.js', 'content/defaults.js', 'planner/gradescope.js', 'planner/page/gradescope.js'], runAt: 'document_idle', persistAcrossSessions: true };
(globalThis.GZ_LAZY?.storageFence || chrome.storage.onChanged).addListener((changes, area) => {
  if (area === 'local' && (changes.canvas || changes.moodle || changes.ultra)) dropSiteLists();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === 'sync' && (changes.enhance || changes.enabled)) || (area === 'local' && (changes.canvas || changes.moodle || changes.ultra))) serial(ensure);
});
// Gradescope's switch (or the last Pearson one) turned off (Settings, Reset everything, another device): its grant goes back, as no other part of Glaze
// reaches it and it isn't a required host. Glaze off as a whole keeps it, for when Glaze is on again.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !changes.enhance) return;
  const on = (v) => GZ_SANITIZE({ enhance: v }).enhance.gradescope;
  if (on(changes.enhance.oldValue) && !on(changes.enhance.newValue)) GZ_SITE.handBack(GZ_SITE.address(GZ_GRADESCOPE.HOST)).catch(() => {});
  // The last Pearson switch off: its three hosts go back the same way.
  const pearson = (v) => PEARSON_SWITCHES.some((k) => GZ_SANITIZE({ enhance: v }).enhance[k]);
  if (pearson(changes.enhance.oldValue) && !pearson(changes.enhance.newValue)) for (const h of GZ_PEARSON_EMBED_LIB.hosts) GZ_SITE.handBack(GZ_SITE.address(h)).catch(() => {});
});
// Defaults are an install transaction, independent of whether a page already wrote its layout or migrated its dock.
// Its local intent survives worker restarts. Navigation uses a local fallback until a real sync preference is present.
// Removals use separate sync keys: a device still starting up never uploads defaults over another device's choices.
// They keep a removed starter from returning in a Dashboard that is still the untouched seed (resumeDefaults); a board its
// student has edited on this device is hers, whatever another device later removes or empties.
const STARTER_TILES = ['pet', 'timer', 'notes', 'quotes']; // core/widgets.js STARTER
const defaultEdits = async (m, { local, sync }) => {
  const patch = {};
  for (const o of m.ops || []) {
    if (m.key && ['settings', 'todo'].includes(o.id) && ['remove', 'undock', 'dock'].includes(o.op))
      patch[`starterOff:${m.key}:${o.id}`] = o.op !== 'dock';
    if (!m.fill && ['dash', 'cdash'].includes(o.s)) {
      patch[`starterOff:${o.s}:cards`] = true;
      if ([...STARTER_TILES, 'todo'].includes(o.id) && typeof o.set?.on === 'boolean')
        patch[`starterOff:${o.s}:${o.id}`] = !o.set.on;
      if (GZ_WIDGETS.course(o.id) && (o.remove || typeof o.set?.on === 'boolean'))
        patch[`starterOff:${o.s}:${o.id}`] = o.remove === true || !o.set.on;
    }
  }
  const boards = [...new Set((m.ops || []).filter((o) => !m.fill && ['dash', 'cdash'].includes(o.s)).map((o) => o.s))];
  if (boards.length) {
    const lay = GZ_WIDGETS.apply((await local.get('widgetLayout')).widgetLayout, m);
    for (const b of boards) patch[`starterOff:${b}:empty`] = !lay.boards[b].some((t) => t.on);
  }
  // Only what changes: a tile moved by its arrow keys sends an op a press, and sync takes 120 writes a minute, past which
  // every sync write fails (this layout's, the editor's) until the minute is out.
  const had = Object.keys(patch).length ? await sync.get(Object.keys(patch)) : {};
  for (const k of Object.keys(patch)) if (had[k] === patch[k]) delete patch[k];
  return !Object.keys(patch).length || await sync.set(patch);
};
const resumeDefaults = async (force = false) => {
  // Seeding has settled once no install is pending; from then on only a change (a forced call) has anything to apply, and a
  // broker turn reads none of sync, nor the layout (every broker message comes through here).
  if (!force && !(await chrome.storage.local.get('freshDefaults')).freshDefaults?.pending) return;
  const local = await chrome.storage.local.get(['freshDefaults', 'freshDefaultAccount', 'widgetLayout', 'earlyWidgetEdits', 'starterTouched']);
  let state = local.freshDefaults;
  if (!force && !state?.pending) return;
  state ||= { fresh: false, pending: false };
  const sync = await chrome.storage.sync.get(null), patch = {};
  let lay = local.widgetLayout, touched = local.starterTouched || []; // the starter boards its student has edited here
  // Old versions kept starter=true after edits and recorded no per-board intent. Preserve those existing layouts;
  // guessing from positions would mistake automatic placement for an edit (or miss a change to a starter's switch).
  if (lay?.starter === true && !Array.isArray(local.starterTouched) && !state.pending) patch.starterTouched = touched = ['dash', 'cdash'];
  else if (state.pending && !Array.isArray(local.starterTouched)) patch.starterTouched = touched = [];
  // A layout stored by an earlier version can lack boards added since (cdash); read it as the pages do.
  if (lay && !(GZ_WIDGETS.BOARDS.every((b) => Array.isArray(lay.boards?.[b])) && Array.isArray(lay.filled))) lay = GZ_WIDGETS.layout(lay, GZ_WIDGETS.mods(lay));
  if (state.pending) {
    if (!lay || local.earlyWidgetEdits) {
      lay = state.fresh ? GZ_WIDGETS.fresh() : GZ_WIDGETS.kept(sync.enhance?.widgets);
      const early = local.earlyWidgetEdits;
      if (early) {
        const ops = Object.values(early.ops);
        const edited = ['dash', 'cdash'].filter((b) => ops.some((o) => o.s === b)); // a student's choices made before the install event
        if (edited.length) patch.starterTouched = touched = [...new Set([...touched, ...edited])];
        for (let i = 0; i < ops.length; i += 64) lay = GZ_WIDGETS.apply(lay, { ops: ops.slice(i, i + 64) }, early.more);
        lay = GZ_WIDGETS.apply(lay, { ops: [], widths: early.widths, music: early.music }, early.more);
        if (early.order) lay.tiles.sort((a, b) => early.order.indexOf(a.id) - early.order.indexOf(b.id));
        patch.earlyWidgetEdits = null;
      }
    }
    state = { ...state, pending: false };
  }
  if ((state.fresh || lay?.starter === true) && lay) {
    const ops = [];
    for (const b of ['dash', 'cdash']) {
      // Only a seed nobody has arranged: a board edited here (touched) keeps what its student made of it.
      if (lay.starter !== true || touched.includes(b)) continue;
      const empty = sync[`starterOff:${b}:empty`] === true;
      // "Emptied" is about the starters; other widgets and course cards go only by a flag of their own.
      for (const t of lay.boards[b]) if (sync[`starterOff:${b}:${t.id}`] === true || (empty && STARTER_TILES.includes(t.id)))
        ops.push({ s: b, id: t.id, ...(GZ_WIDGETS.course(t.id) ? { remove: true } : { set: { on: false } }) });
    }
    for (let i = 0; i < ops.length; i += 64) lay = GZ_WIDGETS.apply(lay, { ops: ops.slice(i, i + 64) });
    for (const b of ['dash', 'cdash']) if (sync[`starterOff:${b}:cards`] === true && !lay.filled.includes(b)) lay = { ...lay, filled: [...lay.filled, b] };
    const account = state.fresh && (state.account || local.freshDefaultAccount);
    if (account && GZ_SIDEBAR.parse(account)) {
      state = { ...state, account };
      const before = (await chrome.storage.local.get(account))[account];
      if (before) {
        let rec = GZ_SIDEBAR.clean(before);
        if (!state.dockDone) {
          if (!Object.hasOwn(rec.dest, 'settings')) rec = GZ_SIDEBAR.apply(rec, [{ op: 'dock', id: 'settings' }]);
          state = { ...state, dockDone: true };
        }
        if (JSON.stringify(rec) !== JSON.stringify(before)) patch[account] = { ...rec, rev: (rec.rev + 1) % 2 ** 31 };
      }
    }
  }
  // Earlier starter installs have no transaction record, and each device can have a different first account.
  // A synced removal still applies to its matching existing record, without granting any new seeding authority.
  for (const [k, v] of Object.entries(sync)) {
    const id = k.endsWith(':settings') ? 'settings' : k.endsWith(':todo') ? 'todo' : '';
    const account = k.startsWith('starterOff:sidebar:') && id ? k.slice(11, -id.length - 1) : '';
    if (v !== true || !GZ_SIDEBAR.parse(account)) continue;
    const before = patch[account] || (await chrome.storage.local.get(account))[account];
    if (!before) continue;
    const rec = GZ_SIDEBAR.apply(before, [{ op: 'remove', id }]);
    if (JSON.stringify(rec) !== JSON.stringify(before)) patch[account] = { ...rec, rev: (rec.rev + 1) % 2 ** 31 };
  }
  if (JSON.stringify(lay) !== JSON.stringify(local.widgetLayout)) patch.widgetLayout = lay;
  if (local.freshDefaults && JSON.stringify(state) !== JSON.stringify(local.freshDefaults)) patch.freshDefaults = state;
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
};
const keepWidgets = async (fresh, provisional = false) => {
  const local = await chrome.storage.local.get(['freshDefaults', 'widgetLayout']);
  if (provisional && !local.freshDefaults) {
    if (!local.widgetLayout) {
      const { enhance } = await chrome.storage.sync.get('enhance');
      await chrome.storage.local.set({ widgetLayout: GZ_WIDGETS.kept(enhance?.widgets), earlyWidgetEdits: { ops: {} } });
    }
    return;
  }
  if (!local.freshDefaults)
    await chrome.storage.local.set({ freshDefaults: { fresh, pending: true } });
  await resumeDefaults();
};
// Course tabs' place became 'auto' (navigation/coursetabs.js). The editor saved the whole tabs group, so a stored 'above' is mostly
// the old default: it moves to 'auto' once, on the update ('auto' is 'above' but under a top bar holding the tabs). Done is
// kept locally and in sync, set on install too: another device must not migrate a newer synced 'above' choice again.
const tabsAuto = async (update) => {
  const { migrated = [] } = await chrome.storage.local.get('migrated');
  if (Array.isArray(migrated) && migrated.includes('tabs-auto')) return;
  const { tabs, tabsAutoMigrated } = await chrome.storage.sync.get(['tabs', 'tabsAutoMigrated']);
  if (!tabsAutoMigrated) await chrome.storage.sync.set({ tabsAutoMigrated: true, ...(update && tabs?.at === 'above' ? { tabs: { ...tabs, at: 'auto' } } : {}) });
  await chrome.storage.local.set({ migrated: [...(Array.isArray(migrated) ? migrated : []), 'tabs-auto'] });
};
// Expressive is the new default. The editor saved whole groups, so migrate the old Subtle value once, while preserving
// Off (including 1.0's three disabled switches). The synced marker protects later choices on this device and other ones.
const motionExpressive = async () => {
  const { motion, motionExpressiveMigrated } = await chrome.storage.sync.get(['motion', 'motionExpressiveMigrated']);
  if (motionExpressiveMigrated === true) return;
  const kept = motion && typeof motion === 'object' && !Array.isArray(motion) ? motion : null;
  const off = kept && (kept.level === 'off' || kept.level == null && ['enter', 'hover', 'transitions'].every((k) => kept[k] === false));
  const level = off ? 'off' : GZ_DEFAULTS.motion.level;
  // With no stored group, the schema supplies Expressive; leave late synced Off preferences free to arrive.
  await chrome.storage.sync.set({ motionExpressiveMigrated: true, ...(kept && kept.level !== level ? { motion: { ...kept, level } } : {}) });
};
chrome.runtime.onInstalled.addListener((d) => {
  if (['install', 'update'].includes(d?.reason)) tabsAuto(d.reason === 'update').catch(() => {});
  if (['install', 'update'].includes(d?.reason)) motionExpressive().catch(() => {});
  // Mark fresh installs too: a later update must not mistake their untouched starter layout for a pre-change device.
  const seeded = ['install', 'update'].includes(d?.reason)
    ? (brokerTurn ||= GZ_CARDS.queue())(() => keepWidgets(d.reason === 'install')).catch(() => {}) : Promise.resolve();
  serial(async () => { await seeded; await ensure(); });
  if (d?.reason === 'update') sweepMedia(true);
  moveChannelKeys().catch(() => {});
  if (d?.reason === 'update') { serial(perSite); pointerToLook(); }
  if (['install', 'update'].includes(d?.reason)) lightUp().catch(console.warn);
  if (d?.reason === 'install') firstRun();
  catalogue();
});
chrome.runtime.onStartup.addListener(() => { (brokerTurn ||= GZ_CARDS.queue())(() => keepWidgets(false, true)).catch(() => {}); serial(ensure); moveChannelKeys().catch(() => {}); sweepMedia(); pointerToLook(); catalogue(); });
GZ_DIAG_STORE.watch(chrome);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith('starterOff:')))
    (brokerTurn ||= GZ_CARDS.queue())(() => resumeDefaults(true)).catch(() => {});
});
// Due this week is kept per site (`dueWeek:<origin>`: { at, list }, content.js dueWeek). planner/todo.js still hands a Canvas
// planner's list over as Glaze 3.3.4 kept the one list, whichever site asked last (dueWeek, dueWeekAt, dueWeekFrom).
const dueBySite = ({ dueWeek, dueWeekAt, dueWeekFrom, ...patch }) => {
  try {
    const u = new URL(dueWeekFrom);
    if (Array.isArray(dueWeek) && u.protocol === 'https:' && u.origin === dueWeekFrom)
      patch[`dueWeek:${u.origin}`] = { at: Number(dueWeekAt) || 0, list: dueWeek };
  } catch { /* old invalid source: discard it */ }
  return patch;
};
// The retired pointer setting moves once into the worn Look, without replacing parts we cannot read. Keep the original
// bytes and proposed parts: a worker can stop after local's large-parts write and before sync's hash and extras commit.
const pointerToLook = () => (brokerTurn ||= GZ_CARDS.queue())(async () => {
  const area = { sync: brokerArea('sync'), local: brokerArea('local') };
  const { pointerMove } = await area.local.get('pointerMove');
  const { extras, lookX = '' } = await area.sync.get(['extras', 'lookX']);
  const restore = async (move) => {
    if (typeof move?.before !== 'string' || !GZ_XPARTS.same(move.source, lookX) || lookX?.h !== GZ_XPARTS.hash(move.before)) return true;
    if ((await area.local.get('lookX')).lookX === move.before) return true;
    if (!GZ_XPARTS.same((await area.sync.get('lookX')).lookX, lookX)) return false;
    return area.local.set({ lookX: move.before });
  };
  if (!await restore(pointerMove)) return;
  if (!extras || typeof extras !== 'object' || !Object.hasOwn(extras, 'cursor')) {
    if (pointerMove && !pointerMove.done) await area.local.set({ pointerMove: { done: true } });
    return;
  }
  const { cursor, ...rest } = extras;
  const still = async () => {
    const now = await area.sync.get(['extras', 'lookX']);
    return GZ_XPARTS.same(now.lookX ?? '', lookX) && GZ_XPARTS.same(now.extras, extras);
  };
  const done = async () => { if (await still() && await area.sync.set({ extras: rest })) await area.local.set({ pointerMove: { done: true } }); };
  if (pointerMove?.done) return done();
  const set = typeof cursor === 'string' && cursor !== 'off' && GZ_MX.POINTERS.includes(cursor) ? cursor : null;
  if (!set) return done();
  let parts;
  if (pointerMove?.cursor === cursor && GZ_XPARTS.same(pointerMove.source, lookX)
    && GZ_XPARTS.same(GZ_XPARTS.bundle(pointerMove.parts), pointerMove.parts)) parts = pointerMove.parts;
  else {
    const P = await GZ_XPARTS.fromStored(lookX, area.local);
    if (P === undefined || (lookX !== '' && !P)) return;
    if (P?.x?.pointer) return done();
    parts = { ...P, x: { ...P?.x, pointer: set } };
    const before = await GZ_XPARTS.stored(lookX, area.local);
    if (before === undefined || !await area.local.set({ pointerMove: { source: lookX, cursor, parts, before } })) return;
  }
  // A sync arrival during packing must not restore the Look or settings that were read before it.
  const guarded = { sync: { ...area.sync, set: async (p) => await still() && area.sync.set(p) },
    local: { ...area.local, set: async (p) => await still() && area.local.set(p) } };
  if (await GZ_XPARTS.write(guarded, parts, { extras: rest })) await area.local.set({ pointerMove: { done: true } });
  else await restore((await area.local.get('pointerMove')).pointerMove);
}).catch(() => {});
// Ordinary service-worker wakes do not fire onStartup. Retry after initialisation; a failed retry must not stop the worker.
Promise.resolve().then(pointerToLook).catch(() => {});
// A course's saved or gallery Look an earlier 4.0 kept in courses.looks moves to courseLooks (looks/looks.js move) whenever the worker
// starts, before a 3.x device on the same sync account writes it away; one write, none once moved, a refused one tried again.
// With it, the kept Looks of courses a 3.x device just gave a built-in one go (looks/looks.js picked, clear), courses written only if moved.
// A pick waits here until the worker gets to it; a change to that course's courseLooks first (a 4.0 pick, newer) drops it.
const builtinPicks = new Map();
const moveCourseLooks = () => (brokerTurn ||= GZ_CARDS.queue())(async () => {
  const pending = [...builtinPicks];
  const s = GZ_SANITIZE(await chrome.storage.sync.get(['courses', 'courseLooks']));
  // A pick that arrives during this read needs the next snapshot; a cancelled or replaced one must not use this one.
  const picks = [];
  for (const [cid, pick] of pending) if (builtinPicks.get(cid) === pick) {
    builtinPicks.delete(cid);
    picks.push([cid, pick.name]);
  }
  const moved = GZ_CATALOG.move(s), cleared = GZ_CATALOG.clear(s, picks);
  if (moved || cleared) await chrome.storage.sync.set({ ...(moved && { version: 2, courses: s.courses }), courseLooks: s.courseLooks });
});
Promise.resolve().then(moveCourseLooks).catch(() => {});
// And whenever courses change (a restore, a device on an earlier 4.0 or on 3.x): nothing to do writes nothing.
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'sync') return;
  if (c.courseLooks) for (const cid of builtinPicks.keys()) if (c.courseLooks.oldValue?.[cid] !== c.courseLooks.newValue?.[cid]) builtinPicks.delete(cid);
  if (!c.courses) return;
  for (const [cid, name] of GZ_CATALOG.picked(c.courses.oldValue, c.courses.newValue)) builtinPicks.set(cid, { name });
  moveCourseLooks().catch(() => {});
});
// Once, on the update from 3.3.4: that one list goes under its site, and Ultra's one ten-minute gate for its course list
// (seenCoursesAt) goes, now that each Ultra site has its own (`seenCoursesAt <origin>`, content-ultra.js record).
const perSite = async () => {
  const old = await chrome.storage.local.get(['dueWeek', 'dueWeekAt', 'dueWeekFrom', 'seenCoursesAt']);
  if (!Object.keys(old).length) return;
  const { seenCoursesAt, ...moved } = dueBySite(old);
  const kept = await chrome.storage.local.get(Object.keys(moved));
  for (const k of Object.keys(moved)) if (Number(kept[k]?.at) >= moved[k].at) delete moved[k];
  if (Object.keys(moved).length) await chrome.storage.local.set(moved);
  await chrome.storage.local.remove(Object.keys(old));
};

// ---- Asking first ---------------------------------------------------------------------------------------------------
// A page that looks like an LMS, from a tab's top frame: content/detect.js's 'canvas', 'moodle' or 'ultra', or content.js's 'ultra'
// from an /ultra page off Blackboard's own hosts (Safari's any-host Ultra entry). On a site the student approved, Glaze goes
// into that page now (a registration an update dropped) and stays registered. Anywhere else the page only makes its site a
// candidate: with Glaze on, and no Not now there in the past week, Glaze asks on the page (settings/page/consent.js). Nothing is
// registered, read or recorded before Yes.
const LMS = ['canvas', 'moodle', 'ultra'];
const LATER = 7 * 864e5;
const glazeOn = () => chrome.storage.sync.get('enabled').then((r) => r.enabled !== false, () => false);
const pageOf = (s) => (s.documentId ? { tabId: s.tab.id, documentIds: [s.documentId] } : { tabId: s.tab.id, frameIds: [0] });
// A candidate's or an answer's page: a tab's top frame on https, and for Ultra an /ultra address. → its URL, or null.
const askedAt = (kind, s) => {
  if (!LMS.includes(kind) || s.id !== chrome.runtime.id || s.frameId !== 0 || !s.tab) return null;
  let u;
  try { u = new URL(s.url); } catch { return null; }
  return u.protocol === 'https:' && (kind !== 'ultra' || !!ultraAt(s)) ? u : null;
};
// The site on its LMS's list, with no Not now left for it, and registered. Without <all_urls> (Chrome), only once Glaze holds
// the site's host: the browser's grant comes first.
const reaches = (u) => chrome.runtime.getManifest().host_permissions?.includes('<all_urls>') || granted(`${u.origin}/*`);
const approve = (kind, u) => serial(async () => {
  const { [kind]: list = [], askLater = {} } = await chrome.storage.local.get([kind, 'askLater']);
  if (!await glazeOn() || !await reaches(u)) return;
  if (!list.includes(siteKey(kind, u))) await writeSiteLists(chrome.storage.local.set({ [kind]: [...list, siteKey(kind, u)] }));
  else dropSiteLists();
  if (Object.hasOwn(askLater, u.origin)) await chrome.storage.local.set({ askLater: Object.fromEntries(Object.entries(askLater).filter(([o]) => o !== u.origin)) });
  await ensure();
});
// Glaze's first content script, into the page that asked rather than whatever its tab has gone on to, then a Canvas site's
// hook for the notes app (registration covers its next pages). `bar`: the question brought core/i18n.js in, which can't run twice.
// Ultra's goes onto its /ultra pages only, as its registration does.
const glazeInto = async (kind, s, bar) => {
  if (kind === 'ultra' && !/^\/ultra(\/|$)/.test(new URL(s.url).pathname)) return;
  // An all-host /ultra entry may already be waiting in content.js after detecting another LMS's markup.
  const live = await chrome.scripting.executeScript({ target: pageOf(s), func: () => !!window.__gzGlaze }).then((r) => r?.[0]?.result, () => true);
  if (live || !await glazeOn() || !await approved(kind, new URL(s.url))) return;
  const first = chrome.scripting.executeScript({ target: pageOf(s), files: (kind === 'ultra' ? ultraEntry().js : glaze(kind)).filter((f) => !bar || f !== 'core/i18n.js'), injectImmediately: true }).catch(console.warn);
  if (kind === 'canvas') serial(async () => { if (await switchOn('notes')) { await first; await notesHomeInto(notesHome([siteKey(kind, new URL(s.url))]), [s.tab]); } });
};
// The question, in the page's language and the student's palette. content/detect.js's pages have none of Glaze's words yet;
// Ultra's first content script has them (core/i18n.js), where the manifest puts it on /ultra everywhere (Safari).
const ask = async (kind, s) => {
  const run = (o) => chrome.scripting.executeScript({ target: pageOf(s), injectImmediately: true, ...o }).then((r) => r?.[0]?.result);
  const wordsIn = (kind === 'ultra' && ultraEverywhere()) || await run({ func: () => typeof GZ_I18N !== 'undefined' });
  await run({ files: wordsIn ? ['settings/page/consent.js'] : ['core/i18n.js', 'settings/page/consent.js'] });
  const words = await run({ func: () => globalThis.GZ_CONSENT?.words() });
  if (typeof words === 'string' && words.startsWith('i18n/') && LOADABLE.has(words)) await run({ files: [words] });
  const st = GZ_SANITIZE(await chrome.storage.sync.get(['colors', 'auto', 'presets']));
  if (!await glazeOn()) return;
  await run({ func: (k, look) => globalThis.GZ_CONSENT?.show(k, look), args: [kind, { dark: GZ_ACTIVE_COLORS(st, true), light: GZ_ACTIVE_COLORS(st, false) }] });
};
chrome.runtime.onMessage.addListener((m, s) => {
  const u = typeof m === 'string' && askedAt(m, s);
  if (!u) return;
  (async () => {
    if (!await glazeOn()) return;
    if (await approved(m, u)) {
      if (m !== 'ultra' || !ultraEverywhere()) {
        if (GZ_BUILT_IN(m, u)) approve(m, u); // remember a built-in site for its optional hooks
        else serial(ensure); // detection cannot grant consent again after Remove
        await glazeInto(m, s, false);
      }
      return;
    }
    if (!await glazeOn() || (await chrome.storage.local.get('askLater')).askLater?.[u.origin] > Date.now()) return;
    await ask(m, s);
  })().catch(console.warn);
});
// The answer (settings/page/consent.js, after a real click on its page): 'yes' approves the site, registers it and puts Glaze in
// the page (on Safari's Ultra, content.js waiting there starts by itself once the site is on the list); 'join' puts Glaze in
// a page whose site was approved in another tab; 'later' is Not now, kept for the 50 sites put off last.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:consent') return;
  (async () => {
    const u = askedAt(m.kind, s);
    if (!u || !['yes', 'join', 'later'].includes(m.op) || !await glazeOn()) return { ok: false };
    if (m.op === 'later') {
      return serial(async () => {
        const { askLater = {} } = await chrome.storage.local.get('askLater');
        const kept = Object.entries(askLater).filter(([o, until]) => o !== u.origin && until > Date.now()).slice(-49);
        await chrome.storage.local.set({ askLater: Object.fromEntries([...kept, [u.origin, Date.now() + LATER]]) });
        return { ok: true };
      });
    }
    if (m.op === 'yes' && await glazeOn()) await approve(m.kind, u);
    if (!await approved(m.kind, u)) return { ok: false };
    if (m.kind !== 'ultra' || !ultraEverywhere()) glazeInto(m.kind, s, true);
    return { ok: true };
  })().then((r) => reply(r || { ok: false }), () => reply({ ok: false }));
  return true;
});
// Settings' Sites (options.js), from the editor's own tab. Remove takes a site off every list, unregisters it and forgets the
// courses and the due list Glaze read there (the student's own notes and tasks stay); Reset everything empties the lists and
// the Not nows. Pages open on a site removed keep Glaze until they reload, refused by every check above meanwhile.
const forget = async (origin) => {
  await mcpClearReads(origin);
  if (!(await (brokerTurn ||= GZ_CARDS.queue())(() => rimeMemory().purgeCourses({ origin }))).ok) return false;
  const used = await ultraUsed(origin);
  const u = new URL(origin);
  const got = await chrome.storage.local.get([...LMS, 'seenCourses', 'courseSlots', 'todoCache']);
  const patch = {};
  for (const kind of LMS) if (Array.isArray(got[kind]) && got[kind].includes(siteKey(kind, u))) patch[kind] = got[kind].filter((x) => x !== siteKey(kind, u));
  // Its courses: Ultra's by the site each names, Canvas's and Moodle's by their keys.
  const mine = ([k, c]) => c?.site === origin || k.startsWith(`canvas:${origin}/`) || k.startsWith(`moodle:${origin}/`);
  const seen = Object.entries(got.seenCourses || {});
  if (seen.some(mine)) {
    patch.seenCourses = Object.fromEntries(seen.filter((e) => !mine(e)));
    const slots = { ...got.courseSlots };
    for (const [k] of seen.filter(mine)) delete slots[k];
    patch.courseSlots = slots;
  }
  const keys = chrome.storage.local.getKeys ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null));
  const drop = keys.filter((k) => k === `dueWeek:${origin}` || k === `seenCoursesAt ${origin}` || k.startsWith(`seenCoursesAt moodle:${origin}/`)
    || k === `ultraMe:${origin}` || k.startsWith(`ultraBooks:${origin}/`) || k.startsWith(`ultraCopy:${origin}/`));
  if (typeof got.todoCache?.key === 'string' && got.todoCache.key.startsWith(`todo:${origin}/`)) drop.push('todoCache');
  if (Object.keys(patch).length) await writeSiteLists(chrome.storage.local.set(patch));
  else dropSiteLists();
  if (drop.length) await chrome.storage.local.remove(drop);
  await (brokerTurn ||= GZ_CARDS.queue())(() => purgeUltra(origin, true, used));
  await Promise.resolve(chrome.storage.session?.remove(`ultraMine:${origin}`)).catch(() => {});
  await ensure();
  return true;
};
const forgetAll = async () => {
  await GZ_DIAG_STORE.reset(chrome.storage.local);
  await mcpClearReads();
  if (!(await (brokerTurn ||= GZ_CARDS.queue())(() => rimeMemory().purgeCourses())).ok) return false;
  const used = await ultraUsed();
  const all = await chrome.storage.local.get(null), origins = new Set();
  for (const kind of LMS) for (const value of Array.isArray(all[kind]) ? all[kind] : []) {
    try { origins.add(new URL(value).origin); } catch { /* old invalid entry */ }
  }
  for (const [k, c] of Object.entries(all.seenCourses || {})) {
    try { origins.add(new URL(c?.site || k.replace(/^(canvas|moodle):/, '')).origin); } catch { /* unscoped legacy entry */ }
  }
  for (const k of Object.keys(all)) if (k.startsWith('dueWeek:') || k.startsWith('ultraMe:') || k.startsWith('ultraBooks:') || k.startsWith('ultraCopy:')) {
    try { origins.add(new URL(k.slice(k.indexOf(':') + 1)).origin); } catch { /* invalid entry */ }
  }
  for (const origin of origins) await forget(origin);
  await (brokerTurn ||= GZ_CARDS.queue())(() => purgeUltra(undefined, true, used));
  await writeSiteLists(chrome.storage.local.remove([...LMS, 'askLater']));
  await ensure();
  return true;
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:sites') return;
  let origin = null;
  try { origin = m.op === 'remove' ? new URL(m.origin).origin : null; } catch { /* not an address */ }
  if (!fromSessions(s) || !(m.op === 'reset' || (m.op === 'remove' && origin === m.origin && /^https:/.test(origin)))) { reply({ ok: false, error: 'sender' }); return; }
  serial(() => (m.op === 'remove' ? forget(origin) : forgetAll()))
    .then((ok) => reply({ ok: ok === true }));
  return true;
});

// ---- Adding a site ---------------------------------------------------------------------------------------------------
// Where Glaze holds only the LMSs' own hosts (Chrome, Edge, Firefox), a school's own site comes with the browser's grant.
// Glaze's own pages ask for it, each in a page of its own (the popup, the first screen, Settings), and tell the worker first
// ('glaze:allow'):
// - 'ask', no kind (the first screen): once granted, the page checks the site itself (core/site.js probe) and says what it
//   found ('yes'), or hands the grant back. The grant waits for it.
// - 'ask' with a kind and a tab (the popup, whose tab showed the kind): approved and into that tab once the host is held.
// - 'cancel': the first screen's prompt was dismissed; a later browser grant checks the site itself.
// - 'yes': checked again here (a page's word alone never says what a site is), then approved. The browser's prompt was the
//   student's yes, so no card.
// - 'all': every https site, and the detector with it (ensure).
// What was asked waits in session storage for a few minutes: this worker may sleep while the browser's prompt is open.
// A grant nobody asked for (Chrome's extensions menu, chrome://extensions) is checked here: a course site is approved and
// Glaze goes into its open tabs; anything else stays as the student granted it. Taken back, a site's registration goes
// (ensure); its approval and what Glaze keeps there stay, for a grant that brings it back. Glaze never removes a grant.
const ALL_SITES = 'https://*/*';
const ASKED_FOR = 5 * 60000;
const askedKey = (pattern) => `allow ${pattern}`;
const askedFor = async (pattern) => {
  const v = (await Promise.resolve().then(() => chrome.storage.session?.get(askedKey(pattern))).catch(() => null))?.[askedKey(pattern)];
  return v?.until > Date.now() ? v : null;
};
const asking = (pattern, v) => Promise.resolve().then(() => chrome.storage.session?.set({ [askedKey(pattern)]: { ...v, until: Date.now() + ASKED_FOR } }));
const answered = (pattern) => Promise.resolve().then(() => chrome.storage.session?.remove(askedKey(pattern))).catch(() => {});
// One site, as core/site.js reads it, by its origin or by its grant (`https://host/*`); anything else is null.
const siteAt = (origin) => { const s = typeof origin === 'string' ? GZ_SITE.address(origin) : null; return s?.origin === origin ? s : null; };
const siteFor = (pattern) => { const s = typeof pattern === 'string' && /^https?:\/\/[^/*]+\/\*$/.test(pattern) ? GZ_SITE.address(pattern.slice(0, -1)) : null; return s?.pattern === pattern ? s : null; };
const holdsSite = (site) => chrome.runtime.getManifest().host_permissions?.includes('<all_urls>') || granted(site.pattern);
const listedAs = async (u) => { const got = await chrome.storage.local.get(LMS); return LMS.find((k) => Array.isArray(got[k]) && got[k].includes(siteKey(k, u))) || null; };
// Only local pages need this startup policy; regular HTTPS first scripts carry none of it.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:local') return;
  let u;
  try { u = new URL(addressOf(s)); } catch { reply(false); return; }
  if (s.id !== chrome.runtime.id || !GZ_LOCAL_DEV(m.kind, u)) { reply(false); return; }
  approved(m.kind, u).then(reply, () => reply(false));
  return true;
});
const ADDERS = ['popup.html', 'settings/welcome.html', 'options.html', 'writer.html'];
const fromAdder = (s) => s.id === chrome.runtime.id && typeof s.url === 'string' && ADDERS.some((p) => p !== 'writer.html' && s.url.split(/[?#]/)[0] === chrome.runtime.getURL(p))
  && extensionOrigin(s) && (!s.tab || s.frameId === 0);
// Glaze into tabs already open on a site it now has (their top frames).
const intoTabs = (kind, site, tabs) => {
  for (const t of tabs) {
    let u;
    try { u = new URL(t.url); } catch { continue; }
    if (`${u.protocol}//${u.hostname}/*` === site.pattern) glazeInto(kind, { tab: t, url: t.url }, false);
  }
};
const allowing = async (m, site) => {
  if (m.op === 'all') return serial(ensure);
  if (m.op === 'cancel') {
    const was = await askedFor(site.pattern);
    if (was && !was.kind) await answered(site.pattern);
    return;
  }
  const u = new URL(site.origin);
  if (m.op === 'ask' && !m.kind) return asking(site.pattern, {});
  if (m.op === 'ask') {
    if (!await holdsSite(site)) return asking(site.pattern, { kind: m.kind, tabId: m.tabId });
    await approve(m.kind, u);
    return intoTabs(m.kind, site, [await chrome.tabs.get(m.tabId).catch(() => ({}))]);
  }
  if (!await holdsSite(site)) return false;
  const at = GZ_SITE.address(typeof m.url === 'string' ? m.url : '');
  const found = await GZ_SITE.probe({ ...site, path: at?.origin === site.origin ? at.path : '' });
  if (found?.kind !== m.kind) return false;
  await answered(site.pattern);
  await approve(m.kind, u);
  return approved(m.kind, u);
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:allow') return;
  // A feature may ask from embedded Settings too; adding a school still requires an editor tab.
  const feature = m.op === 'feature';
  const ownFeature = fromGlaze(s) && ADDERS.some((p) => s.url.split(/[?#]/)[0] === chrome.runtime.getURL(p));
  if (!(feature ? ownFeature : fromAdder(s))) { reply({ ok: false, error: 'sender' }); return; }
  const site = siteAt(m.origin);
  if (feature) {
    if (!site) { reply({ ok: false, error: 'site' }); return; }
    asking(site.pattern, {}).then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  const ok = m.op === 'all' || (!!site && (m.op === 'ask' ? (m.kind === undefined && m.tabId === undefined) || (LMS.includes(m.kind) && Number.isInteger(m.tabId))
    : m.op === 'cancel' || m.op === 'yes' && LMS.includes(m.kind)));
  if (!ok) { reply({ ok: false, error: 'site' }); return; }
  allowing(m, site).then((r) => reply({ ok: r !== false }), () => reply({ ok: false }));
  return true;
});
// Where the manifest has the detector (Safari), its card is how a site is added, whatever the browser grants.
const granting = async (pattern) => {
  if (staticDetector()) return;
  if (pattern === ALL_SITES) return serial(ensure);
  const site = siteFor(pattern);
  if (!site) return;
  const was = await askedFor(pattern);
  if (site.origin === GZ_GRADESCOPE.HOST || GZ_PEARSON_EMBED_LIB.hosts.includes(site.origin) || was && !was.kind) { await answered(pattern); return serial(ensure); }
  const u = new URL(site.origin);
  const tabs = was ? [await chrome.tabs.get(was.tabId).catch(() => ({}))] : await Promise.resolve().then(() => chrome.tabs.query({ url: pattern })).catch(() => []);
  let kind = was?.kind || await listedAs(u);
  if (!kind) { const found = await GZ_SITE.probe(site); kind = typeof found === 'object' ? found.kind : null; }
  await answered(pattern);
  if (kind) await approve(kind, u);
  if (kind && await approved(kind, u)) intoTabs(kind, site, tabs);
  serial(ensure);
};
chrome.permissions?.onAdded?.addListener((p) => { for (const o of p?.origins || []) granting(o).catch(console.warn); });
chrome.permissions?.onRemoved?.addListener((p) => { for (const o of p?.origins || []) answered(o); serial(ensure); });
// The first run (onInstalled, above): where a school's own site needs the student's grant (no detector in the manifest),
// Glaze's first screen, once.
const firstRun = () => { if (!staticDetector()) Promise.resolve().then(() => chrome.tabs.create({ url: chrome.runtime.getURL('settings/welcome.html') })).catch(() => {}); };

// Citation lookups belong to Writer's pages (writer.html, and papers.html's editor); cache the scripts at install and load
// them on the first request.
globalThis.addEventListener?.('install', () => importScripts('../writer/writer-sources.js', '../writer/writer-lookup.js'));
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:writer-lookup') return;
  if (!globalThis.GZ_WRITER_LOOKUP) importScripts('../writer/writer-sources.js', '../writer/writer-lookup.js');
  return GZ_WRITER_LOOKUP.listener(() => ({ fetch: (u, i) => fetch(u, i), reach: reachable, id: chrome.runtime.id, pages: ['writer.html', 'papers.html'].map((f) => chrome.runtime.getURL(f)) }))(m, s, reply);
});

// ---- The toolbar button ---------------------------------------------------------------------------------------------
// A new extension sits in Chrome's extensions menu. On a page that looks like an LMS its button lights there (a dot on its
// icon), with no host access: declarativeContent matches displayed elements only, so each LMS by its body, never its head.
// On a page Glaze runs in, Glaze's own icon for that tab beats the lit one; the browser clears it on every page load, and
// content.js says each time it starts ('glaze:here'). Firefox has no declarativeContent: nothing lights, nothing to set.
const LIT = [
  { css: ['div#application.ic-app'] },
  { css: ['body[id^="page-"][class*="pagelayout-"][class*="path-"]'] },
  { pageUrl: { pathPrefix: '/ultra', schemes: ['https'] }, css: ['div#site-wrap.off-canvas-wrap'] },
];
// Glaze's icon with a bright dot in a dark ring at its top right, at 16 and 32 pixels, each on whole pixels.
const litIcon = async () => {
  const out = {};
  for (const n of [16, 32]) {
    const img = await createImageBitmap(await (await fetch(chrome.runtime.getURL(`icons/icon${n}.png`))).blob());
    const g = new OffscreenCanvas(n, n).getContext('2d'), k = n / 16, x = n - 3.5 * k, y = 3.5 * k;
    g.drawImage(img, 0, 0, n, n);
    for (const [fill, r] of [['#03131e', 3.5], ['#a6efff', 2.5]]) { g.fillStyle = fill; g.beginPath(); g.arc(x, y, r * k, 0, 2 * Math.PI); g.fill(); }
    out[n] = g.getImageData(0, 0, n, n);
  }
  return out;
};
const lightUp = async () => {
  const dc = chrome.declarativeContent;
  if (!dc) return;
  const imageData = await litIcon();
  await new Promise((done) => dc.onPageChanged.removeRules(undefined, done));
  await new Promise((done) => dc.onPageChanged.addRules(LIT.map((c) => ({ conditions: [new dc.PageStateMatcher(c)], actions: [new dc.SetIcon({ imageData })] })), done));
};
const ownIcon = () => Object.fromEntries(Object.entries(chrome.runtime.getManifest().action.default_icon).map(([k, v]) => [k, `/${v}`]));
// Glaze's crossfades (core/motion.js swap) start in its content scripts' world, but Chrome
// rejects a skipped or timed-out one's ready in the page's own world as well, where only the page's code can handle it and
// a school's error tracker would collect it. This, in each frame Glaze runs in, answers their glaze:transition event: it
// cancels a presence probe (the guard is here) and, on the separate handoff, marks the transition started's ready handled.
const transitionGuard = () => {
  if (!('activeViewTransition' in document) || globalThis.__gzTransitionGuard) return;
  addEventListener('glaze:transition', (e) => {
    try {
      // A hidden document skips before assigning activeViewTransition: there would be nothing to hand over.
      // A presence probe must leave any transition the school already owns alone.
      if (e.cancelable) { if (!document.hidden) e.preventDefault(); }
      else (e.viewTransition || document.activeViewTransition)?.ready.then(undefined, () => {});
    } catch { /* page code can replace these properties; never throw into its error tracker */ }
  }, true);
  globalThis.__gzTransitionGuard = true; // repeated messages, worker restarts and bfcache keep one listener per document
};
chrome.runtime.onMessage.addListener((m, s) => {
  if (m?.type !== 'glaze:here' || !s.tab) return;
  lmsPage(s).then((ok) => {
    if (!ok) return;
    const target = s.documentId ? { tabId: s.tab.id, documentIds: [s.documentId] } : { tabId: s.tab.id, frameIds: [s.frameId] };
    chrome.scripting.executeScript({ target, world: 'MAIN', injectImmediately: true, func: transitionGuard }).catch(() => {});
    if (chrome.declarativeContent && s.frameId === 0) return chrome.action.setIcon({ tabId: s.tab.id, path: ownIcon() });
  }).catch(() => {});
});

// Glaze's reader (reader.html, W23) reads a PDF or picture only with a one-use pass that an import's content script got
// here first, for the reader frame it then opens in its own tab ('job'); the reader redeems it ('claim'). A site that
// frames the reader itself can't get one, since web pages can't message this worker, so it can't set the reader to
// work. A pass is a random id, lasts a minute and works once, and only for a reader in the tab that asked for it.
// Glaze Writer's editor frame (writer.html) opens the same way ('glaze:writer'), and only from an Ultra or Canvas page Glaze
// runs on; its job also puts that LMS's own helper in the page's world, where its editor can be reached (scripting world
// MAIN: Chrome 95, Firefox 128, Safari 15.4), into the document that asked: writer/writer-main.js for Ultra's Quill,
// writer/writer-main-canvas.js for Canvas's TinyMCE. The writer's claim also tells the AI
// broker which tab and document the frame works for (aiFrameHost, where the AI harness defines it).
// Documents as a page of an LMS tab (settings/page/settingspage.js, 'glaze:papers'): a pass for each document its frame loads,
// asked by the top frame of a page Glaze runs on; the frame's claim makes it, as that document, the tab's Documents frame
// (trustedFrame 'papers'), the one that may write papers the way the Documents tab does.
const PASS_PAGES = { 'glaze:reader': '/reader.html', 'glaze:writer': '/writer.html', 'glaze:papers': '/papers.html' };
const readerPasses = new Map(); // pass → { type, tab, at, from: the job's sender { tab, frameId, documentId } }
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (!Object.hasOwn(PASS_PAGES, m?.type ?? '')) return;
  const page = PASS_PAGES[m.type];
  const now = Date.now();
  for (const [k, v] of readerPasses) if (now - v.at > 60000) readerPasses.delete(k);
  const pass = typeof m.pass === 'string' && /^[\w-]{32,64}$/.test(m.pass) ? m.pass : '';
  // A Documents pass is spent on the attempt, including a refused sender or address.
  const papersClaim = m.type === 'glaze:papers' && m.op === 'claim';
  const papersPass = papersClaim ? readerPasses.get(pass) : null;
  if (papersPass?.type === m.type) readerPasses.delete(pass);
  let from = null;
  try { from = new URL(addressOf(s)); } catch { /* no address */ }
  if (!pass || s.id !== chrome.runtime.id || !s.tab || !from) { reply({ ok: false }); return; }
  if (m.op === 'job' && /^https?:$/.test(from.protocol) && readerPasses.size < 50) {
    const writer = m.type === 'glaze:writer';
    const helper = async () => ((await fromUltra(s)) ? 'writer/writer-main.js' : (await fromCanvas(s)) ? 'writer/writer-main-canvas.js' : null);
    (writer ? helper().then((file) => file && chrome.scripting.executeScript({ target: s.documentId ? { tabId: s.tab.id, documentIds: [s.documentId] } : { tabId: s.tab.id, frameIds: [s.frameId] }, files: [file], world: 'MAIN', injectImmediately: true }).then(() => true))
      : m.type === 'glaze:papers' ? (s.frameId === 0 ? lmsPage(s) : Promise.resolve(null)).then(Boolean) : Promise.resolve(true))
      .then((ok) => { if (ok) readerPasses.set(pass, { type: m.type, tab: s.tab.id, at: now, from: { tab: s.tab, frameId: s.frameId, documentId: s.documentId } }); reply({ ok: !!ok }); }, () => reply({ ok: false }));
    return true;
  }
  let ok = false, p = null;
  if (m.op === 'claim' && ownOrigin(`${from.protocol}//${from.host}`) && from.pathname === page) {
    p = papersClaim ? papersPass : readerPasses.get(pass);
    ok = p?.tab === s.tab.id && p.type === m.type;
    if (p?.type === m.type) readerPasses.delete(pass);
  }
  if (ok && m.type === 'glaze:papers') {
    // Only a frame, as Glaze's own page (its own tab needs no pass); the pass is spent either way. Like the writer's claim,
    // it seats the frame with the AI broker, judged by the page that asked for the pass.
    if (s.frameId > 0 && (s.origin === undefined || ownOrigin(s.origin))) {
      claimFrame(s, 'papers').then(() => (typeof aiFrameHost === 'function' ? aiFrameHost(s, p.from) : null)).then(() => reply({ ok: true }), () => reply({ ok: false }));
    } else reply({ ok: false });
    return true;
  }
  if (!ok || m.type !== 'glaze:writer' || typeof aiFrameHost !== 'function') { reply({ ok }); return; }
  // The editor opens either way; without the host, the frame's AI stays refused.
  const done = () => reply({ ok: true });
  Promise.resolve().then(() => aiFrameHost(s, p.from)).then(done, done);
  return true;
});

// Ultra's file previews in Glaze's PDF viewer (courses/page/bbpreview.js): an Ultra page's attachment viewerUrl, on its own
// site, followed with the session to Blackboard's document viewer and its documents API (courses/bb-preview.js ask) → the
// converted PDF's presigned address and when it ends, still converting, or a named failure. The page's own address only.
globalThis.addEventListener?.('install', () => importScripts('../courses/bb-preview.js'));
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:bb-preview') return;
  (async () => {
    const origin = ultraPage(s) ? await fromUltra(s) : null;
    if (!origin || typeof m.url !== 'string') return { ok: false, error: 'sender' };
    if (!globalThis.GZ_BB_PREVIEW) importScripts('../courses/bb-preview.js');
    return GZ_BB_PREVIEW.ask(m.url, origin);
  })().then(reply, () => reply({ ok: false, error: 'network' }));
  return true;
});

// Canvas files in Glaze's viewers (courses/page/canvasopen.js): a Canvas page Glaze runs on asks, on the student's click, for the
// one-use pass of the writer.html frame it opens to show a file it read. The frame claims it as Writer's own ('glaze:writer'
// above); nothing goes into the page's world, and with no asking frame kept (from: null) the claim seats no AI host.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:canvas-view') return;
  const pass = typeof m.pass === 'string' && /^[\w-]{32,64}$/.test(m.pass) ? m.pass : '';
  (async () => {
    const key = { pdf: 'pdf', slides: 'slides', sheet: 'sheets' }[m.kind];
    if (!pass || !key || !GZ_DOWNLOAD.sender(s, chrome.runtime.id) || !await fromCanvas(s)) return false;
    const raw = await chrome.storage.sync.get(['enabled', 'enhance', 'writer']);
    const { freshDefaults } = await chrome.storage.local.get('freshDefaults');
    const settings = GZ_SANITIZE(raw, freshDefaults?.fresh === true);
    if (!settings.enabled || !settings.enhance.bbPreviews || settings.writer[key] !== true) return false;
    const now = Date.now();
    for (const [k, v] of readerPasses) if (now - v.at > 60000) readerPasses.delete(k);
    if (readerPasses.has(pass) || readerPasses.size >= 50) return false;
    readerPasses.set(pass, { type: 'glaze:writer', tab: s.tab.id, at: now, from: null });
    return true;
  })().then((ok) => reply({ ok }), () => reply({ ok: false }));
  return true;
});

// Code mods (mods/modbroker.js): a mod's API calls ('glaze:mod') and the page's own asks ('glaze:modpage'),
// only from Glaze's content script in the top frame of an LMS page Glaze runs on and is on for, never a quiz or a tool's
// page, or from the Documents page. Parts also go to same-site Ultra course frames. The broker checks everything else.
globalThis.addEventListener?.('install', () => importScripts('../mods/modapi.js', '../mods/modwidget.js', '../mods/modbroker.js'));
const modQuiet = (p) => GZ_LX.quiet(p) || /\/(quizzes|external_tools|assessment|attempt|lti)(\/|$)|\/mod\/(quiz|lti)(\/|$)/.test(p);
const fromLms = async (s, parts = false) => {
  if (s.id !== chrome.runtime.id || !s.tab || (s.frameId !== 0 && !(parts && ultraPage(s)))) return null;
  let u;
  try { u = new URL(addressOf(s)); } catch { return null; }
  if (u.protocol !== 'https:' || modQuiet(u.pathname)) return null;
  if ((await chrome.storage.sync.get('enabled')).enabled === false) return null;
  return (await fromCanvas(s)) || (await fromUltra(s)) || (await approved('moodle', u) ? u.origin : null);
};
// Documents mods remain in its own tab, with Glaze on and no LMS data. A framed pass grants paper writes and AI only;
// it does not expand S3c's standalone mod authority into a school's page.
const fromDocuments = async (s) => s.id === chrome.runtime.id && !!s.tab && s.frameId === 0 && typeof s.url === 'string'
  && s.url.split(/[?#]/)[0] === chrome.runtime.getURL('papers.html') && (await chrome.storage.sync.get('enabled')).enabled !== false;
// Whose plans and grades a mod or widget on that page reads (mods/modbroker.js account): the account signed in on the
// document that asked, as Glaze's own content script there reads it (GZ_CTX.account, as the sidebar's record check does), never what
// a message says. That document by its documentId, else the frame, which must still hold the document the call names
// (content.js __gzDoc). null while it is unknown, signed out or slow, or the document changed.
const modAccounts = new Map(); // concurrent reads only; never keep a settled account across messages
const modAccount = async (s, origin, doc) => {
  if (!s.documentId && typeof doc !== 'string') return null;
  const key = JSON.stringify([s.tab.id, s.frameId, s.documentId, origin, doc]);
  if (modAccounts.has(key)) return modAccounts.get(key);
  if (modAccounts.size >= 64) return null;
  const target = s.documentId ? { tabId: s.tab.id, documentIds: [s.documentId] } : { tabId: s.tab.id, frameIds: [s.frameId] };
  const ask = Promise.resolve().then(() => chrome.scripting.executeScript({ target, func: async (origin, doc) => {
    const c = globalThis.GZ_CTX;
    const here = () => (globalThis.origin || location.origin) === origin && !!c && globalThis.GZ_CTX === c && c.on() && (doc === null || globalThis.__gzDoc === doc);
    try { if (!here()) return null; const uid = await c.account(); return here() && typeof uid === 'string' ? uid : null; } catch { return null; }
  }, args: [origin, typeof doc === 'string' ? doc : null] })).then((r) => (typeof r?.[0]?.result === 'string' ? r[0].result : null), () => null);
  let timer;
  const pending = Promise.race([ask, new Promise((res) => { timer = setTimeout(() => res(null), 1500); })])
    .finally(() => { clearTimeout(timer); modAccounts.delete(key); });
  modAccounts.set(key, pending);
  return pending;
};
const modKept = new Map(); // storage key → { at: generation, value }: mod:<id> and modsBlocklist
let modGen = 0;
const modPending = new Map(); // mod id → in-flight calls, cancelled on revocation
(globalThis.GZ_LAZY?.storageFence || chrome.storage.onChanged).addListener((c, area) => {
  if (area === 'local' && Object.keys(c).some((k) => k.startsWith('mod:') || k === 'modsBlocklist')) { modGen++; modKept.clear(); }
  const all = (area === 'sync' && c.enabled?.newValue === false) || (area === 'local' && (c.mods || c.modsBlocklist || (c.modDev && c.modDev.newValue !== true)));
  for (const [id, pending] of modPending) if (all || (area === 'local' && c[`mod:${id}`])) for (const control of pending) control.abort();
});
const modRead = async (k) => {
  if (modKept.has(k)) return modKept.get(k);
  const gen = modGen, value = (await chrome.storage.local.get(k))[k];
  const kept = k === 'modsBlocklist' ? value?.list : GZ_MODBROKER.usable(value, k.slice(4), true) ? { id: value.id, enabled: true, dev: value.dev, blocked: value.blocked, hash: value.hash, key: value.key, grants: value.grants, manifest: { name: value.manifest.name, permissions: value.manifest.permissions, parts: value.manifest.parts, ui: value.manifest.ui, settings: value.manifest.settings, replaces: value.manifest.replaces, tools: value.manifest.tools }, paths: Object.keys(value.files || {}) } : null;
  if (gen !== modGen) return modRead(k); // a change heard while reading: retry before using the grant
  modKept.set(k, kept);
  return kept;
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:mod' && m?.type !== 'glaze:modpage') return;
  (async () => {
    if (!globalThis.GZ_MODBROKER) importScripts('../mods/modapi.js', '../mods/modwidget.js', '../mods/modbroker.js');
    if (m.op === 'widget') brokerIn('modwidget');
    const local = brokerArea('local');
    const control = m.type === 'glaze:mod' || m.op === 'widget' ? new AbortController() : null;
    if (control) { if (!modPending.has(m.mod)) modPending.set(m.mod, new Set()); modPending.get(m.mod).add(control); }
    const timer = control && setTimeout(() => control.abort(new DOMException('Timed out', 'TimeoutError')), GZ_MODBROKER.LIMIT.timeout);
    try {
      // The editor's preview shows installed mods' parts and their background files as a page would (same checks, no code).
      const preview = m.type === 'glaze:modpage' && ['parts', 'media'].includes(m.op) && fromPreview(s);
      let who;
      const env = { site: preview ? 'editor' : await fromDocuments(s) ? 'documents' : await fromLms(s, m.type === 'glaze:modpage' && m.op === 'parts'), signal: control?.signal, local, sync: brokerArea('sync'), fetch: (u, i) => fetch(u, control ? { ...i, signal: control.signal } : i), reach: reachable, queue: (f) => (brokerTurn ||= GZ_CARDS.queue())(f),
        keys: async () => (chrome.storage.local.getKeys ? chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null))),
        account: () => (who ||= env.site && !preview && env.site !== 'documents' ? modAccount(s, env.site, m.doc) : Promise.resolve(null)),
        record: (id) => modRead(`mod:${id}`), blocklist: () => modRead('modsBlocklist'), tool: (call, out, uid) => !!mcpRoute && mcpRoute.settle(s, m.mod, call, out, uid) };
      return await (m.type === 'glaze:mod' ? GZ_MODBROKER.handle(m, env) : GZ_MODBROKER.page(m, env));
    } finally {
      clearTimeout(timer);
      if (control) { const pending = modPending.get(m.mod); pending.delete(control); if (!pending.size) modPending.delete(m.mod); }
    }
  })().then(reply, () => reply({ ok: false, error: 'failed' }));
  return true;
});

// Code on demand (content.js need()): a file the first content script leaves out runs in the frame that asks, when
// it asks (a site's part too, where its host was registered for the other LMS). Only these files, and only into a
// frame of a site Glaze runs on (lmsPage), or a catalogue into Gradescope's pages (planner/page/gradescope.js).
const SAFARI = new URL(chrome.runtime.getURL('')).protocol === 'safari-web-extension:';
// Features that move (core/motion.js): the worker puts it in ahead of any of them, so each finds it already there.
const MOVERS = ['navigation/page/coursetabs.js', 'core/page/widgets.js', 'planner/page/todo.js', 'planner/page/reminders.js', 'navigation/page/coursemenu.js', 'courses/page/folders.js', 'navigation/page/sidebar.js'];
// Paper writes share one worker queue across framed editors and Papers tabs.
globalThis.addEventListener?.('install', () => importScripts('../writer/writer-styles.js', '../writer/writer-papers.js', '../vendor/pm.js', '../writer/writer-schema.js'));
let paperStore = null;
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:writerPapers') return;
  const page = s.url?.split(/[?#]/)[0];
  const papers = page === chrome.runtime.getURL('papers.html');
  // The Documents frame of a school's page writes once its document claimed its pass (trustedFrame 'papers'), which a
  // woken worker reads back first.
  const framed = papers && s.frameId !== 0;
  if (s.id !== chrome.runtime.id || (s.origin !== undefined && !ownOrigin(s.origin))
    || !(page === chrome.runtime.getURL('writer.html') || (papers && (framed || !!s.tab))
      // Settings → Writer's Clear papers and Back up…'s versions, from Settings' own tab only (never a frame a school's page holds).
      || (['remove', 'history', 'histories'].includes(m.op) && page === chrome.runtime.getURL('options.html') && s.frameId === 0 && !!s.tab))
    || !['save', 'restore', 'remove', 'savePreset', 'removePreset', 'trash', 'untrash', 'purge', 'migrate', 'versions', 'version', 'history', 'histories'].includes(m.op) || !Array.isArray(m.args)) { reply({ ok: false, error: 'sender' }); return; }
  (framed ? settingsFramesLoaded.then(() => trustedFrame(s, 'papers')) : Promise.resolve(true)).then((ok) => (ok ? queuePapers(m, () => !framed || trustedFrame(s, 'papers')) : { ok: false, error: 'sender' }))
    .then(reply, (e) => reply({ ok: false, error: e.message }));
  return true;
});
// The same broker turn owns submit claims and removals. Even a timed-out run holds its permit until release/review;
// purging it must not discard the version a dispatch is about to mark submitted. Paper keys omit the origin's scheme.
const openPapers = () => {
  if (!paperStore) {
    importScripts('../writer/writer-styles.js', '../writer/writer-papers.js');
    paperStore = GZ_WRITER_PAPERS.open(chrome.storage.local, () => Date.now(), { busy: async (k) => {
      if (!GZ_WRITER_PAPERS.valid(k) || !k.includes('|')) return false;
      const permits = await chrome.storage.local.get(['https', 'http'].map((scheme) => `writerSubmit:${scheme}://${k}`));
      return Object.values(permits).some((p) => !!p?.run);
    }, files: openDocFiles(), history: openHistory() });
  }
  return paperStore;
};
// What the Documents page's Trash has held past 30 days goes as the browser starts, as it does when the page opens.
chrome.runtime.onStartup.addListener(() => { (brokerTurn ||= GZ_CARDS.queue())(() => openPapers().purge()).catch(() => {}); });
// Once per version of Glaze: every PDF and deck whose record still holds its bytes (base64, from before the file store)
// moves into it, one document per turn of the queue, and the store is told again what each document holds. Where the
// browser lists its keys, every record is read, and a file no document owns that none points at goes. A pass a stop or
// a refusal cut short runs again at the next start; until then, a record not yet moved reads as before.
const moveDocFiles = async () => {
  const version = chrome.runtime.getManifest().version, turn = (f) => (brokerTurn ||= GZ_CARDS.queue())(f);
  const P = openPapers(), F = openDocFiles();
  if ((await chrome.storage.local.get('docFilesMoved')).docFilesMoved === version) return F.sweep();
  const whole = typeof chrome.storage.local.getKeys === 'function';
  const keys = whole ? (await chrome.storage.local.getKeys()).filter((k) => k.startsWith('writerPaper:')).map((k) => k.slice(12))
    : ((await chrome.storage.local.get('writerPapers')).writerPapers || []).map((r) => r?.key).filter((k) => typeof k === 'string');
  const live = new Set();
  let failed = false;
  for (const k of keys) {
    try { await turn(() => P.migrate(k)); } catch { failed = true; }
    const got = await chrome.storage.local.get(`writerPaper:${k}`);
    for (const h of GZ_WRITER_PAPERS.refs(got[`writerPaper:${k}`], await P.history(k))) live.add(h);
    await turn(() => P.reown(k)).catch(() => { failed = true; });
  }
  await F.sweep(whole && !failed ? { live } : {});
  if (!failed) await chrome.storage.local.set({ docFilesMoved: version });
};
// Once: each version history storage.local still holds (from before the file store kept them) moves into it, one paper per
// turn of the queue. Until then a read joins both; a pass a stop or a refusal cut short runs again at the next start.
const moveVersions = async () => {
  if ((await chrome.storage.local.get('versionsMoved')).versionsMoved === true || !await openHistory().ready()) return;
  const P = openPapers(), turn = (f) => (brokerTurn ||= GZ_CARDS.queue())(f);
  const keys = (await keysOf('local')).filter((k) => k.startsWith('writerVersions:')).map((k) => k.slice('writerVersions:'.length));
  let failed = false;
  for (const k of keys) { try { await turn(() => P.moveHistory(k)); } catch (e) { console.warn(e); failed = true; } }
  if (!failed) await chrome.storage.local.set({ versionsMoved: true });
};
const moveStores = () => moveVersions().catch(() => {}).then(moveDocFiles).catch(() => {});
chrome.runtime.onInstalled.addListener(moveStores);
chrome.runtime.onStartup.addListener(moveStores);
const queuePapers = (m, allowed = () => true) => {
  const task = (brokerTurn ||= GZ_CARDS.queue())(async () => {
    if (!allowed()) return { ok: false, error: 'sender' };
    openPapers();
    return { ok: true, value: await paperStore[m.op](...m.args) };
  });
  return task;
};
// Writer submit permits live in the worker so two tabs and an MV3 restart share the same fence: one per assignment, since
// Ultra can number an attempt at /attempt/create (/attempt/_N_1) while a run is under way. A run (claim) belongs to one
// page. A run that attached nothing releases it; one that may have uploaded keeps it until the student opens Blackboard's
// editor from the sheet (review): its own page at once, another once the run is past its bound (SUBMIT_RUN, beyond the
// page's 80 seconds), so never one under way. A dispatch (commit) is kept: the attempt it numbered stays fenced, and so
// does every document then on the assignment; a page opened later is a new attempt. It marks the paper's version the
// .docx was built from as submitted here, so the page or frame Ultra's navigation tears down can't lose it.
const SUBMIT_RUN = 90e3;
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:writerSubmit') return;
  // The tab's page, or a frame by its document (a course tab's: a claim and a review check it is one, ctabFrame; the rest
  // settle only what that document claimed).
  const page = s.frameId === 0 || (s.frameId > 0 && typeof s.documentId === 'string' && !!s.documentId);
  // The pages on the assignment as a commit arrives, before it waits its turn: one opened after the submit went out is
  // the next attempt's. (A worker just woken reads them back from the session first.)
  const present = m.op === 'commit' ? new Set(aiAttempts.keys()) : null;
  const restoring = present && !aiHydrated && s.id === chrome.runtime.id && s.tab && page ? aiKept() : null;
  const task = (brokerTurn ||= GZ_CARDS.queue())(async () => {
    const no = { ok: false };
    if (s.id !== chrome.runtime.id || !s.tab || !page || !['claim', 'commit', 'release', 'review', 'reopen'].includes(m.op) ||
      !/^[\w-]{32,64}$/.test(m.token || '') || !/^_\d+_\d+$/.test(m.user || '')) return no;
    // The page's own address, from the sender's origin: Chrome's sender.url stays at the address the document loaded at
    // (the assignment's overview) once Ultra opens the attempt in-app (live, 2026-11-14). A claim or review still needs
    // the worker's evidence, read from the document itself, that it is this assignment's attempt (aiAttempt); a commit or
    // release settles only the run this page's token claimed at that address.
    let u;
    try { const from = new URL(addressOf(s)); u = typeof m.page === 'string' ? new URL(m.page) : from; if (u.origin !== from.origin) return no; } catch { return no; }
    const at = /^\/ultra\/courses\/(_\d+_\d+)\/assessment\/(_\d+_\d+)\/attempt\/(create|_\d+_\d+)\/?$/.exec(u.pathname);
    const settings = await chrome.storage.sync.get(['enabled', 'enhance']);
    // A commit or release only settles the page's own claim, which was checked to be an assignment's.
    if (!at || !await fromUltra(s) || settings.enabled === false || settings.enhance?.writer === false) return no;
    const [, course, content, attempt] = at;
    const key = `writerSubmit:${u.origin}|${m.user}|${course}|${content}`;
    const kept = (await chrome.storage.local.get(key))[key];
    const run = kept?.run || null, sent = Array.isArray(kept?.sent) ? kept.sent : [];
    const owner = `${s.tab.id}|${s.documentId || ''}`, now = Date.now(), mine = run?.token === m.token && run.owner === owner;
    const keep = (r) => (r.run || r.sent.length ? chrome.storage.local.set({ [key]: r }) : chrome.storage.local.remove(key));
    if (['claim', 'review'].includes(m.op) && !await aiSubmitAssignment(s, u)) return no;
    if (m.op === 'claim') {
      if ((run && !mine) || sent.some((x) => x.owners.includes(owner) || x.attempts.includes(attempt))) return no;
      await keep({ run: { token: m.token, owner, attempt, until: now + SUBMIT_RUN }, sent });
    } else if (m.op === 'review') {
      if (!run || (run.owner !== owner && now < run.until)) return no;
      await keep({ run: null, sent });
    } else if (m.op === 'reopen') {
      // Ultra's confirmation of this page's dispatch closed without its Submit: nothing was submitted, the attempt free.
      const i = sent.findIndex((x) => x.token === m.token && x.owners[0] === owner);
      if (i < 0) return no;
      await keep({ run, sent: sent.filter((x, k) => k !== i) });
    } else if (!mine) return no;
    else if (m.op === 'release') await keep({ run: null, sent });
    else {
      for (const key of await restoring || []) present.add(key);
      const here = `${u.origin}/ultra/courses/${course}/assessment/${content}/attempt/`;
      const owners = [owner, ...[...aiAttempts].filter(([k, v]) => k !== owner && present.has(k) && v.page?.startsWith(here)).map(([k]) => k)].slice(0, 32);
      await keep({ run: null, sent: [{ owners, attempts: [...new Set([run.attempt, attempt])].filter((x) => x !== 'create'), token: m.token }, ...sent].slice(0, 20) });
      if (typeof m.version === 'string' && /^[a-z0-9]{1,12}-[a-z0-9]{1,8}$/.test(m.version)) {
        try {
          await openPapers().submitted(GZ_WRITER_PAPERS.keyOf({ school: u.host, user: m.user, course, content }), m.version);
        } catch (e) { console.error(e); }
      }
    }
    return { ok: true };
  });
  task.then(reply, () => reply({ ok: false }));
  return true;
});
const LOADABLE = new Set(['core/motion.js', 'looks/scene-host.js', 'navigation/nav.js', 'looks/page/light.js', 'navigation/nav-items.js', 'navigation/navlayout.js', 'content/content-ultra.js', 'content/content-canvas.js', 'navigation/page/nav.js', 'navigation/navbar.js', 'navigation/page/navbar-canvas.js', 'navigation/page/navbar-moodle.js', 'navigation/page/navbar.js', 'navigation/page/navbar-widgets.js', 'settings/page/settingspage.js', 'courses/stream.js', 'courses/page/stream.js', 'courses/folders.js', 'courses/page/folders.js', 'core/zip.js', 'writer/drafts.js', 'planner/gradecalc.js', 'planner/page/grades.js', 'looks/page/schedule.js', 'planner/todo.js', 'planner/page/todo.js', 'i18n/de.js', 'i18n/es.js', 'i18n/fr.js', 'i18n/nl.js', 'i18n/pt-BR.js', 'courses/cards.js', 'courses/page/cards.js', 'courses/page/cardtasks.js', 'courses/moodle.js', 'courses/page/moodle.js', 'navigation/seek.js', 'navigation/page/search.js', 'courses/page/discussion-nav.js', 'planner/remind.js', 'planner/page/reminders.js', 'navigation/page/palette.js', 'navigation/page/keys.js', 'navigation/page/coursemenu.js', 'courses/page/previews.js', 'courses/page/download.js', 'core/widgets.js', 'navigation/sidebar.js', 'navigation/page/sidebar.js', 'core/page/widgets.js', 'courses/page/coursecards.js', 'courses/page/dashboard.js', 'looks/lookx.js', 'looks/lookset.js', 'looks/looks.js', 'looks/page/lookx.js', 'looks/lookparts.js', 'looks/page/lookparts.js', 'looks/motionx.js', 'writer/page/drafts.js', 'courses/page/docs.js', 'courses/page/bbpreview.js', 'courses/page/canvasopen.js', 'courses/page/docreview.js', 'navigation/page/place.js', 'planner/gradescope.js', 'planner/ics.js', 'planner/calexport.js', 'planner/page/calexport.js', 'planner/gpa.js', 'core/doctext.js', 'planner/page/import.js', 'planner/page/gpaterms.js', 'planner/syllabus.js', 'planner/syllabus-ai.js', 'planner/page/syllabus.js', 'planner/classes.js', 'planner/page/classes.js', 'planner/insights.js', 'planner/page/insights.js', 'planner/notes.js', 'planner/page/notes.js', 'courses/ultra.js', 'courses/lmsq.js', 'courses/page/ahead.js', 'courses/instant.js', 'courses/page/instant.js', 'pet/pet.js', 'pet/petbrain.js', 'pet/petphysics.js', 'pet/page/petworld.js', 'pet/petsprites.js', 'pet/petplayer.js', 'pet/page/pet.js', 'navigation/coursetabs.js', 'navigation/page/coursetabs.js', 'sharing/page/sharing.js', 'looks/parts.js', 'looks/page/rules.js', 'looks/page/motionx.js', 'looks/glsl.js', 'mods/page/mods.js', 'mods/page/modui.js', 'mods/page/modwidgets.js', 'content/routes.js', 'pearson/embed.js', 'courses/page/pearson-embed.js', 'core/popup.js', 'courses/page/popup.js', 'courses/announce.js', 'courses/page/announce.js', 'courses/page/announce-read.js', 'courses/rubric.js', 'courses/page/rubric.js', 'writer/page/editor-menu.js', 'courses/page/rce-ink.js', 'navigation/page/sticky-fold.js', 'navigation/page/feedback.js', 'writer/writer-ultra.js', 'writer/writer-canvas.js', 'writer/page/writer.js', 'writer/writer-target.js', 'writer/writer-context-discussion.js', 'writer/page/writer-quote.js', 'writer/writer-context-assignment.js', 'writer/writer-submit.js', 'writer/page/writer-submit.js', 'ai/page/ask.js', 'ai/page/ask-chat.js', 'ai/page/current-view.js', 'ai/page/ask-tile.js']);
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.type !== 'glaze:load') return;
  const files = Array.isArray(m.files) ? m.files : [];
  if (sender.id !== chrome.runtime.id || !sender.tab || !Number.isInteger(sender.frameId) || !files.length || !files.every((f) => LOADABLE.has(f))) {
    reply({ ok: false, error: 'not loadable' });
    return;
  }
  // Pearson's appearance adapter may load its language catalogue, with no LMS feature or data authority.
  const pearsonWords = () => {
    try {
      const u = new URL(addressOf(sender));
      return (u.origin === 'https://mylab.pearson.com' && /^\/Student\/(PlayerHomework|OverviewHomework)\.aspx$/i.test(u.pathname))
        || (u.origin === 'https://tdx.acs.pearson.com' && /^\/(Player\/Player|assignment\/assignmentplayer)\.aspx$/i.test(u.pathname));
    } catch { return false; }
  };
  const lists = siteLists;
  const allowed = async () => fromGlaze(sender) || !!await lmsPage(sender) || ((fromGradescope(sender) || pearsonWords()) && files.every((f) => f.startsWith('i18n/')));
  allowed().then((ok) => {
    if (ok) loadInto(m, sender, files, lists, allowed).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: String(e?.message || e) }));
    else reply({ ok: false, error: 'sender' });
  }, () => reply({ ok: false, error: 'sender' }));
  return true; // the reply comes once the files have run
});
// What loadInto put in ahead of the files asked for (navigation's libraries, core/motion.js…), per document it ran in: by
// the browser's document id, from the sender or the probe. A frame-only target can still navigate. `again` (a retry,
// as after Safari's unreported failure) puts them in again.
const docLibs = new Map(); // document -> completed files and injections still carrying them
const DOC_LIBS = 200;
const loadInto = async (m, sender, files, lists, allowed) => {
  if (files.includes('mods/page/mods.js')) blocklistCheck(); // a page is about to run mods: the daily blocklist check, if due
  if (files.includes('mods/page/mods.js')) channelCheck().catch(() => {}); // and the daily check of followed mod channels
  const injected = [...new Set([...(files.includes('content/content-ultra.js') ? ['navigation/nav.js'] : []), ...(files.includes('navigation/page/nav.js') ? ['navigation/nav.js', 'navigation/nav-items.js', 'navigation/navlayout.js'] : []), ...(files.includes('navigation/page/navbar-canvas.js') ? ['navigation/nav.js', 'navigation/nav-items.js', 'navigation/navlayout.js'] : []), ...(files.includes('navigation/page/navbar-moodle.js') ? ['navigation/nav.js', 'navigation/nav-items.js', 'navigation/navlayout.js'] : []), ...(files.includes('navigation/page/navbar.js') ? ['navigation/nav.js', 'navigation/nav-items.js', 'navigation/navlayout.js', 'navigation/navbar.js'] : []), ...(files.includes('navigation/navlayout.js') ? ['navigation/nav.js', 'navigation/nav-items.js'] : []), ...(files.includes('navigation/page/coursetabs.js') ? ['navigation/coursetabs.js'] : []), ...(files.includes('looks/page/lookparts.js') ? ['looks/lookx.js', 'looks/lookparts.js'] : []), ...(files.some((f) => MOVERS.includes(f)) ? ['core/motion.js'] : []), ...files])];
  // The document that asked, where the browser names it (Chrome): one that has since navigated away gets nothing.
  // Without a documentId, the frame, after asking it whether it still holds the document that asked (content.js's
  // docId, in Glaze's own world there). Pin the probe's document id too where available. Pinned or not, a navigation
  // landing as the files go in can run them in the frame's next document before its first content script (seen on
  // Chrome), so modules must tolerate arriving before their bootstrap in a replacement document.
  const execute = async (options) => {
    try { return await chrome.scripting.executeScript(options); } catch (e) {
      // Only the browser's refusal is permanent. An exception in a file stays retryable.
      if (String(e?.message || e) === 'Missing host permission for the tab or frames') throw new Error('sender');
      throw e;
    }
  };
  let doc = sender.documentId, target = { tabId: sender.tab.id, frameIds: [sender.frameId] };
  if (!doc) {
    const probe = await execute({ target, func: (id) => globalThis.__gzDoc === id, args: [String(m.doc)] });
    if (probe?.[0]?.result !== true) throw new Error('the frame holds another document now');
    doc = probe[0].documentId;
  }
  let state;
  if (doc) {
    target = { tabId: sender.tab.id, documentIds: [doc] };
    state = docLibs.get(doc) || { ran: new Set(), pending: new Map() };
    docLibs.delete(doc);
    docLibs.set(doc, state);
    if (docLibs.size > DOC_LIBS) docLibs.delete(docLibs.keys().next().value);
  }
  const needed = (f) => m.again === true || files.includes(f) || !state?.ran.has(f);
  const run = async () => {
    if (state && m.again !== true) {
      const waits = injected.filter((f) => !files.includes(f) && !state.ran.has(f) && state.pending.has(f));
      if (waits.length) await Promise.allSettled(waits.map((f) => state.pending.get(f)));
    }
    while (lists !== siteLists) {
      lists = siteLists;
      if (!await allowed()) throw new Error('sender');
    }
    const send = injected.filter(needed);
    const results = await execute({ target, files: send, injectImmediately: true });
    const r = results?.[0];
    if (r?.error) throw new Error(r.error.message || String(r.error));
    if (doc && r?.documentId && r.documentId !== doc) throw new Error('the frame holds another document now');
    if (r?.result == null) {
      if (!SAFARI) throw new Error('did not finish');
      return; // content.js checks readiness on Safari; the worker has no receipt to cache
    }
    if (state) for (const f of send) state.ran.add(f);
  };
  const done = run();
  if (!state) return done;
  for (const f of injected) state.pending.set(f, done);
  try { await done; } finally {
    for (const f of injected) if (state.pending.get(f) === done) state.pending.delete(f);
  }
};

// AI (ai/broker.js, docs/ai-harness.md): off by default, and nothing of it loads until a feature opens a 'glaze:ai' port.
// Who may: Glaze's own pages, or Glaze in a frame of a site it runs on (lmsPage), never a quiz's, a test's or a tool's page
// (modQuiet). Glaze's writer frame (writer.html) is Glaze's own page inside an LMS tab: it is judged by the frame it sits
// in and the tab's page, read live, and on an Ultra assignment attempt it may ask for the writer's features only once the
// tab's own Glaze has said the attempt is an assignment (aiWriter). The connections live in the worker's own store; only
// Settings' top frame reads and writes them ('glaze:ai-config'; the first screen as its Simple mode, welcomeAi), and never sees a key it kept. Every file by name, in the one call: Firefox's package loads what the
// worker's importScripts calls name (tools/build/package-firefox.sh). A task (ai/tasks/<id>.js) goes in this list too.
const aiFiles = () => importScripts('../writer/writer-sources.js', '../writer/writer-cite.js', '../ai/schema.js', '../ai/request.js', '../ai/stream.js', '../ai/failure.js', '../ai/endpoint.js', '../ai/text.js', '../ai/visual-cache.js', '../ai/models.js', '../ai/providers.js', '../ai/providers/openai.js', '../ai/providers/device.js', '../ai/providers/apple.js', '../ai/local/store.js', '../ai/local/updates.js', '../ai/local/format.js', '../ai/local/link.js', '../ai/local/ladder.js', '../ai/providers/local.js', '../ai/tools.js', '../ai/loop.js', '../ai/task.js', '../ai/memory.js', '../ai/agent/memory.js', '../ai/recall.js', '../ai/tasks/syllabus-read.js', '../ai/tasks/writer-context.js', '../ai/tasks/writer-complete.js', '../ai/tasks/writer-review.js', '../ai/tasks/writer-image.js', '../ai/tasks/writer-feedback.js', '../ai/tasks/writer-outline.js', '../ai/tasks/writer-requirements.js', '../ai/tasks/writer-cite.js', '../ai/tasks/writer-decide.js', '../ai/tasks/wording.js', '../ai/tasks/study-help.js', '../ai/current.js', '../ai/tasks/agent-tools.js', '../ai/tasks/chat-compact.js', '../ai/agent/js.js', '../ai/agent/places.js', '../ai/agent/wakes.js', '../ai/agent/school.js', '../ai/settings.js', '../ai/broker.js', '../ai/ask.js');
globalThis.addEventListener?.('install', aiFiles);
// run_js's engine (ai/agent/js.js), cached here so the worker may import it on its first run; its WebAssembly loads then.
globalThis.addEventListener?.('install', () => importScripts('../vendor/quickjs/quickjs.js'));
const ai = () => { if (typeof GZ_AI_BROKER === 'undefined') aiFiles(); return GZ_AI_BROKER; };
// One canonical store for Ask, receipt controls, Drive and backup. Storage's native object is stable across adapters.
let memoryStore = null;
const rimeMemory = () => {
  if (typeof GZ_MEMORY === 'undefined') importScripts('../ai/memory.js');
  return (memoryStore ||= GZ_MEMORY.open({ local: chrome.storage.local, keys: () => keysOf('local') }));
};
const rimeMemoryOn = async () => {
  if (!await glazeOn()) return false;
  const raw = (await chrome.storage.local.get('ai')).ai;
  return raw?.memory !== false && GZ_AI_SETTINGS.allowed(GZ_AI_SETTINGS.clean(raw), 'ask');
};
// The outer check selects the same local catalog as Ask. The broker separately checks its final pinned weights.
const rimeMemoryCapable = async () => {
  const sel = GZ_AI_SETTINGS.resolve(GZ_AI_SETTINGS.clean((await chrome.storage.local.get('ai')).ai), 'ask');
  const all = (await aiEnv().vault.get('connections')) || {};
  const rec = all[sel?.use] || (sel?.use === 'local' ? { provider: 'local' } : null);
  if (rec?.provider !== 'local' || !GZ_AI_SETTINGS.PROVIDERS.includes('local')) return true;
  const { provider: _p, name: _n, ...raw } = rec, cfg = GZ_AI_LOCAL.config(raw);
  if (!cfg || typeof GZ_AI_LOCAL.memoryVersion !== 'function') return false;
  const catalog = await GZ_AI_LOCAL.catalog(cfg), model = catalog?.models?.find((m) => m.id === cfg.model);
  return typeof model?.weights === 'string' && await GZ_AI_LOCAL.memoryVersion({ ...cfg, weights: model.weights }) === 1;
};
// Settings controls are local even with AI off or no school login. A school receipt reuses Ask's fresh account lease.
globalThis.addEventListener?.('install', () => importScripts('../ai/memory-manager.js'));
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:memory') return;
  (async () => {
    if (typeof GZ_MEMORY_MANAGER === 'undefined') importScripts('../ai/memory-manager.js');
    if (!GZ_MEMORY_MANAGER.valid(m)) return { ok: false, error: 'request' };
    const all = fromEditor(s) && s.frameId === 0 && extensionOrigin(s);
    const scope = all ? null : await rimeCurrent(s, {});
    if (!all && (!scope?.account || !await scope.valid())) return { ok: false, error: 'scope' };
    return GZ_MEMORY_MANAGER.run(m, { store: rimeMemory(), all, ...(scope && { account: scope.account, valid: scope.valid }),
      state: async () => (await chrome.storage.local.get('ai')).ai?.memory !== false,
      setEnabled: (enabled) => (brokerTurn ||= GZ_CARDS.queue())(async () => {
        const raw = (await chrome.storage.local.get('ai')).ai;
        if (!enabled) GZ_MEMORY.invalidateHeld({ local: chrome.storage.local });
        await chrome.storage.local.set({ ai: { ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}), memory: enabled } });
        await rimeMemory().invalidate();
        return true;
      }),
    });
  })().then(reply, () => reply({ ok: false, error: 'write' }));
  return true;
});
// Ask Rime (ai/ask.js): its panel's port, from the AI port's senders. Its model runs go through the broker as this sender's;
// its tool calls through agents/calls.js with Agents' tools and approval window (mcpCore: the native link stays off).
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'glaze:ask') return;
  const s = p.sender || {}, allowed = (what) => aiSender(s, what), core = mcpCore(), pageEnv = rimePage(s);
  ai(); GZ_AI_ASK.connect(p, { allowed, broker: (q) => ai().connect(q, { ...aiEnv(), who: String(s.tab?.id ?? 'none'), allowed }), settings: aiEnv().settings, enabled: glazeOn,
    registry: GZ_MCP_REGISTRY, state: mcpRead, approve: core.approve, refresh: mcpRefresh, accounts: async () => (await GZ_AI_TOOLS.get('accounts_list').run({}, mcpCtx(null))).items,
    local: chrome.storage.local, keys: mcpKeys, now: Date.now, turn: (f) => (brokerTurn ||= GZ_CARDS.queue())(f),
    memory: { store: rimeMemory(), on: rimeMemoryOn, capable: rimeMemoryCapable },
    ...pageEnv, current: async (m) => { const out = await rimeCurrent(s, m); if (!out) throw GZ_AI_REQUEST.error('changed'); if (out.page) pageEnv.setPage(out.page); return out; }, scope: `${s.tab?.id}|${s.documentId || `${s.frameId}|${s.url}`}`, level: rimeLevel, counts: true, own: { read: rimeWakesEnv().read, tab: (account, op, args, options) => { mcpCore(); return mcpTabs().run(account, op, args, options); }, writer: async () => GZ_SANITIZE(await chrome.storage.sync.get(null)).enhance.writer !== false, wakes: rimeWakesEnv() } });
});
// The tools level of Ask Rime's model (ai/ask.js route): Glaze's own model's, as models.json says it was trained (1 for Rime r5,
// so its requests stay what it was gated on); every other model gets Rime's own tools.
const rimeLevel = async () => {
  const sel = GZ_AI_SETTINGS.resolve(GZ_AI_SETTINGS.clean((await chrome.storage.local.get('ai')).ai), 'ask');
  const all = (await aiEnv().vault.get('connections')) || {};
  const rec = all[sel?.use] || (sel?.use === 'local' ? { provider: 'local' } : null);
  if (rec?.provider !== 'local' || !GZ_AI_SETTINGS.PROVIDERS.includes('local')) return 3;
  const { provider: _p, name: _n, ...raw } = rec;
  const cfg = GZ_AI_LOCAL.config(raw);
  return cfg ? GZ_AI_LOCAL.toolsLevel(cfg) : 1;
};
const rimePage = (s) => { let page = { url: s.url }; return { tab: s.tab?.id, session: chrome.storage.session, now: Date.now, page: () => page, setPage: (v) => { page = v; } }; };
// A school page's look for reminders and watches that fired (ai/agent/wakes.js peek): how many, none taken; the panel takes them.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:rime' || m.op !== 'peek') return;
  (async () => {
    if (await aiSender(s, { op: 'status', feature: 'ask' }) !== true || !await glazeOn()) return {};
    const a = (await chrome.storage.local.get('ai')).ai;
    if (a?.on !== true || a.features?.ask !== true) return {};
    ai();
    if (!GZ_AI_SETTINGS.allowed(GZ_AI_SETTINGS.clean(a), 'ask')) return {};
    return { fired: await GZ_AI_RIME_WAKES.peek(rimeWakesEnv()), carried: (await GZ_AI_ASK.arrival(rimePage(s))).length > 0 };
  })().then(reply, () => reply({}));
  return true;
});
let aiVault = null, aiLocal = null, aiRevision = 0;
(globalThis.GZ_LAZY?.storageFence || chrome.storage.onChanged).addListener((changes, area) => {
  if ((area === 'local' && changes.ai) || (area === 'sync' && changes.enabled)) aiRevision++;
});
(globalThis.GZ_LAZY?.permissionFence || chrome.permissions?.onRemoved)?.addListener(() => { aiRevision++; });
const aiEnv = () => ({
  settings: async () => (await chrome.storage.local.get(GZ_AI_SETTINGS.KEY))[GZ_AI_SETTINGS.KEY],
  enabled: async () => (await chrome.storage.sync.get('enabled')).enabled !== false,
  revision: () => aiRevision,
  vault: (aiVault ||= GZ_AI_BROKER.vault()), local: (aiLocal ||= brokerArea('local')), reach: reachable, fetch: (u, i) => fetch(u, i), task: (id) => GZ_AI_TASKS.get(id),
  say: (m) => chrome.runtime.sendMessage?.(m)?.catch?.(() => {}), // the device model's download progress, to Settings
});
// Ultra's assignment and test attempts share one route (navigation/page/sidebar.js reads it too). What the attempt is, Glaze's
// content script in that document says ('glaze:attempt-kind' { kind: 'assignment' | 'test' | 'unknown' }), with
// LMS and live ancestry checks but on this route; kept for that document's own page, including a course-tab frame. Unknown is a test, and
// takes back an earlier 'assignment' once the page shows it can't be one.
// The writer frame is judged by the frame it sits in: the writer's claim of its pass (glaze:writer, and Documents' frame's,
// glaze:papers) names it with aiFrameHost(writer frame's sender, the sender that asked for the pass); a writer frame no claim
// named may not ask. Both
// are kept in storage.session too, so a stopped worker remembers them.
const AI_ATTEMPT = /^\/ultra\/courses\/(_\d+_\d+)\/assessment\/_\d+_\d+\/attempt\/(?:create|_\d+_\d+)\/?$/;
const AI_WRITER = ['completion', 'writing'];
const AI_FRAMES = ['/writer.html', '/papers.html']; // Writer's frame, and Documents as a page of an LMS tab (glaze:papers)
const aiAttempts = new Map(); // `${tab id}|${document id}` → { page, kind, frameId, documentId }
const aiRevisions = new Map(); // tab id -> revision and count of readers that still depend on it
const aiReports = new Map(); // per-document report order, independent of navigation and session hydration
const aiHosts = new Map(); // `${tab id}|${writer frame id}` → { frameId, documentId?, writerDocumentId? } of its host and claimed writer
const aiPage = (url) => { try { const u = new URL(url); return u.origin + u.pathname + u.search; } catch { return ''; } };
const aiAttemptKey = (tabId, documentId) => Number.isInteger(tabId) && typeof documentId === 'string' && documentId ? `${tabId}|${documentId}` : '';
let aiSaving = null, aiDirty = false;
const aiKeep = () => {
  aiWatch();
  const area = chrome.storage.session;
  if (!aiHydrated || !area) return true;
  aiDirty = true;
  return aiSaving ||= (async () => {
    let saved;
    do {
      aiDirty = false;
      saved = await area.set({ aiAttempts: Object.fromEntries(aiAttempts), aiHosts: Object.fromEntries(aiHosts) }).then(() => true, () => false);
    } while (aiDirty);
    aiSaving = null;
    return saved;
  })();
};
// A navigation invalidates every pending read of that tab, even if its last seat or report disappeared in between.
const aiDuring = async (id, read) => {
  const state = aiRevisions.get(id) || { revision: 0, readers: 0 };
  aiRevisions.set(id, state);
  state.readers++;
  aiWatch();
  const revision = state.revision, current = () => state.revision === revision;
  try {
    const result = await read(current);
    return current() && result;
  } finally {
    if (!--state.readers) aiRevisions.delete(id);
    aiWatch();
  }
};
const aiTabEvents = [
  tabWatch('onUpdated', (id, change) => {
    if (change.url !== undefined) aiForget(id, change.url);
    else if (change.status === 'loading') aiInvalidate(id);
    if (change.status === 'complete') aiPruneDocuments(id);
  }),
  tabWatch('onRemoved', (id) => aiForget(id)),
  tabWatch('onReplaced', (added, removed) => aiForget(removed)),
];
let aiHydrated = false, aiRestoring = null, aiKeptRead = null;
// Seats (aiHosts) listen for nothing: Ultra's page outlives every route, and each use reads the seat's document live.
function aiWatch() {
  const on = !!aiRestoring || aiAttempts.size > 0 || aiRevisions.size > 0;
  for (const watch of aiTabEvents) watch(on);
}
const aiKept = () => aiHydrated ? undefined : (aiKeptRead ||= aiRestore());
const aiRestore = async () => {
  aiRestoring = new Map();
  aiWatch();
  const restored = [];
  let dropped = false;
  try {
    const r = await chrome.storage.session?.get(['aiAttempts', 'aiHosts']);
    const tabOf = (k) => Number(k.split('|')[0]);
    const ids = [...new Set([...Object.keys(r?.aiAttempts || {}), ...Object.keys(r?.aiHosts || {})].map(tabOf).filter(Number.isInteger))];
    // Each tab as it is now: gone (closed or replaced while no worker listened) → null; unknown (no API, no answer) → undefined.
    const tabs = new Map(await Promise.all(ids.map(async (id) => {
      try { if (typeof chrome.tabs?.get !== 'function') return [id, undefined]; return [id, (await chrome.tabs.get(id)) || null]; } catch { return [id, null]; }
    })));
    for (const [key, v] of Object.entries(r?.aiAttempts || {})) {
      const id = tabOf(key), tab = tabs.get(id);
      const change = aiRestoring.get(id);
      const moved = tab === null || change?.closed || (v?.frameId === 0 &&
        ((change && change.page !== v.page) || (typeof tab?.url === 'string' && aiPage(tab.url) !== v.page)));
      if (key === aiAttemptKey(id, v?.documentId) && typeof v?.page === 'string' && Number.isInteger(v.frameId) && v.frameId >= 0
        && ['assignment', 'test', 'unknown'].includes(v.kind) && !moved) {
        restored.push(key);
        if (!aiAttempts.has(key)) aiAttempts.set(key, v);
      }
      else dropped ||= moved;
    }
    for (const [k, v] of Object.entries(r?.aiHosts || {})) {
      const gone = tabs.get(tabOf(k)) === null || aiRestoring.get(tabOf(k))?.closed;
      if (!aiHosts.has(k) && Number.isInteger(v?.frameId) && !gone) aiHosts.set(k, v);
      else dropped ||= gone;
    }
  } catch { /* Session storage unavailable. Only fresh reports can grant access. */ }
  finally {
    aiHydrated = true;
    aiRestoring = null;
    aiKeptRead = null;
    if (dropped) aiKeep(); else aiWatch();
  }
  return restored;
};
const aiAttempt = async (tabId, { frameId, documentId }, page, live = true) => {
  await aiKept();
  const key = aiAttemptKey(tabId, documentId), kept = aiAttempts.get(key);
  if (!kept || kept.frameId !== frameId) return null;
  if (kept.page !== aiPage(page)) {
    if (live) { aiAttempts.delete(key); aiReports.delete(key); aiKeep(); }
    return null;
  }
  // A held frame may return to standby without replacing its document. Check its seat again at use.
  if (live && kept.kind === 'assignment' && frameId > 0) {
    const frame = await ctabFrame(tabId, frameId, documentId, new URL(page));
    if (frame?.result?.attemptKind !== 'assignment' || aiAttempts.get(key) !== kept) return null;
  }
  return kept.kind;
};
// Child navigations have no tabs.onUpdated event. A new document in a frame retires the earlier document's evidence;
// every use still scripts the pinned document and compares its live page, so a frame id or SPA history cannot inherit it.
const aiRetire = (tabId, frameId, documentId) => {
  for (const [key, v] of aiAttempts) if (key.startsWith(`${tabId}|`) && v.frameId === frameId && v.documentId !== documentId) {
    aiAttempts.delete(key); aiReports.delete(key);
  }
  aiWatch();
};
const aiFrameHost = async (frame, host) => {
  if (!Number.isInteger(frame?.tab?.id) || !(frame.frameId > 0) || host?.tab?.id !== frame.tab.id || !Number.isInteger(host.frameId) || host.frameId === frame.frameId) return;
  return aiDuring(frame.tab.id, async (current) => {
    await aiKept();
    if (!current()) return;
    if (host.documentId) aiRetire(host.tab.id, host.frameId, host.documentId);
    aiHosts.delete(`${frame.tab.id}|${frame.frameId}`);
    aiHosts.set(`${frame.tab.id}|${frame.frameId}`, { frameId: host.frameId, ...(typeof host.documentId === 'string' && { documentId: host.documentId }),
      ...(typeof frame.documentId === 'string' && { writerDocumentId: frame.documentId }) });
    while (aiHosts.size > 64) aiHosts.delete(aiHosts.keys().next().value);
    await aiKeep();
  });
};
// A completed load can be a same-document transition. Probe only documents this tab was already watching. Seats stay: a
// document in the back-forward cache can't be probed and comes back with its Writer frame, and aiWriter reads it live.
const aiPruneDocuments = (id) => {
  const pins = new Map();
  for (const records of [aiAttempts]) for (const [key, record] of records) {
    if (!record.documentId || !key.startsWith(`${id}|`)) continue;
    if (!pins.has(record.documentId)) pins.set(record.documentId, []);
    pins.get(record.documentId).push({ records, key, record });
  }
  for (const [doc, entries] of pins) {
    chrome.scripting.executeScript({ target: { tabId: id, documentIds: [doc] }, func: () => null })
      .catch(() => []).then((frames) => {
        if (frames.some((f) => f.documentId === doc)) return;
        let retired = false;
        for (const { records, key, record } of entries) if (records.get(key) === record) {
          records.delete(key);
          if (records === aiAttempts) aiReports.delete(key);
          retired = true;
        }
        if (retired) aiKeep();
      });
  }
};
const aiInvalidate = (id) => {
  const state = aiRevisions.get(id);
  if (state) state.revision++;
};
const aiForget = (id, url) => {
  aiInvalidate(id);
  if (aiRestoring) {
    const previous = aiRestoring.get(id), page = aiPage(url);
    aiRestoring.set(id, { closed: url === undefined || previous?.closed,
      page: previous && previous.page !== page ? null : page });
  }
  const pages = [...aiAttempts].filter(([key, v]) => key.startsWith(`${id}|`) && (url === undefined || (v.frameId === 0 && v.page !== aiPage(url)))).map(([key]) => key);
  const hosts = url === undefined ? [...aiHosts.keys()].filter((k) => k.startsWith(`${id}|`)) : [];
  for (const key of pages) { aiAttempts.delete(key); aiReports.delete(key); }
  for (const k of hosts) aiHosts.delete(k);
  if (pages.length || hosts.length) aiKeep(); else aiWatch();
};
// pushState also reports 'loading'. Seats and attempt evidence belong to documents, not a tab's load status: every AI
// request re-reads the pinned host document, its live URL and ancestry. A real reload fails that document check, even at
// the same URL. URL changes still fence in-flight reports and retire the top page's earlier attempt evidence (aiTabEvents).
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:attempt-kind') return;
  (async () => {
    const key = aiAttemptKey(s.tab?.id, s.documentId);
    if (s.id !== chrome.runtime.id || !key || !Number.isInteger(s.frameId) || s.frameId < 0 || !['assignment', 'test', 'unknown'].includes(m.kind) || fromGlaze(s)) return false;
    // A course-tab sender can retain its initial about:blank URL. Its claimed current page is only a candidate:
    // the pinned document's live URL, origin and complete ancestor chain must all confirm it below.
    const u = new URL(m.page === undefined ? addressOf(s) : m.page);
    if (u.protocol !== 'https:' || !AI_ATTEMPT.test(decodeURIComponent(u.pathname))) return false;
    // A newer report takes precedence even when an older report's asynchronous checks finish last.
    return aiDuring(s.tab.id, async (current) => {
      const report = {};
      aiReports.set(key, report);
      // Close the earlier grant before validation yields, including before session hydration can restore it. A test or
      // unknown report must fence both Writer features while the worker checks it. Hydrate the seats before persisting.
      const at = { page: aiPage(u.href), frameId: s.frameId, documentId: s.documentId };
      const pending = { ...at, kind: 'unknown' };
      aiAttempts.set(key, pending);
      try {
        await aiKept();
        if (!current() || aiReports.get(key) !== report) return false;
        aiKeep();
        if ((s.origin !== undefined && s.origin !== u.origin) || (await chrome.storage.sync.get('enabled')).enabled === false || !await lmsPage(s)) return false;
        if (s.frameId > 0) {
          const live = await ctabFrame(s.tab.id, s.frameId, s.documentId, u);
          if (!live || (m.kind === 'assignment' && live.result.attemptKind !== 'assignment')) return false;
        } else {
          const [tab, frames] = await Promise.all([chrome.tabs.get(s.tab.id), chrome.scripting.executeScript({ target: { tabId: s.tab.id, documentIds: [s.documentId] }, func: aiFramePage })]);
          const live = frames?.[0];
          if (live?.documentId !== s.documentId || live?.frameId !== 0 || aiPage(live?.result?.href) !== aiPage(u.href)
            || live?.result?.origin !== u.origin || !await aiLmsFrame(tab, live, 0)) return false;
        }
        if (!current() || aiReports.get(key) !== report) return false;
        aiRetire(s.tab.id, s.frameId, s.documentId);
        aiAttempts.set(key, { ...at, kind: m.kind });
        return await aiKeep() && current() && aiReports.get(key) === report;
      } finally {
        if (aiReports.get(key) === report) {
          aiReports.delete(key);
          if (aiAttempts.get(key) === pending) { aiAttempts.delete(key); aiKeep(); }
        }
      }
    });
  })().then((ok) => reply({ ok }), () => reply({ ok: false }));
  return true;
});
// A frame's address and every address above it, read in its own document (aiSender's content-script check too).
const aiFramePage = (course) => {
  try {
    if (course && (window === window.top || window.parent !== window.top || window.frameElement?.name !== `gz-ctab:${course}`)) return null;
    const ancestors = [];
    for (let frame = window; frame !== frame.top;) { frame = frame.parent; ancestors.push(frame.location.href); }
    return { href: location.href, origin: globalThis.origin || location.origin, ancestors, ...(course && { doc: globalThis.__gzDoc }), attemptKind: globalThis.GZ_WRITER_ULTRA?.pageKind?.(document) || '' };
  } catch { return null; }
};
// A course tab (navigation/page/coursetabs.js) runs an attempt opened from the outline in a frame of the tab's page. A frame
// counts as one only when Glaze made it for the attempt's course: the page's own Glaze, in its world where the page's scripts
// can't reach, lists the frames it holds for that course (GZ_CTABS.seat: runtime frame ids, else content.js's document ids,
// read in Glaze's world); then the sender's document, pinned by documentId, must be one of them, the page's direct child
// named for that course, at the attempt's address, under an approved Ultra page outside an assessment. A frame on another
// site, one inside a frame, or one the page made never is.
const ctabOwner = (course) => ({
  ids: globalThis.GZ_CTX?.on?.() === true ? globalThis.GZ_CTABS?.seat?.(course) : [],
  href: location.href, origin: globalThis.origin || location.origin,
});
const ctabFrame = async (tabId, frameId, documentId, url) => {
  try {
    const course = AI_ATTEMPT.exec(decodeURIComponent(url.pathname))?.[1];
    if (!course || !(frameId > 0) || !documentId) return null;
    const [top] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: ctabOwner, args: [course] });
    const owner = top?.result;
    if (top?.frameId !== 0 || !Array.isArray(owner?.ids) || !owner.ids.length || owner.origin !== url.origin) return null;
    const parent = new URL(owner.href);
    if (parent.origin !== url.origin || modQuiet(decodeURIComponent(parent.pathname))
      || !await fromUltra({ id: chrome.runtime.id, tab: { id: tabId }, frameId: 0, url: parent.href })) return null;
    const [live] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, func: aiFramePage, args: [course] });
    const page = live?.result;
    if (live?.frameId !== frameId || live.documentId !== documentId || page?.origin !== url.origin || aiPage(page.href) !== aiPage(url.href)
      || page.ancestors?.length !== 1 || aiPage(page.ancestors[0]) !== aiPage(parent.href)
      || !(owner.ids.includes(frameId) || (typeof page.doc === 'string' && owner.ids.includes(page.doc)))) return null;
    return live;
  } catch { return null; }
};
// The LMS document's own page may be an attempt. Every ancestor must be a same-origin LMS page outside a quiet route.
const aiLmsFrame = async (tab, live, frameId) => {
  const page = live?.result;
  if (typeof page?.href !== 'string' || typeof page.origin !== 'string' || !Array.isArray(page.ancestors) || (frameId === 0) !== !page.ancestors.length) return false;
  const own = new URL(page.href), top = new URL(tab.url);
  if (own.origin !== page.origin || top.origin !== page.origin || aiPage(page.ancestors.at(-1) || page.href) !== aiPage(tab.url)) return false;
  for (const address of page.ancestors) {
    const parent = new URL(address);
    if (parent.origin !== page.origin || modQuiet(decodeURIComponent(parent.pathname))
      || !await lmsPage({ id: chrome.runtime.id, tab, frameId: 0, url: parent.href, origin: parent.origin })) return false;
  }
  return !!await lmsPage({ id: chrome.runtime.id, tab, frameId, url: page.href, origin: page.origin });
};
// A writer frame, by the frame it sits in, read now with the tab: true, false, or 'attempt' (an Ultra attempt that isn't
// known to be an assignment, asked for the writer's features). The frame it sits in, every frame above it and the tab's
// page: one LMS site Glaze runs on, never a quiet route, but the tab's own attempt page, where only the writer's features
// may ask, once that host document is said to be an assignment. A cancel only stops.
const aiWriter = (s, { op, feature } = {}) => aiDuring(s.tab.id, async () => {
  const papers = s.url?.split(/[?#]/)[0] === chrome.runtime.getURL('papers.html');
  if (papers) {
    await settingsFramesLoaded;
    if (!trustedFrame(s, 'papers')) return false; // a replacement claim revokes the earlier seat before its storage write
  }
  await aiKept();
  const host = aiHosts.get(`${s.tab.id}|${s.frameId}`);
  if (!host || (host.writerDocumentId && host.writerDocumentId !== s.documentId)) return false;
  const current = () => aiHosts.get(`${s.tab.id}|${s.frameId}`) === host && (!papers || trustedFrame(s, 'papers'));
  const target = host.documentId ? { tabId: s.tab.id, documentIds: [host.documentId] } : { tabId: s.tab.id, frameIds: [host.frameId] };
  const [tab, frames] = await Promise.all([chrome.tabs.get(s.tab.id), chrome.scripting.executeScript({ target, func: aiFramePage })]);
  const live = frames?.[0], page = live?.result;
  if (host.documentId && live?.documentId !== host.documentId) return false;
  let path;
  try { if (!await aiLmsFrame(tab, live, host.frameId)) return false; path = decodeURIComponent(new URL(page.href).pathname); } catch { return false; }
  if (!modQuiet(path)) return current();
  if (!AI_ATTEMPT.test(path)) return false;
  if (op === 'cancel') return current();
  if (!AI_WRITER.includes(feature)) return false;
  const assignment = host.documentId && await aiAttempt(tab.id, host, page.href) === 'assignment' && page.attemptKind === 'assignment';
  return current() && (assignment || 'attempt');
});
// Submit messages can outlive the route that sent them. Only a new claim or review needs live admission: from the tab's page,
// or a course tab's frame (ctabFrame).
const aiSubmitAssignment = (s, url) => aiDuring(s.tab.id, async () => {
  if (!s.documentId) return false;
  await aiKept();
  if (s.frameId === 0) {
    const [live] = await chrome.scripting.executeScript({ target: { tabId: s.tab.id, documentIds: [s.documentId] }, func: aiFramePage });
    if (live?.frameId !== 0 || live.documentId !== s.documentId || live.result?.attemptKind !== 'assignment'
      || live.result.origin !== url.origin || aiPage(live.result.href) !== aiPage(url.href)) return false;
  }
  return await aiAttempt(s.tab.id, s, url.href) === 'assignment';
});
const aiSender = async (s, what = {}) => {
  if (s.id !== chrome.runtime.id) return false;
  if (fromGlaze(s)) {
    if (s.frameId === 0 || (s.frameId === undefined && !s.tab)) return true;
    let path;
    try { path = new URL(s.url).pathname; } catch { return false; }
    return Number.isInteger(s.frameId) && s.frameId > 0 && Number.isInteger(s.tab?.id) && AI_FRAMES.includes(path) && aiWriter(s, what);
  }
  if (!Number.isInteger(s.frameId) || s.frameId < 0 || !Number.isInteger(s.tab?.id)) return false;
  return aiDuring(s.tab.id, () => aiLmsSender(s, what));
};
const aiLmsSender = async (s, what) => {
  const safe = async (sender, top, live) => {
    let u, parent;
    try { u = new URL(addressOf(sender)); parent = new URL(top); } catch { return false; }
    if (sender.origin !== undefined && sender.origin !== u.origin) return false;
    if (parent.origin !== u.origin || !await lmsPage(sender)) return false;
    const path = decodeURIComponent(u.pathname), topPath = decodeURIComponent(parent.pathname);
    const assignment = what.feature === 'ask' && AI_ATTEMPT.test(path) && !!sender.documentId
      && (sender.attemptKind === undefined || sender.attemptKind === 'assignment')
      && await aiAttempt(sender.tab.id, sender, u.href, live) === 'assignment';
    return (!modQuiet(path) || assignment) && (!modQuiet(topPath) || (assignment && aiPage(parent.href) === aiPage(u.href)));
  };
  if (!await safe(s, s.tab.url, false)) return false;
  // A Port's sender URL is a snapshot. Re-read the isolated document and its tab so SPA navigation or an assessment
  // ancestor cannot retain an earlier course page's authority. documentId pins the frame where the browser supplies it.
  const target = s.documentId ? { tabId: s.tab.id, documentIds: [s.documentId] } : { tabId: s.tab.id, frameIds: [s.frameId] };
  if (what.feature === 'ask') await chrome.scripting.executeScript({ target, files: ['writer/writer-ultra.js'] });
  const [tab, frames] = await Promise.all([chrome.tabs.get(s.tab.id), chrome.scripting.executeScript({ target, func: aiFramePage })]);
  const live = frames?.[0], page = live?.result;
  if (s.documentId && live?.documentId !== s.documentId) return false;
  if (typeof page?.href !== 'string' || typeof page.origin !== 'string' || !Array.isArray(page.ancestors)
    || (s.frameId === 0) !== !page.ancestors.length || aiPage(page.ancestors.at(-1) || page.href) !== aiPage(tab.url)) return false;
  for (const address of page.ancestors) {
    let parent;
    try { parent = new URL(address); } catch { return false; }
    if (parent.origin !== page.origin || modQuiet(decodeURIComponent(parent.pathname))) return false;
  }
  return safe({ ...s, url: page.href, origin: page.origin, attemptKind: page.attemptKind || '', tab }, tab.url, true);
};
// A separate read-only channel from Writer. It grants no agent-app tools and does not depend on mcp.on.
const rimeWriters = new Set(), rimeWriterArrivals = new Set();
let rimeWriterSeq = 0, rimeDocHandles, rimeWriterWoken = false;
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'glaze:ask-writer') return;
  const sender = port.sender || {}, seat = { sender, port, waits: new Map(), gone: false };
  const end = () => { seat.gone = true; rimeWriters.delete(seat); for (const done of [...seat.waits.values()]) done(null); };
  port.onDisconnect.addListener(end);
  port.onMessage.addListener((m) => { if (Number.isSafeInteger(m?.id)) seat.waits.get(m.id)?.(m.value || null); });
  Promise.resolve().then(() => fromGlaze(sender) && sender.frameId > 0 && aiSender(sender, { op: 'run', feature: 'writing' })).then((ok) => {
    if (ok === true && !seat.gone) { rimeWriters.add(seat); for (const arrived of rimeWriterArrivals) arrived(seat); }
    else { end(); try { port.disconnect(); } catch { /* gone */ } }
  }, () => { end(); try { port.disconnect(); } catch { /* gone */ } });
});
const rimeWriterAsk = (seat, binding) => new Promise((resolve) => {
  if (seat.gone) return resolve(null);
  const id = ++rimeWriterSeq;
  const done = (value) => { clearTimeout(timer); seat.waits.delete(id); resolve(value); };
  const timer = setTimeout(done, 2000, null);
  seat.waits.set(id, done);
  try { seat.port.postMessage({ id, op: 'current', token: binding.token, revision: binding.revision }); } catch { done(null); }
});
const rimeWriterCurrent = async (s, at, binding) => {
  if (!at?.href || !at.account || !binding || !/^[a-f0-9]{32}$/.test(binding.token) || !Number.isSafeInteger(binding.revision) || binding.revision < 0) return null;
  const seats = [...rimeWriters].filter((seat) => seat.sender.tab?.id === s.tab.id && !seat.gone);
  const readSeat = async (seat) => {
    if (seat.gone || seat.sender.tab?.id !== s.tab.id) return null;
    await aiKept();
    const host = aiHosts.get(`${s.tab.id}|${seat.sender.frameId}`);
    if (!host || host.documentId !== s.documentId || host.frameId !== s.frameId || await aiSender(seat.sender, { op: 'run', feature: 'writing' }) !== true) return null;
    const value = await rimeWriterAsk(seat, binding);
    if (!value || value.token !== binding.token || value.revision !== binding.revision || !(typeof value.key === 'string' || value.key === null)) return null;
    const key = value.key, compose = key === null && value.mode === 'compose' && ['post', 'reply', 'message', 'journal'].includes(value.kind)
      && value.owner === `${new URL(at.href).origin}/${at.account}`;
    if (key === null && !compose) return null;
    const parts = typeof key === 'string' ? key.split('|') : [];
    // Standalone documents can be pinned only by their same-document frame seat. Assignment keys must match live user,
    // school and resource exactly; the raw key never enters model input or a page message.
    const local = typeof key === 'string' && /^doc:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(key);
    if (!compose && !local && (parts.length !== 4 || parts[0] !== new URL(at.href).host.toLowerCase() || parts[1] !== at.account
      || parts[2] !== at.capture?.current?.course?.id || parts[3] !== at.capture?.current?.assignment?.id)) return null;
    if (value.context?.kind === 'test' || typeof value.text !== 'string' || value.text.length > 3072) return null;
    return { seat, value, kind: compose ? value.kind === 'journal' ? 'journal' : ['post', 'reply'].includes(value.kind) ? 'discussion' : 'compose' : 'paper' };
  };
  let found = (await Promise.all(seats.map(readSeat))).filter(Boolean);
  // A restarted worker has lost its ports; Safari may leave the editor believing its old port is still open.
  // Wake once, without private bindings or agent access, and wait for the exact authenticated editor to answer.
  // Never broadcast over live seats: that would revoke another Ask turn's pinned port.
  if (!seats.length && ((!rimeWriterWoken && !rimeWriters.size) || rimeWriterArrivals.size) && typeof chrome.runtime.sendMessage === 'function') {
    const match = await new Promise((resolve) => {
      let finished = false;
      const done = (value) => { if (finished) return; finished = true; clearTimeout(timer); rimeWriterArrivals.delete(arrived); resolve(value); };
      const arrived = (seat) => { readSeat(seat).then((value) => { if (value) done(value); }, () => {}); };
      const timer = setTimeout(done, 2000, null);
      rimeWriterArrivals.add(arrived);
      for (const seat of rimeWriters) arrived(seat);
      if (!rimeWriterWoken && !rimeWriters.size) {
        rimeWriterWoken = true;
        try { Promise.resolve(chrome.runtime.sendMessage({ type: 'glaze:ask-writer', op: 'wake' })).catch(() => {}); } catch { /* wait for a reconnect */ }
      }
    });
    if (match) found = [match];
  }
  if (found.length !== 1) return null;
  const match = found[0];
  if (match.value.key === null) return match;
  if (!rimeDocHandles) { mcpCore(); rimeDocHandles = GZ_MCP_WRITER.handles(chrome.storage.session); }
  return { seat: match.seat, value: match.value, kind: match.kind, id: await rimeDocHandles.handle(match.value.key) };
};
// Capture in the pinned isolated document, never accept page identity supplied by an Ask message.
// The authenticated account is refreshed independently of Glaze's memoized page helper.
const rimeRead = async () => {
  const page = (() => { try { const ancestors = []; for (let f = window; f !== f.top;) { f = f.parent; ancestors.push(f.location.href); }
    return { href: location.href, origin: location.origin, ancestors }; } catch { return null; } })();
  if (!page) return null;
  const capture = globalThis.GZ_ASK_CURRENT?.capture?.();
  const site = capture?.current?.site || globalThis.GZ_CTX?.site;
  const control = new AbortController(), timer = setTimeout(() => control.abort(), 5000);
  try {
    const endpoint = site === 'ultra' ? '/learn/api/v1/users/me' : site === 'canvas' ? '/api/v1/users/self/profile' : '';
    if (!endpoint) return page;
    const res = await fetch(location.origin + endpoint, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: control.signal, headers: { accept: 'application/json' } });
    const id = res.ok ? (await res.json())?.id : null;
    if (location.href !== page.href || !/^(?:\d{1,20}|_\d{1,20}_\d{1,20})$/.test(String(id)) || String(id).length > 40) return page;
    return { ...page, ...(capture && { capture }), account: String(id) };
  } catch { return page; } finally { clearTimeout(timer); }
};
const rimeCurrent = async (s, m = {}) => {
  if (!Number.isInteger(s.tab?.id) || !Number.isInteger(s.frameId) || fromGlaze(s)) return null;
  const target = s.documentId ? { tabId: s.tab.id, documentIds: [s.documentId] } : { tabId: s.tab.id, frameIds: [s.frameId] };
  const read = async () => {
    const [tab, frames] = await Promise.all([chrome.tabs.get(s.tab.id), chrome.scripting.executeScript({ target, func: rimeRead })]);
    const live = frames?.[0], page = live?.result;
    if (!page || (s.documentId && live.documentId !== s.documentId) || !await aiLmsFrame(tab, live, s.frameId)) return null;
    return { ...page, documentId: live.documentId };
  };
  const at = await read();
  if (m.currentPage !== undefined && at?.href !== m.currentPage) return null;
  if (!at || !await aiSender(s, { op: 'run', feature: 'ask' })) return null;
  // Context-free questions still pin the live URL; a late reply on a different SPA surface is rejected.
  let value = null, writer = null;
  if (at.account && at.capture?.currentPage === at.href && m.currentPage === at.href) {
    ai();
    value = GZ_AI_CURRENT.clean(at.capture.current, { caps: { context: 131072 } });
    if (value) {
      value = { ...value }; delete value.document; if (value.material?.source === 'writer') delete value.material;
      if (m.writer !== undefined) {
        const pin = m.writer, live = at.capture.writer;
        if (!pin || Object.keys(pin).sort().join() !== 'revision,token' || pin.token !== live?.token || pin.revision !== live?.revision) return null;
        writer = await rimeWriterCurrent(s, at, pin);
      }
      if (writer) value = GZ_AI_CURRENT.clean({ ...value, view: 'document', document: { ...(writer.id && { id: writer.id }), title: writer.value.title || '', kind: writer.kind, revision: writer.value.revision }, material: { text: writer.value.text, source: 'writer', truncated: writer.value.truncated === true } }, { caps: { context: 131072 } });
    }
  }
  // A requested draft is never silently replaced with the surrounding page when its editor pin cannot be resolved.
  if (m.writer !== undefined && !writer) return null;
  return { ...(value && { current: value }), ...(at.account && { account: `${new URL(at.href).origin}/${at.account}` }), page: { url: at.href, ...(value && { site: value.site }) }, bind: (call, input) => {
    // Document tools already name their exact opaque key and do not accept an account argument.
    if (!value || !GZ_AI_TASK_AGENT_TOOLS.SPECS.find((s) => s.name === call.name)?.parameters.properties.account) return call;
    const args = call.arguments || {}, pinned = value && GZ_AI_TASK_AGENT_TOOLS.currentBound?.(call, input);
    if (!pinned || !at.account) return call;
    const account = `${new URL(at.href).origin}/${at.account}`;
    if (args.account && args.account !== account) throw GZ_AI_REQUEST.error('changed');
    return { ...call, arguments: { ...args, account } };
  }, valid: async () => {
    const now = await read();
    if (writer) { if (now?.capture?.writer?.token !== m.writer.token || now?.capture?.writer?.revision !== m.writer.revision) return false; const live = await rimeWriterCurrent(s, now || {}, m.writer); if (!live || live.seat !== writer.seat || live.value.key !== writer.value.key) return false; }
    return !!now && now.href === at.href && now.documentId === at.documentId && now.account === at.account
      && JSON.stringify(now.ancestors) === JSON.stringify(at.ancestors) && await aiSender(s, { op: 'run', feature: 'ask' }) === true;
  } };
};
// Read cache authority from the claimed host's isolated Glaze world. Neither the Writer payload nor a page-selected
// cache key may name another account. A navigation during the account read invalidates this snapshot.
const aiVisualScope = async (s) => {
  if (await aiWriter(s, { op: 'run', feature: 'writing' }) !== true) return null;
  const host = aiHosts.get(`${s.tab.id}|${s.frameId}`);
  if (!host) return null;
  const target = host.documentId ? { tabId: s.tab.id, documentIds: [host.documentId] } : { tabId: s.tab.id, frameIds: [host.frameId] };
  const [tab, frames] = await Promise.all([chrome.tabs.get(s.tab.id), chrome.scripting.executeScript({ target, func: async () => {
    const href = location.href;
    const control = new AbortController(), timer = setTimeout(() => control.abort(), 5000);
    try {
      // The content document's ordinary account helper is memoized. A cookie/account switch in another tab must not
      // reuse that identity for persistent readings, so obtain fresh authenticated authority for this operation.
      const response = await fetch(`${location.origin}/learn/api/v1/users/me`, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { accept: 'application/json' }, signal: control.signal });
      const user = response.ok ? (await response.json())?.id : '';
      const url = new URL(location.href), at = /^\/ultra\/courses\/(_\d+_\d+)\/assessment\/(_\d+_\d+)\/attempt\//.exec(url.pathname);
      if (href !== location.href || !at || typeof user !== 'string' || !/^_\d+_\d+$/.test(user)) return null;
      const ancestors = [];
      for (let frame = window; frame !== frame.top;) { frame = frame.parent; ancestors.push(frame.location.href); }
      return { href, origin: url.origin, ancestors, school: url.host.toLowerCase(), account: user, assignment: `${at[1]}/${at[2]}` };
    } catch { return null; } finally { clearTimeout(timer); }
  } })]);
  const live = frames?.[0], page = live?.result, current = aiHosts.get(`${s.tab.id}|${s.frameId}`);
  if (!page || !host.documentId || live?.documentId !== host.documentId || current !== host || !await aiLmsFrame(tab, live, host.frameId)
    || await aiAttempt(s.tab.id, host, page.href) !== 'assignment') return null;
  return { school: page.school, account: page.account, assignment: page.assignment };
};
// Background updates of Rime (ai/local/updates.js, docs/ai-harness.md "Model updates"): a daily alarm and one a few minutes
// after the browser starts. Each check asks nothing of the network unless a Rime model is downloaded here and Settings'
// Update automatically is on; a newer version downloads and swaps in through the engine host. Turning the switch off stops it.
// Before any Rime model is offered, Settings' Rime card asks for the list instead (op 'updates' below).
const modelUpdatesEnv = () => ({ store: GZ_AI_STORE, settings: async () => GZ_AI_SETTINGS.clean((await chrome.storage.local.get(GZ_AI_SETTINGS.KEY))[GZ_AI_SETTINGS.KEY]),
  tier: async () => { const c = ((await aiEnv().vault.get('connections')) || {}).local; return Number.isSafeInteger(c?.tier) ? c.tier : 0; },
  fetch: (u, i) => fetch(u, i), host: (op, args, o) => GZ_AI_LOCAL.link().call(op, args, o), local: chrome.storage.local, now: Date.now,
  glaze: chrome.runtime.getManifest().version, saveData: () => globalThis.navigator?.connection?.saveData === true,
  say: (m) => chrome.runtime.sendMessage?.(m)?.catch?.(() => {}), safari: SAFARI || !GZ_AI_SETTINGS.PROVIDERS.includes('local') });
// The alarm loads updates.js alone and stops there unless the store's mark says a Rime model is downloaded here.
chrome.alarms?.onAlarm.addListener((a) => { if (SAFARI || !a?.name?.startsWith('gz-models:')) return;
  if (typeof GZ_AI_MODEL_UPDATES === 'undefined') importScripts('../ai/local/updates.js');
  GZ_AI_MODEL_UPDATES.present().then(async (here) => {
    if (!here) return;
    if (globalThis.GZ_LAZY?.gated) await GZ_LAZY.need('ai');
    ai();
    return GZ_AI_MODEL_UPDATES.alarm(modelUpdatesEnv(), a);
  }).catch(() => {});
});
// Scheduling loads updates.js alone, never the whole harness, at every browser start.
const modelUpdatesPlan = (startup) => () => { if (SAFARI) return; if (typeof GZ_AI_MODEL_UPDATES === 'undefined') importScripts('../ai/local/updates.js'); GZ_AI_MODEL_UPDATES.schedule({ alarms: chrome.alarms }, { startup }).catch(() => {}); };
chrome.runtime.onStartup.addListener(modelUpdatesPlan(true));
chrome.runtime.onInstalled.addListener(modelUpdatesPlan(false));
(globalThis.GZ_LAZY?.storageFence || chrome.storage.onChanged).addListener((changes, area) => {
  if (area === 'local' && changes.ai?.newValue?.updates === false && typeof GZ_AI_MODEL_UPDATES !== 'undefined') GZ_AI_MODEL_UPDATES.stop();
});
// Glaze's own model's engine host (ai/local/link.js): Chrome's offscreen document of this extension, ai/local/host.html,
// and nothing else.
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'glaze:local') return;
  const s = p.sender || {}, page = chrome.runtime.getURL('ai/local/host.html');
  if (s.id !== chrome.runtime.id || s.tab || typeof s.url !== 'string' || s.url.split(/[?#]/)[0] !== page) { try { p.disconnect(); } catch { /* gone */ } return; }
  ai(); GZ_AI_LOCAL.accept(p);
});
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'glaze:ai') return;
  ai().connect(p, { ...aiEnv(), who: String(p.sender?.tab?.id ?? 'none'), allowed: (what) => aiSender(p.sender || {}, what), visualScope: () => aiVisualScope(p.sender || {}) });
});
// The first screen's AI step (settings/setup-ai.js, in welcome.html's own top frame) does what Settings' Simple mode does:
// reads the connections, keeps a named provider's key at its own address, keeps Rime or the browser's model, tests and lists
// them, and downloads Rime's text model or the browser's. No endpoint of its own, no tuning, no removal or deletion.
const welcomeAi = (m) => {
  const named = (id) => typeof id === 'string' && Object.hasOwn(GZ_AI_SETTINGS.PRESETS, id), here = (p) => p === 'local' || p === 'device';
  const only = (o, keys) => !!o && typeof o === 'object' && Object.keys(o).every((k) => keys.includes(k));
  if (m.op === 'get') return true;
  if (m.op === 'set') return only(m.cfg, ['provider', 'key']) && (named(m.id) ? m.cfg.provider === 'openai' && typeof m.cfg.key === 'string' && !!m.cfg.key : here(m.id) && m.cfg.provider === m.id && !('key' in m.cfg));
  if (m.op === 'models') return named(m.id);
  if (m.op === 'test') return m.part === undefined && (m.id === undefined ? here(m.provider) : named(m.id));
  if (m.op === 'prepare') return m.id === undefined && m.part === undefined && here(m.provider);
  return m.op === 'updates' && m.provider === 'local';
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:ai-config') return;
  if (!(fromEditor(s) && s.frameId === 0 && extensionOrigin(s)) && !(fromWelcome(s) && (ai(), welcomeAi(m)))) { reply({ ok: false, error: 'sender' }); return; }
  // Settings' Rime card: the version in use, an update's progress, and whether Update automatically is on. Opening it also
  // asks for the signed list while no Rime model is offered (ai/local/updates.js first, at most daily), not waited for.
  if (m.op === 'updates') {
    ai(); const env = modelUpdatesEnv();
    GZ_AI_MODEL_UPDATES.first(env).catch(() => {});
    GZ_AI_MODEL_UPDATES.about(env).then((r) => reply({ ok: true, ...r }), () => reply({ ok: false, error: 'failed' })); return true;
  }
  const keepExisting = fromWelcome(s) && m.op === 'set' && (m.id === 'local' || m.id === 'device');
  ai().config(m, aiEnv(), { keepExisting }).then(reply, () => reply({ ok: false, error: 'failed' }));
  return true;
});

// ---- Agent apps (MCP) -----------------------------------------------------------------------------------------------
// Agent apps on this computer reach Glaze's tools through the glaze-mcp helper: agents/agent-link.js carries their
// connections as frames, agents/wire.js speaks MCP on each, and every tools/call goes through agents/calls.js (the
// switches, the app's pairing and groups in the approval window, agents/approve.js, then the tool). Off by default
// (storage.local mcp, agents/grants.js): nothing of it loads until it is on. While it is on the link loads at worker start,
// as ensure() must run then (a worker granted nativeMessaging connects once it restarts), and the rest with it; after a
// switch-on, with the first frame. Glaze or agent access off ends every connection, and with them every ask waiting for
// one, and the link; the apps and their grants stay. Every file by name in literal importScripts calls (tools/build/package-firefox.sh).
const MCP_BROWSER = SAFARI ? 'safari' : new URL(chrome.runtime.getURL('')).protocol === 'moz-extension:' ? 'firefox' : 'chrome';
const agentFiles = () => importScripts('../agents/agent-frames.js', '../agents/agent-link.js');
const grantFiles = () => importScripts('../ai/request.js', '../ai/schema.js', '../ai/tools.js', '../agents/grants.js');
const mcpFiles = () => importScripts('../ai/request.js', '../ai/schema.js', '../ai/tools.js', '../ai/failure.js', '../ai/loop.js', '../mods/modapi.js', '../mods/modwidget.js', '../mods/modbroker.js', '../mods/modtools.js', '../agents/grants.js', '../agents/registry.js', '../agents/tools-study.js', '../agents/tools-grades.js', '../documents/doc-home.js', '../writer/writer-sources.js', '../writer/writer-tools.js', '../agents/writer.js', '../agents/tabs.js', '../agents/tools-assign.js', '../agents/wire.js', '../agents/approve.js', '../agents/calls.js', '../agents/modroute.js');
globalThis.addEventListener?.('install', () => { agentFiles(); mcpFiles(); });
// The local setting is a UI mirror, writable by content scripts. Only an options message may persist consent in this
// extension-origin database. A forged local on cannot reconnect a previously paired app after the owner switched off.
// The profile's instance (agents/agent-link.js INSTANCE), which names the helper's run file, is kept here too.
let mcpConsentDB = null;
// key's value, or with value given, put → what was read or put.
const mcpSetting = async (key, ...value) => {
  mcpConsentDB ||= new Promise((resolve, reject) => {
    const r = indexedDB.open('glaze-mcp-settings', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('settings');
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); mcpConsentDB = null; }; resolve(r.result); };
    r.onerror = () => reject(r.error);
  }).catch((e) => { mcpConsentDB = null; throw e; });
  const tx = (await mcpConsentDB).transaction('settings', value.length ? 'readwrite' : 'readonly');
  let got = value[0];
  const store = tx.objectStore('settings');
  if (value.length) store.put(value[0], key);
  else { const r = store.get(key); r.onsuccess = () => { got = r.result; }; }
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(got); tx.onerror = tx.onabort = () => reject(tx.error); });
};
const mcpConsent = async (on) => (on === undefined ? (await mcpSetting('on')) === true : mcpSetting('on', on === true));
const mcpOn = async () => (await chrome.storage.local.get('mcp')).mcp?.on === true && await mcpConsent().catch(() => false);
// 4.0.0 kept the instance in storage.local. It moves here once, and only while an app is paired (in the worker's own
// glaze-mcp): with none, no app has used it, and a page may have written it.
const mcpInstance = async () => {
  const id = await mcpSetting(GZ_AGENT_LINK.INSTANCE);
  if (GZ_AGENT_LINK.ID.test(id)) return id;
  const legacy = (await chrome.storage.local.get(GZ_AGENT_LINK.INSTANCE))[GZ_AGENT_LINK.INSTANCE];
  if (legacy === undefined) return undefined;
  if (typeof GZ_MCP_GRANTS === 'undefined') grantFiles();
  const used = GZ_AGENT_LINK.ID.test(legacy) && (await mcpGrants().list().catch(() => [])).length > 0;
  if (used) await mcpSetting(GZ_AGENT_LINK.INSTANCE, legacy);
  await chrome.storage.local.remove(GZ_AGENT_LINK.INSTANCE);
  return used ? legacy : undefined;
};
let mcpGrantStore = null;
const mcpGrants = () => (mcpGrantStore ||= GZ_MCP_GRANTS.open());
// Only Safari's helper, the Glaze app, outlives this worker and announces its connections to the next one, so only there
// is each connection's engine state kept (storage.session mcpConn:<c>) and restored. Chrome and Firefox end the helper with
// the worker's port, and the next helper numbers its connections from 1 again.
const MCP_KEEP = MCP_BROWSER === 'safari';
// The assignment reads agent apps had Glaze keep (agents/tools-assign.js clear), cleared with that file alone at off, at
// Forget all apps, and for a site removal (scope: its origin) or Reset everything, whether or not agent access was ever on.
const mcpClearReads = async (scope) => {
  if (globalThis.GZ_LAZY?.gated && typeof GZ_MCP_ASSIGN === 'undefined') await GZ_LAZY.need('mcp-assign');
  if (typeof GZ_MCP_ASSIGN === 'undefined') importScripts('../agents/tools-assign.js');
  return GZ_MCP_ASSIGN.clear({ local: chrome.storage.local }, scope);
};

// An account's caches for a group read afresh through an open LMS tab → { ok, source: 'tab' }, or null with none open.
let mcpTabsMade = null;
const mcpTabs = () => (mcpTabsMade ||= GZ_MCP_TABS.create({ tabs: chrome.tabs, scripting: chrome.scripting, quiet: modQuiet }));
const mcpRefresh = (account, group, o) => mcpTabs().refresh(account, group, o);
// Writer's document tools that need an open Writer page (writer-mcp.js) reach it over port glaze:mcp-writer, admitted
// from Glaze's own pages only, with the AI port's sender rules, while agent access is on (agents/writer.js pages) → the
// page's answer, or null with none.
let mcpWriterHub = null;
const mcpWriterPages = () => { if (typeof GZ_MCP_WRITER === 'undefined') importScripts('../agents/writer.js'); return (mcpWriterHub ||= GZ_MCP_WRITER.pages({ runtime: chrome.runtime })); };
const mcpWriter = (key, op, args, o) => mcpWriterPages().call(key, op, args, o);
chrome.runtime.onConnect.addListener((p) => {
  if (p.name === 'glaze:mcp-writer') mcpWriterPages().connect(p, async () => fromGlaze(p.sender || {}) && await mcpOn() && await glazeOn() && await aiSender(p.sender || {}, { op: 'run', feature: 'writing' }) === true);
});
// A mod's code tool (the registry state's code), answered by its Worker through an open LMS tab.
let mcpRoute = null;
const mcpCode = (mod, name, args, ctx) => (mcpRoute ||= GZ_MCP_MODROUTE.create({ tabs: chrome.tabs, browser: MCP_BROWSER, quiet: modQuiet })).code(mod, name, args, ctx);

const mcpKeys = async () => (chrome.storage.local.getKeys ? chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null)));
const mcpCtx = (account) => ({ account, local: chrome.storage.local, keys: mcpKeys, now: Date.now });
// A mod's declarative tool reads what Glaze's own tool for its source reads, for the account calls.js resolved: { at, items,
// missing? }. A schedule's items are the planner's, which mods/modtools.js keeps to the dated ones.
const MCP_SOURCES = { todo: 'todo_list', schedule: 'todo_list', courses: 'courses_list', grades: 'grades_list' };
const mcpData = async (source, account) => {
  const r = Object.hasOwn(MCP_SOURCES, source) ? await GZ_AI_TOOLS.get(MCP_SOURCES[source])?.run({}, mcpCtx(account)) : null;
  return Array.isArray(r?.items) ? { at: r.at ?? null, items: r.items, ...(typeof r.missing === 'string' && { missing: r.missing }) } : { at: null, items: [] };
};
// Ask Rime's wakes and monitors (ai/agent/wakes.js): an alarm wakes the worker to check what is due, a monitor reading what
// Glaze's own tool reads for its account; with Reminders and watches or Ask Rime off nothing is checked. What fired waits
// for the student's next school page (the panel takes it, in integration).
const rimeWakesEnv = () => ({ local: chrome.storage.local, alarms: chrome.alarms, now: Date.now, read: async (name, args, account) => { mcpCore(); return GZ_AI_TOOLS.get(name).run(args, mcpCtx(account)); },
  on: async () => { const s = GZ_AI_SETTINGS.clean((await chrome.storage.local.get('ai')).ai); return s.wakes && GZ_AI_SETTINGS.allowed(s, 'ask') && await glazeOn(); } });
chrome.alarms?.onAlarm.addListener((a) => { if (a?.name?.startsWith('gz-rime:')) { ai(); GZ_AI_RIME_WAKES.alarm(rimeWakesEnv(), a).catch(() => {}); } });
const rimeWakesSync = () => { ai(); return GZ_AI_RIME_WAKES.tick(rimeWakesEnv()).catch(() => {}); };
chrome.runtime.onStartup.addListener(rimeWakesSync);
chrome.runtime.onInstalled.addListener(rimeWakesSync);
(globalThis.GZ_LAZY?.storageFence || chrome.storage.onChanged).addListener((changes, area) => {
  // Fence pending producers immediately: a queued invalidate would run after writes already waiting on that queue.
  const off = (area === 'sync' && changes.enabled?.newValue === false) || (area === 'local' && changes.ai
    && (changes.ai.newValue?.on !== true || changes.ai.newValue?.features?.ask !== true || changes.ai.newValue?.memory === false));
  if (off && typeof GZ_MEMORY !== 'undefined') GZ_MEMORY.invalidateHeld({ local: chrome.storage.local });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.ai) {
    const withoutMemory = (raw) => { const { memory: _memory, ...rest } = raw || {}; return JSON.stringify(rest); };
    if (withoutMemory(changes.ai.oldValue) === withoutMemory(changes.ai.newValue)) return;
  }
  if ((area === 'local' && changes.ai) || (area === 'sync' && changes.enabled)) {
    if (globalThis.GZ_LAZY?.gated) return GZ_LAZY.need('@rime').then(rimeWakesSync).catch(console.warn);
    return rimeWakesSync();
  }
});
// The registry's state (agents/registry.js), read afresh for each call; mcpState is the last one read, for the list, which
// the engine reads at once.
const mcpRead = async () => {
  const got = await chrome.storage.local.get(['mods', 'modDev', 'modRuntime']);
  const ids = Array.isArray(got.mods) ? [...new Set(got.mods)].filter((id) => typeof id === 'string' && /^[a-z2-7]{16}$/.test(id)) : [];
  return { tools: GZ_AI_TOOLS, mods: (await Promise.all(ids.map((id) => modRead(`mod:${id}`)))).filter(Boolean), dev: got.modDev === true,
    blocklist: await modRead('modsBlocklist'), browser: MCP_BROWSER, runtime: got.modRuntime, data: mcpData, code: mcpCode, now: Date.now };
};
let mcpState = {};
const mcpList = () => GZ_MCP_REGISTRY.list(mcpState);
let mcpMade = null, mcpLink = null;
const mcpKept = new Map(); // Safari: c → { peer, snap }, as the last worker kept them, until its connection opens again
const mcpCore = () => (mcpMade ||= (() => {
  if (typeof GZ_MCP_CALLS === 'undefined') mcpFiles();
  if (!GZ_AI_TOOLS.get('accounts_list')) { const deps = { sync: chrome.storage.sync, tabs: mcpTabs() }; GZ_MCP_STUDY.register(GZ_AI_TOOLS, deps); GZ_MCP_GRADES.register(GZ_AI_TOOLS); GZ_MCP_ASSIGN.register(GZ_AI_TOOLS, deps); }
  if (!GZ_AI_TOOLS.get('documents_list')) GZ_MCP_WRITER.register(GZ_AI_TOOLS, { papers: (f) => (brokerTurn ||= GZ_CARDS.queue())(() => f(openPapers())), bridge: mcpWriter });
  mcpWriterPages().wake();
  // An event page listens to no windows.* event (tabWatch): while its approval window is open, the worker looks at it each
  // second, and one gone is the student's close.
  const shown = new Set();
  let looking = 0;
  const look = () => {
    looking = 0;
    for (const id of shown) chrome.windows.get(id).catch(() => { if (shown.delete(id)) approve.closed(id); });
    if (shown.size) looking = setTimeout(look, 1000);
  };
  const windows = EVENT_PAGE && chrome.windows ? {
    create: async (o) => {
      const w = await chrome.windows.create(o);
      if (Number.isInteger(w?.id)) { shown.add(w.id); looking ||= setTimeout(look, 1000); }
      return w;
    },
    remove: (id) => { shown.delete(id); return chrome.windows.remove(id); },
    update: (id, o) => chrome.windows.update(id, o),
  } : chrome.windows;
  const approve = GZ_MCP_APPROVE.create({ windows, tabs: chrome.tabs, storage: { session: chrome.storage.session }, runtime: chrome.runtime,
    now: Date.now, timers: globalThis, url: chrome.runtime.getURL('agents/approve.html') });
  if (!EVENT_PAGE) chrome.windows?.onRemoved?.addListener((id) => approve.closed(id));
  const grants = mcpGrants();
  const calls = GZ_MCP_CALLS.create({
    registry: GZ_MCP_REGISTRY, state: mcpRead, grants, approve, refresh: mcpRefresh, enabled: glazeOn,
    settings: async () => ({ on: await mcpOn() }),
    accounts: async () => (await GZ_AI_TOOLS.get('accounts_list').run({}, mcpCtx(null))).items,
    local: chrome.storage.local, keys: mcpKeys, now: Date.now,
    record: (row) => GZ_MCP_GRANTS.record(chrome.storage.local, row), turn: (f) => (brokerTurn ||= GZ_CARDS.queue())(f),
  });
  const wire = GZ_MCP_WIRE.create({ serverInfo: { name: 'glaze', title: 'Glaze', version: chrome.runtime.getManifest().version }, call: calls.call,
    list: mcpList, listHash: () => GZ_MCP_REGISTRY.hash(mcpList()) });
  const kept = MCP_KEEP && Promise.resolve(chrome.storage.session?.get(null)).then((all) => {
    const keys = Object.keys(all || {}).filter((k) => /^mcpConn:\d+$/.test(k));
    for (const k of keys) mcpKept.set(Number(k.slice(8)), all[k]);
    if (keys.length) return chrome.storage.session.remove(keys);
  });
  const ready = Promise.allSettled([mcpRead().then((s) => { mcpState = s; }), approve.sweep(), kept]);
  return { approve, grants, wire, ready };
})());

// The connections, by the helper's number c: { peer, conn (once the core is ready), queue (its lines until then), saved
// (the snapshot last kept), fresh (restored legacy: an initialize as its first line means the app started over) }.
const mcpConns = new Map();
const mcpWire = (c, k) => mcpCore().wire.conn(c, k.peer, (line) => { mcpLink?.send(c, line); }, (why) => { mcpLink?.close(c, why); mcpForget(c, k); });
const mcpSave = (c, k) => {
  if (!MCP_KEEP || !k.conn || mcpConns.get(c) !== k) return;
  const snap = k.conn.snapshot(), text = JSON.stringify(snap);
  if (snap.era === null || text === k.saved) return;
  k.saved = text;
  chrome.storage.session.set({ [`mcpConn:${c}`]: { peer: k.peer, snap } }).catch(() => {});
};
const mcpForget = (c, k) => {
  if (mcpConns.get(c) !== k) return;
  mcpConns.delete(c);
  if (k.saved) chrome.storage.session.remove(`mcpConn:${c}`).catch(() => {});
};
const samePeer = (a, b) => ['name', 'exe', 'ppid', 'verified'].every((x) => a?.[x] === b?.[x]);
const mcpFeed = (c, k, text) => {
  if (k.fresh) {
    let m = null;
    try { m = text.length <= 65536 ? JSON.parse(text) : null; } catch { /* the engine answers it */ }
    if (m?.method !== 'ping') { k.fresh = false; if (m?.method === 'initialize') k.conn = mcpWire(c, k); }
  }
  k.conn.line(text);
  mcpSave(c, k);
};
const mcpOpen = (c, peer) => {
  const k = { peer, conn: null, queue: [], saved: '', fresh: false };
  mcpConns.set(c, k);
  Promise.resolve().then(async () => {
    if (globalThis.GZ_LAZY?.gated && !mcpMade) await GZ_LAZY.need('@mcp');
    if (mcpConns.get(c) === k) await mcpCore().ready;
  }).then(() => {
    if (mcpConns.get(c) !== k) return;
    k.conn = mcpWire(c, k);
    const was = mcpKept.get(c);
    mcpKept.delete(c);
    if (was && samePeer(was.peer, peer) && k.conn.restore(was.snap)) {
      k.fresh = was.snap.era === 'legacy';
      k.conn.changed(); // the list may have moved while no worker listened
    }
    mcpSave(c, k);
    for (const text of k.queue.splice(0)) mcpFeed(c, k, text);
  }).catch(() => { if (mcpConns.get(c) === k) { mcpLink?.close(c, 'failed'); mcpClose(c, 'failed'); } });
};
const mcpLine = (c, text) => {
  const k = mcpConns.get(c);
  if (k && !k.conn) k.queue.push(text);
  else if (k) mcpFeed(c, k, text);
};
const mcpClose = (c, why) => {
  const k = mcpConns.get(c);
  if (!k) return;
  mcpForget(c, k);
  k.conn?.close(why);
};
// The link brought to the setting and Glaze's own switch, on every trigger (on: the setting, when just read). → its status,
// or null while it never loaded.
const mcpEnsure = async () => {
  if (!await mcpOn() || !await glazeOn()) {
    mcpKept.clear();
    if (mcpListTimer) { clearTimeout(mcpListTimer); mcpListTimer = 0; }
    for (const c of [...mcpConns.keys()]) mcpClose(c, 'stopped');
    return mcpLink ? mcpLink.stop() : null;
  }
  if (globalThis.GZ_LAZY?.gated) await GZ_LAZY.need('@link');
  if (!mcpLink) {
    if (typeof GZ_AGENT_LINK === 'undefined') agentFiles();
    mcpLink = (() => {
      // The link's setting and instance, from the worker's own state only.
      const I = GZ_AGENT_LINK.INSTANCE;
      const local = {
        get: async () => ({ [GZ_AGENT_LINK.SETTING]: { on: await mcpOn() && await glazeOn() }, [I]: await mcpInstance() }),
        set: async (v) => { if (GZ_AGENT_LINK.ID.test(v?.[I])) await mcpSetting(I, v[I]); },
      };
      const link = GZ_AGENT_LINK.make({ runtime: chrome.runtime, permissions: chrome.permissions, storage: { local, session: chrome.storage.session }, browser: MCP_BROWSER });
      link.attach({ open: mcpOpen, line: mcpLine, close: mcpClose });
      return link;
    })();
  }
  return mcpLink.ensure();
};
const mcpTrigger = () => { mcpEnsure().catch(() => {}); };
chrome.runtime.onStartup.addListener(mcpTrigger);
chrome.runtime.onInstalled.addListener(mcpTrigger);
chrome.permissions?.onAdded?.addListener(mcpTrigger);
chrome.permissions?.onRemoved?.addListener(mcpTrigger);
// What the list is made of: once it has settled for 500 ms, the state is read again and each connection hears whether the
// list moved (agents/wire.js changed).
let mcpListTimer = 0;
chrome.storage.onChanged.addListener((c, area) => {
  if ((area === 'local' && c.mcp) || (area === 'sync' && c.enabled)) mcpTrigger();
  if (!mcpMade || !((area === 'local' && Object.keys(c).some((k) => ['mcp', 'mods', 'modDev', 'modsBlocklist', 'modRuntime'].includes(k) || k.startsWith('mod:'))) || (area === 'sync' && c.enabled))) return;
  clearTimeout(mcpListTimer);
  mcpListTimer = setTimeout(async () => {
    if (!await mcpOn() || !await glazeOn()) return;
    mcpRead().then((s) => {
    mcpState = s;
    for (const [n, k] of mcpConns) if (k.conn) { k.conn.changed(); mcpSave(n, k); }
    }, () => {});
  }, 500);
});
// The approval window's Allow and Don't allow (agents/approve.js decide checks it is that window's tab).
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:mcp-ask') return;
  reply(mcpMade ? mcpMade.approve.decide(m, s) : { ok: false });
});
// Settings' Agents section, from the editor's own top frame: the switch and the link's state, the apps and their groups, and
// the activity list. Turning on in Chrome first asks for nativeMessaging on the page, in the click.
const MCP_OFF = { state: 'off', at: null };
const mcpConfig = async (m) => {
  const local = chrome.storage.local;
  // Settings asks as it opens and once after a wait on Starting… (settings/editor-agents.js WAIT); each ask is a trigger, so a
  // helper installed since connects, and a worker started for the ask connects at its start.
  if (m.op === 'state') { const link = (await mcpEnsure()) ?? MCP_OFF; return { ok: true, on: await mcpOn(), link }; }
  if (m.op === 'set') {
    if (typeof m.on !== 'boolean') return { ok: false, error: 'args' };
    await mcpConsent(m.on);
    await local.set({ mcp: { on: m.on } });
    if (!m.on) await mcpClearReads();
    return { ok: true, link: (await mcpEnsure()) ?? MCP_OFF };
  }
  if (m.op === 'activity') { const rows = (await local.get('mcpCalls')).mcpCalls; return { ok: true, rows: Array.isArray(rows) ? rows : [] }; }
  if (!['apps', 'grant', 'revoke', 'forget'].includes(m.op)) return { ok: false, error: 'op' };
  if (globalThis.GZ_LAZY?.gated && typeof GZ_MCP_GRANTS === 'undefined') await GZ_LAZY.need('grants');
  if (typeof GZ_MCP_GRANTS === 'undefined') grantFiles();
  const grants = mcpGrants();
  if (m.op === 'apps') return { ok: true, apps: await grants.list() };
  if (m.op === 'grant') return { ok: !!await grants.grant(m.app, m.group, m.on) };
  const ok = await (m.op === 'revoke' ? grants.revoke(m.app) : grants.forget());
  if (ok && m.op === 'forget') { await mcpClearReads(); await local.remove('mcpCalls'); }
  return { ok };
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:mcp-config') return;
  if (!fromEditor(s) || s.frameId !== 0 || !extensionOrigin(s)) { reply({ ok: false, error: 'sender' }); return; }
  mcpConfig(m).then(reply, () => reply({ ok: false, error: 'failed' }));
  return true;
});
// At worker start: everything while it is on (the approval sweep and the kept connections run then), and the link.
Promise.resolve().then(async () => {
  if (await mcpOn() && await glazeOn()) { if (globalThis.GZ_LAZY?.gated) await GZ_LAZY.need('@mcp'); mcpCore(); }
  return mcpEnsure();
}).catch(() => {});

// The mod blocklist (mods/blocklist.js): a signed list of mods to stop, asked for at most daily and only while a code mod is
// installed on Chrome and the setting is on. Nothing is scheduled: a page loading the mods runtime (glaze:load above) and the editor
// opening ('glaze:blocklist') wake it. One check at a time; its writes go through the broker's queue, with the mod records'.
// The network wait does not.
globalThis.addEventListener?.('install', () => importScripts('../mods/blocklist.js'));
const blocklist = () => { if (typeof GZ_BLOCKLIST === 'undefined') importScripts('../mods/blocklist.js'); return GZ_BLOCKLIST; };
let blocklistRun = null;
const blocklistCheck = () => new URL(chrome.runtime.getURL('')).protocol !== 'chrome-extension:'
  ? Promise.resolve({ ok: false, error: 'off' }) : (blocklistRun ||= blocklist().check({
  sync: brokerArea('sync'), local: brokerArea('local'), fetch: (url, init) => fetch(url, init), now: () => Date.now(),
  enqueue: (f) => (brokerTurn ||= GZ_CARDS.queue())(f),
}).catch(() => ({ ok: false, error: 'fetch' })).finally(() => { blocklistRun = null; }));
// For the mods code in this worker: the reason a mod ({ id, hash, key } of an installed record or a bundle about to be
// installed) is blocked, or ''. Refuse an install or a turn-on on any answer but ''.
const blocked = (record) => blocklist().blocked(brokerArea('local'), record);
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:blocklist') return;
  if (s.id !== chrome.runtime.id || (!s.tab && !fromEditor(s))) { reply({ ok: false, error: 'sender' }); return; }
  blocklistCheck().then(reply);
  return true;
});

// Mod channels (mods/modchannel.js): an author publishes a signed bundle to a share session; a follower's Glaze checks it
// when the editor opens (or Check now) and at most daily when a page runs mods, never otherwise. Network waits stay out
// of the broker's queue; writes to mod records go through it. Every bundle is checked by mods/modbundle.js as a hand install.
globalThis.addEventListener?.('install', () => importScripts('../mods/modchannel.js'));
const CHANNEL_OPS = new Set(['follow', 'publish', 'ownLink', 'check', 'unfollow', 'dismiss']);
const channels = () => {
  if (typeof GZ_MODCHANNEL === 'undefined') {
    brokerIn('mods');
    importScripts('../sharing/relay.js', '../sharing/sharing.js', '../mods/modchannel.js');
  }
  return GZ_MODCHANNEL;
};
const queued = (f) => (brokerTurn ||= GZ_CARDS.queue())(f);
// A channel author's key (storage.local `modChannelOwn:<id>`: the session's edit key and delete token) is kept in the
// worker's own IndexedDB, beside the share sessions' (glaze-sharing, `vault`): a script in any page can read
// storage.local, and none can read this. mods/modchannel.js asks for it through this area like any other key. One still
// in storage.local moves when it is first asked for, and the rest move once at startup (channelKeysMoved). One area
// for all, as modchannel.js keys its queues by it.
const OWN_KEY = /^modChannelOwn:[a-z2-7]{16}$/;
let channelArea = null;
const channelLocal = () => {
  if (channelArea) return channelArea;
  if (typeof GZ_SESSIONS === 'undefined') importScripts('../sharing/relay.js', '../sharing/sharing.js', '../sharing/sessions.js');
  const base = brokerArea('local'), vault = GZ_SESSIONS.database();
  // Startup migration and publishing share this turn: an older copy cannot finish moving over a new author key.
  const turn = GZ_CARDS.queue();
  const names = (keys) => (typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : null);
  return (channelArea = {
    get: (keys) => turn(async () => {
      const all = names(keys);
      if (!all?.some((k) => OWN_KEY.test(k))) return base.get(keys);
      const out = all.some((k) => !OWN_KEY.test(k)) ? await base.get(all.filter((k) => !OWN_KEY.test(k))) : {};
      for (const k of all.filter((x) => OWN_KEY.test(x))) {
        let v = await vault.get('vault', k);
        if (v === undefined) {
          v = (await base.get(k))[k];
          if (v !== undefined) await vault.put('vault', k, v);
        }
        // A prior removal may have failed after the vault write committed. Retry it even when the vault already wins.
        if (v !== undefined) { if (!await base.remove(k)) throw new Error('storage'); out[k] = v; }
      }
      return out;
    }),
    set: (patch) => turn(async () => {
      const own = Object.keys(patch).filter((k) => OWN_KEY.test(k)), rest = Object.fromEntries(Object.entries(patch).filter(([k]) => !OWN_KEY.test(k)));
      try { for (const k of own) await vault.put('vault', k, patch[k]); } catch { return false; }
      // A copy left in storage.local goes with the write: the new one is the only one.
      if (own.length && !await base.remove(own)) return false;
      return Object.keys(rest).length ? base.set(rest) : true;
    }),
    remove: (keys) => turn(async () => {
      const all = names(keys) || [];
      if (!await base.remove(all)) return false;
      try { for (const k of all.filter((x) => OWN_KEY.test(x))) await vault.del('vault', k); } catch { return false; }
      return true;
    }),
  });
};
const moveChannelKeys = async () => {
  const flag = 'channelKeysMoved';
  if ((await chrome.storage.local.get(flag))[flag]) return;
  const stored = chrome.storage.local.getKeys ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null));
  const own = stored.filter((k) => OWN_KEY.test(k));
  if (own.length) {
    await channelLocal().get(own);
    if (Object.keys(await chrome.storage.local.get(own)).length) return; // one stayed: tried again at the next start
  }
  await chrome.storage.local.set({ [flag]: true });
};
// A channel's relay is share.frostdev.io, a required host, or one of the student's own that the editor asked for (Read code);
// one Glaze doesn't hold is refused before the request (mods/modchannel.js says 'network').
const channelEnv = () => ({ local: channelLocal(), fetch: async (u, i) => { if (!await reachable(u)) throw new TypeError('host'); return fetch(u, i); }, now: () => Date.now(), blocked, enqueue: queued,
  install: (m) => GZ_MODBUNDLE.change(m, { local: brokerArea('local') }) });
const channelCheck = (opts) => channels().check(channelEnv(), opts);
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:modchannel') return;
  if (!fromEditor(s) || s.frameId !== 0 || !ownOrigin(s.origin) || !CHANNEL_OPS.has(m.op)) { reply({ ok: false, error: 'sender' }); return; }
  const id = typeof m.id === 'string' && /^[a-z2-7]{16}$/.test(m.id) ? m.id : null;
  (async () => {
    if (m.id !== undefined && !id) return { ok: false, error: 'bad' };
    const C = channels(), env = channelEnv();
    if (m.op === 'follow') {
      // The newest bundle for the editor's install prompt; nothing is stored until the student installs it.
      try { const got = await C.latest(m.link, env); return { ok: true, zip: GZ_MODBUNDLE.std(got.bytes), link: got.link }; } catch (e) { return { ok: false, error: e.code || 'network' }; }
    }
    if (m.op === 'publish') {
      if (typeof m.zip !== 'string' || m.zip.length > Math.ceil(GZ_MODBUNDLE.CAP.archive / 3) * 4) return { ok: false, error: 'bad' };
      let bytes;
      try { bytes = Uint8Array.from(atob(m.zip), (c) => c.charCodeAt(0)); } catch { return { ok: false, error: 'bad' }; }
      const server = GZ_RELAY.normalize((await chrome.storage.sync.get('shareRelay')).shareRelay) || GZ_SHARING.SERVER;
      return C.publish(bytes, { ...env, server });
    }
    if (m.op === 'check') return channelCheck({ force: true, id });
    if (!id) return { ok: false, error: 'bad' };
    if (m.op === 'ownLink') return C.ownLink(id, env);
    return queued(() => (m.op === 'unfollow' ? C.unfollow : C.dismiss)(id, env));
  })().then(reply, () => reply({ ok: false, error: 'network' }));
  return true;
});

// Course tabs' sketches (navigation/page/coursetabs.js): of course pages the student was on, as the page drew them (navigation/coursetabs.js
// sketch: boxes and colours, no text but the course's name), kept for a tab switch after a reload. In storage.session, which the
// browser holds in memory and never writes to disk, and which pages' content scripts can't read (only this worker); where a
// browser has none, in this worker's memory. Gone when the browser closes, when Glaze or the tabs are switched off (below),
// when another account turns up on the site, or on sign-out. Only a Canvas or Ultra page's top frame sends one, for its own
// origin (never one the message names). Shapes and sizes: navigation/coursetabs.js clip.
const SNAP_MEM = new Map();
let snapTurn;
const snapQueue = (fn) => (snapTurn ||= GZ_CARDS.queue())(fn);
const snapArea = chrome.storage.session || {
  get: async (k) => (k === null ? Object.fromEntries(SNAP_MEM) : SNAP_MEM.has(k) ? { [k]: SNAP_MEM.get(k) } : {}),
  set: async (o) => { for (const [k, v] of Object.entries(o)) SNAP_MEM.set(k, v); },
  remove: async (ks) => { for (const k of [].concat(ks)) SNAP_MEM.delete(k); },
};
// The keys alone where the browser can (getKeys): reading everything would read every sketch.
const allKeys = async () => (snapArea.getKeys ? snapArea.getKeys() : Object.keys(await snapArea.get(null)));
const snapKeys = async (site) => (await allKeys()).filter((k) => k.startsWith(site ? `snap:${site}|` : 'snap:'));
// Only documents that identified themselves here receive cache/account invalidations.
const snapNotify = async (site, state) => {
  await Promise.allSettled(state.docs.map(async (d) => {
    const tab = await chrome.tabs.get(d.tab);
    const u = new URL(tab.url);
    if (u.origin !== site) return;
    await chrome.tabs.sendMessage(d.tab, { type: 'glaze:tabs-state', site, uid: state.uid, epoch: state.epoch }, d.id ? { documentId: d.id } : { frameId: 0 });
  }));
};
const snapEpoch = (previous) => Math.max(Date.now(), (previous || 0) + 1);
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:snap') return;
  snapQueue(async () => {
    const ultra = s.frameId === 0 && await fromUltra(s);
    const site = ultra || (s.frameId === 0 && await fromCanvas(s));
    const kind = ultra ? 'ultra' : 'canvas';
    if (!site || !await switchOn('tabs') || !GZ_CTABS_LIB.validId(m.uid, kind)) return null;
    // Birth time orders documents across account changes; the extension sender authorizes every request.
    if (!Number.isSafeInteger(s.tab?.id) || s.tab.id < 0 || !Number.isFinite(m.born) || m.born <= 0 || m.born > Date.now() + 1000
      || (s.documentId !== undefined && (typeof s.documentId !== 'string' || !s.documentId || s.documentId.length > 128))) return null;
    const who = `snapwho:${site}`;
    let state = (await snapArea.get(who))[who];
    if (!state || typeof state !== 'object' || !Array.isArray(state.docs)) state = { uid: null, floor: 0, epoch: 0, docs: [] };
    const matches = (d) => d.tab === s.tab.id && (s.documentId ? d.id === s.documentId : !d.id && d.born === m.born);
    const doc = state.docs.find(matches);
    if (m.op === 'hello') {
      if ((doc && (doc.revoked || doc.uid !== m.uid || doc.born !== m.born)) || (!doc && m.born <= state.floor)) return { stale: true };
      if (state.uid !== m.uid) {
        await snapArea.remove(await snapKeys(site));
        state.floor = state.uid || state.epoch ? Math.max(state.floor, Date.now()) : 0;
        state.docs.forEach((d) => { d.revoked = true; });
        state.uid = m.uid;
        state.epoch = snapEpoch(state.epoch);
      }
      if (!doc) state.docs.push({ tab: s.tab.id, id: s.documentId || '', born: m.born, uid: m.uid, revoked: false });
      state.docs = state.docs.slice(-64);
      await snapArea.set({ [who]: state });
      await snapNotify(site, state);
      return { ok: true, epoch: state.epoch };
    }
    if (!doc || doc.born !== m.born || doc.revoked || doc.uid !== m.uid || state.uid !== m.uid || m.epoch !== state.epoch) return null;
    if (m.op === 'drop') {
      await snapArea.remove(await snapKeys(site));
      state.epoch = snapEpoch(state.epoch);
      if (m.signout) { state.uid = null; state.floor = Math.max(state.floor, Date.now()); state.docs.forEach((d) => { d.revoked = true; }); }
      await snapArea.set({ [who]: state });
      await snapNotify(site, state);
      return { ok: true };
    }
    if (!GZ_CTABS_LIB.validId(m.cid, kind)) return null;
    const k = `snap:${site}|${m.uid}|${m.cid}`;
    if (m.op === 'forget') return snapArea.remove(k).then(() => true);
    if (m.op === 'get') return (await snapArea.get(k))[k] || null;
    if (m.op !== 'sketch') return null;
    const path = String(m.path), q = path.indexOf('?'), p = q < 0 ? path : path.slice(0, q);
    if (GZ_CTABS_LIB.safe(p, q < 0 ? '' : path.slice(q + 1)) !== path || !GZ_CTABS_LIB.owns(p, m.cid)) return null;
    const sketch = GZ_CTABS_LIB.clip(m);
    if (!sketch) return null;
    const snap = { cid: m.cid, path, at: Date.now(), ...sketch };
    snap.n = JSON.stringify(snap).length;
    if (snap.n > GZ_CTABS_LIB.SNAP_ONE) return null;
    // The least recently kept go first, past the total (every site and account together). Sizes from this site's record
    // (state.sizes, kept beside the sketches and checked against the keys there); the sketches are read only for keys it lacks.
    const keys = (await snapKeys()).filter((x) => x !== k), sizes = state.sizes || {};
    const all = keys.some((x) => !sizes[x]) ? await snapArea.get(null) : {};
    const of = (x) => sizes[x] || [all[x]?.n || 0, all[x]?.at || 0];
    const drop = GZ_CTABS_LIB.fit([...keys.map((x) => [x, ...of(x)]), [k, snap.n, snap.at]]);
    if (!drop.includes(k)) {
      await snapArea.remove(drop);
      state.sizes = Object.fromEntries([...keys, k].filter((x) => x.startsWith(`snap:${site}|`) && !drop.includes(x)).map((x) => [x, x === k ? [snap.n, snap.at] : of(x)]));
      await snapArea.set({ [k]: snap, [who]: state });
    }
    return { snap };
  }).then((r) => reply(r ? (m.op === 'get' ? { snap: r } : typeof r === 'object' ? r : { ok: true }) : null), () => reply(null));
  return true;
});
// Carry the observed off event through the queue: a rapid on event must not erase the clear.
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'sync' || !(c.enabled?.newValue === false || c.enhance?.newValue?.tabs === false)) return;
  snapQueue(async () => {
    await snapArea.remove(await snapKeys());
    for (const k of (await allKeys()).filter((x) => x.startsWith('snapwho:'))) {
      const state = (await snapArea.get(k))[k];
      if (!Array.isArray(state?.docs)) continue;
      state.epoch = snapEpoch(state.epoch);
      await snapArea.set({ [k]: state });
      await snapNotify(k.slice(8), state);
    }
  });
});

// A Gradescope course page for a Canvas or Ultra page (planner/gradescope.js refresh, todo.gsDaily): a content script there can't
// read gradescope.com, so the worker GETs it with the student's own Gradescope session and hands back the page, which the
// Canvas page reads (a worker has no DOMParser) and keeps through 'glaze:gradescope'. Only for a course that goes to one
// of that page's site's courses, only for a Canvas account of that site that said yes to the Gradescope account kept (the
// page reads the account page fetched with it and keeps the rows only if it's still that account), only with Glaze, its
// Gradescope switch and the daily switch on (asked again before each request), and at most once a day per course, tried or not
// (gsTried, so a signed-out student isn't asked again on every page). A redirect (Gradescope sends a signed-out student
// to its sign-in page) is never followed and is no answer.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:gradescope-page' || typeof m.gid !== 'string') return;
  (async () => {
    const to = await gradescopeFor(m.gid, s);
    const site = (await fromCanvas(s)) || (await fromUltra(s));
    const acct = GZ_GRADESCOPE.clean((await chrome.storage.local.get(GZ_GRADESCOPE.KEY))[GZ_GRADESCOPE.KEY]).acct?.id;
    // Everything this read rests on, asked again before and after each request: the switches, this Canvas account's
    // yes, for the Gradescope account kept when it started, and the course still placed with the same Canvas course.
    const allowed = async () => {
      if (!await gradescopeOn() || !GZ_SANITIZE({ todo: (await chrome.storage.sync.get('todo')).todo }).todo.gsDaily) return false;
      const r = GZ_GRADESCOPE.clean((await chrome.storage.local.get(GZ_GRADESCOPE.KEY))[GZ_GRADESCOPE.KEY]);
      const b = r.bind[m.key];
      return !!acct && r.acct?.id === acct && b?.show === true && b.id === acct && r.map[m.gid]?.to === to;
    };
    const yes = typeof m.key === 'string' && !!site && m.key.startsWith(`${site}/`);
    if (!to || !yes || !await allowed()) return { ok: false, error: 'sender' };
    // Gradescope isn't a required host: its switch asked for it. Taken back, nothing is asked of it, nor counted as tried.
    if (!await reachable(GZ_GRADESCOPE.HOST)) return { ok: false, error: 'host' };
    const due = await (brokerTurn ||= GZ_CARDS.queue())(async () => {
      const now = Date.now();
      const { gradescope, gsTried = {} } = await chrome.storage.local.get([GZ_GRADESCOPE.KEY, 'gsTried']);
      if (now - Math.max(GZ_GRADESCOPE.clean(gradescope).courses[m.gid]?.at || 0, gsTried[m.gid] || 0) < GZ_GRADESCOPE.DAY) return false;
      await chrome.storage.local.set({ gsTried: { ...Object.fromEntries(Object.entries(gsTried).filter(([, at]) => now - at < GZ_GRADESCOPE.DAY)), [m.gid]: now } });
      return true;
    });
    if (!due) return { ok: false, error: 'soon' };
    // Two GETs, the course page and the account page (whose they are), each only while all of it still holds. A
    // redirect (signed out: to the sign-in page) is refused before a second request is made; it counts as tried.
    const get = async (path) => {
      if (!await allowed()) throw new Error('off');
      const url = `${GZ_GRADESCOPE.HOST}${path}`;
      const r = await fetch(url, { credentials: 'include', redirect: 'error', cache: 'no-store' }).catch(() => null);
      if (!r?.ok || r.url.replace(/\/$/, '') !== url) throw new Error('signed out');
      const text = await r.text();
      if (text.length > 4e6) throw new Error('size');
      if (!await allowed()) throw new Error('off'); // turned off, or the yes taken back, while it was under way
      return text;
    };
    try {
      const html = await get(`/courses/${m.gid}`);
      return { ok: true, html, account: await get('/account/edit'), to };
    } catch (e) { return { ok: false, error: e.message }; }
  })().then(reply, () => reply({ ok: false, error: 'network' }));
  return true;
});

// Google Calendar sync (planner/gcal.js; Chrome only, with the optional identity permission granted on the editor's Connect).
// The editor connects (a new Glaze calendar, or another device's by its link code), clears an error after signing in
// again, or disconnects; a Canvas page (planner/page/gcal.js) hands over its events for its own site's account. One
// operation at a time, in a queue of its own: a run talks to Google for a while, and the storage broker's queue mustn't
// wait on it. Disconnect stops a run under way. State: storage.local gcal (the calendar, its account's label, gen, the
// last run per Canvas account, the last error) and gcalSync (planner/gcal.js fresh()), both for one connection (gen): a run
// keeps what it learned only while that connection stands. Plans moved in Google reach Better To Do's data through the
// broker's queue, each only while the plan there is what Glaze last wrote (planner/gcal.js still).
// Safari signs in through the Glaze app instead (Settings' Connect: ops signin and finish), with a grant of Calendar's own in
// the extension's handler, beside Drive's and apart from it (background/google.js nativeGrant, feature 'calendar'): on with
// Drive's Safari sign-in (background/google-config.js native). Its token is held in this worker's memory only.
let gcalNative = null;
const gcalSafari = () => SAFARI && googleLib() && GZ_GOOGLE_CONFIG.native === true;
const gcalGrant = () => (gcalNative ||= googleLib().nativeGrant({
  native: (m) => chrome.runtime.sendNativeMessage(GZ_GOOGLE.APP, m),
  // iOS: the sign-in tab the student taps (the worker opens it, never a framed page).
  open: (url) => chrome.tabs.create({ url }),
}, 'calendar'));
// Safari unloads the worker about 30 s after the page's message: a run there stops writing after this long and says more
// (planner/gcal.js sync until), so it ends, its progress saved, before Safari ends it.
const GCAL_SAFARI_RUN = 20e3;
const gcalEnv = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  // Chrome's cached token, never a prompt (the editor's click asks); none without the calendar scope. Calendar's scope
  // alone: the client is shared with Google Drive, whose scopes the manifest may list too. Safari: the handler's, minted
  // from Calendar's own refresh token (Google unreachable is busy, anything else signing in again).
  token: async () => {
    if (SAFARI) {
      if (!gcalSafari()) throw new GZ_GCAL.Fail('auth');
      const r = await gcalGrant().mint();
      if (r?.ok === true && typeof r.token === 'string' && r.token) return r.token;
      throw new GZ_GCAL.Fail(!r || r.why === 'network' ? 'busy' : 'auth');
    }
    const r = await GZ_GCAL_AUTH.token({ interactive: false, scopes: [GZ_GCAL.SCOPE] });
    if (Array.isArray(r?.grantedScopes) && !r.grantedScopes.includes(GZ_GCAL.SCOPE)) throw new GZ_GCAL.Fail('auth');
    return typeof r === 'string' ? r : r?.token;
  },
  drop: (token) => Promise.resolve().then(() => (SAFARI ? gcalGrant().drop(token) : GZ_GCAL_AUTH.drop(token))).catch(() => {}),
};
// gcalEpoch: Disconnect moves it on as it arrives, so every sync already running or waiting in the queue stops at its
// next step.
let gcalQueue = Promise.resolve(), gcalStop = null, gcalEpoch = 0;
// What a run rests on, by area. A change to any of them heard while a guard reads stops the run, even if the read was
// served before the change: the guard nearest each side effect then acts on nothing older than what it has heard.
const GCAL_WATCH = { sync: ['enabled', 'enhance', 'todo'], local: ['gcal', 'gradescope'] };
const gcalRuns = new Set();
(globalThis.GZ_LAZY?.storageFence || chrome.storage.onChanged).addListener((c, area) => {
  if (GCAL_WATCH[area]?.some((k) => k in c)) for (const run of gcalRuns) run.heard = true;
});
const gcalTurn = (f) => { const p = gcalQueue.then(f); gcalQueue = p.catch(() => {}); return p; };
// Calendar and Drive share Google's identity permission: their Connects and Disconnects take turns here, so each Disconnect
// sees whether the other is still connected, and the last one gives identity back. Neither revokes Google's grant.
let grantQueue = Promise.resolve();
const grantTurn = (f) => { const p = grantQueue.then(f); grantQueue = p.catch(() => {}); return p; };
// The one permission the worker ever gives back: Google's identity API, once neither Calendar nor Drive holds it.
const releaseIdentity = () => chrome.permissions.remove({ permissions: ['identity'] });
const gcalState = async () => (await chrome.storage.local.get('gcal')).gcal;
const gcalOps = {
  connect: async (m) => {
    if ((await gcalState())?.cal) return { ok: false, error: 'connected' };
    const c = m.code ? await GZ_GCAL.link(gcalEnv, m.code) : await GZ_GCAL.connect(gcalEnv, typeof m.tz === 'string' && GZ_TODO.zone(m.tz) ? m.tz : undefined);
    const gen = crypto.randomUUID();
    await chrome.storage.local.set({ gcal: { gen, cal: c.cal, owner: c.owner, at: Date.now(), last: {}, error: '' }, gcalSync: { gen, ...GZ_GCAL.fresh() } });
    serial(ensure);
    return { ok: true };
  },
  retry: async () => {
    const g = await gcalState();
    if (g?.cal) await chrome.storage.local.set({ gcal: { ...g, error: '' } });
    return { ok: !!g?.cal };
  },
  // This device only (owner, 2026-10-31): Google's grant, which Drive shares, is never revoked. drop: also delete the Glaze
  // calendar; if that fails, nothing changes. Then Chrome forgets its tokens (unless Drive signs in through Chrome's own
  // client, whose cache it shares), identity goes unless Drive (background/google.js) is connected here, and Glaze forgets
  // Calendar's state. A build with Drive off has no Drive.
  disconnect: async (m) => {
    const g = await gcalState();
    if (m.drop === true && g?.cal) await GZ_GCAL.remove(gcalEnv, g.cal);
    if (SAFARI) {
      // Calendar's own grant forgotten in the handler; Drive's stays, and Safari has no identity permission.
      // Cleanup still reaches the handler when new native sign-ins are switched off. Keep the connection here on a
      // failed native reply, so Settings offers a retry instead of claiming that the Keychain grant was forgotten.
      await gcalGrant().disconnect();
      await chrome.storage.local.remove(['gcal', 'gcalSync']);
      serial(ensure);
      return { ok: true };
    }
    const drive = (await chrome.storage.local.get('google')).google;
    const driveOn = typeof drive?.email === 'string' && googleLib().ON;
    if (!(driveOn && drive.flow === 'chrome')) await Promise.resolve().then(() => GZ_GCAL_AUTH.clear()).catch(() => {});
    // Release inside grantTurn, before another Connect can acquire identity. A delayed Settings reply owns no grant.
    if (!driveOn) await Promise.resolve().then(releaseIdentity).catch(() => {});
    await chrome.storage.local.remove(['gcal', 'gcalSync']);
    serial(ensure);
    return { ok: true };
  },
  // epoch: gcalEpoch when the page's message arrived. A run goes on only while everything its events were composed under
  // still holds (planner/calexport.js consent: Glaze's switch, the export's choices, the Gradescope switch and this account's
  // answer), the build switch is on, the connection is the one it started on and no Disconnect has come since. act() is
  // the guard nearest each side effect, each request to Google and each write here: one read of all of it (and of the
  // keys the write needs), then the check, then the request or write issued with nothing awaited in between. A failed
  // read, or a change to any of it heard while the read was on its way, counts as no. Once it doesn't hold, nothing more
  // of the batch goes: the page composes a new one. What can't be guarded: a change landing after the read is answered
  // reaches the request already sent (Google has it; it can't be recalled), and the next guard stops the run.
  sync: async (m, epoch) => {
    if (epoch !== gcalEpoch) return { ok: false, error: 'stopped' };
    const run = { heard: false };
    gcalRuns.add(run);
    try {
      const read = (keys = []) => Promise.all([chrome.storage.local.get(['gcal', 'gradescope', ...keys]), chrome.storage.sync.get(GCAL_WATCH.sync)]);
      const [l0, s0] = await read().catch(() => []);
      const g = l0?.gcal;
      if (!g?.cal || !s0 || !GZ_SANITIZE(s0).enabled) return { ok: false, error: 'off' };
      if (g.error === 'missing' || g.error === 'denied') return { ok: false, error: g.error };
      const holds = ([l, s]) => {
        const z = GZ_SANITIZE(s);
        return epoch === gcalEpoch && GZ_GCAL.ON && z.enabled && l.gcal?.gen === g.gen && GZ_CALEXPORT.consent(z, z.todo, l.gradescope, m.src) === m.consent;
      };
      if (!holds([l0, s0])) return { ok: false, error: 'stopped' };
      const act = async (f, keys) => {
        run.heard = false;
        const v = await read(keys).catch(() => null);
        if (!v || run.heard || !holds(v)) throw new GZ_GCAL.Fail('stopped');
        return f(v[0]);
      };
      const { gcalSync } = await chrome.storage.local.get('gcalSync');
      const st = GZ_GCAL.fresh(gcalSync?.gen === g.gen ? gcalSync : null);
      const ctl = gcalStop = new AbortController();
      const keep = (patch) => act((l) => chrome.storage.local.set(patch(l.gcal)));
      const key = `todo:${m.src}`;
      // In the broker's queue, with Better To Do's other writes (which all go through it): the plans as stored, checked
      // and changed in one turn, written with nothing awaited after the check. → whether the write was kept.
      const plans = (edits) => (brokerTurn ||= GZ_CARDS.queue())(() => {
        const keys = [...new Set(edits.map((x) => `todo:${x.was.s}`))].filter((k) => GZ_TODO.STORE_KEY.test(k));
        return act((l) => {
          const patch = {};
          for (const k of keys) {
            const d = GZ_TODO.clean(l[k]);
            const list = GZ_GCAL.still(d, edits.filter((x) => `todo:${x.was.s}` === k));
            for (const e of list) GZ_TODO.edit(d, e);
            if (list.length) patch[k] = GZ_TODO.clean(d);
          }
          return Object.keys(patch).length ? brokerArea('local').set(patch) : true;
        }, keys);
      });
      const mine = async () => GZ_TODO.clean((await chrome.storage.local.get(key))[key]);
      let out;
      try {
        const r = await GZ_GCAL.sync({ ...gcalEnv, act }, g.cal, st, m, { signal: ctl.signal, plans, mine, save: () => keep(() => ({ gcalSync: { gen: g.gen, ...st } })), until: SAFARI ? Date.now() + GCAL_SAFARI_RUN : 0 });
        out = { ok: true, wrote: r.wrote, more: r.more };
      } catch (e) { out = { ok: false, error: e?.code || 'network' }; }
      if (gcalStop === ctl) gcalStop = null;
      if (out.error === 'stopped') return out;
      // When each account last ran (planner/page/gcal.js waits 15 minutes from it), and how the run ended, for the editor.
      await keep((now) => ({ gcal: { ...now, last: { ...Object.fromEntries(Object.entries(now.last || {}).slice(-19)), [m.src]: Date.now() }, error: out.ok ? '' : out.error } })).catch(() => {});
      return out;
    } finally { gcalRuns.delete(run); }
  },
};
// Safari's sign-in, from Settings' click (op signin: the app's page opened, then a wait for its answer; finish: the wait
// again, while it says pending), and whether Safari offers Calendar here (here: the app group reachable; pending: a sign-in
// under way in the app, which Settings finishes; signed: Calendar's grant is in the handler). Off their own queue: a wait mustn't hold up a page's run. → { ok } or
// { ok: false, error }
const gcalSign = {
  here: async () => {
    if (!gcalSafari()) return { ok: false, error: 'browser' };
    const r = await gcalGrant().status();
    return r?.ok === true ? { ok: true, pending: r.pending === true, signed: typeof r.sub === 'string' } : { ok: false, error: 'setup' };
  },
  signin: async () => {
    if (!gcalSafari()) return { ok: false, error: 'browser' };
    try { await gcalGrant().start(); } catch (e) { return { ok: false, error: e?.why || 'auth' }; }
    return gcalSign.finish();
  },
  finish: async () => {
    if (!gcalSafari()) return { ok: false, error: 'browser' };
    try { await gcalGrant().finish(); return { ok: true }; } catch (e) { return { ok: false, error: e?.why || 'auth' }; }
  },
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:gcal' || typeof m.op !== 'string' || !Object.hasOwn(gcalSign, m.op)) return;
  if (!fromEditor(s)) { reply({ ok: false, error: 'sender' }); return; }
  if (!GZ_GCAL.ON) { reply({ ok: false, error: 'off' }); return; }
  gcalSign[m.op]().then(reply, () => reply({ ok: false, error: 'network' }));
  return true;
});
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:gcal' || typeof m.op !== 'string' || !Object.hasOwn(gcalOps, m.op)) return;
  const epoch = gcalEpoch;
  (async () => {
    if (!GZ_GCAL.ON) return { ok: false, error: 'off' }; // the build-time switch (planner/gcal.js)
    if (m.op === 'sync') {
      // A Canvas or Ultra page, for an account of its own site, with its range's start and the events it worked out, and
      // whether it read them whole (an Ultra read can be partial: then nothing is deleted for being missing).
      const site = (await fromCanvas(s)) || (await fromUltra(s));
      const src = typeof m.src === 'string' && m.src.slice(0, m.src.lastIndexOf('/'));
      if (!site || src !== site || !GZ_TODO.STORE_KEY.test(`todo:${m.src}`) || !Number.isFinite(m.from) || !/^\d{4}-\d{2}-\d{2}$/.test(m.first) || !Array.isArray(m.events)
        || typeof m.consent !== 'string' || m.consent.length > 4000 || typeof m.whole !== 'boolean') return { ok: false, error: 'sender' };
    } else if (!fromEditor(s)) return { ok: false, error: 'sender' };
    else if (m.op === 'disconnect') { gcalEpoch++; gcalStop?.abort(); }
    return m.op === 'connect' || m.op === 'disconnect' ? grantTurn(() => gcalTurn(() => gcalOps[m.op](m, epoch))) : gcalTurn(() => gcalOps[m.op](m, epoch));
  })().then(reply, (e) => reply({ ok: false, error: e?.code || 'network' }));
  return true;
});

// Google sign-in for Drive (background/google.js): Settings' Connect, its account and Disconnect, and the Picker for Glaze's own
// pages. Loaded the first time one asks; nothing runs for someone who never connects. The token stays here.
globalThis.addEventListener?.('install', () => importScripts('oauth.js', 'google-config.js', 'google.js'));
let google = null;
const calendarOn = async () => GZ_GCAL.ON && !!(await chrome.storage.local.get('gcal')).gcal?.cal;
const googleLib = () => { if (!globalThis.GZ_GOOGLE) importScripts('oauth.js', 'google-config.js', 'google.js'); return GZ_GOOGLE; };
const openGoogle = () => {
  if (!google) {
    googleLib();
    const protocol = new URL(chrome.runtime.getURL('')).protocol;
    google = GZ_GOOGLE.create({
      config: GZ_GOOGLE_CONFIG, flow: GZ_GOOGLE.flowOf({ protocol, brands: navigator.userAgentData?.brands }), firefox: protocol === 'moz-extension:',
      // While Calendar sync is connected it signs in with identity too: Drive's Disconnect leaves the permission to it.
      identity: () => chrome.identity, manifest: () => chrome.runtime.getManifest(), storage: chrome.storage.local,
      permissions: { contains: (p) => chrome.permissions.contains(p), remove: async () => (await calendarOn() ? false : releaseIdentity()) },
      fetch: (u, init) => fetch(u, init),
      native: (message) => chrome.runtime.sendNativeMessage(GZ_GOOGLE.APP, message),
      // iOS: the sign-in tab the student taps (the worker opens it, never a framed page).
      open: (url) => chrome.tabs.create({ url }),
      // Safari's Picker: the picker page in a tab of the worker's, back to Glaze's return page; the pick under way kept in
      // storage.session (memory, gone with the browser). Without it, Picker stays unavailable across worker unloads.
      ...(SAFARI && {
        tab: async () => (await chrome.tabs.create({ url: 'about:blank', active: true }))?.id,
        show: (tab, url) => chrome.tabs.update(tab, { url }),
        shut: (tab) => chrome.tabs.remove(tab),
        back: () => chrome.runtime.getURL(PICKED_PAGE),
        hold: chrome.storage.session
          ? { get: async () => pickRead((await chrome.storage.session.get('googlePick')).googlePick || null), set: (v) => (v ? chrome.storage.session.set({ googlePick: v }) : chrome.storage.session.remove('googlePick')) }
          : undefined,
      }),
      // Calendar sync signs in with Chrome's own client: a Drive connection through it shares Chrome's cache and identity
      // with Calendar, and while Calendar is connected Disconnect leaves both.
      keep: async () => await calendarOn() && (await chrome.storage.local.get('google')).google?.flow === 'chrome',
    });
  }
  return google;
};
// Safari's Picker comes back here (documents/picked.html, web-accessible to the picker pages only: tools/build/safari-manifest.sh).
const PICKED_PAGE = 'documents/picked.html';
const googlePage = (s) => s.id === chrome.runtime.id && typeof s.url === 'string' && ['options.html', 'papers.html', 'writer.html'].some((p) => s.url.split(/[?#]/)[0] === chrome.runtime.getURL(p));
// What changes Drive's connection or starts a sync is Settings' own tab's alone, as mcp-config's is: Settings framed in a school's
// page (a click the page around it can borrow) may read the account, not connect, disconnect or switch Sync.
const driveEditor = (s) => fromEditor(s) && s.frameId === 0 && extensionOrigin(s);
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:google' || !['status', 'connect', 'finish', 'disconnect', 'pick', 'picked'].includes(m.op)) return;
  if (!(m.op === 'pick' || m.op === 'picked' ? googlePage(s) : m.op === 'status' ? fromEditor(s) : driveEditor(s))) { reply({ ok: false, why: 'sender' }); return; }
  googleLib();
  if (!GZ_GOOGLE.ON) { reply({ ok: false, why: 'off' }); return; } // the build-time switch (background/google.js)
  const run = () => m.op === 'picked' ? openGoogle().picked(m.state) : openGoogle()[m.op]();
  Promise.resolve().then(() => (['connect', 'finish', 'disconnect'].includes(m.op) ? grantTurn(run) : run())).then(reply, () => reply({ ok: false, why: 'network' }));
  return true;
});
// Safari's Picker: its return page, top-level in the tab the worker opened, hands over the address the picker page came back
// to; the worker closes that tab. A tab closed first is a cancel.
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:google' || m.op !== 'back') return;
  const tab = s.tab?.id;
  if (!SAFARI || s.id !== chrome.runtime.id || s.frameId !== 0 || !Number.isInteger(tab) || typeof s.url !== 'string' || s.url.split(/[?#]/)[0] !== chrome.runtime.getURL(PICKED_PAGE)) { reply({ ok: false, why: 'sender' }); return; }
  googleLib();
  openGoogle().back(m.url, tab).then(async (r) => {
    if (r.ok) await Promise.resolve().then(() => chrome.tabs.remove(tab)).catch(() => {});
    return r;
  }).then(reply, () => reply({ ok: false, why: 'network' }));
  return true;
});
// Safari's pick runs in an event page, which listens to no tab event (tabWatch): each read of a pick under way (its page
// asks again while it waits) looks at its tab, and one that closed is a cancel.
const pickRead = (p) => {
  if (p && !p.done && Number.isInteger(p.tab) && typeof chrome.tabs?.get === 'function') chrome.tabs.get(p.tab).catch(() => openGoogle().closed(p.tab)).catch(() => {});
  return p;
};
// Google Drive's files (documents/drive.js): From Google Drive and Save to Google Drive on Documents and Writer, with the token
// above. The pages the paper store answers ask (glaze:writerPapers): writer.html, and papers.html, framed once its document
// claimed its pass. A document's Drive file is written on its record in the papers' turn, only while the record is there.
globalThis.addEventListener?.('install', () => importScripts('../documents/doc-kinds.js', '../documents/drive.js'));
const driveLib = () => { if (!globalThis.GZ_DRIVE) importScripts('../documents/doc-kinds.js', '../documents/drive.js'); return GZ_DRIVE; };
const drivePage = async (s) => {
  const page = typeof s.url === 'string' ? s.url.split(/[?#]/)[0] : '';
  if (!googlePage(s) || page === chrome.runtime.getURL('options.html')) return false;
  if (page === chrome.runtime.getURL('papers.html') && s.frameId !== 0) { await settingsFramesLoaded; return trustedFrame(s, 'papers'); }
  return true;
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:drive' || m.op !== 'status') return;
  drivePage(s).then(async (ok) => {
    if (!ok) return { ok: false, why: 'sender' };
    if (!googleLib().ON) return { ok: true, connected: false, picker: false };
    const g = await openGoogle().status();
    // picker: From Google Drive works here (background/google.js status); Save to Drive needs only the connection.
    return { ok: true, connected: g.ok === true && !!g.email, picker: g.ok === true && !!g.email && g.picker === true };
  }).then(reply, () => reply({ ok: false, why: 'network' }));
  return true;
});
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'glaze:drive') return;
  const s = p.sender || {}, D = driveLib(), P = () => (openPapers(), GZ_WRITER_PAPERS);
  let live = true;
  p.onDisconnect.addListener(() => { live = false; });
  const allowed = async () => googleLib().ON && await drivePage(s) && live;
  D.serve(p, {
    allowed,
    drive: D.create({ fetch: (u, init) => fetch(u, init), token: (o) => openGoogle().token(o), account: () => openGoogle().account(),
      drop: (token) => openGoogle().drop(token), allowed }),
    record: {
      get: async (k) => {
        if (!P().valid(k)) return null;
        const r = (await chrome.storage.local.get(P().KEYS.PAPER + k))[P().KEYS.PAPER + k];
        return r && !P().trashed(r) ? { drive: r.drive || null } : null;
      },
      set: (k, drive) => (brokerTurn ||= GZ_CARDS.queue())(async () => {
        if (!(await chrome.storage.local.get(P().KEYS.PAPER + k))[P().KEYS.PAPER + k]) return false;
        await openPapers().save(k, { drive }, { changed: false, touch: false });
        return true;
      }),
    },
  });
});

// Sync to Google Drive (documents/drive-sync.js, background/drive-store.js): Settings' switch (Settings → Writer → Papers, only while Drive is connected), and the
// runs: when it is turned on, when the browser starts or comes back online, when Documents or Writer asks whether Drive is
// connected (at most every 30 s), and 5 s after the last of a run of saves. Its requests use the token above without ever
// asking the student to sign in. A document's file is built here: a paper's .docx (writer/writer-docx.js), a spreadsheet's
// .xlsx (documents/sheets/sheet-xlsx.js), a PDF's or deck's own bytes from the file store; each loaded the first time a push needs it.
globalThis.addEventListener?.('install', () => importScripts('../ai/memory.js', '../documents/drive-sync.js', 'drive-store.js', '../writer/writer-color.js', '../core/zip.js', '../core/doctext.js', '../writer/writer-docx.js', '../writer/writer-objects-docx.js', '../writer/writer-format.js', '../writer/writer-submit.js',
  '../documents/sheets/sheet-model.js', '../documents/sheets/sheet-numfmt.js', '../documents/sheets/sheet-formula.js', '../documents/sheets/sheet-xlsx.js', '../documents/sheets/sheet-data.js'));
let driveSync = null, driveStore = null;
const driveSyncDocx = () => { if (!globalThis.GZ_WRITER_DOCX) importScripts('../writer/writer-styles.js', '../vendor/pm.js', '../writer/writer-schema.js', '../writer/writer-color.js', '../core/zip.js', '../core/doctext.js', '../writer/writer-docx.js', '../writer/writer-objects-docx.js', '../writer/writer-format.js', '../writer/writer-submit.js'); };
const driveSyncSheets = () => { if (!globalThis.GZ_SHEET_XLSX) importScripts('../documents/sheets/sheet-model.js', '../documents/sheets/sheet-numfmt.js', '../documents/sheets/sheet-formula.js', '../core/doctext.js', '../core/zip.js', '../documents/sheets/sheet-xlsx.js', '../documents/sheets/sheet-data.js'); };
const driveSyncRows = (parts) => new Map(Object.entries(parts || {}).map(([n, p]) => [n, p.rows]));
const openDriveSync = () => {
  if (driveSync) return driveSync;
  driveLib();
  if (!globalThis.GZ_DRIVE_SYNC) importScripts('../documents/drive-sync.js');
  rimeMemory();
  if (!globalThis.GZ_DRIVE_STORE) importScripts('drive-store.js');
  brokerIn('backup'); // A restarted worker needs every record's validator before its first download, not after it.
  openPapers(); // and the paper store's library, which documents/drive-sync.js reads before any paper is asked for
  const turn = (f) => (brokerTurn ||= GZ_CARDS.queue())(f);
  // Everything else Glaze keeps (background/drive-store.js): its writes in the broker's queue, as every other store's are.
  const areaOf = (a) => ({ get: (k) => chrome.storage[a].get(k), keys: () => keysOf(a),
    set: (o) => turn(() => chrome.storage[a].set(o)), remove: (k) => turn(() => chrome.storage[a].remove(k)),
    replace: (key, expected, value) => turn(async () => {
      if (a === 'local' && GZ_MEMORY.parseKey(key)?.kind === 'memory') return GZ_MEMORY.replace({ local: chrome.storage.local }, key, expected, value);
      const here = (await chrome.storage[a].get(key))[key];
      if (GZ_DRIVE_STORE.canon(here) !== GZ_DRIVE_STORE.canon(expected)) return false;
      if (value === undefined) await chrome.storage[a].remove(key); else await chrome.storage[a].set({ [key]: value });
      return true;
    }) });
  // Notes through their own queue's run, as the Notes app's changes go (BROKER.notesapp).
  const notesArea = GZ_DRIVE_STORE.notesArea({ local: { get: (k) => chrome.storage.local.get(k), keys: () => keysOf('local') }, db: NOTES_DB, turn,
    run: (m, onChange) => GZ_NOTES.run(m, { local: brokerArea('local'), onChange }, NOTES_DB).catch(() => ({ ok: false, error: 'db' })) });
  driveStore = GZ_DRIVE_STORE.create({
    area: (a) => (a === 'notes' ? notesArea : areaOf(a)), store: { get: (k) => chrome.storage.local.get(k), set: (o) => chrome.storage.local.set(o), remove: (k) => chrome.storage.local.remove(k), keys: () => keysOf('local') },
    hash: async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join(''),
    join: (cat, key, value, rt, own) => {
      brokerIn('backup');
      const local = { get: (k) => chrome.storage.local.get(k), set: (o) => chrome.storage.local.set(o) };
      // Notes' joins write through their own queue's run; the rest in one turn of the broker's.
      return ['notes', 'noteFolders', 'noteFiles'].includes(cat) ? GZ_DRIVE_STORE.join(cat, key, value, local, notesArea, rt, own) : turn(() => GZ_DRIVE_STORE.join(cat, key, value, local, notesArea, rt, own));
    },
    // The daily snapshot: Back up…'s zip as Settings makes it (background/backup.js pack), its Settings with the hidden course
    // folders, tasks, pet, records, every Notes account and documents without their files (each syncs on its own, so the zip
    // stays small; one past one request is skipped for the day: background/drive-store.js snapshot). Never share keys (the
    // owner's call: they stay out of Drive; Settings' own Back up… carries them behind its warning).
    snapshot: async () => {
      brokerIn('backup');
      // The zip (and Notes' export, which builds on it) is loaded only by a document's export: a restarted worker may have none.
      if (!globalThis.GZ_ZIP) importScripts('../core/zip.js');
      const all = await turn(async () => ({ ...await chrome.storage.local.get(null), ...await openHistory().get(null) }));
      const raw = await chrome.storage.sync.get(null);
      const tasks = Object.fromEntries(Object.entries(all).filter(([k]) => GZ_TODO.STORE_KEY.test(k)));
      const pets = GZ_PET.backup(Object.fromEntries(Object.entries(all).filter(([k]) => GZ_PET.KEY.test(k)))) || {};
      const s0 = GZ_SANITIZE(raw, all.freshDefaults?.fresh === true);
      const settings = { ...s0, nav: { ...s0.nav, i: '', li: '', ...(s0.nav?.li && { brand: 'glaze' }), ...(s0.nav?.i && { k: 'default', u: '' }) }, navbar: { ...s0.navbar, ...(s0.navbar?.brand === 'custom' && { brand: 'glaze' }) },
        ...Object.fromEntries(['cards', 'links', 'ucards', 'ulinks', 'navItems', 'navbarItems'].filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]])),
        folders: GZ_FOLDERS.backup(all), favorites: GZ_HISTORY.favorites(all.lookFavorites) };
      // Each Notes account read as Back up… reads it (background/backup.js notesOut), here through Notes' own run in the broker's
      // queue rather than the sessions handler, which would bring its share keys along.
      const notesSend = (op, m) => turn(async () => {
        if (op === 'backupNotes') {
          const idx = GZ_NOTES.clean((await chrome.storage.local.get(m.key))[m.key]);
          return { ok: true, data: { site: new URL(m.key.slice(9)).origin, folders: GZ_NOTES.folderList(idx).map(([id, f]) => ({ id, ...f })), notes: GZ_NOTES.list(idx).map(([id, n]) => ({ id, ...n })), files: [] } };
        }
        const r = await GZ_NOTES.run({ key: m.key, op: op === 'notesRead' ? 'load' : 'getFile', id: m.id }, { local: brokerArea('local') }, NOTES_DB);
        // Gone since it was listed: read again on the next run. A body Notes can't find: no snapshot today.
        if (!r?.ok) throw Object.assign(new Error(r?.error || 'notes'), { why: r?.error === 'gone' ? 'changed' : r?.error === 'big' ? 'big' : 'bad' });
        return r;
      });
      const notes = [];
      for (const account of Object.keys(all).filter((k) => GZ_BACKUP.ACCOUNT.test(k))) notes.push({ account, entries: await GZ_BACKUP.notesOut(account, notesSend) });
      // Documents' files are never read for it: their records go in, as Back up… keeps a record whose file isn't there.
      try {
        const entries = GZ_BACKUP.pack({ settings, tasks: { tasks, pets }, local: all, notes, version: chrome.runtime.getManifest().version });
        return { name: GZ_BACKUP.fileName(), bytes: new Uint8Array(await new Blob(GZ_ZIP.zip(entries)).arrayBuffer()) };
      } catch (e) { if (e?.why === 'big') return null; throw e; }
    },
  });
  const P = () => (openPapers(), GZ_WRITER_PAPERS), PAPER = () => P().KEYS.PAPER;
  const fileBytes = async (ref) => {
    const parts = [];
    let n = 0;
    try { await openDocFiles().read(ref.hash, (c) => { parts.push(c); n += c.length; }); } catch { return null; }
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const safeTitle = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  // A transfer larger than one request waits between workers in its own IndexedDB, glaze-drive, which only the worker opens:
  // an upload's bytes and a download's so far (documents/drive-sync.js), opened the first time one needs it.
  let stageDb = null;
  const stage = () => {
    if (!stageDb) { if (!globalThis.GZ_DOC_FILES) importScripts('../documents/doc-files.js'); stageDb = GZ_DOC_FILES.idb(globalThis.indexedDB, 'glaze-drive'); }
    return stageDb;
  };
  driveSync = GZ_DRIVE_SYNC.create({
    drive: (active) => GZ_DRIVE.create({ fetch: (u, init) => fetch(u, init), token: (o) => openGoogle().token(o), account: () => openGoogle().account(),
      drop: (token) => openGoogle().drop(token), allowed: async () => { await active(); return googleLib().ON; }, interactive: false }),
    account: async () => (googleLib().ON ? openGoogle().account() : null),
    store: { get: (k) => chrome.storage.local.get(k), set: (o) => chrome.storage.local.set(o), remove: (k) => chrome.storage.local.remove(k),
      keys: async () => (typeof chrome.storage.local.getKeys === 'function' ? chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null))) },
    papers: {
      get: async (k) => (await chrome.storage.local.get(PAPER() + k))[PAPER() + k] || null,
      list: () => openPapers().list(),
      save: (k, patch, o) => turn(() => openPapers().save(k, patch, o)),
      trash: (k) => turn(() => openPapers().trash(k)),
      untrash: (k) => turn(() => openPapers().untrash(k)),
      keep: (k, v) => turn(() => openPapers().keep(k, v)),
    },
    // A spreadsheet's parts as its record names them, each written by that revision; else a save landed between the reads.
    parts: async (k, rec) => {
      const names = Object.keys(rec.parts || {}), keys = names.map((n) => `${P().KEYS.PART}${k}:${n}`), got = names.length ? await chrome.storage.local.get(keys) : {};
      return Object.fromEntries(names.map((n, i) => {
        const part = got[keys[i]];
        if (!part || part.rev !== rec.parts[n]) throw new GZ_DRIVE_SYNC.Fail('stale');
        const { rev, ...rest } = part;
        return [n, rest];
      }));
    },
    files: { has: async (h) => !!(await openDocFiles().stat(h)), put: (bytes, type) => openDocFiles().put(bytes, type) },
    exportOf: async (k, rec, parts) => {
      const kind = rec.kind || 'paper', K = driveLib() && GZ_DOC_KINDS.KINDS;
      if (kind === 'paper') {
        if (!rec.doc) return null;
        if (globalThis.GZ_LAZY) await GZ_LAZY.need('docx');
        driveSyncDocx();
        const f = GZ_WRITER_STYLES.get(rec.format), surname = GZ_WRITER_FORMAT.surname(rec.doc, f), out = GZ_WRITER_DOCX.exportDocx(rec.doc, { format: f, surname, title: rec.title });
        return { name: GZ_WRITER_SUBMIT_LIB.fileName({ surname, title: rec.title, fallback: 'Paper' }), mime: out.type, bytes: out.bytes };
      }
      if (kind === 'sheet') {
        if (!rec.book) return null;
        if (globalThis.GZ_LAZY) await GZ_LAZY.need('sheets');
        driveSyncSheets();
        const wb = GZ_SHEET_DATA.join(rec.book, driveSyncRows(parts)), xlsm = GZ_SHEET_XLSX.extension?.(wb) === 'xlsm';
        return { name: `${safeTitle(rec.title) || 'Spreadsheet'}${xlsm ? '.xlsm' : '.xlsx'}`, mime: xlsm ? 'application/vnd.ms-excel.sheet.macroEnabled.12' : K.sheet.mime, bytes: await GZ_SHEET_XLSX.write(wb) };
      }
      if (!P().isRef(rec.file)) return null;
      const bytes = await fileBytes(rec.file);
      if (!bytes) return null;
      const ext = kind === 'slides' ? (rec.ext === '.ppsx' ? '.ppsx' : '.pptx') : '.pdf';
      return { name: `${safeTitle(rec.title) || (kind === 'pdf' ? 'PDF' : 'Slides')}${ext}`, mime: rec.file.type || K[kind].mime, bytes };
    },
    pack: async (rec, parts) => { if (globalThis.GZ_LAZY) await GZ_LAZY.need('sheets'); driveSyncSheets(); return GZ_SHEET_DATA.pack(GZ_SHEET_DATA.join(rec.book, driveSyncRows(parts))); },
    hash: async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join(''),
    more: driveStore,
    // A file past one request goes in chunks over as many runs as it takes (documents/drive-sync.js transfers).
    staged: true,
    stage: { get: (k) => stage().get(k), keys: (p) => stage().keys(p), entries: (p) => stage().entries(p), write: (puts, dels) => stage().write(puts, dels) },
    // Chrome stops a worker that waits 30 s for a fetch's answer or hears nothing for 30 s, Firefox one idle for 30 s: while
    // transfers go, a cheap extension call every 25 s. Safari unloads it regardless; there the next run goes on instead.
    alive: () => {
      if (SAFARI) return null;
      const ping = () => { Promise.resolve().then(() => chrome.runtime.getPlatformInfo()).catch(() => {}); };
      const beat = setInterval(ping, 25000);
      return () => clearInterval(beat);
    },
    copyName: (title) => {
      try {
        if (!sessionWords) { if (typeof GZ_I18N === 'undefined') importScripts('../core/i18n.js'); sessionWords = GZ_I18N; }
        const lang = chrome.i18n.getUILanguage(), file = sessionWords.file(lang), named = () => sessionWords.t('{title} (Drive copy)', { title }, lang);
        if (file && /^i18n\/(de|es|fr|nl|pt-BR)\.js$/.test(file) && !globalThis.GZ_LANGS?.[file.slice(5, -3)]) {
          if (globalThis.GZ_LAZY) return GZ_LAZY.need(`i18n:${lang}`).then(named, named);
          importScripts(`../${file}`);
        }
        return named();
      } catch { return `${title} (Drive copy)`; }
    },
  });
  return driveSync;
};
// Whether Sync is on, read as each trigger fires: nothing of it loads for someone who never turned it on.
const driveSyncOn = async () => {
  if ((await chrome.storage.local.get('driveSync')).driveSync?.on !== true) return false;
  if (globalThis.GZ_LAZY?.gated) await GZ_LAZY.need('@drive-sync');
  return googleLib().ON;
};
const driveSyncPoke = () => { driveSyncOn().then((on) => on && openDriveSync().poke()).catch((e) => console.warn('Sync to Google Drive:', e)); };
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:driveSync' || m.op !== 'set' || typeof m.on !== 'boolean') return;
  if (!driveEditor(s)) { reply({ ok: false, why: 'sender' }); return; }
  if (!googleLib().ON) { reply({ ok: false, why: 'off' }); return; }
  openDriveSync().set(m.on).then(reply, () => reply({ ok: false, why: 'network' }));
  return true;
});
chrome.runtime.onMessage.addListener((m, s) => { if (m?.type === 'glaze:drive' && m.op === 'status' && googlePage(s)) driveSyncPoke(); });
chrome.runtime.onStartup.addListener(driveSyncPoke);
globalThis.addEventListener?.('online', driveSyncPoke);
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' && area !== 'sync') return;
  const keys = area === 'local' ? Object.keys(c).filter((k) => k.startsWith('writerPaper:')) : [];
  const other = Object.keys(c).some((k) => !k.startsWith('writerPaper:') && !k.startsWith('writerSheet:') && !k.startsWith('writerVersions:') && !k.startsWith('driveSync'));
  if (!keys.length && !other) return;
  // Off but still bound to its account, each record's time of change is kept too: turned on again, a change made meanwhile
  // is weighed by when it was made, not lost to an earlier one from another device.
  chrome.storage.local.get('driveSync').then(async ({ driveSync: st }) => {
    const on = st?.on === true;
    if ((on || typeof st?.account === 'string') && globalThis.GZ_LAZY?.gated) await GZ_LAZY.need('@drive-sync');
    if (!(on || typeof st?.account === 'string') || !googleLib().ON) return; // nothing loads for someone never connected
    const sync = openDriveSync();
    if (on) for (const k of keys) await sync.touched(k.slice(12));
    // Everything else: each key's time of change, and a push once saving pauses.
    if (other && Object.keys(c).some((k) => driveStore.watches(area, k))) { await driveStore.stamp(c, area); if (on) await sync.nudge(); }
  }).catch((e) => console.warn('Sync to Google Drive:', e));
});
// Connecting Drive turns Sync on, unless the student turned it off: it makes the Glaze folder and fills it, or restores
// from it on a second device.
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' || !c.google || typeof c.google.newValue?.email !== 'string' || c.google.oldValue?.email === c.google.newValue.email) return;
  chrome.storage.local.get('driveSync').then(async ({ driveSync: st }) => {
    if (globalThis.GZ_LAZY) {
      if (st?.off === true) return;
      if (GZ_LAZY.gated) await GZ_LAZY.need('@drive-sync');
    }
    if (!googleLib().ON || st?.off === true) return;
    // Reconnecting a different account must go through the existing binding check, never the explicit enable action.
    return st?.account && st.account !== c.google.newValue.email ? openDriveSync().run() : openDriveSync().set(true);
  })
    .catch((e) => console.warn('Sync to Google Drive:', e));
});

// A Download all wait owns a private ticket, sent over its byte port and the frame's MessageChannel, never a URL.
// A public Allow page's hash is display text, not authority. Only that wait's frame and the tab opened for it may ask.
// Download all pings its byte port every 15 s; those onMessage events reset Firefox's idle timer while these waits live.
const ALLOW_PAGE = 'courses/allow.html';
const allowWaits = new Map(); // ticket -> the byte port's wait (one per download)
const allowTabs = new Map(); // the Allow tab's id -> its wait
const allowPage = (s, host) => s.id === chrome.runtime.id && extensionOrigin(s) && s.url === `${chrome.runtime.getURL(ALLOW_PAGE)}#${host}`;
const sameAllowFrame = (w, s) => w.tabId === s.tab?.id && w.frameId === s.frameId && w.documentId === s.documentId && allowPage(s, w.host);
const endAllow = (w, ok = false) => {
  if (allowWaits.get(w.ticket) !== w) return;
  allowWaits.delete(w.ticket);
  allowTabs.delete(w.ownTab);
  allowWatched();
  w.reply?.({ ok });
  if (Number.isInteger(w.ownTab)) Promise.resolve().then(() => chrome.tabs.remove(w.ownTab)).catch(() => {});
};
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (!['glaze:allow-init', 'glaze:allow-tab', 'glaze:allow-answer'].includes(m?.type)) return;
  const host = typeof m.host === 'string' ? m.host : '';
  const w = s.frameId === 0 ? allowTabs.get(s.tab?.id) : allowWaits.get(m.ticket);
  if (!w || w.host !== host || !allowPage(s, host)) { reply({ ok: false, ...(m.type === 'glaze:allow-answer' && { error: 'sender' }) }); return; }
  if (m.type === 'glaze:allow-init') {
    if (s.frameId === 0) {
      // The tab's page again, in a new document: a reload, which ends the wait as it does where a tab listener hears it.
      if (w.ready) { if (s.documentId !== w.ownDocument) endAllow(w); reply({ ok: false }); return; }
      w.ready = true; w.ownDocument = s.documentId;
    } else {
      if (!(s.frameId > 0) || w.tabId !== s.tab?.id || w.frameId !== undefined) { reply({ ok: false }); return; }
      w.frameId = s.frameId; w.documentId = s.documentId;
    }
    reply({ ok: true }); return;
  }
  if (m.type === 'glaze:allow-answer') {
    if (s.frameId !== 0 || !w.ready || w.ownDocument !== s.documentId) { reply({ ok: false, error: 'sender' }); return; }
    granted(`https://${host}/*`).then((ok) => {
      // A navigation or canceled download during contains still wins.
      if (allowWaits.get(w.ticket) !== w) { reply({ ok: false }); return; }
      endAllow(w, ok); reply({ ok: true });
    });
    return true;
  }
  if (!sameAllowFrame(w, s) || w.opening) { reply({ ok: false }); return; }
  w.opening = true; w.reply = reply;
  (async () => {
    const tab = await chrome.tabs.create({ url: 'about:blank', ...beside(s.tab) });
    if (allowWaits.get(w.ticket) !== w) { await chrome.tabs.remove(tab.id); return; }
    w.ownTab = tab.id; allowTabs.set(tab.id, w);
    await chrome.tabs.update(tab.id, { url: `${chrome.runtime.getURL(ALLOW_PAGE)}#${host}` });
  })().catch(() => endAllow(w));
  return true;
});
// Its tabs, listened to only while an ask waits.
const allowWatch = [
  tabWatch('onRemoved', (id) => { for (const w of allowWaits.values()) if (w.tabId === id || w.ownTab === id) endAllow(w); }),
  tabWatch('onUpdated', (id, change) => {
    for (const w of allowWaits.values()) if ((w.tabId === id || w.ownTab === id && w.ready) && (change.status === 'loading' || change.url)) endAllow(w);
  }),
  tabWatch('onReplaced', (added, removed) => { for (const w of allowWaits.values()) if (w.tabId === removed || w.ownTab === removed) endAllow(w); }),
];
// An event page listens to none: while a wait has its tab, the worker looks at that tab each second. Its school tab
// closing or navigating closes the byte port, which ends the wait either way.
let allowLook = 0;
const allowLooked = () => {
  allowLook = 0;
  const waits = [...allowWaits.values()].filter((w) => Number.isInteger(w.ownTab));
  for (const w of waits) {
    chrome.tabs.get(w.ownTab).then((t) => w.ready && t?.url?.split('#')[0] !== chrome.runtime.getURL(ALLOW_PAGE) && endAllow(w), () => endAllow(w));
  }
  allowWatched();
};
function allowWatched() {
  for (const watch of allowWatch) watch(allowWaits.size > 0);
  if (EVENT_PAGE && !allowLook && allowWaits.size) allowLook = setTimeout(allowLooked, 1000);
  else if (!allowWaits.size && allowLook) { clearTimeout(allowLook); allowLook = 0; }
}

// Safari wakes its containing app for a silent update check; Chrome never enters this gate.
if (new URL(chrome.runtime.getURL('')).protocol === 'safari-web-extension:') {
  (async () => {
    const now = Date.now();
    const { safariUpdateCheckAt = 0 } = await chrome.storage.local.get('safariUpdateCheckAt');
    if (now - safariUpdateCheckAt < 24 * 60 * 60 * 1000) return;
    // Record the attempt first, so native or network failures cannot cause repeated wakeups.
    await chrome.storage.local.set({ safariUpdateCheckAt: now });
    await chrome.runtime.sendNativeMessage('io.frostdev.Glaze', { type: 'check-updates' });
  })().catch(() => {});
}

// Signed URLs come only from the active content script's Canvas API; bytes never pass through the page. The port comes from
// a course page's top frame or from a course tab's frame (trustedFrame).
// Acknowledgements bound Chrome's JSON message queue; disconnect aborts both fetch and reader.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'canvas-zip') return;
  let origin;
  try {
    if (!trustedFrame(port.sender, 'download')) return port.disconnect();
    origin = new URL(port.sender.url);
  } catch { return port.disconnect(); }
  // Production has HTTPS hosts only; a local Canvas (GZ_LOCAL_DEV) only where Glaze holds its host, by the manifest of a
  // scratch build or the optional localhost grant (approved).
  const dev = GZ_LOCAL_DEV('canvas', origin) ? origin.origin : '';
  if (!GZ_DOWNLOAD.url(origin.href, dev)) return port.disconnect();
  const ready = approved('canvas', origin).catch(() => false);
  const ctl = new AbortController();
  if (dev) ready.then((ok) => { if (!ok) { ctl.abort(); port.disconnect(); } });
  let used = 0, busy = false, ack = null, stall = 0, allowWait = null;
  // An idle connection is not a download: fail a stalled fetch/stream after 45 seconds.
  const fresh = () => { clearTimeout(stall); stall = setTimeout(() => { ctl.abort(); ack?.(); port.disconnect(); }, 45000); };
  const send = (m) => { if (!ctl.signal.aborted) port.postMessage(m); };
  port.onDisconnect.addListener(() => { clearTimeout(stall); ctl.abort(); ack?.(); if (allowWait) endAllow(allowWait); });
  port.onMessage.addListener((m) => {
    if (m?.type === 'ping') { send({ type: 'ping' }); return; }
    if (m?.type === 'ack') { ack?.(); ack = null; return; }
    if (m?.type !== 'file' || busy) return;
    busy = true;
    (async () => {
      if (!await ready) throw new Error('sender');
      const url = GZ_DOWNLOAD.url(m.url, dev);
      if (!url) throw new Error('url');
      // A file server Glaze doesn't hold (Canvas cloud keeps files on hosts of its own, never known ahead): the page shows
      // Glaze's Allow frame for it (courses/allow.html) and sends the file again once the student allowed it. Nothing is
      // fetched until the browser holds the host, and nothing is kept but its grant. Noted as a feature's ask, so its grant
      // isn't taken for a school's site (granting, below).
      if (!await reachable(url)) {
        const host = new URL(url).hostname;
        if (ctl.signal.aborted) return;
        if (allowWait) endAllow(allowWait);
        const ticket = crypto.randomUUID();
        allowWait = { ticket, host, tabId: port.sender.tab.id };
        allowWaits.set(ticket, allowWait);
        allowWatched();
        await asking(`https://${host}/*`, {}).catch(() => {});
        if (!allowWaits.has(ticket)) throw Error('sender');
        send({ type: 'ask', host, ticket });
        return;
      }
      fresh();
      // A manual redirect hides Location (opaqueredirect). Refuse it explicitly: following could reach an unheld host.
      const wide = chrome.runtime.getManifest().host_permissions?.includes('<all_urls>');
      const r = await fetch(url, { credentials: 'omit', redirect: wide ? 'follow' : 'manual', cache: 'no-store', signal: ctl.signal });
      if (r.type === 'opaqueredirect' || r.status >= 300 && r.status < 400) throw new Error('redirect');
      if (!r.ok || !GZ_DOWNLOAD.url(r.url, dev)) throw new Error('response');
      GZ_DOWNLOAD.bytes(used, Number(r.headers.get('content-length') || 0));
      const reader = r.body?.getReader();
      if (reader) try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          fresh();
          used = GZ_DOWNLOAD.bytes(used, value.length);
          for (let at = 0; at < value.length; at += 65536) {
            const frame = value.subarray(at, at + 65536);
            let raw = '';
            for (let i = 0; i < frame.length; i += 16384) raw += String.fromCharCode(...frame.subarray(i, i + 16384));
            await new Promise((resolve) => { ack = resolve; send({ type: 'chunk', data: btoa(raw) }); });
            ctl.signal.throwIfAborted();
          }
        }
      } finally { await reader.cancel().catch(() => {}); }
      send({ type: 'done' });
    })().catch((e) => {
      send({ type: 'error', code: ['limit', 'url', 'sender', 'response', 'redirect'].includes(e.message) ? e.message : 'network' });
    }).finally(() => { clearTimeout(stall); busy = false; });
  });
});

// Diagnostic reports (diagnostics/report.js, docs/diagnostics.md): Settings → About asks which school page a report is about
// and then for the report itself. Only Settings, in its own tab or as the frame that claimed its ticket; the worker does
// every tab call, as a framed Glaze page never may.
globalThis.addEventListener?.('install', () => importScripts('../diagnostics/redact.js', '../diagnostics/report.js'));
// How long this wake took to reach here, and wakes counted this browser session (one write per wake), for a report's speed.
const diagBoot = Math.round(globalThis.performance?.now?.() ?? NaN);
const diagStarted = Date.now() - (diagBoot || 0);
const diagWakes = Promise.resolve().then(async () => {
  const area = chrome.storage.session;
  if (!area) return;
  const prior = (await area.get('diag:wakes'))['diag:wakes'];
  const wakes = (Number.isSafeInteger(prior) && prior >= 0 ? prior : 0) + 1;
  await area.set({ 'diag:wakes': wakes });
  return wakes;
}).catch(() => undefined);
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m?.type !== 'glaze:diag-report') return;
  settingsFramesLoaded.then(async () => {
    if (!fromEditor(s) || !extensionOrigin(s) || !Number.isInteger(s.tab?.id) || !trustedFrame(s, 'settings')) return { ok: false, error: 'sender' };
    if (typeof GZ_DIAG_REPORT === 'undefined') importScripts('../diagnostics/redact.js', '../diagnostics/report.js');
    return GZ_DIAG_REPORT.answer(m, s, { chrome, siteOf: (tab) => seenSite({ id: chrome.runtime.id, tab, frameId: 0, url: tab.url }),
      started: diagStarted, boot: diagBoot, wakes: diagWakes, loadable: LOADABLE, kind: EVENT_PAGE ? 'event-page' : 'worker' });
  }).then(reply, () => reply({ ok: false, error: 'failed' }));
  return true;
});
