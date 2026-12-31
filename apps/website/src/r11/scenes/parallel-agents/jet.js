// Everybody has a laptop that sounds like this. Two hundred agents start their tests on it, the fan does what it can, and the laptop leaves the desk with
// everybody who found a place on it and a few who hang on to each other. Then the same test runs go to the two computers at the ends of the desk. It lands,
// two hundred agents stand still, and somebody hears the clock.
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { SYMBOLS, TEN, at, bot, keys, kind, line, many, on, put, quote, say, stage } from './parts.js';

const DESK = 492;
/** The laptop is 400 wide. On its lid they stand on each other's shoulders, on the keys there is room for six. */
const PILE = [9, 8, 7, 5].flatMap((n, row) => Array.from({ length: n }, (_, i) => [(i - (n - 1) / 2) * 41, DESK - 213 - row * 37, 40, kind(row * 11 + i)]));
const KEYS = [-150, -90, -30, 30, 90, 150].map((x, i) => [x, DESK - 4, 50, TEN[i + 3]]);
/** The rest stands on the desk, four rows from edge to edge, the first ones in front. */
const ROWS = [3, 2, 1, 0].map((row) => Array.from({ length: 54 }, (_, i) => [(i - 26.5) * 48 + (row % 2 ? 24 : 0), DESK + 4 - row * 25, 46, kind(row * 13 + i)]));
/** Who holds on to whom, below the laptop: from each corner six, one under the other. */
const HANG = 6, SIDES = [-1, 1];
/** Where the test runs start, over somebody's head, near ones first. */
const RUNS = Array.from({ length: 54 }, (_, i) => { const far = i < 14 ? 40 + i * 12 : 210 + (i - 14) * 19; return [(i % 2 ? 1 : -1) * far, i < 14 ? 262 + (i % 3) * 46 : 74 + (i % 4) * 25]; });
const SAYS = ['<b>Two hundred agents, one laptop.</b> The fan does what it can.', '<b>The same two hundred.</b> Their tests run on other computers, and you can hear the clock.'];

const frame = (x, y, w, h, c, art) => `<g class="jt-f" style="--o:${x}px ${y}px"><path d="M${x} ${y}L${x - w * 0.3} ${y + 20}M${x} ${y}L${x + w * 0.3} ${y + 20}" stroke="var(--line)" stroke-width="2"/><g transform="translate(${x - w / 2} ${y + 18})"><rect width="${w}" height="${h}" rx="4" fill="${c}"/><rect x="9" y="9" width="${w - 18}" height="${h - 18}" fill="var(--mat)"/>${art}</g></g>`;
const BOOKS = (x) => Array.from({ length: 9 }, (_, i) => { const h = 52 + ((i * 17) % 30), w = 14 + ((i * 7) % 11); const s = `<rect x="${x}" y="${190 - h}" width="${w}" height="${h}" rx="2" fill="${['#c8553d', '#e0a93c', '#4f7fae', '#5d8f5a', '#8a5a86'][i % 5]}"/>`; x += w + 2; return s; }).join('');
const BACK = `<path d="M-1300-60h2600v640h-2600z" fill="var(--wall)"/><path d="M-1300 412h2600v90h-2600z" fill="var(--low)"/>
  ${frame(-430, 60, 132, 104, '#b98a4f', '<path d="M9 74l26-26 20 16 24-30 44 44v17H9z" fill="#7fa98c"/><circle cx="92" cy="30" r="9" fill="#f2b64a"/>')}${frame(452, 44, 96, 124, '#4c5a72', '<path d="M48 26c-16 0-22 14-22 28s8 40 22 40 22-26 22-40-6-28-22-28z" fill="#e58a63"/>')}${frame(-900, 80, 120, 120, '#8a5a86', '<circle cx="60" cy="60" r="30" fill="#e0a93c"/>')}${frame(890, 70, 140, 100, '#5d8f5a', '<path d="M9 60h122v31H9z" fill="#4f7fae"/><path d="M50 60l16-32 16 32z" fill="#fff"/>')}
  <path d="M-760 190h190M600 190h190M1060 190h220M-1280 190h200" stroke="var(--wood-2)" stroke-width="9"/>${BOOKS(-748)}${BOOKS(612)}${BOOKS(1074)}${BOOKS(-1266)}
  <g transform="translate(318 112)"><circle r="42" fill="#fff" stroke="#2c2f45" stroke-width="6"/><path d="M0-32v5M0 27v5M-32 0h5M27 0h5" stroke="#2c2f45" stroke-width="3"/><path d="M0 0l-14-12" stroke="#2c2f45" stroke-width="5" stroke-linecap="round"/><path class="jt-sec" d="M0 8V-28" stroke="#d8483b" stroke-width="2.500" stroke-linecap="round"/><circle r="4" fill="#2c2f45"/></g>
  <path d="M-1300 ${DESK}h2600v100h-2600z" fill="var(--wood)"/><path d="M-1300 ${DESK}h2600v9h-2600z" fill="var(--wood-3)"/><path d="M-1300 ${DESK + 46}h2600" stroke="var(--wood-2)" stroke-width="3"/>`;
