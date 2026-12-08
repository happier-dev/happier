// The grey Loading mark above the intro's era line (design lab loading-mark-1205, website intro, owner 12-08).
// The mark is the app's own: Brand's `createLoadingMarkScene` (the launch curtain's call: its 320 px box, default
// origin, grey through the theme's ink, decoding in from the centre) sampled by Brand's `createGlyphFrameSampler`, then
// rasterised here on canvas 2D in the app's mono. The box is placed whole at a device pixel, never resampled.
// Every body cell is built by the field (intro-field.js markFeed): a cell is absent until its character lands, through
// the kernel's per-cell look (`pose.cells` presence); the mark's own gathering glyphs leave from field particles.
//
// The raster below is the website's small copy of the app's canvas-2D glyph raster
// (apps/ui/sources/components/atmosphere/glyph/glyphRaster.web.ts and glyphAtlasLayout.ts: atlas packing, sprite and
// body compositing, without the field cache), because the site cannot import the app. Keep the two in step.
import {
  createGlyphFrameSampler,
  createLoadingMarkScene,
  glyphDotRadii,
  glyphLatticeRadius,
  glyphLatticeTile,
  glyphRampChars,
  glyphRampFirstTile,
  glyphSmallDigitHeight,
  loadingGatheringDigits,
  loadingGatheringFlight,
  loadingMarkDecodeS,
  loadingMarkRadius,
  loadingMarkRadiusAt,
  markOutlineDepth,
} from '@happier-dev/brand/glyph-scene';
import { RAMP_FONT, rampFace } from './intro-field.js';

const BOX = 320;
const cell = [8, 16];
const clamp = (v) => Math.min(1, Math.max(0, v));
const hex = (v) => [1, 3, 5].map((at) => parseInt(v.slice(at, at + 2), 16));
/** The app's ink roles and launch canvas per theme: the grey the Loading mark is toned in (light depth +1 is the kernel's). */
const ROLES = {
  dark: {
    canvas: hex('#141212'),
    primary: hex('#EFEFEF'),
    secondary: hex('#A6A39F'),
    tertiary: hex('#8E8A86'),
  },
  light: {
    canvas: hex('#F5F5F5'),
    primary: hex('#222222'),
    secondary: hex('#58585D'),
    tertiary: hex('#6C6C70'),
  },
};
/** The kernel caches a tone by identity: one object per theme. */
const TONES = {
  dark: { ink: ROLES.dark, colour: 0 },
  light: { ink: ROLES.light, colour: 0 },
};

export {
  loadingMarkRadius as MARK_R,
  loadingGatheringDigits,
  loadingGatheringFlight,
};

/**
 * The mark's body cells in its 320 px box (8 × 16 cells) and when the loader's decode front resolves each one (the
 * kernel's radial appearance: assemblyFront(p) = 1.2 (1 − (1 − p)²) reaching the cell's distance / 1.3 plus half its
 * 0.12 fade).
 */
export function markCells() {
  const out = [];
  for (let j = 0; j < BOX / cell[1]; j++)
    for (let i = 0; i < BOX / cell[0]; i++) {
      const x = (i + 0.5) * cell[0],
        y = (j + 0.5) * cell[1];
      const fx = (x - BOX / 2) / loadingMarkRadius,
        fy = (y - BOX / 2) / loadingMarkRadius;
      if (markOutlineDepth(fx, fy) <= 0) continue;
      const f = Math.hypot(fx, fy) / 1.3 + 0.06;
      const p = f >= 1.2 ? 1 : 1 - Math.sqrt(1 - f / 1.2);
      out.push({ i, j, x, y, frontS: p * loadingMarkDecodeS });
    }
  return out;
}

