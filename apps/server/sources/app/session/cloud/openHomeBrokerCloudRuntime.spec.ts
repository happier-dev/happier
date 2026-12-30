import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { afterEach, expect, it, vi } from 'vitest';

import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

import { openHomeBrokerCloudRuntime } from './openHomeBrokerCloudRuntime';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

it('supplies diagnostic severity to the Home runtime and preserves severity sent by the Broker', async () => {
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://broker.example.test');
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture');
    const signal = new AbortController().signal;
    const runtime = await openHomeBrokerCloudRuntime({
        sessionId: 'cloud-session', startOperationId: 'start', starting: true, signal, readRequester: () => undefined,
    });
    vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({
            ok: true, result: { status: 'unsupported', diagnostic: { code: 'unsupported_operation' } },
        }))
        .mockResolvedValueOnce(Response.json({
            ok: true, result: { status: 'unavailable', diagnostic: { code: 'stop_pending', severity: 'warning' } },
        }));
    try {
        expect.soft(await runtime.send({
            inputIds: ['input'], input: { text: 'Start' }, delivery: { kind: 'newTurn', turnId: 'turn' },
        })).toEqual({
            status: 'unavailable', diagnostic: { code: 'broker_signer_unavailable', severity: 'error' }, retryable: false,
        });
        expect.soft(await runtime.readCloudTranscript?.({ after: null, signal })).toEqual({
            status: 'unsupported', diagnostic: { code: 'unsupported_operation', severity: 'error' },
        });
        expect.soft(await runtime.cancel?.({ turnId: 'turn', reason: 'user' })).toEqual({
            status: 'unavailable', diagnostic: { code: 'stop_pending', severity: 'warning' },
        });
    } finally {
        await runtime.dispose();
    }
});

it('reports a truncated Broker line as a protocol error and publishes only the complete observation', async () => {
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://broker.example.test');
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture');
    const encoder = new TextEncoder();
    const sessionId = 'cloud-session';
    const complete = { kind: 'provider-session-id', sessionId, sequence: 1, emittedAtMs: 1, providerSessionId: 'provider-session' };
    const source = new TransformStream<Uint8Array>();
    const writer = source.writable.getWriter();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(source.readable, {
        headers: { 'content-type': 'application/x-ndjson' },
    }));
    const opening = openHomeBrokerCloudRuntime({
        sessionId, startOperationId: 'start', starting: false, signal: new AbortController().signal, readRequester: () => undefined,
    });
    await writer.write(encoder.encode('{"ok":true,"result":"admitted"}\n'));
    const runtime = await opening;
    try {
        const observed: AgentSessionRuntimeEvent[] = [];
        const ended = Promise.withResolvers<void>();
        runtime.watch(event => {
            observed.push(event);
            if (event.kind === 'runtime-ended') ended.resolve();
        });
        await writer.write(encoder.encode(JSON.stringify({ event: complete }) + '\n{"event":{"message":"'));
        await writer.write(Uint8Array.of(0xe2, 0x82));
        await writer.close();
        await ended.promise;
        expect(observed).toEqual([
            complete,
            expect.objectContaining({ kind: 'runtime-ended', sessionId, sequence: 2, cause: 'protocolError' }),
        ]);
    } finally {
        await runtime.dispose();
    }
});

it('keeps a quiet Session open past the default client body timeout and delivers the next observation', async () => {
    const tls = await createEphemeralTlsServerFixture();
    const [cert, key, ca] = await Promise.all([
        readFile(tls.leafCertificatePath), readFile(tls.privateKeyPath), readFile(tls.caCertificatePath, 'utf8'),
    ]);
    const accepted = Promise.withResolvers<ServerResponse>();
    const home = createServer({ cert, key }, (request, reply) => {
        request.resume();
        reply.writeHead(200, { 'content-type': 'application/x-ndjson' });
        reply.write('{"ok":true,"result":"admitted"}\n');
        accepted.resolve(reply);
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    // Keep the real HTTP exchange and shorten the default Undici timeout for the test.
    const transport = new Agent({ bodyTimeout: 250, connect: { ca } });
    const previous = getGlobalDispatcher();
    setGlobalDispatcher(transport);
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', `https://127.0.0.1:${address.port}`);
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture');
    const signal = new AbortController();
    try {
        const runtime = await openHomeBrokerCloudRuntime({
            sessionId: 'quiet-session', startOperationId: 'start', starting: false, signal: signal.signal, readRequester: () => undefined,
        });
        const observed: AgentSessionRuntimeEvent[] = [];
        const received = Promise.withResolvers<void>();
        runtime.watch(event => {
            observed.push(event);
            if (event.kind === 'provider-session-id') received.resolve();
        });
        const reply = await accepted.promise;
        // Undici's HTTP timers have coarse granularity.
        await delay(2_500);
        expect(observed).toEqual([]);
        expect(reply.destroyed).toBe(false);
        const event = { kind: 'provider-session-id', sessionId: 'quiet-session', sequence: 1, emittedAtMs: 1, providerSessionId: 'after-idle' };
        reply.write(JSON.stringify({ event }) + '\n');
        await received.promise;
        expect(observed).toEqual([event]);
    } finally {
        signal.abort();
        setGlobalDispatcher(previous);
        home.closeAllConnections();
        await Promise.all([transport.destroy(), new Promise<void>(resolve => home.close(() => resolve())), tls.cleanup()]);
    }
});
