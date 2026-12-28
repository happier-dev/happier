// Two tin cans and a string. You talk into yours, Voice listens at the other end, and more strings run from there to every session you have.
// Ask something: the sentence runs down the string, the right tin rattles, and the answer comes back to your ear.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, ink, press, run, set, typed } from '../scene.js';
import { keys, paintVoice, voice } from './parts.js';

/** Every session is a tin, and your screen hangs on a string of its own: its agent, its name, and where it hangs, in hundredths of its corner (wide, then phone). */
const TINS = [
  { by: 'claude', name: 'Release 0.3', at: [20, 2], phone: [22, 4] }, { by: 'codex', name: 'Relay retry', at: [57, 0], phone: [64, 6] }, { screen: true, name: 'Your screen', at: [89, 13], phone: [24, 69] },
  { by: 'claude', name: 'Review #2481', at: [38, 35], phone: [30, 37] }, { by: 'opencode', name: 'Nightly release', at: [74, 42], phone: [72, 38] }, { by: 'codex', name: 'Settings modal', at: [18, 70], phone: [0, 0] },
  { by: 'antigravity', name: 'Price list', at: [49, 73], phone: [66, 70] }, { by: 'claude', name: 'Christmas menu', at: [88, 71], phone: [0, 0] },
];
const SCREEN = 2, ALL = TINS.map((_, i) => i).filter((i) => i !== SCREEN);
const TURNS = [
  { ask: 'How’s the relay retry going?', to: [1], note: '2 of 5 tests pass', say: 'Two of five tests pass. Codex wants to know how long a wait may get.' },
  { ask: 'Thirty seconds at most. Tell it.', to: [1], note: 'Got it', say: 'Told it. Relay retry is using a 30-second cap.' },
  { ask: 'What does this red button do?', to: [SCREEN], note: 'Looking at it', say: 'It deletes the whole order. You want the grey one above it.' },
  { ask: 'What needs me?', to: ALL, from: 3, note: 'Needs you', say: 'One thing. Review #2481 wants to run its tests on Studio.' },
];
const rest = (t) => (t.screen ? 'Shared' : 'Working');
/** Seconds into a turn: you talk, Voice asks the session, the tin rattles, Voice answers, the next turn. */
const T = { talk: 1.7, ask: 2.5, back: 3.7, say: 4.2, said: 6.6, end: 10.5 };

const can = (label) => `<svg viewBox="0 0 132 92" aria-hidden="true"><path d="M18 4h94v84H18z" fill="var(--tin)"/><path d="M34 4h60v84H34z" fill="${label}"/><path d="M27 4v84M103 4v84" stroke="var(--tin-2)" stroke-width="3"/><path d="M18 58h94v30H18z" fill="rgba(0,0,0,.13)"/><path d="M18 4h94v9H18z" fill="rgba(255,255,255,.26)"/><ellipse cx="18" cy="46" rx="14" ry="42" fill="var(--tin-2)"/><ellipse cx="18" cy="46" rx="10.5" ry="36.5" fill="#17181d"/><ellipse cx="112" cy="46" rx="14" ry="42" fill="var(--tin-3)"/><circle cx="116" cy="46" r="3.6" fill="var(--tin-2)"/></svg>`;
const monitor = '<svg viewBox="0 0 132 92" aria-hidden="true"><path d="M52 72h28l5 16H47z" fill="var(--tin-2)"/><rect x="8" y="2" width="116" height="74" rx="9" fill="var(--tin)"/><rect x="15" y="9" width="102" height="60" rx="4" fill="#24407a"/><path d="M25 20h52M25 31h36" stroke="#fff" stroke-opacity=".55" stroke-width="5" stroke-linecap="round"/><rect x="66" y="46" width="42" height="14" rx="5" fill="#ef5b4b"/><rect x="66" y="28" width="42" height="13" rx="5" fill="#8d9bb8"/></svg>';
export const html = `<div class="vca"><canvas class="vca__c" aria-hidden="true"></canvas>
  <div class="vca__me">${can('#e9573f')}<i class="vca__e"></i><b>You</b></div><div class="vca__it">${can('#2b2636')}<i class="vca__e"></i><i class="vca__o"></i>${voice(44)}<b>Voice</b></div>
  <p class="vca__q ed-reserve"><span>${TURNS[0].ask}</span>${reserveHTML(TURNS.map((t) => t.ask))}</p><p class="vca__a ed-reserve"><span>${TURNS[0].say}</span>${reserveHTML(TURNS.map((t) => t.say))}</p>
  <ul class="vca__t">${TINS.map((t, i) => `<li style="--x:${t.at[0]};--y:${t.at[1]};--px:${t.phone[0]};--py:${t.phone[1]}"${t.phone[0] ? '' : ' class="is-extra"'}${i === 1 ? ' data-on' : ''}><span class="vca__s">${t.screen ? monitor : `${can('var(--paper)')}${mark(t.by)}`}<i class="vca__e"></i></span><b>${t.name}</b><small>${i === 1 ? TURNS[0].note : rest(t)}</small></li>`).join('')}</ul></div>
  ${keys('Say something', TURNS.map((t) => `“${t.ask}”`))}`;

