// A passport for a laptop, photo and all: no smiling allowed. A certificate is exactly that, and your company decides what it is good for.
// The stamps say it: let the device in, sign the person in, or both. The small print says what it is never good for.
import { STILL, clamp, press, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { keys } from './parts.js';

/** A laptop, a phone, a tablet and a server that try to look serious. */
const serious = (y) => `<g fill="#23262f"><circle cx="-13" cy="${y}" r="3.4"/><circle cx="13" cy="${y}" r="3.4"/></g><path d="M-9 ${y + 14}h18M-19 ${y - 9}l11 2M19 ${y - 9}l-11 2" stroke="#23262f" stroke-width="2.6" stroke-linecap="round" fill="none"/>`;
const FACE = {
  laptop: `<path d="M-46 72c0-22 14-30 46-30s46 8 46 30z" fill="#4a5a78"/><path d="M-14 42l14 14 14-14" fill="#fff"/><path d="M-4 54h8l3 18H-7z" fill="#c9414f"/><rect x="-38" y="-32" width="76" height="54" rx="6" fill="#2b2e38"/><rect x="-32" y="-26" width="64" height="42" rx="3" fill="#a9c9ee"/><path d="M-46 22h92l5 9h-102z" fill="#c4c8d2"/>${serious(-10)}`,
  phone: `<path d="M-38 72c0-20 12-28 38-28s38 8 38 28z" fill="#8d6bd1"/><rect x="-24" y="-40" width="48" height="84" rx="9" fill="#2b2e38"/><rect x="-19" y="-35" width="38" height="74" rx="6" fill="#f3c7a6"/>${serious(-8)}`,
  tablet: `<path d="M-42 72c0-20 12-28 42-28s42 8 42 28z" fill="#3f9b74"/><rect x="-34" y="-36" width="68" height="80" rx="8" fill="#2b2e38"/><rect x="-28" y="-30" width="56" height="68" rx="4" fill="#ffe3a3"/>${serious(-4)}`,
  server: `<path d="M-46 72c0-16 14-22 46-22s46 6 46 22z" fill="#5a5f6e"/><rect x="-30" y="-40" width="60" height="92" rx="5" fill="#3a3f4c"/><path d="M-22-30h44M-22 32h44M-22 42h44" stroke="#6b7284" stroke-width="5"/><rect x="-24" y="-22" width="48" height="44" rx="4" fill="#bfe3c8"/>${serious(-6)}`,
};
const photo = (id, w) => `<svg class="mi-pass__f" width="${w}" viewBox="-52 -52 104 124" aria-hidden="true"><rect x="-52" y="-52" width="104" height="124" fill="#e9edf2"/>${FACE[id]}</svg>`;
const SEAL = '<svg class="mi-pass__e" viewBox="-40 -40 80 80" aria-hidden="true"><circle r="34" fill="none" stroke="currentColor" stroke-width="3"/><path d="M0-22L19-11V11L0 22-19 11V-11z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M0-22V22M-19-11L19 11M19-11L-19 11" stroke="currentColor" stroke-width="2"/></svg>';
/** The other passports in the pile, from the sides to the middle: [whose, x, turn, open]. */
const PILE = [['phone', -610, -9, true], ['', -800, 12], ['', -478, 17], ['tablet', 612, 7, true], ['', 806, -11], ['', 474, -15], ['server', -990, 6, true], ['server', 990, -7, true]];
const other = ([id, x, r, open]) => `<div class="mi-pass__o${open ? ' mi-pass__o--open' : ''}" style="left:${x}px;transform:rotate(${r}deg)" aria-hidden="true">${open ? `${photo(id, 88)}<p><b></b><b></b><b></b></p>` : `${SEAL}<span>Certificate</span>`}</div>`;
const WAYS = [
  { name: 'Let the device in', stamps: [1, 0], say: 'Only devices you gave one can reach your server. People still sign in with their own account.' },
  { name: 'Sign the person in', stamps: [0, 1], say: 'It names one person. Happier opens already signed in.' },
  { name: 'Both', stamps: [1, 1], say: 'This laptop may come in, and Maya is signed in when it does.' },
];

export const html = `<div class="mi mi-pass" data-way="2"><div class="mi-pass__s"><div class="mi-pass__w">${PILE.map(other).join('')}<div class="mi-pass__b">
      <div class="mi-pass__l">${photo('laptop', 128)}<dl><div><dt>Holder</dt><dd>Maya’s work laptop</dd></div><div><dt>Belongs to</dt><dd>Maya Chen</dd></div><div><dt>Issued by</dt><dd>Northstar Studio</dd></div></dl><p aria-hidden="true">P&lt;NORTHSTAR&lt;&lt;LAPTOP&lt;&lt;MAYA&lt;&lt;&lt;&lt;&lt;&lt;<br>CERT&lt;7F3A&lt;&lt;WORK&lt;&lt;&lt;&lt;&lt;&lt;&lt;&lt;&lt;&lt;&lt;&lt;</p></div>
      <div class="mi-pass__r"><strong data-on>Device<br>may enter</strong><strong data-on>Signs in<br>Maya Chen</strong><p><b>Not good for</b> joining a Team, becoming an admin or opening encrypted work.</p></div></div>
    <svg class="mi-pass__h" viewBox="0 0 120 150" aria-hidden="true"><rect x="8" y="112" width="104" height="26" rx="6" fill="#3a2a24"/><rect x="14" y="136" width="92" height="8" fill="#b3313c"/><path d="M42 112c0-20 10-26 10-46h16c0 20 10 26 10 46z" fill="#8a5a3c"/><circle cx="60" cy="42" r="28" fill="#8a5a3c"/><circle cx="51" cy="33" r="8" fill="#fff" opacity=".22"/></svg></div></div>
  ${keys('What the certificate is good for', WAYS.map((w) => w.name), 2)}<p class="mi-say ed-reserve"><span aria-live="polite">${WAYS[2].say}</span>${reserveHTML(WAYS.map((w) => w.say))}</p></div>`;

/** Where the two stamps land, in px from the middle of the desk. */
const SPOTS = [[96, 92], [178, 188]];
export function mount(host) {
  const el = host.querySelector('.mi-pass'), hand = el.querySelector('.mi-pass__h'), book = el.querySelector('.mi-pass__b'), prints = [...el.querySelectorAll('strong')], buttons = [...el.querySelectorAll('.mi-keys button')], told = el.querySelector('.mi-say span'); let way = 2, since = STILL ? -99 : 0, now = 0, held = false;
  const pick = (i) => { way = i; since = STILL ? -99 : now; el.dataset.way = i; press(buttons, i); told.innerHTML = WAYS[i].say; };
  const scene = timeline({ el, frame(t) {
    now = t; const u = t - since, jobs = WAYS[way].stamps.map((on, i) => (on ? i : -1)).filter((i) => i >= 0); if (!held && !STILL && u > 4) pick((way + 1) % 3);
    let x = 330, y = 40, hit = 0; prints.forEach((p, i) => { const k = jobs.indexOf(i), on = k >= 0 && (STILL || u > 0.62 + k * 0.75); p.toggleAttribute('data-on', on); });
    if (!STILL) jobs.forEach((i, k) => { const q = u - 0.2 - k * 0.75; if (q < 0 || q > 0.75) return; const [sx, sy] = SPOTS[i], go = clamp(q / 0.3), fall = clamp((q - 0.3) / 0.12), up = clamp((q - 0.5) / 0.25), from = k ? SPOTS[jobs[k - 1]] : [330, 40]; x = from[0] + (sx - from[0]) * go; y = (k ? from[1] : 40) + (sy - (k ? from[1] : 40)) * go - 60 * Math.sin(go * Math.PI / 2) * (1 - fall) - up * 60; hit = fall && !up ? 1 : 0; });
    hand.style.transform = `translate(${x.toFixed(1)}px, ${(y - 116).toFixed(1)}px)`; book.style.transform = `translateY(${hit * 3}px) rotate(-1.2deg)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i); scene.redraw(); }; });
}
