// Dotted connections between things on the page, with a light that runs along them. Both demos that draw them measure their ends from the page.
import { isDark } from '../scene.js';

export const colours = () => (isDark() ? { color: 'rgba(242,239,233,.24)', hot: '#ffb14a' } : { color: 'rgba(25,23,20,.22)', hot: '#c56a00' });
/** From a to b; `phase` (0 to 1) is where the light is, null for none. */
export function dotLine(c, a, b, { pitch = 7, r = 1.3, color, hot, phase = null }) {
  const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.max(1, Math.round(Math.hypot(dx, dy) / pitch));
  for (const lit of [false, true]) {
    c.beginPath(); c.fillStyle = lit ? hot : color; const size = lit ? r * 1.6 : r;
    for (let i = 0; i <= n; i++) { if ((phase != null && Math.abs(i - phase * n) <= 3) !== lit) continue; const x = a[0] + (dx * i) / n, y = a[1] + (dy * i) / n; c.moveTo(x + size, y); c.arc(x, y, size, 0, 7); }
    c.fill();
  }
}
/** Sizes the canvas to its box and says where other things are inside it. */
export function sheet(canvas) {
  const box = canvas.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1), W = Math.round(box.width * k), H = Math.round(box.height * k); if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const c = canvas.getContext('2d'); c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, box.width, box.height);
  return { c, at: (el) => { const b = el.getBoundingClientRect(); return { l: b.left - box.left, r: b.right - box.left, t: b.top - box.top, b: b.bottom - box.top, cx: b.left + b.width / 2 - box.left, cy: b.top + b.height / 2 - box.top }; } };
}
