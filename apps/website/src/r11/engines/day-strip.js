// The example day, condensed: six stops (Discuss, Build, Review, Ship, Watch, Fix), each a time, one line and one real
// phone-screen crop, joined by a dotted line in the planet's colour ramp. The people and the bug are made up; every screen
// is the real app. A reusable module: the short home mounts it, and a feature page (Software factory) can too.
//
//   import { mountDayStrip } from './day-strip.js';
//   mountDayStrip(document.querySelector('#where'));   // an empty element; the strip brings its own stylesheet and art
//
// The page needs lab.css (tokens) and should call armReveals/field quiet-sets itself if it uses them; the strip paints its
// plates through plate-art.js and repaints on a theme change.
import { isDark, onTheme } from './lab-shim.js';
import { PLANET_SAMPLER } from './planet.mjs';
import { armPlates } from './plate-art.js';

const REAL = new URL('/r11/real/', import.meta.url).href;
const PHONE = [1179, 2556];
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const theme = () => (isDark() ? 'dark' : 'light');

/** The six stops. `crop` is [x, y, w, h] of the phone screen file; `t` is the stop's place on the planet's ramp. */
export const DAY = [
  { time: '12:40 PM', st: 'Discuss', t: 0.03, palette: 'sand', line: 'Carts vanish at sign-in. You tell your phone on the walk back from lunch.', stem: 'home.phone.screen', crop: [0, 0.14, 1, 0.3075], alt: 'Starting a session from a phone' },
  { time: '1:40 PM', st: 'Build', t: 0.18, palette: 'daybreak', line: 'By two, a lead agent and two helpers are on it while you sit in a meeting.', stem: 'control-room.phone.screen', crop: [0, 0.14, 1, 0.3075], alt: 'A lead agent splitting the work between two helpers' },
  { time: '3:40 PM', st: 'Review', t: 0.38, palette: 'orchid', line: 'You read the diff and leave notes on the lines you care about.', stem: 'review.detail.screen', crop: [0, 0.36, 1, 0.3075], alt: 'Notes left on the exact lines of a diff' },
  { time: '4:36 PM', st: 'Ship', t: 0.56, palette: 'indigo', line: 'The fix goes to staging, then production, from the same place.', stem: 'deployments.hero.screen', crop: [0, 0.15, 1, 0.3075], alt: 'Staging and production for the storefront' },
  { time: '5:52 PM', st: 'Watch', t: 0.68, palette: 'aurora', needs: true, line: 'On your way out, an alert lands next to your issues: some carts still empty.', stem: 'triage.hero.screen', crop: [0, 0.085, 1, 0.3075], alt: 'Issues and alerts that need you, in one list' },
  { time: '6:14 PM', st: 'Fix', t: 0.9, palette: 'lagoon', needs: true, line: 'A Bot has read the trace and written the fix. You approve it from the train.', stem: 'session-handoff.hero.screen', crop: [0, 0.085, 1, 0.3075], alt: 'The fix, ready for your approval' },
];

const shot = (s) => { const [cx, cy, cw, ch] = s.crop, ar = (PHONE[0] * cw) / (PHONE[1] * ch); return `<div class="dy__shot" style="--cx:${cx};--cy:${cy};--cw:${cw};--ch:${ch};--ar:${ar.toFixed(4)}"><img data-stem="${s.stem}" src="${REAL}${s.stem}-${theme()}.webp" alt="${esc(s.alt)}" loading="lazy" decoding="async"></div>`; };
const stopHTML = (s, i) => `<li class="dy__stop${s.needs ? ' dy__stop--needs' : ''}" data-i="${i}">
    <span class="dy__rail" aria-hidden="true"><i class="dy__node"></i></span>
    <p class="dy__stamp"><time>${s.time}</time><span>${s.st}</span></p>
    <p class="dy__t">${esc(s.line)}</p>
    <figure class="dy__pl" data-palette="${s.palette}" data-disc="0.5,0.12,0.9"><canvas class="art" aria-hidden="true"></canvas>${shot(s)}</figure>
  </li>`;

const { PLANET_PALETTES, gradient, inkDot } = PLANET_SAMPLER;
const ramp = (t, th) => { const dark = th !== 'light'; let c = gradient(PLANET_PALETTES[dark ? 'dark' : 'light'].body, 0.02 + 0.84 * Math.min(1, Math.max(0, t))); if (!dark) c = inkDot(c, 'light'); return `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`; };

let styled = false;
/** Render the six stops into `el` (an empty element: an <ol> is made inside it, or `el` is used if it is already an <ol>). */
export function mountDayStrip(el, { stops = DAY } = {}) {
  if (!styled && !document.querySelector('link[data-day-strip]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/r11/styles/day-strip.css'; l.dataset.dayStrip = ''; document.head.appendChild(l); styled = true; }
  const ol = el.tagName === 'OL' ? el : el.appendChild(document.createElement('ol'));
  ol.classList.add('dy'); if (!ol.hasAttribute('aria-label')) ol.setAttribute('aria-label', 'The day, stop by stop');
  ol.innerHTML = stops.map(stopHTML).join('');
  const paintRamp = () => { const t = theme(); ol.querySelectorAll('.dy__stop').forEach((li, i) => { li.style.setProperty('--c', ramp(stops[i].t, t)); li.style.setProperty('--c2', ramp((stops[i + 1] || stops[i]).t, t)); }); };
  paintRamp();
  const plates = armPlates(() => [...ol.querySelectorAll('.dy__pl')], () => ({ calm: true, pitch: 4 }));
  onTheme(() => { const t = theme(); ol.querySelectorAll('img[data-stem]').forEach((im) => { im.src = `${REAL}${im.dataset.stem}-${t}.webp`; }); paintRamp(); plates.near(); });
  addEventListener('resize', () => plates.near(), { passive: true });
  return ol;
}
