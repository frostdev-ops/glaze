// A tab whose page is an Ultra page with Glaze's course tabs in it (navigation/page/coursetabs.js), as the worker's scripts
// find it: chrome.tabs.get and chrome.scripting.executeScript (test/helpers/worker-env.cjs) over the frames a test describes.
// Each function the worker injects runs from its source, as a browser runs it, in a stand-in for that frame's window.
//   tab.top = { url, doc, glaze (Glaze's content script is there; default true), on (and on; default true) }
//   tab.frames[id] = { doc, href, kind (what Glaze reads the attempt as; default 'assignment'), parent (0 or a frame id;
//     default 0), owned (its element is one the page's Glaze made and holds; default true), name (that element's name;
//     default gz-ctab:_101_1), loadedAt (the address its document loaded at: Chrome's sender.url; default href) }
// A frame on another origin than its parent has no frameElement, as in a browser. The top's GZ_CTABS.seat keeps the
// contract of the real one (test/navigation/coursetabs-seat.test.js): the cid of an element it holds that bears the mark.
const vm = require('node:vm');

module.exports = (w, tab) => {
  tab.id ??= 5;
  const element = (f) => (f.element ||= { localName: 'iframe', attrs: new Map(),
    get name() { return f.name ?? 'gz-ctab:_101_1'; },
    setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k) ?? null; },
    hasAttribute(k) { return this.attrs.has(k); }, removeAttribute(k) { this.attrs.delete(k); } });
  const frameOf = (id) => (id === 0 ? { doc: tab.top.doc, href: tab.top.url } : tab.frames[id]);
  // A frame's window as another frame sees it: its address, parent and top.
  const views = new Map();
  const view = (id) => {
    if (views.has(id)) return views.get(id);
    const f = () => frameOf(id);
    const v = { get location() { return { href: f().href, origin: new URL(f().href).origin }; } };
    Object.defineProperty(v, 'parent', { get: () => (id === 0 ? v : view(f().parent ?? 0)) });
    Object.defineProperty(v, 'top', { get: () => view(0) });
    views.set(id, v);
    return v;
  };
  const top = view(0);
  const seat = (mark) => {
    const name = `data-gz-seat-${mark}`;
    const mine = Object.values(tab.frames).filter((f) => (f.parent ?? 0) === 0 && f.owned !== false).map(element);
    const found = mine.find((e) => e.hasAttribute(name));
    for (const f of Object.values(tab.frames)) element(f).removeAttribute(name);
    return found && /^gz-ctab:_\d+_\d+$/.test(found.name) ? found.name.slice(8) : '';
  };
  const run = async (id, func, args = []) => {
    const f = frameOf(id), own = new URL(f.href).origin;
    const g = vm.createContext({ URL, location: { href: f.href, origin: own }, origin: own, document: {},
      GZ_WRITER_ULTRA: { pageKind: () => (id === 0 ? tab.top.kind ?? '' : f.kind ?? 'assignment') } });
    vm.runInContext('globalThis.window = globalThis', g);
    g.top = id === 0 ? g : top;
    g.parent = id === 0 ? g : view(f.parent ?? 0);
    const parentOrigin = id === 0 ? null : new URL(frameOf(f.parent ?? 0).href).origin;
    g.frameElement = id === 0 || parentOrigin !== own ? null : element(f);
    if (id === 0 && tab.top.glaze !== false) {
      g.GZ_CTX = { on: () => tab.top.on !== false };
      g.GZ_CTABS = { seat };
    }
    return vm.runInContext(`(${func})(...${JSON.stringify(args)})`, g);
  };
  w.context.chrome.tabs.get = async (id) => ({ id, url: tab.top.url });
  w.context.chrome.scripting.executeScript = async ({ target, func, args, files }) => {
    if (target.tabId !== tab.id) throw Error(`No tab with id: ${target.tabId}`);
    const doc = target.documentIds?.[0];
    const id = doc !== undefined
      ? (doc === tab.top.doc ? 0 : Number(Object.keys(tab.frames).find((k) => tab.frames[k].doc === doc) ?? NaN))
      : target.frameIds?.[0] ?? 0;
    if (!frameOf(id)) throw Error(doc !== undefined ? `No document with id ${doc}` : `No frame with id ${id}`);
    const result = files ? undefined : await run(id, func, args);
    return [{ frameId: id, documentId: frameOf(id).doc, ...(result !== undefined && { result: JSON.parse(JSON.stringify(result)) }) }];
  };
  // The message sender of Glaze's content script in frame `id`.
  const sender = (id, extra = {}) => {
    const f = frameOf(id);
    return { id: 'glaze', frameId: id, documentId: f.doc, url: f.loadedAt ?? f.href, origin: new URL(f.href).origin, tab: { id: tab.id, url: tab.top.url }, ...extra };
  };
  return { tab, sender, element };
};
