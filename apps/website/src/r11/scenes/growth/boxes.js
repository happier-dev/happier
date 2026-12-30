// Two weeks of posts as a row of jack-in-the-boxes. Time walks along the row with its lantern; the crank of the next box starts to turn, you
// know what is coming, and out it jumps with its post. One box stays shut: its computer was asleep, and a post that missed its hour never
// comes late by surprise. Wednesday's box is yours to move, or to tape shut.
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { glyph, reserveHTML } from './parts.js';

const GAP = 262, C = { x: '#2a2a2e', linkedin: '#0a66c2', bluesky: '#1185fe', instagram: '#d6296b', devto: '#3b3d45', mastodon: '#6364ff' };
const BOXES = [
  { net: 'linkedin', day: 'Fri, Nov 27', time: '8:30', who: 'Northwind Coffee', text: 'What we learned shipping 4,000 subscriptions a month from one small roastery.', side: '#e5a43a' },
  { net: 'x', day: 'Mon, Nov 30', time: '14:02', who: '@northwindcoffee', text: 'This week’s single origin: a washed Ethiopia from Guji, with peach and black tea. Roasting Monday.', side: '#4f9b74' },
  { net: 'x', day: 'Wed, Dec 3', time: '9:00', who: '@northwindcoffee · 3 posts', text: 'Subscriptions got simpler. Pick a roast and a size, choose every one, two or four weeks…', side: '#d8574b', mine: true },
  { net: 'instagram', day: 'Sat, Dec 5', time: '10:00', who: '@northwindcoffee', text: 'Three bags, one parcel. The table is set for Saturday’s tasting.', side: '#5b8fd0' },
  { net: 'devto', day: 'Tue, Dec 8', time: '18:00', who: 'From a laptop', text: 'Its laptop was asleep. Post it now, or pick another time.', side: '#8b7fc9', missed: true },
  { net: 'bluesky', day: 'Thu, Dec 10', time: '14:00', who: '@northwind.coffee', text: 'New pour-over guide: 15 grams, 250 of water, three minutes, and why the bloom matters.', side: '#e5a43a' },
  { net: 'mastodon', day: 'Next week', time: 'your call', who: '3 ideas from your agent', text: 'Drafts, marked as ideas. Edit them, give them a day, or throw them away.', side: '#4f9b74', idea: true },
];
const X = (i) => (i - 3) * GAP, FLOOR = 470, TOP = 348;
/** What Wednesday's box can do: a time, and how far along the row it moves. */
const WHEN = [['Wed, 9:00', 'Wed, Dec 3', '9:00', 0], ['Wed, 13:00', 'Wed, Dec 3', '13:00', 26], ['Thu, 9:00', 'Thu, Dec 4', '9:00', 78], ['Cancel post', 'Wed, Dec 3', 'cancelled', 0]];
const star = (x, y, r, f) => `<path transform="translate(${x} ${y}) scale(${r})" d="M0-10l2.900 6.500 7.100.7-5.300 4.700 1.600 6.900L0 5.200l-6.300 3.600 1.600-6.900-5.300-4.700 7.100-.7z" fill="${f}"/>`;
const box = (b, i) => `<g data-box="${i}" transform="translate(${X(i)} 0)"><g class="jack"><path class="coil" d="" fill="none" stroke="#e8dfd2" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><g class="head"><path d="M-44-34C-66-74-48-98-36-104-30-84-18-78 0-78s30-6 36-26c12 6 30 30 8 70z" fill="${b.side}"/><circle cx="-37" cy="-106" r="8" fill="#ffe08a"/><circle cx="37" cy="-106" r="8" fill="#ffe08a"/><circle cy="-36" r="43" fill="${C[b.net]}" stroke="rgba(255,255,255,.35)" stroke-width="2"/>${`<svg x="-22" y="-58" width="44" height="44" color="#fff" ${glyph(b.net).slice(5)}`}<path d="M-34 6q8 14 17 0 8 14 17 0 8 14 17 0 9 14 17 0v-6h-68z" fill="#fff"/></g></g>
    <path d="M-72 ${TOP}h144v${FLOOR - TOP}H-72z" fill="${b.side}"/><path d="M-72 ${TOP}h144v12H-72zM-72 ${FLOOR - 12}h144v12H-72z" fill="rgba(0,0,0,.18)"/>${star(-38, TOP + 60, 1.5, 'rgba(255,255,255,.75)')}${star(0, TOP + 60, 2.3, '#fff')}${star(38, TOP + 60, 1.5, 'rgba(255,255,255,.75)')}
    <g class="crank" style="transform-origin:82px ${TOP + 62}px"><path d="M72 ${TOP + 62}h16v-26h14" fill="none" stroke="#f4efe4" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="106" cy="${TOP + 36}" r="8" fill="#ffe08a"/></g>
    <g class="lid" style="transform-origin:-72px ${TOP}px"><path d="M-78 ${TOP - 13}h156v15H-78z" fill="${b.side}"/><path d="M-78 ${TOP - 13}h156v15H-78z" fill="rgba(255,255,255,.22)"/></g>${b.mine ? `<g class="tape"><path d="M-16 ${TOP - 18}h32v52h-32z" fill="#f4efe4" opacity=".92"/><path d="M-10 ${TOP + 4}l20 18M10 ${TOP + 4}l-20 18" stroke="#c94f3d" stroke-width="5" stroke-linecap="round"/></g>` : ''}
    ${b.missed ? `<g class="nap"><path d="M-40 ${TOP - 20}h80l8 8h-96z" fill="#c9ced6"/><path d="M-34 ${TOP - 26}h68v6h-68z" fill="#8e95a1"/><g fill="#fff"><text x="30" y="${TOP - 38}">z</text><text x="44" y="${TOP - 56}">z</text><text x="62" y="${TOP - 78}">z</text></g></g>` : ''}</g>`;
