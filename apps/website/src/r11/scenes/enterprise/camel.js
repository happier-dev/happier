// A camel on the beach. Everybody gets a ride on it, Maya never lets go of the rope, and nobody takes the camel home. Somebody who is off
// the list stands there when it comes round again.
import { STILL, TAU, clamp, ease, lerp, set, timeline } from '../scene.js';
import { PEOPLE, agent, person, sign } from '../teams/people.js';
import { go, say, tell } from './parts.js';

const RIDERS = ['ana', 'jonas', 'ben', 'priya', 'jules', 'sam'], BEN = 2, FIRST_X = 392, NEXT = 106, R = 262, HOME = 0.4;
const leg = (x, i, back) => `<g class="en-ca__l" data-i="${i}" style="transform-origin:${x}px 190px"><path d="M${x} 184c-2 30 4 44 0 92" fill="none" stroke="${back ? '#a8703c' : '#c98d52'}" stroke-width="17" stroke-linecap="round"/><path d="M${x - 15} 288c0-13 30-13 30 0z" fill="#7a4e28"/></g>`;
const CAMEL = `<svg class="en-ca__c" viewBox="0 0 330 292" aria-hidden="true">${leg(140, 0, true)}${leg(262, 1, true)}<path d="M302 132c22 6 20 40 14 58" fill="none" stroke="#a8703c" stroke-width="6" stroke-linecap="round"/><path d="M310 186l14-2-6 24z" fill="#6b4022"/>
  <g class="en-ca__r"></g><path d="M118 176c-48 14-66-22-60-92" fill="none" stroke="#c98d52" stroke-width="33" stroke-linecap="round"/><path d="M98 152c0-26 20-32 34-36 4-34 34-50 50-14 8 14 36 14 44 0 14-36 46-22 50 14 28 6 36 28 32 56-4 26-30 32-60 32h-90c-40 0-60-18-60-52z" fill="#d79c5f"/>
  <path d="M134 114c4-30 30-44 46-12M226 100c14-34 42-20 48 12" fill="none" stroke="#a8703c" stroke-width="5" stroke-linecap="round"/>
  <path d="M10 82c-6-18 12-34 36-34 24-2 38 10 34 28-3 14-22 20-40 20-14 0-26-2-30-14z" fill="#d79c5f"/><path d="M6 78c-4 12 6 20 20 18" fill="none" stroke="#a8703c" stroke-width="4" stroke-linecap="round"/><path d="M66 50c2-14 16-16 18-4-2 8-8 12-14 12z" fill="#b87a41"/><path d="M50 46c4-12 22-14 30 2z" fill="#8a5730"/><circle cx="47" cy="66" r="7" fill="#fff"/><circle cx="45" cy="68" r="3.6" fill="#2b1a10"/><path d="M38 64c4-7 14-8 18 0z" fill="#c98d52"/><path d="M38 64l-6-3M42 60l-4-6M48 58l-1-6" stroke="#5c3a1e" stroke-width="2.4" stroke-linecap="round"/><circle cx="17" cy="70" r="2.2" fill="#7a4e28"/>${leg(118, 2)}${leg(284, 3)}</svg>`;
