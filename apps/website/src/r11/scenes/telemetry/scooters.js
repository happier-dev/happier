// Twenty-four scooters, one slice each, all to the same door. That is one page asking its database the same thing 24 times. With the fix
// one scooter comes and brings the whole pizza.
import { person } from '../teams/people.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { keys, line, teller } from './parts.js';

const N = 24, FIRST = 0.35, EACH = 0.19, FAST = 560, FLY = 0.42, T = { full: FIRST + N * EACH + FLY, fix: 8, brings: 9.5, lap: 14.5 }, TAU = Math.PI * 2;
const SAYS = ['<b>24 trips to the database for one page.</b> It asks for every line of the invoice by itself.', '<b>One trip, with everything on it.</b> Claude found the line that asks 24 times.'];

const wheel = (x) => `<circle cx="${x}" cy="82" r="13" fill="#231c33"/><circle cx="${x}" cy="82" r="5.5" fill="#cfc6da"/>`;
const scooter = (label, cls = '') => `<svg class="tl-sk__s${cls}" viewBox="0 0 122 98" aria-hidden="true">${wheel(28)}${wheel(98)}
  <path d="M12 76c0-16 12-22 30-22h22l7 16h15L98 36" fill="none" stroke="#1d7f7a" stroke-width="10" stroke-linejoin="round" stroke-linecap="round"/><path d="M12 80c0-20 14-26 30-26h22l8 26z" fill="#27a199"/><path d="M96 36l-13-4" stroke="#231c33" stroke-width="5" stroke-linecap="round"/><circle cx="101" cy="45" r="5" fill="#ffe08a"/>
  <path d="M56 58l18 2 2 14" fill="none" stroke="#2f2743" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><path d="M52 57l5-24" stroke="#fff3e2" stroke-width="17" stroke-linecap="round"/><path d="M59 35l22 0" stroke="#ecdcc6" stroke-width="7" stroke-linecap="round"/>
  <circle cx="62" cy="15" r="10.5" fill="#e0a87e"/><path d="M49.5 17c-2-20 25-21 26-3l-12-1c-4 0-6 6-14 4z" fill="#d8463a"/>
  ${cls ? '<rect x="-14" y="-2" width="58" height="55" rx="5" fill="#ffcb4d"/><rect x="-14" y="-2" width="58" height="12" rx="5" fill="#eeb02f"/>' : `<rect x="0" y="22" width="40" height="32" rx="5" fill="#ffcb4d"/><rect x="0" y="22" width="40" height="9" rx="4.5" fill="#eeb02f"/><text x="20" y="47" text-anchor="middle" font-size="15" font-weight="600" fill="#4a2c10">${label}</text>`}</svg>`;

const at = (r, a) => `${(Math.sin(a) * r).toFixed(1)} ${(-Math.cos(a) * r).toFixed(1)}`;
/** One of the 24 slices, its tip in the middle of the pizza. */
const wedge = (i) => { const a = (i / N) * TAU, b = ((i + 1) / N) * TAU, m = (a + b) / 2; return `<g><path d="M0 0L${at(66, a)}A66 66 0 0 1 ${at(66, b)}z" fill="#d98a3d"/><path d="M0 0L${at(58, a)}A58 58 0 0 1 ${at(58, b)}z" fill="#ffcf6b"/>${i % 2 ? `<circle cx="${(Math.sin(m) * 44).toFixed(1)}" cy="${(-Math.cos(m) * 44).toFixed(1)}" r="5.5" fill="#cf4a38"/>` : `<circle cx="${(Math.sin(m) * 27).toFixed(1)}" cy="${(-Math.cos(m) * 27).toFixed(1)}" r="3.5" fill="#cf4a38"/>`}</g>`; };
const pizza = `<svg class="tl-sk__z" viewBox="-86 -86 172 172" aria-hidden="true"><rect x="-84" y="-84" width="168" height="168" rx="10" fill="#f4e3c8"/><rect x="-84" y="-84" width="168" height="168" rx="10" fill="none" stroke="#dcc29a" stroke-width="5"/><circle r="66" fill="none" stroke="#dcc29a" stroke-width="2.5" stroke-dasharray="5 6"/>${Array.from({ length: N }, (_, i) => wedge(i)).join('')}</svg>`;
const slice = '<svg class="tl-sk__f" viewBox="-16 -40 32 42" aria-hidden="true"><path d="M0 0l-13-34q13-7 26 0z" fill="#d98a3d"/><path d="M0 0l-11-29q11-6 22 0z" fill="#ffcf6b"/><circle cx="0" cy="-22" r="4.5" fill="#cf4a38"/></svg>';
const pane = (x, y) => `<rect x="${x}" y="${y}" width="44" height="52" rx="4" fill="#ffd98a"/><path d="M${x + 22} ${y}v52M${x} ${y + 26}h44" stroke="#e8c9a0" stroke-width="4"/>`;
const HOUSE = `<svg class="tl-sk__h" viewBox="0 0 560 300" aria-hidden="true"><path d="M20 64L64 6h432l44 58z" fill="#51304a"/><rect x="40" y="62" width="480" height="238" fill="#f0d3b2"/><rect x="40" y="62" width="480" height="9" fill="#dcb68f"/>${pane(66, 96)}${pane(450, 96)}<rect x="352" y="104" width="84" height="196" rx="6" fill="#dcb68f"/><rect x="360" y="112" width="68" height="188" rx="3" fill="#6b3a36"/></svg>`;
const roofs = (seed) => Array.from({ length: 9 }, (_, i) => { const w = 92 + ((i * 53 + seed * 31) % 70), h = 70 + ((i * 67 + seed * 47) % 90), x = i * 138; return `<path d="M${x} 190v-${h}l${w / 2} -34 ${w / 2} 34v${h}z"/>${[0, 1].map((n) => ((i + n + seed) % 3 ? `<rect x="${x + 20 + n * 34}" y="${204 - h}" width="15" height="20" fill="#ffd98a"/>` : '')).join('')}`; }).join('');

