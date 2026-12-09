import * as b64 from '@stablelib/base64';
import type { Bytes } from '../../types';

export function decodeBase64(base64: string, encoding: 'base64' | 'base64url' = 'base64'): Bytes {
    const decoded = encoding === 'base64url' ? b64.decodeURLSafe(base64) : b64.decode(base64);
    // @stablelib/base64 allocates a fresh ArrayBuffer-backed Uint8Array; avoid redundant JS-iterator copying.
    return decoded.buffer instanceof ArrayBuffer ? (decoded as Bytes) : Uint8Array.from(decoded);
}

/** Encoding only reads the view, so any Uint8Array (including tweetnacl output) is accepted. */
export function encodeBase64(buffer: Uint8Array, encoding: 'base64' | 'base64url' = 'base64'): string {
    if (encoding === 'base64url') {
        return b64.encodeURLSafe(buffer);
    }
    return b64.encode(buffer);
}
