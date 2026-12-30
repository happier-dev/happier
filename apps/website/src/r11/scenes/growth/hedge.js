// The search chart as a hedge: 28 days from edge to edge, as high as the impressions of each day, with a flower for the clicks. Three releases
// stand in it as signs. Press one and see what it did: the four pages it touched stand in front as bushes in pots, with a line round what
// they were before. One release watered them. Another came with the shears.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { reserveHTML, stands } from './parts.js';

/** Daily Search Console totals for Nov 2 to Nov 29: v1.4.1 lifts both, v1.4.2 costs impressions. */
const DAYS = 28, STEP = 54, X = (i) => (i - (DAYS - 1) / 2) * STEP;
const SERIES = Array.from({ length: DAYS }, (_, i) => {
  const wk = [0.82, 1.04, 1.08, 1.06, 1.02, 0.94, 0.78][i % 7], wob = Math.sin(i * 1.7) * 0.04 + Math.sin(i * 0.6) * 0.03, lift = i >= 10 ? 1.12 : 1, drop = i >= 17 ? 0.86 : 1;
  return { clicks: Math.round(372 * wk * lift * (i >= 17 ? 0.95 : 1) * (1 + wob)), impr: Math.round(15800 * wk * lift * drop * (1 + wob * 0.8)) };
});
const RELEASES = [
  { v: 'v1.4.0', name: 'Brew guides', day: 3, when: 'Thu, Nov 5', sha: '2d8b41e', site: '+3%', rows: [['/brew-guides/espresso', 1320, 1860], ['/brew-guides', 4210, 4590], ['/subscriptions', 7980, 8060], ['/journal/harvest-notes', 2040, 1990]] },
  { v: 'v1.4.1', name: 'Faster shop pages', day: 10, when: 'Thu, Nov 12', sha: '9c1e07b', site: '+9%', rows: [['/shop/house-espresso', 2650, 3660], ['/journal/grind-size', 1810, 2210], ['/subscriptions', 8020, 8140], ['/shop', 6140, 6020]] },
  { v: 'v1.4.2', name: 'Subscriptions redesign', day: 17, when: 'Thu, Nov 19', sha: '4f2a91c', site: '−11%', cut: true, rows: [['/subscriptions', 8140, 3090], ['/brew-guides/pour-over', 2410, 0], ['/journal/harvest-notes', 1980, 1120], ['/shop', 6020, 6310]] },
];
const fmt = (n) => n.toLocaleString('en-US'), pct = (a, b) => { const v = Math.round(((b - a) / a) * 100); return v > 0 ? `+${v}%` : v === 0 ? '0%' : `−${Math.abs(v)}%`; };
const says = (r) => `<b>${r.v} · ${r.name}</b>, ${r.when}, <code>${r.sha}</code>. Impressions of the whole site in the 7 days after: <b>${r.site}</b>`;
const BASE = 300, H = (n) => (n / 19000) * 236, topOf = (i) => BASE - H(SERIES[i].impr);
/** The hedge: a round tuft for each day, and leaves on it. */
const HEDGE = (() => { const low = BASE - 64; let d = `M-1536 ${BASE}V${low}${'q21-13 42 0'.repeat(18)}L${X(0) - STEP / 2} ${low}V${topOf(0)}`; for (let i = 0; i < DAYS; i++) { const y = topOf(i), next = i < DAYS - 1 ? topOf(i + 1) : y; d += `C${X(i) - STEP * 0.36} ${y - 15} ${X(i) + STEP * 0.36} ${y - 15} ${X(i) + STEP / 2} ${(y + next) / 2 + 3}`; } return `${d}V${low}${'q21-13 42 0'.repeat(18)}V${BASE}z`; })();
const LEAVES = '<defs><pattern id="ghd-l" width="46" height="38" patternUnits="userSpaceOnUse"><path d="M4 12q8-10 16 0q-8 7-16 0zM27 28q8-10 16 0q-8 7-16 0z" fill="var(--leaf-2)"/><path d="M25 8q6-8 12 0q-6 5-12 0zM3 31q6-8 12 0q-6 5-12 0z" fill="var(--leaf-3)"/></pattern></defs>';
const flower = (i) => `<g transform="translate(${X(i)} ${(BASE - H(SERIES[i].impr) * 0.42 - (SERIES[i].clicks / 480) * 34).toFixed(1)})"><g fill="#fff">${[0, 72, 144, 216, 288].map((r) => `<circle cx="0" cy="-6" r="4.600" transform="rotate(${r})"/>`).join('')}</g><circle r="3.600" fill="#f2c14e"/></g>`;
const POTS = [-456, -190, 76, 342], POT = 470, TALL = 178, BUSH = 'M0 0C-46 0-58-22-50-40C-58-62-40-72-36-82C-42-108-22-112-20-124C-22-142-6-148 0-160C6-148 22-142 20-124C22-112 42-108 36-82C40-72 58-62 50-40C58-22 46 0 0 0z';
const pot = (x, i) => `<g transform="translate(${x} ${POT})"><g data-bush="${i}"><path d="${BUSH}" fill="var(--bush)"/><path d="${BUSH}" fill="url(#ghd-l)"/></g><path data-was="${i}" d="${BUSH}" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="5 6" vector-effect="non-scaling-stroke"/><path d="M-38-6h76l-9 50h-58z" fill="#c0683f"/><path d="M-42-10h84v13h-84z" fill="#d57d52"/></g>`;
const GARDENER = `<g data-man>${stands({ hair: 'short', tint: 5, skin: 4, cloth: '#5b6b9a', extra: 'beard' }, 0, 0, 196)}<path d="M-40-167c10-9 70-9 80 0-8 7-72 7-80 0z" fill="#e8c878"/><path d="M-21-170c0-28 42-28 42 0-10 5-32 5-42 0z" fill="#d9b45d"/><g class="shears" transform="translate(-46 -104)"><g class="b1"><path d="M0 0L-64-10 0-12z" fill="#dfe5ea"/><path d="M0-6q26-4 36 14" fill="none" stroke="#c94f3d" stroke-width="8" stroke-linecap="round"/></g><g class="b2"><path d="M0-12L-64-2 0 0z" fill="#c3ccd3"/><path d="M0-6q26 4 36-14" fill="none" stroke="#a83c2c" stroke-width="8" stroke-linecap="round"/></g><circle cy="-6" r="4" fill="#59626b"/></g><g class="can" transform="translate(-52 -92)"><path d="M-4-20h40v32H-4z" fill="#4d8aa8"/><path d="M-4 2l-32-22-8 4 40 28z" fill="#3f7590"/><path d="M4-20q16-22 32 0" fill="none" stroke="#3f7590" stroke-width="5"/><g class="drops" fill="#bfe3f7"><circle cx="-46" cy="-6" r="3.500"/><circle cx="-54" cy="6" r="3.500"/><circle cx="-46" cy="16" r="3.500"/></g></g></g>`;

