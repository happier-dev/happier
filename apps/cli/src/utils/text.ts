export function encodeUTF8(value: string) {
    return new TextEncoder().encode(value);
}

export function decodeUTF8(value: Uint8Array) {
    return new TextDecoder().decode(value);
}

export function normalizeNFKD(value: string) {
    return value.normalize('NFKD');
}

/**
 * JSON for a program on the other side of a pipe. A text cut inside an emoji holds half a surrogate pair,
 * which strict JSON readers refuse; that half becomes the replacement character.
 */
export function stringifyWellFormedJson(value: unknown): string {
  const encoded = JSON.stringify(value);
  // JSON.stringify escapes only unpaired surrogates this way.
  return encoded.includes('\\ud')
    ? JSON.stringify(value, (_key, item: unknown) => typeof item === 'string' ? item.toWellFormed() : item)
    : encoded;
}
