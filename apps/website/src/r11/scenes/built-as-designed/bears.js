// The three bears, and their beds are the three screens. The page is the bedspread, and it is the same one. For the big bear it is too wide, the middle
// one lies under a headline that falls out of bed, the small one has half a button, and the rest of his page is still rolled up at the foot. An agent
// tucks each of them in. In their sleep they turn over, and it begins again.
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { keys, line, on, put, quote, robot, say, stage, T } from './parts.js';

const G = 'Georgia, serif', INK = '#3a2418', RED = '#8c3b22', SAND = '#f0c98b', SOFT = '#dccdb4';
const loaf = (x, y, k, sx = 1) => `<g transform="translate(${x} ${y}) scale(${k * sx} ${k})"><path d="M-92 40c-22-44 2-104 92-104s114 60 92 104c-6 14-178 14-184 0z" fill="#b8713a"/><path d="M-82 32c-14-38 8-86 82-86s96 48 82 86" fill="#d18d4e"/><path d="M-46-34q18 10 14 34M-6-44q20 14 16 42M36-38q18 14 14 36" fill="none" stroke="#f4dcb4" stroke-width="8" stroke-linecap="round"/></g>`;
const text = (x, y, ws) => ws.map((w, i) => `<path d="M${x} ${y + i * 13}h${w}" stroke="${SOFT}" stroke-width="6" stroke-linecap="round"/>`).join('');
const button = (x, y, w) => `<rect x="${x}" y="${y}" width="${w}" height="34" rx="17" fill="${RED}"/>${T(x + w / 2, y + 22, 'Order', { size: 14, weight: 600, at: 'middle', fill: '#fff' })}`;
const h1 = (x, y, t, size) => T(x, y, t, { size, weight: 700, font: G, fill: INK });
/** Three bedspreads: [width, height, not looked at, looked at]. */
const PAGES = [
  [430, 236, `<path d="M0 46h430v92H0z" fill="${SAND}"/>${loaf(215, 96, 0.62, 3)}${h1(18, 32, 'The Sunday loaf', 21)}${text(18, 164, [390])}${button(18, 188, 84)}`,
    `${h1(18, 32, 'Rye &amp; Co.', 19)}<path d="M18 50h190v168H18z" fill="${SAND}"/>${loaf(113, 140, 0.84)}${h1(230, 84, 'The Sunday', 29)}${h1(230, 116, 'loaf', 29)}${text(230, 142, [174, 150])}${button(230, 176, 130)}`],
  [262, 236, `<path d="M14 50h142v160H14z" fill="${SAND}"/>${loaf(86, 132, 0.64)}${h1(134, 88, 'The Sunday loaf', 27)}${text(170, 114, [120, 110])}${button(170, 148, 130)}`,
    `${h1(14, 30, 'Rye &amp; Co.', 17)}<path d="M14 44h234v82H14z" fill="${SAND}"/>${loaf(131, 88, 0.52)}${h1(14, 158, 'The Sunday loaf', 26)}${text(14, 178, [200])}${button(14, 192, 234)}`],
  [150, 214, `${h1(12, 28, 'Rye &amp; Co.', 15)}<path d="M12 40h240v74H12z" fill="${SAND}"/>${loaf(132, 82, 0.5)}${h1(12, 140, 'The Sunday loaf', 23)}${text(12, 158, [210])}${button(66, 172, 150)}`,
    `${h1(12, 28, 'Rye &amp; Co.', 15)}<path d="M12 40h126v74H12z" fill="${SAND}"/>${loaf(75, 80, 0.4)}${h1(12, 136, 'The Sunday', 21)}${h1(12, 158, 'loaf', 21)}${button(12, 171, 126)}`],
];
const FOOT = `<path d="M0 0h150v86H0z" fill="#fff8ec"/><path d="M12 10h126v30H12z" fill="#e7ecd6"/>${text(12, 54, [118])}${T(12, 77, 'Open until 6', { size: 13, weight: 600, fill: INK })}`;
const bear = (s, c, d) => `<g transform="scale(${s})"><circle cx="-38" cy="-58" r="18" fill="${c}"/><circle cx="38" cy="-58" r="18" fill="${c}"/><circle cx="-38" cy="-58" r="9" fill="${d}"/><circle cx="38" cy="-58" r="9" fill="${d}"/><path d="M-54-14c0-68 108-68 108 0 0 60-108 60-108 0z" fill="${c}"/><ellipse cx="0" cy="8" rx="26" ry="19" fill="#ecd2ab"/><ellipse cx="0" cy="-3" rx="9" ry="6.500" fill="#2b1a12"/>
  <g class="be-up"><circle cx="-21" cy="-20" r="9" fill="#fff"/><circle cx="21" cy="-20" r="9" fill="#fff"/><circle cx="-20" cy="-17" r="4.500" fill="#2b1a12"/><circle cx="20" cy="-17" r="4.500" fill="#2b1a12"/><path d="M-34-36l22 7M34-36l-22 7" stroke="#2b1a12" stroke-width="5" stroke-linecap="round"/><path d="M-10 18q10-9 20 0" fill="none" stroke="#2b1a12" stroke-width="3.500" stroke-linecap="round"/></g>
  <g class="be-zz"><path d="M-30-18q9 8 18 0M12-18q9 8 18 0" fill="none" stroke="#2b1a12" stroke-width="4" stroke-linecap="round"/><path d="M-9 13q9 8 18 0" fill="none" stroke="#2b1a12" stroke-width="3.500" stroke-linecap="round"/></g></g>`;
