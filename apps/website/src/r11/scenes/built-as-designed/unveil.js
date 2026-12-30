// The town square, early in the morning. "It's built!" The cloth falls, and the horse has five legs and a grin. The drawing stands right beside
// it, so the agents look, throw the cloth over it again and go on. Nobody has seen it: the chairs are empty until the third horse, which is the one
// in the drawing. Then they fill, and that is when you get the call.
import { STILL, clamp, ease, hash, press, timeline } from '../scene.js';
import { keys, line, on, put, quote, robot, say, stage } from './parts.js';

const leg = (x, len, w, c, hoof, bend = '') => `<path d="M${x} ${-len - 14}${bend || `V-8`}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>${bend ? '' : `<path d="M${x - w / 2 - 2} 0q1-12 ${w / 2 + 2}-12t${w / 2 + 3} 12z" fill="${hoof}"/>`}`;
/** The horse, on its feet at 0,0, looking right. k: 0 the first try, 1 the second, 2 as drawn. */
export const horse = (k, c = '#c8843c', d = '#9c5f25', l = '#e0a65e') => {
  const legs = k === 0 ? [-96, -58, -8, 44, 86].map((x, i) => leg(x, 34, 17, i % 2 ? d : c, '#4a2d14')).join('')
    : `${leg(-32, 84, 15, d, '#4a2d14')}${leg(34, 84, 14, d, '#4a2d14')}${leg(-52, 84, 17, c, '#4a2d14')}<path d="M54-100L74-66 52-40" fill="none" stroke="${c}" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/><path d="M42-46l18 11-9 12q-13-4-14-12z" fill="#4a2d14"/>`;
  const y = k === 0 ? -66 : -116, body = k === 0 ? `<path d="M-116-66c0-30 34-34 100-32s120-4 122 30-44 32-116 32-106 0-106-30z" fill="${c}"/>` : `<path d="M-72-114c0-34 34-34 62-30 30 4 72-14 76 18 3 32-28 42-68 38-40 6-70 4-70-26z" fill="${c}"/>`;
  const tail = k === 0 ? `<path d="M-108-78q-22-20-8-54 10-20-6-34" fill="none" stroke="${d}" stroke-width="13" stroke-linecap="round"/><circle cx="-122" cy="-166" r="12" fill="${d}"/>` : `<path d="M-66-128c-34-8-46 30-38 78 8-10 14-14 22-20 0-24 4-34 20-42z" fill="${d}"/>`;
  const neck = k === 0 ? `<path d="M66-80q8-40 26-62l34 6q-6 40-20 66z" fill="${c}"/>` : `<path d="M22-130c18-14 26-40 46-66l34 10c-6 30-14 62-38 84z" fill="${c}"/><path d="M16-136c10-22 22-46 44-66 8-8 22-6 22 2-18 14-26 34-36 60z" fill="${d}"/>`;
  const front = (x, yy) => `<g transform="translate(${x} ${yy})">${k === 0 ? `<path d="M-30-34q-26 4-28 40 14 6 22-10zM30-34q26 4 28 40-14 6-22-10z" fill="${d}"/>` : `<path d="M-20-40q-14-22-4-34 14 8 14 30zM20-40q14-22 4-34-14 8-14 30z" fill="${c}"/>`}<path d="M-34-20c0-34 68-34 68 0 0 20-4 30-4 44 0 26-60 26-60 0 0-14-4-24-4-44z" fill="${c}"/><path d="M-8-46h16l-5 34h-6z" fill="${l}"/><circle cx="-15" cy="-14" r="11" fill="#fff"/><circle cx="15" cy="-14" r="11" fill="#fff"/><circle cx="-11" cy="-12" r="5" fill="#2a1708"/><circle cx="12" cy="-16" r="5" fill="#2a1708"/><circle cx="-10" cy="7" r="3" fill="${d}"/><circle cx="10" cy="7" r="3" fill="${d}"/><path d="M-25 15h50q-2 20-25 20t-25-20z" fill="#5a1f16"/><path d="M-23 16h46l-2 8h-42zM-17 31h34q-7 4-17 4t-17-4z" fill="#fffaf0"/><path d="M-12 16v8M0 16v8M12 16v8" stroke="#cdbfa6" stroke-width="1.500"/></g>`;
  const side = `<path d="M66-196c2-16 20-26 34-20l44 44c8 10 0 24-12 22-22-4-34-8-46-6-16 0-24-20-20-40z" fill="${c}"/><path d="M74-208q-2-20 8-30 10 12 10 28z" fill="${c}"/><path d="M80-214q8-12 22-6-8 4-10 14z" fill="${d}"/><circle cx="101" cy="-194" r="4.200" fill="#2a1708"/><circle cx="137" cy="-166" r="2.600" fill="${d}"/><path d="M122-157q8-1 13-5" fill="none" stroke="${d}" stroke-width="3" stroke-linecap="round"/><path d="M92-178l22-16M110-160l18-20" stroke="${l}" stroke-width="4" stroke-linecap="round"/>`;
  return `<g>${tail}${k === 0 ? '' : ''}${legs}${body}<path d="M${k === 0 ? '-90' : '-52'} ${y - 14}q30-16 76-10" fill="none" stroke="${l}" stroke-width="6" stroke-linecap="round" opacity=".7"/>${neck}${k === 0 ? front(108, -146) : k === 1 ? front(92, -196) : side}</g>`;
};

