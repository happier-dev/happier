import type { Readable } from 'node:stream';

export const BROKER_BINARY_CONTENT_TYPE = 'application/octet-stream';

export function readBrokerBinaryBody(stream: Readable, signal: AbortSignal) {
    const iterator = stream[Symbol.asyncIterator]();
    let buffer = Buffer.alloc(0);
    async function read(max: number) {
        signal.throwIfAborted();
        if (!buffer.length) {
            const next = await iterator.next();
            if (next.done) return null;
            if (!Buffer.isBuffer(next.value)) throw new Error('Expected Broker body bytes');
            buffer = next.value;
        }
        const bytes = buffer.subarray(0, max);
        buffer = buffer.subarray(bytes.length);
        return bytes;
    }
    async function consume(size: number, receive: (chunk: Buffer) => Promise<void>) {
        while (size > 0) {
            const chunk = await read(size);
            if (!chunk?.length) throw new Error('Incomplete Broker body');
            await receive(chunk);
            size -= chunk.length;
        }
    }
    async function readPrefix(size: number) {
        const bytes = Buffer.alloc(size);
        let offset = 0;
        await consume(size, async chunk => { offset += chunk.copy(bytes, offset); });
        return bytes;
    }
    return {
        read,
        consume,
        readPrefix,
        async readHeader(maxBytes: number): Promise<unknown> {
            const size = (await readPrefix(4)).readUInt32BE();
            if (size > maxBytes) throw new Error('Invalid Broker body header size');
            return JSON.parse((await readPrefix(size)).toString('utf8'));
        },
    };
}

export function* encodeBrokerBinaryHeader(value: unknown) {
    const header = Buffer.from(JSON.stringify(value));
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(header.length);
    yield prefix;
    yield header;
}
