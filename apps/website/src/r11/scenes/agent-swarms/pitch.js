// A football team in its positions, as wide as the screen. Every job on the pitch has the agent that plays it best, and the work is the
// ball. Press a player and send on another agent; the ball keeps rolling.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, lerp, press, run, set } from '../scene.js';
import { NAME } from './crowd.js';

/** x and y in hundredths of the pitch; the team plays to the right, and on a phone to the top. */
const TEAM = [
  { job: 'Final review', e: 'claude', x: 8, y: 50 }, { job: 'Security', e: 'codex', x: 21, y: 21 }, { job: 'Tests', e: 'antigravity', x: 21, y: 78 }, { job: 'Database', e: 'opencode', x: 32, y: 48 }, { job: 'Lead', e: 'claude', x: 49, y: 50 },
  { job: 'API', e: 'codex', x: 42, y: 17 }, { job: 'Phone app', e: 'cursor', x: 41, y: 83 }, { job: 'Checkout page', e: 'claude', x: 64, y: 26 }, { job: 'Browser checks', e: 'antigravity', x: 65, y: 77 }, { job: 'Texts', e: 'claude', x: 80, y: 20 }, { job: 'Builder', e: 'codex', x: 80, y: 60 },
];
const BENCH = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'grok'], WHERE = { claude: 'on your MacBook Pro', codex: 'on your Mac Studio', antigravity: 'in a cloud sandbox', opencode: 'on devbox', cursor: 'on your MacBook Pro', grok: 'on your server' };
/** The way of the ball, player to player, and then the goal. */
const WAY = [0, 3, 4, 5, 7, 4, 8, 2, 6, 8, 10, 9, 10], PASS = 0.78, KEEP = 0.5, LAP = WAY.length * (PASS + KEEP) + 2.6, STAR = 10;
const line = (i, e) => `<b>${TEAM[i].job}:</b> ${NAME[e]}, ${WHERE[e]}.`;

