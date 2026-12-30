// The opening: a very small car, and nineteen coding agents get out of it. They were always yours; they only never had any room. Press, and they
// all have to squeeze back in. At the end of the page (html.end) the car stands there with a sign on it.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { AGENTS, agent, each, el, guy, put, reach, says, show, stage } from './parts.js';

const CAR = (sign = '') => `<svg viewBox="0 0 270 190" width="270" height="190"><ellipse cx="135" cy="180" rx="128" ry="9" fill="#000" opacity=".16"/><g class="wy-car__b"><path d="M22 150q-10-4-10-22 0-26 30-32l22-46q8-18 30-18h70q22 0 32 18l22 44q38 6 40 32 2 20-10 24z" fill="#e2513f"/><path d="M22 150q-10-4-10-22h246q2 20-10 22z" fill="#b93b2c"/><path d="M76 56q6-12 20-12h34v46H60zM142 44h22q14 0 20 12l18 34h-60z" fill="#cfe8f2"/><path d="M84 56l-14 28M100 52L84 84M160 52l16 32" stroke="#fff" stroke-width="6" opacity=".55" stroke-linecap="round"/>
  <path d="M136 40v104" stroke="#b93b2c" stroke-width="3"/><path d="M148 104h16" stroke="#fff4e2" stroke-width="5" stroke-linecap="round"/><circle cx="24" cy="116" r="9" fill="#ffe9a8"/><rect x="242" y="108" width="12" height="14" rx="4" fill="#ffb199"/><path d="M14 140h26M232 140h26" stroke="#d9dde5" stroke-width="8" stroke-linecap="round"/><path d="M96 32q40-12 78 0" fill="none" stroke="#b93b2c" stroke-width="5" stroke-linecap="round"/>${sign}
  <g class="wy-car__d"><path d="M66 94h72v50H66z" fill="#3a1f1c"/><path d="M66 94l-34 10v44l34-4z" fill="#cf4636"/></g></g>${[62, 208].map((x) => `<circle cx="${x}" cy="152" r="25" fill="#23222a"/><circle cx="${x}" cy="152" r="11" fill="#d9dde5"/>`).join('')}</svg>`;
const bush = (x, s) => `<g transform="translate(${x} 214) scale(${s})"><path d="M-60 0q-8-30 20-34 8-24 36-16 24-14 38 10 28 0 24 40z" class="wy-g2"/></g>`;
const GROUND = `${[-1080, -760, -470, 430, 800, 1120].map((x, i) => bush(x, 0.9 + (i % 3) * 0.25)).join('')}<path d="M-1200 212q600-18 1200-6t1200-4V640H-1200z" class="wy-g"/><path d="M-1200 330q500-22 1200-10t1200-8V640H-1200z" class="wy-g3"/>`;
const WHEEL = '<svg class="wy-wheel" viewBox="0 0 60 60" width="46" height="46"><circle cx="30" cy="30" r="25" fill="none" stroke="#2b2a33" stroke-width="7"/><path d="M8 30h44M30 30v24" stroke="#2b2a33" stroke-width="6"/><circle cx="30" cy="30" r="7" fill="#e2513f"/></svg>';
const N = AGENTS.length;

/** Where everybody ends up: a row beside the car and one in front of it, or four short rows on a phone. Each is [x, y]. */
function places(half) {
  if (half < 420) return AGENTS.map((_, i) => { const [row, n, k] = i < 2 ? [0, 2, i] : i < 7 ? [1, 5, i - 2] : i < 13 ? [2, 6, i - 7] : [3, 6, i - 13], wide = Math.min(half * 2 - 60, 440); return row ? [(k - (n - 1) / 2) * (wide / (n - 1 || 1)) * (n / 6 + 0.06), 268 + row * 88] : [k ? 196 : -196, 262]; });
  const back = Math.min(N - 1, 2 * Math.min(5, Math.floor((half - 250) / 96))), front = N - back, wide = half - 80, step = Math.min(124, (half - 250) / (back / 2));
  return AGENTS.map((_, i) => (i < back ? [(i % 2 ? 1 : -1) * (204 + Math.floor(i / 2) * step) + (i % 2 ? 84 : 0), 246 + (i % 4 < 2 ? 0 : 10)] : [((i - back) - (front - 1) / 2) * Math.min(170, (wide * 2) / (front - 1)), 392 + (i % 2) * 12]));
}

