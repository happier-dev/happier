import { fromByteArray, toByteArray } from 'react-native-quick-base64';

declare const base64FromArrayBuffer: ((buffer: ArrayBuffer, urlSafe?: boolean) => string) | undefined;

export function decodeValidatedNativeBase64(base64: string): Uint8Array {
    return toByteArray(base64, false);
}

export function decodeBase64(base64: string, _encoding: 'base64' | 'base64url' = 'base64'): Uint8Array {
    if (base64.length === 0) return new Uint8Array(0);
    // Avoid `react-native-quick-base64`'s unconditional C++ string copy when no linebreaks exist.
    return toByteArray(base64, base64.includes('\n'));
}

export function encodeBase64(buffer: Uint8Array, encoding: 'base64' | 'base64url' = 'base64'): string {
    if (buffer.byteLength === 0) return '';
    const urlSafe = encoding === 'base64url';
    if (
        typeof base64FromArrayBuffer === 'function'
        && buffer.buffer instanceof ArrayBuffer
        && buffer.byteOffset === 0
        && buffer.byteLength === buffer.buffer.byteLength
    ) {
        return base64FromArrayBuffer(buffer.buffer, urlSafe);
    }
    const safeBuffer = buffer.buffer instanceof ArrayBuffer ? buffer : new Uint8Array(buffer);
    return fromByteArray(safeBuffer, urlSafe);
}