const CLOTH = `<svg class="en-ca__b" viewBox="0 0 330 292" aria-hidden="true"><path d="M166 108c22 12 52 12 74 0l12 80c-30 10-68 10-98 0z" fill="#e0503f"/><path d="M155 181c30 10 66 10 96 0l2 11c-32 11-68 11-100 0z" fill="#ffd166"/><g stroke="#ffd166" stroke-width="4" stroke-linecap="round"><path d="M164 196v10M184 201v10M203 202v10M222 201v10M242 196v10"/></g><circle cx="203" cy="150" r="23" fill="#fff"/>${sign('claude', 187, 134, 32, '#c8603a')}</svg>`;
const PALM = '<svg class="en-ca__p" viewBox="0 0 200 330" aria-hidden="true"><path d="M92 326c10-90 12-160 4-226" fill="none" stroke="#8a5a34" stroke-width="17" stroke-linecap="round"/><g fill="#3f8f57"><path d="M98 96C60 60 26 66 4 104c34-14 60-10 94-8zM98 96c-6-50-40-70-78-62 34 8 54 28 78 62zM98 96c-2-52 26-80 66-78-30 16-44 40-66 78zM98 96c34-36 72-34 96 2-32-14-60-8-96-2z"/></g><path d="M98 96c26-6 58 10 70 48-22-26-42-36-70-48zM98 96C70 96 44 116 38 152c16-28 34-42 60-56z" fill="#2f7a48"/><circle cx="90" cy="104" r="9" fill="#6b4022"/><circle cx="106" cy="106" r="9" fill="#7a4e28"/></svg>';
const SHADE = '<svg class="en-ca__s" viewBox="0 0 260 250" aria-hidden="true"><path d="M130 40v206" stroke="#fff" stroke-width="8"/><path d="M6 96C24 12 236 12 254 96z" fill="#fff"/><path d="M6 96C16 46 76 28 130 32c-26 8-44 34-50 64zM254 96c-10-50-70-68-124-64 26 8 44 34 50 64z" fill="#2f9aa8"/><circle cx="130" cy="30" r="6" fill="#ffd166"/></svg>';
const CASTLE = '<svg class="en-ca__z" viewBox="0 0 160 110" aria-hidden="true"><path d="M8 108l14-56h26l6 20h52l6-20h26l14 56z" fill="#e0a95e"/><path d="M20 52v-10h8v6h8v-6h8v6h6v4zM110 52v-10h8v6h8v-6h8v6h6v4z" fill="#e0a95e"/><path d="M68 108V92c0-16 24-16 24 0v16z" fill="#a8703c"/><path d="M80 72V34l20 8-20 8" fill="#e0503f" stroke="#7a4e28" stroke-width="3"/></svg>';
const SAYS = { ride: (n) => `<b>${n} has a ride.</b> The session runs on the account, through the machine that holds the key.`, off: '<b>Ben is off the list.</b> His next ride doesn’t start, and the others go on.' };
const bather = (id, x) => `<li style="left:${x}px">${agent(id)}</li>`;

