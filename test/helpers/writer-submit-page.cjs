// The submit page module over the probed DOM; uploads and native clicks are recorded independently.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { El } = require('../stand-in-dom.js');
const { parse } = require('../fixture-dom.js');
const L = require('../../extension/writer/writer-submit.js');
// GZ_DIAG (diagnostics/capture.js) as a report reads it: each feature's snapshot by name, and the log.
const diagOf = () => { const d = { states: new Map(), logs: [], state: (k, f) => d.states.set(k, f), log: (l, m) => d.logs.push([l, m]) }; return d; };
// settings: what the module reads through GZ_CTX (enhance.writerUploads catches Ultra's own file area). full: the paper's
// view (writer/page/writer.js box.full); false, its compact box. off: Ultra turns its editor off from an upload until
// settle() (live Ultra while it saves the attempt's files); Quill drops a write meanwhile.
module.exports = ({ off = false, listed = true, enabled = true, worker, settings = null, full = true, unchanged = () => true, hash = (...args) => crypto.subtle.digest(...args) } = {}) => {
  const diag = diagOf();
  const doc = { activeElement: null }, sent = [], uploads = [], clicks = [], timers = new Map(), hashes = new Set();
  const digest = (...args) => { const p = hash(...args); hashes.add(p); p.finally(() => hashes.delete(p)); return p; };
  doc.root = new El('html', doc); doc.documentElement = doc.root;
  doc.body = parse(fs.readFileSync(path.join(__dirname, '../fixtures/ultra-writer-attempt.html'), 'utf8'), doc);
  for (const n of ['querySelector', 'querySelectorAll', 'addEventListener', 'removeEventListener', 'dispatchEvent']) doc[n] = El.prototype[n].bind(doc.root);
  const editor = doc.querySelector('#bb-editorassignment-attempt-authoring-submission');
  const location = { origin: 'https://school.blackboard.com', pathname: '/ultra/courses/_101_1/assessment/_7_1/attempt/create', get href() { return this.origin + this.pathname; } };
  let owned = true, clock = Date.now(), id = 0;
  const box = { id: 'gzw-test', editor, kind: 'assignment', mode: 'paper', full, path: location.pathname, context: { paper: { school: 'school.blackboard.com', user: '_900_1', course: '_101_1', content: '_7_1' } }, frame: { focus() {} }, port: { postMessage: (m) => {
    sent.push(m);
    if (m.type === 'submit:verify') hear({ type: 'submit:verified', request: m.request, ok: unchanged() });
  } } };
  box.frame = new El('iframe', doc); doc.body.append(box.frame); box.ready = true;
  for (const e of doc.root.all()) e.getClientRects = () => [e.getBoundingClientRect()];
  const fire = (target, type, more = {}) => {
    const ev = { type, target, button: 0, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...more };
    doc.dispatchEvent(ev);
    if (!ev.stopped && type === 'click') clicks.push(target);
    return ev;
  };
  doc.fire = fire;
  const button = () => L.footer(editor).submit;
  const setEnabled = (on) => { const b = button(); b.disabled = !on; if (on) { b.removeAttribute('disabled'); b.className = ''; } else b.setAttribute('disabled', ''); };
  setEnabled(enabled);
  // removable: Ultra's own row, its × asking to confirm the delete (live Ultra 4001.4, 2026-11-14); deleted names in deletes.
  const deletes = [];
  const addRow = (name, { removable = false } = {}) => {
    const row = new El('span', doc); row.textContent = name; row.getClientRects = () => [{}];
    if (!removable) { L.areaOf(editor).append(row); return row; }
    const holder = new El('div', doc), x = new El('button', doc);
    x.setAttribute('data-analytics-id', `assignment.attempt.authoring.fileUpload.fileViewer.${name}.deleteFile`);
    const asked = (e) => {
      if (e.target !== x) return;
      const d = new El('div', doc), ok = new El('button', doc);
      d.setAttribute('role', 'dialog');
      ok.setAttribute('data-analytics-id', 'assignment.attempt.authoring.fileUpload.confirm.delete.dialog.dialog.confirm.button');
      const sure = (f) => { if (f.target !== ok) return; doc.removeEventListener('click', sure); deletes.push(name); holder.remove(); d.remove(); };
      doc.addEventListener('click', sure);
      d.append(ok); doc.body.append(d);
    };
    doc.addEventListener('click', asked);
    holder.append(row, x); L.areaOf(editor).append(holder);
    return row;
  };
  L.uploadInput(L.areaOf(editor)).addEventListener('change', (e) => { const file = e.target.files[0]; file.savesBefore = saves.length; file.settled = !!status.firstElementChild && !status.firstElementChild.firstElementChild; uploads.push(file); if (off) editor.setAttribute('contenteditable', 'false'); if (listed) addRow(file.name); });
  const ctx = vm.createContext({ document: doc, location, console, ArrayBuffer, Uint8Array, File, Event, CustomEvent, crypto: { randomUUID: () => crypto.randomUUID(), subtle: { digest } },
    Date: class extends Date { static now() { return clock; } },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: (n) => timers.delete(n),
    DataTransfer: class { constructor() { this.files = []; this.items = { add: (f) => this.files.push(f) }; } },
    DragEvent: class { constructor(type, o = {}) { Object.assign(this, o, { type }); } },
    GZ_WRITER_SUBMIT_LIB: L, GZ_WRITER_ULTRA: { kindOf: () => 'assignment', editable: (ed) => ed.getAttribute('contenteditable') === 'true' },
    chrome: { runtime: { sendMessage: worker || (async () => ({ ok: true })) } },
    GZ_DIAG: diag,
  });
  // Stand-in Event has no target setter. The real DOM supplies it during dispatch.
  const setText = (text) => { editor.replaceChildren(...text.replace(/\n$/, '').split('\n').map((line) => { const p = new El('p', doc); p.textContent = line; return p; })); };
  // Ultra saves the attempt as its box changes: a spinner in its footer's status, then a status drawn anew (live: "Last
  // saved 2:56:04 PM" once the save returns).
  const status = doc.querySelector('footer [class*="makeStylesstatus-"]'), saves = [];
  const said = () => { const d = new El('div', doc); d.setAttribute('role', 'status'); d.textContent = `Last saved ${saves.length}`; status.replaceChildren(d); };
  const saved = () => {
    saves.push(editor.textContent);
    const spin = new El('div', doc), ring = new El('div', doc); spin.setAttribute('role', 'status'); spin.append(ring); status.replaceChildren(spin);
    timers.set(++id, { fn: said, ms: 2000 });
  };
  doc.addEventListener('gz-writer:set', (e) => { const m = JSON.parse(e.detail); const was = editor.textContent; if (editor.getAttribute('contenteditable') === 'true') setText(m.delta.map((o) => o.insert).join('')); if (editor.textContent !== was) saved(); doc.dispatchEvent(new CustomEvent('gz-writer:done', { detail: JSON.stringify({ id: m.id, ok: true }) })); });
  const input = L.uploadInput(L.areaOf(editor));
  input.dispatchEvent = (e) => { for (const l of input.listeners.filter((x) => x.type === e.type)) l.f({ type: e.type, target: input }); return true; };
  vm.runInContext(fs.readFileSync(process.env.WRITER_SUBMIT_SOURCE || path.join(__dirname, '../../extension/writer/page/writer-submit.js'), 'utf8'), ctx);
  const ok = () => owned;
  const hear = (m) => ctx.GZ_WRITER_SUBMIT.hear(box, m, settings ? { settings: () => settings } : {}, ok);
  hear({ type: 'submit:arm' });
  const flush = async () => { for (let i = 0; i < 15; i++) { await Promise.all([...hashes]); await new Promise(setImmediate); } };
  const tick = async (ms = 1000) => { clock += ms; for (const [n, t] of [...timers]) { timers.delete(n); t.fn(); } await flush(); };
  const go = async (extra = {}) => { hear({ type: 'submit:go', run: 1, key: 'school.blackboard.com|_900_1|_101_1|_7_1', name: 'Rivera_Essay2.docx', bytes: new Uint8Array([1, 2, 3]).buffer, note: '', text: null, until: clock + 80000, ...extra }); await flush(); };
  return { diag, deletes, saves, uploadedAfter: () => uploads.map(() => saves.length), settle: () => editor.setAttribute('contenteditable', 'true'), doc, ctx, box, sent, uploads, clicks, fire, hear, go, flush, tick, addRow, button, setEnabled, setText, input, timers, own: (v) => { owned = v; }, now: () => clock };
};
