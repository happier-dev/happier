// The opening: bubble wrap, from edge to edge. Nobody orders a parcel for it, and everybody pops it. In some of the bubbles sits one of the
// App's small pleasures, the real ones: a pet, a sky, an app icon, a Bot, a working word. Press, and it hops out.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, isDark, run, set } from '../scene.js';
import { paintBody } from './bodies.js';
import { play } from './sound.js';

const HELLO = 'Go on. Your agents are busy anyway.';
const left = (n) => (n > 1 ? `${n} to go. Your agents are busy anyway.` : n ? 'One left.' : 'That was all of them. Your agents say hello.');
export const html = `<div class="wr"><button type="button" class="wr__b" aria-label="A sheet of bubble wrap. Press to pop a bubble."><canvas aria-hidden="true"></canvas></button>
  <div class="wr__k"><p class="ed-reserve"><span>${HELLO}</span>${reserveHTML([left(888), left(0)])}</p><button type="button" class="wr__n">New sheet</button></div></div>`;

const PETS = 5, SKIES = 9, ICONS = 8, WORDS = ['noodling…', 'percolating…', 'hatching…', 'wizarding…', 'moseying…', 'smooshing…', 'frolicking…', 'pondering…'], BOTS = [0, 2, 3, 7, 10, 14, 29, 30];
/** What sits in a bubble, by turns: [kind, which one]. */
const treat = (n) => { const kind = n % 5; return kind === 0 ? ['cell', (n / 5 | 0) % PETS] : kind === 1 ? ['bot', (n / 5 | 0) % BOTS.length] : kind === 2 ? ['cell', PETS + (n / 5 | 0) % SKIES] : kind === 3 ? ['word', (n / 5 | 0) % WORDS.length] : ['cell', PETS + SKIES + (n / 5 | 0) % ICONS]; };

const paper = (size) => { const c = document.createElement('canvas'); c.width = c.height = size; return c; };
/** One bubble, full or flat. The film is pink, as it is round electronics. */
function draw(px, flat, dark, v = 0) {
  const canvas = paper(px), g = canvas.getContext('2d'), r = px * 0.42, light = dark ? 'rgba(255,190,214,' : 'rgba(255,255,255,', shade = dark ? 'rgba(20,2,12,' : 'rgba(142,38,76,'; g.translate(px / 2, px / 2);
  const ring = g.createRadialGradient(r * 0.1, r * 0.16, 0, r * 0.1, r * 0.16, r * 1.18); ring.addColorStop(0.66, `${shade}0)`); ring.addColorStop(0.8, `${shade}${flat ? 0.2 : 0.42})`); ring.addColorStop(1, `${shade}0)`); g.fillStyle = ring; g.fillRect(-px / 2, -px / 2, px, px);
  const body = g.createRadialGradient(-r * 0.3, -r * 0.4, r * 0.05, 0, 0, r);
  if (flat) { body.addColorStop(0, `${shade}.2)`); body.addColorStop(1, `${shade}.08)`); } else { body.addColorStop(0, `${light}.5)`); body.addColorStop(0.55, `${light}.12)`); body.addColorStop(0.88, `${shade}.12)`); body.addColorStop(1, `${light}.34)`); }
  g.fillStyle = body; g.beginPath(); g.arc(0, 0, r, 0, 6.3); g.fill(); g.lineWidth = px * 0.018; g.strokeStyle = `${light}${flat ? 0.34 : 0.6})`; g.stroke(); g.lineCap = 'round'; g.lineJoin = 'round';
  if (flat) for (let i = 0; i < 5; i++) {
    const a = hash(i, v) * 6.3, b = a + 1.4 + hash(i, v + 9) * 2, d = r * (0.5 + hash(i, v + 3) * 0.42), e = r * 0.24;
    for (const [ink, shift] of [[`${shade}.34)`, 0], [`${light}.55)`, px * 0.022]]) { g.strokeStyle = ink; g.beginPath(); g.moveTo(Math.cos(a) * d + shift, Math.sin(a) * d + shift); g.lineTo((hash(i, v + 5) - 0.5) * e + shift, (hash(i, v + 6) - 0.5) * e + shift); g.lineTo(Math.cos(b) * d * 0.8 + shift, Math.sin(b) * d * 0.8 + shift); g.stroke(); }
  } else {
    g.save(); g.translate(-r * 0.36, -r * 0.46); g.rotate(-0.7); g.fillStyle = `rgba(255,255,255,${dark ? 0.72 : 0.95})`; g.beginPath(); g.ellipse(0, 0, r * 0.32, r * 0.13, 0, 0, 6.3); g.fill(); g.restore();
    g.strokeStyle = `${light}.6)`; g.lineWidth = px * 0.035; g.beginPath(); g.arc(0, 0, r * 0.78, 0.35, 1.25); g.stroke();
  }
  return canvas;
}

