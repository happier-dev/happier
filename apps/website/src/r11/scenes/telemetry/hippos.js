// Four hippos in a river, and it rains coins. Every hippo is a feature of your app that asks a model, and as big as what it eats, so you
// see at once which one costs the most. What your agents eat is on the other side of the fence, and never counted with it.
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { line, teller } from './parts.js';
import { sign } from '../issues/parts.js';

/** The example's week. `x` is the place in the river in percent, `s` the size, `every` the seconds between two coins. */
const EATS = [
  { route: 'POST /api/classify', calls: '3,102', cost: '$1.85', x: 13, sx: 11, s: 0.7, every: 2.3, hue: 0 },
  { route: 'POST /api/summarize', calls: '12,480', cost: '$14.20', x: 36, sx: 38, s: 1.16, every: 0.36, hue: 1 },
  { route: 'POST /api/translate', calls: '1,960', cost: '$2.30', x: 57, sx: 67, s: 0.76, every: 1.9, hue: 2 },
  { route: 'POST /api/suggest', calls: '640', cost: '$0.74', x: 72, sx: 89, s: 0.58, every: 3.4, hue: 0 },
];
const HIDE = [['#8b7c9d', '#9f90b0', '#75678a'], ['#94809c', '#ab97b2', '#7c6a86'], ['#7f86a3', '#949bb6', '#6b718e']], AGENTS = [['claude', '#d97b52'], ['codex', '#ece7dc']], FALL = 1.05, TOP = 1;
const say = (e) => `<b>${e.route}</b> had ${e.calls} calls this week and cost ${e.cost}.`;
const coin = '<svg viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="12.5" fill="#d99a1c"/><circle cx="13" cy="13" r="10" fill="#ffcf4a"/><path d="M13 6.5v13M16.5 9.3c-1.5-1.7-6.5-1.6-6.5 1 0 3.2 6.7 1.9 6.7 4.9 0 2.8-5.5 2.8-7.2.8" fill="none" stroke="#a86f0c" stroke-width="1.9" stroke-linecap="round"/></svg>';
/** A hippo with its head out of the water, 240 by 190; the lower jaw drops by --open. */
const hippo = (h, extra = '') => { const [skin, light, dark] = HIDE[h]; return `<svg viewBox="0 0 240 190" aria-hidden="true"><path d="M30 190c-4-90 20-124 90-124s94 34 90 124z" fill="${dark}"/><g class="tl-hp__j"><path d="M34 112c0 74 172 74 172 0z" fill="${skin}"/><path d="M50 108c0 52 140 52 140 0z" fill="#c9525e"/><path d="M78 122c8 26 76 26 84 0z" fill="#ee8d92"/><path d="M66 118v-15h13v18zM161 121v-18h13v15z" fill="#fff6e4"/></g>
  <g class="tl-hp__t"><ellipse cx="62" cy="26" rx="15" ry="17" fill="${skin}"/><ellipse cx="62" cy="28" rx="7" ry="9" fill="#e59aa0"/><ellipse cx="178" cy="26" rx="15" ry="17" fill="${skin}"/><ellipse cx="178" cy="28" rx="7" ry="9" fill="#e59aa0"/><path d="M58 60c0-46 124-46 124 0l14 26c22 40-10 44-76 44S22 126 44 86z" fill="${skin}"/><path d="M40 92c10-22 150-22 160 0 16 34-14 38-80 38S24 126 40 92z" fill="${light}"/>
  <circle cx="88" cy="40" r="14" fill="${skin}"/><circle cx="152" cy="40" r="14" fill="${skin}"/><circle cx="88" cy="40" r="9.5" fill="#fff"/><circle cx="152" cy="40" r="9.5" fill="#fff"/><circle class="tl-hp__e" cx="88" cy="38" r="5" fill="#1d1624"/><circle class="tl-hp__e" cx="152" cy="38" r="5" fill="#1d1624"/><ellipse cx="82" cy="92" rx="8" ry="10" fill="${dark}"/><ellipse cx="158" cy="92" rx="8" ry="10" fill="${dark}"/><path d="M78 126v13h12v-13zM150 126v13h12v-13z" fill="#fff6e4"/>${extra}</g></svg>`; };
