// Both hands in the dough, and the phone wants a yes. Everybody has tried it with the nose at least once. Then you just say it.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { each, el, guy, put, says, show, stage } from './parts.js';

const YOU = { hair: 'swoop', tint: 0, skin: 1, cloth: '#5d8f5a' };
const KITCHEN = `<g class="wy-tl">${each(8, (r) => `<path d="M-1200 ${r * 42}h2400"/>`)}${each(41, (i) => `<path d="M${-1200 + i * 60} 0v336"/>`)}</g><path d="M-1200 70h780v12h-780zM430 70h780v12H430z" class="wy-sh"/>${[[-1080, 54, '#d8574b'], [-1000, 40, '#e8b23c'], [-930, 60, '#5d8f5a'], [-800, 44, '#c98f52'], [-720, 58, '#4a7fd6'], [-560, 48, '#e8b23c'], [-490, 36, '#d8574b'], [500, 56, '#5d8f5a'], [580, 40, '#c98f52'], [700, 62, '#d8574b'], [780, 44, '#e8b23c'], [930, 52, '#4a7fd6'], [1040, 60, '#c98f52']].map(([x, h, c]) => `<path d="M${x} 70v-${h}q0-8 8-8h28q8 0 8 8v${h}z" fill="${c}"/><path d="M${x + 6} ${62 - h}h32v-8h-32z" fill="#fffaf0"/>`).join('')}`;
const COUNTER = `<path d="M-1200 336h2400v24h-2400z" class="wy-top"/><path d="M-1200 360h2400v140h-2400z" class="wy-g"/>${each(13, (i) => `<path d="M${-1190 + i * 186} 378h166v90h-166z" fill="none" stroke="#000" stroke-width="3" opacity=".12"/>`)}<path d="M-172 338q-8-42 40-46 36-30 74 0 40-14 62 18 26 4 22 28z" fill="#f6e7c9"/><path d="M-150 330q20-20 46-10M-70 318q24-12 44 6" fill="none" stroke="#dcc79c" stroke-width="5" stroke-linecap="round"/><g fill="#fff" opacity=".9"><circle cx="60" cy="344" r="5"/><circle cx="82" cy="350" r="3.500"/><circle cx="-214" cy="346" r="5"/><circle cx="-240" cy="350" r="3"/></g>
  <path d="M-330 336q-20-70 6-92h70q24 22 6 92z" fill="#fffaf0"/><text x="-290" y="304" text-anchor="middle" class="wy-fl">Flour</text><path d="M-428 336v-70q0-8 8-8h56q8 0 8 8v70z" fill="#cfe0e6"/><path d="M360 336q-14-44 26-48 6-20 26-12 30-2 26 26 20 12 8 34z" fill="#d9a45c"/>`;
const ARMS = '<path d="M-152 236q-34 34-6 76M4 236q34 34 6 76" fill="none" stroke="#5d8f5a" stroke-width="34" stroke-linecap="round"/><path d="M-152 306q0 22 18 24M4 306q0 22-18 24" fill="none" stroke="#e0a87e" stroke-width="24" stroke-linecap="round"/><path d="M-160 332q-6-22 16-24 26 0 26 24zM12 332q6-22-16-24-26 0-26 24z" fill="#f6e7c9"/>';
/** The request as the app's notification shows it, and what the camera thinks of a nose. */
const PHONE = `<div class="wy-ph"><div class="wy-ph__s"><small>Happier</small><b>Run the migration?</b><p>Codex asks before it changes the test database.</p><span class="wy-ph__y">Allow once</span><span class="wy-ph__n">Deny</span><em class="wy-ph__ok">Allowed</em></div><svg class="wy-ph__c" viewBox="0 0 110 200" aria-hidden="true"><rect width="110" height="200" fill="#e0a87e"/><path d="M30 214q-16-60 24-128 44 64 28 128z" fill="#cf946a"/><ellipse cx="42" cy="150" rx="8" ry="12" fill="#6b3b22"/><ellipse cx="70" cy="150" rx="8" ry="12" fill="#6b3b22"/><circle cx="55" cy="118" r="9" fill="#fff" opacity=".9"/></svg></div>`;

export const html = `<div class="wy wy-nose">${stage(440, KITCHEN, `<div class="wy-nose__y">${guy(YOU)}<i></i></div>
  <svg class="wy-bg" viewBox="-1200 0 2400 440" width="2400" height="440">${COUNTER}${ARMS}</svg>${el('wy-nose__p', 142, 342, PHONE, 126)}${says('wy-nose__b1', 142, 98, 'Click.')}${says('wy-nose__b2', -74, 62, 'Allow it, please.')}`)}
  <button type="button" class="wy-go">Just say it</button></div>`;

const TOUCH = 1.75, UP = 2.7, SAY = 4, DONE = 4.7, END = 10;
export function mount(host) {
  const root = host.querySelector('.wy-nose'), q = (s) => root.querySelector(s), you = q('.wy-nose__y'), phone = q('.wy-nose__p'), b1 = q('.wy-nose__b1'), b2 = q('.wy-nose__b2'); let t0 = 0, now = 0;
  timeline({ el: root, still: 5.2, frame(t) {
    now = t; let u = t - t0; if (u > END) { t0 = t; u = 0; }
    const lean = ease((u - 0.8) / 0.8) * (1 - ease((u - UP) / 0.6)), poke = u > TOUCH && u < TOUCH + 0.14 ? 1 : 0, ring = u < 0.8 || (u > 3.1 && u < 3.6) ? Math.sin(t * 60) * 1.6 : 0;
    you.style.transform = `rotate(${(lean * 33 + (u > SAY && u < DONE ? Math.sin(t * 9) * 1.5 : 0)).toFixed(2)}deg)`; put(phone, 142 + poke * 5, 342, { r: 4 + ring + poke * 3 });
    root.toggleAttribute('data-flour', u > TOUCH); root.toggleAttribute('data-photo', u > TOUCH && u < 3.1); root.toggleAttribute('data-ok', u > DONE);
    show(b1, clamp((u - TOUCH) * 8) * (u < 2.9 ? 1 : 0)); show(b2, u > SAY && u < 6.6 ? 1 : 0);
  } });
  set(q('.wy-go'), 'Just say it'); q('.wy-go').onclick = () => { t0 = now - SAY + (STILL ? 0 : 0.05); };
}
