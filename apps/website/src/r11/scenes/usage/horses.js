// Changing horses at full gallop. Every horse is an account with its own plan, the rider is the agent, and the turn is the ride. When the horse
// under it is down to 15%, the rider is already in the air. Choose whose horses, and how the next one is picked, or press a horse.
import { STILL, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, disc, keysHTML, line, logos, oval, patience, poly, robot, sayHTML, speak } from '../providers/parts.js';

const EARLY = 15;
export const STABLES = [
  { by: 'claude', name: 'Claude pool', when: 'in the middle of the turn', horses: [{ name: 'Max 20×', of: 'resets Thu 09:00', left: 36, soon: 1 }, { name: 'Claude Pro', of: 'ends in 2 days', left: 74, soon: 0 }, { name: 'Claude Team', of: 'resets Fri 09:00', left: 8, soon: 2 }] },
  { by: 'codex', name: 'Codex pool', when: 'in the middle of the turn', horses: [{ name: 'ChatGPT Plus', of: 'credits, resets in 47 min', left: 0, soon: 0 }, { name: 'ChatGPT Pro', of: 'resets Sat 15:20', left: 69, soon: 1 }, { name: 'ChatGPT Business', of: 'resets Mon 09:00', left: 90, soon: 2 }] },
  { by: 'antigravity', name: 'Antigravity pool', when: 'between two turns', horses: [{ name: 'Work Pro', of: 'resets Wed 00:00', left: 62, soon: 1 }, { name: 'Personal Pro', of: 'resets Sun 00:00', left: 86, soon: 3 }, { name: 'Team Backup', of: 'resets Thu 00:00', left: 9, soon: 2 }] },
];
export const WAYS = [['Expiring first', (a, b) => a.soon - b.soon], ['Least limited', (a, b) => b.left - a.left], ['In order', () => 0]];
/** Who carries the rider next: the best of those with more than 15% left. */
export const pick = (horses, way, but) => horses.map((h, i) => ({ ...h, i })).filter((h) => h.i !== but && h.left > EARLY).sort((a, b) => WAYS[way][1](a, b) || a.i - b.i)[0]?.i ?? -1;
const LINE = { ride: (h) => `<b>Riding on ${h.name}.</b> Happier watches every limit.`, hop: (h, to, st) => `<b>${h.name} is down to ${EARLY}%.</b> The ride goes on with ${to.name}, ${st.when}.`, tired: (h) => `<b>${h.name} is resting.</b> It has to wait for its reset.`, out: () => '<b>All of them are out.</b> A session set to wait goes on at the reset.' };
const ALL = STABLES.flatMap((st) => st.horses.flatMap((h, i) => [LINE.ride(h), LINE.hop(h, st.horses[(i + 1) % 3], st), LINE.tired(h)])).concat(LINE.out());
export const html = `<div class="us-h"><canvas aria-hidden="true"></canvas><div class="us-h__n" role="group" aria-label="Accounts in this pool">${STABLES[0].horses.map((h) => `<button type="button"><b>${h.name}</b><span><i>${h.left}%</i> left</span><small>${h.of}</small></button>`).join('')}</div>
  <div class="us-h__k">${keysHTML('Pool', STABLES.map((s) => s.name), 0, 'us-keys')}${keysHTML('How the next account is picked', WAYS.map((w) => w[0]), 0, 'us-keys')}</div>${sayHTML(ALL, 3, 'mp-say')}</div>`;

const COATS = [['#8a5230', '#4d2c1a'], ['#f1e4cd', '#c9ab7c'], ['#4a4f6b', '#2a2d44']], HOP = 0.72;

