// The server as a waiter. What you write on one device goes into a bowl as alphabet soup; he carries it across, looks at it, and reads
// nothing. On the other side the letters come out in the right order again, because your devices have the key and he hasn't.
import { icon, masked } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run, set } from '../scene.js';
import { tell } from './parts.js';

const SECRETS = [['Mail password', 'croissant at dawn'], ['Database login', 'butter before rye'], ['Wi-Fi password', 'two sugars please']];
const SAYS = { go: '<b>Encrypted on your device.</b> From here on it is ciphertext.', way: '<b>The server carries it.</b> It can’t read it.', there: '<b>Opened on your other device,</b> which holds a key too.' };
/** Seconds: the letters go into the bowl, he walks, he looks into it, he arrives, and they come out again. */
const T = { pour: 0.05, walk: 0.7, look: 1.6, on: 2.5, there: 3.6, read: 4.5, end: 6.9 };
const TABLE = '<svg viewBox="0 0 316 130" aria-hidden="true"><path d="M140 26h36v84h-36z" fill="#5a2118"/><ellipse cx="158" cy="112" rx="70" ry="12" fill="#5a2118"/><ellipse cx="158" cy="22" rx="156" ry="20" fill="#fff7ea"/><path d="M2 22c10 22 60 22 78 34 20-12 58-12 78 0 20-12 58-12 78 0 18-12 68-12 78-34 0 28-312 28-312 0z" fill="#e6d3b8"/></svg>';
const WAITER = `<svg viewBox="0 0 190 280" aria-hidden="true"><g class="so__l"><path d="M80 206v52" stroke="#1f2430" stroke-width="15" stroke-linecap="round"/><path d="M70 270c0-14 30-14 32 0z" fill="#14161c"/></g><g class="so__l"><path d="M108 206v52" stroke="#2a3040" stroke-width="15" stroke-linecap="round"/><path d="M98 270c0-14 30-14 32 0z" fill="#14161c"/></g>
  <rect x="44" y="64" width="100" height="150" rx="17" fill="#5b6c88"/><path d="M44 140h100v57a17 17 0 0 1-17 17H61a17 17 0 0 1-17-17z" fill="#fff7ea"/><path d="M80 132l14 9 14-9v20l-14-8-14 8z" fill="#c8402f"/>${[0, 1].map((i) => `<rect x="56" y="${166 + i * 20}" width="76" height="11" rx="5" fill="#dccbb0"/><circle cx="66" cy="${171.5 + i * 20}" r="3" fill="#3fae7a"/>`).join('')}
  <g class="so__eye" fill="#fff6e2"><ellipse cx="80" cy="92" rx="6" ry="8"/><ellipse cx="114" cy="92" rx="6" ry="8"/></g><path d="M75 114c8-7 16-7 22-1 6-6 14-6 22 1-8 7-16 6-22 2-6 4-14 5-22-2z" fill="#1f2430"/>
  <path d="M48 150C22 150 14 120 30 92" fill="none" stroke="#5b6c88" stroke-width="15" stroke-linecap="round"/><circle cx="31" cy="86" r="9" fill="#fff7ea"/><path d="M140 150c18 4 24 20 14 34" fill="none" stroke="#5b6c88" stroke-width="15" stroke-linecap="round"/>
  <ellipse cx="34" cy="76" rx="74" ry="9" fill="#e9eef2"/><ellipse cx="34" cy="74" rx="74" ry="8" fill="#c9d3da"/><path d="M-30 30H98c0 28-26 44-64 44S-30 58-30 30z" fill="#fff"/><ellipse cx="34" cy="30" rx="64" ry="19" fill="#fff"/><ellipse cx="34" cy="31" rx="57" ry="15" fill="#eeb14c"/></svg>`;
/** A saved secret open in the app, on the laptop with its list beside it. */
const app = (soft, list) => `<div class="so__a aui">${list ? `<div class="so__l1">${icon('key', 15)}<i></i>${icon('folder', 15)}${icon('chat', 15)}</div>` : ''}<div><p class="so__t">${list ? '' : icon('key', 14)}<b>${SECRETS[0][0]}</b></p><small>Saved secret</small><p class="so__v"${soft ? ' data-soft' : ''}>${SECRETS[0][1]}</p>${list ? `<p class="so__o"><span>Registry token</span>${masked(8)}</p><p class="so__o"><span>Backup key</span>${masked(8)}</p>` : ''}</div></div>`;