const HOUSES = [['#d98f6c', 150, 196], ['#ecd3a2', 128, 236], ['#8fb0a4', 170, 180], ['#c79ab8', 134, 222], ['#e6b36a', 158, 200], ['#a7b8d8', 140, 244]];
const house = (i, x) => { const [c, w, h] = HOUSES[i % 6], y = 372 - h; return `<g transform="translate(${x} ${y})"><path d="${i % 3 ? `M-6 2L${w / 2}-${34 + (i % 2) * 12} ${w + 6} 2z` : `M0 2v-22h18v-18h22v-16h${w - 80}v16h22v18h18v22z`}" fill="var(--roof)"/><path d="M0 0h${w}v${h}H0z" fill="${c}"/>${[0, 1, 2].map((r) => [0, 1, 2].map((k) => `<path d="M${w * (0.12 + k * 0.29)} ${22 + r * 56}h${w * 0.18}v30h-${w * 0.18}z" fill="${(i * 7 + r * 3 + k) % 5 === 0 ? '#ffe3a0' : 'var(--pane)'}"/>`).join('')).join('')}</g>`; };
let x = -1290; const ROW = Array.from({ length: 18 }, (_, i) => { const s = house(i, x); x += HOUSES[i % 6][1] + 6; return s; }).join('');
const FLAGS = Array.from({ length: 44 }, (_, i) => { const a = -1290 + i * 60, sag = (v) => 60 + 34 * Math.sin((((v + 1290) % 520) / 520) * Math.PI); return `<path d="M${a} ${sag(a).toFixed(0)}l34 ${(sag(a + 34) - sag(a)).toFixed(0)}-15 32z" fill="${['#e2654a', '#f0c04a', '#4f93b8', '#5fa36a'][i % 4]}"/>`; }).join('');
const BACK = `<path d="M-1300-60h2600v440h-2600z" fill="var(--sky)"/><circle cx="430" cy="196" r="54" fill="var(--sun)"/>${ROW}<path d="M-1300 368h2600v132h-2600z" fill="var(--paving)"/><path d="M-1300 398h2600M-1300 440h2600" stroke="var(--joint)" stroke-width="3"/>${FLAGS}
  <g transform="translate(0 418)"><path d="M-150 0l14-82h272l14 82z" fill="var(--stone)"/><path d="M-146-92h292v14h-292z" fill="var(--stone-2)"/><path d="M-168-6h336v14h-336z" fill="var(--stone-2)"/></g>`;
