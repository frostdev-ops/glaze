// The maintainer's summary of a problem report (tools/dev/glaze-report.js), on a synthetic report.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { summary } = require('../../tools/dev/glaze-report.js');
const FIXTURE = path.join(__dirname, '../fixtures/diag-report.json');

test('the summary: header, the student\'s words, errors and warnings by context, the page, what the features say', () => {
  const text = summary(require(FIXTURE));
  const lines = text.split('\n');
  assert.equal(lines[0], 'Glaze 4.0.13 · Chrome 143 (chromium) · macOS 27.2 · chrome-store · en-US · America/New_York');
  assert.equal(lines[1], 'Sent 2026-12-03T15:04:05.000Z · reply to student@example.edu');
  assert.match(text, /Summary\n {4}Writer's Submit button does nothing on the assignment page\.\n {4}It worked yesterday\./);
  assert.match(text, /Errors and warnings \(3\)\n {2}page:ultra\n {4}2025-12-03 15:00:01 warn  Writer: no submit sheet yet \(×3\)\n {4}2025-12-03 15:00:03 ERROR Writer: submit timed out\n {2}writer\n {4}2025-12-03 15:00:02 ERROR TypeError: Cannot read properties of null \(reading 'click'\)\n {8}at submit \(writer\/writer-submit\.js:120:5\)/);
  assert.ok(!text.includes('started'), 'info lines stay in the JSON');
  assert.match(text, /Page\n {2}ultra https:\/\/school\.example\/ultra\/courses\/:id\/outline · from Settings in the page · 3 frame\(s\)\n {2}viewport 1280×800 · dark\n {2}marks: data-gz-writer×1\n {2}parts: gz-wr×4\n {2}Glaze frames: writer\.html×1\n {2}outline: 1 elements/);
  for (const line of ['AI on · openai, custom (no key)', 'AI call writer-feedback: error auth 401', 'Drive sync problem: quota', 'Mods: abcdefghijklmnop@1.2.0 (off) declarative',
    'Trimmed to fit: {"logs":12}', 'Section storage could not be read']) assert.ok(lines.includes(`  ${line}`), line);
});

test('the command prints the same summary from the file', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '../../tools/dev/glaze-report.js'), FIXTURE], { encoding: 'utf8' });
  assert.equal(out, `${summary(require(FIXTURE))}\n`);
});

test('a report with nothing but its header still prints', () => {
  const text = summary({ schema: 1, summary: 'x' });
  assert.match(text, /Errors and warnings \(0\)\n {2}none/);
  assert.match(text, /Page\n {2}none/);
  assert.match(text, /Features\n {2}nothing to note/);
});


test('the maintainer summary renders terminal controls as inert text', () => {
  const r = { summary: 'hello\u001b[31m \r other', sections: { logs: [{ t: 1, l: 'warn', c: 'page', m: 'm\u009b' }] } };
  assert.doesNotMatch(summary(r), /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
});


test('the reader tolerates invalid dates and malformed optional feature collections', () => {
  const s = { logs: [{ t: 1e100, l: 'error', m: 'example' }], features: { ai: { connections: [null], calls: { error: 'unread' } }, mods: [null] } };
  assert.match(summary({ summary: 'still readable', sections: s }), /still readable/);
});


test('a bad fetch leaves the previous report file intact', (t) => {
  const fs = require('node:fs'), os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glaze-report-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ref = 'gr_abcdefghijkl', saved = path.join(dir, ref + '.json');
  fs.copyFileSync(FIXTURE, saved);
  fs.writeFileSync(path.join(dir, 'ssh'), '#!/bin/sh\necho unavailable\n', { mode: 0o700 });
  const cli = path.join(__dirname, '../../tools/dev/glaze-report.sh');
  const run = require('node:child_process').spawnSync(cli, [ref, dir], { env: { ...process.env, PATH: dir + ':' + process.env.PATH } });
  assert.notEqual(run.status, 0);
  assert.equal(fs.readFileSync(saved, 'utf8'), fs.readFileSync(FIXTURE, 'utf8'));
});
