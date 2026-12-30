// An orchestra as wide as the hall, and whoever can play anything plays it: violins, a tuba, a vacuum cleaner, a watering can. Then all of them stop
// and look at you. You have the triangle, and it is one note. It is the one that was missing.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, outExpo, set, timeline } from '../../scenes/scene.js';
import { arm, figure } from './crew/parts.js';

const CUTS = ['long', 'bob', 'bun', 'short', 'curls', 'swoop', 'bald', 'beanie'], SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'], HAIR = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a', '#b9b3ad'], COAT = ['#2b3358', '#f0e6d6', '#c9793f', '#2f7f78', '#5a4a94', '#d9a441'];
const HEADS = CUTS.map((hair) => `<symbol id="orc-${hair}" viewBox="-60 -236 120 240" overflow="visible">${figure({ hair, tint: 0, skin: 0, cloth: 'var(--c)' }, { legs: false }).replaceAll('#3b2a20', 'var(--k)').replaceAll('#f3cfb3', 'var(--s)')}</symbol>`).join('');
/** What somebody plays, held in front of them; `m` moves with the music. */
const PLAYS = {
  violin: '<g transform="translate(-16 -112) rotate(-28)"><path d="M-34 0q0-17 17-15 8 5 16 0 16-2 16 15t-16 15q-8-5-16 0-17 2-17-15z" fill="#a8562a"/><path d="M12-3h42v6H12z" fill="#2b1a12"/></g><g class="m"><path d="M-54-88L26-142" stroke="#f4e6cf" stroke-width="4" stroke-linecap="round"/><circle cx="26" cy="-142" r="8" fill="var(--s)"/></g>',
  tuba: '<path d="M-6-46q-36 0-36-32v-60" fill="none" stroke="#e8b83c" stroke-width="17"/><path d="M-6-46q34 0 34-28t-24-26" fill="none" stroke="#e8b83c" stroke-width="12"/><g class="m"><path d="M-84-196h84q-10 42-34 66h-16q-24-24-34-66z" fill="#f2c84e"/><ellipse cx="-42" cy="-196" rx="42" ry="10" fill="#b98618"/></g>',
  vacuum: '<path d="M-60-176q-10 80 40 84" fill="none" stroke="#5a6078" stroke-width="11"/><g class="m"><path d="M-84-190h44l-8 24h-28z" fill="#e8453c"/></g><path d="M-34-104h72q14 0 14 18v24h-100v-24q0-18 14-18z" fill="#e8453c"/><circle cx="-24" cy="-58" r="13" fill="#23262f"/><circle cx="34" cy="-58" r="13" fill="#23262f"/>',
  can: '<path d="M-26-112h52v54h-52z" fill="#5cb0a2"/><path d="M26-104q30 4 26 30-6 14-26 10" fill="none" stroke="#5cb0a2" stroke-width="8"/><path d="M-26-76l-42-44" stroke="#5cb0a2" stroke-width="12"/><g class="m"><path d="M-88-132l30-10 4 28z" fill="#8fd6c9"/></g>',
  lids: '<g class="m"><ellipse cx="-26" cy="-104" rx="12" ry="34" fill="#cfd6e2"/><path d="M-40-110h-10v12h10z" fill="#23262f"/></g><g class="m m2"><ellipse cx="26" cy="-104" rx="12" ry="34" fill="#e4e9f1"/><path d="M40-110h10v12h-10z" fill="#23262f"/></g>',
  flute: '<g class="m"><path d="M-10-166l84 24" stroke="#dfe5ee" stroke-width="8" stroke-linecap="round"/><path d="M20-160l6 8M36-155l6 8M52-150l6 8" stroke="#8d96a8" stroke-width="4"/></g>',
  cello: '<path d="M-2-92q-34 0-28 36-14 40 28 40t28-40q6-36-28-36z" fill="#b5652f"/><path d="M-5-190h7v110h-7z" fill="#2b1a12"/><g class="m"><path d="M-60-58h110" stroke="#f4e6cf" stroke-width="4" stroke-linecap="round"/><circle cx="50" cy="-58" r="8" fill="var(--s)"/></g>',
  spoons: '<g class="m"><path d="M-34-96l26-38" stroke="#dfe5ee" stroke-width="6" stroke-linecap="round"/><ellipse cx="-4" cy="-140" rx="9" ry="13" transform="rotate(35 -4 -140)" fill="#dfe5ee"/></g><g class="m m2"><path d="M34-96L14-128" stroke="#dfe5ee" stroke-width="6" stroke-linecap="round"/><ellipse cx="10" cy="-134" rx="9" ry="13" transform="rotate(-35 10 -134)" fill="#dfe5ee"/></g>',
};
/** Three rows, the last one up on its step: [y, size, how far apart, what is played]. */
const ROWS = [[300, 0.72, 122, ['tuba', 'lids', 'tuba', 'flute', 'vacuum', 'tuba', 'can']], [388, 0.88, 142, ['flute', 'spoons', 'cello', 'can', 'flute', 'lids']], [492, 1.06, 168, ['violin', 'cello', 'violin', 'vacuum', 'violin', 'spoons']]];
const player = (x, n, play, r) => `<g class="orc__p" transform="translate(${x.toFixed(0)} 0)" style="--s:${SKIN[(n * 7 + 2) % 6]};--k:${HAIR[(n * 5 + (n >> 2)) % 6]};--c:${COAT[(n * 5 + r) % 6]};--i:${(hash(n, 3) * 6).toFixed(1)};--eye:${x > 0 ? -3.4 : 3.4}px"><use href="#orc-${CUTS[(n * 3 + (n >> 3)) % 8]}" x="-60" y="-236" width="120" height="240"/>${PLAYS[play]}</g>`;
const ORCHESTRA = ROWS.map(([y, k, gap, plays], r) => { const n = Math.ceil(1060 / gap), all = []; for (let i = -n; i <= n; i++) { const x = i * gap + (r === 1 ? gap / 2 : 0); if (r === 2 && Math.abs(x) < 150) continue; all.push(player(x / k, (i + n) * 3 + r * 17, plays[(i + n) % plays.length], r)); } return `<g transform="translate(0 ${y}) scale(${k})">${all.join('')}</g><path d="M-1300 ${y - 4}h2600v${r === 2 ? 130 : 110}h-2600z" fill="var(--step${r})"/><path d="M-1300 ${y - 4}h2600v7h-2600z" fill="var(--edge)"/>`; }).join('');
const YOU = { hair: 'swoop', tint: 2, skin: 4, cloth: '#ffd34d' };
const TRIANGLE = '<g class="orc__tri"><path d="M0 0v18" stroke="#f4e6cf" stroke-width="3"/><path d="M12 76H-34L0 18l30 52" fill="none" stroke="#e9eef6" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></g>';
const HALL = `<path d="M-1300-200h2600v820h-2600z" fill="var(--wall)"/>${Array.from({ length: 27 }, (_, i) => `<path d="M${-1300 + i * 100}-200q34 260 0 520h50q34-260 0-520z" fill="var(--fold)"/>`).join('')}`;
const LINES = ['Everybody plays. One note is still missing.', 'Your turn.', 'Ding. That was the one.'];

