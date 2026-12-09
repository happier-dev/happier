import type { Bytes } from "../../types";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export function encodeUTF8(value: string): Bytes {
    return utf8Encoder.encode(value);
}

export function decodeUTF8(value: Bytes) {
    return utf8Decoder.decode(value);
}

export function normalizeNFKD(value: string) {
    return value.normalize('NFKD');
}
