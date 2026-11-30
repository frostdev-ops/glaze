// Shared by the content script, the popup, the options page and the tests: the one place a default
// lives. Classic script (the extension loads it after core/color.js); node loads it via module.exports.
const GZC = typeof GZ_COLOR !== 'undefined' ? GZ_COLOR : require('../core/color.js');
const GZS = typeof GZ_SURFACES !== 'undefined' ? GZ_SURFACES : require('../looks/surfaces.js');
const GZ_SURFACE_VARS = GZS.vars;
const GZF = typeof GZ_FONTS !== 'undefined' ? GZ_FONTS : require('../looks/fonts.js');

// One row per colour token: CSS variable, label, default value (the "Frost" preset).
const GZ_COLORS = [
  ['--gz-accent', 'Accent', '#17c8f4'],
  ['--gz-accent-hi', 'Accent bright', '#6fdcff'],
  ['--gz-accent-soft', 'Accent tint', '#082f49'],
  ['--gz-accent-ink', 'Text on accent', '#04121f'],
  ['--gz-surface', 'Surface', '#0d1b2e'],
  ['--gz-surface-2', 'Ground', '#060d18'],
  ['--gz-ink', 'Text', '#e8f2fa'],
  ['--gz-ink-muted', 'Muted text', '#8fa8c0'],
  ['--gz-ink-faint', 'Faint text', '#5c7189'],
  ['--gz-line', 'Line', '#16283f'],
  ['--gz-line-strong', 'Strong line', '#24405f'],
  ['--gz-ok', 'Success', '#34d399'],
  ['--gz-warn', 'Warning', '#fbbf24'],
  ['--gz-err', 'Error', '#f87171'],
];

// Course tabs the declutter switches can hide, by the path segment of their link (so the match
// doesn't depend on the language Ultra is shown in).
const GZ_TABS = [['calendar', 'Calendar'], ['announcements', 'Announcements'], ['engagement', 'Discussions'], ['grades', 'Gradebook'], ['messages', 'Messages'], ['groups', 'Groups'], ['achievements', 'Achievements']];

// The kinds of page the sidebar can be turned off on (sidebar.off), by the page family navigation/page/sidebar.js reads:
// Canvas's Dashboard and Ultra's Courses page are both 'dashboard', a Canvas course home and an Ultra outline 'course'.
const GZ_SIDEBAR_KINDS = [['dashboard', 'Dashboard'], ['course', 'Course home'], ['discussion', 'Discussions'], ['assignment', 'Assignments'], ['grades', 'Grades'], ['calendar', 'Calendar and syllabus'], ['quiz', 'Quizzes'], ['other', 'Other pages']];

// Each LMS's own hosts, Glaze's from the start: the manifest's matches, on https with no port.
const GZ_BUILT_IN = (kind, u) => u.protocol === 'https:' && !u.port && !!{ canvas: /(^|\.)instructure\.com$/, moodle: /(^|\.)moodlecloud\.com$/, ultra: /\.blackboard\.com$/ }[kind]?.test(u.hostname);

const GZ_ULTRA_HINT = 'gz-ultra-hint';
const GZ_ULTRA_HINT_FRESH = (days) => {
  try {
    const at = Number(localStorage.getItem(GZ_ULTRA_HINT)), age = Date.now() - at;
    return at > 0 && age >= 0 && age < days * 864e5;
  } catch { return false; }
};

// A setting of settings (writer.autocorrect): its defaults, and its spec as the rule.
const GZ_GROUP = (spec) => [Object.fromEntries(Object.entries(spec).map(([k, [d]]) => [k, d])), spec];

