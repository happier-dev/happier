// Dot icons: a 24-unit line icon rendered as halftone dots, in the same dot language as the planet, the field and the
// card art. The icon is drawn once into a grey value map with a little depth (a back face pushed down and to the right,
// the face, then the strokes on top), and every lattice point becomes a dot whose radius follows the value there.
// Pure function of its inputs: painted once per theme and size, no animation, no state between paints.
//
// Icon markup is the same small SVG subset the page's line icons use: <path d>, <rect x y width height rx>, <circle cx cy r>.
// A closed shape (rect, circle, or a path ending in z) gets a face; open paths are strokes only.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** The page's dot ink per theme, [r, g, b]: warm paper-white on dark, crisp near-black (#18181b) on light. Every dot icon,
    brand mark and morph reads it here. Anything but 'light' is the dark theme. */
export const DOT_INK = { dark: [238, 232, 222], light: [24, 24, 27] };
export const dotInk = (theme) => (theme === 'light' ? DOT_INK.light : DOT_INK.dark);

function parse(markup) {
  const out = []; const re = /<(path|rect|circle)\b([^>]*)\/?>/g; let m;
  const attr = (s, k) => { const r = new RegExp(`\\b${k}="([^"]*)"`).exec(s); return r ? r[1] : null; };
  while ((m = re.exec(markup))) {
    const [, tag, a] = m; const p = new Path2D(); let closed = false;
    if (tag === 'path') { const d = attr(a, 'd') || ''; p.addPath(new Path2D(d)); closed = /z\s*$/i.test(d.trim()); }
    else if (tag === 'rect') { const x = +attr(a, 'x') || 0, y = +attr(a, 'y') || 0, w = +attr(a, 'width'), h = +attr(a, 'height'), rx = +(attr(a, 'rx') || 0); p.roundRect(x, y, w, h, rx); closed = true; }
    else { p.arc(+attr(a, 'cx'), +attr(a, 'cy'), +attr(a, 'r'), 0, Math.PI * 2); closed = +attr(a, 'r') > 1.4; }
    out.push({ p, closed });
  }
  return out;
}

const geomCache = new Map();
const dotsCache = new Map();
let scratchCanvas = null;
let scratchCtx = null;

function getScratchContext(N) {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
    scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (scratchCanvas.width !== N || scratchCanvas.height !== N) {
    scratchCanvas.width = N;
    scratchCanvas.height = N;
  }
  return scratchCtx;
}

function sampleDotIconGeometry(markup, { size, pitch, depth, weight }) {
  const key = `${markup}|${size}|${pitch}|${depth}|${weight}`;
  const cached = geomCache.get(key);
  if (cached) return cached;
  const shapes = parse(markup);
  // Value map at 4 samples per dot.
  const N = Math.ceil((size / pitch) * 4);
  const m = getScratchContext(N);
  m.setTransform(1, 0, 0, 1, 0, 0);
  m.fillStyle = '#000'; m.fillRect(0, 0, N, N);
  const k = N / 26; // 1 unit of margin around the 24-unit icon
  m.setTransform(k, 0, 0, k, k * 1, k * 1); m.lineCap = 'round'; m.lineJoin = 'round';
  // back face: the shapes pushed by `depth`, a few steps so the extrusion reads as a solid side
  const steps = 8;
  for (let s = steps; s >= 1; s--) {
    const off = (depth * s) / steps; m.save(); m.translate(off * 0.7, off);
    const v = 70 + (1 - s / steps) * 40;
    for (const sh of shapes) { if (sh.closed) { m.fillStyle = `rgb(${v},${v},${v})`; m.fill(sh.p); } m.strokeStyle = `rgb(${v},${v},${v})`; m.lineWidth = weight; m.stroke(sh.p); }
    m.restore();
  }
  // face: lit from the top left
  const g = m.createLinearGradient(2, 2, 22, 22); g.addColorStop(0, 'rgb(170,170,170)'); g.addColorStop(1, 'rgb(96,96,96)');
  for (const sh of shapes) if (sh.closed) { m.fillStyle = g; m.fill(sh.p); }
  m.strokeStyle = '#fff'; m.lineWidth = weight;
  for (const sh of shapes) m.stroke(sh.p);
  const px = m.getImageData(0, 0, N, N).data;
  const cols = Math.floor(size / pitch);
  const cells = [];
  for (let j = 0; j < cols; j++) for (let i = 0; i < cols; i++) {
    // average the 4x4 samples under this dot
    let v = 0; const x0 = i * 4, y0 = j * 4;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) v += px[((y0 + y) * N + x0 + x) * 4];
    v /= 16 * 255; if (v < 0.05) continue;
    // halftone: radius follows the value; the faintest tones dither so a side never turns into grey fog
    if (v < 0.3 && (BAYER[(j & 3) * 4 + (i & 3)] + 0.5) / 16 > v / 0.3) continue;
    const r = pitch * 0.5 * Math.max(0.42, Math.sqrt(v));
    cells.push({ i, j, x: (i + 0.5) * pitch, y: (j + 0.5) * pitch, r, v });
  }
  const entry = { cols, cells };
  geomCache.set(key, entry);
  return entry;
}

