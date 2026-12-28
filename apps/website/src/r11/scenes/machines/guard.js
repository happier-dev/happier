// Memory runs short, and Guard stops what nobody uses, in its fixed order, until there is room again. What works or waits for you stays.
import { STILL, ease, set, timeline } from '../scene.js';

const TOTAL = 64, CALM = 14.6;
/** What runs, how much memory it takes, and its place in the order Guard follows; no place means it is never touched. */
const RUNS = [
  { name: 'Browser, idle', gb: 6.2, turn: 1 }, { name: 'Dev server, unused', gb: 4.1, turn: 2 }, { name: 'Session, idle', gb: 2.6, turn: 3, after: 'Stopped. Resume it any time' },
  { name: 'Claude, working on the checkout', gb: 11.4, why: 'Working' }, { name: 'Codex, waiting for your approval', gb: 7.8, why: 'Waits for you' }, { name: 'Terminal', gb: 1.2, why: 'A plain terminal' }, { name: 'Your video editor', gb: 14.9, why: 'Not Happier’s' },
];
const FULL = RUNS.reduce((sum, r) => sum + r.gb, CALM - 1), MOST = Math.max(...RUNS.map((r) => r.gb)), FREED = RUNS.reduce((sum, r) => sum + (r.turn ? r.gb : 0), 0);
const free = (gb) => `${(TOTAL - gb).toFixed(1)} GB free`;

export const html = `<div class="gd" data-s="ok"><div class="gd__m"><p class="gd__n"><b class="tnum">${free(FULL - FREED)}</b><span>of ${TOTAL} GB on Mac Studio</span></p><p class="gd__s" aria-live="polite">Room again. Nothing you use was stopped.</p>
    <p class="gd__k"><button type="button" class="gd__w" role="switch" aria-checked="true" aria-label="Guard"><i></i></button><span>Guard is <em>on</em></span></p><button type="button" class="go">Run short of memory</button></div>
  <ul>${RUNS.map((r) => `<li${r.turn ? ' data-off' : ''} style="--w:${(r.gb / MOST).toFixed(3)}"><b>${r.name}</b><span>${r.turn ? r.after ?? 'Stopped' : r.why}</span><em class="tnum">${r.gb} GB</em><i></i></li>`).join('')}</ul></div>`;

export function mount(host) {
  const el = host.querySelector('.gd'), number = el.querySelector('.gd__n b'), say = el.querySelector('.gd__s'), knob = el.querySelector('.gd__w'), word = el.querySelector('.gd__k em'), go = el.querySelector('.go'), rows = [...el.querySelectorAll('li')]; let on = true, base = 0;
  const scene = timeline({ el, still: 20, frame(t) {
    const v = t - base, tight = v > 2.4, stops = RUNS.map((r) => (r.turn && on ? 4 + (r.turn - 1) * 1.5 : Infinity)), used = FULL - 12 * (1 - ease(v / 2.6)) - RUNS.reduce((sum, r, i) => sum + r.gb * ease((v - stops[i]) / 0.7), 0), done = v > 8.4;
    set(number, free(used)); el.dataset.s = !tight ? 'up' : on && done ? 'ok' : 'low';
    RUNS.forEach((r, i) => { const off = v > stops[i]; rows[i].toggleAttribute('data-off', off); rows[i].toggleAttribute('data-next', !off && tight && v > stops[i] - 0.8); set(rows[i].children[1], off ? r.after ?? 'Stopped' : r.turn ? (tight && on ? `Goes ${['first', 'second', 'third'][r.turn - 1]}` : 'Nobody uses it') : r.why); });
    set(say, !tight ? 'More and more is running.' : !on ? 'Memory runs short, and nothing is stopped for you.' : done ? 'Room again. Nothing you use was stopped.' : 'Memory runs short. Idle work goes first.');
    if (!STILL && on && v > 17) base = t;
  } });
  const again = () => { base = STILL ? (base ? 0 : scene.t - 3) : scene.t; scene.redraw(); };
  go.onclick = again; knob.onclick = () => { on = !on; knob.setAttribute('aria-checked', String(on)); set(word, on ? 'on' : 'off'); if (STILL) { base = 0; scene.redraw(); } else again(); };
}
