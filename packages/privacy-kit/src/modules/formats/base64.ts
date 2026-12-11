import * as b64 from '@stablelib/base64';
import type { Bytes } from '../../types';

const HAS_NODE_BUFFER = typeof Buffer === 'function' && typeof Buffer.from === 'function';
const BASE64_STD_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_URL_RE = /^[A-Za-z0-9\-_]+={0,2}$/;

function countTrailingPadding(base64: string): number {
    const len = base64.length;
    if (len === 0 || base64.charCodeAt(len - 1) !== 61) return 0;
    if (len >= 2 && base64.charCodeAt(len - 2) === 61) {
        if (len >= 3 && base64.charCodeAt(len - 3) === 61) return 3;
        return 2;
    }
    return 1;
}

export function decodeBase64(base64: string, encoding: 'base64' | 'base64url' = 'base64'): Bytes {
    if (base64.length === 0) {
        return new Uint8Array(0);
    }
    if (HAS_NODE_BUFFER) {
        const len = base64.length;
        const paddingLength = countTrailingPadding(base64);
        if (len < 4 || paddingLength > 2) {
            throw new Error('Base64Coder: incorrect padding');
        }
        const bodyLen = len - paddingLength;
        if ((bodyLen & 3) !== 1 && (paddingLength === 0 || (len & 3) === 0)) {
            const re = encoding === 'base64url' ? BASE64_URL_RE : BASE64_STD_RE;
            if (!re.test(base64)) {
                throw new Error('Base64Coder: incorrect characters for decoding');
            }
            const decodedLen = (bodyLen * 3) >>> 2;
            const out = new Uint8Array(decodedLen);
            Buffer.from(out.buffer, out.byteOffset, out.byteLength).write(base64, 0, decodedLen, encoding);
            return out;
        }
    }
    const decoded = encoding === 'base64url' ? b64.decodeURLSafe(base64) : b64.decode(base64);
    // @stablelib/base64 allocates a fresh ArrayBuffer-backed Uint8Array; avoid redundant JS-iterator copying.
    return decoded.buffer instanceof ArrayBuffer ? (decoded as Bytes) : Uint8Array.from(decoded);
}

/** Encoding only reads the view, so any Uint8Array (including tweetnacl output) is accepted. */
export function encodeBase64(buffer: Uint8Array, encoding: 'base64' | 'base64url' = 'base64'): string {
    if (buffer.byteLength === 0) {
        return '';
    }
    if (HAS_NODE_BUFFER) {
        const view = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        if (encoding === 'base64url') {
            const unpadded = view.toString('base64url');
            const rem = unpadded.length & 3;
            return rem === 0 ? unpadded : rem === 2 ? `${unpadded}==` : `${unpadded}=`;
        }
        return view.toString('base64');
    }
    if (encoding === 'base64url') {
        return b64.encodeURLSafe(buffer);
    }
    return b64.encode(buffer);
}