const BEARS = [{ x: -330, w: 456, s: 1, c: '#7a4d2f', d: '#5c3821', by: 'claude', says: 'Too wide.', now: '<b>Desktop, 1440.</b> The picture stands beside the words again.' }, { x: 128, w: 288, s: 0.84, c: '#a8713f', d: '#80522b', by: 'codex', says: 'Mine falls out!', now: '<b>Tablet, 834.</b> The headline fits into the page.' }, { x: 440, w: 174, s: 0.66, c: '#c99a5e', d: '#a37640', by: 'antigravity', says: 'I’ve got half a button.', now: '<b>Mobile, 390.</b> A whole button. And below it the rest of the page, down to the last line.' }];
const TOP = 176;
/** A bed seen from the foot: headboard, pillow, the bear, and the page over him. */
const bed = (b, i) => { const [w, h, bad, good] = PAGES[i], m = b.w / 2, P = 112 * b.s; return `<g transform="translate(${b.x} ${TOP})"><g class="be-b" data-b="${i}"><path d="M${-m - 12} ${h + 26}V-70q0-20 ${20 + m * 0.2}-26 ${m - 8 - m * 0.2}-34 ${m * 2 - 16 - m * 0.4} 0Q${m + 12}-90 ${m + 12}-70V${h + 26}z" fill="var(--wood)"/><path d="M${-m} -4h${m * 2}v${h + 22}h${-m * 2}z" fill="#f4eee2"/><path d="M${-P}-64q${P}-18 ${P * 2} 0 12 34 0 68-${P} 14-${P * 2} 0-12-34 0-68z" fill="#fff"/><g class="be-h">${`<g transform="translate(0 -12)">${bear(b.s, b.c, b.d)}</g>`}</g>
  <g class="be-p"><svg class="be-bad" x="${-w / 2}" y="22" width="${w + (i ? 90 : 0)}" height="${h}" viewBox="0 0 ${w + (i ? 90 : 0)} ${h}">${i ? `<path d="M0 0h${w}v${h}H0z" fill="#fff8ec"/><clipPath id="be-c${i}"><path d="M0 0h${i === 1 ? w + 90 : w}v${h}H0z"/></clipPath><g clip-path="url(#be-c${i})">${bad}</g>` : `<path d="M0 0h${w}v${h}H0z" fill="#fff8ec"/>${bad}`}</svg><svg class="be-good" x="${-w / 2}" y="22" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="M0 0h${w}v${h}H0z" fill="#fff8ec"/>${good}</svg><path d="M${-w / 2} 22h${w}v7h${-w}z" fill="#e8dcc6"/></g>
  ${i === 2 ? `<g transform="translate(-75 ${h + 20})"><g class="be-foot">${FOOT}</g><g class="be-roll"><rect x="-5" y="-10" width="160" height="26" rx="13" fill="#e8dcc6"/><path d="M-1 3h152" stroke="#cdbfa6" stroke-width="3"/><circle cx="152" cy="3" r="8" fill="#cdbfa6"/></g></g>` : ''}
  <path d="M${-m - 12} ${h + 14}h${m * 2 + 24}v24h${-m * 2 - 24}z" fill="var(--wood-2)"${i === 2 ? ' class="be-end"' : ''}/><path d="M${-m - 4} ${h + 38}v22M${m + 4} ${h + 38}v22" stroke="var(--wood-2)" stroke-width="16"/></g></g>`; };
