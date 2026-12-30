// Cheese tasting in the supermarket. Nobody argues about it: some get one piece, some get the other, and a toothpick in the potato means "I'll have that one".
// The man who comes back in another hat gets the same cheese again. An A/B test works like that, and so does giving a few the new version first.
import { STILL, press, set, timeline } from '../scene.js';
import { agent, each, el, guy, says, show, stage } from './parts.js';

const T = 300, TRAY = [-128, 128], C = ['#d8574b', '#f0c24b', '#4a7fd6', '#3f9b74', '#c05f8a', '#e8a13a', '#8d6bd1'];
const SHELF = `<path d="M-1200 0h2400v${T}h-2400z" class="wy-shop"/>${each(3, (r) => `${each(66, (i) => { const h = 34 + ((i * 11 + r * 5) % 4) * 8, x = -1194 + i * 36.4; return (i + r) % 4 ? `<path d="M${x} ${78 + r * 84 - h}h29v${h}h-29z" fill="${C[(Math.floor(i / 3) + r * 2) % 7]}"/><path d="M${x + 5} ${78 + r * 84 - h * 0.62}h19v11h-19z" fill="#fffaf0" opacity=".85"/>` : `<path d="M${x + 3} ${78 + r * 84}v-26q0-9 6-9v-10h11v10q6 0 6 9v26z" fill="${C[(i + r) % 7]}"/>`; })}<path d="M-1200 ${78 + r * 84}h2400v8h-2400z" fill="#fffaf0" opacity=".9"/>`)}`;
const tray = (x, c, h) => `<g transform="translate(${x} ${T})"><path d="M-92-8H48l-8 12H-84z" fill="#dfe5ea"/>${each(8, (i) => `<path d="M${-78 + (i % 4) * 30} ${-8 - Math.floor(i / 4) * 17}v-16h22v16z" fill="${c}"/><path d="M${-78 + (i % 4) * 30} ${-24 - Math.floor(i / 4) * 17}l6-5h22l-6 5z" fill="${h}"/>`)}<ellipse cx="82" cy="-16" rx="32" ry="20" fill="#b98a52"/><g class="wy-tray__p"></g></g>`;
/** Those who come by. The third, the sixth and the ninth are the same man. */
const HIM = { hair: 'short', tint: 1, skin: 4, cloth: '#5b6b7d' }, HAT = ['', '<path d="M30 34h60l-4 7H34zM42 34q0-22 18-22t18 22z" fill="#2c3242"/>', '<path d="M24 36h72l-5 8H29zM40 36V8h40v28z" fill="#8a5a34"/>'];
const WHO = [guy('ana'), guy('ben'), guy(HIM), guy('priya'), guy('jules'), guy(HIM).replace('</svg>', `${HAT[1]}</svg>`), guy('sam'), guy('alex'), guy(HIM).replace('</svg>', `${HAT[2]}</svg>`), guy('jonas')];
const LIKES = [1, 1, 1, 0, 1, 1, 1, 0, 1, 1], A_LIKES = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0], N = WHO.length, STEP = 1.35, SPEED = 210;

export const html = `<div class="wy wy-chs">${stage(384, SHELF, `${WHO.map((p, i) => el('wy-chs__p', -1400 + i, T + 44, p, 92)).join('')}<svg class="wy-bg wy-front" viewBox="-1200 0 2400 384" width="2400" height="384"><path d="M-1200 ${T + 40}h2400v50h-2400z" class="wy-fl3"/><path d="M-268 ${T}h536v78h-536z" fill="#fffaf0"/><path d="M-268 ${T}h536v10h-536z" fill="#d9cdb8"/><path d="M-268 ${T + 10}h536v68h-536z" fill="#3f9b74"/><g class="wy-tr0">${tray(TRAY[0], '#f7d978', '#fdf0b8')}</g><g class="wy-tr1">${tray(TRAY[1], '#e39a2f', '#f6c36a')}</g></svg>${['The mild one', 'The smelly one'].map((n, i) => `<p class="wy-e wy-chs__n" style="--x:${TRAY[i]}px;--y:${T + 60}px">${n} <b>0</b></p>`).join('')}${el('wy-chs__a', 0, T + 4, agent('codex').replace('0 0 100 146', '0 0 100 112'), 92)}${says('wy-chs__b', 0, T - 118, 'Same as before, sir.')}`)}
  <div class="wy-keys" role="group" aria-label="How many get the smelly one"><button type="button" aria-pressed="true">Half and half</button><button type="button" aria-pressed="false">The smelly one for a few</button></div><p class="wy-say" aria-live="polite">Nobody has to guess what people like.</p></div>`;
