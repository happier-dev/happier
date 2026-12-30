// A dragon asleep on its hoard, as wide as the screen. The hoard is every account you connected, a coin for each. Agents come with an unlit
// torch: the dragon opens one eye and gives them fire, and they go to work with it. Nobody gets a coin. Press an agent, or wake the dragon.
import { STILL, clamp, ease, hash, lerp, timeline } from '../scene.js';
import { attr, pose, robot, sign } from './parts.js';

const COINS = ['claude', 'openrouter', 'github', 'vercel', 'codex', 'cloudflare', 'hetzner', 'antigravity', 'digitalocean', 'docker', 'anthropic', 'openai', 'deepseek', 'grok', 'railway', 'kimi', 'fly', 'muse'];
const GUESTS = [['claude', 'Deploys to Vercel'], ['codex', 'Opens a PR'], ['antigravity', 'Asks for a server'], ['opencode', 'Runs on OpenRouter']], MORE = ['cursor', 'claude', 'grok', 'codex', 'kimi'];
/** In the drawing's own units, 1600 wide: where the first guest stands, the step to the next, the mouth, and a torch above its bearer. */
const X0 = 1206, STEP = 102, MOUTH = [1142, 262], TORCH = [18, 214], FLOOR = 344;
const torchAt = (i) => [X0 + i * STEP + TORCH[0], TORCH[1]];
const torch = '<g class="dg__t"><path d="M14 98L9 58" stroke="#8a5a33" stroke-width="7" stroke-linecap="round"/><path d="M2 58h15l-2 9H5z" fill="#5d3c22"/><g class="dg__f"><path d="M9 58C-6 46 4 34 7 20c10 10 20 24 4 38z" fill="#ff9a3c"/><path d="M9 57C2 50 6 43 8 36c6 6 9 14 2 21z" fill="#ffe38a"/></g></g>';
const spike = ([x, y, turn, size]) => `<path d="M-13 6L0-20 13 6z" transform="translate(${x} ${y}) rotate(${turn}) scale(${size})"/>`;
const SPIKES = [[560, 232, -52, 1], [596, 197, -38, 1.15], [644, 172, -18, 1.3], [700, 160, -3, 1.4], [756, 163, 9, 1.3], [808, 179, 24, 1.15], [852, 200, 14, 1], [900, 203, 4, .85], [500, 262, -26, .85], [450, 279, -18, .75], [400, 290, -8, .68], [350, 293, 0, .62], [300, 294, -4, .56], [250, 300, -8, .5], [200, 306, -4, .44], [150, 306, 4, .4]];
const DRAGON = `<g class="dg__b"><path d="M560 236C470 262 420 290 330 292 240 294 190 318 96 300 76 296 62 286 54 272c4 32 14 52 42 58 94 20 154 6 244 10h260z" fill="#2f7d63"/><path d="M56 276C30 268 20 244 34 220c22 8 38 28 30 54z" fill="#e8b84f"/>
    <g fill="#e8b84f">${SPIKES.map(spike).join('')}</g><g class="dg__bd"><path d="M518 346C498 250 558 168 690 160c134-8 214 56 226 186z" fill="#3a9474"/></g>
    <path d="M846 208c62-22 118-4 146 40l-6 84-108 14z" fill="#3a9474"/><path d="M628 306c-4-76 66-116 176-106-26 20-26 40-6 64-30-4-46 10-46 38-34-16-84-14-124 4z" fill="#56b48f"/><path d="M640 300c30-52 80-86 150-96M700 294c14-34 44-66 84-86" fill="none" stroke="#3a9474" stroke-width="4" stroke-linecap="round"/>
    <ellipse cx="588" cy="318" rx="70" ry="42" fill="#348a6c"/><ellipse cx="640" cy="346" rx="44" ry="15" fill="#56b48f"/></g>
  <g class="dg__h"><path d="M968 230c-10-30-32-44-62-40 18 12 26 28 34 52zM1000 220c-4-28-22-44-50-46 14 14 20 30 24 52z" fill="#f1dcae"/>
    <g class="dg__j"><path d="M1010 300c50 8 90 8 124-2 2 22-16 32-44 32h-80z" fill="#348a6c"/><path d="M1064 303l7 11 7-11zM1092 303l7 11 7-11z" fill="#fff6e2"/></g>
    <path d="M938 270c0-46 40-62 84-52 32 8 42 28 72 32 34 4 50 20 48 42 0 10-6 14-16 15-40 4-80-2-112-8-20 20-76 26-76-29z" fill="#45a582"/><path d="M1140 290c-36 12-70 10-98 0" fill="none" stroke="#256b53" stroke-width="4" stroke-linecap="round"/><ellipse cx="1118" cy="264" rx="6" ry="4.500" fill="#256b53"/><path d="M1000 238c10-12 32-12 42 2" fill="none" stroke="#256b53" stroke-width="5" stroke-linecap="round"/>
    <g class="dg__eo"><circle cx="1022" cy="256" r="15" fill="#fff6e2"/><ellipse class="dg__p" cx="1027" cy="257" rx="5" ry="10" fill="#26221d"/></g><path class="dg__ec" d="M1007 256q15 12 30 0" fill="none" stroke="#1d5744" stroke-width="5" stroke-linecap="round"/>
    <path d="M960 338c0-20 74-20 74 6zM1030 340c0-20 74-20 74 6z" fill="#56b48f"/></g>`.replace('4.500', '4.5');
