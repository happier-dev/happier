// A house without a front door. The burglar walks up to it with his torch, feels along the wall, and goes away again: there is nothing to
// open. Your devices take the wardrobe. There is one on the beach, one on the platform and one on the mountain, and all of them end in
// your living room. Press one to send that device home.
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { device, keys, pose } from './parts.js';

const FLOOR = 340;
/** Where each wardrobe stands and where its device ends up on the rug, in px from the middle. */
const PLACES = [
  { id: 'phone', at: -540, seat: -26, name: 'The beach', say: 'Your phone went in on the beach and came out at home.' },
  { id: 'laptop', at: 340, seat: 34, name: 'The platform', say: 'Your laptop left from platform 4. No ticket, no port, no address to type.' },
  { id: 'tablet', at: 640, seat: 92, name: 'The mountain', say: 'Your tablet is home from the mountain, still in the same conversation.' },
];
const SAY = 'There is no door to knock on, and no open port to try.';
const wardrobe = (k) => `<svg class="sh-war__box" data-box="${k}" viewBox="0 0 110 190" aria-hidden="true"><path d="M8 178v10h14v-10zM88 178v10h14v-10z" fill="#5b2f22"/><rect x="2" y="14" width="106" height="166" rx="5" fill="#7a4230"/><path d="M-2 16C20 0 90 0 112 16v7H-2z" fill="#5b2f22"/><rect x="11" y="28" width="88" height="142" fill="#ffdf9c"/><path d="M11 40h88" stroke="#c98d4a" stroke-width="4"/><path d="M28 41c-10 6-12 40-10 80h22c2-40 0-74-12-80zM82 41c-12 6-14 40-12 80h22c2-40 0-74-10-80z" fill="#c98d4a" opacity=".6"/>
  <g class="sh-war__d sh-war__d--l"><rect x="10" y="27" width="45" height="144" fill="#95553e"/><path d="M17 36h31v56H17zM17 102h31v60H17z" fill="#824735"/><circle cx="49" cy="98" r="3" fill="#ffd98a"/></g><g class="sh-war__d sh-war__d--r"><rect x="55" y="27" width="45" height="144" fill="#95553e"/><path d="M62 36h31v56H62zM62 102h31v60H62z" fill="#824735"/><circle cx="61" cy="98" r="3" fill="#ffd98a"/></g></svg>`;