/**
 * Paint `markup` into `canvas` as dots. Options: size (css px), theme, pitch (css px between dots), depth (units the
 * back face is pushed), weight (stroke width in icon units), accent (0..1 warm tint on the lit face).
 */
export function paintDotIcon(canvas, markup, opts = {}) {
  const { size = 64 } = opts; const dpr = Math.min(2, window.devicePixelRatio || 1);
  const dots = dotIconDots(markup, opts);
  const w = Math.round(size * dpr), h = Math.round(size * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  canvas.style.width = size + 'px'; canvas.style.height = size + 'px';
  const c = canvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, size, size);
  const byFill = new Map();
  for (const d of dots) {
    let bucket = byFill.get(d.fill);
    if (!bucket) { bucket = []; byFill.set(d.fill, bucket); }
    bucket.push(d);
  }
  for (const [fill, bucket] of byFill) {
    c.fillStyle = fill;
    c.beginPath();
    for (const d of bucket) { c.moveTo(d.x + d.r, d.y); c.arc(d.x, d.y, d.r, 0, Math.PI * 2); }
    c.fill();
  }
}
/** The dots paintDotIcon draws, as data: [{ x, y, r, fill, v }] in css px of a `size` square. engines/stepmorph.js flies glyphs to them. */
export function dotIconDots(markup, { size = 64, theme = 'dark', pitch = 2.5, depth = 1.4, weight = 1.9, accent = 0 } = {}) {
  const cacheKey = `${markup}|${size}|${pitch}|${depth}|${weight}|${theme}|${accent}`;
  const hit = dotsCache.get(cacheKey);
  if (hit) return hit;
  const { cols, cells } = sampleDotIconGeometry(markup, { size, pitch, depth, weight });
  const dark = theme !== 'light';
  const ink = dotInk(theme);
  const warm = dark ? [255, 186, 112] : ink; // light: icons stay the text colour, no warm accent (owner, round 12)
  const alphaFloor = dark ? 0.42 : 0.72; // light: dense enough to read as the text ink rather than grey
  const out = cells.map(({ i, j, x, y, r, v }) => {
    const w = accent * Math.max(0, (v - 0.5) * 2) * (1 - (i + j) / (2 * cols));
    const rCol = Math.round(ink[0] + (warm[0] - ink[0]) * w);
    const gCol = Math.round(ink[1] + (warm[1] - ink[1]) * w);
    const bCol = Math.round(ink[2] + (warm[2] - ink[2]) * w);
    return { x, y, r, v, fill: `rgba(${rCol},${gCol},${bCol},${(alphaFloor + (1 - alphaFloor) * v).toFixed(3)})` };
  });
  dotsCache.set(cacheKey, out);
  return out;
}

