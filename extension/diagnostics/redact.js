// A diagnostic report's last pass before anyone sees it (diagnostics/report.js, docs/diagnostics.md): every string in it
// loses emails (→ [email], the contact field aside), URL queries and fragments, long tokens (→ [token]) and every secret
// the store holds (→ [secret]); a field named like a secret holds [secret] whatever it was; the student's own text the store
// holds (course names, papers, notes, tasks, memories) → [text], outside the summary they wrote. Settings values pass only
// when safe (value). route() is a page's path with its ids as :id. Classic script for the worker; module.exports for node.
var GZ_DIAG_REDACT = globalThis.GZ_DIAG_REDACT || (() => {
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/g;
  const URL_RE = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\/)[^\s"'<>]+/gi;
  // 24+ of a token's characters, with a digit and a letter among them: a key or a token, not a long name or host.
  const TOKEN = /[A-Za-z0-9_-]{24,}/g;
  // A field whose name says it holds a secret; the storage section's own names (bytes, count) never match.
  const SECRET_KEY = /(^|[^a-z])(api[-_]?key|key|keys|secret|token|tokens|password|passphrase|refresh|bearer|authorization|cookie|pairing|pair|credential|private)s?$|apikey|accesstoken|refreshtoken|idtoken|deletetoken|editkey|sharekey|(?:secret|password|token|privatekey|credential)s?$/i;
  const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // A URL without its query and fragment.
  const bare = (u) => u.split(/[?#]/, 1)[0].replace(/(:\/\/)[^/]*@/, '$1');
  // One string, scrubbed. o: { secrets: RegExp|null, texts: RegExp|null, email: keep emails }.
  const scrub = (s, o = {}) => {
    let out = String(s).replace(URL_RE, bare).replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [secret]');
    if (o.secrets) out = out.replace(o.secrets, '[secret]');
    if (o.texts) out = out.replace(o.texts, '[text]');
    if (!o.email) out = out.replace(EMAIL, '[email]');
    return out.replace(TOKEN, (word) => /\d/.test(word) && /[a-z]/i.test(word) ? '[token]' : word);
  };
  // Exact strings, longest first, as one pattern; shorter than `min` they say too little to look for.
  const pattern = (list, min) => {
    const words = [...new Set((list || []).filter((x) => typeof x === 'string').map((x) => x.trim()).filter((x) => x.length >= min))]
      .sort((a, b) => b.length - a.length);
    return words.length ? new RegExp(words.map(escape).join('|'), 'g') : null;
  };

  // The whole report, as a new object. known: { secrets: [strings], texts: [strings] } from the store (report.js known).
  const report = (r, known = {}, { schemaKeys = false } = {}) => {
    const secrets = pattern(known.secrets, 1), texts = pattern(known.texts, 4);
    const walk = (v, key, depth) => {
      if (key !== null && SECRET_KEY.test(key) && v && (typeof v === 'string' || typeof v === 'object')) return '[secret]';
      if (typeof v === 'string') return scrub(v, { secrets, texts });
      if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
      // A layout nests both a node and its children array at each of its 40 levels.
      if (depth > 90) return null;
      if (Array.isArray(v)) return v.map((x) => walk(x, null, depth + 1));
      if (isObj(v)) {
        const out = {};
        for (const [k, x] of Object.entries(v)) if (x !== undefined) out[schemaKeys ? k : scrub(k, { secrets, texts })] = walk(x, k, depth + 1);
        return out;
      }
      return null;
    };
    const out = walk({ ...r, summary: undefined, contact: undefined }, null, 0);
    // The student's own words: no secret, email, query or token, but their course names stay; the contact stays an email.
    return {
      ...(r.schema !== undefined && { schema: r.schema }),
      summary: scrub(String(r.summary ?? ''), { secrets }),
      contact: /^[^\s@]+@[^\s@]+$/.test(r.contact || '') && scrub(r.contact, { secrets, email: true }) === r.contact ? r.contact : '',
      ...out,
    };
  };

  // A setting's value as the report holds it: booleans, numbers, colors and short enums as they are; any other string as
  // "[text, N chars]"; objects and arrays walked, a field named like a secret as [secret].
  const COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/-]+\)|transparent|currentcolor)$/i;
  const ENUM = /^[a-z][a-z0-9]*([-_.][a-z0-9]+)*$/i;
  const value = (v, key = null, depth = 0) => {
    if (typeof v === 'boolean' || v === null) return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string') {
      if (key !== null && SECRET_KEY.test(key) && v) return '[secret]';
      return COLOR.test(v) || (v.length <= 24 && ENUM.test(v)) ? v : `[text, ${v.length} chars]`;
    }
    if (depth > 8) return '[nested]';
    if (Array.isArray(v)) return v.length > 50 ? `[list, ${v.length} items]` : v.map((x) => value(x, null, depth + 1));
    if (isObj(v)) {
      const keys = Object.keys(v);
      if (keys.length > 200) return `[object, ${keys.length} keys]`;
      // Keys that aren't plain names (an origin, a course id) say where; only their count goes.
      const out = {};
      let other = 0;
      for (const k of keys) {
        if (k.length <= 40 && /^[A-Za-z_$][\w$-]*$/.test(k) && !/^_?\d|_\d+_\d+/.test(k)) out[k] = /^(names|nicknames|titles)$/i.test(k) && isObj(v[k]) ? `[names, ${Object.keys(v[k]).length}]` : value(v[k], k, depth + 1);
        else other++;
      }
      if (other) out['[other keys]'] = other;
      return out;
    }
    return null;
  };

  // Every string held under a field named like a secret, anywhere in `v`: what the last pass looks for elsewhere.
  const secretsIn = (v, key = null, out = [], depth = 0) => {
    if (typeof v === 'string') { if (key !== null && SECRET_KEY.test(key) && v) out.push(v); return out; }
    if (!v || typeof v !== 'object' || depth > 20) return out;
    for (const [k, x] of Array.isArray(v) ? v.map((x) => [key, x]) : Object.entries(v)) secretsIn(x, key && SECRET_KEY.test(key) ? key : k, out, depth + 1);
    return out;
  };

  // A path with its ids as :id (a number, an Ultra _123_1, a uuid, or any segment with a digit run of 5+ or a long token).
  // A file's or a page's own name (spaces, escapes, a document's extension, a long slug) as :name.
  const routes = new Set('ultra course courses assignments assignment submissions grades gradebook files folders pages modules announcements discussions discussion_topics calendar dashboard users groups quizzes outline content assessment assessments attempts messages stream activity profile settings learn mod forum assign quiz book resource page view.php index.php user.php course.php login'.split(' '));
  const route = (path) => String(path || '/').split(/[?#]/, 1)[0].split('/').map((seg) => {
    if (!seg || routes.has(seg)) return seg;
    return /^(?:\d+|_\d+_\d+|[0-9a-f]{8}-[0-9a-f-]{27})$/i.test(seg) ? ':id' : ':name';
  }).join('/').slice(0, 300);

  return { EMAIL, TOKEN, SECRET_KEY, scrub, report, value, route, secretsIn };
})();
if (typeof module !== 'undefined') module.exports = GZ_DIAG_REDACT;
