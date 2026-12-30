// A lawn as wide as the screen and a robot mower, one strip for every step of a Run. A shower is a restart: the mower stands still where it is.
// When the sun is back nothing has grown again. Press Resume, and it goes on in the strip where it stopped.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, bitmap, clamp, ease, hash, isDark, run, set } from '../scene.js';

const STEPS = ['Read the issue', 'Write the fix', 'Run the tests', 'Review the change', 'Open a pull request'];
const SAY = { run: 'Every finished strip is a finished step.', rain: 'The computer restarts. The Run is interrupted at step 3 of 5.', wait: 'Two steps are done and stay done. Nothing starts over.', on: 'It goes on where it was cut short.', done: 'Five of five. No step ran twice.' }, KEY = { run: 'Restart the computer', rain: 'Restarting', wait: 'Resume' };
export const html = `<div class="lw" data-s="done"><canvas aria-hidden="true"></canvas><ol>${STEPS.map((s) => `<li data-on>${icon('check', 14)}<span>${s}</span></li>`).join('')}</ol>
  <p class="lw__k"><button type="button" class="go"><span class="ed-reserve"><span>${KEY.run}</span>${reserveHTML(Object.values(KEY))}</span></button></p><p class="ao-t ed-reserve"><span aria-live="polite">${SAY.done}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

const ROWS = 5, STRIP = 1.75;
export function mount(host) {
  const el = host.querySelector('.lw'), canvas = el.querySelector('canvas'), key = el.querySelector('button'), label = key.querySelector('span > span'), told = el.querySelector('.ao-t > span'), steps = [...el.querySelectorAll('li')];
  let W, H, k, top, row, tall, face, state = STILL ? 'done' : 'run', at = STILL ? ROWS : 0.35, since = 0, wet = 0, planned = 2.45, touched = false;
  const go = (s) => { state = s; since = 0; el.dataset.s = s; const mode = s === 'rain' || s === 'wait' ? s : 'run'; set(label, KEY[mode]); key.disabled = s === 'rain'; set(told, SAY[s]); };
  const restart = () => { if (at >= ROWS) at = 0; go('rain'); planned = 99; };
  key.onclick = () => { touched = true; if (STILL) { if (state === 'wait') { at = ROWS; go('done'); } else { at = 2.45; go('wait'); } scene.redraw(); } else if (state === 'wait') go('on'); else restart(); };
  const box = (c, x, y, w, h, r, f) => { c.fillStyle = f; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  function mower(c, x, y, dir, t, awake) {
    c.save(); c.translate(x, y + (awake ? Math.sin(t * 34) * 0.8 : 0)); c.scale(k * dir, k); c.fillStyle = 'rgba(0,0,0,.2)'; c.beginPath(); c.ellipse(0, 4, 62, 9, 0, 0, TAU); c.fill();
    box(c, -58, -34, 112, 30, [18, 26, 8, 8], '#f2f0ea'); box(c, -58, -14, 112, 12, [0, 0, 8, 8], '#30343f'); c.fillStyle = '#e5794e'; c.beginPath(); c.moveTo(-52, -34); c.quadraticCurveTo(-44, -66, 2, -64); c.quadraticCurveTo(44, -62, 54, -28); c.lineTo(54, -22); c.lineTo(-56, -22); c.closePath(); c.fill();
    box(c, -4, -56, 46, 28, 9, '#1a1c2e'); for (const [wx, r] of [[-36, 17], [38, 11]]) { c.fillStyle = '#23262f'; c.beginPath(); c.arc(wx, -r + 6, r, 0, TAU); c.fill(); c.save(); c.translate(wx, -r + 6); c.rotate(awake ? t * 9 : 0.4); c.fillStyle = '#c9ced8'; for (let i = 0; i < 3; i++) { c.rotate(TAU / 3); c.fillRect(-1.6, -r + 4, 3.2, r - 4); } c.restore(); }
    c.save(); c.translate(19, -42); c.scale(dir, 1); c.globalAlpha = awake ? 1 : 0.3; c.drawImage(face, -10, -10, 20, 20); c.restore(); c.strokeStyle = '#30343f'; c.lineWidth = 3; c.beginPath(); c.moveTo(-30, -60); c.lineTo(-34, -80); c.stroke(); c.fillStyle = awake ? '#58d08a' : '#f4b942'; c.beginPath(); c.arc(-34, -82, 5, 0, TAU); c.fill(); c.restore();
  }
  const scene = {
    el, canvas, still: 1, threshold: 0.2,
    async layout(w, h, phone, dpr) {
      W = w; H = h; k = phone ? 0.66 : 1; top = phone ? 78 : 96; row = (H - top) / ROWS; face = await bitmap('claude', Math.round(40 * dpr), '#f09a72');
      const dark = isDark(); tall = document.createElement('canvas'); tall.width = W * dpr; tall.height = (H - top + 22) * dpr; const c = tall.getContext('2d'); c.scale(dpr, dpr); c.fillStyle = dark ? '#1d4a2a' : '#4d9a4c'; c.fillRect(0, 22, W, H);
      for (let r = 0; r < ROWS; r++) for (let i = 0; i < W / 7; i++) { const x = i * 7 + hash(i, r) * 7, y = 22 + (r + 1) * row - hash(i, r + 20) * row * 0.9, g = 11 + hash(i, r + 40) * 11, b = (hash(i, r + 60) - 0.5) * 9; c.strokeStyle = ['#1a4327', '#245a33', '#2c6a3b', '#3f8a40', '#5fae58', '#6fbd63'][(dark ? 0 : 3) + Math.floor(hash(i, r + 80) * 3)]; c.lineWidth = 2; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x, y - g * 0.6, x + b, y - g); c.stroke(); if (hash(i, r + 99) > 0.972) { c.fillStyle = '#fff'; for (let p = 0; p < 6; p++) { c.beginPath(); c.arc(x + b + Math.cos(p * 1.047) * 3.6, y - g + Math.sin(p * 1.047) * 3.6, 2.4, 0, TAU); c.fill(); } c.fillStyle = '#f4c14f'; c.beginPath(); c.arc(x + b, y - g, 2.4, 0, TAU); c.fill(); } }
    },
    frame(c, t, dt) {
      since += dt; const dark = isDark(), dry = state === 'run' || state === 'on', mows = dry && at < ROWS;
      if (!STILL) { if (mows) at = Math.min(ROWS, at + dt / STRIP); if (state === 'run' && at >= planned) restart(); if (dry && at >= ROWS) go('done'); if (state === 'rain' && since > 2) go('wait'); if (state === 'wait' && since > (touched ? 6 : 2)) go('on'); if (state === 'done' && since > 3.4) { at = 0; planned = 2.45; touched = false; go('run'); } }
      wet += ((state === 'rain' ? 1 : 0) - wet) * clamp(dt * 5); const n = Math.min(ROWS - 1, Math.floor(at)), f = clamp(at - n), dir = n % 2 ? -1 : 1, grown = state === 'done' && since > 2.8 && !STILL ? ease((since - 2.8) / 0.6) : 0;
      // The hedge and the trees behind it.
      c.fillStyle = dark ? '#1c5236' : '#3c7f4a'; for (let x = -20; x < W + 40; x += 92) { c.beginPath(); c.ellipse(x, top - 16, 62, 34 + hash(x) * 16, 0, 0, TAU); c.fill(); } c.fillRect(0, top - 18, W, 20);
      // What is cut lies in light stripes; the rest still stands.
      for (let r = 0; r < ROWS; r++) { c.fillStyle = r % 2 ? (dark ? '#4a9150' : '#a6dd86') : (dark ? '#3f8447' : '#93d277'); c.fillRect(0, top + r * row, W, row + 1); }
      const dpr = tall.width / W, part = (r, a, b, o = 1) => { if (b - a < 1) return; c.globalAlpha = o; const y0 = r ? 22 + r * row - 6 : 0, y1 = 22 + (r + 1) * row; c.drawImage(tall, a * dpr, y0 * dpr, (b - a) * dpr, (y1 - y0) * dpr, a, top - 22 + y0, b - a, y1 - y0); c.globalAlpha = 1; }, edge = -90 * k + (W + 180 * k) * f;
      for (let r = 0; r < ROWS; r++) { if (grown) part(r, 0, W, grown); else if (at >= ROWS || r < n) continue; else if (r > n) part(r, 0, W); else if (dir > 0) part(r, clamp(edge + 34 * k, 0, W), W); else part(r, 0, clamp(W - edge - 34 * k, 0, W)); }
      const x = dir > 0 ? edge : W - edge, y = top + (n + 0.86) * row; if (at < ROWS) { if (mows) { c.fillStyle = dark ? '#6fbd63' : '#3f8a40'; for (let i = 0; i < 9; i++) { const p = (t * 2.4 + i / 9) % 1; c.globalAlpha = 1 - p; c.fillRect(x - dir * (50 + p * 60) * k, y - (12 + Math.sin(p * 3.1) * (18 + i * 3)) * k, 5, 2.5); } c.globalAlpha = 1; } mower(c, x, y, dir, t, mows); }
      if (wet > 0.02) { c.fillStyle = `rgba(24,38,66,${(0.42 * wet).toFixed(3)})`; c.fillRect(0, 0, W, H); c.strokeStyle = `rgba(206,228,255,${(0.75 * wet).toFixed(3)})`; c.lineWidth = 2; c.beginPath(); for (let i = 0; i < W / 13; i++) { const p = (t * (1.9 + hash(i, 2)) + hash(i, 3)) % 1, rx = hash(i, 1) * W - p * 30, ry = p * (H + 40) - 30; c.moveTo(rx, ry); c.lineTo(rx - 5, ry + 22); } c.stroke();
        c.fillStyle = `rgba(226,232,242,${wet.toFixed(3)})`; for (let i = 0; i < W / 120 + 2; i++) { c.beginPath(); c.ellipse(i * 120 - 20, 2 - (1 - wet) * 50, 92, 26 + hash(i, 5) * 20, 0, 0, TAU); c.fill(); } }
      steps.forEach((s, i) => { s.toggleAttribute('data-on', (at >= i + 1 || at >= ROWS) && !grown); s.toggleAttribute('data-now', i === n && at < ROWS); });
    },
  };
  if (!STILL) go('run'); return run(scene);
}
