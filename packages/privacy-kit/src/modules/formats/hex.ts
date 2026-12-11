import * as hex from '@stablelib/hex';
import type { Bytes } from '../../types';

const HAS_NODE_BUFFER = typeof Buffer === 'function' && typeof Buffer.from === 'function';

function decodeHexNative(raw: string): Bytes {
    if (raw.length === 0) {
        return new Uint8Array(0);
    }
    if ((raw.length & 1) !== 0) {
        throw new Error('hex: input string must be divisible by two');
    }
    const byteLength = raw.length >>> 1;
    const out = new Uint8Array(byteLength);
    // Node Buffer.write(..., 'hex') stops at the first non-hex character and returns bytes written.
    const written = Buffer.from(out.buffer, out.byteOffset, out.byteLength).write(raw, 0, byteLength, 'hex');
    if (written !== byteLength) {
        throw new Error('hex: incorrect characters for decoding');
    }
    return out;
}

export function decodeHex(hexString: string, format: 'normal' | 'mac' = 'normal'): Bytes {
    const raw = format === 'mac' ? hexString.replaceAll(':', '') : hexString;
    if (HAS_NODE_BUFFER) {
        return decodeHexNative(raw);
    }
    const decoded = hex.decode(raw);
    return decoded.buffer instanceof ArrayBuffer ? (decoded as Bytes) : Uint8Array.from(decoded);
}

export function encodeHex(buffer: Bytes, format: 'normal' | 'mac' = 'normal'): string {
    if (buffer.byteLength === 0) {
        return '';
    }
    const encoded = HAS_NODE_BUFFER
        ? Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength).toString('hex').toUpperCase()
        : hex.encode(buffer);
    if (format === 'mac') {
        let out = encoded.slice(0, 2);
        for (let i = 2; i < encoded.length; i += 2) {
            out += ':' + encoded.slice(i, i + 2);
        }
        return out;
    }
    return encoded;
}
