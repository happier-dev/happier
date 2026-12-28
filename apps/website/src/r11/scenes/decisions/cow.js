// A country road, and a cow on it. Behind the cow every agent of the crew waits in its car, all the way to the edge of the screen. The cow is a
// question. Answer it, and she walks off into the meadow, everybody drives, and the next one strolls onto the road.
import { mark } from '../../engines/aui.js';
import { STILL, clamp, hash, timeline } from '../scene.js';
import { sign } from '../teams/people.js';
import { ASKS } from './parts.js';

const COW = `<svg viewBox="0 0 230 170" aria-hidden="true"><ellipse cx="118" cy="163" rx="92" ry="7" fill="#000" opacity=".2"/><path class="cw-tail" d="M204 56q20 24 10 62" fill="none" stroke="#3a3436" stroke-width="5" stroke-linecap="round"/>
  <g class="cw-l"><path d="M84 108v48" stroke="#e6ded3" stroke-width="17"/><path d="M75 152h18v10H75z" fill="#3a3436"/></g><g class="cw-l cw-l--2"><path d="M176 108v48" stroke="#e6ded3" stroke-width="17"/><path d="M167 152h18v10h-18z" fill="#3a3436"/></g>
  <path d="M62 70c0-26 20-34 46-34h72c22 0 32 14 32 38 0 32-12 50-40 50H96c-24 0-34-18-34-54z" fill="#fffaf2"/><path d="M118 36h40c6 22-4 40-22 42s-26-18-18-42zM196 44c16 10 20 36 8 56-16-2-24-34-8-56zM78 124c-4-18 12-30 26-24s10 24 2 24z" fill="#3a3436"/><path d="M146 122q14 16 28 0z" fill="#f2a5a0"/>
  <g class="cw-l"><path d="M100 112v46" stroke="#fffaf2" stroke-width="18"/><path d="M91 153h19v11H91z" fill="#3a3436"/></g><g class="cw-l cw-l--2"><path d="M192 112v46" stroke="#fffaf2" stroke-width="18"/><path d="M183 153h19v11h-19z" fill="#3a3436"/></g>
  <g class="cw-h"><path d="M30 26q-8-14 2-22M66 26q8-14-2-22" fill="none" stroke="#e8c98a" stroke-width="7" stroke-linecap="round"/><path d="M24 34Q4 28 2 42q12 12 24 4zM72 34q20-6 22 8-12 12-24 4z" fill="#3a3436"/><path d="M24 30q24-16 48 0l-4 44q-20 14-40 0z" fill="#fffaf2"/><path d="M24 30q12-9 24-9v28q-14 6-22-2z" fill="#3a3436"/><g class="cw-j"><path d="M22 72c0-20 52-20 52 0s-52 26-52 0z" fill="#f4b8b0"/><circle cx="38" cy="70" r="3.400" fill="#8c4c48"/><circle cx="58" cy="70" r="3.400" fill="#8c4c48"/><path d="M40 82q8 5 16 0" fill="none" stroke="#8c4c48" stroke-width="2.600" stroke-linecap="round"/><path class="cw-g" d="M70 80q14 2 20-6M74 78q8-2 10-10" fill="none" stroke="#4a9a4a" stroke-width="3" stroke-linecap="round"/></g><circle cx="37" cy="44" r="5" fill="#fff"/><circle cx="37" cy="45" r="3" fill="#1d1a1c"/><circle cx="59" cy="44" r="4" fill="#1d1a1c"/><path d="M60 92l22 12" stroke="#b8323f" stroke-width="7" stroke-linecap="round"/><path d="M58 98h20l3 20H55z" fill="#f0c04c"/><circle cx="68" cy="120" r="4" fill="#a87f38"/></g></svg>`;
