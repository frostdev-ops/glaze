// Performance budget (W0). What every Ultra, Canvas and Moodle page pays for, checked statically, so a change can't
// quietly grow it: the size of each site's first content script, the size of the detector every other https page runs on
// Safari, no fast timers, and no new whole-page sweeps.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const m = require('../../extension/manifest.json');

const root = path.join(__dirname, '../../extension');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const size = (f) => fs.statSync(path.join(root, f)).size;

// A ratchet per site: the measured size plus about 2%. W0 measured 457,988 bytes in 14 files; W0b moved the five
// translation files, core/zip.js and writer/drafts.js to on-demand loading (background/background.js 'glaze:load'): 290,457 bytes in
// 7, under the plan's 300 KB. Wave 1 and 2 hooks took it to 295,451; W0c moved the palette, the keys, the course menu's
// popover, the folder previews and Download all to on-demand page scripts: 248,536. Wave 2 and W12 hooks took it to 253,374; W0d
// moved the draft backup, Ultra's what-if calculator, the document buttons and your place in a course: 223,687. Waves 3
// and 4 took the one script every site loaded to 228,144; B0b split it into the shared content.js and each site's own
// part (content-ultra.js, content-canvas.js; Moodle has none), so each site has its own first script and its own
// baseline. New features load on demand too. When a cut lands, lower that site's baseline to its new total. B7 (the
// owner's Ultra dashboard, floating widgets and nav rework) may grow Ultra's, by the owner's decision: raised from 206,952
// for it (216,000, then 221,000 for B7c's nav at first paint and B8's tabs), and lowered to what B7 and B8 actually
// measure once they land.
// Ultra resets to the measured c30814e release total. B11 surface hooks fit its existing 2% allowance;
// pet/editor code stays lazy. Moodle resets its stale 171,507 baseline to the measured 172,222-byte release;
// the course-surface correction keeps the complete change within release + 2%. Canvas retains its original baseline.
// Look parts (mods phase 1) add hooks to content.js, by the owner's decision (2026-10-16): LMS rules 427 bytes on every
// site; the nav layout (x.nav) 525 on Ultra, 545 on Canvas and 488 on Moodle; and the Look's parts themselves (package A)
// 794 on every site: GZ_CTX.parts(), the check for a Look that has parts, the preview hand-over and two more values of
// defaults.js's bg.kind. Everything else about them loads on demand (looks/lookparts.js, looks/page/lookparts.js).
// Ultra's stores (D, 2026-10-30, against a6fa9919): content-ultra.js's own identity, memberships and gradebook reads move to
// courses/ultra.js on demand, 7 bytes fewer on Ultra. Ultra's page-link view transition gone (perf/click-feel, against
// 11e2a04e): 3397 bytes fewer, its three allowances included, at the same headroom.
const FIRST_SCRIPT_BASELINE = { ultra: 225195 + 427 + 525 + 794 - 6 - 2632, canvas: 201446 + 427 + 545 + 794, moodle: 172222 + 427 + 488 + 794 };
// Look parts put small hooks in the first script; the owner approved raising the baseline for them
// (2026-10-16). One line per package, the bytes it added: the motion package's moment emitter ('glaze:moment', the
// completion and new-grade call sites) and the hook that loads looks/page/motionx.js when a Look has animations, effects or a
// pointer effect.
// Measured against 56c6aaf, including the review fixes and each site's emitter call sites.
// The scene package's: starting looks/scene.js for a shader or layers Look once the parts are in, and remembering what a device
// could not draw (syncScene), including the pending-load eligibility recheck: 1,178 bytes on every site. Measured against 316b924.
const LOOK_PARTS = [{ ultra: 1955, canvas: 2035, moodle: 1947 }, { ultra: 1178, canvas: 1178, moodle: 1178 }];
// Code mods (mods phase 2, package S), by the owner's decision: the loader that asks the worker for mods
// that are on and only then loads mods/page/mods.js, and asks again when they or Glaze's switch change: at most 732 bytes on every
// site. Measured against 9a54ae1; re-reading the list after loading saves 6 bytes.
// API v1 (package A2): the mods' Look parts over the student's in GZ_CTX.parts(), a mod's background in the scene's place,
// the sweep's call to the mods (cards, the nav) and a replaced completion effect: 439 bytes on every site, measured
// against aa2ed9f.
// Declarative widgets (mods-widgets package): the same loader also starts mods/page/modwidgets.js on every browser, since it
// no longer waits for the manifest's sandbox: 256 bytes on every site. Measured against 3e613b9.
// Installed mods' Look parts (mods-parts package): loading looks/page/lookparts.js when mods are installed, re-reading on a
// change to them, their order or the blocklist, and a mod's background kind in the scene: 125 bytes on every site.
// Measured against eb00d4dd.
const CODE_MODS = { ultra: 732 + 439 + 256 + 125, canvas: 732 + 439 + 256 + 125, moodle: 732 + 439 + 256 + 125 };
// Navigation opt-outs refresh installed parts: 11 bytes in content.js's storage-key matcher (owner-approved budget raise).
const NAV_LAYOUT_REFRESH = 11;
// Media backgrounds (mods phase 4), raised by what they add, as the Look parts' hooks were: the scene sync picks looks/scene-media.js
// instead of looks/scene.js for a video or animation (the module's name, its element and the check that the right one is running)
// and defaults.js's bg.kind has 'media': 479 bytes on every site. Measured against 795dfd5. The player, Lottie and the file
// handling all load on demand.
// Mod background visibility: repaint CSS from the effective kind when parts change, 59 bytes against 1d0c9b43.
const MEDIA_BG = { ultra: 479 + 59, canvas: 479 + 59, moodle: 479 + 59 };
// Glaze's own navigation bar (owner decisions 2026-10-19: it replaces each site's nav from first paint, on by default, with a
// rail or top bar, floating or embedded, its own state inside a course and the course tabs in it): defaults.js's navbar
// settings on every site (414 bytes), and on Ultra the words theme.css reserves the bar's room from and the hook that loads
// navigation/page/navbar.js (677). The bar itself, its model and its sheet load on demand. Measured against 21a5d51c.
// Moodle navigation: the shared content.js first-paint words and lazy adapter/renderer hooks add 1026 bytes on
// every site against 8f3085b0. Moodle has no initial site part; all data, panels and observation remain on demand.
const NAVBAR = { ultra: 414 + 677 + 1026, canvas: 414 + 1026, moodle: 414 + 1026 };
// Canvas course tabs' first paint (the owner approved raising first-script budgets, 2026-10-19): content-canvas.js writes
// data-gz-ctabs from this browser tab's last strip before the first paint, as content-ultra.js does, so canvas.css holds the
// strip's exact room (570 bytes on Canvas), with content.js's hook for it (34 on every site). Measured against 54c0fdba.
const CANVAS_TABS = { ultra: 34, canvas: 570, moodle: 34 };
// Hidden modules on Canvas (owner-approved raise, 2026-10-19): content-canvas.js's hook that loads courses/page/folders.js where a
// course lists its modules, and who is signed in for its key (594 bytes on Canvas). The feature itself loads on demand.
// Measured against 14b9cc71.
const HIDE_MODULES = { ultra: 0, canvas: 594, moodle: 0 };
// Load audit: early course-tab themes, bounded sweeps and storage guards (+253 shared bytes), plus the 60 s
// course/color snapshot and mutation-scoped color lifts (+1340 Canvas). Existing headroom covers the rest;
// raise only enough for the excess over each site's budget.
const LOAD_AUDIT = { ultra: 246, canvas: 1201, moodle: 0 };
// Dashboard audit: response headers add 35 shared bytes; bounded course pagination, shared identity and progress
// expiry/retry add 1659 Canvas bytes. Raise only the excess after existing headroom and the 2% allowance.
const DASH_AUDIT = { ultra: 34, canvas: 1660, moodle: 0 };
// Review of the audits: draft cleanup where storage has no key listing (once a day, all sites), and Canvas's course
// snapshot bound to the account Canvas names on each page. Raise only the excess, as above.
const AUDIT_REVIEW = { ultra: 258, canvas: 329, moodle: 234 };
// The sidebar's switch (owner-approved raise, 2026-10-19): defaults.js's enhance.sidebar, 107 bytes on every site. The
// sidebar's state, its worker writes and everything else load on demand. Measured against 7860886e.
const SIDEBAR = { ultra: 107, canvas: 107, moodle: 107 };
// The sidebar on Canvas (owner-approved raise, 2026-10-19): content.js's stylesheet for it (navigation/page/sidebar.css, 24 bytes on
// every site) and content-canvas.js's hook that loads navigation/page/sidebar.js on the top page, with Better To Do and the widgets
// following it (683 bytes on Canvas). The sidebar, its layout and the dock load on demand. Measured against 3fdb8735.
const SIDEBAR_UI = { ultra: 24, canvas: 24 + 683, moodle: 24 };
// The sidebar broker's account reader reuses each site's cached identity (owner-approved raise). Measured against
// af936dcf: content.js's GZ_CTX.account adds 97 shared bytes; identity checks and their deadline stay in the worker.
const SIDEBAR_ACCOUNT = { ultra: 97, canvas: 97, moodle: 97 };
// The sidebar on Blackboard Ultra (owner-approved raise, 2026-10-19): content-ultra.js's hook that loads navigation/page/sidebar.js
// on the top page, with Better To Do and the widgets following it (503 bytes on Ultra). The Ultra adapter, the Courses
// page's board without its column and the dock load on demand. Measured against c1c01563.
const SIDEBAR_ULTRA = { ultra: 503, canvas: 0, moodle: 0 };
// The sidebar in course tabs' frames (owner-approved raise, 2026-10-19): content-ultra.js's and content-canvas.js's hooks
// also load it in a tab's frame, with only the dock's widgets there (238 bytes on Ultra, 128 on Canvas). Which document
// works it, the relay through the page around the frame and pausing the others load on demand. Measured against b6dd6f62.
const SIDEBAR_FRAMES = { ultra: 238, canvas: 128, moodle: 0 };
// The sidebar's settings (owner-approved raise, 2026-10-19; Phase 6 settings, 2026-10-20): defaults.js's synced sidebar group
// with its two rules (a typed title, the page kinds), 1915 bytes on every site, and each site part's per-site switch in its
// hook (39 bytes on Ultra, 40 on Canvas). The style, layout and appearance they set apply on demand. Measured against 7769ec18.
const SIDEBAR_SETTINGS = { ultra: 1915 + 39, canvas: 1915 + 40, moodle: 1915 };
// Fresh defaults (owner-approved first-script hooks, 2026-10-20): read the local install flag alongside sync settings,
// and use Notes/Pet defaults only while their switches are absent. Nothing is uploaded before sync arrives.
// Measured against 86fdc1ee: defaults.js and content.js only; the layout and migration remain lazy.
const FRESH_DEFAULTS = 631;
// Contrast roles (owner-approved raise, 2026-10-21): defaults.js's contrast pairs gain the roles theme.css gives the muted
// and faint inks, errors and the bright accent on the tint, so the editor flags a custom palette that fails them, and course
// tint moves the bright accent until it reads on the tint: 693 bytes on every site, raised by the excess over each budget.
// Measured against c14b035.
const CONTRAST_ROLES = { ultra: 510, canvas: 605, moodle: 671 };
// Ultra with Glaze off (WP-C1; the owner's audit-fix allowance, 2026-10-21): content.js takes content-ultra.js's early sheets
// off when the first decision is off, waits for storage before the sweep on Ultra too, and keeps only first paint's settings
// in the page's sessionStorage and skips off-state draft maintenance (982 bytes on every site); content-ultra.js starts
// widgets and sidebar once settings are in, including concurrent layout changes (230 on Ultra). Measured against a7e4bc9.
const ULTRA_OFF = { ultra: 982 + 230, canvas: 982, moodle: 982 };
// Four-digit en-US years (WP-G1; the owner's audit-fix allowance, 2026-10-21): core/page.js's DATE and DUE take the year as
// (\d{4}|\d{2})(?!\d), so "10/25/2026, 11:59 PM" keeps its year and its time: 12 bytes on every site. Measured against 0035441.
const EN_US_YEARS = 12;
// Dark documents (WP-D1; owner's audit-fix allowance): merge docPages into stored enhance, ignoring late reads from
// earlier clicks. content.js adds 242 bytes on Ultra, Canvas and Moodle, measured against 6abefdc.
const DOC_PAGES = 242;
// Look offers (WP-T2; the owner's audit-fix allowance): core/i18n.js's English plural forms for the offer's three counted
// sentences (the parts a Look hides, fades and restyles), 577 bytes on every site; the offer itself is the editor's.
// Measured against 9371c51.
const LOOK_OFFER = 577;
// LMS consent (WP-C2, owner decision 2026-10-21, from the 10 KB allowance across the audit fixes): content.js's wait for the
// student's yes on an Ultra site off Blackboard's own hosts and its due list kept per site (827 bytes on every site), and
// content-ultra.js's course records kept per site with their own gate (148 on Ultra). The question itself (settings/
// page/consent.js) loads on demand. Measured against a7e4bc9.
// Review against 28b5425: detected-kind consent gating and default-port early-sheet guard included.
const LMS_CONSENT = { ultra: 1146, canvas: 898, moodle: 898 };
// LMS request discipline (WP-A1; the owner's audit-fix allowance): content-ultra.js's failure gates for /users/me and each
// gradebook (a minute, a 401 until the page changes), the hook that reads gradebooks and paged course contents through
// courses/ultra.js and the site's queue, on-screen cards only, and the check that keeps an incomplete or pre-paging read from
// calling old items new (1,350 bytes on Ultra). Canvas's Link-following list reads shrink its part (-55, not counted);
// the queue (courses/lmsq.js) loads on demand. Measured against 7bf3623.
// Review versus immutable f8dc85a: liveness/auth/member failure guards and incomplete Canvas-list checks included.
const LMS_REQUESTS = { ultra: 1769, canvas: 201, moodle: 0 };
// Ultra's /users/me at first paint (D, coordinator-approved 2026-10-30, measured against 3298f6f9): content-ultra.js asks it
// straight away, before the stores' files load, so personal panels can show their kept copy the moment it confirms who's
// signed in; courses/ultra.js takes the same request (and content.js's api keeps working on its own). 376 bytes on Ultra.
const ULTRA_EARLY_ME = 376;
// Shortcut roles and IME (WP-N2; the owner's audit-fix allowance): content.js's keyOn skips menus, menubars, lists, grids, trees and
// comboboxes across composed event paths, preserves queued IME flags and ignores Safari keyCode 229: 365 bytes/site. Canvas's
// frame word also distinguishes course Hide from a disabled menu (+8 bytes). Measured against immutable WP-N2 base f8dc85a.
const NAV_KEYS = 365;
const NAV_FRAME_HIDE = { ultra: 0, canvas: 8, moodle: 0 };
// English plurals (WP-B4; the owner's audit-fix allowance, 2026-10-21): core/i18n.js's EN table gains the singular and plural
// forms of ten counted sentences ("1 font", "Changes 1 animation."), so English never shows "1 fonts": 1,183 bytes on every
// site. Measured against f61431b.
// Review preserves plural target cards in the singular style description (+4 bytes versus implementation).
const EN_PLURALS = 1187;
// Background startup recovery (owner-approved raise, 2026-10-19): content.js's scene startup waits at most 10 s for its
// module's import and the worker's answer with looks/scene-host.js or a shader's looks/glsl.js, asks again through its retries
// (then every 30 s), still starts on what comes in late (a course tab's frame stayed on the gradient while a reply never
// came), tries again once the page is back on screen, starts a scene whose WebGL context the browser took back again on a
// new canvas, and starts without waiting for the site's part: 2363 bytes on every site. Measured against 74ac1e12.
const SCENE_RECOVERY = 2363;
// One background under course tabs (owner-approved raise, 2026-10-19 policy; seam reported 2026-10-22): content.js signs what the
// background is made of, the page puts it on <html>, and a course tab's frame wearing the same draws none and is marked
// see-through, and the page withholds its signature until its background is on screen; the rest (the frame's check,
// pointer relay) is looks/scene-host.js, on demand: 1762 bytes on every site. Measured against fc414dd3. A frame drawing its
// own background takes the page's clock, and the aurora drifts on the wall clock: 456 more, measured against 6f177a52.
const CTAB_ONE_BG = 2218;
// Crossfaded palettes and Looks (WP-V2; owner-approved raise, 2026-10-23): content.js hands a settings change and the
// system's light/dark switch to core/motion.js's swap where a feature has loaded it, else applies them at once: 159 bytes on
// every site. Measured against 27f83a1.
const UI_SWAP = 159;
// Chrome rejects a skipped or timed-out crossfade's ready in the page's own world too, where a school's error tracker would
// collect it (owner-approved raises, 2026-10-19): content.js asks for the page world's guard from every frame: 23 bytes on
// every site. Against b2d3ed7.
const VT_GUARD = { ultra: 23, canvas: 23, moodle: 23 };
// The Frostdev Look (a named raise, as the owner approved for first scripts on 2026-10-19): its row in GZ_LOOKS (palette, fonts,
// shape and the topography scene, 90% surfaces) and the two names it adds to GZ_SPEC (the scene, the pointer set) in defaults.js, which
// every site reads for per-course Looks: 408 bytes on every site. Its scene, parts and pointers load only when worn.
// Measured against b6bde988.
const FROSTDEV_LOOK = 408;
// The lit toolbar icon (narrow host access; a named raise, as the owner approved for first scripts on 2026-10-19): content.js
// tells the worker each page Glaze starts in, from its top frame, so that tab shows Glaze's own icon over the lit one:
// 204 bytes on every site. Measured against 5df16e13.
const TOOLBAR_ICON = 204;
// Local HTTP pages ask the worker for their held-grant policy; HTTPS pages only check their scheme.
const LOCAL_DEV = 125; // measured against 11dfdd4a, excluding STREAM_FIX
// Activity Stream's loading fix (0f5334d6, on main beside the narrow host access work; a named raise under the owner's
// 2026-10-19 approval): content-ultra.js's Stream start (59 bytes) and content.js's hook for it (21, every site). Main fit it in
// its 2% headroom, which the lit icon had already used here. Measured against 82ac5a42.
const STREAM_FIX = { ultra: 80, canvas: 21, moodle: 21 };
// The old rail's code stays out under Glaze navigation (the settings audit; a named raise under the owner's 2026-10-19
// approval): content-ultra.js no longer loads navigation/page/nav.js, nor reads navItems for it, while Glaze navigation stands in
// for Ultra's own: 128 bytes on Ultra. Canvas's same gate (113) fits its 2% headroom. Measured against 058c0bb2.
const NAV_GATE = { ultra: 128, canvas: 0, moodle: 0 };
// Code on demand that recovers by itself (a named raise under the owner's 2026-10-19 approval; seen in Safari after the
// extension was registered again): content.js's need() asks a failed load again with backoff for about four minutes, and
// the page syncs once it is in (the site's part taken once), so a quiet page doesn't stay without its extras until a
// reload: 774 bytes on every site. Measured against 9dc20b7c.
const LOAD_RECOVERY = 774;
// Course tabs' automatic place (the owner's request; a named raise under the 2026-10-19 approval): defaults.js's GZ_TABS_AUTO
// (337 bytes on every site, where both parts read it) and the first paints that use it with no cached strip, so a top-bar
// page keeps no strip room and doesn't jump: content-ultra.js 371 (a tab's frame reads the page around it), content-canvas.js
// 103. Measured against 5b77c49e.
const TABS_AUTO = { ultra: 337 + 371, canvas: 337 + 103, moodle: 337 };
// The custom pointer switch (the owner's request, 2026-10-25; a named raise under the 2026-10-19 approval): defaults.js's
// extras.pointerOn and its migration from System pointer, and content.js loading the pointer's code only while it is on:
// 146 bytes on every site. Measured against eb966413.
const POINTER_SWITCH = 146;
// Glaze's pop-up (announcements, then rubrics; a named raise under the owner's 2026-10-19 approval, the coordinator's ask
// that its settings be static GZ_SPEC entries): defaults.js's announce and popup groups (397 bytes on every site) and
// content.js's one hook for features that belong to some pages only, content/routes.js (195). The pop-up, previews, the
// router and each routed feature load on demand. Measured against 70397bbf.
const POPUP_CORE = 592;
// Rubric preferences are static settings; its parser and UI load only on assignment pages. The rubric group adds
// 81 bytes in defaults.js on every site, measured against db5deabb (2026-10-25, coordinator-approved named allowance).
const RUBRIC_SETTINGS = 81;
// Ultra syllabus documents (owner-approved raises, 2026-10-19 rule; 2026-10-26): core/page.js's files() also reads the public
// content API's string body and only real anchors, 48 bytes; core/i18n.js's English plural for Settings → AI's token count
// ("1 token"), 61 bytes. Both on every site, measured against a7467254.
const SYLLABUS_DOCS = 48 + 61;
// Glaze Writer (a named raise under the owner's 2026-10-19 approval): defaults.js's enhance.writer (24 bytes) and content.js's
// hook that loads writer/page/writer.js on the draft backup's cue, an Ultra editor on the page or written in (409), on every
// site. The adapter, the frame, its page-world helper and the editor load on demand. Measured against a1399a5d.
// Submit-sheet English plurals add 134 bytes to core/i18n.js, measured against ed70e640. The rest of the writer's counts
// ("1 word", "Reply to 1 classmate", "AI found 1 issue.") add 728, measured against 97a4efc9. Settings → AI's "1 model"
// adds 61, measured against 04ac67ec. The Checks pane's one card per rule counts its paragraphs ("1 paragraph isn't
// double-spaced", "1 paragraph has other line spacing"): 279 bytes of English plurals in core/i18n.js, measured against 115bb240.
// defaults.js's enhance.writerUploads (Open uploads in Writer, 31, cd1afbd3) and content.js's draft finder reading a
// reply's Ultra message-id, so Writer's and the native editor's drafts find their post (27, b3eb58eb). The Documents home's
// count ("1 document"): 70 bytes of English plural in core/i18n.js, measured against ab1da78d. The slides viewer's count
// ("1 slide", slides-kind.js): 61, measured against 53e27f19.
const WRITER = 24 + 409 + 134 + 728 + 61 + 279 + 31 + 27 + 70 + 61;
// Glaze Writer on Canvas (one switch for both sites, the owner's decision of 2026-11-09; a named raise under the owner's
// 2026-10-19 approval): content.js's Writer hook loads writer/page/writer.js on Canvas too, on a drawn Rich Content Editor
// (textarea[data-rich_text], which only Canvas marks) beside the Inbox's field, and says so in its comment. 80 bytes on every
// site, where the shared content.js runs; the adapter, its page-world helper and the frame load on demand. Measured against
// c30b10b9c.
const WRITER_CANVAS = 80;
// Settings → Writer (the brief's ask that every Writer part read one synced `writer` key from defaults.js; a named raise under
// the owner's 2026-10-19 approval): defaults.js's writer group and its group rule, 1089 bytes on every site, where content.js
// reads every GZ_DEFAULTS key (writer/page/writer-quote.js reads writer.compose.quote); core/i18n.js's English plural for its
// "1 paper", 62. Measured against 66c7f370. Settings → Writer → Light page (writer.lightPage, the off switch for a dark
// Look's dark pages): 28 bytes, measured against c8e99a04. Settings → Writer → Full writer (writer.full, the compact
// assignment box's off switch, and its line in the group's comment): 66 bytes, measured against ab37a58d. Settings → Writer →
// Spreadsheets (writer.sheets, the sheet kind's off switch on the Documents page, and its words in the group's comment): 36
// bytes, measured against c773688e. Settings → Writer → PDFs (writer.pdf, the PDF kind's off switch on the Documents page,
// and its words in the group's comment): 63 bytes, measured against 38a8b816. Settings → Writer → Slides (writer.slides, the
// slides kind's off switch on the Documents page, and its words in the group's comment): 79 bytes, measured against 6bf3822b.
const WRITER_SETTINGS = 1089 + 62 + 28 + 66 + 36 + 63 + 79;
// The command palette over a course tab (a fix, under the owner's 2026-10-19 approval): content.js's Ctrl+K hands the key to
// the tab on screen and shares its toggle with that tab's frame, 212 bytes on every site; the hand-off itself loads on demand
// (navigation/page/coursetabs.js). Raise only the excess over each site's budget. Measured against ab37a58d.
const CTAB_PALETTE = { ultra: 209, canvas: 168, moodle: 59 };
// The Looks catalogue (the owner's request, 2026-10-29: saved and gallery Looks show with the rest; a named raise under the
// 2026-10-19 approval): defaults.js keeps a course's saved or gallery Look by id and wears it from the catalogue (401 bytes),
// and content.js reads the catalogue only when a course wears one, and wears the theme for one this device doesn't keep
// (822), on every site. The catalogue itself (looks/looks.js) loads on demand. Measured against 777d9b35. A course wears its own
// Look whole, parts included (looks/page/lookparts.js reads them): content.js asks for them when the course's Look changes (117),
// measured against e359f896.
const LOOK_CATALOG = 401 + 822 + 117;
// Course Looks beside a Glaze 3.x device (the owner's "Fix before shipping", 2026-10-30; a named raise under the 2026-10-19
// approval): defaults.js keeps a course's saved or gallery Look in courseLooks, which 3.x leaves alone, with its sanitize and the
// one resolver every course painter reads (1342), and content.js reads it (9), on every site. Moving old ids over is the
// worker's (looks/looks.js move). Measured against d840dd70.
const COURSE_LOOKS_SYNC = 1342 + 9;
// Blackboard's previews in Glaze's PDF viewer (the owner's 4.0.0 ask, 2026-10-30; a named raise under the 2026-10-19
// approval): content.js keeps Glaze's frame out of PREVIEWS (12), and defaults.js adds enhance.bbPreviews (28), on every
// site. The viewer's loader lives in the already-lazy courses/page/docs.js. Measured against 90d6220d.
const BB_PREVIEWS = 12 + 28;
// The extension's code by feature area (the owner's repo layout, 2026-10-30; a named raise under the 2026-10-19 approval): every
// path each site's first script names (its need() lists, the sheets it links, its comments) is its file's new folder and
// name, nothing else. Measured against 1cec2e64.
const AREA_PATHS = { ultra: 573, canvas: 514, moodle: 395 };
// Canvas's files in Glaze's viewers (the 4.0.1 plan's Canvas entry points; a named raise under the 2026-10-19 approval):
// content.js loads the already-lazy courses/page/docs.js where a Canvas page shows a file preview or links a file (162), on every
// site (one shared file); docs.js loads courses/page/canvasopen.js, which does the rest. Measured against f3e110c2.
const CANVAS_OPEN = 162;
// Glaze's own work on Ultra pages (plan step C, 2026-10-30; a named raise under the 2026-10-19 approval): need() groups a
// feature's files into one worker round trip, a class or style change sweeps its element rather than its subtree, a hidden
// tab's passes wait until it is shown, the startup storage.local reads go in one get, and settings and course-list changes
// apply from their new values. All of it is the passes and loader in the shared content.js (5,545 bytes on every site) and
// Ultra's groups and startup reads in content-ultra.js (521). Measured against a6fa9919.
const ULTRA_PASSES = { ultra: 5545 + 521, canvas: 5545, moodle: 5545 };
// Ultra's course tabs ahead of time (the perf/ultra plan's step 1c, 2026-10-30; a named raise under the 2026-10-19 approval):
// content.js takes a frame named gz-ctab:standby as a course tab's frame (its name test and comment), 16 bytes on every site
// (one shared file); the standby itself lives in the already-lazy navigation/page/coursetabs.js. Measured against a6fa9919.
const CTAB_STANDBY = 16;
// Glaze's bar on Ultra at first paint (perf step 1b; a named raise under the owner's 2026-10-19 approval): navigation/nav.js
// draws the bar as this tab last drew it, inert in its room until navigation/page/navbar.js takes it over, after checking
// it is this tab's, recent, from Ultra and for the same settings and window, with only the bar's own elements, and fills in
// the account's own parts (its name, course tabs, counts) in their kept room once the account is confirmed; content-ultra.js
// asks for it at first paint and drops it with the bar; styled at once from its kept sheet, it is in the first paint. 4,810
// bytes on Ultra only; keeping it loads on demand with the bar.
// Measured against a6fa9919.
const NAV_FIRST_PAINT = { ultra: 4810, canvas: 0, moodle: 0 };
// Instant copies of Ultra's Grades, Courses and Activity (perf step S; a named raise under the owner's 2026-10-19 approval):
// content-ultra.js asks for courses/page/instant.js at first paint on those pages and drops the site's copies on sign-out,
// keeping no more in that page, 1,197 bytes on Ultra; defaults.js's enhance.instant, 54 on every site. The copy itself
// loads on demand. Measured against 3298f6f9.
// Waiting for the settings before loading it (Glaze may be off): 41 more on Ultra, measured at integration.
const INSTANT_COPIES = { ultra: 1197 + 54 + 41, canvas: 54, moodle: 54 };
// Ultra staleness review: keep startup consumers current, expire the due-list memo, preserve Look parts patches,
// and retire the first-paint bar on purge/timeout. Storage and frame lifecycle work remains on demand.
// Measured against b3e26392; shared content.js bytes also apply to Canvas and Moodle.
// Canvas's and Moodle's ten-minute due-list cache: 104 more on every site, against 737a67d0.
const ULTRA_STALENESS = { ultra: 2278 + 104, canvas: 1127 + 104, moodle: 1127 + 104 };
// Layout shifts on a slow laptop (perf neo-shift, 2026-10-31; a named raise under the owner's 2026-10-19 approval): Glaze's
// footer waits for the site's sheet before it joins the page, 350 bytes in the shared content.js (every site); content-ultra.js's
// mutation callback hands the Courses page's panel its place before the frame paints, 36 on Ultra (the placing is on demand).
// Measured against 6300f5fb.
const NO_SHIFT = { ultra: 350 + 36, canvas: 350, moodle: 350 };
// Ultra's clicks answering within a frame (perf step feel-feedback, 2026-10-31; a named raise under the owner's 2026-10-19
// approval): defaults.js's enhance.feedback, its switch, 130 bytes on every site, where content.js reads every GZ_DEFAULTS key.
// The press and the skeleton (navigation/page/feedback.js) load on demand through content/routes.js. Measured against 9e9aac17.
const FEEDBACK = 130;
// A calm cold load (fix/calm-cold-load, 2026-10-31; a named raise under the owner's 2026-10-19 approval): content-ultra.js arms
// its render-blocking early sheets on a school's own Ultra host too once Glaze themed it in this tab (content.js's kept
// first-paint settings, on), so Ultra's grey boot screen never paints before Glaze's sheet hides it: 160 bytes on Ultra, the
// excess over its 3 bytes of headroom. The boot state itself (navigation/page/feedback.js) loads on demand. Measured against c307ae5c.
const COLD_LOAD = { ultra: 160, canvas: 0, moodle: 0 };
// One gate per mutation batch on Ultra (perf/click-feel, 2026-10-31; a named raise under the owner's 2026-10-19 approval):
// content.js collects a batch's added nodes for content-ultra.js's gate, which took one node at a time and re-placed the course
// tabs' strip for each: 61 bytes on every site, 26 more on Ultra. Measured against 11e2a04e.
const GATE_BATCH = { ultra: 61 + 26, canvas: 61, moodle: 61 };
// The opt-in landing waits at Ultra's bare address until Ultra has gone on (a named raise under the owner's 2026-10-19
// approval, 2026-11-01): content-ultra.js's check and its line of why, 166 bytes on Ultra. Measured against 34b6c95ec.
const LANDING_WAIT = { ultra: 166, canvas: 0, moodle: 0 };
// Ask Rime on a school page's load (content.js, owner-approved named allowance, 2026-11-01): one storage read and, with Ask on,
// the worker's count of reminders and watches that fired and its private handoff; the panel loads only when needed.
const RIME_ARRIVE = { ultra: 711, canvas: 595, moodle: 595 };
// A draft behind a handed-in Ultra attempt reads as submitted (a named raise under the owner's 2026-10-19 approval,
// 2026-11-04): core/page.js's submitted() reads the row's other attempt ids, 333 bytes on every site, and content-ultra.js
// leaves drafts out before asking for due-date exceptions, 60 on Ultra. Measured against f552ddd63.
const DRAFT_BEHIND = { ultra: 333 + 60, canvas: 333, moodle: 333 };
// Activity cards in their course's color (a named raise under the owner's 2026-10-19 approval, 2026-11-07): content-ultra.js's
// paintCourses copies a card's slot and course color from its text column to the card, or drops them when Ultra reuses the
// card for a column with none, 635 bytes on Ultra, and content.js clears the card's slot when Glaze goes off, 23 on every
// site. Measured against d8d35427e.
const STREAM_COURSE = { ultra: 635 + 23, canvas: 23, moodle: 23 };
// The pages audit's fixes (a named raise under the owner's 2026-10-19 approval, 2026-11-11): content-ultra.js and content-canvas.js
// write the course list, seen grades and seen content one writer at a time per key (Web Locks, a queue where they are missing),
// content-ultra.js guards its sessionStorage jump and asks the Look's page modules to look at the route each pass: 720 bytes on
// Ultra, 604 on Canvas. Measured against ad0660a31.
const PAGES_FIXES = { ultra: 720, canvas: 604, moodle: 0 };
// First features in one wave (a named raise under the owner's 2026-10-19 approval, 2026-11-29): each site's part names the
// navigation bar's, sidebar's, widgets', To Do's and course tabs' groups and asks for them together once the settings are known
// (Canvas and Moodle before the body), and need() waits for a file already on its way: 1,642 bytes on Ultra, 1,800 on Canvas,
// 893 on Moodle. Measured against 9e43d2f9f.
const FIRST_WAVE = { ultra: 1642, canvas: 1800, moodle: 893 };
// Sliced insertions, deferred route work and sheet settling add 1436 bytes to content.js against 9e43d2f9f.
// Ultra records provisional sheet completion before core startup (66 bytes).
const ROUTE_SCAN = { ultra: 1502, canvas: 1436, moodle: 1436 };
// Thanksgiving's three Looks (a named raise under the owner's 2026-10-19 approval, 2026-11-12): defaults.js gains Harvest Moon,
// Turkey Trot and Hearthside, their scenes' and pointers' names, and keeps October's two as `old` for whoever wears them: 797
// bytes on every site for the first two, 401 for Hearthside. Measured against 23bef0825 and f387cc71e.
const THANKSGIVING = 797 + 401;
// A school's own Ultra host arms its early sheets from a per-origin hint (a named raise to be approved under the owner's 2026-10-19
// allowance; perf/w4-first-paint): defaults.js's hint test and content.js's writes and drops, 339 bytes on every site, less 59 in
// content-ultra.js's gate on Ultra. Measured against 9e43d2f9f.
const FIRST_PAINT_HINT = { ultra: 280, canvas: 339, moodle: 339 };
// An Ultra tab's frame runs its first pass at startup, quiet or not, its course tabs coming with it, and starts them again
// after a recovered load (a named raise under the owner's 2026-10-19 approval; perf/sweep-tabs, perf/sweep-instant): hidden
// before that pass, the standby never said who was signed in nor started its page copies. content.js 69 bytes on every site,
// content-ultra.js 49 more on Ultra. Measured against 14864cd2a.
const FRAME_TABS = { ultra: 118, canvas: 69, moodle: 69 };
// Glaze's own error log (diagnostic reports, a named raise under the owner's 2026-10-19 approval, 2026-12-03): diagnostics/capture.js
// heads every site's first script, so Glaze's own errors and warnings from the first line on are kept for a report; it reads no
// storage and keeps no timer until there is something to keep. 4,627 bytes on every site. Measured against 7c7587422. Feature
// state for a report (GZ_DIAG.state, read only when a report is built) and info entries held until a write: 832 more.
const DIAG_CAPTURE = 4627 + 832;
// Notices for a report (diagnostic reports, a named raise under the owner's 2026-10-19 approval, 2026-12-03): core/i18n.js keeps
// its recent answers' keys so a refusal Glaze shows is logged as its English template (GZ_I18N.notice). 544 bytes on every site.
// Measured against 42d371797.
const DIAG_NOTICES = 544;
// The background in a report (a named raise under the owner's 2026-10-19 approval, 2026-12-06): content.js registers the 'scene'
// snapshot beside the scene code it reads (kind, imports under way, retries, the guard's info); nothing runs until a report is
// built. 292 bytes on every site. Measured against 5bd0eaefa.
const SCENE_DIAG = 292;
// Each site's first script is the manifest's: Ultra's, Canvas's, and MoodleCloud's, which is what background/background.js registers
// for other Moodle hosts: Canvas's without its part.
const entry = (has) => m.content_scripts.find(has).js;
const FIRST_SCRIPT = { ultra: entry((c) => c.js.includes('content/content-ultra.js')), canvas: entry((c) => c.js.includes('content/content-canvas.js')), moodle: entry((c) => c.matches.includes('https://*.moodlecloud.com/*')) };

