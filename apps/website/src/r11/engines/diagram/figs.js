// The acts pages' figures. Bots, marks and icons come from the shared cast (cast.js); a person is drawn here with the same
// dithered-moon recipe as cast.paintPerson, but in the site's own family: the shared renderer's default person colour runs
// pink and violet in light mode, so "you" (and any seed the cast does not know) is amber over ember with a blue limb, and the
// cast's known teammates keep their own colours. One painter for the board, the constellation and the close.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const dpr = () => Math.max(1, Math.min(2, window.devicePixelRatio || 1));
const grad = (stops, t) => {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < stops.length; i++) { const [tb, b] = stops[i], [ta, a] = stops[i - 1]; if (x <= tb) { const u = (x - ta) / (tb - ta || 1); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]; } }
  return stops[stops.length - 1][1];
};
const SUN = {
  dark: [[0, [255, 214, 120]], [0.34, [254, 164, 62]], [0.58, [234, 98, 56]], [0.8, [64, 96, 206]], [1, [22, 44, 140]]],
  light: [[0, [255, 204, 112]], [0.34, [250, 162, 78]], [0.58, [236, 112, 68]], [0.82, [112, 142, 238]], [1, [82, 112, 224]]],
};
// The cast's own teammates (cast.js PEOPLE) keep their palettes; everyone else is in the sun family.
const KNOWN = { 'leo@northstar': 'aurora', 'jules@northstar': 'glacier', 'alex@northstar': 'sand' };

export function paintPerson(cast, canvas, seed, { size, theme }) {
  const k = dpr(); const stops = KNOWN[seed] ? cast.stopsOf(KNOWN[seed], theme) : SUN[theme === 'light' ? 'light' : 'dark'];
  const R = size * 0.46, pitch = Math.max(1.5, size / 26), cx = size / 2, cy = size / 2;
  canvas.width = size * k; canvas.height = size * k; canvas.style.width = size + 'px'; canvas.style.height = size + 'px';
  const c = canvas.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, size, size);
  const sun = [-0.42, -0.62, 0.66], n = Math.ceil(size / pitch);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + 0.5) * pitch, y = (j + 0.5) * pitch, dx = (x - cx) / R, dy = (y - cy) / R, r2 = dx * dx + dy * dy; if (r2 >= 1) continue;
    const nz = Math.sqrt(1 - r2), L = Math.max(0, dx * sun[0] + dy * sun[1] + nz * sun[2]), v = 0.26 + 0.74 * L, th = BAYER[(j & 3) * 4 + (i & 3)] / 16;
    if (v < th * 0.35) continue; const col = grad(stops, (dy + 1) / 2 * 0.86 + dx * 0.1 + 0.02);
    c.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`; c.beginPath(); c.arc(x, y, pitch * (0.2 + 0.32 * Math.sqrt(v)), 0, 6.2832); c.fill();
  }
}

/** Any figure by its data name: 'bot:<id>' | 'person:<seed>' | 'mark:<id>' | 'icon:<name>'. */
export async function paintFig(cast, canvas, fig, { size, theme, mood = 'quiet' }) {
  if (!(size > 0)) return; // nothing to draw at zero size (a hidden or unmeasured box)
  const [kind, ref] = fig.split(':');
  if (kind === 'bot') cast.paintBot(canvas, ref, { size, theme, mood });
  else if (kind === 'person') paintPerson(cast, canvas, ref, { size, theme });
  else if (kind === 'mark') await cast.paintMarkFig(canvas, ref, { size, theme });
  else cast.paintIconFig(canvas, ref, { size, theme });
}