const PAINTS = ['#e4574c', '#3f8fc4', '#f0b83c', '#8a6bbd', '#4a9d8a', '#e98a5c'], WHO = ['claude', 'codex', 'claude', 'antigravity', 'opencode', 'claude', 'codex', 'antigravity', 'claude', 'opencode', 'codex'], FACE = { claude: '#f09a72', codex: '#f6f3ec', antigravity: '#9db6ff', opencode: '#eee3cd' };
const car = (i) => `<svg viewBox="0 0 150 104" aria-hidden="true"><ellipse cx="75" cy="98" rx="68" ry="6" fill="#000" opacity=".2"/><path d="M36 44C40 10 52 6 82 6s38 10 44 38z" fill="${PAINTS[i % 6]}"/><path d="M46 44c4-24 10-29 34-29s28 7 34 29z" fill="#cfe9f5"/><rect x="58" y="16" width="38" height="30" rx="9" fill="#1a1c2e"/>${sign(WHO[i], 67, 21, 20, FACE[WHO[i]])}
  <path d="M6 82V60q0-18 22-18h98q18 0 18 20v20q0 6-6 6H12q-6 0-6-6z" fill="${PAINTS[i % 6]}"/><path d="M6 66h138v8H6z" fill="#000" opacity=".12"/><circle class="cw-beam" cx="12" cy="60" r="7" fill="#fff3c4"/><path d="M4 76h22" stroke="#fff" stroke-width="7" stroke-linecap="round"/>${[38, 114].map((x) => `<g class="cw-w" style="transform-origin:${x}px 86px"><circle cx="${x}" cy="86" r="14" fill="#23262f"/><circle cx="${x}" cy="86" r="6" fill="#c9ced8"/><path d="M${x} 78v16" stroke="#8b94a6" stroke-width="2.500"/></g>`).join('')}</svg>`;
const tree = (x, y, s, c) => `<path d="M${x - 5 * s} ${y}v${-38 * s}h${10 * s}v${38 * s}z" fill="var(--trunk)"/><ellipse cx="${x}" cy="${y - 62 * s}" rx="${34 * s}" ry="${42 * s}" fill="var(--${c})"/>`;
const LAND = `<svg class="cw-bg" viewBox="-1300 0 2600 480" aria-hidden="true"><path d="M-1300 210q200-90 460-40t520-60 480 50 520-50 620 60v220h-2600z" fill="var(--far)"/><path d="M-1300 262q300-70 620-20t700-30 640 30 640-30v170h-2600z" fill="var(--meadow)"/>
  ${tree(-1040, 262, 1, 'leaf')}${tree(-960, 270, 0.8, 'leaf-2')}${tree(-600, 246, 0.72, 'leaf-2')}${tree(560, 246, 0.9, 'leaf')}${tree(640, 252, 0.7, 'leaf-2')}${tree(1010, 262, 1.1, 'leaf')}
  ${Array.from({ length: 34 }, (_, i) => `<path d="M${-1270 + i * 78} 318v-36" stroke="var(--post)" stroke-width="8"/>`).join('')}<path d="M-1300 292h2600M-1300 306h2600" stroke="var(--post)" stroke-width="5"/>
  <rect x="-1300" y="336" width="2600" height="100" fill="var(--road)"/><path d="M-1300 338h2600M-1300 434h2600" stroke="#fff" stroke-opacity=".55" stroke-width="4"/>${Array.from({ length: 21 }, (_, i) => `<path d="M${-1290 + i * 126} 387h62" stroke="#fff" stroke-opacity=".8" stroke-width="6"/>`).join('')}<rect x="-1300" y="436" width="2600" height="50" fill="var(--verge)"/>
  ${Array.from({ length: 60 }, (_, i) => { const x = -1290 + hash(i, 1) * 2580, y = 446 + hash(i, 2) * 26; return `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="3.600" fill="${['#fff', '#f4c14f', '#f2a5a0'][i % 3]}"/>`; }).join('')}</svg>`;

const card = (x) => `<p class="cw__who">${mark(x.mark, 17)}<b>${x.who}</b><small>${x.holds}</small></p><p class="cw__q">${x.q}</p>`;
const answers = (x) => x.a.map((a, i) => `<button type="button" data-a="${i}"><span>${a}</span>${i === x.pick ? '<small>Suggested</small>' : ''}</button>`).join('');
export const html = `<div class="cw"><div class="cw__s"><i class="cw__sun"></i>${LAND}
    <div class="cw__w">${[0, 1, 2].map((i) => `<i class="cw__c" data-cow="${i}">${COW}</i>`).join('')}${WHO.map((_, i) => `<i class="cw__v" data-car="${i}">${car(i)}</i>`).join('')}<p class="cw__moo" aria-hidden="true">Muuh.</p></div>
    <div class="cw__k"><div data-cw-card>${card(ASKS[0])}</div><div class="cw__as">${answers(ASKS[0])}</div></div></div>
  <p class="dc-t"><b>${WHO.length}</b> agents wait behind one question. Answer it.</p></div>`;