export const html = `<div class="so"><div class="so__e so__e--a">${TABLE}<div class="so__d"><p class="so__n">Your laptop</p><div class="so__lap"><div>${app(false, true)}</div></div></div></div>
  <i class="so__w" style="transform:translateX(calc(50vw - 95px))">${WAITER}</i><div class="so__e so__e--b">${TABLE}<div class="so__d"><p class="so__n">Your phone</p><div class="so__pho"><div>${app(false, false)}</div></div></div></div><canvas aria-hidden="true"></canvas></div>
  <div class="sx-f"><div class="sx-k" role="group" aria-label="The secret he carries">${SECRETS.map(([n], i) => `<button type="button" aria-pressed="${!i}">${n}</button>`).join('')}</div><p class="ed-reserve"><span aria-live="polite">${SAYS.way}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.so'), canvas = el.querySelector('canvas'), man = el.querySelector('.so__w'), legs = [...el.querySelectorAll('.so__l')], eyes = el.querySelector('.so__eye'), [mine, yours] = el.querySelectorAll('.so__v'), names = [...el.querySelectorAll('.so__t b')], keys = [...host.querySelectorAll('.sx-k button')], says = host.querySelector('.sx-f p span');
  let start = 0, now = 0, note = 0, box, wide, from, to, size, font;
  const pick = (i) => { note = i; press(keys, i); set(mine, SECRETS[i][1]); set(yours, SECRETS[i][1]); names.forEach((n) => set(n, SECRETS[i][0])); };
  const middle = (node) => { const r = node.getBoundingClientRect(); return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2]; };
  const scene = {
    el, canvas, still: T.look + 0.6, threshold: 0.3,
    layout() { box = el.getBoundingClientRect(); wide = man.offsetWidth; const a = el.querySelector('.so__e--a').getBoundingClientRect(), b = el.querySelector('.so__e--b').getBoundingClientRect(); from = a.right - box.left - wide * 0.12; to = b.left - box.left - wide * 0.72; if (from > to - 30) { const c = (from + to) / 2; from = c - 40; to = c + 40; } size = wide < 150 ? 13 : 19; font = getComputedStyle(document.body).fontFamily; },
    frame(c, t) {
      now = t; let u = t - start; if (u > T.end) { start = t; u = 0; pick((note + 1) % SECRETS.length); }
      const looks = u > T.look && u < T.on, k = u < T.look ? 0.5 * ease((u - T.walk) / (T.look - T.walk)) : 0.5 + 0.5 * ease((u - T.on) / (T.there - T.on)), home = ease((u - T.read - 0.6) / 1.4), x = lerp(lerp(from, to, k), from, home), walks = (u > T.walk && u < T.look) || (u > T.on && u < T.there) || (home > 0 && home < 1), step = Math.sin(t * 13);
      man.style.transform = `translate(${x.toFixed(1)}px, ${walks ? (-Math.abs(step) * 5).toFixed(1) : 0}px)`; legs.forEach((l, i) => { l.style.transform = walks ? `translate(${((i ? -step : step) * 11).toFixed(1)}px, ${(-Math.max(0, i ? step : -step) * 7).toFixed(1)}px)` : ''; }); eyes.style.transform = looks ? `translate(-7px, -3px) scale(1, ${(0.5 + 0.5 * Math.abs(Math.cos(t * 3))).toFixed(2)})` : '';
      tell(says, u < T.walk ? SAYS.go : u < T.there ? SAYS.way : SAYS.there); yours.toggleAttribute('data-soft', u < T.read);
      // The letters: out of the message, into the bowl, round and round in it, and out again in the right order.
      const z = wide / 190, bowl = [x + 34 * z, el.offsetHeight - parseFloat(getComputedStyle(man).bottom) - 249 * z], a = middle(mine), b = middle(yours), word = [...SECRETS[note][1]].filter((s) => s !== ' '), wideA = Math.min(150 * z, word.length * size * 0.66);
      c.font = `600 ${size}px ${font}`; c.textAlign = 'center'; c.textBaseline = 'middle'; if (u > T.read + 0.05 || u < T.pour) return;
      word.forEach((s, i) => {
        const turn = t * 0.8 + i * (TAU / 8), ring = i % 2 ? 1 : 0.5, soup = [bowl[0] + Math.cos(turn) * 44 * z * ring, bowl[1] + Math.sin(turn) * 10 * z * ring], inn = ease((u - T.pour - i * 0.03) / 0.55), out = ease((u - T.there - 0.05 - i * 0.03) / 0.5), slot = (i / (word.length - 1) - 0.5) * wideA;
        const x1 = lerp(lerp(a[0] + slot, soup[0], inn), b[0] + slot * 0.5, out), y1 = lerp(lerp(a[1], soup[1], inn), b[1], out) - Math.sin(inn * Math.PI) * 74 * z - Math.sin(out * Math.PI) * 70 * z, wet = inn > 0.98 && out < 0.02; if (inn <= 0 || out >= 1 || (wet && i > 7)) return;
        c.save(); c.translate(x1, y1); c.rotate(wet ? Math.sin(turn) * 0.7 : (hash(i, 7) - 0.5) * 5 * Math.sin((out || inn) * Math.PI)); c.fillStyle = wet ? '#5a2a08' : '#fff7ea'; c.fillText(wet ? word[(i * 5 + 3) % word.length].toUpperCase() : s, 0, 0); c.restore();
      });
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { pick(i); if (STILL) scene.redraw(); else start = now; }; });
  return run(scene);
}
