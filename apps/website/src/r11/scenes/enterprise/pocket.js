// Jonas's last day, at the reception. He hands in his badge, and everything else hangs on it: one pull, and it all comes out of his pockets
// on the same string. What he made stays on the wall, with his name under it.
import { STILL, TAU, clamp, ease, hash, lerp, set, timeline } from '../scene.js';
import { person, sign } from '../teams/people.js';
import { go, say, tell } from './parts.js';

const tag = (text, hue) => `<path d="M-46-17h80l14 17-14 17h-80z" fill="${hue}"/><circle cx="36" r="4.400" fill="#3a2f5c"/><text x="-6" y="5.500" text-anchor="middle" font-size="15" font-weight="500" fill="#25202b">${text}</text>`.replace('4.400', '4.4').replace('5.500', '5.5');
/** What hangs on the string, in the order it comes out. */
const THINGS = [
  '<rect x="-24" y="-31" width="48" height="62" rx="7" fill="#fff"/><path d="M-24-24a7 7 0 0 1 7-7h34a7 7 0 0 1 7 7v7h-48z" fill="#e8a13a"/><circle cy="-3" r="10" fill="#f3cfb3"/><path d="M-10-5c0-13 20-13 20 0-7-4-13-4-20 0z" fill="#c98b3f"/><path d="M-14 18h28M-9 24h18" stroke="#8d8796" stroke-width="3.4" stroke-linecap="round"/>',
  '<path d="M-36-26h72v46h-72z" fill="#c3c7d2"/><path d="M-31-21h62v36h-62z" fill="#1b1d28"/><path d="M-45 20h90l-6 8h-78z" fill="#9ea3b2"/>',
  tag('API token', '#ffe27a'),
  '<rect x="-17" y="-32" width="34" height="64" rx="7" fill="#1b1d28"/><rect x="-13" y="-27" width="26" height="54" rx="3" fill="#7c9cff"/>',
  `<rect x="-33" y="-22" width="66" height="44" rx="7" fill="#fff"/>${sign('claude', -14, -14, 28, '#c8603a')}`,
  tag('API token', '#ffb3c4'),
  '<rect x="-34" y="-25" width="68" height="50" rx="6" fill="#4a5068"/><path d="M-26-13h32M-26 0h32M-26 13h32" stroke="#8b93b5" stroke-width="5" stroke-linecap="round"/><g fill="#6fe08f"><circle cx="22" cy="-13" r="3.4"/><circle cx="22" cy="0" r="3.4"/><circle cx="22" cy="13" r="3.4"/></g>',
  '<path d="M-14-30h28v44h-28z" fill="#8a909f"/><rect x="-10" y="-25" width="20" height="30" rx="2" fill="#d9f0e2"/><path d="M-14 14h28v14h-28z" fill="#6b7080"/>',
  '<path d="M-36 14c-4-4-2-9 4-9h62c8 0 8 9 0 9z" fill="#3b4058"/><path d="M-34 4C-28-20 14-24 34-8c6 6 0 10-6 10z" fill="#e0503f"/>',
];
const HUES = ['#ffd166', '#8fd0c4', '#f3a4c0', '#a9c7f5', '#c9e0a0', '#f0a982'], WORK = [['Tax rounding', 'Ben'], ['Refund e-mail', 'Jonas'], ['Apple Pay sheet', 'Priya'], ['Saved cards', 'Jonas'], ['Order lookup', 'Jules'], ['Card field', 'Jonas'], ['Order page', 'Ana'], ['Release notes', 'Jonas']];
const art = (n) => `<svg viewBox="0 0 150 104" aria-hidden="true"><rect width="150" height="104" fill="#fff"/><rect x="9" y="9" width="132" height="86" fill="${HUES[n % 6]}"/>${Array.from({ length: 4 }, (_, i) => { const x = 28 + i * 32, y = 34 + hash(n, i) * 34; return n % 3 === 0 ? `<circle cx="${x}" cy="${y}" r="${9 + hash(i, n) * 9}" fill="#fff" opacity=".8"/>` : n % 3 === 1 ? `<path d="M${x - 9} 95V${y}h18v${95 - y}z" fill="#2b2f4a" opacity="${0.35 + i * 0.12}"/>` : `<path d="M${x - 18} ${y + 14}l18-28 18 28z" fill="#fff" opacity=".78"/>`; }).join('')}</svg>`;
const FLOWERS = '<g transform="translate(112 92)"><path d="M0 34L-16-4M0 34V-14M0 34L17-5" stroke="#4f8f4a" stroke-width="4"/><circle cx="-17" cy="-10" r="11" fill="#ffd166"/><circle cy="-21" r="12" fill="#ef7f9a"/><circle cx="18" cy="-11" r="11" fill="#fff"/><path d="M-16 6h32L6 42H-6z" fill="#8fd0c4"/></g>';
const SAYS = ['It’s Jonas’s last day. Everything he can open hangs on one account.', '<b>One pull, and all of it comes along.</b> Every device is signed out, every token revoked, every computer disconnected.', '<b>His work stays,</b> with his name on it.'];

