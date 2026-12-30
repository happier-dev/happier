// Fishing. You doze on the bank; what you asked Happier to watch hangs under water on your line. Nothing happens for a while, and then it changes:
// the float goes down, the bell on the rod rings, and you hear what is new. One line in the water at a time.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, press, run, set } from '../scene.js';
import { keys } from '../voice/parts.js';

const CATCH = [
  { ask: 'Tell me when the release is live.', where: 'A box on your screen', name: 'Production', was: ['Releasing', 'Step 3 of 4'], is: ['Live', 'Step 4 of 4'], say: 'The release is live.' },
  { ask: 'Tell me when the number of boxes changes.', where: 'A browser tab', name: 'Rye bread', was: ['12 boxes', 'in stock'], is: ['7 boxes', 'in stock'], say: 'Seven boxes left.' },
  { ask: 'Tell me when Blue notes is done.', where: 'A session', by: 'claude', name: 'Blue notes', was: ['Working', 'Claude Code'], is: ['Done', 'All tests pass'], say: 'Blue notes is done. All tests pass.' },
];
const ANGLER = `<svg viewBox="0 0 260 210" aria-hidden="true"><path d="M70 96l26 74h70M96 170l-20 36M160 170l14 36M96 130l74 2" fill="none" stroke="#5a3d2a" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M70 90q-2 60 24 78h70l2-14h-54q-20-20-24-66z" fill="#33547f"/><path d="M128 148q34-10 54 6l14 40" fill="none" stroke="#1d2a3d" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/><path d="M190 196h32q2 10-6 10h-28z" fill="#3a2a22"/><path d="M84 84q34-16 48 14l6 56H102q-20-26-18-70z" fill="#e8b04a"/><path d="M112 108q12 34 42 32" fill="none" stroke="#c98f2c" stroke-width="13" stroke-linecap="round"/><g class="vfs__h"><circle cx="106" cy="62" r="23" fill="#f0c39b"/><path d="M84 62q-6-28 22-26z" fill="#3a2a22"/><g class="vfs__hat"><path d="M76 58q28-26 66 2l2 7q-36-14-70-2z" fill="#d9c08a"/><path d="M86 52q2-26 26-24 20 2 20 26-24-12-46-2z" fill="#e7d09b"/><path d="M87 48q22-9 45 2v6q-24-11-46-2z" fill="#b5432f"/></g></g></svg>`;
const T = { cast: 0.9, bite: 3, say: 3.35, end: 8 };

export const html = `<div class="vfs"><canvas aria-hidden="true"></canvas><div class="vfs__me" aria-hidden="true">${ANGLER}</div><p class="vfs__say" aria-live="polite">${CATCH[0].say}</p>
  <div class="vfs__c"><small>${CATCH[0].where}</small><p><span class="vfs__m"></span><b>${CATCH[0].name}</b><em>${CATCH[0].is[0]}</em></p><small>${CATCH[0].is[1]}</small><i>Changed</i></div></div>
  ${keys('Ask to be told', CATCH.map((c) => `“${c.ask}”`))}`;

