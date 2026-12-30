// The royal food taster. Your users sit at a long table with their napkins on. Every version of the app comes in under a silver cover, and an
// agent tries it before anybody else does. Three are fine and may be eaten; one turns the taster green and goes back to the kitchen.
import { STILL, clamp, ease, isDark, lerp, run } from '../scene.js';
import { box, cross, disc, line, logos, oval, patience, plate, poly, robot, sayHTML, speak, tick, you } from '../providers/parts.js';
import { ledger } from './parts.js';

const DISHES = [
  { name: 'Browser', kind: 'browser', by: 'claude', for: 'maya', ok: true, say: 'A saved filter shows up in the sidebar.', rank: 0 }, { name: 'iPhone simulator', kind: 'phone', by: 'codex', for: 'jonas', ok: true, say: 'Deleting a filter asks for confirmation.', rank: 2 },
  { name: 'Tablet', kind: 'tablet', by: 'antigravity', for: 'priya', ok: false, say: 'The same file imported twice adds every row twice: 84 rows, not 42.', rank: 1 }, { name: 'Mac app', kind: 'mac', by: 'opencode', for: 'ben', ok: true, say: 'Renaming a filter keeps its results.', rank: 3 },
];
const TRY = (d) => `<b>${d.name}: tasting.</b> Your agent opens it, clicks and types like a person.`, END = (d) => (d.ok ? `<b>${d.name}: good.</b> ${d.say}` : `<b>${d.name}: back to the kitchen.</b> ${d.say}`);
export const html = `<div class="at-t"><canvas aria-hidden="true"></canvas><div role="group" aria-label="Taste one again">${DISHES.map((d) => `<button type="button"><b>${d.name}</b></button>`).join('')}</div>${sayHTML(DISHES.flatMap((d) => [TRY(d), END(d)]), 5, 'at-say')}</div>`;

const BITE = 1.2, NEXT = 1.7;

