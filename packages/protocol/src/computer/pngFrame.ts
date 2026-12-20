/** Bounds in the capture target's native desktop space, with a top-left origin. */
export type ComputerNativeGeometryV1 = Readonly<{
  kind: 'display' | 'window';
  bounds: Readonly<{ x: number; y: number; width: number; height: number }>;
  scaleFactor: number;
}>;

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const HEADER_END = 33; // PNG signature and complete IHDR chunk.
const GEOMETRY_TAG = 0x6867454f; // hgEO, private ancillary chunk.
const GEOMETRY_BYTES = 1 + 5 * 8;
const DATA_OFFSET = HEADER_END + 8;
const CRC_OFFSET = DATA_OFFSET + GEOMETRY_BYTES;
export const COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES = CRC_OFFSET + 4;

function isPngWithHeader(bytes: Uint8Array, view: DataView): boolean {
  return bytes.length >= HEADER_END && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
    && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452; // IHDR
}

function chunkCrc(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = HEADER_END + 4; i < CRC_OFFSET; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Preserve the original pixels and format, and keep geometry inside the image payload. */
export function withComputerPngNativeGeometry(png: Uint8Array, geometry: ComputerNativeGeometryV1): Uint8Array {
  if (!isPngWithHeader(png, new DataView(png.buffer, png.byteOffset, png.byteLength))) return png;
  const frame = new Uint8Array(png.length + COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES - HEADER_END);
  frame.set(png.subarray(0, HEADER_END));
  frame.set(png.subarray(HEADER_END), COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES);
  const view = new DataView(frame.buffer);
  view.setUint32(HEADER_END, GEOMETRY_BYTES);
  view.setUint32(HEADER_END + 4, GEOMETRY_TAG);
  view.setUint8(DATA_OFFSET, geometry.kind === 'window' ? 1 : 0);
  const { x, y, width, height } = geometry.bounds;
  [x, y, width, height, geometry.scaleFactor].forEach((value, index) => {
    view.setFloat64(DATA_OFFSET + 1 + index * 8, value);
  });
  view.setUint32(CRC_OFFSET, chunkCrc(frame));
  return frame;
}

/** Only the fixed image prefix is needed. Old images and unusable metadata keep displaying. */
export function readComputerPngNativeGeometry(bytes: Uint8Array): ComputerNativeGeometryV1 | undefined {
  if (bytes.length < COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!isPngWithHeader(bytes, view) || view.getUint32(HEADER_END) !== GEOMETRY_BYTES
    || view.getUint32(HEADER_END + 4) !== GEOMETRY_TAG || view.getUint32(CRC_OFFSET) !== chunkCrc(bytes)) return undefined;
  const kind = view.getUint8(DATA_OFFSET);
  const x = view.getFloat64(DATA_OFFSET + 1);
  const y = view.getFloat64(DATA_OFFSET + 9);
  const width = view.getFloat64(DATA_OFFSET + 17);
  const height = view.getFloat64(DATA_OFFSET + 25);
  const scaleFactor = view.getFloat64(DATA_OFFSET + 33);
  if (kind > 1 || ![x, y, width, height, scaleFactor].every(Number.isFinite)
    || width <= 0 || height <= 0 || scaleFactor <= 0) return undefined;
  return { kind: kind === 1 ? 'window' : 'display', bounds: { x, y, width, height }, scaleFactor };
}
