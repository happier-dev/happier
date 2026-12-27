// The Bots page is drawn in one unit: a cell. The app's own dithered face is made of cells too, so a Bot and the things it works
// on share one grid, and a stage is a tiny canvas (one pixel per cell) that CSS scales up without smoothing. It costs next to nothing.
import * as F from '../../engines/face.js';
import { BOTS } from '../../engines/cast.js';
import { clamp } from '../scene.js';

const SIZE = 80; // the face is drawn this large, where one of its cells is two pixels
/** Copies of Scout in their owners' colours. */
const COPIES = { maya: 'aurora', jonas: 'lagoon', priya: 'orchid' };
const identityOf = (id) => (COPIES[id] ? F.resolveBotFaceIdentity('Scout', { body: 'crab', palette: COPIES[id] }) : BOTS[id].identity);

const drawings = new Map();
/** One face as a bitmap of cells, with the row its feet stand on. `yaw` turns the head; `t` is a moment in ms: a step while it works, the turn when it's done. */
export function drawing(id, mood = 'quiet', yaw = 0, t = 0) {
  const turn = Math.round(clamp(yaw, -0.6, 0.6) * 10) / 10, moment = mood === 'done' ? Math.round(clamp(t, 0, 1900) / 80) * 80 : mood === 'working' ? (t % 900 < 450 ? 0 : 450) : 0, key = `${id}|${mood}|${turn}|${moment}`;
  if (drawings.has(key)) return drawings.get(key);
  const identity = identityOf(id), rest = mood !== 'done' && mood !== 'working', pose = F.botFaceHeroPose(mood, moment, identity.seed, rest);
  const im = F.drawBotFaceRaster({ identity, style: 'dither', mood, size: SIZE, dpr: 1, theme: 'dark', hero: { pose: { ...pose, ty: 0, sx: 1, sy: 1, breath: 0, ...(mood === 'done' ? {} : { yaw: turn }) }, t: moment, rest } });
  const canvas = document.createElement('canvas'), n = Math.round(im.width / 2), out = new ImageData(n, n); canvas.width = canvas.height = n; let feet = 0;
  for (let y = 0; y < n; y++) { let filled = 0; for (let x = 0; x < n; x++) {
    const from = (y * 2 * im.width + x * 2) * 4, to = (y * n + x) * 4; if (im.data[from + 3] < 40) continue;
    for (let k = 0; k < 4; k++) out.data[to + k] = im.data[from + k];
    filled++;
  } if (filled > 4) feet = y + 1; } // a stray cell or two is no foot
  canvas.getContext('2d').putImageData(out, 0, 0);
  const made = { canvas, feet }; drawings.set(key, made); return made;
}

/** A Bot standing at a place: x is its middle and y the row it stands on, in cells. `lift` raises it, `squash` (1 is none) presses it down. */
export function bot(c, id, { x, y, mood = 'quiet', yaw = 0, t = 0, lift = 0, squash = 1, alpha = 1 }) {
  const d = drawing(id, mood, yaw, t), h = Math.round(d.feet * squash); c.globalAlpha = alpha;
  c.drawImage(d.canvas, 0, 0, d.canvas.width, d.feet, Math.round(x - d.canvas.width / 2), Math.round(y - h - lift), d.canvas.width, h); c.globalAlpha = 1;
}
/** A hop, `s` seconds in: it ducks, jumps and lands. */
export function hop(s, height = 7) {
  if (s < 0 || s > 0.62) return { lift: 0, squash: 1 };
  if (s < 0.09) return { lift: 0, squash: 0.88 };
  if (s < 0.5) { const k = (s - 0.09) / 0.41; return { lift: 4 * k * (1 - k) * height, squash: 1.04 }; }
  return { lift: 0, squash: 0.92 };
}

/** A stage of cells that fills its parent. `cell(width)` is the size of one cell in CSS pixels; `draw` runs again after a resize. */
export function stage(canvas, cell, draw = () => {}) {
  const c = canvas.getContext('2d'), me = { c, W: 0, H: 0, cell: 1 };
  const fit = () => {
    const box = canvas.parentElement, w = box.clientWidth, h = box.clientHeight; if (!w || !h) return;
    me.cell = cell(w); const W = Math.ceil(w / me.cell), H = Math.ceil(h / me.cell); if (W === me.W && H === me.H) return;
    me.W = canvas.width = W; me.H = canvas.height = H; canvas.style.width = `${W * me.cell}px`; canvas.style.height = `${H * me.cell}px`; draw();
  };
  me.clear = () => c.clearRect(0, 0, me.W, me.H);
  me.box = (x, y, w, h, fill) => { c.fillStyle = fill; c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
  fit(); new ResizeObserver(fit).observe(canvas.parentElement); return me;
}

// Small letters, three cells wide. A row is three bits.
const LETTERS = { 0: [7, 5, 5, 5, 7], 1: [2, 6, 2, 2, 7], 2: [7, 1, 7, 4, 7], 3: [7, 1, 7, 1, 7], 4: [5, 5, 7, 1, 1], 5: [7, 4, 7, 1, 7], 6: [7, 4, 7, 5, 7], 7: [7, 1, 1, 2, 2], 8: [7, 5, 7, 5, 7], 9: [7, 5, 7, 1, 7], z: [7, 1, 2, 4, 7], '?': [7, 1, 3, 0, 2], '!': [2, 2, 2, 0, 2], ':': [0, 2, 0, 2, 0] };
export function letters(me, text, x, y, fill, size = 1) { [...text].forEach((l, i) => (LETTERS[l] || []).forEach((row, j) => { for (let k = 0; k < 3; k++) if (row & (4 >> k)) me.box(x + (i * 4 + k) * size, y + j * size, size, size, fill); })); }
/** A picture written as rows of characters; `ink` gives each character its colour. */
export function picture(me, rows, x, y, ink) { rows.forEach((row, j) => [...row].forEach((ch, i) => { if (ink[ch]) me.box(x + i, y + j, 1, 1, ink[ch]); })); }
/** Asleep: small z's that rise and fade. */
export function snore(me, x, y, t, fill) { for (let i = 0; i < 2; i++) { const k = (t / 2.6 + i / 2) % 1; me.c.globalAlpha = Math.sin(k * Math.PI); letters(me, 'z', x + k * 5 + i, y - k * 12, fill); } me.c.globalAlpha = 1; }