export const html = `<div class="wy wy-car">${stage(430, GROUND, `${el('wy-car__c', 0, 262, CAR(), 270)}${el('wy-car__you', 214, 258, guy('maya'), 84)}${AGENTS.map((a, i) => el('wy-car__a', 0, 262, `${agent(a.id)}${i === N - 1 ? WHEEL : ''}`, 78)).join('')}${says('wy-car__n', 214, 84, `${N}?!`)}`)}
  <button type="button" class="wy-go">Everybody back in</button></div>`;

/** Seconds between two who get out, and how long one jump takes. */
const GAP = 0.15, JUMP = 0.62, START = 0.5, OUT = START + N * GAP + JUMP;
export function mount(host) {
  const root = host.querySelector('.wy-car'), car = root.querySelector('.wy-car__c'), all = [...root.querySelectorAll('.wy-car__a')], you = root.querySelector('.wy-car__you'), count = root.querySelector('.wy-car__n'), go = root.querySelector('.wy-go');
  // `at` runs from everybody inside (0) to everybody outside (OUT), or back.
  let at = STILL ? OUT : 0, way = 1, half = 0, spots = [];
  const draw = (t, dt) => {
    const h = reach(root); if (h !== half) { half = h; spots = places(h); }
    at = clamp(at + dt * way * (way < 0 ? 1.7 : 1), 0, OUT + 0.01); let out = 0; const k = half < 420 ? 0.84 : 1;
    all.forEach((node, i) => {
      const u = clamp((at - START - i * GAP) / JUMP), [x, y] = spots[i], e = ease(u); if (u > 0.5) out++;
      const idle = u === 1 ? Math.max(0, Math.sin(t * 5 + i * 2.1)) * Math.max(0, Math.sin(t * 0.7 + i * 1.3) - 0.72) * 34 : 0;
      put(node, lerp(-34, x, e), lerp(240, y, e) - Math.sin(u * Math.PI) * 96 - idle, { s: lerp(0.34, k, e), r: Math.sin(u * Math.PI) * (x < 0 ? -14 : 14) }); show(node, clamp(u * 8)); node.style.zIndex = Math.round(lerp(240, y, e));
    });
    // The fuller the car, the lower it sits and the more it shakes.
    const load = 1 - out / N, busy = at > 0.15 && at < OUT - 0.4 ? 1 : 0; put(car, 0, 262, { r: busy * Math.sin(t * 38) * 0.7, sy: 1 - load * 0.07 + busy * Math.sin(t * 30) * 0.012 });
    car.toggleAttribute('data-open', at > START - 0.2 && at < OUT); put(you, half < 420 ? 0 : 214, half < 420 ? 236 : 258, { s: half < 420 ? 0.01 : 1 });
    put(count, half < 420 ? 0 : 214, half < 420 ? 66 : 84); show(count, out ? 1 : 0); set(count, out === N ? `${N}?!` : `${out}`);
  };
  timeline({ el: root, frame: draw });
  go.onclick = () => { way = -way; set(go, way > 0 ? 'Everybody back in' : 'Let them out'); if (STILL) { at = way > 0 ? OUT : 0; draw(0, 0); } };
}

/** The car with nobody and nothing left in it, for the short version. */
export const carOpen = CAR().replace('class="wy-car__d"', 'class="wy-car__d wy-car__d--open"');

/** The end of the page: the same car, and it has done its work. */
const SALE = '<g class="wy-sale"><rect x="78" y="100" width="116" height="38" rx="5" fill="#fffaf0" transform="rotate(-3 136 119)"/><text x="136" y="125" text-anchor="middle" transform="rotate(-3 136 119)">For sale</text></g>';
export const end = `<div class="wy wy-end">${stage(330, GROUND, `${el('wy-car__c', 0, 262, CAR(SALE), 270)}${each(6, (i) => el('wy-end__a', [-560, -400, -250, 300, 450, 620][i], 268 + (i % 2) * 14, agent(AGENTS[[4, 1, 0, 2, 3, 9][i]].id, { up: i === 2 }), 84))}${says('wy-end__b', -250, 128, 'One careful owner.')}`)}</div>`;
