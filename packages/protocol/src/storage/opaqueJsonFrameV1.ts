import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';

const PREFIX_BYTES = 8;

/** JSON metadata with consecutive, unmodified opaque byte cells. */
export function createOpaqueJsonFrameV1() {
    const cells: Uint8Array[] = [];
    let opaqueBytes = 0;
    return {
        cell(value: string | null, encrypted: boolean): string | number | null {
            if (value === null || !encrypted || readCanonicalPaddedBase64DecodedLength(value) === null) return value;
            const bytes = decodeBase64(value);
            cells.push(bytes);
            opaqueBytes += bytes.length;
            return bytes.length;
        },
        finish(value: unknown): Uint8Array<ArrayBuffer> {
            const json = new TextEncoder().encode(JSON.stringify(value));
            const frame = new Uint8Array(PREFIX_BYTES + json.length + opaqueBytes);
            const prefix = new DataView(frame.buffer);
            prefix.setUint32(0, json.length + opaqueBytes);
            prefix.setUint32(4, json.length);
            frame.set(json, PREFIX_BYTES);
            let offset = PREFIX_BYTES + json.length;
            for (const cell of cells) { frame.set(cell, offset); offset += cell.length; }
            return frame;
        },
    };
}

export function readOpaqueJsonFrameV1<T>(frame: Uint8Array, admit: (value: unknown, cell: (input: string | number | null) => string | null) => T): T {
    if (frame.length < PREFIX_BYTES) throw new Error('Missing opaque frame prefix');
    const prefix = new DataView(frame.buffer, frame.byteOffset, PREFIX_BYTES);
    let offset = PREFIX_BYTES + prefix.getUint32(4);
    if (prefix.getUint32(0) + PREFIX_BYTES !== frame.length || offset > frame.length) throw new Error('Invalid opaque frame size');
    const result = admit(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.subarray(PREFIX_BYTES, offset))), input => {
        if (typeof input !== 'number') return input;
        const end = offset + input;
        if (!Number.isSafeInteger(input) || input < 0 || end > frame.length) throw new Error('Invalid opaque frame cell size');
        const value = encodeBase64(frame.subarray(offset, end));
        offset = end;
        return value;
    });
    if (offset !== frame.length) throw new Error('Unused opaque frame bytes');
    return result;
}

/** Retain only the incomplete frame, with allocation based on received bytes. */
export function createOpaqueJsonFramerV1(onFrame: (frame: Uint8Array) => void) {
    const prefix = new Uint8Array(PREFIX_BYTES);
    const prefixView = new DataView(prefix.buffer);
    let prefixSize = 0;
    let remaining = 0;
    let parts: Uint8Array[] = [];
    const finishFrame = () => {
        const frame = new Uint8Array(PREFIX_BYTES + prefixView.getUint32(0));
        frame.set(prefix);
        let offset = PREFIX_BYTES;
        for (const part of parts) { frame.set(part, offset); offset += part.length; }
        parts = [];
        prefixSize = 0;
        onFrame(frame);
    };
    return {
        write(bytes: Uint8Array) {
            let offset = 0;
            while (offset < bytes.length) {
                if (prefixSize < PREFIX_BYTES) {
                    const count = Math.min(PREFIX_BYTES - prefixSize, bytes.length - offset);
                    prefix.set(bytes.subarray(offset, offset + count), prefixSize);
                    prefixSize += count;
                    offset += count;
                    if (prefixSize < PREFIX_BYTES) return;
                    remaining = prefixView.getUint32(0);
                }
                const count = Math.min(remaining, bytes.length - offset);
                if (count) parts.push(bytes.subarray(offset, offset + count));
                offset += count;
                remaining -= count;
                if (!remaining) finishFrame();
            }
        },
        finish() {
            if (prefixSize) throw new Error('Truncated opaque frame');
        },
    };
}
