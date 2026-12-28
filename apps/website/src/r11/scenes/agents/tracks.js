// Each account is a track, as long as what is left on it. The session is the train: when the end of its track comes too close, it
// changes to the next one without stopping. Press an account to change tracks yourself.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, ink, isDark, lerp, run, set } from '../scene.js';

const ACCOUNTS = [['maya@mayapark.dev', 'ChatGPT · Personal', 74, '2 h 10 min'], ['maya@northstar.studio', 'ChatGPT · Work', 31, '4 h 40 min'], ['oncall@northstar.studio', 'ChatGPT · On-call', 12, '6 days']].map(([name, plan, used, reset]) => ({ name, plan, used, reset }));
/** The pool moves on with 15% left; a session uses up about this much a second here. */
const LIMIT = 15, PACE = [2.4, 7.4, 8.4], CARS = ['Edit orders.ts', 'Run 64 tests', 'Read 12 files', 'Write the migration', 'Ask for a review', 'Edit cart.ts', 'Run 12 tests', 'Plan the move', 'Read the issue'];
const SAY = { start: (a) => `Your Codex session is on ${a.name}.`, moved: (a, b) => `${a.name} is down to ${LIMIT}% left. The session moved to ${b.name} before the limit and kept going.`, chosen: (b) => `You moved the session to ${b.name}. It kept going.` };
const used = (left) => `${Math.round(100 - left)}% used`;

export const html = `<div class="trk"><canvas aria-hidden="true"></canvas>
  ${ACCOUNTS.map((a, i) => `<button type="button" class="trk__a" style="--i:${i}" aria-pressed="${!i}"><b>${a.name}</b><span>${a.plan}</span><em class="tnum">${used(100 - a.used)}</em><span>resets in ${a.reset}</span></button>`).join('')}
  <div class="trk__e">${mark('codex')}<p><b>Move orders to the new database</b><span>Turn 6, running</span></p></div><p class="trk__m"><b>${LIMIT}% left</b>Time to change tracks</p></div>
  <p class="trk__s" aria-live="polite">${SAY.start(ACCOUNTS[0])}</p>`;