export const html = `<div class="en en-po" data-s="1"><div class="en-stage" style="--h:470"><div class="en-world"><ol class="en-po__a">${WORK.map(([what, who], i) => `<li style="left:${(i - 3.5) * 214}px"${who === 'Jonas' ? ' data-his' : ''}>${art(i)}<b>${what}</b><small>${who}</small></li>`).join('')}</ol><i class="en-po__f" aria-hidden="true"></i>
  <i class="en-po__r" aria-hidden="true">${person({ hair: 'bun', tint: 5, skin: 2, cloth: '#e0697f', extra: 'glasses' })}</i><i class="en-po__d" aria-hidden="true"><b>Reception</b></i><svg class="en-po__b" viewBox="0 0 140 74" aria-hidden="true"><path d="M4 14h132l-9 60H13z" fill="#cfa16a"/><path d="M4 14h132v12H4z" fill="#b98a55"/></svg>
  <i class="en-po__j" aria-hidden="true">${person('jonas', { full: true, arm: 'hold', hold: FLOWERS })}<p class="en-bub">Bye, everybody!</p></i><svg class="en-po__s" viewBox="-700 0 1400 470" aria-hidden="true"><path fill="none" stroke="#ffe9b0" stroke-width="3"/>${THINGS.map((t) => `<g>${t}</g>`).join('')}</svg></div></div>
  ${go('Take his badge', ['Take his badge', 'Play it again'])}${say(SAYS[1], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-po'), string = el.querySelector('.en-po__s path'), things = [...el.querySelectorAll('.en-po__s > g')], jonas = el.querySelector('.en-po__j'), bye = jonas.querySelector('.en-bub'), button = el.querySelector('.en-go'), label = button.querySelector('.ed-reserve > span'), told = el.querySelector('.en-say span'), works = [...el.querySelectorAll('[data-his]')], world = el.querySelector('.en-world'); let state = 0, since = 0, now = 0, wide = 0, cam = -150;
  const COUNT = THINGS.length, GAP = 0.155;
  /** From the pocket (0) in a high arc down into the box on the counter (1). */
  const at = (s) => { const a = 1 - s, x = a ** 3 * 232 + 3 * a * a * s * 200 + 3 * a * s * s * -190 + s ** 3 * -262, y = a ** 3 * 350 + 3 * a * a * s * 158 + 3 * a * s * s * 168 + s ** 3 * 262; return [x, y]; };
  const be = (s) => { state = s; since = now; el.dataset.s = String(s); set(label, s ? 'Play it again' : 'Take his badge'); tell(told, SAYS[s]); };
  const scene = timeline({ el, frame(t, dt) {
    now = t; wide ||= el.offsetWidth; let u = t - since; if (!STILL) { if (state === 0 && u > 1.5) { be(1); u = 0; } else if (state === 1 && u > 3.7) { be(2); u = 0; } else if (state === 2 && u > 6) { be(0); u = 0; } }
    const head = STILL ? [0, 1.12, 9][state] : state === 0 ? 0 : state === 1 ? ease(u / 3.7) * 0.35 + (u / 3.7) * 1.9 : 9; let line = '';
    things.forEach((g, i) => {
      const s = head - i * GAP, on = s > 0 && s < 1, [x, y] = at(clamp(s)); g.style.opacity = on || (state === 0 && i === 0) ? 1 : 0;
      if (state === 0 && i === 0) { g.setAttribute('transform', 'translate(251 406) scale(.8)'); return; } if (!on) return;
      const big = Math.min(1, 0.4 + s * 6, 0.35 + (1 - s) * 6); g.setAttribute('transform', `translate(${x.toFixed(1)} ${(y + 26).toFixed(1)}) rotate(${(STILL ? hash(i) * 16 - 8 : Math.sin(t * 6 + i * 2) * 10).toFixed(1)}) scale(${big.toFixed(2)})`);
    });
    if (state === 1) { const a = Math.max(0, head - (COUNT - 1) * GAP - 0.04), b = Math.min(1, head); for (let i = 0; i <= 26; i++) { const s = a + (b - a) * (i / 26), [x, y] = at(s); line += `${i ? 'L' : 'M'}${x.toFixed(1)} ${(y + Math.sin(s * COUNT * TAU) * 3).toFixed(1)}`; } if (a >= 1) line = ''; } string.setAttribute('d', line);
    // Off he goes, lighter than he came.
    const walk = state === 2 && !STILL ? clamp((u - 0.5) / 3) : 0; jonas.style.transform = `translate(${(walk * 900).toFixed(1)}px, ${walk > 0 && walk < 1 ? (-Math.abs(Math.sin(t * 9)) * 8).toFixed(1) : 0}px)`; bye.toggleAttribute('data-on', state === 0 || (state === 2 && u < 1.4));
    works.forEach((w, i) => { w.style.transform = state === 2 && !STILL ? `rotate(${(Math.sin(Math.max(0, u - i * 0.12) * 7) * 5 * clamp(1 - (u - i * 0.12) / 1.3)).toFixed(2)}deg)` : ''; }); cam += ((state === 0 ? -150 : state === 1 ? lerp(-150, 60, clamp(u / 3.2)) : -40) - cam) * (dt ? Math.min(1, dt * 6) : 1); world.style.setProperty('--cam', wide < 820 ? `${cam.toFixed(1)}px` : '0px');
  } });
  button.onclick = () => { be(state === 0 ? 1 : 0); scene.redraw(); };
  if (!STILL) be(0); scene.redraw(); addEventListener('resize', () => { wide = 0; });
}