// Everything else, as [default, rule]. A rule is an enum (array of choices), a [min, max] number
// range, 'bool', 'url' (https only, or empty), 'name' (a preset name), 'tabs' (GZ_TABS slugs),
// 'hexes' (three #rrggbb colors, or none), 'font' (a looks/fonts.js id or a typed family name) or
// 'font-auto' (the same, or 'auto') or 'time' (local "HH:MM") or a group's own spec (GZ_GROUP). GZ_SANITIZE walks this.
const GZ_SPEC = {
  auto: { on: [false, 'bool'], mode: ['device', ['device', 'schedule']], from: ['20:00', 'time'], to: ['08:00', 'time'], light: ['Paper', 'name'], dark: ['Frost', 'name'] },
  look: {
    // Text, headings and code. Headings on auto follow the text; code on auto is left as Ultra has it.
    font: ['system', 'font'], head: ['auto', 'font-auto'], mono: ['auto', 'font-auto'],
    scale: [1, [0.85, 1.25]],
    leading: [1.5, [1.2, 2]],
    density: ['cozy', ['compact', 'cozy', 'roomy']],
    ...GZS.SPEC,
    tooltips: [true, 'bool'],
    hints: [true, 'bool'],
  },
  // colors: the three the gradient, aurora and scenes are painted with; none = the palette's.
  // scene: the three.js background drawn when kind is 'scene'; intensity is its one knob (dim and
  // blur are for the other kinds). 'shader', 'layers' and 'media': the Look's parts (looks/lookparts.js).
  bg: {
    kind: ['solid', ['solid', 'gradient', 'image', 'aurora', 'scene', 'shader', 'layers', 'media']], image: ['', 'url'], dim: [60, [0, 90]], blur: [0, [0, 20]],
    colors: [[], 'hexes'], grain: [true, 'bool'],
    // The gradient's shape: style, direction (degrees), blend (100 melts the colors together, 0 is
    // hard bands) and spread (how much of the screen the change of color covers, in %).
    style: ['linear', ['linear', 'radial', 'conic', 'mesh']], angle: [135, [0, 360]], blend: [100, [0, 100]], spread: [100, [20, 200]],
    scene: ['mist', ['mist', 'orbs', 'borealis', 'lava', 'waves', 'dust', 'contours', 'horizon', 'graveyard', 'pumpkins', 'harvest', 'turkeys', 'hearth', 'topography']], intensity: [50, [0, 100]],
  },
  nav: {
    k: ['default', ['default', 'solid', 'gradient', 'image']], c: ['#243447', 'hex'], d: ['#57748c', 'hex'], a: [135, [0, 360]],
    u: ['', 'url'], i: ['', 'picture'], o: [75, [0, 100]], f: ['none', ['none', 'vivid', 'mono', 'noir', 'warm', 'cool', 'faded', 'dreamy']], ink: ['#ffffff', 'hex'],
    logo: [true, 'bool'], labels: ['normal', ['normal', 'small', 'icons']], size: ['medium', ['small', 'medium', 'large']], collapsed: [false, 'bool'],
  },
  // The sidebar's look and behaviour for every account (navigation/page/sidebar.js has what each value means); where widgets
  // sit, the width dragged and folds are each account's (navigation/sidebar.js). The switch is enhance.sidebar.
  sidebar: {
    title: ['', 'label'], style: ['float', ['float', 'embed', 'auto']], open: ['auto', ['auto', 'expanded', 'collapsed', 'drawer']],
    width: [352, [288, 480]], order: ['page', ['page', 'widgets']], page: ['shown', ['shown', 'folded', 'hidden']], heading: [true, 'bool'], jump: [true, 'bool'],
    surface: ['glass', ['glass', 'solid', 'clear']], blur: [16, [0, 40]], opacity: [88, [40, 100]],
    radius: ['auto', ['auto', 'none', 'small', 'medium', 'large']], density: ['auto', ['auto', 'compact', 'cozy', 'comfortable']],
    min: [720, [480, 1200]], grades: [900, [600, 1400]], canvas: [true, 'bool'], ultra: [true, 'bool'], off: [[], 'kinds'], todo: ['follow', ['follow', 'all']], absorb: [true, 'bool'],
  },
  // Glaze's own navigation in place of the site's (navigation/navbar.js has what each value means).
  navbar: { on: [true, 'bool'], place: ['rail', ['rail', 'top']], style: ['float', ['float', 'embed']], rail: ['auto', ['auto', 'open', 'icons']],
    course: ['same', ['same', 'icons', 'top', 'hide']], cmenu: [true, 'bool'], tabs: [true, 'bool'], peek: [true, 'bool'], badges: [true, 'bool'], brand: ['glaze', ['glaze', 'school', 'custom', 'none']] },
  motion: {
    level: ['expressive', ['off', 'subtle', 'expressive']],
    followSystem: [true, 'bool'],
    enter: [true, 'bool'],
    hover: [true, 'bool'],
    transitions: [true, 'bool'],
  },
  enhance: {
    urgency: [false, 'bool'], clamp: [false, 'bool'], scores: [true, 'bool'], reading: [false, 'bool'],
    inline: [true, 'bool'], overall: [true, 'bool'], previews: [true, 'bool'], hideFolders: [true, 'bool'], progress: [true, 'bool'], keys: [false, 'bool'],
    newgrades: [true, 'bool'], newcontent: [true, 'bool'], calc: [true, 'bool'], palette: [true, 'bool'], drafts: [true, 'bool'],
    download: [true, 'bool'], todo: [true, 'bool'], cardTasks: [false, 'bool'], gradescope: [false, 'bool'], search: [true, 'bool'],
    notes: [false, 'bool'], widgets: [true, 'bool'], pet: [false, 'bool'], dashboard: [true, 'bool'], writer: [true, 'bool'], writerUploads: [true, 'bool'], bbPreviews: [true, 'bool'],
    // sidebar: the page's sidebar, widgets docked under it (navigation/sidebar.js).
    sidebar: [true, 'bool'],
    // place: remember Canvas Modules position. Ultra retains live course pages. coursemenu: each course card's button for its color,
    // tint and look. tabs: Ultra's course tabs (navigation/coursetabs.js). prefetch: courses/page/ahead.js. instant: courses/instant.js.
    place: [true, 'bool'], coursemenu: [true, 'bool'], tabs: [true, 'bool'], prefetch: [true, 'bool'], instant: [true, 'bool'],
    // docPages: preview mode; toggles: document buttons. docTheme/docInk: Canvas viewer palette/pen.
    docPages: ['plain', ['plain', 'dim', 'dark']], toggles: [true, 'bool'], docTheme: [true, 'bool'], docInk: [false, 'bool'],
    quizLight: [false, 'bool'], pearsonViewer: [false, 'bool'], pearsonEmbed: [false, 'bool'], pearsonMath: [false, 'bool'],
    // Card grades on hover only; Canvas's GPA, its scale and place (per-course choices: sync item gpaCourses).
    gradeHover: [false, 'bool'], gpa: [false, 'bool'], gpaPlus: [false, 'bool'], gpaWeighted: [false, 'bool'], gpaAfter: [false, 'bool'], insights: [false, 'bool'],
    // Reminders and the streak, each opt-in (planner/remind.js has the rest).
    remind: [false, 'bool'], remindExam: [false, 'bool'], remindPlan: [false, 'bool'], remindClass: [false, 'bool'], streak: [false, 'bool'],
    // Syllabus import on a course's home and Syllabus page (planner/page/syllabus.js).
    syllabus: [false, 'bool'],
    fold: [true, 'bool'], titleScroll: [true, 'bool'],
    // feedback: Ultra's clicks pressed at once, pages loading drawn (navigation/page/feedback.js).
    feedback: [true, 'bool'],
  },
  docreview: { compact: [true, 'bool'], fullscreen: [true, 'bool'], focus: [true, 'bool'], hideBars: [true, 'bool'], remember: [false, 'bool'] },
  stream: { dates: ['smart', ['smart', 'posted', 'both']], relative: [false, 'bool'], compact: [false, 'bool'], encouragement: [true, 'bool'], status: [true, 'bool'] },
  // looks/page/lookx.js. pointer: the student's over every Look's (x.pointer): 'look' the Look's, 'own' their picture (on
  // this device); pointerOn off: the system's. pointerAnim: the Look's pointer animation (x.cursor). Never in a Look's code.
  extras: { pointer: ['look', ['look', 'aqua', 'lilac', 'pearl', 'aurora', 'quill', 'terminal', 'lava', 'neon', 'clear', 'lagoon', 'rose', 'ghost', 'pumpkin', 'harvest', 'feather', 'hearth', 'frostdev', 'own']], pointerOn: [true, 'bool'], pointerAnim: [true, 'bool'], stickers: [true, 'bool'], rotate: ['off', ['off', '6h', '12h', '24h', 'week', 'daily']], at: ['08:00', 'time'] },
  declutter: { help: [false, 'bool'], banner: [false, 'bool'], faculty: [false, 'bool'], tabs: [[], 'tabs'] },
  // mods/blocklist.js
  mods: { blocklist: [true, 'bool'] },
  // Announcements and pop-ups (courses/page/announce.js).
  announce: { open: ['popup', ['popup', 'site']], ...Object.fromEntries(['glaze', 'ultra', 'canvas', 'moodle'].flatMap((k) => [[k, ['default', ['default', 'popup', 'site']]], [k + 'Preview', [true, 'bool']]])), preview: [true, 'bool'], delay: [600, [200, 2000]], lines: [3, [1, 8]] },
  popup: { anim: ['genie', ['genie', 'fade', 'none']] },
  rubric: { show: ['auto', ['auto', 'popup', 'site']], inline: [true, 'bool'] },
  // Glaze Writer's (writer/writer-settings.js). zoom: 'fit' or a percent; full: assignments paged, not compact; sheets, pdf,
  // slides: Documents takes spreadsheets, PDFs, slide decks (sheet-kind.js, pdf-kind.js, slides-kind.js); submit.text: the
  // submit sheet's paste switch as left.
  writer: {
    format: ['mla9', ['mla9', 'apa7', 'chicago17', 'plain']], zoom: ['fit', ['fit', 75, 100, 125, 150]], ruler: [true, 'bool'], lightPage: [false, 'bool'], full: [false, 'bool'], sheets: [true, 'bool'], pdf: [true, 'bool'], slides: [true, 'bool'], pasteAsk: [true, 'bool'],
    versions: [40, [10, 25, 40, 50, 100]], proofing: [true, 'bool'], dialect: ['en-US', ['en-US', 'en-GB', 'en-CA', 'en-AU']],
    autocorrect: GZ_GROUP({ typos: [true, 'bool'], capitalI: [true, 'bool'], doubles: [true, 'bool'], smart: [true, 'bool'] }),
    compose: GZ_GROUP({ markdown: [true, 'bool'], target: [true, 'bool'], quote: [true, 'bool'] }),
    submit: GZ_GROUP({ rememberText: [true, 'bool'], text: [false, 'bool'] }),
  },
};

