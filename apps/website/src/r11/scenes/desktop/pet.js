// A green hill under a blue sky, the wallpaper everybody knows, with a few windows open on it. One of your Bots lives there: it sits on
// top of a window and strolls along its edge. Pick it up, let go, and it falls onto whatever is below. Its bubble says what it is up to.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, press, timeline } from '../scene.js';
import { faceSVG } from './faces.js';

const BOT = { body: 'crab', colour: 'orchid', name: 'Pip' };
const MOODS = [
  { id: 'working', name: 'Working', says: '<b>Writing webhook retry tests</b>6 of 9 written' },
  { id: 'needsYou', name: 'Needs you', says: '<b>Also cover a 429 from Stripe?</b>Webhook retry tests' },
  { id: 'done', name: 'Done', says: '<b>All 9 tests pass</b>Webhook retry tests' },
  { id: 'quiet', name: 'Nothing to do', says: '<b>All quiet</b>Webhook retry tests are in' },
];
const SIZE = 84, G = 2600;
const win = (id, inside) => `<div class="pt__win pt__win--${id}"><i class="dk-tls"><i></i><i></i><i></i></i>${inside}</div>`;
const lines = (list, dark) => `<svg viewBox="0 0 300 150" preserveAspectRatio="xMinYMin slice">${list.map((w, i) => `<path d="M18 ${24 + i * 20}h${w}" stroke="${dark ? '#4a5160' : '#d6d0c4'}" stroke-width="6" stroke-linecap="round"/>`).join('')}</svg>`;

