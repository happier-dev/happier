// Arm wrestling, and the winner stays on. The champion is the version your visitors see; the next idea sits down opposite. A draw is not
// enough: then the champion keeps the belt, as in every sport with a belt.
import { STILL, clamp, ease, timeline } from '../scene.js';

const PAGE = { a: { name: 'The original', line: 'Delivery is added at the end', tint: '#8b95a5' }, b: { name: 'B', line: 'Order by 2, here tomorrow', tint: '#e07b39' }, c: { name: 'C', line: 'A map with the driver on it', tint: '#8d6bd1' }, d: { name: 'D', line: 'Pick your hour', tint: '#2f9a77' }, e: { name: 'E', line: 'A green van that waves', tint: '#3f7fc4' } };
/** Four rounds, each as it ended: who sat there, who came, and what the visitors did. */
const ROUNDS = [
  { champ: 'a', next: 'b', won: true, say: '<b>B is better.</b> About 5 of 100 visitors ordered instead of 3. The next round starts from B.' },
  { champ: 'b', next: 'c', won: false, draw: true, say: '<b>Too close to call.</b> Then B keeps the belt.' },
  { champ: 'b', next: 'd', won: true, say: '<b>D is better.</b> About 7 of 100 instead of 5. Now D has the belt.' },
  { champ: 'd', next: 'e', won: false, say: '<b>E is worse than D.</b> The van waves, nobody orders. D stays.' },
];
/** A page of paper with a face, a shoulder and a name. */
const page = (id) => { const p = PAGE[id]; return `<g class="aw-pg"><path d="M-62 0v-150q0-10 10-10H34l28 28V0z" fill="#fffdf7"/><path d="M34-160v20q0 8 8 8h20z" fill="#e2dccd"/><rect x="-62" y="-14" width="124" height="14" fill="${p.tint}"/><rect x="-46" y="-52" width="92" height="7" rx="3.500" fill="${p.tint}"/><rect x="-46" y="-38" width="62" height="7" rx="3.500" fill="#d9d2c2"/><g class="aw-eye"><circle cx="-16" cy="-104" r="6" fill="#221d1b"/><circle cx="20" cy="-104" r="6" fill="#221d1b"/></g><path class="aw-brow" d="M-28-120l20 6M32-120l-20 6" stroke="#221d1b" stroke-width="5" stroke-linecap="round"/><path class="aw-mouth" d="M-8-80q10-6 20 0" fill="none" stroke="#221d1b" stroke-width="4.500" stroke-linecap="round"/></g>`; };
const BELT = '<g class="aw-belt"><g transform="translate(0 -36)"><path d="M-70-34q70 18 140 0v24q-70 18-140 0z" fill="#8c2f39"/><ellipse cy="-12" rx="27" ry="21" fill="#f3bd3e"/><ellipse cy="-12" rx="18" ry="13" fill="#d99a26"/><path d="M0-22l3 7h7l-6 5 2 7-6-4-6 4 2-7-6-5h7z" fill="#fff3cf"/><circle cx="-46" cy="-17" r="8" fill="#f3bd3e"/><circle cx="46" cy="-17" r="8" fill="#f3bd3e"/></g></g>';
const seat = (k) => `<g data-seat="${k}">${Object.keys(PAGE).map((id) => `<g data-id="${id}">${page(id)}</g>`).join('')}</g>`;

export const html = `<div class="aw"><svg class="aw__s" viewBox="-1300 0 2600 460" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <rect x="-1300" width="2600" height="372" fill="var(--wall)"/>${Array.from({ length: 27 }, (_, i) => `<path d="M${-1300 + i * 100} 0v372" stroke="var(--plank)" stroke-width="4"/>`).join('')}<rect x="-1300" y="372" width="2600" height="90" fill="var(--floor)"/>
    <defs><radialGradient id="aw-glow"><stop stop-color="var(--light)" stop-opacity=".75"/><stop offset="1" stop-color="var(--light)" stop-opacity="0"/></radialGradient></defs><ellipse cy="120" rx="460" ry="300" fill="url(#aw-glow)"/><path d="M0 0v34" stroke="var(--dark)" stroke-width="5"/><path d="M-66 74Q0-4 66 74z" fill="var(--dark)"/><path d="M-30 74h60q-30 26-60 0z" fill="#ffe08a"/>
    <g class="aw-bench">${[-1, 1].map((s) => `<rect x="${s < 0 ? -1300 : 460}" y="352" width="840" height="14" rx="4" fill="var(--dark)"/>`).join('')}</g>
    <g class="aw-line">${Object.keys(PAGE).map((id) => `<g data-wait="${id}">${page(id)}</g>`).join('')}</g>
    <g data-left transform="translate(-205 352)">${seat('left')}<g class="aw-sweat"><path d="M-40-150q-8 14 0 18 8-4 0-18zM52-146q-8 14 0 18 8-4 0-18z" fill="#7cc4ea"/></g></g><g data-right transform="translate(205 352) scale(-1 1)">${seat('right')}</g><g transform="translate(-205 352)">${BELT}</g>
    <rect x="-250" y="332" width="500" height="22" rx="6" fill="var(--table)"/><path d="M-190 354l-20 90M190 354l20 90" stroke="var(--table-2)" stroke-width="22" stroke-linecap="round"/>
    <g fill="none" stroke-linecap="round" stroke-linejoin="round"><path data-arm="left" stroke-width="30"/><path data-arm="right" stroke-width="30"/></g><g data-hands><circle r="25" fill="#fffdf7"/><path d="M-14-10q14-10 28 0M-16 0q16-8 32 0M-14 10q14-6 28 0" fill="none" stroke="#c9c0ad" stroke-width="4" stroke-linecap="round"/></g>
    <g class="aw-tags" font-family="Inter, system-ui, sans-serif" text-anchor="middle"><g transform="translate(-205 168)"><text data-tag="left" y="6" font-size="19" font-weight="500" fill="var(--say)"></text></g><g transform="translate(205 168)"><text data-tag="right" y="6" font-size="19" font-weight="500" fill="var(--say)"></text></g></g></svg>
  <p class="ab-t" aria-live="off">${ROUNDS[0].say}</p><div class="ab-k"><button type="button">Next round</button></div></div>`;

