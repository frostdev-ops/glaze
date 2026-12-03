// Regenerate the English default-locale messages used by core/i18n.js to recognize notice templates.
// Every packaged translation catalog has the same English keys (test/platform/i18n.test.js).
const fs = require('node:fs');
const path = require('node:path');

function noticeVocabulary(keys) {
  const buckets = Array.from({ length: 64 }, () => []);
  for (const key of [...keys].sort()) {
    if (!key || /[\r\n\u2028\u2029]/u.test(key)) throw Error('A notice template must occupy one nonempty line');
    buckets[key.charCodeAt(0) % 64].push(key.replaceAll('$', () => '$$'));
  }
  const messages = {};
  for (const [index, keys] of buckets.entries()) {
    if (keys.length) messages[`notice_templates_${index}`] = { message: keys.join('\n') };
  }
  return messages;
}

if (require.main === module) {
  require('../../extension/i18n/de.js');
  const file = path.join(__dirname, '../../extension/_locales/en/messages.json');
  const messages = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const id of Object.keys(messages)) if (id.startsWith('notice_templates_')) delete messages[id];
  Object.assign(messages, noticeVocabulary(Object.keys(globalThis.GZ_LANGS.de)));
  fs.writeFileSync(file, JSON.stringify(messages, null, 2) + '\n');
}

module.exports = { noticeVocabulary };
