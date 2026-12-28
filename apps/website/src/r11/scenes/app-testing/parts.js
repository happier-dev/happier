// Ledger, the small finance app every scene of App testing tries out, drawn on a canvas at any size. It is the app in the page's screenshots.
import { box, disc, line, words } from '../providers/parts.js';

const HUES = ['#e58a3c', '#3f7ae0', '#2f9e64', '#c0508f'];
/** kind: 'phone' | 'tablet' | 'browser' | 'mac'. x is the middle, y the lower edge. `rows` is how many lines are in it, `press` lights its button. */
export function ledger(c, kind, x, y, s, { rows = 5, press = 0, bad = false } = {}) {
  const [w, h] = { phone: [62, 116], tablet: [150, 112], browser: [178, 118], mac: [178, 118] }[kind]; c.save(); c.translate(x, y); c.scale(s, s); c.translate(-w / 2, -h);
  if (kind === 'phone' || kind === 'tablet') { box(c, 0, 0, w, h, '#1b1d29', kind === 'phone' ? 12 : 10); box(c, 4, 4, w - 8, h - 8, '#fff', kind === 'phone' ? 9 : 6); if (kind === 'phone') box(c, w / 2 - 10, 7, 20, 5, '#1b1d29', 3); }
  else { box(c, 0, 0, w, h, '#fff', 8); box(c, 0, 0, w, 14, kind === 'mac' ? '#e8e4dc' : '#d5dae6', [8, 8, 0, 0]); for (let i = 0; i < 3; i++) disc(c, 9 + i * 8, 7, 2.6, kind === 'mac' ? ['#ff5f57', '#febc2e', '#28c840'][i] : '#a4adc0'); if (kind === 'browser') box(c, 44, 3.6, 90, 7, '#fff', 3.5); }
  const top = { phone: 18, tablet: 10, browser: 20, mac: 20 }[kind], side = kind === 'phone' ? 0 : 38, l = 9 + side, r = w - 9; if (side) { c.fillStyle = '#f4f2ec'; c.fillRect(kind === 'tablet' ? 4 : 0, kind === 'tablet' ? 6 : 14, side, h - (kind === 'tablet' ? 12 : 22)); disc(c, 12, top + 4, 3.4, '#3f7ae0'); for (let i = 0; i < 4; i++) line(c, [[10, top + 16 + i * 9], [30 - (i % 2) * 7, top + 16 + i * 9]], i === 1 ? '#3f7ae0' : '#cfcabd', 2.6); }
  line(c, [[l, top + 5], [l + (kind === 'phone' ? 20 : 34), top + 5]], '#2a2d3a', 4.4); box(c, r - (kind === 'phone' ? 17 : 32), top, kind === 'phone' ? 17 : 32, 11, bad ? '#e0523f' : press > 0.05 ? '#3f7ae0' : '#1b1d29', 3.4);
  for (let i = 0; i < rows; i++) { const q = top + 22 + i * (rows > 6 ? 7.4 : 13); if (q > h - 9) break; disc(c, l + 2, q, 2, HUES[i % 4]); line(c, [[l + 8, q], [l + 8 + (r - l) * [0.36, 0.28, 0.42, 0.3][i % 4], q]], '#aab0bd', 2.6); line(c, [[r - 13, q], [r - 1, q]], bad && i > 3 ? '#e0523f' : '#6b7182', 2.6); }
  c.restore(); return { w: w * s, h: h * s };
}
/** A word on a small card somebody holds up. */
export const card = (c, text, x, y, size, { fill = '#fffaf0', ink = '#1d2140', tilt = 0, round = 7 } = {}) => { c.save(); c.translate(x, y); c.rotate(tilt); c.font = `600 ${size}px Inter`; const w = c.measureText(text).width + size * 1.3; box(c, -w / 2, -size * 0.95, w, size * 1.9, fill, round); words(c, text, 0, size * 0.04, size, ink); c.restore(); return w; };
