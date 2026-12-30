// The whole factory as one long machine with windows, as wide as the screen, on one night. An issue falls into the funnel and goes from
// window to window: a plan, code, a test, a review, a preview. What fails its test flies back through the glass tube to be built again.
// Pull requests pile up on your counter while you sleep; nothing leaves it before you press the button.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, run } from '../scene.js';
import { C, box, disc, line, logos, piece, poly, robot, words, you } from './parts.js';

const STOPS = ['Issues', 'Plan', 'Build', 'Test', 'Review', 'Preview', 'You'], CREW = [null, 'claude', 'codex', 'antigravity', 'claude', null, null];
const STEP = 1.7, MOVE = 0.55, HOUR = 45, NIGHT = 22 * 60, MORNING = 7 * 60, START = 5 * 60 + 30; // seconds a step takes, how long it moves; minutes a step lasts
/** Six places on the belt: the second piece fails its test and comes back in the fourth place, which is empty until then. */
const PATTERN = ['ok', 'fails', 'ok', 'again', 'ok', 'ok'], FROM = ['github', 'linear', 'sentry', 'github', 'jira', 'github'];
const say = (n, asleep, out) => (n ? `<b class="tnum">${n} pull request${n > 1 ? 's' : ''}</b> ${n > 1 ? 'wait' : 'waits'} on your counter. ${asleep ? 'Nobody had to stay up.' : 'Read, then merge.'}` : out ? '<b>Merged, by you.</b> The next night can come.' : '<b>The night shift is at work.</b> You are not.');
const FIRST = say(5, false, 0), ALL = [FIRST, say(8, true, 0), say(0, false, 1), say(0, false, 0)];

export const html = `<div class="fy-m"><canvas aria-hidden="true"></canvas><ol>${STOPS.map((s) => `<li>${s}</li>`).join('')}</ol><button type="button" class="fy-go">Merge</button>
  <p class="fy-say ed-reserve"><span aria-live="polite">${FIRST}</span>${reserveHTML(ALL)}</p></div>`;

/** Where the stations stand: middle x and belt y. On a phone the belt goes down in three rows, like a letter S. */
const plan = (W, phone) => {
  if (phone) return { k: 0.78, w: 92, at: [[W * 0.16, 226], [W * 0.505, 226], [W * 0.83, 226], [W * 0.83, 446], [W * 0.5, 446], [W * 0.17, 446], [W * 0.5, 640]], hulls: [[W * 0.33, W + 20, 226], [-20, W + 20, 446]], counter: [W * 0.18, W + 20] };
  const k = clamp(W / 1760, 0.72, 1.06), a = Math.max(W * 0.075, 92 * k), b = W - Math.max(W * 0.085, 128 * k), first = a + 178 * k, last = b - 212 * k, y = 246 * k + 14, at = [[a, y], ...[0, 1, 2, 3, 4].map((i) => [lerp(first, last, i / 4), y]), [b, y]];
  return { k, w: Math.min(150 * k, ((last - first) / 4) * 0.74), at, hulls: [[first - 104 * k, last + 104 * k, y]], counter: [b - 104 * k, W + 20] };
};