const LEN = 2.6;
export function mount(host) {
  const el = host.querySelector('.aw'), $ = (s) => el.querySelector(s), says = $('.ab-t'), arms = ['left', 'right'].map((k) => $(`[data-arm="${k}"]`)), fists = $('[data-hands]'), waits = [...el.querySelectorAll('[data-wait]')], seats = ['left', 'right'].map((k) => [...el.querySelectorAll(`[data-seat="${k}"] [data-id]`)]), tags = ['left', 'right'].map((k) => $(`[data-tag="${k}"]`)), both = [$('[data-left]'), $('[data-right]')];
  let i = 0, since = 0, hold = 0, told = -1; const small = () => innerWidth < 820;
  function sit() {
    const r = ROUNDS[i]; seats.forEach((list, k) => list.forEach((g) => { g.style.display = g.dataset.id === (k ? r.next : r.champ) ? '' : 'none'; })); arms[0].setAttribute('stroke', PAGE[r.champ].tint); arms[1].setAttribute('stroke', PAGE[r.next].tint); tags[0].textContent = small() ? PAGE[r.champ].name : PAGE[r.champ].line; tags[1].textContent = small() ? PAGE[r.next].name : PAGE[r.next].line;
    const order = 'abcde', at = order.indexOf(r.next); waits.forEach((g) => { const k = order.indexOf(g.dataset.wait), gone = k < at; g.style.display = k === at || g.dataset.wait === r.champ ? 'none' : ''; const n = gone ? k : k - at - 1; g.setAttribute('transform', gone ? `translate(${-560 - n * 150} 352) rotate(-4)` : `translate(${560 + n * 150} 352)`); g.toggleAttribute('data-out', gone); }); told = -1;
  }
  $('button').onclick = () => { i = (i + 1) % ROUNDS.length; since = 0; hold = 6; sit(); scene.redraw(); };
  sit();
  const scene = timeline({ el, frame(t, dt) {
    since += dt; const r = ROUNDS[i], u = STILL ? LEN + 1 : since; if (!STILL && u > LEN + 3.6 + hold) { hold = 0; i = (i + 1) % ROUNDS.length; since = 0; sit(); return; }
    // Up to the end they push to and fro; then one arm is on the table, or both let go.
    const fight = clamp(u / 0.4) * (Math.sin(u * 3.1 + i) * 0.34 + Math.sin(u * 7.3) * 0.08), end = r.draw ? 0 : r.won ? -1.28 : 1.28, q = ease((u - LEN) / 0.34), a = fight * (1 - q) + end * q, x = Math.sin(a) * 112, y = 326 - Math.cos(a) * 112, over = u > LEN + 0.2;
    arms[0].setAttribute('d', `M-158 262Q-150 320-84 322L${x.toFixed(1)} ${y.toFixed(1)}`); arms[1].setAttribute('d', `M158 262Q150 320 84 322L${x.toFixed(1)} ${y.toFixed(1)}`); fists.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(a * 40).toFixed(0)})`);
    el.dataset.out = over ? (r.draw ? 'draw' : r.won ? 'right' : 'left') : ''; const shake = over || STILL ? 0 : Math.sin(t * 38) * 1.6; both[0].setAttribute('transform', `translate(${(-205 + shake).toFixed(1)} 352)`); both[1].setAttribute('transform', `translate(${(205 - shake).toFixed(1)} 352) scale(-1 1)`);
    const now = over ? 1 : 0; if (now !== told) { told = now; says.innerHTML = over ? r.say : `<b>${PAGE[r.champ].name} against ${PAGE[r.next].name}.</b> New visitors, same page, same goal.`; }
  } });
}
