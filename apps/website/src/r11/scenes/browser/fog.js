// A bakery's window on a winter evening, all steamed up, as wide as the screen. Write on the glass with your finger: a ring round the lamp
// that hangs askew, another round the sign with the mistake. The baker behind the glass reads them and does what you marked, in your order.
// The bar under it is the app's own Mark up bar, and its four tools work on the glass.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, hash, press, run, set } from '../scene.js';

/** What stands in the window, one thing a pane, wrong first and right after. `r` is how big a ring it needs. */
const THINGS = [
  { id: 'lamp', name: 'the lamp', r: 78, art: '<g class="fg-lamp"><path d="M100-60v96" stroke="#4a2f1d" stroke-width="5"/><path class="fg-ray" d="M56 84-10 200h220L144 84z" fill="#ffdf8a" opacity=".5"/><path d="M100 30c30 0 48 24 50 52H50c2-28 20-52 50-52z" fill="#2f7f6d"/><path d="M50 82h100v8H50z" fill="#245f52"/><path class="fg-bulb" d="M80 90h40a20 20 0 0 1-40 0z"/></g>' },
  { id: 'sign', name: 'the sign', r: 92, art: '<path d="M100-60 46 44M100-60l54 104" stroke="#4a2f1d" stroke-width="4" fill="none"/><rect x="14" y="42" width="172" height="74" rx="9" fill="#fff6e3"/><rect x="21" y="49" width="158" height="60" rx="5" fill="none" stroke="#b8412f" stroke-width="3"/><text class="fg-a" x="100" y="92">CLOESD</text><text class="fg-b" x="100" y="92">OPEN</text>' },
  { id: 'cake', name: 'the cake', r: 98, art: '<path d="M60 176h80l-8 14H68zM92 156h16v22H92z" fill="#8c98ab"/><ellipse cx="100" cy="156" rx="86" ry="10" fill="#b9c4d6"/><g class="fg-cake"><rect x="36" y="106" width="128" height="46" rx="8" fill="#f3b7bd"/><path d="M36 118q10 16 21 0t21 0 21 0 21 0 21 0 23 0v-6a8 8 0 0 0-8-8H44a8 8 0 0 0-8 8z" fill="#fff6ee"/><g class="fg-tier"><rect x="54" y="64" width="92" height="42" rx="8" fill="#f8d7a4"/><path d="M54 76q8 14 15 0t15 0 16 0 15 0 15 0 16 0v-6a8 8 0 0 0-8-8H62a8 8 0 0 0-8 8z" fill="#fff6ee"/><circle cx="100" cy="54" r="11" fill="#c8241f"/><path d="M100 44q2-12 12-15" stroke="#4b7a2f" stroke-width="3.5" fill="none" stroke-linecap="round"/></g></g>' },
  { id: 'cat', name: 'the cat', r: 98, art: '<g class="fg-cat"><path d="M54 148C46 108 66 74 98 74s56 34 46 74z" fill="#3b3f4d"/><path d="M70 72l-4-34 24 14h22l24-14-4 34c2 26-12 38-31 38S68 98 70 72z" fill="#4a4f60"/><g class="fg-eyes"><circle cx="88" cy="76" r="4.5" fill="#ffd66b"/><circle cx="115" cy="76" r="4.5" fill="#ffd66b"/></g><path d="M97 87h9l-4.5 5z" fill="#f08b8b"/><path class="fg-tail" d="M142 140c26 4 36-14 26-34" stroke="#3b3f4d" stroke-width="13" fill="none" stroke-linecap="round"/></g><path d="M22 128h156l-14 52a10 10 0 0 1-10 8H46a10 10 0 0 1-10-8z" fill="#c98f4d"/><path d="M25 142h150M30 160h140M36 176h128M60 130l10 56M100 130v56M140 130l-10 56" stroke="#9c6a32" stroke-width="4"/><g class="fg-buns" fill="#d98c45"><ellipse cx="60" cy="122" rx="27" ry="19"/><ellipse cx="140" cy="122" rx="27" ry="19"/><ellipse cx="100" cy="114" rx="29" ry="21" fill="#e8a45c"/></g>' },
];
const TOOLS = ['Select', 'Region', 'Draw', 'Erase'], TOUR = [[0, 1], [3, 2]];
const baker = `<div class="fg__me"><svg viewBox="0 0 150 230" aria-hidden="true"><path d="M26 230c-4-60 8-98 49-98s53 38 49 98z" fill="#fffaf2"/><path d="M44 150h62v80H44z" fill="#d8653f"/><path d="M52 138q23 20 46 0" stroke="#d8653f" stroke-width="7" fill="none"/><circle cx="75" cy="94" r="38" fill="#e58a63"/><path d="M38 72c-16-6-18-34 4-38 4-22 30-28 40-14 14-10 34 0 32 18 18 4 16 30-2 34l-3 12H41z" fill="#fffaf2"/><path d="M41 72h68v12H41z" fill="#e9dfcf"/><circle cx="62" cy="98" r="4.5" fill="#2c130a"/><circle cx="89" cy="98" r="4.5" fill="#2c130a"/><path d="M66 111q9 8 19 0" stroke="#2c130a" stroke-width="4" fill="none" stroke-linecap="round"/></svg><i>${mark('claude')}</i></div>`;
const shelf = `<svg class="fg__wall" viewBox="0 0 1600 420" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path d="M0 92h1600v10H0zM0 212h1600v10H0z" fill="#a8662c"/>${Array.from({ length: 34 }, (_, i) => { const x = 24 + i * 47, y = i % 2 ? 90 : 210, w = 26 + hash(i) * 14; return `<path d="M${x} ${y}c0-${(w * 0.9).toFixed(0)} ${(w * 2).toFixed(0)}-${(w * 0.9).toFixed(0)} ${(w * 2).toFixed(0)} 0z" fill="${i % 3 ? '#c67c35' : '#b86a2a'}"/>`; }).join('')}</svg>`;
const finger = '<svg class="fg__hand" viewBox="0 0 90 150" aria-hidden="true"><path d="M24 78 18 14C17 4 31 2 33 12l7 40 28 6c10 2 14 10 13 20l-6 34H34z" fill="#c8412f"/><path d="M30 110h50l4 40H28z" fill="#e8dcc8"/><path d="M29 122h53M29 134h54" stroke="#c9b797" stroke-width="4"/><path d="M52 60l2 16M66 62l1 15" stroke="#94281b" stroke-width="4" stroke-linecap="round"/></svg>';