const GZ_DEFAULTS = {
  version: 2,
  enabled: true,
  colors: Object.fromEntries(GZ_COLORS.map(([v, , d]) => [v, d])),
  preset: 'Frost',
  ...Object.fromEntries(Object.entries(GZ_SPEC).map(([g, keys]) => [g, Object.fromEntries(Object.entries(keys).map(([k, [d]]) => [k, d]))])),
  // colors: picked by course id (a slot number is a pick from before 2.1.3). tint: inside a course
  // listed in `tinted` (course ids, or slots likewise), its color tints the palette, `strength` %.
  // looks: a built-in Look's name by course id, worn on that course's pages instead of the student's theme.
  // names: a nickname by course id, shown in place of the course's name (the course menu, Ultra only).
  courses: { harmonize: true, colors: {}, tint: false, tinted: [], strength: 60, looks: {}, names: {} },
  // A saved or gallery Look's id (looks/looks.js) by course id: 3.x keeps only built-in names in courses.looks, never this.
  courseLooks: {},
  footer: true,
  presets: [],
};

// ---- presets ---------------------------------------------------------------------------------
// A preset is a full palette. Values are listed in GZ_COLORS order, so a token added to GZ_COLORS
// without a matching value here shows up as undefined immediately rather than silently defaulting.
const GZ_PALETTE = (...v) => Object.fromEntries(GZ_COLORS.map(([tok], i) => [tok, v[i]]));

// [name, colors]. Every palette clears the pairs in GZ_CONTRAST (test/settings.test.js checks).
const GZ_PRESETS = [
  ['Frost', { ...GZ_DEFAULTS.colors }],
  ['Midnight', GZ_PALETTE(
    '#a78bfa', '#c4b5fd', '#2a2140', '#16101f',
    '#16161a', '#0d0d10', '#ececf1', '#a1a1ac', '#6e6e78', '#26262c', '#3a3a44',
    '#34d399', '#fbbf24', '#f87171')],
  ['Forest', GZ_PALETTE(
    '#5eead4', '#99f6e4', '#062f2a', '#04201c',
    '#0f1f18', '#081410', '#e4f2ea', '#93b3a4', '#648376', '#17332a', '#26503f',
    '#34d399', '#fbbf24', '#f87171')],
  ['Ember', GZ_PALETTE(
    '#fb923c', '#fdba74', '#3a2113', '#1e1006',
    '#221c19', '#15100e', '#f5ebe4', '#b4a094', '#82706a', '#332723', '#4d3a33',
    '#34d399', '#fbbf24', '#f87171')],
  ['Paper', GZ_PALETTE(
    '#2563eb', '#1d4ed8', '#dbeafe', '#ffffff',
    '#ffffff', '#f4f5f7', '#14181f', '#5b6472', '#848b96', '#e3e6ea', '#c8cdd4',
    '#15803d', '#b45309', '#b91c1c')],
  ['Rose', GZ_PALETTE(
    '#b31fc4', '#a21caf', '#fbe3fb', '#ffffff',
    '#fff7fa', '#fdeef4', '#2a1622', '#6d4d61', '#997d8d', '#f4dbe6', '#e5bfd1',
    '#15803d', '#b45309', '#be123c')],
];
const GZ_MAX_PRESETS = 12;

// Ready-made background colors: [name, [three hex]]. Bright on purpose: dim mixes them toward the ground.
const GZ_BG_SETS = [
  ['Lagoon', ['#22d3ee', '#6366f1', '#34d399']],
  ['Dusk', ['#f472b6', '#a78bfa', '#fb923c']],
  ['Ember', ['#f97316', '#ef4444', '#facc15']],
  ['Mint', ['#5eead4', '#a3e635', '#38bdf8']],
  ['Lilac', ['#c084fc', '#f0abfc', '#818cf8']],
  ['Slate', ['#94a3b8', '#64748b', '#cbd5e1']],
];
// The background's three colors: the user's own (bg.colors), or the palette's accent, bright accent
// and muted text, a neutral from the same palette (its success green clashed with warm palettes).
const GZ_BG_COLORS = (own, colors) => (own.length ? own : [colors['--gz-accent'], colors['--gz-accent-hi'], colors['--gz-ink-muted']]);


// The gradient as a CSS image. Colors are var(--gz-bg-N), so palette changes flow through without
// rebuilding it; `space` is the interpolation space ('oklab' where supported: no muddy midpoints).
// Each color holds solid for (1 - blend) of its share, then melts into the next.
const GZ_GRADIENT = ({ style, angle, blend, spread }, space = '') => {
  const cols = ['var(--gz-bg-1)', 'var(--gz-bg-2)', 'var(--gz-bg-3)'];
  const pct = (v) => `${+(v * 100).toFixed(2)}%`;
  const stops = (list, start, len) => {
    const step = len / (list.length - 1);
    const hold = ((1 - blend / 100) * step) / 2;
    return list.map((c, i) => `${c} ${pct(Math.max(start, start + i * step - hold))} ${pct(Math.min(start + len, start + i * step + hold))}`).join(', ');
  };
  const sp = space ? ` in ${space}` : '';
  const s = spread / 100;
  // A point toward `deg` from the centre, `r` of the way to the edge (0 deg is the top).
  const at = (deg, r) => `${pct(0.5 + Math.sin((deg * Math.PI) / 180) * r)} ${pct(0.5 - Math.cos((deg * Math.PI) / 180) * r)}`;
  const linear = `linear-gradient(${angle}deg${sp}, ${stops(cols, 0.5 - s / 2, s)})`;
  if (style === 'radial') return `radial-gradient(circle farthest-corner at ${at(angle, 0.4)}${sp}, ${stops(cols, 0, s)})`;
  if (style === 'conic') return `conic-gradient(from ${angle}deg at 50% 50%${sp}, ${stops([...cols, cols[0]], 0, 1)})`;
  if (style === 'mesh') {
    // The linear sweep, with the end colors glowing in from the two sides across it.
    const glow = (c, deg) => `radial-gradient(circle at ${at(deg, 0.5)}${sp}, ${c} ${pct((1 - blend / 100) * 0.2 * s)}, transparent ${pct(0.6 * s)})`;
    return `${glow(cols[2], angle - 90)}, ${glow(cols[0], angle + 90)}, ${linear}`;
  }
  return linear;
};

