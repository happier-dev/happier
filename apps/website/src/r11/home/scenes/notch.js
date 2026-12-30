// The last minute, a penalty, and an agent needs a word. A whole Mac with the match in full screen; the notch, as small as it is on a real
// one, only shows a face that has something to ask; it opens when you go there (as the app does: notchPresentation.ts), and is shut again
// before the kick. The match never waits. Even the faces in the notch watch the ball.
import { faceSVG } from '../../scenes/desktop/faces.js';
import { cursor, head } from '../../scenes/markup.js';
import { STILL, TAU, bitmap, clamp, ease, hash, lerp, run, set } from '../../scenes/scene.js';
import { box, disc, line, oval } from '../../scenes/software-factory/parts.js';

const BOTS = [['robot', 'daybreak'], ['squid', 'lagoon'], ['crab', 'orchid']], face = (i, mood, size) => faceSVG({ body: BOTS[i][0], colour: BOTS[i][1] }, size, mood);
const ANSWERS = [['Go live', 'It’s going live'], ['Not yet', 'It will wait']];
export const html = ({ id, more }) => `${head({ id, more, h2: 'Look up. Answer. Go&nbsp;on.', p: 'An agent that needs you waits at the top of your screen. One question, one press, and you’re back.' })}
  <div class="nt"><div class="nt__lid"><div class="nt__scr"><canvas aria-hidden="true"></canvas><p class="nt__bug" aria-hidden="true"><b>RED</b><i data-score>1 : 1</i><b>BLU</b><span>90:00</span></p>
    <div class="nt__is" data-open role="group" aria-label="Happier in the notch"><button type="button" class="nt__row" aria-expanded="true" aria-label="Open the notch"><span class="nt__faces" aria-hidden="true">${BOTS.map((_, i) => `<i>${face(i, i ? 'working' : 'needsYou', 20)}</i>`).join('')}</span><em>0:04</em></button>
      <div class="nt__ask"><p>${face(0, 'needsYou', 22)}<span>Deploy Bot · shop · studio-mac</span></p><div><b>Put the winter sale live?</b><span>${ANSWERS.map(([a]) => `<button type="button">${a}</button>`).join('')}</span></div></div></div></div></div>
    <div class="nt__base" aria-hidden="true"></div><i class="nt__cur" aria-hidden="true">${cursor()}</i></div>`;

const ASKS = 0.5, GO = 1, OPEN = 1.7, PRESS = 3, RUN = 3.9, KICK = 4.7, IN = 5.2, LEN = 10.4, BOARDS = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'github', 'linear'];