/** The hoard: three rows of coins from edge to edge, those with a logo on top. */
const coin = (x, y, r, tilt, id) => `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) rotate(${tilt.toFixed(0)}) scale(${(r / 24).toFixed(2)})"><use href="#dg-coin"/>${id ? sign(id, -12, -12, 24, '#6b4410') : ''}</g>`;
const heap = (row, gap, y, r) => Array.from({ length: Math.ceil(2700 / gap) }, (_, i) => { const n = row * 100 + i, x = -550 + i * gap + hash(n, 1) * 14; return coin(x, y(x) + hash(n, 2) * 10, r + hash(n, 3) * 4, (hash(n, 4) - .5) * 50, row === 2 && i % 2 === 0 ? COINS[(i / 2) % COINS.length] : ''); }).join('');
const mound = (x) => FLOOR + 12 - 14 * Math.exp(-(((x - 700) / 420) ** 2));

export const html = `<div class="dg"><div class="dg__s"><svg class="dg__v" viewBox="0 0 1600 440" aria-hidden="true"><defs><g id="dg-coin"><circle r="24" fill="#b9822b"/><circle r="24" cy="-2.500" fill="#f0bf55"/><circle r="18.500" cy="-2.500" fill="#e2a93e"/></g></defs><g class="dg__m"></g>${DRAGON}</svg>
    <ul>${GUESTS.map(([id, job], i) => `<li style="left:${((X0 + i * STEP) / 16).toFixed(2)}%"><button type="button">${robot(id, { arms: ['hold'], held: torch })}<span>${job}</span></button></li>`).join('')}${MORE.map((id, i) => `<li aria-hidden="true" style="left:${((X0 + (i + 4) * STEP) / 16).toFixed(2)}%">${robot(id, { arms: ['hold'], held: torch })}</li>`).join('')}</ul>
    <svg class="dg__v dg__o" viewBox="0 0 1600 440" aria-hidden="true"><path d="M-600 372H2200V900H-600z" fill="#a8742a"/>${heap(0, 46, (x) => mound(x) + 74, 24)}${heap(1, 44, (x) => mound(x) + 42, 24)}${heap(2, 50, (x) => mound(x) + 16, 23)}<g class="dg__fire"><path d="M0 14C-22 2-8-16-2-32 12-20 24 0 0 14z" fill="#ff9a3c"/><path d="M0 12C-10 4-4-6 0-14 6-8 12 4 0 12z" fill="#ffe38a"/></g></svg></div>
  <button type="button" class="dg__w">Wake the dragon</button></div>`.replaceAll('.500"', '.5"');

