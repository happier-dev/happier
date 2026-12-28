// A truffle pig in an autumn wood. Everything you ever did with your agents lies in the ground. Half a sentence is typed into Search, the
// pig puts its nose down, trots to the right spot and digs it up, and it lands under the field as the app lists it. Press a truffle and it goes there.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, hash, set, timeline } from '../scene.js';
import { field, hit } from './parts.js';

/** What lies in the ground: x and depth in per cent, what somebody types, and what comes up. The first four are there on a phone too. */
const DOWN = [
  { x: 63, y: 44, kind: 'A conversation', glyph: 'chat', q: 'the retry thing we dec', g: 'm:claude', title: '“…settled on <mark>five attempts</mark> with jitter”', sub: 'Retry cap during deploys · build-box', meta: '3 weeks ago' },
  { x: 27, y: 50, kind: 'A file', glyph: 'book', q: 'order butt', g: 'book', title: '<mark>OrderButt</mark>on.tsx', sub: 'rye-shop/src/cart', meta: '+4 −2' },
  { x: 84, y: 40, kind: 'A setting', glyph: 'sliders', q: 'text bigg', g: 'sliders', title: '<mark>Text</mark> size', sub: 'Settings · Appearance' },
  { x: 11, y: 38, kind: 'A decision', glyph: 'pin', q: 'why brown', g: 'pin', title: 'The order button is <mark>brown</mark>', sub: 'Shop memory · approved by you', meta: 'Oct 18' },
  { x: 45, y: 62, kind: 'A commit', glyph: 'branch', q: 'postgres to', g: 'branch', title: 'Upgrade <mark>postgres to</mark> 17', sub: 'a41c9e2 · main', meta: '6 days ago' },
  { x: 73, y: 66, kind: 'A line in a file', glyph: 'terminal', q: 'backoff(', g: 'terminal', title: 'retry.ts:<mark>23</mark>', sub: '<code>await <mark>backoff(</mark>attempt)</code>', meta: 'MacBook Pro' },
  { x: 36, y: 34, kind: 'A pull request', glyph: 'steer', q: 'double bill', g: 'steer', title: 'Stop <mark>double bill</mark>ing on retry', sub: '#212 · rye-shop', meta: 'Merged' },
  { x: 54, y: 32, kind: 'An issue', glyph: 'tag', q: 'login on ipa', g: 'tag', title: '<mark>Login on iPa</mark>d jumps', sub: 'SHOP-84 · Linear', meta: 'Open' },
];
const ORDER = [0, 1, 2, 3];
const PIG = `<svg viewBox="0 0 230 140" aria-hidden="true"><path class="tail" d="M36 60c-18 4-24-16-11-19 11-2 12 14 1 13-11 0-15-11-10-19" fill="none" stroke="#d98a8c" stroke-width="5" stroke-linecap="round"/>
  <g class="leg b"><path d="M64 96v36" stroke="#c97b80" stroke-width="19" stroke-linecap="round"/><path d="M55 134h19" stroke="#6b3c40" stroke-width="8" stroke-linecap="round"/></g><g class="leg c"><path d="M148 96v36" stroke="#c97b80" stroke-width="19" stroke-linecap="round"/><path d="M139 134h19" stroke="#6b3c40" stroke-width="8" stroke-linecap="round"/></g>
  <path d="M30 70c0-32 34-44 76-44 40 0 66 16 66 46s-28 44-68 44c-42 0-74-14-74-46z" fill="#eba3a3"/><path d="M42 92c22 20 84 22 118 4-14 14-34 20-58 20-28 0-50-8-60-24z" fill="#d98a8c"/><path d="M74 34c16-6 38-8 56-4" fill="none" stroke="#f6c1bd" stroke-width="6" stroke-linecap="round"/>
  <g class="leg c"><path d="M50 98v34" stroke="#e39598" stroke-width="20" stroke-linecap="round"/><path d="M40 134h20" stroke="#6b3c40" stroke-width="9" stroke-linecap="round"/></g><g class="leg b dig"><path d="M132 98v34" stroke="#e39598" stroke-width="20" stroke-linecap="round"/><path d="M122 134h20" stroke="#6b3c40" stroke-width="9" stroke-linecap="round"/></g>
  <g class="head"><path d="M142 60c0-22 16-34 36-32 18 2 26 16 27 30l2 22c0 14-14 18-28 18-22 0-37-14-37-38z" fill="#f0aeab"/><path d="M198 58h14c10 0 15 7 15 17s-5 17-15 17h-16z" fill="#e39598"/><ellipse cx="224" cy="75" rx="5.5" ry="14" fill="#c97b80"/><ellipse cx="225" cy="69" rx="2" ry="3.4" fill="#6b3c40"/><ellipse cx="225" cy="81" rx="2" ry="3.4" fill="#6b3c40"/><path d="M190 90c4 5 10 6 15 4" fill="none" stroke="#a85a62" stroke-width="3" stroke-linecap="round"/><circle cx="190" cy="56" r="4.2" fill="#33201f"/><circle cx="191.5" cy="54.5" r="1.3" fill="#fff"/><path d="M150 26c-10 12-10 32 6 40 12-6 20-18 18-34-8-6-16-8-24-6z" fill="#d98a8c"/></g></svg>`;