export function mount(el) {
  const canvas = el.querySelector('canvas'), root = el.querySelector('.nt'), notch = el.querySelector('.nt__is'), ask = notch.querySelector('b'), wait = notch.querySelector('em'), faces = [...notch.querySelectorAll('.nt__faces i')], row = notch.querySelector('.nt__row'), buttons = [...notch.querySelectorAll('.nt__ask button')], cur = el.querySelector('.nt__cur'), score = el.querySelector('[data-score]'), clock = el.querySelector('.nt__bug span');
  let W, H, u, marks = [], stand, answered = -1, near = false, open = true, shutAt = 0, from = null, moods = '', now = 0;
  const show = (on) => { if (on === open) return; open = on; shutAt = 0; notch.toggleAttribute('data-open', on); row.setAttribute('aria-expanded', String(on)); buttons.forEach((b) => { b.tabIndex = on ? 0 : -1; }); };
  const mood = (list) => { if (moods === list) return; moods = list; list.split(' ').forEach((m, i) => { faces[i].innerHTML = face(i, m, 20); }); };
  const fresh = () => { answered = -1; set(ask, 'Put the winter sale live?'); delete notch.dataset.said; };
  function answer(i) { if (answered >= 0) return; answered = now; notch.dataset.said = ''; set(ask, `✓ ${ANSWERS[i][1]}`); if (STILL) { now = IN + 0.8; show(false); scene.redraw(); } }
  buttons.forEach((b, i) => { b.onclick = () => answer(i); });
  root.onpointerenter = (e) => { near = e.pointerType === 'mouse'; }; root.onpointerleave = () => { near = false; };
  // Yours: it opens under the pointer or a press, and shuts when you leave.
  const mine = () => { if (answered < 0) show(true); }; notch.onpointerenter = (e) => { if (e.pointerType === 'mouse') mine(); }; notch.onpointerleave = (e) => { if (e.pointerType === 'mouse' && !STILL) shutAt = now + 0.35; }; row.onclick = () => { near = true; mine(); };

  /** A footballer about `s` tall, his feet at y. From behind he shows his number. */
  function player(c, x, y, s, shirt, { back = false, lean = 0, swing = 0, arms = [[-0.24, -0.42], [0.24, -0.42]], hair = '#3b2a20', skin = '#c98a5e', shorts = '#f6f3ec' } = {}) {
    c.save(); c.translate(x, y); c.rotate(lean); c.scale(s, s);
    for (const q of [-1, 1]) { const f = q * swing * 0.16; line(c, [[q * 0.06, -0.4], [q * 0.075 + f * 0.5, -0.2]], skin, 0.085); line(c, [[q * 0.075 + f * 0.5, -0.2], [q * 0.085 + f, -0.05]], shirt, 0.08); line(c, [[q * 0.085 + f, -0.02], [q * 0.085 + f + (back ? 0 : q * 0.03), -0.015]], '#1c1b22', 0.07); }
    box(c, -0.14, -0.48, 0.28, 0.15, shorts, 0.03); for (const [i, q] of [-1, 1].entries()) { line(c, [[q * 0.13, -0.72], [(q * 0.13 + arms[i][0]) / 2 + q * 0.04, (-0.72 + arms[i][1]) / 2], arms[i]], shirt, 0.075); disc(c, ...arms[i], 0.045, skin); }
    box(c, -0.155, -0.79, 0.31, 0.36, shirt, 0.07); if (back) { c.fillStyle = '#fff'; c.font = '700 .2px Inter, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.save(); c.scale(0.01, 0.01); c.font = '700 19px Inter, sans-serif'; c.fillText('10', 0, -61); c.restore(); }
    line(c, [[0, -0.8], [0, -0.83]], skin, 0.09); disc(c, 0, -0.905, 0.085, skin); c.fillStyle = hair; c.beginPath(); if (back) c.arc(0, -0.915, 0.093, 0, TAU); else c.arc(0, -0.925, 0.092, Math.PI, 0); c.fill(); if (!back) for (const q of [-1, 1]) disc(c, q * 0.032, -0.9, 0.011, '#1c1b22'); c.restore();
  }
  /** The stand, drawn once: rows of heads in two colours. It is drawn in three thirds that sway against each other. */
  function crowd() {
    stand = [0, 1, 2].map((part) => { const im = document.createElement('canvas'), c = im.getContext('2d'); im.width = canvas.width; im.height = canvas.height; const d = canvas.width / W; c.scale(d, d); const r = 6.4 * u; for (let row = 0; row < 15; row++) for (let i = 0; i < W / (r * 2.5) + 1; i++) { const n = row * 97 + i; if (n % 3 !== part) continue; const x = i * r * 2.5 + (row % 2) * r * 1.25, y = (14 + row * 15.5) * u, reds = hash(n, 1) < (x < W / 2 ? 0.86 : 0.12); box(c, x - r * 1.15, y + r * 0.5, r * 2.3, r * 2.4, reds ? ['#c8403a', '#a92f33', '#e8e2d6'][n % 3] : ['#3567b8', '#28509a', '#e8e2d6'][(n >> 1) % 3], r * 0.7); disc(c, x, y, r * 0.82, ['#e9bd98', '#c98a5e', '#8a5636', '#f0cba8'][(n * 7) % 4]); } return im; });
  }
  const scene = {
    el, canvas, still: 2.4, threshold: 0.4,
    async layout(w, h, phone, dpr) { W = w; H = h; u = Math.max(H, 1) / 560; /* never 0: the net and the boards are drawn in steps of it */ marks = await Promise.all(BOARDS.map((id) => bitmap(id, 40 * dpr, '#ffffff'))); crowd(); if (STILL) { now = answered >= 0 ? now : 2.4; show(answered < 0); } },
    frame(c, t, dt) {
      if (!STILL) { now += dt; if (now > LEN) { now = 0; if (answered >= 0) fresh(); from = null; } }
      const s = now, goal = s > IN, joy = clamp((s - IN) * 3) * clamp((LEN - 1 - s) * 1.5), floor = 290 * u, mid = W / 2;
      // The crowd holds its breath, and then it doesn't.
      c.fillStyle = '#17181f'; c.fillRect(0, 0, W, floor); stand.forEach((im, i) => c.drawImage(im, 0, Math.sin(t * (goal ? 13 : 1.5) + i * 2.1) * (goal ? 1.4 + joy * 6 : 1.4) * u - (goal ? joy * 5 * u : 0), W, H)); c.fillStyle = 'rgba(10,12,24,.46)'; c.fillRect(0, 0, W, floor);
      c.fillStyle = '#12131a'; c.fillRect(0, floor - 40 * u, W, 40 * u); const gap = 128 * u; for (let i = -1; i < W / gap + 1; i++) { const n = ((i % 7) + 7) % 7, x = mid + (i - Math.floor(W / gap / 2)) * gap; c.globalAlpha = 0.85; c.drawImage(marks[n], x - 11 * u, floor - 31 * u, 22 * u, 22 * u); c.globalAlpha = 1; }
      const grass = c.createLinearGradient(0, floor, 0, H); grass.addColorStop(0, '#3f9150'); grass.addColorStop(1, '#2f7a42'); c.fillStyle = grass; c.fillRect(0, floor, W, H - floor); c.fillStyle = 'rgba(255,255,255,.05)'; for (let i = 0; i < 4; i++) c.fillRect(0, floor + i * i * 26 * u + 16 * u, W, (12 + i * 14) * u);
      const white = 'rgba(255,255,255,.82)'; line(c, [[0, floor + 26 * u], [W, floor + 26 * u]], white, 2.4 * u); line(c, [[mid - 330 * u, floor + 26 * u], [mid - 470 * u, floor + 128 * u], [mid + 470 * u, floor + 128 * u], [mid + 330 * u, floor + 26 * u]], white, 3 * u); oval(c, mid, floor + 168 * u, 8 * u, 3 * u, white);
      // The goal, and its net when the ball is in it.
      const gl = mid - 190 * u, gr = mid + 190 * u, gt = floor - 118 * u, gb = floor + 26 * u, spot = [mid, floor + 166 * u], aim = [gr - 34 * u, gt + 30 * u], fly = clamp((s - KICK) / (IN - KICK)), bulge = goal ? Math.max(0, 1 - (s - IN) * 1.4) * 15 * u : 0; c.strokeStyle = 'rgba(255,255,255,.34)'; c.lineWidth = 1; c.beginPath(); for (let x = gl; x <= gr + 1; x += 19 * u) { c.moveTo(x, gt); c.quadraticCurveTo(x + (Math.abs(x - aim[0]) < 70 * u ? bulge : 0), lerp(gt, gb, 0.4), x, gb); } for (let y = gt; y < gb; y += 17 * u) { c.moveTo(gl, y); c.lineTo(gr, y - (Math.abs(y - aim[1]) < 40 * u ? bulge * 0.4 : 0)); } c.stroke();
      const dive = ease((s - KICK - 0.08) / 0.5), wob = Math.sin(t * 5) * (1 - dive); player(c, mid - dive * 118 * u + wob * 7 * u, gb - 2 * u - Math.sin(dive * Math.PI) * 26 * u, 118 * u, '#f2c53d', { lean: -dive * 1.35, shorts: '#2b2a3a', swing: wob * 0.4, arms: [[-0.3 + dive * 0.12, -0.62 - dive * 0.42 + wob * 0.05], [0.3 - dive * 0.12, -0.62 - dive * 0.42 - wob * 0.05]] }); line(c, [[gl, gb], [gl, gt], [gr, gt], [gr, gb]], '#ffffff', 6 * u);
      const bx = lerp(spot[0], aim[0], fly), by = lerp(spot[1] - 8 * u, aim[1], fly) - Math.sin(fly * Math.PI) * 26 * u + (goal ? ease((s - IN) / 0.7) * 100 * u : 0), br = lerp(11, 7, fly) * u; if (!goal) oval(c, bx, lerp(spot[1] + 2 * u, gb, fly), br, br * 0.3, 'rgba(0,0,0,.3)'); disc(c, bx, by, br, '#fff'); for (let i = 0; i < 3; i++) { const a = i * 2.1 + s * (fly > 0 && !goal ? 24 : 0); disc(c, bx + Math.cos(a) * br * 0.55, by + Math.sin(a) * br * 0.55, br * 0.24, '#23222c'); }
      // He steps back, looks, runs, and slides on his knees for as long as we let him.
      const step = ease((s - 0.2) / 1.4), dash = clamp((s - RUN) / (KICK - RUN)), off = goal ? ease((s - IN) / 2) : 0, px = mid - 34 * u - step * 92 * u * (1 - dash) - off * 150 * u, py = lerp(floor + 192 * u, H + 6 * u, step * (1 - dash)) + off * 40 * u, going = (s > RUN && s < KICK) || (s < 1.6 && s > 0.2); player(c, px, py - (goal ? Math.abs(Math.sin(s * 6)) * 20 * u * joy : 0), 206 * u, '#d23b37', { back: true, lean: dash > 0 && dash < 1 ? 0.12 : 0, swing: going ? Math.sin(s * 15) : s >= KICK && s < KICK + 0.35 ? 1.4 : 0.12, arms: goal ? [[-0.3, -1.08], [0.3, -1.08]] : [[-0.25, -0.42], [0.25, -0.42]] });
      if (goal && !STILL) for (let i = 0; i < 50; i++) { const a = s - IN - hash(i) * 0.6, y = -20 + a * (120 + hash(i, 2) * 130) * u; if (a > 0 && y < H) { c.save(); c.translate(hash(i, 3) * W + Math.sin(a * 3 + i) * 14 * u, y); c.rotate(a * 4 + i); c.fillStyle = i % 3 ? '#e0523f' : '#fffaf0'; c.fillRect(-4 * u, -2 * u, 8 * u, 5 * u); c.restore(); } }
      const fade = Math.max(clamp((s - LEN + 0.35) / 0.35), 1 - clamp(s / 0.3)); if (!STILL && fade > 0) { c.fillStyle = `rgba(0,0,0,${fade})`; c.fillRect(0, 0, W, H); }
      set(score, goal ? '2 : 1' : '1 : 1'); set(clock, `90:0${Math.min(9, Math.floor(s))}`); score.toggleAttribute('data-goal', goal);

      // The notch.
      if (STILL) return;
      if (answered >= 0 ? s - answered > 0.75 || s < answered : shutAt && s > shutAt) show(false);
      set(wait, answered < 0 && s > ASKS ? `0:0${Math.min(9, 3 + Math.floor(s))}` : '3 working'); notch.toggleAttribute('data-needs', answered < 0 && s > ASKS);
      mood(goal && joy > 0 ? 'done done done' : `${answered < 0 && s > ASKS ? 'needsYou' : 'working'} working working`); faces.forEach((f, i) => { const hop = goal ? (joy > 0.1 ? Math.abs(Math.sin(s * 9 + i)) * 6 : 0) : !i && answered < 0 && !open && s > ASKS ? Math.abs(Math.sin((s - ASKS) * 5)) * 4 : 0; f.style.transform = hop ? `translateY(${-hop.toFixed(1)}px)` : ''; });
      // Until you take over, somebody's pointer does it: up to the notch, on to the answer, and away.
      const play = !near && answered < 0, m = play && s > GO && s < PRESS + 1 && root.getBoundingClientRect(), at = (n, fx, fy) => { const r = n.getBoundingClientRect(); return [r.left - m.left + r.width * fx, r.top - m.top + r.height * fy]; };
      if (m) { const up = at(row, 0.3, 0.6), start = [up[0] + 210, up[1] + 330], v = ease((s - GO) / (OPEN - GO)); from = start.map((q, i) => lerp(q, up[i], v)); if (s > OPEN) { if (!open) show(true); const to = at(buttons[0], 0.55, 0.6), z = ease((s - OPEN - 0.65) / 0.5); from = up.map((q, i) => lerp(q, to[i], z)); if (s > PRESS) answer(0); } }
      const gone = answered >= 0 ? clamp((s - answered - 0.5) / 0.4) : 0; cur.style.opacity = from && !near && s > GO ? clamp((s - GO) * 5) * (1 - gone) : 0; if (from) cur.style.transform = `translate(${from[0].toFixed(1)}px, ${(from[1] + gone * 40).toFixed(1)}px)`;
    },
  };
  if (!STILL) show(false);
  return run(scene);
}
