// A bridge over a canyon, and a queue of people who would like to jump. Before any of them does, a sandbag goes first: it is your plugin in
// `happier plugins test`. The first rope is too long, and that is what the sandbag is for. Then the rope is right, and somebody jumps.
import { STILL, clamp, ease, hash, lerp, run } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { bar, box, disc, faces, line, poly, prompt, robot, tell } from '../cli-sdk/parts.js';

const ACTS = {
  long: { out: '<b class="xs-no">✗</b> save-note gives the note back', say: '<b>Splash.</b> Good that it was only a sandbag.', hue: '#d9402f' },
  right: { out: '<b class="xs-ok">✓</b> save-note gives the note back', say: '<b>It comes back up.</b> Your Action does what its test says.', hue: '#2f9e64' },
  person: { out: '<b class="xs-ok">✓</b> save-note gives the note back', say: '<b>Your turn.</b> The rope has held before.', hue: '#2f9e64' },
};
const ORDER = ['long', 'right', 'person'], LEN = { long: 3.6, right: 4.4, person: 4.6 };
export const html = `<div class="xs xs-jump"><canvas aria-hidden="true"></canvas><div class="xs-jump__t xs-term">${bar('zsh — ~/my-plugin')}<pre>${prompt('')}<span class="cs-k">happier</span> plugins test .
<span data-out>${ACTS.right.out}</span></pre></div>
  <p class="xs-say ed-reserve"><span aria-live="polite">${ACTS.right.say}</span>${reserveHTML(ORDER.map((a) => ACTS[a].say))}</p><div class="xs-row"><button type="button" class="xs-go">Push the sandbag</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.xs-jump'), canvas = el.querySelector('canvas'), out = el.querySelector('[data-out]'), text = el.querySelector('.xs-say span'), go = el.querySelector('.xs-go');
  let W, H, k, small, art, deck, river, x0, act = STILL ? 1 : 0, since = STILL ? 3 : 0, drops = [];
  const start = (i) => { act = i; since = 0; drops = []; out.style.visibility = 'hidden'; };
  go.onclick = () => { if (STILL) { act = (act + 1) % 3; tell(out, ACTS[ORDER[act]].out); tell(text, ACTS[ORDER[act]].say); } else start(act === 2 ? 0 : act); scene.redraw(); };
  /** How far the jumper has fallen, in px under the deck. The right rope swings it back up; the long one lets it hit the water. */
  const depth = (s, kind) => { const full = river - deck, rest = full * 0.5; if (s <= 0) return 0; if (kind === 'long') return Math.min(full + 20 * k, 0.5 * 1500 * k * s * s); const fall = Math.sqrt((2 * rest) / (1500 * k)); if (s < fall) return 0.5 * 1500 * k * s * s; const q = s - fall; return rest + Math.exp(-q * 0.95) * Math.sin(q * 4.6) * full * 0.4; };
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.68 : clamp(W / 1500, 0.8, 1.04); deck = (small ? 196 : 104) * (small ? 1 : k); river = H - (small ? 34 : 46) * k; x0 = small ? W * 0.56 : W / 2; art = await faces(['claude', 'codex', 'opencode', 'cursor', 'antigravity'], 60 * dpr); },
    frame(c, t, dt) {
      const was = since; since += dt; const kind = ORDER[act], lead = 0.7, s = since - lead, d = depth(s, kind), hit = kind === 'long' ? Math.sqrt((2 * (river - deck)) / (1500 * k)) : 1.6;
      if (!STILL) { if (was < lead + hit && since >= lead + hit) { tell(out, ACTS[kind].out); out.style.visibility = ''; tell(text, ACTS[kind].say); if (kind === 'long') drops = Array.from({ length: 26 }, (_, i) => ({ x: 0, y: 0, vx: (hash(i, 1) - 0.5) * 420, vy: -160 - hash(i, 2) * 430, r: 3 + hash(i, 3) * 6 })); } if (since > LEN[kind] + lead) start((act + 1) % 3); }
      // Far mesas, the two walls, the river.
      c.fillStyle = 'rgba(120,40,20,.16)'; for (const [x, w, h] of [[0.12, 190, 150], [0.34, 260, 110], [0.7, 230, 170], [0.93, 200, 120]]) poly(c, [[W * x - w * 0.6 * k, river], [W * x - w * 0.42 * k, river - h * k - 90 * k], [W * x + w * 0.4 * k, river - h * k - 84 * k], [W * x + w * 0.62 * k, river]], 'rgba(120,40,20,.16)');
      box(c, 0, river, W, H - river, '#3a86a8'); for (let i = 0; i < W / 70; i++) { const x = ((i * 70 + t * 26 + hash(i, 2) * 40) % (W + 60)) - 30; box(c, x, river + 8 + hash(i, 3) * (H - river - 16), 34, 3, 'rgba(255,255,255,.35)', 2); }
      const edge = small ? 62 : Math.max(96 * k, W / 2 - 520 * k); for (const side of [-1, 1]) { const at = (x) => (side < 0 ? x : W - x); for (const [hue, dx] of [['#8a3f22', 26], ['#a8512c', 0]]) { c.fillStyle = hue; c.beginPath(); c.moveTo(at(-10), deck - 2); c.lineTo(at(edge + dx * k), deck - 2); for (let i = 1; i <= 8; i++) c.lineTo(at(edge + dx * k + (hash(i, side + 5) * 44 - i * 5 + 8) * k), deck + ((river - deck) * i) / 8); c.lineTo(at(-10), H); c.fill(); } for (const q of [0.24, 0.5, 0.74]) { const y = deck + (river - deck) * q; poly(c, [[at(-10), y], [at(edge - 16 * k), y + 5], [at(edge - 24 * k), y + 15 * k], [at(-10), y + 12 * k]], 'rgba(255,190,130,.2)'); } }
      // The bridge.
      line(c, [[0, deck - 46 * k], [W, deck - 46 * k]], '#6d4327', 5 * k); for (let x = (W / 2) % (58 * k); x < W; x += 58 * k) line(c, [[x, deck - 46 * k], [x, deck]], '#6d4327', 4 * k); box(c, 0, deck - 4 * k, W, 15 * k, '#8b5a33', 2); for (let x = (W / 2) % (26 * k); x < W; x += 26 * k) c.fillRect(x, deck - 4 * k, 2, 15 * k); box(c, x0 - 52 * k, deck - 6 * k, 104 * k, 21 * k, '#f4b942', 4);
      const who = ['claude', 'codex', 'opencode', 'cursor', 'antigravity'], gone = kind === 'person' && since > lead; for (let i = 0; i < (small ? 2 : Math.ceil((W / 2) / (74 * k))); i++) { const x = x0 - (86 + i * 74 - (gone ? ease(since - lead) * 74 : 0)) * k, id = who[(i + 1) % 5]; robot(c, id, x, deck - 3 * k - (kind !== 'long' && since > lead + 0.6 && i % 2 ? Math.abs(Math.sin(t * 6 + i)) * 7 * k : 0), 82 * k, art, { eyes: kind === 'long' && since > lead + hit && since < lead + hit + 1.3 ? 'shut' : kind !== 'long' && since > lead + 1 && i % 2 ? 'glad' : '', step: gone && since < lead + 1 ? t * 14 : 0 }); }
      // Its rope and whoever hangs on it.
      const walk = since < lead ? ease(since / 0.5) : 1, sway = Math.sin(since * 2.1) * 8 * k * clamp(d / 200), x = x0 + 34 * k + sway, y = deck + d, floating = kind === 'long' && s > hit, bob = floating ? Math.sin(t * 3) * 4 * k : 0;
      if (s > 0) { c.strokeStyle = floating ? '#c9b79a' : '#fff3dc'; c.lineWidth = 4 * k; c.beginPath(); c.moveTo(x0 + 34 * k, deck + 10 * k); if (floating) c.bezierCurveTo(x0 + 90 * k, deck + d * 0.4, x0 - 50 * k, deck + d * 0.7, x, river - 20 * k + bob); else c.quadraticCurveTo(x0 + 34 * k + sway * 0.3 + (d < (river - deck) * 0.45 ? 26 * k : 0), deck + d * 0.5, x, y); c.stroke(); }
      if (kind === 'person') { const rx = lerp(x0 - 20 * k, x, s > 0 ? 1 : walk); robot(c, 'claude', rx, s > 0 ? y + 82 * k : deck - 5 * k, 82 * k, art, { turn: s > 0 ? Math.PI * ease(clamp(s * 2.2)) + sway * 0.01 : 0, eyes: 'glad', helmet: 1, arms: null }); }
      else { const bx = lerp(x0 - 6 * k, x, s > 0 ? 1 : walk), by = s > 0 ? (floating ? river - 16 * k + bob : y) : deck - 62 * k; c.save(); c.translate(bx, by); c.rotate(floating ? 1.1 : sway * 0.012); c.scale(k, k); box(c, -7, -4, 14, 16, '#a97f4c', 4); c.fillStyle = '#d3ab72'; c.beginPath(); c.moveTo(-10, 8); c.bezierCurveTo(-34, 14, -36, 60, -28, 64); c.lineTo(28, 64); c.bezierCurveTo(36, 60, 34, 14, 10, 8); c.fill(); box(c, -14, 4, 28, 7, '#8b5a33', 3); c.fillStyle = '#5c3b1c'; c.font = '700 13px Inter, sans-serif'; c.textAlign = 'center'; c.fillText('v0.1.0', 0, 42); c.restore(); }
      drops.forEach((p) => { p.vy += 900 * dt; p.x += p.vx * dt * k; p.y += p.vy * dt * k; if (p.y < 20) disc(c, x + p.x, river + p.y, p.r * k, '#bfe6f2'); });
      if (s > hit && (kind === 'long' || s > 1.6)) { const z = clamp((s - Math.max(hit, kind === 'long' ? 0 : 1.6)) * 4), r = 19 * k * z, bx = x + 62 * k, by = kind === 'long' ? river - 62 * k : deck + (river - deck) * 0.36; disc(c, bx, by, r, ACTS[kind].hue); const u = r / 19; if (kind === 'long') for (const q of [-1, 1]) line(c, [[bx - 6 * u, by - q * 6 * u], [bx + 6 * u, by + q * 6 * u]], '#fff', 4.4 * u); else line(c, [[bx - 8 * u, by + u], [bx - 2 * u, by + 7 * u], [bx + 9 * u, by - 6 * u]], '#fff', 4.4 * u); }
    },
  };
  return run(scene);
}