/** The drawing on its easel: the horse in pencil, as it was asked for. */
const EASEL = `<svg viewBox="0 0 230 300" aria-hidden="true"><path d="M60 214L40 298M170 214l20 84M115 214v70" stroke="#8a5f3c" stroke-width="8" stroke-linecap="round"/><path d="M6 8h218v204H6z" fill="#fffdf6" stroke="#cbbd9f" stroke-width="3"/><path d="M22 212h186" stroke="#8a5f3c" stroke-width="10" stroke-linecap="round"/><g transform="translate(98 186) scale(.63)">${horse(2, '#cdbfa3', '#8f8066', '#f3ecdc')}</g><path d="M26 186h176" stroke="#b9ad96" stroke-width="3" stroke-linecap="round"/></svg>`;
const CLOTH = 'M-150 0C-150-60-140-190-110-222-92-246-64-232-40-250-10-272 40-262 70-262 112-262 146-236 152-190 158-120 150-60 156 0 132 10 118-2 96 4 70 10 58-4 34 2 6 10-8-4-34 2-62 10-76-4-100 2-122 8-134 6-150 0z';
const HAIR = ['#3b2a20', '#8d8a88', '#c98b3f', '#1d1a1c', '#a63f2a', '#7a4a26', '#e9e4d8'], WEAR = ['#c9764f', '#5d8f5a', '#4f7fae', '#b58a35', '#9a5f86', '#3e8d8d', '#7a6fb5'];
const SEATS = Array.from({ length: 27 }, (_, i) => (i - 13) * 96);
/** Somebody in the first row, seen from behind. */
const back = (i) => `<g class="uv-b" style="--i:${i}"><path d="M-34 74V34q0-22 24-24h20q24 2 24 24v40z" fill="${WEAR[(i * 5) % 7]}"/>${i % 4 === 2 ? `<path d="M-30-18Q-32-48 0-48T30-18L36 26q-36 12-72 0z" fill="${HAIR[(i * 3) % 7]}"/>` : `<circle cx="0" cy="-16" r="27" fill="${HAIR[(i * 3) % 7]}"/>${i % 5 === 1 ? `<circle cx="0" cy="-50" r="12" fill="${HAIR[(i * 3) % 7]}"/>` : ''}<path d="M-9 8h18v8q-9 6-18 0z" fill="#d79c74"/>`}${i % 6 === 4 ? '<path d="M-30-24q0-30 30-30t30 30z" fill="#e2654a"/><path d="M-40-24h80v8h-80z" fill="#b84a34"/>' : ''}</g>`;
const FRONT = SEATS.map((s, i) => `<g transform="translate(${s} 452)">${back(i)}<path d="M-36 60V6q0-14 14-14h44q14 0 14 14v54" fill="none" stroke="var(--chair)" stroke-width="9" stroke-linecap="round"/><path d="M-32 20h64M-32 36h64" stroke="var(--chair)" stroke-width="7"/></g>`).join('');
const BIRD = '<svg viewBox="0 0 70 56" aria-hidden="true"><path d="M8 22q12-4 22 4 16-4 30 14l8 2-12 6q-8 6-22 4-16-2-18-20z" fill="#7d8798"/><circle cx="16" cy="18" r="11" fill="#66708a"/><path d="M6 18l-7 3 7 3z" fill="#f2a33a"/><circle cx="14" cy="16" r="2.400" fill="#fff"/><path d="M34 52v4M40 52v4" stroke="#e08a5a" stroke-width="3"/></svg>';
const SAYS = ['<b>Built 1.</b> Five legs. The drawing has four.', '<b>Built 2.</b> Four legs. And that grin?', '<b>Built 3.</b> That’s the one in the drawing. Now you get the&nbsp;call.'];

export const html = `<div class="uv" data-k="2" data-full>${stage(500, BACK, `${put('uv__e', -400, 428, 218, EASEL)}<svg class="uv__h" viewBox="-200 -290 400 300" aria-hidden="true">${[0, 1, 2].map((k) => `<g class="uv-h" data-h="${k}">${horse(k)}</g>`).join('')}<g class="uv-w" fill="none" stroke="#e2352c" stroke-width="5" stroke-linecap="round"><path pathLength="1" data-w="0" d="M-116-44c-10 30-8 52 30 54h164c42 0 44-30 34-54-30-22-190-24-228 0z"/><path pathLength="1" data-w="1" d="M36-206c2-54 104-56 112-8 6 66-14 84-58 84s-58-32-54-76z"/></g></svg>
    <svg class="uv__c" viewBox="-200 -290 400 310" aria-hidden="true"><path d="${CLOTH}" fill="#c23a45"/><path d="M-96-206c-14 60-20 130-18 206M-26-250c-10 80-14 170-8 252M50-260c12 80 6 180 10 262M118-240c16 70 12 160 6 242" fill="none" stroke="#8f2431" stroke-width="7" stroke-linecap="round"/></svg>
    ${put('uv__r uv__r--1', 236, 428, 104, robot('codex'))}${put('uv__r uv__r--2', -186, 428, 104, robot('claude'))}${put('uv__bird', 384, 424, 62, BIRD)}
    ${quote('uv__q uv__q--1', 206, 262, 'It’s built!')}${quote('uv__q uv__q--2', -172, 262, 'Er. The drawing?', true)}`, FRONT)}
  ${keys('Which horse', ['Built 1', 'Built 2', 'Built 3'], 2)}${line(SAYS[2], SAYS)}</div>`;

