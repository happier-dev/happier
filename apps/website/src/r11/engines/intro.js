// First-visit opening for the home hero: the app's first-open grammar at website size.
// Style "type" (default): the line is set in the headline's own type, size and colour, crisp, in the first line's exact
// place, with the page's real second line "Everywhere you go." settling under it. Then only the first line breaks into
// digits behind a soft front; they stream into the planet as it rises, and the headline's first phrase takes its place.
// Style "overlay" (default): a frosted glass covers the whole viewport; the line assembles in its centre from digits that
// fly in from every edge; then the glass clears from where the planet rises (one wide, slow front) while the line's digits
// stream into the rising planet and the hero (with "Everywhere you go.") settles in as the front passes it. The line
// spans 70% of a wide viewport. ?introtail=carry instead shows "Everywhere you go." under the line and glides it home.
// Style "digits" (?introstyle=digits): the earlier line built from steady digits, high in the sky, then the whole hero.
// Either way it ends on exactly the normal hero, so the hand-off is just the canvas going away.
//
// Adapted from the first-open lab's in-app opening (overlay-mark: seeded flights on curved paths that snap to the cell
// grid in their last fifth, a progressive dissolve whose travellers aim at live targets on the moving planet, digits in
// the colour of the planet cell they lock into) and Brand's mark sampler (glyph-mark.mjs). Canvas 2D only.
//
// The page is ready under it: the headline and buttons are in the DOM, focusable and clickable from first paint. Any
// scroll, wheel, touch, press, key or focus settles it at once. Nothing runs while the tab is hidden: hiding it settles too.
// Every layer is drawn from the one clock (t) each frame, and settling removes every layer in the same frame.
// Flash safety: glyphs never retype; every region changes monotonically (write in, then leave); the writing front is a
// soft ramp, not a bright band; the planet rises once with no recoil.
//
// Overlay with the mark (owner, 2026-12-08; design lab loading-mark-1205, website intro): the grey Loading mark stands
// above the line, the two centred together as one lock-up, and a floating field of ramp characters is there from the
// first frame. The field builds the mark (intro-mark.js, every body cell lands from it) and a share of the line's glyphs
// leave from it; the line's own clock starts MARK_LEAD after the mark's. The mark and the field leave with the line; a
// quarter of the field's ambient particles stay behind the settled hero (intro-field.js createRemnant).
import { markSdfAt } from './glyph-mark.mjs';
import { PLANET_PALETTES } from './planet.mjs';
import { GATHER_ID, LEAVE0, createIntroField, createRemnant, gatherShare, gathers, markFeed, particle, pos } from './intro-field.js';

// `|` marks the preferred line break: phrases stay whole when they fit, and only a phrase too wide for the frame wraps.
// Line 1 is the intro's own line (owner, 2026-11-30): the intro spells the era line, then the headline arrives on its
// opener, "Orchestrate teams of agents.", and rotates. Lines 2 and 3 are the Lab's alternatives (?line=2|3).
export const INTRO_LINES = [
  'A new era of|software development.',
  'The way software|gets built has changed.',
  'Every agent, every machine,|in your hands.',
];
export const INTRO_SEEN_KEY = 'happier-intro-seen';

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const seg = (t, a, b) => clamp((t - a) / (b - a));
const mix = (a, b, k) => a + (b - a) * k;
const inOutSine = (u) => 0.5 - 0.5 * Math.cos(Math.PI * u);
const outCubic = (u) => 1 - (1 - u) ** 3;
const smooth = (u) => u * u * (3 - 2 * u);
const CRIT_DENOM_6 = 1 - 7 * Math.exp(-6);
const crit = (u, w = 6) => (1 - (1 + w * u) * Math.exp(-w * u)) / (w === 6 ? CRIT_DENOM_6 : 1 - (1 + w) * Math.exp(-w));
const bez = (a, c, b, p) => (1 - p) * (1 - p) * a + 2 * (1 - p) * p * c + p * p * b;
const h = (i, k) => { let x = Math.imul((i + 1) * 2654435761 ^ (k + 7) * 40503, 1597334677); x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13; return (x >>> 0) / 4294967296; };

// When things happen, in seconds from the start. Two routes: straight into the planet, or through the mark first.
const TIMING = {
  overlay: { asm0: 0.3, asm1: 0.95, flyIn: 0.55, flyInVar: 0.25, fade: 0.08, rel0: 1.75, rel: 1.25, rise0: 1.6, rise1: 3.05, leave0: 1.85, leave: 0.5, fly: 0.62, flyVar: 0.14, tailIn: [1.0, 1.4], glide: [1.95, 2.8], logos: [2.9, 3.4], end: 3.5 },
  type: { lineIn: [0.08, 0.62], line2In: [0.42, 1.0], fade: 0.08, leave0: 1.55, leave: 0.5, fly: 0.58, flyVar: 0.14, rise0: 1.2, rise1: 2.66, phraseIn: [2.0, 2.5], copy: [2.16, 2.24, 2.32], copyDur: 0.5, logos: [2.4, 2.92], end: 2.98 },
  direct: { write0: 0.05, write: 0.45, fade: 0.16, leave0: 1.42, leave: 0.5, fly: 0.6, flyVar: 0.14, rise0: 1.15, rise1: 2.62, copy: [2.12, 2.2, 2.26, 2.32], copyDur: 0.55, logos: [2.4, 2.92], end: 2.98 },
  mark: { write0: 0.06, write: 0.42, fade: 0.14, leave0: 0.98, leave: 0.3, gather: 0.42, gatherVar: 0.1, read: 1.62, leave2: 0.42, fly: 0.52, flyVar: 0.12, rise0: 1.25, rise1: 2.6, copy: [2.12, 2.2, 2.26, 2.34], copyDur: 0.55, logos: [2.35, 2.9], end: 2.98 },
};
/** Overlay: the mark leads; the line's clock (TIMING.overlay) starts this long after it. */
const MARK_LEAD = 0.1;
/** The mark: the Loading mark's own radius, its body one line (0.8 of the line's cap height, at least 0.6 R) above the line. */
const MARK_R = 77, MARK_BOX = 320;
const markGap = (capH) => Math.max(0.8 * capH, 0.6 * MARK_R);
/** The lock-up's lift back to the line's own place, eased over the release (site clock). */
const LIFT_EASE = [1.85, 2.6];
/** The mark (and its gathering origins) fade with the line. */
const MARK_LEAVE = [1.85, 0.3];
// The mark's module (Brand's kernel and the raster) loads only for a visit that plays the intro.
let markModule = null, loadedMark = null;
const loadMark = (dpr) => (markModule ??= import('./intro-mark.js').then((m) => { const stage = m.createIntroMark(); return stage.ready(dpr).then((ok) => (loadedMark = ok ? { m, stage } : null)); }, () => null));
const RAMP = 8; // atlas rows after the ink row: the planet's body ramp, top of the disc to bottom
/** Every flying glyph is one of Brand's ramp characters, its dense half (= + * % # @), never a digit. */
const DENSE = '=+*%#@';
const STAGE_GRID = [8, 16]; // the hero planet's glyph cell (home.js PLANET().grid): travellers lock onto it