const WINDOW = (x) => `<g transform="translate(${x} 40)"><path d="M0 0h150v170H0z" fill="var(--frame)"/><path d="M10 10h60v70H10zM80 10h60v70H80zM10 90h60v70H10zM80 90h60v70H80z" fill="var(--night)"/><g fill="#fff3cf"><circle cx="30" cy="40" r="2.500"/><circle cx="56" cy="62" r="2"/><circle cx="104" cy="120" r="2.500"/><circle cx="50" cy="126" r="2"/></g><path d="M116 28a20 20 0 1 0 14 34 17 17 0 0 1-14-34z" fill="#fff3cf"/></g>`;
const LAMP = (x) => `<g transform="translate(${x} 0)"><ellipse cx="0" cy="452" rx="58" ry="10" fill="var(--rug)"/><path d="M0 450V250" stroke="var(--wood-2)" stroke-width="9"/><path d="M-46 252l22-66h48l22 66z" fill="#f3cf87"/></g>`;
const CHAIR = (x, k) => `<g transform="translate(${x} 456) scale(${k})" fill="none" stroke="var(--wood-2)" stroke-width="13" stroke-linecap="round"><path d="M-44 0v-170M44 0v-90M-44-90h88M-44-166h0M-44-150h-0"/><path d="M-44-130h20M-44-160q16-10 26 0v64" /></g>`;
const BACK = `<path d="M-1300-40h2600v440h-2600z" fill="var(--wall)"/>${Array.from({ length: 27 }, (_, i) => `<path d="M${-1300 + i * 100}-40v440" stroke="var(--wall-2)" stroke-width="3"/>`).join('')}<path d="M-1300 392h2600v128h-2600z" fill="var(--floor)"/><path d="M-1300 384h2600v12h-2600z" fill="var(--wall-2)"/><path d="M-1300 432h2600M-1300 474h2600" stroke="var(--floor-2)" stroke-width="3"/>${WINDOW(-860)}${WINDOW(700)}${WINDOW(-1200)}${WINDOW(1060)}${LAMP(-640)}${LAMP(980)}${CHAIR(-1000, 1.25)}${CHAIR(660, 0.7)}${CHAIR(1140, 1)}<ellipse cx="60" cy="482" rx="640" ry="26" fill="var(--rug)"/>${BEARS.map(bed).join('')}`;
const NONE = '<b>One page, three beds.</b> Nobody has looked at it in there.';
const LATE = '<b>They turned over.</b> And every page has slipped again.';

