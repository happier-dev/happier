// The journey, condensed: six stops (Idea, Design, Build, Deploy, Market, Measure) of one fictional checkout redesign, each
// a time, one line and one picture, joined by a dotted line in the planet's colour ramp. A picture is a real phone-screen
// crop, or, for a step without a real capture yet, the figure journey-figs.js draws for it. A reusable module: the short
// home mounts it, and a feature page (Software factory) can too.
//
//   import { mountDayStrip } from './day-strip.js';
//   mountDayStrip(document.querySelector('#where'));   // an empty element; the strip brings its own stylesheet and art
//
// The page needs lab.css (tokens) and should call armReveals/field quiet-sets itself if it uses them; the strip paints its
// plates through plate-art.js and repaints on a theme change.
import { isDark, onTheme } from './lab-shim.js';
import { PLANET_SAMPLER } from './planet.mjs';
import { armPlates } from './plate-art.js';
import { journeyFigHTML, armJourneyFigs } from './journey-figs.js';

const REAL = new URL('/r11/real/', import.meta.url).href;
const PHONE = [1179, 2556];
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const theme = () => (isDark() ? 'dark' : 'light');

/** The six stops. `crop` is [x, y, w, h] of the phone screen file; `fig` names a journey figure instead; `t` is the stop's place on the planet's ramp. */
export const DAY = [
  { time: '9:15 AM', st: 'Idea', t: 0.03, palette: 'sand', line: 'Checkout drops off on mobile. You brief the change in a Session and draft layout variants in Design.', stem: 'home.phone.screen', crop: [0, 0.14, 1, 0.3075], alt: 'Starting a Session from a phone' },
  { time: '10:05 AM', st: 'Design', t: 0.2, palette: 'orchid', line: 'You select the summary card on the canvas and iterate on it with an agent in Side Chat.', fig: 'side' },
  { time: '11:20 AM', st: 'Build', t: 0.38, palette: 'daybreak', line: 'The chosen frame and its design system enter a coding Session. You review the diff and leave notes on exact lines.', stem: 'review.detail.screen', crop: [0, 0.36, 1, 0.3075], alt: 'Notes left on the exact lines of a diff' },
  { time: '1:10 PM', st: 'Deploy', t: 0.54, palette: 'indigo', line: 'You approve the release and ship to your server or platform target, with the receipt and logs attached.', stem: 'deployments.hero.screen', crop: [0, 0.15, 1, 0.3075], alt: 'Deployments for the storefront' },
  { time: '2:05 PM', st: 'Market', t: 0.7, palette: 'aurora', line: 'You export a launch graphic from Design to a Social draft and check the post-deploy SEO crawl.', fig: 'social' },
  { time: '4:45 PM', st: 'Measure', t: 0.9, palette: 'lagoon', line: 'Happier Analytics compares funnels and latency before and after the deploy and opens a diagnosis Session when a threshold moves.', fig: 'ins' },
];

const shot = (s) => { if (s.fig) return `<div class="dy__shot dy__shot--fig" style="--ar:1.5">${journeyFigHTML(s.fig)}</div>`; const [cx, cy, cw, ch] = s.crop, ar = (PHONE[0] * cw) / (PHONE[1] * ch); return `<div class="dy__shot" style="--cx:${cx};--cy:${cy};--cw:${cw};--ch:${ch};--ar:${ar.toFixed(4)}"><img data-stem="${s.stem}" src="${REAL}${s.stem}-${theme()}.webp" alt="${esc(s.alt)}" loading="lazy" decoding="async"></div>`; };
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
  if (stops.some((s) => s.fig) && !document.querySelector('link[href="/r11/styles/components/journey-figs.css"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/r11/styles/components/journey-figs.css'; document.head.appendChild(l); }
  const ol = el.tagName === 'OL' ? el : el.appendChild(document.createElement('ol'));
  ol.classList.add('dy'); if (!ol.hasAttribute('aria-label')) ol.setAttribute('aria-label', 'The day, stop by stop');
  ol.innerHTML = stops.map(stopHTML).join('');
  const paintRamp = () => { const t = theme(); ol.querySelectorAll('.dy__stop').forEach((li, i) => { li.style.setProperty('--c', ramp(stops[i].t, t)); li.style.setProperty('--c2', ramp((stops[i + 1] || stops[i]).t, t)); }); };
  paintRamp();
  armJourneyFigs(ol);
  const plates = armPlates(() => [...ol.querySelectorAll('.dy__pl')], () => ({ calm: true, pitch: 4 }));
  onTheme(() => { const t = theme(); ol.querySelectorAll('img[data-stem]').forEach((im) => { im.src = `${REAL}${im.dataset.stem}-${t}.webp`; }); paintRamp(); plates.near(); });
  addEventListener('resize', () => plates.near(), { passive: true });
  return ol;
}