const START = 2;
export const html = `<div class="ghd"><div class="ghd__s"><div class="ghd__w"><svg viewBox="-960 0 1920 540" aria-hidden="true">${LEAVES}<path d="${HEDGE}" fill="var(--leaf)"/><path d="${HEDGE}" fill="url(#ghd-l)"/>${SERIES.map((_, i) => flower(i)).join('')}<path d="M-2000 ${BASE - 6}h4000v300h-4000z" fill="var(--lawn)"/>
      ${POTS.map(pot).join('')}${GARDENER}${Array.from({ length: 10 }, () => '<path class="bit" d="M-7 0q7-9 14 0q-7 7-14 0z" fill="var(--leaf-3)"/>').join('')}</svg>
    ${RELEASES.map((r, i) => `<button type="button" class="ghd__k" aria-pressed="${i === START}" style="--i:${i};left:${X(r.day) + 960}px;top:${(topOf(r.day) - 58).toFixed(0)}px"><b>${r.v}</b><small>${r.name}</small></button>`).join('')}
    <p class="ghd__d" style="left:${X(0) + 960}px">Nov 2</p><p class="ghd__d" style="left:${X(27) + 960}px">Nov 29</p><p class="ghd__d ghd__d--key" style="left:960px">As high as each day’s impressions, with a flower for its clicks</p><ul>${POTS.map((x, i) => { const [p, a, b] = RELEASES[START].rows[i]; return `<li style="left:${x + 960}px"><code>${p}</code><span><i>${fmt(a)}</i> → <i>${fmt(b)}</i></span><b>${pct(a, b)}</b></li>`; }).join('')}</ul></div></div>
  <p class="g-told ed-reserve"><span aria-live="polite">${says(RELEASES[START])}</span>${reserveHTML(RELEASES.map(says))}</p>
  <ul class="gwl__sr">${RELEASES.map((r) => `<li>${r.v}: ${r.rows.map(([p, a, b]) => `<code>${p}</code> ${fmt(a)} → ${fmt(b)}, ${pct(a, b)}`).join('; ')}</li>`).join('')}</ul></div>`;

