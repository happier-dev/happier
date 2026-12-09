import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LOADING_MARK_GREY_TONES,
  LOADING_MARK_INKS,
  LOADING_MARK_INK_HEX,
  loadingMarkGreyTone,
  loadingMarkInkHex,
  loadingMarkInkRgb,
} from './glyph-palette.mjs';
import {
  compileGlyphAtlas,
  createGlyphFrameRaster,
  glyphAtlasChars,
  glyphAtlasColumns,
  packGlyphAtlas,
  warmGlyphMaskGeometry,
} from './glyph-raster.mjs';
import {
  createGlyphFrameSampler,
  createLoadingMarkScene,
  glyphLatticeTile,
} from './glyph-scene.mjs';

function makeMockDocument() {
  const canvases = [];
  const createCanvas = () => {
    let width = 0;
    let height = 0;
    let resizeCount = 0;
    const calls = [];
    const ctx = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '#000',
      createImageData(w, h) {
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
      },
      clearRect(...args) {
        calls.push(['clearRect', ...args]);
      },
      putImageData(...args) {
        calls.push(['putImageData', ...args]);
      },
      drawImage(...args) {
        calls.push(['drawImage', ...args]);
      },
      save() {
        calls.push(['save']);
      },
      restore() {
        calls.push(['restore']);
      },
      translate(...args) {
        calls.push(['translate', ...args]);
      },
      scale(...args) {
        calls.push(['scale', ...args]);
      },
      beginPath() {
        calls.push(['beginPath']);
      },
      arc(...args) {
        calls.push(['arc', ...args]);
      },
      rect(...args) {
        calls.push(['rect', ...args]);
      },
      clip(...args) {
        calls.push(['clip', ...args]);
      },
      createPattern() {
        return '#fff';
      },
      fillRect(...args) {
        calls.push(['fillRect', ...args]);
      },
    };
    const canvas = {
      get width() {
        return width;
      },
      set width(v) {
        if (v !== width) resizeCount++;
        width = v;
      },
      get height() {
        return height;
      },
      set height(v) {
        if (v !== height) resizeCount++;
        height = v;
      },
      getContext() {
        return ctx;
      },
      _ctx: ctx,
      _calls: calls,
      get _resizeCount() {
        return resizeCount;
      },
    };
    canvases.push(canvas);
    return canvas;
  };
  return {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return createCanvas();
    },
    _canvases: canvases,
  };
}

test('glyph-palette exposes canonical grey ink roles with stable WeakMap-friendly identities', () => {
  assert.deepEqual(LOADING_MARK_INK_HEX.dark, {
    canvas: '#141212',
    primary: '#EFEFEF',
    secondary: '#A6A39F',
    tertiary: '#8E8A86',
  });
  assert.deepEqual(LOADING_MARK_INK_HEX.light, {
    canvas: '#F5F5F5',
    primary: '#222222',
    secondary: '#58585D',
    tertiary: '#6C6C70',
  });
  assert.deepEqual(LOADING_MARK_INKS.dark.primary, [239, 239, 239]);
  assert.deepEqual(LOADING_MARK_INKS.light.secondary, [88, 88, 93]);
  assert.equal(loadingMarkInkHex('dark'), LOADING_MARK_INK_HEX.dark);
  assert.equal(loadingMarkInkHex('light'), LOADING_MARK_INK_HEX.light);
  assert.equal(loadingMarkInkRgb('dark'), LOADING_MARK_INKS.dark);
  assert.equal(loadingMarkGreyTone('dark'), LOADING_MARK_GREY_TONES.dark);
  assert.equal(loadingMarkGreyTone('light'), LOADING_MARK_GREY_TONES.light);
  assert.equal(loadingMarkGreyTone('dark').colour, 0);
  assert.equal(loadingMarkGreyTone('light').colour, 0);
  // Identity stays stable across repeated calls so glyph-scene caches grey palettes without rebuilds.
  assert.equal(loadingMarkGreyTone('dark').ink, loadingMarkGreyTone('dark').ink);
});