export function mount(host) {
  const el = host.querySelector('.us-h'), canvas = el.querySelector('canvas'), tags = [...el.querySelectorAll('.us-h__n button')], [pools, ways] = [...el.querySelectorAll('.us-keys')].map((g) => [...g.children]), text = el.querySelector('p span'), quiet = patience(7);
  let W, H, k, small, faces, road, pool = 0, way = 0, herd = [], on = 1, from = 1, hop = 9, rest = 0, ran = 0;
  const name = () => tags.forEach((b, i) => { const h = herd[i], [n, s, m] = b.children; n.textContent = h.name; m.textContent = h.of; b.toggleAttribute('data-on', i === on); b.toggleAttribute('data-low', h.left <= EARLY); });
  const fresh = () => { herd = STABLES[pool].horses.map((h, i) => ({ ...h, full: h.left, gait: hash(i, 3) * 6, back: 0 })); on = from = pick(herd, way, -1); hop = 9; rest = 0; name(); speak(text, LINE.ride(herd[on])); };
  const leap = (to) => { from = on; on = to; hop = 0; name(); speak(text, LINE.hop(herd[from], herd[to], STABLES[pool])); };
  const group = (keys, i) => keys.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
  pools.forEach((b, i) => { b.onclick = () => { pool = i; group(pools, i); fresh(); quiet.wait(text); scene.redraw(); }; });
  ways.forEach((b, i) => { b.onclick = () => { way = i; group(ways, i); fresh(); quiet.wait(text); scene.redraw(); }; });
  tags.forEach((b, i) => { b.onclick = () => { quiet.wait(text); if (herd[i].left <= EARLY) speak(text, LINE.tired(herd[i])); else if (i !== on) leap(i); if (STILL) hop = 9; scene.redraw(); }; });

  /** A horse that gallops to the right, its hooves on y. `v` is how awake it is. */
  function horse(c, x, y, s, coat, gait, v) {
    const [hide, hair] = coat, bob = Math.sin(gait * 2) * 4 * v; c.save(); c.translate(x, y - bob * s); c.scale(s, s);
    const leg = (hx, ph, far) => { const a = Math.sin(gait + ph) * 0.75 * v, b = Math.max(0, Math.cos(gait + ph)) * 1.1 * v, kx = hx + Math.sin(a) * 32, ky = -58 + Math.cos(a) * 32, fx = kx + Math.sin(a - b) * 28, fy = ky + Math.cos(a - b) * 28; line(c, [[hx, -62], [kx, ky], [fx, fy]], far ? hair : hide, 11); disc(c, fx, fy, 6.5, '#231a16'); };
    leg(-34, 2.6, true); leg(38, 0.5, true);
    c.strokeStyle = hair; c.lineWidth = 14; c.lineCap = 'round'; c.beginPath(); c.moveTo(-52, -86); c.bezierCurveTo(-78, -92 - 14 * v, -92, -70 + Math.sin(gait) * 10 * v, -108, -62 + Math.sin(gait + 1) * 12 * v); c.stroke();
    oval(c, -4, -78, 58, 27, hide); const nod = lerp(0.55, Math.sin(gait * 2 + 1) * 0.06, v); c.save(); c.translate(38, -86); c.rotate(nod); poly(c, [[-16, 8], [14, 14], [48, -44], [30, -62], [14, -46]], hide); c.strokeStyle = hair; c.lineWidth = 11; c.beginPath(); c.moveTo(-10, -12); c.quadraticCurveTo(10, -40, 28, -60); c.stroke();
    c.save(); c.translate(40, -52); c.rotate(0.5); oval(c, 14, 0, 28, 13, hide); oval(c, 32, 3, 12, 9.5, hair); disc(c, 36, 0, 1.8, '#1a1210'); disc(c, 8, -4, 3.4, '#1a1210'); disc(c, 9, -5, 1.1, '#fff'); c.restore(); poly(c, [[24, -60], [30, -78], [38, -60]], hide); c.restore();
    leg(-26, 0, false); leg(30, 3.1, false);
    box(c, -30, -108, 52, 34, '#e0523f', [4, 4, 10, 10]); box(c, -30, -108, 52, 6, '#ffd873', 3); c.restore();
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = w < 820; k = small ? 0.6 : clamp(W / 1700, 0.78, 1.06); road = H - (small ? 96 : 104); faces = await logos(50 * dpr); if (!herd.length) fresh(); tags.forEach((b, i) => { b.style.left = `${W * (small ? [0.17, 0.5, 0.83][i] : [0.24, 0.5, 0.76][i])}px`; b.style.top = `${road - 190 * k}px`; b.style.height = `${190 * k + (small ? 92 : 98)}px`; }); },
    frame(c, t, dt) {
      const night = isDark(), calm = quiet.over(dt); hop += dt; if (!STILL) ran += dt;
      if (!STILL) {
        const h = herd[on]; if (hop > HOP) h.left = Math.max(EARLY, h.left - dt * Math.max(9, h.full / 4.6)); if (h.left <= EARLY + 0.01 && hop > HOP) { const to = pick(herd, way, on); if (to >= 0) leap(to); else { rest += dt; if (rest < 0.1) speak(text, LINE.out()); if (rest > 3) fresh(); } } if (rest && !calm) rest = Math.min(rest, 2);
      }
      // Evening hills, a fence that flies past, the track.
      const sky = night ? '#6d3b2e' : '#f7c78b', far = night ? '#5a2f2b' : '#eda86a', mid = night ? '#47262a' : '#d98a52', track = night ? '#8b4f31' : '#e9b277'; box(c, 0, 0, W, H, sky); disc(c, W * 0.82, road - 176 * k, 52 * k, night ? '#f3a25c' : '#fff1cf');
      for (const [hue, sp, y, r] of [[far, 14, 96, 230], [mid, 34, 60, 170]]) { c.fillStyle = hue; c.beginPath(); c.moveTo(0, road); for (let x = 0; x <= W + 12; x += 12) c.lineTo(x, road - (y + Math.sin((x + ran * sp) / r) * 26 + Math.sin((x + ran * sp) / (r * 0.41)) * 11) * k); c.lineTo(W, road); c.fill(); }
      box(c, 0, road - 10 * k, W, H - road + 10 * k, track); const gap = 150 * k, off = (ran * 520 * k) % gap; c.fillStyle = night ? '#e8c79f' : '#fff7ea'; for (const y of [-58, -38]) c.fillRect(0, road + (y + 2) * k, W, 7 * k); for (let x = -off; x < W + gap; x += gap) box(c, x, road - 66 * k, 11 * k, 60 * k, c.fillStyle, 3); for (let i = 0; i < 26; i++) { const x = ((hash(i, 2) * (W + 200) - ran * 640 * k) % (W + 200) + W + 200) % (W + 200) - 100; box(c, x, road + (8 + hash(i, 5) * 60) * k, (18 + hash(i, 7) * 30) * k, 4 * k, night ? '#754024' : '#d99b5f', 2); }
      const s = (small ? 0.98 : 1.14) * k, spot = herd.map((h, i) => { const tired = h.left <= EARLY + 0.01; h.back = lerp(h.back, tired && i !== on ? 1 : 0, clamp(dt * 2)); if (!STILL) h.gait += dt * lerp(12.5, 7, h.back); return W * (small ? [0.17, 0.5, 0.83][i] : [0.24, 0.5, 0.76][i]) + Math.sin(ran * 0.9 + i * 2) * (small ? 4 : 16) * k - h.back * (small ? 8 : 44) * k; });
      const p = clamp(hop / HOP), rx = lerp(spot[from], spot[on], ease(p)), top = road - 104 * s, ry = top - Math.sin(p * Math.PI) * 92 * k;
      herd.forEach((h, i) => { oval(c, spot[i], road + 3 * k, 66 * s, 7 * s, 'rgba(40,16,10,.24)'); horse(c, spot[i], road, s, COATS[i], h.gait, lerp(1, 0.5, h.back)); if (h.back > 0.4) for (const d of [0, 1]) { const q = (t * 0.9 + d * 0.5) % 1; oval(c, spot[i] + (64 - d * 14) * s, road - (132 + q * 26) * s, 4 * s, 6 * s, `rgba(150,215,245,${(1 - q).toFixed(2)})`); } });
      c.save(); c.translate(rx, ry); c.rotate(p < 1 ? ease(p) * Math.PI * 2 * Math.sign(spot[on] - spot[from] || 1) : Math.sin(ran * 8) * 0.03); const u = 106 * k; c.translate(0, p < 1 ? u * 0.4 : 0); robot(c, STABLES[pool].by, 0, 0, u, faces, { legs: true, arms: [[-46 * k, (-70 + Math.sin(ran * 9) * 6) * k], [46 * k, (-70 + Math.cos(ran * 9) * 6) * k]] }); c.restore();
      herd.forEach((h, i) => { const n = `${Math.round(h.left)}%`, node = tags[i].children[1].firstChild; if (node.textContent !== n) { node.textContent = n; tags[i].toggleAttribute('data-low', h.left <= EARLY + 0.01); } });
    },
  };
  return run(scene);
}