const reeds = (x) => `<svg class="tl-hp__g" style="left:${x}" viewBox="0 0 120 150" aria-hidden="true"><path d="M20 150C22 100 14 70 6 40M42 150c0-60 4-90 10-124M66 150c-2-50 6-76 20-104M92 150c0-34 6-50 20-70" fill="none" stroke="#3f7d4a" stroke-width="6" stroke-linecap="round"/><rect x="45" y="6" width="13" height="38" rx="6.5" fill="#8a5a34"/><rect x="80" y="26" width="12" height="34" rx="6" fill="#8a5a34"/></svg>`;

export const html = `<div class="tl-hp"><div class="tl-hp__w"><i class="tl-hp__b" aria-hidden="true"></i>${reeds('-14px')}<div class="tl-hp__r" role="group" aria-label="Which feature of your app asks a model">${EATS.map((e, i) => `<button type="button" aria-pressed="${i === TOP}" style="--x:${e.x};--sx:${e.sx};--s:${e.s}">${hippo(e.hue)}<span><b>${e.cost}</b>${e.route.replace('POST ', '')}</span></button>`).join('')}</div>
    <div class="tl-hp__a"><i class="tl-hp__f" aria-hidden="true"></i>${AGENTS.map(([id, hue], i) => `<div style="--s:${i ? 0.5 : 0.6}">${hippo(2, `<circle cx="120" cy="84" r="19" fill="#201a2a"/>${sign(id, 107, 71, 26, hue)}`)}</div>`).join('')}<p><b>Your agents</b>Counted apart</p></div>
    <i class="tl-hp__v" aria-hidden="true"></i>${Array.from({ length: 9 }, () => `<i class="tl-hp__c" aria-hidden="true">${coin}</i>`).join('')}</div>${line(say(EATS[TOP]), EATS.map(say))}</div>`;

export function mount(host) {
  const el = host.querySelector('.tl-hp'), river = el.querySelector('.tl-hp__w'), beasts = [...el.querySelectorAll('.tl-hp__r button')], coins = [...el.querySelectorAll('.tl-hp__c')], tell = teller(el), open = beasts.map(() => 0); let spots = [], width = -1, one = TOP;
  /** Where each mouth is, measured once for a width. */
  const measure = () => { width = river.clientWidth; const r = river.getBoundingClientRect(); spots = beasts.map((b) => { const s = b.querySelector('svg').getBoundingClientRect(); return [s.left - r.left + s.width / 2, s.top - r.top + s.height * 0.62, s.width]; }); };
  beasts.forEach((b, i) => { b.onclick = () => { one = i; press(beasts, i); tell(say(EATS[i])); }; });
  if (STILL) { beasts.forEach((b) => b.style.setProperty('--open', 1)); return; }
  timeline({ el, frame(t, dt) {
    if (river.clientWidth !== width) measure(); let used = 0; const near = beasts.map(() => 0), now = t + 5;
    EATS.forEach((e, i) => { const first = hash(i, 2) * e.every; for (let n = Math.floor((now - first) / e.every); n >= 0; n--) { const u = (now - first - n * e.every) / FALL; if (u > 1.25) break; near[i] = Math.max(near[i], u > 0.35 && u < 1.12 ? 1 : 0); if (u > 1 || used >= coins.length) continue; const [x, y, w] = spots[i], c = coins[used++]; c.style.opacity = clamp(u * 5); c.style.transform = `translate(${(x + (hash(n, i) - 0.5) * w * 0.22).toFixed(1)}px, ${(16 + (y - 16) * u * u).toFixed(1)}px) scaleX(${Math.cos(now * 9 + n).toFixed(2)})`; } });
    for (let i = used; i < coins.length; i++) coins[i].style.opacity = 0;
    beasts.forEach((b, i) => { open[i] += clamp((near[i] || (one === i && EATS[i].every < 1) ? 1 : 0.06) - open[i], -4.5 * dt, 7 * dt); b.style.setProperty('--open', open[i].toFixed(3)); b.style.setProperty('--bob', `${(Math.sin(t * 1.3 + i * 1.7) * 3).toFixed(1)}px`); });
  } });
}
