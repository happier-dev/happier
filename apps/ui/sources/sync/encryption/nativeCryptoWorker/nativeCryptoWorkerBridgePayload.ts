import { decodeBase64, encodeBase64 } from '@/encryption/base64';

export type CryptoWorkerBridgeByteEstimate = Readonly<{
    items: number;
    decodedBytes: number;
    base64Utf16Bytes: number;
    totalBridgeBytes: number;
}>;

export function bytesToCryptoWorkerBase64(bytes: Uint8Array): string {
    return encodeBase64(bytes, 'base64');
}

export function estimateCryptoWorkerRawBytesBridgeBytes(bytes: Uint8Array): CryptoWorkerBridgeByteEstimate {
    const decodedBytes = bytes.byteLength;
    const base64Utf16Bytes = Math.ceil(decodedBytes / 3) * 4 * 2;
    return {
        items: 1,
        decodedBytes,
        base64Utf16Bytes,
        totalBridgeBytes: decodedBytes + base64Utf16Bytes,
    };
}

export function estimateCryptoWorkerRawBatchBridgeBytes(values: readonly Uint8Array[]): CryptoWorkerBridgeByteEstimate {
    let decodedBytes = 0;
    let base64Utf16Bytes = 0;
    for (let i = 0; i < values.length; i += 1) {
        const byteLength = values[i]!.byteLength;
        decodedBytes += byteLength;
        base64Utf16Bytes += Math.ceil(byteLength / 3) * 8;
    }
    return {
        items: values.length,
        decodedBytes,
        base64Utf16Bytes,
        totalBridgeBytes: decodedBytes + base64Utf16Bytes,
    };
}

export function cryptoWorkerBase64ToBytes(value: string): Uint8Array | null {
    try {
        return decodeBase64(value, 'base64');
    } catch {
        return null;
    }
}

const LARGE_BASE64_FAST_ESTIMATE_MIN_CHARS = 1024;
const LARGE_BASE64_FAST_ESTIMATE_HEAD_SAMPLE_CHARS = 8;

function isCanonicalBase64AlphabetCode(code: number): boolean {
    return (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || (code >= 48 && code <= 57)
        || code === 43
        || code === 47;
}

function estimateLargeBase64DecodedByteLength(value: string): number | null {
    if (value.length < LARGE_BASE64_FAST_ESTIMATE_MIN_CHARS) return null;
    if (value.length % 4 !== 0) return null;

    // This is a byte-budget estimate, not a validation: scanning megabyte payloads to
    // certify canonical form costs more than the decision it informs. Our own encoder
    // always emits canonical padded base64, so sampling the head and tail catches the
    // realistic non-canonical shapes (edge whitespace, wrappers) and sends them to the
    // exact lenient path. Interior noise on a 4-aligned string slips through and only
    // overestimates, which is the safe direction for bridge batching.
    for (let index = 0; index < LARGE_BASE64_FAST_ESTIMATE_HEAD_SAMPLE_CHARS; index += 1) {
        if (!isCanonicalBase64AlphabetCode(value.charCodeAt(index))) return null;
    }

    const lastCode = value.charCodeAt(value.length - 1);
    const secondLastCode = value.charCodeAt(value.length - 2);
    const thirdLastCode = value.charCodeAt(value.length - 3);
    const fourthLastCode = value.charCodeAt(value.length - 4);
    const paddingBytes = lastCode === 61
        ? (secondLastCode === 61 ? 2 : 1)
        : 0;
    if (!isCanonicalBase64AlphabetCode(fourthLastCode) || !isCanonicalBase64AlphabetCode(thirdLastCode)) {
        return null;
    }
    if (paddingBytes < 2 && !isCanonicalBase64AlphabetCode(secondLastCode)) {
        return null;
    }
    if (paddingBytes === 0 && !isCanonicalBase64AlphabetCode(lastCode)) {
        return null;
    }

    return Math.max(0, (value.length / 4) * 3 - paddingBytes);
}

function getCanonicalPaddedBase64PaddingBytes(value: string): number | null {
    if (value.length % 4 !== 0) return null;
    let paddingStart = value.length;
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        const isAlphabet =
            (code >= 65 && code <= 90)
            || (code >= 97 && code <= 122)
            || (code >= 48 && code <= 57)
            || code === 43
            || code === 47;
        if (isAlphabet) {
            if (paddingStart !== value.length) return null;
            continue;
        }
        if (code !== 61) return null;
        if (paddingStart === value.length) {
            paddingStart = index;
        }
        if (index < value.length - 2) return null;
    }
    return value.length - paddingStart;
}

function estimateLenientBase64DecodedByteLength(value: string): number {
    let validChars = 0;
    for (let i = 0; i < value.length; i += 1) {
        if (isCanonicalBase64AlphabetCode(value.charCodeAt(i))) {
            validChars += 1;
        }
    }
    if (validChars % 4 === 1) {
        validChars -= 1;
    }
    if (validChars <= 0) return 0;
    return Math.floor((validChars * 3) / 4);
}

function estimateBase64DecodedByteLength(value: string): number {
    const largeFastEstimate = estimateLargeBase64DecodedByteLength(value);
    if (largeFastEstimate !== null) {
        return largeFastEstimate;
    }

    const canonicalPaddingBytes = getCanonicalPaddedBase64PaddingBytes(value);
    if (canonicalPaddingBytes !== null) {
        return Math.max(0, (value.length / 4) * 3 - canonicalPaddingBytes);
    }

    return estimateLenientBase64DecodedByteLength(value);
}

export function estimateCryptoWorkerBase64BridgeBytes(value: string): CryptoWorkerBridgeByteEstimate {
    const decodedBytes = estimateBase64DecodedByteLength(value);
    const base64Utf16Bytes = value.length * 2;
    return {
        items: 1,
        decodedBytes,
        base64Utf16Bytes,
        totalBridgeBytes: decodedBytes + base64Utf16Bytes,
    };
}

export function estimateCryptoWorkerBatchBridgeBytes(values: readonly string[]): CryptoWorkerBridgeByteEstimate {
    let decodedBytes = 0;
    let base64Utf16Bytes = 0;
    for (let i = 0; i < values.length; i += 1) {
        const value = values[i]!;
        decodedBytes += estimateBase64DecodedByteLength(value);
        base64Utf16Bytes += value.length * 2;
    }
    return {
        items: values.length,
        decodedBytes,
        base64Utf16Bytes,
        totalBridgeBytes: decodedBytes + base64Utf16Bytes,
    };
}