export const html = `<div class="sw-pi"><div class="sw-pi__v"><canvas aria-hidden="true"></canvas>${TEAM.map((p, i) => `<button type="button" class="sw-pi__p" style="--x:${p.x};--y:${p.y}" aria-pressed="${i === STAR}" aria-label="${p.job}: ${NAME[p.e]}. Choose another agent."><i>${mark(p.e)}</i><b>${p.job}</b></button>`).join('')}<p class="sw-pi__g" aria-hidden="true">Shipped</p></div>
  <div class="sw-pi__f"><p class="sw-say" role="status">${line(STAR, TEAM[STAR].e)}</p><div class="sw-pi__b" role="group" aria-label="Send on another agent">${BENCH.map((e) => `<button type="button" aria-pressed="${e === TEAM[STAR].e}">${mark(e)}<span>${NAME[e]}</span></button>`).join('')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-pi'), canvas = el.querySelector('canvas'), players = [...el.querySelectorAll('.sw-pi__p')], bench = [...el.querySelectorAll('.sw-pi__b button')], says = el.querySelector('.sw-say'), goal = el.querySelector('.sw-pi__g'), who = TEAM.map((p) => p.e), turn = TEAM.map(() => -9);
  let W, H, tall, spots = [], star = STAR, held = false, now = 0, swaps = 0, net, drift = 0, calm = false;
  const tell = () => { const text = line(star, who[star]); if (says.innerHTML !== text) says.innerHTML = text; press(players, star); press(bench, BENCH.indexOf(who[star])); };
  function send(i, e) { if (who[i] === e) return; who[i] = e; turn[i] = now; players[i].setAttribute('aria-label', `${TEAM[i].job}: ${NAME[e]}. Choose another agent.`); const face = players[i].firstElementChild; if (STILL) face.innerHTML = mark(e); else setTimeout(() => { face.innerHTML = mark(who[i]); }, 170); }
  players.forEach((p, i) => { p.onclick = () => { held = true; star = i; tell(); }; }); bench.forEach((b, k) => { b.onclick = () => { held = true; send(star, BENCH[k]); tell(); }; });
  // The team stands still while your pointer is on the pitch.
  const pitch = canvas.parentElement; pitch.onpointerenter = () => { calm = true; }; pitch.onpointerleave = () => { calm = false; };
  const scene = { el, canvas, still: 3, threshold: 0.3,
    layout(w, h, phone) { W = w; H = h; tall = phone; spots = TEAM.map((p) => (tall ? [clamp(p.y / 100, 0.15, 0.85) * W, (1 - p.x / 100) * (H - 70) + 26] : [clamp(p.x / 100 * W, 74, W - 90), p.y / 100 * H - 8])); net = tall ? [W * 0.5, 16] : [W - 30, H * 0.46]; },
    frame(c, t, dt) {
      now = t; if (!calm) drift += dt; const flip = (x, y, w, h) => (tall ? [y * W / H, H - (x + w) * H / W, h * W / H, w * H / W] : [x, y, w, h]), box = (x, y, w, h) => c.strokeRect(...flip(x, y, w, h));
      for (let i = 0, n = 14; i < n; i++) { c.fillStyle = i % 2 ? '#2f7d4d' : '#2a7346'; if (tall) c.fillRect(0, i * H / n, W, H / n + 1); else c.fillRect(i * W / n, 0, W / n + 1, H); }
      c.strokeStyle = 'rgba(255,255,255,.5)'; c.lineWidth = 2; box(W * 0.5, 10, 0, H - 20); box(-10, 10, W - 20, H - 20); c.beginPath(); c.arc(W / 2, H / 2, tall ? 58 : 84, 0, TAU); c.stroke(); box(-10, H * 0.24, W * 0.12, H * 0.52); box(W * 0.885 - 30, H * 0.24, W * 0.115, H * 0.52);
      const [nx, ny, nw, nh] = flip(W - 30, H * 0.36, 24, H * 0.2); c.fillStyle = 'rgba(255,255,255,.16)'; c.fillRect(nx, ny, nw, nh); c.strokeStyle = 'rgba(255,255,255,.3)'; c.lineWidth = 1; c.beginPath(); for (let i = 0; i <= nw; i += 6) { c.moveTo(nx + i, ny); c.lineTo(nx + i, ny + nh); } for (let i = 0; i <= nh; i += 6) { c.moveTo(nx, ny + i); c.lineTo(nx + nw, ny + i); } c.stroke();
      // Everybody shifts a little with the ball, as a team does.
      const lap = t % LAP, leg = Math.min(WAY.length, Math.floor(lap / (PASS + KEEP))), u = lap - leg * (PASS + KEEP), here = spots.map(([x, y], i) => [x + Math.sin(drift * 0.7 + i * 2.1) * (tall ? 5 : 11), y + Math.cos(drift * 0.55 + i * 1.3) * (tall ? 4 : 7)]), foot = (i) => (i >= WAY.length ? net : [here[WAY[i]][0] + (tall ? 24 : 34), here[WAY[i]][1] + (tall ? 10 : 12)]);
      const a = foot(leg), b = foot(leg + 1), k = leg >= WAY.length ? 0 : clamp((u - KEEP) / PASS), x = lerp(a[0], b[0], ease(k)), y = lerp(a[1], b[1], ease(k)) - Math.sin(k * Math.PI) * (leg % 3 === 1 ? 34 : 8), roll = (t * 5) % TAU;
      if (k > 0) { c.strokeStyle = 'rgba(255,255,255,.4)'; c.lineWidth = 3; c.setLineDash([2, 9]); c.lineCap = 'round'; c.beginPath(); c.moveTo(...a); c.lineTo(lerp(a[0], b[0], ease(k)), lerp(a[1], b[1], ease(k))); c.stroke(); c.setLineDash([]); }
      players.forEach((p, i) => { const s = clamp((t - turn[i]) / 0.36), wide = STILL || s >= 1 ? 1 : Math.abs(Math.cos(s * Math.PI)); p.style.transform = `translate(${here[i][0].toFixed(1)}px, ${here[i][1].toFixed(1)}px) translate(-50%, -26px)`; p.firstElementChild.style.transform = wide === 1 ? '' : `scaleX(${wide.toFixed(2)})`; p.toggleAttribute('data-ball', leg < WAY.length && WAY[leg] === i && k < 0.3); });
      c.fillStyle = 'rgba(0,0,0,.28)'; c.beginPath(); c.ellipse(x + 2, lerp(a[1], b[1], ease(k)) + 9, 9, 3.5, 0, 0, TAU); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(x, y, 9, 0, TAU); c.fill(); c.fillStyle = '#20242b'; for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(x + Math.cos(roll + i * 2.1) * 5, y + Math.sin(roll + i * 2.1) * 5, 2.1, 0, TAU); c.fill(); }
      const scored = leg >= WAY.length ? ease(u / 0.3) * clamp((2.4 - u) / 0.4) : 0; goal.style.opacity = scored.toFixed(2);
      if (!held && !STILL && Math.floor((t + 1.5) / 5) > swaps) { swaps += 1; const i = [10, 5, 8, 3, 7, 2][swaps % 6]; star = i; send(i, BENCH[(BENCH.indexOf(who[i]) + 1 + (swaps % 3)) % BENCH.length]); tell(); }
    } };
  set(goal, 'Shipped'); return run(scene);
}