export function mount(host) {
  const el = host.querySelector('.fy-m'), canvas = el.querySelector('canvas'), names = [...el.querySelectorAll('li')], button = el.querySelector('button'), text = el.querySelector('p span');
  let W, H, g, k, small, faces, me, back, pile = Array.from({ length: STILL ? 5 : 3 }, (_, i) => ({ id: i, t: 9 })), gone = [], step = -1, clock = START, woke = -1, out = 0, mint = 10, dark = '';
  const wall = (c, x0, x1, y) => {
    // One hull: a rounded body with a trim, rivets, a gauge between two windows, and feet.
    const top = y - 170 * k, h = 262 * k, r = 34 * k; for (let x = x0 + 60 * k; x < x1 - 20 * k; x += 170 * k) box(c, x, y + 84 * k, 26 * k, 34 * k, C.navy, 4);
    box(c, x0, top, x1 - x0, h, C.coral, r); c.save(); c.beginPath(); c.roundRect(x0, top, x1 - x0, h, r); c.clip(); c.fillStyle = C.deep; c.fillRect(x0, y + 66 * k, x1 - x0, 30 * k); c.fillStyle = 'rgba(255,255,255,.2)'; c.fillRect(x0, top, x1 - x0, 9 * k); c.fillStyle = C.cream; c.fillRect(x0, y + 60 * k, x1 - x0, 6 * k); c.restore();
    c.fillStyle = 'rgba(90,30,16,.32)'; for (let x = x0 + 26 * k; x < x1 - 12 * k; x += 30 * k) { c.beginPath(); c.arc(x, top + 22 * k, 2.6 * k, 0, TAU); c.fill(); }
  };
  /** What stands on the roof over a station, so every window has its own shape above it. */
  const roof = [null,
    (c, x, y) => { box(c, x - 44 * k, y - 26 * k, 88 * k, 30 * k, C.teal, [12 * k, 12 * k, 0, 0]); for (let i = 0; i < 4; i++) disc(c, x - 27 * k + i * 18 * k, y - 11 * k, 5 * k, i % 2 ? C.cream : C.sun); },
    (c, x, y) => { for (const [d, h] of [[-64, 58], [-28, 40]]) { box(c, x + d * k, y - h * k, 26 * k, (h + 6) * k, C.navy, 4); box(c, x + (d - 4) * k, y - h * k, 34 * k, 10 * k, C.sun, 3); } },
    null,
    (c, x, y) => { box(c, x - 34 * k, y - 16 * k, 68 * k, 20 * k, C.navy, [8 * k, 8 * k, 0, 0]); },
    (c, x, y) => { line(c, [[x, y + 2 * k], [x, y - 34 * k]], C.navy, 6 * k); c.fillStyle = C.teal; c.beginPath(); c.arc(x, y - 40 * k, 30 * k, 0.15, Math.PI - 0.15); c.fill(); disc(c, x, y - 46 * k, 6 * k, C.sun); }];
  function build(dpr) {
    back = document.createElement('canvas'); back.width = W * dpr; back.height = H * dpr; const c = back.getContext('2d'); c.scale(dpr, dpr);
    g.hulls.forEach(([, , y]) => { c.fillStyle = dark ? 'rgba(255,240,220,.055)' : 'rgba(60,40,20,.07)'; c.fillRect(0, y + 117 * k, W, small ? 3 : H - y - 117 * k); });
    // Glass that joins the rows on a phone, and the tube what fails goes back through.
    if (small) for (const [a, b, side] of [[g.at[2], g.at[3], 1], [g.at[5], g.at[6], -1]]) pipe(c, bend(a, b, side), 30 * k);
    pipe(c, tube(), 40 * k);
    g.hulls.forEach(([a, b, y]) => wall(c, a, b, y));
    g.at.forEach(([x, y], i) => { if (!i || i > 5) return; if (!small || i < 3) roof[i]?.(c, x, y - 170 * k); const w = g.w; box(c, x - w / 2 - 8 * k, y - 134 * k, w + 16 * k, 156 * k, C.cream, 20 * k); box(c, x - w / 2, y - 126 * k, w, 140 * k, C.night, 14 * k); box(c, x - w / 2, y, w, 14 * k, '#4b5380', [0, 0, 14 * k, 14 * k]); });
    // The way into the funnel, and the funnel.
    const [fx, fy] = g.at[0], next = g.hulls[0][0]; box(c, fx - 6 * k, fy, next - fx + 10 * k, 15 * k, '#4b5380', 5 * k); for (let x = fx + 8 * k; x < next; x += 26 * k) disc(c, x, fy + 7.5 * k, 4 * k, '#8f98c4'); box(c, fx + 12 * k, fy + 14 * k, 14 * k, 104 * k, C.navy);
    poly(c, [[fx - 74 * k, fy - 186 * k], [fx + 74 * k, fy - 186 * k], [fx + 34 * k, fy - 92 * k], [fx - 34 * k, fy - 92 * k]], C.sun); box(c, fx - 82 * k, fy - 200 * k, 164 * k, 18 * k, '#ffd37a', 8 * k); box(c, fx - 34 * k, fy - 94 * k, 68 * k, 36 * k, '#dc9a26', [0, 0, 6 * k, 6 * k]); line(c, [[fx - 52 * k, fy - 170 * k], [fx - 52 * k, fy + 116 * k]], C.navy, 8 * k); box(c, fx - 60 * k, fy - 120 * k, 26 * k, 12 * k, C.navy, 3);
    // Your counter, in wood, where the machine ends.
    const [cx0, cx1] = g.counter, cy = g.at[6][1]; box(c, cx0, cy, cx1 - cx0, 18 * k, '#c98a52', 6 * k); box(c, cx0 + 14 * k, cy + 18 * k, cx1 - cx0, 99 * k, '#a86d3d'); c.fillStyle = 'rgba(0,0,0,.1)'; for (let x = cx0 + 52 * k; x < cx1; x += 52 * k) c.fillRect(x, cy + 18 * k, 3 * k, 99 * k);
    if (!small) { box(c, g.hulls[0][1] - 4, cy, cx0 - g.hulls[0][1] + 10, 15 * k, '#4b5380', 5 * k); }
  }
  /** From a window's edge down to the row below. */
  const bend = ([ax, ay], [bx, by], side) => { const x = side > 0 ? Math.min(W - 22 * k, ax + 78 * k) : Math.max(22 * k, ax - 74 * k); return [[ax, ay - 24 * k], [x, ay - 24 * k], [x, by - 24 * k], [bx, by - 24 * k]]; };
  const tube = () => { const [[bx, by], [tx, ty]] = [g.at[2], g.at[3]], up = by - 236 * k; return small ? [[tx - 34 * k, ty - 120 * k], [tx - 34 * k, (by + ty) / 2 - 24 * k], [bx - 34 * k, (by + ty) / 2 - 24 * k], [bx - 34 * k, by]] : [[tx, ty - 120 * k], [tx, up], [bx + 42 * k, up], [bx + 42 * k, by - 120 * k]]; };
  function pipe(c, pts, wide) { const go = () => { c.beginPath(); c.moveTo(...pts[0]); for (let i = 1; i < pts.length - 1; i++) c.arcTo(...pts[i], ...pts[i + 1], wide * 0.8); c.lineTo(...pts.at(-1)); c.stroke(); }; c.lineCap = 'butt'; c.strokeStyle = dark ? '#8fd3d0' : '#5fb5b0'; c.lineWidth = wide; go(); c.strokeStyle = dark ? '#1f3a46' : '#d9f0ec'; c.lineWidth = wide - 7 * k; go(); c.strokeStyle = 'rgba(255,255,255,.28)'; c.lineWidth = 3 * k; c.save(); c.translate(-wide * 0.2, -wide * 0.2); go(); c.restore(); }
  /** A point on a bent way, k from 0 to 1. */
  const along = (pts, f) => { const long = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])), all = long.reduce((a, b) => a + b); let d = f * all; for (let i = 0; i < long.length; i++) { if (d <= long[i] || i === long.length - 1) { const u = clamp(d / long[i]); return [lerp(pts[i][0], pts[i + 1][0], u), lerp(pts[i][1], pts[i + 1][1], u)]; } d -= long[i]; } return pts.at(-1); };
  const kind = (s) => PATTERN[((s % 6) + 6) % 6], origin = (s) => FROM[((s % 6) + 6) % 6], home = (i, n = pile.length) => { const [x, y] = g.at[6], shown = Math.min(n, 8); return [x - (small ? 40 : 62) * k + (i % 2) * 5 * k, y - (Math.min(i, shown - 1)) * 9 * k]; };
  const merge = () => { const top = pile.pop(); if (!top) return; gone.push({ from: home(pile.length, pile.length + 1), t: 0 }); out += 1; if (clock > NIGHT || clock < MORNING) { woke = 0; clock = MORNING; } };
  button.onclick = () => { merge(); scene.redraw(); };
  const scene = {
    el, canvas, still: 0.4, threshold: 0.15,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; g = plan(W, small); k = g.k; dark = document.documentElement.dataset.theme !== 'light'; [faces, me] = await Promise.all([logos(56 * dpr), you(Math.round(130 * k * dpr))]); build(dpr);
      names.forEach((n, i) => { const [x, y] = g.at[i]; n.style.transform = `translate(${(i === 6 ? x + (small ? 34 : 16) * k : x).toFixed(0)}px, ${(y + (i ? 41 : -152) * k).toFixed(0)}px) translate(-50%, -50%)`; }); const [bx, by] = g.at[6]; button.style.transform = `translate(${(bx + (small ? 34 : 16) * k).toFixed(0)}px, ${(by + (small ? 62 : 66) * k).toFixed(0)}px) translate(-50%, -50%)`; names[6].style.opacity = 0;
      if (STILL) { clock = MORNING; }
    },
    frame(c, t, dt) {
      const n = Math.floor(t / STEP), f = t - n * STEP, slide = ease(f / MOVE), work = clamp((f - MOVE) / (STEP - MOVE)), base = n + 60, asleep = clock > NIGHT || clock < MORNING;
      if (n !== step) { step = n; if (n && !STILL) { if (asleep) { clock = (clock + HOUR) % 1440; if (clock >= MORNING && clock < NIGHT) { clock = MORNING; woke = 0; } } else if (woke >= 0 && !pile.length && woke > 4) { clock = NIGHT + 60; woke = -1; out = 0; } const s = base - 6; if (kind(s - 0) !== 'fails') pile.push({ id: mint++, t: 0 }); } }
      if (woke >= 0) { woke += dt; if (!STILL && woke > 3.4 && pile.length && woke - (scene.last ?? 0) > 0.42) { scene.last = woke; merge(); button.toggleAttribute('data-hit', true); setTimeout(() => button.removeAttribute('data-hit'), 180); } } else scene.last = 0;
      c.drawImage(back, 0, 0, W, H);
      // Smoke, the test lamp and the lens on the roof.
      const [bx, by] = g.at[2], [tx, ty] = g.at[3], [rx, ry] = g.at[4], fails = kind(base - 3) === 'fails', top = 170 * k;
      for (let i = 0; i < 5; i++) { const p = (t * 0.32 + i / 5) % 1, side = i % 2; c.globalAlpha = (1 - p) * 0.55; disc(c, bx + (side ? -15 : -51) * k + Math.sin(p * 5 + i) * 7 * k, by - top - (side ? 44 : 62) * k - p * 46 * k, (6 + p * 11) * k, dark ? '#cfd3e6' : '#a9aec6'); c.globalAlpha = 1; }
      const lamp = work > 0.45 ? (fails ? C.red : '#37c978') : C.sun, lx = tx - (small ? -28 : 46) * k; box(c, lx - 13 * k, ty - top - 6 * k, 26 * k, 8 * k, C.navy, 3); c.fillStyle = lamp; c.beginPath(); c.roundRect(lx - 10 * k, ty - top - 26 * k, 20 * k, 21 * k, [10 * k, 10 * k, 2, 2]); c.fill(); if (work > 0.45) { c.globalAlpha = 0.25; disc(c, lx, ty - top - 16 * k, 22 * k, lamp); c.globalAlpha = 1; }
      const look = Math.sin(t * 1.3) * 0.5; if (!small) { c.save(); c.translate(rx, ry - top - 16 * k); c.rotate(look * 0.5); line(c, [[0, 0], [0, -20 * k]], C.navy, 8 * k); disc(c, 0, -34 * k, 21 * k, C.navy); disc(c, 0, -34 * k, 15 * k, '#d9f0ec'); disc(c, look * 9 * k, -33 * k, 7 * k, C.navy); c.restore(); }
      // Through the windows: who works there, and the belt running.
      g.at.forEach(([x, y], i) => {
        if (!i || i > 5) return; c.save(); c.beginPath(); c.roundRect(x - g.w / 2, y - 126 * k, g.w, 140 * k, 14 * k); c.clip(); const busy = work > 0 && kind(base - i) !== (i < 2 ? 'again' : i > 3 ? 'fails' : '-'), tap = busy ? Math.sin(work * Math.PI * 6) * 6 * k : 0;
        if (i === 5) { const glow = 0.5 + 0.5 * Math.sin(t * 2); c.fillStyle = `rgba(244,185,66,${0.1 + glow * 0.08})`; poly(c, [[x - 18 * k, y - 126 * k], [x + 18 * k, y - 126 * k], [x + 62 * k, y], [x - 62 * k, y]], `rgba(255,226,160,${0.16 + glow * 0.08})`); }
        if (CREW[i]) robot(c, CREW[i], x, y + 2 * k, 116 * k, faces, { lean: Math.sin(t * 1.6 + i) * 0.03, arms: [[x - 32 * k, y - 24 * k + tap], [x + 32 * k, y - 24 * k - tap]] });
        c.fillStyle = '#8f98c4'; for (let d = -4; d < 5; d++) { const u = x + d * 26 * k + slide * 26 * k; c.beginPath(); c.arc(u, y + 7 * k, 3.6 * k, 0, TAU); c.fill(); } c.restore();
      });
      // The pieces: all of them move on together, one station at a time.
      for (let s = base - 6; s <= base + 1; s++) {
        const i = base - s, what = kind(s); if (what === 'again' && i < 2) continue; if (what === 'fails' && i > 4) continue;
        const done = slide >= 1 && work > 0.5, pop = slide >= 1 && i > 0 && i < 6 ? 1 - Math.sin(clamp((work - 0.42) / 0.3) * Math.PI) * 0.28 : 1;
        let x, y, shown = i === 6 ? 6 : done ? i : Math.max(0, i - 1); const bad = what === 'fails' && i === 3 && done;
        if (i <= 0) { if (i < 0) continue; const [fx, fy] = g.at[0], drop = ease(f / 0.75); x = fx + (1 - drop) * (hash(s, 3) - 0.5) * 110 * k; y = fy - (1 - drop) * (small ? 250 : 204) * k; c.save(); c.globalAlpha = clamp(f / 0.2); if (y < fy) { c.beginPath(); c.rect(fx - 200 * k, fy - 400 * k, 400 * k, y < fy - 178 * k ? 214 * k : 0.1); c.rect(fx - 200 * k, fy - 58 * k, 400 * k, 90 * k); c.clip(); } piece(c, 0, x, y, 52 * k, faces, { from: origin(s) }); c.restore(); continue; }
        const a = g.at[i - 1], b = g.at[i];
        if (what === 'fails' && i === 4) { if (slide >= 1) continue; const [px, py] = along(tube(), slide); c.save(); c.translate(px, py); c.rotate(slide * 5); c.translate(0, 13 * k); piece(c, 3, 0, 0, 30 * k, faces, { bad: true }); c.restore(); continue; }
        if (what === 'again' && i === 2 && slide < 1) continue;
        if (a[1] === b[1]) { x = lerp(a[0], b[0], slide); y = a[1]; } else { [x, y] = along(bend(a, b, i === 3 ? 1 : -1), slide); y += 24 * k; }
        if (what === 'again' && i === 2) shown = 2; if (i === 6 && slide >= 1) continue;
        // Behind the wall between two windows a piece is out of sight.
        const inside = slide < 1 && !(i === 6 && slide > 0.5); c.save(); if (inside && a[1] === b[1]) { c.beginPath(); g.at.forEach(([wx, wy], j) => { if (j && j < 6) c.rect(wx - g.w / 2, wy - 126 * k, g.w, 140 * k); }); c.rect(0, a[1] - 90 * k, g.hulls[0][0], 100 * k); if (!small) c.rect(g.hulls[0][1], a[1] - 90 * k, W, 100 * k); c.clip(); }
        piece(c, shown, x, y, (small && a[1] !== b[1] && slide < 1 ? 34 : 58) * k, faces, { from: origin(what === 'again' ? s - 2 : s), bad, squash: pop }); c.restore();
        if (pop < 0.95) for (let q = 0; q < 6; q++) { const an = (q / 6) * TAU + s, r = (34 + clamp((work - 0.42) / 0.3) * 20) * k; disc(c, x + Math.cos(an) * r, y - 26 * k + Math.sin(an) * r * 0.8, 2.6 * k, bad ? C.red : C.sun); }
      }
      // Your end: the pile, you, and what you have merged on its way out.
      const [ux, uy] = g.at[6], px = ux + (small ? 40 : 34) * k, size = 130 * k, nod = asleep ? Math.sin(t * 1.4) * 2 * k + 8 * k : 0; c.save(); c.beginPath(); c.rect(0, 0, W, uy); c.clip(); c.translate(px, uy + nod); c.rotate(asleep ? 0.09 : 0); if (me) c.drawImage(asleep ? me.asleep : me.awake, -size / 2, -size * 1.02, size, size * 1.1); c.restore();
      if (asleep) for (let i = 0; i < 3; i++) { const p = (t * 0.3 + i / 3) % 1; c.globalAlpha = Math.sin(p * Math.PI); words(c, 'z', px + (34 + p * 26) * k, uy - (112 + p * 52) * k, (13 + p * 9) * k, dark ? '#cfd3e6' : '#5b6285'); c.globalAlpha = 1; } else { const cx = px + 58 * k; box(c, cx - 13 * k, uy - 27 * k, 26 * k, 27 * k, C.teal, [3, 3, 8 * k, 8 * k]); c.strokeStyle = C.teal; c.lineWidth = 4 * k; c.beginPath(); c.arc(cx + 14 * k, uy - 15 * k, 7 * k, -1.4, 1.4); c.stroke(); for (let i = 0; i < 2; i++) { const p = (t * 0.5 + i / 2) % 1; c.globalAlpha = (1 - p) * 0.6; disc(c, cx + Math.sin(p * 6 + i * 2) * 4 * k, uy - (32 + p * 22) * k, (3 + p * 3) * k, dark ? '#fff' : '#9aa0b8'); c.globalAlpha = 1; } }
      pile.forEach((p, i) => { p.t += dt; const [x, y] = home(i), land = ease(p.t / 0.4), from = g.at[5]; piece(c, 6, small ? lerp(x, x, land) : lerp(from[0] + g.w * 0.9, x, land), lerp(y - 26 * k, y, land), 60 * k, faces, { squash: 1 - Math.sin(clamp((p.t - 0.3) / 0.3) * Math.PI) * 0.12 }); });
      gone = gone.filter((p) => p.t < 0.9); gone.forEach((p) => { p.t += dt; const u = ease(p.t / 0.9); piece(c, 6, lerp(p.from[0], W + 60, u), p.from[1] - Math.sin(u * Math.PI * 0.8) * 120 * k, 60 * k, faces); });
      // The clock over the machine.
      const [kx, ky] = small ? [g.hulls[0][0] - 26 * k + (g.at[2][0] - g.hulls[0][0]) * 0.62, g.at[1][1] - 214 * k] : [(g.at[4][0] + g.at[5][0]) / 2, g.at[4][1] - 214 * k], R = 33 * k, m = asleep ? (clock + clamp(f / STEP) * HOUR) : clock; line(c, [[kx, ky], [kx, ky + 46 * k]], C.navy, 8 * k); disc(c, kx, ky, R, C.sun); disc(c, kx, ky, R - 6 * k, asleep ? C.night : C.paper); const hand = asleep ? C.paper : C.night; for (const [turn, reach, wide] of [[(m / 720) % 1, 0.42, 4.5], [(m / 60) % 1, 0.62, 3]]) line(c, [[kx, ky], [kx + Math.sin(turn * TAU) * R * reach, ky - Math.cos(turn * TAU) * R * reach]], hand, wide * k);
      const line2 = pile.length ? say(pile.length, asleep, 0) : say(0, asleep, out); if (text.dataset.v !== line2) { text.dataset.v = line2; text.innerHTML = line2; } button.disabled = !pile.length; button.toggleAttribute('data-call', !asleep && pile.length > 0);
    },
  };
  return run(scene);
}