export function mount(host) {
  const el = host.querySelector('.at-t'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('p span'), quiet = patience(5);
  let W, H, k, small, back, faces, people, table, seen = [], turn = -1, wait = 0.5, spare, tint, dpr1 = 1;
  const dishes = DISHES.map((d, i) => ({ ...d, i, at: STILL ? 5 : -1 }));
  const taste = (d) => { d.at = 0; d.told = false; speak(text, TRY(d)); };
  keys.forEach((b, i) => { b.onclick = () => { quiet.wait(text); if (STILL) speak(text, END(dishes[i])); else taste(dishes[i]); scene.redraw(); }; });
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#5a2140' : '#b34a5e'); c.fillStyle = night ? 'rgba(255,255,255,.04)' : 'rgba(255,255,255,.09)'; for (let x = 0; x < W; x += 74 * k) { c.beginPath(); c.moveTo(x + 37 * k, 0); c.lineTo(x + 74 * k, 74 * k); c.lineTo(x + 37 * k, 148 * k); c.lineTo(x, 74 * k); c.fill(); c.beginPath(); c.moveTo(x, 148 * k); c.lineTo(x + 37 * k, 222 * k); c.lineTo(x, 296 * k); c.lineTo(x - 37 * k, 222 * k); c.fill(); }
    // Banners between the seats, and the cloth.
    const step = W / seen.length; for (let i = 0; i <= seen.length; i++) { const x = i * step; poly(c, [[x - 34 * k, 0], [x + 34 * k, 0], [x + 34 * k, 132 * k], [x, 108 * k], [x - 34 * k, 132 * k]], '#f0c04f'); poly(c, [[x - 22 * k, 0], [x + 22 * k, 0], [x + 22 * k, 104 * k], [x, 87 * k], [x - 22 * k, 104 * k]], night ? '#3b1733' : '#7c2c45'); disc(c, x, 44 * k, 13 * k, '#f0c04f'); }
    box(c, 0, table - 6 * k, W, H, '#f3ead9'); for (let x = -30, i = 0; x < W + 60; x += 80 * k, i++) if (i % 2) { c.fillStyle = '#e4d8c2'; c.beginPath(); c.moveTo(x, table + 16 * k); c.lineTo(x + 40 * k, table + 16 * k); c.lineTo(x + 54 * k, H); c.lineTo(x - 14 * k, H); c.fill(); } box(c, 0, table - 6 * k, W, 22 * k, '#fffaf0'); c.fillStyle = 'rgba(60,40,20,.14)'; c.fillRect(0, table + 16 * k, W, 3 * k);
  }
  /** The taster, and how green it is (0 to 1). */
  function taster(c, d, x, y, s, green, opts) {
    if (green < 0.02) { robot(c, d.by, x, y, s, faces, opts); return; }
    spare ??= document.createElement('canvas'); const w = Math.ceil(s * 2.2), h = Math.ceil(s * 1.9), q = dpr1; if (spare.width !== w * q) { spare.width = w * q; spare.height = h * q; } tint = spare.getContext('2d'); tint.setTransform(q, 0, 0, q, 0, 0); tint.clearRect(0, 0, w, h); robot(tint, d.by, w / 2, h - s * 0.2, s, faces, opts.arms ? { ...opts, arms: opts.arms.map(([a, b]) => [a - x + w / 2, b - y + h - s * 0.2]) } : opts); tint.globalCompositeOperation = 'source-atop'; tint.fillStyle = `rgba(104,190,72,${0.66 * green})`; tint.fillRect(0, 0, w, h); tint.globalCompositeOperation = 'source-over'; c.drawImage(spare, x - w / 2, y - h + s * 0.2, w, h);
  }
  const scene = {
    el, canvas, still: 5, threshold: 0.15,
    async layout(w, h, phone, dpr) {
      W = w; H = h; dpr1 = dpr; small = w < 820; k = small ? 0.76 : clamp(W / 1700, 0.76, 1.02); table = H - (small ? 74 : 82) * k; const n = W < 1000 ? 2 : 4; seen = n === 2 ? [dishes[0], dishes[2]] : dishes; [faces, ...people] = await Promise.all([logos(50 * dpr), ...DISHES.map((d) => you(170 * dpr, d.for))]);
      seen.forEach((d, i) => { d.x = ((i + 0.5) / n) * W; }); back = plate(W, H, dpr, build); keys.forEach((b, i) => { const d = dishes[i], on = seen.includes(d); b.hidden = !on; if (on) Object.assign(b.style, { left: `${d.x - 110 * k}px`, width: `${220 * k}px`, top: `${table - 130 * k}px`, height: `${130 * k + 62}px` }); });
    },
    frame(c, t, dt) {
      const calm = quiet.over(dt); if (!STILL) { wait -= dt; if (calm && wait < 0) { turn = (turn + 1) % seen.length; taste(seen.length === 2 ? seen[turn] : seen[[0, 2, 1, 3][turn]]); wait = NEXT + BITE; } }
      c.drawImage(back, 0, 0, W, H);
      seen.forEach((d) => {
        if (d.at >= 0 && !STILL) d.at += dt; const a = d.at, lid = a < 0 ? 0 : ease(a / 0.35), bite = a > 0.3 && a < BITE ? 1 : 0, done = a >= BITE, sick = !d.ok && done ? ease((a - BITE) / 0.5) * (STILL ? 1 : 1 - ease((a - 7) / 1)) : 0, side = (small ? 62 : 138) * k, base = table - 4 * k;
        if (done && !d.told && !STILL) { d.told = true; speak(text, END(d)); }
        // Who will eat it: bored while they wait, happy when they may.
        const eat = d.ok && done, px = d.x + side, pw = (small ? 104 : 148) * k, nod = eat ? Math.abs(Math.sin(t * 5 + d.i)) * 5 * k : 0; c.drawImage(eat ? people[d.i].asleep : people[d.i].awake, px - pw / 2, base - pw * 1.06 + nod, pw, pw * 1.1); poly(c, [[px - 24 * k, base - 46 * k + nod], [px + 24 * k, base - 46 * k + nod], [px + 15 * k, base], [px - 15 * k, base]], '#fffaf0'); for (let q = 0; q < 3; q++) c.fillRect(px + (-13 + q * 11) * k, base - 40 * k + nod, 3 * k, 38 * k);
        const lean = bite ? 0.2 + Math.sin(t * 13) * 0.05 : sick ? Math.sin(t * 5) * 0.09 * sick : 0, rx = d.x - side, s = (small ? 104 : 150) * k, ex = d.x - (small ? 34 : 66) * k, ey = base - (bite ? 62 + Math.abs(Math.sin(t * 13)) * 26 : 54) * k;
        taster(c, d, rx, base + 6 * k, s, sick, { lean, arms: sick > 0.5 ? [[rx - 26 * k, base - 96 * k], [rx + 30 * k, base - 24 * k]] : [[rx - 40 * k, base - 30 * k], [ex, ey]] }); if (sick < 0.5) { line(c, [[ex, ey], [ex + 24 * k, ey + 13 * k]], '#dfe5ee', 4 * k); oval(c, ex + 28 * k, ey + 15 * k, 8 * k, 5 * k, '#dfe5ee'); } else for (let q = 0; q < 3; q++) { const an = t * 3 + q * 2.1; disc(c, rx + Math.cos(an) * 40 * k, base - s * 1.12 + Math.sin(an) * 9 * k, 5 * k, '#d9f27a'); }
        // The dish: a plate, the app standing on it, and the cover that lifts.
        const gone = !d.ok && a > 3.6 && !STILL ? ease((a - 3.6) / 0.7) * (1 - ease((a - 6.4) / 0.7)) : 0, push = eat ? ease((a - BITE) / 0.5) * (small ? 16 : 30) * k : 0, dx = d.x + push, dy = base + 4 * k + gone * 170 * k, fixed = !d.ok && a > 5.2 && !STILL; oval(c, dx, dy, 88 * k, 12 * k, '#c3cbd8'); oval(c, dx, dy - 3 * k, 88 * k, 11 * k, '#eef2f7'); if (lid > 0) ledger(c, d.kind, dx, dy - 5 * k, (small ? 0.66 : 0.98) * k * (0.6 + 0.4 * lid), { rows: !d.ok && !fixed ? 11 : 5, bad: !d.ok && done && !fixed, press: bite });
        if (lid < 1) { c.save(); c.globalAlpha = 1 - lid; const ly = dy - 6 * k - lid * 120 * k; c.fillStyle = '#d5dce6'; c.beginPath(); c.moveTo(dx - 96 * k, ly); c.bezierCurveTo(dx - 96 * k, ly - 166 * k, dx + 96 * k, ly - 166 * k, dx + 96 * k, ly); c.fill(); c.fillStyle = 'rgba(255,255,255,.6)'; c.beginPath(); c.moveTo(dx - 70 * k, ly - 26 * k); c.bezierCurveTo(dx - 66 * k, ly - 92 * k, dx - 40 * k, ly - 112 * k, dx - 18 * k, ly - 116 * k); c.bezierCurveTo(dx - 40 * k, ly - 92 * k, dx - 54 * k, ly - 66 * k, dx - 56 * k, ly - 26 * k); c.fill(); box(c, dx - 100 * k, ly - 8 * k, 200 * k, 11 * k, '#aab5c4', 5 * k); disc(c, dx, ly - 130 * k, 11 * k, '#aab5c4'); c.restore(); }
        if (done && !gone) { const p = clamp((a - BITE) / 0.25), r = 17 * k * (STILL ? 1 : p * (1 + 0.3 * Math.sin(p * Math.PI))); (d.ok || fixed ? tick : cross)(c, dx + (small ? 44 : 62) * k, dy - (small ? 88 : 118) * k, r); }
      });
    },
  };
  return run(scene);
}
