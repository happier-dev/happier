// An agent on a canvas, as the big-job scenes need it: 130 tall, its feet on (0, 0), its maker's logo for a face.
import { TAU } from '../scene.js';

const COAT = { claude: '#e5794e', codex: '#e9e4d8', antigravity: '#6f92f5', opencode: '#cdbf9f', cursor: '#8fb8a4', grok: '#b7a6d8' }, DARK = '#2c2f45';
/** The logo's colour on the dark face. */
export const FACE = { claude: '#f09a72', codex: '#f6f3ec', antigravity: '#9db6ff', opencode: '#f6f3ec', cursor: '#d6efe2', grok: '#e8dcfa' };
export const CREW = ['codex', 'claude', 'antigravity', 'cursor', 'claude', 'opencode', 'codex', 'grok', 'antigravity', 'claude', 'codex', 'opencode'];
export const line = (c, w, colour, ...points) => { c.strokeStyle = colour; c.lineWidth = w; c.lineCap = c.lineJoin = 'round'; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
export const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
export const oval = (c, x, y, a, b, fill) => { c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, a, b, 0, 0, TAU); c.fill(); };

/** `step` swings the legs (-1 to 1), `arms` are where the left and the right hand are, `hat` draws something on the head. */
export function robot(c, id, face, x, y, s, { step = 0, lean = 0, arms = [[-34, -34], [34, -34]], hat, flip = 1 } = {}) {
  const coat = COAT[id]; c.save(); c.translate(x, y); c.scale(s * flip, s); c.rotate(lean);
  line(c, 12, DARK, [-10, -26], [-10 + step * 9, -6]); line(c, 12, DARK, [10, -26], [10 - step * 9, -6]);
  const [l, r] = arms; line(c, 10, coat, [-20, -54], l); box(c, -24, -64, 48, 42, coat, 14); line(c, 10, coat, [20, -54], r); oval(c, ...l, 6, 6, DARK); oval(c, ...r, 6, 6, DARK);
  line(c, 3, DARK, [0, -120], [0, -130]); oval(c, 0, -131, 5, 5, coat); box(c, -36, -121, 72, 54, coat, 18); box(c, -29, -114.500, 58, 41, '#1a1c2e', 12); c.save(); c.scale(flip, 1); c.drawImage(face, -14, -108, 28, 28); c.restore(); hat?.(c); c.restore();
}