export function mount(host) {
  const el = host.querySelector('.vfs'), canvas = el.querySelector('canvas'), me = el.querySelector('.vfs__me'), card = el.querySelector('.vfs__c'), say = el.querySelector('.vfs__say'), name = card.querySelector('b'), state = card.querySelector('em'), [where, note] = card.querySelectorAll('small'), by = card.querySelector('.vfs__m'), badge = card.querySelector(':scope > i'), asks = [...host.querySelectorAll('.v-keys button')];
  let W, H, on = 0, start = 0, now = 0, css;
  const go = (i) => { on = i; start = now; press(asks, i); const c = CATCH[i]; set(name, c.name); set(where, c.where); by.innerHTML = c.by ? mark(c.by) : ''; };
  const scene = {
    el, canvas, still: 5, threshold: 0.35,
    layout(w, h) { W = w; H = h; const v = getComputedStyle(el), g = (n) => v.getPropertyValue(n).trim(); css = { water: g('--water'), deep: g('--water-2'), glint: g('--glint'), hill: g('--hill'), hill2: g('--hill-2'), bank: g('--bank'), sun: g('--dawn') }; },
    frame(c, t) {
      now = t; const u = STILL ? 5 : t - start; if (!STILL && u > T.end) { go((on + 1) % CATCH.length); return; } const phone = W < 820, c0 = CATCH[on], bitten = u > T.bite, pull = bitten ? Math.exp(-(u - T.bite) * 0.55) : 0, jerk = STILL ? 0.4 : bitten ? pull * (0.6 + 0.4 * Math.sin(u * 17)) : 0, y = H * 0.4, out = ease(clamp(u / T.cast));
      // Hills, the sun and its road on the water.
      c.fillStyle = css.sun; c.beginPath(); c.arc(W * 0.72, y - 8, phone ? 40 : 62, 0, TAU); c.fill(); for (const [hue, h, a, s] of [[css.hill2, 74, 0.0042, 1], [css.hill, 42, 0.0068, 3]]) { c.fillStyle = hue; c.beginPath(); c.moveTo(0, y); for (let x = 0; x <= W + 12; x += 12) c.lineTo(x, y - h * (0.55 + 0.45 * Math.sin(x * a + s)) * (0.6 + 0.4 * Math.sin(x * a * 2.3 + s * 2))); c.lineTo(W, y); c.fill(); }
      c.fillStyle = css.water; c.fillRect(0, y, W, H - y); c.fillStyle = css.deep; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 20; x += 20) c.lineTo(x, y + (H - y) * 0.52 + Math.sin(x * 0.006 + t * 0.25) * 9); c.lineTo(W, H); c.fill();
      c.strokeStyle = css.sun; c.lineCap = 'round'; c.lineWidth = 3; for (let i = 0; i < 9; i++) { const w = (52 - i * 4) * (0.6 + 0.4 * Math.sin(t * 1.4 + i * 2)), x = W * 0.72 + Math.sin(i * 3.1) * 14; c.globalAlpha = 0.75 - i * 0.07; c.beginPath(); c.moveTo(x - w, y + 12 + i * 11); c.lineTo(x + w, y + 12 + i * 11); c.stroke(); } c.globalAlpha = 1;
      const m = me.getBoundingClientRect(), o = canvas.getBoundingClientRect(), bx = m.left - o.left, by0 = m.top - o.top, bank = bx + m.width * 1.06; c.fillStyle = css.bank; c.beginPath(); c.moveTo(0, by0 + m.height * 0.95); c.quadraticCurveTo(bank * 0.6, by0 + m.height * 0.93, bank, y + 34); c.quadraticCurveTo(bank + 26, y + (H - y) * 0.5, bank + 6, H); c.lineTo(0, H); c.fill();
      // The rod with its bell, the line, the float, and what hangs on it.
      const hx = bx + m.width * 0.59, hy = by0 + m.height * 0.67, tx = hx + (phone ? 96 : 230), ty = Math.max(14, hy - (phone ? 120 : 176)) + jerk * 46, fx = (phone ? W * 0.68 : W * 0.56), fy = y + 7 + (STILL ? 0 : Math.sin(t * 1.9) * 2.4) + jerk * 17;
      c.strokeStyle = '#4a2f1d'; c.lineWidth = 6; c.beginPath(); c.moveTo(hx - 16, hy + 14); c.quadraticCurveTo(hx + (tx - hx) * 0.55, hy - (hy - ty) * 0.72, tx, ty); c.stroke(); const lx = tx + (fx - tx) * out, ly = ty + (fy - ty) * out - Math.sin(Math.PI * out) * (out < 1 ? 90 : 0);
      c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(tx, ty); c.quadraticCurveTo((tx + lx) / 2, Math.max(ty, ly) - 10 + (1 - jerk) * 14, lx, ly); c.stroke(); const cy = card.offsetTop, shown = clamp((u - T.cast) / 0.4); c.globalAlpha = shown; c.beginPath(); c.moveTo(fx, fy); c.lineTo(fx, cy + 4); c.stroke(); c.globalAlpha = 1;
      if (out === 1) { c.strokeStyle = css.glint; c.lineWidth = 2; for (let i = 0; i < 3; i++) { const q = STILL ? (i + 1) / 4 : (t * (bitten ? 1.1 : 0.32) + i / 3) % 1; c.globalAlpha = (1 - q) * (bitten ? 0.9 : 0.45); c.beginPath(); c.ellipse(fx, y + 9, 14 + q * (bitten ? 92 : 46), 3 + q * (bitten ? 14 : 7), 0, 0, TAU); c.stroke(); } c.globalAlpha = 1; }
      c.save(); c.beginPath(); c.rect(0, 0, W, out < 1 ? H : y + 12); c.clip(); c.fillStyle = '#fff'; c.beginPath(); c.arc(lx, ly, 10, 0, TAU); c.fill(); c.fillStyle = '#e9473a'; c.beginPath(); c.arc(lx, ly, 10, Math.PI, TAU); c.fill(); c.fillRect(lx - 1.8, ly - 23, 3.6, 14); c.restore();
      const swing = STILL ? 0.3 : bitten ? Math.sin(u * 26) * pull : 0; c.save(); c.translate(tx - 5, ty + 4); c.rotate(swing * 0.7); c.fillStyle = '#f3c04b'; c.beginPath(); c.moveTo(-10, 21); c.quadraticCurveTo(-8, 5, 0, 3); c.quadraticCurveTo(8, 5, 10, 21); c.closePath(); c.fill(); c.beginPath(); c.arc(0, 23, 3.4, 0, TAU); c.fill(); c.restore(); if (bitten && pull > 0.12) { c.strokeStyle = '#f3c04b'; c.lineWidth = 3; for (const s of [-1, 1]) for (let i = 0; i < 2; i++) { c.globalAlpha = clamp(pull * 1.6) * (0.5 + 0.5 * Math.sin(u * 20 + i)); c.beginPath(); c.arc(tx - 5, ty + 15, 22 + i * 11, s > 0 ? -0.5 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI + 0.5); c.stroke(); } c.globalAlpha = 1; }
      card.style.left = `${fx}px`; card.style.opacity = shown; card.style.transform = `translate(-50%, ${((1 - shown) * -26 + jerk * 13).toFixed(1)}px) rotate(${(STILL ? 0 : Math.sin(t * 1.1) * 1.3 + jerk * 3).toFixed(2)}deg)`; el.toggleAttribute('data-bite', bitten); set(state, bitten ? c0.is[0] : c0.was[0]); set(note, bitten ? c0.is[1] : c0.was[1]); set(badge, bitten ? 'Changed' : 'Watching'); const told = u > T.say; say.toggleAttribute('data-on', told); if (told) set(say, c0.say);
    },
  };
  asks.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; }); go(0);
  return run(scene);
}
