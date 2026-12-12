const PATH_SAFE_BYTES: ReadonlySet<number> = new Set(
  Array.from(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$&'()*+,;=:@/",
    (character) => character.charCodeAt(0),
  ),
);

const UPPERCASE_HEX = '0123456789ABCDEF';
const textEncoder = new TextEncoder();

/**
 * Encode decoded path text as an RFC 3986 path with a single leading slash.
 * Apply once at a decoded input boundary, since this also encodes literal percent signs.
 */
export function encodeRootedUrlPath(decodedPath: string): string {
  let encoded = '';
  for (const byte of textEncoder.encode(decodedPath.replace(/^\/+/u, ''))) {
    encoded += PATH_SAFE_BYTES.has(byte)
      ? String.fromCharCode(byte)
      : `%${UPPERCASE_HEX[byte >> 4]}${UPPERCASE_HEX[byte & 0x0f]}`;
  }
  return `/${encoded}`;
}
