import type { Readable } from 'node:stream';

export { BROKER_BINARY_CONTENT_TYPE_V1 as BROKER_BINARY_CONTENT_TYPE,
    encodeBrokerBinaryHeaderV1 as encodeBrokerBinaryHeader } from '@happier-dev/protocol/broker/brokerJobV1';

export function readBrokerBinaryBody(stream: Readable, signal: AbortSignal) {
    const iterator = stream[Symbol.asyncIterator]();
    let buffer: Buffer = Buffer.alloc(0);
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
        async *remainder() {
            if (buffer.length) {
                yield buffer;
                buffer = Buffer.alloc(0);
            }
            for (;;) {
                signal.throwIfAborted();
                const next = await iterator.next();
                if (next.done) return;
                if (!Buffer.isBuffer(next.value)) throw new Error('Invalid Broker binary request');
                yield next.value;
            }
        },
        async readHeader(maxBytes: number): Promise<unknown> {
            const size = (await readPrefix(4)).readUInt32BE();
            if (size > maxBytes) throw new Error('Invalid Broker body header size');
            return JSON.parse((await readPrefix(size)).toString('utf8'));
        },
    };
}
