// You are away. The neighbour is up all night anyway, so you leave one key: the one for the garage where build-box stands. Work arrives, he goes
// over and opens it. Your other keys hang at your place, in a box only you can open. Take the one key back, and the garage stays shut.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, robot } from './parts.js';

const NOTE = ['Always-On can read this key to start build-box, so it is not end-to-end encrypted. Your code, transcripts and every other secret still are.', 'Only your devices can read this key, so Always-On can’t start build-box. The change applies from the next job.'];
const WOLF = { name: 'Always-On', hair: 'bald', tint: 5, skin: 0, cloth: '#5b6fb5', extra: 'beard' };
const keyArt = (c) => `<svg viewBox="0 0 34 60" aria-hidden="true"><circle cx="17" cy="14" r="10.500" fill="none" stroke="${c}" stroke-width="6"/><path d="M17 25v31M17 40h9M17 51h11" stroke="${c}" stroke-width="6" stroke-linecap="round"/></svg>`;
const roof = (x, w, y, h, c) => `<path d="M${x - 26} ${y}L${x + w / 2} ${y - h}L${x + w + 26} ${y}z" fill="${c}"/>`;
const win = (x, y, w, h, lit = false) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${lit ? '#ffdf94' : 'var(--pane)'}"/><path d="M${x + w / 2} ${y}v${h}M${x} ${y + h / 2}h${w}" stroke="var(--frame)" stroke-width="5"/><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="var(--frame)" stroke-width="7"/>`;
const tree = (x, s, c) => `<path d="M${x - 5} 400v-60h10v60z" fill="var(--trunk)"/><circle cx="${x}" cy="${400 - 92 * s}" r="${50 * s}" fill="${c}"/><circle cx="${x - 26 * s}" cy="${400 - 66 * s}" r="${34 * s}" fill="${c}"/><circle cx="${x + 28 * s}" cy="${400 - 64 * s}" r="${32 * s}" fill="${c}"/>`;
const STREET = `<svg class="nb-bg" viewBox="-1300 0 2600 470" aria-hidden="true"><path d="M-1300 330q180-90 380-40t420-50 420 30 380-60 420 70 580-50v260h-2600z" fill="var(--hill)"/>${tree(-880, 1.1, 'var(--leaf)')}${tree(-1130, 0.9, 'var(--leaf-2)')}${tree(880, 1, 'var(--leaf-2)')}${tree(1120, 1.2, 'var(--leaf)')}${tree(-190, 0.62, 'var(--leaf-2)')}${tree(196, 0.62, 'var(--leaf)')}
  <rect x="-1300" y="398" width="2600" height="80" fill="var(--street)"/><path d="M-1300 398h2600" stroke="var(--kerb)" stroke-width="10"/>${Array.from({ length: 14 }, (_, i) => `<path d="M${-1270 + i * 190} 444h90" stroke="#fff" stroke-opacity=".5" stroke-width="6"/>`).join('')}
  <g><rect x="-690" y="150" width="400" height="248" fill="#e8c69a"/>${roof(-690, 400, 154, 116, '#a34a39')}<rect x="-420" y="60" width="38" height="70" fill="#a34a39"/>${win(-664, 178, 62, 78)}<rect x="-378" y="236" width="68" height="162" fill="#5d3a2a"/><circle cx="-322" cy="320" r="5" fill="#f0c04c"/></g>
  <g><rect x="-126" y="196" width="252" height="202" fill="#cfc6b8"/><path d="M-146 200h292v-30h-292z" fill="#6f665c"/><rect x="-94" y="236" width="188" height="162" fill="#2a2320"/><rect class="nb-light" x="-94" y="236" width="188" height="162" fill="#ffd98a"/></g>
  <g><rect x="296" y="150" width="400" height="248" fill="#b9cbe6"/>${roof(296, 400, 154, 116, '#4a5f9e')}<rect x="560" y="50" width="38" height="80" fill="#4a5f9e"/>${win(612, 178, 62, 78, true)}<rect x="316" y="236" width="68" height="162" fill="#34406e"/><circle cx="374" cy="320" r="5" fill="#f0c04c"/></g></svg>`;