for (const [site, files] of Object.entries(FIRST_SCRIPT)) {
  test(`the first content script on ${site} stays within its budget`, () => {
    const total = files.reduce((n, f) => n + size(f), 0);
    const baseline = FIRST_SCRIPT_BASELINE[site] + THANKSGIVING + LOOK_PARTS.reduce((n, p) => n + p[site], 0) + CODE_MODS[site] + NAV_LAYOUT_REFRESH + MEDIA_BG[site] + NAVBAR[site] + CANVAS_TABS[site] + HIDE_MODULES[site] + LOAD_AUDIT[site] + DASH_AUDIT[site] + AUDIT_REVIEW[site] + SIDEBAR[site] + SIDEBAR_ACCOUNT[site] + SIDEBAR_UI[site] + SIDEBAR_ULTRA[site] + SIDEBAR_FRAMES[site] + SIDEBAR_SETTINGS[site] + FRESH_DEFAULTS + CONTRAST_ROLES[site] + ULTRA_OFF[site] + EN_US_YEARS + LOOK_OFFER + LMS_CONSENT[site] + LMS_REQUESTS[site] + DOC_PAGES + NAV_KEYS + NAV_FRAME_HIDE[site] + EN_PLURALS + SCENE_RECOVERY + CTAB_ONE_BG + FROSTDEV_LOOK, budget = Math.round(baseline * 1.02) + (site === 'ultra' ? ULTRA_EARLY_ME : 0) + UI_SWAP + VT_GUARD[site] + TOOLBAR_ICON + LOCAL_DEV + STREAM_FIX[site] + NAV_GATE[site] + LOAD_RECOVERY + TABS_AUTO[site] + POINTER_SWITCH + POPUP_CORE + RUBRIC_SETTINGS + SYLLABUS_DOCS + WRITER + WRITER_CANVAS + WRITER_SETTINGS + CTAB_PALETTE[site] + LOOK_CATALOG + COURSE_LOOKS_SYNC + BB_PREVIEWS + CANVAS_OPEN + AREA_PATHS[site] + ULTRA_PASSES[site] + CTAB_STANDBY + NAV_FIRST_PAINT[site] + INSTANT_COPIES[site] + ULTRA_STALENESS[site] + NO_SHIFT[site] + FEEDBACK + GATE_BATCH[site] + COLD_LOAD[site] + LANDING_WAIT[site] + RIME_ARRIVE[site] + DRAFT_BEHIND[site] + STREAM_COURSE[site] + PAGES_FIXES[site] + FIRST_WAVE[site] + ROUTE_SCAN[site] + FIRST_PAINT_HINT[site] + FRAME_TABS[site] + DIAG_CAPTURE + DIAG_NOTICES + SCENE_DIAG;
    assert.ok(total <= budget, `${site}: ${total} bytes in ${files.length} files: over the budget of ${budget} (${baseline} + 2%). Load new code on demand instead, or put what only one site does in its part.`);
  });
}