export const html = `<div class="fg"><div class="fg__s">${shelf}<i class="fg__ledge"></i>${baker}${THINGS.map((t, i) => `<svg class="fg__t" data-t="${t.id}" style="--i:${i};--c:${i % 2}" viewBox="0 0 200 200" aria-hidden="true">${t.art}</svg>`).join('')}<canvas aria-hidden="true"></canvas><i class="fg__bars"></i>${finger}<i class="fg__sill"></i></div>
  <div class="fg__bar"><div role="group" aria-label="Mark up">${TOOLS.map((t, i) => `<button type="button" aria-pressed="${i === 2}">${t}</button>`).join('')}</div><span class="fg__n">Draw on the glass</span><button type="button" class="fg__go">Attach</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.fg'), stage = el.querySelector('.fg__s'), canvas = el.querySelector('canvas'), things = [...el.querySelectorAll('.fg__t')], tools = [...el.querySelectorAll('.fg__bar [role] button')], count = el.querySelector('.fg__n'), attach = el.querySelector('.fg__go'), me = el.querySelector('.fg__me'), hand = el.querySelector('.fg__hand');
  // Steam is soft, so its canvases are smaller than the screen's; only a stroke or a drip redraws them.
  const glass = document.createElement('canvas'), steam = document.createElement('canvas');
  let W = 0, H = 0, soft = 1, k = 1, tool = 2, held = false, strokes = [], live = null, jobs = [], since = 0, round = 0, beat = 0, tip = null, dirty = true, clear = 0, flakes = [];
  const middle = (i) => { const a = stage.getBoundingClientRect(), b = things[i].getBoundingClientRect(); return { x: b.left - a.left + b.width * (i || things[0].hasAttribute('data-ok') ? 0.5 : 0.28), y: b.top - a.top + b.height * [0.31, 0.4, 0.53, 0.56][i], r: THINGS[i].r * (b.width / 200) }; };
  /** A ring as a finger draws it: not quite round, and its end runs past its start. */
  const ring = (i) => { const m = middle(i); return Array.from({ length: 46 }, (_, n) => { const a = -2.2 + (n / 45) * TAU * 1.07, w = 1 + 0.035 * Math.sin(a * 3 + i) + n / 700; return [m.x + Math.cos(a) * m.r * 1.12 * w, m.y + Math.sin(a) * m.r * w]; }); };
  const marks = () => strokes.filter((s) => s.item !== undefined);
  const tell = () => { const n = marks().length; set(count, n ? `${n} ${n === 1 ? 'mark' : 'marks'}` : 'Draw on the glass'); };
  function wipe(c, pts, upTo = 1) {
    c.save(); c.globalCompositeOperation = 'destination-out'; c.lineCap = c.lineJoin = 'round'; const end = Math.max(1, Math.round(pts.length * upTo));
    for (const [size, a] of [[24, 0.35], [15, 1]]) { c.globalAlpha = a; c.lineWidth = size * k; c.beginPath(); pts.slice(0, end).forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y)); if (end === 1) c.lineTo(pts[0][0] + 0.1, pts[0][1]); c.stroke(); }
    c.restore();
  }
  function paint() {
    const c = glass.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, glass.width, glass.height); c.drawImage(steam, 0, 0); c.setTransform(soft, 0, 0, soft, 0, 0);
    let n = 0; for (const s of strokes) {
      wipe(c, s.pts, s.k ?? 1); if (s.item === undefined || (s.k ?? 1) < 1) continue; n += 1; const m = middle(s.item);
      c.save(); c.globalCompositeOperation = 'destination-out'; c.font = `700 ${Math.round(46 * k)}px "Comic Sans MS", "Bradley Hand", cursive, sans-serif`; c.textAlign = 'center'; c.fillText(String(n), Math.min(W - 24, m.x + m.r * 1.34), m.y - m.r * 0.62); c.restore();
      for (let d = 0; d < 2; d++) { const x = m.x + (d ? 0.72 : -0.5) * m.r, y = m.y + m.r * (d ? 0.8 : 0.95); wipe(c, [[x, y], [x, y + (20 + d * 16) * k * (s.wet ?? 1)]], 1); }
    }
  }
  /** Which thing a stroke is about: the one it goes round, or the one it ends on. */
  function meant(pts) {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], end = pts.at(-1);
    return THINGS.findIndex((_, i) => { const m = middle(i); return (m.x > box[0] && m.x < box[2] && m.y > box[1] && m.y < box[3]) || Math.hypot(end[0] - m.x, end[1] - m.y) < m.r || Math.hypot((box[0] + box[2]) / 2 - m.x, (box[1] + box[3]) / 2 - m.y) < m.r * 0.8; });
  }
  const add = (pts, item, k0 = 1) => { if (item >= 0 && marks().some((s) => s.item === item)) return; strokes.push({ pts, k: k0, wet: k0 < 1 ? 0 : 1, ...(item >= 0 ? { item } : {}) }); dirty = true; tell(); };
  const fresh = () => { strokes = []; jobs = []; clear = 0; dirty = true; tell(); things.forEach((t) => t.removeAttribute('data-ok')); me.style.left = ''; };
  function send() {
    const list = marks().map((s) => s.item); if (!list.length) { set(count, 'Mark something first'); return; }
    if (STILL) { list.forEach((i) => { things[i].dataset.ok = ''; }); set(count, 'Done, in your order'); return; } jobs = list.map((i, n) => ({ i, at: since + 0.5 + n * 1.15 })); set(count, 'Claude reads it…');
  }
  function pickTool(i) { tool = i; press(tools, i); stage.dataset.tool = TOOLS[i].toLowerCase(); }
  tools.forEach((b, i) => { b.onclick = () => { take(); pickTool(i); }; });
  attach.onclick = () => { if (!held) { take(); } if (things.some((t) => t.hasAttribute('data-ok')) && !jobs.length) { fresh(); return; } send(); };
  const take = () => { if (held) return; held = true; fresh(); delete hand.dataset.on; };
  const at = (e) => { const a = stage.getBoundingClientRect(); return [e.clientX - a.left, e.clientY - a.top]; };
  canvas.addEventListener('pointerdown', (e) => {
    take(); if (jobs.length) return; const p = at(e), hit = THINGS.findIndex((_, i) => { const m = middle(i); return Math.hypot(p[0] - m.x, p[1] - m.y) < m.r * 1.1; });
    if (things.some((t) => t.hasAttribute('data-ok'))) fresh();
    if (tool === 3) { strokes = strokes.filter((s) => (hit >= 0 ? s.item !== hit : !s.pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 30))); dirty = true; tell(); return; }
    if (tool === 0) { if (hit >= 0) add(ring(hit), hit, STILL ? 1 : 0.01); return; }
    canvas.setPointerCapture(e.pointerId); live = { from: p, pts: [p], hit }; strokes.push(live); dirty = true;
  });
  canvas.addEventListener('pointermove', (e) => { if (!live) return; const p = at(e); if (tool === 1) { const [x, y] = live.from; live.pts = [[x, y], [p[0], y], p, [x, p[1]], [x, y]]; } else live.pts.push(p); dirty = true; if (STILL) scene.redraw(); });
  const lift = () => { if (!live) return; const s = live; live = null; strokes = strokes.filter((x) => x !== s); const long = Math.max(...s.pts.map((p) => Math.hypot(p[0] - s.from[0], p[1] - s.from[1]))); if (long < 12 && s.hit >= 0) add(ring(s.hit), s.hit, STILL ? 1 : 0.01); else add(s.pts, meant(s.pts)); if (STILL) scene.redraw(); };
  for (const end of ['pointerup', 'pointercancel']) canvas.addEventListener(end, lift);

  /** By itself: two rings, Attach, and the baker does them one after the other. */
  function tour() {
    const [a, b] = TOUR[round]; if (beat === 0 && since > 0.3) { beat = 1; add(ring(a), a, 0.01); } if (beat === 1 && since > 1.7) { beat = 2; add(ring(b), b, 0.01); }
    if (beat === 2 && since > 3.1) { beat = 3; const r = attach.getBoundingClientRect(), s = stage.getBoundingClientRect(); tip = [r.left - s.left + r.width / 2, r.top - s.top + 14]; } if (beat === 3 && since > 3.8) { beat = 4; send(); tip = null; }
    if (since > 9.2) { since = 0; beat = 0; round = (round + 1) % TOUR.length; fresh(); }
  }
  const scene = {
    el: stage, canvas, still: 0, threshold: 0.3,
    layout(width, height, phone, ratio) {
      W = width; H = height; soft = ratio * 0.6; k = phone ? 0.72 : 1; for (const c of [glass, steam]) { c.width = Math.round(W * soft); c.height = Math.round(H * soft); }
      const c = steam.getContext('2d'); c.setTransform(soft, 0, 0, soft, 0, 0); c.fillStyle = 'rgba(186,208,236,.74)'; c.fillRect(0, 0, W, H);
      for (let i = 0; i < 90; i++) { const x = hash(i, 1) * W, y = hash(i, 2) * H, r = 40 + hash(i, 3) * 130, g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(232,241,252,${0.1 + hash(i, 4) * 0.12})`); g.addColorStop(1, 'rgba(232,241,252,0)'); c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2); }
      c.globalCompositeOperation = 'destination-out'; for (let i = 0; i < W / 3; i++) { c.globalAlpha = 0.12 + hash(i, 7) * 0.3; c.beginPath(); c.arc(hash(i, 5) * W, hash(i, 6) * H, 0.8 + hash(i, 8) * 2.4, 0, TAU); c.fill(); } c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      flakes = Array.from({ length: phone ? 34 : 90 }, (_, i) => ({ x: hash(i, 11) * W, y: hash(i, 12) * H, r: 1.6 + hash(i, 13) * 3, v: 26 + hash(i, 14) * 42 }));
      if (STILL && !strokes.length) { add(ring(0), 0); add(ring(1), 1); } dirty = true;
    },
    frame(c, t, dt) {
      since += dt; if (!held && !STILL) tour();
      const drawing = strokes.find((s) => s.k < 1); if (drawing) { drawing.k = Math.min(1, drawing.k + dt / 0.95); tip = drawing.k < 1 ? drawing.pts[Math.max(0, Math.round(drawing.pts.length * drawing.k) - 1)] : tip; dirty = true; }
      for (const s of strokes) if (s.k === 1 && s.wet < 1) { s.wet = Math.min(1, s.wet + dt / 1.6); dirty = true; }
      const showHand = !held && !STILL && tip; if (showHand) { hand.dataset.on = ''; hand.style.translate = `${tip[0].toFixed(0)}px ${tip[1].toFixed(0)}px`; } else delete hand.dataset.on;
      if (jobs.length) { const j = jobs[0]; if (!j.gone && since > j.at) { j.gone = true; me.style.left = `${middle(j.i).x + (j.i % 2 ? -1 : 1) * 118 * k}px`; } if (since > j.at + 0.6) { things[j.i].dataset.ok = ''; jobs.shift(); if (!jobs.length) set(count, 'Done, in your order'); } clear = Math.min(0.55, clear + dt * 0.4); }
      if (dirty) { paint(); dirty = false; } c.globalAlpha = 1 - clear; c.drawImage(glass, 0, 0, W, H); c.globalAlpha = 1;
      c.fillStyle = '#fff'; for (const f of flakes) { f.y += f.v * dt; if (f.y > H) f.y = -6; c.globalAlpha = 0.9; c.beginPath(); c.arc(f.x + Math.sin(t * 0.8 + f.r * 5) * 14, f.y, f.r, 0, TAU); c.fill(); } c.globalAlpha = 1;
    },
  };
  pickTool(2);
  return run(scene);
}