const LAMP = '<g class="lamp"><path d="M0 60V0" stroke="#f4efe4" stroke-width="5" stroke-linecap="round" transform="translate(0 396)"/><circle cy="384" r="26" fill="#ffe08a" opacity=".22"/><path d="M-13 370h26l4 30h-34z" fill="#ffe08a"/><path d="M-10 370q10-16 20 0z" fill="#8a6a2f"/><path d="M-18 400h36v7h-36z" fill="#8a6a2f"/></g>';
const count = (out, wait, missed) => `Campaign “Skip a week”: <b>${out} out</b>, ${wait} scheduled${missed ? ', 1 missed' : ''}. Its tag counts the visits all of them bring.`;

export const html = `<div class="gjk"><div class="gjk__s"><div class="gjk__w"><svg viewBox="-960 0 1920 520" aria-hidden="true"><path d="M-2400 ${FLOOR}h4800v90h-4800z" fill="var(--floor)"/>${BOXES.map(box).join('')}${LAMP}</svg>
    ${BOXES.map((b, i) => `<div class="gjk__b${b.missed ? ' is-missed' : b.idea ? ' is-idea' : ''}" data-say="${i}" style="left:${X(i) + 960}px"><p><small>${b.who}</small>${b.text}</p></div><p class="gjk__d" data-day="${i}" style="left:${X(i) + 960}px"><b>${b.day}</b><span>${b.time}</span></p>`).join('')}</div></div>
  <div class="g-keys" role="group" aria-label="Wednesday’s post">${WHEN.map(([t], i) => `<button type="button" aria-pressed="${!i}">${t}</button>`).join('')}</div>
  <p class="g-told ed-reserve"><span>${count(5, 0, true)}</span>${reserveHTML([count(5, 0, true)])}</p></div>`;

