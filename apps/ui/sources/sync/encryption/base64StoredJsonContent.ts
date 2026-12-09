import {
    StoredJsonContentEnvelopeSchema,
    type StoredJsonContentEnvelope,
} from '@happier-dev/protocol/storage/storedJsonContentEnvelope';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64CharToSextet(code: number): number {
    if (code >= 65 && code <= 90) return code - 65; // A-Z
    if (code >= 97 && code <= 122) return code - 71; // a-z
    if (code >= 48 && code <= 57) return code + 4; // 0-9
    if (code === 43 || code === 45) return 62; // '+' or '-'
    if (code === 47 || code === 95) return 63; // '/' or '_'
    return -1;
}

function isJsonWhitespaceByte(byte: number): boolean {
    return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function mightDecodeToJsonObject(encoded: string): boolean {
    let first = -1;
    let second = -1;
    for (let i = 0; i < encoded.length; i += 1) {
        const code = encoded.charCodeAt(i);
        if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) continue;
        const sextet = base64CharToSextet(code);
        if (sextet < 0) return true; // Let the canonical decoder handle non-standard leading bytes.
        if (first < 0) {
            first = sextet;
        } else {
            second = sextet;
            break;
        }
    }
    if (second < 0) return false;
    const firstByte = (first << 2) | (second >> 4);
    return firstByte === 0x7b /* '{' */ || isJsonWhitespaceByte(firstByte) || firstByte === 0xef /* UTF-8 BOM */;
}

function startsWithJsonObjectByte(bytes: Uint8Array): boolean {
    const len = bytes.byteLength;
    let offset = 0;
    if (len >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        offset = 3;
    }
    while (offset < len && isJsonWhitespaceByte(bytes[offset]!)) {
        offset += 1;
    }
    return offset < len && bytes[offset] === 0x7b;
}

export function encodeBase64StoredJsonContentEnvelope(envelope: StoredJsonContentEnvelope): string {
    return encodeBase64(textEncoder.encode(JSON.stringify(envelope)), 'base64');
}

export function decodeBase64StoredJsonContentEnvelope(
    encoded: string,
): StoredJsonContentEnvelope | null {
    if (!encoded || !mightDecodeToJsonObject(encoded)) {
        return null;
    }
    try {
        const bytes = decodeBase64(encoded, 'base64');
        if (!startsWithJsonObjectByte(bytes)) {
            return null;
        }
        const json = textDecoder.decode(bytes);
        const parsed = StoredJsonContentEnvelopeSchema.safeParse(JSON.parse(json));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
