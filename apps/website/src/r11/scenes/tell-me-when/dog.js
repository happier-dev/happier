// A dog asleep in the living room, as wide as the screen. The vacuum cleaner, the thunder and the trumpet are loud, and it sleeps on. The fridge
// door makes one small click, and the dog is there. Choose another noise, and that is the one it gets up for.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys } from './count.js';

const SOUNDS = [
  { id: 'hoover', key: 'The vacuum cleaner', word: 'VROOOOM', say: 'the vacuum cleaner comes' },
  { id: 'storm', key: 'The thunder', word: 'BOOOM', say: 'it thunders' },
  { id: 'trumpet', key: 'The trumpet', word: 'TROOOT', say: 'Sam practises' },
  { id: 'fridge', key: 'The fridge', word: 'click', say: 'somebody opens the fridge' },
];
const FRIDGE = 3, BEAT = 1.3, FIRST = 0.35, REST = 4.6, LEN = FIRST + BEAT * 4 + REST;
const line = (i) => `“Tell me when <b>${SOUNDS[i].say}</b>.” Everything else may be as loud as it likes.`;

const FUR = '#c98a4d', DARK = '#7d4c2a', PALE = '#ecc392';
const ASLEEP = `<svg class="dg__z" viewBox="0 0 270 130" aria-hidden="true"><path class="dg__tail" d="M44 112C6 112 2 84 22 74" fill="none" stroke="${FUR}" stroke-width="15" stroke-linecap="round"/><g class="dg__breath"><path d="M30 122C14 66 66 34 124 38c52 4 78 34 76 84z" fill="${FUR}"/><path d="M74 46c18-9 46-10 62-6-2 26-50 34-62 6z" fill="${DARK}"/></g>
  <path d="M34 122c-2-34 22-48 44-44 26 4 32 26 28 44z" fill="#b87a40"/><rect x="72" y="107" width="62" height="16" rx="8" fill="${PALE}"/><rect x="176" y="106" width="78" height="17" rx="8.500" fill="${PALE}"/><path d="M178 104c12 4 24 3 32-4" fill="none" stroke="#d8483b" stroke-width="9" stroke-linecap="round"/>
  <g class="dg__head"><path d="M176 84c0-28 20-40 40-38 18 2 26 14 30 26 14 2 20 10 18 20-3 14-20 17-40 17-30 0-48-6-48-25z" fill="${FUR}"/><path d="M232 78c18-7 32 2 31 14-2 13-17 17-36 17-10-8-8-24 5-31z" fill="${PALE}"/><ellipse cx="260" cy="83" rx="8" ry="6.500" fill="#241914"/><path d="M216 78q8 7 16 0" fill="none" stroke="#241914" stroke-width="3.500" stroke-linecap="round"/><path d="M236 101q9 4 18-1" fill="none" stroke="#a8683a" stroke-width="2.500" stroke-linecap="round"/><path class="dg__ear" d="M190 52c-16 4-26 26-22 48 12 6 26-2 30-16 3-12 2-26-8-32z" fill="${DARK}"/></g></svg>`;
const AWAKE = `<svg class="dg__w" viewBox="0 0 270 210" aria-hidden="true"><path class="dg__wag" d="M44 98C24 88 16 66 22 46" fill="none" stroke="${FUR}" stroke-width="15" stroke-linecap="round"/><g class="dg__legs" stroke="#b87a40" stroke-width="18" stroke-linecap="round"><path d="M62 138v58"/><path d="M160 138v58"/></g><g class="dg__legs dg__legs--2" stroke="${FUR}" stroke-width="18" stroke-linecap="round"><path d="M84 138v58"/><path d="M180 138v58"/></g>
  <path d="M38 112c0-26 18-36 42-36h84c24 0 34 16 34 40 0 26-14 40-38 40H76c-24 0-38-16-38-44z" fill="${FUR}"/><path d="M92 76h46c4 26-42 34-46 0z" fill="${DARK}"/><path d="M162 88l24-34 28 14-14 48z" fill="${FUR}"/><path d="M170 78c10 14 24 20 38 18" fill="none" stroke="#d8483b" stroke-width="10" stroke-linecap="round"/><circle cx="196" cy="101" r="7" fill="#f3c348"/>
  <g class="dg__up"><path d="M174 46c0-24 16-34 36-32 18 2 26 14 28 28 16 2 24 10 22 20-2 13-16 17-34 17-32 0-52-8-52-33z" fill="${FUR}"/><path d="M226 44c18-6 36 4 34 17-2 13-18 18-38 16-9-9-8-27 4-33z" fill="${PALE}"/><ellipse cx="256" cy="49" rx="8" ry="6.500" fill="#241914"/><circle cx="222" cy="40" r="9" fill="#fff"/><circle cx="225" cy="40" r="5.500" fill="#241914"/><path d="M230 67q10 6 20-2" fill="none" stroke="#a8683a" stroke-width="2.500" stroke-linecap="round"/><path d="M236 70q8 20 15-3z" fill="#e2716b"/><path class="dg__ears" d="M186 24c-22-14-34-8-38 2 6 18 20 26 38 24 8-8 8-20 0-26z" fill="${DARK}"/></g></svg>`;
