// The cast: real faces from the app's renderers. Bots come from drawBotFaceRaster (engines/face.js, bundled read-only
// from apps/ui), people from the app's Planet avatar options over createPlanetScene, agents and services are their marks
// as dots. Everything paints once per theme and size, lazily, and costs nothing while it rests.
import * as F from './face.js';
import { markDots, paintDotIcon, DOT_ICONS, dotInk } from './doticon.js';
import { MARKS } from './marks-data.js';

export const BOTS = {
  scout: { name: 'Scout', body: 'crab', palette: 'daybreak' }, pip: { name: 'Pip', body: 'squid', palette: 'lagoon' },
  cleo: { name: 'Cleo', body: 'cat', palette: 'orchid' }, atlas: { name: 'Atlas', body: 'robot', palette: 'indigo' },
  fern: { name: 'Fern', body: 'bean', palette: 'moss' }, nova: { name: 'Nova', body: 'ufo', palette: 'aurora' },
  echo: { name: 'Echo', body: 'ghost', palette: 'glacier' }, remy: { name: 'Remy', body: 'pup', palette: 'sand' },
};
for (const b of Object.values(BOTS)) b.identity = F.resolveBotFaceIdentity(b.name, { body: b.body, palette: b.palette });

const dpr = () => Math.max(1, Math.min(2, window.devicePixelRatio || 1));
const frames = new Map();

/** One face as ImageData, cached by everything that changes its pixels. */
function botFrame(id, { size, mood = 'quiet', theme, yaw = null }) {
  const key = `${id}|${size}|${mood}|${theme}|${yaw}`; let f = frames.get(key); if (f) return f;
  const { identity } = BOTS[id]; const rest = F.botFaceHeroPose(mood, 0, identity.seed, true);
  const pose = yaw === null ? rest : { ...rest, yaw };
  const im = F.drawBotFaceRaster({ identity, style: 'dither', mood, size, dpr: dpr(), theme, hero: { pose, t: 0, rest: true } });
  let bottom = 0;
  for (let y = im.height - 1; y >= 0 && !bottom; y--) for (let x = 0; x < im.width; x++) if (im.data[(y * im.width + x) * 4 + 3] > 40) { bottom = y + 1; break; }
  f = { data: new ImageData(new Uint8ClampedArray(im.data), im.width, im.height), pad: (im.height - bottom) / dpr() };
  frames.set(key, f); return f;
}

export function paintBot(canvas, id, opts) {
  const f = botFrame(id, opts); canvas.width = f.data.width; canvas.height = f.data.height;
  canvas.style.width = opts.size + 'px'; canvas.style.height = opts.size + 'px'; canvas.style.marginBottom = -f.pad + 'px';
  canvas.getContext('2d').putImageData(f.data, 0, 0);
}

/** A person is a small moon in the app's planet language. The app's own AvatarPlanet reads almost the same for every seed
 *  at this size, and this page has to tell Maya from Sam, so each person gets a colour from the same owner as the bots. */
