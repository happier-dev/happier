// One line across the screen draws four places: a Slack thread, a round table, a phone and a laptop with a notch. The same Bot rides along it and answers in each one.
import { mark } from '../markup.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';

const PLACES = [
  { name: 'In a chat', where: `${mark('slack')}#releases`, says: '<b>Maya</b> Is rc.3 healthy?', bot: 'Yes. 9 of 9 checks pass. Send it?', acts: [['/allow 3f2a', 'Sent. Maya approved it in the thread.']] },
  { name: 'In a discussion', where: 'Release room', says: 'I wrote a summary.', bot: 'Only you see it.', acts: [['Post it', 'Posted for everybody.']] },
  { name: 'On your phone', where: 'Scout', says: 'Tag rc.3 as the final version?', acts: [['Tag it', 'Tagged. Go back to lunch.']] },
  { name: 'In the notch', where: 'Scout', says: 'Edit the changelog?', acts: [['Allow once', 'Allowed, once.'], ['Deny', 'Denied. Nothing changed.']] },
];
// The line in pieces; the Bot waits where a piece with `stop` ends. On a phone the line runs down the page and turns at each edge.
const WIDE = { box: [1440, 440], pieces: [
  ['M-900 390H334L298 338H80Q56 338 56 314V74Q56 50 80 50H356Q380 50 380 74V360Q380 390 410 390H456', 1],
  ['H680', 1], ['A150 150 0 1 0 679.9 390H954', 1],
  ['H1012Q1034 390 1034 368V72Q1034 50 1012 50H896Q874 50 874 72V368Q874 390 896 390H1360Q1384 390 1384 366V144Q1384 120 1360 120H1302V138Q1302 150 1290 150H1194Q1182 150 1182 138V120H1138', 1],
  ['H1124Q1100 120 1100 144V366Q1100 390 1124 390H2340', 0]] };
const NARROW = { box: [390, 1500], pieces: [
  ['M-10 330H250L222 286H54Q30 286 30 262V54Q30 30 54 30H276Q300 30 300 54V300Q300 330 326 330H330', 1],
  ['Q376 330 376 380V690Q376 740 330 740H195', 1], ['A150 150 0 1 1 195.1 740H64Q14 740 14 790V1070Q14 1120 64 1120H195', 1],
  ['H258Q280 1120 280 1098V842Q280 820 258 820H132Q110 820 110 842V1098Q110 1120 132 1120H326Q376 1120 376 1170V1430Q376 1480 326 1480H64Q40 1480 40 1456V1254Q40 1230 64 1230H132V1248Q132 1260 144 1260H246Q258 1260 258 1248V1230H296', 1],
  ['H326Q350 1230 350 1254V1456Q350 1480 326 1480H-10', 0]] };
const svg = (shape, cls) => `<svg class="${cls}" viewBox="0 0 ${shape.box.join(' ')}" fill="none" aria-hidden="true"><path d="${shape.pieces.map((p) => p[0]).join('')}"/><path d="${shape.pieces.map((p) => p[0]).join('')}"/></svg>`;

export const html = `<div class="jr"><div class="jr__a">${svg(WIDE, 'jr__wide')}${svg(NARROW, 'jr__narrow')}
  ${PLACES.map((p, i) => `<div class="jr__p jr__p--${i}"><p class="jr__w">${p.where}</p><p class="jr__t">${p.says}</p>${p.bot ? `<p class="jr__t jr__t--bot">${p.bot}</p>` : ''}<div class="jr__b">${p.acts.map(([act]) => `<button type="button">${act}</button>`).join('')}<span aria-live="polite"></span></div></div>`).join('')}
  ${['maya', 'jonas', 'priya'].map((p, i) => `<span class="jr__o jr__o--${i}"><canvas data-who="${p}" aria-hidden="true"></canvas><small>${p[0].toUpperCase()}${p.slice(1)}</small></span>`).join('')}
  <div class="jr__s" aria-hidden="true"><canvas></canvas></div></div><div class="jr__k" role="group" aria-label="Where Scout answers">${PLACES.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div></div>`;

