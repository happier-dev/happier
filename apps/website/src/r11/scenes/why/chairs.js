// The school hall after the concert. You say one sentence to one of them, and every chair from edge to edge is carried out at once. One stays: somebody
// is asleep on it. That is the only question that reaches you. A lead with its crews works the same way.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { AGENTS, agent, each, el, guy, put, says, show, stage } from './parts.js';

const ROWS = [236, 312], GAP = 92, PER = 24, N = ROWS.length * PER;
const CHAIR = '<svg viewBox="0 0 60 92" width="60" height="92"><path d="M12 6v82M48 6v82" stroke="#5a5866" stroke-width="5" stroke-linecap="round"/><path d="M10 8q20-7 40 0v24q-20-6-40 0z" fill="#e2513f"/><path d="M6 48h48l4 11H2z" fill="#b93b2c"/><path d="M6 60l-3 30M54 60l3 30" stroke="#5a5866" stroke-width="5" stroke-linecap="round"/></svg>';
const spot = (i) => { const r = i % ROWS.length, c = Math.floor(i / ROWS.length); return [(c - (PER - 1) / 2) * GAP + (r ? 0 : GAP / 2), ROWS[r]]; };
/** The chair somebody sleeps on: in front, near the middle. */
const HIS = Array.from({ length: N }, (_, i) => i).reduce((a, i) => (Math.hypot(spot(i)[0] - 120, spot(i)[1] - 312) < Math.hypot(spot(a)[0] - 120, spot(a)[1] - 312) ? i : a), 0);
const HALL = `<path d="M-1200 0h2400v176h-2400z" class="wy-hall"/><path d="M-520 0h1040v150h-1040z" class="wy-stg"/><path d="M-520 0q30 90 0 150h110q30-90-20-150zM520 0q-30 90 0 150H410q-30-90 20-150z" fill="#b93b2c"/>${each(14, (i) => { const x = -480 + i * 74; return `<path d="M${x} 0l28 30 28-30z" fill="${['#f0c24b', '#4a7fd6', '#3f9b74', '#e2513f'][i % 4]}"/>`; })}<path d="M-540 148h1080v14h-1080z" fill="#8a5a34"/><path d="M-1200 170h2400v260h-2400z" class="wy-g"/>${each(5, (i) => `<path d="M-1200 ${212 + i * 48}h2400" class="wy-plank"/>`)}`;
const GRANDPA = guy({ hair: 'bald', tint: 5, skin: 0, cloth: '#5d8f5a', extra: 'glasses' }).replace('viewBox="0 0 120 240"', 'viewBox="0 0 120 152"').replace(/<path d="M50 150v76[\s\S]*?fill="#17161a"\/>/, '').replace(/<circle cx="(51.5|68.5)" cy="53" r="2.7" fill="#221d1b"\/>/g, (_, x) => `<path d="M${+x - 4} 53q4 3 8 0" fill="none" stroke="#221d1b" stroke-width="2.200"/>`);
const LEGS = '<svg viewBox="0 0 90 60" width="90" height="60"><path d="M26 8h30q8 0 8 9v32M14 10h24q8 0 8 9v30" fill="none" stroke="#2c3242" stroke-width="16" stroke-linecap="round"/><path d="M40 56v-8h12q6 0 6 8zM58 56v-8h12q6 0 6 8z" fill="#17161a"/></svg>';
const LINES = ['You said it to one. It told everybody else.', 'One question is left, and that one is yours.', 'He sleeps on. Everything else is done, and you asked once.', 'He says it was a lovely concert. Everything else was done already.'];

export const html = `<div class="wy wy-hallw">${stage(430, HALL, `${each(N, (i) => { const [x, y] = spot(i), a = i === HIS ? null : AGENTS[(i * 7) % AGENTS.length]; return `<div class="wy-e wy-ca" style="--x:${x}px;--y:${y}px;--w:66px;z-index:${y}"${a ? '' : ' data-his'}>${a ? agent(a.id, { up: true, hat: '' }) : ''}<i>${CHAIR}</i></div>`; })}
  ${el('wy-gp', ...spot(HIS), `${GRANDPA}<i>${LEGS}</i>`, 74)}${el('wy-hall__l', -34, 402, agent('claude', { hat: undefined }), 74)}${el('wy-hall__y', -122, 412, guy('maya'), 84)}
  ${says('wy-hall__1', -118, 236, 'Could everybody take one chair?')}${says('wy-hall__2', -44, 286, 'This one is taken.')}${says('wy-hall__3', 0, 0, 'Zzz')}`)}
  <div class="wy-keys"><button type="button">One chair each</button><button type="button">Let him sleep</button><button type="button">Wake him</button></div><p class="wy-say" aria-live="polite">${LINES[1]}</p></div>`;

const GO = 0.3, OUT = 5.2;
export function mount(host) {
  const root = host.querySelector('.wy-hallw'), all = [...root.querySelectorAll('.wy-ca')], [a, b, z] = ['1', '2', '3'].map((n) => root.querySelector(`.wy-hall__${n}`)), gp = root.querySelector('.wy-gp'), lead = root.querySelector('.wy-hall__l'), line = root.querySelector('.wy-say'), [go, sleep, wake] = root.querySelectorAll('.wy-keys button');
  const [hx, hy] = spot(HIS); let t0 = 0, now = 0, said = 0, at = 0;
  const frame = (t) => {
    now = t; let u = STILL ? OUT + 1 : t - t0; if (!STILL && u > (said ? at - t0 + 5 : 15)) { t0 = t; said = 0; u = 0; }
    all.forEach((n, i) => {
      const [x, y] = spot(i), his = i === HIS, side = x < 0 ? -1 : 1, wait = GO + (Math.abs(x) / 1150) * 0.5 + (i % 5) * 0.09, v = his ? 0 : clamp(u - wait, 0, 12), up = ease(v * 3), walk = Math.max(0, v - 0.35) * 520, px = x + side * walk; if (his) return;
      put(n, px, y - Math.abs(Math.sin(walk / 26)) * 5, { r: Math.sin(walk / 26) * 3 }); n.style.visibility = Math.abs(px) > 1260 ? 'hidden' : 'visible'; n.lastElementChild.style.transform = `translate(-50%, ${lerp(0, -78, up).toFixed(1)}px) rotate(${(up * side * 6).toFixed(1)}deg)`;
    });
    const awake = said === 2; put(gp, hx, hy - 34, { r: awake ? 0 : 5 + Math.sin(t * 1.3) * 1.5 }); z.style.transform = `translate(${hx + 48}px, ${hy - 140 - ((t * 9) % 16)}px) translate(-50%, -100%)`; show(z, u > 1.6 && !awake ? 1 : 0);
    put(lead, u > 2.2 ? lerp(-34, hx - 78, said ? 1 : ease((u - 2.2) / 0.7)) : -34, 402); b.style.transform = `translate(${hx - 78}px, 288px) translate(-50%, -100%)`;
    show(a, u < 1.9 ? 1 : 0); show(b, u > 2.9 && !said ? 1 : 0); set(b, 'This one is taken.'); set(line, said ? LINES[said + 1] : u < 2.9 ? LINES[0] : LINES[1]); set(z, 'Zzz'); sleep.disabled = wake.disabled = u < 2.9 || !!said;
  };
  go.onclick = () => { t0 = now; said = 0; frame(now); }; [sleep, wake].forEach((k, i) => { k.onclick = () => { said = i + 1; at = now; frame(now); }; }); timeline({ el: root, frame });
}