// Intensity 0-100 → how far a scene's colors sit from the ground (as dim does for the other kinds),
// how much each scene lets itself show, and how fast it moves.
const GZ_SCENE_LOOK = (intensity) => {
  const t = intensity / 100;
  return { dim: 0.75 * (1 - t), amount: t, pace: 0.5 + t };
};

// ---- sanitize --------------------------------------------------------------------------------
// Stored data (any version) and imported JSON both pass through here: unknown keys dropped, every
// value type- and range-checked, anything invalid replaced by its default. Idempotent, so it runs
// on every read instead of a one-off migration.
const HEX = /^#[0-9a-f]{6}$/i;
// Ultra gives each course one of ten colour slots (.course-color-1…10), the same on every page.
const COURSE_SLOT = /^([1-9]|10)$/;
// Canvas and Moodle keys include the site (Moodle's can be in a folder): two schools can both have a course 25.
const COURSE_ID = /^(?:_\d+_\d+|canvas:https?:\/\/[a-z\d.-]+(?::\d+)?\/\d+|moodle:https?:\/\/[a-z\d.-]+(?::\d+)?(?:\/[\w.~-]+)*\/\d+)$/i;
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const LOOK_KEPT = /^c:[0-9a-z]{14}$/;
const cleanName = (n) => (typeof n === 'string' ? n.trim().slice(0, 40) : '');
// A course's nickname: one line, 60 characters at most (counted as people count them, not as UTF-16 units).
const GZ_NICK_MAX = 60;
const cleanNick = (n) => (typeof n === 'string' ? [...n.replace(/\s+/g, ' ').trim()].slice(0, GZ_NICK_MAX).join('').trim() : '');
// All of them share settings.courses' one sync item with its colors, ticks and looks, and Chrome refuses an item
// over 8 KB, its key and JSON counted in bytes (GZ_SYNC_BYTES): the nicknames get the room the rest leaves, first
// come first kept, so a stored item read back always fits. The course menu checks an edit fits before saving it.
const GZ_SYNC_ITEM_MAX = 8192;
const GZ_SYNC_BYTES = (key, v) => new TextEncoder().encode(key + JSON.stringify(v)).length;
const cleanNicks = (raw, room) => {
  let bytes = 0;
  const out = {};
  for (const [id, v] of isObj(raw) ? Object.entries(raw) : []) {
    const n = cleanNick(v);
    if (!COURSE_ID.test(id) || !n) continue;
    // "id":"name", and a comma before every one but the first.
    bytes += new TextEncoder().encode(`${JSON.stringify(id)}:${JSON.stringify(n)}`).length + (bytes ? 1 : 0);
    if (bytes > room || Object.keys(out).length >= 200) break;
    out[id] = n;
  }
  return out;
};
// First come first kept, 200 at most, in one sync item.
const cleanCourseLooks = (raw) => {
  const out = {};
  let bytes = GZ_SYNC_BYTES('courseLooks', {}), n = 0;
  for (const [id, v] of isObj(raw) ? Object.entries(raw) : []) {
    if (!COURSE_ID.test(id) || typeof v !== 'string' || !LOOK_KEPT.test(v)) continue;
    bytes += new TextEncoder().encode(`${JSON.stringify(id)}:${JSON.stringify(v)}`).length + (n ? 1 : 0);
    if (bytes > GZ_SYNC_ITEM_MAX || n >= 200) break;
    out[id] = v; n++;
  }
  return out;
};

