import type { ImageMarkSizeV1 } from '@happier-dev/protocol';
import { MARK_STROKE, MARK_TEXT_SIZE } from './markGeometry';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Smallest block covers one body-text line; larger tool sizes scale the same content unit. */
export function blurBlockEdge(size: ImageMarkSizeV1, scale: number): number {
  return Math.ceil(MARK_TEXT_SIZE.m * 1.25 * scale * MARK_STROKE[size] / MARK_STROKE.s);
}

/** The caller supplies untouched source pixels, including for overlapping blur marks. */
export function pixelateSourcePixels(source: Uint8ClampedArray, width: number, height: number, blockEdge: number): Uint8ClampedArray {
  const output = new Uint8ClampedArray(source.length);
  const canFill32 = (output.byteLength & 3) === 0 && width * height * 4 <= output.byteLength;
  const output32 = canFill32 ? new Uint32Array(output.buffer, output.byteOffset, output.byteLength >>> 2) : null;
  const rowStride = width * 4;

  for (let top = 0; top < height; top += blockEdge) {
    const bottom = Math.min(height, top + blockEdge);
    for (let left = 0; left < width; left += blockEdge) {
      const right = Math.min(width, left + blockEdge);
      const blockW = right - left;
      const count = blockW * (bottom - top);
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      for (let y = top; y < bottom; y += 1) {
        let offset = y * rowStride + left * 4;
        const rowEnd = offset + blockW * 4;
        for (; offset < rowEnd; offset += 4) {
          rSum += source[offset]!;
          gSum += source[offset + 1]!;
          bSum += source[offset + 2]!;
          aSum += source[offset + 3]!;
        }
      }
      const mr = Math.round(rSum / count);
      const mg = Math.round(gSum / count);
      const mb = Math.round(bSum / count);
      const ma = Math.round(aSum / count);
      if (output32) {
        const packed = IS_LITTLE_ENDIAN
          ? ((ma << 24) | (mb << 16) | (mg << 8) | mr) >>> 0
          : ((mr << 24) | (mg << 16) | (mb << 8) | ma) >>> 0;
        for (let y = top; y < bottom; y += 1) {
          const rowStart = y * width + left;
          output32.fill(packed, rowStart, rowStart + blockW);
        }
      } else {
        for (let y = top; y < bottom; y += 1) {
          let offset = y * rowStride + left * 4;
          const rowEnd = offset + blockW * 4;
          for (; offset < rowEnd; offset += 4) {
            output[offset] = mr;
            output[offset + 1] = mg;
            output[offset + 2] = mb;
            output[offset + 3] = ma;
          }
        }
      }
    }
  }
  return output;
}
