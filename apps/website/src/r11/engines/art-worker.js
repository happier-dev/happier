// The art behind every window: a dithered moon in one bot colour (Cast's paintArt), painted off the main thread and
// handed back once as a bitmap, so a scroll never pays for it. `disc` is [centre x, limb y, radius]: the first two as a
// share of the box, the radius as a share of its width. Colour runs down the visible part of the disc.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const grad = (stops, t) => {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < stops.length; i++) { const [tb, b] = stops[i], [ta, a] = stops[i - 1]; if (x <= tb) { const u = (x - ta) / (tb - ta || 1); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]; } }
  return stops[stops.length - 1][1];
};
self.onmessage = ({ data: { id, W, H, k, stops, dark, disc, pitch, calm } }) => {
  const off = new OffscreenCanvas(Math.round(W * k), Math.round(H * k)); const c = off.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0);
  const R = Math.max(disc[2] * W, 150), cx = disc[0] * W, limb = disc[1] * H, cy = limb + R, span = Math.max(80, H - limb);
  const quiet = calm ? 0.62 : 1;
  const lim = grad(stops, 0.1); const g = c.createRadialGradient(cx, cy, R * 0.86, cx, cy, R * 1.36);
  g.addColorStop(0, `rgba(${lim[0] | 0},${lim[1] | 0},${lim[2] | 0},${(dark ? 0.2 : 0.3) * quiet})`); g.addColorStop(1, `rgba(${lim[0] | 0},${lim[1] | 0},${lim[2] | 0},0)`);
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  const wash = c.createLinearGradient(0, limb, 0, H); for (let s = 0; s <= 6; s++) { const col = grad(stops, (s / 6) * 0.92 + 0.02); wash.addColorStop(s / 6, `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${(dark ? 0.2 : 0.3) * quiet})`); }
  c.fillStyle = wash; c.beginPath(); c.arc(cx, cy, R, 0, 6.2832); c.fill();
  const sun = [-0.2, -0.78, 0.6];
  // One path per colour step: tens of thousands of dots, a few dozen fills.
  const STEPS = 48, body = Array.from({ length: STEPS + 1 }, () => []), halo = [[], [], [], []];
  for (let j = 0; j * pitch < H + pitch; j++) for (let i = 0; i * pitch < W + pitch; i++) {
    const x = (i + 0.5) * pitch, y = (j + 0.5) * pitch, dx = (x - cx) / R, dy = (y - cy) / R, r2 = dx * dx + dy * dy, th = BAYER[(j & 3) * 4 + (i & 3)] / 16;
    if (r2 >= 1) { const f = 1 - (Math.sqrt(r2) - 1) / 0.14; if (f <= 0 || f * f * 0.42 < th) continue; halo[Math.min(3, Math.floor(f * 4))].push(x, y); continue; }
    const nz = Math.sqrt(1 - r2), L = Math.max(0, dx * sun[0] + dy * sun[1] + nz * sun[2]), t = Math.min(1, (y - limb) / span), v = (0.12 + 0.88 * L * L) * (1 - 0.5 * t) * quiet;
    if (v < th * 0.42) continue;
    const q = Math.round(Math.max(0, Math.min(1, t * 0.9 + dx * 0.06 + 0.03)) * STEPS); body[q].push(x, y, pitch * (0.1 + 0.4 * Math.sqrt(v)));
  }
  const edge = grad(stops, 0.08);
  halo.forEach((b, n) => { if (!b.length) return; c.fillStyle = `rgba(${edge[0] | 0},${edge[1] | 0},${edge[2] | 0},${0.7 * (n + 0.5) / 4 * quiet})`; c.beginPath(); for (let q = 0; q < b.length; q += 2) { c.moveTo(b[q] + pitch * 0.18, b[q + 1]); c.arc(b[q], b[q + 1], pitch * 0.18, 0, 6.2832); } c.fill(); });
  body.forEach((b, n) => { if (!b.length) return; const col = grad(stops, n / STEPS); c.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`; c.beginPath(); for (let q = 0; q < b.length; q += 3) { c.moveTo(b[q] + b[q + 2], b[q + 1]); c.arc(b[q], b[q + 1], b[q + 2], 0, 6.2832); } c.fill(); });
  const bitmap = off.transferToImageBitmap();
  self.postMessage({ id, bitmap }, [bitmap]);
};
