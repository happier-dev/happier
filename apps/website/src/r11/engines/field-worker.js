// Samples the canonical Happier planet (planet.mjs#shadePlanetDot) onto a grid of cells, off the main thread.
// Every style in the stage reads this one field, so there is one planet owner and many projections.
//
// coverage: the share of the brand's 4x4 ordered-dither thresholds a cell lights (0..1, 1/16 steps).
// The sampler is monotone in the threshold, so a 5-step binary search over the sorted Bayer thresholds
// recovers the exact density the product's own dot planet would show there.
import { shadePlanetDot, PLANET_PALETTES, PLANET_SAMPLER } from './planet.mjs';

const BAYER_INDEX = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const AT = []; // AT[v] = [dx, dy] whose threshold is (v + .5) / 16
BAYER_INDEX.forEach((v, idx) => { AT[v] = [idx & 3, idx >> 2]; });
const { inkDot, gradient } = PLANET_SAMPLER;

function coverageAt(px, py, sample, out) {
  let lo = 0, hi = 16, rgb = null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const s = shadePlanetDot(px, py, AT[mid][0], AT[mid][1], sample);
    rgb = s.rgb;
    if (s.lit) lo = mid + 1; else hi = mid;
  }
  out.rgb = rgb;
  return lo / 16;
}

// A page can run the atmosphere's colour over less of the sky (`haloPack`), so a planet that shows only its top still
// carries rose and blue in its halo. This is a copy of the stops; the product's palettes stay as they are.
const packed = new Map();
function paletteFor(theme, haloPack) {
  const base = PLANET_PALETTES[theme === 'light' ? 'light' : 'dark'];
  if (!haloPack) return base;
  const key = theme + haloPack;
  if (!packed.has(key)) packed.set(key, { ...base, halo: [...base.halo.map(([p, c]) => [p * haloPack, c]), [1, base.halo.at(-1)[1]]] });
  return packed.get(key);
}

