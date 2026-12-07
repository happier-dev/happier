export type XtermWriteBytesInput = Readonly<{
    terminalId: string;
    seq: number;
    byteOffset: number;
    writeGeneration: number;
    bytes: Uint8Array;
}>;

export type XtermWriteCompleteEvent = Readonly<{
    terminalId: string;
    seq: number;
    byteOffset: number;
    byteLength: number;
    ackedByteOffset: number;
    writeGeneration: number;
}>;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function copyTerminalBytes(bytes: Uint8Array): Uint8Array {
    return bytes.slice();
}

export function decodeTerminalBytesForPreview(bytes: Uint8Array, maxTailBytes?: number): string {
    if (bytes.byteLength === 0) return '';
    if (typeof maxTailBytes === 'number' && maxTailBytes > 0 && bytes.byteLength > maxTailBytes) {
        let start = bytes.byteLength - maxTailBytes;
        // Advance past UTF-8 continuation bytes (10xxxxxx) so slicing starts on a valid code point boundary.
        while (start < bytes.byteLength && (bytes[start]! & 0xc0) === 0x80) {
            start += 1;
        }
        return start < bytes.byteLength ? utf8Decoder.decode(bytes.subarray(start)) : '';
    }
    return utf8Decoder.decode(bytes);
}

/** Exact UTF-8 byte length matching `TextEncoder.encode(text).byteLength` with zero heap allocation. */
export function estimateUtf8ByteLength(text: string): number {
    const len = text.length;
    if (len === 0) return 0;
    let bytes = 0;
    for (let i = 0; i < len; i += 1) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            if (i + 1 < len) {
                const next = text.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    bytes += 4;
                    i += 1;
                    continue;
                }
            }
            // Unpaired high surrogate encodes as U+FFFD (3 bytes in UTF-8).
            bytes += 3;
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

export function buildXtermWriteCompleteEvent(input: XtermWriteBytesInput): XtermWriteCompleteEvent {
    const byteLength = input.bytes.byteLength;
    return {
        terminalId: input.terminalId,
        seq: input.seq,
        byteOffset: input.byteOffset,
        byteLength,
        ackedByteOffset: input.byteOffset + byteLength,
        writeGeneration: input.writeGeneration,
    };
}
