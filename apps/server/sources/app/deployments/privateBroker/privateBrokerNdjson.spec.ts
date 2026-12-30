import { once } from 'node:events';
import { get, type IncomingMessage } from 'node:http';

import Fastify from 'fastify';
import { expect, it } from 'vitest';

import { openBrokerNdjson } from './privateBrokerNdjson';

it('stops pulling the provider stream while a slow Home fills the HTTP response', async () => {
    const app = Fastify();
    const start = Promise.withResolvers<void>();
    const full = Promise.withResolvers<void>();
    const pulled = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let providerReads = 0;
    let frameSize = 0;
    async function* provider() {
        for (let index = 0; index < 3; index++) {
            providerReads++;
            if (index > 0) pulled.resolve();
            yield { data: 'x'.repeat(index === 0 ? frameSize : 1), index };
        }
    }

    app.get('/', async (_request, reply) => {
        const writer = openBrokerNdjson(reply, new AbortController().signal);
        try {
            await start.promise;
            frameSize = reply.raw.writableHighWaterMark + 1;
            const socket = reply.raw.socket!;
            // Hold the real HTTP socket's writes so the drain boundary is independent of host TCP buffers.
            socket.cork();
            void resume.promise.then(() => socket.uncork());
            for await (const event of writer.pace(provider(), writer.signal)) {
                writer.write(event);
                if (event.index === 0 && reply.raw.writableNeedDrain) full.resolve();
            }
        } catch (error) {
            if (!writer.signal.aborted) throw error;
        } finally {
            writer.finish();
        }
    });

    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const incoming = Promise.withResolvers<IncomingMessage>();
    const request = get(address, incoming.resolve).once('error', incoming.reject);
    try {
        const response = await incoming.promise;
        response.pause();
        const ended = once(response, 'end');
        void ended.catch(() => undefined);
        start.resolve();
        await Promise.race([full.promise, pulled.promise]);
        expect(providerReads).toBe(1);
        // Give the writable side another turn with the Home socket still paused.
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(providerReads).toBe(1);
        response.resume();
        resume.resolve();
        await ended;
        expect(providerReads).toBe(3);
    } finally {
        resume.resolve();
        request.destroy();
        start.resolve();
        await app.close();
    }
});

it.each(['the Broker began to close', 'the Home left'] as const)('ends a stream that opens after %s', async cause => {
    const app = Fastify();
    const closing = new AbortController();
    const reached = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<boolean>();
    const proceed = Promise.withResolvers<void>();
    app.get('/', async (_request, reply) => {
        const left = once(reply.raw, 'close');
        reached.resolve();
        await (cause === 'the Home left' ? left : proceed.promise);
        opened.resolve(openBrokerNdjson(reply, closing.signal).signal.aborted);
        return reply;
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const request = get(address, response => response.on('error', () => undefined).resume()).on('error', () => undefined);
    try {
        await reached.promise;
        if (cause === 'the Home left') request.destroy();
        else closing.abort();
        proceed.resolve();
        expect(await opened.promise).toBe(true);
    } finally {
        request.destroy();
        await app.close();
    }
});