const FIRST = 0.9, EACH = 0.62, STAY = 6.4;
export function mount(host) {
  const el = host.querySelector('.ghd'), world = el.querySelector('.ghd__w'), signs = [...el.querySelectorAll('.ghd__k')], bushes = [...el.querySelectorAll('[data-bush]')], was = [...el.querySelectorAll('[data-was]')], man = el.querySelector('[data-man]'), b1 = el.querySelector('.b1'), b2 = el.querySelector('.b2'), bits = [...el.querySelectorAll('.bit')], items = [...el.querySelectorAll('.ghd__w li')], line = el.querySelector('.g-told span');
  let at = START, began = 0, held = false, mx = 620, pan = null;
  const show = (n, t) => { at = n; began = t; const r = RELEASES[n]; press(signs, n); line.innerHTML = says(r); el.toggleAttribute('data-cut', !!r.cut); items.forEach((li, i) => { const [p, a, b] = r.rows[i], [code, nums, change] = li.children; set(code, p); set(nums.firstChild, fmt(a)); set(nums.lastChild, fmt(b)); set(change, pct(a, b)); li.toggleAttribute('data-down', b < a); }); };
  const scene = timeline({ el, still: 60, frame(t, dt) {
    if (!STILL && !held && t - began > STAY) show((at + 2) % 3, t);
    const r = RELEASES[at], u = STILL ? 60 : t - began, max = Math.max(...r.rows.flatMap((x) => [x[1], x[2]])); let goal = 620, busy = -1;
    r.rows.forEach(([, a, b], i) => {
      const turn = FIRST + i * EACH, k = ease((u - turn) / 0.34), n = a + (b - a) * k, s = (v) => ((v / max) * TALL) / 160; if (u > turn - 0.4 && u < turn + EACH - 0.4) { goal = POTS[i] + 112; busy = i; }
      const wide = (v) => 0.55 + 0.45 * Math.sqrt(v / max), shake = k > 0 && k < 1 ? Math.sin(t * 40) * 3 : Math.sin(t * 1.3 + i) * 0.8;
      bushes[i].setAttribute('transform', `rotate(${shake.toFixed(1)}) scale(${(n ? wide(n) : 0).toFixed(3)} ${s(n).toFixed(3)})`); was[i].setAttribute('transform', `scale(${wide(a).toFixed(3)} ${s(a).toFixed(3)})`); items[i].toggleAttribute('data-done', k > 0.5);
    });
    mx = STILL ? 620 : mx + clamp(goal - mx, -1300 * dt, 1300 * dt); const walk = Math.abs(goal - mx) > 3; man.setAttribute('transform', `translate(${mx.toFixed(1)} ${(516 - (walk ? Math.abs(Math.sin(t * 13)) * 6 : 0)).toFixed(1)}) rotate(${(walk ? Math.sin(t * 13) * 3 : 0).toFixed(1)})`);
    const snip = busy >= 0 ? Math.abs(Math.sin(t * 15)) * 24 : 8 + Math.sin(t * 2) * 4; b1.setAttribute('transform', `rotate(${snip.toFixed(1)} 0 -6)`); b2.setAttribute('transform', `rotate(${(-snip).toFixed(1)} 0 -6)`);
    bits.forEach((leaf, i) => { const n = i % 4, turn = FIRST + n * EACH, v = u - turn - (i % 3) * 0.06, live = r.cut && r.rows[n][2] < r.rows[n][1] && v > 0 && v < 1; leaf.style.opacity = live ? 1 - v * v : 0; if (live) leaf.setAttribute('transform', `translate(${(POTS[n] + (i * 37 % 90) - 45 + (i % 2 ? 1 : -1) * v * 70).toFixed(1)} ${(POT - 110 - v * 90 + v * v * 210).toFixed(1)}) rotate(${(v * 400).toFixed(0)}) scale(1.4)`); });
    const phone = innerWidth < 1024, q = clamp(Math.floor((u - FIRST + 0.3) / EACH), 0, 3), to = phone ? -(STILL ? POTS[0] + 130 : u < FIRST + 4 * EACH ? POTS[q] + 60 : POTS[0] + 130) : 0; pan = pan === null || STILL ? to : pan + (to - pan) * Math.min(1, dt * 5); world.style.setProperty('--pan', `${pan.toFixed(1)}px`);
  } });
  show(START, 0); signs.forEach((b, i) => { b.onclick = () => { held = true; show(i, scene.t); scene.redraw(); }; }); scene.redraw();
}
