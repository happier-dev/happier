// Your server has fallen asleep on its feet, high up on an alp, and you lie on the sofa in the valley. A goat stands beside it that can do
// exactly two things: a nudge with its nose (start Happier again) and a run-up with its horns (reboot). It can't do anything else, and that
// is the point of the key. A marmot comes out of its hole to watch the second one.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';

const H = 540, GOAT = 96, SPOT = 306, ALP = 392;
const SAYS = {
  asleep: 'shop-prod has stopped answering.', nudge: 'Restarting Happier over SSH…', awake: 'Happier’s service is running again.',
  ram: 'Telling the server to reboot…', dark: 'Waiting until 21:14 for shop-prod to come back online.', back: 'shop-prod is back online.',
};
const INK = '#1b1d2a';
/** How long each of them lasts by itself, and what comes next. Two ways to wake it, one after the other. */
const NEXT = { asleep: 1.7, nudge: 1.05, awake: 2.9, ram: 1.75, dark: 1.9, back: 3 };

const SERVER = `<path class="gt__sl" d="M-30-22v22h-14M30-22v22h14" fill="none" stroke="#39404f" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/><g class="gt__sb"><rect x="-68" y="-226" width="136" height="210" rx="14" fill="#cfd5de"/><path d="M44-226h10q14 0 14 14v182q0 14-14 14H44z" fill="#aeb6c3"/><rect x="-56" y="-212" width="104" height="72" rx="9" fill="${INK}"/>
  <g class="gt__open" fill="#f6f3ec"><circle cx="-27" cy="-180" r="7.500"/><circle cx="19" cy="-180" r="7.500"/><path d="M-16-164q12 12 24 0" fill="none" stroke="#f6f3ec" stroke-width="4.500" stroke-linecap="round"/></g><g class="gt__shut" fill="none" stroke="#f6f3ec" stroke-width="4.500" stroke-linecap="round"><path d="M-36-181q9 8 18 0M10-181q9 8 18 0"/><ellipse class="gt__snore" cx="-4" cy="-160" rx="6" ry="5"/></g>
  ${[0, 1, 2].map((i) => `<rect x="-56" y="${-128 + i * 34}" width="104" height="26" rx="5" fill="#8b94a4"/><path d="M-8 ${-115 + i * 34}h46" stroke="#5e6777" stroke-width="5" stroke-dasharray="4 5"/><circle class="gt__led" style="--i:${i}" cx="-43" cy="${-115 + i * 34}" r="5"/><circle class="gt__led" style="--i:${i + 0.5}" cx="-28" cy="${-115 + i * 34}" r="5"/>`).join('')}</g>`;
const leg = (x, k) => `<path class="gt__l gt__l--${k}" d="M${x}-50v44" stroke="${k === 'a' ? '#e6ddcf' : '#c9bda9'}" stroke-width="13" stroke-linecap="round"/>`;
const ANIMAL = `${leg(-46, 'b')}${leg(42, 'b')}<path d="M-72-96q-24-14-18-30 8 14 24 14z" fill="#e6ddcf"/><path d="M-74-84c0-28 20-34 48-32 34 2 58-6 78 4 16 10 14 38 6 54-6 14-24 18-62 18-46 0-70-8-70-44z" fill="#f5efe4"/>${leg(-58, 'a')}${leg(30, 'a')}<path d="M-70-62c14 20 60 22 122 12-14 14-34 14-58 14-40 0-58-8-64-26z" fill="#e0d5c3"/>
  <g class="gt__hd"><path d="M42-104c2-20 14-36 30-40l22 26-22 38z" fill="#f5efe4"/><path d="M76-150c-10-34-34-46-56-40 22 4 34 20 38 44zM90-150c-8-38-32-54-58-52 26 6 38 26 42 50z" fill="#8a765c"/><path d="M60-138l-24 10 26 8z" fill="#e0d5c3"/><path d="M66-150c22-8 40 2 50 18 8 14 14 20 12 28-4 10-18 10-32 4-20-8-36-20-38-32-1-8 2-15 8-18z" fill="#fbf7ef"/><path d="M96-104c2 16 0 26-8 36-2-14-8-22-6-38z" fill="#d6c9b4"/><circle cx="90" cy="-132" r="6" fill="#e6b84f"/><path d="M86-132h8" stroke="#1b1512" stroke-width="3"/><path class="gt__jaw" d="M104-103q10 4 20-2" fill="none" stroke="#8a765c" stroke-width="3.500" stroke-linecap="round"/><circle cx="121" cy="-114" r="2.500" fill="#8a765c"/><path d="M46-96l24 16" stroke="#c8402f" stroke-width="8"/><path d="M50-80h18l3 18H47z" fill="#e6b84f"/></g>`;
