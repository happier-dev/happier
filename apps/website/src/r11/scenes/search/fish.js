// Goldfish, one for each agent. Without a memory everything is new to them on every round. Switch Memory search on, and they know what
// they are swimming past, and what you decided weeks ago.
import { icon } from '../../engines/aui.js';
import { logo } from '../markup.js';
import { STILL, TAU, set, timeline } from '../scene.js';

/** Who swims there, what stands in the bowl, and what they say each time they come round: without memory, and with it. */
const BOWLS = [
  { by: 'antigravity', stands: 'plant', off: ['A plant!', 'Is that a plant?'], on: ['The plant. Water it on Friday.', 'Still green. Good.'], lap: 6.4 },
  { by: 'claude', stands: 'castle', off: ['Oh, a castle!', 'Oh! A castle!'], on: ['Hello, castle.', 'Nothing has changed here.'], lap: 5.2 },
  { by: 'codex', stands: 'sign', off: ['How often do we retry?', 'Retry? How often?'], on: ['Five attempts. You said so on October 18.', 'Five, with a pause in between.'], lap: 6 },
  { by: 'opencode', stands: 'chest', off: ['Treasure!', 'We’re rich! Again!'], on: ['That chest is empty. I looked.', 'Empty, as noted in May.'], lap: 5.6 },
  { by: 'cursor', stands: 'diver', off: ['Have we met?', 'Hi! I’m new here.'], on: ['Morning, Priya. Same style as last time?', 'Commas at the end, I remember.'], lap: 6.8 },
];
const STANDS = {
  plant: '<path d="M120 196c-6-40-26-50-24-84M124 196c-2-50 14-60 10-106M128 196c8-30 30-36 30-66" fill="none" stroke="#4fa06a" stroke-width="9" stroke-linecap="round"/><path d="M96 130l-14-10M99 150l-16 0M134 112l14-10M131 134l-14-8M157 142l13-4" stroke="#6cc088" stroke-width="7" stroke-linecap="round"/>',
  castle: '<path d="M84 200v-62h12v10h12v-10h34v10h12v-10h12v62z" fill="#a89bc4"/><path d="M108 148v-40h8v8h8v-8h8v8h8v-8h8v40z" fill="#bdb2d6"/><path d="M116 200v-20c0-14 20-14 20 0v20z" fill="#5c5078"/><path d="M128 108V88l18 7-18 7" fill="#e5674e" stroke="#5c5078" stroke-width="2"/>',
  sign: '<path d="M127 200v-70" stroke="#8a5a34" stroke-width="9" stroke-linecap="round"/><path d="M88 100h72l16 16-16 16H88z" fill="#c98a52"/><path d="M100 116h44" stroke="#6b4022" stroke-width="5" stroke-linecap="round" stroke-dasharray="9 7"/>',
  chest: '<path d="M84 160h86v40H84z" fill="#8a5a34"/><path d="M82 160c0-34 90-34 90 0z" fill="#a86f42"/><path d="M84 160h86M104 134v66M150 134v66" stroke="#e2b04c" stroke-width="6"/><circle cx="127" cy="168" r="7" fill="#e2b04c"/>',
  diver: '<path d="M106 200l4-34h34l4 34z" fill="#4b6fa5"/><circle cx="127" cy="142" r="27" fill="#c98a3a"/><circle cx="127" cy="142" r="16" fill="#1d3a50"/><path d="M119 136q5-6 12-5" stroke="#8fd0e8" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M127 115c0-24 20-20 22-44" stroke="#7a4c28" stroke-width="4" fill="none"/>',
};
const FISH = '<svg viewBox="0 0 120 80" aria-hidden="true"><path class="tailfin" d="M34 40C20 18 6 14 2 16c6 12 6 36 0 50 4 2 20-4 32-26z" fill="#f0a03a"/><path d="M52 16c8-16 28-14 34-4L78 24z" fill="#f0a03a"/><path d="M28 40c10-24 34-30 54-28 22 2 34 16 36 28-2 14-14 28-36 28-22 2-44-6-54-28z" fill="#e8702a"/><path d="M58 66c0 10-12 14-16 10 0-8 2-12 6-14z" fill="#f0a03a"/><path d="M84 14c-10 14-10 38 0 52 22-2 32-16 34-26-2-12-14-24-34-26z" fill="#ee8437"/><circle cx="99" cy="33" r="8" fill="#fff"/><circle cx="101" cy="33" r="4.4" fill="#1d1512"/><path class="mouth" d="M111 47q3 1 6-2" stroke="#8f3a12" stroke-width="3" stroke-linecap="round" fill="none"/></svg>';
const bowl = (b, i) => `<li data-by="${b.by}" style="--i:${i}"><div class="sfi__bw"><svg class="sfi__in" viewBox="0 0 254 220" aria-hidden="true"><path d="M52 40C-10 84-2 214 78 214h98c80 0 88-130 26-174z" class="glass"/><path d="M30 66C-2 116 8 208 78 208h98c70 0 80-92 48-142-30 10-66-8-98 0s-66 8-96 0z" class="water"/><path d="M34 190c12-10 30 2 44-4s30-6 46 0 34-6 50 0 34-4 46 6c-12 12-26 16-44 16H78c-18 0-34-6-44-18z" class="sand"/>${STANDS[b.stands]}</svg>
    <span class="sfi__fish"><span>${FISH}</span><i>${logo(b.by)}</i></span><svg class="sfi__out" viewBox="0 0 254 220" aria-hidden="true"><ellipse cx="127" cy="40" rx="75" ry="9" class="rim"/><path d="M36 92c-14 26-12 58 0 80" class="shine"/></svg></div><p>${b.on[0]}</p></li>`;
