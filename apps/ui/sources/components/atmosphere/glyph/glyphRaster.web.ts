import {
  glyphSmallDigitHeight,
  type GlyphFrame,
  type GlyphGrid,
} from '@happier-dev/brand/glyph-scene';
import type { AtmosphereGlyphAtlas } from '@happier-dev/brand/atmosphere';

import { releaseCanvasBackingStore } from '@/components/ui/media/releaseCanvasBackingStore';

import {
  glyphAtlasChars,
  glyphPlanetChars,
  glyphRampHeight,
  packGlyphAtlas,
} from './glyphAtlasLayout';

/*
 * The glyph planet's CPU raster on canvas 2D: the atlas from a typeface and a frame from the brand's sampler. The still
 * painter (no GPU, Home re-entry) and the HTML shell's Loading planet (`boot/launchShellPlanet.web.ts`, built before the
 * app's code) draw through it, so it imports nothing from the app's runtime.
 */

export type GlyphAtlasPixels = ReturnType<typeof packGlyphAtlas>;

/** Contiguous cw × ch alpha masks of `spec.chars`, set in `font` (a CSS font family list), with one glyph size and baseline. */
export async function rasterGlyphAtlas(
  spec: { w: number; h: number; chars: string },
  dpr: number,
  font: string,
): Promise<AtmosphereGlyphAtlas> {
  await document.fonts.load(`12px ${font}`);
  const cw = Math.max(3, Math.round(spec.w * dpr)),
    ch = Math.max(5, Math.round(spec.h * dpr)),
    gh = spec.h * dpr;
  const list = Array.from(spec.chars);
  const canvas = document.createElement('canvas');
  canvas.width = cw * list.length;
  canvas.height = ch;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Atmosphere glyph canvas is unavailable');
  context.fillStyle = '#fff';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = `${Math.round(gh * 0.94)}px ${font}`;
  list.forEach((character, index) =>
    context.fillText(character, index * cw + cw / 2, ch / 2 + gh * 0.04),
  );
  const pixels = context.getImageData(0, 0, canvas.width, ch).data;
  const masks = new Uint8Array(cw * ch * list.length);
  list.forEach((_character, index) => {
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++)
        masks[index * cw * ch + y * cw + x] =
          pixels[(y * cw * list.length + index * cw + x) * 4 + 3];
  });
  releaseCanvasBackingStore(canvas);
  return { cw, ch, chars: spec.chars, masks };
}

/** The glyph planet's atlas for `grid` (device pixels): digits, small digits and the light ramp, set in `font`. */
export async function warmGlyphAtlas(
  grid: GlyphGrid,
  dpr: number,
  font: string,
): Promise<GlyphAtlasPixels> {
  const [w, h] = grid.cell;
  const [regular, small, ramp] = await Promise.all([
    rasterGlyphAtlas(
      { w: w / dpr, h: h / dpr, chars: glyphAtlasChars },
      dpr,
      font,
    ),
    rasterGlyphAtlas(
      {
        w: (w * 0.75) / dpr,
        h: (h * glyphSmallDigitHeight) / dpr,
        chars: glyphAtlasChars,
      },
      dpr,
      font,
    ),
    rasterGlyphAtlas(
      { w: w / dpr, h: (h * glyphRampHeight) / dpr, chars: glyphPlanetChars },
      dpr,
      font,
    ),
  ]);
  return packGlyphAtlas(grid, regular, small, ramp, dpr);
}

/** The canvases one raster composes on: `composed` receives the frame; the others are its scratch. */
export type GlyphRasterCanvases = {
  readonly composed: HTMLCanvasElement;
  readonly scratch: HTMLCanvasElement;
  readonly body: HTMLCanvasElement;
  image: ImageData | null;
  /** The body clip's mask as last drawn (`body.clip`): one mask object for every frame, so it is drawn once. */
  clip: { mask: NonNullable<NonNullable<GlyphFrame['body']>['clip']>['mask']; canvas: HTMLCanvasElement } | null;
};

export function createGlyphRasterCanvases(
  doc: Document,
  composed: HTMLCanvasElement = doc.createElement('canvas'),
): GlyphRasterCanvases {
  return {
    composed,
    scratch: doc.createElement('canvas'),
    body: doc.createElement('canvas'),
    image: null,
    clip: null,
  };
}

/** Gives back the scratch canvases' pixels; `composed` stays with its owner. */
export function releaseGlyphRasterScratch(canvases: GlyphRasterCanvases): void {
  releaseCanvasBackingStore(canvases.scratch);
  releaseCanvasBackingStore(canvases.body);
  if (canvases.clip) releaseCanvasBackingStore(canvases.clip.canvas);
  canvases.image = null;
  canvases.clip = null;
}

function rasterSprites(
  image: ImageData,
  frame: GlyphFrame,
  atlas: GlyphAtlasPixels,
  sprites: GlyphFrame['sprites'],
) {
  const { data, width, height } = image;
  const [w, h] = frame.grid.cell;
  for (let i = 0; i < sprites.glyph.length; i++) {
    const left = Math.floor(sprites.at[i * 2] - w / 2);
    const top = Math.floor(sprites.at[i * 2 + 1] - h / 2);
    const firstX = Math.max(0, -left);
    const lastX = Math.min(w, width - left);
    const lastY = Math.min(h, height - top);
    const tileX = sprites.glyph[i] * w;
    const r = sprites.rgba[i * 4];
    const g = sprites.rgba[i * 4 + 1];
    const b = sprites.rgba[i * 4 + 2];
    const opacity = sprites.rgba[i * 4 + 3] / 255;
    for (let y = Math.max(0, -top); y < lastY; y++) {
      let source = (y * atlas.width + tileX + firstX) * 4 + 3;
      let pixel = ((top + y) * width + left + firstX) * 4;
      for (let x = firstX; x < lastX; x++, source += 4, pixel += 4) {
        const alpha = atlas.pixels[source] * opacity;
        if (alpha === 0) continue;
        const kept = data[pixel + 3] * (1 - alpha / 255);
        const combined = alpha + kept;
        data[pixel] = (r * alpha + data[pixel] * kept) / combined;
        data[pixel + 1] = (g * alpha + data[pixel + 1] * kept) / combined;
        data[pixel + 2] = (b * alpha + data[pixel + 2] * kept) / combined;
        data[pixel + 3] = combined;
      }
    }
  }
}