export function mount(host) {
  const el = host.querySelector('.dg'), guests = [...el.querySelectorAll('li button')], body = el.querySelector('.dg__bd'), head = el.querySelector('.dg__h'), smoke = el.querySelector('.dg__m'), fire = el.querySelector('.dg__fire');
  const lit = GUESTS.map(() => STILL), job = { i: -1, at: 0 }; let next = 0.1, clear = 0, held = false, now = 0;
  smoke.innerHTML = [0, 1, 2].map(() => '<circle r="8" fill="currentColor"/>').join('');
  const show = () => guests.forEach((g, i) => { g.toggleAttribute('data-lit', lit[i]); pose(g.firstElementChild, '', lit[i] ? 'glad' : 'open'); });
  /** One breath for the i-th guest: the eye opens, the fire flies, the torch burns. */
  const breathe = (i) => { if (STILL) { lit[i] = !lit[i]; show(); return; } if (lit[i]) { lit[i] = false; show(); } job.i = i; job.at = now; };
  guests.forEach((g, i) => { g.onclick = () => { held = true; next = now + 3; breathe(i); }; });
  el.querySelector('.dg__w').onclick = () => { held = true; next = now + 1.6; if (lit.every(Boolean) && !STILL) lit.fill(false); show(); breathe(Math.max(0, lit.indexOf(false))); };
  show();
  timeline({ el, frame(t) {
    if (STILL) { attr(el, 'data-s', 'wake'); return; }
    now = t; const u = job.i < 0 ? 9 : t - job.at, dark = lit.indexOf(false);
    if (u > 1.5 && t > next) { if (dark >= 0) { breathe(dark); next = t + 1.9; clear = t + 5; } else if (t > clear) { lit.fill(false); show(); next = t + (held ? 2 : 0.7); held = false; } }
    attr(el, 'data-s', u < 0.24 ? 'wake' : u < 0.75 ? 'blow' : u < 1.5 ? 'wake' : 'sleep');
    const puff = Math.sin(t * 1.7), up = u < 1.5 ? ease(u / 0.2) * (1 - ease((u - 1.1) / 0.4)) : 0;
    body.style.transform = `scale(${(1 + puff * 0.006).toFixed(4)}, ${(1 + puff * 0.022).toFixed(4)})`; head.style.transform = `translateY(${(puff * 1.6 - up * 9).toFixed(1)}px) rotate(${(-up * 3.5).toFixed(2)}deg)`;
    [...smoke.children].forEach((c, i) => { const k = (t * 0.32 + i / 3) % 1; c.setAttribute('transform', `translate(${(1122 + Math.sin(k * 5 + i) * 12 + k * 20).toFixed(1)} ${(250 - k * 110).toFixed(1)}) scale(${(0.5 + k * 1.5).toFixed(2)})`); c.style.opacity = u < 1.5 ? 0 : 0.34 * (1 - k) * clamp(k * 6); });
    const k = clamp((u - 0.26) / 0.52); fire.style.opacity = k > 0 && k < 1 ? 1 : 0;
    if (k > 0 && k < 1) { const [x, y] = torchAt(job.i), q = ease(k); fire.setAttribute('transform', `translate(${lerp(MOUTH[0], x, q).toFixed(1)} ${(lerp(MOUTH[1], y, q) - Math.sin(q * Math.PI) * (26 + job.i * 16)).toFixed(1)}) rotate(${(k < 0.6 ? 74 : 74 - (k - 0.6) * 185).toFixed(0)}) scale(${(0.7 + k * 0.5).toFixed(2)} ${(1.5 - k * 0.6).toFixed(2)})`); }
    if (k >= 1 && job.i >= 0 && !lit[job.i] && u < 3) { lit[job.i] = true; show(); }
    guests.forEach((g, i) => { if (lit[i]) g.style.setProperty('--fl', (1 + Math.sin(t * 13 + i * 2) * 0.1).toFixed(2)); });
  } });
}