const tree = (cls, trunk, hues) => `<svg class="spg__t ${cls}" viewBox="0 0 220 380" aria-hidden="true"><path d="M98 380c4-70 2-130-4-190h32c-6 60-8 120-2 190z" fill="${trunk}"/><path d="M110 260c26-14 40-30 48-54M108 230c-22-10-36-26-42-46" fill="none" stroke="${trunk}" stroke-width="9" stroke-linecap="round"/><g fill="${hues[0]}"><circle cx="62" cy="150" r="54"/><circle cx="160" cy="156" r="52"/><circle cx="110" cy="190" r="50"/></g><g fill="${hues[1]}"><circle cx="110" cy="84" r="66"/><circle cx="66" cy="112" r="42"/></g><g fill="${hues[2]}"><circle cx="138" cy="66" r="34"/><circle cx="90" cy="56" r="24"/><circle cx="176" cy="134" r="22"/></g></svg>`;
const leaf = (i) => `<i style="--x:${(hash(i, 1) * 100).toFixed(1)}%;--d:${(hash(i, 2) * -14).toFixed(1)}s;--s:${(9 + hash(i, 3) * 6).toFixed(1)}s;--c:${['#d9772f', '#e3a53a', '#b9482f', '#c98a3a'][i % 4]}"></i>`;
const stone = (i) => { const x = hash(i, 5) * 100, y = 20 + hash(i, 6) * 74, w = 8 + hash(i, 7) * 22; return `<i style="left:${x.toFixed(1)}%;top:${y.toFixed(0)}%;width:${w.toFixed(0)}px;height:${(w * 0.62).toFixed(0)}px"></i>`; };

export const html = `<div class="spg"><div class="spg__q">${field({ typed: DOWN[0].q })}<p class="aui spg__f" aria-live="polite">${hit(DOWN[0])}</p></div>
  <div class="spg__w" aria-hidden="true">${tree('is-a', '#5b3b2a', ['#a8452b', '#cf6b2c', '#e59a3c'])}${tree('is-b', '#4d3226', ['#94562a', '#d08a33', '#eab74e'])}${tree('is-c', '#5b3b2a', ['#8f3a2c', '#c0552f', '#e08a3a'])}${tree('is-d', '#4d3226', ['#a35b2a', '#d9932f', '#f0c255'])}${Array.from({ length: 16 }, (_, i) => leaf(i)).join('')}</div>
  <div class="spg__g"><div class="spg__e" aria-hidden="true"><svg class="spg__top"><defs><pattern id="spg-e" width="170" height="26" patternUnits="userSpaceOnUse"><path d="M0 14c14-9 26-9 42 0s30 7 44-1 28-8 42 1 28 7 42 0v14H0z"/></pattern></defs><rect width="100%" height="26" fill="url(#spg-e)"/></svg>${Array.from({ length: 34 }, (_, i) => stone(i)).join('')}</div>
    ${DOWN.map((d, i) => `<button type="button" class="spg__l" style="--x:${d.x}%;--y:${d.y}%" aria-label="${d.kind}: ${d.q}"${i === 0 ? ' data-up' : ''}>${icon(d.glyph, 24)}</button>`).join('')}<i class="spg__h" aria-hidden="true"></i></div>
  <div class="spg__p" aria-hidden="true"><div>${PIG}</div></div><div class="spg__d" aria-hidden="true">${'<i></i>'.repeat(12)}</div></div>`;