/** The laptop from the front, 500 by 290; CSS shows its calm face under [data-away]. */
export const LAPTOP = `<svg viewBox="-250 -276 500 290" aria-hidden="true"><path d="M-196-34v-216q0-18 18-18h356q18 0 18 18v216z" fill="#a9b1bf"/><path d="M-182-38v-204q0-12 12-12h340q12 0 12 12v204z" fill="#20263a"/>
  <g class="jt-face"><g class="jt-eye"><ellipse cx="-58" cy="-186" rx="17" ry="21" fill="#fff"/><circle cx="-54" cy="-182" r="9" fill="#20263a"/></g><g class="jt-eye"><ellipse cx="58" cy="-186" rx="17" ry="21" fill="#fff"/><circle cx="54" cy="-182" r="9" fill="#20263a"/></g><path class="jt-lid" d="M-78-184q20 14 40 0M38-184q20 14 40 0" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/><path class="jt-o" d="M-22-138q22-22 44 0-2 22-22 22t-22-22z" fill="#d8483b"/><path class="jt-u" d="M-20-140q20 16 40 0" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/><path class="jt-sw" d="M118-222q14 20 0 26-14-6 0-26z" fill="#8fd0ff"/></g>
  <path d="M-206-34h412l38 34q0 8-10 8h-468q-10 0-10-8z" fill="#cdd3de"/><path d="M-244 0q0 8 10 8h468q10 0 10-8z" fill="#8f97a6"/><path d="M-186-28h372l12 14h-396z" fill="#7f8797"/><path d="M-60-10h120l6 7H-66z" fill="#b4bcc9"/></svg>`;
const AIR = `<svg viewBox="-250 0 500 190" aria-hidden="true">${[-190, -156, -122, 122, 156, 190].map((x, i) => `<path class="jt-j" style="--i:${i}" d="M${x} 6L${x + Math.sign(x) * 16} 150" stroke="var(--air)" stroke-width="${i % 3 === 1 ? 13 : 8}" stroke-linecap="round"/>`).join('')}</svg>`;
const fan = (y) => `<g transform="translate(70 ${y})"><circle r="38" fill="#171a26"/><g class="jt-fan"><path d="M0 0C-6-20 8-34 20-30 18-16 10-6 0 0zM0 0c20-6 34 8 30 20C16 18 6 10 0 0zM0 0c6 20-8 34-20 30C-18 16-10 6 0 0zM0 0c-20 6-34-8-30-20C-16-18-6-10 0 0z" fill="#8fd0c2"/></g><circle r="7" fill="#cdd3de"/></g>`;
export const TOWER = (name) => `<svg viewBox="0 0 140 250" aria-hidden="true"><path d="M8 242v8M132 242v8" stroke="#171a26" stroke-width="12"/><rect width="140" height="244" rx="14" fill="#394058"/><rect x="8" y="8" width="124" height="228" rx="8" fill="#2b3146"/>${fan(56)}${fan(142)}<text x="70" y="216" text-anchor="middle" font-size="19" font-weight="500" fill="#e8ecf5" font-family="Inter, sans-serif">${name}</text></svg>`;
/** A test run: a small terminal that never stops. */
const RUN = '<svg viewBox="0 0 34 26" aria-hidden="true"><rect width="34" height="26" rx="5" fill="#d8483b"/><rect x="2" y="7" width="30" height="17" rx="3" fill="#2a1512"/><path d="M7 12l4 3.500-4 3.500M14 19h8" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PAPERS = Array.from({ length: 18 }, (_, i) => ({ x: (i % 2 ? 1 : -1) * (330 + ((i * 97) % 760)), turn: Math.round(hash(i, 2) * 50 - 25), up: 90 + hash(i, 3) * 230, wide: 60 + hash(i, 4) * 150, s: 0.7 + hash(i, 5) * 0.7 }));

