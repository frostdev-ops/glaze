// Browser i18n reads the packaged default locale when a message has no locale-specific override.
const messages = require('../../extension/_locales/en/messages.json');
module.exports = name => messages[name]?.message.replaceAll('$$', () => '$') || '';