export const html = ({ id, more }) => `${head({ id, more, h2: 'One note is missing.<br>You&nbsp;have&nbsp;it.', p: 'First-time builders, engineers, designers, planners and people who do it for fun: bring the one thing you made, and take what somebody else is good&nbsp;at.' })}
  <div class="orc"><svg viewBox="-1000 0 2000 560" aria-hidden="true"><defs>${HEADS}</defs>${HALL}<g class="orc__all">${ORCHESTRA}</g><path class="orc__dim" d="M-1300-700h2600v1320h-2600z" fill="#12061a"/><path class="orc__light" d="M-40-700H40L190 552h-380z" fill="#fff3c4"/><ellipse class="orc__light" cy="550" rx="190" ry="26" fill="#fff3c4"/>
    <g class="orc__rings" fill="none" stroke="#ffe27a" stroke-width="7"><circle/><circle/><circle/></g><g class="orc__notes" fill="#ffe27a">${Array.from({ length: 9 }, () => '<path d="M-8 6a8 6 0 1 1 4-5v-30l20-5v25a8 6 0 1 1-4-5v-14l-12 3v26a8 6 0 0 1-8 5z"/>').join('')}</g><g class="orc__flowers">${Array.from({ length: 12 }, (_, i) => `<g><path d="M0 0v26" stroke="#5cb06a" stroke-width="4"/><circle r="10" fill="${['#ff7f9c', '#ffd34d', '#fff6e6'][i % 3]}"/><circle r="4" fill="#a8562a"/></g>`).join('')}</g>
    <g class="orc__you" transform="translate(0 556) scale(1.44)">${figure(YOU)}${[-1, 1].map((s) => `<path class="orc__arm" fill="none" stroke="#ffd34d" stroke-width="15" stroke-linecap="round" d="${arm(28 * s, -130, 40 * s, -66, 80, s)}"/>`).join('')}<g class="orc__hold">${TRIANGLE}<circle r="8.500" fill="#f0c19c"/></g><g class="orc__stick"><path d="M0 0L-30-24" stroke="#e9eef6" stroke-width="6" stroke-linecap="round"/><circle r="8.500" fill="#f0c19c"/></g></g></svg>
    <p class="orc__q orc__q--1">Psst. Now you.</p><p class="orc__q orc__q--2">Bravo!</p></div>
  <div class="orc__do"><button type="button" class="act">Play your note</button><p><span aria-live="polite">${LINES[2]}</span></p></div>`;

