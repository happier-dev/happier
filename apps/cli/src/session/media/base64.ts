export type DecodeSessionMediaBase64Result =
  | Readonly<{ success: true; bytes: Buffer }>
  | Readonly<{ success: false; code: 'invalid_base64' | 'media_too_large'; error: string }>;

export type DecodeSessionMediaBase64PrefixResult =
  | Readonly<{ success: true; bytes: Buffer }>
  | Readonly<{ success: false; code: 'invalid_base64'; error: string }>;

type InspectedSessionMediaBase64 = Readonly<{
  trimmed: string;
  unpaddedLength: number;
  padCount: number;
  effectivePadding: number;
  decodedByteLength: number;
  hasUrlSafeAlphabet: boolean;
  lastDataSextet: number;
}>;

function inspectSessionMediaBase64(value: string): InspectedSessionMediaBase64 | null {
  const trimmed = value.trim();
  const len = trimmed.length;
  if (len === 0) return null;

  let hasStandardAlphabet = false;
  let hasUrlSafeAlphabet = false;
  let padStart = -1;
  let padCount = 0;
  let lastDataSextet = 0;

  for (let i = 0; i < len; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code === 61 /* '=' */) {
      if (padStart === -1) padStart = i;
      padCount += 1;
      if (padCount > 2) return null;
      continue;
    }
    if (padStart !== -1) return null;

    let sextet: number;
    if (code >= 65 && code <= 90) {
      sextet = code - 65;
    } else if (code >= 97 && code <= 122) {
      sextet = code - 71;
    } else if (code >= 48 && code <= 57) {
      sextet = code + 4;
    } else if (code === 43 /* '+' */) {
      if (hasUrlSafeAlphabet) return null;
      hasStandardAlphabet = true;
      sextet = 62;
    } else if (code === 47 /* '/' */) {
      if (hasUrlSafeAlphabet) return null;
      hasStandardAlphabet = true;
      sextet = 63;
    } else if (code === 45 /* '-' */) {
      if (hasStandardAlphabet) return null;
      hasUrlSafeAlphabet = true;
      sextet = 62;
    } else if (code === 95 /* '_' */) {
      if (hasStandardAlphabet) return null;
      hasUrlSafeAlphabet = true;
      sextet = 63;
    } else {
      return null;
    }
    lastDataSextet = sextet;
  }

  const unpaddedLength = padStart === -1 ? len : padStart;
  const rem = unpaddedLength % 4;
  if (unpaddedLength === 0 || rem === 1) return null;

  const effectivePadding = rem === 0 ? 0 : 4 - rem;
  const decodedByteLength = Math.floor((unpaddedLength * 3) / 4);
  return {
    trimmed,
    unpaddedLength,
    padCount,
    effectivePadding,
    decodedByteLength,
    hasUrlSafeAlphabet,
    lastDataSextet,
  };
}

export function decodeSessionMediaBase64(
  value: string,
  maxBytes: number,
): DecodeSessionMediaBase64Result {
  const inspected = inspectSessionMediaBase64(value);
  if (!inspected) {
    return { success: false, code: 'invalid_base64', error: 'Media source base64 data is invalid' };
  }
  if (inspected.decodedByteLength > maxBytes) {
    return { success: false, code: 'media_too_large', error: 'Media exceeds the configured size limit' };
  }

  // Verify unused trailing padding bits are zero in O(1) instead of re-encoding the entire buffer.
  if (
    (inspected.effectivePadding === 1 && (inspected.lastDataSextet & 0x03) !== 0)
    || (inspected.effectivePadding === 2 && (inspected.lastDataSextet & 0x0f) !== 0)
  ) {
    return { success: false, code: 'invalid_base64', error: 'Media source base64 data is invalid' };
  }

  const input = inspected.padCount > 0 && inspected.padCount !== inspected.effectivePadding
    ? inspected.trimmed.slice(0, inspected.unpaddedLength)
    : inspected.trimmed;
  const bytes = Buffer.from(input, inspected.hasUrlSafeAlphabet ? 'base64url' : 'base64');
  if (bytes.byteLength === 0) {
    return { success: false, code: 'invalid_base64', error: 'Media source base64 data is invalid' };
  }
  if (bytes.byteLength > maxBytes) {
    return { success: false, code: 'media_too_large', error: 'Media exceeds the configured size limit' };
  }

  return { success: true, bytes };
}

export function decodeSessionMediaBase64Prefix(
  value: string,
  maxPrefixBytes: number,
): DecodeSessionMediaBase64PrefixResult {
  const inspected = inspectSessionMediaBase64(value);
  if (!inspected) {
    return { success: false, code: 'invalid_base64', error: 'Media source base64 data is invalid' };
  }

  const chunkChars = Math.max(4, Math.ceil(maxPrefixBytes / 3) * 4);
  const prefixLength = Math.min(inspected.unpaddedLength, chunkChars);
  const prefix = inspected.trimmed.slice(0, prefixLength);
  const bytes = Buffer.from(prefix, inspected.hasUrlSafeAlphabet ? 'base64url' : 'base64').subarray(0, maxPrefixBytes);
  return bytes.byteLength > 0
    ? { success: true, bytes }
    : { success: false, code: 'invalid_base64', error: 'Media source base64 data is invalid' };
}
