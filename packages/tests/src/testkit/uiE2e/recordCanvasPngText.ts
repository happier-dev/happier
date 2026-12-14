import { expect, type Page } from '@playwright/test';

const pngDataUrlPrefix = 'data:image/png;base64,';

export async function recordCanvasPngText(page: Page) {
  const rasters = new Map<string, string>();
  await page.exposeFunction('recordCapturedPngText', (dataUrl: string, text: string) => {
    rasters.set(dataUrl, text);
  });
  await page.evaluate((prefix) => {
    const record = (window as Window & {
      recordCapturedPngText?: (dataUrl: string, text: string) => void;
    }).recordCapturedPngText;
    if (!record) throw new Error('Canvas PNG text recorder is unavailable');

    const painted = new WeakMap<HTMLCanvasElement, string[]>();
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      fillText.apply(this, args);
      const text = painted.get(this.canvas);
      if (text) text.push(args[0]);
      else painted.set(this.canvas, [args[0]]);
    };
    const toDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      const dataUrl = toDataURL.apply(this, args);
      const text = painted.get(this);
      if (text && dataUrl.startsWith(prefix)) record(dataUrl, text.join(''));
      return dataUrl;
    };
  }, pngDataUrlPrefix);

  return async (png: Buffer): Promise<string> => {
    // Match the paint trace to the PNG bytes the browser actually downloaded.
    const dataUrl = `${pngDataUrlPrefix}${png.toString('base64')}`;
    await expect.poll(() => rasters.has(dataUrl)).toBe(true);
    return rasters.get(dataUrl)!;
  };
}