const FROM = -1000, TO = 940, WALK = 8.4, LEN = 12;
export function mount(host) {
  const el = host.querySelector('.gjk'), world = el.querySelector('.gjk__w'), all = [...el.querySelectorAll('[data-box]')], parts = all.map((g) => ({ g, coil: g.querySelector('.coil'), head: g.querySelector('.head'), lid: g.querySelector('.lid'), crank: g.querySelector('.crank') })), says = [...el.querySelectorAll('[data-say]')], days = [...el.querySelectorAll('[data-day]')], lamp = el.querySelector('.lamp'), buttons = [...el.querySelectorAll('.g-keys button')], line = el.querySelector('.g-told span');
  let began = 0, when = 0, moved = 0, last = '', pan = null; const turn = BOXES.map(() => 0);
  const scene = timeline({ el, still: 11, frame(t, dt) {
    let u = STILL ? 11 : t - began; if (u > LEN) { began = t; u = 0; } const now = FROM + (TO - FROM) * clamp(u / WALK), shut = ease((u - LEN + 0.6) / 0.6); moved = STILL ? WHEN[when][3] : moved + (WHEN[when][3] - moved) * Math.min(1, dt * 8);
    let out = 0, wait = 0, missed = false;
    BOXES.forEach((b, i) => {
      const x = X(i) + (b.mine ? moved : 0), p = parts[i], due = (x - FROM) / (TO - FROM) * WALK, v = u - due, off = b.mine && when === 3, never = b.missed || off; if (b.mine) p.g.setAttribute('transform', `translate(${x.toFixed(1)} 0)`);
      const near = !never && !b.idea && v > -1 && v < 0; turn[i] += near ? dt * 760 : 0; p.crank.style.transform = `rotate(${(turn[i] % 360).toFixed(0)}deg)`; const shake = near && v > -0.5 ? Math.sin(t * 42) * 2.2 : 0; if (!b.mine) p.g.setAttribute('transform', `translate(${(x + shake).toFixed(1)} 0)`);
      // Out it comes, overshoots, and nods itself still.
      const pop = never || v < 0 ? 0 : b.idea ? 0.3 * ease(v / 0.4) : v < 0.16 ? (v / 0.16) * 1.22 : 1 + Math.exp(-(v - 0.16) * 3.6) * Math.cos((v - 0.16) * 15) * 0.22, k = pop * (1 - shut), H = 118 * k, tilt = k > 0 ? Math.sin(t * 2.4 + i) * 4 + (v < 1.6 ? Math.sin(v * 15) * 9 * Math.exp(-v * 2.2) : 0) : 0;
      let d = `M0 ${TOP + 40}`; const n = 8, base = TOP + 40, end = TOP + 6 - H; for (let c = 1; c <= n; c += 1) d += `L${(c % 2 ? 26 : -26) + Math.sin((tilt * Math.PI) / 180) * H * (c / n)} ${(base + (end - base) * (c / n)).toFixed(1)}`; p.coil.setAttribute('d', k > 0.02 ? d : '');
      p.head.setAttribute('transform', `translate(${(Math.sin((tilt * Math.PI) / 180) * H).toFixed(1)} ${(TOP + 78 - (H + 78) * Math.min(1, k * 1.15)).toFixed(1)}) rotate(${tilt.toFixed(1)}) scale(${(0.6 + 0.4 * Math.min(1, k)).toFixed(3)})`); p.head.style.opacity = k > 0.04 ? 1 : 0;
      p.lid.style.transform = `rotate(${(-Math.min(1, k * (b.idea ? 0.9 : 1.6)) * (b.idea ? 60 : 112)).toFixed(1)}deg)`; p.g.toggleAttribute('data-taped', off);
      const talk = (b.missed ? clamp((v - 0.1) / 0.25) : off ? 0 : clamp((v - 0.25) / 0.25)) * (1 - shut); says[i].style.opacity = talk.toFixed(2); says[i].style.transform = `translate(calc(-50% + ${b.mine ? moved.toFixed(0) : 0}px), ${((1 - talk) * 8).toFixed(1)}px)`; if (b.mine) days[i].style.transform = `translateX(calc(-50% + ${moved.toFixed(0)}px))`;
      if (b.idea || off) return; if (v >= 0) { if (b.missed) missed = true; else out += 1; } else wait += 1;
    });
    const words = count(out, wait, missed); if (words !== last) { last = words; line.innerHTML = words; }
    lamp.setAttribute('transform', `translate(${(now + 132).toFixed(1)} ${(-Math.abs(Math.sin(t * 6)) * (u < WALK ? 5 : 0)).toFixed(1)})`); lamp.style.opacity = (1 - shut) * clamp(u / 0.3);
    const wide = innerWidth, size = wide < 820 ? 0.86 : 1, spare = Math.max(0, (1840 * size - wide) / 2) / size, ahead = BOXES.findIndex((_, i) => u < ((X(i) - FROM) / (TO - FROM)) * WALK + 0.75), aim = STILL ? X(2) : X(ahead < 0 ? 6 : ahead), to = spare ? clamp(-aim, -spare, spare) : 0; pan = pan === null || STILL ? to : pan + (to - pan) * Math.min(1, dt * 5); world.style.setProperty('--pan', `${pan.toFixed(1)}px`);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { when = i; press(buttons, i); set(days[2].lastChild, WHEN[i][2]); set(days[2].firstChild, WHEN[i][1]); if (!STILL) began = scene.t - ((X(2) - 330 - FROM) / (TO - FROM)) * WALK; scene.redraw(); }; });
}
