// "A room with a view." You wake up, the curtain opens, and there is a brick wall, close enough to touch. Everybody has slept in that room. On your Home
// you pull the curtain once more. The views are the App's own skies, and each names who made it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, timeline } from '../scene.js';
import { SKIES } from '../little-things/sky.js';
import { range, tell } from '../store/parts.js';

const VIEWS = ['snowy-alps', 'calm-sea', 'balloons-at-dawn', 'ferris-wheel', 'ship-by-moonlight'].map((id) => SKIES.find((s) => s.id === id));
const BRICKS = ['#b4583f', '#a84f39', '#bd6248', '#9f4833'], WALL = `<svg class="vw-w" viewBox="-1300 0 2600 440" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect x="-1300" width="2600" height="440" fill="#7c4634"/>${range(11, (r) => range(23, (c) => `<rect x="${-1330 + c * 120 + (r % 2) * 60}" y="${3 + r * 41}" width="112" height="34" rx="2" fill="${BRICKS[Math.floor(hash(r, c) * 4)]}"/>`).join('')).join('')}
  <g transform="translate(330 0)"><path d="M0-10v460" stroke="#6b7280" stroke-width="26"/><path d="M-9-10v460" stroke="#8f97a5" stroke-width="6"/><path d="M-19 120h38v16h-38zM-19 330h38v16h-38z" fill="#565d6b"/></g><g transform="translate(-300 150)"><rect x="-70" width="140" height="150" fill="#3b2f35"/><path d="M-70 0h140v150H-70zM0 0v150M-70 74h140" fill="none" stroke="#d9cdbb" stroke-width="9"/><path d="M-84 150h168v14H-84z" fill="#d9cdbb"/><path d="M-62 70V20q24 30 56 34v16z" fill="#cbb58d" opacity=".7"/></g>
  <g class="vw-bird" transform="translate(-262 300)"><path d="M-34 0q-4-34 30-40 6-22 24-20 14 2 14 18l12 5-12 4q0 32-34 33z" fill="#8f98ad"/><path d="M-34 0l-30 6 26-22z" fill="#737c92"/><circle cx="20" cy="-46" r="3.500" fill="#fff"/><circle cx="21" cy="-46" r="2" fill="#1d1a22"/><path d="M8-38q10 8 24 4" stroke="#6fb48e" stroke-width="6" fill="none"/><path d="M-2 0v12M8 0v12" stroke="#e8804f" stroke-width="4"/></g></svg>`;
const FOOT = (k) => `<g class="vw-foot" transform="translate(${k * 58} 0)"><path d="M-30 90V34q0-40 30-40t30 40v56z" fill="#e0a87e"/>${range(5, (i) => `<ellipse cx="${(-23 + i * 11.500) * k}" cy="${[-13, -8, -5, -1, 5][i]}" rx="${[9, 7, 6.500, 6, 5.500][i]}" ry="${[12, 9, 8, 7, 7][i]}" fill="#e0a87e"/>`).join('')}</g>`;
const FIRST = '<b>“A room with a view.”</b> Well. It is a view.', LINES = [FIRST, ...VIEWS.map((s) => `<b>${s.name}.</b> ${s.painting ? 'A painting' : 'A photo'} by ${s.by}.`)];

export const html = `<div class="vw"><div class="vw__o">${WALL}${VIEWS.map((s, i) => `<img src="/r11/media/little-things/sky/${s.id}.webp" alt="" width="1920" height="960" loading="lazy" decoding="async"${i ? '' : ' data-on'}>`).join('')}<i class="vw__f" aria-hidden="true"></i></div><i class="vw__c" aria-hidden="true"></i><i class="vw__c vw__c--r" aria-hidden="true"></i><i class="vw__rail" aria-hidden="true"></i>
    <svg class="vw__bed" viewBox="-500 0 1000 150" aria-hidden="true">${FOOT(-1)}${FOOT(1)}<path d="M-520 160V96q40-44 150-40 130-2 210 6 90-26 160-26t160 26q80-8 210-6 110-4 150 40v64z" fill="var(--quilt)"/><path d="M-430 160q20-60 70-84M-240 160q30-50 90-84M240 160q-30-50-90-84M430 160q-20-60-70-84" stroke="var(--fold)" stroke-width="7" fill="none" stroke-linecap="round"/></svg></div>
  <div class="sg-k" role="group" aria-label="The view">${VIEWS.map((s, i) => `<button type="button" aria-pressed="${!i}">${s.name}</button>`).join('')}</div><p class="sg-say ed-reserve"><span aria-live="polite">${LINES[1]}</span>${reserveHTML(LINES)}</p>`;

/** Seconds: open, how long the wall is looked at, how long a view is; closing and opening take `pull`. */
const T = { wall: 1.6, view: 4.2, pull: 0.55 };
export function mount(host) {
  const el = host.querySelector('.vw'), left = el.querySelector('.vw__c'), right = el.querySelector('.vw__c--r'), pics = [...el.querySelectorAll('img')], bird = el.querySelector('.vw-bird'), feet = [...el.querySelectorAll('.vw-foot')], buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span');
  let now = STILL ? 0 : -1, next = 0, open = STILL ? 1 : 0, way = 1, since = 0, own = false;
  const show = (i) => { now = i; pics.forEach((p, k) => p.toggleAttribute('data-on', k === i)); buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, LINES[i + 1]); };
  buttons.forEach((b, i) => { b.onclick = () => { own = true; if (STILL) { show(i); return; } next = i; way = -1; buttons.forEach((x, k) => x.setAttribute('aria-pressed', String(k === i))); }; });
  const pull = () => { const k = ease(open); left.style.transform = `translateX(${(-k * 84).toFixed(2)}%)`; right.style.transform = `scaleX(-1) translateX(${(-k * 84).toFixed(2)}%)`; };
  show(now); pull();
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt; open = clamp(open + (way * dt) / T.pull); if (way < 0 && open === 0) { show(next); way = 1; since = 0; }
    if (!own && way > 0 && since > (now < 0 ? T.wall : T.view)) { next = (now + 1) % VIEWS.length; if (next === 0 && now > 0) next = -1; way = -1; }
    pull(); bird.setAttribute('transform', `translate(${(-262 + Math.sin(t * 1.4) * 8).toFixed(1)} 300) rotate(${(Math.sin(t * 5) * 3).toFixed(1)})`); const joy = now >= 0 && open > 0.5; feet.forEach((f, i) => { const k = i ? 1 : -1; f.setAttribute('transform', `translate(${k * 58} ${joy ? (-4 - Math.abs(Math.sin(t * 4 + i)) * 7).toFixed(1) : 5}) rotate(${(k * (joy ? 6 + Math.sin(t * 6 + i * 1.6) * 13 : 14)).toFixed(1)} 0 90)`); });
  } });
}
