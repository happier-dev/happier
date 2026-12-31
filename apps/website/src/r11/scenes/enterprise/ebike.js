// An electric bicycle on a hilly road. The battery is empty, everybody looks at you, and then you remember: it's still a bicycle. Take the battery off,
// or the maker's name as well, and she goes on pedalling, a little redder in the face.
import { STILL, lerp, press, timeline } from '../scene.js';
import { inner, keys, robot, say, tell } from './parts.js';
import { person } from '../teams/people.js';

const HOW = ['An ordinary day', 'Your Home is down', 'Happier is gone'], PEDAL = [2.2, 6.4, 6.4], ROLL = [190, 118, 118];
const SAYS = [
  '<b>We push, you steer.</b> Happier Cloud or your own server keeps everybody’s devices together.',
  '<b>The battery is empty. It’s still a bicycle.</b> Type <code>happier claude</code> as always: the agent starts, and the session shows up on your other devices when your Home is back.',
  '<b>Even then you ride on.</b> The code is public, your own server is free, and your sessions come out as Markdown or JSON.',
];
const TALK = ['Wheee.', 'Fine. Legs.', 'I know the way.'];
const wheel = (x) => `<g transform="translate(${x} 176)"><g class="en-eb__wh"><circle r="46" fill="none" stroke="#23232b" stroke-width="8"/><path d="M0-42V42M-42 0H42M-30-30L30 30M30-30L-30 30" stroke="#9aa3b0" stroke-width="2"/></g><circle r="6" fill="#23232b"/></g>`;
const BIKE = `<svg viewBox="0 0 330 232" aria-hidden="true">${wheel(64)}${wheel(262)}<g fill="none" stroke="#e0523f" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M64 176l54-74 34 74H64M118 102h104l-70 74M222 102l40 74M222 102l-8-26"/></g><path d="M206 74h34" stroke="#23232b" stroke-width="8" stroke-linecap="round"/><path d="M104 92h34" stroke="#23232b" stroke-width="11" stroke-linecap="round"/>
  <g class="en-eb__cr" transform="translate(152 176)"><g><path d="M0 0v28M0 0v-28" stroke="#5c6472" stroke-width="7" stroke-linecap="round"/><path d="M-10 29h20M-10-29h20" stroke="#23232b" stroke-width="7" stroke-linecap="round"/></g></g><g class="en-eb__bt" transform="translate(150 96) rotate(-46)"><rect x="-10" y="12" width="66" height="20" rx="7" fill="#23232b"/><path class="en-eb__ch" d="M-3 19h50v6H-3z" fill="#7fe09a"/></g><path d="M40 100h50M52 100l8 40" stroke="#5c6472" stroke-width="6" stroke-linecap="round"/><g class="en-eb__nm"><rect x="146" y="88" width="68" height="20" rx="5" fill="#fffaf0"/><text x="180" y="103" text-anchor="middle">Happier</text></g></svg>`;
const hills = (seed, y, amp, fill) => `<path d="M0 ${y}${Array.from({ length: 24 }, (_, i) => `q50 ${-amp - ((i * seed) % 5) * 7} 100 0t100 0`).join('')}V260H0z" fill="${fill}"/>`;
const TREES = Array.from({ length: 20 }, (_, i) => `<g transform="translate(${i * 240 + ((i * 71) % 90)} ${214 - ((i * 37) % 20)}) scale(${0.8 + ((i * 13) % 5) / 10})"><path d="M0 0v-26" stroke="#6b4a35" stroke-width="7"/><ellipse cy="-52" rx="${22 + ((i * 7) % 9)}" ry="34" fill="var(--tree)"/></g>`).join('');

export const html = `<div class="en en-eb" data-n="0"><div class="en-stage" style="--h:384"><div class="en-world"><svg class="en-eb__f" viewBox="0 0 4800 260" aria-hidden="true">${hills(3, 210, 44, 'var(--far)')}</svg><svg class="en-eb__t" viewBox="0 0 4800 260" aria-hidden="true">${hills(7, 236, 14, 'var(--near)')}${TREES}</svg><i class="en-eb__r" aria-hidden="true"></i>
    <div class="en-eb__b" aria-hidden="true"><i class="en-eb__a">${robot('claude').replace(/<svg[^>]*>/, '<svg class="pp" viewBox="0 0 120 170">')}</i>${BIKE}<i class="en-eb__m"><svg class="pp" viewBox="0 0 120 170">${inner(person('maya'))}<path d="M84 104q24 10 40 14" fill="none" stroke="#e8a13a" stroke-width="15" stroke-linecap="round"/></svg></i><svg class="en-eb__l" viewBox="0 0 330 232"><path fill="none" stroke="#2c3242" stroke-width="17" stroke-linecap="round" stroke-linejoin="round"/></svg></div><p class="en-bub">${TALK[0]}</p></div></div>
  ${keys('What happens to the battery', HOW, 0)}${say(SAYS[0], SAYS)}</div>`;

export function mount(host) {
  const el = host.querySelector('.en-eb'), far = el.querySelector('.en-eb__f'), near = el.querySelector('.en-eb__t'), road = el.querySelector('.en-eb__r'), wheels = [...el.querySelectorAll('.en-eb__wh')], crank = el.querySelector('.en-eb__cr > g'), leg = el.querySelector('.en-eb__l path'), bike = el.querySelector('.en-eb__b'), talk = el.querySelector('.en-bub'), buttons = [...el.querySelectorAll('.en-keys button')], told = el.querySelector('.en-say span');
  let n = 0, way = 0, turn = 0.6, speed = ROLL[0], legs = PEDAL[0], since = 0, held = false;
  const pick = (i, t) => { n = i; since = t; el.dataset.n = i; press(buttons, i); tell(told, SAYS[i]); talk.textContent = TALK[i]; };
  const scene = timeline({ el, frame(t, dt) {
    if (!STILL && !held && t - since > [2.2, 4.6, 4.6][n]) pick((n + 1) % 3, t); const u = t - since;
    // A moment of surprise when the push is gone, and then her own legs.
    const dip = n === 1 && u < 0.8 && !STILL ? 0.25 : 1; speed = lerp(speed, ROLL[n] * dip, 1 - Math.exp(-dt * 4)); legs = lerp(legs, PEDAL[n] * dip, 1 - Math.exp(-dt * 5)); way += speed * dt; turn += legs * dt;
    far.style.transform = `translateX(${(-(way * 0.18) % 200).toFixed(1)}px)`; near.style.transform = `translateX(${(-(way * 0.62) % 2400).toFixed(1)}px)`; road.style.backgroundPositionX = `${(-way % 90).toFixed(1)}px`; wheels.forEach((w) => w.setAttribute('transform', `rotate(${((way / 46) * 57.3 % 360).toFixed(1)})`)); crank.setAttribute('transform', `rotate(${(turn * 57.3 % 360).toFixed(1)})`);
    const px = 152 - Math.sin(turn) * 28, py = 176 + Math.cos(turn) * 28, hx = 128, hy = 88, kx = (hx + px) / 2 + 30, ky = (hy + py) / 2 - 12; leg.setAttribute('d', `M${hx} ${hy}L${kx.toFixed(1)} ${ky.toFixed(1)}L${px.toFixed(1)} ${(py - 6).toFixed(1)}h14`);
    bike.style.transform = STILL ? '' : `translateY(${(Math.sin(way / 40) * 2).toFixed(1)}px) rotate(${(Math.sin(t * (n ? 6.4 : 2)) * (n ? 1.1 : 0.4)).toFixed(2)}deg)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i, scene.t); scene.redraw(); }; });
}
