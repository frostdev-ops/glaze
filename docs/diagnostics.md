# Problem reports

A student who hits a problem opens **Settings → About → Report a problem**, says what went wrong, reviews the whole report
and presses **Send**. It goes to frostdev.io, where maintainers read it in HQ; nothing leaves the device before Send.
**Save file** keeps the same report as a JSON file without any server, and **Open a GitHub issue** is still there for
anyone who would rather write one.

## What a report holds, and why

Everything a maintainer needs to find and fix the problem without asking the student again, and nothing of the
student's own: no AI key, OAuth or refresh token, share key or delete token, Agents pairing, memory record, paper, note,
task, course name or grade.

| Section | What | Why |
| --- | --- | --- |
| `glaze` | version, browser, engine, system, channel (`chrome-store`, `edge-store`, `firefox-amo`, `safari-appstore`, `safari-dmg`, `unpacked`, `other`), language, time zone | which build, where |
| `environment` | screen, viewport, device pixel ratio, color scheme, contrast, reduced motion, memory and cores where the browser says, storage use and quota, online, `gpu` (WebGL version, renderer and vendor as the browser names them) | layout, resource and speed problems |
| `permissions` | `permissions.getAll()`: permissions, origins, Firefox data collection | a feature that needs a grant |
| `sites` | the school sites approved for Canvas, Moodle and Blackboard Ultra | whether Glaze runs there |
| `settings` | `storage.sync`, values only when safe: declared switches, numbers, colors and recognized enum values; free-form fields as `"[text, N chars]"`; maps keyed by ids or origins as a count | which switches are on |
| `features` | AI (on, mode, feature switches, the models chosen, each connection by kind and whether it has a key, the last ten calls' outcomes), Rime (update check, models on disk), Google (connected, how, Drive sync and Calendar status and last problem), sharing (sessions, relay host), mods (id, version, on, kind, permissions), agent access (on, link state, app count), Writer and planner counts | what was in play |
| `storage` | per area, the key count and bytes per key group (the key up to its first `:`), bytes in use; IndexedDB database names | quota and corruption |
| `background` | the worker's kind and uptime, `boot` (ms this wake took to start), `wakes` (this browser session's, `storage.session` `diag:wakes`), registered content scripts (id, matches), alarms | the worker's state |
| `page` | only when the report is about a school page: LMS, origin, route (`/courses/:id/assignments/:id`), `frame` (`embedded`: Settings opened as a page of that site; `tab`: the school tab Settings came from), frame count, viewport, scheme, Glaze's marks there (`data-gz-*` attributes, `gz-` parts, Glaze's own frames), and, only when the student ticks **Include the layout of …** (off by default), `outline`: the page's elements as nested `[tag, id, classes, role, children]`. Known structural selectors retain their shape with digit runs replaced by `#`; `perf` (below), and each Glaze frame's in `frameStates` | what the page looked like to Glaze, and how fast it was |
| `logs` | Glaze's own errors, warnings and notes from the local log (below), newest last, with Glaze's file addresses as package paths | what failed |
| `trimmed` | what was cut to fit 1 MiB: `logs` (the number of oldest entries), `outline` (`depth N` or `dropped`) | |

