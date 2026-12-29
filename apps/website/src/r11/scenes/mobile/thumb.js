// Five in the morning at the gate, the flight is late, and everybody has fallen asleep on you. You can move nothing but your thumb. That is
// enough: the phone is the app, and its bar does what it does there. Drag it with a finger or the mouse, or press a gesture and the thumb
// shows it. The distances and the rules are the app's own (apps/ui, sessionSwitcherGesture.ts).
import { icon, mark, say, you } from '../../engines/aui.js';
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';

/** In list order. `open` ones are open tabs, which follow you to other devices. */
const SESSIONS = [
  { id: 'hours', e: 'opencode', name: 'Holiday hours', sub: 'shop · studio-mac', hue: '#4f8f74', open: true, state: 'Finished', time: '2h', talk: [['you', 'We’re closed from the 24th to the 27th.'], ['say', 'It’s on the page, in the footer and on the map. Ordering is off for those four days.'], ['call', 'Edited 3 files · 3']] },
  { id: 'pickup', e: 'claude', name: 'Sunday pick-up', sub: 'shop · studio-mac', hue: '#e0793a', open: true, state: 'Working', busy: true, time: 'now', talk: [['you', 'Let people pick up their order on Sundays.'], ['say', 'Sunday is in the calendar, from 8 to 12. I’m checking it on a small phone now.'], ['call', 'Opened the page, took a picture · 2']] },
  { id: 'photos', e: 'antigravity', name: 'Cake photos', sub: 'shop · build-box', hue: '#d9628c', open: true, state: 'Needs you: with or without the hand?', ask: true, time: '4m', talk: [['say', '31 of 40 are done. In this one a hand is reaching for the cake.'], ['pic', '<svg viewBox="0 0 330 220" aria-hidden="true"><rect width="330" height="220" rx="16" fill="#f7c9d3"/><path d="M90 176h150v14H90z" fill="#fff"/><path d="M104 112h122v64H104z" fill="#e09a4e"/><path d="M104 104q0-20 20-20h82q20 0 20 20v16q-8 12-17 0t-18 0-18 0-17 0-18 0-17 0-17 0z" fill="#fff7e6"/><circle cx="165" cy="74" r="13" fill="#c23b55"/><path d="M340 60c-50-6-80 0-112 8-14 2-30-2-40 4 6 10 26 10 40 12-14 4-22 8-20 14 24 8 60 2 132-2z" fill="#dfa57b"/></svg>'], ['say', 'Shall I keep the hand, or take it out?']] },
  { id: 'search', e: 'codex', name: 'Faster search', sub: 'shop · build-box', hue: '#4a7fd6', state: 'Working', busy: true, time: '12m', talk: [['you', 'Search takes ages when I type “rye”.'], ['say', 'Every letter asked the whole shop again. Now it waits until you stop typing.'], ['call', 'Ran the search tests · 1']] },
  { id: 'gifts', e: 'claude', name: 'Gift cards', sub: 'shop · studio-mac', hue: '#8d6bd1', state: 'Your draft: “And one for 25, please”', draft: true, time: '1h', talk: [['you', 'Make gift cards for 10, 50 and 100.'], ['say', 'Three cards, each with a code that works once. Do you want another amount?'], ['call', 'Edited 2 files · 2']] },
  { id: 'labels', e: 'gemini', name: 'Allergy labels', sub: 'shop · studio-mac', hue: '#b58a35', state: 'Finished', time: '1d', talk: [['you', 'Put nuts, milk and gluten on every product.'], ['say', 'All 48 products have their labels. Two were missing a recipe: walnut bread and the Friday special.'], ['call', 'Read 48 recipes · 48']] },
];
const get = (id) => SESSIONS.find((s) => s.id === id);
const face = (s, cls = '') => `<span class="tm-face ${cls}" style="--c:${s.hue}"><i>${mark(s.e, 11)}</i></span>`;
const talk = (s) => s.talk.map(([who, text]) => (who === 'you' ? you(text) : who === 'pic' ? `<div class="tm-pic">${text}</div>` : who === 'call' ? `<p class="tm-call">${icon('layers', 18)}<b>${text.split(' · ')[0]}</b> · ${text.split(' · ')[1]}${icon('circleCheck', 17)}</p>` : say(text))).join('');
const row = (s, n) => `<li data-n="${n}" data-id="${s.id}"><button type="button" tabindex="-1">${mark(s.e, 20)}<span><b>${s.name}${s.busy ? '<i class="tm-spin"></i>' : s.ask ? '<i class="tm-dot"></i>' : ''}</b><small${s.ask ? ' data-ask' : ''}>${s.state}</small></span><em>${n < 0 ? 'Here' : s.time}</em></button></li>`;
const BAR = [['claude', 'Agent'], ['folder', 'Files'], ['branch', 'Git'], ['table', 'Tabs'], ['terminal', 'Terminal']];
const NOW = get('pickup');
const screen = `<div class="tm-app aui"><div class="tm-all" aria-hidden="true"><p class="tm-all__h"><b>All tabs</b><button type="button" data-close tabindex="-1">Done</button></p><p class="tm-all__s">Open tabs · synced</p><ul>${SESSIONS.filter((s) => s.open).map(tile).join('')}</ul><p class="tm-all__s">Recent on this phone</p><ul>${SESSIONS.filter((s) => !s.open).map(tile).join('')}</ul></div>
  <div class="tm-s"><p class="tm-hint" aria-hidden="true">Pull for all tabs</p><div class="tm-h">${icon('chevR', 20)}${face(NOW)}<p><b>${NOW.name}</b><small>${NOW.sub}</small></p>${icon('more', 20)}</div><div class="tm-b">${talk(NOW)}</div>
  <div class="aui-comp" aria-hidden="true"><span class="aui-comp__in">What would you like to work on?</span><span class="aui-comp__row"><span class="aui-comp__chip aui-comp__chip--plus">${icon('plus', 16)}</span><span class="aui-comp__chip">${icon('shield', 14)}</span><span class="aui-comp__send aui-comp__send--send">${icon('arrowUp', 15)}</span></span></div><i class="tm-dim"></i></div>
  <div class="tm-pan" aria-hidden="true"><ul></ul></div><button type="button" class="tm-bar" aria-label="Switch session. Drag it, or press to choose.">${BAR.map(([g], i) => `<i${i ? '' : ' data-on'}>${i ? icon(g, 23) : `<u>${mark(NOW.e, 23)}</u>`}</i>`).join('')}</button></div>`;
