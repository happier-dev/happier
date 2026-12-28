// A walk, seen from above. What you say stays behind in your footsteps, and so do the answers. Mute, and only the footsteps go on.
import { STILL, TAU, clamp, hash, ink, isDark, run, set } from '../scene.js';

const TALK = [
  ['you', 'Make the retries wait a little longer each time.'], ['happier', 'Done. Eleven tests pass and one fails.'], ['you', 'Which one?'], ['happier', 'The one where two events arrive at once. Shall I fix it?'], ['you', 'Yes, and tell me when it’s green.'], ['happier', 'All twelve pass. The change is ready for your review.'],
];
const PACE = 118, STRIDE = 44, FROM = 134;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/><path class="vw__x" d="M4 4l16 16"/></svg>', END = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 14.5c5-4.6 12-4.6 17 0l-1.8 2.3-3.6-1.3v-2.7c-2-.6-4.200-.6-6.200 0v2.700l-3.600 1.300z"/></svg>';

export const html = `<div class="vw"><canvas class="vw__c" aria-hidden="true"></canvas><ol class="vw__l">${TALK.map(([who, text]) => `<li><b>${who === 'you' ? 'You' : 'Happier'}</b> ${text}</li>`).join('')}</ol>
  <div class="vw__i"><i class="vw__o" aria-hidden="true"></i><p><span><b data-state>Speaking</b> <span class="tnum" data-time>2:14</span></span><small data-quote>“${TALK[0][1]}”</small></p><button type="button" aria-pressed="false" aria-label="Mute" data-mute>${MIC}</button><button type="button" aria-label="Hang up" data-end>${END}</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.vw'), state = el.querySelector('[data-state]'), time = el.querySelector('[data-time]'), quote = el.querySelector('[data-quote]'), mute = el.querySelector('[data-mute]'), end = el.querySelector('[data-end]');
  el.toggleAttribute('data-live', true); // the words are on the trail from here on; the list stays for screen readers
  let W = 0, H = 0, font = '', big = 34, glyphs = [], head = 0, line = 0, letter = 0, pen = 0, muted = false, over = false, spent = FROM, widths = new Map();
  const y = (x) => H * 0.5 + Math.sin(x / 270) * H * 0.17 + Math.sin(x / 113 + 2) * H * 0.045, slope = (x) => Math.atan2(y(x + 3) - y(x - 3), 6);
  const wide = (c, ch) => { if (!widths.has(ch)) { c.font = font; widths.set(ch, c.measureText(ch).width - big * 0.035); } return widths.get(ch); };
  /** Say everything up to where you have walked. */
  const speak = (c) => { while (!muted && !over && pen < head - 34) { const [who, text] = TALK[line]; if (letter >= text.length) { line = (line + 1) % TALK.length; letter = 0; pen += 74; continue; } const ch = text[letter++], w = wide(c, ch); if (ch !== ' ') glyphs.push([ch, pen + w / 2, who]); pen += w; } if (muted || over) pen = Math.max(pen, head - 20); if (glyphs.length > 320) glyphs = glyphs.slice(-260); };
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.2, still: 0,
    layout(w, h, phone) { W = w; H = h; big = phone ? 25 : clamp(w / 48, 27, 36); font = `400 ${big}px ${getComputedStyle(el).fontFamily}`; widths = new Map(); if (!head) { head = w * 0.8; pen = 20; } },
    frame(c, t, dt) {
      head += STILL ? 0 : PACE * dt; if (!over) spent += dt; speak(c);
      const cam = head - W * (W < 820 ? 0.86 : 0.8), fade = (x) => clamp((x - cam) / (W * 0.2));
      for (let i = Math.floor(cam / STRIDE); i * STRIDE < head - 8; i++) { const x = i * STRIDE, side = i % 2 ? 1 : -1, a = slope(x); c.save(); c.translate(x - cam, y(x) + 20); c.rotate(a); c.translate(0, side * 9); c.fillStyle = ink(0.34 * fade(x)); c.beginPath(); c.ellipse(4, 0, 8.5, 4.6, 0, 0, TAU); c.fill(); c.beginPath(); c.ellipse(-9, 0, 4.6, 3.7, 0, 0, TAU); c.fill(); c.restore(); }
      c.font = font; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; const mine = isDark() ? '255,255,255' : '20,18,15', theirs = isDark() ? '244,183,108' : '166,82,8';
      for (const [ch, x, who] of glyphs) { const sx = x - cam; if (sx < -30 || sx > W + 30) continue; c.save(); c.translate(sx, y(x) - 14); c.rotate(slope(x)); c.fillStyle = `rgba(${who === 'you' ? mine : theirs},${(0.06 + 0.94 * fade(x)).toFixed(3)})`; c.fillText(ch, 0, 0); c.restore(); }
      // The voice itself: a small ball of dots that swells while somebody talks.
      if (!over) { const x = head - cam + 26, loud = muted ? 0.3 : 0.8 + 0.2 * Math.sin(t * 9) * Math.sin(t * 3.7), R = 15 + loud * 6; for (let i = 0; i < 84; i++) { const z = 1 - ((i + 0.5) / 84) * 2, a = i * 2.39996 + t * 0.7, q = Math.sqrt(1 - z * z), depth = Math.sin(a) * q; if (depth < -0.2) continue; const k = (z + 1) / 2; c.fillStyle = `rgba(${Math.round(255 - 130 * k)},${Math.round(178 - 70 * k)},${Math.round(80 + 150 * k)},${(muted ? 0.4 : 0.55 + depth * 0.45).toFixed(2)})`; c.beginPath(); c.arc(x + Math.cos(a) * q * R, y(head + 26) - 4 + z * R, 1.1 + depth * 0.7 + hash(i) * 0.3, 0, TAU); c.fill(); } }
      const [who, text] = TALK[line]; set(state, over ? 'Call ended' : muted ? 'Muted' : who === 'you' ? 'Listening' : 'Speaking'); set(time, clock(spent)); set(quote, over ? 'Claude keeps working. Read it when you sit down.' : muted ? 'Only your footsteps now.' : `“${text}”`);
    },
  };
  run(scene);
  mute.onclick = () => { if (over) return; muted = !muted; mute.setAttribute('aria-pressed', String(muted)); mute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute'); letter = 0; scene.redraw(); };
  end.onclick = () => { over = !over; muted = false; mute.setAttribute('aria-pressed', 'false'); if (!over) { spent = 0; line = letter = 0; } mute.disabled = over; el.toggleAttribute('data-over', over); end.setAttribute('aria-label', over ? 'Talk again' : 'Hang up'); scene.redraw(); };
}