/** Seconds: typing, the way there at most, digging, and how long the find stays. */
const TYPE = 0.8, DIG = 0.5, REST = 3;
export function mount(host) {
  const el = host.querySelector('.spg'), typed = el.querySelector('[data-typed]'), ground = el.querySelector('.spg__g'), lumps = [...el.querySelectorAll('.spg__l')], hole = el.querySelector('.spg__h'), pig = el.querySelector('.spg__p'), body = pig.firstElementChild, legs = [...el.querySelectorAll('.leg')], head = el.querySelector('.head'), dirt = [...el.querySelectorAll('.spg__d i')], found = el.querySelector('.spg__f');
  let W = null, top = 0, nose = 0, deep = 0, at = 0, turn = 0, since = 0, from = 0, x = 0, face = 1;
  const measure = () => { W = el.clientWidth; top = ground.offsetTop; nose = pig.offsetWidth * 0.86; deep = top - found.offsetTop - found.offsetHeight / 2; };
  /** Where the pig's middle has to stand, and which way it looks, so that its nose is over the truffle. */
  const goal = (i) => { const t = lumps[i].offsetLeft + lumps[i].offsetWidth / 2, way = t > x ? 1 : -1, stand = t - way * (nose - pig.offsetWidth / 2); return { t, way: stand > 40 && stand < W - 40 ? way : -way, stand: stand > 40 && stand < W - 40 ? stand : t + way * (nose - pig.offsetWidth / 2) }; };
  let to;
  const begin = (i, now) => { at = i; since = now; from = x; to = goal(i); found.innerHTML = hit(DOWN[i]); lumps.forEach((l) => l.removeAttribute('data-up')); };
  const scene = timeline({ el, frame(t) {
    if (W === null) { measure(); x = STILL ? 0 : W * 0.2; begin(0, t); if (STILL) x = to.stand; }
    const go = Math.min(1.05, 0.3 + Math.abs(to.stand - from) / 1100), u = STILL ? 9 : t - since, k = clamp((u - 0.25) / go), there = 0.25 + go, dig = clamp((u - there) / DIG), up = clamp((u - there - DIG) / 0.5);
    if (!STILL && u > there + DIG + REST) { turn += 1; begin(ORDER[turn % ORDER.length], t); return; }
    const n = Math.round(clamp(u / TYPE) * DOWN[at].q.length); set(typed, DOWN[at].q.slice(0, n));
    x = from + (to.stand - from) * (k < 1 ? ease(k) : 1); if (k > 0) face = to.way;
    const trots = k > 0 && k < 1, digs = dig > 0 && dig < 1, step = Math.sin(t * 19);
    pig.style.transform = `translate(${x.toFixed(1)}px, ${(trots ? -Math.abs(step) * 5 : digs ? Math.sin(t * 40) * 1.5 : 0).toFixed(1)}px)`; body.style.transform = `scaleX(${face})`;
    legs.forEach((l) => { l.style.transform = `rotate(${(trots ? step * (l.classList.contains('b') ? 24 : -24) : digs && l.classList.contains('dig') ? Math.sin(t * 34) * 32 - 12 : 0).toFixed(1)}deg)`; });
    head.style.transform = `rotate(${(trots ? 24 + Math.sin(t * 9) * 5 : digs ? 34 + Math.sin(t * 34) * 5 : up > 0 ? -12 + Math.sin(t * 5) * 2 : 0).toFixed(1)}deg)`;
    dirt.forEach((d, i) => { const age = digs ? (dig * DIG * 2.6 + i / 12) % 1 : 1, way = -face * (30 + hash(i, 3) * 90); d.style.opacity = digs ? 1 - age * 0.6 : 0; d.style.transform = `translate(${(to.t + way * age).toFixed(1)}px, ${(top + 8 - Math.sin(age * Math.PI) * (28 + hash(i, 4) * 46)).toFixed(1)}px)`; });
    lumps[at].toggleAttribute('data-up', up > 0); hole.toggleAttribute('data-on', dig > 0.3); hole.style.left = `${to.t.toFixed(0)}px`;
    const fly = ease(up), over = Math.sin(fly * Math.PI); found.style.opacity = clamp(up * 4); found.style.transform = `translate(${((to.t - W / 2) * (1 - fly)).toFixed(1)}px, ${(deep * (1 - fly) - over * 40).toFixed(1)}px) scale(${(0.16 + 0.84 * fly + over * 0.05).toFixed(3)})`; // out of the hole, up to where Search lists it
  } });
  lumps.forEach((l, i) => { l.onclick = () => { begin(i, scene.t); if (STILL) x = to.stand; scene.redraw(); }; });
  const again = () => { if (W === null) return; measure(); to = goal(at); from = x = clamp(x, 0, W); scene.redraw(); };
  addEventListener('resize', () => setTimeout(again, 140)); document.fonts?.ready.then(again);
}
