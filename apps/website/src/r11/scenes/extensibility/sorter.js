// The wooden box every child has had: a hole for each shape. A hole is one of your Actions, its shape is the input it takes. What fits
// goes in and runs; what doesn't bounces off before any of your code is asked. Press a piece.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, press, run } from '../scene.js';
import { box, highlight, line, oval, poly, tell, words } from '../cli-sdk/parts.js';

const HOLES = [{ id: 'save-note', shape: 'round' }, { id: 'cut-release', shape: 'square' }, { id: 'release-check', shape: 'star' }];
const PIECES = [
  { code: "{ note: 'hello' }", shape: 'round', hue: '#e5484d', to: 0, say: '<b>It fits.</b> <code>save-note</code> takes a <code>note</code>, and a note is text.' },
  { code: '{ note: 42 }', shape: 'wedge', hue: '#4a8fe0', to: 0, no: true, say: '<b>It doesn’t fit.</b> <code>42</code> is not text, so <code>save-note</code> never runs.' },
  { code: "{ version: '2.4.0' }", shape: 'square', hue: '#f4b942', to: 1, say: '<b>It fits.</b> <code>cut-release</code> gets its version.' },
  { code: "{ note: 'hello', draft: true }", shape: 'bump', hue: '#9b6fd0', to: 0, no: true, say: '<b>One key too many.</b> A closed input takes what you declared, and nothing else.' },
  { code: "{ repo: 'payments-api', pullRequest: 482 }", shape: 'star', hue: '#3fa36c', to: 2, say: '<b>It fits.</b> <code>release-check</code> knows which pull request to look at.' },
];
export const html = `<div class="xs xs-sort"><canvas aria-hidden="true"></canvas><div class="xs-sort__k" role="group" aria-label="Try an input">${PIECES.map((p, i) => `<button type="button" aria-pressed="${!i}" aria-label="${p.code.replaceAll('"', '&quot;')}"><code aria-hidden="true">${highlight(p.code, 'ts')}</code></button>`).join('')}</div>
  <p class="xs-say ed-reserve"><span aria-live="polite">${PIECES[0].say}</span>${reserveHTML(PIECES.map((p) => p.say))}</p></div>`;
const FLY = 0.62, EVERY = 3;

export function mount(host) {
  const el = host.querySelector('.xs-sort'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('.xs-say span');
  let W, H, k, small, floor, toy, homes = [], holes = [], at = 0, since = STILL ? 9 : 0.1, extra = 0;
  const go = (i, mine) => { at = i; since = STILL ? 9 : 0; extra = mine ? 2.5 : 0; press(keys, i); if (STILL) tell(text, PIECES[i].say); };
  keys.forEach((b, i) => { b.onclick = () => { go(i, true); scene.redraw(); }; });
  function path(c, shape, r) {
    c.beginPath();
    if (shape === 'round' || shape === 'bump') c.arc(0, 0, r, 0, TAU);
    if (shape === 'bump') { c.moveTo(r * 1.75, -r * 0.1); c.arc(r * 1.2, -r * 0.1, r * 0.55, 0, TAU); }
    if (shape === 'square') c.roundRect(-r * 0.92, -r * 0.92, r * 1.84, r * 1.84, r * 0.16);
    if (shape === 'wedge') { c.moveTo(0, -r * 1.12); c.lineTo(r * 1.14, r * 0.86); c.lineTo(-r * 1.14, r * 0.86); c.closePath(); }
    if (shape === 'star') { for (let i = 0; i < 10; i++) { const q = i % 2 ? r * 0.56 : r * 1.2, a = (i * Math.PI) / 5 - Math.PI / 2; c.lineTo(Math.cos(a) * q, Math.sin(a) * q); } c.closePath(); }
  }
  const DEEP = { '#e5484d': '#a92d32', '#4a8fe0': '#2f66a8', '#f4b942': '#b9831c', '#9b6fd0': '#6b459c', '#3fa36c': '#27704a' };
  function piece(c, p, x, y, r, turn = 0, thick = 1) { c.save(); c.translate(x, y); c.rotate(turn); c.save(); c.translate(6 * k * thick, 7 * k * thick); path(c, p.shape, r); c.fillStyle = DEEP[p.hue]; c.fill(); c.restore(); path(c, p.shape, r); c.fillStyle = p.hue; c.fill(); c.globalAlpha = 0.28; c.lineWidth = 3 * k; c.strokeStyle = '#fff'; path(c, p.shape, r * 0.74); c.stroke(); c.globalAlpha = 1; c.restore(); }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    layout(w, h, phone) {
      W = w; H = h; small = phone || W < 1120; k = small ? (phone ? 0.68 : 0.98) : clamp(W / 1500, 0.8, 1.04); floor = H - 22 * k; toy = { x: W / 2, w: (phone ? 440 : 520) * k, h: 200 * k, y: 44 * k };
      holes = HOLES.map((h2, i) => ({ ...h2, x: toy.x + (i - 1) * 158 * k * (phone ? 0.88 : 1), y: toy.y + 92 * k }));
      const a = canvas.getBoundingClientRect(); homes = keys.map((b, i) => { const r = b.getBoundingClientRect(); return { x: small ? (W * (i + 0.5)) / 5 : r.left - a.left + r.width / 2, y: floor - (small ? 24 : 40 * k) }; });
    },
    frame(c, t, dt) {
      const was = since; since += dt; if (!STILL) { if (was < FLY && since >= FLY) tell(text, PIECES[at].say); if (since > EVERY + extra) go((at + 1) % 5, false); }
      const p = PIECES[at], hole = holes[p.to], knock = p.no && since > FLY && since < FLY + 0.4 ? Math.sin((since - FLY) * 44) * 4 * k * (1 - (since - FLY) / 0.4) : 0, lit = !p.no && since > FLY && since < FLY + 1.6;
      for (const y of [toy.y + toy.h, floor]) line(c, [[0, y], [W, y]], 'rgba(140,130,120,.35)', 2);
      // The box: wood, three holes, the name of each Action burnt in under its hole.
      const { x, y, w, h: th } = toy; oval(c, x, y + th + 3, w * 0.53, 10 * k, 'rgba(0,0,0,.25)'); c.save(); c.translate(knock, 0); poly(c, [[x - w / 2, y], [x - w / 2 + 34 * k, y - 34 * k], [x + w / 2 + 34 * k, y - 34 * k], [x + w / 2, y]], '#edc992'); poly(c, [[x + w / 2, y], [x + w / 2 + 34 * k, y - 34 * k], [x + w / 2 + 34 * k, y + th - 30 * k], [x + w / 2, y + th]], '#b98149'); box(c, x - w / 2, y, w, th, '#dcb27a', 4); c.strokeStyle = 'rgba(130,80,30,.2)'; c.lineWidth = 2; for (let i = 0; i < 5; i++) { c.beginPath(); for (let q = 0; q <= 20; q++) { const lx = x - w / 2 + (w * q) / 20, ly = y + (22 + i * 42) * k + Math.sin(q / 3 + i * 2) * 4; q ? c.lineTo(lx, ly) : c.moveTo(lx, ly); } c.stroke(); }
      holes.forEach((o, i) => { c.save(); c.translate(o.x, o.y); path(c, o.shape, 45 * k); c.fillStyle = '#5d3a1b'; c.fill(); c.save(); path(c, o.shape, 45 * k); c.clip(); c.translate(6 * k, 7 * k); path(c, o.shape, 45 * k); c.fillStyle = lit && i === p.to ? '#ffe08a' : '#3a2310'; c.fill(); c.restore(); c.restore(); words(c, o.id, o.x, y + th - 34 * k, 17 * k, '#5d3a1b', { weight: 600, font: 'ui-monospace, Menlo, monospace' }); }); c.restore();
      PIECES.forEach((q, i) => {
        const home = homes[i], r = 40 * k * (W < 820 ? 0.72 : 1); if (i !== at) return piece(c, q, home.x, home.y, r, (hash(i, 3) - 0.5) * 0.3);
        const v = ease(since / FLY), hx = holes[q.to].x, hy = holes[q.to].y; let px = home.x + (hx - home.x) * v, py = home.y + (hy - home.y) * v - Math.sin(v * Math.PI) * 110 * k, turn = (1 - v) * (hash(i, 3) - 0.5) * 0.3 + Math.sin(v * Math.PI) * 0.7, rr = r + (43 * k - r) * v;
        if (since >= FLY && !q.no) { const z = clamp((since - FLY) / 0.28), back = clamp((since - EVERY - extra + 0.45) / 0.35); if (back > 0 && !STILL) return piece(c, q, home.x, home.y - (1 - back) * 26 * k, r * back, 0); if (z >= 1) return undefined; rr *= 1 - z * 0.5; c.globalAlpha = 1 - z; piece(c, q, hx, hy, rr, 0, 0); c.globalAlpha = 1; return undefined; }
        if (since >= FLY && q.no) { if (STILL) { px = home.x; py = home.y; turn = 0; rr = r; } else { const z = clamp((since - FLY) / 0.75), side = home.x < hx ? -1 : 1; px = hx + (home.x - hx) * z; py = hy + (home.y - hy) * z * z - Math.sin(z * Math.PI) * 120 * k; turn = side * z * TAU; rr = 43 * k + (r - 43 * k) * z; } }
        piece(c, q, px, py, rr, turn); return undefined;
      });
      if (p.no && since > FLY && since < FLY + 0.35 && !STILL) for (let i = 0; i < 8; i++) { const a = (i * TAU) / 8, z = (since - FLY) / 0.35; line(c, [[hole.x + Math.cos(a) * (52 + z * 14) * k, hole.y + Math.sin(a) * (52 + z * 14) * k], [hole.x + Math.cos(a) * (62 + z * 30) * k, hole.y + Math.sin(a) * (62 + z * 30) * k]], '#e5484d', 4 * k); }
    },
  };
  return run(scene);
}
