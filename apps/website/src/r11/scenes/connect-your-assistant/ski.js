// What an assistant may do, as a ski mountain by day. Read only is the terrace with the telescope: it sees everything and touches nothing.
// Limited opens the runs you choose; press a sign to open or close one. Full access opens them all, and still one run waits for your yes
// and one stays shut, because you shut it.
import { STILL, clamp, hash, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, logo } from './parts.js';

/** The runs, each an Action, from the summit to the valley, in px on a stage 1400 wide and 500 high. */
const RUNS = [
  { name: 'Start a session', d: 'M664 78C600 130 640 170 540 206S380 262 340 320 210 392 176 452', x: 160, g: 'blue' },
  { name: 'Send a message', d: 'M684 82C640 150 690 190 600 246S520 330 470 372 440 420 430 456', x: 430, g: 'blue' },
  { name: 'Run a workflow', d: 'M704 84C730 150 670 200 706 256S650 340 690 384 700 430 700 458', x: 700, g: 'red' },
  { name: 'Stop a session', d: 'M724 82C770 150 730 190 820 246S880 330 930 372 960 420 970 456', x: 970, g: 'red', asks: true },
  { name: 'Delete a session', d: 'M744 78C810 130 770 170 870 206S1020 262 1060 320 1190 392 1224 452', x: 1240, g: 'black', off: true },
];
const LEVELS = [
  { name: 'Read only', open: [], why: 'It looks everything up, and changes nothing.' },
  { name: 'Limited', open: [0, 1], why: 'Only what you pick. Press a sign to open a run, or to close it.' },
  { name: 'Full access', open: [0, 1, 2, 3], why: 'Everything you can do. What asks you first still asks you, and what you turned off stays off.' },
];
const PER = 2, SPEED = 5.6;
const tree = (x, y, s) => `<path d="M${x} ${y}l${-11 * s} 0 ${7 * s} ${-13 * s}h${-5 * s}l${9 * s} ${-19 * s} ${9 * s} ${19 * s}h${-5 * s}l${7 * s} ${13 * s}z"/>`;
const TREES = Array.from({ length: 90 }, (_, i) => [hash(i, 1) * 1400, 250 + hash(i, 2) * 178]).filter(([x, y]) => Math.abs(x - 700) < (y - 40) * 1.5 && [0, 1, 2, 3, 4].every((k) => Math.abs(x - 700 - (k - 2) * (y - 78) * 0.72) > 40)).sort((a, b) => a[1] - b[1]).map(([x, y]) => tree(x.toFixed(0), y.toFixed(0), 0.7 + (y - 200) / 500)).join('');
const LAND = `<svg class="csk__l" viewBox="0 0 1400 500" aria-hidden="true"><g class="far"><path d="M-900 500V330L-640 190-520 260-330 120-120 300 60 200 260 330 500 500zM900 500l240-190 170 90 200-250 180 150 150-90 460 280v10z"/></g>
  <path class="snow" d="M-900 500V452C-500 430-200 440 40 420 220 392 420 220 560 110q40-34 66-64 26-34 60-34 36 0 74 36 30 34 70 64c140 108 340 276 520 306 240 20 540 10 1000 34v48z"/>
  <path class="shade" d="M700 12q34 2 60 36 30 34 70 64c140 108 340 276 520 306-160 6-300-60-400-130-120-90-170-170-220-220z"/>
  <g class="runs">${RUNS.map((r, i) => `<path data-r="${i}" d="${r.d}"/>`).join('')}</g><g class="trees">${TREES}</g></svg>`;
const SKIER = `<span class="csk__k" aria-hidden="true"><svg viewBox="0 0 60 60"><path d="M4 56h46q7 0 8-6" fill="none" stroke="#1b2430" stroke-width="4" stroke-linecap="round"/><path d="M26 38l-4 12 8 4M36 38l4 8-4 8" fill="none" stroke="#7d3b21" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><rect x="18" y="24" width="24" height="20" rx="9" fill="#dd7b56"/><path d="M40 30l12 6M50 24l4 28" stroke="#7d3b21" stroke-width="3.4" stroke-linecap="round"/><rect x="13" y="2" width="33" height="27" rx="12" fill="#dd7b56"/><rect x="17" y="7" width="25" height="17" rx="7" fill="#1b1a18"/></svg><i>${logo('claude')}</i></span>`;
/** The terrace: a hut, and Claude at the telescope. */
const HUT = `<div class="csk__t" aria-hidden="true"><i class="csk__v"></i><svg viewBox="0 0 190 130"><path d="M4 62L70 16l66 46z" fill="#a4553f"/><path d="M14 62h112v56H14z" fill="#8a5a35"/><path d="M28 76h26v20H28zM66 76h26v42H66z" fill="#ffd98a"/><path d="M0 118h190v8H0z" fill="#6d4526"/><path d="M150 118l8-34 8 34M158 84v-6" stroke="#1b2430" stroke-width="4" fill="none"/><path d="M134 72l42-14 4 11-42 14z" fill="#1b2430"/></svg>${SKIER}</div>`;