function tile(s) { return `<li><button type="button" data-id="${s.id}" tabindex="-1"><span class="tm-mini">${s.talk.filter(([who]) => who !== 'call').map(([who, text]) => `<i data-w="${who}">${text}</i>`).join('')}</span><b>${mark(s.e, 14)}${s.name}</b></button></li>`; }

// The gate, and everybody in it.
const asleep = (svg) => svg.replace(/<g class="pp__e">.*?<\/g>/, '<path d="M46 53q5.500 5 11 0M63 53q5.500 5 11 0" fill="none" stroke="#221d1b" stroke-width="2.400" stroke-linecap="round"/>').replace('<path d="M54 66c3 3.6 9 3.6 12 0" fill="none" stroke="#221d1b" stroke-width="2" stroke-linecap="round"/>', '<ellipse class="tm-o" cx="60" cy="68" rx="3.600" ry="3" fill="#7a2f2a"/>');
const PILLOW = '<path d="M36 74c-8 22 56 22 48 0" fill="none" stroke="#e2674a" stroke-width="13" stroke-linecap="round"/>', MASK = '<path d="M37 45h46v11c0 8-16 8-19 1h-8c-3 7-19 7-19-1z" fill="#3a3f8f"/>', HAT = '<path d="M34 50c0-34 52-34 52 0z" fill="#e8c15a"/><path d="M22 50h76c0 9-76 9-76 0z" fill="#d1a63c"/>';
const PEOPLE = [['maya', ''], ['jonas', PILLOW], [5, HAT], [9, ''], [13, PILLOW], [2, ''], ['priya', ''], ['ben', ''], [8, MASK], [11, PILLOW], [16, ''], [21, HAT]];
const HALF = PEOPLE.length / 2;
const sleeper = ([who, prop], i) => { const right = i >= HALF, n = i % HALF; return `<li data-side="${right ? 'r' : 'l'}" style="--n:${n};--d:${(i * 0.37) % 1.6}s"><i class="tm-legs"></i><span>${asleep(person(typeof who === 'string' ? who : somebody(who))).replace('</svg>', `${prop}</svg>`)}</span></li>`; };
const PLANE = '<svg class="tm-plane" viewBox="0 0 620 250" aria-hidden="true"><path d="M20 150C40 104 90 84 160 84h360l58-66h28l-24 92c-6 26-30 60-90 60H120c-60 0-92-6-100-20z" fill="#fffaf0"/><path d="M28 150c26 14 60 20 92 20h372c52 0 78-26 88-50H170c-60 0-110 6-142 30z" fill="#e6dccb"/><path d="M520 84l58-66h28l-18 66z" fill="#e2674a"/><path d="M250 140h150l-60 78h-40z" fill="#cfc4b2"/><g fill="#7d93b5"><rect x="196" y="102" width="16" height="20" rx="7"/><rect x="230" y="102" width="16" height="20" rx="7"/><rect x="264" y="102" width="16" height="20" rx="7"/><rect x="298" y="102" width="16" height="20" rx="7"/><rect x="332" y="102" width="16" height="20" rx="7"/><rect x="366" y="102" width="16" height="20" rx="7"/><rect x="400" y="102" width="16" height="20" rx="7"/><rect x="434" y="102" width="16" height="20" rx="7"/></g><path d="M56 112c20-14 56-20 84-18l-8 26c-22 6-52 10-78 8z" fill="#3a3f8f"/><path d="M140 96l40-10" stroke="#3a3f8f" stroke-width="5"/><path d="M44 146q12 8 26 4" fill="none" stroke="#8a7a66" stroke-width="4" stroke-linecap="round"/><path d="M130 170v44M460 170v44" stroke="#8a8172" stroke-width="8"/><circle cx="130" cy="222" r="15" fill="#3a3733"/><circle cx="452" cy="222" r="15" fill="#3a3733"/><circle cx="484" cy="222" r="15" fill="#3a3733"/></svg>';