const PEOPLE = { 'you@happier': 'daybreak', 'leo@northstar': 'aurora', 'jules@northstar': 'glacier', 'alex@northstar': 'sand' };
export function paintPerson(canvas, seedId, { size, theme }) {
  const k = dpr(), stops = stopsOf(PEOPLE[seedId] || 'daybreak', theme), R = size * 0.46, pitch = Math.max(1.5, size / 26), cx = size / 2, cy = size / 2;
  canvas.width = size * k; canvas.height = size * k; canvas.style.width = size + 'px'; canvas.style.height = size + 'px'; canvas.style.marginBottom = -(size * 0.04) + 'px';
  const c = canvas.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, size, size);
  const sun = [-0.42, -0.62, 0.66], n = Math.ceil(size / pitch);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + 0.5) * pitch, y = (j + 0.5) * pitch, dx = (x - cx) / R, dy = (y - cy) / R, r2 = dx * dx + dy * dy; if (r2 >= 1) continue;
    const nz = Math.sqrt(1 - r2), L = Math.max(0, dx * sun[0] + dy * sun[1] + nz * sun[2]), v = 0.26 + 0.74 * L, th = BAYER[(j & 3) * 4 + (i & 3)] / 16;
    if (v < th * 0.35) continue; const col = grad(stops, (dy + 1) / 2 * 0.86 + dx * 0.1 + 0.02);
    c.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`; c.beginPath(); c.arc(x, y, pitch * (0.2 + 0.32 * Math.sqrt(v)), 0, 6.2832); c.fill();
  }
}

const ink = dotInk;
export async function paintMarkFig(canvas, id, { size, theme, alpha = 1 }) {
  const m = MARKS[id]; if (!m) return; const pitch = size >= 44 ? 2.5 : size >= 28 ? 2 : 1.6;
  const mark = await markDots(m.markup, m.viewBox, { size, pitch, inset: 0.04 });
  const k = dpr(); canvas.width = size * k; canvas.height = size * k; canvas.style.width = size + 'px'; canvas.style.height = size + 'px';
  const c = canvas.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, size, size); const col = ink(theme);
  c.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha})`; c.beginPath();
  let low = 0; for (let i = 0; i < mark.dots.length; i += 4) { const x = mark.dots[i], y = mark.dots[i + 1], r = mark.dots[i + 2]; low = Math.max(low, y + r); c.moveTo(x + r, y); c.arc(x, y, r, 0, 6.2832); }
  c.fill(); canvas.style.marginBottom = -(size - low) + 'px';
}
export function paintIconFig(canvas, name, { size, theme }) {
  paintDotIcon(canvas, DOT_ICONS[name], { size, theme, pitch: size >= 80 ? 3 : 2.4, depth: 1.2, weight: 1.7 });
  canvas.style.width = size + 'px'; canvas.style.height = size + 'px'; canvas.style.marginBottom = -(size * 0.06) + 'px';
}