test('packGlyphAtlas + compileGlyphAtlas produce exact tile count and non-empty lattice dot tile', () => {
  const cw = 8;
  const ch = 16;
  const count = glyphAtlasChars.length;
  const mask = { cw, ch, chars: glyphAtlasChars, masks: new Uint8Array(cw * ch * count).fill(200) };
  const packed = packGlyphAtlas({ cell: [cw, ch], cols: 40, rows: 20, origin: [0, 0] }, mask, mask, mask, 1);
  assert.equal(packed.width, cw * glyphAtlasColumns);
  assert.equal(packed.height, ch);

  const compiled = compileGlyphAtlas(packed, cw, ch);
  assert.equal(compiled.W, cw);
  assert.equal(compiled.H, ch);
  assert.equal(compiled.tiles.length, glyphAtlasColumns);
  assert.ok(compiled.tiles[glyphLatticeTile].count > 0, 'lattice dot tile must have coverage pixels');
  assert.ok(compiled.tiles[0].count > 0, 'ramp tile 0 must have coverage pixels');
});

test('createGlyphFrameRaster reuses backing stores without per-frame canvas resizes and clips dirty uploads', () => {
  const doc = makeMockDocument();
  const targetCanvas = doc.createElement('canvas');
  const targetCtx = targetCanvas.getContext('2d');

  const cw = 8;
  const ch = 16;
  const count = glyphAtlasChars.length;
  const mask = { cw, ch, chars: glyphAtlasChars, masks: new Uint8Array(cw * ch * count).fill(255) };
  const packed = packGlyphAtlas({ cell: [cw, ch], cols: 40, rows: 20, origin: [0, 0] }, mask, mask, mask, 1);
  const atlas = compileGlyphAtlas(packed, cw, ch);

  const scene = createLoadingMarkScene();
  const sample = createGlyphFrameSampler();
  const raster = createGlyphFrameRaster({ doc });

  // Frame 1 initializes backing stores; frames 2..5 must incur zero additional canvas resizes.
  const f1 = sample(
    { view: { w: 320, h: 320 }, dpr: 1, theme: 'dark', layers: scene(0.6, undefined, 1, 0, loadingMarkGreyTone('dark')), cell: [8, 16] },
    { time: 0.6 },
  );
  warmGlyphMaskGeometry(f1.body?.clip?.mask);
  assert.equal(raster.paint(targetCtx, f1, atlas, 100, 50, 1), true);
  const resizesAfterFrame1 = doc._canvases.map((c) => c._resizeCount);

  for (const t of [0.8, 1.0, 1.2, 1.4]) {
    const f = sample(
      { view: { w: 320, h: 320 }, dpr: 1, theme: 'dark', layers: scene(t, undefined, 1, 0, loadingMarkGreyTone('dark')), cell: [8, 16] },
      { time: t },
    );
    assert.equal(raster.paint(targetCtx, f, atlas, 100, 50, 1), true);
  }

  assert.deepEqual(
    doc._canvases.map((c) => c._resizeCount),
    resizesAfterFrame1,
    'steady-state frames must never reallocate/resize offscreen canvases',
  );

  // Verify sprite uploads use dirty-rect putImageData (strictly smaller than full 320x320 box on early frames).
  const putCalls = doc._canvases.flatMap((c) => c._calls.filter((call) => call[0] === 'putImageData'));
  const spritePuts = putCalls.filter((call) => call.length === 8);
  assert.ok(spritePuts.length >= 5, 'expected dirty-rect 8-arg putImageData calls for sprite frames');
  assert.ok(
    spritePuts.some((call) => call[6] < 320 || call[7] < 320),
    'expected dirty-rect sprite upload strictly tighter than full 320x320 box',
  );

  // Verify fade-out (alpha < 1) composites via composed canvas and restores globalAlpha to 1.
  const fadeFrame = sample(
    { view: { w: 320, h: 320 }, dpr: 1, theme: 'dark', layers: scene(1.9, undefined, 1, 0, loadingMarkGreyTone('dark')), cell: [8, 16] },
    { time: 1.9 },
  );
  assert.equal(raster.paint(targetCtx, fadeFrame, atlas, 100, 50, 0.5), true);
  assert.equal(targetCtx.globalAlpha, 1);

  raster.release();
});