function paintBody(
  composite: CanvasRenderingContext2D,
  canvases: GlyphRasterCanvases,
  frame: GlyphFrame,
  body: NonNullable<GlyphFrame['body']>,
) {
  const scratch = canvases.scratch.getContext('2d');
  const bodyContext = canvases.body.getContext('2d');
  if (!scratch || !bodyContext) return;
  canvases.body.width = frame.width;
  canvases.body.height = frame.height;
  scratch.canvas.width = body.cols;
  scratch.canvas.height = body.rows;
  scratch.putImageData(
    new ImageData(new Uint8ClampedArray(body.rgba), body.cols, body.rows),
    0,
    0,
  );
  bodyContext.save();
  bodyContext.beginPath();
  bodyContext.arc(body.disc.cx, body.disc.cy, body.disc.R, 0, Math.PI * 2);
  bodyContext.clip();
  if (body.clip) {
    const { rect } = body.clip;
    bodyContext.beginPath();
    bodyContext.rect(rect.x, rect.y, rect.width, rect.height);
    bodyContext.clip();
  }
  bodyContext.drawImage(
    scratch.canvas,
    0,
    0,
    body.cols * frame.grid.cell[0],
    body.rows * frame.grid.cell[1],
  );
  bodyContext.restore();
  if (body.clip) {
    const { mask, rect } = body.clip;
    if (canvases.clip?.mask !== mask) {
      const canvas = canvases.clip?.canvas ?? canvases.body.ownerDocument.createElement('canvas');
      canvas.width = mask.width;
      canvas.height = mask.height;
      canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(mask.rgba), mask.width, mask.height), 0, 0);
      canvases.clip = { mask, canvas };
    }
    // The body's own silhouette (the mark): only its coverage keeps the wash.
    bodyContext.globalCompositeOperation = 'destination-in';
    bodyContext.drawImage(canvases.clip.canvas, rect.x, rect.y, rect.width, rect.height);
    bodyContext.globalCompositeOperation = 'source-over';
  }
  if (body.fadeMask) {
    const mask = body.fadeMask;
    scratch.canvas.width = mask.width;
    scratch.canvas.height = mask.height;
    scratch.putImageData(
      new ImageData(new Uint8ClampedArray(mask.rgba), mask.width, mask.height),
      0,
      0,
    );
    bodyContext.globalCompositeOperation = 'destination-in';
    bodyContext.fillStyle =
      bodyContext.createPattern(scratch.canvas, 'repeat-x') ?? '#fff';
    bodyContext.fillRect(0, 0, frame.width, frame.height);
    bodyContext.globalCompositeOperation = 'source-over';
  }
  composite.drawImage(canvases.body, 0, 0);
}

/**
 * Composes `frame` on `canvases.composed` (sized to the frame and cleared first) in painter order: the field under its
 * mask, the body, then the glyph sprites. Returns false when canvas 2D is unavailable.
 */
export function rasterGlyphFrame(
  canvases: GlyphRasterCanvases,
  frame: GlyphFrame,
  atlas: GlyphAtlasPixels,
): boolean {
  const { width, height, body, field, sprites } = frame;
  const { composed, scratch: scratchCanvas } = canvases;
  if (composed.width !== width) composed.width = width;
  if (composed.height !== height) composed.height = height;
  const composite = composed.getContext('2d');
  const scratch = scratchCanvas.getContext('2d');
  if (!composite || !scratch) return false;
  composite.clearRect(0, 0, width, height);
  let image: ImageData | null = null;
  if (field || sprites.glyph.length) {
    image =
      canvases.image?.width === width && canvases.image.height === height
        ? canvases.image
        : composite.createImageData(width, height);
    if (image === canvases.image) image.data.fill(0);
    canvases.image = image;
  }
  if (field && image) {
    rasterSprites(image, frame, atlas, field.sprites);
    composite.putImageData(image, 0, 0);
    const { mask, maskExtent } = field;
    scratchCanvas.width = mask.width;
    scratchCanvas.height = mask.height;
    scratch.putImageData(
      new ImageData(new Uint8ClampedArray(mask.rgba), mask.width, mask.height),
      0,
      0,
    );
    composite.globalCompositeOperation = 'destination-in';
    composite.drawImage(scratchCanvas, 0, 0, ...maskExtent);
    composite.globalCompositeOperation = 'source-over';
  }
  if (body) paintBody(composite, canvases, frame, body);
  if (sprites.glyph.length && image) {
    if (field) image.data.fill(0);
    rasterSprites(image, frame, atlas, sprites);
    if (field || body) {
      scratchCanvas.width = width;
      scratchCanvas.height = height;
      scratch.putImageData(image, 0, 0);
      composite.drawImage(scratchCanvas, 0, 0);
    } else {
      composite.putImageData(image, 0, 0);
    }
  }
  return true;
}
