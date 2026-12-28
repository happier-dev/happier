// A computer's memory as a car park from above, as wide as the screen. When it stays full, the ones nobody is using drive out, in a
// fixed order; whoever is working stays, and so does everything that isn't Happier's. Switch the guard off, or bring them back.
import { STILL, TAU, bitmap, clamp, ease, hash, lerp, run, set } from '../scene.js';
import { box, line } from './paint.js';

const KINDS = [
  { id: 'browser', name: 'Idle browsers', first: 'Leave first', hue: '#78a9ff', wide: 40, long: 74 },
  { id: 'server', name: 'Dev servers nobody uses', first: 'Then these', hue: '#f2c14e', wide: 46, long: 98 },
  { id: 'idle', name: 'Idle sessions you can resume', first: 'Only then these', hue: '#a7adb8', wide: 43, long: 84 },
  { id: 'busy', hue: '#f4efe6', wide: 43, long: 84 }, { id: 'other', hue: '#59616e', wide: 52, long: 112 },
];
const BUSY = 3, OTHER = 4, MARKS = ['claude', 'codex', 'antigravity'], INKS = ['#b4512a', '#111111', '#2f5bd8'], T = { full: 2.8, go: 5.6, gap: 0.72, back: 20, lap: 29 };
const SAYS = { calm: ['Calm', 'Everything has a place.'], wait: ['Critical', 'Happier waits to see if it lasts. Short peaks are left alone.'], go: ['Critical for 2 minutes', 'Now the idle ones leave, one at a time.'], done: ['Calm again', 'Every stop is in Activity, with its reason. You can bring them back for 30 days.'], off: ['Critical', 'Guard is off, so nothing leaves. The next big job may not fit.'], back: ['Calm', 'They’re back where they were.'] };