// ── Marks: a real logo or filled glyph as dots. Line icons above are drawn from strokes; a brand mark is a filled shape we
// must not redraw, so it is rasterised from its own SVG and every lattice point takes the coverage under it. The result is a
// plain list of dots, so a page can paint it once (paintMark) or disturb a few of them (engines/marks.js).
const markCache = new Map();
/** viewBox: "minX minY w h". Resolves to { dots: [x, y, r, v, ...] in css px, size, pitch }. */
/** `src`: a monochrome raster mark (a plugin's own brand.png) in place of markup; its alpha is read the same way. */
export function markDots(markup, viewBox, { size = 48, pitch = 2, inset = 0, src = null } = {}) {
  const key = src ? `${src}|${size}|${pitch}|${inset}` : `${viewBox}|${size}|${pitch}|${inset}|${markup.length}|${markup.slice(0, 60)}`;
  if (markCache.has(key)) return markCache.get(key);
  const job = (async () => {
    const cells = Math.floor(size / pitch), S = 8, N = cells * S;
    const img = new Image();
    img.src = src || 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${N}" height="${N}" color="#fff" fill="#fff">${markup.replace(/currentColor/g, '#fff')}</svg>`);
    await img.decode();
    const c = document.createElement('canvas'); c.width = N; c.height = N; const x = c.getContext('2d', { willReadFrequently: true });
    const pad = inset * N; x.drawImage(img, pad, pad, N - 2 * pad, N - 2 * pad);
    const px = x.getImageData(0, 0, N, N).data; const out = [];
    for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
      let v = 0; for (let yy = 0; yy < S; yy++) for (let xx = 0; xx < S; xx++) v += px[(((j * S + yy) * N + i * S + xx) * 4) + 3];
      v /= S * S * 255; if (v < 0.22) continue;
      out.push((i + 0.5) * pitch, (j + 0.5) * pitch, pitch * 0.42 * Math.max(0.55, Math.min(1, Math.sqrt(v))), v);
    }
    return { dots: new Float32Array(out), size, pitch };
  })();
  markCache.set(key, job);
  return job;
}
/** Paint a mark's dots once. `ink` is [r, g, b]; defaults to the page's dot ink for the theme. */
export function paintMark(canvas, mark, { theme = 'dark', ink = null } = {}) {
  const dpr = Math.min(2, window.devicePixelRatio || 1); const { size, dots } = mark;
  canvas.width = Math.round(size * dpr); canvas.height = Math.round(size * dpr); canvas.style.width = size + 'px'; canvas.style.height = size + 'px';
  const c = canvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, size, size);
  const col = ink || dotInk(theme); c.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
  c.beginPath();
  for (let k = 0; k < dots.length; k += 4) { c.moveTo(dots[k] + dots[k + 2], dots[k + 1]); c.arc(dots[k], dots[k + 1], dots[k + 2], 0, Math.PI * 2); }
  c.fill();
}

