let sharedTextEncoder: TextEncoder | undefined;
let sharedTextDecoder: TextDecoder | undefined;

export function encodeUTF8(value: string) {
    sharedTextEncoder ??= new TextEncoder();
    return sharedTextEncoder.encode(value);
}

export function decodeUTF8(value: Uint8Array) {
    sharedTextDecoder ??= new TextDecoder();
    return sharedTextDecoder.decode(value);
}

export function normalizeNFKD(value: string) {
    return value.normalize('NFKD');
}