// One snowman, two gardens. At the same moment one neighbour brings a top hat and the other a cooking pot. Bonk. Nobody's hat lands in the hedge: both are
// held over its head until you say which one, or both. (Two-way sync: a file that changed on both sides waits for you, and nothing is overwritten.)
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { at, bot, keys, line, on, put, quote, say, stage } from './parts.js';

const GROUND = 452, CROWN = GROUND - 262;
const HAT = '<svg viewBox="-62 -96 124 100" aria-hidden="true"><path class="sn-st" d="M0-20L-58 156" stroke="#a5714a" stroke-width="8" stroke-linecap="round"/><path d="M-38-92h76l-5 78h-66z" fill="#23222c"/><path d="M-36-34h72l-2 16h-68z" fill="#d8483b"/><path d="M-58-16h116q4 14-10 16h-96q-14-2-10-16z" fill="#33313f"/><path d="M-26-84v44" stroke="#4a4858" stroke-width="6" stroke-linecap="round"/></svg>';
const POT = '<svg viewBox="-72 -96 144 100" aria-hidden="true"><path class="sn-st" d="M0-20L58 156" stroke="#a5714a" stroke-width="8" stroke-linecap="round"/><path d="M-46-78q46-16 92 0l-4 74q-42 10-84 0z" fill="#d6603f"/><path d="M-50-14q50 14 100 0l1 10q-51 14-102 0z" fill="#a9432a"/><path d="M-48-46q-18-4-18 8t20 8M48-46q18-4 18 8t-20 8" fill="none" stroke="#a9432a" stroke-width="8" stroke-linecap="round"/><path d="M-32-66l2 46" stroke="#f0967a" stroke-width="7" stroke-linecap="round"/></svg>';
const MAN = `<svg viewBox="-130 -276 260 284" aria-hidden="true"><ellipse cx="0" cy="2" rx="112" ry="9" fill="#5b7ba6" opacity=".3"/><circle cx="0" cy="-66" r="72" fill="#fff"/><circle cx="0" cy="-152" r="54" fill="#fff"/><path d="M-60-30a72 72 0 0 0 120 0a72 72 0 0 1-120 0z" fill="#d5e4f2"/><path d="M-46-160L-104-196M-88-186l-22 0M-94-190l-6-20" stroke="#7a5138" stroke-width="7" stroke-linecap="round" fill="none"/><path d="M46-160L104-196M88-186l22 0M94-190l6-20" stroke="#7a5138" stroke-width="7" stroke-linecap="round" fill="none"/>
  <circle cx="0" cy="-222" r="44" fill="#fff"/><path d="M-46-190q46 22 92 0l2 18q-48 20-96 0z" fill="#3f8f8a"/><path d="M26-176l22 44-20 6-16-46z" fill="#3f8f8a"/><circle cx="-15" cy="-232" r="5.500" fill="#23222c"/><circle cx="15" cy="-232" r="5.500" fill="#23222c"/><path d="M-3-224l40 9-39 7q-8-7-1-16z" fill="#f08a35"/><g class="sn-g"><path d="M-20-206q18 13 36 2" fill="none" stroke="#23222c" stroke-width="5" stroke-linecap="round" stroke-dasharray=".1 8.500"/></g><g class="sn-o"><ellipse cx="-6" cy="-200" rx="7" ry="8" fill="#23222c"/><path d="M-25-246l14-6M11-252l14 6" stroke="#23222c" stroke-width="4" stroke-linecap="round"/></g><circle cx="0" cy="-140" r="5" fill="#23222c"/><circle cx="0" cy="-116" r="5" fill="#23222c"/><circle cx="0" cy="-86" r="5" fill="#23222c"/></svg>`;
const house = (x, wall, roof, s = 1) => `<g transform="translate(${x} 372) scale(${s} 1)"><path d="M-130-150h260V10h-260z" fill="${wall}"/><path d="M-158-140L0-262l158 122z" fill="${roof}"/><path d="M-150-148L0-266l150 118q-20 14-34-2-14 16-30 0-14 14-30-2-16 16-34 0-14 14-30-2-14 16-32 0-14 14-26-2-16 14-30 0-12 14-22 4z" fill="var(--snow)"/><path d="M60-250h30v60l-30-24z" fill="${roof}"/><path d="M54-262h42v14h-42z" fill="var(--snow)"/><path d="M-96-110h70v60h-70zM36-110h70v60H36z" fill="var(--light)"/><path d="M-61-110v60M71-110v60M-96-80h70M36-80h70" stroke="${roof}" stroke-width="5"/><path d="M-20-70h40V10h-40z" fill="${roof}"/></g>`;
const tree = (x, s) => `<g transform="translate(${x} 384) scale(${s})">${[0, -40, -76].map((y, i) => `<path d="M${-54 + i * 11} ${y}L0 ${y - 72}l${54 - i * 11} 72z" fill="var(--tree)"/><path d="M-20 ${y - 45}L0 ${y - 72}l20 27q-10 10-20 0-10 10-20 0z" fill="var(--snow)"/>`).join('')}</g>`;
const BACK = `<path d="M-1300-60h2600v640h-2600z" fill="var(--sky)"/><path d="M-1300 330Q-900 250-500 320T300 300t1000 20v300h-2600z" fill="var(--far)"/>${tree(-1130, 1.1)}${tree(-880, 0.8)}${tree(-300, 0.8)}${tree(310, 0.9)}${tree(860, 1.1)}${tree(1120, 0.8)}${house(-590, '#e8b98a', '#8f4a3c')}${house(590, '#a9c4a8', '#3f5f78', -1)}
  <path d="M-1300 376q650-16 1300 0t1300 0v220h-2600z" fill="var(--snow)"/><path d="M-1300 470q650-20 1300-4t1300 0v120h-2600z" fill="var(--snow-2)"/>
  ${Array.from({ length: 46 }, (_, i) => `<circle class="sn-f" style="--i:${i}" cx="${-1290 + hash(i, 1) * 2580}" cy="0" r="${2 + hash(i, 2) * 2.6}" fill="#fff"/>`).join('')}`;
