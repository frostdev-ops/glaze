// Classic and module script tags, including the ordered entries run by core/i18n-boot.js.
module.exports = (html) => {
  const scripts = [];
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = tag.match(/\ssrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (src) scripts.push(src);
    const then = tag.match(/\sdata-then\s*=\s*["']([^"']+)["']/i)?.[1];
    if (then) scripts.push(...then.trim().split(/\s+/));
  }
  return scripts;
};