function rampColour(theme, u) {
  const P = PLANET_PALETTES[theme === 'light' ? 'light' : 'dark'].body; let c = P[P.length - 1][1];
  for (let i = 1; i < P.length; i++) if (u <= P[i][0]) { const k = (u - P[i - 1][0]) / Math.max(1e-4, P[i][0] - P[i - 1][0]); c = P[i - 1][1].map((v, j) => mix(v, P[i][1][j], k)); break; }
  const pk = Math.max(...c); return theme === 'light' ? c.map((v) => clamp((pk - (pk - v) * 1.7) / 255) * 0.82 * 255) : c.map((v) => (v / pk) * 255);
}
// Glyphs 0-9 (each a dense ramp character), one row in the page's ink, then the sunrise ramp. Drawn once per start.
function sheet(theme, cw, ch, dpr, ink) {
  const c = document.createElement('canvas'); c.width = Math.ceil(10 * cw * dpr); c.height = Math.ceil((1 + RAMP) * ch * dpr); const x = c.getContext('2d');
  x.font = `500 ${Math.max(5, ch * 0.84) * dpr}px "JetBrains Mono", ui-monospace, monospace`; x.textAlign = 'center'; x.textBaseline = 'middle';
  const row = (k, rgb) => { x.fillStyle = `rgb(${rgb.map(Math.round).join(',')})`; for (let d = 0; d < 10; d++) x.fillText(DENSE[d % DENSE.length], (d + 0.5) * cw * dpr, (k + 0.5) * ch * dpr + 0.5 * dpr); };
  row(0, ink); for (let k = 0; k < RAMP; k++) row(1 + k, rampColour(theme, (k + 0.5) / RAMP));
  return c;
}
// Each glyph tile's ink extent in css px within its cell [left, top, right, bottom] at a cell opacity: where its alpha
// passes 40 on the layer (the line's ink box is measured this way). Read once per build from the sheet's ink row.
function inkRows(c, cw, ch, dpr) {
  const W = Math.round(cw * dpr), H = Math.round(ch * dpr), x = c.getContext('2d', { willReadFrequently: true }); if (!x) return null;
  const d = x.getImageData(0, 0, Math.min(c.width, 10 * W), H).data, rowW = Math.min(c.width, 10 * W), cache = new Map();
  return (g, a) => { const k = g * 100 + Math.round(a * 50); if (cache.has(k)) return cache.get(k);
    let l = 1e9, t2 = 1e9, r = -1, b = -1; const min = 40 / a;
    for (let yy = 0; yy < H; yy++) for (let xx = 0; xx < W; xx++) if (d[(yy * rowW + g * W + xx) * 4 + 3] > min) { l = Math.min(l, xx); r = Math.max(r, xx); t2 = Math.min(t2, yy); b = Math.max(b, yy); }
    const e = r < 0 ? [0, 0, cw, ch] : [l / dpr, t2 / dpr, r / dpr, b / dpr]; cache.set(k, e); return e; };
}
const rampRow = (ly) => 1 + Math.min(RAMP - 1, Math.max(0, Math.floor(clamp(0.06 + (ly + 1) * 0.9) * RAMP)));

/**
 * frame: the hero frame (canvas goes inside it). stage: the hero planet. copy: { h1, box (the words' column), hl (the
 * first line's box), line1() (what shows in it now), line2 (the real "Everywhere you go."), rest: [eyebrow, sub, buttons],
 * items: [h1, ...rest] (the digits style settles the whole headline) }.
 * hooks.frame(): repaint the hero (it reads planetGeo/logoK). hooks.settled(): the intro is gone.
 */