const ASK = '<b>Two hats, one head.</b> Nothing is overwritten. You choose.', SAYS = ['<b>The top hat.</b> Both gardens have the same snowman again.', '<b>The cooking pot.</b> Both gardens have the same snowman again.', '<b>Both.</b> One on its head, the other right beside it.'];

export const html = `<div class="sn">${stage(516, BACK, `${put('sn__a sn__a--l', 0, GROUND, 112, bot('opencode'))}${put('sn__a sn__a--r', 0, GROUND, 112, bot('cursor'))}${put('sn__man', 0, GROUND, 260, MAN)}${put('sn__hat', 0, CROWN, 124, HAT)}${put('sn__hat', 0, CROWN, 144, POT)}
    ${quote('sn__q', -196, 236, 'Cold head!', true)}${quote('sn__q', 196, 236, 'Cold head!')}`)}
  ${keys('Which one stays', ['The top hat', 'The cooking pot', 'Both'], 2)}${line(SAYS[2], [ASK, ...SAYS])}</div>`;

/** Seconds: they run, bonk, you are asked, somebody has chosen, again. */
const RUN = 0.85, CHOICE = 2.5, END = 5.4;
export function mount(host) {
  const el = host.querySelector('.sn'), [left, right] = el.querySelectorAll('.sn__a'), [hat, pot] = el.querySelectorAll('.sn__hat'), man = el.querySelector('.sn__man'), quotes = [...el.querySelectorAll('.sn__q')], buttons = [...el.querySelectorAll('.pa-k button')], text = el.querySelector('.pa-say > span');
  let since = STILL ? 9 : 0, pick = STILL ? 2 : 0, chosen = STILL ? 4 : null, hold = 0, last = -1;
  const show = () => { const now = chosen === null ? 3 : pick; if (now === last) return; last = now; press(buttons, now === 3 ? -1 : now); say(text, now === 3 ? ASK : SAYS[now]); };
  buttons.forEach((b, i) => { b.onclick = () => { pick = i; chosen = STILL ? 4 : Math.max(since, RUN + 0.2); since = chosen; hold = 3; show(); frame(0, 0); }; });
  function frame(t, dt) {
    if (!STILL) { since += dt; if (chosen === null && since > CHOICE) chosen = CHOICE; if (chosen !== null && since > chosen + (END - CHOICE) + hold) { since = 0; chosen = null; hold = 0; pick = (pick + 1) % 3; } } show();
    const v = since, come = ease(v / RUN), bonk = v > RUN && v < RUN + 0.5 ? Math.sin((v - RUN) * 40) * (1 - (v - RUN) / 0.5) : 0, w = chosen === null ? -1 : v - chosen, put1 = ease(w / 0.4), home = ease((w - 0.5) / 1.1), ask = v > RUN && w < 0; on(el, 'data-ask', ask && !STILL);
    const wait = Math.sin(t * 9) * (ask ? 3 : 0), far = 640, step = (v < RUN || (w > 0.5 && home < 1)) && !STILL ? Math.abs(Math.sin(t * 15)) * 11 : 0;
    // Who brought the one that isn't taken goes home with it.
    [[left, hat, -1, 0], [right, pot, 1, 1]].forEach(([who, what, s, n]) => {
      const taken = pick === n || pick === 2, x = s * lerp(lerp(far, 168, come), far, home), carry = [x - s * lerp(40, 100, come), GROUND - 236]; let hx = carry[0] + bonk * 7 * s, hy = lerp(carry[1], CROWN - 34, come) + wait * s, turn = s * (12 - 6 * come) + bonk * 9;
      if (w <= 0 && !STILL) on(what, 'data-down', false); else { on(what, 'data-down', taken ? put1 > 0.5 : false); const [tx, ty, ta] = pick === 2 ? (n ? [150, GROUND, 0] : [0, CROWN + 22, -6]) : [0, CROWN + (n ? 34 : 22), n ? 5 : -6]; if (taken) { hx = lerp(hx, tx, put1); hy = lerp(hy, ty, put1) - Math.sin(put1 * Math.PI) * 26; turn = lerp(turn, ta, put1); } else { hx = lerp(hx, x - s * 40, put1); hy -= step; } }
      at(who, `translate(${x.toFixed(1)}px, ${(-step).toFixed(1)}px) rotate(${(v < RUN && !STILL ? -s * 7 : home > 0 && home < 1 ? s * 6 : wait * 0.7).toFixed(1)}deg)`); on(who, 'data-up', !(taken && w > 0.2)); at(what, `translate(${hx.toFixed(1)}px, ${(hy - CROWN).toFixed(1)}px) rotate(${turn.toFixed(1)}deg)`);
    });
    at(man, `rotate(${(bonk * 1.6 + (w > 0 && w < 0.7 ? Math.sin(w * 18) * 2 * (1 - w / 0.7) : 0)).toFixed(2)}deg)`); quotes.forEach((q) => on(q, 'data-on', !STILL && v > 0.15 && v < 1.5));
  }
  show(); frame(0, 0); timeline({ el, frame });
}
