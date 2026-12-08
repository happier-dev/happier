// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  designLuminanceHistogram,
  readDesignImageHistogram,
} from './designHistogram.js';

afterEach(() => vi.restoreAllMocks());

describe('tonal histogram', () => {
  it('counts each opaque pixel into its luminance bin and skips clear pixels', () => {
    const pixels = new Uint8ClampedArray([
      0,
      0,
      0,
      255, // black → bin 0
      255,
      255,
      255,
      255, // white → last bin
      255,
      255,
      255,
      0, // clear → skipped
      128,
      128,
      128,
      255, // mid grey → the middle bin
    ]);
    const bins = designLuminanceHistogram(pixels, 4);
    expect(bins).toEqual([1, 0, 1, 1]);
  });

  it('decodes the image once into a small canvas and reads its pixels (the platform decode and 2D canvas are the boundary)', async () => {
    // jsdom decodes no images: the platform decoder is stubbed.
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.resolve() });
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(
      1200,
    );
    vi.spyOn(
      HTMLImageElement.prototype,
      'naturalHeight',
      'get',
    ).mockReturnValue(600);
    const getImageData = vi.fn(
      (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4).fill(255),
      }),
    );
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      getImageData,
    } as never);
    const bins = await readDesignImageHistogram('blob:photo', document, 8);
    expect(getImageData).toHaveBeenCalledTimes(1);
    // Downscaled to at most 256 px on the long side.
    expect(getImageData.mock.calls[0]!.slice(2)).toEqual([256, 128]);
    expect(bins?.at(-1)).toBe(256 * 128);
  });
});
