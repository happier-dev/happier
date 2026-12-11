// The grey Loading mark above the intro's era line (design lab loading-mark-1205, website intro, owner 12-08).
// The mark is the app's own: Brand's `createLoadingMarkScene` (the launch curtain's call: its 320 px box, default
// origin, grey through Brand's canonical grey palette, decoding in from the centre) sampled by Brand's
// `createGlyphFrameSampler` and rasterised by Brand's shared Canvas 2D glyph raster (`@happier-dev/brand/glyph-raster`)
// in the app's mono. The box is placed whole at a device pixel, never resampled.
// Every body cell is built by the field (intro-field.js markFeed): a cell is absent until its character lands, through
// the kernel's per-cell look (`pose.cells` presence); the mark's own gathering glyphs leave from field particles.
import { loadingMarkPassRhythm } from '@happier-dev/plugin-ui/presentation/spinnerStyles';
import {
  createGlyphFrameSampler,
  createLoadingMarkScene,
  loadingMarkApproachAt,
  loadingGatheringDigits,
  loadingGatheringFlight,
  loadingMarkDecodeS,
  loadingMarkRadius,
  loadingMarkRadiusAt,
  markOutlineDepth,
} from '@happier-dev/brand/glyph-scene';
import { loadingMarkGreyTone } from '@happier-dev/brand/glyph-palette';
import {
  buildGlyphRasterAtlas,
  createGlyphFrameRaster,
  warmGlyphMaskGeometry,
} from '@happier-dev/brand/glyph-raster';
import { RAMP_FONT, rampFace } from './intro-field.js';

const BOX = 320;
const HALF_BOX = BOX / 2;
const CELL = [8, 16];
const COLS = BOX / CELL[0];
const ROWS = BOX / CELL[1];
const MARK_ORIGIN = { cx: HALF_BOX, cy: HALF_BOX, R: loadingMarkRadius };
const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
// The mark comes closer as the field builds it (owner 12-11, FO-D44): its radius grows from 0.7 of its size to full
// size as the last field character lands, through Brand's approach (the app's opening makes the same gesture).
const APPROACH_FROM = { cx: HALF_BOX, cy: HALF_BOX, R: 0.7 * loadingMarkRadius };
// One pass of the loader's light crosses the mark (owner 12-11): its crest at the mark's foot at 0.52 s on the mark's
// clock, meeting the last landings; no other.
const PASS_AT_S = 0.52;

// Gathering flight schedules (offsetS, periodS) depend only on index, so precompute them once
// instead of recomputing 44 full loadingGatheringFlight() calls on every animation frame.
const GATHER_SCHEDULE = Array.from({ length: loadingGatheringDigits }, (_, index) => {
  const first = loadingGatheringFlight(index, 0);
  return { offsetS: first.offsetS, periodS: first.periodS };
});

/** The mark's origin in its box at `since` while it comes closer, arriving at `endS` (the last landing); then undefined. */
function approachOrigin(since, endS) {
  return endS > 0 && since < endS ? loadingMarkApproachAt(APPROACH_FROM, MARK_ORIGIN, since / endS) : undefined;
}
/** How large the mark stands at `since` (share of full size) while it comes closer, arriving at `endS`. */
export function markApproachScale(since, endS) {
  const origin = approachOrigin(since, endS);
  return origin ? origin.R / loadingMarkRadius : 1;
}

export {
  loadingMarkRadius as MARK_R,
  loadingGatheringDigits,
  loadingGatheringFlight,
};

/**
 * The mark's body cells in its 320 px box (8 x 16 cells) and when the loader's decode front resolves each one (the
 * kernel's radial appearance: assemblyFront(p) = 1.2 (1 - (1 - p)^2) reaching the cell's distance / 1.3 plus half its
 * 0.12 fade).
 */
export function markCells() {
  const out = [];
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLS; i++) {
      const x = (i + 0.5) * CELL[0],
        y = (j + 0.5) * CELL[1];
      const fx = (x - HALF_BOX) / loadingMarkRadius,
        fy = (y - HALF_BOX) / loadingMarkRadius;
      if (markOutlineDepth(fx, fy) <= 0) continue;
      const f = Math.hypot(fx, fy) / 1.3 + 0.06;
      const p = f >= 1.2 ? 1 : 1 - Math.sqrt(1 - f / 1.2);
      out.push({ i, j, x, y, frontS: p * loadingMarkDecodeS });
    }
  return out;
}

/**
 * The mark stage: `ready(dpr)` resolves once the face and atlas are in; `draw(ctx, o)` composites the mark's box onto
 * `ctx` (device pixels, no transform) with its top-left at css (o.x, o.y), alpha o.alpha. o: { since (the mark's clock,
 * s), theme, dpr, waits (markFeed waits), gatherFrom (markFeed gatherFrom) }. Returns false while not ready.
 */