export function createIntro({ frame, copy, stage, theme, hooks }) {
  const canvas = document.createElement('canvas'); canvas.className = 'intro'; canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  let buildMs = 0;
  let active = false, pending = false, raf = 0, t0 = 0, set = null, T = TIMING.direct, rest = null, t = 0, lead = 0; // t: the line's clock; the mark's leads it by `lead`
  const root = document.documentElement;

  function lineLayout(text, W, { scale: sc = null, weight = 600, whole = false, fill = 0, minPx = 0 } = {}) {
    const cs = getComputedStyle(copy.h1); const size = parseFloat(cs.fontSize);
    const narrow = W < 700; const scale = sc ?? (narrow ? 1.3 : 1.5);
    const fam = cs.fontFamily; let px = size * scale; const font = (p) => `${weight} ${p}px ${fam}`;
    const m = document.createElement('canvas').getContext('2d');
    const maxW = W * (narrow ? 0.9 : 0.84);
    const greedy = (phrase, p) => { m.font = font(p); const out = []; let cur = '';
      for (const w of phrase.split(' ')) { const next = cur ? cur + ' ' + w : w; if (m.measureText(next).width > maxW && cur) { out.push(cur); cur = w; } else cur = next; }
      out.push(cur); return out; };
    const wrap = (p) => text.split('|').flatMap((phrase) => greedy(phrase, p));
    // whole: every phrase stays on one line; the size gives way instead (the overlay's two balanced lines on a phone).
    // fill: size the line so its longest phrase spans exactly this width (grow or shrink), but never under minPx; then a
    // phrase that no longer fits wraps instead (a phone too narrow for two readable lines gets three).
    if (whole) { m.font = font(px); const widest = Math.max(...text.split('|').map((ph) => m.measureText(ph).width)); if (fill) px = Math.max(minPx, Math.floor(px * fill / widest)); else if (widest > maxW) px = Math.floor(px * maxW / widest); }
    let lines = wrap(px); while (lines.some((l) => { m.font = font(px); return m.measureText(l).width > maxW; }) && px > 18) { px -= 2; lines = wrap(px); }
    return { lines, font: font(px), px, lh: px * 1.06, track: parseFloat(cs.letterSpacing) || 0 };
  }

  // Everything that moves is decided here, once: cells of the line, (cells of the mark), travellers, planet targets.
  function build(text, via) {
    const W = frame.clientWidth, H = frame.clientHeight, dpr = Math.min(2, devicePixelRatio || 1); const narrow = W < 700;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    const fr = frame.getBoundingClientRect(), hr = copy.h1.getBoundingClientRect();
    const cx = W / 2; // the line stands in the open sky above the hidden planet, no higher than the headline it gives way to
    const L = lineLayout(text, W); const cw = narrow ? 4 : 6, ch = narrow ? 7 : 11; // the line's own glyph cell
    const cy = Math.max(hr.top + hr.height / 2 - fr.top, H * (narrow ? 0.34 : 0.38));
    // The line's coverage map, at one sample per css px.
    const bw = Math.ceil(W), bh = Math.ceil(L.lh * L.lines.length + L.px); const off = document.createElement('canvas'); off.width = bw; off.height = bh;
    const ox = off.getContext('2d', { willReadFrequently: true }); ox.font = L.font; ox.textAlign = 'center'; ox.textBaseline = 'middle'; ox.fillStyle = '#fff';
    try { ox.letterSpacing = `${L.track}px`; } catch {}
    L.lines.forEach((l, i) => ox.fillText(l, bw / 2, L.px * 0.5 + (i + 0.5) * L.lh));
    const top = cy - bh / 2; const px = ox.getImageData(0, 0, bw, bh).data;
    const dark = theme() === 'dark'; const ink = dark ? [238, 234, 226] : [28, 26, 30];
    // The line's cells: a digit in every cell the letters cover. Steady: a cell's digit never changes.
    const cells = []; let minX = 1e9, maxX = -1e9;
    for (let y = 0; y + ch <= bh; y += ch) for (let x = 0; x + cw <= bw; x += cw) {
      let a = 0; for (let yy = 0; yy < ch; yy++) for (let xx = 0; xx < cw; xx++) a += px[((y + yy) * bw + x + xx) * 4 + 3];
      a /= cw * ch * 255; if (a < 0.26) continue;
      const n = cells.length; const X = x + cw / 2, Y = top + y + ch / 2; minX = Math.min(minX, X); maxX = Math.max(maxX, X);
      cells.push({ n, x: X, y: Y, row: Math.floor((y / bh) * L.lines.length), a: 0.78 + 0.22 * a, d: Math.floor(h(n, 3) * 10) });
    }
    // The writing front: one sweep left to right across every line, the same front that reveals the wash below. A soft ramp, never a bright edge.
    const rows = L.lines.length;
    for (const c of cells) c.appear = T.write0 + T.write * ((c.x - minX) / Math.max(1, maxX - minX)) + 0.05 * h(c.n, 5);
    // The wash: the letters themselves, faint under the digits, so the words read solid between glyphs.
    const wash = document.createElement('canvas'); wash.width = canvas.width; wash.height = canvas.height; const wx = wash.getContext('2d');
    wx.setTransform(dpr, 0, 0, dpr, 0, 0); wx.font = L.font; wx.textAlign = 'center'; wx.textBaseline = 'middle'; wx.fillStyle = `rgb(${ink.join(',')})`; try { wx.letterSpacing = `${L.track}px`; } catch {}
    L.lines.forEach((l, i) => wx.fillText(l, cx, top + L.px * 0.5 + (i + 0.5) * L.lh));
    const tmp = document.createElement('canvas'); tmp.width = canvas.width; tmp.height = canvas.height;

    const fly = []; let mark = null;
    const toPlanet = planetFlights(fly, W, H, Math.min(cells.length, narrow ? 420 : 900));
    if (via === 'mark') {
      // The mark at the headline's place, about two lines tall; cells on the line's grid, sunrise colours top to bottom.
      const M = Math.min(narrow ? 150 : 230, H * 0.3); const mcw = cw, mch = ch; const mcells = [];
      for (let y = cy - M / 2; y < cy + M / 2; y += mch) for (let x = cx - M / 2; x < cx + M / 2; x += mcw) {
        const lx = ((x + mcw / 2 - cx) / (M / 2)) * 1.08, ly = ((y + mch / 2 - cy) / (M / 2)) * 1.08; const s = markSdfAt(lx, ly); if (s <= 0) continue;
        const n = mcells.length; mcells.push({ n, x: x + mcw / 2, y: y + mch / 2, lx, ly, edge: s < 0.06, tone: rampRow(-1 + ((ly + 1.08) / 2.16) * 0.5) /* the cap's warm half of the ramp */, d: Math.floor(h(n, 81) * 10), arrive: 99, leave: 99 });
      }
      // Gather: each line cell flies to a mark cell, paired by rank so the shape folds in rather than scrambling.
      const byX = [...cells].sort((a, b) => a.x - b.x || a.y - b.y); const mByX = [...mcells].sort((a, b) => a.x - b.x || a.y - b.y);
      byX.forEach((c, i) => { const m = mByX[Math.min(mByX.length - 1, Math.floor((i / byX.length) * mByX.length))];
        c.dep = T.leave0 + T.leave * (0.7 * h(c.n, 21) + 0.3 * (m.edge ? 0 : 1)); const dur = T.gather + T.gatherVar * h(c.n, 22);
        m.arrive = Math.min(m.arrive, c.dep + dur * 0.9);
        fly.push({ id: c.n, sx: c.x, sy: c.y, dep: c.dep, dur, ex: m.x, ey: m.y, arc: (h(c.n, 23) - 0.5) * 0.45, tone: m.tone, d: c.d, a: c.a * 0.9, from: 0 }); });
      for (const m of mcells) m.leave = T.read + T.leave2 * (0.6 * h(m.n, 31) + 0.4 * ((m.ly + 1.08) / 2.16));
      // Then each disc target takes a digit from a mark cell, leaving when that cell leaves.
      const n2 = Math.min(targets.length, narrow ? 360 : 760); const mSorted = [...mcells].sort((a, b) => a.lx - b.lx);
      for (let i = 0; i < n2; i++) { const m = mSorted[Math.min(mSorted.length - 1, Math.floor((i / n2) * mSorted.length + (h(i, 41) - 0.5) * 6))] || mSorted[0];
        toPlanet(50000 + i, m.x, m.y, m.leave + 0.04 * h(i, 42), i / n2, m); }
      mark = { cells: mcells, cw: mcw, ch: mch };
    } else {
      // Straight to the planet: a cell leaves where it stands, lower rows a little first, paired by rank left to right.
      const byX = [...cells].sort((a, b) => a.x - b.x);
      byX.forEach((c, i) => { c.dep = T.leave0 + T.leave * (0.7 * h(c.n, 21) + 0.3 * (1 - c.row / Math.max(1, rows - 1 || 1))); toPlanet(c.n, c.x, c.y, c.dep, i / byX.length, c); });
    }
    return { W, H, dpr, cw, ch, cells, fly, mark, wash, tmp, sheet: sheet(theme(), cw, ch, dpr, ink), sheetCell: [cw, ch], minX, maxX, top, bh };
  }

  // Travellers into the planet: targets on the disc's cap that the frame will show at rest (planet units, sorted left to
  // right, so flights pair by rank); toPlanet(id, x, y, departure, rank 0..1, source cell) adds one.
  function planetFlights(fly, W, H, want) {
    const g = rest; const capBottom = (H - g.cy) / g.R; const xr = Math.min(0.97, W / 2 / g.R);
    const targets = []; let k = 0;
    while (targets.length < want && k < want * 40) { k++; const lx = (h(k, 61) * 2 - 1) * xr, ly = -1 + h(k, 62) * (capBottom + 1); if (lx * lx + ly * ly < 0.94) targets.push({ lx, ly }); }
    targets.sort((a, b) => a.lx - b.lx);
    return (id, sx, sy, dep, rank, from) => {
      const q = targets[Math.min(targets.length - 1, Math.floor(rank * targets.length))] || { lx: 0, ly: -0.9 };
      const lx = q.lx + (h(id, 71) - 0.5) * 0.04, ly = q.ly + (h(id, 72) - 0.5) * 0.03;
      const dur = T.fly + T.flyVar * h(id, 73);
      fly.push({ id, sx, sy, dep, dur, invDur: 1 / dur, lx, ly, arc: (h(id, 74) - 0.5) * 0.22, tone: rampRow(ly), d: from ? from.d : Math.floor(h(id, 75) * 10), a: 0.78 + 0.2 * h(id, 76), from: from && from.tone ? from.tone : 0, planet: true });
    };
  }

  // Style "type": the line as real text over the first line's box, in the headline's own font; cells sampled from its
  // glyphs; each cell leaves when the erasing front reaches it. keep: the line is the headline itself (?head=era).
  function buildType(text, keep) {
    const W = frame.clientWidth, H = frame.clientHeight, dpr = Math.min(2, devicePixelRatio || 1), narrow = W < 700;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    const dark = theme() === 'dark'; const ink = dark ? [238, 234, 226] : [28, 26, 30]; const cw = narrow ? 4 : 5, ch = narrow ? 7 : 9;
    const S = { W, H, dpr, cw, ch, cells: [], fly: [], mark: null, sheet: sheet(theme(), cw, ch, dpr, ink), sheetCell: [cw, ch], type: { keep, ov: null, bw: 0 } };
    if (keep) return S;
    const ov = document.createElement('span'); ov.className = 'hl__intro'; ov.setAttribute('aria-hidden', 'true');
    const parts = text.split('|'); const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    ov.innerHTML = parts.map((x, i) => `<span class="hl__il${i === parts.length - 1 ? ' hl-grad' : ''}">${esc(x)}</span>`).join(' ');
    copy.hl.appendChild(ov); S.type.ov = ov;
    // Fit: one line when it fits the words' column; otherwise one line per phrase, shrunk only as far as the widest needs.
    const pc = getComputedStyle(copy.box), avail = copy.box.clientWidth - parseFloat(pc.paddingLeft) - parseFloat(pc.paddingRight) - 4;
    if (ov.getBoundingClientRect().width > avail) {
      ov.dataset.wrap = ''; const widest = Math.max(...[...ov.children].map((c) => c.getBoundingClientRect().width));
      if (widest > avail) ov.style.fontSize = (parseFloat(getComputedStyle(ov).fontSize) * avail / widest).toFixed(2) + 'px';
    }
    // Rasterise its glyphs where they stand (character by character, in their own computed font) and sample the cells.
    const fr = frame.getBoundingClientRect(), box = ov.getBoundingClientRect(); const bx = box.left - fr.left, by = box.top - fr.top, bw = Math.ceil(box.width), bh = Math.ceil(box.height);
    const off = document.createElement('canvas'); off.width = bw + 8; off.height = bh + 8; const ox = off.getContext('2d', { willReadFrequently: true }); ox.fillStyle = '#fff'; ox.textBaseline = 'middle';
    const walker = document.createTreeWalker(ov, NodeFilter.SHOW_TEXT); const range = document.createRange();
    while (walker.nextNode()) { const n = walker.currentNode, str = n.textContent; const cs = getComputedStyle(n.parentElement); ox.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      for (let j = 0; j < str.length; j++) { if (str[j] === ' ') continue; range.setStart(n, j); range.setEnd(n, j + 1); const r = range.getBoundingClientRect(); if (r.width) ox.fillText(str[j], r.left - box.left + 4, r.top - box.top + r.height / 2 + 4); } }
    const px = ox.getImageData(0, 0, off.width, off.height).data; const grad = [...ov.querySelector('.hl-grad').getClientRects()].map((r) => [r.left - fr.left, r.right - fr.left, r.top - fr.top, r.bottom - fr.top]);
    for (let y = 0; y + ch <= off.height; y += ch) for (let x = 0; x + cw <= off.width; x += cw) {
      let a = 0; for (let yy = 0; yy < ch; yy++) for (let xx = 0; xx < cw; xx++) a += px[((y + yy) * off.width + x + xx) * 4 + 3];
      a /= cw * ch * 255; if (a < 0.3) continue;
      const n = S.cells.length, X = bx - 4 + x + cw / 2, Y = by - 4 + y + ch / 2, xl = X - bx;
      const g = grad.find(([l, r, t2, b2]) => X >= l && X <= r && Y >= t2 && Y <= b2);
      const dep = T.leave0 + T.leave * clamp((xl + 110) / (bw + 120)) + 0.03 * h(n, 5);
      S.cells.push({ n, x: X, y: Y, a: 0.72 + 0.25 * a, d: Math.floor(h(n, 3) * 10), dep, appear: dep - T.fade, tone: g ? 1 + Math.min(2, Math.floor(clamp((X - g[0]) / Math.max(1, g[1] - g[0])) * 3)) : 0 });
    }
    S.type.bw = bw;
    const toPlanet = planetFlights(S.fly, W, H, Math.min(S.cells.length, narrow ? 420 : 900));
    [...S.cells].sort((p, q) => p.x - q.x).forEach((c, i, arr) => toPlanet(c.n, c.x, c.y, c.dep, i / arr.length, c));
    return S;
  }

  // ── Style "overlay" ────────────────────────────────────────────────────────────────────────────────────────────────
  // The glass is built once from what lies under it (sky, field, the frame's own fill), blurred at quarter resolution and
  // veiled in the theme's material: a static frosted layer, so nothing pays for a live full-screen backdrop blur.
  const layer = (cls, z) => { const c = document.createElement('canvas'); c.className = cls; c.setAttribute('aria-hidden', 'true'); return c; };
  // The letter wash is its own static layer, faded by opacity on the compositor (no full-screen blit per frame).
  const glassCanvas = layer('intro-glass'), washCanvas = layer('intro-wash'), digitCanvas = layer('intro-digits');
  const glassCtx = glassCanvas.getContext('2d'), digitCtx = digitCanvas.getContext('2d');
  // The field and the mark, over the line: one layer, redrawn every frame of the overlay.
  const markCanvas = layer('intro-mark'), markCtx = markCanvas.getContext('2d');
  let remnant = null;
  // Where the settled page is empty: off the hero's words and buttons, the nav, the planet and the app window, with a
  // margin of two cells sideways and one row above and below (page px; the remnant scrolls with the page).
  function emptyPage() {
    const mx = 20, my = 24, boxes = [];
    const add = (el) => { const r = el?.getBoundingClientRect(); if (r && r.width) boxes.push([r.left - mx, r.top + scrollY - my, r.right + mx, r.bottom + scrollY + my]); };
    [...copy.box.children].forEach(add); add(document.querySelector('.nav__bar')); add(frame.querySelector('#appstage'));
    const fr = frame.getBoundingClientRect(), g = stage.rest, disc = g && [fr.left + g.cx, fr.top + scrollY + g.cy, g.R * 1.1 + 48];
    return (x, y) => !boxes.some(([l, t2, r2, b]) => x > l && x < r2 && y > t2 && y < b) && !(disc && Math.hypot(x - disc[0], y - disc[1]) < disc[2]);
  }
  const edgeStart = (VW, VH, cx, cy, x, y, n) => { const th = Math.atan2(y - cy, x - cx) + (h(n, 15) - 0.5) * 1.1, c = Math.cos(th), s2 = Math.sin(th);
    const k = Math.min(c ? (c > 0 ? VW + 14 - cx : -14 - cx) / c : 1e9, s2 ? (s2 > 0 ? VH + 14 - cy : -14 - cy) / s2 : 1e9); return [cx + c * k, cy + s2 * k]; };
  function buildOverlay(text, carry) {
    const VW = innerWidth, VH = innerHeight, dpr = Math.min(2, devicePixelRatio || 1), narrow = VW < 700, dark = theme() === 'dark';
    const fr = frame.getBoundingClientRect();
    // Glass: quarter-resolution snapshot of the page's own canvases and frame fill, blurred, then veiled.
    const q = 4, gw = Math.ceil(VW / q), gh = Math.ceil(VH / q); const base = document.createElement('canvas'); base.width = gw; base.height = gh; const bx = base.getContext('2d');
    const bg = getComputedStyle(document.body).backgroundColor; bx.fillStyle = /rgba?\(0, 0, 0, 0\)|transparent/.test(bg) ? getComputedStyle(root).backgroundColor : bg; bx.fillRect(0, 0, gw, gh);
    for (const id of ['sky', 'field']) { const c = document.getElementById(id); if (c && c.width) try { bx.drawImage(c, 0, 0, gw, gh); } catch {} }
    bx.fillStyle = getComputedStyle(frame).backgroundColor; bx.beginPath(); bx.roundRect(fr.left / q, fr.top / q, fr.width / q, fr.height / q, 6); bx.fill();
    const glass = document.createElement('canvas'); glass.width = gw; glass.height = gh; const gx = glass.getContext('2d');
    gx.filter = `blur(${narrow ? 6 : 9}px)`; gx.drawImage(base, -12, -12, gw + 24, gh + 24); gx.filter = 'none';
    gx.fillStyle = dark ? 'rgba(13, 12, 15, 0.6)' : 'rgba(250, 248, 243, 0.64)'; gx.fillRect(0, 0, gw, gh);
    glassCanvas.width = VW; glassCanvas.height = VH;
    digitCanvas.width = Math.round(VW * dpr); digitCanvas.height = Math.round(VH * dpr);
    // The line: the headline's typeface at its regular weight, centred in the viewport, sampled into fine cells.
    // The longer line's ink spans about 70% of the viewport on a wide screen, the width between the gutters on a phone.
    const L = lineLayout(text, VW, { scale: 1, weight: 400, whole: true, fill: narrow ? VW - 48 : VW * 0.76, minPx: 26 }); // 0.76 of advance width reads as about 70% of the screen in ink
    // Cells grow with the type so it stays fine texture, and grow again if the count would pass the cap (flat frame cost).
    const CELL_CAP = 2600; let cw = Math.max(3, Math.round(4 * L.px / 79)), ch = Math.max(5, Math.round(7 * L.px / 79));
    const bw = Math.ceil(VW), bh = Math.ceil(L.lh * L.lines.length + L.px); const off = document.createElement('canvas'); off.width = bw; off.height = bh;
    const ox = off.getContext('2d', { willReadFrequently: true }); ox.font = L.font; ox.textAlign = 'center'; ox.textBaseline = 'middle'; ox.fillStyle = '#fff'; try { ox.letterSpacing = `${L.track}px`; } catch {}
    L.lines.forEach((l, i) => ox.fillText(l, bw / 2, L.px * 0.5 + (i + 0.5) * L.lh));
    const cy = carry ? VH * (narrow ? 0.42 : 0.44) - L.lh * 0.45 : VH * 0.48, top = cy - bh / 2; const px = ox.getImageData(0, 0, bw, bh).data;
    const ink = dark ? [244, 240, 232] : [26, 24, 29]; const rows = L.lines.length;
    const sampleCells = () => { const out = []; for (let y = 0; y + ch <= bh; y += ch) for (let x = 0; x + cw <= bw; x += cw) {
      let a = 0; for (let yy = 0; yy < ch; yy++) for (let xx = 0; xx < cw; xx++) a += px[((y + yy) * bw + x + xx) * 4 + 3];
      a /= cw * ch * 255; if (a >= 0.24) out.push([x, y, a]); } return out; };
    let raw = sampleCells(); while (raw.length > CELL_CAP) { cw += 1; ch = Math.round(cw * 1.75); raw = sampleCells(); }
    // The lock-up: the mark one line above the line, the two centred together on 48% of the height. The line's ink box
    // comes from its cells; the line (and its wash) is lifted by `lift`, which eases back to 0 over the release.
    const glyphs = sheet(theme(), cw, ch, dpr, ink), ink0 = carry ? null : inkRows(glyphs, cw, ch, dpr);
    let iy0 = 1e9, iy1 = -1e9, ix0 = 1e9, ix1 = -1e9;
    raw.forEach(([x, y, a], n) => {
      // Where the glyph's ink shows on the layer (alpha over 40 at the cell's own opacity).
      const e = ink0?.(Math.floor(h(n, 3) * 10), 0.64 + 0.34 * a) ?? [0, 0, cw, ch];
      ix0 = Math.min(ix0, x + e[0]); ix1 = Math.max(ix1, x + e[2]); iy0 = Math.min(iy0, top + y + e[1]); iy1 = Math.max(iy1, top + y + e[3]);
    });
    const inkBox = { x0: ix0, x1: ix1, y0: iy0, y1: iy1 }, gap = markGap((iy1 - iy0) / Math.max(1, rows));
    const lift = carry ? 0 : Math.round(0.48 * VH - (iy0 - gap - 2 * MARK_R + iy1) / 2);
    const share = gatherShare(VW), gatherList = [];
    const cells = [];
    for (const [x, y, a] of raw) {
      const n = cells.length, X = x + cw / 2, Y = top + y + ch / 2, row = Math.floor((y / bh) * rows);
      // Assembly: each glyph enters from the viewport edge in its own direction, on a curved, damped flight, and keeps its
      // glyph; a share of them leave from their particle in the field instead (drawn on the lifted layer, so lifted back).
      const at = T.asm0 + (T.asm1 - T.asm0) * h(n, 11) ** 0.9, dur0 = T.flyIn + T.flyInVar * h(n, 14), emit = Math.max(0.02, at - dur0);
      const g = !carry && gathers(n, share);
      let S2 = null;
      if (g) { const [fx, fy] = pos(particle(GATHER_ID + n, VW), emit, VW, VH); S2 = [fx, fy - lift]; gatherList.push({ n, emit }); }
      const Spt = S2 ?? edgeStart(VW, VH, VW / 2, cy, X, Y, n);
      const arc = (h(n, 17) - 0.5) * 0.35;
      const cdx = X - Spt[0], cdy = Y - Spt[1];
      const ctrlX = (Spt[0] + X) / 2 - cdy * arc;
      const ctrlY = (Spt[1] + Y) / 2 + cdx * arc;
      const invFlyDur = 1 / (at - emit);
      cells.push({ n, x: X, y: Y, row, a: 0.64 + 0.34 * a, d: Math.floor(h(n, 3) * 10), at, emit, invFlyDur, sx: Spt[0], sy: Spt[1], ctrlX, ctrlY, S: Spt, g, arc,
        dep: T.leave0 + T.leave * (0.65 * h(n, 21) + 0.35 * (1 - row / Math.max(1, rows - 1))) });
    }
    // Release: the digits stream into the planet (flights in the frame's own pixels, drawn at the frame's offset).
    const fly = []; const toPlanet = planetFlights(fly, frame.clientWidth, frame.clientHeight, Math.min(cells.length, narrow ? 420 : 900));
    [...cells].sort((p2, q2) => p2.x - q2.x).forEach((c, i, arr) => toPlanet(c.n, c.x - fr.left, c.y - fr.top, c.dep, i / arr.length, c));
    // The clearing front: from the planet's rise point, wide and slow, one pass.
    const O = [fr.left + fr.width / 2, fr.bottom]; const maxR = Math.max(...[[0, 0], [VW, 0], [0, VH], [VW, VH]].map(([x, y]) => Math.hypot(x - O[0], y - O[1]))); const width = 0.75 * maxR;
    // The wash is painted at its own faint strength; its CSS opacity is only a 0..1 envelope, so it can never show bright.
    washCanvas.width = digitCanvas.width; washCanvas.height = digitCanvas.height; washCanvas.style.opacity = '0'; const wx = washCanvas.getContext('2d'); wx.globalAlpha = dark ? 0.16 : 0.12;
    wx.setTransform(dpr, 0, 0, dpr, 0, 0); wx.font = L.font; wx.textAlign = 'center'; wx.textBaseline = 'middle'; wx.fillStyle = `rgb(${ink.join(',')})`; try { wx.letterSpacing = `${L.track}px`; } catch {}
    L.lines.forEach((l, i) => wx.fillText(l, VW / 2, top + L.px * 0.5 + (i + 0.5) * L.lh));
    let maxCellDep = -Infinity;
    for (let i = 0; i < cells.length; i++) if (cells[i].dep > maxCellDep) maxCellDep = cells[i].dep;
    let maxFlyEnd = -Infinity;
    for (let i = 0; i < fly.length; i++) { const end = fly[i].dep + fly[i].dur; if (end > maxFlyEnd) maxFlyEnd = end; }
    const S = { VW, VH, dpr, fr, cw, ch, cells, maxCellDep, fly, maxFlyEnd, glass, O, maxR, width, lineBottom: top + L.px * 0.5 + rows * L.lh, sheet: glyphs, sheetCell: [cw, ch], overlay: true, carry: null, dark };
    if (!carry) {
      // The mark's centre while the lock-up stands; the feed plan is made there once.
      const markCy = (dy) => iy0 + dy - gap - MARK_R;
      markCanvas.width = digitCanvas.width; markCanvas.height = digitCanvas.height;
      S.lock = { inkBox, lift, markCy, gatherList, field: createIntroField({ W: VW, H: VH, gather: gatherList }), free: emptyPage(), feed: null, mark: null };
      joinMark(S);
    }
    if (carry) {
      const real = copy.line2, cs = getComputedStyle(real); const el = document.createElement('span'); el.className = 'hl2 intro-carry'; el.setAttribute('aria-hidden', 'true'); el.textContent = real.textContent;
      Object.assign(el.style, { fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight, letterSpacing: cs.letterSpacing, lineHeight: cs.lineHeight, left: '0px', top: '0px' });
      document.body.appendChild(el); const r0 = el.getBoundingClientRect(); const rr = real.getBoundingClientRect();
      const from = [VW / 2 - r0.width / 2, S.lineBottom + L.px * 0.12], to = [rr.left + rr.width / 2 - r0.width / 2, rr.top];
      S.carry = { el, from, to };
    }
    // When the front reaches each part of the hero, that part settles in.
    const radius = (t2) => (maxR + width) * inOutSine(seg(t2, T.rel0, T.rel0 + T.rel));
    const reach = (el) => { const r = el.getBoundingClientRect(); const d = Math.hypot(r.left + r.width / 2 - O[0], r.top + r.height / 2 - O[1]); const s2 = clamp((d + width * 0.5) / (maxR + width)); return T.rel0 + T.rel * Math.acos(1 - 2 * s2) / Math.PI; };
    const line1Els = copy.line1();
    S.line1Set = new Set(line1Els);
    // With the carried line, the words under it wait until it has (nearly) landed, so it never glides across them.
    S.radius = radius;
    const whenEntries = [...copy.rest, copy.line2, ...line1Els].map((el) => [el, carry && copy.rest.includes(el) ? Math.max(reach(el), T.glide[1] - 0.15) : reach(el)]);
    S.when = new Map(whenEntries);
    S.whenLastK = new Float64Array(whenEntries.length).fill(NaN);
    S.whenList = whenEntries;
    return S;
  }

  function drawOverlay(tt) {
    const S = set; const r = S.radius(tt);
    // Glass: drawn once, then only while it clears; stop clearing once the radial front passes the viewport.
    if ((!S.glassDrawn || (r > 0 && !S.glassCleared)) && glassCtx) {
      const g = glassCtx; g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, S.VW, S.VH);
      if (r < S.maxR + S.width) {
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(S.glass, 0, 0, S.VW, S.VH);
        if (r > 0) { g.globalCompositeOperation = 'destination-out'; const inner = Math.max(0, r - S.width);
          const gr = g.createRadialGradient(S.O[0], S.O[1], 0, S.O[0], S.O[1], r); gr.addColorStop(0, `rgba(0,0,0,${clamp(r / S.width).toFixed(3)})`); gr.addColorStop(inner / r, `rgba(0,0,0,${clamp(r / S.width).toFixed(3)})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
          g.fillStyle = gr; g.fillRect(0, 0, S.VW, S.VH); }
      } else {
        S.glassCleared = true;
      }
      S.glassDrawn = true;
    }
    const washOp = (seg(tt, 0.7, 1.1) * (1 - seg(tt, T.leave0 - 0.05, T.leave0 + T.leave * 0.6))).toFixed(3);
    if (washOp !== S.washOp) { S.washOp = washOp; washCanvas.style.opacity = washOp; }
    if (S.lock) { const m0 = performance.now(); drawLock(tt); const K = S.lock; K.frames = (K.frames || 0) + 1; K.ms = (K.ms || 0) + performance.now() - m0; K.glyphs = (K.glyphs || 0) + Math.max(0, K.drawn); }
    // While the finished line holds, nothing in it moves: draw it once and leave the canvas alone.
    const holding = tt > T.asm1 + 0.02 && tt < T.leave0; if (holding && S.heldDrawn) return; S.heldDrawn = holding;
    const ctx2 = digitCtx; if (!ctx2) return; ctx2.setTransform(1, 0, 0, 1, 0, 0); ctx2.clearRect(0, 0, digitCanvas.width, digitCanvas.height);
    const dpr = S.dpr;
    ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
    const [gw, gh] = S.sheetCell;
    const sw = gw * dpr, sh = gh * dpr, halfGw = gw * 0.5, halfGh = gh * 0.5;
    const sheetImg = S.sheet;
    const cells = S.cells;
    let lastAlpha = -1;
    if (tt < S.maxCellDep) {
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        if (tt >= c.dep || tt < c.emit) continue;
        if (tt >= c.at) {
          if (c.a > 0.01) {
            if (c.a !== lastAlpha) { ctx2.globalAlpha = c.a; lastAlpha = c.a; }
            ctx2.drawImage(sheetImg, c.d * sw, 0, sw, sh, c.x - halfGw, c.y - halfGh, gw, gh);
          }
          continue;
        }
        const u = (tt - c.emit) * c.invFlyDur, qq = crit(u ** 1.4);
        const om = 1 - qq;
        const X = om * om * c.sx + 2 * om * qq * c.ctrlX + qq * qq * c.x;
        const Y = om * om * c.sy + 2 * om * qq * c.ctrlY + qq * qq * c.y;
        // A glyph from the field cross-fades in over 0.3 s while its particle fades out (the cell size changes under it).
        const a = c.a * (0.55 + 0.45 * u) * seg(tt - c.emit, 0, c.g ? 0.3 : 0.06);
        if (a > 0.01) {
          if (a !== lastAlpha) { ctx2.globalAlpha = a; lastAlpha = a; }
          ctx2.drawImage(sheetImg, c.d * sw, 0, sw, sh, X - halfGw, Y - halfGh, gw, gh);
        }
      }
    }
    // Into the planet, in the frame's pixels.
    const fly = S.fly;
    if (fly.length > 0 && tt > T.leave0 && tt < S.maxFlyEnd) {
      ctx2.setTransform(dpr, 0, 0, dpr, S.fr.left * dpr, S.fr.top * dpr);
      const Q = planetAt(tt);
      const qCx = Q.cx, qCy = Q.cy, qR = Q.R;
      const sg0 = STAGE_GRID[0], sg1 = STAGE_GRID[1];
      for (let i = 0; i < fly.length; i++) {
        const f = fly[i];
        const u = (tt - f.dep) * f.invDur; if (u <= 0 || u >= 1) continue;
        const ex = qCx + f.lx * qR, ey = qCy + f.ly * qR;
        const qq = inOutSine(u);
        const cx = (f.sx + ex) * 0.5 - (ey - f.sy) * f.arc;
        const cy = (f.sy + ey) * 0.5 + (ex - f.sx) * f.arc;
        const om = 1 - qq;
        let X = om * om * f.sx + 2 * om * qq * cx + qq * qq * ex;
        let Y = om * om * f.sy + 2 * om * qq * cy + qq * qq * ey;
        const sn = seg(u, 0.8, 1);
        if (sn > 0) {
          X = mix(X, (Math.floor(X / sg0) + 0.5) * sg0, sn);
          Y = mix(Y, (Math.floor(Y / sg1) + 0.5) * sg1, sn);
        }
        const a = f.a * 0.85 * (1 - seg(u, 0.9, 1)), k = seg(u, 0.05, 0.55);
        const a0 = a * (1 - k);
        if (a0 > 0.01) {
          if (a0 !== lastAlpha) { ctx2.globalAlpha = a0; lastAlpha = a0; }
          ctx2.drawImage(sheetImg, f.d * sw, f.from * sh, sw, sh, X - halfGw, Y - halfGh, gw, gh);
        }
        const a1 = a * k;
        if (a1 > 0.01) {
          if (a1 !== lastAlpha) { ctx2.globalAlpha = a1; lastAlpha = a1; }
          ctx2.drawImage(sheetImg, f.d * sw, f.tone * sh, sw, sh, X - halfGw, Y - halfGh, gw, gh);
        }
      }
    }
    ctx2.globalAlpha = 1;
  }

  // The mark joins the lock-up once its module is in (at the start, or at the frame it arrives: everything is a function
  // of time, so a late join shows that moment's frame). Its feed plan is made once, where the lock-up stands.
  function joinMark(S) {
    const K = S.lock, loaded = loadedMark; if (K.mark || !loaded) return;
    const cy = K.markCy(K.lift), box = { x: Math.round(S.VW / 2 - MARK_BOX / 2), y: Math.round(cy - MARK_BOX / 2) };
    K.feed = markFeed({ cells: loaded.m.markCells(), box, mark: { cx: S.VW / 2, cy, R: MARK_R }, W: S.VW, H: S.VH, gather: (i, c) => loaded.m.loadingGatheringFlight(i, c), gatherCount: loaded.m.loadingGatheringDigits, approach: loaded.m.markApproachScale });
    K.mark = loaded.stage;
  }
  // The lock-up's frame (site clock tt; the mark's clock runs MARK_LEAD ahead): the line's lift, then the field and the mark.
  function drawLock(tt) {
    const S = set, K = S.lock; if (!K.mark) joinMark(S);
    const k = smooth(seg(tt, LIFT_EASE[0], LIFT_EASE[1])), dy = K.lift * (1 - k);
    const lifted = dy ? `translate3d(0, ${dy.toFixed(2)}px, 0)` : '';
    if (lifted !== K.lifted) { K.lifted = lifted; digitCanvas.style.transform = washCanvas.style.transform = lifted; }
    const since = tt + MARK_LEAD, markCy = K.markCy(dy);
    const alpha = 1 - smooth(seg(tt, MARK_LEAVE[0], MARK_LEAVE[0] + MARK_LEAVE[1]));
    const c = markCtx; if (!c) return;
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, markCanvas.width, markCanvas.height);
    let fOpts = K.fieldOpts;
    if (!fOpts) {
      fOpts = K.fieldOpts = {
        theme: 'dark', dpr: 1, t: 0, wt: 0,
        quiet: { line: { x0: 0, x1: 0, y0: 0, y1: 0 }, mark: { cx: 0, cy: 0, R: MARK_R }, Q: 72 },
        free: null, feed: null, markAlpha: 1,
      };
      K.markOpts = { since: 0, theme: 'dark', dpr: 1, x: 0, y: 0, alpha: 1, waits: null, gatherFrom: null };
    }
    const th = S.dark ? 'dark' : 'light';
    fOpts.theme = th; fOpts.dpr = S.dpr; fOpts.t = since; fOpts.wt = tt;
    const ql = fOpts.quiet.line;
    ql.x0 = K.inkBox.x0; ql.x1 = K.inkBox.x1; ql.y0 = K.inkBox.y0 + dy; ql.y1 = K.inkBox.y1 + dy;
    const qm = fOpts.quiet.mark;
    qm.cx = S.VW / 2; qm.cy = markCy; qm.R = MARK_R;
    fOpts.quiet.Q = S.VW < 600 ? 48 : 72;
    fOpts.free = K.free; fOpts.feed = K.feed;
    fOpts.markAlpha = 1 - clamp((tt - MARK_LEAVE[0]) / MARK_LEAVE[1]);
    K.drawn = K.field(c, fOpts);
    if (K.mark && alpha > 0.002) {
      const mOpts = K.markOpts;
      mOpts.since = since; mOpts.theme = th; mOpts.dpr = S.dpr;
      mOpts.x = S.VW / 2 - MARK_BOX / 2; mOpts.y = markCy - MARK_BOX / 2;
      mOpts.alpha = alpha; mOpts.waits = K.feed?.waits; mOpts.gatherFrom = K.feed?.gatherFrom;
      K.mark.draw(c, mOpts);
    }
  }

  function paintOverlayCopy(tt) {
    const S = set;
    const whenList = S.whenList, lastK = S.whenLastK;
    for (let i = 0; i < whenList.length; i++) {
      const el = whenList[i][0];
      if (S.carry && el === copy.line2) continue;
      const k = outCubic(seg(tt, whenList[i][1] - 0.15, whenList[i][1] + 0.4));
      if (k === lastK[i]) continue;
      lastK[i] = k;
      if (S.line1Set.has(el)) el.style.opacity = k.toFixed(3);
      else rise(el, k);
    }
    if (S.carry) {
      const { el, from, to } = S.carry; const k = inOutSine(seg(tt, T.glide[0], T.glide[1])), inK = outCubic(seg(tt, T.tailIn[0], T.tailIn[1]));
      if (k >= 1) { if (el.isConnected) { el.remove(); copy.line2.style.opacity = '1'; copy.line2.style.transform = ''; } }
      else { el.style.opacity = inK.toFixed(3); el.style.transform = `translate3d(${mix(from[0], to[0], k).toFixed(2)}px, ${(mix(from[1], to[1], k) + 10 * (1 - inK)).toFixed(2)}px, 0)`; }
    }
    if (!S.released && tt >= T.rel0) { S.released = true; hooks.hold?.(false); } // the page under the glass moves again as it clears
  }

  // The planet at time t: below the frame at first, rising once to its resting pose (no recoil).
  function planetAt(tt) {
    const g = stage.rest || rest; const drop = Math.max(0, g.H - (g.cy - g.R)) + g.R * 0.14; // live: a font or layout change moves the rest pose
    const k = 1 - (1 - smooth(seg(tt, T.rise0, T.rise1))) ** 2; return { cx: g.cx, cy: g.cy + drop * (1 - k), R: g.R }; // soft start, long soft settle
  }

  function glyph(S, d, tone, X, Y, a) {
    if (a <= 0.01) return; const [gw, gh] = S.sheetCell; ctx.globalAlpha = a;
    ctx.drawImage(S.sheet, d * gw * S.dpr, tone * gh * S.dpr, gw * S.dpr, gh * S.dpr, X - gw / 2, Y - gh / 2, gw, gh);
  }

  function draw(tt) {
    const S = set; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
    // The wash under the line: revealed by the same front, gone as the digits leave.
    const washA = (theme() === 'dark' ? 0.26 : 0.18) * (1 - seg(tt, T.leave0 - 0.05, T.leave0 + T.leave * 0.6));
    if (S.wash && washA > 0.005) {
      const k = seg(tt, T.write0, T.write0 + T.write + T.fade), front = S.minX - 40 + (S.maxX - S.minX + 120) * k; // keeps pace with the digits' own fade-in
      if (k < 1) {
        const tx = S.tmp.getContext('2d'); tx.setTransform(1, 0, 0, 1, 0, 0); tx.globalCompositeOperation = 'source-over'; tx.clearRect(0, 0, S.tmp.width, S.tmp.height); tx.drawImage(S.wash, 0, 0);
        tx.globalCompositeOperation = 'destination-in'; tx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
        const gr = tx.createLinearGradient(front - 60, 0, front + 20, 0); gr.addColorStop(0, '#000'); gr.addColorStop(1, 'rgba(0,0,0,0)'); tx.fillStyle = gr; tx.fillRect(0, 0, S.W, S.H);
        ctx.globalAlpha = washA; ctx.drawImage(S.tmp, 0, 0);
      } else { ctx.globalAlpha = washA; ctx.drawImage(S.wash, 0, 0); }
    }
    ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    // The line's digits, resting until they leave.
    for (const c of S.cells) if (tt < c.dep) glyph(S, c.d, c.tone || 0, c.x, c.y, c.a * seg(tt, c.appear, c.appear + T.fade));
    // The mark, while it holds.
    if (S.mark) for (const m of S.mark.cells) if (tt >= m.arrive && tt < m.leave) glyph(S, m.d, m.tone, m.x, m.y, 0.92 * seg(tt, m.arrive, m.arrive + 0.08));
    // Travellers.
    const P = planetAt(tt);
    for (const f of S.fly) {
      const u = (tt - f.dep) / f.dur; if (u <= 0 || u >= 1) continue;
      let ex = f.ex, ey = f.ey;
      if (f.planet) { const Q = planetAt(Math.min(tt, f.dep + f.dur)); ex = Q.cx + f.lx * Q.R; ey = Q.cy + f.ly * Q.R; } // live: it streams with the rising planet
      const q = f.planet ? inOutSine(u) : crit(u ** 1.3); const dx = ex - f.sx, dy = ey - f.sy, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
      const C = [(f.sx + ex) / 2 + nx * f.arc * len, (f.sy + ey) / 2 + ny * f.arc * len];
      let X = bez(f.sx, C[0], ex, q), Y = bez(f.sy, C[1], ey, q);
      const grid = f.planet ? STAGE_GRID : [S.mark?.cw || S.cw, S.mark?.ch || S.ch];
      const sn = seg(u, 0.8, 1); X = mix(X, (Math.floor(X / grid[0]) + 0.5) * grid[0], sn); Y = mix(Y, (Math.floor(Y / grid[1]) + 0.5) * grid[1], sn);
      const a = f.a * (1 - seg(u, 0.9, 1)); const k = seg(u, 0.05, 0.55);
      if (f.from === f.tone) glyph(S, f.d, f.tone, X, Y, a); else { glyph(S, f.d, f.from, X, Y, a * (1 - k)); glyph(S, f.d, f.tone, X, Y, a * k); }
    }
    ctx.globalAlpha = 1;
  }

  // The real hero settling in: opacity and a short rise only, so nothing lays out.
  const rise = (el, k) => { el.style.opacity = k.toFixed(3); el.style.transform = k < 1 ? `translate3d(0, ${(10 * (1 - k)).toFixed(2)}px, 0)` : ''; };
  function paintCopy(tt) {
    if (set?.type) {
      const lk = outCubic(seg(tt, T.lineIn[0], T.lineIn[1])), ov = set.type.ov;
      if (ov) {
        ov.style.opacity = lk.toFixed(3); ov.style.transform = `translate3d(-50%, ${(10 * (1 - lk)).toFixed(2)}px, 0)`;
        const k = seg(tt, T.leave0, T.leave0 + T.leave); // the erasing front, left to right: soft, never a bright edge
        if (k > 0) { const f = -60 + (set.type.bw + 120) * k; ov.style.maskImage = ov.style.webkitMaskImage = `linear-gradient(90deg, transparent ${(f - 50).toFixed(1)}px, #000 ${(f + 30).toFixed(1)}px)`; }
      }
      const pk = set.type.keep ? lk : outCubic(seg(tt, T.phraseIn[0], T.phraseIn[1])); copy.line1().forEach((el) => { el.style.opacity = pk.toFixed(3); });
      rise(copy.line2, outCubic(seg(tt, T.line2In[0], T.line2In[1])));
      copy.rest.forEach((el, i) => rise(el, outCubic(seg(tt, T.copy[i], T.copy[i] + T.copyDur))));
      return;
    }
    copy.items.forEach((el, i) => { const k = outCubic(seg(tt, T.copy[i] ?? T.copy[T.copy.length - 1], (T.copy[i] ?? 0) + T.copyDur));
      el.style.opacity = k.toFixed(3); el.style.transform = k < 1 ? `translate3d(0, ${(10 * (1 - k)).toFixed(2)}px, 0)` : ''; });
  }

  function tick(now) {
    raf = 0; if (!active) return;
    t = (now - t0) / 1000 - lead;
    if (t >= T.end) { settle(); return; }
    if (t > T.rise0 && !stage.ready) { settle({ fade: true }); return; } // the planet never warmed up: show the settled hero
    if (set.overlay) { drawOverlay(t); paintOverlayCopy(t); } else { draw(t); paintCopy(t); } hooks.frame();
    raf = requestAnimationFrame(tick);
  }

  const SKIP = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin'];
  const onSkip = () => settle();
  const onScroll = () => { if (scrollY > 2) settle(); };
  const onVis = () => { if (document.hidden) settle(); };
  function arm(on) {
    const f = on ? addEventListener : removeEventListener;
    SKIP.forEach((e) => f(e, onSkip, { capture: true, passive: true })); f('scroll', onScroll, { passive: true });
    (on ? document.addEventListener : document.removeEventListener).call(document, 'visibilitychange', onVis);
  }

  /** Start now. Resolves false (and settles) when it cannot run well. */
  function play({ text: first = '', line = 0, via = 'direct', style = 'overlay', keep = false, tail = 'none' } = {}) {
    if (active) settle();
    pending = false;
    if (document.hidden || !stage.rest || !ctx) { settle({ fade: true }); return false; }
    const over = style === 'overlay', type = style === 'type'; T = over ? TIMING.overlay : type ? TIMING.type : TIMING[via] || TIMING.direct;
    rest = stage.rest; const text = INTRO_LINES[line] || first;
    const b0 = performance.now();
    try { set = over ? buildOverlay(text, tail === 'carry') : type ? buildType(text, keep) : build(text, via); } catch (e) { console.warn('intro: build failed', e); settle({ fade: true }); return false; }
    buildMs = performance.now() - b0;
    if (!set.cells.length && !set.type?.keep) { settle({ fade: true }); return false; }
    root.dataset.intro = 'play';
    lead = over && set.lock ? MARK_LEAD : 0; remnant?.destroy(); remnant = null;
    if (over) { document.body.append(glassCanvas, washCanvas, digitCanvas); if (set.lock) document.body.append(markCanvas); hooks.hold?.(true); copy.h1.style.opacity = '1'; [...copy.rest, copy.line2, ...copy.line1()].forEach((el) => { el.style.opacity = '0'; }); drawOverlay(-lead); paintOverlayCopy(-lead); }
    else frame.appendChild(canvas);
    if (type) { copy.h1.style.opacity = '1'; [...copy.rest, copy.line2, ...copy.line1()].forEach((el) => { el.style.opacity = '0'; }); paintCopy(0); }
    else if (!over) copy.items.forEach((el) => { el.style.opacity = '0'; });
    active = true; t0 = performance.now(); t = -lead; arm(false); arm(true);
    try { localStorage.setItem(INTRO_SEEN_KEY, '1'); } catch {}
    hooks.frame(); raf = requestAnimationFrame(tick);
    return true;
  }

  /** The settled hero, at once (or with a 200 ms fade of the words when the intro never got going). */
  function settle({ fade = false } = {}) {
    const was = active; active = false; pending = false; if (raf) cancelAnimationFrame(raf); raf = 0; arm(false);
    canvas.remove(); delete root.dataset.intro; copy.hl.querySelectorAll('.hl__intro').forEach((el) => el.remove());
    // The glass and its line leave in a short fade (the page is usable at once: they never take pointer events).
    // The end state is forced: every intro layer goes in this same frame, however many frames a slow machine dropped. No
    // fade: a fade here kept the last drawn (possibly stale) digits and the wash at full opacity over the settled hero.
    for (const c of [glassCanvas, washCanvas, digitCanvas, markCanvas]) c.remove();
    digitCanvas.style.transform = washCanvas.style.transform = '';
    // The field's remnant stays behind the settled hero (a quarter of its ambient particles, on empty page only).
    if (set?.lock && was) { remnant = createRemnant({ start: Math.max(t, LEAVE0), theme, free: emptyPage, hero: frame }); remnant?.mount(); }
    document.querySelectorAll('.intro-carry').forEach((el) => el.remove()); if (set?.overlay && !set.released) hooks.hold?.(false);
    copy.line2.style.opacity = ''; copy.line2.style.transform = ''; copy.line1().forEach((el) => { el.style.opacity = ''; }); // line 1's parts keep their placing transforms
    copy.h1.style.opacity = '';
    copy.items.forEach((el) => { el.style.opacity = ''; el.style.transform = ''; if (fade && !was) el.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' }); });
    set = null; hooks.settled();
  }

  /** Before play: hold the planet below the frame from its first sample and let any input cancel. */
  function prepare() { if (active) return; pending = true; rest = stage.rest; t = 0; T = TIMING.direct; arm(true); warm(); }
  /** Loads the mark (Brand's kernel, the ramp face and its atlas) ahead of play; resolves when it can draw, or not at all. */
  function warm() { return loadMark(Math.min(2, devicePixelRatio || 1)); }

  return {
    play, settle, prepare, warm,
    get pending() { return pending; },
    get active() { return active; },
    get time() { return t; },
    /** Glyph cells in the current line (for measuring the frame cost). */
    get cells() { return set?.cells?.length ?? 0; },
    /** The field and mark layer's cost so far this run: frames, total ms, field glyphs drawn (for measuring). */
    get lockStats() { const K = set?.lock; return K ? { frames: K.frames || 0, ms: K.ms || 0, glyphs: K.glyphs || 0, lift: K.lift, inkBox: K.inkBox, gathered: K.gatherList.length, fed: K.feed?.flights.length ?? 0 } : null; },
    /** The remnant after the intro (its loop state, for measuring). */
    get remnant() { return remnant; },
    /** How long the one-time build took, ms (glass, line raster, cells, flights). */
    get buildMs() { return buildMs; },
    /** Where the planet is while the intro runs (home.js follows this instead of the rest pose). */
    planetGeo() { return (active || pending) && stage.rest ? planetAt(t) : null; },
    /** 0..1: how much of the provider marks shows. */
    get logoK() { return pending ? 0 : active ? smooth(seg(t, T.logos[0], T.logos[1])) : 1; },
  };
}