/** The feature icons, 24 units, line-icon markup (the same family as the page's other icons). */
export const DOT_ICONS = {
  sessions: '<rect x="6" y="3" width="13" height="5" rx="1.6"/><rect x="4.5" y="9.5" width="16" height="5" rx="1.6"/><rect x="3" y="16" width="19" height="5" rx="1.6"/>',
  review: '<path d="M6 2.8h8.5l4.5 4.5V21.2H6z"/><path d="M9.4 11.2h3.6M11.2 9.4v3.6M9.4 17h6.2"/>',
  terminal: '<rect x="2.5" y="4" width="19" height="15" rx="2.4"/><path d="m6.6 9 3 2.6-3 2.6M12.4 15h5"/>',
  homes: '<path d="M3.5 11.2 12 4l8.5 7.2V20.5h-17z"/><path d="M9.8 20.5v-5.4h4.4v5.4"/>',
  voice: '<path d="M4 10.5v3M7.2 7.5v9M10.4 4.5v15M13.6 8v8M16.8 6v12M20 10v4"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.6"/><path d="M10.6 5.4h2.8"/>',
  machines: '<rect x="2.5" y="3.5" width="19" height="12.5" rx="2"/><path d="M8 20.5h8M12 16v4.5"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10.5" rx="2.2"/><path d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9"/>',
  team: '<circle cx="9" cy="8" r="3.4"/><path d="M3 20c.6-3.4 3-5.2 6-5.2s5.4 1.8 6 5.2z"/><circle cx="17.2" cy="9.4" r="2.6"/><path d="M15.8 14.6c2.6 0 4.6 1.4 5.2 4.4"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.6"/><circle cx="12" cy="12" r="1.4"/>',
  branch: '<circle cx="6" cy="5.5" r="2.5"/><circle cx="6" cy="18.5" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8v8M18 10.5c0 4.4-6.6 3.4-11.4 5.8"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4.4l2.2 2.6H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  bookmark: '<path d="M6.5 3h11a1.5 1.5 0 0 1 1.5 1.5V21l-7-4.2L5 21V4.5A1.5 1.5 0 0 1 6.5 3z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m20.5 20.5-5.1-5.1"/>',
  chat: '<path d="M3.5 5.5h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4.2 3.4v-3.4H3.5z"/><path d="M17.5 9h3v8h-1.6v2.6L16 17"/>',
  agent: '<rect x="4" y="7.5" width="16" height="12" rx="3.2"/><path d="M12 3.2v4.3M9 13.4h.01M15 13.4h.01"/>',
  check: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="m8 12.2 2.8 2.8L16.5 9"/>',
  markdown: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6 15.5v-7l3 3 3-3v7M15.5 8.5v7m0 0-2.2-2.2m2.2 2.2 2.2-2.2"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.4 0 1.9-1.1 1.5-2.2-.5-1.4.4-2.6 1.9-2.6H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3z"/><circle cx="7.6" cy="11" r="1.1"/><circle cx="11" cy="7.4" r="1.1"/><circle cx="15.6" cy="8.4" r="1.1"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.8" cy="9.4" r="1.7"/><path d="m3.6 17.4 5.2-4.6 4.2 3.6 3-2.6 4.4 3.8"/>',
  clock: '<circle cx="12" cy="12" r="8.8"/><path d="M12 7.2V12l3.2 2.1"/>',
  bell: '<path d="M5.8 17V11a6.2 6.2 0 0 1 12.4 0v6l1.6 2.1H4.2z"/><path d="M10 21a2 2 0 0 0 4 0"/>',
  sound: '<path d="M3.5 9.4h3.6L12 5.2v13.6l-4.9-4.2H3.5z"/><path d="M15.4 9.2a4 4 0 0 1 0 5.6M18.2 6.6a7.6 7.6 0 0 1 0 10.8"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.4"/><path d="M6.2 9.8h1.2M9.6 9.8h1.2M13.2 9.8h1.2M16.6 9.8h1.2M6.2 13.6h1.2M16.6 13.6h1.2M9.6 13.6h4.8"/>',
  rocket: '<path d="M12 3c3.2 2.2 5 5.6 5 9.4V16H7v-3.6C7 8.6 8.8 5.2 12 3z"/><circle cx="12" cy="10" r="1.7"/><path d="M7 13.5 4.2 16.6V19L7 17.6M17 13.5l2.8 3.1V19L17 17.6M10.2 19.5 12 22l1.8-2.5"/>',
  cloud: '<path d="M7 18.5a4.4 4.4 0 0 1-.6-8.8 6 6 0 0 1 11.5 1.2 3.9 3.9 0 0 1-.6 7.6z"/>',
  pulse: '<path d="M2.8 12.4h4.4l2.2-6.2 4.2 12 2.4-5.8h5.2"/>',
  plan: '<rect x="3" y="3.5" width="18" height="17" rx="2.6"/><path d="M7.2 8.4h9.6M7.2 12h9.6M7.2 15.6h5.4"/>',
  devices: '<rect x="2" y="4.5" width="14.5" height="10.5" rx="2"/><path d="M6.2 18.8h6"/><rect x="15.6" y="9" width="6.4" height="11.5" rx="1.6"/>',
  // Round 10 feature pages (R10-CORE): same 24-unit grid and stroke weight as the set above.
  subagents: '<rect x="8" y="2.8" width="8" height="6" rx="1.6"/><rect x="2.8" y="15.2" width="7.6" height="6" rx="1.6"/><rect x="13.6" y="15.2" width="7.6" height="6" rx="1.6"/><path d="M12 8.8v3.2M6.6 15.2V12h10.8v3.2"/>',
  bot: '<path d="M5 9.5a7 7 0 0 1 14 0v6.5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/><path d="M9.2 12.6h.01M14.8 12.6h.01M9.8 16.2c1.3.9 3.1.9 4.4 0M5 11H3M19 11h2"/>',
  workflow: '<rect x="2.8" y="3.5" width="7" height="5.4" rx="1.5"/><rect x="14.2" y="9.3" width="7" height="5.4" rx="1.5"/><rect x="2.8" y="15.1" width="7" height="5.4" rx="1.5"/><path d="M9.8 6.2h2.2a2 2 0 0 1 2 2V12M9.8 17.8h2.2a2 2 0 0 0 2-2V12"/>',
  inbox: '<path d="M4 13.5 6.6 5h10.8L20 13.5V19H4z"/><path d="M4 13.5h4.6l1.4 2.4h4l1.4-2.4H20"/>',
  issue: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.4v5.4M12 16.4h.01"/>',
  channels: '<path d="M9.6 3.5 7.6 20.5M16.4 3.5l-2 17M4.2 8.6h16.4M3.4 15.4h16.4"/>',
  pointer: '<path d="M5.2 3.2 18.6 10.6l-5.8 1.6 3.4 6.6-2.6 1.4-3.4-6.6-4.2 4.2z"/>',
  browser: '<rect x="2.5" y="4" width="19" height="16" rx="2.4"/><path d="M2.5 8.8h19M5.6 6.4h.01M8.2 6.4h.01M10.8 6.4h.01"/>',
  file: '<path d="M6 2.8h8.5l4.5 4.5V21.2H6z"/><path d="m10.6 11.6-2.2 2.3 2.2 2.3M13.4 11.6l2.2 2.3-2.2 2.3"/>',
  cube: '<path d="M12 2.8 20 7.3v9.4L12 21.2 4 16.7V7.3z"/><path d="M4 7.3 12 12l8-4.7M12 12v9.2"/>',
  gauge: '<path d="M3.4 17a8.6 8.6 0 1 1 17.2 0"/><path d="M12 17l4.2-5.4"/><circle cx="12" cy="17" r="1.8"/>',
  key: '<circle cx="8" cy="15.6" r="4.6"/><path d="M11.4 12.2 20.4 3.2M16.8 6.8l2.6 2.6M14.2 9.4l2 2"/>',
  server: '<rect x="3" y="3.5" width="18" height="7" rx="1.8"/><rect x="3" y="13.5" width="18" height="7" rx="1.8"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/>',
  database: '<path d="M4.5 6c0-1.7 3.4-3 7.5-3s7.5 1.3 7.5 3v12c0 1.7-3.4 3-7.5 3s-7.5-1.3-7.5-3z"/><path d="M4.5 6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>',
  factory: '<path d="M2.8 20.6V10.2l5.2 3.2v-3.2l5.2 3.2V5.2h3.4V3.2h2.8v17.4z"/><path d="M6.4 17.2h1.8M10.6 17.2h1.8M14.8 17.2h1.8"/>',
  capture: '<path d="M3.2 8V5.2a2 2 0 0 1 2-2H8M16 3.2h2.8a2 2 0 0 1 2 2V8M20.8 16v2.8a2 2 0 0 1-2 2H16M8 20.8H5.2a2 2 0 0 1-2-2V16"/><circle cx="12" cy="12" r="3.6"/>',
  heart: '<path d="M12 20.2 4.6 13a4.7 4.7 0 0 1 6.6-6.7l.8.8.8-.8a4.7 4.7 0 0 1 6.6 6.7z"/>',
  chart: '<path d="M3 20.6h18"/><rect x="4.4" y="12.2" width="4.2" height="6.4" rx="1.3"/><rect x="9.9" y="7.6" width="4.2" height="11" rx="1.3"/><rect x="15.4" y="3.4" width="4.2" height="15.2" rx="1.3"/>',
  apps: '<rect x="3.2" y="3.2" width="7.4" height="7.4" rx="2"/><rect x="13.4" y="3.2" width="7.4" height="7.4" rx="2"/><rect x="3.2" y="13.4" width="7.4" height="7.4" rx="2"/><path d="M17.1 13.6v7M13.6 17.1h7"/>',
  // The home tree's own kinds of work (featureTree.ts), same grid and grammar.
  globe: '<circle cx="12" cy="12" r="8.8"/><path d="M3.4 12h17.2M12 3.2c3 2.8 4.2 5.6 4.2 8.8s-1.2 6-4.2 8.8M12 3.2C9 6 7.8 8.8 7.8 12s1.2 6 4.2 8.8"/>',
  plug: '<path d="M7 9h10v3.6a5 5 0 0 1-10 0z"/><path d="M9.4 9V4M14.6 9V4M12 17.6V21"/>',
  store: '<path d="M5 8.5h14l1 12H4z"/><path d="M8.6 11V7a3.4 3.4 0 0 1 6.8 0v4"/>',
  code: '<path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5M13.4 4.6l-2.8 14.8"/>',
  layers: '<path d="M12 3.5 21 8l-9 4.5L3 8z"/><path d="m3.6 12.2 8.4 4.2 8.4-4.2M3.6 16.4l8.4 4.2 8.4-4.2"/>',
  flask: '<path d="M9.6 3.5v5.6L4.4 18.4a1.6 1.6 0 0 0 1.4 2.4h12.4a1.6 1.6 0 0 0 1.4-2.4L14.4 9.1V3.5z"/><path d="M8.2 3.5h7.6M7.4 14.6h9.2"/>',
  shield: '<path d="M12 3 4.8 5.8v5.4c0 4.6 3 8 7.2 9.8 4.2-1.8 7.2-5.2 7.2-9.8V5.8z"/><path d="m8.8 11.8 2.3 2.3 4.2-4.4"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4.2 4.2 0 0 0-6-6l-1.6 1.6M14 10a4 4 0 0 0-6-.4l-3 3a4.2 4.2 0 0 0 6 6l1.6-1.6"/>',
  moon: '<path d="M20 14.2A8.6 8.6 0 0 1 9.8 4 8.6 8.6 0 1 0 20 14.2z"/>',
  megaphone: '<path d="M4 9.6v4.8h3.4L18 19.6V4.4L7.4 9.6z"/><path d="M8.6 14.8 10 20h2.6M20.6 10.4v3.2"/>',
  sliders: '<path d="M4 7h8M17 7h3M4 17h3M12 17h8"/><circle cx="14.5" cy="7" r="2.4"/><circle cx="9.5" cy="17" r="2.4"/>',
  repeat: '<path d="M5 11V9.6A3.6 3.6 0 0 1 8.6 6H19M16 3l3 3-3 3M19 13v1.4a3.6 3.6 0 0 1-3.6 3.6H5M8 21l-3-3 3-3"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6z"/>',
  spark: '<path d="M12 3c.8 5 3 7.6 8.6 9-5.6 1.4-7.8 4-8.6 9-.8-5-3-7.6-8.6-9C9 10.6 11.2 8 12 3z"/>',
  board: '<rect x="3" y="4" width="5" height="16" rx="1.4"/><rect x="9.6" y="4" width="5" height="10" rx="1.4"/><rect x="16.2" y="4" width="5" height="13" rx="1.4"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2.4"/><path d="M9.4 6V2.8M14.6 6V2.8M9.4 21.2V18M14.6 21.2V18M6 9.4H2.8M6 14.6H2.8M21.2 9.4H18M21.2 14.6H18"/>',
  blocks: '<rect x="3" y="12.4" width="8.2" height="8.2" rx="1.6"/><rect x="12.8" y="12.4" width="8.2" height="8.2" rx="1.6"/><rect x="7.9" y="3" width="8.2" height="8" rx="1.6"/>',
};
