const EMPTY_BUFFER = Buffer.alloc(0);

/** Private, same-host IPC. The uint32 prefix is the wire's representable frame boundary. */
export function encodeBackgroundServiceProcessFrame(value: unknown): Buffer {
    const body = Buffer.from(JSON.stringify(value), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.byteLength);
    return Buffer.concat([header, body]);
}

export function createBackgroundServiceProcessFrameDecoder(): Readonly<{
    push(chunk: Buffer): unknown[];
}> {
    const chunks: Buffer[] = [];
    let headIndex = 0;
    let headOffset = 0;
    let bufferedBytes = 0;

    function compactQueue(): void {
        if (bufferedBytes === 0) {
            chunks.length = 0;
            headIndex = 0;
            headOffset = 0;
        } else if (headIndex >= 64 && headIndex * 2 >= chunks.length) {
            chunks.splice(0, headIndex);
            headIndex = 0;
        }
    }

    function peekUInt32BE(): number {
        const head = chunks[headIndex]!;
        if (head.byteLength - headOffset >= 4) {
            return head.readUInt32BE(headOffset);
        }
        let value = 0;
        let needed = 4;
        let chunkIndex = headIndex;
        let offset = headOffset;
        while (needed > 0) {
            const current = chunks[chunkIndex]!;
            const available = current.byteLength - offset;
            const take = available < needed ? available : needed;
            for (let i = 0; i < take; i += 1) {
                value = ((value << 8) | current[offset + i]!) >>> 0;
            }
            needed -= take;
            chunkIndex += 1;
            offset = 0;
        }
        return value;
    }

    function advance(bytes: number): void {
        let remaining = bytes;
        bufferedBytes -= bytes;
        while (remaining > 0) {
            const head = chunks[headIndex]!;
            const available = head.byteLength - headOffset;
            if (remaining < available) {
                headOffset += remaining;
                break;
            }
            remaining -= available;
            headIndex += 1;
            headOffset = 0;
        }
    }

    function takeBytes(bytes: number): Buffer {
        if (bytes === 0) return EMPTY_BUFFER;
        const head = chunks[headIndex]!;
        const available = head.byteLength - headOffset;
        if (available >= bytes) {
            const slice = head.subarray(headOffset, headOffset + bytes);
            bufferedBytes -= bytes;
            if (available === bytes) {
                headIndex += 1;
                headOffset = 0;
            } else {
                headOffset += bytes;
            }
            return slice;
        }
        const out = Buffer.allocUnsafe(bytes);
        let written = 0;
        bufferedBytes -= bytes;
        while (written < bytes) {
            const current = chunks[headIndex]!;
            const currentAvailable = current.byteLength - headOffset;
            const copyLen = currentAvailable < bytes - written ? currentAvailable : bytes - written;
            current.copy(out, written, headOffset, headOffset + copyLen);
            written += copyLen;
            if (copyLen === currentAvailable) {
                headIndex += 1;
                headOffset = 0;
            } else {
                headOffset += copyLen;
            }
        }
        return out;
    }

    return {
        push(chunk) {
            if (chunk.byteLength > 0) {
                chunks.push(chunk);
                bufferedBytes += chunk.byteLength;
            }
            const frames: unknown[] = [];
            while (bufferedBytes >= 4) {
                const length = peekUInt32BE();
                if (bufferedBytes < length + 4) break;
                advance(4);
                const payload = takeBytes(length);
                frames.push(JSON.parse(payload.toString('utf8')));
            }
            compactQueue();
            return frames;
        },
    };
}

export type BackgroundServiceProcessMessage =
    | Readonly<{ kind: 'initialize'; bootstrap: unknown }>
    | Readonly<{ kind: 'ready'; pid: number }>
    | Readonly<{ kind: 'run'; id: string; context: unknown; services: unknown; localPolicy?: unknown }>
    | Readonly<{ kind: 'abort'; id: string }>
    | Readonly<{ kind: 'settled'; id: string }>
    | Readonly<{ kind: 'failed'; id: string; error: Readonly<{ code: string; message: string }> }>
    | Readonly<{ kind: 'services'; message: unknown }>
    | Readonly<{ kind: 'stop' }>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Unknown top-level fields never gain routing or authority on this private boundary. */
export function parseBackgroundServiceProcessMessage(value: unknown): BackgroundServiceProcessMessage {
    if (!isRecord(value) || typeof value.kind !== 'string') throw new Error('background_service_protocol_invalid');
    let keys: readonly string[];
    switch (value.kind) {
        case 'initialize': keys = ['kind', 'bootstrap']; break;
        case 'ready':
            if (!Number.isSafeInteger(value.pid) || Number(value.pid) <= 0) throw new Error('background_service_protocol_invalid');
            keys = ['kind', 'pid']; break;
        case 'run':
            if (typeof value.id !== 'string' || !value.id) throw new Error('background_service_protocol_invalid');
            keys = ['kind', 'id', 'context', 'services', ...(value.localPolicy === undefined ? [] : ['localPolicy'])]; break;
        case 'abort':
        case 'settled':
            if (typeof value.id !== 'string' || !value.id) throw new Error('background_service_protocol_invalid');
            keys = ['kind', 'id']; break;
        case 'failed':
            if (typeof value.id !== 'string' || !isRecord(value.error)
                || typeof value.error.code !== 'string' || typeof value.error.message !== 'string'
                || Object.keys(value.error).some(key => key !== 'code' && key !== 'message')) {
                throw new Error('background_service_protocol_invalid');
            }
            keys = ['kind', 'id', 'error']; break;
        case 'services': keys = ['kind', 'message']; break;
        case 'stop': keys = ['kind']; break;
        default: throw new Error('background_service_protocol_invalid');
    }
    if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
        throw new Error('background_service_protocol_invalid');
    }
    return value as BackgroundServiceProcessMessage;
}
