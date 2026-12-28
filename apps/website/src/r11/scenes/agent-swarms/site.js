// A building site, as wide as the screen. A drawing goes down on the hook, the crew below builds what is on it, and the finished part
// comes up. Four parts from four crews make one house, and that is the one thing you get to see.
import { STILL, TAU, clamp, ease, hash, lerp, run } from '../scene.js';
import { MIX, PAINT, logos } from './crowd.js';

const DOWN = ['The goal, and its part of it', 'The computer, folder and branch', 'What to check before it’s done', 'When to stop and ask'];
const UP = ['What changed, with the pull request', 'The checks and what they showed', 'A question it couldn’t settle', 'One report instead of ten'];
const PEOPLE = ['You', 'Your lead', 'The crews'], BAYS = DOWN.length;
/** Seconds in one round of a hook: the drawing is down, the part is ready, up, over the house, set down. Hooks follow each other by LAG. */
const T = { down: 2.4, ready: 6, up: 8.3, over: 9.5, set: 10, round: 14 }, LAG = 3.1, HOLD = 3.4, FIRST = 7, WALL = 77;
const list = (name, items) => `<div><h3>${name}</h3><ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul></div>`;
export const html = `<div class="sw-si"><canvas aria-hidden="true"></canvas>${PEOPLE.map((s) => `<b class="sw-si__s">${s}</b>`).join('')}<div class="sw-si__l">${list('Down goes a brief', DOWN)}${list('Up comes the result', UP)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-si'), canvas = el.querySelector('canvas'), names = [...el.querySelectorAll('.sw-si__s')], tags = [...el.querySelectorAll('li')]; let W, H, k, small, live, deck, ground, bays, gap, home, marks, back;
  const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  /** One part of the house with its lower edge at y: a wall with a window, a wall that has been checked, a door, the roof. */
  function part(c, i, x, y) {
    const w = WALL * k, h = 78 * k, l = x - w / 2, t = y - h;
    if (i === 3) { c.fillStyle = '#d4513a'; c.beginPath(); c.moveTo(x - w * 1.6, y); c.lineTo(x - w * 1.12, y - 52 * k); c.lineTo(x + w * 1.12, y - 52 * k); c.lineTo(x + w * 1.6, y); c.fill(); c.fillStyle = 'rgba(0,0,0,.13)'; for (let n = 1; n < 4; n++) c.fillRect(x - w * (1.12 + n * 0.125), y - (52 - n * 13) * k, w * (2.24 + n * 0.25), 2.5 * k); return; }
    box(c, l, t, w, h, '#fff6e2'); c.fillStyle = 'rgba(120,80,30,.16)'; c.fillRect(l + w - 3 * k, t, 3 * k, h); c.fillRect(l, y - 7 * k, w, 7 * k);
    if (i === 0) { box(c, x - 24 * k, t + 15 * k, 48 * k, 38 * k, '#3f7fc4', 3); c.fillStyle = '#fff6e2'; c.fillRect(x - 1.5 * k, t + 15 * k, 3 * k, 38 * k); c.fillRect(x - 24 * k, t + 32 * k, 48 * k, 3 * k); }
    if (i === 1) { c.fillStyle = '#2f9a66'; c.beginPath(); c.arc(x, t + 34 * k, 20 * k, 0, TAU); c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 4 * k; c.lineCap = c.lineJoin = 'round'; c.beginPath(); c.moveTo(x - 9 * k, t + 35 * k); c.lineTo(x - 2.5 * k, t + 41 * k); c.lineTo(x + 9.5 * k, t + 27 * k); c.stroke(); }
    if (i === 2) { box(c, x - 19 * k, t + 14 * k, 38 * k, h - 14 * k, '#e2a02f', 3); c.fillStyle = '#6b431c'; c.font = `600 ${27 * k}px Inter, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('?', x, t + 45 * k); }
  }
  /** Where a part stands in the house. */
  const place = (i) => [home + (i === 3 ? 0 : (i - 1) * WALL * k), deck - (i === 3 ? 78 * k : 0)];
  function sheet(c, x, y, o) {
    const w = 156 * k, h = 98 * k; c.save(); c.beginPath(); c.rect(0, deck + 17 * k, W, H); c.clip(); c.globalAlpha = o; box(c, x - w / 2 + 3, y + 5, w, h, 'rgba(60,30,0,.2)', 3); box(c, x - w / 2, y, w, h, '#2b5fb4', 3); c.strokeStyle = 'rgba(255,255,255,.17)'; c.lineWidth = 1; c.beginPath(); for (let n = 1; n < 10; n++) { c.moveTo(x - w / 2 + (n * w) / 10, y); c.lineTo(x - w / 2 + (n * w) / 10, y + h); } for (let n = 1; n < 6; n++) { c.moveTo(x - w / 2, y + (n * h) / 6); c.lineTo(x + w / 2, y + (n * h) / 6); } c.stroke();
    if (!live) { c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 2.4 * k; c.strokeRect(x - w * 0.24, y + h * 0.42, w * 0.48, h * 0.4); c.beginPath(); c.moveTo(x - w * 0.32, y + h * 0.42); c.lineTo(x, y + h * 0.14); c.lineTo(x + w * 0.32, y + h * 0.42); c.stroke(); } c.restore();
  }
  function hook(c, x, y) { c.strokeStyle = '#4a3420'; c.lineWidth = 2; c.beginPath(); c.moveTo(x, 20 * k); c.lineTo(x, y - 9 * k); c.stroke(); box(c, x - 17 * k, 9 * k, 34 * k, 15 * k, '#4a3420', 4); c.fillStyle = '#4a3420'; for (const s of [-1, 1]) { c.beginPath(); c.arc(x + s * 10 * k, 8 * k, 4.5 * k, 0, TAU); c.fill(); } c.lineWidth = 3.4 * k; c.beginPath(); c.arc(x, y - 6 * k, 5 * k, -Math.PI / 2, Math.PI * 0.75); c.stroke(); }
  function worker(c, e, x, y, r, hat, face = '#fffaf0') { c.fillStyle = 'rgba(50,25,0,.22)'; c.beginPath(); c.ellipse(x, y + r, r * 0.95, r * 0.28, 0, 0, TAU); c.fill(); c.fillStyle = face; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); if (marks[e]) c.drawImage(marks[e], x - r * 0.58, y - r * 0.42, r * 1.16, r * 1.16); c.fillStyle = hat; c.beginPath(); c.arc(x, y - r * 0.5, r * 0.78, Math.PI, 0); c.fill(); box(c, x - r * 1.04, y - r * 0.58, r * 2.08, r * 0.24, hat, r * 0.12); }
  /** What never moves: the town, the lower floor with its posts, the deck and the rail the hooks run on. */
  function scenery(dpr) {
    back = document.createElement('canvas'); back.width = W * dpr; back.height = H * dpr; const c = back.getContext('2d'); c.scale(dpr, dpr);
    c.fillStyle = '#ebb84e'; for (let i = 0, x = -20; x < W; i++) { const w = (56 + hash(i, 1) * 74) * k, h = (46 + hash(i, 2) * 118) * k; c.fillRect(x, deck - h, w - 5, h); x += w; }
    c.strokeStyle = '#dca43c'; c.lineWidth = 5 * k; for (const [x, s] of [[W * 0.1, 1], [W * 0.9, -1]]) { const y = deck - 168 * k; c.beginPath(); c.moveTo(x, deck); c.lineTo(x, y); c.moveTo(x - s * 46 * k, y + 15 * k); c.lineTo(x + s * 128 * k, y + 15 * k); c.stroke(); }
    box(c, 0, deck, W, H - deck, '#dd9f45'); c.fillStyle = 'rgba(255,255,255,.14)'; for (let y = deck + 34 * k, r = 0; y < ground; y += 34 * k, r++) for (let x = (r % 2) * 38 * k - 40; x < W; x += 76 * k) if (hash(x, r) > 0.72) c.fillRect(x, y, 70 * k, 28 * k);
    box(c, 0, ground, W, H - ground, '#7d4f2a'); c.fillStyle = 'rgba(0,0,0,.12)'; for (let i = 0; i < W / 16; i++) c.fillRect(hash(i, 7) * W, ground + 6 + hash(i, 8) * (H - ground), 5 + hash(i, 9) * 9, 3);
    const posts = Array.from({ length: BAYS + 1 }, (_, i) => bays[0] + (i - 0.5) * gap); for (const x of posts) { box(c, x - 8 * k, deck, 16 * k, ground - deck + 5, '#b34a26'); c.fillStyle = 'rgba(0,0,0,.18)'; for (let y = deck + 30 * k; y < ground; y += 30 * k) { c.beginPath(); c.arc(x, y, 2.4 * k, 0, TAU); c.fill(); } }
    // Material at both ends, where no crew works.
    for (const s of [-1, 1]) for (let i = 0; i < 9; i++) { const x = s < 0 ? posts[0] - (52 + (i % 3) * 66) * k : posts[BAYS] + (52 + (i % 3) * 66) * k, y = ground - (Math.floor(i / 3) + 1) * 25 * k; if (x > -60 && x < W + 60 && !(i > 5 && i % 3 === 2)) { box(c, x - 31 * k, y, 62 * k, 23 * k, i % 2 ? '#c98f55' : '#b87c42', 2); } }
    box(c, 0, deck, W, 17 * k, '#c9532c'); c.fillStyle = 'rgba(0,0,0,.16)'; c.fillRect(0, deck + 13 * k, W, 4 * k); for (const x of bays) box(c, x - 88 * k, deck - 1, 176 * k, 19 * k, '#3b2413', 3); box(c, 0, 0, W, 8 * k, '#8a4a22');
  }
  const scene = { el, canvas, still: 9.4, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = phone; live = !small && !STILL; el.classList.toggle('is-live', live); k = phone ? 0.5 : clamp(W / 1700, 0.88, 1.04); deck = (phone ? 218 : 222) * k; ground = H - 44 * (phone ? 0.8 : k); gap = phone ? W / 4 : Math.min(W * 0.24, 410); home = W / 2; bays = Array.from({ length: BAYS }, (_, i) => W / 2 + (i - (BAYS - 1) / 2) * gap);
      marks = await logos(MIX, 40 * dpr, (e) => PAINT[e]); scenery(dpr); if (!live) tags.forEach((tag) => { tag.style.transform = tag.style.opacity = ''; tag.removeAttribute('data-sign'); });
      const at = [[phone ? home - gap - 38 : home - gap - 34 * k, deck - 66 * k], [phone ? home - gap + 11 : home - gap + 34 * k, deck - 66 * k], [phone ? 40 : bays[0] - gap / 2 + 52 * k, ground + 23 * k]]; names.forEach((n, i) => { n.style.transform = `translate(${at[i][0].toFixed(0)}px, ${at[i][1].toFixed(0)}px) translate(-50%, -50%)`; });
    },
    frame(c, time) {
      const t = time + FIRST, bench = ground - 184 * k, high = deck - 86 * k; c.drawImage(back, 0, 0, W, H);
      // The house: every part that has arrived in this round, until it is handed over.
      const round = Math.floor((t - T.set) / T.round), since = t - T.set - round * T.round, done = since - LAG * (BAYS - 1), leave = clamp((done - HOLD) / 0.8), sign = clamp(done / 0.35) * (1 - leave);
      if (round >= 0 && leave < 1) { c.save(); c.globalAlpha = 1 - leave; c.translate(ease(leave) * 120 * k, 0); for (let i = 0; i < BAYS; i++) if (since >= i * LAG) { const [x, y] = place(i), land = clamp((since - i * LAG) / 0.25); part(c, i, x, y - Math.sin(land * Math.PI) * 5 * k); } if (sign > 0) { c.strokeStyle = '#6b431c'; c.lineWidth = 3 * k; const x = home + 68 * k, y = deck - 129 * k; c.beginPath(); c.moveTo(x, y); c.lineTo(x, y - 40 * k); c.stroke(); c.fillStyle = '#2f9a66'; c.beginPath(); c.moveTo(x, y - 40 * k); c.lineTo(x + 34 * k, y - 31 * k + Math.sin(t * 6) * 2); c.lineTo(x, y - 20 * k); c.fill(); } c.restore(); }
      const cheer = sign > 0 && !STILL ? Math.abs(Math.sin(t * 7)) * 7 * k : 0; const you = [home - gap - 27 * k, deck - 22 * k - cheer]; worker(c, '', ...you, 21 * k, '#ffffff', '#f3c9a4'); c.fillStyle = '#3a2417'; for (const d of [-6, 6]) { c.beginPath(); c.arc(you[0] + d * k, you[1] + 1 * k, 2.2 * k, 0, TAU); c.fill(); } c.strokeStyle = '#3a2417'; c.lineWidth = 2 * k; c.lineCap = 'round'; c.beginPath(); c.arc(you[0], you[1] + 5 * k, 6 * k, 0.25, Math.PI - 0.25); c.stroke(); worker(c, 'claude', home - gap + 27 * k, deck - 22 * k - cheer * 0.7, 21 * k, '#ffffff');
      bays.forEach((x, i) => {
        const p = (((t - i * LAG) % T.round) + T.round) % T.round, on = t - i * LAG > 0 || p > T.set, busy = p > T.down && p < T.ready;
        // The crew: six or so in helmets, hammering while there is a drawing to work from.
        const n = small ? 3 : Math.max(4, Math.min(6, Math.floor((gap - 50 * k) / (54 * k)))); for (let j = 0; j < n; j++) { const e = MIX[(i * 5 + j) % MIX.length], hop = STILL ? 0 : busy ? Math.abs(Math.sin(t * 7 + j * 1.3)) * 6 * k : Math.abs(Math.sin(t * 1.6 + j)) * 1.6, wx = x + (j - (n - 1) / 2) * (small ? 27 : 54 * k), r = (small ? 24 : 21) * k; worker(c, e, wx, ground - r - hop, r, '#ffd23e'); if (busy && !STILL && (Math.floor(t * 5) + j) % 4 === 0) { c.fillStyle = '#fff3b0'; for (let q = 0; q < 4; q++) c.fillRect(wx + (hash(q, j + Math.floor(t * 5)) - 0.5) * 38 * k, ground - r * 2 - (12 + hash(j, q) * 18) * k, 3 * k, 3 * k); } }
        let hx = x, hy = high, up = 0, show = 0;
        if (on && p < T.ready) { const y = lerp(deck - 96 * k, bench, ease(p / T.down)), o = clamp(p / 0.3) * clamp((T.ready - p) / 0.5); show = o; hy = y; sheet(c, x, y, o); }
        if (on && p >= T.ready - 0.5 && p < T.set) { const tall = (i === 3 ? 52 : 78) * k, [ex, ey] = place(i), lift = deck - 92 * k - (i === 3 ? 26 * k : 0), over = ease((p - T.up) / (T.over - T.up)); up = clamp((p - T.ready + 0.5) / 0.5); const y = p < T.up ? lerp(bench + 96 * k, lift, ease((p - T.ready) / (T.up - T.ready))) : lerp(lift, ey, ease((p - T.over) / (T.set - T.over))); hx = lerp(x, ex, over); hy = p < T.ready ? hy : y - tall; c.globalAlpha = up; part(c, i, hx, y); c.globalAlpha = 1; if (live) { const tag = tags[BAYS + i], shows = up * clamp((y - deck - 6 * k) / (24 * k)); if (i < 3 || !sign) { tag.removeAttribute('data-sign'); tag.style.transform = `translate(${hx.toFixed(1)}px, ${(y + 9 * k).toFixed(1)}px) translateX(-50%)`; tag.style.opacity = shows.toFixed(2); } } } else if (live && (i < 3 || !sign)) tags[BAYS + i].style.opacity = 0;
        if (p >= T.set) { const v = ease((p - T.set) / 1.4), [ex, ey] = place(i); hx = lerp(ex, x, v); hy = lerp(ey - (i === 3 ? 52 : 78) * k, high - 40 * k, clamp(v * 2)); }
        hook(c, hx, hy); if (live) { tags[i].style.transform = `translate(${x.toFixed(1)}px, ${(hy + 49 * k).toFixed(1)}px) translate(-50%, -50%)`; tags[i].style.opacity = p < T.ready ? (show * clamp((hy - deck + 6 * k) / (20 * k))).toFixed(2) : 0; }
      });
      if (live && sign) { const tag = tags[BAYS * 2 - 1]; tag.setAttribute('data-sign', ''); tag.style.opacity = sign.toFixed(2); tag.style.transform = `translate(${home.toFixed(1)}px, ${(deck + 34 * k).toFixed(1)}px) translateX(-50%)`; }
    } };
  return run(scene);
}
