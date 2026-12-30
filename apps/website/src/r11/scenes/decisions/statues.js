// Musical statues. The music stops, and four agents stand still in the middle of a dance: they all run on the account that signed out. Two in the
// back dance on, they have an account of their own. Put the music back on once, and each of the four goes on from the step it was in.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, set, timeline } from '../scene.js';
import { robot } from './parts.js';

const KEYS = ['Sign in again', 'Sign out'], SAY = ['Claude needs you to sign in again. Four sessions wait to go on.', 'You signed in once. All four go on, each where it was.'];
const DANCERS = [-860, -580, -320, -168, 168, 320, 580, 860], STOPS = [2, 3, 4, 5];
const PLAYER = '<svg viewBox="0 0 170 150" aria-hidden="true"><path d="M20 78h130v64H20z" fill="#7a4a2c"/><path d="M20 78h130v12H20z" fill="#9a6440"/><circle cx="50" cy="118" r="13" fill="#f0c04c"/><path d="M86 108h48M86 120h48M86 132h30" stroke="#f0c04c" stroke-width="4"/><ellipse cx="78" cy="74" rx="54" ry="13" fill="#17151b"/><g class="ms-disc"><ellipse cx="78" cy="74" rx="38" ry="8" fill="none" stroke="#4a4652" stroke-width="2"/><ellipse cx="78" cy="74" rx="17" ry="5" fill="#e5794e"/><ellipse cx="88" cy="73" rx="3" ry="1.500" fill="#fff"/></g><path class="ms-arm" d="M142 74V34L104 66" fill="none" stroke="#d6dbe3" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const FLOOR = `<svg class="ms-bg" viewBox="-1300 0 2600 440" aria-hidden="true">${Array.from({ length: 27 }, (_, i) => `<path d="M${-1300 + i * 100} 0q50 58 100 0z" fill="${['#ffd76a', '#ff8f7a', '#7fd1c4', '#c6a8f2'][i % 4]}"/>`).join('')}<path d="M-1300 322h2600v118h-2600z" fill="var(--boards)"/>${Array.from({ length: 26 }, (_, i) => `<path d="M${-1250 + i * 100} 322l${(-1250 + i * 100) * 0.35} 118" stroke="#000" stroke-width="2" opacity=".14"/>`).join('')}<g transform="translate(0 116)"><path d="M0-116v72" stroke="#8d86a8" stroke-width="3"/><circle r="44" fill="#cfd6e6"/><path d="M-41-16h82M-44 0h88M-41 16h82M-31-31h62M-31 31h62M0-44v88M-22-38q-14 38 0 76M22-38q14 38 0 76" fill="none" stroke="#8d86a8" stroke-width="2.500"/><path d="M-22-31h22v15h-26zM8 0h16l-1 16H7zM-41 0h19v16h-15z" fill="#fff"/></g><g class="ms-spots">${Array.from({ length: 34 }, (_, i) => `<ellipse cx="${(-1260 + i * 76 + hash(i) * 40).toFixed(0)}" cy="${(80 + hash(i, 2) * 210).toFixed(0)}" rx="9" ry="6" fill="${['#ffd76a', '#ff8f7a', '#7fd1c4', '#fff'][i % 4]}"/>`).join('')}</g></svg>`;

export const html = `<div class="ms" data-s="on"><div class="ms__s">${FLOOR}<div class="ms__w">${DANCERS.map((x, i) => `<i class="ms__d" style="left:${x}px" data-d="${i}" aria-hidden="true">${robot(STOPS.includes(i) ? 'claude' : i % 2 ? 'codex' : 'antigravity')}</i>`).join('')}<i class="ms__p" aria-hidden="true">${PLAYER}</i>${[0, 1, 2, 3].map((k) => `<i class="ms__n" aria-hidden="true">${k % 2 ? '♪' : '♫'}</i>`).join('')}<p class="ms__q" aria-hidden="true">Don’t move.</p></div></div>
  <p class="ms__go"><button type="button" class="go"><span class="ed-reserve"><span>${KEYS[1]}</span>${reserveHTML(KEYS)}</span></button></p><p class="dc-t ed-reserve"><span aria-live="polite">${SAY[1]}</span>${reserveHTML(SAY)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ms'), $ = (s) => el.querySelector(s), dancers = [...el.querySelectorAll('.ms__d')].map((n) => ({ n, bot: n.firstElementChild, arms: n.querySelectorAll('.ao-r__a'), legs: n.querySelectorAll('.ao-r__l') })), disc = $('.ms-disc'), notes = [...el.querySelectorAll('.ms__n')], key = $('button'), label = key.querySelector('span > span'), told = $('.dc-t span');
  let on = true, since = STILL ? 99 : 0, held = false, beat = 0.4;
  const go = (v) => { on = v; since = 0; el.dataset.s = v ? 'on' : 'off'; set(label, KEYS[v ? 1 : 0]); set(told, SAY[v ? 1 : 0]); };
  key.onclick = () => { held = true; go(!on); scene.redraw(); };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!STILL && !held && since > (on ? 4.2 : 3.4)) go(!on);
    if (on) beat += dt; // the four keep their own time: it stands while they are stopped, and goes on from there
    dancers.forEach(({ n, bot, arms, legs }, i) => {
      const stops = STOPS.includes(i), b = (stops ? beat : t) * 5.2 + i * 1.7, s = Math.sin(b), c = Math.sin(b * 0.5), tips = !on && stops && !STILL ? Math.sin(t * 17 + i) * (i === 4 ? 2.2 : 0.35) : 0;
      n.style.transform = `translate(${(c * 24).toFixed(1)}px, ${(-Math.abs(s) * 15).toFixed(1)}px)`; bot.style.transform = `rotate(${(c * 13 + tips).toFixed(2)}deg)`;
      arms[0].style.transform = `rotate(${(86 + s * 72).toFixed(1)}deg)`; arms[1].style.transform = `rotate(${(-86 + Math.sin(b + 1 + hash(i)) * 72).toFixed(1)}deg)`; legs[0].style.transform = `rotate(${(Math.max(0, s) * 34).toFixed(1)}deg)`; legs[1].style.transform = `rotate(${(Math.min(0, s) * 34).toFixed(1)}deg)`;
    });
    disc.style.transform = `rotate(${(on ? Math.sin(t * 9) * 3 : 0).toFixed(1)}deg)`;
    notes.forEach((n, k) => { const v = STILL ? 0.3 + k * 0.15 : (t * 0.5 + k / 4) % 1; n.style.transform = `translate(${(Math.sin(v * 6 + k) * 26 + (k - 1.5) * 26).toFixed(1)}px, ${(-v * 130).toFixed(1)}px)`; n.style.opacity = on ? Math.sin(v * Math.PI) : 0; });
  } });
}
