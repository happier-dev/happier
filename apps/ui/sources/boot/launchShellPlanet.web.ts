import {
  createGlyphFrameSampler,
  createLoadingMarkScene,
  loadingMarkSize,
} from '@happier-dev/brand/glyph-scene';

import {
  createGlyphRasterCanvases,
  rasterGlyphFrame,
  releaseGlyphRasterScratch,
  warmGlyphAtlas,
} from '@/components/atmosphere/glyph/glyphRaster.web';

const cell = [8, 16] as const;
/** The shell's own name for its face, so it never stands in for the app's mono family. */
const family = 'HappierLaunchPlanet';

/**
 * The Loading mark before the app's code has loaded: `public/index.html`'s `#launch-planet` canvas, drawn from the
 * brand's own Loading scene through the glyph raster the still painter uses, in the glyph planet's mono face (`face`, base64:
 * the build's subset of it). It draws at the page's clock, seconds since the page started, which is the clock the
 * launch curtain's live mark reads, so the curtain carries this canvas until its live mark draws the same frame.
 *
 * It draws while its canvas is on the page and the curtain is up; when the live mark settles on its Still frame (no
 * GPU) it settles on the scene's first frame and stops. Reduced motion keeps the poster under it and starts nothing.
 * Built before the app's code (`tools/launch/buildLaunchShellPlanet.mjs`), so it imports nothing from the app's runtime.
 */
export async function startLaunchShellPlanet(face: string): Promise<void> {
  const canvas = document.getElementById('launch-planet');
  const root = document.documentElement;
  if (
    !(canvas instanceof HTMLCanvasElement) ||
    !root.classList.contains('launch-planet')
  )
    return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const dpr = devicePixelRatio || 1;
  // The theme the shell's head decided before the first frame (`launchShellTheme.web.ts`): the app's own.
  const theme = root.dataset.launchTheme === 'dark' ? 'dark' : 'light';
  const typeface = new FontFace(family, Uint8Array.from(atob(face), (c) => c.charCodeAt(0)));
  document.fonts.add(await typeface.load());
  // The atlas holds the glyphs it needs; the face leaves the document's fonts once they are set.
  const atlas = await warmGlyphAtlas(
    { cell: [Math.round(cell[0] * dpr), Math.round(cell[1] * dpr)], cols: 0, rows: 0, origin: [0, 0] },
    dpr,
    `"${family}"`,
  ).finally(() => document.fonts.delete(typeface));
  const canvases = createGlyphRasterCanvases(document, canvas);
  const scene = createLoadingMarkScene();
  const sample = createGlyphFrameSampler();
  const draw = (seconds: number) =>
    rasterGlyphFrame(
      canvases,
      sample(
        {
          view: { w: loadingMarkSize, h: loadingMarkSize },
          dpr,
          theme,
          layers: scene(seconds),
          cell,
        },
        { time: seconds },
      ),
      atlas,
    );
  const frame = (now: number) => {
    if (!canvas.isConnected || !root.classList.contains('launch-planet')) {
      releaseGlyphRasterScratch(canvases);
      return;
    }
    const still = root.dataset.launchPlanet === 'still';
    if (!draw(still ? 0 : now / 1000)) return;
    canvas.dataset.drawn = '';
    if (still) releaseGlyphRasterScratch(canvases);
    else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