export const html = `<div class="en en-ca"><div class="en-stage" style="--h:430"><div class="en-world"><i class="en-ca__w" aria-hidden="true"></i><i class="en-ca__g" aria-hidden="true"></i>${PALM}${SHADE}${CASTLE}<ol class="en-ca__o" aria-hidden="true">${bather('codex', -720)}${bather('antigravity', -580)}</ol>
  <div class="en-ca__t"><i class="en-ca__y" aria-hidden="true">${person('maya', { full: true, arm: 'hold' })}</i><svg class="en-ca__x" viewBox="0 0 120 80" aria-hidden="true"><path d="M2 40q50 44 112-18" fill="none" stroke="#7a4e28" stroke-width="5" stroke-linecap="round"/></svg>${CAMEL}<i class="en-ca__u" aria-hidden="true"></i>${CLOTH}<p class="en-bub en-ca__no">No.</p><p class="en-bub en-ca__ask">Can I take it home?</p></div>
  <ol class="en-ca__q">${RIDERS.map((id, i) => `<li data-i="${i}" style="transform:translate(${FIRST_X + i * NEXT}px, 0)">${person(id, { full: true })}<b>${PEOPLE[id].name}</b>${i === BEN ? '<p class="en-bub">But I’m next!</p>' : ''}</li>`).join('')}</ol></div></div>
  ${go('Take Ben off the list', ['Take Ben off the list', 'Put Ben back on it'])}${say(SAYS.ride('Ana'), [SAYS.ride('Priya'), SAYS.off])}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-ca'), team = el.querySelector('.en-ca__t'), legs = [...el.querySelectorAll('.en-ca__l')], folk = [...el.querySelectorAll('.en-ca__q li')], button = el.querySelector('.en-go'), label = button.querySelector('.ed-reserve > span'), told = el.querySelector('.en-say span'), no = el.querySelector('.en-ca__no'), asks = el.querySelector('.en-ca__ask'), slot = el.querySelector('.en-ca__u'), world = el.querySelector('.en-world');
  let line = RIDERS.map((_, i) => i), rider = 0, since = 0, now = 0, off = false, wide = 0, cam = 230; const seat = folk.map((_, i) => FIRST_X + i * NEXT), RIDE = 5.2;
  line = line.filter((i) => i !== rider);
  const nextUp = () => { line.push(rider); rider = line.find((i) => !(off && i === BEN)); line = line.filter((i) => i !== rider); since = now; tell(told, off && line[0] === BEN ? SAYS.off : SAYS.ride(PEOPLE[RIDERS[rider]].name)); };
  const scene = timeline({ el, frame(t, dt) {
    now = t; wide ||= el.offsetWidth; let u = t - since; if (!STILL && u > RIDE + 0.55) { const was = rider; nextUp(); seat[was] = -60 + R * 0.92; slot.innerHTML = ''; slot.dataset.who = ''; u = 0; }
    // Once round: to the left in front of the parasol, and back behind it.
    const q = STILL ? 0.3 : clamp((u - 0.5) / (RIDE - 0.5)), a = HOME + ease(q) * TAU, x = Math.cos(a) * R - 70, near = Math.sin(a), size = 0.86 + near * 0.14, face = clamp(near * 7, -1, 1), walk = STILL ? 0.6 : q > 0 && q < 1 ? t * 9 : 0, y = near * 34 - (walk ? Math.abs(Math.sin(walk)) * 5 : 0), turn = Math.abs(face) < 0.08 ? 0.08 : face;
    team.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(size * turn).toFixed(3)}, ${size.toFixed(3)})`; team.style.zIndex = near > 0 ? 3 : 0; legs.forEach((l, i) => { l.style.transform = `rotate(${(Math.sin(walk + [0, Math.PI, Math.PI, 0][i]) * 16 * (walk ? 1 : 0)).toFixed(1)}deg)`; }); no.style.transform = asks.style.transform = `scaleX(${face < 0 ? -1 : 1})`;
    folk.forEach((li, i) => {
      if (i === rider) { // up on its back, and along with it
        const up = STILL ? 1 : ease(clamp(u / 0.45)); li.style.transform = `translate(${lerp(seat[i], x - 12, up).toFixed(1)}px, ${(up * -98 - Math.sin(up * Math.PI) * 60).toFixed(1)}px)`; li.style.zIndex = 3; li.toggleAttribute('data-up', up === 1);
        if (up === 1 && slot.dataset.who !== RIDERS[i]) { slot.dataset.who = RIDERS[i]; slot.innerHTML = person(RIDERS[i]); } asks.toggleAttribute('data-says', i === 1 && q > 0.12 && q < 0.46); return;
      }
      li.toggleAttribute('data-up', false); li.toggleAttribute('data-says', off && i === BEN && line[0] === BEN && u > 0.4 && u < 3.4); li.style.zIndex = 2;
      const place = FIRST_X + line.indexOf(i) * NEXT;
      seat[i] = STILL ? place : seat[i] + clamp(place - seat[i], -520 * dt, 620 * dt); const moving = Math.abs(place - seat[i]) > 2; li.style.transform = `translate(${seat[i].toFixed(1)}px, ${moving && !STILL ? (-Math.abs(Math.sin(t * 12)) * 9).toFixed(1) : 0}px)`;
    });
    no.toggleAttribute('data-says', rider === 1 && q > 0.26 && q < 0.46); if (rider !== 1) asks.removeAttribute('data-says'); cam += ((q > 0 && q < 1 ? x - 75 * face : 230) - cam) * (dt ? Math.min(1, dt * 7) : 1); world.style.setProperty('--cam', wide < 820 ? `${(-cam).toFixed(1)}px` : '0px');
  } });
  button.onclick = () => { off = !off; set(label, off ? 'Put Ben back on it' : 'Take Ben off the list'); if (off) tell(told, SAYS.off); if (STILL && off) folk[BEN].setAttribute('data-says', ''); scene.redraw(); };
  addEventListener('resize', () => { wide = 0; });
}
