import { once } from 'node:events';
import type { FastifyReply } from 'fastify';

export const BROKER_NDJSON_CONTENT_TYPE = 'application/x-ndjson';

type BrokerNdjsonWriter = Readonly<{
    signal: AbortSignal;
    abort(): void;
    finish(): void;
    write(value: unknown): void;
    ready(signal: AbortSignal): Promise<void>;
    pace<T>(source: AsyncIterable<T>, signal: AbortSignal): AsyncGenerator<T, void, unknown>;
}>;

export function openBrokerNdjson(reply: FastifyReply, closing: AbortSignal): BrokerNdjsonWriter {
    const { raw } = reply;
    const lifetime = new AbortController();
    raw.once('close', () => lifetime.abort());
    const abort = () => { lifetime.abort(); raw.destroy(); };
    // An open stream would otherwise hold the closing Broker for as long as its Session lives.
    closing.addEventListener('abort', abort, { once: true, signal: lifetime.signal });
    // Neither event comes again when the caller left or the Broker began to close during admission.
    if (raw.destroyed || closing.aborted) abort();
    reply.hijack();
    raw.writeHead(200, {
        'content-type': BROKER_NDJSON_CONTENT_TYPE,
        'cache-control': 'no-store',
    });
    raw.flushHeaders();

    async function ready(signal: AbortSignal) {
        const active = AbortSignal.any([signal, lifetime.signal]);
        active.throwIfAborted();
        if (raw.writableNeedDrain) await once(raw, 'drain', { signal: active });
    }

    return {
        signal: lifetime.signal,
        abort,
        finish() { if (!raw.destroyed) raw.end(); },
        write(value: unknown) {
            if (!lifetime.signal.aborted) raw.write(JSON.stringify(value) + '\n');
        },
        ready,
        async *pace<T>(source: AsyncIterable<T>, signal: AbortSignal) {
            const iterator = source[Symbol.asyncIterator]();
            let finished = false;
            try {
                for (;;) {
                    await ready(signal);
                    const next = await iterator.next();
                    if (next.done) {
                        finished = true;
                        return;
                    }
                    yield next.value;
                }
            } finally {
                if (!finished) await iterator.return?.();
            }
        },
    };
}

export class BrokerNdjsonProtocolError extends Error {}

export async function* readBrokerNdjson(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let incomplete = '';
    try {
        for (;;) {
            const { value, done } = await reader.read();
            try {
                incomplete += decoder.decode(value, { stream: !done });
            } catch (cause) {
                throw new BrokerNdjsonProtocolError('Invalid UTF-8 in Broker response', { cause });
            }
            if (done) {
                if (incomplete.length) throw new BrokerNdjsonProtocolError('Incomplete line in Broker response');
                return;
            }
            const lines = incomplete.split('\n');
            incomplete = lines.pop() ?? '';
            for (const line of lines) {
                let frame: unknown;
                try {
                    frame = JSON.parse(line);
                } catch (cause) {
                    throw new BrokerNdjsonProtocolError('Invalid JSON in Broker response', { cause });
                }
                yield frame;
            }
        }
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}