export const html = `${SYMBOLS}<div class="jt">${stage(584, BACK, `${ROWS.map((row, i) => `<i class="pa-p jt__row" style="left:-1300px;bottom:0;width:2600px" data-row="${3 - i}"><svg viewBox="-1300 0 2600 584" aria-hidden="true">${many(row)}</svg></i>`).join('')}${put('jt__t jt__t--l', -560, DESK + 6, 128, TOWER('studio'))}${put('jt__t jt__t--r', 560, DESK + 6, 128, TOWER('build-1'))}
    <div class="jt__lap"><i class="pa-p jt__air" style="left:-200px;bottom:-60px;width:400px">${AIR}</i>${SIDES.map((side) => `<i class="pa-p jt__chain" style="left:${side * 186 - 24}px;bottom:calc(var(--h) * 1px - ${DESK}px);width:48px" data-side="${side}">${Array.from({ length: HANG }, (_, i) => `<i style="--i:${i}">${bot(TEN[(i * 3 + (side > 0 ? 1 : 4)) % 10])}</i>`).join('')}</i>`).join('')}<i class="pa-p jt__pile" style="left:-1300px;bottom:0;width:2600px"><svg viewBox="-1300 0 2600 584" aria-hidden="true">${many(PILE)}</svg></i>${put('jt__m', 0, DESK + 8, 400, LAPTOP)}<i class="pa-p jt__keys" style="left:-1300px;bottom:0;width:2600px"><svg viewBox="-1300 0 2600 584" aria-hidden="true">${many(KEYS)}</svg></i></div>
    ${RUNS.map(([x], i) => put('jt__r', 0, DESK, 28, RUN, ` data-i="${i}"`).replace('style="', `style="opacity:${i % 9 ? 0 : 1};transform:translate(${x < 0 ? -560 : 560}px, -240px);`)).join('')}${PAPERS.map((p) => put('jt__p', p.x, DESK + 14, 46, '<svg viewBox="0 0 46 34" aria-hidden="true"><path d="M3 5l40-3v28L5 33z" fill="#fff" stroke="#c9ccd6"/><path d="M10 12l26-2M10 18l26-2M10 24l16-1" stroke="#b9bfcd" stroke-width="2"/></svg>')).join('')}
    ${quote('jt__q jt__q--1', 214, 300, 'Is this normal?')}${quote('jt__q jt__q--2', 352, 66, 'tick, tock')}`)}
  ${keys('Where the tests run', ['All of it here', 'Send the tests away'], 1)}${line(SAYS[1], SAYS)}</div>`;

