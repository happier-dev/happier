// A sound studio's program over the whole screen, with more knobs than anybody can read. You ask, and Voice draws on it: a ring round the one
// you need, a number for each step. Then draw yourself: put a ring round anything, and it says what that does. Your pen is red, Voice's is blue.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run, set, typed } from '../scene.js';
import { keys, paintVoice } from './parts.js';
import { bar, menubar } from './shell.js';

/** One channel, 108 by 316: every control with its place, its size, and what Voice says about it. `n` is the channel's name. */
const PARTS = {
  gain: { at: [54, 56], r: 18, label: 'Gain', is: (n) => `Gain. It makes ${n} louder before anything else happens to the sound.` },
  high: { at: [30, 112], r: 12, label: 'High', is: (n) => `The high tones of ${n}. Up is clear and sharp, down is soft.` }, low: { at: [78, 112], r: 12, label: 'Low', is: (n) => `The low tones of ${n}. Turn it down when a voice sounds muffled.` },
  cut: { at: [30, 149], w: 42, label: 'Cut', is: (n) => `Low cut. It takes hum and footsteps out of ${n}.` }, even: { at: [78, 149], w: 42, label: 'Even', is: (n) => `It evens out ${n}: quiet words come up, loud ones come down.` },
  pan: { at: [30, 192], r: 12, label: 'Pan', is: (n) => `Pan. It moves ${n} towards your left or your right ear.` }, mute: { at: [30, 234], w: 34, label: 'Mute', is: (n) => `Mute. You won’t hear ${n} until you press it again.` },
  solo: { at: [30, 262], w: 34, label: 'Solo', is: (n) => `Solo. You hear ${n} and nothing else.` }, fader: { at: [78, 230], h: 108, label: '', is: (n) => `The volume of ${n} in the finished recording.` },
};
const HUES = ['#e58a63', '#8fb0ff', '#7cbf9a', '#e0b655', '#c78fd0', '#e27f8f'], NAMES = ['Rain', 'Oven', 'Bell', 'Crowd', 'Piano', 'Street', 'Applause', 'Maya', 'Jonas', 'Phone', 'Music', 'Room', 'Kettle', 'Steps', 'Choir', 'Guitar', 'Drums', 'Bass', 'Birds', 'Tram', 'Door', 'Radio'];
const MAYA = 7, SW = 108, SH = 316;
const ASKS = [
  { ask: 'My voice is too quiet. What do I turn?', marks: [[MAYA, 'gain'], [MAYA, 'even']], say: 'Turn 1 to the right, then press 2. It keeps you at one level.', act: 'Do it for me', done: 'Done. You’re as loud as Jonas.' },
  { ask: 'There’s a hum on the phone call.', marks: [[MAYA + 2, 'cut'], [MAYA + 2, 'low']], say: 'Press 1. If it still hums, turn 2 to the left.', act: 'Do it for me', done: 'Done. The hum is gone.' },
  { ask: 'What does this do?', yours: [MAYA + 1, 'pan'], say: PARTS.pan.is('Jonas') },
];
const T = { ask: 1, mark: 1.05, each: 0.75, say: 1.3, end: 8.5 };
const EVERY = [...ASKS.flatMap((a) => [a.say, a.done || '']), PARTS.gain.is('Applause'), PARTS.even.is('Applause')];

export const html = `<div class="vbu">${menubar('Studio', ['File', 'Edit', 'Track', 'Mix', 'View', 'Window', 'Help'])}<div class="vbu__s"><canvas aria-hidden="true"></canvas>
  ${bar(ASKS[0].ask, `<div class="vfi__a"><p class="ed-reserve"><span aria-live="polite">${ASKS[0].say}</span>${reserveHTML(EVERY)}</p><button type="button" class="is-on">Do it for me</button></div>`)}</div></div>
  ${keys('Ask about the screen', [...ASKS.slice(0, 2).map((a) => `“${a.ask}”`), 'Draw a ring yourself'])}`;

