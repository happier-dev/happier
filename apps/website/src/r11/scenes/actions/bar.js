// A cocktail bar with the classics on the board, and your own drink under them. It is mixed from what you choose: a name, an agent, a
// machine and a prompt from your library. One press and it stands in front of an issue; or a whole tray goes round.
import { STILL, clamp, ease, hash, press, set, timeline } from '../scene.js';
import { mark } from '../markup.js';
import { buddy, keys } from './parts.js';

const CLASSICS = ['Ask', 'Fix', 'Review'], OWN = 'Fix with a test first';
const MIX = [['Preset', 'Careful Codex'], ['Runs on', 'build-box'], ['Prompt', 'Fix with a failing test first']];
const GUESTS = [['Issue', 'Cart empty after login'], ['Error', 'cart.items is undefined'], ['Issue', 'Wrong day on receipt'], ['Failed deploy', 'web-app, build 4182'], ['Pull request', '#212 fails a check']];
const COLOURS = ['#e2674a', '#f0b23c', '#2f9a72', '#8d6bd1', '#3aa6b9', '#d65f8f'];
const bottle = (n, i) => { const h = 58 + hash(i, 2) * 26, w = 20 + hash(i, 4) * 9; return `<path d="M${n * 38 + 6} 96v-${(h * 0.6).toFixed(0)}q0-9 ${(w * 0.3).toFixed(0)}-12v-${(h * 0.28).toFixed(0)}h${(w * 0.4).toFixed(0)}v${(h * 0.28).toFixed(0)}q${(w * 0.3).toFixed(0)} 3 ${(w * 0.3).toFixed(0)} 12v${(h * 0.6).toFixed(0)}z" fill="${COLOURS[Math.floor(hash(i, 6) * 6)]}" opacity="${(0.55 + hash(i, 8) * 0.4).toFixed(2)}"/>`; };
const shelf = (s) => `<svg class="cb__sh" viewBox="0 0 1976 104" preserveAspectRatio="xMidYMax slice" aria-hidden="true">${Array.from({ length: 52 }, (_, i) => bottle(i, i + s)).join('')}<path d="M0 96h1976v8H0z" fill="var(--wood2)"/></svg>`;
const DRINK = '<svg viewBox="0 0 60 84" aria-hidden="true"><path d="M40 6L28 44" stroke="#f4efe4" stroke-width="3" stroke-linecap="round"/><path d="M4 16h52L30 50z" fill="#fff" opacity=".28"/><path class="wet" d="M12 26h36L30 50z" fill="#f0b23c"/><path d="M30 50v26M16 78h28" stroke="#e9e4f4" stroke-width="4" stroke-linecap="round"/><path d="M22 10q12-14 26 0z" fill="#e2674a"/><circle cx="16" cy="22" r="6" fill="#7bbf5a"/></svg>';
const SHAKER = '<svg class="cb__k" viewBox="0 0 60 100" aria-hidden="true"><path d="M20 4h20l4 18H16z" fill="#f2f4f8"/><path d="M12 22h36l4 14H8z" fill="#cfd5e0"/><path d="M8 36h44l-6 60H14z" fill="#e4e8ef"/><path d="M16 40l5 52" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>';

export const html = `<div class="cb" data-many="0"><div class="cb__s">${shelf(0)}${shelf(60)}
    <div class="cb__m"><p>On the menu</p><ul>${CLASSICS.map((c) => `<li>${c}</li>`).join('')}<li class="cb__o"><b>${OWN}</b><span>your own</span></li></ul></div>
    <div class="cb__y" style="--c:#f0ece2">${buddy('happier')}${SHAKER}</div><ol class="cb__i">${MIX.map(([k, v], i) => `<li style="--i:${i}"><small>${k}</small><b>${v}</b></li>`).join('')}</ol>
    <i class="cb__c" aria-hidden="true"></i>${GUESTS.map(([k, v], i) => `<div class="cb__g" data-served${i ? '' : ' data-first'}><p><small>${k}</small><b>${v}</b></p><em>${mark('codex')}Session started</em></div>`).join('')}${GUESTS.map(() => `<i class="cb__d" aria-hidden="true">${DRINK}</i>`).join('')}</div>
  ${keys('Who gets one', ['One, please', 'A round for everybody'])}</div>`;

/** Seconds: three ingredients go in, it is shaken, and the glasses slide along the bar. */
const IN = 0.5, SHAKE = 2.1, SERVE = 3.1, SLIDE = 0.85, LAP = 6.8;
export function mount(host) {
  const el = host.querySelector('.cb'), stage = el.querySelector('.cb__s'), me = el.querySelector('.cb__y'), shaker = el.querySelector('.cb__k'), mix = [...el.querySelectorAll('.cb__i li')], guests = [...el.querySelectorAll('.cb__g')], glasses = [...el.querySelectorAll('.cb__d')], buttons = [...el.querySelectorAll('.a-k button')];
  let many = 0, one = 0, began = 0, held = false, scene;
  const go = (m) => { many = m; el.dataset.many = m; began = scene ? scene.t : 0; press(buttons, m); };
  scene = timeline({ el, still: 0, frame(t) {
    let u = STILL ? LAP - 0.6 : t - began; if (!STILL && u > LAP) { one = (one + 1) % guests.length; if (!held) go(many ? 0 : 1); else began = t; u = 0; }
    const from = me.offsetLeft + me.offsetWidth * 0.7, seen = guests.map((g) => g.offsetWidth), first = seen[one] ? one : 0;
    mix.forEach((m, i) => { const k = ease(clamp((u - 0.6 - i * IN) / 0.45)); m.style.setProperty('--k', k.toFixed(3)); m.toggleAttribute('data-in', k >= 1 && u < SERVE); });
    const s = u > SHAKE && u < SERVE && !STILL; shaker.style.transform = s ? `translate(${(Math.sin(t * 31) * 7).toFixed(1)}px, ${(-14 - Math.abs(Math.cos(t * 31)) * 12).toFixed(1)}px) rotate(${(Math.sin(t * 31) * 24).toFixed(0)}deg)` : ''; me.firstElementChild.style.transform = s ? `translateY(${(-Math.abs(Math.sin(t * 15)) * 4).toFixed(1)}px)` : '';
    glasses.forEach((g, i) => {
      const gets = seen[i] && (many || i === first), k = gets ? clamp((u - SERVE - (many ? i * 0.16 : 0)) / SLIDE) : 0, to = guests[i].offsetLeft + guests[i].offsetWidth / 2, x = from + (to - from) * (1 - (1 - k) ** 3);
      g.style.transform = `translateX(${x.toFixed(1)}px) rotate(${(Math.sin(k * Math.PI * 3) * (1 - k) * 9).toFixed(1)}deg)`; g.style.opacity = !gets ? 0 : clamp(k * 8).toFixed(2); guests[i].toggleAttribute('data-served', gets && k > 0.97);
    });
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; if (!i) one = (one + 1) % guests.length; go(i); scene.redraw(); }; });
}
