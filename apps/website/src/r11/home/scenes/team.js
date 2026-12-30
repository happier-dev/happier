// The big striped cloth from the kindergarten. Your team and agents of every maker hold it together: one lifts, everybody feels it, and the
// ball flies on. Pull at it, and the wave starts with you. The cloth is the running session, the ball is what you are working on.
import { head } from '../../scenes/markup.js';
import { STILL, TAU, clamp, ease, isDark, rgb, run } from '../../scenes/scene.js';
import { arm, arms, at, figure, isAgent, stage } from './crew/parts.js';

/** Who holds the far edge, from the middle outwards; the five in the middle are the ones a phone sees. */
const CREW = [[-292, 'jonas'], [-146, 'claude'], [0, 'maya'], [146, 'codex'], [292, 'priya'], [-438, 'cursor'], [438, 'antigravity'], [-584, 'jules'], [584, 'sam'], [-730, 'copilot'], [730, 'gemini'], [-868, 'ben'], [868, 'ana'], [-985, 'qwen'], [985, 'opencode']];
const NAMES = { claude: 'Claude', codex: 'Codex', maya: 'Maya', jonas: 'Jonas', priya: 'Priya' };
const TALK = [['jonas', 'Can we launch the new pricing today?'], ['claude', 'Almost. The page is ready, but the emails aren’t.'], ['maya', '<b>@Codex</b> write the emails. <b>@Claude</b> check the page on a phone.'], ['codex', 'Three emails drafted. Who approves?'], ['priya', 'They read well. Approved.']];
const xOf = (who) => CREW.find(([, id]) => id === who)[0];