/** The seat nobody from Happier takes: the outline every bot's head is cut from (the logo's top, botFaceArt.ts), in dots. */
const LOGO_HEAD = 'M0,15 C0,6.716 6.716,0 15,0 L28.359,0 C30.703,0 32.109,1.406 32.109,3.75 L32.109,22.734 C32.109,29.766 32.578,30.469 37.734,30.469 L52.266,30.469 C57.891,30.469 57.891,29.063 57.891,22.031 L57.891,3.75 C57.891,1.406 59.297,0 61.641,0 L75,0 C83.284,0 90,6.716 90,15 L90,52 A14,14 0 0 1 76,66 L14,66 A14,14 0 0 1 0,52 Z';
export async function paintEmptySeat(canvas, { size, theme }) {
  const k = dpr(), h = Math.round(size * 0.8); canvas.width = size * k; canvas.height = h * k; canvas.style.width = size + 'px'; canvas.style.height = h + 'px';
  const c = canvas.getContext('2d'), col = ink(theme), u = (size - 4) / 90; c.setTransform(k * u, 0, 0, k * u, k * 2, k * (h - 66 * u - 2));
  c.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},.62)`; c.lineWidth = Math.max(1.3, size / 40) / u; c.lineCap = 'round'; c.setLineDash([0, (size >= 60 ? 6.5 : 4.5) / u]); c.stroke(new Path2D(LOGO_HEAD));
}

/** Stops of a bot colour, from the app's art owner. A section's colour is its lead's colour. */
export const stopsOf = (palette, theme) => F.BOT_FACE_COLOURS[palette].stops(theme);
const grad = (stops, t) => {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < stops.length; i++) { const [tb, b] = stops[i], [ta, a] = stops[i - 1]; if (x <= tb) { const u = (x - ta) / (tb - ta || 1); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]; } }
  return stops[stops.length - 1][1];
};
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** A dithered moon in a bot's colours: the art behind every window. `disc` is [centre x, limb y, radius], the first two as a
 *  share of the box and the radius as a share of its width. Colour runs down the visible part, so a frame shows a bot's whole range. */
export function paintArt(canvas, { palette, theme, disc = [0.5, 0.2, 0.7], pitch = 5 }) {
  const box = canvas.parentElement.getBoundingClientRect(); const W = Math.max(1, Math.round(box.width)), H = Math.max(1, Math.round(box.height)), k = dpr();
  canvas.width = W * k; canvas.height = H * k;
  const c = canvas.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, W, H);
  const stops = stopsOf(palette, theme), dark = theme !== 'light';
  const R = Math.max(disc[2] * W, 150), cx = disc[0] * W, limb = disc[1] * H, cy = limb + R, span = Math.max(80, H - limb);
  const lim = grad(stops, 0.1); const g = c.createRadialGradient(cx, cy, R * 0.86, cx, cy, R * 1.36);
  g.addColorStop(0, `rgba(${lim[0] | 0},${lim[1] | 0},${lim[2] | 0},${dark ? 0.2 : 0.3})`); g.addColorStop(1, `rgba(${lim[0] | 0},${lim[1] | 0},${lim[2] | 0},0)`);
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  // A wash under the dots, so the range stays rich where the dots are small.
  const wash = c.createLinearGradient(0, limb, 0, H); for (let s = 0; s <= 6; s++) { const col = grad(stops, (s / 6) * 0.92 + 0.02); wash.addColorStop(s / 6, `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${dark ? 0.2 : 0.3})`); }
  c.fillStyle = wash; c.beginPath(); c.arc(cx, cy, R, 0, 6.2832); c.fill();
  const sun = [-0.2, -0.78, 0.6];
  // One path per colour step: tens of thousands of dots, a few dozen fills.
  const STEPS = 48, body = Array.from({ length: STEPS + 1 }, () => []), halo = [[], [], [], []];
  for (let j = 0; j * pitch < H + pitch; j++) for (let i = 0; i * pitch < W + pitch; i++) {
    const x = (i + 0.5) * pitch, y = (j + 0.5) * pitch, dx = (x - cx) / R, dy = (y - cy) / R, r2 = dx * dx + dy * dy, th = BAYER[(j & 3) * 4 + (i & 3)] / 16;
    if (r2 >= 1) { const f = 1 - (Math.sqrt(r2) - 1) / 0.14; if (f <= 0 || f * f * 0.42 < th) continue; halo[Math.min(3, Math.floor(f * 4))].push(x, y); continue; }
    const nz = Math.sqrt(1 - r2), L = Math.max(0, dx * sun[0] + dy * sun[1] + nz * sun[2]), t = Math.min(1, (y - limb) / span), v = (0.12 + 0.88 * L * L) * (1 - 0.5 * t);
    if (v < th * 0.42) continue;
    const q = Math.round(Math.max(0, Math.min(1, t * 0.9 + dx * 0.06 + 0.03)) * STEPS); body[q].push(x, y, pitch * (0.1 + 0.4 * Math.sqrt(v)));
  }
  const edge = grad(stops, 0.08); halo.forEach((b, n) => { if (!b.length) return; c.fillStyle = `rgba(${edge[0] | 0},${edge[1] | 0},${edge[2] | 0},${0.7 * (n + 0.5) / 4})`; c.beginPath(); for (let q = 0; q < b.length; q += 2) { c.moveTo(b[q] + pitch * 0.18, b[q + 1]); c.arc(b[q], b[q + 1], pitch * 0.18, 0, 6.2832); } c.fill(); });
  body.forEach((b, n) => { if (!b.length) return; const col = grad(stops, n / STEPS); c.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`; c.beginPath(); for (let q = 0; q < b.length; q += 3) { c.moveTo(b[q] + b[q + 2], b[q + 1]); c.arc(b[q], b[q + 1], b[q + 2], 0, 6.2832); } c.fill(); });
}