/** The meadow spots, where the cow stands on the road, and where the cars stop. */
const MEADOW = [[236, 274, 0.6], [452, 262, 0.54], [660, 286, 0.66]], ROAD = [-62, 412, 1], GAP = 172, FIRST = 122, WAIT = 4.2, DRIVE = 4.4;
export function mount(host) {
  const el = host.querySelector('.cw'), $ = (s) => el.querySelector(s), cows = [...el.querySelectorAll('.cw__c')].map((n) => ({ n, legs: n.querySelectorAll('.cw-l') })), cars = [...el.querySelectorAll('.cw__v')].map((n) => ({ n, wheels: n.querySelectorAll('.cw-w') })), cardEl = $('[data-cw-card]'), row = $('.cw__as'), box = $('.cw__k'), moo = $('.cw__moo'), line = $('.dc-t');
  let q = 0, phase = 'wait', since = 0, used = false; const at = cows.map((_, i) => (i ? [...MEADOW[i]] : [...ROAD])), xs = cars.map((_, i) => FIRST + i * GAP), was = cars.map(() => 0);
  const ask = (i) => { q = i; cardEl.innerHTML = card(ASKS[i]); row.innerHTML = answers(ASKS[i]); phase = 'wait'; since = 0; line.innerHTML = `<b>${WHO.length}</b> agents wait behind one question. Answer it.`; };
  const answer = (i) => { if (phase !== 'wait') return; phase = 'go'; since = 0; row.querySelectorAll('button').forEach((b, n) => { b.disabled = true; b.toggleAttribute('data-on', n === i); }); line.innerHTML = `“${ASKS[q].a[i]}.” And everybody is working again.`; };
  row.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; used = true; answer(+b.dataset.a); scene.redraw(); });
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!STILL && phase === 'wait' && since > WAIT + (used ? 9 : 0)) answer(ASKS[q].pick);
    if (!STILL && phase === 'go' && since > DRIVE) { cars.forEach((_, i) => { xs[i] = 1100 + i * GAP; }); ask((q + 1) % 3); }
    cows.forEach(({ n, legs }, i) => {
      const goal = i === q && phase === 'wait' ? ROAD : MEADOW[i], p = at[i], d = Math.hypot(goal[0] - p[0], goal[1] - p[1]), v = STILL ? 1 : clamp((210 * dt) / (d || 1)); for (let a = 0; a < 3; a++) p[a] += (goal[a] - p[a]) * v; const walks = d > 2 && !STILL, s = Math.sin(t * 9 + i);
      n.style.transform = `translate(${p[0].toFixed(1)}px, ${(p[1] + (walks ? -Math.abs(s) * 3 : 0)).toFixed(1)}px) scale(${p[2].toFixed(3)})`; n.style.zIndex = p[1] > 330 ? 4 : 1; legs.forEach((l, k) => { l.style.transform = walks ? `rotate(${(s * (k % 2 ? -13 : 13)).toFixed(1)}deg)` : ''; });
    });
    const free = phase === 'go' && at[q][1] < 350;
    cars.forEach(({ n, wheels }, i) => { const goal = phase === 'go' ? -2400 : FIRST + i * GAP, late = phase === 'go' ? free && since > 0.5 + i * 0.11 : true, want = late ? Math.max(-620, Math.min(620, (goal - xs[i]) * 2.4)) : 0; was[i] += (want - was[i]) * clamp(dt * 3.2); xs[i] = STILL ? (phase === 'go' ? FIRST - 420 + i * GAP : goal) : xs[i] + was[i] * dt; const moves = Math.abs(was[i]) > 14; n.style.transform = `translate(${xs[i].toFixed(1)}px, ${(moves ? Math.sin(t * 20 + i) * 1.1 : Math.sin(t * 24 + i) * 0.5).toFixed(1)}px) rotate(${(moves ? 0 : Math.sin(t * 3 + i * 2) * 0.35).toFixed(2)}deg)`; wheels.forEach((w) => { w.style.transform = `rotate(${(xs[i] * 4).toFixed(0)}deg)`; }); });
    box.toggleAttribute('data-off', phase === 'go' && since > 1.2 && !STILL); moo.toggleAttribute('data-on', phase === 'wait' && since > 1.2 && since < 2.6 && at[q][1] > 400);
  } });
}