const RIDE = 2.1, STAY = 5.2;
export function mount(host) {
  const el = host.querySelector('.jr'), art = el.querySelector('.jr__a'), places = [...el.querySelectorAll('.jr__p')], keys = [...el.querySelectorAll('.jr__k button')], rider = el.querySelector('.jr__s');
  let shape = WIDE, lead = 0, path, bright, stops = [], total = 1, at = 0, from = 0, began = 0, answered = -9, shown = -1, scale = 1, length = 0;
  const measure = () => {
    const narrow = getComputedStyle(el.querySelector('.jr__wide')).display === 'none', picture = el.querySelector(narrow ? '.jr__narrow' : '.jr__wide'), probe = path?.cloneNode() ?? picture.querySelector('path').cloneNode(); shape = narrow ? NARROW : WIDE; [path, bright] = picture.querySelectorAll('path');
    stops = []; let d = ''; shape.pieces.forEach(([piece, stop]) => { d += piece; if (stop) { probe.setAttribute('d', d); stops.push(probe.getTotalLength()); } }); total = path.getTotalLength(); scale = picture.clientWidth / shape.box[0];
    lead = narrow ? 0 : Math.max(0, 880 - Math.max(0, (innerWidth / scale - shape.box[0]) / 2)); if (!length) length = lead; // it rides in from the edge of the screen
  };
  const show = (i) => { if (i === shown) return; shown = i; places.forEach((p, n) => p.toggleAttribute('data-on', n === i)); keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i))); };
  const clean = (i) => { const p = places[i]; delete p.dataset.said; set(p.querySelector('.jr__b span'), ''); p.querySelectorAll('button').forEach((b) => { b.inert = false; }); };
  Promise.all([import('./pixels.js'), import('../../engines/cast.js'), import('../../engines/runtime.ts')]).then(([{ bot, hop, stage }, { paintPerson }, { onTheme, theme }]) => {
    let scene; const me = stage(rider.querySelector('canvas'), () => (innerWidth < 1100 ? 2 : 3), () => scene?.redraw());
    const people = () => el.querySelectorAll('[data-who]').forEach((c) => paintPerson(c, { maya: 'leo@northstar', jonas: 'jules@northstar', priya: 'alex@northstar' }[c.dataset.who], { size: innerWidth < 1100 ? 40 : 48, theme: theme() })); people(); onTheme(people);
    measure(); from = lead;
    const go = (i, t) => { from = i === 0 && at === PLACES.length - 1 ? lead : length; at = i; began = t; clean(i); };
    scene = timeline({ el, still: 100, frame(t) {
      if (!stops.length) return; if (!STILL && t > began + RIDE + (answered > began ? Math.max(STAY - 1.5, answered - began - RIDE + 2.6) : STAY)) go((at + 1) % PLACES.length, t);
      const ride = STILL ? 1 : clamp((t - began) / RIDE), there = ride >= 1; length = from + (stops[at] - from) * ease(ride); const p = path.getPointAtLength(length), since = t - began - RIDE, glad = t - answered, happy = glad >= 0 && glad < 1.9 && !places[at].dataset.no;
      rider.style.transform = `translate(${(p.x * scale).toFixed(1)}px, ${(p.y * scale).toFixed(1)}px)`; bright.style.strokeDasharray = `${(STILL ? total : length) * scale} ${total * scale}`; if (there) show(at); else if (shown !== -1 && ride > 0.12) { shown = -1; places.forEach((n) => n.removeAttribute('data-on')); keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === at))); }
      if (!me.W) return; me.clear(); bot(me.c, 'scout', { x: me.W / 2, y: me.H, mood: happy ? 'done' : there && !places[at].dataset.said ? 'needsYou' : there ? 'quiet' : 'working', t: happy ? glad * 1000 : t * 1000, yaw: there ? 0 : 0.5, ...(STILL ? {} : happy ? hop(glad, 8) : there ? hop(since, 6) : { lift: Math.abs(Math.sin(t * 9)) * 2 }) });
    } });
    addEventListener('resize', () => setTimeout(() => { measure(); length = Math.min(length, total); from = lead; scene.redraw(); }, 160));
    keys.forEach((key, i) => { key.onclick = () => { go(i, scene.t); if (shape === NARROW) places[i].scrollIntoView({ block: 'center', behavior: STILL ? 'auto' : 'smooth' }); if (STILL) shown = -1; scene.redraw(); }; });
    places.forEach((place, i) => place.querySelectorAll('button').forEach((b, n) => { b.onclick = () => { if (at !== i) { at = i; from = lead; } began = Math.min(began, scene.t - RIDE); answered = scene.t; place.dataset.said = ''; place.toggleAttribute('data-no', n === 1); set(place.querySelector('.jr__b span'), PLACES[i].acts[n][1]); place.querySelectorAll('button').forEach((x) => { x.inert = true; }); scene.redraw(); }; }));
  });
}
