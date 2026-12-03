#!/usr/bin/env node
// A problem report (docs/diagnostics.md, schema 1) as a maintainer reads it first: who and where, what the student said,
// the errors and warnings by where they came from, the page, and what the features say is wrong. The JSON has the rest.
//   node tools/dev/glaze-report.js <report.json>
const fs = require('node:fs');

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const rows = (v) => Array.isArray(v) ? v.filter(isObj) : [];
const time = (t) => (Number.isFinite(t) && Number.isFinite(new Date(t).getTime()) ? new Date(t).toISOString().replace('T', ' ').slice(0, 19) : '?');
const indent = (text, pad = '    ') => String(text).split('\n').map((l) => pad + l).join('\n');

const summary = (r) => {
  const g = isObj(r.glaze) ? r.glaze : {}, s = isObj(r.sections) ? r.sections : {};
  const out = [];
  out.push(`Glaze ${g.version || '?'} · ${g.browser || '?'} (${g.engine || '?'}) · ${g.os || '?'} · ${g.channel || '?'} · ${g.language || '?'} · ${g.timezone || '?'}`);
  out.push(`Sent ${r.created || '?'}${r.contact ? ` · reply to ${r.contact}` : ''}`);
  out.push('', 'Summary', indent(r.summary || ''));

  const logs = (Array.isArray(s.logs) ? s.logs : []).filter((e) => e?.l === 'error' || e?.l === 'warn');
  out.push('', `Errors and warnings (${logs.length})`);
  const by = new Map();
  for (const e of logs) { const c = e.c || 'other'; if (!by.has(c)) by.set(c, []); by.get(c).push(e); }
  for (const [c, list] of by) {
    out.push(`  ${c}`);
    for (const e of list) {
      out.push(`    ${time(e.t)} ${e.l === 'error' ? 'ERROR' : 'warn '} ${e.m}${e.n > 1 ? ` (×${e.n})` : ''}`);
      if (e.s) out.push(indent(e.s, '        '));
    }
  }
  if (!logs.length) out.push('  none');

  const p = s.page;
  out.push('', 'Page');
  if (isObj(p)) {
    out.push(`  ${p.lms || '?'} ${p.origin || ''}${p.route || ''} · from ${p.frame === 'embedded' ? 'Settings in the page' : 'another tab'} · ${p.frames ?? '?'} frame(s)`);
    if (p.viewport) out.push(`  viewport ${p.viewport.w}×${p.viewport.h} · ${p.scheme || '?'}`);
    const marks = Object.entries(p.glaze?.marks || {}).map(([k, n]) => `${k}×${n}`), parts = Object.entries(p.glaze?.parts || {}).map(([k, n]) => `${k}×${n}`);
    if (marks.length) out.push(`  marks: ${marks.join(', ')}`);
    if (parts.length) out.push(`  parts: ${parts.join(', ')}`);
    if (Object.keys(p.glaze?.frames || {}).length) out.push(`  Glaze frames: ${Object.entries(p.glaze.frames).map(([k, n]) => `${k}×${n}`).join(', ')}`);
    if (p.outline) out.push(`  outline: ${p.outlineNodes ?? '?'} elements${p.outlineCut ? ' (cut)' : ''}`);
  } else out.push('  none');

  const f = isObj(s.features) ? s.features : {};
  const notes = [];
  const connections = rows(f.ai?.connections);
  if (f.ai) notes.push(`AI ${f.ai.on ? 'on' : 'off'}${connections.length ? ` · ${connections.map((c) => `${c.id}${c.key ? '' : ' (no key)'}`).join(', ')}` : ''}`);
  for (const c of rows(f.ai?.calls).filter((x) => x?.state === 'error' || x?.category)) notes.push(`AI call ${c.task || '?'}: ${c.state || '?'} ${c.category || ''} ${c.status ?? ''}`.trim());
  if (f.google?.drive?.problem) notes.push(`Drive sync problem: ${f.google.drive.problem}`);
  if (f.google?.calendar?.error) notes.push(`Calendar sync error: ${f.google.calendar.error}`);
  if (f.agents?.on) notes.push(`Agent access on · link ${f.agents.link || '?'} · ${f.agents.apps} app(s)`);
  if (rows(f.mods).length) notes.push(`Mods: ${rows(f.mods).map((m) => `${m.id}@${m.version}${m.enabled ? '' : ' (off)'} ${m.kind}`).join(', ')}`);
  if (isObj(s.trimmed) && Object.keys(s.trimmed).length) notes.push(`Trimmed to fit: ${JSON.stringify(s.trimmed)}`);
  for (const [name, v] of Object.entries(s)) if (isObj(v) && v.error === 'unread') notes.push(`Section ${name} could not be read`);
  out.push('', 'Features', ...(notes.length ? notes.map((n) => `  ${n}`) : ['  nothing to note']));
  return out.join('\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
};

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node tools/dev/glaze-report.js <report.json>'); process.exit(2); }
  try {
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isObj(report) || report.schema !== 1 || typeof report.summary !== 'string') throw new Error();
    console.log(summary(report));
  } catch {
    console.error('Could not read a schema 1 Glaze report.');
    process.exitCode = 1;
  }
}
module.exports = { summary };