const HOOVER = `<svg class="dg__hv" viewBox="0 0 150 240" aria-hidden="true"><path d="M8 96C52 100 62 168 104 212" fill="none" stroke="#5a6478" stroke-width="7" stroke-linecap="round"/><path d="M74 200h62q12 0 12 12v16H62v-14q0-14 12-14z" fill="#3f8fd0"/><rect x="62" y="222" width="86" height="12" rx="5" fill="#23486b"/><circle cx="124" cy="212" r="5" fill="#ffe08a"/></svg>`;
const TRUMPET = '<path d="M70 66h70" stroke="#f0b431" stroke-width="7" stroke-linecap="round"/><path d="M138 61c14-1 22-8 27-16v42c-5-8-13-15-27-16z" fill="#f0b431"/><rect x="96" y="62" width="24" height="18" rx="8" fill="none" stroke="#c98a1e" stroke-width="4"/>';
const COLD = `<svg class="dg__fr" viewBox="0 0 170 270" aria-hidden="true"><path class="dg__beam" d="M26 20L-330 262H26z"/><rect x="14" y="4" width="142" height="258" rx="14" fill="#2f7f8c"/><rect x="24" y="14" width="122" height="238" rx="8" fill="#fff6d8"/><g><path d="M24 78h122M24 142h122M24 206h122" stroke="#d9cfa9" stroke-width="4"/><rect x="38" y="42" width="20" height="34" rx="4" fill="#fff"/><rect x="41" y="34" width="14" height="10" rx="2" fill="#5a9be0"/><path d="M72 76l34-24 24 24z" fill="#f6c445"/><circle cx="96" cy="70" r="4" fill="#dba42b"/><path d="M36 124q12-22 24 0t24 0 24 0 24 0" fill="none" stroke="#c2553f" stroke-width="13" stroke-linecap="round"/><rect x="42" y="172" width="40" height="32" rx="5" fill="#e98a7a"/><path d="M96 204q0-34 18-34t18 34z" fill="#7cb86a"/><path d="M38 250q0-26 20-26t20 26zM84 250q0-26 20-26t20 26z" fill="#e8743e"/></g>
  <g class="dg__door"><rect x="14" y="4" width="142" height="258" rx="14" fill="#48a7b5"/><path d="M14 92h142" stroke="#2f7f8c" stroke-width="4"/><path d="M28 50v28M28 108v52" stroke="#e8f4f4" stroke-width="7" stroke-linecap="round"/><rect x="92" y="26" width="40" height="46" rx="2" fill="#fffdf2" transform="rotate(4 112 49)"/><path d="M100 60l10-16 8 10 6-6 4 14z" fill="#e2716b"/><circle cx="112" cy="26" r="4" fill="#e8483b"/></g></svg>`;
const WINDOW = '<svg class="dg__wi" viewBox="0 0 190 210" aria-hidden="true"><rect x="6" y="6" width="178" height="178" rx="6" fill="#33436b"/><g class="dg__rain" stroke="#8fa8d8" stroke-width="3" stroke-linecap="round"><path d="M36 30l-8 22M78 20l-8 22M120 40l-8 22M160 24l-8 22M50 84l-8 22M98 78l-8 22M142 92l-8 22M34 134l-8 22M84 136l-8 22M126 142l-8 22"/></g><rect class="dg__flash" x="6" y="6" width="178" height="178" fill="#fff3b0"/><path class="dg__bolt" d="M106 14L70 90h28l-20 72 58-88h-30l26-60z" fill="#ffd23f"/><path d="M6 6h178v178H6zM95 6v178M6 95h178" fill="none" stroke="#fffaf0" stroke-width="11"/><rect x="-4" y="182" width="198" height="13" rx="4" fill="#fffaf0"/></svg>';

