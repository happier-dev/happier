// The last egg of the lagoon, and an agent needs a word. A whole Mac with a nature film in full screen: every flamingo there is stares at one egg. The
// notch, as small as it is on a real one, only shows a face that has something to ask; it opens when you go there (as the app does:
// notchPresentation.ts), and is shut again before the shell breaks. The film never waits, and you miss nothing. Even the faces in the notch watch the egg.
import { faceSVG } from '../../scenes/desktop/faces.js';
import { cursor, head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, outExpo, run, set } from '../../scenes/scene.js';
import { disc, line, oval } from '../../scenes/software-factory/parts.js';

const BOTS = [['robot', 'daybreak'], ['squid', 'lagoon'], ['crab', 'orchid']], face = (i, mood, size) => faceSVG({ body: BOTS[i][0], colour: BOTS[i][1] }, size, mood);
const ANSWERS = [['Go live', 'It’s going live'], ['Not yet', 'It will wait']];
export const html = ({ id, more }) => `${head({ id, more, h2: 'Look up. Answer. Go&nbsp;on.', p: 'An agent that needs you waits at the top of your screen. One question, one press, and you’re back.' })}
  <div class="nt"><div class="nt__lid"><div class="nt__scr"><canvas aria-hidden="true"></canvas><p class="nt__sub" aria-hidden="true"><span>The last egg of the whole lagoon.</span></p>
    <div class="nt__is" data-open role="group" aria-label="Happier in the notch"><button type="button" class="nt__row" aria-expanded="true" aria-label="Open the notch"><span class="nt__faces" aria-hidden="true">${BOTS.map((_, i) => `<i>${face(i, i ? 'working' : 'needsYou', 20)}</i>`).join('')}</span><em>0:04</em></button>
      <div class="nt__ask"><p>${face(0, 'needsYou', 22)}<span>Deploy Bot · shop · studio-mac</span></p><div><b>Put the winter sale live?</b><span>${ANSWERS.map(([a]) => `<button type="button">${a}</button>`).join('')}</span></div></div></div></div></div>
    <div class="nt__base" aria-hidden="true"></div><i class="nt__cur" aria-hidden="true">${cursor()}</i></div>`;

/** Seconds: it asks, somebody goes there, it opens, the answer, the first crack, the big wobble, out. */
const ASKS = 0.5, GO = 1, OPEN = 1.7, PRESS = 3, CRACK = 3.9, SHAKE = 4.6, OUT = 5.2, LEN = 10.4;
/** What the film's narrator says, from which second on. */
const SAYS = [[0, 'The last egg of the whole lagoon.'], [2, 'They have all come to watch.'], [CRACK, 'Wait…'], [OUT, 'Hello, little one.'], [8, 'And hungry already.']];

