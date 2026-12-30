// Music boxes on a shelf, one for each server. While the lid is open the little helper dances; close it and there is silence. That is all
// that ever runs on the server.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';

const BOXES = [
  { name: 'web-1', folder: 'website', by: 'SSH', hue: '#457663', far: true }, { name: 'api-dev', folder: 'api', by: 'Coder', hue: '#a84732' }, { name: 'gpu-box', folder: 'train', by: 'SSH', hue: '#3f6f9c' },
  { name: 'pi-attic', folder: 'home', by: 'SSH', hue: '#8f6212' }, { name: 'old-shop', folder: 'orders', by: 'SSH', hue: '#7d5a94', far: true },
];
const HELPER = '<svg viewBox="0 0 90 120" aria-hidden="true"><path d="M45 92v26" stroke="#d9dde4" stroke-width="5"/><path d="M36 96l18 5M36 104l18 5" stroke="#aeb4bf" stroke-width="3"/><path d="M12 66c20-12 46-12 66 0-10 14-56 14-66 0z" fill="#f6b8c6"/><path d="M36 64l-3 30M54 64l9 24" stroke="#fdf3e4" stroke-width="7" stroke-linecap="round"/><path d="M33 40c-20 0-22-20-12-28M57 40c20 0 22-20 12-28" fill="none" stroke="#fdf3e4" stroke-width="6" stroke-linecap="round"/><rect x="31" y="34" width="28" height="34" rx="10" fill="#fdf3e4"/><rect x="28" y="10" width="34" height="27" rx="10" fill="#fdf3e4"/><rect x="33" y="15" width="24" height="16" rx="6" fill="#2b2230"/><circle cx="40" cy="23" r="2.6" fill="#8fe0b0"/><circle cx="50" cy="23" r="2.6" fill="#8fe0b0"/></svg>';
const note = (i) => `<i style="--i:${i}">${i % 2 ? '♪' : '♫'}</i>`;
const says = (i) => (i < 0 ? 'Every lid is down. Nothing of Happier runs on any of these servers.' : `${BOXES[i].folder} is open, so a small helper runs on ${BOXES[i].name}. Close the lid and it’s gone.`);
export const html = `<div class="rmb"><ul>${BOXES.map((b, i) => `<li class="${b.far ? 'is-far' : ''}" style="--hue:${b.hue}"${i === 1 ? ' data-open' : ''}><button type="button" aria-pressed="${i === 1}" aria-label="${b.folder} on ${b.name}"><span class="rmb__n" aria-hidden="true">${[0, 1, 2, 3].map(note).join('')}</span><span class="rmb__lid" aria-hidden="true"></span><span class="rmb__h" aria-hidden="true">${HELPER}</span><span class="rmb__box"><b>${b.folder}</b><small>${b.name} · ${b.by}</small></span><span class="rmb__c" aria-hidden="true"></span></button></li>`).join('')}</ul><i class="rmb__shelf" aria-hidden="true"></i>
  <p class="rw-say ed-reserve"><span aria-live="polite">${says(1)}</span>${reserveHTML([says(1), says(-1)])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.rmb'), boxes = [...el.querySelectorAll('li')], buttons = boxes.map((b) => b.firstElementChild), say = el.querySelector('.rw-say span'), ORDER = [1, -1, 2, -1, 3, -1];
  let at = STILL ? 1 : -2, held = false;
  const be = (i) => { if (at === i) return; at = i; boxes.forEach((b, n) => { b.toggleAttribute('data-open', n === i); buttons[n].setAttribute('aria-pressed', String(n === i)); }); set(say, says(i)); };
  const scene = timeline({ el, frame(t) { if (STILL || held) return; const turn = (t + 0.2) % 13.5, k = Math.floor(turn / 4.5), up = turn - k * 4.5; be(ORDER[k * 2 + (up < 3.1 ? 0 : 1)]); } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; be(at === i ? -1 : i); }; });
  return scene;
}