export const html = `<div class="be" data-0 data-1 data-2>${stage(500, BACK, `${BEARS.map((b, i) => put(`be__r be__r--${i}`, [-58, 313, 578][i], 480, 92, robot(b.by))).join('')}${BEARS.map((b, i) => quote(`be__q be__q--${i}`, b.x + 24, [66, 80, 98][i], b.says)).join('')}<p class="be__z be__z--0" aria-hidden="true">Zzz</p><p class="be__z be__z--1" aria-hidden="true">Zzz</p><p class="be__z be__z--2" aria-hidden="true">Zzz</p>`)}
  ${keys('Whose page', ['Desktop', 'Tablet', 'Mobile'], 2)}${line(BEARS[2].now, [...BEARS.map((b) => b.now), NONE, LATE])}</div>`;

/** Seconds: how long an agent shakes a bedspread, and how long all three sleep. */
const SHAKE = 0.75, EACH = 1.9, SLEEP = 3.4;
export function mount(host) {
  const el = host.querySelector('.be'), text = el.querySelector('.bd-say > span'), buttons = [...el.querySelectorAll('.bd-k button')], beds = [...el.querySelectorAll('.be-b')].map((b) => ({ b, page: b.querySelector('.be-p'), head: b.querySelector('.be-h') })), men = [0, 1, 2].map((i) => el.querySelector(`.be__r--${i}`)), quotes = [0, 1, 2].map((i) => el.querySelector(`.be__q--${i}`)), world = el.querySelector('.bd-w');
  let k = STILL ? 2 : 0, since = 0, hold = 0; const good = STILL ? [1, 1, 1] : [0, 0, 0];
  const see = () => good.forEach((g, i) => on(el, `data-${i}`, !!g)); const cam = (i) => world.style.setProperty('--go', [330, -128, -420][i]);
  const go = (i) => { k = i; since = 0; press(buttons, i); cam(i); if (STILL) { good[i] = 1; say(text, BEARS[i].now); see(); } };
  const slip = () => { good.fill(0); see(); say(text, LATE); };
  buttons.forEach((b, i) => { b.onclick = () => { if (good[i] && !STILL) { good[i] = 0; see(); } hold = 5; go(i); }; });
  see(); cam(k); if (!STILL) { press(buttons, 0); say(text, NONE); }
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt; const v = since, shaking = k < 3 && v > 0.45 && v < 0.45 + SHAKE;
    if (k < 3 && v > 0.45 + SHAKE * 0.55 && !good[k]) { good[k] = 1; see(); say(text, BEARS[k].now); }
    if (k < 3 && v > EACH + (k === 2 ? 1 : 0) + hold) { hold = 0; const next = good.findIndex((g) => !g); if (next < 0) { k = 3; since = 0; } else go(next); }
    if (k === 3 && v > SLEEP) { slip(); go(0); }
    const roll = k === 3 && v > SLEEP - 0.6 ? Math.sin((v - SLEEP + 0.6) / 0.6 * Math.PI) : 0;
    beds.forEach((x, i) => { const s = shaking && i === k ? Math.sin(((v - 0.45) / SHAKE) * Math.PI) : 0; x.page.setAttribute('transform', `translate(${(roll * 16).toFixed(1)} ${(-s * 34).toFixed(1)}) scale(1 ${(1 + s * 0.1).toFixed(3)}) skewX(${(Math.sin(t * 24) * s * 3 + roll * 6).toFixed(2)})`); x.head.setAttribute('transform', `rotate(${(roll * 12 + (good[i] ? Math.sin(t * 1.4 + i) * 1.6 : Math.sin(t * 5 + i) * 1.5)).toFixed(2)}) translate(0 ${(Math.sin(t * 1.4 + i) * 1.5).toFixed(2)})`); });
    men.forEach((m, i) => { const me = i === k && v < 0.45 + SHAKE + 0.15; m.style.transform = me ? `translateY(${(-Math.abs(Math.sin(t * 13)) * 16).toFixed(1)}px) rotate(-8deg)` : `rotate(${(Math.sin(t * 1.4 + i) * 1.6).toFixed(1)}deg)`; });
    quotes.forEach((q, i) => on(q, 'data-on', !good[i] && (i === k ? v < 0.9 : false))); el.style.setProperty('--roll', clamp(ease(roll)));
  } });
}
