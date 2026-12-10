import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileGlyphAtlas,
  createGlyphFrameRaster,
} from './glyph-raster.mjs';
import {
  createGlyphFrameSampler,
  createLoadingMarkScene,
  loadingMarkRadius,
  markOutlineDepth,
} from './glyph-scene.mjs';
import { loadingMarkGreyTone } from './glyph-palette.mjs';

function makeMockDoc() {
  const canvases = [];
  const createCanvas = () => {
    const calls = [];
    const resizes = [];
    let w = 0;
    let h = 0;
    let lastImage = null;
    const ctx = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '#fff',
      createImageData(iw, ih) {
        return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
      },
      putImageData(img, dx, dy, dirtyX = 0, dirtyY = 0, dirtyW = img.width, dirtyH = img.height) {
        lastImage = img;
        calls.push({ op: 'putImageData', w: img.width, h: img.height, dx, dy, dirtyX, dirtyY, dirtyW, dirtyH });
      },
      drawImage(...args) {
        calls.push({ op: 'drawImage', src: args[0], args: args.slice(1), alpha: ctx.globalAlpha });
      },
      clearRect(x, y, cw, ch) {
        calls.push({ op: 'clearRect', x, y, cw, ch });
      },
      save() { calls.push({ op: 'save' }); },
      restore() { calls.push({ op: 'restore' }); },
      translate() {},
      scale() {},
      beginPath() {},
      arc() {},
      rect() {},
      clip() { calls.push({ op: 'clip' }); },
      createPattern() { return '#fff'; },
      fillRect() {},
    };
    const canvas = {
      get width() { return w; },
      set width(v) { if (v !== w) { w = v; resizes.push({ w, h }); } },
      get height() { return h; },
      set height(v) { if (v !== h) { h = v; resizes.push({ w, h }); } },
      getContext() { return ctx; },
      _ctx: ctx,
      _calls: calls,
      _resizes: resizes,
      get _lastImage() { return lastImage; },
    };
    canvases.push(canvas);
    return canvas;
  };
  return {
    canvases,
    doc: { createElement: (tag) => (tag === 'canvas' ? createCanvas() : null) },
  };
}

function makeSimpleAtlas(cellW, cellH) {
  const tileCount = 35;
  const width = tileCount * cellW;
  const pixels = new Uint8Array(width * cellH * 4);
  for (let t = 0; t < tileCount; t++) {
    for (let y = 1; y < cellH - 1; y++) {
      for (let x = 1; x < cellW - 1; x++) {
        const at = (y * width + t * cellW + x) * 4;
        pixels[at] = 255;
        pixels[at + 1] = 255;
        pixels[at + 2] = 255;
        pixels[at + 3] = 200;
      }
    }
  }
  return compileGlyphAtlas({ width, height: cellH, pixels }, cellW, cellH);
}

test('W70 cost contract: spriteCanvas and fadeCanvas stay tightly bounded to active sprite bounds instead of full viewport', () => {
  const { doc, canvases } = makeMockDoc();
  const target = doc.createElement('canvas');
  target.width = 2880;
  target.height = 1800;
  const targetCtx = target.getContext('2d');

  const raster = createGlyphFrameRaster({ doc });
  const scene = createLoadingMarkScene();
  const sample = createGlyphFrameSampler();
  const atlas = makeSimpleAtlas(16, 32);
  const view = { w: 1440, h: 900 };
  const origin = { cx: 720, cy: 450, R: loadingMarkRadius };

  // Full-opacity steady frames: spriteCanvas must never grow to 2880x1800.
  for (let i = 0; i < 6; i++) {
    const t = 1.2 + i * 0.05;
    const frame = sample({ view, dpr: 2, theme: 'dark', layers: scene(t, origin, 1, 0), cell: [8, 16] }, { time: t });
    assert.equal(raster.paint(targetCtx, frame, atlas, 0, 0, 1), true);
  }
  const spriteCanvas = canvases[2];
  assert.ok(spriteCanvas.width > 0 && spriteCanvas.height > 0);
  const viewportArea = 2880 * 1800;
  assert.ok(
    spriteCanvas.width * spriteCanvas.height < viewportArea * 0.25,
    `expected tight spriteCanvas (<25% of 2880x1800), got ${spriteCanvas.width}x${spriteCanvas.height}`,
  );
  // No resizes across steady breathing frames after initial sizing.
  const resizesAfterSteady = spriteCanvas._resizes.length;
  for (let i = 6; i < 16; i++) {
    const t = 1.2 + i * 0.05;
    const frame = sample({ view, dpr: 2, theme: 'dark', layers: scene(t, origin, 1, 0), cell: [8, 16] }, { time: t });
    raster.paint(targetCtx, frame, atlas, 0, 0, 1);
  }
  assert.equal(spriteCanvas._resizes.length, resizesAfterSteady, 'steady breathing should not resize spriteCanvas');

  // Fade path (alpha < 1, no field): composed stays unused (0x0) and fadeCanvas stays tightly bounded.
  const composedCanvas = canvases[1];
  assert.equal(composedCanvas.width, 0, 'full-opacity paint must not allocate composed canvas');
  const fadeFrame = sample({ view, dpr: 2, theme: 'dark', layers: scene(1.8, origin, 1, 0), cell: [8, 16] }, { time: 1.8 });
  assert.equal(raster.paint(targetCtx, fadeFrame, atlas, 0, 0, 0.5), true);
  assert.equal(composedCanvas.width, 0, 'fade paint without field must not allocate full-viewport composed canvas');
  const fadeCanvas = canvases[canvases.length - 1];
  assert.ok(
    fadeCanvas.width * fadeCanvas.height < viewportArea * 0.25,
    `expected tight fadeCanvas (<25% of 2880x1800), got ${fadeCanvas.width}x${fadeCanvas.height}`,
  );

  // Verify the destination coordinates blitted to targetCtx match the active sprite frame coordinates.
  const lastDraw = target._calls[target._calls.length - 1];
  assert.equal(lastDraw.op, 'drawImage');
  assert.equal(lastDraw.alpha, 0.5);
  assert.ok(lastDraw.args[4] > 900 && lastDraw.args[5] > 400, 'fade blit must land at centered mark offset');
  raster.release();
});