/** The cloth: a circle that lies flat, seen from a little above. Its far edge is where the hands are, its near edge is in yours. */
const H = 612, RX = 1160, RY = 262, CY = 540, GORES = 28, FINE = 2, RINGS = 10, SKY = 190, far = (x) => CY - RY * Math.sqrt(Math.max(0, 1 - (x / RX) ** 2));
const HILLS = '<path d="M-1000 250Q-760 120-470 214T80 186 620 210t380-40v470H-1000z" fill="var(--hill)"/><path d="M-1000 330Q-600 236-180 292T640 270t360 20v350H-1000z" fill="var(--grass)"/>';
const tree = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})"><rect x="-5" y="-40" width="10" height="44" fill="var(--trunk)"/><circle cy="-70" r="40" fill="var(--leaf)"/><circle cx="-26" cy="-50" r="26" fill="var(--leaf)"/><circle cx="27" cy="-48" r="24" fill="var(--leaf)"/></g>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Everybody pulls together.<br>Agents,&nbsp;too.', p: 'Share a running session and send your team the link. They see the same work live, write to the same agents, and pick up where somebody else left off.' })}
  ${stage('pch', H, `${HILLS}${tree(-820, 216, 1.1)}${tree(-690, 222, 0.7)}${tree(700, 218, 0.9)}${tree(860, 208, 1.3)}${CREW.map(([x, who]) => `<g class="pch__p" transform="translate(${x} ${(far(x) + 74).toFixed(1)})">${figure(who)}</g>`).join('')}`,
    `<canvas class="pch__c" aria-hidden="true"></canvas><ol>${TALK.map(([who, text], i) => `<li class="pch__b${i ? '' : ' is-on'}" style="${at(xOf(who), 78)};--tail:${isAgent(who) ? 62 : 16}"><b>${NAMES[who]}</b>${text}</li>`).join('')}</ol>`)}
  <p class="pch__do"><button type="button">Pull</button></p>`;

const CLOTH = ['#ee6c4d', '#fff1d6', '#f5b83d', '#fff1d6'];
export function mount(el) {
  const box = el.querySelector('.pch'), canvas = el.querySelector('canvas'), button = el.querySelector('.pch__do button'), said = [...el.querySelectorAll('.pch__b')];
  const crew = CREW.map(([x, who], i) => { const y = far(x); return { x, y, who, node: el.querySelectorAll('.pch__p')[i], a: Math.atan2((y - CY) / RY, x / RX), ...arms(who), up: 0, base: y + 74 }; });
  const waves = [], patches = Array.from({ length: GORES * FINE }, (_, i) => i).sort((a, b) => Math.sin(((a + 0.5) / GORES / FINE) * TAU) - Math.sin(((b + 0.5) / GORES / FINE) * TAU));
  let W, U, now = 0, talk = 0, talked = 0, quietly = 0, mine = -9;
  /** The ball: from one place on the cloth to the next, u from 0 to 1. Places are [across, depth] on a circle of radius 1. */
  const ball = { from: [0.1, -0.35], to: [-0.13, -0.5], at: -0.45, last: 1.25, high: 250, x: 0, y: 0, z: 0, turn: 0 };
  const wave = (px, py, size) => { waves.push([px, py, now, size]); if (waves.length > 7) waves.shift(); };
  const hops = [[-0.25, -0.42], [0.16, -0.5], [0, -0.28], [0.25, -0.46], [-0.1, -0.5], [0.4, -0.3], [-0.42, -0.34], [0.08, -0.4]]; let hop = 0;
  const throwTo = (to, high, last) => { ball.from = [ball.x, ball.y]; ball.to = to; ball.at = now; ball.high = high; ball.last = last; };

  function high(x, y) {
    const r = Math.hypot(x, y); let h = (1 - r * r) * (26 + 16 * Math.sin(now * 1.9));
    for (const [px, py, t0, size] of waves) { const age = now - t0; if (age > 2.4) continue; const d = Math.hypot(x - px, (y - py) * 0.62) - age * 1.05; h += size * Math.exp(-d * d * 26) * (1 - age / 2.4) - size * 0.4 * Math.exp(-((d + 0.24) ** 2) * 26) * (1 - age / 2.4) * ease(age * 4); }
    const dent = Math.hypot(x - ball.x, (y - ball.y) * 0.62); return h - Math.exp(-dent * dent * 60) * 34 * clamp(1 - ball.z / 46);
  }
  const spot = (r, a) => { const x = r * Math.cos(a), y = r * Math.sin(a), h = high(x, y); return [x * RX, CY + y * RY - h, h]; };

  /** Four colours, each from shade to light in 24 steps: one fill a patch, and no seams. */
  let tones = null;
  const mixed = () => CLOTH.map((hex) => { const base = rgb(hex).map((v) => (isDark() ? v * 0.86 : v)); return Array.from({ length: 25 }, (_, i) => { const k = (i - 12) / 12, to = k > 0 ? [255, 255, 250] : [92, 24, 62]; return `rgb(${base.map((v, n) => Math.round(v + (to[n] - v) * Math.abs(k) * (k > 0 ? 0.4 : 0.46))).join()})`; }); });
  function cloth(c) {
    const all = GORES * FINE, edge = Array.from({ length: all + 1 }, (_, i) => Array.from({ length: RINGS + 1 }, (_, k) => spot(k / RINGS, (i / all) * TAU))); c.lineWidth = 1.4 / U; c.lineJoin = 'round';
    for (const g of patches) {
      const a = edge[g], b = edge[g + 1], up = Math.sin(((g + 0.5) / all) * TAU) < 0;
      for (let n = 0; n < RINGS; n++) {
        const k = up ? RINGS - 1 - n : n, [p, q, r, s] = [a[k], a[k + 1], b[k + 1], b[k]];
        if (Math.min(p[1], q[1], r[1], s[1]) > H + 4 || Math.min(p[0], q[0], r[0], s[0]) > W / U / 2 || Math.max(p[0], q[0], r[0], s[0]) < -W / U / 2) continue; // outside the picture
        // Light from the left: what rises towards it is bright, what falls away lies in shade.
        const slope = ((q[2] + r[2] - p[2] - s[2]) * (up ? -0.8 : 0.8) + (r[2] + s[2] - p[2] - q[2]) * 1.6) * (RINGS / 12);
        c.beginPath(); c.moveTo(p[0], p[1]); c.lineTo(q[0], q[1]); c.lineTo(r[0], r[1]); c.lineTo(s[0], s[1]); c.closePath();
        c.fillStyle = c.strokeStyle = tones[Math.floor(g / FINE) % 4][12 + Math.round(clamp(slope / 46, -1, 1) * 12)]; c.fill(); c.stroke();
      }
    }
  }
  const stroke = (c, d, w, colour) => { c.strokeStyle = colour; c.lineWidth = w; c.lineCap = 'round'; c.stroke(new Path2D(d)); };
  const dot = (c, x, y, r, colour) => { c.fillStyle = colour; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };

  const scene = {
    el: box, canvas, still: 1.1, threshold: 0.15,
    layout(w) { W = w; tones = mixed(); U = parseFloat(getComputedStyle(box.querySelector('svg')).width) / 2000; },
    frame(c, t, dt) {
      now = t; c.save(); c.translate(W / 2, SKY * U); c.scale(U, U);
      const u = (t - ball.at) / ball.last;
      if (u >= 1) { // It lands, sinks in, and whoever stands nearest sends it on.
        const [x, y] = ball.to; ball.x = x; ball.y = y; const near = crew.reduce((a, b) => (Math.abs(b.x / RX - x) < Math.abs(a.x / RX - x) ? b : a));
        wave(Math.cos(near.a), Math.sin(near.a), 66); near.lift = t; hop = (hop + 1) % hops.length; throwTo(hops[hop], 170 + (hop % 3) * 46, 1.25);
      }
      const k = clamp((t - ball.at) / ball.last); ball.x = ball.from[0] + (ball.to[0] - ball.from[0]) * k; ball.y = ball.from[1] + (ball.to[1] - ball.from[1]) * k; ball.z = 4 * k * (1 - k) * ball.high; ball.turn += dt * (ball.to[0] > ball.from[0] ? 3.4 : -3.4);
      cloth(c);
      for (const p of crew) {
        const h = high(Math.cos(p.a), Math.sin(p.a)), raise = p.lift === undefined ? 0 : Math.sin(clamp((t - p.lift) / 0.5) * Math.PI); p.up = h * 0.86 + raise * 14; p.node.setAttribute('transform', `translate(${p.x} ${(p.base - p.up).toFixed(1)})`);
        const s = p.base - p.up + p.dy; for (const side of [-1, 1]) { const hx = p.x + side * 40, hy = far(hx) - h - raise * 16; stroke(c, arm(p.x + side * p.dx, s, hx, hy, p.long, side), p.w, p.sleeve); dot(c, hx, hy, p.w * 0.52, p.hand); }
      }
      // The ball and its shadow.
      const bx = ball.x * RX, ground = CY + ball.y * RY - high(ball.x, ball.y), by = ground - 40 - ball.z, thin = clamp(1 - ball.z / 420, 0.35, 1);
      c.fillStyle = `rgba(50,14,34,${(0.26 * thin).toFixed(2)})`; c.beginPath(); c.ellipse(bx, ground - 2, 46 * thin, 13 * thin, 0, 0, TAU); c.fill();
      c.save(); c.translate(bx, by); c.rotate(ball.turn); dot(c, 0, 0, 42, '#fffaf0'); for (let i = 0; i < 3; i++) { c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, 42, (i / 3) * TAU, (i / 3 + 1 / 6) * TAU); c.fillStyle = '#3c7fd0'; c.fill(); } dot(c, 0, 0, 9, '#fffaf0'); c.restore();
      c.fillStyle = 'rgba(255,255,255,.4)'; c.beginPath(); c.ellipse(bx - 14, by - 20, 13, 8, -0.6, 0, TAU); c.fill();
      // You.
      const mineUp = high(0, 0.99) * 0.3 + 44 * Math.sin(clamp((t - mine) / 0.6) * Math.PI); for (const side of [-1, 1]) { const x = side * 196, y = H - 34 - mineUp; stroke(c, `M${x + side * 46} ${H + 60}Q${x + side * 34} ${y + 50} ${x} ${y}`, 34, '#2f8f8a'); dot(c, x, y, 18, '#d99a6c'); }
      c.restore();
      if (!STILL && t - talked > 2.7) { talked = t; talk = (talk + 1) % TALK.length; } if (quietly !== talk) { quietly = talk; said.forEach((b, i) => b.classList.toggle('is-on', i === talk)); }
    },
  };
  function pull(x = 0) {
    mine = now; wave(clamp(x, -0.9, 0.9), 0.95, 150); throwTo(hops[(hop + 3) % hops.length], 340, 1.6);
    if (STILL) { talk = (talk + 1) % TALK.length; scene.redraw(); }
  }
  button.addEventListener('click', () => pull());
  canvas.addEventListener('pointerdown', (e) => { const r = canvas.getBoundingClientRect(); pull((e.clientX - r.left - r.width / 2) / U / RX); });
  return run(scene);
}