const noise = (i) => `<b class="dg__n dg__n--${SOUNDS[i].id}">${SOUNDS[i].word}</b>`;
export const html = `<div class="dg" data-fridge data-awake>
  <div class="dg__room" aria-hidden="true"><div class="dg__s dg__s--hoover">${person('maya', { full: true, arm: 'hold' })}${HOOVER}${noise(0)}</div><div class="dg__s dg__s--storm">${WINDOW}${noise(1)}</div><i class="dg__rug"></i><div class="dg__s dg__s--trumpet">${person('sam', { full: true, arm: 'up' }).replace('</svg>', `${TRUMPET}</svg>`)}${noise(2)}</div>
    <div class="dg__s dg__s--fridge">${person('jonas', { full: true, arm: 'hold' })}${COLD}${noise(3)}<p class="dg__how">How?!</p></div><div class="dg__dog"><i class="dg__flip">${ASLEEP}${AWAKE}</i><p class="dg__zz"><i>z</i><i>z</i><i>z</i></p></div></div>
  <div class="dg__k"><span>Get up for</span>${keys('The one noise worth getting up for', SOUNDS.map((s) => s.key), FRIDGE)}</div>
  <p class="tw-s ed-reserve"><span aria-live="polite">${line(FRIDGE)}</span>${reserveHTML(SOUNDS.map((_, i) => line(i)))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.dg'), dog = el.querySelector('.dg__dog'), flip = el.querySelector('.dg__flip'), room = el.querySelector('.dg__room'), places = SOUNDS.map((s) => el.querySelector(`.dg__s--${s.id}`)), words = places.map((p) => p.querySelector('.dg__n')), says = el.querySelector('.tw-s > span'), buttons = [...el.querySelectorAll('.tw-keys button')];
  let wake = FRIDGE, from = 0, at = [], home = 0, half = 0;
  // Where the dog ends up for each noise: beside it, or, where there is little room, right in front of the open fridge.
  const measure = () => { home = dog.offsetLeft; half = dog.offsetWidth / 2; const small = room.offsetWidth < 1000; at = places.map((p, i) => { const box = i === FRIDGE && small ? p.querySelector('.dg__fr').getBoundingClientRect().width : p.offsetWidth, mid = i === FRIDGE ? p.offsetLeft + p.offsetWidth - box / 2 : p.offsetLeft + box / 2, right = mid > home + half, near = box * (i === FRIDGE && !small ? 0.62 : 0.5) + half * (small ? 0.5 : 0.86); return { x: clamp(mid + (right ? -near : near) - half, 6, room.offsetWidth - half * 2 - 6), right }; }); };
  // The chosen noise comes last, so the others show that they don't matter.
  const order = () => [...SOUNDS.keys()].filter((i) => i !== wake).concat(wake);
  const scene = timeline({ el, len: Infinity, still: LEN - 1, frame(now) {
    if (room.offsetWidth !== measure.w) { measure.w = room.offsetWidth; measure(); }
    const t = STILL ? LEN - 1 : (now - from) % LEN, seq = order(), up = t - FIRST - BEAT * 3 - 0.25, awake = up > 0 && t < LEN - 0.7;
    SOUNDS.forEach((s, i) => {
      const u = t - FIRST - BEAT * seq.indexOf(i), long = i === wake ? REST : BEAT * 0.92, on = u > 0 && u < long; places[i].toggleAttribute('data-on', on);
      const k = clamp(u / 0.16) * (1 - clamp((u - (i === wake ? 1.7 : long - 0.2)) / 0.25)), shake = i === FRIDGE ? 0 : Math.sin(now * 60) * 3 * clamp(1.1 - u);
      words[i].style.opacity = k.toFixed(2); words[i].style.transform = `translate(${shake.toFixed(1)}px, ${((1 - k) * 8).toFixed(1)}px) scale(${(0.7 + 0.3 * ease(u / 0.18)).toFixed(3)}) rotate(var(--tilt))`;
    });
    el.toggleAttribute('data-fridge', places[FRIDGE].hasAttribute('data-on')); el.toggleAttribute('data-awake', awake);
    const far = at[wake].x - home, run = STILL ? 1 : ease((up - 0.42) / 0.62) * (1 - clamp((t - LEN + 0.7) / 0.01)), going = up > 0.42 && run < 1, hop = up > 0 && up < 0.42 ? Math.sin((up / 0.42) * Math.PI) * 34 : going ? Math.abs(Math.sin(up * 17)) * 12 : 0;
    dog.style.transform = `translate(${(far * run).toFixed(1)}px, ${(-hop).toFixed(1)}px)`; flip.style.transform = `scaleX(${awake && !at[wake].right ? -1 : 1})`; dog.toggleAttribute('data-going', going); dog.toggleAttribute('data-there', awake && run === 1);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { wake = i; press(buttons, i); says.innerHTML = line(i); from = scene.t; scene.redraw(); }; });
}