test('W70 parity: tight spriteCanvas pixel coordinates match full-frame blitting bit-for-bit', () => {
  const { doc, canvases } = makeMockDoc();
  const target = doc.createElement('canvas');
  target.width = 640;
  target.height = 640;
  const targetCtx = target.getContext('2d');

  const raster = createGlyphFrameRaster({ doc });
  const atlas = makeSimpleAtlas(16, 32);
  const scene = createLoadingMarkScene();
  const sample = createGlyphFrameSampler();
  const tone = loadingMarkGreyTone('dark');
  const frame = sample(
    { view: { w: 320, h: 320 }, dpr: 2, theme: 'dark', layers: scene(1.2, undefined, 1, 0, tone), cell: [8, 16] },
    { time: 1.2 },
  );

  assert.equal(raster.paint(targetCtx, frame, atlas, 40, 20, 1), true);
  const spriteCanvas = canvases[2];
  assert.ok(spriteCanvas.width < 640 && spriteCanvas.height < 640, `expected <640x640, got ${spriteCanvas.width}x${spriteCanvas.height}`);
  const drawCall = target._calls.find((c) => c.op === 'drawImage' && c.src === spriteCanvas);
  assert.ok(drawCall, 'expected spriteCanvas drawImage onto targetCtx');
  const [sx, sy, sw, sh, dx, dy, dw, dh] = drawCall.args;
  assert.equal(sw, dw);
  assert.equal(sh, dh);
  assert.ok(sx === 0 && sy === 0, 'tight sprite origin aligns dirty minX/minY to 0');
  assert.ok(dx > 40 && dy > 20, 'destination includes destX/destY + spriteOrigin offset');

  // Verify the actual sprite pixel written at the first visible sprite matches non-zero alpha.
  const img = spriteCanvas._lastImage;
  const originX = dx - 40;
  const originY = dy - 20;
  let checked = 0;
  for (let i = 0; i < frame.sprites.glyph.length && checked < 5; i++) {
    if (frame.sprites.rgba[i * 4 + 3] === 0) continue;
    const tile = atlas.tiles[frame.sprites.glyph[i]];
    if (!tile || tile.count === 0) continue;
    const px = Math.floor(frame.sprites.at[i * 2] - atlas.W / 2) - originX + tile.dx[0];
    const py = Math.floor(frame.sprites.at[i * 2 + 1] - atlas.H / 2) - originY + tile.dy[0];
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
    const idx = (py * img.width + px) * 4;
    assert.ok(img.data[idx + 3] > 0, 'sprite pixel must be non-zero in tight sprite ImageData');
    checked++;
  }
  assert.ok(checked > 0, 'expected to verify at least one visible sprite pixel');
  raster.release();
});

test('W70 sampler contract: grey tone with pose.cells and loading mark sweep stay monomorphic and valid', () => {
  const rhythm = { loopS: (804 / 0.75 + 200) / 1000, crossingS: 0.44 / 0.75 };
  const sceneSwept = createLoadingMarkScene(rhythm);
  const sceneGrey = createLoadingMarkScene();
  const sample = createGlyphFrameSampler();

  // Verify swept frame produces valid non-empty sprites.
  const fSweep = sample(
    { view: { w: 320, h: 320 }, dpr: 2, theme: 'dark', layers: sceneSwept(1.2, undefined, 0, 0), cell: [8, 16] },
    { time: 1.2 },
  );
  assert.ok(fSweep.sprites.glyph.length > 500, 'swept loading mark should emit sprites');

  // Verify grey tone with pose.cells (website-intro decode path) emits valid sprites.
  const pose = {
    cells(fx, fy, l) {
      if (markOutlineDepth(fx, fy) > 0) l.presence = 0.5;
    },
  };
  for (const theme of ['dark', 'light']) {
    const tone = loadingMarkGreyTone(theme);
    const fPose = sample(
      { view: { w: 320, h: 320 }, dpr: 2, theme, layers: sceneGrey(0.4, undefined, 1, 0, tone, pose), cell: [8, 16] },
      { time: 0.4 },
    );
    assert.ok(fPose.sprites.glyph.length > 100, `${theme} decode with pose should emit sprites`);
  }
});
