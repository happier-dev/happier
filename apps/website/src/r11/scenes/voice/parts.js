// What several Voice scenes share: the signs on their buttons, the row of things to say, and the small person who says them.
import { TAU, clamp, lerp } from '../scene.js';

const sign = (d) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const MIC = sign('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>');
export const END = sign('<path d="M3.5 13.5c4.7-4 12.3-4 17 0l-1.8 2.6-3.6-1.3v-2.4a10 10 0 0 0-6.2 0v2.4l-3.6 1.3z"/>');
/** Voice's own mark, the small planet of dots the app shows in a call. paintVoice draws it. */
export const voice = (size) => `<canvas class="v-mark" data-size="${size}" style="width:${size}px;height:${size}px" aria-hidden="true"></canvas>`;
const RAMP = [[255, 214, 104], [247, 146, 58], [214, 78, 96], [120, 78, 178], [70, 104, 220]];
export function paintVoice(el) {
  for (const canvas of el.querySelectorAll('canvas.v-mark')) {
    const size = +canvas.dataset.size, c = canvas.getContext('2d'); if (!c) continue; canvas.width = canvas.height = size * 2; c.scale(2, 2);
    const n = Math.round(clamp(size / 4.4, 8, 24)), step = size / n;
    for (let i = 0; i < n * n; i++) {
      const x = (((i % n) + 0.5) / n) * 2 - 1, y = ((Math.floor(i / n) + 0.5) / n) * 2 - 1, d = Math.hypot(x, y); if (d > 1) continue;
      const at = clamp((y + 1) / 2) * (RAMP.length - 1.001), a = RAMP[Math.floor(at)], b = RAMP[Math.floor(at) + 1], light = clamp(0.78 - y * 0.3 - x * 0.22 - d * d * 0.24);
      c.fillStyle = `rgb(${a.map((v, k) => Math.round(lerp(v, b[k], at % 1))).join()})`; c.beginPath(); c.arc((x + 1) * (size / 2), (y + 1) * (size / 2), step * lerp(0.2, 0.52, light), 0, TAU); c.fill();
    }
  }
}
/** One row of things to say or press; the pressed one is what the scene shows. */
export const keys = (label, list, on = 0) => `<div class="v-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
/** Somebody from the side, a phone at their ear, looking right. */
export const person = (coat = '#e8b04a') => `<svg class="v-person" viewBox="0 0 48 104" aria-hidden="true"><path d="M17 66h9l3 33h-7l-3-20-3 20h-7z" fill="#1d2233"/><path d="M12 99h11v4H10zM21 99h11v4H21z" fill="#0f1220"/><path d="M12 36q10-8 20 0l3 36H9z" fill="${coat}"/><circle cx="23" cy="20" r="11" fill="#f0c39b"/><path d="M12 21q-2-15 11-15t12 9q-8 1-11-1-3 6-7 6v5z" fill="#3a2a22"/><rect x="25" y="17" width="6" height="13" rx="2" transform="rotate(14 28 23)" fill="#10131d"/><path d="M15 41q9 13 17 1l-3-13" fill="none" stroke="${coat}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 41q9 13 17 1l-3-13" fill="none" stroke="rgba(0,0,0,.16)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="29" cy="29" r="4" fill="#f0c39b"/></svg>`;