export function mount(el) {
  const canvas = el.querySelector('canvas'), root = el.querySelector('.nt'), notch = el.querySelector('.nt__is'), ask = notch.querySelector('b'), wait = notch.querySelector('em'), faces = [...notch.querySelectorAll('.nt__faces i')], row = notch.querySelector('.nt__row'), buttons = [...notch.querySelectorAll('.nt__ask button')], cur = el.querySelector('.nt__cur'), says = el.querySelector('.nt__sub span');
  let W, H, u, answered = -1, near = false, open = true, shutAt = 0, from = null, moods = '', now = 0;
  const show = (on) => { if (on === open) return; open = on; shutAt = 0; notch.toggleAttribute('data-open', on); row.setAttribute('aria-expanded', String(on)); buttons.forEach((b) => { b.tabIndex = on ? 0 : -1; }); };
  const mood = (list) => { if (moods === list) return; moods = list; list.split(' ').forEach((m, i) => { faces[i].innerHTML = face(i, m, 20); }); };
  const fresh = () => { answered = -1; set(ask, 'Put the winter sale live?'); delete notch.dataset.said; };
  function answer(i) { if (answered >= 0) return; answered = now; notch.dataset.said = ''; set(ask, `✓ ${ANSWERS[i][1]}`); if (STILL) { now = OUT + 0.9; show(false); scene.redraw(); } }
  buttons.forEach((b, i) => { b.onclick = () => answer(i); });
  root.onpointerenter = (e) => { near = e.pointerType === 'mouse'; }; root.onpointerleave = () => { near = false; };
  // Yours: it opens under the pointer or a press, and shuts when you leave.
  const mine = () => { if (answered < 0) show(true); }; notch.onpointerenter = (e) => { if (e.pointerType === 'mouse') mine(); }; notch.onpointerleave = (e) => { if (e.pointerType === 'mouse' && !STILL) shutAt = now + 0.35; }; row.onclick = () => { near = true; mine(); };

  const curve = (c, p, colour, w) => { c.strokeStyle = colour; c.lineWidth = w; c.lineCap = 'round'; c.beginPath(); c.moveTo(p[0], p[1]); c.bezierCurveTo(...p.slice(2)); c.stroke(); };
  /** A flamingo about `s` tall, one foot at x, y, looking to `f` (1 is right). `down`: from head high (0) to nose to the egg (1); `wings`: folded (0) to wide open (1). */
  function flamingo(c, x, y, s, f, down, wings, [body, wing], near) {
    c.save(); c.translate(x, y); c.scale(s * f, s); const leg = '#e8788c';
    line(c, [[0, -0.6], [0.02, -0.3], [0, 0]], leg, 0.024); line(c, [[0, 0], [0.07, 0]], leg, 0.022); line(c, [[-0.05, -0.6], [0.07, -0.36], [-0.07, -0.33]], leg, 0.024);
    const hx = lerp(0.2, 0.5, down), hy = lerp(-1.18, -0.68, down); curve(c, [0.15, -0.66, lerp(0.5, 0.44, down), lerp(-0.74, -0.86, down), lerp(-0.06, 0.24, down), lerp(-1.12, -1.18, down), hx, hy], body, 0.062);
    if (wings > 0.02) for (const q of [-1, 1]) { c.save(); c.translate(-0.02 + q * 0.04, -0.7); c.rotate(q * (0.35 + wings * 0.5) - 0.1); oval(c, 0, -0.2 * wings, 0.1, 0.3 * wings + 0.05, wing); oval(c, q * 0.02, -0.4 * wings, 0.06, 0.13 * wings, '#2a2230'); oval(c, 0, -0.18 * wings, 0.085, 0.25 * wings, wing); c.restore(); }
    c.save(); c.translate(0, -0.65); c.rotate(-0.22); oval(c, 0, 0, 0.21, 0.125, body); oval(c, -0.18, 0.02, 0.1, 0.045, wing); if (wings < 0.5) oval(c, -0.04, 0, 0.14, 0.08, wing); c.restore();
    c.save(); c.translate(hx, hy); c.rotate(down * 0.5); oval(c, 0, 0, 0.062, 0.05, body); c.fillStyle = '#fbe3d6'; c.beginPath(); c.moveTo(0.04, -0.03); c.quadraticCurveTo(0.13, -0.01, 0.12, 0.05); c.lineTo(0.09, 0.05); c.quadraticCurveTo(0.08, 0.03, 0.03, 0.035); c.fill(); c.fillStyle = '#2a2230'; c.beginPath(); c.moveTo(0.12, 0.03); c.quadraticCurveTo(0.135, 0.08, 0.09, 0.1); c.quadraticCurveTo(0.075, 0.07, 0.085, 0.04); c.fill();
    disc(c, 0.018, -0.014, near ? 0.016 : 0.013, near ? '#fff7d6' : '#2a2230'); if (near) disc(c, 0.022, -0.012, 0.0085, '#2a2230'); c.restore(); c.restore();
  }
  /** A chick: a grey ball of down on two legs. */
  function chick(c, x, y, s, f, { hop = 0, open = 0, legs = true } = {}) {
    c.save(); c.translate(x, y - hop); c.scale(s * f, s); if (legs) line(c, [[-0.1, -0.3], [-0.1, 0]], '#c98a8f', 0.05), line(c, [[0.08, -0.3], [0.08, 0]], '#c98a8f', 0.05);
    for (let i = 0; i < 11; i++) disc(c, Math.cos(i * 0.571) * 0.27, -0.46 + Math.sin(i * 0.571) * 0.2, 0.085, '#cfc8cc'); oval(c, 0, -0.46, 0.3, 0.23, '#dcd6d9'); oval(c, -0.06, -0.44, 0.15, 0.1, '#c4bcc1'); for (let i = 0; i < 8; i++) disc(c, 0.17 + Math.cos(i * 0.785) * 0.13, -0.83 + Math.sin(i * 0.785) * 0.12, 0.06, '#dcd6d9'); disc(c, 0.17, -0.83, 0.16, '#e6e1e3');
    c.fillStyle = '#4a4250'; c.beginPath(); c.moveTo(0.29, -0.87 - open * 0.05); c.lineTo(0.47, -0.83 - open * 0.1); c.lineTo(0.3, -0.8 - open * 0.02); c.fill(); c.beginPath(); c.moveTo(0.29, -0.81 + open * 0.02); c.lineTo(0.43, -0.78 + open * 0.08); c.lineTo(0.27, -0.76 + open * 0.02); c.fill(); disc(c, 0.21, -0.87, 0.036, '#231d28'); disc(c, 0.222, -0.882, 0.012, '#fff'); c.restore();
  }
  const PINK = [['#f58ca0', '#ee6b86'], ['#f7a0ab', '#f07f93'], ['#f27f8f', '#e85f78'], ['#f9b3b6', '#f393a1']];
  /** Everybody who came, the ones at the back first: [from the middle, how far down, size, which pink]. Nobody stands before the nest. */
  let flock = [];
  const gather = () => { flock = [[34, 40, 92, 1.0, 62], [66, 62, 142, 1.1, 118], [112, 96, 206, 1.15, 190]].flatMap(([gap, y, s, spread, free], row) => Array.from({ length: Math.ceil(W / u / gap) + 2 }, (_, i) => { const side = i % 2 ? 1 : -1, x = side * (free + Math.floor(i / 2) * gap * spread + hash(i, row) * gap * 0.35); return { x, y: y + hash(i, row + 4) * 16, s: s * (0.9 + hash(i, row + 7) * 0.2), tone: Math.floor(hash(i, row + 9) * 4), n: i * 3 + row, row }; })); };
  const scene = {
    el, canvas, still: 2.4, threshold: 0.4,
    layout(w, h) { W = w; H = h; u = Math.max(H, 1) / 560; gather(); if (STILL) { now = answered >= 0 ? now : 2.4; show(answered < 0); } },
    frame(c, t, dt) {
      if (!STILL) { now += dt; if (now > LEN) { now = 0; if (answered >= 0) fresh(); from = null; } }
      const s = now, out = s > OUT, joy = clamp((s - OUT) * 4) * clamp((LEN - 0.6 - s) * 1.2), shore = 262 * u, mid = W / 2, ex = mid, ey = shore + 196 * u;
      // Evening: a low sun, and its road on the water.
      const sky = c.createLinearGradient(0, 0, 0, shore); sky.addColorStop(0, '#4b3a78'); sky.addColorStop(0.45, '#c8628c'); sky.addColorStop(0.8, '#ff9d74'); sky.addColorStop(1, '#ffd08a'); c.fillStyle = sky; c.fillRect(0, 0, W, shore); disc(c, mid + 214 * u, shore - 34 * u, 46 * u, '#fff0b8');
      c.fillStyle = '#7d4a7c'; c.beginPath(); c.moveTo(0, shore); for (let x = 0; x <= W + 30 * u; x += 30 * u) c.lineTo(x, shore - (16 + Math.sin(x / u / 90) * 11 + Math.sin(x / u / 37) * 5) * u); c.lineTo(W, shore); c.fill();
      const water = c.createLinearGradient(0, shore, 0, H); water.addColorStop(0, '#f3a07f'); water.addColorStop(0.35, '#b9698f'); water.addColorStop(1, '#5a4585'); c.fillStyle = water; c.fillRect(0, shore, W, H - shore);
      for (let i = 0; i < 26; i++) { const y = shore + (6 + i * i * 0.42) * u, w = (24 + hash(i) * 60) * u, x = mid + 214 * u + (hash(i, 2) - 0.5) * (40 + i * 9) * u + Math.sin(t * 1.4 + i) * 8 * u; c.globalAlpha = 0.5 - i * 0.014; oval(c, x, y, w, (1 + i * 0.12) * u, '#ffe3a6'); } c.globalAlpha = 1;
      // The whole lagoon holds its breath, one neck beside the other, and then it doesn't.
      const tense = clamp((s - CRACK) / 0.4) * (out ? 0 : 1);
      for (const b of flock) { const late = hash(b.n, 3) * 0.35, up = clamp((s - OUT - late) * 5) * joy, x = mid + b.x * u - Math.sign(b.x) * tense * 9 * u, y = shore + b.y * u, beat = up ? Math.abs(Math.sin(s * 9 + b.n)) : 0, bob = Math.sin(t * 1.3 + b.n) * 0.05; c.globalAlpha = 0.35; oval(c, x, y + 2 * u, b.s * 0.2 * u, 3 * u, '#4a3a70'); c.globalAlpha = 1; flamingo(c, x, y - up * beat * 12 * u, b.s * u, -Math.sign(b.x), clamp(0.62 + bob + tense * 0.3 - up * 0.8 + (hash(b.n, 6) - 0.5) * 0.3), up * (0.55 + beat * 0.45), PINK[b.tone], b.row > 1); }
      // The island, the nest, and the two it belongs to.
      oval(c, mid, ey + 58 * u, 330 * u, 52 * u, '#6b4a52'); oval(c, mid, ey + 50 * u, 322 * u, 46 * u, '#8d6257'); const hush = (sgn) => Math.sin(t * 1.7 + sgn) * 0.04;
      flamingo(c, mid - 222 * u, ey + 54 * u, 330 * u, 1, clamp(0.96 + hush(1) - joy * 0.24), joy * 0.5 * Math.abs(Math.sin(s * 7)), PINK[0], true); flamingo(c, mid + 226 * u, ey + 58 * u, 316 * u, -1, clamp(0.9 + hush(3) - joy * 0.2), 0, PINK[2], true);
      c.fillStyle = '#6d4a3e'; c.beginPath(); c.moveTo(ex - 92 * u, ey + 62 * u); c.quadraticCurveTo(ex - 60 * u, ey + 6 * u, ex - 56 * u, ey - 4 * u); c.lineTo(ex + 56 * u, ey - 4 * u); c.quadraticCurveTo(ex + 60 * u, ey + 6 * u, ex + 92 * u, ey + 62 * u); c.fill(); oval(c, ex, ey - 4 * u, 57 * u, 13 * u, '#4d332c');
      // The egg: it rocks, it cracks, and somebody is standing in it.
      const rock = out ? 0 : Math.sin(s * (s > SHAKE ? 30 : 9)) * (s > SHAKE ? 0.13 : s > CRACK ? 0.07 : 0.035) * (s > CRACK || s % 1.6 < 0.7 ? 1 : 0), rise = out ? outExpo((s - OUT) / 0.45) : 0, tall = 47 * u;
      const egg = (top) => { c.beginPath(); const teeth = [[-35, -34], [-24, -44], [-14, -33], [-3, -45], [8, -34], [19, -45], [28, -35], [35, -38]].map(([x, y]) => [x * u, y * u]); if (top) { c.moveTo(...teeth[0]); c.bezierCurveTo(-30 * u, -104 * u, 30 * u, -104 * u, ...teeth[7]); for (const p of [...teeth].reverse()) c.lineTo(...p); } else { c.moveTo(...teeth[0]); for (const p of teeth) c.lineTo(...p); c.bezierCurveTo(38 * u, 12 * u, -38 * u, 12 * u, ...teeth[0]); } c.fill(); };
      c.save(); c.translate(ex, ey); c.rotate(rock);
      if (out) { chick(c, -8 * u, 20 * u - rise * tall * 0.72, 76 * u, 1, { hop: joy * Math.abs(Math.sin(s * 7)) * 7 * u, open: s > OUT + 0.5 ? Math.max(0, Math.sin(s * 11)) : 0, legs: false }); c.fillStyle = '#fff8ea'; egg(false); c.save(); c.translate(6 * u, (-rise * 62 - joy * Math.abs(Math.sin(s * 7)) * 7) * u); c.rotate(0.16 * rise); c.scale(lerp(1, 0.62, rise), lerp(1, 0.62, rise)); c.fillStyle = '#fffdf6'; egg(true); c.restore(); }
      else { c.fillStyle = '#fff8ea'; egg(false); egg(true); c.fillStyle = 'rgba(190,120,120,.16)'; c.beginPath(); c.ellipse(9 * u, -36 * u, 20 * u, 34 * u, 0, 0, 7); c.fill(); const k = clamp((s - CRACK) / 0.9), zig = [[-34, -36], [-24, -44], [-14, -33], [-3, -45], [8, -34], [19, -45], [28, -35], [34, -38]]; if (k > 0) line(c, zig.slice(0, 2 + Math.round(k * 6)).map(([x, y]) => [x * u, y * u]), '#6b4a45', 2.4 * u); }
      c.restore();
      // The small ones from the nests next door have the best places.
      [[-142, 38, 58], [-98, 54, 50], [132, 46, 54]].forEach(([x, y, k], i) => chick(c, mid + x * u, ey + y * u, k * u, x < 0 ? 1 : -1, { hop: (joy * Math.abs(Math.sin(s * 8 + i * 1.3)) * 16 + tense * Math.abs(Math.sin(s * 13 + i)) * 2) * u, open: joy * Math.max(0, Math.sin(s * 12 + i * 2)) }));
      if (out && !STILL) for (let i = 0; i < 46; i++) { const a = s - OUT - hash(i) * 0.9, y = -20 + a * (70 + hash(i, 2) * 80) * u; if (a > 0 && y < H) { c.save(); c.translate(hash(i, 3) * W + Math.sin(a * 2 + i) * 26 * u, y); c.rotate(Math.sin(a * 2.4 + i) * 1.1); oval(c, 0, 0, 9 * u, 3 * u, PINK[i % 4][i % 2]); c.restore(); } }
      const fade = Math.max(clamp((s - LEN + 0.35) / 0.35), 1 - clamp(s / 0.3)); if (!STILL && fade > 0) { c.fillStyle = `rgba(0,0,0,${fade})`; c.fillRect(0, 0, W, H); }
      set(says, SAYS.findLast(([from_]) => s >= from_)[1]);

      // The notch.
      if (STILL) return;
      if (answered >= 0 ? s - answered > 0.75 || s < answered : shutAt && s > shutAt) show(false);
      set(wait, answered < 0 && s > ASKS ? `0:0${Math.min(9, 3 + Math.floor(s))}` : '3 working'); notch.toggleAttribute('data-needs', answered < 0 && s > ASKS);
      mood(out && joy > 0 ? 'done done done' : `${answered < 0 && s > ASKS ? 'needsYou' : 'working'} working working`); faces.forEach((f, i) => { const hop = out ? (joy > 0.1 ? Math.abs(Math.sin(s * 9 + i)) * 6 : 0) : !i && answered < 0 && !open && s > ASKS ? Math.abs(Math.sin((s - ASKS) * 5)) * 4 : 0; f.style.transform = hop ? `translateY(${-hop.toFixed(1)}px)` : ''; });
      // Until you take over, somebody's pointer does it: up to the notch, on to the answer, and away.
      const play = !near && answered < 0, m = play && s > GO && s < PRESS + 1 && root.getBoundingClientRect(), at = (n, fx, fy) => { const r = n.getBoundingClientRect(); return [r.left - m.left + r.width * fx, r.top - m.top + r.height * fy]; };
      if (m) { const up = at(row, 0.3, 0.6), start = [up[0] + 210, up[1] + 330], v = ease((s - GO) / (OPEN - GO)); from = start.map((q, i) => lerp(q, up[i], v)); if (s > OPEN) { if (!open) show(true); const to = at(buttons[0], 0.55, 0.6), z = ease((s - OPEN - 0.65) / 0.5); from = up.map((q, i) => lerp(q, to[i], z)); if (s > PRESS) answer(0); } }
      const gone = answered >= 0 ? clamp((s - answered - 0.5) / 0.4) : 0; cur.style.opacity = from && !near && s > GO ? clamp((s - GO) * 5) * (1 - gone) : 0; if (from) cur.style.transform = `translate(${from[0].toFixed(1)}px, ${(from[1] + gone * 40).toFixed(1)}px)`;
    },
  };
  if (!STILL) show(false);
  return run(scene);
}