export function mount(host) {
  const el = host.querySelector('.vca'), canvas = el.querySelector('canvas'), buttons = [...host.querySelectorAll('.v-keys button')], q = el.querySelector('.vca__q span'), a = el.querySelector('.vca__a span'), tins = [...el.querySelectorAll('li')], notes = tins.map((li) => li.querySelector('small'));
  const ends = { me: el.querySelector('.vca__me .vca__e'), in: el.querySelector('.vca__it .vca__e'), out: el.querySelector('.vca__o'), tins: tins.map((li) => li.querySelector('.vca__e')) };
  let turn = 0, start = 0, now = 0, at = null, sun = '';
  paintVoice(el);
  const go = (i, t = now) => { turn = i; start = t; press(buttons, i); };
  /** A string between two points. `loud` is how hard it shakes at k (0 to 1), and `flow` which way the shaking runs. */
  function string(c, [x0, y0], [x1, y1], { sag = 0, loud = () => 0, flow = 1, t, width = 2, dim = 0.4, hue }) {
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len, n = Math.max(8, Math.round(len / 5)), pts = [];
    for (let i = 0; i <= n; i++) { const k = i / n, v = loud(k) * Math.sin(Math.PI * k) ** 0.4, w = v * Math.sin(k * len * 0.062 - flow * t * 24) * Math.sin(k * len * 0.021 - flow * t * 7 + 1); pts.push([x0 + dx * k + nx * w, y0 + dy * k + ny * w + 4 * sag * k * (1 - k), Math.min(1, v / 9)]); }
    c.lineWidth = width; c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = ink(dim); c.beginPath(); pts.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y)); c.stroke();
    if (!hue) return; c.strokeStyle = hue; for (let i = 1; i <= n; i++) { if (pts[i][2] < 0.04) continue; c.globalAlpha = pts[i][2]; c.beginPath(); c.moveTo(pts[i - 1][0], pts[i - 1][1]); c.lineTo(pts[i][0], pts[i][1]); c.stroke(); } c.globalAlpha = 1;
  }
  /** Shaking that starts at one end and dies away at the other, while somebody talks from `from` to `to` seconds. */
  const talk = (t, from, to, size, back) => (k) => { const d = back ? 1 - k : k, u = t - d * 0.45; if (u < from || u > to) return 0; return size * Math.min(1, (u - from) * 5, (to - u) * 5) * (0.55 + 0.45 * Math.sin(u * 13) * Math.sin(u * 5.3)); };
  const scene = {
    el, canvas, still: 0, threshold: 0.15,
    layout() { const box = canvas.getBoundingClientRect(), mid = (n) => { const r = n.getBoundingClientRect(); return r.width ? [r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top] : null; }; at = { me: mid(ends.me), in: mid(ends.in), out: mid(ends.out), tins: ends.tins.map(mid) }; sun = getComputedStyle(el).getPropertyValue('--said').trim(); },
    frame(c, time) {
      now = time; let t = STILL ? T.said + 1 : time - start; if (!STILL && t > T.end) { go((turn + 1) % TURNS.length, time); t = 0; }
      const { ask, say, to, note, from = to[0] } = TURNS[turn], mine = talk(t, 0.15, T.talk, 13), hers = talk(t, T.say, T.said, 13, true), yours = t < T.say - 0.2;
      typed(q, ask, STILL ? 1 : t / T.talk); typed(a, say, STILL ? 1 : (t - T.say) / (T.said - T.say));
      string(c, at.me, at.in, { sag: 12, loud: yours ? mine : hers, flow: yours ? 1 : -1, t, width: 2.6, dim: 0.62, hue: yours ? ink(1) : sun });
      at.tins.forEach((p, i) => {
        if (!p) return; const asked = to.includes(i), late = asked && to.length > 1 ? i * 0.09 : 0, out = talk(t - late, T.talk + 0.05, T.ask, 6), back = talk(t - late, T.back, T.say + 0.2, 6, true), answers = i === from;
        string(c, at.out, p, { sag: 10 + Math.abs(p[1] - at.out[1]) * 0.05, loud: !asked ? () => 0 : t < T.back ? out : answers ? back : () => 0, flow: t < T.back ? 1 : -1, t: t + i, width: 1.3, dim: 0.24, hue: t < T.back ? ink(1) : sun });
        const rattle = !STILL && asked && t - late > T.ask - 0.1 && t - late < T.back - (answers ? 0 : 0.7), told = answers && t > T.ask + 0.5;
        tins[i].toggleAttribute('data-rattle', rattle); tins[i].toggleAttribute('data-on', told); set(notes[i], told ? note : rest(TINS[i]));
      });
    },
  };
  buttons.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