export const html = `<div class="nb" data-mode="home"><div class="nb__s"><div class="nb__w">${STREET}
    <div class="nb__y"><p>Your place</p><ul><li><i class="nb__hook"></i><b>Hetzner API key</b><small>Starts build-box when work arrives</small></li><li>${keyArt('#8a6a3a')}<b>Production DB password</b><small>${icon('lock', 12)}Used by your daemon only</small></li></ul></div>
    <div class="nb__n"><p>Happier Cloud, next door</p><ul><li><i class="nb__hook"></i><b>One key, for one job</b><small>It opens the garage, nothing else</small></li></ul></div>
    <p class="nb__sign">build-box</p><div class="nb__g"><i class="nb__r" aria-hidden="true">${robot('claude')}</i><i class="nb__d"></i></div>
    <i class="nb__k" aria-hidden="true">${keyArt('#f0b429')}</i><div class="nb__p" aria-hidden="true">${person(WOLF, { full: true })}</div><p class="nb__b" aria-hidden="true"></p></div></div>
  ${keys('Who can read the Hetzner API key', ['Home-managed', 'End-to-end encrypted'])}<p class="ao-t ed-reserve"><span aria-live="polite">${NOTE[0]}</span>${reserveHTML(NOTE)}</p></div>`;

/** Seconds from the moment a key changes hands: it arrives, he sets off, he stands at the garage, the door is up. */
const T = { got: 0.8, there: 2.3, open: 3.1, end: 6.6 };
export function mount(host) {
  const el = host.querySelector('.nb'), $ = (s) => el.querySelector(s), buttons = [...el.querySelectorAll('.ao-keys button')], told = $('.ao-t span'), key = $('.nb__k'), man = $('.nb__p'), door = $('.nb__d'), light = $('.nb-light'), bubble = $('.nb__b'), hooks = [...el.querySelectorAll('.nb__hook')], world = $('.nb__w');
  let mode = 0, began = STILL ? -99 : -T.got, mx = 420, held = false;
  const pick = (m) => { if (m !== mode) began = STILL ? -99 : scene.t; mode = m; el.dataset.mode = m ? 'e2ee' : 'home'; press(buttons, m); set(told, NOTE[m]); };
  const spot = (h) => { const w = world.getBoundingClientRect(), r = h.getBoundingClientRect(), s = w.width ? w.width / 2600 : 1; return [(r.left + r.width / 2 - w.left) / s - 1300, (r.top - w.top) / s]; };
  const scene = timeline({ el, frame(t, dt) {
    const u = t - began; if (!STILL && !held && u > T.end) { pick(1 - mode); return; }
    const from = spot(hooks[mode ? 1 : 0]), to = spot(hooks[mode ? 0 : 1]), k = ease(u / T.got), kx = from[0] + (to[0] - from[0]) * k, ky = from[1] + (to[1] - from[1]) * k - Math.sin(k * Math.PI) * 130;
    // In his hand on the way to the garage, back on the hook otherwise.
    const carries = !mode && u > T.got + 0.15, target = u > T.got * 0.6 ? 112 : 420, d = clamp(target - mx, -240 * dt, 240 * dt); mx = STILL ? 112 : mx + d; const walks = Math.abs(d) > 0.05, up = mode ? 0 : ease((u - T.there) / (T.open - T.there));
    man.style.transform = `translate(${mx.toFixed(1)}px, ${(walks ? -Math.abs(Math.sin(t * 11)) * 5 : 0).toFixed(1)}px) rotate(${(walks ? Math.sin(t * 11) * 3 : 0).toFixed(1)}deg)`;
    key.style.transform = carries ? `translate(${(mx - 46).toFixed(1)}px, 318px) scale(.72)` : `translate(${kx.toFixed(1)}px, ${ky.toFixed(1)}px) rotate(${(Math.sin(k * Math.PI) * 200).toFixed(0)}deg)`;
    door.style.transform = `translateY(${(-up * 150).toFixed(1)}px)`; light.style.opacity = up; el.toggleAttribute('data-open', up > 0.95);
    const say = u < T.there - 0.5 ? '' : mode ? 'No key, no start.' : up > 0.9 ? 'Work is here. Up you get.' : ''; bubble.toggleAttribute('data-on', !!say); if (say) set(bubble, say); bubble.style.transform = `translate(${mx.toFixed(1)}px, 0) translate(-18%, 0)`;
  } });
  buttons.forEach((b, m) => { b.onclick = () => { held = true; pick(m); scene.redraw(); }; });
}
