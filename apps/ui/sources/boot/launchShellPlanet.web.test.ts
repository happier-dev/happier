/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createGlyphFrameSampler,
  createLoadingMarkScene,
  loadingMarkSize,
} from '@happier-dev/brand/glyph-scene';

import {
  createGlyphRasterCanvases,
  rasterGlyphFrame,
  warmGlyphAtlas,
  type GlyphRasterCanvases,
} from '@/components/atmosphere/glyph/glyphRaster.web';

import { startLaunchShellPlanet } from './launchShellPlanet.web';

/*
 * Browser boundary: canvas 2D, ImageData, FontFace and the font set, media queries and animation frames. The brand's
 * Loading scene, its sampler and the glyph raster run for real.
 */
type Image = { width: number; height: number; data: Uint8ClampedArray };
let painted: string[] = [];
let frames: Array<(now: number) => void> = [];
const media = { reduced: false, dark: false };
const fontsAdded: unknown[] = [];
/** The reference raster's canvases for one test: like the shell's, they draw the mark's clip mask once. */
let reference: GlyphRasterCanvases | null = null;

function digest(bytes: Uint8ClampedArray) {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 16777619);
  return (h >>> 0).toString(36);
}

beforeEach(() => {
  reference = null;
  painted = [];
  frames = [];
  media.reduced = false;
  media.dark = false;
  fontsAdded.length = 0;
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    function (this: HTMLCanvasElement) {
      const canvas = this;
      return {
        canvas,
        globalCompositeOperation: 'source-over',
        fillStyle: '#000',
        font: '',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        createImageData: (width: number, height: number): Image => ({
          width,
          height,
          data: new Uint8ClampedArray(width * height * 4),
        }),
        putImageData: (image: Image) => {
          painted.push(digest(image.data));
        },
        // Every atlas glyph covers its whole tile, so each frame's cells show in its pixels.
        getImageData: (
          _x: number,
          _y: number,
          width: number,
          height: number,
        ): Image => ({
          width,
          height,
          data: new Uint8ClampedArray(width * height * 4).fill(255),
        }),
        drawImage() {},
        clearRect() {},
        fillText() {},
        save() {},
        restore() {},
        beginPath() {},
        arc() {},
        rect() {},
        clip() {},
        fillRect() {},
        createPattern: () => '#fff',
      } as unknown as CanvasRenderingContext2D;
    } as never,
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion')
      ? media.reduced
      : query.includes('dark')
        ? media.dark
        : false,
  }));
  vi.stubGlobal(
    'FontFace',
    class {
      constructor(
        readonly family: string,
        readonly source: ArrayBuffer,
      ) {}
      load() {
        return Promise.resolve(this);
      }
    },
  );
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      add: (face: unknown) => {
        fontsAdded.push(face);
      },
      delete: (face: unknown) => {
        fontsAdded.splice(fontsAdded.indexOf(face), 1);
      },
      load: () => Promise.resolve([]),
    },
  });
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('devicePixelRatio', 1);
  document.documentElement.classList.add('launch-planet');
  document.body.innerHTML =
    '<div id="root"></div><canvas id="launch-planet"></canvas>';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.classList.remove('launch-planet');
  delete document.documentElement.dataset.launchPlanet;
  delete document.documentElement.dataset.launchTheme;
  document.body.innerHTML = '';
});

const face = btoa('glyph face');

async function runFrame(now: number) {
  const pending = frames;
  frames = [];
  painted = [];
  for (const frame of pending) frame(now);
  return painted.slice();
}

/** What the brand's Loading scene looks like at `seconds`, through the same raster: the frame the live planet draws then. */
async function expectedFrame(seconds: number, theme: 'light' | 'dark' = 'light') {
  const dpr = 1;
  const atlas = await warmGlyphAtlas(
    { cell: [8, 16], cols: 0, rows: 0, origin: [0, 0] },
    dpr,
    'reference',
  );
  const scene = createLoadingMarkScene();
  const frame = createGlyphFrameSampler()(
    {
      view: { w: loadingMarkSize, h: loadingMarkSize },
      dpr,
      theme,
      layers: scene(seconds),
      cell: [8, 16],
    },
    { time: seconds },
  );
  painted = [];
  reference ??= createGlyphRasterCanvases(document);
  rasterGlyphFrame(reference, frame, atlas);
  return painted.slice();
}

it("draws the brand's Loading planet on the page clock, the clock the live planet continues on", async () => {
  await startLaunchShellPlanet(face);
  const canvas = document.getElementById('launch-planet') as HTMLCanvasElement;
  const at3s = await runFrame(3_000);
  expect(canvas.width).toBe(loadingMarkSize);
  const at5s = await runFrame(5_200);
  expect(at3s).toEqual(await expectedFrame(3));
  expect(at5s).toEqual(await expectedFrame(5.2));
  expect(at5s).not.toEqual(at3s);
  // The poster under it goes once the planet is drawn; the shell's face is not left in the document's fonts.
  expect(canvas.hasAttribute('data-drawn')).toBe(true);
  expect(fontsAdded).toHaveLength(0);
});

it("draws in the theme the shell's head decided, not the system's", async () => {
  // The device prefers dark on a light system: the head marked the document dark (launchShellTheme.web.ts).
  document.documentElement.dataset.launchTheme = 'dark';
  media.dark = false;
  await startLaunchShellPlanet(face);
  const at3s = await runFrame(3_000);
  expect(at3s).toEqual(await expectedFrame(3, 'dark'));
  expect(at3s).not.toEqual(await expectedFrame(3, 'light'));
});

it('stops when the curtain has carried the planet away or gone', async () => {
  await startLaunchShellPlanet(face);
  await runFrame(1_000);
  expect(frames).toHaveLength(1);
  document.getElementById('launch-planet')!.remove();
  expect(await runFrame(1_016)).toEqual([]);
  expect(frames).toHaveLength(0);

  document.body.innerHTML = '<canvas id="launch-planet"></canvas>';
  await startLaunchShellPlanet(face);
  document.documentElement.classList.remove('launch-planet');
  expect(await runFrame(2_000)).toEqual([]);
  expect(frames).toHaveLength(0);
});

it('settles on the Still frame and stops when the live planet settles on its own (no GPU)', async () => {
  await startLaunchShellPlanet(face);
  expect(await runFrame(2_000)).toEqual(await expectedFrame(2));
  document.documentElement.dataset.launchPlanet = 'still';
  expect(await runFrame(2_016)).toEqual(await expectedFrame(0));
  expect(frames).toHaveLength(0);
});

it('keeps the poster under reduced motion: no font, no atlas, no frame loop', async () => {
  media.reduced = true;
  await startLaunchShellPlanet(face);
  expect(frames).toHaveLength(0);
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
  expect(
    document.getElementById('launch-planet')!.hasAttribute('data-drawn'),
  ).toBe(false);
});
