// A car wash for mail. Every mail is a car and its number plate is the sender. At the gate the plate is checked; one that only looks like
// yours, moustache and all, is sent back. The others go through the brushes: quoted history, signatures and tracking pixels come off, the
// attachment on the trailer stays, and the agent gets a clean message.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, run, hash, TAU } from '../scene.js';
import { agent } from '../teams/people.js';
import { keys } from './parts.js';

const MAILS = [
  { from: 'maya@acme.dev', plate: 'acme.dev', says: ['The plate belongs to acme.dev, so the gate opens.', 'Quoted history, the signature and a tracking pixel stay behind.', 'Clean, and in a new session. The attachment is still there.'] },
  { from: 'billing@acme-dev.co', plate: 'acme-dev.co', fake: true, says: ['The plate says acme-dev.co. That isn’t acme.dev.', 'A look-alike domain. Stopped before any agent saw it.'] },
];
const wheel = (x) => `<g class="w" style="transform-origin:${x}px 92px"><circle cx="${x}" cy="92" r="17" fill="#23252d"/><circle cx="${x}" cy="92" r="7.5" fill="#b9bec9"/><path d="M${x} 84v16M${x - 8} 92h16" stroke="#23252d" stroke-width="2.4"/></g>`;
const car = (m, i) => `<div class="cwa__c${m.fake ? ' cwa__c--fake' : ''}" data-car="${i}"><svg viewBox="0 0 320 112" aria-hidden="true">
    <path d="M8 74h70v-26h-62a8 8 0 0 0-8 8z" fill="${m.fake ? '#6b6f80' : '#e6b25c'}"/><path d="M78 74h22" stroke="#23252d" stroke-width="5"/><path d="M32 40v-14a8 8 0 0 1 16 0v18a4.5 4.5 0 0 1-9 0V28" fill="none" stroke="#5a6072" stroke-width="3.5" stroke-linecap="round"/><g class="w" style="transform-origin:42px 94px"><circle cx="42" cy="94" r="13" fill="#23252d"/><circle cx="42" cy="94" r="5.5" fill="#b9bec9"/></g>
    <path d="M104 90V48c0-6 4-10 10-10h32l22-26c3-4 7-5 12-5h62c6 0 10 3 12 8l12 25c22 3 44 8 46 26v18c0 4-3 6-6 6z" fill="#fff"/><path d="M160 38l19-21h26v21zM214 38V17h24l11 21z" fill="#9fc6ea"/>
    <path d="M112 46l88 30 104-22" fill="none" stroke="#c9ced9" stroke-width="3" stroke-linejoin="round"/><circle cx="296" cy="62" r="9.5" fill="#fff" stroke="#23252d" stroke-width="2.5"/><circle cx="299" cy="62" r="4" fill="#23252d"/><circle cx="272" cy="58" r="9.5" fill="#fff" stroke="#23252d" stroke-width="2.5"/><circle cx="275" cy="58" r="4" fill="#23252d"/>
    ${m.fake ? '<path d="M284 78c-10-9-26-4-32 5 10 1 22 3 32-3 8 6 18 5 28 2-5-8-19-13-28-4z" fill="#3a2418"/>' : '<path d="M276 80q9 6 20 1" fill="none" stroke="#23252d" stroke-width="2.6" stroke-linecap="round"/>'}${wheel(142)}${wheel(256)}</svg>
  <b class="cwa__n">${m.plate}</b>${m.fake ? '' : '<ul class="cwa__m"><li style="left:26%;top:6%;--r:-6deg">On Tue, Ana wrote: &gt; &gt;</li><li style="left:44%;top:-19%;--r:3deg">Sent from my phone</li><li style="left:60%;top:16%;--r:-3deg">tracking pixel</li></ul><svg class="cwa__u" viewBox="0 0 320 112" aria-hidden="true"><path d="M108 84c4-16 18-6 26-14s18 4 14 14zM206 46c10-9 26 2 20 10s-22 4-20-10zM232 84c6-13 20-4 30-10s22 2 16 11zM168 30c5-6 14-1 11 5s-13 3-11-5z" fill="#7c5a3c"/><circle cx="196" cy="80" r="5" fill="#7c5a3c"/><circle cx="290" cy="44" r="4" fill="#7c5a3c"/></svg>'}</div>`;

/** The town behind the road: roofs in one quiet colour, repeated from edge to edge. */
const TOWN = `<svg class="cwa__o" aria-hidden="true"><defs><pattern id="cwa-t" width="860" height="170" patternUnits="userSpaceOnUse"><path d="M0 170V96h70V60h84v110zM154 170V84l46-34 46 34v86zM262 170V30h62v-18h24v158zM348 170V74h110v96zM474 170v-68l58-40 58 40v68zM606 170V48h92v122zM698 170V92h70v-24h74v102z"/></pattern></defs><rect width="100%" height="170" fill="url(#cwa-t)"/></svg>`;