export function mount(host) {
  const root = host.querySelector('.wy-chs'), folk = [...root.querySelectorAll('.wy-chs__p')], pots = [...root.querySelectorAll('.wy-tray__p')], names = [...root.querySelectorAll('.wy-chs__n b')], b = root.querySelector('.wy-chs__b'), line = root.querySelector('.wy-say'), keys = [...root.querySelectorAll('.wy-keys button')];
  let mode = 0, t0 = -6, shown = '';
  const frame = (t) => {
    const u = STILL ? 30 : t - t0, votes = [0, 0]; let talk = 0; const gets = (n) => (mode ? (n % 10 === 2 || n % 10 === 5 || n % 10 === 8 ? 1 : 0) : n % 10 === 2 || n % 10 === 5 || n % 10 === 8 ? 1 : n % 2);
    const FULL = 24, base = Math.floor(u / (FULL * STEP)) * FULL * STEP, near = Math.floor(u / STEP);
    folk.forEach((p, i) => {
      const turn = Math.floor((near - i) / N), n = turn * N + i, at = u - n * STEP, tr = gets(n), stop = (TRAY[tr] + 760) / SPEED, v = at < stop ? at : Math.max(stop, at - 1.1), x = -760 + v * SPEED, eats = at > stop && at < stop + 1.1; p.style.visibility = n < 0 ? 'hidden' : 'visible';
      p.style.transform = `translate(${x.toFixed(1)}px, ${(T + 44 - (eats ? Math.abs(Math.sin(at * 12)) * 3 : Math.abs(Math.sin(at * 7)) * 5)).toFixed(1)}px) translate(-50%, -100%) rotate(${eats ? 3 : (Math.sin(at * 7) * 2).toFixed(1)}deg)`; if (eats && (i === 5 || i === 8)) talk = 1;
    });
    for (let n = Math.floor(base / STEP); n < near; n++) { const tr = gets(n); if (u > n * STEP + (TRAY[tr] + 760) / SPEED + 0.8 && (tr ? LIKES : A_LIKES)[n % 10]) votes[tr]++; }
    const key = votes.join(); if (key !== shown) { shown = key; pots.forEach((g, k) => { g.innerHTML = each(Math.min(votes[k], 16), (i) => { const a = -150 + (i * 47) % 120; const r = (a * Math.PI) / 180; return `<path d="M${(82 + Math.cos(r) * 16).toFixed(1)} ${(-18 + Math.sin(r) * 10).toFixed(1)}L${(82 + Math.cos(r) * 44).toFixed(1)} ${(-18 + Math.sin(r) * 42).toFixed(1)}" stroke="#fffaf0" stroke-width="3.500" stroke-linecap="round"/><circle cx="${(82 + Math.cos(r) * 44).toFixed(1)}" cy="${(-18 + Math.sin(r) * 42).toFixed(1)}" r="4.500" fill="${C[i % 7]}"/>`; }); set(names[k], String(votes[k])); }); }
    show(b, talk); set(line, votes[0] + votes[1] < 5 ? 'Nobody has to guess what people like. They taste it.' : mode ? 'Only a few get the smelly one, and the others don’t notice.' : 'Each gets one, and keeps getting the same.');
  };
  keys.forEach((k, i) => { k.onclick = () => { mode = i; press(keys, i); }; }); timeline({ el: root, frame });
}
