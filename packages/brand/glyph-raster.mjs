/**
 * Canonical Canvas 2D glyph atlas builder and frame rasterizer for `@happier-dev/brand/glyph-scene`.
 *
 * Shared owner for browser surfaces that composite `GlyphFrame` output onto Canvas 2D (such as the
 * website intro Loading mark and the app web still/fallback raster). Eliminates per-frame canvas
 * backing-store reallocations, extracts a cached `Path2D` silhouette contour once per coverage mask
 * so clipped mark body washes draw directly onto the target context without an offscreen
 * `destination-in` canvas pass, keeps the sprite ImageData buffer empty so software sprite blits
 * stay on the `dstA === 0` fast path, and paints directly onto the caller's context at full opacity.
 */
import {
  glyphDotRadii,
  glyphLatticeRadius,
  glyphLatticeTile,
  glyphRampChars,
  glyphRampFirstTile,
  glyphSmallDigitHeight,
} from './glyph-scene.mjs';

/** Every flying and floating glyph is one of Brand's ramp characters: regular (0-9) and small (10-19) tiles. */
export const glyphAtlasChars = glyphRampChars;
/** Total tile columns in a packed glyph atlas: ramp, small ramp, solid block, field dots, planet ramp, lattice dot. */
export const glyphAtlasColumns = glyphLatticeTile + 1;
/** Planet ramp height relative to regular glyph cell height. */
export const glyphRampHeight = 0.72 / 0.94;

const INV255 = 1 / 255;
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function releaseCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Rasterizes contiguous `cw x ch` alpha masks of `spec.chars` set in CSS `font`.
 * Pass `waitForFont: false` when the caller has already awaited font loading.
 */
