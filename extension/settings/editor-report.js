// Settings → About → Report a problem (docs/diagnostics.md): what went wrong, an email for a reply, and the page's layout
// when the report is about a school page. Review… asks the worker for the report (background.js 'glaze:diag-report',
// diagnostics/report.js): context first, as the section shows (which page: the one this Settings frame is in, else the
// school tab the student came from), then build. The dialog shows all of it; only Send posts it, from this page, to
// frostdev.io (API), and Save file keeps it as a file with no server. A sent report's reference and delete token stay in
// storage.local diag:sent, newest first, for Delete. Firefox asks for technicalAndInteraction data collection in Send's
// click; a Settings frame has no permissions API there, so it opens Settings' own tab with the draft in storage.session
// (diagDraft). Every word reaches the page as textContent. Extension options page only (mount); the rest for node tests.
var GZ_REPORTEDIT = globalThis.GZ_REPORTEDIT || (() => {
  const API = 'https://frostdev.io/glaze/reports/api/';
  const SENT = 'diag:sent', DRAFT = 'diagDraft', KEEP = 20;
  const COLLECT = { data_collection: ['technicalAndInteraction'] };
  const REF = /^gr_[a-z2-7]{12}$/, TOKEN = /^[A-Za-z0-9_-]{43}$/;
  const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

  // What the server said, as it said it: its error, then each problem.
  const said = (json, status) => {
    const problems = isObj(json?.problems) ? Object.entries(json.problems).map(([k, v]) => `${k}: ${v}`) : [];
    const error = typeof json?.error === 'string' ? json.error : '';
    return [error, ...problems].filter(Boolean).join(' · ') || `HTTP ${status}`;
  };
  const post = async (fetch, path, body) => {
    let res;
    try {
      res = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' });
    } catch { return { network: true }; }
    let json = null;
    try { json = await res.json(); } catch { /* no JSON */ }
    return { status: res.status, json };
  };
  // → { ok: true, ref, token } | { ok: false, error, network? }
  const submit = async (report, { fetch }) => {
    const r = await post(fetch, 'submit', report);
    if (r.network) return { ok: false, network: true };
    if (r.status === 201 && r.json?.ok === true && REF.test(r.json.ref) && TOKEN.test(r.json.token)) return { ok: true, ref: r.json.ref, token: r.json.token };
    return { ok: false, error: said(r.json, r.status) };
  };
  // → { ok: true } once the server holds no such report (deleted now, or not there: 404 says both alike).
  const remove = async (ref, token, { fetch }) => {
    const r = await post(fetch, 'delete', { ref, token });
    if (r.network) return { ok: false, network: true };
    if ((r.status === 200 && r.json?.ok === true) || r.status === 404) return { ok: true };
    return { ok: false, error: said(r.json, r.status) };
  };
  const sentList = (raw) => (Array.isArray(raw) ? raw : []).filter((x) => isObj(x) && REF.test(x.ref) && TOKEN.test(x.token) && Number.isFinite(x.sent))
    .map((x) => ({ ref: x.ref, token: x.token, sent: x.sent })).slice(0, KEEP);
  const record = (raw, entry) => [entry, ...sentList(raw).filter((x) => x.ref !== entry.ref)].slice(0, KEEP);
  // The GitHub issue's address with the sent report's reference in its body.
  const issue = (href, ref) => {
    try {
      const u = new URL(href);
      const body = (u.searchParams.get('body') || '').replace(/\n- Report: gr_\w+$/, '');
      u.searchParams.set('body', `${body}\n- Report: ${ref}`);
      return u.href;
    } catch { return href; }
  };

  // The report as the dialog shows it: the student's words, then each section, folded, as names and values.
  const SECTIONS = ['environment', 'permissions', 'sites', 'settings', 'features', 'storage', 'background', 'page', 'logs'];
  const render = (report, { t, when }) => {
    const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k !== null && k !== undefined)); return e; };
    const plain = (v) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'boolean' ? (v ? t('Yes') : t('No')) : String(v));
    const tree = (v, depth = 0) => {
      if (!v || typeof v !== 'object') return document.createTextNode(plain(v));
      if (Array.isArray(v)) {
        if (!v.length) return document.createTextNode('—');
        if (v.every((x) => !x || typeof x !== 'object')) return document.createTextNode(v.map(plain).join(', '));
        if (depth > 4) return el('pre', { textContent: JSON.stringify(v, null, 1) });
        return el('div', {}, ...v.map((x) => tree(x, depth + 1)));
      }
      const keys = Object.keys(v);
      if (!keys.length) return document.createTextNode('—');
      if (depth > 4) return el('pre', { textContent: JSON.stringify(v, null, 1) });
      return el('dl', {}, ...keys.flatMap((k) => [el('dt', { textContent: k }), el('dd', {}, tree(v[k], depth + 1))]));
    };
    const fold = (title, open, ...body) => el('details', { open }, el('summary', { textContent: title }), ...body);
    const outline = (node, depth = 0, out = []) => {
      if (!Array.isArray(node) || out.length > 20000) return out;
      const [tag, id, cls, role, kids] = node;
      out.push(`${'  '.repeat(depth)}${tag}${id ? `#${id}` : ''}${cls ? `.${String(cls).split(' ').join('.')}` : ''}${role ? ` [${role}]` : ''}`);
      for (const k of Array.isArray(kids) ? kids : []) outline(k, depth + 1, out);
      return out;
    };
    const names = { environment: t('Device'), permissions: t('Permissions'), sites: t('School sites'), settings: t('Settings'), features: t('Features'),
      storage: t('Storage'), background: t('Background'), page: t('This page'), logs: t('Log') };
    const s = isObj(report.sections) ? report.sections : {};
    const parts = [
      el('p', { className: 'rp-said', textContent: report.summary || '' }),
      fold('Glaze', true, tree({ ...report.glaze, created: report.created, ...(report.contact && { contact: report.contact }) })),
    ];
    for (const name of [...SECTIONS, ...Object.keys(s).filter((k) => !SECTIONS.includes(k))]) {
      if (!Object.hasOwn(s, name)) continue;
      const v = s[name];
      if (name === 'logs' && Array.isArray(v)) {
        const lines = v.map((e) => `${when(e.t)}  ${e.l}  ${e.c}${e.n > 1 ? ` ×${e.n}` : ''}  ${e.m}${e.s ? `\n    ${String(e.s).split('\n').join('\n    ')}` : ''}`);
        parts.push(fold(`${names.logs} (${v.length})`, false, el('pre', { textContent: lines.join('\n') || '—' })));
      } else if (name === 'page' && isObj(v)) {
        const { outline: o, ...rest } = v;
        parts.push(fold(names.page, false, tree(rest), o ? fold(t('Layout'), false, el('pre', { textContent: outline(o).join('\n') })) : null));
      } else parts.push(fold(names[name] || name, false, tree(v)));
    }
    return parts;
  };

  // t: the editor's words; when(ms): a time; ownTabAt(hash): Settings' own tab, in a frame (options.js).
  const mount = ({ t, when, ownTabAt = null }) => {
    const $ = (q) => document.getElementById(q);
    const form = $('report'), summary = $('report-summary'), contact = $('report-contact'), pageRow = $('report-page'), tick = $('report-outline');
    const status = $('report-status'), dialog = $('report-dialog'), body = $('report-body'), error = $('report-error'), send = $('report-send');
    const list = $('report-sent'), link = $('report-link');
    if (!form || !dialog) return;
    const firefox = location.protocol === 'moz-extension:';
    let ctx = null, report = null, busy = false;
    const say = (text) => { status.textContent = text; };
    const ask = (m) => Promise.resolve().then(() => chrome.runtime.sendMessage({ type: 'glaze:diag-report', ...m })).catch(() => null);

    // Which page the report is about, each time the section shows.
    let contextRequest = 0;
    const context = async () => {
      const request = ++contextRequest;
      const r = await ask({ op: 'context' });
      if (request !== contextRequest) return;
      if (ctx?.page?.origin !== r?.page?.origin || ctx?.tab !== r?.tab) tick.checked = false;
      ctx = r?.ok ? r : null;
      const host = ctx?.page?.origin ? new URL(ctx.page.origin).host : '';
      pageRow.hidden = !host;
      if (!host) tick.checked = false;
      $('report-outline-label').textContent = host ? t('Include the layout of {site}', { site: host }) : '';
    };
    if (typeof IntersectionObserver === 'function') new IntersectionObserver((seen) => { if (seen.some((e) => e.isIntersecting)) context(); }).observe(form);
    else context();

    const env = () => ({
      screen: { w: screen.width, h: screen.height }, viewport: { w: innerWidth, h: innerHeight }, dpr: devicePixelRatio,
      scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      contrast: matchMedia('(prefers-contrast: more)').matches ? 'more' : matchMedia('(prefers-contrast: less)').matches ? 'less' : 'no-preference',
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!summary.value.trim()) { say(t('Say what went wrong.')); summary.focus(); return; }
      if (contact.value && !contact.checkValidity()) { say(t('That email address doesn’t look right.')); contact.focus(); return; }
      busy = true; say(t('Gathering…'));
      try {
        const r = await ask({ op: 'build', summary: summary.value, contact: contact.value.trim(), outline: !pageRow.hidden && tick.checked, tab: ctx?.tab ?? null, origin: ctx?.page?.origin, env: env() });
        if (!r?.ok || !isObj(r.report)) { say(t('Glaze couldn’t gather the report.')); return; }
        report = r.report;
        body.replaceChildren(...render(report, { t, when }));
        error.textContent = '';
        say('');
        dialog.showModal();
        body.scrollTop = 0;
      } finally { busy = false; }
    });

    $('report-save').addEventListener('click', () => {
      if (!report) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `glaze-report-${report.created.slice(0, 19).replace(/[:T]/g, '-')}.json` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });

    const keepDraft = () => Promise.resolve().then(() => chrome.storage.session.set({ [DRAFT]: { summary: summary.value, contact: contact.value, outline: tick.checked, at: Date.now() } })).catch(() => {});
    send.addEventListener('click', async () => {
      if (!report || send.disabled) return;
      const reviewed = report;
      send.disabled = true;
      busy = true;
      try {
        if (firefox) {
          if (typeof chrome.permissions?.request !== 'function') {
            if (ownTabAt) { await keepDraft(); dialog.close(); ownTabAt('#about/glaze'); }
            else error.textContent = t('Firefox didn’t allow sending it.');
            return;
          }
          let yes = false;
          try { yes = await chrome.permissions.request(COLLECT); } catch { /* refused */ }
          if (!yes) { error.textContent = t('Firefox didn’t allow sending it.'); return; }
        }
        if (!dialog.open || report !== reviewed) return;
        error.textContent = t('Sending…');
        const r = await submit(reviewed, { fetch: (u, i) => fetch(u, i) });
        if (!r.ok) { error.textContent = r.network ? t('Couldn’t reach frostdev.io.') : r.error; return; }
        const { [SENT]: raw } = await chrome.storage.local.get(SENT);
        await chrome.storage.local.set({ [SENT]: record(raw, { ref: r.ref, token: r.token, sent: Date.now() }) });
        dialog.close();
        report = null; summary.value = ''; tick.checked = false;
        $('report-ref').textContent = r.ref;
        $('report-ref-row').hidden = false;
        link.href = issue(link.href, r.ref);
        say(t('Sent.'));
        draw();
      } finally { busy = false; send.disabled = false; }
    });
    dialog.addEventListener('close', () => { report = null; body.replaceChildren(); });
    $('report-cancel').addEventListener('click', () => { report = null; });
    $('report-copy').addEventListener('click', () => {
      Promise.resolve().then(() => navigator.clipboard.writeText($('report-ref').textContent)).then(() => say(t('Copied.')), () => {});
    });

    const day = (ms) => when(ms);
    const draw = async () => {
      const { [SENT]: raw } = await chrome.storage.local.get(SENT).catch(() => ({}));
      const sent = sentList(raw);
      $('report-sent-title').hidden = !sent.length;
      list.replaceChildren(...sent.map((x) => {
        const li = document.createElement('li');
        const name = Object.assign(document.createElement('span'), { className: 'name' });
        name.append(Object.assign(document.createElement('code'), { textContent: x.ref, translate: false }), Object.assign(document.createElement('small'), { textContent: day(x.sent) }));
        const del = Object.assign(document.createElement('button'), { type: 'button', textContent: t('Delete') });
        del.setAttribute('aria-label', t('Delete {name}', { name: x.ref }));
        del.addEventListener('click', async () => {
          del.disabled = true;
          try {
            const r = await remove(x.ref, x.token, { fetch: (u, i) => fetch(u, i) });
            if (!r.ok) { say(r.network ? t('Couldn’t reach frostdev.io.') : r.error); return; }
            const { [SENT]: now } = await chrome.storage.local.get(SENT);
            await chrome.storage.local.set({ [SENT]: sentList(now).filter((y) => y.ref !== x.ref) });
            if ($('report-ref').textContent === x.ref) $('report-ref-row').hidden = true;
            say(t('Deleted.'));
            draw();
          } finally { del.disabled = false; }
        });
        li.append(name, del);
        return li;
      }));
    };
    draw();
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch[SENT]) draw(); });

    // A draft a Settings frame left for this tab (Firefox, above).
    Promise.resolve().then(() => chrome.storage.session?.get(DRAFT)).then((got) => {
      const d = got?.[DRAFT];
      if (!isObj(d)) return;
      chrome.storage.session.remove(DRAFT).catch(() => {});
      if (!(Date.now() - d.at < 10 * 60e3)) return;
      summary.value = String(d.summary || '').slice(0, 4000); contact.value = String(d.contact || '').slice(0, 120); tick.checked = false;
    }).catch(() => {});
  };

  return { API, SENT, KEEP, COLLECT, submit, remove, sentList, record, issue, render, mount };
})();
if (typeof module !== 'undefined') module.exports = GZ_REPORTEDIT;