/** The house in the valley, cut open: you, a blanket, and a phone. */
const HOUSE = `<path d="M-196-190L0-306 196-190z" fill="#a8432f"/><path d="M92-300h32v64h-32z" fill="#8a3524"/><path d="M-170-196h340V0h-340z" fill="#6b3a2a"/><path d="M-158-190h316V-12h-316z" fill="var(--room)"/><path d="M-158-34h316v22h-316z" fill="#b87a4b"/>
  <path d="M110-34v-104" stroke="#7d5a3c" stroke-width="6"/><path d="M82-138l14-34h28l14 34z" fill="#fff3cf"/><path d="M-128-168h74v50h-74z" fill="#fff" opacity=".85"/><path d="M-122-122l22-26 16 16 12-10 14 20z" fill="#6fa58a"/>
  <path d="M-142-92q0-16 16-16h180q16 0 16 16v58h-212z" fill="#2f7f86"/><path d="M-150-74q0-14 14-14t14 14v44h-28zM48-74q0-14 14-14t14 14v44H48z" fill="#256a70"/><path d="M-122-58H48v22h-170z" fill="#3b949b"/>
  <circle cx="-104" cy="-84" r="19" fill="#e0a87e"/><path d="M-124-80c-4-30 34-34 39-14-14-4-20 2-24 14z" fill="#3b2a20"/><path d="M-86-78h60v32h-66z" fill="#e8a13a"/><path d="M-40-76c30-8 60-6 84-2l2 32h-90z" fill="#d6604e"/><path d="M-40-76l12 30M-12-80l10 34M16-80l8 34" stroke="#f0a08e" stroke-width="4"/><path d="M40-78l34-22" stroke="#d6604e" stroke-width="20" stroke-linecap="round"/><path d="M72-98l8-14" stroke="#f3e9d8" stroke-width="17" stroke-linecap="round"/><circle cx="83" cy="-118" r="4.500" fill="#e0a87e"/>
  <path d="M-72-70l14-34" stroke="#e8a13a" stroke-width="11" stroke-linecap="round"/><circle cx="-57" cy="-107" r="7" fill="#e0a87e"/><g class="gt__ph"><circle cx="-62" cy="-120" r="30" fill="#8ff0c0" class="gt__glow"/><rect x="-78" y="-142" width="22" height="40" rx="5" transform="rotate(-24 -66 -122)" fill="#14151c"/><rect x="-75" y="-138" width="16" height="32" rx="2.500" transform="rotate(-24 -66 -122)" fill="#bff5da"/></g>`;
const fir = (x, y, k) => `<path transform="translate(${x} ${y}) scale(${k})" d="M-5-14H5V6H-5zM0-120l24 40H14l22 34H20l24 32h-88l24-32h-16l22-34h-10z" fill="var(--fir)"/>`;
const tuft = (x, y, c) => `<path d="M${x} ${y}q-4-12-10-16M${x} ${y}v-20M${x} ${y}q4-10 10-14" stroke="var(--blade)" stroke-width="3" fill="none" stroke-linecap="round"/>${c ? `<circle cx="${x}" cy="${y - 22}" r="5" fill="${c}"/>` : ''}`;
const MARMOT = `<g class="gt__m"><path d="M-22 40v-50q0-32 22-32t22 32v50z" fill="#a9794c"/><circle cx="-17" cy="-36" r="6" fill="#8a5f38"/><circle cx="17" cy="-36" r="6" fill="#8a5f38"/><ellipse cy="-14" rx="13" ry="9" fill="#e7cfa9"/><path d="M-3-12h2.500v8h-2.500zM.5-12H3v8H.5z" fill="#fff"/><circle cx="-9" cy="-26" r="3.500" fill="${INK}"/><circle cx="9" cy="-26" r="3.500" fill="${INK}"/><ellipse cy="-18" rx="4.500" ry="3" fill="${INK}"/></g>`;