export async function rasterGlyphMaskAtlas(
  spec,
  dpr,
  font,
  { doc = document, waitForFont = true } = {},
) {
  if (waitForFont && doc.fonts?.load) {
    await doc.fonts.load(`12px ${font}`);
  }
  const cw = Math.max(3, Math.round(spec.w * dpr));
  const ch = Math.max(5, Math.round(spec.h * dpr));
  const gh = spec.h * dpr;
  const list = Array.from(spec.chars);
  const canvas = doc.createElement('canvas');
  canvas.width = cw * list.length;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Glyph raster canvas 2D context is unavailable');
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${Math.round(gh * 0.94)}px ${font}`;
  for (let n = 0; n < list.length; n++) {
    ctx.fillText(list[n], n * cw + cw / 2, ch / 2 + gh * 0.04);
  }
  const px = ctx.getImageData(0, 0, canvas.width, ch).data;
  const stride = cw * list.length;
  const masks = new Uint8Array(cw * ch * list.length);
  for (let n = 0; n < list.length; n++) {
    const base = n * cw * ch;
    const colBase = n * cw;
    for (let y = 0; y < ch; y++) {
      const dstRow = base + y * cw;
      const srcRow = (y * stride + colBase) * 4 + 3;
      for (let x = 0; x < cw; x++) {
        masks[dstRow + x] = px[srcRow + x * 4];
      }
    }
  }
  releaseCanvas(canvas);
  return { cw, ch, chars: spec.chars, masks };
}

/**
 * Packs white RGBA coverage tiles for every glyph tile column in Brand's vocabulary.
 * Matches the layout expected by WebGL / Canvas 2D painters (`{ width, height, pixels }`).
 */
export function packGlyphAtlas(grid, regular, small, ramp, dpr) {
  const [cellW, cellH] = grid.cell;
  const width = cellW * glyphAtlasColumns;
  const pixels = new Uint8Array(width * cellH * 4);
  for (let tile = 0; tile < glyphAtlasColumns; tile++) {
    const isRamp = tile >= glyphRampFirstTile && tile < glyphLatticeTile;
    const source = isRamp ? ramp : tile < 10 ? regular : small;
    const index = isRamp ? tile - glyphRampFirstTile : tile % 10;
    const left = Math.floor((cellW - source.cw) / 2);
    const top = Math.floor((cellH - source.ch) / 2);
    for (let y = 0; y < cellH; y++) {
      for (let x = 0; x < cellW; x++) {
        let alpha = 255;
        if (tile < 20 || isRamp) {
          const sx = x - left;
          const sy = y - top;
          alpha =
            sx >= 0 && sy >= 0 && sx < source.cw && sy < source.ch
              ? source.masks[(index * source.ch + sy) * source.cw + sx]
              : 0;
        } else if (tile > 20) {
          const radius =
            (tile === glyphLatticeTile
              ? glyphLatticeRadius
              : glyphDotRadii[tile - 21]) * dpr;
          alpha = Math.round(
            255 *
              clamp01(
                radius + 0.5 - Math.hypot(x + 0.5 - cellW / 2, y + 0.5 - cellH / 2),
              ),
          );
        }
        const at = (y * width + tile * cellW + x) * 4;
        pixels[at] = 255;
        pixels[at + 1] = 255;
        pixels[at + 2] = 255;
        pixels[at + 3] = alpha;
      }
    }
  }
  return { width, height: cellH, pixels };
}

/** Compiles sparse non-zero pixel lists + tight bounding boxes from a packed glyph atlas. */
export function compileGlyphAtlas(packed, cellW, cellH) {
  const tileCount = cellW > 0 ? Math.floor(packed.width / cellW) : 0;
  const maxYBound = Math.min(cellH, packed.height);
  const tiles = new Array(tileCount);
  const scratchDx = new Uint16Array(cellW * maxYBound);
  const scratchDy = new Uint16Array(cellW * maxYBound);
  const scratchAlpha = new Uint8Array(cellW * maxYBound);

  for (let tileIndex = 0; tileIndex < tileCount; tileIndex++) {
    const tileX = tileIndex * cellW;
    let count = 0;
    let minX = cellW;
    let maxX = 0;
    let minY = maxYBound;
    let maxY = 0;
    for (let y = 0; y < maxYBound; y++) {
      let src = (y * packed.width + tileX) * 4 + 3;
      for (let x = 0; x < cellW; x++, src += 4) {
        const a = packed.pixels[src];
        if (a === 0) continue;
        scratchDx[count] = x;
        scratchDy[count] = y;
        scratchAlpha[count] = a;
        count++;
        if (x < minX) minX = x;
        if (x + 1 > maxX) maxX = x + 1;
        if (y < minY) minY = y;
        if (y + 1 > maxY) maxY = y + 1;
      }
    }
    tiles[tileIndex] = {
      dx: scratchDx.slice(0, count),
      dy: scratchDy.slice(0, count),
      alpha: scratchAlpha.slice(0, count),
      count,
      minX,
      maxX,
      minY,
      maxY,
      offsetsWidth: 0,
      offsets32: null,
    };
  }
  return { W: cellW, H: cellH, tiles };
}

/**
 * Builds a compiled raster atlas directly for CSS `cell = [w, h]`, `dpr`, and CSS `font`.
 * Avoids intermediate RGBA packing when the caller only needs Canvas 2D sprite rasterization.
 */
export async function buildGlyphRasterAtlas(
  cell,
  dpr,
  font,
  { doc = document, waitForFont = true } = {},
) {
  const W = Math.round(cell[0] * dpr);
  const H = Math.round(cell[1] * dpr);
  const [regular, small, ramp] = await Promise.all([
    rasterGlyphMaskAtlas(
      { w: W / dpr, h: H / dpr, chars: glyphAtlasChars },
      dpr,
      font,
      { doc, waitForFont },
    ),
    rasterGlyphMaskAtlas(
      {
        w: (W * 0.75) / dpr,
        h: (H * glyphSmallDigitHeight) / dpr,
        chars: glyphAtlasChars,
      },
      dpr,
      font,
      { doc, waitForFont: false },
    ),
    rasterGlyphMaskAtlas(
      { w: W / dpr, h: (H * glyphRampHeight) / dpr, chars: glyphAtlasChars },
      dpr,
      font,
      { doc, waitForFont: false },
    ),
  ]);

  const tiles = new Array(glyphAtlasColumns);
  const scratchDx = new Uint16Array(W * H);
  const scratchDy = new Uint16Array(W * H);
  const scratchAlpha = new Uint8Array(W * H);

  for (let tile = 0; tile < glyphAtlasColumns; tile++) {
    const isRamp = tile >= glyphRampFirstTile && tile < glyphLatticeTile;
    const src = isRamp ? ramp : tile < 10 ? regular : small;
    const index = isRamp ? tile - glyphRampFirstTile : tile % 10;
    const left = Math.floor((W - src.cw) / 2);
    const top = Math.floor((H - src.ch) / 2);
    let count = 0;
    let minX = W;
    let maxX = 0;
    let minY = H;
    let maxY = 0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let a = 255;
        if (tile < 20 || isRamp) {
          const sx = x - left;
          const sy = y - top;
          a =
            sx >= 0 && sy >= 0 && sx < src.cw && sy < src.ch
              ? src.masks[(index * src.ch + sy) * src.cw + sx]
              : 0;
        } else if (tile > 20) {
          const r =
            (tile === glyphLatticeTile
              ? glyphLatticeRadius
              : glyphDotRadii[tile - 21]) * dpr;
          a = Math.round(
            255 * clamp01(r + 0.5 - Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2)),
          );
        }
        if (a === 0) continue;
        scratchDx[count] = x;
        scratchDy[count] = y;
        scratchAlpha[count] = a;
        count++;
        if (x < minX) minX = x;
        if (x + 1 > maxX) maxX = x + 1;
        if (y < minY) minY = y;
        if (y + 1 > maxY) maxY = y + 1;
      }
    }

    tiles[tile] = {
      dx: scratchDx.slice(0, count),
      dy: scratchDy.slice(0, count),
      alpha: scratchAlpha.slice(0, count),
      count,
      minX,
      maxX,
      minY,
      maxY,
      offsetsWidth: 0,
      offsets32: null,
    };
  }
  return { W, H, tiles };
}

function getTilePixelOffsets(tile, width) {
  if (tile.offsetsWidth === width && tile.offsets32) return tile.offsets32;
  const count = tile.count;
  const off = new Int32Array(count);
  const dx = tile.dx;
  const dy = tile.dy;
  for (let k = 0; k < count; k++) {
    off[k] = dy[k] * width + dx[k];
  }
  tile.offsetsWidth = width;
  tile.offsets32 = off;
  return off;
}

function hasVisibleBodyAlpha(rgba) {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 0) return true;
  }
  return false;
}

const MS_CASES = {
  1: [[3, 0]],
  2: [[0, 1]],
  3: [[3, 1]],
  4: [[1, 2]],
  6: [[0, 2]],
  7: [[3, 2]],
  8: [[2, 3]],
  9: [[2, 0]],
  11: [[2, 1]],
  12: [[1, 3]],
  13: [[1, 0]],
  14: [[0, 3]],
};

const maskGeometryCache = new WeakMap();

/**
 * Extracts tight non-zero bounds, maximum normalized radius, and (when `Path2D` is available) a
 * simplified full-resolution marching-squares iso-contour `Path2D` in normalized `[0..1, 0..1]`
 * mask coordinates. Computed once per `mask` object.
 */
function getMaskGeometry(mask) {
  let cached = maskGeometryCache.get(mask);
  if (cached) return cached;
  const { width: W, height: H, rgba } = mask;
  let minX = W;
  let minY = H;
  let maxX = 0;
  let maxY = 0;
  let maxNormR2 = 0;
  const halfW = W * 0.5;
  const halfH = H * 0.5;
  const invW = 1 / W;
  const invH = 1 / H;

  for (let y = 0; y < H; y++) {
    const row = y * W;
    const ny = (y + 0.5 - halfH) * invH;
    const ny2 = ny * ny;
    for (let x = 0; x < W; x++) {
      if (rgba[(row + x) * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (x + 1 > maxX) maxX = x + 1;
      if (y < minY) minY = y;
      if (y + 1 > maxY) maxY = y + 1;
      const nx = (x + 0.5 - halfW) * invW;
      const r2 = nx * nx + ny2;
      if (r2 > maxNormR2) maxNormR2 = r2;
    }
  }

  if (maxX <= minX || maxY <= minY) {
    cached = {
      empty: true,
      sx: 0,
      sy: 0,
      sw: 0,
      sh: 0,
      u0: 0,
      v0: 0,
      uw: 0,
      vh: 0,
      maxNormR: 0,
      path: null,
    };
    maskGeometryCache.set(mask, cached);
    return cached;
  }

  const sx = Math.max(0, minX - 1);
  const sy = Math.max(0, minY - 1);
  const ex = Math.min(W, maxX + 1);
  const ey = Math.min(H, maxY + 1);
  const sw = ex - sx;
  const sh = ey - sy;

  let path = null;
  if (typeof Path2D === 'function') {
    const stride = W + 2;
    const T = 127.5;
    const alphaAt = (x, y) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return 0;
      return rgba[(y * W + x) * 4 + 3];
    };
    const next = new Map();
    const ptX = new Map();
    const ptY = new Map();
    const hKey = (gx, gy) => ((gy + 1) * stride + (gx + 1)) * 2;
    const vKey = (gx, gy) => ((gy + 1) * stride + (gx + 1)) * 2 + 1;

    const gxStart = Math.max(-1, sx - 1);
    const gxEnd = Math.min(W, ex);
    const gyStart = Math.max(-1, sy - 1);
    const gyEnd = Math.min(H, ey);

    for (let gy = gyStart; gy <= gyEnd; gy++) {
      for (let gx = gxStart; gx <= gxEnd; gx++) {
        const a00 = alphaAt(gx, gy);
        const a10 = alphaAt(gx + 1, gy);
        const a11 = alphaAt(gx + 1, gy + 1);
        const a01 = alphaAt(gx, gy + 1);
        const code =
          (a00 >= T ? 1 : 0) |
          (a10 >= T ? 2 : 0) |
          (a11 >= T ? 4 : 0) |
          (a01 >= T ? 8 : 0);
        if (code === 0 || code === 15) continue;
        let segs = MS_CASES[code];
        if (!segs) {
          const avg = (a00 + a10 + a11 + a01) * 0.25;
          if (code === 5) segs = avg >= T ? [[3, 2], [1, 0]] : [[3, 0], [1, 2]];
          else segs = avg >= T ? [[0, 3], [2, 1]] : [[0, 1], [2, 3]];
        }
        for (let s = 0; s < segs.length; s++) {
          const e1 = segs[s][0];
          const e2 = segs[s][1];
          let k1, x1, y1, k2, x2, y2;
          if (e1 === 0) {
            k1 = hKey(gx, gy);
            x1 = (gx + (T - a00) / (a10 - a00) + 0.5) * invW;
            y1 = (gy + 0.5) * invH;
          } else if (e1 === 1) {
            k1 = vKey(gx + 1, gy);
            x1 = (gx + 1.5) * invW;
            y1 = (gy + (T - a10) / (a11 - a10) + 0.5) * invH;
          } else if (e1 === 2) {
            k1 = hKey(gx, gy + 1);
            x1 = (gx + (T - a01) / (a11 - a01) + 0.5) * invW;
            y1 = (gy + 1.5) * invH;
          } else {
            k1 = vKey(gx, gy);
            x1 = (gx + 0.5) * invW;
            y1 = (gy + (T - a00) / (a01 - a00) + 0.5) * invH;
          }
          if (e2 === 0) {
            k2 = hKey(gx, gy);
            x2 = (gx + (T - a00) / (a10 - a00) + 0.5) * invW;
            y2 = (gy + 0.5) * invH;
          } else if (e2 === 1) {
            k2 = vKey(gx + 1, gy);
            x2 = (gx + 1.5) * invW;
            y2 = (gy + (T - a10) / (a11 - a10) + 0.5) * invH;
          } else if (e2 === 2) {
            k2 = hKey(gx, gy + 1);
            x2 = (gx + (T - a01) / (a11 - a01) + 0.5) * invW;
            y2 = (gy + 1.5) * invH;
          } else {
            k2 = vKey(gx, gy);
            x2 = (gx + 0.5) * invW;
            y2 = (gy + (T - a00) / (a01 - a00) + 0.5) * invH;
          }
          ptX.set(k1, x1);
          ptY.set(k1, y1);
          ptX.set(k2, x2);
          ptY.set(k2, y2);
          next.set(k1, k2);
        }
      }
    }

    if (next.size > 0) {
      path = new Path2D();
      const visited = new Set();
      for (const start of next.keys()) {
        if (visited.has(start)) continue;
        const xs = [];
        const ys = [];
        let cur = start;
        while (cur !== undefined && !visited.has(cur)) {
          visited.add(cur);
          xs.push(ptX.get(cur));
          ys.push(ptY.get(cur));
          cur = next.get(cur);
        }
        if (xs.length < 3) continue;
        // Merge near-collinear consecutive segments so the vector clip path stays lightweight.
        path.moveTo(xs[0], ys[0]);
        let px0 = xs[0];
        let py0 = ys[0];
        let px1 = xs[1];
        let py1 = ys[1];
        for (let i = 2; i < xs.length; i++) {
          const x2 = xs[i];
          const y2 = ys[i];
          const cross = Math.abs((px1 - px0) * (y2 - py0) - (py1 - py0) * (x2 - px0));
          if (cross < 1.5e-7) {
            px1 = x2;
            py1 = y2;
          } else {
            path.lineTo(px1, py1);
            px0 = px1;
            py0 = py1;
            px1 = x2;
            py1 = y2;
          }
        }
        path.lineTo(px1, py1);
        path.closePath();
      }
    }
  }

  cached = {
    empty: false,
    sx,
    sy,
    sw,
    sh,
    u0: sx * invW,
    v0: sy * invH,
    uw: sw * invW,
    vh: sh * invH,
    maxNormR: Math.sqrt(maxNormR2) + Math.max(invW, invH),
    path,
  };
  maskGeometryCache.set(mask, cached);
  return cached;
}

/** Pre-extracts and caches the silhouette geometry/Path2D for a coverage mask ahead of frame 1. */
export function warmGlyphMaskGeometry(mask) {
  if (!mask) return;
  getMaskGeometry(mask);
}

/**
 * Software-composites `sprites` in source-over order into an initially-clear `image` buffer using
 * compiled stride-indexed atlas tiles. Returns whether any pixel was written and populates `dirtyOut`.
 */
function measureSpriteBounds(atlas, sprites, frameW, frameH, out) {
  const { at, glyph, rgba } = sprites;
  const tiles = atlas.tiles;
  const tileCount = tiles.length;
  const spriteCount = glyph.length;
  const halfW = atlas.W / 2;
  const halfH = atlas.H / 2;
  let minX = frameW;
  let minY = frameH;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < spriteCount; i++) {
    if (rgba[i * 4 + 3] === 0) continue;
    const glyphIndex = glyph[i];
    if (glyphIndex >= tileCount) continue;
    const tile = tiles[glyphIndex];
    if (tile.count === 0) continue;
    const left = Math.floor(at[i * 2] - halfW);
    const top = Math.floor(at[i * 2 + 1] - halfH);
    const bx0 = left + tile.minX;
    const bx1 = left + tile.maxX;
    const by0 = top + tile.minY;
    const by1 = top + tile.maxY;
    if (bx1 <= 0 || bx0 >= frameW || by1 <= 0 || by0 >= frameH) continue;
    const c0x = bx0 < 0 ? 0 : bx0;
    const c1x = bx1 > frameW ? frameW : bx1;
    const c0y = by0 < 0 ? 0 : by0;
    const c1y = by1 > frameH ? frameH : by1;
    if (c0x < minX) minX = c0x;
    if (c1x > maxX) maxX = c1x;
    if (c0y < minY) minY = c0y;
    if (c1y > maxY) maxY = c1y;
  }
  if (minX >= maxX || minY >= maxY) return false;
  out.minX = minX;
  out.minY = minY;
  out.maxX = maxX;
  out.maxY = maxY;
  return true;
}

function rasterSpritesInto(image, u32, atlas, sprites, dirtyOut, originX = 0, originY = 0) {
  const { data, width, height } = image;
  const { at, glyph, rgba } = sprites;
  const tiles = atlas.tiles;
  const tileCount = tiles.length;
  const spriteCount = glyph.length;
  const halfW = atlas.W / 2;
  const halfH = atlas.H / 2;

  let dMinX = width;
  let dMinY = height;
  let dMaxX = 0;
  let dMaxY = 0;

  for (let i = 0; i < spriteCount; i++) {
    const rgbaBase = i * 4;
    const rgbaA = rgba[rgbaBase + 3];
    if (rgbaA === 0) continue;

    const glyphIndex = glyph[i];
    if (glyphIndex >= tileCount) continue;
    const tile = tiles[glyphIndex];
    const count = tile.count;
    if (count === 0) continue;

    const left = Math.floor(at[i * 2] - halfW) - originX;
    const top = Math.floor(at[i * 2 + 1] - halfH) - originY;
    const boxMinX = left + tile.minX;
    const boxMaxX = left + tile.maxX;
    const boxMinY = top + tile.minY;
    const boxMaxY = top + tile.maxY;
    if (boxMaxX <= 0 || boxMinX >= width || boxMaxY <= 0 || boxMinY >= height) continue;

    const clipMinX = boxMinX < 0 ? 0 : boxMinX;
    const clipMaxX = boxMaxX > width ? width : boxMaxX;
    const clipMinY = boxMinY < 0 ? 0 : boxMinY;
    const clipMaxY = boxMaxY > height ? height : boxMaxY;
    if (clipMinX < dMinX) dMinX = clipMinX;
    if (clipMaxX > dMaxX) dMaxX = clipMaxX;
    if (clipMinY < dMinY) dMinY = clipMinY;
    if (clipMaxY > dMaxY) dMaxY = clipMaxY;

    const r = rgba[rgbaBase];
    const g = rgba[rgbaBase + 1];
    const b = rgba[rgbaBase + 2];
    const tileAlpha = tile.alpha;
    const fullyInside =
      boxMinX >= 0 && boxMaxX <= width && boxMinY >= 0 && boxMaxY <= height;

    if (fullyInside) {
      const off32 = getTilePixelOffsets(tile, width);
      const base32 = top * width + left;
      if (u32) {
        const rgb24 = r | (g << 8) | (b << 16);
        if (rgbaA === 255) {
          for (let k = 0; k < count; k++) {
            const p32 = base32 + off32[k];
            const a = tileAlpha[k];
            if (u32[p32] === 0) {
              u32[p32] = rgb24 | (a << 24);
            } else {
              const p = p32 << 2;
              const dstA = data[p + 3];
              const kept = dstA * (1 - a * INV255);
              const sum = a + kept;
              const inv = 1 / sum;
              data[p] = (r * a + data[p] * kept) * inv;
              data[p + 1] = (g * a + data[p + 1] * kept) * inv;
              data[p + 2] = (b * a + data[p + 2] * kept) * inv;
              data[p + 3] = sum;
            }
          }
        } else {
          const opacity = rgbaA * INV255;
          for (let k = 0; k < count; k++) {
            const p32 = base32 + off32[k];
            const a = tileAlpha[k] * opacity;
            if (u32[p32] === 0) {
              u32[p32] = rgb24 | (((a + 0.5) | 0) << 24);
            } else {
              const p = p32 << 2;
              const dstA = data[p + 3];
              const kept = dstA * (1 - a * INV255);
              const sum = a + kept;
              const inv = 1 / sum;
              data[p] = (r * a + data[p] * kept) * inv;
              data[p + 1] = (g * a + data[p + 1] * kept) * inv;
              data[p + 2] = (b * a + data[p + 2] * kept) * inv;
              data[p + 3] = sum;
            }
          }
        }
      } else {
        const opacity = rgbaA * INV255;
        for (let k = 0; k < count; k++) {
          const p = (base32 + off32[k]) << 2;
          const a = rgbaA === 255 ? tileAlpha[k] : tileAlpha[k] * opacity;
          const dstA = data[p + 3];
          if (dstA === 0) {
            data[p] = r;
            data[p + 1] = g;
            data[p + 2] = b;
            data[p + 3] = a;
          } else {
            const kept = dstA * (1 - a * INV255);
            const sum = a + kept;
            const inv = 1 / sum;
            data[p] = (r * a + data[p] * kept) * inv;
            data[p + 1] = (g * a + data[p + 1] * kept) * inv;
            data[p + 2] = (b * a + data[p + 2] * kept) * inv;
            data[p + 3] = sum;
          }
        }
      }
    } else {
      const tileDx = tile.dx;
      const tileDy = tile.dy;
      const rgb24 = u32 ? r | (g << 8) | (b << 16) : 0;
      const opacity = rgbaA * INV255;
      for (let k = 0; k < count; k++) {
        const px = left + tileDx[k];
        if (px < 0 || px >= width) continue;
        const py = top + tileDy[k];
        if (py < 0 || py >= height) continue;
        const p32 = py * width + px;
        const a = rgbaA === 255 ? tileAlpha[k] : tileAlpha[k] * opacity;
        if (u32 && u32[p32] === 0) {
          u32[p32] = rgb24 | (((a + 0.5) | 0) << 24);
        } else {
          const p = p32 << 2;
          const dstA = data[p + 3];
          if (dstA === 0) {
            data[p] = r;
            data[p + 1] = g;
            data[p + 2] = b;
            data[p + 3] = a;
          } else {
            const kept = dstA * (1 - a * INV255);
            const sum = a + kept;
            const inv = 1 / sum;
            data[p] = (r * a + data[p] * kept) * inv;
            data[p + 1] = (g * a + data[p + 1] * kept) * inv;
            data[p + 2] = (b * a + data[p + 2] * kept) * inv;
            data[p + 3] = sum;
          }
        }
      }
    }
  }

  if (dMinX < dMaxX && dMinY < dMaxY) {
    dirtyOut.minX = dMinX;
    dirtyOut.minY = dMinY;
    dirtyOut.maxX = dMaxX;
    dirtyOut.maxY = dMaxY;
    return true;
  }
  return false;
}

/**
 * Creates a reusable Canvas 2D rasterizer for `GlyphFrame` objects.
 *
 * - `draw(frame, atlas)` composites `frame` onto the rasterizer's `composed` canvas and returns
 *   `{ canvas, dirty }`.
 * - `paint(targetCtx, frame, atlas, destX, destY, alpha)` renders `frame` directly onto `targetCtx`
 *   at device-pixel `(destX, destY)` with opacity `alpha`, bypassing the `composed` canvas entirely
 *   when `alpha >= 0.999` and no field layer is present.
 */
export function createGlyphFrameRaster({ doc = document, composed = doc.createElement('canvas') } = {}) {
  const cc = composed.getContext('2d');
  const spriteCanvas = doc.createElement('canvas');
  const spc = spriteCanvas.getContext('2d');
  const bodyScratch = doc.createElement('canvas');
  const bsc = bodyScratch.getContext('2d');

  let bodyCanvas = null;
  let bc = null;
  let maskScratch = null;
  let msc = null;
  let fadeCanvas = null;
  let fc = null;
  let bodyImage = null;
  let clipCache = null;

  let image = null;
  let u32 = null;
  let spriteOriginX = 0;
  let spriteOriginY = 0;
  let prevSpriteMinY = 0;
  let prevSpriteMaxY = 0;
  let hasPrevSpriteDirty = false;
  let hasPrevComposedDirty = false;
  let hasPrevFadeDirty = false;
  const prevComposedDirty = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const prevFadeDirty = { w: 0, h: 0 };
  const spriteBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const spriteDirty = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const bodyBounds = { x0: 0, y0: 0, x1: 0, y1: 0 };
  const resultDirty = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const ceil32 = (v) => ((v + 31) & ~31);

  function ensureClipCanvas(mask) {
    if (clipCache?.mask === mask) return clipCache.canvas;
    const c = clipCache?.canvas ?? doc.createElement('canvas');
    c.width = mask.width;
    c.height = mask.height;
    const cx = c.getContext('2d');
    if (cx) {
      const img = cx.createImageData(mask.width, mask.height);
      img.data.set(mask.rgba);
      cx.putImageData(img, 0, 0);
    }
    clipCache = { mask, canvas: c };
    return c;
  }

  function uploadBodyScratch(body) {
    if (!bsc) return false;
    if (bodyScratch.width !== body.cols) bodyScratch.width = body.cols;
    if (bodyScratch.height !== body.rows) bodyScratch.height = body.rows;
    if (!bodyImage || bodyImage.width !== body.cols || bodyImage.height !== body.rows) {
      bodyImage = bsc.createImageData(body.cols, body.rows);
    }
    bodyImage.data.set(body.rgba);
    bsc.putImageData(bodyImage, 0, 0);
    return true;
  }

  /**
   * Paints `body` directly onto `targetCtx` at `(destX, destY)` and records its frame-local bounds
   * in `bodyBounds`. Uses a cached vector `Path2D` silhouette clip when `body.clip` is present
   * without `fadeMask`, avoiding any offscreen `bodyCanvas` + `destination-in` pass.
   */
  function paintBodyOnto(targetCtx, frame, body, destX, destY) {
    if (!hasVisibleBodyAlpha(body.rgba) || !uploadBodyScratch(body)) return false;
    const [cellW, cellH] = frame.grid.cell;

    if (body.clip && !body.fadeMask) {
      const { rect, mask } = body.clip;
      const geom = getMaskGeometry(mask);
      if (geom.empty) return false;
      const rectCx = rect.x + rect.width * 0.5;
      const rectCy = rect.y + rect.height * 0.5;
      const centerDist = Math.hypot(rectCx - body.disc.cx, rectCy - body.disc.cy);
      const maxMaskReach = geom.maxNormR * Math.max(rect.width, rect.height);
      const insideDisc = centerDist + maxMaskReach <= body.disc.R;

      if (geom.path && insideDisc && rect.width > 0 && rect.height > 0) {
        const subX = rect.x + geom.u0 * rect.width;
        const subY = rect.y + geom.v0 * rect.height;
        const subW = geom.uw * rect.width;
        const subH = geom.vh * rect.height;
        targetCtx.save();
        targetCtx.translate(destX + rect.x, destY + rect.y);
        targetCtx.scale(rect.width, rect.height);
        targetCtx.clip(geom.path, 'evenodd');
        targetCtx.drawImage(
          bodyScratch,
          subX / cellW,
          subY / cellH,
          subW / cellW,
          subH / cellH,
          geom.u0,
          geom.v0,
          geom.uw,
          geom.vh,
        );
        targetCtx.restore();
        bodyBounds.x0 = Math.max(0, Math.floor(subX));
        bodyBounds.y0 = Math.max(0, Math.floor(subY));
        bodyBounds.x1 = Math.min(frame.width, Math.ceil(subX + subW));
        bodyBounds.y1 = Math.min(frame.height, Math.ceil(subY + subH));
        return true;
      }
    }

    // Fallback offscreen Canvas 2D path (disc planets, fadeMask, partial disc clip, or no Path2D).
    if (!bodyCanvas) {
      bodyCanvas = doc.createElement('canvas');
      bc = bodyCanvas.getContext('2d');
    }
    if (!bc) return false;
    if (bodyCanvas.width !== frame.width) bodyCanvas.width = frame.width;
    if (bodyCanvas.height !== frame.height) bodyCanvas.height = frame.height;
    bc.clearRect(0, 0, frame.width, frame.height);
    bc.save();
    bc.beginPath();
    bc.arc(body.disc.cx, body.disc.cy, body.disc.R, 0, Math.PI * 2);
    bc.clip();
    if (body.clip) {
      const { rect } = body.clip;
      bc.beginPath();
      bc.rect(rect.x, rect.y, rect.width, rect.height);
      bc.clip();
    }
    bc.drawImage(bodyScratch, 0, 0, body.cols * cellW, body.rows * cellH);
    bc.restore();

    if (body.clip) {
      const { mask, rect } = body.clip;
      bc.globalCompositeOperation = 'destination-in';
      bc.drawImage(ensureClipCanvas(mask), rect.x, rect.y, rect.width, rect.height);
      bc.globalCompositeOperation = 'source-over';
    }
    if (body.fadeMask) {
      const m = body.fadeMask;
      if (!maskScratch) {
        maskScratch = doc.createElement('canvas');
        msc = maskScratch.getContext('2d');
      }
      if (msc) {
        if (maskScratch.width !== m.width) maskScratch.width = m.width;
        if (maskScratch.height !== m.height) maskScratch.height = m.height;
        const fm = msc.createImageData(m.width, m.height);
        fm.data.set(m.rgba);
        msc.putImageData(fm, 0, 0);
        bc.globalCompositeOperation = 'destination-in';
        bc.fillStyle = bc.createPattern(maskScratch, 'repeat-x') ?? '#fff';
        bc.fillRect(0, 0, frame.width, frame.height);
        bc.globalCompositeOperation = 'source-over';
      }
    }
    targetCtx.drawImage(bodyCanvas, destX, destY);
    bodyBounds.x0 = 0;
    bodyBounds.y0 = 0;
    bodyBounds.x1 = frame.width;
    bodyBounds.y1 = frame.height;
    return true;
  }

  function ensureSpriteImage(needW, needH, allocW, allocH, maxW, maxH) {
    if (!spc) return false;
    let curW = spriteCanvas.width;
    let curH = spriteCanvas.height;
    const needGrow = !image || curW < needW || curH < needH;
    const needShrink = !needGrow && (curW > maxW || curH > maxH);
    if (needGrow || needShrink) {
      const targetW = needGrow ? Math.max(curW, allocW) : allocW;
      const targetH = needGrow ? Math.max(curH, allocH) : allocH;
      const nextW = Math.min(maxW, ceil32(targetW));
      const nextH = Math.min(maxH, ceil32(targetH));
      if (spriteCanvas.width !== nextW || spriteCanvas.height !== nextH) {
        spriteCanvas.width = nextW;
        spriteCanvas.height = nextH;
      }
      image = spc.createImageData(nextW, nextH);
      u32 = LITTLE_ENDIAN && image.data?.buffer ? new Uint32Array(image.data.buffer) : null;
      hasPrevSpriteDirty = false;
      return true;
    }
    if (hasPrevSpriteDirty) {
      if (u32) {
        u32.fill(0, prevSpriteMinY * curW, prevSpriteMaxY * curW);
      } else {
        image.data.fill(0, prevSpriteMinY * curW * 4, prevSpriteMaxY * curW * 4);
      }
      hasPrevSpriteDirty = false;
    }
    return true;
  }

  function prepareSprites(frame, atlas, sprites) {
    if (!sprites.glyph.length) return false;
    if (!measureSpriteBounds(atlas, sprites, frame.width, frame.height, spriteBounds)) return false;
    const ox = spriteBounds.minX;
    const oy = spriteBounds.minY;
    const bw = spriteBounds.maxX - ox;
    const bh = spriteBounds.maxY - oy;
    const clipRect = frame.body?.clip?.rect;
    // Size with mark-halo headroom on first grow so steady-state breathing never resizes spriteCanvas.
    const allocW = Math.min(
      frame.width,
      Math.max(bw + atlas.W, clipRect ? Math.ceil(clipRect.width * 1.36) : 0),
    );
    const allocH = Math.min(
      frame.height,
      Math.max(bh + atlas.H, clipRect ? Math.ceil(clipRect.height * 1.52) : 0),
    );
    if (!ensureSpriteImage(bw, bh, allocW, allocH, frame.width, frame.height)) return false;
    spriteOriginX = ox;
    spriteOriginY = oy;
    const hasSprites = rasterSpritesInto(image, u32, atlas, sprites, spriteDirty, ox, oy);
    if (!hasSprites) return false;
    prevSpriteMinY = spriteDirty.minY;
    prevSpriteMaxY = spriteDirty.maxY;
    hasPrevSpriteDirty = true;
    const dw = spriteDirty.maxX - spriteDirty.minX;
    const dh = spriteDirty.maxY - spriteDirty.minY;
    spc.putImageData(image, 0, 0, spriteDirty.minX, spriteDirty.minY, dw, dh);
    return true;
  }

  function draw(frame, atlas) {
    if (!cc) return { canvas: composed, dirty: null };
    const { width, height, body, field, sprites } = frame;
    if (composed.width !== width || composed.height !== height) {
      composed.width = width;
      composed.height = height;
      hasPrevComposedDirty = false;
    } else if (hasPrevComposedDirty) {
      cc.clearRect(
        prevComposedDirty.minX,
        prevComposedDirty.minY,
        prevComposedDirty.maxX - prevComposedDirty.minX,
        prevComposedDirty.maxY - prevComposedDirty.minY,
      );
      hasPrevComposedDirty = false;
    }

    let dMinX = width;
    let dMinY = height;
    let dMaxX = 0;
    let dMaxY = 0;
    const include = (x0, y0, x1, y1) => {
      if (x0 < dMinX) dMinX = x0;
      if (y0 < dMinY) dMinY = y0;
      if (x1 > dMaxX) dMaxX = x1;
      if (y1 > dMaxY) dMaxY = y1;
    };

    if (field && prepareSprites(frame, atlas, field.sprites)) {
      const dw = spriteDirty.maxX - spriteDirty.minX;
      const dh = spriteDirty.maxY - spriteDirty.minY;
      const dx = spriteOriginX + spriteDirty.minX;
      const dy = spriteOriginY + spriteDirty.minY;
      cc.drawImage(
        spriteCanvas,
        spriteDirty.minX,
        spriteDirty.minY,
        dw,
        dh,
        dx,
        dy,
        dw,
        dh,
      );
      const { mask, maskExtent } = field;
      if (!maskScratch) {
        maskScratch = doc.createElement('canvas');
        msc = maskScratch.getContext('2d');
      }
      if (msc) {
        if (maskScratch.width !== mask.width) maskScratch.width = mask.width;
        if (maskScratch.height !== mask.height) maskScratch.height = mask.height;
        const mImg = msc.createImageData(mask.width, mask.height);
        mImg.data.set(mask.rgba);
        msc.putImageData(mImg, 0, 0);
        cc.globalCompositeOperation = 'destination-in';
        cc.drawImage(maskScratch, 0, 0, maskExtent[0], maskExtent[1]);
        cc.globalCompositeOperation = 'source-over';
      }
      include(dx, dy, dx + dw, dy + dh);
    }

    if (body && paintBodyOnto(cc, frame, body, 0, 0)) {
      include(bodyBounds.x0, bodyBounds.y0, bodyBounds.x1, bodyBounds.y1);
    }

    if (sprites.glyph.length > 0 && prepareSprites(frame, atlas, sprites)) {
      const dw = spriteDirty.maxX - spriteDirty.minX;
      const dh = spriteDirty.maxY - spriteDirty.minY;
      const dx = spriteOriginX + spriteDirty.minX;
      const dy = spriteOriginY + spriteDirty.minY;
      cc.drawImage(
        spriteCanvas,
        spriteDirty.minX,
        spriteDirty.minY,
        dw,
        dh,
        dx,
        dy,
        dw,
        dh,
      );
      include(dx, dy, dx + dw, dy + dh);
    }

    if (dMinX < dMaxX && dMinY < dMaxY) {
      prevComposedDirty.minX = resultDirty.minX = dMinX;
      prevComposedDirty.minY = resultDirty.minY = dMinY;
      prevComposedDirty.maxX = resultDirty.maxX = dMaxX;
      prevComposedDirty.maxY = resultDirty.maxY = dMaxY;
      hasPrevComposedDirty = true;
      return { canvas: composed, dirty: resultDirty };
    }
    return { canvas: composed, dirty: null };
  }

  function paint(targetCtx, frame, atlas, destX, destY, alpha = 1) {
    if (!targetCtx || alpha <= 0) return false;

    // At full opacity without a masked field layer, paint body and sprites straight onto targetCtx
    // in painter order, eliminating the intermediate `composed` canvas copy entirely.
    if (alpha >= 0.999 && !frame.field) {
      let drew = false;
      if (frame.body) {
        targetCtx.globalAlpha = 1;
        if (paintBodyOnto(targetCtx, frame, frame.body, destX, destY)) {
          drew = true;
        }
      }
      if (frame.sprites.glyph.length > 0 && prepareSprites(frame, atlas, frame.sprites)) {
        const dw = spriteDirty.maxX - spriteDirty.minX;
        const dh = spriteDirty.maxY - spriteDirty.minY;
        targetCtx.globalAlpha = 1;
        targetCtx.drawImage(
          spriteCanvas,
          spriteDirty.minX,
          spriteDirty.minY,
          dw,
          dh,
          destX + spriteOriginX + spriteDirty.minX,
          destY + spriteOriginY + spriteDirty.minY,
          dw,
          dh,
        );
        drew = true;
      }
      return drew;
    }

    // Group-opacity path without a masked field: composite into a tight grow-only `fadeCanvas`
    // sized to the active mark/sprite union instead of allocating a full-viewport `composed` buffer.
    if (!frame.field) {
      const hasSprites = frame.sprites.glyph.length > 0 && prepareSprites(frame, atlas, frame.sprites);
      let uMinX = frame.width;
      let uMinY = frame.height;
      let uMaxX = 0;
      let uMaxY = 0;
      if (hasSprites) {
        uMinX = spriteOriginX + spriteDirty.minX;
        uMinY = spriteOriginY + spriteDirty.minY;
        uMaxX = spriteOriginX + spriteDirty.maxX;
        uMaxY = spriteOriginY + spriteDirty.maxY;
      }
      if (frame.body) {
        if (frame.body.clip && !frame.body.fadeMask) {
          const { rect, mask } = frame.body.clip;
          const geom = getMaskGeometry(mask);
          if (!geom.empty && rect.width > 0 && rect.height > 0) {
            const bx0 = Math.max(0, Math.floor(rect.x + geom.u0 * rect.width));
            const by0 = Math.max(0, Math.floor(rect.y + geom.v0 * rect.height));
            const bx1 = Math.min(frame.width, Math.ceil(rect.x + (geom.u0 + geom.uw) * rect.width));
            const by1 = Math.min(frame.height, Math.ceil(rect.y + (geom.v0 + geom.vh) * rect.height));
            if (bx0 < uMinX) uMinX = bx0;
            if (by0 < uMinY) uMinY = by0;
            if (bx1 > uMaxX) uMaxX = bx1;
            if (by1 > uMaxY) uMaxY = by1;
          }
        } else {
          uMinX = 0;
          uMinY = 0;
          uMaxX = frame.width;
          uMaxY = frame.height;
        }
      }
      if (uMinX >= uMaxX || uMinY >= uMaxY) return false;
      const uw = uMaxX - uMinX;
      const uh = uMaxY - uMinY;
      if (!fadeCanvas) {
        fadeCanvas = doc.createElement('canvas');
        fc = fadeCanvas.getContext('2d');
      }
      if (fc) {
        const curW = fadeCanvas.width;
        const curH = fadeCanvas.height;
        if (curW < uw || curH < uh || curW > frame.width || curH > frame.height) {
          fadeCanvas.width = Math.min(frame.width, ceil32(Math.max(curW < uw ? uw : curW, uw)));
          fadeCanvas.height = Math.min(frame.height, ceil32(Math.max(curH < uh ? uh : curH, uh)));
          hasPrevFadeDirty = false;
        } else if (hasPrevFadeDirty) {
          fc.clearRect(0, 0, prevFadeDirty.w, prevFadeDirty.h);
          hasPrevFadeDirty = false;
        }
        let drew = false;
        if (frame.body && paintBodyOnto(fc, frame, frame.body, -uMinX, -uMinY)) {
          drew = true;
        }
        if (hasSprites) {
          const dw = spriteDirty.maxX - spriteDirty.minX;
          const dh = spriteDirty.maxY - spriteDirty.minY;
          fc.globalAlpha = 1;
          fc.drawImage(
            spriteCanvas,
            spriteDirty.minX,
            spriteDirty.minY,
            dw,
            dh,
            spriteOriginX + spriteDirty.minX - uMinX,
            spriteOriginY + spriteDirty.minY - uMinY,
            dw,
            dh,
          );
          drew = true;
        }
        if (!drew) return false;
        prevFadeDirty.w = uw;
        prevFadeDirty.h = uh;
        hasPrevFadeDirty = true;
        targetCtx.globalAlpha = alpha;
        targetCtx.drawImage(fadeCanvas, 0, 0, uw, uh, destX + uMinX, destY + uMinY, uw, uh);
        targetCtx.globalAlpha = 1;
        return true;
      }
    }

    // Masked field fallback: composite into `composed` first, then blit the populated dirty rectangle.
    const { canvas, dirty } = draw(frame, atlas);
    if (!dirty) return false;
    const dw = dirty.maxX - dirty.minX;
    const dh = dirty.maxY - dirty.minY;
    targetCtx.globalAlpha = alpha;
    targetCtx.drawImage(
      canvas,
      dirty.minX,
      dirty.minY,
      dw,
      dh,
      destX + dirty.minX,
      destY + dirty.minY,
      dw,
      dh,
    );
    targetCtx.globalAlpha = 1;
    return true;
  }

  function release() {
    releaseCanvas(spriteCanvas);
    releaseCanvas(bodyCanvas);
    releaseCanvas(bodyScratch);
    releaseCanvas(maskScratch);
    releaseCanvas(fadeCanvas);
    if (clipCache) releaseCanvas(clipCache.canvas);
    bodyCanvas = bc = maskScratch = msc = fadeCanvas = fc = bodyImage = clipCache = null;
    image = u32 = null;
    hasPrevSpriteDirty = false;
    hasPrevComposedDirty = false;
    hasPrevFadeDirty = false;
  }

  return { canvas: composed, draw, paint, release };
}