export const html = `<div class="sfi" data-on><ul>${BOWLS.map(bowl).join('')}</ul><i class="sfi__board" aria-hidden="true"></i>
  <button type="button" class="aui sfi__sw" role="switch" aria-checked="true">${icon('search', 18)}<span>Memory search</span><i></i></button>
  <p class="sfi__s">Real goldfish remember quite well, by the way.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sfi'), swap = el.querySelector('.sfi__sw'), bowls = [...el.querySelectorAll('li')].map((li, i) => ({ ...BOWLS[i], li, fish: li.querySelector('.sfi__fish'), turn: li.querySelector('.sfi__fish > span'), says: li.querySelector('p'), lapNo: -1, box: li.querySelector('.sfi__bw') }));
  let on = STILL, held = false, W = 0; el.toggleAttribute('data-on', on); swap.setAttribute('aria-checked', String(on));
  const be = (v) => { if (on === v) return; on = v; el.toggleAttribute('data-on', v); swap.setAttribute('aria-checked', String(v)); bowls.forEach((b) => { b.lapNo = -1; }); };
  const scene = timeline({ el, still: 0, frame(t) {
    W ||= bowls[0].box.offsetWidth; if (!held && !STILL) be(t % 19 > 8);
    bowls.forEach((b, i) => {
      // One round: along the front from left to right, past the thing in the middle, and back behind it.
      const a = STILL ? 0.25 : (t / b.lap + 0.12 + i * 0.37) % 1, x = -Math.cos(a * TAU), near = Math.sin(a * TAU), size = 0.84 + near * 0.16, right = near > 0;
      b.fish.style.transform = `translate(${(x * W * 0.2).toFixed(1)}px, ${(near * W * 0.055 + Math.sin(t * 2 + i) * 3).toFixed(1)}px) scale(${size.toFixed(3)})`; b.fish.style.zIndex = near > -0.2 ? 2 : 0; b.turn.style.transform = `scaleX(${right ? 1 : -1})`;
      const lap = Math.floor(t / b.lap + 0.12 + i * 0.37), speaks = STILL || (a > 0.05 && a < 0.62), n = `${on}${lap}`; if (speaks && b.lapNo !== n) { b.lapNo = n; const all = on ? b.on : b.off; set(b.says, all[lap % 2]); } b.li.toggleAttribute('data-says', speaks && b.lapNo === n);
    });
  } });
  swap.onclick = () => { held = true; be(!on); if (STILL) bowls.forEach((b) => set(b.says, (on ? b.on : b.off)[0])); scene.redraw(); };
  addEventListener('resize', () => { W = 0; });
}
