// A tiled wall with a paper roll for every plan, as wide as the screen. Agents pull at them. Everybody knows this feeling: you see at once
// which one is nearly gone, it says so while there is still some left, and at the reset a new roll goes on. Press a roll to pull at it.
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, disc, line, logos, oval, patience, plate, put, robot, sayHTML, signs, speak } from '../providers/parts.js';

const PLANS = [
  { id: 'claude', name: 'Claude Max', by: 'claude', left: 36, at: 'Thu 09:00', rank: 1 }, { id: 'codex', name: 'ChatGPT Pro', by: 'codex', left: 69, at: 'Sat 15:20', rank: 0 }, { id: 'cursor', name: 'Cursor', by: 'cursor', left: 9, at: 'Tue 18:00', rank: 2 }, { id: 'antigravity', name: 'Antigravity', by: 'antigravity', left: 62, at: 'Wed 00:00', rank: 3 },
  { id: 'grok', name: 'Grok', by: 'grok', left: 81, at: 'Fri 12:00', rank: 4 }, { id: 'kimi', name: 'Kimi Code', by: 'opencode', left: 48, at: 'Mon 09:00', rank: 5 }, { id: 'muse', name: 'Muse', by: 'opencode', left: 90, at: 'Sun 00:00', rank: 6 },
];
const LOW = 15, tell = (p, v, fresh) => (fresh ? `<b>${p.name} is full again.</b> It reset at ${p.at}.` : v <= LOW ? `<b>Careful, ${p.name} is nearly gone.</b> At this pace it runs out before ${p.at}.` : `<b>${p.name} has enough.</b> It resets at ${p.at}.`), ALL = PLANS.flatMap((p) => [tell(p, 9), tell(p, 50), tell(p, 0, true)]);
export const html = `<div class="us-r"><canvas aria-hidden="true"></canvas><div role="group" aria-label="What is left of every plan">${PLANS.map((p) => `<button type="button"${p.left <= LOW ? ' data-low' : ''}><b>${p.name}</b><span><i>${p.left}%</i> left</span></button>`).join('')}</div>${sayHTML(ALL, 6, 'mp-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.us-r'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], nums = keys.map((b) => b.querySelector('i')), text = el.querySelector('p span'), quiet = patience(6);
  let W, H, k, small, back, faces, badges, seen = [], floor, next = 0.2, turn = 0;
  const rolls = PLANS.map((p, i) => ({ ...p, i, v: p.left, goal: p.left, out: 0, pull: 0, fresh: 9, pile: 0 }));
  /** Somebody pulls: that much of the plan is used. An empty one waits for its reset. */
  const tug = (r, by) => { if (r.goal <= 0 || r.fresh < 1) return; r.goal = Math.max(0, r.goal - by); r.pull = 1; if (STILL) { r.v = r.goal || 100; r.goal = r.v; } speak(text, tell(r, r.goal)); };
  keys.forEach((b, i) => { b.onclick = () => { quiet.wait(text); tug(rolls[i], 14); scene.redraw(); }; });
  function build(c) {
    const night = isDark(); box(c, 0, 0, W, H, night ? '#1d5f66' : '#a6dbd8'); const q = 58 * k; for (let y = 0, r = 0; y < floor; y += q, r++) for (let x = r % 2 ? -q : 0; x < W; x += q * 2) box(c, x + 2, y + 2, q * 2 - 4, q - 4, night ? ['#20666d', '#22696f', '#1f6269'][Math.floor(hash(x, r) * 3)] : ['#b2e2df', '#aadedb', '#b9e6e3'][Math.floor(hash(x, r) * 3)], 4);
    box(c, 0, floor - 14 * k, W, 14 * k, night ? '#2f7f86' : '#d9f2f0'); const s = 38 * k; for (let y = floor, r = 0; y < H; y += s, r++) for (let x = 0, i = 0; x < W; x += s, i++) box(c, x, y, s, s, (i + r) % 2 ? (night ? '#123f45' : '#5fa9ac') : (night ? '#e2efe9' : '#f7fcfa'));
  }
  const scene = {
    el, canvas, still: 2, threshold: 0.15,
    async layout(w, h, phone, dpr) {
      W = w; H = h; small = w < 820; k = small ? 0.8 : clamp(W / 1700, 0.82, 1.02); floor = H - 44 * k; [faces, badges] = await Promise.all([logos(48 * dpr), signs(PLANS.map((p) => p.id), 60 * dpr, '#1d2140')]);
      const n = small ? 3 : PLANS.length, span = Math.min(W, 1840); seen = rolls.filter((r) => r.rank < n); seen.forEach((r, i) => { r.x = (W - span) / 2 + ((i + 0.5) / n) * span; }); back = plate(W, H, dpr, build);
      keys.forEach((b, i) => { const r = rolls[i], on = seen.includes(r); b.hidden = !on; if (on) Object.assign(b.style, { left: `${r.x - 66 * k}px`, width: `${132 * k}px`, top: `${10 * k}px`, height: `${270 * k}px` }); });
    },
    frame(c, t, dt) {
      const calm = quiet.over(dt); next -= dt; if (!STILL && calm && next < 0) { const open = seen.filter((r) => r.goal > 0); const low = open.filter((r) => r.goal <= 22), r = low.length && turn % 2 === 0 ? low[0] : open[Math.floor(hash(turn, 8) * open.length)]; turn++; if (r) tug(r, r.goal <= LOW ? r.goal : 11 + hash(turn, 3) * 9); next = 1.5; }
      c.drawImage(back, 0, 0, W, H);
      seen.forEach((r) => {
        const was = r.v; r.fresh += dt; r.pull = Math.max(0, r.pull - dt * 1.1); r.v = Math.max(r.goal, r.v - dt * 16); if (r.v < was) { r.out += (was - r.v) * 11; r.pile = Math.min(1, r.pile + (was - r.v) * 0.022); }
        if (r.v <= 0.2 && r.goal <= 0) { r.wait = (r.wait || 0) + dt; if (r.wait > 1.3) { r.wait = 0; r.v = r.goal = 100; r.fresh = 0; r.pile = 0; speak(text, tell(r, 100, true)); } }
        const n = String(Math.round(r.v)); if (nums[r.i].dataset.n !== n) { nums[r.i].dataset.n = n; nums[r.i].textContent = `${n}%`; keys[r.i].toggleAttribute('data-low', r.v <= LOW); }
        const x = r.x, y = 142 * k, w = 92 * k, pop = r.fresh < 0.6 ? ease(r.fresh / 0.4) * (1 + 0.16 * Math.sin(clamp(r.fresh / 0.6) * Math.PI)) : 1, rad = lerp(15, 54, clamp(r.v / 100) ** 0.7) * k * pop, face = rad * 0.34, tremble = r.v <= LOW && r.v > 0 ? Math.sin(t * 34) * 0.9 : 0, ry = y + tremble;
        // The holder: a chrome bar out of the wall, and the cardboard core on it.
        for (const d of [-1, 1]) { box(c, x + d * 62 * k - 5 * k, y - 54 * k, 10 * k, 60 * k, '#c5d2d8', 5 * k); disc(c, x + d * 62 * k, y - 54 * k, 11 * k, '#e6eef1'); disc(c, x + d * 62 * k, y - 54 * k, 5 * k, '#a9bac3'); } line(c, [[x - 62 * k, y], [x + 62 * k, y]], '#dfe8ec', 9 * k);
        box(c, x - w / 2 - 3 * k, ry - 12 * k, w + 6 * k, 24 * k, '#b98a5a', 6 * k); c.fillStyle = 'rgba(80,50,20,.25)'; for (let i = 0; i < 5; i++) c.fillRect(x - w / 2 + i * 20 * k, ry - 12 * k, 3 * k, 24 * k);
        const by = small ? floor + 24 * k : floor + 22 * k, hands = by - 92 * k + r.pull * 24 * k;
        if (r.v > 0.4) {
          // The roll from the front and a little from the side: you look into its end, with the core in the middle.
          oval(c, x - w / 2, ry, face, rad, '#f4f0e6'); box(c, x - w / 2, ry - rad, w, rad * 2, '#fffdf8'); c.fillStyle = 'rgba(60,90,100,.09)'; c.fillRect(x - w / 2, ry + rad * 0.3, w, rad * 0.7); c.fillStyle = 'rgba(60,90,100,.1)'; c.fillRect(x - w / 2, ry + rad * 0.72, w, rad * 0.28);
          // The paper hangs down to whoever pulls; its lines run with it.
          const top = ry + rad * 0.55, end = hands + 6 * k, sway = Math.sin(t * 1.2 + r.i) * 5 * k; c.fillStyle = '#fffdf8'; c.beginPath(); c.moveTo(x - w / 2, top); c.lineTo(x + w / 2, top); c.quadraticCurveTo(x + w / 2 + sway, (top + end) / 2, x + w * 0.36, end); c.lineTo(x - w * 0.36, end); c.quadraticCurveTo(x - w / 2 + sway, (top + end) / 2, x - w / 2, top); c.fill(); c.fillStyle = 'rgba(60,90,100,.16)'; c.fillRect(x - w / 2 + 2, ry + rad, w - 4, 6 * k);
          c.save(); c.clip(); c.strokeStyle = '#c9d5d6'; c.lineWidth = 1.6; c.setLineDash([5, 4]); for (let q = top + (r.out * k) % (44 * k); q < end; q += 44 * k) { c.beginPath(); c.moveTo(x - w, q); c.lineTo(x + w, q); c.stroke(); } c.setLineDash([]); c.restore(); oval(c, x + w / 2, ry, face, rad, '#ece6d8'); for (const q of [0.82, 0.64]) if (rad * q > 17 * k) { c.strokeStyle = 'rgba(120,110,90,.26)'; c.lineWidth = 1.6; c.beginPath(); c.ellipse(x + w / 2, ry, face * q, rad * q, 0, 0, 7); c.stroke(); } oval(c, x + w / 2, ry, 5 * k, 13 * k, '#b98a5a'); oval(c, x + w / 2 + 1, ry, 3 * k, 9 * k, '#5a3a1e'); line(c, [[x + w / 2, ry], [x + 62 * k, ry]], '#dfe8ec', 9 * k);
        }
        robot(c, r.by, x, by, 112 * k, faces, { lean: r.v <= 0.4 ? Math.sin(t * 9) * 0.03 : 0, arms: r.v > 0.4 ? [[x - 32 * k, hands], [x + 32 * k, hands]] : [[x - 54 * k, by - 104 * k], [x + 54 * k, by - 104 * k]] });
        // What was used lies at their feet, folded like a tongue.
        const folds = Math.round(r.pile * 6); for (let i = 0; i < folds; i++) box(c, x - (40 - (i % 2) * 6) * k + (i % 2 ? 5 : 0) * k, by + 4 * k - i * 5 * k, 80 * k, 7 * k, i % 2 ? '#e6eeee' : '#fffdf8', 3);
        if (rad > 24 * k) put(c, badges[r.id], x - 2 * k, ry - rad * 0.16, Math.min(32 * k, rad * 0.95));
        if (r.fresh < 1.1 && r.fresh > 0.3) { const f = (r.fresh - 0.3) / 0.8; c.strokeStyle = `rgba(255,216,115,${1 - f})`; c.lineWidth = 4 * k; for (let a = 0; a < 8; a++) { const q = (a / 8) * Math.PI * 2; c.beginPath(); c.moveTo(x + Math.cos(q) * (66 + f * 20) * k, y + Math.sin(q) * (58 + f * 20) * k); c.lineTo(x + Math.cos(q) * (78 + f * 34) * k, y + Math.sin(q) * (70 + f * 34) * k); c.stroke(); } }
      });
    },
  };
  return run(scene);
}