/** Seconds: the cloth falls, somebody looks, it goes up again, they work under it. */
const FALL = 0.45, LOOK = 1.05, UP = [2.5, 2.4], WORK = 1.05, REST = 5.2;
export function mount(host) {
  const el = host.querySelector('.uv'), $ = (s) => el.querySelector(s), cloth = $('.uv__c'), statue = $('.uv__h'), text = $('.bd-say > span'), buttons = [...el.querySelectorAll('.bd-k button')], r1 = $('.uv__r--1'), r2 = $('.uv__r--2'), q1 = $('.uv__q--1'), q2 = $('.uv__q--2'), bird = $('.uv__bird'), rings = [...el.querySelectorAll('.uv-w path')];
  let k = STILL ? 2 : 0, since = 0, hold = 0, shown = -1;
  const show = () => { if (shown === k) return; shown = k; el.dataset.k = k; press(buttons, k); say(text, SAYS[k]); };
  const go = (n, mine) => { k = n; since = STILL ? 9 : 0; hold = mine && n < 2 ? 1.4 : 0; show(); frame(0, 0); };
  buttons.forEach((b, n) => { b.onclick = () => go(n, true); });
  function frame(t, dt) {
    if (!STILL) since += dt; const last = k === 2, up = last ? REST : UP[k] + hold, v = since;
    if (!STILL && v > up + 0.4 + WORK) { go((k + 1) % 3, false); return; }
    // how high the cloth stands: 1 over the horse, 0 on the ground
    const fall = 1 - clamp(v / FALL) ** 2, rise = ease((v - up) / 0.4), h = STILL ? 0 : Math.max(fall, rise), work = v > up + 0.4;
    const bump = work ? 1 + Math.sin(t * 31) * 0.025 : 1; cloth.style.transform = `translateX(${work ? (Math.sin(t * 23) * 5).toFixed(1) : 0}px) scale(${(1.1 - h * 0.1 + (work ? Math.sin(t * 19) * 0.03 : 0)).toFixed(3)}, ${((0.07 + h * 0.93) * bump).toFixed(3)})`;
    statue.style.transform = v < 0.75 && v > FALL ? `scale(1, ${(1 + Math.sin((v - FALL) * 30) * 0.03).toFixed(3)})` : '';
    const seen = v > LOOK && v < up + 0.1 && !last; rings.forEach((r, i) => { r.style.strokeDashoffset = seen && i === k ? 1 - ease((v - LOOK) / 0.45) : 1; });
    on(q1, 'data-on', !last && v > 0.12 && v < LOOK + 0.35 && !STILL); on(q2, 'data-on', !STILL && seen); on(el, 'data-full', last && (STILL || (v > 0.5 && v < REST - 0.1))); on(el, 'data-clap', last && v > 0.9);
    r1.style.transform = work ? `translate(-150px, 0) scale(-1, 1) rotate(${(Math.sin(t * 24) * 7).toFixed(1)}deg)` : `rotate(${(v < 0.7 ? Math.sin(v * 9) * 8 : Math.sin(t * 1.6) * 1.5).toFixed(1)}deg)`; r2.style.transform = work ? `translate(120px, 0) rotate(${(Math.sin(t * 21) * 7).toFixed(1)}deg)` : `rotate(${(seen ? -9 : Math.sin(t * 1.3) * 1.5).toFixed(1)}deg)`; on(r1, 'data-in', work); on(r2, 'data-in', work);
    bird.style.transform = `translateY(${v < 0.6 && !STILL ? (-Math.sin(clamp(v / 0.6) * Math.PI) * 46).toFixed(1) : 0}px) rotate(${(Math.sin(t * 2.1) * 3).toFixed(1)}deg)`;
  }
  show(); frame(0, 0); timeline({ el, frame });
}
