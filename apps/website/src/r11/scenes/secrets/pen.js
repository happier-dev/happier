// The pen at the bank. Everybody may write with it, as often as they like, and it is on a chain. An agent has signed, puts it behind its ear and
// walks off, and then the chain says no. The lady behind the counter doesn't even look up.
import { STILL, clamp, lerp, press, timeline } from '../scene.js';
import { actor, keys, line, n1, on, put, quote, rig, say, stage } from '../shared-access/parts.js';

const H = 440, FLOOR = 402, DESK = 262, ANCHOR = [70, DESK - 6], REACH = 470, BEADS = 38, LADY = { hair: 'bun', tint: 4, skin: 1, cloth: '#3f7f93', extra: 'glasses' };
const HALL = `<path d="M-1300 0h2600v${FLOOR - 34}h-2600z" fill="var(--wall)"/>${[-1130, -790, 690, 1030].map((x) => `<path d="M${x - 40} 44h80v${FLOOR - 78}h-80z" fill="var(--pillar)"/><path d="M${x - 22} 44v${FLOOR - 78}M${x} 44v${FLOOR - 78}M${x + 22} 44v${FLOOR - 78}" stroke="var(--flute)" stroke-width="5"/><path d="M${x - 58} 26h116v22h-116zM${x - 58} ${FLOOR - 52}h116v18h-116z" fill="var(--pillar)"/>`).join('')}<path d="M-1300 0h2600v26h-2600z" fill="var(--pillar)"/><path d="M-1300 ${FLOOR - 34}h2600v90h-2600z" fill="var(--floor)"/>${Array.from({ length: 27 }, (_, i) => `<path d="M${-1300 + i * 100} ${FLOOR - 34}l-30 90" stroke="var(--joint)" stroke-width="3"/>`).join('')}
  <g transform="translate(-560 128)"><circle r="46" fill="var(--pillar)"/><circle r="38" fill="#fff"/><path d="M0-24V0l16 9" stroke="#2b2622" stroke-width="5" stroke-linecap="round" fill="none"/></g><g transform="translate(470 100)"><path d="M-74-44h148v96h-148z" fill="var(--frame)"/><path d="M-64-34h128v76h-128z" fill="#d9b06a"/><path d="M-44 42v-34q0-20 20-20h48q20 0 20 20v34z" fill="#7a4a2c"/><circle cx="0" cy="-10" r="15" fill="#f0c19c"/></g>`;
const DESKS = `<path d="M-400 ${DESK}h620v20h-620z" fill="var(--top-wood)"/><path d="M-384 ${DESK + 20}h588v${FLOOR - DESK - 12}h-588z" fill="var(--wood)"/>${Array.from({ length: 5 }, (_, i) => `<path d="M${-362 + i * 114} ${DESK + 38}h88v72h-88z" fill="#000" opacity=".12"/>`).join('')}`;
const GLASS = `<path d="M-356 ${DESK}V92h260v${DESK - 92}z" fill="#cfe8f2" opacity=".2"/><path d="M-364 ${DESK}V84h276v${DESK - 84}" fill="none" stroke="var(--brass)" stroke-width="9"/><path d="M-268 ${DESK}v-26h84v26z" fill="var(--wall)"/>`;
const PAPER = `<g transform="translate(-10 ${DESK})"><path d="M-74-2l18-13h98l-12 13z" fill="#fffdf6"/><path class="pn-ink" pathLength="1" d="M-36-7q8-9 12-2t10-3 10 3 12-4 12 3 12-2" fill="none" stroke="#2b4f9a" stroke-width="3" stroke-linecap="round"/></g><g transform="translate(${ANCHOR[0]} ${ANCHOR[1]})"><path d="M-14 6L-8-10H8l6 16z" fill="var(--brass)"/></g>`;
const PEN = '<g class="pn-pen"><path d="M0 6V-34" stroke="#1c2f63" stroke-width="8" stroke-linecap="round"/><path d="M0 6l-3 8h6z" fill="#d9b06a"/><path d="M0-34v-7" stroke="#d9b06a" stroke-width="7" stroke-linecap="round"/></g>';
const PLANT = (x) => `<g transform="translate(${x} ${FLOOR - 4})"><path d="M-22 0l-6-40h56l-6 40z" fill="#c9603f"/><path d="M0-40c-40-16-46-62-38-88 26 20 38 50 38 88zm0 0c0-54 14-90 46-106 8 44-10 84-46 106zm0 0c-12-52-6-98 2-124 20 34 18 84-2 124z" fill="#4f9a62"/></g>`;
const SAYS = ['<b>Use it here, as often as you like.</b> The Action that needs the account gets it, the result comes back, and nobody holds the&nbsp;key.', '<b>It’s on a chain.</b> There is nothing to take along: what they were given is the use, not the&nbsp;key.'];

export const html = `<div class="pn" data-s="1">${stage(H, `${HALL}${PLANT(-700)}${PLANT(600)}${actor(LADY, { x: -226, y: 384, k: 1.04, legs: false, cls: 'pn-lady', l: [-30, -110], r: [24, -108] })}${GLASS}${DESKS}${PAPER}<g class="pn-chain" fill="var(--brass)">${Array.from({ length: BEADS }, (_, i) => `<circle r="3.800" cx="${n1(lerp(ANCHOR[0], 420, i / BEADS))}" cy="${n1(ANCHOR[1] + Math.sin(i / BEADS * Math.PI) * 60)}"/>`).join('')}</g>${actor('ben', { x: 330, y: FLOOR + 14, k: 1, cls: 'pn-ben', l: [-30, -100], r: [30, -100] })}${actor('claude', { x: 60, y: FLOOR + 22, k: 1.28, cls: 'pn-bot', held: PEN })}`,
  `${quote('pn-q1', -226, 140, 'It’s on a chain.', 'r')}${quote('pn-q2', 420, 206, 'Bye, then!')}${quote('pn-q3', 640, 170, 'I tried that, too.', 'r')}`)}
  ${keys('The pen', ['Sign here', 'Take it along'], 1)}${line(SAYS[1], SAYS)}</div>`;

