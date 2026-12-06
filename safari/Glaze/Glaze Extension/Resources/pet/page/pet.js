// W24's local pet. No work requests: the broker reads only records Glaze already keeps on this device.
var GZ_PET_UI = globalThis.GZ_PET_UI || (() => {
  const ctx = globalThis.GZ_CTX, t = (k, v) => ctx.t(k, v);
  if (!ctx) return null; // a frame-only injection can outlive its document
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const button = (text, run) => { const b = make('button', { type: 'button', textContent: text }); b.addEventListener('click', run); return b; };
  // Extension reloads can remove chrome.storage before pagehide or dialog cleanup runs. Keep the event we subscribed
  // to, and tolerate its old context being invalidated while still releasing the DOM listeners and clocks.
  const watchStorage = (changed) => {
    let event;
    try { event = chrome.storage?.onChanged; event?.addListener(changed); } catch { /* reloaded */ }
    return () => { try { event?.removeListener(changed); } catch { /* reloaded */ } };
  };
  const NAMES = { books: 'Books', plant: 'Mushroom', moon: 'Moon', stars: 'Stars', plain: 'Classic buddy', bandana: 'Mint bandana', happy: 'Happy buddy' };
  const ACTIVITIES = { walk: 'Exploring', perch: 'Perching', hide: 'Hide and seek', rest: 'Resting', greet: 'Saying hello', investigate: 'Investigating', follow: 'Following your pointer', play: 'Playing', study: 'Studying beside you', groom: 'Grooming', stretch: 'Stretching', home: 'Returning home' };
  const TIMES = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', night: 'Night' };
  let ready;
  const start = () => (ready ||= Promise.all([ctx.need('pet/petbrain.js', () => globalThis.GZ_PET_BRAIN), ctx.need('pet/pet.js', () => globalThis.GZ_PET), ctx.need('planner/todo.js', () => globalThis.GZ_TODO), ctx.need('core/page/widgets.js', () => globalThis.GZ_WIDGETS_UI), ctx.need('pet/petphysics.js', () => globalThis.GZ_PET_PHYSICS), ctx.need('pet/page/petworld.js', () => globalThis.GZ_PET_WORLD)]).catch((e) => { ready = null; throw e; }));
  const send = (m) => new Promise((resolve) => { try { chrome.runtime.sendMessage({ type: 'glaze:pet', ...m }, (r) => resolve(chrome.runtime.lastError ? null : r)); } catch { resolve(null); } });
  const mounted = new Set();
  let mounts = 0; // each mount's ids (its panels, its care line) stay its own when a tile and the dialog show at once
  // inDialog: the habitat dialog's own copy, which has every control at its size and so no way to open itself.
  const mount = (body, api, { inDialog = false } = {}) => {
    let alive = true, key = '', tz, busy = false, pending = false, data = null, timer = 0, player = null, pets = [], form = '', readout = '', storageOff;
    // The one panel open under the actions (Wellbeing, Decorate, Progress; Settings in the dialog), or none. It survives repaints.
    let panel = '', panelChosen = false, wandered = false;
    const uid = `gz-game-${++mounts}`;
    const waiting = [];
    const tile = body.closest('.gz-w');
    if (tile) tile.hidden = true;
    const pet = make('div', { className: 'gz-game' });
    const stage = make('div', { className: 'gz-game-habitat' });
    // Name, level and XP ride on the room (apps.css), so the room comes first in the tile; the status only while out exploring.
    const level = make('span', { className: 'gz-game-level' }), overview = make('div', { className: 'gz-game-overview' }), controls = make('div', { className: 'gz-game-controls' });
    pet.append(stage, overview, controls);
    stage.setAttribute('aria-label', t('Your buddy’s habitat'));
    const status = make('p', { className: 'gz-game-status', role: 'status' });
    const activity = make('p', { className: 'gz-game-hint' });
    stage.addEventListener('glaze:pet-intent', (e) => {
      if (alive && Object.hasOwn(ACTIVITIES, e.detail?.action)) activity.textContent = t('Activity: {activity}', { activity: t(ACTIVITIES[e.detail.action]) });
    });
    const art = (path, cls) => make('img', { src: chrome.runtime.getURL(`assets/art/stickers/${path}.webp`), alt: '', className: cls, width: 72, height: 72, decoding: 'async' });
    const paint = () => {
      if (!alive || !data || !chrome.runtime?.id) return;
      if (!ctx.settings().enabled || !ctx.settings().enhance.pet) { stop(); return; }
      const P = GZ_PET, d = data, allowance = P.care(d.care, tz), cooling = Date.now() < allowance.nextAt;
      const world = () => {
        if (globalThis.GZ_PET_WORLD) player = GZ_PET_WORLD.mount(stage, { key, data: d, t, save: (patch) => send({ key, tz, ...patch }) });
        else if (!stage.children.length) stage.append(art(`critters/${P.WEAR[d.wear].art}`, 'gz-game-buddy'));
      };
      // The record is rewritten by the pet's own decisions, so a write seldom means anything on screen changed. What the controls are
      // built from ("form") is replaced only when it changes, or an open menu closes under the pointer and a screen reader announces
      // the control again; what only reads out (numbers, meters) is swapped in place; the world is told every time.
      const profile = GZ_PET_BRAIN.describe(d.brain), interactions = d.brain.counts.reduce((n, value) => n + value, 0);
      const nextForm = JSON.stringify([d.level, d.sprite, d.wear, d.habitat, d.decor, d.physics, d.learning, d.wander, pets]);
      const nextReadout = JSON.stringify([allowance.remaining, cooling, pets.find((p) => p.id === d.sprite)?.name, d.xp, d.next, d.floor, d.work, d.plans, d.streakXp, ['mood', 'energy', 'bond', 'playful', 'curiosity', 'comfort'].map((id) => Math.round(d.needs[id])), interactions, profile.familiarity, profile.favorite, profile.habit]);
      if (nextForm === form && nextReadout === readout) { world(); return; }
      const active = pet.contains(document.activeElement) && document.activeElement.dataset.control;
      const wasOpen = new Set([...pet.querySelectorAll('details')].filter((e) => e.open).map((e) => e.dataset.section));
      const section = (id, title, ...children) => {
        const summary = make('summary', { textContent: t(title) }); summary.dataset.control = id;
        const el = make('details', { className: 'gz-game-section', open: wasOpen.has(id) }, summary, ...children); el.dataset.section = id; return el;
      };
      const field = (name, input) => make('label', {}, make('span', { textContent: t(name) }), input);
      const progress = make('progress', { max: d.next - d.floor, value: d.xp - d.floor });
      progress.setAttribute('aria-label', t('Pet experience'));
      level.textContent = t('Level {level}', { level: d.level });
      level.setAttribute('aria-label', t('Level {level} · {xp} XP', { level: d.level, xp: d.xp }));
      level.title = level.getAttribute('aria-label');
      progress.title = t('{xp} to next level', { xp: d.next - d.xp });
      if (d.wander && !wandered) activity.textContent = t('Exploring the page');
      wandered = d.wander; activity.hidden = !d.wander;
      overview.replaceChildren(make('div', { className: 'gz-game-heading' }, make('strong', { className: 'gz-game-name', textContent: pets.find((p) => p.id === d.sprite)?.name || t('Study buddy') }), level), progress, activity);
      const xpLine = make('p', { className: 'gz-game-xp' }, make('span', { textContent: t('{xp} total XP', { xp: d.xp }) }), make('span', { textContent: t('{xp} to next level', { xp: d.next - d.xp }) }));
      xpLine.dataset.live = 'xp';
      const pat = button(t('Pet your buddy'), (e) => { if (e.isTrusted && !busy) { pat.disabled = true; update({ op: 'interact', event: 'pet' }); } });
      pat.className = 'gz-w-btn gz-w-main gz-game-primary'; pat.dataset.control = 'pet'; pat.disabled = !allowance.remaining || cooling;
      const wander = button(t(d.wander ? 'Return home' : 'Explore page'), (e) => { if (e.isTrusted) update({ op: 'wander', wander: !d.wander }); });
      wander.className = 'gz-w-btn'; wander.dataset.control = 'wander'; wander.setAttribute('aria-pressed', String(d.wander));
      const actions = make('div', { className: 'gz-game-actions' }, pat, wander);
      // A tile too small for the rest (apps.css shows it then): the whole habitat, every control, in its dialog outside the tile.
      if (!inDialog) {
        const more = button('⋯', (e) => { if (e.isTrusted) open(); });
        more.className = 'gz-w-icon gz-game-more'; more.dataset.control = 'more'; more.setAttribute('aria-haspopup', 'dialog');
        more.title = t('Open {name}', { name: t('Pet habitat') }); more.setAttribute('aria-label', more.title);
        actions.append(more);
      }
      // Today's bonding moments on the button itself; the sentence is its description and tooltip.
      const careText = !allowance.remaining ? t('All bonding moments enjoyed today. More tomorrow.') : cooling ? t('{n} of {max} bonding moments left today · Ready again in a minute', { n: allowance.remaining, max: P.CARE_LIMIT }) : t('{n} of {max} bonding moments left today', { n: allowance.remaining, max: P.CARE_LIMIT });
      const left = make('span', { className: 'gz-game-left', textContent: `${allowance.remaining}/${P.CARE_LIMIT}` }); left.setAttribute('aria-hidden', 'true');
      const care = make('span', { className: 'gz-sr gz-game-care', id: `${uid}-care`, textContent: careText });
      pat.append(left); pat.title = careText; pat.setAttribute('aria-describedby', care.id); care.dataset.live = 'care';
      const meterGroup = (ids, cls = '') => {
        const meters = make('div', { className: `gz-game-meters ${cls}` });
        for (const [id, name] of ids) {
          const value = Math.round(d.needs[id]), meter = make('meter', { min: 0, max: 100, low: 25, high: 75, optimum: 100, value });
          meter.setAttribute('aria-label', t(name));
          meters.append(make('label', {}, make('span', { textContent: t(name) }), meter, make('small', { textContent: cls ? String(value) : `${value}/100` })));
        }
        return meters;
      };
      const meters = meterGroup([['mood', 'Mood'], ['energy', 'Energy'], ['bond', 'Bond']], 'gz-game-vitals');
      const traits = meterGroup([['playful', 'Playfulness'], ['curiosity', 'Curiosity'], ['comfort', 'Comfort']]);
      meters.dataset.live = 'vitals'; traits.dataset.live = 'traits';
      const wellbeing = make('div', {}, traits,
        make('p', { textContent: t('Petting and play share {n} bonding moments each day, one per minute. Extra clicks do not add rewards or reactions. Your buddy is always happy to keep you company.', { n: P.CARE_LIMIT }) }));
      const wear = make('select'); wear.dataset.control = 'wear'; wear.setAttribute('aria-label', t('Buddy’s look'));
      for (const [id, item] of Object.entries(P.WEAR)) wear.append(make('option', { value: id, selected: d.wear === id, disabled: d.level < item.level, textContent: `${t(NAMES[id])} · ${t('Level {level}', { level: item.level })}` }));
      wear.addEventListener('change', () => update({ op: 'wear', wear: wear.value }));
      const outfit = field('Buddy’s look', wear); outfit.hidden = !!d.sprite;
      const sprite = make('select'); sprite.dataset.control = 'sprite'; sprite.setAttribute('aria-label', t('Pet character'));
      sprite.append(make('option', { value: '', textContent: t('Classic buddy'), selected: !d.sprite }));
      for (const item of pets) sprite.append(make('option', { value: item.id, textContent: item.name, selected: d.sprite === item.id }));
      sprite.addEventListener('change', (e) => { if (e.isTrusted) update({ op: 'sprite', sprite: sprite.value }); });
      const habitat = make('select'); habitat.dataset.control = 'habitat'; habitat.setAttribute('aria-label', t('Habitat style'));
      for (const [id, name] of Object.entries(P.HABITATS)) habitat.append(make('option', { value: id, selected: d.habitat === id, textContent: t(name) }));
      habitat.addEventListener('change', (e) => { if (e.isTrusted) update({ op: 'habitat', habitat: habitat.value }); });
      const toys = make('div', { className: 'gz-game-tray' }), furniture = make('div', { className: 'gz-game-tray' }), locked = make('div', { className: 'gz-game-tray' });
      const placement = section('placement', 'Precise placement');
      const positions = ['Top left', 'Top middle', 'Top right', 'Middle left', 'Middle', 'Middle right', 'Bottom left', 'Bottom middle', 'Bottom right'];
      for (const [id, item] of Object.entries(P.DECOR)) {
        const name = t(item.name || NAMES[id]), placed = d.decor[id] !== undefined, unlocked = d.level >= item.level;
        const add = button('', (e) => { if (e.isTrusted) update(placed ? { op: 'decor', item: id, cell: null } : { op: 'place', item: id, position: { x: 50, y: item.shelf ? 52 : 25 } }); });
        add.dataset.control = `supply:${id}`; add.dataset.item = id; add.className = 'gz-game-supply'; add.disabled = !unlocked; add.draggable = unlocked;
        add.setAttribute('aria-pressed', String(placed));
        add.title = unlocked ? t(placed ? 'Put away {name}' : 'Add {name}', { name }) : `${name} · ${t('Level {level}', { level: item.level })}`;
        add.setAttribute('aria-label', add.title);
        add.append(art(item.art, ''), make('span', { textContent: name }), make('small', { textContent: unlocked ? t(placed ? 'Placed' : 'Add') : t('Level {level}', { level: item.level }) }));
        add.addEventListener('dragstart', (e) => { if (e.isTrusted && !add.disabled) { e.dataTransfer.setData('application/x-glaze-pet-item', id); e.dataTransfer.effectAllowed = 'copy'; } });
        (unlocked ? item.toy ? toys : furniture : locked).append(add);
        if (unlocked) {
          const select = make('select'); select.dataset.control = id; select.setAttribute('aria-label', t('Place {name}', { name }));
          select.append(make('option', { value: '', textContent: t('Put away'), selected: !placed }));
          positions.forEach((name, i) => select.append(make('option', { value: String(i), textContent: t(name), selected: d.decor[id] === i })));
          select.addEventListener('change', () => update({ op: 'decor', item: id, cell: select.value === '' ? null : Number(select.value) }));
          placement.append(make('label', {}, make('span', { textContent: name }), select));
        }
      }
      const decor = make('div', {}, field('Habitat style', habitat),
        make('h4', { textContent: t('Toys') }), toys, make('h4', { textContent: t('Furniture & decor') }), furniture, placement);
      if (locked.children.length) decor.append(section('unlocks', 'Upcoming unlocks', locked));
      const physics = make('input', { type: 'checkbox', checked: d.physics }); physics.dataset.control = 'physics';
      physics.addEventListener('change', (e) => { if (e.isTrusted) update({ op: 'physics', physics: physics.checked }); });
      const learning = make('input', { type: 'checkbox', checked: d.learning }); learning.dataset.control = 'learning';
      learning.addEventListener('change', (e) => { if (e.isTrusted) update({ op: 'learning', learning: learning.checked }); });
      const settings = make('div', {}, field('Pet character', sprite), outfit, field('Gravity & water', physics), field('Learn from how I play', learning));
      const forget = button(t('Reset learned behavior'), (e) => { if (e.isTrusted) update({ op: 'forget' }); }); forget.dataset.control = 'forget';
      const stats = make('div', { className: 'gz-game-stats' }, make('p', { textContent: t('Learned interactions: {n}', { n: interactions }) }), make('p', { textContent: t('Familiarity: {n}/100', { n: profile.familiarity }) }));
      stats.dataset.live = 'learned';
      const learned = section('learned', 'How your buddy learns', make('p', { textContent: t('Your buddy learns the activities you welcome and settles down while you type or focus. Learning stays on this device; no typed text is read or sent. Resetting learning does not reset the daily bonding limit.') }), stats);
      if (interactions && Object.hasOwn(ACTIVITIES, profile.favorite)) stats.append(make('p', { textContent: t('Favorite activity: {activity}', { activity: t(ACTIVITIES[profile.favorite]) }) }));
      if (Object.hasOwn(TIMES, profile.habit)) stats.append(make('p', { textContent: t('Preferred time: {time}', { time: t(TIMES[profile.habit]) }) }));
      learned.append(forget);
      const breakdown = make('p', { className: 'gz-game-breakdown', textContent: t('Work {work} · Plans {plans} · Streak {streak}', { work: d.work, plans: d.plans, streak: d.streakXp }) });
      breakdown.dataset.live = 'breakdown';
      const rules = section('rules', 'How XP works', breakdown,
        make('p', { textContent: t('Handed in: 20 XP on time, 10 XP late, 15 XP when timing is unknown. A kept do-on plan: 8 XP. Each verified streak day: 5 XP. Focus sessions give no XP.') }),
        make('p', { textContent: t('Your buddy keeps growing across semesters, with no final level. Progress stays with this school account on this device. Missing days never take progress away; unticking work removes its XP.') }),
        make('p', { textContent: t('Streak XP uses only days already checked by Streak, through yesterday. Restores add days once; switching it off keeps earned XP.') }));
      const about = make('div', {}, xpLine, rules, learned);
      // One panel at a time under the actions; a tab pressed again closes it. Settings is the dialog's (reached by ⋯ from a tile).
      const PANELS = [['wellbeing', 'Wellbeing', wellbeing], ['decor', 'Decorate', decor], ['about', 'Progress', about], ...(inDialog ? [['settings', 'Settings', settings]] : [])];
      const tabs = make('div', { className: 'gz-game-tabs' }), panels = [];
      tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', t('Pet habitat'));
      const showPanel = () => {
        for (const b of tabs.children) b.setAttribute('aria-expanded', String(b.dataset.control === `tab:${panel}`));
        for (const el of panels) el.hidden = el.dataset.panel !== panel;
      };
      for (const [id, name, content] of PANELS) {
        const tab = button(t(name), () => { panelChosen = true; panel = panel === id ? '' : id; showPanel(); });
        tab.className = 'gz-game-tab'; tab.dataset.control = `tab:${id}`; tab.setAttribute('aria-controls', `${uid}-${id}`);
        content.className = 'gz-game-panel'; content.id = `${uid}-${id}`; content.dataset.panel = id;
        content.setAttribute('role', 'region'); content.setAttribute('aria-label', t(name));
        tabs.append(tab); panels.push(content);
      }
      if (!PANELS.some(([id]) => id === panel)) panel = '';
      showPanel();
      if (nextForm === form) {
        const petNow = controls.querySelector('[data-control="pet"]');
        petNow.disabled = pat.disabled; petNow.title = pat.title; petNow.querySelector('.gz-game-left')?.replaceWith(left);
        for (const fresh of [care, meters, traits, stats, breakdown, xpLine]) controls.querySelector(`[data-live="${fresh.dataset.live}"]`)?.replaceWith(fresh);
      } else {
        controls.replaceChildren(actions, care, meters, tabs, ...panels);
        if (active) [...pet.querySelectorAll('[data-control]')].find((e) => e.dataset.control === active)?.focus({ preventScroll: true });
      }
      form = nextForm; readout = nextReadout;
      world();
    };
    // Only a tile given a height has spare panel space. Auto-height tiles keep their compact default; an explicit choice wins
    // over subsequent resizes. The observer changes content only inside a fixed-height body, so it cannot resize its own box.
    const size = !inDialog && typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      if (!alive || panelChosen || !body.clientWidth || !body.clientHeight) return;
      const next = body.style.height && body.clientHeight >= 520 && body.clientWidth >= 300 ? 'wellbeing' : '';
      if (next !== panel) { panel = next; form = ''; paint(); }
    }) : null;
    size?.observe(body);
    const stop = () => { alive = false; size?.disconnect(); mounted.delete(handle); player?.stop(); clearTimeout(timer); document.removeEventListener('visibilitychange', show); storageOff?.(); storageOff = null; };
    stage.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('application/x-glaze-pet-item')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    stage.addEventListener('drop', (e) => {
      const id = e.dataTransfer?.getData('application/x-glaze-pet-item');
      if (!e.isTrusted || !Object.hasOwn(GZ_PET.DECOR, id)) return;
      e.preventDefault(); const r = stage.getBoundingClientRect();
      update({ op: 'place', item: id, position: { x: Math.max(5, Math.min(95, (e.clientX - r.left) / r.width * 100)), y: Math.max(10, Math.min(96, (e.clientY - r.top) / r.height * 100)) } });
    });
    const update = async (patch = { op: 'read' }) => {
      if (!alive || !key) return;
      if (!chrome.runtime?.id) { stop(); return; }
      if (busy) { if (patch.op === 'read') pending = true; else waiting.push(patch); return; }
      busy = true;
      const r = await send({ key, tz, ...patch });
      busy = false;
      if (!alive) return;
      if (!chrome.runtime?.id) { stop(); return; }
      // A live region announces whenever its text node is replaced, even with the same words.
      const said = r?.ok ? r.interaction?.accepted === false ? t(r.interaction.reason === 'daily' ? 'All bonding moments enjoyed today. More tomorrow.' : 'Your buddy is resting between pats. Try again in a minute.') : '' : r?.error === 'history' ? t('Pet history couldn’t be updated. Existing progress was kept.') : t('Couldn’t save your buddy. Try again.');
      if (status.textContent !== said) status.textContent = said;
      if (said) globalThis.GZ_I18N?.notice?.(said, r?.ok ? r.interaction.reason : r?.error);
      if (r?.data) { data = r.data; paint(); }
      if (r?.interaction?.accepted) player?.play('playing');
      if (waiting.length) update(waiting.shift());
      else if (pending) { pending = false; update(); }
      else {
        clearTimeout(timer);
        if (document.visibilityState === 'visible') {
          const now = Date.now(), allowance = GZ_PET.care(data?.care, tz, now);
          timer = setTimeout(() => update(), Math.max(20, Math.min(60000, allowance.resetAt - now + 20, allowance.nextAt > now ? allowance.nextAt - now + 20 : 60000)));
        }
      }
    };
    const changed = (ch, area) => {
      if (!alive || !key) return;
      if (area === 'sync' && (ch.todo || ch.enhance)) { update(); return; }
      if (area !== 'local') return;
      if (ch.petSprites) library();
      if (ch.petCharacter) update();
      const suffix = key.slice(4);
      if (ch[`todo:${suffix}`] || ch[`insights:${suffix}`] || ch[`remind:${suffix}`] || ch.todoCache) update();
      if (ch[key]?.newValue) { data = GZ_PET.view(ch[key].newValue); paint(); }
    };
    const show = () => { clearTimeout(timer); if (document.visibilityState === 'visible') { player?.wake?.(); update(); } else player?.sleep?.(); };
    const library = () => send({ type: 'glaze:petSprites', key, op: 'list' }).then((r) => { if (alive && chrome.runtime?.id && r?.ok && Array.isArray(r.pets)) { pets = r.pets; paint(); } });
    document.addEventListener('visibilitychange', show);
    body.append(pet, status);
    start().then(() => { const who = api?.who || globalThis.GZ_WIDGETS_UI?.who; return who ? who().then((p) => ({ id: p.uid, time_zone: p.tz })) : ctx.profile(); }).then((p) => {
      if (!alive) return;
      if (!chrome.runtime?.id || !ctx.settings().enabled || !ctx.settings().enhance.pet) { stop(); return; }
      if (!/^(?:\d+|_\d+_\d+)$/.test(String(p?.id))) throw new Error('unknown account');
      if (tile) tile.hidden = false;
      key = GZ_PET.storeKey(location.origin, p.id); tz = GZ_TODO.zone(p.time_zone);
      storageOff = watchStorage(changed);
      update(); library();
    }).catch(() => { if (alive) status.textContent = t('Your buddy is available when your account is known.'); });
    // After a back/forward-cache restore the world was torn down with the page: paint hands it to a new one.
    const handle = { wake: () => { player?.wake?.(); update(); }, update: () => update(), stop, revive: () => { if (data) paint(); update(); } };
    mounted.add(handle);
    return handle;
  };
  let box, resuming, resumeOff, retryAt = 0, resumed = false, resumeTurn = 0;
  const resume = () => {
    resumed = true;
    globalThis.GZ_PET_WORLD?.refresh();
    if (!ctx.settings().enabled || !ctx.settings().enhance.pet) { resumeTurn++; resuming = null; resumeOff?.(); resumeOff = null; globalThis.GZ_PET_WORLD?.stop(); return; }
    if (Date.now() < retryAt) return;
    if (resuming) return resuming;
    const turn = ++resumeTurn;
    return resuming = start().then(() => GZ_WIDGETS_UI.who()).then(async (p) => {
      if (turn !== resumeTurn || !ctx.settings().enabled || !ctx.settings().enhance.pet || !/^(?:\d+|_\d+_\d+)$/.test(String(p?.uid))) return;
      const key = GZ_PET.storeKey(location.origin, p.uid), tz = GZ_TODO.zone(p.tz), save = (patch) => send({ key, tz, ...patch });
      if (!resumeOff) {
        const changed = (ch, area) => {
          if (area !== 'local' || !ch[key]?.newValue?.wander || !ctx.settings().enabled || !ctx.settings().enhance.pet) return;
          const data = GZ_PET.view(ch[key].newValue);
          if (data) GZ_PET_WORLD.mount(null, { key, tz, data, save, t });
        };
        resumeOff = watchStorage(changed);
      }
      const r = await save({ op: 'read' });
      if (turn !== resumeTurn) return;
      if (!r?.ok) { retryAt = Date.now() + 60000; resuming = null; return; }
      if (r?.ok && r.data?.wander && ctx.settings().enabled && ctx.settings().enhance.pet) GZ_PET_WORLD.mount(null, { key, tz, data: r.data, save, t });
    }).catch(() => { if (turn === resumeTurn) { retryAt = Date.now() + 60000; resuming = null; } });
  };
  const open = async () => {
    if (!ctx.settings().enabled || !ctx.settings().enhance.pet) return;
    await start();
    if (!ctx.settings().enabled || !ctx.settings().enhance.pet) return;
    box?.close();
    const opener = document.activeElement, body = make('div');
    // Changing the habitat in the dialog can repaint its tile and replace More before the dialog closes.
    const openerControls = opener?.dataset.control === 'more' ? opener.closest('.gz-game-controls') : null;
    const close = button(t('Close'), () => box.close());
    box = make('dialog', { className: 'gz-game-dialog' }, make('header', {}, make('h2', { id: 'gz-game-title', textContent: t('Pet habitat') }), close), body);
    box.setAttribute('aria-labelledby', 'gz-game-title');
    const tile = mount(body, undefined, { inDialog: true }), current = box;
    const off = (ch, area) => { if (area === 'sync' && (ch.enabled?.newValue === false || (ch.enhance && !ch.enhance.newValue?.pet))) current.close(); };
    const storageOff = watchStorage(off);
    box.addEventListener('close', () => { storageOff(); tile.stop(); current.remove(); if (box === current) { box = null; (opener?.isConnected ? opener : openerControls?.querySelector('[data-control="more"]'))?.focus({ preventScroll: true }); } });
    box.addEventListener('click', (e) => { if (e.target === current) current.close(); });
    // Not modal (the pet can be dragged onto the page), so the browser does not close it on Escape. Something inside that used the
    // key already (the pet's own Escape, which sends it home) has prevented it.
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); current.close(); } });
    document.body.append(box); box.show(); close.focus();
  };
  // pagehide let go of the wandering pet; a restore from the back/forward cache runs no content script again.
  globalThis.addEventListener?.('pagehide', () => { resumeTurn++; resuming = null; resumeOff?.(); resumeOff = null; });
  globalThis.addEventListener?.('pageshow', (e) => {
    if (!e.persisted) return;
    if (resumed) { resuming = null; retryAt = 0; resume(); }
    for (const m of [...mounted]) m.revive();
  });
  return { mount, open, resume };
})();
globalThis.GZ_WIDGETS_UI?.register('pet', GZ_PET_UI.mount);
GZ_PET_UI;
