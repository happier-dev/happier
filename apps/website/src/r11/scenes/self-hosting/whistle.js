// A new phone on a hill. It whistles, and your Homes come running over the grass on their own legs and sit down round it; on the phone they
// appear in the list. Unlink one, whistle again, and that one stays where it was. The house that was never linked doesn't even look up.
import * as A from '../../engines/aui.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { home, pose } from './parts.js';

const GROUND = 300;
/** Each Home: how the app lists it, its colours, where it comes from and where it sits, in px from the middle. */
const HOMES = [
  { name: 'Personal Home', sub: 'Connected', on: true, sign: 'P', roof: '#2f9a63', from: -980, seat: -330, size: 0.95 },
  { name: 'Work Home', sub: 'Connected', on: true, sign: 'W', roof: '#3f74cf', from: 1000, seat: 320, size: 1.12 },
  { name: 'Lab Home', sub: 'Was working · 18 min ago', sign: 'L', roof: '#c08327', from: -1180, seat: -520, size: 0.74 },
  { name: 'Acme', sub: 'Found through your sign-in', sign: 'A', roof: '#c9414f', from: 1220, seat: 530, size: 1, ask: true },
];
const SAYS = { call: 'Sign in on a new phone, choose Find your Homes, and they come.', all: 'Four Homes, ready to open. Acme asks you to sign in first.', cut: 'Acme is unlinked, so it stays away. Devices that are signed in to it stay signed in.' };
const row = (h, i) => `<li data-h="${i}"><i style="--c:${h.roof}">${h.sign}</i><span><b>${h.name}</b><small${h.on ? ' class="on"' : ''}>${h.sub}</small></span>${h.ask ? '<em>Sign in</em>' : A.icon('chevR', 13)}</li>`;

export const html = `<div class="sh sh-whi"><div class="sh-whi__s"><svg class="sh-whi__land" viewBox="-1200 0 2400 460" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path d="M-1200 230C-900 130-640 150-420 220S100 170 420 200 900 120 1200 190V460H-1200z" fill="var(--hill)"/><g transform="translate(742 176)"><path d="M-26 0v-26L0-46 26-26V0z" fill="#e9dcc6"/><path d="M-34-24L0-52 34-24z" fill="#7b7f8c"/><path d="M-12-18h8v9h-8zM5-18h8v9H5z" fill="#5a4636"/></g><path d="M-1200 ${GROUND + 20}C-700 ${GROUND - 44} 700 ${GROUND - 44} 1200 ${GROUND + 20}V460H-1200z" fill="var(--grass)"/>${Array.from({ length: 34 }, (_, i) => { const x = -1160 + i * 71, y = 326 + ((i * 37) % 90); return `<path d="M${x} ${y}c-2-9-5-12-8-14M${x} ${y}c0-11 1-15 3-18M${x} ${y}c2-7 6-10 10-11" stroke="var(--blade)" stroke-width="3" fill="none" stroke-linecap="round"/>`; }).join('')}</svg>
    <div class="sh-whi__w">${HOMES.map((h, i) => `<div class="sh-whi__h" data-k="${i}" style="transform:translate(${h.seat}px, ${GROUND}px) scale(${h.size})">${home({ roof: h.roof, sign: h.sign })}</div>`).join('')}
      <div class="sh-whi__p"><div class="sh-whi__f"><p><b>Homes</b><span>9:41</span></p><h4>Your Homes</h4><ul>${HOMES.map(row).join('')}</ul><div class="sh-whi__add">Add a Home</div></div><i class="sh-whi__n" aria-hidden="true">♪</i><i class="sh-whi__n" aria-hidden="true">♫</i><i class="sh-whi__n" aria-hidden="true">♪</i></div></div></div>
  <div class="sh-whi__k"><button type="button" class="sh-go">Find your Homes</button><button type="button" class="sh-alt" aria-pressed="false">Unlink Acme</button></div><p class="sh-say ed-reserve"><span aria-live="polite">${SAYS.all}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sh-whi'), nodes = [...el.querySelectorAll('.sh-whi__h')], rows = [...el.querySelectorAll('.sh-whi__f li')], notes = [...el.querySelectorAll('.sh-whi__n')], [call, cut] = el.querySelectorAll('button'), told = el.querySelector('.sh-say span'); let since = STILL ? -99 : 0, now = 0, off = false, held = false;
  const whistle = () => { since = STILL ? -99 : now; };
  const scene = timeline({ el, frame(t) {
    now = t; const u = t - since; if (!held && !STILL && u > 9) whistle(); const phone = innerWidth < 820;
    HOMES.forEach((h, i) => {
      const stays = off && h.ask, start = 0.55 + i * 0.28, run = clamp((u - start) / 1.5), k = STILL ? 1 : run, seat = phone ? [-190, 192, -168, 178][i] : h.seat, side = Math.sign(seat), x = stays ? side * (phone ? 150 : 760) : h.from + (seat - h.from) * (1 - (1 - k) ** 1.7), there = stays || k >= 1;
      const y = GROUND + (stays ? -78 : [4, 6, 30, 26][i] * (phone ? 2.6 : 1)), s = (stays ? 0.5 : h.size) * (phone ? 0.52 : 1);
      nodes[i].style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(-side * s).toFixed(3)}, ${s.toFixed(3)})`; nodes[i].style.opacity = u < 0.4 && !STILL && !stays ? 0 : 1; pose(nodes[i], t + i, there ? 0 : 1, there ? (STILL || stays ? 1 : ease((u - start - 1.55) / 0.3)) : 0);
      nodes[i].style.setProperty('--sx', -side); rows[i].toggleAttribute('data-in', !stays && (STILL || u > start + 1.1)); rows[i].toggleAttribute('data-off', stays);
    });
    notes.forEach((n, i) => { const q = clamp((u - 0.08 - i * 0.2) / 1.1); n.style.opacity = q > 0 && q < 1 ? Math.min(1, (1 - q) * 2) : 0; n.style.transform = `translate(${(i % 2 ? -1 : 1) * (100 + q * 90 + i * 18)}px, ${-40 - q * 90}px) rotate(${(i - 1) * 14}deg)`; });
    set(told, off ? SAYS.cut : u < 2.4 && !STILL ? SAYS.call : SAYS.all);
  } });
  call.onclick = () => { held = true; whistle(); scene.redraw(); }; cut.onclick = () => { held = true; off = !off; cut.setAttribute('aria-pressed', String(off)); set(cut, off ? 'Link Acme again' : 'Unlink Acme'); whistle(); scene.redraw(); };
}