const cleanValue = (v, d, rule) => {
  if (isObj(rule)) return Object.fromEntries(Object.entries(rule).map(([k, [dd, r]]) => [k, cleanValue(isObj(v) ? v[k] : undefined, dd, r)]));
  if (rule === 'bool') return typeof v === 'boolean' ? v : d;
  if (rule === 'hex') return typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : d;
  if (rule === 'picture') return typeof v === 'string' && /^[a-z0-9]{12}$/.test(v) ? v : d;
  if (rule === 'time') return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d;
  if (rule === 'name') return cleanName(v) || d;
  if (rule === 'kinds') return Array.isArray(v) ? [...new Set(v.filter((t) => GZ_SIDEBAR_KINDS.some(([slug]) => slug === t)))] : [...d];
  // A name the student types (the sidebar's title): one line, no control characters, at most 40 characters.
  if (rule === 'label') return typeof v === 'string' ? [...v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim() : d;
  if (rule === 'tabs') return Array.isArray(v) ? [...new Set(v.filter((t) => GZ_TABS.some(([slug]) => slug === t)))] : [...d];
  if (rule === 'font' || rule === 'font-auto') {
    const f = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
    return (rule === 'font-auto' && f === 'auto') || GZF.resolve(f) ? f : d;
  }
  if (rule === 'hexes') return Array.isArray(v) && v.length === 3 && v.every((c) => HEX.test(c)) ? v.map((c) => c.toLowerCase()) : [...d];
  if (rule === 'url') {
    if (v === '') return '';
    // href (no newlines), with no quote or backslash, which it keeps in a host or query: none ends
    // the CSS url("…") content.js builds.
    try { const u = typeof v === 'string' && v.length <= 2048 && new URL(v); return u && u.protocol === 'https:' && !/["\\]/.test(u.href) ? u.href : d; } catch { return d; }
  }
  if (rule.length === 2 && typeof rule[0] === 'number' && typeof rule[1] === 'number') return typeof v === 'number' && v >= rule[0] && v <= rule[1] ? v : d;
  return rule.includes(v) ? v : d;
};

const cleanColors = (raw) => Object.fromEntries(GZ_COLORS.map(([v, , d]) => [v, isObj(raw) && HEX.test(raw[v]) ? raw[v].toLowerCase() : d]));

const GZ_SANITIZE_PRESETS = (list) => {
  const seen = new Set(GZ_PRESETS.map(([n]) => n));
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    const name = cleanName(p?.name);
    if (!name || seen.has(name) || !isObj(p.colors)) continue;
    seen.add(name);
    out.push({ name, colors: cleanColors(p.colors) });
    if (out.length === GZ_MAX_PRESETS) break;
  }
  return out;
};

const sameColors = (a, b) => GZ_COLORS.every(([v]) => a[v] === b[v]);
// Built-ins first, then the user's own.
const GZ_ALL_PRESETS = (custom = []) => [...GZ_PRESETS, ...custom.map((p) => [p.name, p.colors])];

// Looks: a palette, fonts, shape and background picked to go together, in one click. A look sets every
// look and background value (what it doesn't name goes back to the default), so one look never keeps
// another's leftovers; tooltips, hints and a background image's address stay the user's.
const GZ_LOOKS = [
  ['Frostdev', GZ_PALETTE(
    '#27cdf1', '#a6efff', '#123b54', '#03131e',
    '#102338', '#060d18', '#ecf5fa', '#aec4d5', '#829eb5', '#2b465d', '#4d6f8a',
    '#78dfc0', '#ffd18c', '#ffa7b2'), { font: 'geist', head: 'manrope', radius: 16, glass: 18, depth: 2, surfaceOpacity: 90 }, { kind: 'scene', scene: 'topography', intensity: 75, colors: ['#1f8fc9', '#2e6db4', '#5f93ab'] }],
  ['Aurora Night', 'Midnight', { font: 'outfit', radius: 16, glass: 16, depth: 2 }, { kind: 'scene', scene: 'borealis', intensity: 55 }],
  ['Library', 'Paper', { font: 'literata', head: 'fraunces', radius: 6, density: 'roomy', leading: 1.7, glass: 0 }, { kind: 'solid' }],
  ['Terminal', 'Forest', { font: 'jetbrains-mono', radius: 2, density: 'compact', glass: 0, depth: 0 }, { kind: 'solid' }],
  ['Lava Lounge', 'Ember', { font: 'dm-sans', head: 'fraunces', radius: 20, glass: 14, depth: 2 }, { kind: 'scene', scene: 'lava' }],
  ['Synthwave', GZ_PALETTE(
    '#f472b6', '#f9a8d4', '#3b1238', '#1e0a1d',
    '#1a1030', '#0e0819', '#f5e8ff', '#c3a6d8', '#8f78a6', '#2b1c45', '#46306b',
    '#34d399', '#fbbf24', '#fb7185'), { font: 'outfit', radius: 14, glass: 18, depth: 2 }, { kind: 'scene', scene: 'horizon', intensity: 60, colors: ['#f472b6', '#a78bfa', '#fb923c'] }],
  ['Clear', 'Frost', { font: 'atkinson', scale: 1.1, leading: 1.7, density: 'roomy', glass: 0, radius: 10 }, { kind: 'solid' }],
  ['Lagoon', 'Frost', { font: 'figtree', radius: 14, glass: 14 }, { kind: 'gradient', style: 'mesh', colors: ['#22d3ee', '#6366f1', '#34d399'], dim: 70 }],
  ['Rose Garden', 'Rose', { font: 'nunito', head: 'lora', radius: 18 }, { kind: 'aurora', colors: ['#f472b6', '#a78bfa', '#fb923c'], dim: 75 }],
  // Thanksgiving, the third by the fire. October's two follow as `old`: no longer offered (they are in the Looks gallery), still worn where chosen.
  ['Harvest Moon', GZ_PALETTE(
    '#f5a524', '#fcd27b', '#3d2a08', '#1f1300',
    '#1b1830', '#0f0e1f', '#f6f0e6', '#b9b0c4', '#857d99', '#2a2745', '#413d66',
    '#86c98a', '#fde047', '#f87171'), { font: 'dm-sans', head: 'fraunces', radius: 16, glass: 16, depth: 2 }, { kind: 'scene', scene: 'harvest', intensity: 60, colors: ['#f5a524', '#7a3b6b', '#fde9b8'] }],
  ['Turkey Trot', GZ_PALETTE(
    '#f0784a', '#f9ad8c', '#3f1a0c', '#200a02',
    '#231712', '#170e0b', '#fbf1e4', '#cbb5a3', '#8f7b6c', '#35241c', '#523a2e',
    '#a3c585', '#f2c14e', '#f47c7c'), { font: 'nunito', head: 'fredoka', radius: 20, glass: 16, depth: 2 }, { kind: 'scene', scene: 'turkeys', intensity: 60, colors: ['#f0784a', '#b83a4b', '#f2c14e'] }],
  ['Hearthside', GZ_PALETTE(
    '#ffd28a', '#ffe6bd', '#45290f', '#241300',
    '#2a1614', '#190d0c', '#fdf1e4', '#d6bcb0', '#9b8178', '#3d2320', '#5c3832',
    '#a3cf8e', '#ffa45c', '#ff8f8f'), { font: 'nunito', head: 'lora', radius: 14, glass: 14, depth: 2 }, { kind: 'scene', scene: 'hearth', intensity: 60, colors: ['#f5893b', '#a8432f', '#ffd98a'] }],
  ['Graveyard', GZ_PALETTE(
    '#6ee7b7', '#a7f3d0', '#12352e', '#05201a',
    '#171a2e', '#0c0e1d', '#eef0ff', '#a6abc9', '#767b9e', '#262a45', '#3a3f63',
    '#4ade80', '#fbbf24', '#fb7185'), { font: 'nunito', head: 'fredoka', radius: 18, glass: 16, depth: 2 }, { kind: 'scene', scene: 'graveyard', intensity: 60, colors: ['#c4f1e4', '#7c5cff', '#fde68a'] }, 1],
  ['Pumpkin Patch', GZ_PALETTE(
    '#fb923c', '#fdba74', '#3d1d0c', '#1f0d03',
    '#1e1426', '#120b18', '#fdf2e9', '#c9b2a6', '#8e7b86', '#2f2236', '#47334f',
    '#a3e635', '#facc15', '#f87171'), { font: 'nunito', head: 'fredoka', radius: 20, glass: 16, depth: 2 }, { kind: 'scene', scene: 'pumpkins', intensity: 60, colors: ['#fb923c', '#a855f7', '#fde047'] }, 1],
].map(([name, palette, look, bg, old]) => ({ name, palette: typeof palette === 'string' ? palette : null, colors: typeof palette === 'string' ? GZ_PRESETS.find(([n]) => n === palette)[1] : palette, look, bg, old }));
// The settings a look changes, from settings `s`: { colors, preset, auto, look, bg }. A look with its own
// colors (Synthwave) has no preset name, like any unsaved palette.
const GZ_LOOK_APPLY = (s, L) => ({
  colors: { ...L.colors },
  preset: L.palette,
  auto: { ...s.auto, on: false },
  look: { ...GZ_DEFAULTS.look, tooltips: s.look.tooltips, hints: s.look.hints, ...L.look },
  bg: { ...GZ_DEFAULTS.bg, image: s.bg.image, ...L.bg },
});
// Whether `s` is wearing look L as it was applied.
const GZ_LOOK_ON = (s, L) => {
  const want = GZ_LOOK_APPLY(s, L);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  return !s.auto.on && same(s.colors, want.colors) && Object.keys(want.look).every((k) => same(s.look[k], want.look[k])) && Object.keys(want.bg).every((k) => same(s.bg[k], want.bg[k]));
};
// Course `cid`'s Look id, or '' for the theme: its built-in, else its kept one (courseLooks, or courses.looks before the worker
// moves it) where `saved` has it. Only 3.x leaves both, its pick the newer.
const GZ_COURSE_LOOK_ID = (s, cid, saved) => {
  const own = cid ? s.courses.looks[cid] : undefined, has = (id) => typeof id === 'string' && LOOK_KEPT.test(id) && !!saved?.some((e) => e.id === id);
  return (typeof own === 'string' && GZ_LOOKS.some((L) => L.name === own)) ? own : (cid && [s.courseLooks?.[cid], own].find(has)) || '';
};
// The settings to paint on course `cid`'s pages: its own Look over `s`, or `s` itself; a kept Look from `saved` as its code wears it.
const GZ_COURSE_LOOK = (s, cid, saved) => {
  const id = GZ_COURSE_LOOK_ID(s, cid, saved), L = id && GZ_LOOKS.find((l) => l.name === id), E = id && !L && saved.find((e) => e.id === id);
  return L ? { ...s, ...GZ_LOOK_APPLY(s, L) } : E ? { ...s, colors: { ...E.colors }, preset: GZ_MATCH_PRESET(E.colors, s.presets), auto: { ...s.auto, on: false }, look: { ...s.look, ...E.look }, bg: { ...s.bg, ...E.bg } } : s;
};
const GZ_PRESET = (name, custom) => GZ_ALL_PRESETS(custom).find(([n]) => n === name)?.[1] || null;
const GZ_MATCH_PRESET = (colors, custom) => GZ_ALL_PRESETS(custom).find(([, c]) => sameColors(c, colors))?.[0] || null;

const GZ_SANITIZE = (raw, fresh = false) => {
  raw = isObj(raw) ? raw : {};
  const out = { version: 2, enabled: typeof raw.enabled === 'boolean' ? raw.enabled : GZ_DEFAULTS.enabled };
  out.colors = cleanColors(raw.colors);
  for (const [g, keys] of Object.entries(GZ_SPEC)) {
    const src = isObj(raw[g]) ? raw[g] : {};
    out[g] = Object.fromEntries(Object.entries(keys).map(([k, [d, rule]]) => [k, cleanValue(src[k], d, rule)]));
  }
  // Initial feature choices stay local until edited; saved switches, including late sync, always win.
  if (fresh === true) for (const id of ['notes', 'pet']) if (typeof raw.enhance?.[id] !== 'boolean') out.enhance[id] = true;
  // 2.2's darkDocs inverted.
  if (isObj(raw.enhance) && raw.enhance.docPages === undefined && raw.enhance.darkDocs === true) out.enhance.docPages = 'dark';
  // 3.4's System pointer, also from an older device.
  if (raw.extras?.pointer === 'off') out.extras.pointerOn = false;
  // 1.0 had only the three motion switches: all off meant "no motion".
  if (!raw.version && isObj(raw.motion) && raw.motion.level === undefined
    && ['enter', 'hover', 'transitions'].every((k) => raw.motion[k] === false)) out.motion.level = 'off';
  const rc = isObj(raw.courses) ? raw.courses : {};
  const cc = isObj(rc.colors) ? Object.entries(rc.colors).filter(([k, c]) => (COURSE_SLOT.test(k) || COURSE_ID.test(k)) && HEX.test(c)).slice(0, 200) : [];
  out.courses = {
    harmonize: typeof rc.harmonize === 'boolean' ? rc.harmonize : true,
    colors: Object.fromEntries(cc.map(([id, c]) => [id, c.toLowerCase()])),
    tint: cleanValue(rc.tint, false, 'bool'),
    tinted: Array.isArray(rc.tinted) ? [...new Set(rc.tinted.filter((n) => typeof n === 'string' && (COURSE_ID.test(n) || COURSE_SLOT.test(n))))].slice(0, 200) : [],
    strength: cleanValue(rc.strength, 60, [10, 100]),
    looks: Object.fromEntries(isObj(rc.looks) ? Object.entries(rc.looks).filter(([id, n]) => COURSE_ID.test(id) && (GZ_LOOKS.some((L) => L.name === n) || LOOK_KEPT.test(n))).slice(0, 200) : []),
    names: {},
  };
  out.courses.names = cleanNicks(rc.names, GZ_SYNC_ITEM_MAX - GZ_SYNC_BYTES('courses', out.courses));
  out.courseLooks = cleanCourseLooks(raw.courseLooks);
  out.footer = typeof raw.footer === 'boolean' ? raw.footer : GZ_DEFAULTS.footer;
  out.presets = GZ_SANITIZE_PRESETS(raw.presets);
  // 1.0 stored no preset name: recover it from the palette, so the popup can mark it.
  out.preset = raw.preset === undefined || raw.preset === null
    ? GZ_MATCH_PRESET(out.colors, out.presets)
    : GZ_PRESET(cleanName(raw.preset), out.presets) ? cleanName(raw.preset) : GZ_MATCH_PRESET(out.colors, out.presets);
  return out;
};

// Dark from `from` until `to`, never if equal. Dark-now and the next flip share these windows, as local dates: a time
// DST skips is the hour after, a repeated one counts once.
const hhmm = (v) => +v.slice(0, 2) * 60 + +v.slice(3);
const darkWindows = (from, to, now) => (from === to ? [] : [-1, 0, 1, 2].map((d) => {
  const at = (v, e) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + d + e, 0, hhmm(v));
  return [at(from, 0), at(to, +(to < from))];
}).filter(([s, e]) => e > s));
const GZ_SCHEDULE_DARK = (from, to, now) => darkWindows(from, to, now).some(([s, e]) => s <= now && now < e);
const GZ_SCHEDULE_NEXT = (from, to, now) => darkWindows(from, to, now).flat()
  .filter((t) => t > now && GZ_SCHEDULE_DARK(from, to, t) !== GZ_SCHEDULE_DARK(from, to, new Date(t - 1))).sort((a, b) => a - b)[0] || null;
// The palette to paint: the user's colors, or with auto on, the light/dark preset for the OS mode or the schedule.
const GZ_ACTIVE_COLORS = (s, prefersDark, now = new Date()) => {
  if (!s.auto.on) return s.colors;
  const dark = s.auto.mode === 'schedule' ? GZ_SCHEDULE_DARK(s.auto.from, s.auto.to, now) : prefersDark;
  return GZ_PRESET(dark ? s.auto.dark : s.auto.light, s.presets) || s.colors;
};

// ---- contrast ---------------------------------------------------------------------------------
// [foreground, background, minimum ratio, what it is]. Text needs WCAG AA 4.5:1: the ink, the muted
// ink (empty states, hints, placeholders), errors and the words on tonal buttons (the bright accent on
// the tint). The faint ink draws field edges and the accent marks controls: 3:1, as outlines need.
const GZ_CONTRAST_PAIRS = [
  ['--gz-ink', '--gz-surface', 4.5, 'Text on surface'],
  ['--gz-ink', '--gz-surface-2', 4.5, 'Text on ground'],
  ['--gz-ink-muted', '--gz-surface', 4.5, 'Muted text on surface'],
  ['--gz-ink-muted', '--gz-surface-2', 4.5, 'Muted text on ground'],
  ['--gz-ink-faint', '--gz-surface', 3, 'Faint text on surface'],
  ['--gz-ink-faint', '--gz-surface-2', 3, 'Faint text on ground'],
  ['--gz-accent', '--gz-surface', 3, 'Accent on surface'],
  ['--gz-accent-ink', '--gz-accent', 4.5, 'Text on accent'],
  ['--gz-accent-hi', '--gz-accent-soft', 4.5, 'Bright accent on accent tint'],
  ['--gz-err', '--gz-surface', 4.5, 'Error on surface'],
  ['--gz-err', '--gz-surface-2', 4.5, 'Error on ground'],
];
const GZ_CONTRAST = (colors) => GZ_CONTRAST_PAIRS.map(([fg, bg, min, label]) => {
  const ratio = GZC.contrast(colors[fg], colors[bg]);
  return { fg, bg, min, label, ratio, pass: ratio >= min };
});

// ---- the student's courses ----------------------------------------------------------------------
// Course id -> { name, slot, org } from Ultra's membership list (/users/{id}/memberships?expand=course),
// leaving out courses the student hid; org marks an organization. The slot is Ultra's course-color-N: a membership's card color
// index runs past ten and wraps onto the ten (index 2 is course-color-3, 2326 is course-color-7).
const GZ_COURSES = (memberships) => Object.fromEntries((memberships || [])
  .filter((m) => m?.course && !m.userHasHidden && Number.isInteger(m.courseCardColorIndex) && m.courseCardColorIndex >= 0)
  .map((m) => [m.courseId, { name: String(m.course.name || m.course.displayName || m.courseId).slice(0, 80), slot: String(m.courseCardColorIndex % 10 + 1), org: !!m.course.isOrganization }]));

// Every course its own color. Ultra has ten (course-color-1…10, these) and gives two courses the same
// one whenever their card color indexes match modulo ten. Glaze keeps a slot's color for one course in
// it (courses before organizations, the newest first, so last term's course is the one that moves)
// and gives each other course an Ultra color no course holds, then a hue of its own. A color picked in
// the editor wins: by course id, or, from before 2.1.3, by slot, which is that slot's own course's.
// id -> { color, picked, own }: own = keeps its slot's color, so Ultra's own class already paints it.
const GZ_SLOT_COLORS = { 1: '#c473d4', 2: '#2fd9fc', 3: '#ffe12b', 4: '#ff6417', 5: '#89f3db', 6: '#fe5b91', 7: '#85f472', 8: '#22c7cc', 9: '#ca22ad', 10: '#157afb' };
const GZ_COURSE_COLORS = (courses, picks = {}) => {
  const hsl = (h, s, l) => {
    const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
    return `#${f(0)}${f(8)}${f(4)}`;
  };
  const num = (id) => +id.split('_')[1] || 0;
  const ids = Object.keys(courses || {}).filter((id) => courses[id]?.slot)
    .sort((a, b) => !!courses[a].org - !!courses[b].org || num(b) - num(a));
  const out = {};
  const held = new Set();
  for (const id of ids) {
    const { slot } = courses[id];
    if (held.has(slot)) continue;
    held.add(slot);
    out[id] = { color: picks[id] || picks[slot] || GZ_SLOT_COLORS[slot], picked: !!(picks[id] || picks[slot]), own: true };
  }
  const free = Object.keys(GZ_SLOT_COLORS).filter((n) => !held.has(n));
  const hue = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    return d ? (60 * (max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 360) % 360 : 0;
  };
  const used = Object.values(GZ_SLOT_COLORS).map(hue);
  // Past Ultra's ten, the hue farthest from every one in use. ponytail: hue alone; past about thirty
  // courses neighbors get close, lightness steps would stretch it.
  const far = () => {
    let best = 0, gap = -1;
    for (let h = 0; h < 360; h += 3) {
      const g = Math.min(...used.map((u) => Math.min(Math.abs(h - u), 360 - Math.abs(h - u))));
      if (g > gap) [best, gap] = [h, g];
    }
    used.push(best);
    return hsl(best, 0.7, 0.6);
  };
  for (const id of ids) if (!out[id]) out[id] = { color: picks[id] || (free.length ? GZ_SLOT_COLORS[free.shift()] : far()), picked: !!picks[id], own: false };
  return out;
};
// What an element of a course carries on top of its slot class, so it shows the course's own color.
// --gz-pick: initial drops a slot's picked color, so the course's raw color is toned like Ultra's.
const GZ_COURSE_VARS = (c) => (!c || c.own ? {} : c.picked ? { '--gz-pick': c.color } : { '--gz-pick': 'initial', '--gz-course-raw': c.color });

// The menu on a course's card (content.js) edits settings.courses through these: `c` is that object, changed in
// place, for course `id`; `list` is the student's courses ({ id: { name, slot, org } }). A pick or tick from
// before 2.1.3 was by slot (the editor moves those to course ids when it opens), so letting go of one here lets
// go of the slot's too, where the slot was this course's.
const GZ_COURSE_EDIT = {
  // A color (#rrggbb), or null for Blackboard's own.
  color: (c, id, hex, list = {}) => {
    if (hex) { c.colors[id] = hex.toLowerCase(); return; }
    delete c.colors[id];
    if (GZ_COURSE_COLORS(list, {})[id]?.own) delete c.colors[list[id].slot];
  },
  // Ticking comes with the master switch: while it is off, a tick would do nothing. Unticking leaves it be, and
  // a course left out of a slot's tick leaves the slot's other courses ticked.
  tint: (c, id, on, list = {}) => {
    if (on) {
      c.tint = true;
      if (!c.tinted.includes(id)) c.tinted.push(id);
      return;
    }
    const slot = list[id]?.slot;
    if (slot && c.tinted.includes(slot)) c.tinted.push(...Object.keys(list).filter((n) => n !== id && list[n].slot === slot && !c.tinted.includes(n)));
    c.tinted = c.tinted.filter((n) => n !== id && n !== slot);
  },
  // A Look's id, or '' for the student's theme; a kept one's in courseLooks (`kept`).
  look: (c, id, name, kept) => { delete c.looks[id]; if (kept) delete kept[id]; if (LOOK_KEPT.test(name)) kept[id] = name; else if (name) c.looks[id] = name; },
  // A nickname, or '' (or only spaces) to let it go.
  name: (c, id, nick) => { const n = cleanNick(nick); if (n) c.names[id] = n; else delete c.names[id]; },
};
// Surface tint uses only an existing picked or recorded color; an unknown course keeps the accent fallback.
// tabs.at 'auto': in a desktop top bar holding tabs; elsewhere, above.
const GZ_TABS_AUTO = (s, course, w = globalThis.innerWidth || 1440) => { const b = s.navbar; return w >= 900 && b.on && b.tabs && s.enhance.tabs && (course && b.course !== 'same' ? b.course : b.place) === 'top' ? 'nav' : 'above'; };
const GZ_COURSE_COLOR = (s, list, key) => [s.courses?.colors?.[key], list[key]?.color].find((v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) || '';
// Whether the course is tinting its pages now: the master switch is on and it (or its slot) is ticked.
const GZ_COURSE_TINTED = (c, id, list = {}) => !!c.tint && (c.tinted.includes(id) || (!!list[id]?.slot && c.tinted.includes(list[id].slot)));

// ---- the calendar ------------------------------------------------------------------------------
// Ultra's calendar items (/learn/api/v1/calendars/calendarItems): calendarId is the course's id (or
// PERSONAL, INSTITUTION), with the item's title and its dates.
// A calendar entry's course, from the entry's text and its slot: the one course of that slot (or not yet
// listed) with an item whose title is in the text. Null when none is, or two are (a title they share).
const GZ_CAL_COURSE = (text, slot, items, courses = {}) => {
  const ids = new Set((items || []).filter((i) => i?.title && COURSE_ID.test(i.calendarId) && (courses[i.calendarId]?.slot ?? slot) === slot && text.includes(i.title)).map((i) => i.calendarId));
  return ids.size === 1 ? [...ids][0] : null;
};
// What is left to do from `now` to a week on, soonest first, from Ultra's To Do list
// (/learn/api/v1/calendars/todo/studentItems: { overdueItems, dueTodayItems, futureDueItems }, each
// { title, dueDate, column: { courseId, contentId } }), overdue work left out: [{ title, cid, content, due (ms) }].
const GZ_DUE_WEEK = (todo, now) => [...(todo?.dueTodayItems || []), ...(todo?.futureDueItems || [])]
  .map((i) => ({ title: String(i?.title || '').slice(0, 200), cid: i?.column?.courseId, content: COURSE_ID.test(i?.column?.contentId) ? i.column.contentId : null, due: Date.parse(i?.dueDate) }))
  .filter((i) => i.title && COURSE_ID.test(i.cid) && i.due >= now && i.due < now + 7 * 864e5)
  .sort((a, b) => a.due - b.due);
// The same list on Canvas, from its planner (/api/v1/planner/items: { plannable_type, plannable_date, course_id,
// context_name, html_url, submissions, planner_override, plannable: { title } }). Course work still to do:
// assignments, quizzes, discussions, pages with a to-do date, peer reviews. Not events or announcements (nothing
// to do), and not the student's own planner notes: no course, no page Canvas can open (its html_url is empty),
// and their own reminders already live in the planner. Done is as Canvas's planner reckons it (isComplete in its
// ui/shared/planner/utilities/apiUtils.js): the student's own mark in the planner, complete or not, wins; a peer
// review is done once Canvas marks it completed; other work once handed in, unless sent back
// to redo. [{ title, cid, due (ms), course (name), url (a path) }].
// ponytail: the first 100 items, no paging; a week with more shows the soonest 100.
const GZ_CANVAS_DUE_WEEK = (items, now) => (Array.isArray(items) ? items : [])
  .filter((i) => i?.course_id && !/^(calendar_event|announcement|planner_note)$/.test(i.plannable_type))
  .filter((i) => {
    if (i.planner_override) return !i.planner_override.marked_complete;
    if (i.plannable_type === 'assessment_request') return i.plannable?.workflow_state !== 'completed';
    const s = i.submissions || {}; // false for work with nothing to hand in
    return !(s.submitted && !s.redo_request);
  })
  .map((i) => {
    const path = String(i.html_url || '').replace(/^https?:\/\/[^/]+/, ''); // never leaves the site it was found on
    return { title: String(i.plannable?.title || '').slice(0, 200), cid: String(i.course_id), due: Date.parse(i.plannable_date), course: String(i.context_name || '').slice(0, 80), url: path.startsWith('/') ? path : `/courses/${i.course_id}` };
  })
  .filter((i) => i.title && i.due >= now && i.due < now + 7 * 864e5)
  .sort((a, b) => a.due - b.due);

// ---- course tint ------------------------------------------------------------------------------
// Inside a course picked for it, the accent family takes the course's hue, and `t` (0-1) of the way
// from the palette's lightness and colorfulness to the course color's own: any strength reads as
// that course, and blending the hues instead would turn a pink accent and a green course gray. Bright
// and tint keep their place (bright toward the text, tint toward the ground); the surfaces lean a
// tenth of `t` toward the course. Contrast holds: a surface tint that costs text contrast the palette
// had is dropped, and the accent moves toward the text until it reads on the surface and its own
// text reads on it (in every preset, text on the accent is ground-like). A palette where that can't
// work gets black or white text on the accent, one of which always clears 4.5:1. The bright accent
// moves toward the text too, until it reads on the tint.
const GZ_TINT = (colors, course, t) => {
  const m = GZC.mix;
  const ink = colors['--gz-ink'];
  const lean = (v, to) => m(GZC.rehue(colors[v], course), to, t);
  const out = {
    ...colors,
    '--gz-accent': lean('--gz-accent', course),
    '--gz-accent-hi': lean('--gz-accent-hi', m(course, ink, 0.3)),
    '--gz-accent-soft': lean('--gz-accent-soft', m(course, colors['--gz-surface-2'], 0.8)),
    '--gz-surface': m(colors['--gz-surface'], course, t / 10),
    '--gz-surface-2': m(colors['--gz-surface-2'], course, t / 10),
  };
  const was = GZ_CONTRAST(colors);
  if (GZ_CONTRAST(out).some((r, i) => r.fg.startsWith('--gz-ink') && was[i].pass && !r.pass)) {
    out['--gz-surface'] = colors['--gz-surface'];
    out['--gz-surface-2'] = colors['--gz-surface-2'];
  }
  const reads = (fg, bg) => GZ_CONTRAST(out).find((r) => r.fg === fg && r.bg === bg).pass;
  const ok = () => reads('--gz-accent', '--gz-surface') && reads('--gz-accent-ink', '--gz-accent');
  for (let i = 0; i < 20 && !ok(); i++) out['--gz-accent'] = m(out['--gz-accent'], ink, 0.15);
  if (!ok()) out['--gz-accent-ink'] = GZC.contrast(out['--gz-accent'], '#000000') > GZC.contrast(out['--gz-accent'], '#ffffff') ? '#000000' : '#ffffff';
  for (let i = 0; i < 20 && !reads('--gz-accent-hi', '--gz-accent-soft'); i++) out['--gz-accent-hi'] = m(out['--gz-accent-hi'], ink, 0.15);
  return out;
};

if (typeof module !== 'undefined') {
  module.exports = { GZ_SURFACE_VARS, GZ_COLORS, GZ_TABS, GZ_SIDEBAR_KINDS, GZ_BUILT_IN, GZ_SPEC, GZ_DEFAULTS, GZ_PALETTE, GZ_PRESETS, GZ_MAX_PRESETS, GZ_BG_SETS, GZ_BG_COLORS, GZ_GRADIENT, GZ_SCENE_LOOK, GZ_SANITIZE, GZ_SANITIZE_PRESETS, GZ_ALL_PRESETS, GZ_LOOKS, GZ_LOOK_APPLY, GZ_LOOK_ON, GZ_COURSE_LOOK_ID, GZ_COURSE_LOOK, GZ_PRESET, GZ_MATCH_PRESET, GZ_ACTIVE_COLORS, GZ_SCHEDULE_DARK, GZ_SCHEDULE_NEXT, GZ_CONTRAST, GZ_COURSES, GZ_SLOT_COLORS, GZ_COURSE_COLORS, GZ_COURSE_VARS, GZ_COURSE_EDIT, GZ_COURSE_COLOR, GZ_TABS_AUTO, GZ_COURSE_TINTED, GZ_NICK_MAX, GZ_SYNC_ITEM_MAX, GZ_SYNC_BYTES, GZ_CAL_COURSE, GZ_DUE_WEEK, GZ_CANVAS_DUE_WEEK, GZ_TINT };
}