export function mount(host) {
  const el = host.querySelector('.trk'), labels = [...el.querySelectorAll('.trk__a')], engine = el.querySelector('.trk__e'), marker = el.querySelector('.trk__m'), says = host.querySelector('.trk__s');
  let W, H, small, x0, unit, ys, speed, bend, length, tall, left = ACCOUNTS.map((a) => 100 - a.used), on = 0, from = 0, moved = -9, rolled = ACCOUNTS.map(() => 0), now = 0;
  const change = (i, line) => { if (i === on) return; from = on; on = i; moved = now; set(says, line); labels.forEach((b, k) => b.setAttribute('aria-pressed', String(k === on))); };
  /** The points between two tracks travel left with the ground, so the train bends through them car by car. */
  const railAt = (x, t) => (STILL ? ys[on] : lerp(ys[from], ys[on], ease((x - (x0 + 30 - (t - moved) * speed)) / bend + 1)));
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.2, still: 3,
    layout(w, h, phone) { W = w; H = h; small = phone; speed = small ? 150 : 270; bend = small ? 260 : 560; x0 = small ? W * 0.5 : Math.min(W * 0.46, 760); unit = (W - x0 - (small ? 18 : 70)) / 100; length = engine.offsetWidth; tall = engine.offsetHeight; ys = ACCOUNTS.map((_, i) => H * ((i + 1) / 3) - (small ? 34 : 30)); marker.style.left = `${x0 + LIMIT * unit}px`; labels.forEach((b, i) => { b.style.top = `${ys[i] - (small ? 84 : 86)}px`; b.style.left = small ? '' : `${x0 + LIMIT * unit + 2}px`; }); },
    frame(c, t, dt) {
      now = t; const dark = isDark(), amber = dark ? '255,177,74' : '197,106,0', rose = dark ? '239,127,127' : '179,38,30';
      if (!STILL) {
        rolled.forEach((_, i) => { if (i === on || (i === from && t - moved < (x0 + bend) / speed)) rolled[i] += dt * speed; }); left[on] = Math.max(2, left[on] - dt * PACE[on]);
        if (left[on] <= LIMIT && t - moved > 5) { const next = (on + 1) % 3; if (left[next] > 30) change(next, SAY.moved(ACCOUNTS[on], ACCOUNTS[next])); }
        // An account that has rested gets its quota back, so its track grows again.
        ACCOUNTS.forEach((a, i) => { if (i !== on && t - moved > 3 && left[i] < 100 - a.used) left[i] = Math.min(100 - a.used, left[i] + dt * 46); });
      }
      marker.toggleAttribute('data-on', left[on] < LIMIT + 7);
      ys.forEach((y, i) => {
        const active = i === on, end = x0 + left[i] * unit, a = active ? 1 : 0.42, step = 22, shift = rolled[i] % step;
        c.fillStyle = ink(0.13 * a + 0.05); for (let x = -shift; x < end; x += step) c.fillRect(x, y - 13, 5, 26);
        c.fillStyle = ink(active ? 0.5 : 0.24); c.fillRect(0, y - 8, end, 2); c.fillRect(0, y + 6, end, 2);
        if (active) { const near = left[i] < LIMIT + 7; c.fillStyle = `rgba(${near ? amber : dark ? '90,211,140' : '23,115,63'},.95)`; c.fillRect(x0, y - 8.500, end - x0, 3); c.fillRect(x0, y + 5.500, end - x0, 3); }
        c.fillStyle = `rgba(${rose},${active ? 1 : 0.5})`; c.beginPath(); c.roundRect(end, y - 20, 7, 40, 3.5); c.fill();
        labels[i].style.setProperty('--on', active ? 1 : 0); set(labels[i].querySelector('em'), used(left[i]));
      });
      const lead = x0 + 30 - (t - moved) * speed, width = small ? 74 : 138, gap = 6;
      if (!STILL && lead > -60) { c.strokeStyle = ink(0.42); c.lineWidth = 2; for (const d of [-7, 7]) { c.beginPath(); for (let x = lead - bend; x <= lead; x += 14) c.lineTo(x, railAt(x, t) + d); c.stroke(); } }
      c.font = `500 ${small ? 0 : 12.5}px Inter, sans-serif`; c.textBaseline = 'middle';
      const front = x0 - (small ? 150 : 330), count = Math.ceil(front / (width + gap)) + 1;
      for (let i = count - 1; i >= 0; i--) {
        const x = front - (i + 1) * (width + gap), y = railAt(x + width, t), y2 = railAt(x, t);
        c.save(); c.translate(x + width / 2, (y + y2) / 2); c.rotate(Math.atan2(y - y2, width)); c.fillStyle = dark ? '#2a2824' : '#e9e6e0'; c.beginPath(); c.roundRect(-width / 2, -19, width, 38, 9); c.fill();
        if (!small) { c.fillStyle = ink(0.72); c.textAlign = 'center'; c.fillText(CARS[i % CARS.length], 0, 1); } c.restore();
      }
      const back = railAt(x0 - length, t), nose = railAt(x0, t); engine.style.transform = `translate(${x0 - length}px, ${((back + nose) / 2 - tall / 2).toFixed(1)}px) rotate(${Math.atan2(nose - back, length).toFixed(4)}rad)`;
      if (!STILL) { c.fillStyle = `rgba(${amber},${0.75 + 0.25 * Math.sin(t * 4)})`; c.beginPath(); c.arc(x0 + 8, railAt(x0 + 8, t), 3.5, 0, TAU); c.fill(); }
    },
  };
  labels.forEach((b, i) => { b.onclick = () => { if (left[i] < LIMIT + 4) left[i] = 100 - ACCOUNTS[i].used; change(i, SAY.chosen(ACCOUNTS[i])); if (STILL) scene.redraw(); }; });
  return run(scene);
}