Which page: Settings framed in a school page reports on that page. Settings in its own tab (from the toolbar popup or a
bookmark) reports on the school tab it was opened from, else the school tab last used in that window; the tick names the
site, so the student sees which. A framed Glaze page never calls `tabs.*` (Safari reloads the site's page): the worker does
every tab call (`background.js` `glaze:diag-report`, `diagnostics/report.js`) and reads the page through
`diagnostics/page.js`, run in its frames only then.

`page.perf` is read only while a report is built (`diagnostics/page.js`), in the top frame and each frame Glaze runs in:
`nav` (`ttfb`, `dcl`, `load` in ms, `type`), `age` (ms since the document’s time origin), `dom` (elements), `glaze` (Glaze's own
files recognized from the resource timeline by exact package path: loads `n`, distinct queries `q`, `ms`, `max`, `as`, `bytes` where given),
`longtask`, `loaf` (long animation frames, with `blocking` and, where scripts are named, `scripts` time split
`glaze`/`page`/`unattributed` and `glaze` by file) and `event` (slow events, `interactions`), each `{ n, max, p95, total }`,
and `frames`: a second of visible animation frame intervals (`n`, `p50`, `p95`, `max`, `ms`). A sample cut short
has `partial: true`. Percentiles and the maximum require at least one interval. Hiding the page during sampling gives
`{ hidden: true }`. A key is absent where the browser doesn't have it: WebKit has no `longtask` or `loaf`, and Chromium
lists no extension's loads in a page's timeline and names no extension's scripts in `loaf`. Glaze recognizes exact paths
from the manifest, its page loader, bundled fonts and artwork catalogs. It omits unknown filenames and keeps query values out of the
report. Each document's `scene.imports` counts module import attempts, including retries and media backgrounds. A running
3D scene also gives `three`, the time its three.js import took. A course frame sharing the top page's scene can have zero
imports. The worker waits 1.1 s when a frame is sampling. Each sampler releases its observers and animation callback when
it finishes or reaches its deadline, even if the worker never reads it. Navigation milestones appear once recorded.
The DOM count comes from the same scan that counts Glaze’s marks. At the 20-frame limit, frames with other feature
snapshots take priority over frames that only report performance or scene state.

Before the logs are read, every open school tab (all its frames) and every Glaze page is asked to write what it holds
(`{ type: 'glaze:diag-flush' }`, 1.5 s at most each).

The last pass (`diagnostics/redact.js`) goes over the whole report: emails become `[email]` (the contact field aside),
URLs lose their query and fragment, 24+ characters of a token with a digit and a letter become `[token]`, any string held
under a field named like a secret becomes `[secret]`, and every secret and student text the store holds (AI keys, share
seeds and delete tokens, the mod author key, Drive's page token, course names and nicknames, paper, note and task
titles, account emails) is replaced wherever it turns up: `[secret]`, or `[text]` outside the summary the student wrote.
The review dialog shows the report after this pass, exactly as Send posts it.

## The local log

Glaze keeps its own errors and warnings on the device (`diagnostics/capture.js`), so a report can say what failed:

- Each entry is `{ t, l, c, m, s?, n? }`: time (ms), level (`error`, `warn`, `info`), context (`background`,
  `page:ultra|canvas|moodle|other`, or the Glaze page: `settings`, `popup`, `welcome`, `writer`, `papers`, `reader`,
  `quick`, `offscreen`, `preview`), message (≤ 2000 characters), stack (≤ 4000), and repeats when consecutive entries
  are the same.
- Captured: Glaze's own `console.error` and `console.warn`, uncaught errors and rejections from Glaze's own files, and
  `GZ_DIAG.log(level, message)`. Never the site's own errors, and never mods.
- At capture, URLs lose queries and fragments, long tokens become `[token]` and emails `[email]`.
- `storage.local`: `diag:bg` (the worker, ≤ 200 entries) and `diag:p:<random>` (one per page load or Glaze page, ≤ 100
  entries, with `ctx`, `origin`, `route`, `started`). Entries older than 7 days go, at most 60 page records stay, and
  all of `diag:*` stays under 512 KB. No `diag:*` key goes into **Back up…**, Google Drive sync or Restore.
- `diag:sent`: the reports sent from this device, `{ ref, token, sent }`, newest first, at most 20, for **Delete**.

## Feature state and notices

Errors alone don't explain most problems: a refusal a student sees is no error, and its cause is state. So:

- A feature registers what it knows with `GZ_DIAG.state(name, () => snapshot)`. Nothing runs until a report is built;
  then each snapshot (JSON, at most 32 KB; a throw becomes `{ error }`) goes into `sections.page.state` (the school
  page's top frame), `sections.page.frameStates` (its framed pages) or `sections.background.state` (the worker).
  Snapshots hold ids, counts, flags and reasons, never page text, field values or names.
- When a feature displays a failure, its helper calls `globalThis.GZ_I18N?.notice?.(text, why)`. The warn entry contains
  the packaged English template and, when recognized, the rule or HTTP status. Rendered values stay on screen.
  Unrecognized text contributes only its length. Success and progress messages stay out of the log.
- English pages check template membership through the browser’s default locale. After changing translation keys,
  run `node tools/build/notice-vocabulary.js` and sync the Safari resources.
- `info` entries (routine changes worth knowing later) stay in memory: they're written with the next warning or error,
  or when a report flushes the page, never on their own.

When a student reports a message, find the `notice:` entry in the log, then the state of the feature that said it.

| Snapshot | Where it is in a report | Registered in | What it holds |
| --- | --- | --- | --- |
| `writer` | `page.state` | `writer/page/writer.js` | Writer on, the site, the attempt's kind as the worker was told, boxes given back to the site's editor (`gaveBack`), and per box: kind, mode, frame up and ready, reopens, unsynced, sending or posting, a compact flush, full view, paper |
| `writerSubmit` | `page.state` | `writer/page/writer-submit.js` | a run under way, armed boxes, the last run's outcome, file count and failure code |
| `sidebar` | `page.state` | `navigation/page/sidebar.js` | on, drawn, a failed start and why, mode (`expanded`, `collapsed`, `drawer`, `none`), page family, the account `confirmed` or not, native or Glaze's column, widgets drawn, the record's width, open and dock by widget kind |
| `instant` | `page.state`, `page.frameStates` | `courses/page/instant.js` | on, in a course tab's frame, and this visit: page kind, student known, the copy found (`none`, `unusable`, `usable`), painted, still showing, Ultra's view ready, expired after 20 s, the page failed, kept again |
| `todo` | `page.state` | `planner/page/todo.js` | on the page or in the dock, given back to the site's list (`dead`), student known and confirmed, a request under way, the kept answer's age and counts (complete, partial), task count, the last failure's reason |
| `drive` | `background.state` | `documents/drive-sync.js` | this worker's runs, one running, a push waiting, the last run (kind, time, length, `ok`, its reason), documents passed over by reason |
| `ai` | `background.state` | `ai/broker.js` | open ports, runs under way by feature, runs started in the last minute, each feature's last status answer (allowed, ready, why, provider) |
| `sharing` | `background.state` | `sharing/sessions.js` | surfaces open, a file transfer, the last refresh's sessions by status and error, each relay socket (sessions, open, opens, drops, its retry wait) |
| `scene` | `page.state`, `page.frameStates` | `content/content.js` (with `looks/scene.js` `info`) | the background's kind and scene name, drawn (`on`), shown through from the page around a course frame (`through`), scene imports started (`imports`) and still loading (`pending`), load and drawing retries (`loads`, `draws`), waiting to retry (`failed`), held broken (`bad`), and from the scene: its loop running, `three` (ms its three.js import took), still, scale, the budget guard's `level`, last measured frame `ms` and last `step` (`level`, `scale`, `still`, `ms`, `why`), a lost context, parts drawn |
| `rime` | `background.state` | `ai/providers/local.js`, `ai/local/link.js` | the engine host's link (kind, up, opening, calls under way by operation, the last drop and its reason, the last error's operation, category and reason), the reason the engine is held broken, downloads under way, models listed, measured speeds |

The worker loads features on first use. Their snapshots appear after the corresponding module or live service registers with the collector. A page that still has the earlier log-only collector can load the feature and report its warnings.

## Schema 1

```json
{
  "schema": 1,
  "summary": "what the student typed, 1–4000 characters",
  "contact": "an email for a reply, ≤ 120 characters, or empty",
  "created": "2026-12-03T15:04:05.000Z",
  "glaze": { "version": "4.0.13", "browser": "Chrome 143", "engine": "chromium", "os": "macOS 27.2",
             "channel": "chrome-store", "language": "en-US", "timezone": "America/New_York" },
  "sections": { "environment": {}, "permissions": {}, "sites": {}, "settings": {}, "features": {}, "storage": {},
                "background": {}, "page": {}, "logs": [], "trimmed": {} }
}
```

Every section is optional; a section that could not be read is `{ "error": "unread" }`. The whole report is at most
1 MiB as UTF-8 JSON: the oldest logs go first, then the outline's deepest levels, then the outline.

## Sending and deleting

`settings/editor-report.js` posts from the Settings page (an extension origin, which the server requires):

- `POST https://frostdev.io/glaze/reports/api/submit`, `Content-Type: application/json`, no cookies or referrer →
  `201 { ok, ref: "gr_…", token }`. Errors show the server's own text (`error`, and each of `problems`).
- `POST https://frostdev.io/glaze/reports/api/delete` `{ ref, token }` → `200 { ok }`, or 404 when there is no such report.
  **Delete** in Settings removes it from frostdev.io and from `diag:sent`.
- Firefox asks for the **technical and interaction data** consent (`data_collection: ['technicalAndInteraction']`, an
  optional data collection permission) in Send's click. From an embedded Settings frame, Send opens a dedicated Settings tab with the redacted draft. The student reviews and sends there. Delete also opens the dedicated tab.
- After Send, the reference shows with **Copy**, and **Open a GitHub issue** names it in the issue's body.

frostdev.io keeps a report until 30 days after it is marked fixed or closed, and 180 days at most.

## Reading a report

Maintainers and agents fetch one by its reference:

```sh
tools/dev/glaze-report.sh gr_abcdefghijkl [folder]   # → <folder>/gr_abcdefghijkl.json, then a summary
node tools/dev/glaze-report.js <report.json>          # the summary of a saved file
```

The script runs the gallery container's own CLI over SSH
(`ssh loothing-vps docker exec glaze-gallery node gallery.mjs --glaze-report <ref>`); `--glaze-reports
[open|new|investigating|fixed|closed|all]` there lists them. The summary prints the header, what the student wrote, the
errors and warnings grouped by context, the page, and what the features say is wrong; the JSON has the rest.