export function createIntroMark() {
  const atlases = new Map();
  const scene = createLoadingMarkScene(loadingMarkPassRhythm, { passAtS: PASS_AT_S });
  const sample = createGlyphFrameSampler();
  const raster = createGlyphFrameRaster();
  const font = `"${RAMP_FONT}"`;
  let warmedMask = false;

  const ready = (dpr) => {
    if (!atlases.has(dpr))
      atlases.set(
        dpr,
        rampFace()
          .then((ok) => {
            if (!ok) return null;
            if (!warmedMask) {
              warmedMask = true;
              // Pre-extract the mark silhouette contour during warm() so frame 1 pays 0 ms for it.
              const warmFrame = sample(
                {
                  view: { w: BOX, h: BOX },
                  dpr: 1,
                  theme: 'dark',
                  layers: scene(0, undefined, 1, 0, loadingMarkGreyTone('dark')),
                  cell: CELL,
                },
                { time: 0 },
              );
              warmGlyphMaskGeometry(warmFrame.body?.clip?.mask);
            }
            return buildGlyphRasterAtlas(CELL, dpr, font, { waitForFont: false });
          })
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

  // Index `waits` (a 40x20 cell Map) into a dense Float32Array once per Map identity so
  // `pose.cells` avoids Map lookups and stops running altogether once every cell has landed.
  const waitGrid = new Float32Array(COLS * ROWS);
  let lastWaits = null;
  let lastWaitsSize = -1;
  let maxWaitEnd = -1;
  let lastLand = -1;
  const look = { since: 0, Rt: loadingMarkRadius };

  function syncWaits(waits) {
    if (!waits || !waits.size) {
      lastWaits = null;
      lastWaitsSize = 0;
      maxWaitEnd = -1;
      lastLand = -1;
      return;
    }
    if (waits === lastWaits && waits.size === lastWaitsSize) return;
    lastWaits = waits;
    lastWaitsSize = waits.size;
    waitGrid.fill(-1);
    let maxLand = -1;
    for (const [key, land] of waits) {
      if (key >= 0 && key < waitGrid.length) waitGrid[key] = land;
      if (land > maxLand) maxLand = land;
    }
    maxWaitEnd = maxLand + 0.1;
    lastLand = maxLand;
  }

  // A waiting cell: absent until its character lands, then in over 0.1 s (the kernel's per-cell look, presence).
  const pose = {
    cells: (fx, fy, l) => {
      const ix = Math.floor((fx * look.Rt + HALF_BOX) / CELL[0]);
      if (ix < 0 || ix >= COLS) return;
      const iy = Math.floor((fy * look.Rt + HALF_BOX) / CELL[1]);
      if (iy < 0 || iy >= ROWS) return;
      const land = waitGrid[iy * COLS + ix];
      if (land >= 0) l.presence = clamp((look.since - land) / 0.1);
    },
  };

  const sceneView = { w: BOX, h: BOX };
  const sampleScene = { view: sceneView, dpr: 1, theme: 'dark', layers: null, cell: CELL };
  const sampleMotion = { time: 0 };

  function draw(ctx, o) {
    const atlas = atlases.get(o.dpr);
    if (!atlas || atlas instanceof Promise) {
      ready(o.dpr);
      return false;
    }
    syncWaits(o.waits);
    const needsPose = maxWaitEnd >= 0 && o.since < maxWaitEnd;
    const origin = approachOrigin(o.since, lastLand);
    if (needsPose) {
      look.since = o.since;
      look.Rt = loadingMarkRadiusAt(origin ?? MARK_ORIGIN, o.since);
    }
    const theme = o.theme === 'light' ? 'light' : 'dark';
    // Ready at the mark's first frame: the loader's own passes never start, only the one at PASS_AT_S.
    const layers = scene(
      o.since,
      origin,
      1,
      0,
      loadingMarkGreyTone(theme),
      needsPose ? pose : undefined,
      0,
    );
    if (o.gatherFrom) {
      for (let li = 0; li < layers.length; li++) {
        const layer = layers[li];
        if (layer.kind !== 'traveller' || !layer.particles) continue;
        const particles = layer.particles;
        for (let index = 0; index < loadingGatheringDigits; index++) {
          const sched = GATHER_SCHEDULE[index];
          const cycle = Math.max(0, Math.floor((o.since - sched.offsetS) / sched.periodS));
          const p = o.gatherFrom(index, cycle, sched.offsetS + cycle * sched.periodS);
          if (p) {
            particles[index * 8] = p.x;
            particles[index * 8 + 1] = p.y;
          }
        }
      }
    }
    sampleScene.dpr = o.dpr;
    sampleScene.theme = theme;
    sampleScene.layers = layers;
    sampleMotion.time = o.since;
    const frame = sample(sampleScene, sampleMotion);
    raster.paint(
      ctx,
      frame,
      atlas,
      Math.round(o.x * o.dpr),
      Math.round(o.y * o.dpr),
      o.alpha,
    );
    return true;
  }
  return { ready, draw };
}