export const html = `<div class="gt" data-s="back"><div class="gt__v"><svg class="gt__d" viewBox="-1000 0 2000 ${H}" aria-hidden="true">
    <path d="M-1000 330l130-120 90 70 150-190 130 150 90-70 160 130 120-190 110 120 130-160 190 210 120-110 170 160 110-90v300h-2000z" fill="var(--far)"/><path d="M-630 90l-60 76 38-10 24 22 26-26 38 10zM-130 110l-42 53 26-8 18 18 20-20 26 6zM110 70l-54 68 34-10 22 24 26-24 34 12z" fill="var(--snow)" opacity=".9"/>
    <path d="M-1000 420q220-70 460 0t500-70q220-110 460-96t580-70v400h-2000z" fill="var(--mid)"/>${fir(-880, 420, 1.1)}${fir(-800, 424, 0.8)}${fir(-230, 420, 0.9)}${fir(-160, 408, 1.25)}${fir(-96, 398, 0.8)}${fir(650, 296, 0.9)}${fir(724, 288, 1.3)}${fir(880, 270, 1)}${fir(950, 262, 1.4)}
    <path d="M-1000 486q360-34 640-22 180 6 320-46 110-30 260-26 420 14 780-34v210h-2000z" fill="var(--meadow)"/>
    ${[[-960, 520, '#fff'], [-900, 505], [-300, 500, '#ffd977'], [-250, 512], [-190, 490, '#fff'], [-60, 470], [16, 452, '#e58bb0'], [150, 440], [246, 452, '#ffd977'], [420, 446], [610, 440, '#fff'], [700, 456], [806, 430, '#e58bb0'], [900, 446]].map((a) => tuft(...a)).join('')}
    <g transform="translate(-458 502)" class="gt__h">${HOUSE}</g>
    <g transform="translate(-118 456)" class="gt__sg"><path d="M0 24v-84" stroke="#8a5f38" stroke-width="9"/><path d="M-58-94h104l22 20-22 20H-58z" fill="#e9c794"/><text x="-4" y="-66" text-anchor="middle" font-size="24" font-weight="600" fill="#3d2616">300 km</text></g>
    <g transform="translate(520 404)"><ellipse cy="10" rx="40" ry="11" fill="var(--hole)"/><clipPath id="gt-hole"><path d="M-60-100H60V12H-60z"/></clipPath><g clip-path="url(#gt-hole)">${MARMOT}</g><path d="M-44 12q44 18 88 0l-4 16h-80z" fill="var(--meadow)"/></g>
    <g class="gt__s">${SERVER}</g><g class="gt__g">${ANIMAL}</g><g class="gt__pow" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round"><path d="M0-34v-30M26-24l22-20M-26-24l-22-20M36 2h28M-36 2h-28"/></g></svg>
    <b class="gt__b gt__b--you" style="--x:-418;--y:250">Hello?</b><b class="gt__b gt__b--it" style="--x:352;--y:158">Here!</b><p class="gt__z" aria-hidden="true"><i>z</i><i>z</i><i>z</i></p></div>
  <div class="gt__k"><button type="button">Restart Happier</button><button type="button">Reboot server</button></div>
  <p class="gt__a ed-reserve"><span aria-live="polite">${SAYS.back}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.gt'), server = el.querySelector('.gt__s'), body = el.querySelector('.gt__sb'), goat = el.querySelector('.gt__g'), head = el.querySelector('.gt__hd'), marmot = el.querySelector('.gt__m'), pow = el.querySelector('.gt__pow'), buttons = [...el.querySelectorAll('button')], line = el.querySelector('.gt__a > span'), you = el.querySelector('.gt__b--you'), it = el.querySelector('.gt__b--it');
  let state = STILL ? 'back' : 'asleep', since = STILL ? -99 : -0.7, now = 0, turn = 0;
  const go = (s, t = now) => { state = s; since = t; el.dataset.s = s; set(line, SAYS[s]); };
  const flag = (n, on) => { if (n.hasAttribute('data-on') !== on) n.toggleAttribute('data-on', on); };
  go(state, since);
  const scene = timeline({ el, frame(t) {
    now = t; let u = t - since;
    if (!STILL && u > NEXT[state]) { if (state === 'asleep') { go(turn % 2 ? 'ram' : 'nudge', t); turn += 1; } else go({ nudge: 'awake', awake: 'asleep', ram: 'dark', dark: 'back', back: 'asleep' }[state], t); u = 0; }
    // The goat: chews, steps up and pushes with its nose, or walks back and comes running.
    let gx = GOAT, nod = Math.sin(t * 2.1) > 0.4 ? 22 : 0, gait = 0, sx = SPOT, sy = 0, spin = 0, lean = 0, hit = 0;
    const jaw = Math.sin(t * 9) * 2;
    if (state === 'nudge') { const k = clamp(u / 0.38); gx = GOAT + ease(k) * 46 - ease((u - 0.72) / 0.3) * 46; nod = 6; gait = k < 1 ? 1 : 0; hit = clamp((u - 0.42) / 0.14); lean = Math.sin(clamp((u - 0.42) / 0.5) * Math.PI) * 9; }
    if (state === 'ram') { const back = ease(u / 0.6), run = clamp((u - 0.72) / 0.36); gx = GOAT - back * 210 + run * run * 262; gait = u < 0.6 || (run > 0 && run < 1) ? 1.6 : 0; nod = u < 0.6 ? 0 : 38; hit = run >= 1 ? 1 : 0; const f = clamp((u - 1.08) / 0.66); sx = SPOT + f * 92; sy = -Math.sin(f * Math.PI) * 168; spin = f * 360; }
    if (state === 'dark') { gx = lerp(GOAT + 52, GOAT, ease(u / 0.7)); gait = u < 0.7 ? 1 : 0; sx = SPOT + 92; lean = Math.sin(u * 20) * Math.exp(-u * 5) * 9; }
    if (state === 'back') { const k = STILL ? 1 : clamp((u - 0.35) / 0.6); sx = SPOT + 92 * (1 - k); sy = -Math.abs(Math.sin(k * Math.PI * 3)) * 26; }
    if (state === 'awake') { sy = -Math.abs(Math.sin(clamp(u / 0.4) * Math.PI)) * 34; }
    if (state === 'asleep') lean = Math.sin(t * 1.7) * 3.2 + 4 * clamp(u / 0.35);
    goat.style.transform = `translate(${gx.toFixed(1)}px, ${(ALP + 12 - Math.abs(Math.sin(t * 17)) * gait * 7).toFixed(1)}px)`; head.style.transform = `rotate(${nod}deg)`; el.style.setProperty('--a', `${(Math.sin(t * 17) * 26 * gait).toFixed(1)}deg`); el.style.setProperty('--jaw', `${jaw.toFixed(1)}px`);
    server.style.transform = `translate(${sx.toFixed(1)}px, ${(ALP + 4 + sy).toFixed(1)}px) rotate(${spin.toFixed(1)}deg)`; body.style.transform = `rotate(${lean.toFixed(2)}deg)`;
    const p = state === 'ram' ? clamp((u - 1.06) / 0.35) : state === 'nudge' ? clamp((u - 0.4) / 0.3) : 0; pow.style.opacity = p > 0 && p < 1 ? 1 - p : 0; pow.style.transform = `translate(${SPOT - 74}px, ${ALP - 104}px) scale(${((state === 'ram' ? 0.7 : 0.35) + p * 0.7).toFixed(2)})`;
    // The marmot looks out for the run-up, and ducks when it lands.
    const up = state === 'ram' ? clamp((u - 0.2) / 0.25) - clamp((u - 1.5) / 0.1) : state === 'back' ? (STILL ? 1 : clamp((u - 0.9) / 0.4)) : state === 'awake' ? 1 - clamp(u / 0.4) : 0; marmot.style.transform = `translateY(${(1 - clamp(up)) * 86}px)`;
    const lit = (state === 'nudge' && hit > 0) || state === 'awake' || (state === 'back' && (STILL || u > 0.2)); el.dataset.e = lit ? 'open' : 'shut'; el.dataset.led = state === 'dark' || (state === 'ram' && hit) ? 'off' : lit ? 'on' : 'slow';
    flag(you, state === 'asleep' && u > 0.35 && u < 1.6); set(you, turn % 2 ? 'HELLO?' : 'Hello?'); flag(it, STILL || ((state === 'awake' || state === 'back') && u > 0.25 && u < 2.2)); el.toggleAttribute('data-press', state === 'nudge' || state === 'ram'); buttons.forEach((b, i) => flag(b, i ? state === 'ram' || state === 'dark' : state === 'nudge'));
  } });
  buttons.forEach((b, i) => { b.onclick = () => { turn = i + 1; go(STILL ? (i ? 'back' : 'awake') : i ? 'ram' : 'nudge'); scene.redraw(); }; });
}