export const html = `<div class="tl-sk"><div class="tl-sk__g"><svg class="tl-sk__t" viewBox="0 0 1240 190" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">${roofs(1)}</svg><svg class="tl-sk__t tl-sk__t--r" viewBox="0 0 1240 190" preserveAspectRatio="xMinYMax slice" aria-hidden="true">${roofs(4)}</svg>
    ${HOUSE}<p class="tl-sk__n"><b class="tnum">24</b> <span>trips</span></p><i class="tl-sk__w" aria-hidden="true">${person('maya', { full: true, arm: 'up' })}</i>${pizza}
    <div class="tl-sk__r" aria-hidden="true">${Array.from({ length: N }, (_, i) => scooter(i + 1)).join('')}${scooter('', ' tl-sk__s--all')}</div>${Array.from({ length: 4 }, () => slice).join('')}</div>
  ${keys('How the page asks', ['As it was', 'With the fix'])}${line(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.tl-sk'), ground = el.querySelector('.tl-sk__g'), box = el.querySelector('.tl-sk__z'), parts = [...box.querySelectorAll('g')], all = [...el.querySelectorAll('.tl-sk__s')], big = all.pop(), flying = [...el.querySelectorAll('.tl-sk__f')], [count, unit] = el.querySelector('.tl-sk__n').children, buttons = [...el.querySelectorAll('.tl-keys button')], tell = teller(el);
  let held = false, had = -1, mode = -1, scene, W = -1, px, py, road;
  /** Where the pizza and the road are, measured once for a width. */
  const measure = () => { W = ground.clientWidth; const r = box.getBoundingClientRect(), g = ground.getBoundingClientRect(); px = r.left - g.left + r.width / 2; py = r.top - g.top + r.height / 2; road = g.height - 74; };
  const show = (n, trips) => { if (had !== n) { had = n; parts.forEach((g, i) => { g.style.opacity = i < n ? 1 : 0; }); } set(count, String(trips)); set(unit, trips === 1 ? 'trip' : 'trips'); };
  const put = (node, x) => { const seen = x > -160 && x < W + 60; if (node.seen !== seen) { node.seen = seen; node.style.visibility = seen ? 'visible' : 'hidden'; } if (seen) node.style.transform = `translate(${x.toFixed(1)}px, ${(Math.sin(x * 0.09) * 1.2).toFixed(1)}px)`; };
  const frame = (t) => {
    if (ground.clientWidth !== W) measure(); const small = W < 820, v = small ? 330 : FAST, fixed = t >= T.fix;
    if (mode !== +fixed) { mode = +fixed; press(buttons, mode); tell(SAYS[mode]); }
    // Every scooter passes the pizza at its own moment and throws its slice without stopping.
    all.forEach((node, i) => { put(node, fixed ? -999 : px - 20 + (t - FIRST - i * EACH) * v); });
    const ride = t - T.brings; put(big, fixed ? px - 20 + ride * v * 0.8 : -999);
    let in_ = 0; for (const f of flying) f.style.opacity = 0;
    if (!fixed) for (let i = 0; i < N; i++) { const u = (t - FIRST - i * EACH) / FLY; if (u >= 1) in_ = i + 1; else if (u > 0) { const f = flying[i % flying.length], a = ((i + 0.5) / N) * 360 + 180, k = ease(u); f.style.opacity = 1; f.style.transform = `translate(${lerp(px - 14, px, k).toFixed(1)}px, ${(lerp(road, py, k) - Math.sin(u * Math.PI) * 40).toFixed(1)}px) rotate(${lerp(0, a > 180 ? a - 360 : a, k).toFixed(0)}deg)`; } }
    const done = fixed && ride > 0.12; show(fixed ? (done ? N : 0) : in_, fixed ? (done ? 1 : 0) : in_);
    box.style.setProperty('--pop', (done ? 1 + 0.12 * Math.sin(clamp((ride - 0.12) / 0.45) * Math.PI) : 1).toFixed(3));
  };
  scene = timeline({ el, still: T.full + 0.4, frame(t) { if (STILL) { measure(); all.forEach((n, i) => put(n, ground.clientWidth * (i / 8) - 40)); show(N, N); return; } if (held && t > T.lap - 0.05) { scene.t = T.lap - 0.1; return; } if (held && mode === 0 && t > T.fix - 0.1) { scene.t = T.fix - 0.12; return; } frame(t); }, len: T.lap });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; if (STILL) { press(buttons, i); tell(SAYS[i]); show(N, i ? 1 : N); all.forEach((n, j) => put(n, i ? -999 : ground.clientWidth * (j / 8) - 40)); put(big, i ? ground.clientWidth / 2 - 50 : -999); return; } scene.t = i ? T.brings - 1.1 : 0; mode = -1; frame(scene.t); }; });
}