const WAYS = [
  { id: 'swipe', name: 'Swipe', text: '<b>Swipe the bar.</b> The next session in your list.' }, { id: 'drag', name: 'Drag up', text: '<b>Drag it up, slide, let go.</b> Open tabs first, then what you had open last.' },
  { id: 'flick', name: 'Flick', text: '<b>Flick it.</b> Back to the one you just had.' }, { id: 'pull', name: 'Pull the title', text: '<b>Pull the title down.</b> Every open tab, on this phone and from your computer.' },
];
const IDLE = '<b>It’s a real one.</b> Drag the bar at the bottom of the phone.', TO = (s) => `<b>${s.name}.</b> Nobody woke up.`, LAST = '<b>That’s the last one</b> in the list. Swipe the other way.';
const MUTTER = ['Window seat…', 'Five more minutes…', 'Gate twelve…', 'With oat milk…', 'Not the blue one…', 'Mum?'];
export const html = `<div class="tm"><div class="tm__v"><div class="tm__sky" aria-hidden="true">${PLANE}<i></i><i></i><i></i><i></i></div><p class="tm__sign" aria-hidden="true"><b>Gate 12</b> Delayed</p><ul class="tm__r" aria-hidden="true">${PEOPLE.map(sleeper).join('')}</ul><i class="tm__fl" aria-hidden="true"></i><p class="tm__m" aria-hidden="true"></p>
  <div class="tm__p">${deviceHTML(screenOf('session-view-phone'), screen).replace('9:41', '5:12')}</div><svg class="tm__t" aria-hidden="true"><path class="tm__t2"/><path class="tm__t1"/><g class="tm__n"><path d="M-17 6c-2-26 36-26 34 0 0 12-34 12-34 0z"/></g></svg></div>
  <div class="tm__f"><div class="tm__k" role="group" aria-label="Show a gesture">${WAYS.map((w) => `<button type="button" aria-pressed="false">${w.name}</button>`).join('')}</div><p class="tm__s ed-reserve"><span role="status">${IDLE}</span>${reserveHTML([IDLE, LAST, ...WAYS.map((w) => w.text), ...SESSIONS.map(TO)])}</p></div></div>`;