export const html = `<div class="pk"><p class="pk__s" data-s="ok" aria-live="polite"><b>Memory pressure: ${SAYS.done[0]}</b><span>${SAYS.done[1]}</span></p><canvas aria-hidden="true"></canvas>
  <div class="pk__l"><ol>${KINDS.slice(0, 3).map((x) => `<li style="--hue:${x.hue}"><b>${x.name}</b><span>${x.first}</span></li>`).join('')}</ol><p><b>Never touched</b><span>Working sessions, approvals that wait for you, plain terminals, and anything that isn’t Happier’s.</span></p></div>
  <div class="pk__k"><button type="button" role="switch" aria-checked="true"><i></i><span>Memory Guard</span></button><button type="button">Bring them back</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pk'), canvas = el.querySelector('canvas'), [title, text] = el.querySelectorAll('.pk__s > *'), sign = el.querySelector('.pk__s'), rows = [...el.querySelectorAll('ol li')], [guard, back] = el.querySelectorAll('.pk__k button');
  let W, H, k, bay, deep, cols, x0, lane, cars = [], order = [], marks = [], on = true, returned = 0, shown = '', now = 0;
  const SPEED = () => Math.max(420, W * 0.5), away = 3.4;
  const say = (key) => { if (shown === key) return; shown = key; const [a, b] = SAYS[key]; set(title, `Memory pressure: ${a}`); set(text, b); sign.dataset.s = ['wait', 'go', 'off'].includes(key) ? 'bad' : 'ok'; };
  function car(c, kind, x, y, angle, lights, n) {
    const { wide, long, hue } = KINDS[kind], w = wide * k, h = long * k; c.save(); c.translate(x, y); c.rotate(angle);
    box(c, -w / 2 + 3, -h / 2 + 5, w, h, 'rgba(0,0,0,.28)', 11 * k);
    if (lights) { const g = c.createLinearGradient(0, -h / 2, 0, -h / 2 - 52 * k); g.addColorStop(0, 'rgba(255,240,200,.5)'); g.addColorStop(1, 'rgba(255,240,200,0)'); c.fillStyle = g; for (const s of [-1, 1]) { c.beginPath(); c.moveTo(s * w * 0.2, -h / 2 + 2); c.lineTo(s * w * 0.4, -h / 2 + 2); c.lineTo(s * w * 0.62, -h / 2 - 52 * k); c.lineTo(s * w * 0.06, -h / 2 - 52 * k); c.fill(); } }
    box(c, -w / 2, -h / 2, w, h, hue, (kind === OTHER ? 6 : 11) * k);
    if (kind === OTHER) { box(c, -w / 2 + 4 * k, -h / 2 + 30 * k, w - 8 * k, h - 35 * k, '#6d7684', 3); box(c, -w / 2 + 5 * k, -h / 2 + 8 * k, w - 10 * k, 13 * k, '#23272e', 3 * k); for (let i = 0; i < 4; i++) box(c, -w / 2 + 9 * k, -h / 2 + (40 + i * 16) * k, w - 18 * k, 2, '#59616e'); }
    else { const glass = 'rgba(22,26,34,.78)'; box(c, -w / 2 + 5 * k, -h / 2 + 17 * k, w - 10 * k, 13 * k, glass, 4 * k); box(c, -w / 2 + 6 * k, h / 2 - 17 * k, w - 12 * k, 8 * k, glass, 3 * k); box(c, -w / 2 + 5 * k, -h / 2 + 33 * k, w - 10 * k, h - 54 * k, 'rgba(255,255,255,.2)', 5 * k); const sizeM = 21 * k; if (kind === BUSY || kind === 2) { c.globalAlpha = kind === 2 ? 0.55 : 1; c.rotate(-angle); const off = (h / 2 - 17 * k - (h / 2 - 32 * k)) * -0.1, ox = -Math.sin(angle) * off, oy = Math.cos(angle) * off; c.drawImage(marks[n % 3], ox - sizeM / 2, oy - sizeM / 2 + (Math.cos(angle) < 0 ? -4 : 4) * k, sizeM, sizeM); c.rotate(angle); c.globalAlpha = 1; } }
    if (lights) for (const s of [-1, 1]) box(c, s * w * 0.32 - 4 * k, -h / 2, 8 * k, 4 * k, '#fff2c4', 2);
    c.restore();
  }
  /** Where a car is `s` seconds after it started to leave: out of its bay, round the corner, along the lane. */
  const place = (it, s) => { const up = it.row === 0, from = up ? Math.PI : 0, out = ease(s / 1.05), run = Math.max(0, s - 0.6), go = SPEED() * (run < 0.7 ? (run * run) / 1.4 : run - 0.35); return [it.x + go, lerp(it.y, lane, out), lerp(from, from + (up ? -1 : 1) * Math.PI / 2, ease((s - 0.45) / 0.6))]; };
  const scene = {
    el, canvas, still: 19, threshold: 0.2,
    async layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.82 : clamp(W / 1600, 0.82, 1.08); bay = 66 * k; deep = 128 * k; cols = Math.ceil(W / bay) + 1; if (cols % 2) cols += 1; x0 = (W - cols * bay) / 2; lane = H / 2; cars = [];
      for (let row = 0; row < 2; row++) for (let i = 0; i < cols; i++) { const n = row * 97 + i, v = hash(n, 21), kind = v < 0.13 ? 0 : v < 0.25 ? 1 : v < 0.4 ? 2 : v < 0.78 ? BUSY : OTHER; cars.push({ n, row, kind, x: x0 + (i + 0.5) * bay, y: row ? H - deep / 2 - 6 : deep / 2 + 6 }); }
      const seen = (it) => it.x > 20 && it.x < W - 20; order = [0, 1, 2].flatMap((kind) => cars.filter((it) => it.kind === kind && seen(it)).sort((a, b) => hash(a.n, 5) - hash(b.n, 5)).slice(0, W < 820 ? 2 : [5, 4, 3][kind]).sort((a, b) => b.x - a.x)); cars.forEach((it) => { it.turn = order.indexOf(it); it.leaves = T.go + it.turn * T.gap + it.kind * 0.7; });
      cars.filter((it) => it.kind === BUSY && seen(it) && hash(it.n, 31) > 0.7).sort((a, b) => a.x - b.x).slice(0, 4).forEach((it, i) => { it.late = i + 0.6; });
      marks = await Promise.all(MARKS.map((id, i) => bitmap(id, 64, INKS[i])));
    },
    frame(c, time) {
      const t = STILL ? scene.still : (now = time); if (!STILL && time > T.lap + (returned ? 3 : 0)) { returned = 0; scene.restart(); return; }
      const left = on ? order.filter((it) => t > it.leaves + 0.5 && !returned).length : 0, end = T.go + order.length * T.gap + 2.4, home = returned || (!STILL && on && t > T.back ? T.back : 0);
      say(!on ? (t < T.full ? 'calm' : 'off') : home && t > home + 1.5 ? 'back' : t < T.full ? 'calm' : t < T.go ? 'wait' : t < end && !home ? 'go' : 'done'); rows.forEach((li, i) => { const gone = order.filter((it) => it.kind === i && on && !home && t > it.leaves + 0.5).length; li.toggleAttribute('data-on', gone > 0); }); const can = !!(on && left && !home); if (back.disabled === can) back.disabled = !can;
      box(c, 0, 0, W, H, '#2b2f37'); c.fillStyle = 'rgba(255,255,255,.055)'; for (let i = 0; i < W / 9; i++) c.fillRect(hash(i, 1) * W, hash(i, 2) * H, 2, 2);
      c.fillStyle = 'rgba(255,255,255,.62)'; for (let i = 0; i <= cols; i++) { c.fillRect(x0 + i * bay - 1.5, 0, 3, deep); c.fillRect(x0 + i * bay - 1.5, H - deep, 3, deep); } c.fillStyle = 'rgba(255,214,110,.75)'; for (let x = 10; x < W; x += 58) c.fillRect(x, lane - 1.5, 30, 3);
      const moving = []; cars.forEach((it) => {
        if (it.turn >= 0 && on) { const gone = Math.max(0, t - it.leaves), s = home ? Math.min(away, home - it.leaves) - Math.max(0, t - home - (order.length - 1 - it.turn) * 0.42) * 1.5 : gone; if (s >= away) return; if (s > 0) return void moving.push([it, s]); }
        if (it.late && !STILL) { const s = 2.8 - (t - it.late * 0.55) * 1.35; if (s >= 2.6) return; if (s > 0) return void moving.push([it, s]); }
        car(c, it.kind, it.x + (it.kind === BUSY && !STILL ? Math.sin(t * 21 + it.n) * 0.35 : 0), it.y, it.row ? 0 : Math.PI, it.kind === BUSY, it.n);
      });
      moving.forEach(([it, s]) => { const [x, y, a] = place(it, s); car(c, it.kind, x, y, a, true, it.n); });
      if (!on && t > T.full) { const v = 0.5 + 0.5 * Math.sin(t * 4); line(c, [[0, 2], [W, 2]], `rgba(239,127,127,${0.35 + 0.4 * v})`, 4); line(c, [[0, H - 2], [W, H - 2]], `rgba(239,127,127,${0.35 + 0.4 * v})`, 4); }
    },
  };
  guard.onclick = () => { on = !on; returned = 0; guard.setAttribute('aria-checked', String(on)); scene.restart(); shown = ''; scene.redraw(); };
  back.onclick = () => { returned = STILL ? 0.01 : now; scene.redraw(); };
  return run(scene);
}