/** Seconds: they play, all of them stop and look, somebody whispers, ding, they are beside themselves, and play on. */
const T = { hush: 1.6, psst: 2.1, lift: 2.6, ding: 3, end: 6.8 };
export function mount(el) {
  const box = el.querySelector('.orc'), all = box.querySelector('.orc__all'), you = box.querySelector('.orc__you'), [la, ra] = box.querySelectorAll('.orc__arm'), hold = box.querySelector('.orc__hold'), tri = box.querySelector('.orc__tri'), stick = box.querySelector('.orc__stick'), dim = box.querySelector('.orc__dim'), lights = [...box.querySelectorAll('.orc__light')], rings = [...box.querySelectorAll('.orc__rings circle')], notes = [...box.querySelector('.orc__notes').children], flowers = [...box.querySelector('.orc__flowers').children], [q1, q2] = box.querySelectorAll('.orc__q'), text = el.querySelector('.orc__do span'), n = (v) => v.toFixed(1);
  let now = STILL ? T.ding + 0.35 : 0.2, soft = STILL ? 1 : 0; const flag = (node, name, yes) => { if (node.hasAttribute(name) !== yes) node.toggleAttribute(name, yes); };
  const scene = timeline({ el: box, frame(t, dt) {
    now += dt; if (now > T.end) now = 0;
    const hush = now > T.hush && now < T.ding + 0.25, u = now - T.ding, glad = u > 0.25 && now < T.end - 0.8; soft += ((now > T.hush && now < T.ding + 0.9 ? 1 : 0) - soft) * clamp(dt * 9); if (STILL) soft = 0.55;
    flag(box, 'data-hush', hush); flag(box, 'data-glad', glad); dim.style.opacity = (soft * 0.6).toFixed(2); lights.forEach((l) => { l.style.opacity = (soft * 0.3).toFixed(2); });
    const up = ease((now - T.lift) / 0.22) * (1 - ease((u - 1.7) / 0.4)), hit = Math.exp(-Math.abs(u) * 14), hop = glad ? Math.abs(Math.sin(u * 5.4)) * 16 * clamp(2.6 - u) : 0, L = [-52 - up * 8, -118 - up * 66], R = [44 - up * 30 - hit * 22, -92 - up * 48 + hit * 6];
    // The triangle is in the hand on the left, the little stick in the other one.
    la.setAttribute('d', arm(-28, -130, L[0], L[1], 80, -1)); ra.setAttribute('d', arm(28, -130, R[0], R[1], 80, 1)); hold.setAttribute('transform', `translate(${n(L[0])} ${n(L[1])})`); tri.setAttribute('transform', `rotate(${n(Math.sin(t * 2) * 5 + (u > 0 ? Math.exp(-u * 2.4) * Math.sin(u * 30) * 16 : 0))})`); stick.setAttribute('transform', `translate(${n(R[0])} ${n(R[1])})`);
    you.setAttribute('transform', `translate(${n(hush && u < -0.6 ? Math.sin(t * 24) * 1.4 : 0)} ${n(556 - hop)}) scale(1.44)`);
    rings.forEach((r, i) => { const k = clamp((u - i * 0.16) / 1.1); r.setAttribute('cx', n(L[0] * 1.44)); r.setAttribute('cy', n(556 + (L[1] + 50) * 1.44)); r.setAttribute('r', n(20 + outExpo(k) * (200 + i * 90))); r.style.opacity = u > i * 0.16 ? (1 - k).toFixed(2) : 0; });
    notes.forEach((g, i) => { const k = (t * 0.42 + i / 9) % 1, x = (hash(i, 2) - 0.5) * 1500; g.style.opacity = STILL || hush ? 0 : ((1 - k) * Math.min(1, k * 6)).toFixed(2); g.setAttribute('transform', `translate(${n(x + Math.sin(k * 9 + i) * 26)} ${n(250 - k * 120)}) scale(1.2)`); });
    flowers.forEach((g, i) => { const k = clamp((u - 0.5 - hash(i, 7) * 0.9) / 0.9), x = (hash(i, 4) - 0.5) * 760; g.style.opacity = k > 0 && now < T.end - 0.2 && !STILL ? 1 : 0; g.setAttribute('transform', `translate(${n(x * (0.7 + 0.3 * k) + (x > 0 ? 1 : -1) * 90)} ${n(150 + k * 366 - Math.sin(k * Math.PI) * 190)}) rotate(${n(k * 420 + i * 30)})`); });
    flag(q1, 'data-on', now > T.psst && u < 0); flag(q2, 'data-on', glad && u > 0.4); set(text, LINES[u > 0 ? 2 : now > T.hush ? 1 : 0]);
  } });
  el.querySelector('.orc__do button').onclick = () => { now = STILL ? T.ding + 0.35 : T.lift; soft = Math.max(soft, 0.7); scene.redraw(); };
}