export const html = `<div class="cwa" data-s="clean"><div class="cwa__s">${TOWN}<div class="cwa__w">
      <div class="cwa__g"><p>Only <b>acme.dev</b></p><i class="cwa__l"></i><i class="cwa__a"></i></div>
      <div class="cwa__h cwa__h--back" aria-hidden="true"></div>${MAILS.map(car).join('')}
      <div class="cwa__h" aria-hidden="true">${[0, 1, 2].map((i) => `<i class="cwa__b" style="--i:${i}"></i>`).join('')}<span>Wash</span></div><canvas aria-hidden="true"></canvas>
      <div class="cwa__r">${agent('claude')}<p><small>Maya, by email</small>Is rc.3 ready to tag, or should we hold for the migration check?</p></div></div></div>
  ${keys('Send a mail from', MAILS.map((m) => m.from))}<p class="cwa__t ed-reserve"><span aria-live="polite">${MAILS[0].says[2]}</span>${reserveHTML(MAILS.flatMap((m) => m.says))}</p></div>`;

/** Where things stand on the road, from the middle of the scene, in px: the car's nose stops there. */
const GATE = -300, IN = 60, OUT = 420;
/** Each leg of a trip: until when, from, to, and what the scene says from then on. */
const TRIPS = [
  { len: 9.4, legs: [[0, 0.9, null, GATE], [1.5, 2.4, GATE, IN], [4, 4.9, IN, OUT], [8.3, 9.3, OUT, 1500]], says: [[0.7, 0], [2.3, 1], [4.6, 2]], state: [[0, 'idle'], [0.8, 'ok'], [2.2, 'wash'], [4.1, 'clean'], [8.3, 'idle']] },
  { len: 6.6, legs: [[0, 0.9, null, GATE], [3.6, 4.8, GATE, -1500]], says: [[0.7, 0], [2, 1]], state: [[0, 'idle'], [0.9, 'no'], [4.4, 'idle']] },
];
export function mount(host) {
  const el = host.querySelector('.cwa'), world = el.querySelector('.cwa__w'), canvas = el.querySelector('canvas'), cars = [...el.querySelectorAll('.cwa__c')], buttons = [...el.querySelectorAll('.c-keys button')], told = el.querySelector('.cwa__t span'), dirt = el.querySelector('.cwa__m'), mud = el.querySelector('.cwa__u');
  let at = 0, since = STILL ? 0 : -0.2, now = 0, width = 0, foam = [], owed = 0, wide = 0, size = 1, turn = 0;
  const go = (i, t = now) => { at = i; since = t; press(buttons, i); };
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    layout(w) { wide = w; size = innerWidth >= 1500 ? 1.2 : 1; width = cars[0].offsetWidth; },
    frame(c, t, dt) {
      now = t; const trip = TRIPS[at]; let u = STILL ? (at ? 2.5 : 6) : t - since; if (!STILL && u > trip.len) { go(1 - at); u = 0; }
      const edge = innerWidth / 2 / size + 30; let x = -edge; for (const [a, b, p, q] of trip.legs) if (u >= a) { const k = (u - a) / (b - a); x = p === null ? -edge + (q + edge) * (1 - (1 - clamp(k)) ** 2.4) : p + (q - p) * (Math.abs(q) > 1000 ? clamp(k) ** 2 : ease(k)); }
      const state = trip.state.findLast(([a]) => u >= a)[1]; if (el.dataset.s !== state) el.dataset.s = state;
      cars.forEach((node, i) => { const mine = i === at; node.style.visibility = mine ? 'visible' : 'hidden'; if (!mine) return; const shake = state === 'wash' ? Math.sin(t * 38) * 1.2 : 0; node.style.transform = `translate(${(x - width).toFixed(1)}px, ${shake.toFixed(1)}px)`; node.style.setProperty('--turn', `${(((x * 360) / (TAU * 17 * (width / 320))) % 360).toFixed(0)}deg`); });
      const washed = at ? 0 : clamp((u - 2.4) / 1.4); dirt.style.opacity = 1 - clamp((washed - 0.15) * 2); dirt.style.transform = `translateY(${(washed * 46).toFixed(1)}px)`; mud.style.opacity = 1 - washed;
      const line = trip.says.findLast(([a]) => u >= a); const text = MAILS[at].says[line ? line[1] : 0]; if (told.textContent !== text) told.textContent = text;
      // On a phone the road slides along, so the car stays in sight.
      const view = innerWidth < 1024 ? -clamp(x - width * 0.45 + 96 * clamp((x - IN) / (OUT - IN)), -460, 390) : 0; world.style.transform = `scale(${size}) translateX(${view.toFixed(1)}px)`;
      if (state === 'wash' && dt) { owed += dt * 46; while (owed > 1) { owed -= 1; foam.push({ x: wide / 2 - 150 + hash(turn, 1) * 300, y: 250 - hash(turn, 2) * 150, r: 7 + hash(turn, 3) * 17, a: 0, s: 14 + hash(turn, 4) * 26 }); turn += 1; } }
      foam = foam.filter((f) => { f.a += dt; f.y += f.s * dt * (f.a > 0.5 ? 1.3 : -0.4); const k = clamp(f.a / 0.18) * clamp((1.5 - f.a) / 0.5); if (f.a > 1.5) return false; c.globalAlpha = 0.92 * k; c.fillStyle = '#fff'; c.beginPath(); c.arc(f.x, f.y, f.r * clamp(f.a / 0.18), 0, TAU); c.fill(); c.globalAlpha = 0.5 * k; c.fillStyle = '#bfe3f7'; c.beginPath(); c.arc(f.x + f.r * 0.25, f.y + f.r * 0.25, f.r * 0.55, 0, TAU); c.fill(); return true; }); c.globalAlpha = 1;
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