// ── Atlas: Brand's tiles (the ramp, the small ramp, a block, the field's dots, the planet's light ramp, its lattice dot).
const rampHeight = 0.72 / 0.94;
async function maskAtlas(spec, dpr) {
  const cw = Math.max(3, Math.round(spec.w * dpr)),
    ch = Math.max(5, Math.round(spec.h * dpr)),
    gh = spec.h * dpr;
  const list = Array.from(spec.chars);
  const c = document.createElement('canvas');
  c.width = cw * list.length;
  c.height = ch;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = '#fff';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.font = `${Math.round(gh * 0.94)}px "${RAMP_FONT}"`;
  list.forEach((g, n) => x.fillText(g, n * cw + cw / 2, ch / 2 + gh * 0.04));
  const px = x.getImageData(0, 0, c.width, ch).data,
    masks = new Uint8Array(cw * ch * list.length);
  list.forEach((_g, n) => {
    for (let y = 0; y < ch; y++)
      for (let xx = 0; xx < cw; xx++)
        masks[n * cw * ch + y * cw + xx] =
          px[(y * cw * list.length + n * cw + xx) * 4 + 3];
  });
  c.width = c.height = 0;
  return { cw, ch, masks };
}
async function buildAtlas(dpr) {
  const W = Math.round(cell[0] * dpr),
    H = Math.round(cell[1] * dpr);
  const [regular, small, ramp] = await Promise.all([
    maskAtlas({ w: W / dpr, h: H / dpr, chars: glyphRampChars }, dpr),
    maskAtlas(
      {
        w: (W * 0.75) / dpr,
        h: (H * glyphSmallDigitHeight) / dpr,
        chars: glyphRampChars,
      },
      dpr,
    ),
    maskAtlas(
      { w: W / dpr, h: (H * rampHeight) / dpr, chars: glyphRampChars },
      dpr,
    ),
  ]);
  // Packed as alpha tiles; the raster tints them with each sprite's colour.
  const columns = glyphLatticeTile + 1,
    tiles = [];
  for (let tile = 0; tile < columns; tile++) {
    const isRamp = tile >= glyphRampFirstTile && tile < glyphLatticeTile;
    const src = isRamp ? ramp : tile < 10 ? regular : small;
    const index = isRamp ? tile - glyphRampFirstTile : tile % 10;
    const left = Math.floor((W - src.cw) / 2),
      top = Math.floor((H - src.ch) / 2);
    const dx = [],
      dy = [],
      al = [];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let a = 255;
        if (tile < 20 || isRamp) {
          const sx = x - left,
            sy = y - top;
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
            255 * clamp(r + 0.5 - Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2)),
          );
        }
        if (a) {
          dx.push(x);
          dy.push(y);
          al.push(a);
        }
      }
    tiles.push({
      dx: Uint16Array.from(dx),
      dy: Uint16Array.from(dy),
      alpha: Uint8Array.from(al),
    });
  }
  return { W, H, tiles };
}

// ── Raster: the sampler's sprites (source-over per pixel) and the mark's body wash, on one box canvas.
function rasterSprites(image, atlas, sprites) {
  const { data, width, height } = image,
    { at, glyph, rgba } = sprites,
    hw = atlas.W / 2,
    hh = atlas.H / 2;
  for (let i = 0; i < glyph.length; i++) {
    const A = rgba[i * 4 + 3];
    if (!A) continue;
    const tile = atlas.tiles[glyph[i]];
    if (!tile) continue;
    const left = Math.floor(at[i * 2] - hw),
      top = Math.floor(at[i * 2 + 1] - hh),
      o = A / 255;
    const r = rgba[i * 4],
      g = rgba[i * 4 + 1],
      b = rgba[i * 4 + 2];
    for (let k = 0; k < tile.alpha.length; k++) {
      const px = left + tile.dx[k],
        py = top + tile.dy[k];
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const p = (py * width + px) * 4,
        a = A === 255 ? tile.alpha[k] : tile.alpha[k] * o,
        d = data[p + 3];
      if (d === 0) {
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = a;
        continue;
      }
      const kept = d * (1 - a / 255),
        sum = a + kept;
      data[p] = (r * a + data[p] * kept) / sum;
      data[p + 1] = (g * a + data[p + 1] * kept) / sum;
      data[p + 2] = (b * a + data[p + 2] * kept) / sum;
      data[p + 3] = sum;
    }
  }
}

function createRaster() {
  const composed = document.createElement('canvas'),
    scratch = document.createElement('canvas'),
    bodyC = document.createElement('canvas');
  const cc = composed.getContext('2d'),
    sc = scratch.getContext('2d'),
    bc = bodyC.getContext('2d');
  let image = null,
    clip = null;
  function paintBody(frame, body) {
    bodyC.width = frame.width;
    bodyC.height = frame.height;
    scratch.width = body.cols;
    scratch.height = body.rows;
    sc.putImageData(
      new ImageData(new Uint8ClampedArray(body.rgba), body.cols, body.rows),
      0,
      0,
    );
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
    bc.drawImage(
      scratch,
      0,
      0,
      body.cols * frame.grid.cell[0],
      body.rows * frame.grid.cell[1],
    );
    bc.restore();
    if (body.clip) {
      const { mask, rect } = body.clip;
      if (clip?.mask !== mask) {
        const c = clip?.canvas ?? document.createElement('canvas');
        c.width = mask.width;
        c.height = mask.height;
        c.getContext('2d').putImageData(
          new ImageData(
            new Uint8ClampedArray(mask.rgba),
            mask.width,
            mask.height,
          ),
          0,
          0,
        );
        clip = { mask, canvas: c };
      }
      bc.globalCompositeOperation = 'destination-in';
      bc.drawImage(clip.canvas, rect.x, rect.y, rect.width, rect.height);
      bc.globalCompositeOperation = 'source-over';
    }
    if (body.fadeMask) {
      const m = body.fadeMask;
      scratch.width = m.width;
      scratch.height = m.height;
      sc.putImageData(
        new ImageData(new Uint8ClampedArray(m.rgba), m.width, m.height),
        0,
        0,
      );
      bc.globalCompositeOperation = 'destination-in';
      bc.fillStyle = bc.createPattern(scratch, 'repeat-x') ?? '#fff';
      bc.fillRect(0, 0, frame.width, frame.height);
      bc.globalCompositeOperation = 'source-over';
    }
    cc.drawImage(bodyC, 0, 0);
  }
  return function raster(frame, atlas) {
    if (composed.width !== frame.width) composed.width = frame.width;
    if (composed.height !== frame.height) composed.height = frame.height;
    cc.clearRect(0, 0, frame.width, frame.height);
    if (frame.body) paintBody(frame, frame.body);
    if (frame.sprites.glyph.length) {
      if (image?.width !== frame.width || image.height !== frame.height)
        image = cc.createImageData(frame.width, frame.height);
      else image.data.fill(0);
      rasterSprites(image, atlas, frame.sprites);
      if (frame.body) {
        scratch.width = frame.width;
        scratch.height = frame.height;
        sc.putImageData(image, 0, 0);
        cc.drawImage(scratch, 0, 0);
      } else cc.putImageData(image, 0, 0);
    }
    return composed;
  };
}

