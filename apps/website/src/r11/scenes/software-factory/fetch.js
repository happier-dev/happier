// A lawn, tennis balls that fly in, and a golden retriever. Nobody throws a command: a ball lands, and it runs. Two fit into its mouth. At the third
// it stands there and thinks, then it takes home what it has and comes back. Beside the basket stands what the day has brought so far.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, press, run } from '../scene.js';
import { box, disc, line, logos, oval, poly, words, you } from './parts.js';

const SAY = ['<b>One at a time.</b> The rest waits until it is back.', '<b>Two at once.</b> The third waits until there is room.', '<b>Three at once.</b> One golden retriever has managed six.'];
const FROM = ['github', 'linear', 'github', 'linear', 'github'], IN = 12, DONE = 7;
export const html = `<div class="fy-g"><canvas aria-hidden="true"></canvas><div class="fy-g__k" role="group" aria-label="How many at once">${['One', 'Two at once', 'Three'].map((n, i) => `<button type="button" aria-pressed="${i === 1}">${n}</button>`).join('')}</div>
  <p class="fy-say ed-reserve"><span aria-live="polite">${SAY[1]}</span>${reserveHTML(SAY)}</p><p class="fy-g__n">${IN} came in today, ${DONE + 2} are done.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.fy-g'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], say = el.querySelector('.fy-say span'), read = el.querySelector('.fy-g__n');
  let W, H, k, phone, back, marks, maya, ground, home, basket, balls = [], dog, many = 2, done, came, clock = 0, trips, held = false;
  const spot = (i) => W * (phone ? [0.62, 0.44, 0.28, 0.16, 0.5][i] : [0.54, 0.42, 0.22, 0.12, 0.32][i]);
  function start(n) {
    many = n; clock = 0; trips = 0; done = DONE; came = IN - 2; dog = { x: home, dir: -1, mode: 'wait', at: 0, mouth: [], leg: 0 };
    balls = FROM.map((id, i) => ({ id, x: spot(i), row: i % 2, spin: i, born: i < 3 ? -9 : 0.15 + (i - 3) * 0.55, state: 'lie' })); press(keys, n - 1); if (say.innerHTML !== SAY[n - 1]) say.innerHTML = SAY[n - 1];
    if (STILL) { came = IN; done = DONE + many; dog.mouth = balls.splice(0, Math.min(many, 5 - many)); balls.splice(0, balls.length - Math.max(0, 5 - many * 2)); dog.x = (balls[0]?.x ?? W * 0.4) + 185 * k; dog.mode = 'stare'; }
  }
  keys.forEach((b, i) => { b.onclick = () => { held = true; start(i + 1); scene.redraw(); }; });
  function ball(c, x, y, r, id, turn = 0, flip = 1) { disc(c, x, y, r, '#d6e63f'); c.save(); c.beginPath(); c.arc(x, y, r, 0, TAU); c.clip(); c.translate(x, y); c.rotate(turn); c.strokeStyle = '#fbfde8'; c.lineWidth = r * 0.17; for (const d of [-1, 1]) { c.beginPath(); c.arc(d * r * 1.28, 0, r * 0.82, 0, TAU); c.stroke(); } c.restore(); if (marks?.[id]) { c.save(); c.translate(x, y); c.scale(flip, 1); c.drawImage(marks[id], -r * 0.52, -r * 0.52, r * 1.04, r * 1.04); c.restore(); } }
  /** The dog from the side, looking right. `gait` moves its legs, `tilt` its head. */
  function retriever(c, x, y, s, dir, { gait = 0, fast = 0, tilt = 0, wag = 0, mouth = [] }) {
    const gold = '#e3a04b', deep = '#c78536', light = '#f3c27c', up = fast * Math.abs(Math.sin(gait)) * 9; oval(c, x, y + 2, 84 * s, 9 * s, 'rgba(20,50,20,.22)'); c.save(); c.translate(x, y - up * s); c.scale(dir * s, s);
    const leg = (hx, a, hue) => { const kx = hx + Math.sin(a) * 26, ky = -34 + Math.abs(Math.sin(a)) * -5, fx = kx + Math.sin(a - 0.5 * fast) * 24, fy = ky + 31 - Math.max(0, Math.cos(a)) * 12 * fast; line(c, [[hx, -58], [kx, ky], [fx, fy]], hue, 17); line(c, [[fx, fy], [fx + 9, fy]], hue, 13); };
    c.strokeStyle = gold; c.lineCap = 'round'; const w = Math.sin(wag) * 15; for (let i = 0; i < 6; i++) { const q = i / 5; c.lineWidth = 9 + Math.sin(q * Math.PI) * 15; c.beginPath(); c.moveTo(-68 - q * 44, -84 - q * 30 + w * q * q); c.lineTo(-72 - q * 50, -87 - q * 34 + w * q * q); c.stroke(); }
    const run4 = [gait + 0.5, gait + Math.PI + 0.4].map((a) => Math.sin(a) * 0.95 * fast), run2 = [gait, gait + Math.PI].map((a) => Math.sin(a) * 0.95 * fast); leg(46, run4[0], deep); leg(-50, run4[1], deep);
    c.fillStyle = gold; c.beginPath(); c.moveTo(-76, -80); c.bezierCurveTo(-74, -110, -30, -106, 10, -106); c.bezierCurveTo(40, -112, 66, -112, 74, -92); c.bezierCurveTo(80, -66, 62, -42, 40, -44); c.bezierCurveTo(6, -46, -18, -58, -42, -46); c.bezierCurveTo(-68, -42, -80, -58, -76, -80); c.fill(); c.fillStyle = light; for (let i = 0; i < 5; i++) poly(c, [[44 + i * 7, -66 + i * 3], [53 + i * 6, -40 - i * 3], [60 + i * 5, -68]], light);
    for (let i = 0; i < 8; i++) { const a = 34 - i * 11; poly(c, [[a, -52 - Math.abs(i - 4)], [a - 5, -37 - (i % 2) * 5], [a - 15, -53 - Math.abs(i - 5)]], light); }
    leg(58, run2[0], gold); leg(-60, run2[1], gold);
    c.save(); c.translate(66, -104); c.rotate(tilt); poly(c, [[-24, 8], [14, 28], [40, -14], [6, -44]], gold); disc(c, 24, -34, 29, gold); const open = mouth.length ? 0.16 + mouth.length * 0.13 : 0.05 + fast * 0.12;
    c.save(); c.translate(32, -18); c.rotate(open); box(c, -4, -5, 47, 14, deep, 7); if (!mouth.length) box(c, 16, -6, 30, 8, '#ef7f86', 4); c.restore();
    const at = [[[70, -13]], [[74, -18], [54, -8]], [[78, -22], [59, -7], [80, 1]]][mouth.length - 1] || []; at.forEach(([a, b], i) => ball(c, a, b, 14.5, mouth[i].id, i, dir)); c.save(); c.translate(32, -30); c.rotate(-open * 0.35); box(c, -6, -15, 60, 24, light, 12); box(c, 45, -17, 14, 11, '#2b1d1a', 5); c.restore(); if (mouth.length > 1) { disc(c, 34, -14, 10 + mouth.length * 2, light); }
    disc(c, 32, -42, 4.6, '#2b1d1a'); disc(c, 33.6, -43.6, 1.5, '#fff'); line(c, [[25, -54], [35, -55]], deep, 4); c.save(); c.translate(6, -46); c.rotate(0.24 + fast * Math.sin(gait * 2) * 0.22 - tilt * 0.7); c.fillStyle = deep; c.beginPath(); c.ellipse(0, 22, 13, 28, 0, 0, TAU); c.fill(); c.restore(); c.restore(); box(c, 57, -108, 12, 30, '#c43f35', 5); disc(c, 66, -76, 6, '#ffd873'); c.restore();
  }
  function park(c) {
    const night = isDark(), g = c.createLinearGradient(0, 0, 0, ground); g.addColorStop(0, night ? '#1c2c52' : '#bfe6f3'); g.addColorStop(1, night ? '#47598a' : '#eaf7ee'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    for (let i = 0; i < 4; i++) { const x = W * (0.1 + i * 0.29), y = (44 + (i % 2) * 34) * k; c.globalAlpha = night ? 0.12 : 0.85; for (const [a, b, r] of [[0, 0, 22], [26, -9, 27], [56, 0, 20]]) disc(c, x + a * k, y + b * k, r * k, '#fff'); box(c, x - 14 * k, y + 2 * k, 84 * k, 19 * k, '#fff', 10 * k); c.globalAlpha = 1; }
    for (let x = -60; x < W + 90; x += 96 * k) { const r = (44 + hash(x) * 34) * k; disc(c, x, ground - 26 * k, r, night ? '#28533f' : '#86bd72'); disc(c, x + 46 * k, ground - 14 * k, r * 0.8, night ? '#234a38' : '#77b068'); } box(c, 0, ground - 26 * k, W, H, night ? '#2e6440' : '#7cc265'); for (let x = -W * 0.1; x < W; x += 210 * k) poly(c, [[x + 90 * k, ground - 26 * k], [x + 180 * k, ground - 26 * k], [x + 120 * k, H], [x - 40 * k, H]], night ? '#33704a' : '#88cc70');
    for (let i = 0; i < W / 22; i++) { const x = hash(i, 5) * W, y = ground - 10 * k + hash(i, 6) * (H - ground); line(c, [[x, y], [x - 3 * k, y - 8 * k]], 'rgba(20,70,30,.22)', 2 * k); if (i % 5 === 0) { disc(c, x + 14, y, 3.4 * k, '#fff'); disc(c, x + 14, y, 1.4 * k, '#ffd35c'); } }
  }
  /** You, on the lawn with nothing to do, and the basket. */
  function picnic(c) {
    const s = phone ? 0.68 : k, x = basket, y = ground + 58 * s; poly(c, [[x - 104 * s, y + 18 * s], [x + (phone ? 90 : 190) * s, y + 18 * s], [x + (phone ? 76 : 160) * s, y - 30 * s], [x - 70 * s, y - 30 * s]], '#fff4e2'); for (let i = 0; i < (phone ? 4 : 7); i++) poly(c, [[x + (-86 + i * 40) * s, y + 18 * s], [x + (-66 + i * 40) * s, y + 18 * s], [x + (-42 + i * 33) * s, y - 30 * s], [x + (-58 + i * 33) * s, y - 30 * s]], 'rgba(226,84,72,.75)');
    const m = 132 * s, mx = x + (phone ? 44 : 104) * s; if (maya?.width) c.drawImage(maya, mx - m / 2, y - m * 1.02 - 2 * s, m, m * 1.1); oval(c, mx + 2 * s, y - 2 * s, 56 * s, 17 * s, '#35456b');
    const n = Math.min(done, 12); for (let i = 0; i < n; i++) ball(c, x + ((i % 5) - 2) * 21 * s + (Math.floor(i / 5) % 2) * 10 * s, y - (40 + Math.floor(i / 5) * 17) * s, 13 * s, FROM[i % 5], i * 1.3); c.fillStyle = '#b9793c'; c.beginPath(); c.moveTo(x - 68 * s, y - 46 * s); c.lineTo(x + 68 * s, y - 46 * s); c.lineTo(x + 54 * s, y + 4 * s); c.lineTo(x - 54 * s, y + 4 * s); c.fill(); for (let r = 0; r < 3; r++) for (let q = 0; q < 7; q++) box(c, x + (-52 + q * 16 + (r % 2) * 5) * s, y + (-38 + r * 13) * s, 10 * s, 6 * s, '#d79a58', 2); box(c, x - 72 * s, y - 50 * s, 144 * s, 10 * s, '#d79a58', 5);
    // The board: what came in and what is done.
    const bx = phone ? W * 0.27 : x + 6 * s, by = phone ? 84 : y - 214 * k, bw = (phone ? 172 : 206) * (phone ? 1 : k), bh = (phone ? 62 : 74) * (phone ? 1 : k), f = (phone ? 17 : 20) * (phone ? 1 : k); if (!phone) for (const d of [-0.36, 0.36]) line(c, [[bx + bw * d, by + bh], [bx + bw * d * 0.9, y - 52 * s]], '#8a5a30', 6 * k); box(c, bx - bw / 2, by, bw, bh, '#2c3b33', 9); c.strokeStyle = '#b9793c'; c.lineWidth = 5 * s; c.beginPath(); c.roundRect(bx - bw / 2, by, bw, bh, 9); c.stroke(); words(c, `${came} came in today`, bx, by + bh * 0.32, f, '#fffaf0', { weight: 500 }); words(c, `${done} ${done === 1 ? 'is' : 'are'} done`, bx, by + bh * 0.7, f, '#ffe07a', { weight: 650 });
  }
  const live = () => balls.filter((b) => b.state === 'lie' && clock - b.born > 0.9);
  function step(dt) {
    clock += dt; came = IN - balls.filter((b) => clock < b.born + 0.8).length; const v = (phone ? 330 : 760 * k) * dt, d = dog, wait = clock - d.at, reach = (phone ? 86 : 172 * k);
    const to = (x) => { const gap = x - d.x; d.dir = gap < 0 ? -1 : 1; d.x += clamp(gap, -v, v); d.leg += dt * 17; d.fast = 1; return Math.abs(gap) <= v; }; d.fast = 0; d.tilt = 0;
    if (d.mode === 'wait') { if (clock > 0.35) d.mode = 'go'; return; }
    const next = live().sort((a, b) => b.x - a.x)[0];
    if (d.mode === 'go') { if (next && (d.mouth.length < many || !d.tried)) { if (to(next.x + reach)) { d.at = clock; d.mode = d.mouth.length < many ? 'grab' : 'try'; } } else if (d.mouth.length) d.mode = 'home'; else if (!next && clock > 3) { d.mode = 'stare'; d.at = clock; } return; }
    if (d.mode === 'grab') { d.tilt = Math.sin(clamp(wait / 0.3) * Math.PI) * 0.95; if (wait > 0.15 && next && !d.got) { next.state = 'mouth'; d.mouth.push(next); d.got = true; } if (wait > 0.32) { d.got = false; d.mode = 'go'; } return; }
    if (d.mode === 'try') { d.tilt = wait < 0.9 ? 0.55 + Math.sin(wait * 15) * 0.14 : wait < 1.5 ? -0.3 : 0; if (next && wait < 0.9) next.nudge = Math.abs(Math.sin(wait * 15)) * 9; if (wait > (trips ? 1.5 : 1.35)) { d.tried = true; d.mode = trips ? 'stare' : 'home'; d.at = clock; } return; }
    if (d.mode === 'home') { if (to(home)) { d.mode = 'drop'; d.at = clock; } return; }
    if (d.mode === 'drop') { d.dir = 1; d.tilt = 0.5 * Math.sin(clamp(wait / 0.4) * Math.PI); if (wait > 0.2 && d.mouth.length) { done += d.mouth.length; d.mouth = []; trips++; d.tried = false; } if (wait > 0.45) d.mode = 'go'; return; }
    if (d.mode === 'stare') { d.tilt = Math.sin(clock * 1.7) > 0.3 ? -0.24 : 0.1; if (wait > 3.6) start(held ? many : 2); }
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.35,
    async layout(w, h, small, dpr) { W = w; H = h; phone = small; k = small ? 0.62 : clamp(w / 1500, 0.8, 1.12); ground = H - (small ? 92 : 104 * k); basket = W * (small ? 0.82 : 0.82); home = basket - (small ? 150 : 300 * k); marks = await logos(40 * dpr, ['github', 'linear']); maya = (await you(Math.round(150 * k * dpr))).awake; back = document.createElement('canvas'); back.width = canvas.width; back.height = canvas.height; const b = back.getContext('2d'); b.scale(dpr, dpr); park(b); start(many); },
    frame(c, t, dt) {
      if (!STILL) step(dt); c.drawImage(back, 0, 0, W, H); picnic(c); const s = phone ? 0.8 : k * 1.28, r = 15 * s, y = ground + 34 * s;
      for (const b of balls) { if (b.state === 'mouth') continue; const q = clamp((clock - b.born) / 0.9), roll = b.nudge || 0; if (!STILL && clock < b.born) continue; const fall = q < 0.72 ? q / 0.72 : 1, hop = q < 0.72 ? 0 : Math.sin(((q - 0.72) / 0.28) * Math.PI) * 26 * k, x = lerp(-60, b.x, STILL ? 1 : q < 0.72 ? fall * 0.82 : 0.82 + ((q - 0.72) / 0.28) * 0.18), h = STILL ? 0 : Math.sin(fall * Math.PI * 0.94 + 0.06 * Math.PI) * 170 * k * (fall < 1 ? 1 : 0); oval(c, x, y + 4 * s, r * 0.9, 3.4 * s, 'rgba(20,50,20,.24)'); ball(c, x - roll, y - r + 2 * s - h - hop, r, b.id, b.spin + q * 7); }
      const d = dog, happy = d.mode === 'stare' || d.mode === 'drop' ? 14 : 8; retriever(c, d.x, y, s, d.dir, { gait: d.leg, fast: d.fast ?? 0, tilt: d.tilt ?? 0, wag: t * happy, mouth: d.mouth });
      const sum = `${came} came in today, ${done} are done.`; if (read.textContent !== sum) read.textContent = sum;
    },
  };
  return run(scene);
}