export const html = `<div class="csk" data-l="1"><div class="csk__s"><div class="csk__o">${LAND}${HUT}
    ${RUNS.map((r, i) => `<button type="button" class="csk__b" data-g="${r.g}" style="left:${r.x}px" aria-pressed="${LEVELS[1].open.includes(i)}"${r.off ? ' disabled' : ''}><i></i>${r.name}<small>${r.off ? 'Turned off by you' : r.asks ? 'Asks you first' : ''}</small></button>`).join('')}
    <div class="csk__me">${person('maya', { full: true, arm: 'up' })}<b>OK, go</b></div>
    ${RUNS.map((_, i) => `<span class="csk__x" data-r="${i}" aria-hidden="true"></span>`).join('')}${Array.from({ length: RUNS.length * PER }, () => SKIER).join('')}</div></div>
  <div class="csk__f">${keys('What the assistant may do', LEVELS.map((l) => l.name), 1)}<p aria-live="polite">${LEVELS[1].why}</p></div></div>`;

const TURN = [[1.8, 0], [5.4, 1], [9.4, 2], [15, 1]];
export function mount(host) {
  const el = host.querySelector('.csk'), signs = [...el.querySelectorAll('.csk__b')], buttons = [...el.querySelectorAll('.ca-k button')], told = el.querySelector('.csk__f p'), paths = [...el.querySelectorAll('.runs path')], poles = [...el.querySelectorAll('.csk__x')], skiers = [...el.querySelectorAll('.csk__o > .csk__k')], me = el.querySelector('.csk__me'), eye = el.querySelector('.csk__v');
  const long = paths.map((p) => p.getTotalLength?.() || 0), open = RUNS.map((_, i) => LEVELS[1].open.includes(i)); let level = 1, held = false, turn = 0, scene;
  const draw = () => { el.dataset.l = level; press(buttons, level); set(told, LEVELS[level].why); signs.forEach((s, i) => { s.setAttribute('aria-pressed', String(open[i])); paths[i].toggleAttribute('data-open', open[i]); poles[i].toggleAttribute('data-shut', !open[i]); }); };
  const pick = (l) => { level = l; open.forEach((_, i) => { open[i] = LEVELS[l].open.includes(i); }); draw(); };
  const spot = (i, k) => { const a = paths[i].getPointAtLength(k * long[i]), b = paths[i].getPointAtLength(Math.min(long[i], k * long[i] + 6)); return [a.x, a.y, b.x - a.x]; };
  poles.forEach((p, i) => { if (!long[i]) return; const [x, y] = spot(i, 0.3); p.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`; });
  if (long[3]) { const [x, y] = spot(3, 0.52); me.style.transform = `translate(${(x + 34).toFixed(0)}px, ${(y - 58).toFixed(0)}px)`; }
  draw();
  scene = timeline({ el, still: 3, frame(t) {
    const big = innerWidth < 820 ? 1.8 : 1; // the whole mountain is small on a phone, whoever is on it is not
    if (!STILL && !held) { const u = t % 18; let i = 0; TURN.forEach(([at], k) => { if (u >= at) i = k + 1; }); if (i !== turn) { turn = i; pick(i ? TURN[i - 1][1] : 1); } }
    eye.style.transform = `rotate(${(-24 + Math.sin(t * 0.9) * 13).toFixed(1)}deg)`;
    skiers.forEach((s, n) => {
      const i = n % RUNS.length, u = t / SPEED + i * 0.23 + Math.floor(n / RUNS.length) / PER, asks = RUNS[i].asks; let k = u % 1, wait = false;
      if (asks) { const at = 0.5, hold = 0.24; wait = k > at && k < at + hold; k = k < at ? k : wait ? at : at + (k - at - hold) * ((1 - at) / (1 - at - hold)); if (n >= RUNS.length) { s.style.opacity = 0; return; } }
      if (!open[i] || !long[i]) { s.style.opacity = 0; return; } const [x, y, dx] = spot(i, k), face = dx < 0 ? -1 : 1, lean = clamp(Math.abs(dx) * 6, 8, 40);
      if (asks) me.toggleAttribute('data-go', k > 0.49 && u % 1 > 0.66 && u % 1 < 0.86);
      s.style.opacity = Math.min(1, k * 12, (1 - k) * 12).toFixed(2); s.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${((0.62 + k * 0.42) * face * big).toFixed(2)}, ${((0.62 + k * 0.42) * big).toFixed(2)}) rotate(${wait ? 0 : (50 - lean).toFixed(0)}deg)`;
    });
  } });
  buttons.forEach((b, l) => { b.onclick = () => { held = true; pick(l); scene.redraw(); }; });
  signs.forEach((b, i) => { b.onclick = () => { held = true; if (level !== 1) { level = 1; } open[i] = !open[i]; draw(); scene.redraw(); }; });
}
