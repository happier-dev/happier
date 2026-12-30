// Airport, arrivals. The door slides open, you come out tired, and there they stand: everybody you wanted to see, each with a sign. On your Home it is
// you who decides who stands there, and who is in front. (Nobody knows Kevin.)
import { STILL, clamp, ease, timeline } from '../scene.js';
import { keys, move, person, put, range, robot, say, somebody, stage, tell, words } from '../store/parts.js';
import { CARDS, card } from './cards.js';

const H = 500, RAIL = 414, SLOTS = [0, -322, 330, -582, 590], WHO = [['limits', 'priya'], ['prs', 'claude'], ['number', 'ana'], ['checks', 'codex'], ['session', 'ben']];
const BACK = [[-1190, somebody(5), '#f4b942'], [-1010, somebody(11), '#5b82f2'], [-820, somebody(3), '#e8577e'], [-640, 'antigravity', ''], [-386, somebody(8), ''], [-130, somebody(14), ''], [134, 'opencode', ''], [386, somebody(9), ''], [840, somebody(2), '#4aa79a'], [1020, 'claude', ''], [1190, somebody(16), '#f4b942']];
const BOTS = ['claude', 'codex', 'antigravity', 'opencode'], body = (w, x, y, k = 1) => (BOTS.includes(w) ? put(robot(w), x - 62 * k, y, 124 * k, 161 * k) : put(person(w, { full: true, arm: 'up' }), x - 72 * k, y + 110 * k, 144 * k, 288 * k));
const loon = (x, y, hue) => `<g class="av-loon" data-x="${x}"><path d="M${x + 36} ${y + 200}q-14-90 4-160" fill="none" stroke="var(--rail)" stroke-width="2"/><path d="M${x + 40} ${y + 42}q-40-20-40-58a40 44 0 0 1 80 0q0 38-40 58z" fill="${hue}"/><path d="M${x + 16} ${y - 26}q4-14 16-18" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7"/></g>`;
const HALL = `<path d="M-2600 0h5200v360h-5200z" fill="var(--wall)"/><path d="M-2600 350h5200v200h-5200z" fill="var(--floor)"/>${range(7, (i) => `<g transform="translate(${-1200 + i * 400} 40)"><rect x="-150" width="300" height="190" fill="var(--glass)"/><path d="M-50 0v190M50 0v190" stroke="var(--wall)" stroke-width="7"/>${i % 2 ? '<g fill="#fff"><path d="M-90 122l96-14q34-4 60-20 12 0 4 12-14 16-40 22l-104 14z"/><path d="M-6 112l-34-50h16l46 46zM-76 118l-16-26h12l22 22z"/></g>' : '<path d="M-150 130q50-30 90-6 20-34 70-14 40-10 60 16 40-10 80 12v52h-300z" fill="#fff" opacity=".5"/>'}</g>`).join('')}
  <g transform="translate(0 0)"><path d="M-120 0v20M120 0v20" stroke="var(--rail)" stroke-width="5"/><rect x="-170" y="18" width="340" height="46" rx="8" fill="#22242c"/>${words(18, 49, 'Arrivals', { size: 25, weight: 700, fill: '#ffd23f' })}<path d="M-92 34l22 10-22 10 6-10z" fill="#ffd23f"/></g>
  ${BACK.map(([x, w, hue], i) => `<g class="av-b" data-i="${i}"><g>${hue ? loon(x, 40, hue) : ''}${body(w, x, 300, 0.82)}</g></g>`).join('')}
  <g class="av-b" data-kevin><g>${body(somebody(21), 730, 330, 0.92)}<path d="M790 214V150" stroke="#8a5f41" stroke-width="7"/><rect x="716" y="84" width="150" height="76" rx="6" fill="#fff"/>${words(791, 134, 'KEVIN?', { size: 34, weight: 700, fill: '#1d1a22' })}</g></g>`;