export function mount(host) {
  const el = host.querySelector('.wr'), sheet = el.querySelector('.wr__b'), canvas = sheet.querySelector('canvas'), line = el.querySelector('.wr__k span');
  const strip = new Image(); strip.src = '/r11/media/little-things/treats.webp'; strip.decode().then(() => scene.redraw(), () => {});
  const bots = BOTS.map(() => null); let all = [], hop = 0, W = 0, H = 0, R = 0, full, flats, mine = false, next = 0.5, lastAt = -1;
  const say = () => set(line, mine ? left(all.filter((b) => !b.at).length) : HELLO);
  const fresh = (cols, rows) => { let n = 0; all = []; for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const k = j * 97 + i; all.push({ x: (i + (j % 2 ? 0.5 : 0)) * hop, y: (j + 0.62) * hop * 0.87, at: 0, v: Math.floor(hash(k, 4) * 3), in: hash(k, 1) < 0.24 ? treat(n++) : null }); } };
  const pop = (b, now, hand) => { if (!b || b.at) return; b.at = Math.max(now, 0.001); b.hand = hand; if (hand) { play('pop', { rate: 0.86 + hash(b.x, b.y) * 0.34, gain: 0.55 }); say(); } };
  const nearest = (x, y, far) => { let best = null, d2 = far * far; for (const b of all) { const d = (b.x - x) ** 2 + (b.y - y) ** 2; if (d < d2) { d2 = d; best = b; } } return best; };
  /** What was inside: drawn in its bubble, on its way out, and at rest on the sheet. */
  const inside = (c, b, size, alpha) => {
    const [kind, i] = b.in; c.globalAlpha = alpha;
    if (kind === 'cell') { if (strip.naturalWidth) c.drawImage(strip, i * 160, 0, 160, 160, b.x - size / 2, b.y + b.dy - size / 2, size, size); }
    else if (kind === 'bot') { bots[i] ??= (() => { const p = paper(1); paintBody(p, BOTS[i], { size: 72, theme: 'dark' }); return p; })(); c.drawImage(bots[i], b.x - size / 2, b.y + b.dy - size / 2, size, size); }
    else {
      const f = size / 62; c.font = `500 ${(17 * f).toFixed(1)}px Inter, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; const w = c.measureText(WORDS[i]).width + 22 * f, h = 31 * f;
      if (b.at) { const x = clamp(b.x, w / 2 + 6, W - w / 2 - 6); c.fillStyle = '#fff'; c.beginPath(); c.roundRect(x - w / 2, b.y + b.dy - h / 2, w, h, h / 2); c.fill(); c.fillStyle = '#2b0f1a'; c.fillText(WORDS[i], x, b.y + b.dy + 1); }
      else { c.fillStyle = '#fff'; c.beginPath(); c.roundRect(b.x - size * 0.36, b.y - size * 0.2, size * 0.72, size * 0.4, size * 0.2); c.fill(); c.fillStyle = '#2b0f1a'; for (const d of [-1, 0, 1]) { c.beginPath(); c.arc(b.x + d * size * 0.17, b.y, size * 0.045, 0, 6.3); c.fill(); } }
    }
    c.globalAlpha = 1;
  };
  const scene = {
    el, canvas, still: 9, threshold: 0.12,
    layout(w, h, phone, dpr) {
      hop = phone ? 54 : 66; R = hop / 2; const cols = Math.ceil(w / hop) + 1, rows = Math.ceil(h / (hop * 0.87)); if (W !== w || H !== h) { W = w; H = h; fresh(cols, rows); if (STILL) { all.filter((b) => b.in).filter((_, i) => i % 3 === 0).forEach((b) => { b.at = 0.01; }); } say(); }
      full = draw(Math.round(hop * dpr), false, isDark()); flats = [0, 1, 2].map((v) => draw(Math.round(hop * dpr), true, isDark(), v * 7 + 1));
    },
    frame(c, t) {
      this.now = t;
      // Until somebody takes over, it can't leave them alone either: along the sheet, one after the other, more often one with something inside.
      if (!mine && !STILL && t > next) { next = t + 0.48; const x = W * (0.5 + 0.4 * Math.sin(t * 0.9)), y = H * (0.42 + 0.26 * Math.sin(t * 1.7)); const near = all.filter((b) => !b.at && Math.abs(b.x - x) < W * 0.14 && Math.abs(b.y - y) < H * 0.36); pop(near.find((b) => b.in && Math.round(t * 10) % 4) ?? near[Math.floor(hash(t) * near.length)], t); }
      for (const b of all) { if (b.at) c.drawImage(flats[b.v], b.x - R, b.y - R, hop, hop); else { if (b.in) { b.dy = 0; inside(c, b, hop * 0.66, 0.92); } c.drawImage(full, b.x - R, b.y - R, hop, hop); } }
      for (const pass of [0, 1]) for (const b of all) if (b.at && b.in) {
        const s = STILL ? 9 : t - b.at, up = s < 0.5; if (up !== !!pass) continue;
        const k = clamp(s / 0.5), big = 1 + (b.in[0] === 'word' ? 0.28 : 0.75) * Math.sin(Math.min(1, s / 1.9) * Math.PI) * (s < 1.9 ? 1 : 0); b.dy = -hop * 0.9 * 4 * k * (1 - k); inside(c, b, hop * (0.66 + 0.44 * k) * big, 1);
      }
      for (const b of all) if (b.at && t - b.at < 0.22 && !STILL) { const k = (t - b.at) / 0.22; c.strokeStyle = `rgba(255,255,255,${1 - k})`; c.lineWidth = 3 * (1 - k); c.beginPath(); c.arc(b.x, b.y, R * (0.8 + k * 0.7), 0, 6.3); c.stroke(); }
    },
  };
  const at = (e) => { const r = canvas.getBoundingClientRect(); return nearest(e.clientX - r.left, e.clientY - r.top, hop * 0.62); }, go = (b) => { if (!mine) { mine = true; } pop(b, scene.now ?? 0, true); if (STILL) scene.redraw(); };
  sheet.addEventListener('pointerdown', (e) => { lastAt = performance.now(); go(at(e)); });
  sheet.addEventListener('pointermove', (e) => { if (e.buttons && e.pointerType === 'mouse') go(at(e)); });
  sheet.onclick = (e) => { if (e.detail === 0 && performance.now() - lastAt > 400) go(all.find((b) => !b.at && b.in) ?? all.find((b) => !b.at)); }; // the keyboard
  el.querySelector('.wr__n').onclick = () => { mine = true; W = 0; scene.renew(); };
  scene.renew = () => { const r = canvas.getBoundingClientRect(); scene.layout(r.width, r.height, innerWidth < 820, Math.min(2, devicePixelRatio || 1)); scene.redraw(); };
  run(scene);
}