onmessage = ({ data: job }) => {
  const started = performance.now();
  const { id, cols, rows, x0, y0, sx, sy, hex, braille, cx, cy, R, theme, light, spin, breath, glow, reach, reveal, extent, detail = 1.4, bandGain = 1, fleck = 0.06, wantBody, lattice, limbSegments, haloPack, surface, fill } = job;
  const palette = paletteFor(theme, haloPack);
  const sample = { palette, light, reveal, breath, spin, glow, reach, gamma: theme === 'light' ? 0.8 : 1, fleck, detail, bandGain, full: 0, surface };
  const n = cols * rows;
  const cov = new Float32Array(n);
  const rgb = new Uint8ClampedArray(n * 4);
  const out = { rgb: null };
  // Soft colour body: the sampler's shaded colour per cell, lit or not. stage.js clips it to the disc.
  const body = wantBody ? new Uint8ClampedArray(n * 4) : null;
  const lim = extent * extent;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      let x = x0 + (i + 0.5) * sx + (hex && (j & 1) ? sx / 2 : 0);
      let y = y0 + (j + 0.5) * sy;
      if (braille) { x += Math.floor(i / 2) * braille; y += Math.floor(j / 4) * braille; }
      const px = (x - cx) / R, py = (y - cy) / R;
      const k = j * cols + i;
      if (px * px + py * py > lim) continue;
      const c = coverageAt(px, py, sample, out);
      if (body && px * px + py * py < 1.12) { const b = out.rgb; body[k * 4] = b[0]; body[k * 4 + 1] = b[1]; body[k * 4 + 2] = b[2]; body[k * 4 + 3] = 255; }
      if (c <= 0) {
        // the unlit hemisphere keeps a night tone (cov 0) so styles can draw a faint floor that holds the silhouette
        if (px * px + py * py < 1) { const nt = theme === 'light' ? [150, 152, 178] : [58, 72, 140]; rgb[k * 4] = nt[0]; rgb[k * 4 + 1] = nt[1]; rgb[k * 4 + 2] = nt[2]; rgb[k * 4 + 3] = 255; }
        continue;
      }
      cov[k] = c;
      // Atmosphere cells carry the halo's own colour; the sampler's background-mixed tone is for lit/unlit dots.
      const d2 = px * px + py * py;
      const base = d2 >= 1 ? gradient(palette.halo, Math.min(1, Math.max(0, (py + 1) / 2 - px * 0.2))) : out.rgb;
      const col = inkDot(base, theme);
      rgb[k * 4] = col[0]; rgb[k * 4 + 1] = col[1]; rgb[k * 4 + 2] = col[2]; rgb[k * 4 + 3] = 255;
    }
  }
  // Fine lattice under the marks: the product's own dot rule, one sampler call per dot at its Bayer threshold.
  // Unlit dots on the disc keep a faint night tone on every other position, so the gaps are never empty.
  let dots = null;
  if (lattice) {
    const { cols: dc, rows: dr, x0: lx0, y0: ly0, px: lpx, py: lpy, reach: lr2, i0, j0 } = lattice;
    dots = new Uint8ClampedArray(dc * dr * 4);
    const night = theme === 'light' ? [120, 124, 170] : [58, 72, 140];
    const dotSample = fill ? { ...sample, fleck: 0 } : { ...sample, fleckDot: true }; // a fleck is one scattered dot here, as the sampler offers for this scale
    for (let j = 0; j < dr; j++) {
      const py = (ly0 + (j + 0.5) * lpy - cy) / R;
      for (let i = 0; i < dc; i++) {
        const px = (lx0 + (i + 0.5) * lpx - cx) / R; const d2 = px * px + py * py;
        if (d2 > lr2) continue;
        const I = i0 + i, J = j0 + j; const s = shadePlanetDot(px, py, I & 3, J & 3, dotSample); const q = (j * dc + i) * 4;
        if (s.lit) {
          // Round 5: inside the disc the dots are a slight fill, thinned by a coarser ordered dither that shares the glyph
          // grid's period; they gather toward full strength only at the very edge and keep it in the atmosphere.
          let a = 255;
          if (fill) {
            const edge = Math.min(1, Math.max(0, (d2 - fill.edge) / (1 - fill.edge)));
            if (edge < 1 && (BAYER_INDEX[((J >> 1) & 3) * 4 + ((I >> 1) & 3)] + 0.5) / 16 > fill.density + (1 - fill.density) * edge) continue;
            a = Math.round(255 * (fill.disc + (fill.halo - fill.disc) * edge * edge));
          }
          const col = inkDot(d2 >= 1 ? gradient(palette.halo, Math.min(1, Math.max(0, (py + 1) / 2 - px * 0.2))) : s.rgb, theme);
          dots[q] = col[0]; dots[q + 1] = col[1]; dots[q + 2] = col[2]; dots[q + 3] = a;
        } else if (!fill && d2 < 1 && ((I + J) & 1) === 0) { dots[q] = night[0]; dots[q + 1] = night[1]; dots[q + 2] = night[2]; dots[q + 3] = 150; }
      }
    }
  }
  // Limb: colour and strength just inside the edge, per arc segment. The same sampler decides how lit each one is.
  let limb = null;
  if (limbSegments) {
    limb = new Float32Array(limbSegments * 4);
    for (let q = 0; q < limbSegments; q++) {
      const a = (q / limbSegments) * Math.PI * 2; const px = Math.cos(a) * 0.994, py = Math.sin(a) * 0.994;
      const c = coverageAt(px, py, sample, out); const col = inkDot(out.rgb, theme);
      limb[q * 4] = col[0]; limb[q * 4 + 1] = col[1]; limb[q * 4 + 2] = col[2]; limb[q * 4 + 3] = c;
    }
  }
  const transfer = [cov.buffer, rgb.buffer]; if (body) transfer.push(body.buffer); if (dots) transfer.push(dots.buffer); if (limb) transfer.push(limb.buffer);
  postMessage({ id, cols, rows, cov, rgb, body, dots, limb, ms: performance.now() - started }, transfer);
};
