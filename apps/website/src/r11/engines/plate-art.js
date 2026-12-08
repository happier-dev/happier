// Plate art: the dithered moon behind a capture (Cast's paintArt), painted off the main thread once per size and theme and
// handed back as a bitmap, so a scroll never pays for it. The one owner of plate colour for the home (long and short) and
// the day strip: quiet in both themes, and in light the colour is desaturated and mixed toward the paper, so a plate stays
// the same world in pastel rather than a saturated gradient.
import { isDark } from './runtime.ts';

const worker = new Worker(new URL('./art-worker.js', import.meta.url));
let next = 0; const waiting = new Map();
worker.onmessage = ({ data: { id, bitmap } }) => { const f = waiting.get(id); waiting.delete(id); f?.(bitmap); };
let cast = null;
/** cast.js (the renderer's palettes), loaded after first paint. */
export const castReady = import('./cast.js').then((m) => { cast = m; return m; });

// Light is a white page with light neutral surfaces (owner, round 12): the paper is a neutral near-white, and a plate keeps
// only a breath of its palette, so no plate reads as a beige, peach or lavender wash.
const PAPER = [246, 246, 247];
const paperStops = (stops) => stops.map(([t, c]) => { const grey = (c[0] + c[1] + c[2]) / 3; const d = c.map((v) => v + (grey - v) * 0.9); return [t, d.map((v, k) => v + (PAPER[k] - v) * 0.5)]; });
const painted = new WeakMap();
const dprK = () => Math.max(1, Math.min(2, devicePixelRatio || 1));

/** Paint `host > canvas.art` for the host's palette and disc. Returns false until cast.js has loaded. `done(canvas)` runs
 *  after the bitmap lands (the long home bakes its glass windows from it). */
export function paintPlate(host, { palette = host.dataset.palette || 'daybreak', disc = (host.dataset.disc || '0.82,0.3,0.8').split(',').map(Number), pitch = 4, calm = true, done } = {}) {
  if (!cast) return false;
  const c = host.querySelector(':scope > .art'); if (!c) return true; const r = host.getBoundingClientRect(); if (!r.width || !r.height) return true;
  const theme = isDark() ? 'dark' : 'light'; const key = `${theme}|${Math.round(r.width)}|${Math.round(r.height)}|${disc.join(',')}`;
  if (painted.get(c) === key) return true; painted.set(c, key);
  const stops = cast.stopsOf(palette, theme); const id = ++next;
  waiting.set(id, (bitmap) => { if (painted.get(c) !== key) { bitmap.close(); return; } c.width = bitmap.width; c.height = bitmap.height; c.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close(); c.dataset.ready = ''; done?.(c); });
  worker.postMessage({ id, W: Math.round(r.width), H: Math.round(r.height), k: dprK(), stops: theme === 'light' ? paperStops(stops) : stops, dark: theme !== 'light', disc, pitch, calm });
  return true;
}

/** Paint every host near the viewport now, and each one as it comes near. `opts(host)` gives per-host options. */
export function armPlates(hosts, opts = () => ({})) {
  const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) paintPlate(e.target, opts(e.target)); }, { rootMargin: '140% 0px' });
  const near = () => hosts().forEach((h) => { const r = h.getBoundingClientRect(); if (r.width && r.bottom > -innerHeight * 1.4 && r.top < innerHeight * 2.4) paintPlate(h, opts(h)); });
  castReady.then(() => { hosts().forEach((h) => io.observe(h)); near(); document.fonts?.ready.then(near); });
  return { near, rearm: () => hosts().forEach((h) => { io.unobserve(h); io.observe(h); }) };
}