export const html = `<div class="pt"><svg class="pt__hill" viewBox="0 0 1600 900" preserveAspectRatio="none" aria-hidden="true"><path d="M0 690C340 560 620 540 900 610S1380 720 1600 640V900H0Z"/><path d="M0 800C300 720 720 720 1040 770S1460 800 1600 770V900H0Z"/></svg>
  <svg class="pt__sky" viewBox="0 0 1600 300" aria-hidden="true"><path d="M150 190a34 34 0 0 1 62-18 44 44 0 0 1 82 6 30 30 0 0 1 8 59H160a26 26 0 0 1-10-47Z"/><path d="M1290 120a28 28 0 0 1 52-14 36 36 0 0 1 67 5 25 25 0 0 1 6 48h-117a21 21 0 0 1-8-39Z"/></svg>
  <div class="pt__desk" aria-hidden="true">${win('notes', lines([180, 120, 210, 90, 160, 60]))}${win('code', lines([90, 190, 140, 220, 110, 60], true))}${win('photo', '<svg viewBox="0 0 300 150" preserveAspectRatio="xMidYMid slice"><rect width="300" height="150" fill="#f3e3c8"/><path d="M92 92c0-22 24-34 58-34s58 12 58 34c0 11-9 16-19 16h-78c-10 0-19-5-19-16Z" fill="#c97b35"/><path d="m126 68 9 18m15-23 8 20m16-17 8 17" stroke="#f3d9ab" stroke-width="5" stroke-linecap="round"/></svg>')}</div>
  <div class="pt__pet"><p class="pt__b ed-reserve" aria-live="off"><span>${MOODS[0].says}</span>${reserveHTML(MOODS.map((m) => m.says))}</p><button type="button" aria-label="${BOT.name}, on your desktop. Drag it, or press the arrow keys.">${MOODS.map((m, i) => `<span data-mood="${m.id}"${i ? ' hidden' : ''}>${faceSVG(BOT, SIZE, m.id, '#231043')}</span>`).join('')}</button></div>
  <div class="pt__k" role="group" aria-label="What your Bot is doing">${MOODS.map((m, i) => `<button type="button" aria-pressed="${!i}">${m.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.pt'), pet = el.querySelector('.pt__pet'), body = pet.querySelector('button'), bubble = pet.querySelector('.pt__b span'), moods = [...pet.querySelectorAll('[data-mood]')], keys = [...el.querySelectorAll('.pt__k button')], windows = [...el.querySelectorAll('.pt__win')];
  let x = 0, y = 0, vx = 0, vy = 0, way = 1, mood = 0, used = false, hand = null, on = null, last = -1, hop = 0;
  const boxes = () => { const r = el.getBoundingClientRect(); return windows.map((w) => { const q = w.getBoundingClientRect(); return { l: q.left - r.left, r: q.right - r.left, y: q.top - r.top }; }); };
  const ground = () => el.querySelector('.pt__k').offsetTop - 26;
  const show = () => { pet.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`; const w = bubble.parentElement.offsetWidth / 2; pet.style.setProperty('--shift', `${(clamp(x, w + 12, el.clientWidth - w - 12) - x).toFixed(1)}px`); };
  const feel = (i) => { if (mood !== i) { mood = i; bubble.innerHTML = MOODS[i].says; moods.forEach((m, k) => { m.hidden = k !== i; }); } press(keys, i); hop = 0.34; };
  /** The highest thing under its feet at `x`, no higher than `from`. */
  const below = (from) => boxes().filter((b) => x > b.l - 6 && x < b.r + 6 && b.y >= from - 2).reduce((best, b) => (b.y < best.y ? b : best), { y: ground(), l: 40, r: el.clientWidth - 40 });
  const rest = () => { const b = boxes()[1]; x = b.l + (b.r - b.l) * 0.62; y = b.y; on = null; show(); };
  body.addEventListener('pointerdown', (e) => { e.preventDefault(); body.focus({ preventScroll: true }); used = true; const r = el.getBoundingClientRect(); hand = { dx: x - (e.clientX - r.left), dy: y - (e.clientY - r.top) }; body.setPointerCapture(e.pointerId); pet.dataset.held = ''; });
  body.addEventListener('pointermove', (e) => { if (!hand) return; const r = el.getBoundingClientRect(), nx = clamp(e.clientX - r.left + hand.dx, 40, el.clientWidth - 40), ny = clamp(e.clientY - r.top + hand.dy, SIZE, ground()); vx = (nx - x) * 20; vy = 0; x = nx; y = ny; on = null; show(); });
  const drop = () => { if (!hand) return; hand = null; delete pet.dataset.held; if (STILL) { y = below(y).y; show(); } };
  body.addEventListener('pointerup', drop); body.addEventListener('pointercancel', drop);
  body.addEventListener('keydown', (e) => { const step = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -160], ArrowDown: [0, 12] }[e.key]; if (!step) return; e.preventDefault(); used = true; x = clamp(x + step[0], 40, el.clientWidth - 40); y = Math.max(SIZE, y + step[1]); on = null; if (STILL) y = below(y).y; show(); });
  keys.forEach((k, i) => { k.onclick = () => { used = true; feel(i); }; });
  new ResizeObserver(rest).observe(el); rest();
  timeline({ el, len: 22, frame(t, dt) {
    if (STILL) return; if (!used) { const i = Math.floor(t / 5.5); if (i !== last) { last = i; feel(i); } } if (hand) return;
    const floor = on ?? below(y);
    if (y < floor.y - 0.5) { vy += G * dt; const foot = below(y); y = Math.min(foot.y, y + vy * dt); x = clamp(x + clamp(vx, -700, 700) * dt, 40, el.clientWidth - 40); if (y >= foot.y - 0.5) { y = foot.y; on = foot; vx = 0; if (vy > 500) hop = 0.3; vy = 0; } }
    else { on = floor; y = floor.y; if (MOODS[mood].id === 'working') { x += way * 26 * dt; if (x > floor.r - 34) way = -1; if (x < floor.l + 34) way = 1; } }
    hop = Math.max(0, hop - dt); const k = hop / 0.34, up = MOODS[mood].id === 'working' ? Math.abs(Math.sin(t * 7)) * 3 : 0;
    body.style.transform = `translateY(${(-4 * k * (1 - k) * 22 - up).toFixed(1)}px) scale(${(1 + k * (1 - k) * 0.24).toFixed(3)}, ${(1 - k * (1 - k) * 0.24).toFixed(3)})`; show();
  } });
}
