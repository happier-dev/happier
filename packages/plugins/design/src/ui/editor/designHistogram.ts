/**
 * The Levels histogram (plan U2b.5): the tonal spread of one image layer, read on demand when that layer is selected
 * with Color grading open. It decodes the same asset URL the canvas renderer resolves (`resolveAsset`), downscaled,
 * once per image; canvas redraws and pointer drags never reach it.
 */
export const DESIGN_HISTOGRAM_BINS = 64;
/** Long side of the sampled copy: enough pixels for a 64-bin shape, cheap to decode and read. */
const SAMPLE_SIZE = 256;

/** Pixel counts per Rec. 709 luminance bin; fully clear pixels are not part of the image's tones. */
export function designLuminanceHistogram(
  pixels: ArrayLike<number>,
  bins = DESIGN_HISTOGRAM_BINS,
): number[] {
  const counts = new Array<number>(bins).fill(0);
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] === 0) continue;
    const luma =
      (0.2126 * pixels[i]! +
        0.7152 * pixels[i + 1]! +
        0.0722 * pixels[i + 2]!) /
      255;
    counts[Math.min(bins - 1, Math.floor(luma * bins))]! += 1;
  }
  return counts;
}

/** Samples an already-loaded `<img>` into a small canvas and returns its histogram, or `null` if unreadable. */
export function sampleDesignImageHistogram(
  image: HTMLImageElement,
  document: Document,
  bins = DESIGN_HISTOGRAM_BINS,
): number[] | null {
  const scale = Math.min(
    1,
    SAMPLE_SIZE / Math.max(image.naturalWidth, image.naturalHeight, 1),
  );
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  try {
    context.drawImage(image, 0, 0, width, height);
    return designLuminanceHistogram(
      context.getImageData(0, 0, width, height).data,
      bins,
    );
  } catch {
    // A cross-origin image taints the canvas; the sliders still work without the histogram.
    return null;
  }
}

/**
 * Samples an already-mounted decoded `<img>` when supplied; otherwise decodes `src` into a small canvas and returns
 * its histogram, or `null` when the image cannot be read.
 */
export async function readDesignImageHistogram(
  src: string,
  document: Document,
  bins = DESIGN_HISTOGRAM_BINS,
  mountedImage?: HTMLImageElement | null,
): Promise<number[] | null> {
  if (mountedImage && mountedImage.complete && mountedImage.naturalWidth > 0) {
    return sampleDesignImageHistogram(mountedImage, document, bins);
  }
  const image = document.createElement('img');
  image.decoding = 'async';
  image.src = src;
  try {
    await image.decode();
  } catch {
    return null;
  }
  return sampleDesignImageHistogram(image, document, bins);
}
