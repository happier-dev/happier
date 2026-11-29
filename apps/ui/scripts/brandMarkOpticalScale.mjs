import { inflateSync } from 'node:zlib';

/**
 * How much ink of its square box a mark may cover before it is drawn smaller. Open marks (a cloud, a line glyph)
 * cover about a third; a filled disc or square covers far more and reads heavier at the same box.
 */
const REFERENCE_COVERAGE = 0.33;
/** A full square still keeps most of its box, so it never reads as a different, smaller kind of thing. */
const MINIMUM_SCALE = 0.7;
/** Scales this close to the full box are not worth a transform. */
const NEGLIGIBLE = 0.97;

/**
 * The optical scale for a packaged brand mark: the factor that brings its ink area to the reference coverage, so a
 * solid mark (Railway's disc) and an open one (Cloudflare's cloud) carry the same weight at the same box. Area is
 * perceived size, so the linear scale is the square root of the coverage ratio. Undefined keeps the full box: an
 * open mark, a mark without transparency (its ground is part of the artwork), or bytes this reader does not decode.
 */
export function resolveBrandMarkOpticalScale(bytes) {
  const coverage = readAlphaCoverage(bytes);
  if (coverage === null || coverage <= REFERENCE_COVERAGE) return undefined;
  const scale = Math.round(Math.max(MINIMUM_SCALE, Math.sqrt(REFERENCE_COVERAGE / coverage)) * 100) / 100;
  return scale >= NEGLIGIBLE ? undefined : scale;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** Mean opacity of a non-interlaced 8-bit PNG with transparency (gray+alpha, RGBA, or palette with tRNS); else null. */
function readAlphaCoverage(bytes) {
  const buffer = Buffer.from(bytes);
  if (
    buffer.length < 8 ||
    PNG_SIGNATURE.some((byte, index) => buffer[index] !== byte)
  )
    return null;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let supported = false;
  let transparency = null;
  const data = [];
  for (let offset = 8; offset + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      colorType = chunk[9];
      supported = chunk[8] === 8 && chunk[12] === 0;
    } else if (type === 'tRNS') transparency = chunk;
    else if (type === 'IDAT') data.push(chunk);
    offset += 12 + length;
  }
  const channels = { 3: 1, 4: 2, 6: 4 }[colorType];
  if (
    !supported ||
    !channels ||
    width === 0 ||
    height === 0 ||
    (colorType === 3 && !transparency)
  )
    return null;
  let raw;
  try {
    raw = inflateSync(Buffer.concat(data));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;
  let previous = new Uint8Array(stride);
  let opacity = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const toLeft = Math.abs(estimate - left);
        const toUp = Math.abs(estimate - up);
        const toUpLeft = Math.abs(estimate - upLeft);
        value +=
          toLeft <= toUp && toLeft <= toUpLeft
            ? left
            : toUp <= toUpLeft
              ? up
              : upLeft;
      }
      current[x] = value & 255;
    }
    for (let x = 0; x < width; x += 1) {
      const alpha =
        colorType === 3
          ? current[x] < transparency.length
            ? transparency[current[x]]
            : 255
          : current[x * channels + channels - 1];
      opacity += alpha / 255;
    }
    previous = current;
  }
  return opacity / (width * height);
}
