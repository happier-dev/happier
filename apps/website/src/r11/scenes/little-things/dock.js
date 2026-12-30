// A new haircut. The App's icon changes in the dock, as it does on a computer while Happier is open, and the icons next to it have noticed.
// The eight icons are the App's own (settings/appearance/appIcon); the neighbours are nobody's, only a clock, a camera, a calculator.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';

/** What the neighbours say: [who, what]. */
const LOOKS = [
  { id: 'default', name: 'Happier', says: [['mail', 'There you are again.']], text: '<b>Happier.</b> The one everybody starts with.' },
  { id: 'night', name: 'Night', says: [['clock', 'Very slimming.']], text: '<b>Night.</b> For everybody.' },
  { id: 'paper', name: 'Paper', says: [['notes', 'Excuse me. That’s my look.']], text: '<b>Paper.</b> A thank-you to supporters.' },
  { id: 'gold', name: 'Gold', says: [['calc', 'And how much was that?']], text: '<b>Gold.</b> A thank-you to supporters.' },
  { id: 'aurora', name: 'Aurora', says: [['camera', 'Hold still. Smile!']], text: '<b>Aurora.</b> A thank-you to supporters.' },
  { id: 'sunrise', name: 'Sunrise', says: [['clock', 'At this hour?']], text: '<b>Sunrise.</b> A thank-you to supporters.' },
  { id: 'blueprint', name: 'Blueprint', says: [['maps', 'I’m lost. Where’s the door?']], text: '<b>Blueprint.</b> A thank-you to supporters.' },
  { id: 'pixel', name: 'Pixel', says: [['camera', 'You’re out of focus.']], text: '<b>Pixel.</b> A thank-you to supporters.' },
];
const eyes = (x, y, gap = 24, r = 8.5) => `<g class="dc__e"><circle cx="${x - gap / 2}" cy="${y}" r="${r}" fill="#fff"/><circle cx="${x + gap / 2}" cy="${y}" r="${r}" fill="#fff"/><g class="dc__pp"><circle cx="${x - gap / 2}" cy="${y}" r="${r * 0.5}" fill="#1d1b1a"/><circle cx="${x + gap / 2}" cy="${y}" r="${r * 0.5}" fill="#1d1b1a"/></g></g>`;
const mouth = (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>`;
const tile = (fill, body) => `<svg viewBox="0 0 100 100" aria-hidden="true"><rect width="100" height="100" rx="23" fill="${fill}"/>${body}</svg>`;
const NEIGHBOURS = {
  weather: tile('#5aa7e8', `<circle cx="66" cy="34" r="17" fill="#ffd45c"/><path d="M26 74a14 14 0 0 1 4-27 20 20 0 0 1 38 4 12 12 0 0 1 4 23z" fill="#fff"/><g color="#33536e">${eyes(49, 58, 20, 6.5)}${mouth('M43 69q6 4 12 0')}</g>`),
  music: tile('#e8505f', `<path d="M40 68V32l32-7v35" fill="none" stroke="#fff" stroke-width="6" stroke-linejoin="round"/><circle cx="32" cy="69" r="9" fill="#fff"/><circle cx="64" cy="61" r="9" fill="#fff"/><g color="#fff">${eyes(56, 44, 18, 6.5)}</g>`),
  mail: tile('#3f7ee0', `<rect x="17" y="28" width="66" height="46" rx="8" fill="#fff"/><path d="M20 33l30 22 30-22" fill="none" stroke="#a9c3ee" stroke-width="4"/><g color="#3f5f96">${eyes(50, 55, 24, 7.5)}${mouth('M44 67q6 4 12 0')}</g>`),
  calendar: tile('#fbf8f2', `<path d="M0 23A23 23 0 0 1 23 0h54a23 23 0 0 1 23 23v7H0z" fill="#e5533d"/><g color="#33302c"><text x="50" y="92" text-anchor="middle" font-size="22" font-weight="600" fill="currentColor">29</text>${eyes(50, 50, 28, 9.5)}</g>`),
  clock: tile('#201d1c', `<circle cx="50" cy="50" r="36" fill="#fff"/><g color="#201d1c">${eyes(50, 44, 24, 8)}<path d="M50 66l-15-3M50 66l11 7" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/><circle cx="50" cy="66" r="3" fill="#e5533d"/></g>`),
  camera: tile('#8f8a86', `<rect x="14" y="30" width="72" height="46" rx="10" fill="#33302e"/><path d="M36 30l5-9h18l5 9z" fill="#33302e"/><circle cx="50" cy="53" r="18" fill="#5f88a8"/><g class="dc__e"><circle cx="50" cy="53" r="12" fill="#fff"/><g class="dc__pp"><circle cx="50" cy="53" r="6" fill="#1d1b1a"/></g></g><circle cx="76" cy="39" r="4" fill="#ffd45c"/>`),
  calc: tile('#3a3633', `<rect x="20" y="16" width="60" height="25" rx="6" fill="#cfe3c4"/><g color="#33402c">${eyes(50, 28, 24, 7)}</g>${[0, 1, 2, 3, 4, 5].map((i) => `<rect x="${20 + (i % 3) * 22}" y="${49 + Math.floor(i / 3) * 19}" width="16" height="13" rx="4" fill="${i === 5 ? '#f09a3e' : '#726c67'}"/>`).join('')}`),
  notes: tile('#f6d565', `<path d="M14 24h72v52a10 10 0 0 1-10 10H24a10 10 0 0 1-10-10z" fill="#fffdf4"/><path d="M24 72h52M24 80h34" stroke="#d8cda6" stroke-width="3.5"/><g color="#6b5a1f">${eyes(50, 44, 26, 8.5)}${mouth('M42 60q8 5 16 0')}</g>`),
  maps: tile('#8fcf96', `<path d="M0 62l42-20 58 26v-22L48 24 0 44z" fill="#fff"/><path d="M58 0l18 100h14L74 0z" fill="#ffd45c"/><path d="M50 78c-16-20-20-28-20-36a20 20 0 0 1 40 0c0 8-4 16-20 36z" fill="#e5533d"/><g color="#fff">${eyes(50, 42, 17, 6.5)}</g>`),
  phone: tile('#48b862', `<path d="M31 24c-8 6-8 14-3 25 6 13 17 23 30 27 9 3 15 0 18-7l-15-11-7 6c-8-4-14-10-18-18l6-7z" fill="#fff"/><g color="#1f5c2d">${eyes(63, 35, 20, 7)}</g>`),
};
const ORDER = ['phone', 'weather', 'mail', 'camera', 'clock', '', 'calc', 'notes', 'maps', 'calendar', 'music'];
const src = (id) => `/r11/media/little-things/icons/${id}.webp`;
export const html = `<div class="dc"><div class="dc__band"><ul class="dc__d" aria-hidden="true">${ORDER.map((id, i) => (id ? `<li data-icon="${id}" style="--far:${Math.abs(i - 5)};--way:${Math.sign(5 - i)}"><q></q>${NEIGHBOURS[id]}</li>` : `<li class="dc__me"><span><img src="${src('gold')}" alt="" width="216" height="216" decoding="async"></span></li>`)).join('')}</ul></div>
  <div class="dc__k" role="group" aria-label="App icon">${LOOKS.map((l) => `<button type="button" aria-pressed="${l.id === 'gold'}" aria-label="${l.name}"><img src="${src(l.id)}" alt="" width="216" height="216" loading="lazy" decoding="async"></button>`).join('')}</div>
  <p class="dc__t ed-reserve"><span aria-live="polite">${LOOKS[3].text}</span>${reserveHTML(LOOKS.map((l) => l.text))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.dc'), me = el.querySelector('.dc__me span'), img = me.firstElementChild, keys = [...el.querySelectorAll('.dc__k button')], text = el.querySelector('.dc__t > span'); let i = 3, held = false, next = 0.2;
  const wear = (n) => {
    i = n; press(keys, n); text.innerHTML = LOOKS[n].text; el.querySelectorAll('q').forEach((q) => { q.textContent = ''; q.toggleAttribute('data-on', false); });
    const change = () => { img.src = src(LOOKS[n].id); LOOKS[n].says.forEach(([who, words]) => { const q = el.querySelector(`[data-icon="${who}"] q`); q.textContent = words; q.toggleAttribute('data-on', true); }); el.toggleAttribute('data-look', false); void el.offsetWidth; el.toggleAttribute('data-look', true); };
    if (STILL || !me.animate) { change(); return; }
    me.animate([{ transform: 'none' }, { transform: 'translateY(-34px) rotateY(90deg) scale(1.08)' }], { duration: 190, easing: 'ease-in' }).onfinish = () => { if (i !== n) return; change(); me.animate([{ transform: 'translateY(-34px) rotateY(-90deg) scale(1.08)' }, { transform: 'translateY(-8px) rotateY(0)', offset: 0.7 }, { transform: 'none' }], { duration: 380, easing: 'ease-out' }); };
  };
  keys.forEach((k, n) => { k.onclick = () => { held = true; wear(n); }; });
  if (STILL) { wear(3); return; }
  timeline({ el, frame(t) { if (!held && t > next) { next = t + 3; wear((i + 1) % LOOKS.length); } } });
}