const RAILS = `<svg class="av-rail" viewBox="-1300 0 2600 ${H}" aria-hidden="true"><path d="M-2600 ${RAIL}h5200" stroke="var(--rail)" stroke-width="14"/><path d="M-2600 ${RAIL + 8}h5200v100h-5200z" fill="var(--panel)"/>${range(14, (i) => `<path d="M${-1300 + i * 200} ${RAIL}v100" stroke="var(--rail)" stroke-width="10"/>`).join('')}</svg>`;
const SAYS = WHO.map(([id]) => `<b>${CARDS[id].name} in front.</b> ${{ limits: 'You see first which plan won’t last until tonight.', prs: 'You see first what waits for your review.', number: 'You see first how the morning went in the shop.', checks: 'You see first that everything is still standing.', session: 'You see first how far the party is.' }[id]}`);

export const html = `${stage('av', H, HALL, `${WHO.map(([id, w], i) => `<div class="av-f" data-i="${i}"${i ? '' : ' data-first'} style="left:${SLOTS[i]}px"><div class="av-f__in"><svg viewBox="-90 0 180 300" aria-hidden="true">${body(w, 0, 190)}<path d="M50 130V0" stroke="#8a5f41" stroke-width="7"/></svg>${card(id)}</div></div>`).join('')}${RAILS}`)}<div class="av-door" aria-hidden="true"><i></i><i></i></div>
  ${keys('Who stands in front', WHO.map(([id]) => CARDS[id].name))}${say(SAYS)}`.replace('<div class="sg av"', '<div class="av-o"><div class="sg av"').replace('<div class="av-door" aria-hidden="true"><i></i><i></i></div>', '<div class="av-door" aria-hidden="true"><i></i><i></i></div></div>');

/** Seconds: the door is open, everybody has jumped, it closes, somebody else is in front. */
const T = { open: 0.75, close: 6.4, shut: 6.9 };
export function mount(host) {
  const out = host.querySelector('.av-o'), el = host.querySelector('.av'), fronts = [...el.querySelectorAll('.av-f')], ins = fronts.map((f) => f.firstElementChild), backs = [...el.querySelectorAll('.av-b')], doors = [...out.querySelectorAll('.av-door i')], buttons = [...host.querySelectorAll('.sg-k button')], text = host.querySelector('.sg-say span');
  let order = WHO.map((_, i) => i), since = STILL ? 3 : 0, hold = false, cheer = 0;
  const stand = () => { order.forEach((w, s) => { fronts[w].style.left = `${SLOTS[s]}px`; fronts[w].toggleAttribute('data-first', !s); }); buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(order[0] === i))); tell(text, SAYS[order[0]]); };
  const front = (i) => { const at = order.indexOf(i); [order[0], order[at]] = [order[at], order[0]]; cheer = 1; stand(); };
  buttons.forEach((b, i) => { b.onclick = () => { front(i); hold = true; since = Math.max(since, 1.2); if (since > T.close) since = 1.2; }; });
  stand(); if (STILL) return;
  timeline({ el: out, frame(t, dt) {
    since += dt; if (hold && since > 5) since = 5; if (since > T.shut) { since = 0; front(order[1 + (Math.floor(t) % 3)]); }
    const k = since < T.close ? ease((since - 0.05) / (T.open - 0.05)) : 1 - ease((since - T.close) / 0.42); doors.forEach((d, i) => { d.style.transform = `translateX(${(k * 101 * (i ? 1 : -1)).toFixed(2)}%)`; });
    cheer = Math.max(0, cheer - dt); const joy = clamp(1.7 - Math.max(0, since - 0.3)) + cheer;
    ins.forEach((n, i) => { const hop = Math.abs(Math.sin(t * 6.4 + i * 1.3)) * 17 * Math.min(1, joy); n.style.transform = `translateY(${(-hop + Math.sin(t * 1.6 + i) * 2).toFixed(1)}px) rotate(${(Math.sin(t * (joy > 0.1 ? 6 : 1.5) + i * 2) * (joy > 0.1 ? 3.4 : 1.2)).toFixed(2)}deg)`; });
    backs.forEach((n, i) => move(n.firstElementChild, 0, -Math.abs(Math.sin(t * 5.6 + i * 0.9)) * 12 * ('kevin' in n.dataset ? 0.15 : Math.min(1, joy)) + Math.sin(t * 1.3 + i) * 1.5));
  } });
}