test('each site loads the shared core and its own part, and no other site\'s', () => {
  const core = FIRST_SCRIPT.moodle;
  assert.equal(core.at(-1), 'content/content.js');
  assert.ok(!core.some((f) => /^content-/.test(f)), 'Moodle has no part');
  assert.deepEqual(FIRST_SCRIPT.ultra, [...core.slice(0, -1), 'navigation/nav.js', 'content/content-ultra.js', 'content/content.js']);
  assert.equal(core[0], 'diagnostics/capture.js');
  assert.deepEqual(FIRST_SCRIPT.canvas, [...core.slice(0, -1), 'content/content-canvas.js', 'content/content.js']);
});

test('the detector that Safari runs on every other https page stays under 2 KB', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'glaze-perf-safari-'));
  try {
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    require('node:child_process').execFileSync('sh', [path.join(__dirname, '../../tools/build/safari-manifest.sh'), path.join(dir, 'manifest.json')]);
    const safari = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    assert.ok(safari.content_scripts.some((c) => c.js.length === 1 && c.js[0] === 'content/detect.js'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(size('content/detect.js') < 2048, `content/detect.js is ${size('content/detect.js')} bytes`);
});

// ---- runtime work, read from the source -------------------------------------------------------------------------
// Every first-party script Glaze ships, at any depth (the area folders, i18n/ and the root), whether it is in the
// first content script, loaded on demand or in the extension's pages. Not the vendored three.js, ProseMirror, OCR engine or Harper, nor the tools,
// tests and app wrappers around the extension, nor the share relay (server/), which runs on a server.
const NOT_SHIPPED = new Set(['scripts', 'test', 'safari', 'store', 'assets', 'dist', 'release', 'node_modules', 'docs', 'server', 'mcp']);
// run_js's engine (vendor/quickjs/quickjs.js, 54 KB, with its 503 KB WebAssembly): loaded by the worker only when run_js
// runs, never by a page (owner's decision, 2026-11-01: one sandbox for all three browsers).
const VENDORED = new Set(['vendor/quickjs/quickjs.js', 'vendor/three.js', 'vendor/pm.js', 'vendor/tesseract/tesseract-core-simd-lstm.js', 'vendor/lottie/lottie_light_canvas.js', 'vendor/harper/index.js', 'vendor/harper/BinaryModule-S5UABkWQ.js', 'vendor/harper/slimBinary.js']); // pdf.js is .mjs, not scanned
// Only what git tracks: releases are packaged from a fresh checkout, so an untracked folder (another project's build) isn't Glaze.
const shipped = (top) => execFileSync('git', ['ls-files', '-z', '--', '*.js'], { cwd: top, encoding: 'utf8' }).split('\0').filter((f) => {
  const parts = f.split('/');
  return f && !parts.some((p) => p.startsWith('.')) && !(parts.length > 1 && NOT_SHIPPED.has(parts[0])) && !VENDORED.has(f)
    && fs.existsSync(path.join(top, f));
});
const CODE = [...shipped(root), ...shipped(path.join(root, '..')).filter((f) => f.startsWith('examples/')).map((f) => `../${f}`)];

// Source without its comments: /* … */ blocks, and // to the end of a line where // starts a comment (not https://).
const executable = (src) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}()])\/\/[^\n]*/gm, '$1');
// Calls of `name`, however written: f(…), f (…), f/* … */(…), f // …⏎(…), f?.(…), f?./* … */(…), obj.f(…), obj['f'](…), split over
// lines. Comments don't count. Each comes back as `name(args)` with its whitespace and comments squeezed out, so an
// allowlist names the exact call. Out of reach: a renamed alias (const si = setInterval) and .call/.apply; review
// catches those.
const calls = (name, src) => {
  const out = [];
  const head = new RegExp(`(?:(?<![\\w$])${name}|\\[\\s*(['"\`])${name}\\1\\s*\\])\\s*(?:(?:\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)\\s*)*(?:\\?\\.\\s*(?:(?:\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)\\s*)*)?\\(`, 'g');
  for (const hit of src.matchAll(head)) {
    const before = src.slice(0, hit.index);
    const line = before.slice(before.lastIndexOf('\n') + 1);
    if (/(^|[\s;{}()])\/\//.test(line) || /^\s*\*/.test(line)) continue; // a line comment, or inside a /** block's lines
    if (before.search(/(^|\s)\/\*(?![\s\S]*\*\/)/) !== -1) continue; // inside an unclosed /* block
    let depth = 0, j = hit.index + hit[0].length - 1;
    for (; j < src.length; j++) { if (src[j] === '(') depth++; else if (src[j] === ')' && --depth === 0) break; }
    const args = executable(src.slice(hit.index + hit[0].length, j)).replace(/\s+/g, ' ').trim();
    out.push({ call: `${name}(${args})`, args, at: before.split('\n').length });
  }
  return out;
};
const found = (names, keep = () => true) => CODE.flatMap((file) => {
  const src = read(file);
  return names.flatMap((n) => calls(n, src)).filter(keep).map((c) => ({ file, ...c }));
});
const lastArg = (args) => {
  let depth = 0, cut = 0;
  for (let i = 0; i < args.length; i++) {
    if ('([{'.includes(args[i])) depth++;
    else if (')]}'.includes(args[i])) depth--;
    else if (args[i] === ',' && depth === 0) cut = i + 1;
  }
  return args.slice(cut).trim();
};
// Each reviewed call by file and exact text, with how many times it appears: one more of the same, or one fewer, fails.
const review = (list, seen, what) => {
  const count = new Map();
  for (const c of seen) count.set(`${c.file} ${c.call}`, (count.get(`${c.file} ${c.call}`) || 0) + 1);
  const want = new Map(list.map(([file, call, n]) => [`${file} ${call}`, n]));
  for (const c of seen) {
    const k = `${c.file} ${c.call}`;
    assert.ok(want.has(k), `${c.file}:${c.at} ${c.call}\n  ${what}`);
  }
  for (const [k, n] of want) assert.equal(count.get(k) || 0, n, `${k}: reviewed as ${n} call(s), found ${count.get(k) || 0}; update the list with the change`);
};

// Timers that fire faster than once a minute, each reviewed: bounded in time, and the clear that ends it must stay.
const FAST_INTERVALS = [
  // Download all: a 15 s keep-alive to the service worker only while a zip streams; cleared when its port closes.
  ['courses/page/download.js', "setInterval(() => { if (!closed) post({ type: 'ping' }); }, 15000)", 1, /\bclearInterval\s*\(\s*ping\s*\)/],
  // Agent access in Safari: a 20 s keep-alive to the Glaze app only while the link is live (connecting, connected or
  // retrying); cleared when it goes off or waits for a trigger. Never on Chrome or Firefox.
  ['agents/agent-link.js', 'setInterval(beat, 20000)', 1, /\bclearInterval\s*\(\s*keep\s*\)/],
  // Google Drive's files: a 15 s keep-alive to the service worker only while a page's open or save is under way (a 50 MB
  // upload outlasts the worker's 30 s idle stop); cleared when the request ends or its port closes.
  ['documents/drive.js', 'setInterval(beat, 15000)', 1, /\bclearInterval\s*\(\s*ping\s*\)/],
  // Sync to Google Drive's transfers: a 25 s extension call (Chrome's and Firefox's idle stop is 30 s) only while the run's
  // last step sends or brings a file larger than one request; cleared when it ends. Never on Safari.
  ['background/background.js', 'setInterval(ping, 25000)', 1, /\bclearInterval\s*\(\s*beat\s*\)/],
  // Writer in Canvas's Inbox: React sets the field's value (the signature) and disables it (translating) without an event,
  // so its value is compared twice a second, only while Writer holds that field; cleared when Writer lets it go.
  ['writer/writer-canvas.js', 'setInterval(() => { if (ed.value !== last || ed.disabled !== off) { last = ed.value; off = ed.disabled; fn(); } }, 500)', 1, /\bclearInterval\s*\(\s*look\s*\)/],
];

test('no setInterval fires faster than once a minute unless it is reviewed, and its clear is still there', () => {
  const fast = found(['setInterval'], (c) => {
    const delay = lastArg(c.args);
    return !(/^[\d_\s*]+$/.test(delay) && delay.split('*').reduce((n, x) => n * Number(x.replace(/_/g, '')), 1) >= 60000);
  });
  review(FAST_INTERVALS, fast, 'fires under a minute (or its delay is not a literal). Use a timeout to the next event, or add it to FAST_INTERVALS with why it is bounded.');
  for (const [file, call, , clear] of FAST_INTERVALS) assert.match(executable(read(file)), clear, `${file}: the clear that bounds ${call} is gone (a comment doesn't count)`);
});

// PDF form autosave is an event-driven debounce, never polling: one timer, replaced on input and cleared on save/leave.
const PDF_TIMEOUTS = [
  ['documents/pdf/pdf-kind.js', 'setTimeout(flush, 1000)', 1, /clearTimeout\(timer\)/],
  // A Blackboard preview's first page: 20 s for it to draw before the page keeps Blackboard's frame; once per viewer.
  ['documents/pdf/pdf-kind.js', 'setTimeout(r, 20000, false)', 1, /clearTimeout\(drawTimer\)/],
];
test('PDF timeouts under a minute are reviewed and retain their clear', () => {
  const fast = calls('setTimeout', read('documents/pdf/pdf-kind.js')).filter((c) => {
    const delay = Number(lastArg(c.args));
    return !Number.isFinite(delay) || delay < 60000;
  }).map((c) => ({ file: 'documents/pdf/pdf-kind.js', ...c }));
  review(PDF_TIMEOUTS, fast, 'PDF timeouts must be bounded and reviewed.');
  for (const [file, call, , clear] of PDF_TIMEOUTS) assert.match(executable(read(file)), clear, `${call}: its clear is gone`);
});

// Reading styles or every element: each site is bounded (one element, its ancestors, or the documented first pass).
const STYLE_READS = [
  ['ai/page/current-view.js', 'getComputedStyle(el)', 1], // One instruction root per Ask turn: at most 64 ancestors and 256 nodes; cached styles exclude hidden text.
  ['core/page/widgets.js', 'getComputedStyle(x.el)', 1], // only the requested tile, once per palette command, before deciding whether it can take focus
  ['diagnostics/page.js', "querySelectorAll('*')", 1], // Only when the student reviews a problem report in Settings: injected then, once per frame, never part of a page's life.
  ['diagnostics/page.js', "getElementsByTagName('*')", 1], // The same report's element count: a live collection's length, read once per frame then.
  ['navigation/nav.js', "querySelectorAll('*')", 1], // Only the parsed copy of Glaze's own bar, once at first paint, inside a template, not the page.
  ['writer/writer-ultra.js', "querySelectorAll('*')", 1], // Only the recognized Quill body at takeover or after a foreign edit; mounted boxes are skipped on observer passes.
  ['courses/page/rubric.js', 'getComputedStyle(a.box)', 1], // One recognized rubric section's padding and font per layout pass; no descendant sweep.
  ['writer/page/writer.js', 'getComputedStyle(html)', 1], // The root's Look tokens, when a Writer box opens or <html>'s Look attributes change.
  ['courses/page/bbpreview.js', 'getComputedStyle(html)', 1], // The root's Look tokens, once as Glaze's viewer opens for a Blackboard preview.
  ['courses/page/canvasopen.js', 'getComputedStyle(html)', 1], // The root's Look tokens, once as Glaze's viewer opens for a Canvas file.
  ['courses/page/rce-ink.js', 'getComputedStyle(probe)', 1], // One hidden probe in the head, five palette colours, only when <html>'s palette values change while an editor is open.
  ['navigation/page/sticky-fold.js', 'getComputedStyle(parent)', 1], // A sticky band's parent's overflow, once per band and kept with its place until a resize.
  ['writer/writer-paginate.js', 'getComputedStyle(view.dom)', 1], // One editor root per batched layout pass: its fractional width gives the exact zoom without a descendant sweep.
  ['settings/editor.js', 'getComputedStyle(doc.documentElement)', 1], // One root direction read per category keypress, never on scroll or an LMS page.
  ['looks/scene-host.js', 'getComputedStyle(c)', 1], // only direct siblings of the course/routed shell, when deciding whether it covers visible content
  ['navigation/page/coursemenu.js', 'getComputedStyle(g)', 1], // WP-N2: only the focused roving group, once per horizontal arrow key
  ['navigation/page/navbar.js', 'getComputedStyle(e)', 1], // WP-N2: only the old opener and same-id bar copies, on panel close/reposition
  ['courses/page/docreview.js', 'getComputedStyle(el)', 1], // only the viewer's ancestors on entry and while focused; reject fixed-position traps

  ['mods/page/mods.js', 'getComputedStyle(x.canvas)', 1], // one mounted mod canvas per slot while checking whether its Worker should pause
  ['navigation/page/coursetabs.js', 'getComputedStyle(root)', 1], // frame startup while only the parent's first-paint navbar CSS is available
  ['navigation/page/navbar-canvas.js', 'getComputedStyle(el)', 1], // school logo background, one header mark per replacement
  ['navigation/page/sidebar.js', 'getComputedStyle(html())', 1], // the root's navigation offsets in a batched sidebar layout pass
  ['navigation/page/sidebar.js', 'getComputedStyle(x)', 1], // only the drawer's focusable controls, on Tab or a focus escape
  ['navigation/page/sidebar.js', 'getComputedStyle(node)', 1], // one exact overview or Rubric and at most 30 ancestors at projection start; Rubric overflow checks stop at 400 descendants
  // Four bounded sites: known course tool panels, known header ancestors (hidden routes), the native discussion host's
  // ancestors up to its nearest scroller, and active Ultra peeks/backdrops plus the three sidebar controls' ancestors
  // only while a peek is visible (batched once per frame). No descendant or whole-page style sweep.
  ['navigation/page/sidebar.js', 'getComputedStyle(p)', 4],
  ['navigation/page/sidebar.js', 'getComputedStyle(m)', 1], // Ultra: the page's one content element's start padding (Glaze's bar), when the sidebar is laid out
  ['navigation/page/sidebar.js', 'getComputedStyle(el)', 1], // Ultra: a course outline's one Details & Actions block, its own margin, once a visit when it is held
  ['navigation/page/sidebar.js', 'getComputedStyle(panel.grid)', 1], // one verified assessment overview grid, to identify Ultra's current native sidebar shell
  ['core/page/widgets.js', 'getComputedStyle(html)', 1], // the root's two room variables for Glaze's bar, when floating tiles are placed
  ['documents/pdf/pdf-kind.js', 'getComputedStyle(pagesEl)', 1], // the PDF viewer's pages box, its top padding: once when Whole page is chosen or its room resizes
  ['documents/pdf/pdf-kind.js', 'getComputedStyle(pv.div)', 1], // the current page's margin and borders, with the read above
  // WP-T2: only where a Look's colour rule meets Glaze settings: the root's palette, Glaze's item, and that part's ancestors
  // up to the first solid background.
  ['looks/page/rules.js', 'getComputedStyle(el)', 1],
  ['documents/sheets/sheet-grid.js', 'getComputedStyle(gridEl)', 1],
  ['courses/page/instant.js', 'getComputedStyle(m)', 1], // Ultra's one main area's padding, to lay an instant copy over it, only while a copy shows // the spreadsheet grid's font, once as it mounts, for fitting a column to its text on a canvas
  ['navigation/page/feedback.js', 'getComputedStyle(m)', 1], // The one area a loading page's skeleton lies over, its padding, once a frame only while the skeleton shows.

  // The long-tail sweep (content.js, "long tail"): the first pass reads every element once, capped at MAX_FULL; later
  // passes only the subtrees the mutation observer reports. Its own colour reads, and an InstUI icon's.
  ['content/content.js', "querySelectorAll('*')", 2],
  ['content/content.js', 'getComputedStyle(e)', 2],
  // A class or style change's own subtree (attributeRoots): only one under 64 elements is swept with it; the live list is
  // indexed at 64, so a big container stops counting there.
  ['content/content.js', "getElementsByTagName('*')", 1],
  ['content/content.js', 'getComputedStyle(p)', 1], // a highlight's fill above an element
  ['content/content-ultra.js', 'getComputedStyle(p)', 1], // a course slot's probe
  ['courses/page/docs.js', 'getComputedStyle(p)', 1], // the scroller above the document in focus mode
  ['writer/page/writer.js', 'getComputedStyle(e)', 1], // the scroller above an assignment's Writer frame, once per Full writer switch
  ['pet/page/petworld.js', 'getComputedStyle(n)', 1], // at most 30 ancestors when a pet/toy acquires a content anchor; never in the scroll handler
  ['pet/page/petworld.js', 'getComputedStyle(e)', 1], // only matching panel roots with layout boxes, while the pet is wandering
  ['navigation/page/place.js', 'getComputedStyle(p)', 1], // the scroller above a course's outline or Modules list
  ['courses/page/announce-read.js', 'getComputedStyle(p)', 1], // the scroller above Ultra's Announcements list, once per read-circle click or Mark all as read
  ['navigation/page/coursetabs.js', 'getComputedStyle(p)', 2], // the scroller above the course tabs, once a tab switch lands; Course Content's scroller, the ancestors of its outline only, once a fresh outline swaps in
  ['navigation/page/coursetabs.js', 'getComputedStyle(list)', 1], // the tab strip's direction, once per arrow key
  ['settings/editor-visual.js', 'getComputedStyle(e.currentTarget)', 1], // one theme grid's direction per navigation key; never on an LMS page or a timer
  // A course tab's sketch (navigation/coursetabs.js sketch): off-screen subtrees stop at their outer box, without reading their
  // styles; visible content is never lost to an element-count cap. Captures run at most each 0.6 s, each 15 s per page.
  ['navigation/coursetabs.js', 'getComputedStyle(el)', 1],
  ['planner/page/insights.js', 'getComputedStyle(box)', 1], // Insights' dialog, once per saved picture, for its colors
  ['content/content.js', 'getComputedStyle(document.documentElement)', 1], // the palette's ink, once per highlighted element
  // One element, on its first hover or focus; one element under the pointer, to see if its text is cut short.
  ['content/content.js', 'getComputedStyle(el)', 2],
  // WP-V2 (core/motion.js): the root's motion knobs, once per flip/exit/enter/pop/swap call; the one element an exit fades
  // (its opacity to start from); a ghost's container, once per element that left a flip; and the subtree of that ghost,
  // a detached copy of one removed item, swept once to strip its ids and actions before it is shown.
  ['core/motion.js', 'getComputedStyle(document.documentElement)', 1],
  ['core/motion.js', 'getComputedStyle(el)', 1],
  ['core/motion.js', 'getComputedStyle(container)', 1],
  ['core/motion.js', "querySelectorAll('*')", 1],
  // Pearson: each named native icon button once when mounted, to retain its CDN glyph artwork;
  // one content panel to leave externally rendered questions in their native layout. No element sweep.
  ['content/pearson.js', 'getComputedStyle(node)', 1],
  ['content/pearson.js', 'getComputedStyle(content)', 1],
  ['courses/page/pearson-embed.js', 'getComputedStyle(document.documentElement)', 1], // one active Look token read at mount and root appearance changes; no style read in scroll/sizing
  ['pearson/adapter.js', 'getComputedStyle(document.documentElement)', 1], // one appearance snapshot on composer open or settings change
  ['pearson/adapter.js', 'getComputedStyle(original)', 2], // two display checks per changed native formula in the bounded homework scan; preserve hidden content and fall back if native CSS cannot be hidden
];

test('no new whole-page style reads or element sweeps beyond the reviewed ones', () => {
  const sweeps = found(['getComputedStyle', 'querySelectorAll', 'getElementsByTagName'], (c) => !/^(querySelectorAll|getElementsByTagName)/.test(c.call) || /^(['"`])\*\1$/.test(c.args));
  review(STYLE_READS, sweeps, 'reads computed styles or every element. Keep it to one element or its ancestors and add it to STYLE_READS with why it is bounded; dark-mode gaps it would fix belong in canvas.css.');
});

test('the scans read only the files git tracks: an untracked folder in the checkout is not Glaze', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-perf-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    for (const [f, src] of [['content/content.js', ''], ['features/a.js', ''], ['promo/build/621.bundle.js', 'setInterval(tick, 10)'], ['features/draft.js', '']]) {
      fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), src);
    }
    git('init', '-q');
    git('add', 'content/content.js', 'features/a.js');
    assert.deepEqual(shipped(dir).sort(), ['content/content.js', 'features/a.js']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the scans see the code they are meant to', () => {
  assert.ok(CODE.includes('content/content.js') && CODE.includes('content/content-ultra.js') && CODE.includes('content/content-canvas.js') && CODE.includes('background/background.js') && CODE.includes('i18n/de.js') && !CODE.includes('vendor/three.js'));
  assert.ok(!CODE.some((f) => f.startsWith('scripts/') || f.startsWith('test/') || f.startsWith('safari/')));
  // The forms a change might use, each caught.
  const forms = ['setInterval(f, 10)', 'setInterval (f, 10)', 'setInterval/* x */(f, 10)', 'window.setInterval(f, 10)', "window['setInterval'](f, 10)",
    'globalThis[ "setInterval" ](f, 10)', 'setInterval(\n  f,\n  10\n)', 'setInterval // why\n(f, 10)', 'globalThis.setInterval?.(f, 10)',
    "window['setInterval']?.(f, 10)", 'setInterval?.\n(f, 10)', 'globalThis.setInterval?. /* why */ (f, 10)'];
  for (const f of forms) assert.deepEqual(calls('setInterval', f).map((c) => c.call), ['setInterval(f, 10)'], f);
  for (const f of ['// setInterval(f, 10)', '/* setInterval(f, 10) */', 'mySetInterval(f, 10)', 'setIntervalX(f, 10)']) assert.deepEqual(calls('setInterval', f), [], f);
  assert.deepEqual(calls('getComputedStyle', 'x = getComputedStyle\n(el).color').map((c) => c.call), ['getComputedStyle(el)']);
  assert.deepEqual(calls('getComputedStyle', 'x = el && getComputedStyle?.(el)').map((c) => c.call), ['getComputedStyle(el)']);
  // A clear that is only a comment doesn't bound anything.
  const clear = FAST_INTERVALS[0][3];
  assert.match(executable('if (closed) { clearInterval(ping); }'), clear);
  for (const gone of ['/* clearInterval(ping); */ closed = true;', '// clearInterval(ping);\nclosed = true;', '/*\n * clearInterval(ping)\n */']) assert.doesNotMatch(executable(gone), clear, gone);
});

// ---- :has() on Ultra ----------------------------------------------------------------------------------------------
// Chrome flags every element a :has() is tried on, and checks the flagged ancestors of anything that changes whose
// features appear inside any :has() (a class test there: every class Ultra changes); a flagged ancestor holding a :has()
// before a combinator restyles its descendants by one invalidation set shared by all such rules. A :has() tried on any
// element (body's, or a bare div's) before a combinator, with a class test in some :has(), made every MUI ripple restyle
// the whole page (measured: 95 ms of style per press on a 9,400-element outline; 0.2 ms without those rules). Ultra's sheets:
// no class tests or descendant `*` in a :has(), and a :has() before a combinator sits on a class, id or attribute, or a tag
// that is not a page container.
const ULTRA_SHEETS = ['navigation/page/coursetabs.css', 'content/theme.css', 'content/extras.css', 'content/motion.css', 'core/page/apps.css', 'looks/page/surfaces.css', 'looks/page/rules.css', 'navigation/page/navlayout.css', 'navigation/page/sidebar.css'];
// The containers a page is built of: flagged, one may hold the whole page.
const BROAD = new Set(['', '*', 'html', 'body', 'div', 'span', 'section', 'main']);
const hasRules = (css) => {
  css = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  for (let i = css.indexOf(':has('); i !== -1; i = css.indexOf(':has(', i + 5)) {
    let depth = 0, j = i + 4;
    for (; j < css.length; j++) { if (css[j] === '(') depth++; else if (css[j] === ')' && --depth === 0) break; }
    const arg = css.slice(i + 5, j).trim();
    // The compound it is on: back to the last combinator outside parentheses.
    let k = i - 1;
    for (depth = 0; k >= 0; k--) { const c = css[k]; if (c === ')') depth++; else if (c === '(') { if (!depth) break; depth--; } else if (!depth && /[\s>+~,{}]/.test(c)) break; }
    const compound = css.slice(k + 1, i);
    // Before a combinator: what follows it in the same complex selector (up to a comma, a brace or the parenthesis around it).
    let m = j + 1, rest = '';
    for (depth = 0; m < css.length; m++) { const c = css[m]; if (c === '(') depth++; else if (c === ')') { if (!depth) break; depth--; } else if (!depth && /[,{]/.test(c)) break; rest += depth ? '' : c; }
    const line = css.slice(0, i).split('\n').length;
    out.push({ arg, compound, nonSubject: /^\s*[>+~]|\s\S/.test(rest.replace(/::?[\w-]+(\([^)]*\))?/g, '').trimEnd()), line });
  }
  return out;
};
test('Ultra\'s :has() rules keep a small change from restyling the whole page', () => {
  for (const f of ULTRA_SHEETS) for (const h of hasRules(read(f))) {
    // A class test down a child chain (`> x > y[class*=…]`) is checked a fixed number of levels up: no walk up the page.
    const parts = h.arg.split(/,(?![^(]*\))/).map((x) => x.trim()).filter((x) => /\[class\s*[*^$~|]?=/.test(x) && !/^>\s*[^\s>+~]+(\s*>\s*[^\s>+~]+)*$/.test(x));
    assert.ok(!parts.length, `${f}:${h.line} :has(${h.arg}): a class test inside :has() makes every class change check it`);
    assert.ok(!/(^|[\s(,])\*(?=[\s),]|$)/.test(h.arg.replace(/^>\s*\*$/, '')), `${f}:${h.line} :has(${h.arg}): a descendant * makes every added node check it; :has(> *) only checks its parent`);
    if (!h.nonSubject) continue;
    const anchor = h.compound.replace(/:(is|where|not)\([^)]*\)/g, '');
    assert.ok(/[.#[]/.test(anchor) || !BROAD.has(anchor.trim().toLowerCase()), `${f}:${h.line} ${h.compound}:has(${h.arg}) before a combinator is tried on every ${anchor.trim() || 'element'}`);
  }
});

// ---- Rules Chrome tries on every element ------------------------------------------------------------------------------
// Chrome files each selector of a rule under the id, class, tag or attribute of its rightmost compound and tries it only on
// elements that have one; a compound whose only key is a multi-argument :is()/:where() (or `[class*=…]`, which every
// classed element has) is tried on every element each style pass, and a compound left of a descendant or child combinator
// with no key gives Chrome's ancestor filter nothing, so each candidate walks the page up. 270 such rules made a course open
// cost 67 ms of style on the Neo profile (perf/css-cost, 2026-10-31). Write one selector per argument instead:
//   `X :is(.a, .b)` → `X .a, X .b`;  `X :where(.a, .b)` → `X :where(.a), X :where(.b)`;  and when the arguments' specificities
//   differ, a lower one is raised to the list's by its shortest top argument: `:is(.c, a.b)` → `:where(.c):is(.c, a.b), a.b`.
// sidebar.css is counted, not yet rewritten.
const SPLIT_LEFT = { 'navigation/page/sidebar.css': 15 };
// What remains tried on every element once split (`*`, `[class*=…]`, :not(), pseudo-elements …), and the rules with a
// [class*=…] or a :has() in those sheets: the counts may fall, never rise.
// HAS_MAX 141 (2026-11-11): a test question with an open dropdown drops its glass (theme.css), the one way its list isn't caught
// under the next question; keyed on .assessment-question, so only a test's few cards are tried.
const UNKEYED_MAX = 190, CLASS_STAR_MAX = 162, HAS_MAX = 141;
// A CSS escape can include six hex digits and a terminating whitespace character, all part of one identifier.
const escapeEnd = (text, at) => {
  let j = at + 1;
  if (!/[0-9a-f]/i.test(text[j] || '')) return Math.min(text.length, j + 1);
  const start = j;
  while (j - start < 6 && /[0-9a-f]/i.test(text[j] || '')) j++;
  if (text[j] === '\r' && text[j + 1] === '\n') return j + 2;
  return j + (/[\t\n\f\r ]/.test(text[j] || '') ? 1 : 0);
};
const identEnd = (text, at) => {
  while (at < text.length) {
    if (text[at] === '\\') at = escapeEnd(text, at);
    else if (/[\w-]/.test(text[at]) || text.charCodeAt(at) >= 128) at++;
    else break;
  }
  return at;
};
const unescapeCss = (text) => text.replace(/\\([0-9a-f]{1,6})(?:\r\n|[\t\n\f\r ])?|\\([\s\S])/gi, (_, hex, c) => {
  const n = parseInt(hex, 16);
  return hex ? String.fromCodePoint(!n || n > 0x10ffff || n >= 0xd800 && n <= 0xdfff ? 0xfffd : n) : c;
});
const cssName = (text) => unescapeCss(text).toLowerCase();
const closeCss = (text, at) => {
  const stack = []; let q = null;
  for (let j = at; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') { j = escapeEnd(text, j) - 1; continue; }
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if ('([{'.includes(c)) stack.push({ '(': ')', '[': ']', '{': '}' }[c]);
    else if (c === stack.at(-1)) { stack.pop(); if (!stack.length) return j; }
  }
  return text.length;
};
const cssRules = (css) => {
  // Comment markers inside strings or escaped identifiers are data.
  let clean = '', quote = null;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\\') { const end = escapeEnd(css, i); clean += css.slice(i, end); i = end - 1; continue; }
    if (quote) { clean += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '/' && css[i + 1] === '*') { const end = css.indexOf('*/', i + 2); i = end < 0 ? css.length : end + 1; continue; }
    clean += c;
  }
  css = clean;
  const out = [];
  const walk = (from, to) => {
    let start = from, q = null, depth = 0;
    for (let i = from; i < to; i++) {
      const c = css[i];
      if (c === '\\') { i = escapeEnd(css, i) - 1; continue; }
      if (q) { if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '(' || c === '[') { depth++; continue; }
      if (c === ')' || c === ']') { depth--; continue; }
      if (depth) continue;
      if (c === ';' || c === '}') { start = i + 1; continue; }
      if (c !== '{') continue;
      const prelude = css.slice(start, i).trim(), end = closeCss(css, i);
      // Grouping at-rules hold rules; the rest (@keyframes, @font-face …) hold none. A rule's own nested rules stay out.
      if (prelude[0] === '@') { if (/^@(media|supports|layer|container|scope|starting-style|document)\b/i.test(prelude)) walk(i + 1, end); }
      else out.push(prelude);
      i = end; start = end + 1;
    }
  };
  walk(0, css.length);
  return out;
};
const depth0 = (text, at) => {
  const cuts = []; let depth = 0, q = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i = escapeEnd(text, i) - 1; continue; }
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c; else if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--; else if (!depth && at(c)) cuts.push(i);
  }
  return cuts;
};
const selectorList = (text) => { const parts = []; let s = 0; for (const i of depth0(text, (c) => c === ',')) { parts.push(text.slice(s, i).trim()); s = i + 1; } parts.push(text.slice(s).trim()); return parts; };
// [{ comb, text }] for each compound of a complex selector.
const compoundsOf = (sel) => {
  const t = sel.trim(), out = []; let start = 0, comb = '';
  const cuts = depth0(t, (c) => /[\s>+~]/.test(c));
  for (let k = 0; k < cuts.length; k++) {
    if (cuts[k] < start) continue;
    let j = cuts[k]; while (j < t.length && /[\s>+~]/.test(t[j])) j++;
    out.push({ comb, text: t.slice(start, cuts[k]) }); comb = t.slice(cuts[k], j).trim() || ' '; start = j;
  }
  out.push({ comb, text: t.slice(start) });
  return out.filter((p) => p.text);
};
// The simple selectors of a compound outside parentheses: kind, name, argument.
const simplesOf = (comp) => {
  const out = []; let i = 0;
  const ident = (j) => identEnd(comp, j);
  while (i < comp.length) {
    const c = comp[i];
    if (c === '*') { out.push({ kind: '*' }); i++; } else if (c === '.' || c === '#') {
      const end = ident(i + 1); out.push({ kind: c, name: unescapeCss(comp.slice(i + 1, end)) }); i = end;
    } else if (c === '[') {
      const end = closeCss(comp, i); let at = i + 1;
      while (/\s/.test(comp[at] || '')) at++;
      let j = comp[at] === '*' ? at + 1 : ident(at);
      if (comp[j] === '|' && comp[j + 1] !== '=') { at = j + 1; j = ident(at); }
      const op = /^[~|^$*]?=/.exec(comp.slice(j, end).trim())?.[0] || '';
      out.push({ kind: '[', name: cssName(comp.slice(at, j)), op }); i = end + 1;
    } else if (c === ':') {
      const element = comp[i + 1] === ':', j = ident(i + (element ? 2 : 1)), name = cssName(comp.slice(i + (element ? 2 : 1), j));
      if (comp[j] === '(') { const k = closeCss(comp, j); out.push({ kind: element ? '::' : ':', name, arg: comp.slice(j + 1, k) }); i = k + 1; } else { out.push({ kind: element ? '::' : ':', name }); i = j; }
    } else if (/[\w-]|\\/.test(c) || comp.charCodeAt(i) >= 128) {
      const end = ident(i); out.push({ kind: 'tag', name: cssName(comp.slice(i, end)) }); i = end;
    } else i++;
  }
  return out;
};
const lastOf = (sel) => compoundsOf(sel).at(-1)?.text || '';
const oneArg = (s) => (s.name === 'is' || s.name === 'where') && s.arg != null && selectorList(s.arg).length === 1;
// Filed by Chrome: an id, class, tag or attribute (`class` only by name), or a one-argument :is()/:where() it files.
const keyedComp = (comp) => simplesOf(comp).some((s) => ['#', '.', 'tag'].includes(s.kind) || (s.kind === '[' && !(s.name === 'class' && s.op)) || (oneArg(s) && keyedComp(lastOf(s.arg))));
// What the ancestor filter takes from a compound: the same, `class` attributes aside.
const hashedComp = (comp) => simplesOf(comp).some((s) => ['#', '.', 'tag'].includes(s.kind) || (s.kind === '[' && s.name !== 'class') || (oneArg(s) && hashedComp(lastOf(s.arg))));
// Only the padding idiom :where(x):is(x, pad) suppresses a list; an unrelated, unkeyed :where() does not file it.
const listedKeys = (comp) => {
  const ss = simplesOf(comp);
  return ss.some((s) => {
    if (!['is', 'where'].includes(s.name) || s.arg == null) return false;
    const args = selectorList(s.arg);
    return args.length > 1 && args.some((a) => keyedComp(lastOf(a))) && !ss.some((w) => w.name === 'where' && oneArg(w) && args.includes(w.arg.trim()));
  });
};
// A selector that could be split: its rightmost compound unkeyed but listing keyed arguments, or (its rightmost unkeyed) the
// compound before a descendant or child combinator with no key of its own but a list of keyed ones.
const splittable = (sel) => {
  const parts = compoundsOf(sel), last = parts.at(-1);
  if (!last || keyedComp(last.text)) return false;
  if (listedKeys(last.text)) return true;
  const before = parts.at(-2);
  return !!before && /^>?$/.test(last.comb.trim()) && !hashedComp(before.text) && listedKeys(before.text);
};
const ultraSelectors = (f) => cssRules(read(f)).filter((s) => !s.includes('&')).flatMap(selectorList);
test('Ultra\'s sheets file every rule they can: no list in a rule\'s rightmost part that one selector per entry would avoid', () => {
  for (const f of ULTRA_SHEETS) {
    const left = ultraSelectors(f).filter(splittable);
    assert.ok(left.length <= (SPLIT_LEFT[f] || 0), `${f}: ${left.length - (SPLIT_LEFT[f] || 0)} more selectors Chrome tries on every element (one selector per argument files them):\n${left.slice(0, 5).join('\n')}`);
  }
});
test('Ultra\'s sheets: rules tried on every element, [class*=…] and :has() only fall', () => {
  const all = ULTRA_SHEETS.flatMap(ultraSelectors), rules = ULTRA_SHEETS.flatMap((f) => cssRules(read(f)));
  const unkeyed = all.filter((s) => !keyedComp(lastOf(s))).length, classStar = rules.filter((r) => /\[class\s*\*=/.test(r)).length, has = rules.filter((r) => r.includes(':has(')).length;
  assert.ok(unkeyed <= UNKEYED_MAX, `${unkeyed} selectors tried on every element (was ${UNKEYED_MAX}): give each a class, id, tag or attribute in its rightmost part`);
  assert.ok(classStar <= CLASS_STAR_MAX, `${classStar} rules with a [class*=…] (was ${CLASS_STAR_MAX}): every classed element checks one`);
  assert.ok(has <= HAS_MAX, `${has} rules with a :has() (was ${HAS_MAX})`);
  if (unkeyed < UNKEYED_MAX || classStar < CLASS_STAR_MAX || has < HAS_MAX) console.log(`perf-budget: lower UNKEYED_MAX to ${unkeyed}, CLASS_STAR_MAX to ${classStar}, HAS_MAX to ${has}`);
});

// ---- Ancestor tests the filter can't drop ------------------------------------------------------------------------------
// Chrome and WebKit drop a rule early when an id, class, tag or attribute of an ancestor compound isn't above the element; a
// multi-argument :is() there, or a `:where(x *)` holding the subject, gives them nothing, so every element the subject fits
// (any element, or a common tag) walks the page up for it. `#site-wrap :where(bb-ui-username *)` cost ~5 ms of each Ultra
// recalc in Chrome (perf audit, 2026-11-28). Give the list a key its arguments share (`:where(nav):is(nav#a, nav.b)`), one
// selector per argument, or put independent ancestor tests on the subject (`:where(x) :is(#site-wrap *)`).
// #site-wrap, #application, html and body are on every path.
// Canvas includes the overlay rule rooted at body:has(...). Only body can enter the ancestor filter there.
const ANCESTOR_WALK_MAX = { ultra: 55, canvas: 47 };
// Singleton :is() and :where() expose the same key as their subject compound.
const filterKeys = (comp) => simplesOf(comp).flatMap((s) => oneArg(s) ? filterKeys(lastOf(s.arg)) : [s]);
const pathRoot = (s) => s.kind === 'tag' && ['html', 'body'].includes(s.name)
  || s.kind === '#' && ['site-wrap', 'application'].includes(s.name) || s.kind === ':' && s.name === 'root';
const selectiveAncestor = (comp) => {
  const keys = filterKeys(comp), root = keys.some(pathRoot);
  return keys.some((s) => ['.', '#', 'tag'].includes(s.kind) && !pathRoot(s) || s.kind === '[' && s.name !== 'class' && !root);
};
const walksUp = (sel) => {
  const parts = compoundsOf(sel), last = parts.at(-1)?.text || '';
  const own = (c) => simplesOf(c).some((s) => ['#', '.', '['].includes(s.kind) || (oneArg(s) && own(lastOf(s.arg))));
  if (own(last)) return false;
  const listed = parts.slice(0, -1).some((p, i) => parts[i + 1].comb === ' ' && !hashedComp(p.text) && listedKeys(p.text));
  const inner = !hashedComp(last) && simplesOf(last).some((s) => ['is', 'where'].includes(s.name) && s.arg != null && selectorList(s.arg).some((a) => compoundsOf(a).length > 1));
  const filtered = parts.slice(0, -1).some((p, i) => [' ', '>'].includes(parts[i + 1].comb) && selectiveAncestor(p.text));
  return (listed || inner) && !filtered;
};
test('Ultra\'s and Canvas\'s sheets: rules whose ancestor test the filter can\'t drop only fall', () => {
  for (const [site, files] of [['ultra', ULTRA_SHEETS], ['canvas', ['content/canvas.css']]]) {
    const left = files.flatMap(ultraSelectors).filter(walksUp);
    assert.ok(left.length <= ANCESTOR_WALK_MAX[site], `${site}: ${left.length} selectors walk the page for an ancestor (was ${ANCESTOR_WALK_MAX[site]}):\n${left.slice(0, 5).join('\n')}`);
    if (left.length < ANCESTOR_WALK_MAX[site]) console.log(`perf-budget: lower ANCESTOR_WALK_MAX.${site} to ${left.length}`);
  }
  for (const [sel, walks] of [['#site-wrap :where(bb-ui-username *)', true], ['#site-wrap :where(bb-ui-username) *', false], ['#site-wrap :is(.a, .b) div', true], ['#site-wrap .a div', false],
    ['html :is(nav#a, nav.b) a', true], ['html :where(nav):is(nav#a, nav.b) a', false], ['#site-wrap :is(.a, .b) .c', false], [':is(#application, #x) .a :where(h2)', false]]) assert.equal(walksUp(sel), walks, sel);
});
test('the rule scan sees what Chrome files', () => {
  assert.deepEqual(cssRules('a{}@media (x){b{c:d}}@keyframes k{from{e:f}}d{&:hover{}}@layer l;e,f{}'), ['a', 'b', 'd', 'e,f']);
  for (const [sel, keyed] of [['#site-wrap .a', true], ['#site-wrap :is(.a, .b)', false], ['#site-wrap :where(.a)', true], ['x [class*="y"]', false], ['x [data-y]', true],
    [':where(.c):is(.c, a.b)', true], [':is(.a, .b) *', false], ['a > :not(.b)', false], ['::selection', false], ['span::before', true]]) assert.equal(keyedComp(lastOf(sel)), keyed, sel);
  for (const [sel, can] of [['#site-wrap :is(.a, .b)', true], [':is(.a, .b) *', true], [':is(.a, .b) > *', true], [':is(.a, .b) + *', false], ['.x :is(.a, .b) *', true],
    ['#site-wrap .a', false], ['#site-wrap :is([class*="a"], [class*="b"])', false], ['#site-wrap :where(:not(a, b))', false], ['.a:is(.b, .c) *', false]]) assert.equal(splittable(sel), can, sel);
});

test('the ancestor walk budget needs a selective key on an actual ancestor', () => {
  for (const prefix of ['#site-wrap', ':where(#site-wrap)', ':is(:where(body))', '.sibling + #site-wrap', '.sibling ~ body']) {
    assert.equal(walksUp(prefix + ' :is(.a, .b) div'), true, prefix);
  }
  for (const prefix of [':where(.panel)', '.panel > .sibling + #site-wrap']) {
    assert.equal(walksUp(prefix + ' :is(.a, .b) div'), false, prefix);
  }
});

test('the CSS ratchet treats quoted delimiters and CSS escapes as selector data', () => {
  assert.deepEqual(cssRules(String.raw`.a\{b{} [title="/*literal*/"]{} @media (width > 1px){.c{}}`), [String.raw`.a\{b`, '[title="/*literal*/"]', '.c']);
  assert.equal(splittable(':is([title=")"], .a)'), true, 'a quoted parenthesis cannot close :is()');
  assert.equal(keyedComp('[class*="]"]'), false, 'a quoted bracket cannot end an attribute');
  assert.equal(keyedComp(String.raw`[cl\61 ss*="x"]`), false, 'an escaped class attribute is still a class attribute');
  assert.equal(splittable(String.raw`:is(.a\), .b)`), true, 'an escaped parenthesis is part of the class');
  assert.deepEqual(compoundsOf(String.raw`.a\31 .b > *`).map((p) => p.text), [String.raw`.a\31 .b`, '*'], 'hex escape terminator whitespace is not a combinator');
  assert.deepEqual(selectorList(String.raw`:is([title="a,b]"], .a\,b), .c`), [String.raw`:is([title="a,b]"], .a\,b)`, '.c']);
  assert.equal(splittable(':where(:not(.disabled)):is(.a, .b)'), true, 'an unkeyed :where() cannot hide a list from the ratchet');
});

test('review: local development policy is loaded by the worker, outside every first content script', () => {
  assert.doesNotMatch(read('content/defaults.js'), /GZ_LOCAL_DEV/, 'local developer policy belongs in the worker');
});