/** Seconds in the air, and seconds of peace. */
const FLY = 3.1, REST = 5.4;
export function mount(host) {
  const el = host.querySelector('.jt'), $ = (s) => el.querySelector(s), all = (s) => [...el.querySelectorAll(s)], lap = $('.jt__lap'), rows = all('.jt__row'), pile = $('.jt__pile'), onKeys = $('.jt__keys'), chains = all('.jt__chain'), runs = all('.jt__r'), papers = all('.jt__p'), fans = all('.jt-fan'), buttons = all('.pa-k button'), text = $('.pa-say > span'), sec = $('.jt-sec'), frames = all('.jt-f'), q1 = $('.jt__q--1'), q2 = $('.jt__q--2');
  let away = STILL, since = 0, held = 0, lift = 0, wind = 0, blow = 0, turn = 0, gone = STILL ? 1 : 0;
  let tower = 560; const measure = () => { tower = innerWidth < 820 ? 276 : 560; }; measure(); addEventListener('resize', measure);
  const show = () => { press(buttons, away ? 1 : 0); say(text, SAYS[away ? 1 : 0]); on(el, 'data-away', away); };
  const go = (yes, mine) => { away = yes; since = 0; held = mine ? 2.5 : 0; if (STILL) { gone = yes ? 1 : 0; lift = yes ? 0 : 1; } show(); };
  buttons.forEach((b, i) => { b.onclick = () => { go(i === 1, true); if (STILL) frame(0, 0); }; });
  function frame(t, dt) {
    since += dt; if (!STILL && since > (away ? REST : FLY) + held) go(!away);
    const want = away ? 0 : 1; gone = STILL ? 1 - want : clamp(gone + (away ? dt / 0.75 : -dt / 0.35));
    // Up with a jolt, down like a feather.
    const pull = away ? clamp((gone - 0.55) * 4) : 1; wind += (want * (away ? 0 : 1) - wind) * (1 - Math.exp(-dt * (away ? 3 * pull : 7))); lift += (want - lift) * (1 - Math.exp(-dt * (away ? 3.4 * pull : 3))); blow += wind * dt;
    const shake = wind * 3, up = lift * 84 + Math.sin(t * 2.6) * 9 * lift, tilt = Math.sin(t * 1.9) * 3.4 * lift;
    at(lap, `translate(${(Math.sin(t * 61) * shake).toFixed(1)}px, ${(-up + Math.sin(t * 47) * shake * 0.6).toFixed(1)}px) rotate(${tilt.toFixed(2)}deg)`); lap.style.setProperty('--w', wind.toFixed(2)); on(el, 'data-fly', lift > 0.25);
    // The pile sways as one, the rows on the desk lean out of the wind, and the chains hang only while there is air under the laptop.
    at(pile, `skewX(${(wind * Math.sin(t * 13) * 3 + Math.sin(t * 1.3) * 1.2).toFixed(2)}deg)`); at(onKeys, `translateY(${(-Math.abs(Math.sin(t * 19)) * wind * 7).toFixed(1)}px)`);
    rows.forEach((r, i) => at(r, `translateX(${(Math.sin(t * (1.1 + i * 0.13) + i * 2) * 2.4 + wind * Math.sin(t * 23 + i * 2) * 3).toFixed(1)}px) scaleY(${(1 - wind * (0.05 + 0.03 * Math.sin(t * 9 + i * 1.7))).toFixed(3)})`));
    chains.forEach((c, i) => { const out = clamp(lift * 1.4 - 0.15); c.style.opacity = out > 0.05 ? 1 : 0; at(c, `translateY(${((1 - out) * 60).toFixed(1)}px) rotate(${(Math.sin(t * 2.3 + i * 2) * 13 * lift + (i ? -1 : 1) * 7).toFixed(1)}deg)`); });
    // The runs: over the heads of everybody, then in a long bow to the two big ones.
    runs.forEach((r, i) => {
      const [x, y] = RUNS[i], up2 = i < 14 ? up : 0, k = clamp(gone * 2.1 - (i % 18) * 0.062), e = k * k * (3 - 2 * k), tx = (x < 0 ? -1 : 1) * tower, hy = -(y + up2), ty = -232 - (i % 7) * 7;
      r.style.opacity = e > 0.97 && i % 9 ? 0 : 1; at(r, `translate(${(x + (tx - x) * e + (e > 0.9 ? ((i % 5) - 2) * 9 * e : 0)).toFixed(1)}px, ${(hy + (ty - hy) * e - Math.sin(e * Math.PI) * (90 + (i % 4) * 26) + Math.sin(t * 9 + i) * 2.4 * (1 - e)).toFixed(1)}px)`);
    });
    papers.forEach((p, i) => { const q = PAPERS[i], a = blow * (2.1 + q.s) + i * 1.7; at(p, `translate(${(wind * Math.sin(a) * q.wide).toFixed(1)}px, ${(-wind * (q.up + Math.cos(a * 1.3) * 44)).toFixed(1)}px) rotate(${(q.turn + wind * a * 46).toFixed(1)}deg)`); });
    turn += (gone * 620 + 30) * dt; fans.forEach((f, i) => { f.style.transform = `rotate(${((i % 2 ? 1 : -1) * turn).toFixed(1)}deg)`; }); sec.style.transform = `rotate(${Math.floor(t * 2) * 30}deg)`; frames.forEach((f, i) => { f.style.transform = `rotate(${(wind * Math.sin(t * 6 + i * 2) * 9).toFixed(1)}deg)`; });
    on(q1, 'data-on', !STILL && !away && since > 0.9 && since < FLY + held - 0.2); on(q2, 'data-on', away && (STILL || (since > 1.7 && since < REST + held - 0.3)));
  }
  show(); if (!STILL) go(false); frame(0, 0); timeline({ el, frame });
}