const SLOP = 8, LOCK = 120, STEP = 22, COMMIT = 72, FAST = 520, HOLD = 320, PULL = 72;
export function mount(host) {
  const q = (s) => el.querySelector(s), el = host.querySelector('.tm'), stage = q('.tm__v'), app = q('.tm-app'), body = q('.tm-s'), head = q('.tm-h'), hint = q('.tm-hint'), all = q('.tm-all'), pan = q('.tm-pan'), list = pan.firstElementChild, bar = q('.tm-bar'), dim = q('.tm-dim'), says = q('.tm__s span'), keys = [...el.querySelectorAll('.tm__k button')], skin = q('.tm__t1'), rim = q('.tm__t2'), nail = q('.tm__n'), murmur = q('.tm__m'), sleepers = [...el.querySelectorAll('.tm__r li')];
  let cur = 'pickup', recent = ['pickup', 'photos', 'hours', 'search', 'gifts', 'labels'], phase = 'idle', rows = [], at = -1, from = null, anchor = 0, base = 0, scrubbed = false, held = false, now = 0, told = '', muttered = 9, turns = 0, tilePage = false;
  const tell = (h) => { if (h !== told) { told = h; says.innerHTML = h; } };
  // --- What the app shows
  const fill = (kind) => {
    const i = SESSIONS.findIndex((s) => s.id === cur), side = kind === 'next' || kind === 'previous';
    rows = side ? (kind === 'next' ? SESSIONS.slice(i + 1) : SESSIONS.slice(0, i).reverse()) : recent.filter((id) => id !== cur).map(get).sort((a, b) => (b.open ? 1 : 0) - (a.open ? 1 : 0));
    const heading = (t) => `<li class="tm-hd">${t}</li>`, parts = [];
    if (side) { parts.push(row(get(cur), -1)); parts.push(...rows.map(row)); parts.push(heading(rows.length ? (kind === 'next' ? 'Next in Sessions' : 'Previous in Sessions') : `This is the ${kind === 'next' ? 'last' : 'first'} one in Sessions.`)); }
    else rows.forEach((s, n) => { parts.push(row(s, n)); if (!rows[n + 1] || !!rows[n + 1].open !== !!s.open) parts.push(heading(s.open ? 'Open tabs · synced' : 'Recent')); });
    list.innerHTML = parts.reverse().join('');
  };
  const pick = (n) => { at = n; list.querySelectorAll('[data-n]').forEach((li) => { li.toggleAttribute('data-up', +li.dataset.n === n); }); };
  /** How far the panel is there: 0 hidden, 1 solid. */
  const ghost = (g, lift = 0) => { const k = 1 - (1 - g) ** 2; pan.style.opacity = clamp(k * 2.6); pan.style.transform = `translateY(${-lift}px) scale(${0.9 + 0.1 * k})`; bar.style.transform = `translateY(${-lift}px)`; body.style.transform = g ? `translateY(${-8 * k}px) scale(${1 - 0.06 * k})` : ''; dim.style.opacity = k * 0.5; pan.toggleAttribute('data-solid', g >= 1); };
  const calm = () => { phase = 'idle'; el.removeAttribute('data-go'); ghost(0); pick(-1); list.querySelectorAll('button').forEach((b) => { b.tabIndex = -1; }); pan.setAttribute('aria-hidden', 'true'); };
  const open = (id) => {
    calm(); if (id === cur) return; recent = [id, ...recent.filter((x) => x !== id)]; cur = id; const s = get(id); head.querySelector('b').textContent = s.name; head.querySelector('small').textContent = s.sub; head.querySelector('.tm-face').outerHTML = face(s); bar.querySelector('u').innerHTML = mark(s.e, 23); q('.tm-b').innerHTML = talk(s);
    if (!STILL) q('.tm-b').animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
    turns += 1; tell(TO(s)); const who = sleepers.filter((li) => li.offsetParent)[(turns * 5) % Math.max(1, sleepers.filter((li) => li.offsetParent).length)]; if (who) { const a = who.querySelector('svg').getBoundingClientRect(), b = stage.getBoundingClientRect(); murmur.textContent = MUTTER[turns % MUTTER.length]; murmur.style.left = `${clamp(a.left - b.left + a.width / 2 - 40, 10, b.width - 170)}px`; murmur.style.top = `${a.top - b.top - 34}px`; muttered = 0; }
  };
  const pullTo = (y) => { const d = y <= 0 ? 0 : y < PULL ? y : PULL + (y - PULL) * 0.35; body.style.transform = d ? `translateY(${d / zoom()}px)` : ''; hint.style.opacity = clamp(d / 40); hint.textContent = y >= PULL ? 'Release for all tabs' : 'Pull for all tabs'; hint.toggleAttribute('data-ok', y >= PULL); };
  const tiles = (on) => { tilePage = on; el.toggleAttribute('data-all', on); all.setAttribute('aria-hidden', String(!on)); all.querySelectorAll('button').forEach((b) => { b.tabIndex = on ? 0 : -1; b.toggleAttribute('data-here', b.dataset.id === cur); }); bar.tabIndex = on ? -1 : 0; };
  const zoom = () => { const r = app.getBoundingClientRect(); return r.width / app.offsetWidth || 1; };
  const dock = (focus) => { fill('up'); ghost(1, 0); pick(0); phase = 'dock'; el.dataset.go = ''; pan.removeAttribute('aria-hidden'); const b = [...list.querySelectorAll('button')]; b.forEach((x) => { x.tabIndex = 0; }); if (focus) b.at(-1)?.focus({ preventScroll: true }); };
  // --- One finger, the app's rules
  const down = (x, y, where) => { if (phase === 'dock' && where === 'bar') { calm(); phase = 'none'; } else phase = where === 'bar' ? 'wait' : 'title'; from = { x, y, t: now, px: x, py: y, pt: now, vx: 0, vy: 0, far: 0 }; scrubbed = false; el.dataset.go = ''; };
  const move = (x, y) => {
    if (!from) return; const dx = x - from.x, dy = y - from.y, dt = Math.max(0.004, now - from.pt); if (now > from.pt) { from.vx = lerp(from.vx, (x - from.px) / dt, 0.6); from.vy = lerp(from.vy, (y - from.py) / dt, 0.6); from.px = x; from.py = y; from.pt = now; } from.far = Math.max(from.far, Math.abs(dx));
    if (phase === 'title') { pullTo(dy); return; }
    if (phase === 'wait') { if (Math.abs(dx) >= SLOP && Math.abs(dx) > Math.abs(dy)) { phase = 'side'; fill(dx > 0 ? 'next' : 'previous'); ghost(1, 0); base = rows.length ? 0 : -1; anchor = y; pick(base); } else if (dy <= -SLOP) { phase = 'lift'; fill('up'); pick(-1); } else if (dy >= SLOP) phase = 'low'; }
    if (phase === 'lift') { const up = clamp(-dy, 0, LOCK); ghost(up / LOCK, (up * 0.6) / zoom()); if (-dy >= LOCK) { phase = 'scrub'; base = 0; anchor = y; scrubbed = true; pick(0); } }
    if (phase === 'side' || phase === 'scrub') { let n = base + Math.round((anchor - y) / STEP); const most = rows.length - 1; if (n > most) { anchor = y + (most - base) * STEP; n = most; } if (n < -1) { anchor = y + (-1 - base) * STEP; n = -1; } if (n !== at) { if (phase === 'side') scrubbed = true; pick(n); } }
  };
  const up = (cancel) => {
    if (!from) return; const f = from, dx = f.px - f.x, dy = f.py - f.y, was = phase; from = null; const stale = now - f.pt > 0.09, vx = stale ? 0 : f.vx, vy = stale ? 0 : f.vy;
    if (was === 'title') { pullTo(0); if (!cancel && dy >= PULL) { tiles(true); tell(WAYS[3].text); } phase = 'idle'; el.removeAttribute('data-go'); return; }
    if (cancel || was === 'none') { calm(); return; }
    if (was === 'wait') { dock(false); return; }
    const flick = (dir) => { const other = dir > 0 ? recent[1] : recent.at(-1); open(other); };
    if (was === 'scrub') { if (at >= 0) open(rows[at].id); else calm(); } else if (was === 'side') { const ok = at >= 0 && (scrubbed || f.far >= COMMIT || (Math.abs(vx) >= FAST && Math.abs(dx) >= 12)); if (ok) open(rows[at].id); else { calm(); if (!rows.length) tell(LAST); } }
    else if (was === 'lift') { if (vy <= -FAST && -dy >= 12) flick(1); else calm(); } else if (was === 'low') { if (dy >= 36 || (vy >= FAST && dy >= 12)) flick(-1); else calm(); } else calm();
  };
  // --- The visitor's own finger or mouse
  const place = (e) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const grab = (node, where) => {
    node.addEventListener('pointerdown', (e) => { if (e.button || (where === 'title' && tilePage)) return; take(); el.toggleAttribute('data-touch', e.pointerType !== 'mouse'); try { node.setPointerCapture(e.pointerId); } catch { /* gone already */ } tip = place(e); down(...tip, where); node.dataset.hold = ''; });
    node.addEventListener('pointermove', (e) => { if (!from || !('hold' in node.dataset)) return; tip = place(e); now = Math.max(now, clock()); move(...tip); draw(); });
    const end = (cancel) => (e) => { if (!('hold' in node.dataset)) return; delete node.dataset.hold; now = Math.max(now, clock()); if (from && !cancel) move(...place(e)); up(cancel); };
    node.addEventListener('pointerup', end(false)); node.addEventListener('pointercancel', end(true));
  };
  const clock = () => performance.now() / 1000, take = () => { held = true; demo = null; press(keys, -1); if (from) { from = null; calm(); pullTo(0); } };
  bar.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; e.preventDefault(); take(); dock(true); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (phase === 'dock' || tilePage)) { calm(); tiles(false); bar.focus({ preventScroll: true }); } });
  list.onclick = (e) => { const li = e.target.closest('[data-id]'); if (!li) return; take(); open(li.dataset.id); bar.focus({ preventScroll: true }); };
  all.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; take(); tiles(false); if (b.dataset.id) open(b.dataset.id); };
  grab(bar, 'bar'); grab(head, 'title');
  // --- The thumb that shows it
  let tip = null, shown = null, demo = null, idle = 0;
  const spots = () => { const r = stage.getBoundingClientRect(), b = bar.getBoundingClientRect(), h = head.getBoundingClientRect(); return { bar: [b.left - r.left + b.width / 2, b.top - r.top + b.height / 2], title: [h.left - r.left + h.width * 0.4, h.top - r.top + h.height / 2], rest: [b.right - r.left + 34, b.bottom - r.top + 34], root: [b.right - r.left + 120, r.height + 90] }; };
  /** Each gesture as [seconds, dx, dy] from where it starts; the finger lifts after the last one. */
  const PATH = {
    swipe: () => [[0, 0, 0], [0.18, 20, 0], [0.55, 96, -2], [1.15, 104, -2]], back: () => [[0, 0, 0], [0.18, -20, 0], [0.55, -96, -2], [1.15, -104, -2]],
    drag: () => [[0, 0, 0], [0.6, 0, -124], [1.1, 4, -128], [1.45, 4, -152], [1.9, 4, -174], [2.3, 4, -196], [2.9, 4, -196]], flick: () => [[0, 0, 0], [0.05, 0, -8], [0.12, 0, -84]], pull: () => [[0, 0, 0], [0.8, 0, 104], [1.25, 0, 108]],
  };
  const run = (i) => { if (tilePage) tiles(false); if (from) { from = null; } calm(); pullTo(0); demo = { i, t: -0.42, way: WAYS[i].id, at: null, down: false }; press(keys, i); tell(WAYS[i].text); el.removeAttribute('data-touch'); };
  const act = (dt) => {
    const s = spots(); demo.t += dt; const kind = demo.way, start = kind === 'pull' ? s.title : s.bar;
    if (demo.t < 0) { shown = [lerp(s.rest[0], start[0], ease((demo.t + 0.42) / 0.4)), lerp(s.rest[1], start[1], ease((demo.t + 0.42) / 0.4))]; return; }
    const i = SESSIONS.findIndex((x) => x.id === cur), path = demo.path ??= PATH[kind === 'swipe' && i === SESSIONS.length - 1 ? 'back' : kind]();
    if (!demo.down) { demo.down = true; demo.at = start; down(...start, kind === 'pull' ? 'title' : 'bar'); }
    const k = path.findIndex((p) => p[0] > demo.t), b = k < 0 ? path.at(-1) : path[k], a = k < 0 ? b : path[Math.max(0, k - 1)], m = b[0] === a[0] ? 1 : ease((demo.t - a[0]) / (b[0] - a[0])), lin = kind === 'flick' ? clamp((demo.t - a[0]) / Math.max(0.001, b[0] - a[0])) : m;
    shown = [demo.at[0] + lerp(a[1], b[1], lin), demo.at[1] + lerp(a[2], b[2], lin)]; move(...shown); if (k < 0) { up(false); demo = null; idle = 0; }
  };
  const draw = () => {
    const s = spots(), p = from && !demo && tip ? tip : shown ?? s.rest, [rx, ry] = s.root, dx = p[0] - rx, dy = p[1] - ry, bx = rx + dx * 0.25, by = ry + dy * 0.62, d = `M${rx} ${ry}Q${bx.toFixed(1)} ${by.toFixed(1)} ${p[0].toFixed(1)} ${(p[1] + 12).toFixed(1)}`;
    skin.setAttribute('d', d); rim.setAttribute('d', d); nail.setAttribute('transform', `translate(${p[0].toFixed(1)} ${(p[1] + 6).toFixed(1)}) rotate(${((Math.atan2(p[0] - bx, by - p[1]) * 180) / Math.PI).toFixed(1)})`);
  };
  let turn = 0;
  timeline({ el, still: 0, frame(t, dt) {
    now = Math.max(now, clock()); if (STILL) { draw(); return; } muttered += dt; murmur.toggleAttribute('data-on', muttered < 2.2);
    if (from && phase === 'wait' && !demo && now - from.t > HOLD / 1000) { from = null; dock(false); }
    if (demo) act(dt); else if (!from) { const s = spots(), k = 1 - Math.exp(-dt * 9); shown = shown ? [lerp(shown[0], s.rest[0], k), lerp(shown[1], s.rest[1], k)] : s.rest; idle += dt; if (!held && idle > (tilePage ? 2.4 : turn ? 2 : 0.7)) { if (tilePage) { tiles(false); idle = 0; } else { run(turn % WAYS.length); turn += 1; } } }
    draw();
  } });
  keys.forEach((k, i) => { k.onclick = () => { take(); if (STILL) { press(keys, i); tell(WAYS[i].text); if (i === 3) tiles(true); else if (i === 1) dock(false); else open(i ? recent[1] : SESSIONS[(SESSIONS.findIndex((s) => s.id === cur) + 1) % SESSIONS.length].id); } else run(i); }; });
}