const LAND = `<svg class="sh-war__land" viewBox="-1100 0 2200 420" aria-hidden="true">${[[-960, 40], [-700, 92], [-420, 30], [-300, 110], [280, 60], [470, 24], [820, 40], [960, 96], [-860, 140], [380, 118]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 3 ? 2 : 3}" fill="#fff" opacity=".6"/>`).join('')}<path d="M-396 34a34 34 0 1 0 40 50 28 28 0 0 1-40-50z" fill="#ffe99b"/>
  <path d="M-1100 292h560c60 0 100 20 130 48h-690z" fill="var(--sea)"/><path d="M-1100 306c30-8 50 8 80 0s50 8 80 0 50 8 80 0 50 8 80 0 50 8 80 0 50 8 80 0" fill="none" stroke="#fff" stroke-width="3" opacity=".3"/><path d="M-1100 ${FLOOR}c200-22 520-34 700 0l40 80h-740z" fill="var(--sand)"/>
  <path d="M-650 338c-8-70-4-120 14-168" fill="none" stroke="#6b4a36" stroke-width="13" stroke-linecap="round"/><path d="M-636 170c-40-34-84-22-102 14 34-14 68-14 102-14zM-636 170c-16-50-62-62-92-42 38 4 66 18 92 42zM-636 170c40-36 86-24 104 10-34-12-66-12-104-10zM-636 170c12-50 58-64 88-44-36 6-62 20-88 44z" fill="#3f8a68"/>
  <path d="M-820 336l50-104 54 104z" fill="#e07a6a"/><path d="M-770 232l-22 104h40z" fill="#fff1dc"/><path d="M-770 226v112" stroke="#6b4a36" stroke-width="5"/>
  <path d="M380 420L640 96l60 62 56-40 344 330v-28z" fill="var(--rock)"/><path d="M640 96l60 62 56-40 74 72-40 14-34-26-40 34-40-36-44 30-40-16z" fill="var(--snow)"/><path d="M-360 ${FLOOR}h800v80h-800z" fill="var(--grass)"/>
  <path d="M440 ${FLOOR - 16}L470 ${FLOOR}V420H1100V318C900 300 700 306 620 ${FLOOR - 16}z" fill="var(--rock-2)"/><path d="M500 ${FLOOR}c80-40 300-50 600-30v14c-280-16-480-6-560 20z" fill="var(--snow)" opacity=".9"/>
  <path d="M258 ${FLOOR - 14}h176v14H258z" fill="#8d8b93"/><path d="M258 ${FLOOR - 14}h176v4H258z" fill="#f4c95d"/><path d="M420 ${FLOOR - 14}V150" stroke="#30333d" stroke-width="7"/><rect x="386" y="126" width="68" height="40" rx="6" fill="#3468c9"/><text x="420" y="154" text-anchor="middle" font-size="24" font-weight="600" fill="#fff">4</text>
  </svg>`;
const HOUSE = `<svg class="sh-war__house" viewBox="-230 -80 460 430" aria-hidden="true"><path d="M112 24h32V90h-32z" fill="#fff1dc"/><path d="M106 16h44v12h-44z" fill="#d9503f"/><path d="M-184 106h368v234h-368z" fill="#fff1dc"/><path d="M-168 112h336v228h-336z" fill="var(--room)"/><path d="M-168 300h336v40h-336z" fill="#a5663f"/><path d="M0 2L222 98c6 4 4 14-5 14h-434c-9 0-11-10-5-14z" fill="#d9503f"/><path d="M0 2L-222 98c-6 4-4 14 5 14H0z" fill="#fff" opacity=".1"/><circle cx="0" cy="66" r="17" fill="#4b2a22"/><circle cx="0" cy="66" r="12" fill="#ffd36e"/>
  <path d="M52 112v24" stroke="#4b2a22" stroke-width="3"/><path d="M28 156l10-22h28l10 22z" fill="#e8a02f"/><path d="M28 156h48l44 180H-16z" fill="#ffe7a8" opacity=".2"/><rect x="104" y="150" width="48" height="60" rx="4" fill="#4b2a22"/><rect x="109" y="155" width="38" height="50" fill="#7c93d9"/><path d="M109 190l14-16 10 10 14-20v41h-38z" fill="#3f8a68"/><ellipse cx="42" cy="322" rx="112" ry="12" fill="#3f6fb0"/><ellipse cx="42" cy="322" rx="92" ry="8" fill="none" stroke="#f4e3c4" stroke-width="3" stroke-dasharray="10 7"/></svg>`;
const BURGLAR = `<svg class="sh-war__b" viewBox="0 0 120 190" aria-hidden="true"><path class="sh-war__beam" d="M104 104L180 70v72z" fill="#ffe99b" opacity=".28"/><g class="sh-leg sh-leg--a" style="transform-origin:52px 130px"><path d="M52 126v52" stroke="#23252f" stroke-width="16" stroke-linecap="round"/><path d="M44 186c0-9 24-9 26 0z" fill="#0f1015"/></g><g class="sh-leg sh-leg--b" style="transform-origin:70px 130px"><path d="M70 126v52" stroke="#1a1c24" stroke-width="16" stroke-linecap="round"/><path d="M62 186c0-9 24-9 26 0z" fill="#0f1015"/></g>
  <g class="sh-body"><path d="M36 88c0-14 48-14 48 0l5 50c-14 8-44 8-58 0z" fill="#f2efe9"/><path d="M36 94c14 6 34 6 49 0M34 108c16 6 38 6 53 0M33 122c18 6 40 6 55 0" stroke="#23252f" stroke-width="7" fill="none"/><path d="M12 96c-14 14-14 40 6 44s28-14 22-32-18-22-28-12z" fill="#a98d62"/><path d="M34 92L18 92" stroke="#7d6642" stroke-width="5"/><path d="M76 96c8 8 16 10 26 8" stroke="#f2efe9" stroke-width="13" fill="none" stroke-linecap="round"/><path d="M98 98l18-5v18l-18-4z" fill="#4a4e5c"/>
    <path d="M38 50c0-34 46-34 46 0v10c0 28-46 28-46 0z" fill="#f0c19c"/><path d="M36 46c-2-40 50-40 50-2-14 4-34 5-50 2z" fill="#23252f"/><path d="M38 50h46v14c-14 5-32 5-46 0z" fill="#23252f"/><g class="sh-war__eyes"><circle cx="58" cy="57" r="5.500" fill="#fff"/><circle cx="75" cy="57" r="5.500" fill="#fff"/><circle cx="60" cy="57" r="2.600" fill="#111"/><circle cx="77" cy="57" r="2.600" fill="#111"/></g><path d="M60 76q8-5 14 0" stroke="#7b4720" stroke-width="2.600" fill="none" stroke-linecap="round"/></g></svg>`.replace(/(\d\.\d)00/g, '$1');

export const html = `<div class="sh sh-war"><div class="sh-war__s"><div class="sh-war__w">${LAND}${HOUSE}<div class="sh-war__h">${wardrobe('home')}</div>${PLACES.map((p, i) => `<button type="button" class="sh-war__o" style="--x:${p.at}px" data-i="${i}" aria-label="Send your ${p.id} home from ${p.name.toLowerCase()}">${wardrobe(i)}</button>`).join('')}
    ${PLACES.map((p) => `<div class="sh-war__v" data-v="${p.id}" style="transform:translate(${p.seat}px, ${FLOOR - 4}px)">${device(p.id)}</div>`).join('')}<div class="sh-war__n">${BURGLAR}<i>?</i></div></div></div>
  ${keys('Send a device home from', PLACES.map((p) => p.name), -1)}<p class="sh-say ed-reserve"><span aria-live="polite">${SAY}</span>${reserveHTML([SAY, ...PLACES.map((p) => p.say)])}</p></div>`;

/** One trip, in seconds: to the wardrobe, in and shut, out at home, onto the rug. */
const TRIP = { walk: 0.7, in: 1.1, out: 1.6, end: 2.3 }, HOME = -110;
export function mount(host) {
  const el = host.querySelector('.sh-war'), world = el.querySelector('.sh-war__w'), boxes = [...el.querySelectorAll('.sh-war__o')], names = [...el.querySelectorAll('.sh-keys button')], hall = el.querySelector('.sh-war__h'), nodes = [...el.querySelectorAll('.sh-war__v')], thief = el.querySelector('.sh-war__n'), told = el.querySelector('.sh-say span');
  const began = PLACES.map(() => (STILL ? -99 : null)); let now = 0, next = 0.4, turn = 0, held = false, view = 0, look = 0;
  const send = (i) => { began[i] = STILL ? -99 : now; look = i; press(names, i); set(told, PLACES[i].say); };
  const scene = timeline({ el, frame(t, dt) {
    now = t; let hallOpen = 0;
    if (!held && !STILL && t > next) { if (turn === 3) { began.fill(null); press(names, -1); turn = 0; next = t + 1.6; set(told, SAY); } else { send(turn); turn += 1; next = t + (turn === 3 ? 5 : 3.1); } }
    PLACES.forEach((p, i) => {
      const u = began[i] === null ? -1 : t - began[i], wait = p.at + (i === 2 ? -84 : 86), node = nodes[i]; let x, go = 0, shown = 1, flip = -1;
      if (u < 0) { x = wait; flip = i === 2 ? 1 : -1; } else if (u < TRIP.walk) { x = wait + (p.at - wait) * (u / TRIP.walk); go = 1; flip = i === 2 ? 1 : -1; } else if (u < TRIP.in) { x = p.at; shown = 1 - clamp((u - TRIP.walk) / 0.3); }
      else if (u < TRIP.out) { x = HOME; shown = clamp((u - TRIP.in - 0.15) / 0.3); flip = 1; } else if (u < TRIP.end) { x = HOME + (p.seat - HOME) * ((u - TRIP.out) / (TRIP.end - TRIP.out)); go = 1; flip = 1; } else { x = p.seat; flip = 1; }
      if (STILL) x = p.seat;
      const s = 0.72 * (0.5 + shown / 2); node.style.opacity = shown.toFixed(2); node.style.transform = `translate(${x.toFixed(1)}px, ${FLOOR - 4}px) scale(${(s * flip).toFixed(3)}, ${s.toFixed(3)})`; pose(node, t + i, go, 0);
      boxes[i].style.setProperty('--open', (u >= 0 && u < TRIP.in + 0.2 ? Math.min(clamp(u / 0.3), clamp((TRIP.in + 0.2 - u) / 0.3)) : 0).toFixed(2)); if (u >= TRIP.in - 0.2 && u < TRIP.out + 0.5) hallOpen = Math.max(hallOpen, Math.min(clamp((u - TRIP.in + 0.2) / 0.3), clamp((TRIP.out + 0.5 - u) / 0.3)));
    });
    hall.style.setProperty('--open', hallOpen.toFixed(2));
    // He comes, shines along the wall, scratches his head, and leaves the way he came.
    const q = STILL ? 3 : (t + 1.2) % 8, far = -470, wall = -300, bx = q < 1.6 ? far + (wall - far) * (q / 1.6) : q < 5.2 ? wall : wall + (far - wall) * clamp((q - 5.2) / 1.8), goes = q < 1.6 || (q > 5.2 && q < 7) ? 1 : 0, back = q > 5.2;
    pose(thief, t, goes * 0.8, 0); thief.style.transform = `translate(${bx.toFixed(1)}px, ${FLOOR}px) scaleX(${back ? -1 : 1})`; thief.style.setProperty('--beam', `${(q > 1.6 && !back ? Math.sin((q - 1.6) * 2.6) * 16 : 4).toFixed(1)}deg`); thief.style.opacity = clamp(Math.min(q / 0.4, (7.2 - q) / 0.4)); thief.toggleAttribute('data-huh', q > 3.2 && q < 5.4);
    const want = innerWidth < 820 ? -(STILL ? -90 : (began[look] !== null && t - began[look] < 1.1 ? PLACES[look].at : -90)) : 0; view = STILL || !dt ? want : view + (want - view) * Math.min(1, dt * 6); world.style.setProperty('--view', `${view.toFixed(1)}px`);
  } });
  [boxes, names].forEach((list) => list.forEach((b, i) => { b.onclick = () => { held = true; send(i); if (STILL) scene.redraw(); }; }));
}
