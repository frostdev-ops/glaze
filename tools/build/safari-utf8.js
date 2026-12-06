#!/usr/bin/env node
// Safari's background page (the one it makes from manifest.background.scripts) has no charset and its extension files come
// without one, so each script there decodes as windows-1252: navlayout.js's Cyrillic keys threw "Invalid character '°'"
// on every wake, and every string past ASCII came out garbled (a student's report, 2026-12-06). A UTF-8 byte order mark
// decides a script's encoding first, and JavaScript reads it as whitespace, so every staged script past ASCII starts with one.
//   node tools/build/safari-utf8.js <staged Safari Resources folder>
const fs = require('fs');
const path = require('path');

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const mark = (dir) => {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { n += mark(f); continue; }
    if (!e.name.endsWith('.js')) continue;
    const b = fs.readFileSync(f);
    if (b.subarray(0, 3).equals(BOM) || !b.some((x) => x > 0x7f)) continue;
    fs.writeFileSync(f, Buffer.concat([BOM, b]));
    n++;
  }
  return n;
};

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    console.error('usage: node tools/build/safari-utf8.js <staged Safari Resources folder>');
    process.exit(2);
  }
  mark(dir);
}

module.exports = { BOM, mark };