/**
 * The mark stage: `ready(dpr)` resolves once the face and atlas are in; `draw(ctx, o)` composites the mark's box onto
 * `ctx` (device pixels, no transform) with its top-left at css (o.x, o.y), alpha o.alpha. o: { since (the mark's clock,
 * s), theme, dpr, waits (markFeed waits), gatherFrom (markFeed gatherFrom) }. Returns false while not ready.
 */
export function createIntroMark() {
  const atlases = new Map(),
    scene = createLoadingMarkScene(),
    sample = createGlyphFrameSampler(),
    raster = createRaster();
  const ready = (dpr) => {
    if (!atlases.has(dpr))
      atlases.set(
        dpr,
        rampFace()
          .then((ok) => (ok ? buildAtlas(dpr) : null))
          .then(
            (a) => {
              atlases.set(dpr, a);
              return !!a;
            },
            () => {
              atlases.set(dpr, null);
              return false;
            },
          ),
      );
    const a = atlases.get(dpr);
    return a instanceof Promise ? a : Promise.resolve(!!a);
  };
  const look = { since: 0, Rt: loadingMarkRadius, waits: null };
  // A waiting cell: absent until its character lands, then in over 0.1 s (the kernel's per-cell look, presence).
  const pose = {
    cells: (fx, fy, l) => {
      const land = look.waits.get(
        Math.floor((fy * look.Rt + BOX / 2) / cell[1]) * 40 +
          Math.floor((fx * look.Rt + BOX / 2) / cell[0]),
      );
      if (land !== undefined) l.presence = clamp((look.since - land) / 0.1);
    },
  };
  function draw(ctx, o) {
    const atlas = atlases.get(o.dpr);
    if (!atlas || atlas instanceof Promise) {
      ready(o.dpr);
      return false;
    }
    look.since = o.since;
    look.waits = o.waits;
    look.Rt = loadingMarkRadiusAt(
      { cx: BOX / 2, cy: BOX / 2, R: loadingMarkRadius },
      o.since,
    );
    const layers = scene(
      o.since,
      undefined,
      1,
      0,
      TONES[o.theme === 'light' ? 'light' : 'dark'],
      o.waits?.size ? pose : undefined,
    );
    if (o.gatherFrom)
      for (const layer of layers) {
        if (layer.kind !== 'traveller' || !layer.particles) continue;
        for (let index = 0; index < loadingGatheringDigits; index++) {
          const first = loadingGatheringFlight(index, 0);
          const cycle = Math.max(
            0,
            Math.floor((o.since - first.offsetS) / first.periodS),
          );
          const p = o.gatherFrom(
            index,
            cycle,
            loadingGatheringFlight(index, cycle).emitS,
          );
          if (p) {
            layer.particles[index * 8] = p.x;
            layer.particles[index * 8 + 1] = p.y;
          }
        }
      }
    const frame = sample(
      {
        view: { w: BOX, h: BOX },
        dpr: o.dpr,
        theme: o.theme === 'light' ? 'light' : 'dark',
        layers,
        cell,
      },
      { time: o.since },
    );
    const box = raster(frame, atlas);
    ctx.globalAlpha = o.alpha;
    ctx.drawImage(box, Math.round(o.x * o.dpr), Math.round(o.y * o.dpr));
    ctx.globalAlpha = 1;
    return true;
  }
  return { ready, draw };
}