export function mount(host) {
  const el = host.querySelector('.vbu'), canvas = el.querySelector('canvas'), says = el.querySelector('.vfi__a p span'), act = el.querySelector('.vfi__a button'), you = el.querySelector('.vx-bar__you span'), asks = [...host.querySelectorAll('.v-keys button')];
  let W, H, top, left, n, base = null, dpr = 1, on = 0, start = 0, now = 0, done = 0, mine = null, drawing = null; paintVoice(el);
  const nameOf = (s) => NAMES[((s % NAMES.length) + NAMES.length) % NAMES.length], place = ([s, p]) => [left + (s - MAYA) * SW + PARTS[p].at[0], top + PARTS[p].at[1]], half = (p) => { const q = PARTS[p]; return q.r ? [q.r + 12, q.r + 14] : q.h ? [22, 60] : [q.w / 2 + 11, 20]; };
  const go = (i, t = now) => { on = i; start = t; done = 0; mine = null; press(asks, i); };
  /** A ring somebody drew by hand: a bit more than once round, and never quite closed. */
  const loop = (cx, cy, rx, ry, seed) => Array.from({ length: 48 }, (_, i) => { const k = i / 47, a = -2.2 + k * TAU * 1.09, d = 1 + 0.07 * Math.sin(a * 2 + seed) + 0.07 * (k - 0.5); return [cx + Math.cos(a) * rx * d, cy + Math.sin(a) * ry * d]; });
  function stroke(c, pts, k, hue, width = 4.5) { const m = Math.max(2, Math.round(pts.length * k)); if (k <= 0) return; c.lineCap = c.lineJoin = 'round'; for (const [w, s] of [[width + 4, 'rgba(0,0,0,.45)'], [width, hue]]) { c.lineWidth = w; c.strokeStyle = s; c.beginPath(); pts.slice(0, m).forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y)); c.stroke(); } }
  const knob = (c, x, y, r, v, hue) => { c.lineWidth = 3; c.lineCap = 'round'; c.strokeStyle = '#17181b'; c.beginPath(); c.arc(x, y, r + 3.5, 0.75 * Math.PI, 2.25 * Math.PI); c.stroke(); c.strokeStyle = hue; c.beginPath(); c.arc(x, y, r + 3.5, 0.75 * Math.PI, (0.75 + 1.5 * v) * Math.PI); c.stroke(); c.fillStyle = '#4b4e56'; c.beginPath(); c.arc(x, y, r - 1, 0, TAU); c.fill(); c.fillStyle = '#5b5f68'; c.beginPath(); c.arc(x, y - 1, r - 4, 0, TAU); c.fill(); const a = (0.75 + 1.5 * v) * Math.PI; c.strokeStyle = '#fff'; c.lineWidth = 2.4; c.beginPath(); c.moveTo(x + Math.cos(a) * r * 0.35, y + Math.sin(a) * r * 0.35); c.lineTo(x + Math.cos(a) * (r - 3), y + Math.sin(a) * (r - 3)); c.stroke(); };
  const box = (c, x, y, w, h, fill, r = 5) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  const button = (c, x, y, w, label, lit) => { box(c, x - w / 2, y - 10, w, 20, lit || '#44474f', 5); c.fillStyle = lit ? '#141518' : '#d4d6db'; c.fillText(label, x, y + 4); };
  /** Everything that never changes, drawn once. */
  function paint() {
    base = document.createElement('canvas'); base.width = W * dpr; base.height = H * dpr; const c = base.getContext('2d'); c.scale(dpr, dpr); c.textAlign = 'center';
    box(c, 0, 0, W, H, '#26282c', 0); box(c, 0, 0, W, 44, '#303338', 0); for (let i = 0; i < Math.floor(W / 46); i++) { if (Math.abs(i * 46 + 34 - W / 2) < 92) continue; box(c, 18 + i * 46, 10, 32, 24, '#41444c', 6); c.strokeStyle = '#c3c6cc'; c.lineWidth = 1.7; c.beginPath(); const x = 34 + i * 46, k = Math.floor(hash(i, 2) * 5); if (k === 0) c.arc(x, 22, 5, 0, TAU); if (k === 1) { c.moveTo(x - 4, 16); c.lineTo(x + 5, 22); c.lineTo(x - 4, 28); c.closePath(); } if (k === 2) c.rect(x - 5, 17, 10, 10); if (k === 3) { c.moveTo(x - 6, 26); c.lineTo(x, 17); c.lineTo(x + 6, 26); } if (k === 4) { c.moveTo(x - 6, 18); c.lineTo(x + 6, 18); c.moveTo(x - 6, 22); c.lineTo(x + 6, 22); c.moveTo(x - 6, 26); c.lineTo(x + 2, 26); } c.stroke(); }
    box(c, W / 2 - 68, 8, 136, 28, '#17181b', 7);
    const lanes = Math.floor((top - 62) / 26); for (let l = 0; l < lanes; l++) { const y = 54 + l * 26; let x = -hash(l, 4) * 200; for (let q = 0; x < W; q++) { const w = 90 + hash(l * 9 + q, 6) * 300, hue = HUES[l % 6]; c.globalAlpha = 0.34; box(c, x, y, w - 4, 22, hue, 4); c.globalAlpha = 0.8; c.fillStyle = hue; for (let b = 4; b < w - 8; b += 3) { const v = 2 + hash(x + b, l) * 15 * (0.4 + 0.6 * Math.abs(Math.sin(b * 0.045 + q))); c.fillRect(x + b, y + 11 - v / 2, 1.8, v); } x += w + hash(l + q, 7) * 60; } } c.globalAlpha = 1;
    for (let s = MAYA - Math.ceil(left / SW); left + (s - MAYA) * SW < W; s++) {
      const x = left + (s - MAYA) * SW, hue = HUES[((s % 6) + 6) % 6]; box(c, x + 2, top, SW - 4, SH, '#33363c', 7); box(c, x + 2, top, SW - 4, 24, hue, 7); c.fillStyle = '#17181b'; c.font = '600 12.5px Inter, sans-serif'; c.fillText(nameOf(s), x + SW / 2, top + 16.5);
      c.font = '500 10.5px Inter, sans-serif'; c.fillStyle = '#a5a8b0'; for (const p of ['gain', 'high', 'low', 'pan']) { const q = PARTS[p]; c.fillText(q.label, x + q.at[0], top + q.at[1] + q.r + 14); }
      for (const p of ['high', 'low', 'pan']) knob(c, x + PARTS[p].at[0], top + PARTS[p].at[1], 12, p === 'low' && s === MAYA + 2 ? 0.8 : 0.3 + hash(s, p.length + 3) * 0.45, hue); c.font = '500 11px Inter, sans-serif';
      for (const p of ['mute', 'solo']) button(c, x + PARTS[p].at[0], top + PARTS[p].at[1], 34, PARTS[p].label[0], p === 'mute' && hash(s, 21) > 0.82 && ![0, 1, 2].includes(s - MAYA) && '#e07a6c');
      box(c, x + 75, top + 176, 5, 112, '#17181b', 3); box(c, x + 94, top + 176, 7, 112, '#17181b', 3);
    }
  }
  const scene = {
    el, canvas, still: T.end - 1, threshold: 0.35,
    layout(w, h, phone, d) { W = w; H = h; dpr = d; top = h - SH - 6; n = Math.ceil(w / SW); left = phone ? 62 : Math.round(w / 2 - SW * 1.5); paint(); },
    frame(c, t) {
      now = t; let u = STILL ? T.end - 1 : t - start; if (!STILL && u > T.end + (done ? 2.5 : 0) + (on === 2 ? 3 : 0) && !drawing) { go((on + 1) % 3); u = 0; }
      const a = ASKS[on]; c.drawImage(base, 0, 0, W, H); c.textAlign = 'center'; const fixed = done ? ease((t - done) / 0.6) : 0;
      c.fillStyle = '#7fe0a5'; c.font = '500 15px "Geist Mono", ui-monospace, monospace'; const sec = STILL ? 41 : t % 60; c.fillText(`00:12:${String(Math.floor(sec)).padStart(2, '0')}.${Math.floor((sec % 1) * 10)}`, W / 2, 27);
      const head = STILL ? W * 0.3 : (t * 22 + W * 0.2) % W; c.fillStyle = '#fff'; c.fillRect(head, 48, 1.5, top - 56);
      for (let s = MAYA - Math.ceil(left / SW); left + (s - MAYA) * SW < W; s++) {
        const x = left + (s - MAYA) * SW, hue = HUES[((s % 6) + 6) % 6], me = s === MAYA, call = s === MAYA + 2, up = me && on === 0 ? fixed : 0, v = me ? lerp(0.12, 0.62, up) : 0.35 + hash(s, 8) * 0.4; knob(c, x + 54, top + 56, 18, v, hue); c.font = '500 11px Inter, sans-serif';
        button(c, x + 30, top + 149, 42, 'Cut', (call ? on === 1 && fixed > 0.5 : hash(s, 31) > 0.7) && '#8fd6a8'); button(c, x + 78, top + 149, 42, 'Even', (me ? on === 0 && fixed > 0.8 : hash(s, 33) > 0.66) && '#8fd6a8');
        const loud = (me ? lerp(0.16, 0.74, up) : 0.4 + hash(s, 8) * 0.35) * (STILL ? 0.9 : 0.72 + 0.28 * Math.sin(t * (5 + hash(s, 3) * 4) + s) * Math.sin(t * 2.7 + s * 2)); for (let b = 0; b < 14; b++) { c.fillStyle = b / 14 < loud ? (b > 11 ? '#e07a6c' : b > 9 ? '#e0b655' : '#6fcf97') : '#24262a'; c.fillRect(x + 95, top + 279 - b * 7.6, 5, 5.6); }
        const y = top + 262 - (0.3 + hash(s, 12) * 0.5) * 78; box(c, x + 64, y - 8, 27, 17, '#d6d8dd', 4); c.fillStyle = '#4b4e56'; c.fillRect(x + 66, y - 0.5, 23, 1.6);
      }
      const css = '#8fb0ff', red = '#ff5b4d', ring = (target, k, hue, num) => { const [x, y] = place(target), [rx, ry] = half(target[1]); stroke(c, loop(x, y + (PARTS[target[1]].r ? 5 : 0), rx, ry, x), k, hue); if (num && k > 0.9) { c.fillStyle = hue; c.beginPath(); c.arc(x - rx - 4, y - ry + 3, 12, 0, TAU); c.fill(); c.fillStyle = '#10141f'; c.font = '600 14px Inter, sans-serif'; c.fillText(num, x - rx - 4, y - ry + 8); } };
      const lit = mine ? (mine.best ? [mine.best] : []) : a.yours ? [a.yours] : a.marks, dim = (mine ? 0.5 * ease((t - mine.at) / 0.4) : 0.58 * ease((u - 0.8) / 0.5)) * (lit.length ? 1 - fixed * 0.8 : 0);
      if (dim > 0) { c.fillStyle = `rgba(22,23,26,${dim})`; c.beginPath(); c.rect(0, 0, W, H); lit.forEach((m) => { const [x, y] = place(m), [rx, ry] = half(m[1]); c.moveTo(x + rx, y + 5); c.ellipse(x, y + 5, rx, ry, 0, 0, TAU, true); }); c.fill('evenodd'); }
      if (!mine && !a.yours) { const [x, y] = place(a.marks[0]), k = clamp((u - 0.75) / 0.4), y0 = Math.min(y - 60, 176), pts = Array.from({ length: 24 }, (_, i) => { const q = i / 23; return [x - 74 * (1 - q) ** 1.6 - 18 * Math.sin(Math.PI * q) - 26, lerp(y0, y - 14, q)]; }), [ex, ey] = pts[23]; stroke(c, pts, k, css); if (k === 1) stroke(c, [[ex - 14, ey - 9], [ex, ey], [ex - 1, ey - 17]], 1, css); }
      if (mine) stroke(c, mine.pts, 1, red); else if (a.yours) ring(a.yours, clamp((u - 0.35) / 0.6), red); else a.marks.forEach((m, i) => ring(m, clamp((u - T.mark - i * T.each) / 0.45), css, String(i + 1)));
      typed(you, a.ask, STILL || mine ? 1 : u / T.ask); const text = mine ? mine.say : done ? a.done : a.say, from = mine ? mine.at : done || start + T.say; typed(says, text, STILL ? 1 : (t - from) / 0.8); act.inert = !a.act || !!done || u < T.say; act.toggleAttribute('data-off', !a.act || !!done || u < T.say);
    },
  };
  /** What the ring you drew is about: the control nearest to its middle. */
  function about(pts) {
    const [cx, cy] = [0, 1].map((k) => (Math.min(...pts.map((p) => p[k])) + Math.max(...pts.map((p) => p[k]))) / 2); let best = null, dist = 1e9;
    for (let s = MAYA - Math.ceil(left / SW); left + (s - MAYA) * SW < W; s++) for (const p of Object.keys(PARTS)) { const [x, y] = place([s, p]), d = Math.hypot(x - cx, (y - cy) * (PARTS[p].h ? 0.4 : 1)); if (d < dist) { dist = d; best = [s, p]; } }
    if (cy < top - 20) return { best: null, say: cy < 44 ? 'Those are the tools: play, cut, zoom. Ask me for one, and I’ll ring it.' : 'That’s your recording, one line for each sound.' }; return { best, say: PARTS[best[1]].is(nameOf(best[0])) };
  }
  const spot = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch' || e.button) return; drawing = [spot(e)]; canvas.setPointerCapture(e.pointerId); if (on !== 2) go(2); mine = { pts: drawing, say: '', at: now }; scene.redraw(); });
  canvas.addEventListener('pointermove', (e) => { if (!drawing) return; drawing.push(spot(e)); if (STILL) scene.redraw(); });
  const finish = (pts) => { if (on !== 2) go(2); let { best, say } = about(pts); const far = Math.max(...pts.map(([x, y]) => Math.hypot(x - pts[0][0], y - pts[0][1]))); if (far < 14 && best) { const [x, y] = place(best), [rx, ry] = half(best[1]); pts = loop(x, y + (PARTS[best[1]].r ? 5 : 0), rx, ry, x); } mine = { pts, say, best, at: now }; start = now - 2; drawing = null; scene.redraw(); };
  canvas.addEventListener('pointerup', (e) => { if (drawing) finish(drawing); }); canvas.addEventListener('pointercancel', () => { drawing = null; }); canvas.addEventListener('click', (e) => { if (e.pointerType === 'touch') finish([spot(e)]); });
  act.onclick = () => { done = now || 0.01; start = Math.min(start, now - T.end + 3); scene.redraw(); };
  asks.forEach((b, i) => { b.onclick = () => { go(i); scene.redraw(); }; });
  return run(scene);
}