const LAST = [2.5, 4.1];
export function mount(host) {
  const el = host.querySelector('.pn'), $ = (s) => el.querySelector(s), bot = rig($('.pn-bot'), 'claude'), lady = rig($('.pn-lady'), LADY), ben = rig($('.pn-ben'), 'ben'), pen = $('.pn-pen'), beads = [...$('.pn-chain').children], ink = $('.pn-ink'), buttons = [...el.querySelectorAll('.sa-k button')], text = $('.sa-say > span'), q = [1, 2, 3].map((i) => $(`.pn-q${i}`));
  let s = 1, v = STILL ? 1.9 : 0, hold = 0;
  const go = (k, mine) => { s = k; v = STILL ? [1.4, 1.9][k] : 0; hold = mine ? 2 : 0; press(buttons, k); say(text, SAYS[k]); };
  buttons.forEach((b, k) => { b.onclick = () => { go(k, true); if (STILL) frame(0, 0); }; });
  function frame(t, dt) {
    if (!STILL) { v += dt; if (v > LAST[s] + hold) go(1 - s); }
    const K = 1.28, HOME = 56, END = ANCHOR[0] + REACH - 40; let x = HOME, y = FLOOR + 22, turn = Math.sin(t * 2) * 1.5, r = [-28, -92], l = [-36, -24], tilt = 24;
    if (s === 0) { const w = clamp(v / 2.1); r = [-34 + w * 46 + Math.sin(v * 26) * 3, -104 + Math.sin(v * 31) * 3]; if (v > 2.1) r = [12, -108]; }
    else {
      // Off with it; the chain is taut; and back he comes, on his seat.
      const out = clamp((v - 0.1) / 1.15), back = clamp((v - 1.42) / 0.4), jerk = v > 1.25 && v < 1.42;
      x = lerp(HOME, END - 40, out * out * (3 - 2 * out)); y -= out > 0 && out < 1 ? Math.abs(Math.sin(v * 17)) * 12 : 0; turn = out < 1 ? 5 : jerk ? -26 : 0; r = [out < 0.12 ? 0 : -34, -118]; l = [-40 + Math.sin(v * 17) * 12, -30]; tilt = -58;
      if (back > 0) { x = lerp(END - 40, 190, 1 - (1 - back) ** 2); y -= Math.sin(back * Math.PI) * 74; turn = -30 * Math.sin(back * Math.PI) - (back === 1 ? 0 : 6); r = [-30 + back * 20, -120]; l = [-44, -112]; if (back === 1) { l = [-36, -60]; r = [30, -96]; tilt = 20 + Math.sin(t * 3) * 6; turn = Math.sin(t * 2.4) * 3; } }
      if (STILL) { x = 190; y = FLOOR + 22; }
    }
    bot.pose({ x, y, k: K, turn, r, l }); put(pen, `rotate(${tilt})`);
    const a = turn * Math.PI / 180, c = tilt * Math.PI / 180, ex = r[0] + 38 * Math.sin(c), ey = r[1] - 38 * Math.cos(c); const px = x + (ex * Math.cos(a) - ey * Math.sin(a)) * K, py = y + (ex * Math.sin(a) + ey * Math.cos(a)) * K;
    const dx = px - ANCHOR[0], dist = Math.hypot(dx, py - ANCHOR[1]), sag = Math.sqrt(Math.max(0, REACH * REACH - dist * dist)) * 0.36, hum = s === 1 && v > 1.2 && v < 1.6 ? Math.sin(v * 90) * 7 : 0, deep = Math.min(sag, 108);
    beads.forEach((b, i) => { const u = i / (BEADS - 1); b.setAttribute('cx', n1(lerp(ANCHOR[0], px, u))); b.setAttribute('cy', n1(Math.min(FLOOR + 18, lerp(ANCHOR[1], py, u) + Math.sin(u * Math.PI) * (deep + hum)))); });
    ink.style.strokeDasharray = 1; ink.style.strokeDashoffset = s === 0 ? 1 - clamp(v / 2.1) : 0;
    lady.pose({ x: -226, y: 384, k: 1.04, turn: Math.sin(t * 1.3), l: [-24 + Math.sin(t * 6) * 8, -110], r: [20, -106 + Math.sin(t * 11) * 4] }); ben.pose({ x: 640, y: FLOOR + 14, k: 1, turn: Math.sin(t * 1.4) * 1.5 + (s === 1 && v > 1.4 && v < 2 ? 5 : 0), l: [26, -112], r: [-26, -100] });
    on(q[0], 'data-on', s === 1 && v > 1.5 && v < 3.6 + hold); on(q[1], 'data-on', s === 1 && !STILL && v > 0.15 && v < 1.15); on(q[2], 'data-on', s === 1 && v > 2.3 && v < 4 + hold); q[1].style.setProperty('--x', n1(x));
  }
  go(s); frame(0, 0); timeline({ el, frame });
}
