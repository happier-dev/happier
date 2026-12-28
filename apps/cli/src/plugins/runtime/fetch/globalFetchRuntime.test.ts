import { createServer, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createTcpServer } from 'node:net';
import { readFile } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { createRequire } from 'node:module';
import { setImmediate as nextIoTurn } from 'node:timers/promises';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import * as undici from 'undici';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN as MARITIME } from '@happier-dev/plugins-machine-maritime';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

import { createGlobalFetchRuntime } from './globalFetchRuntime';
import { createPluginHttpService } from './service';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

// Genuine network boundary; retain the package's real Agent, TLS and default fetch.
vi.mock('undici', async importOriginal => {
    const runtime = await importOriginal<typeof import('undici')>();
    return { ...runtime, fetch: vi.fn(runtime.fetch) };
});

const STABLE_RESPONSE_BODY_CEILING_BYTES = 32 * 1024 * 1024;
const servers: ReturnType<typeof createServer>[] = [];
// Genuine clock boundary: Undici exposes its coarse HTTP timer clock for tests.
const httpClock: { tick(delay?: number): void } = createRequire(import.meta.url)('undici/lib/util/timers.js');

function stubFetch(fetchBoundary: typeof globalThis.fetch) {
    // Genuine network boundary: fixture responses implement the shared Fetch surface.
    vi.mocked(undici.fetch).mockImplementation(fetchBoundary as unknown as typeof undici.fetch);
}

function createTrackedStream(chunks: readonly Uint8Array[]) {
    let pullCount = 0;
    let cancelled = false;
    let cancellationReason: unknown;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            const chunk = chunks[pullCount];
            pullCount += 1;
            if (chunk) {
                controller.enqueue(chunk);
            } else {
                controller.close();
            }
        },
        cancel(reason) {
            cancelled = true;
            cancellationReason = reason;
        },
    }, { highWaterMark: 0 });
    return {
        body,
        getCancellationReason: () => cancellationReason,
        wasCancelled: () => cancelled,
        getPullCount: () => pullCount,
    };
}

describe('createGlobalFetchRuntime', () => {
    afterEach(async () => {
        vi.mocked(undici.fetch).mockReset();
        vi.unstubAllGlobals();
        await Promise.all(servers.splice(0).map(async (server) => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }));
    });

    it.each(['runtime', 'service'] as const)('preserves a completed native response when cancellation arrives after its final body read (%s)', async owner => {
        const expected = new TextEncoder().encode('{"resourceId":"created-native-resource"}');
        let requests = 0;
        const server = createServer((_request, response) => {
            requests += 1;
            response.writeHead(201, { 'content-type': 'application/json', 'x-native-ack': 'created' });
            response.end(expected);
        });
        servers.push(server);
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing native HTTP listener');
        const cancellation = new AbortController();
        const native = await vi.importActual<typeof import('undici')>('undici');
        let completelyRead = false;
        // Observe the real native HTTP body reader, then cancel at its EOF boundary.
        // No response bytes or provider outcomes are substituted.
        vi.mocked(undici.fetch).mockImplementation(async (...args) => {
            const response = await native.fetch(...args);
            const body = response.body;
            if (!body) throw new Error('Native acknowledgement requires a body');
            const reader = body.getReader();
            const read = reader.read.bind(reader);
            vi.spyOn(reader, 'read').mockImplementation(async () => {
                const chunk = await read();
                if (chunk.done) {
                    completelyRead = true;
                    queueMicrotask(() => cancellation.abort());
                }
                return chunk;
            });
            Object.defineProperty(body, 'getReader', { value: () => reader });
            return response;
        });
        const runtime = createGlobalFetchRuntime();
        const service = owner === 'runtime' ? runtime : createPluginHttpService({ adapter: runtime });
        const result = await service.request({ url: 'http://127.0.0.1:' + address.port + '/native/create',
            method: 'POST', redirect: 'error' }, { signal: cancellation.signal });
        expect(completelyRead).toBe(true);
        expect(cancellation.signal.aborted).toBe(true);
        expect(result).toMatchObject({ status: 201, headers: { 'x-native-ack': 'created' } });
        expect(result.body).toEqual(expected);
        expect(requests).toBe(1);
    });

    it('releases a metadata-only response without pulling any response-body bytes', async () => {
        const tracked = createTrackedStream([new TextEncoder().encode('private response body')]);
        // Genuine network boundary: only status and peer metadata are consumed.
        stubFetch(vi.fn(async () => new Response(tracked.body, { status: 200 })));
        const request = { url: 'https://health.example.test/health', redirect: 'manual' as const,
            responseBody: 'discard' as const };
        const result = await createGlobalFetchRuntime().request(request);
        expect(result.status).toBe(200);
        expect(tracked.getPullCount()).toBe(0);
        expect(tracked.wasCancelled()).toBe(true);
        expect(result.body.byteLength).toBe(0);
    });

    it('observes the same validated public-name TLS peer and rejects wrong names or untrusted chains before HTTP', async () => {
        const fixture = await createEphemeralTlsServerFixture();
        const defaultCAs = getCACertificates('default');
        const certificate = new X509Certificate(await readFile(fixture.leafCertificatePath));
        let requests = 0;
        let publicHost: string | undefined;
        let publicSni: string | undefined;
        const tlsMaterial = { key: await readFile(fixture.privateKeyPath), cert: await readFile(fixture.leafCertificatePath) };
        const server = createHttpsServer(tlsMaterial, (request, response) => {
            requests += 1;
            publicHost = request.headers.host;
            publicSni = 'servername' in request.socket
                ? String(request.socket.servername) : undefined;
            response.end('private response body');
        });
        const wrongNameServer = createHttpsServer(tlsMaterial, (_request, response) => {
            requests += 1;
            response.end('wrong-name response');
        });
        try {
            setDefaultCACertificates([...defaultCAs, await readFile(fixture.caCertificatePath, 'utf8')]);
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            await new Promise<void>(resolve => wrongNameServer.listen(0, '127.0.0.2', resolve));
            const address = server.address();
            const wrongNameAddress = wrongNameServer.address();
            if (!address || typeof address === 'string' || !wrongNameAddress || typeof wrongNameAddress === 'string') throw new Error('TLS TCP listener required');
            const url = `https://localhost:${address.port}/health`;
            const request = { url, redirect: 'manual' as const, responseBody: 'discard' as const,
                observeTlsPeer: true as const };
            const result = await createGlobalFetchRuntime().request(request);
            expect(result).toMatchObject({ status: 200, tlsPeer: { url,
                fingerprint256: certificate.fingerprint256, notBefore: Date.parse(certificate.validFrom),
                notAfter: Date.parse(certificate.validTo) } });
            expect(result.body.byteLength).toBe(0);
            expect(publicHost).toBe(`localhost:${address.port}`);
            expect(publicSni).toBe('localhost');
            expect(await createGlobalFetchRuntime().request(request)).toMatchObject({ tlsPeer: {
                url, fingerprint256: certificate.fingerprint256, notBefore: Date.parse(certificate.validFrom),
                notAfter: Date.parse(certificate.validTo),
            } });
            await expect(createGlobalFetchRuntime().request({ ...request, url: `https://127.0.0.2:${wrongNameAddress.port}/health` }))
                .rejects.toMatchObject({ cause: { code: 'ERR_TLS_CERT_ALTNAME_INVALID' } });
            expect(requests).toBe(2);
            await expect(createGlobalFetchRuntime().request({ ...request,
                url: `https://127.0.0.2:${wrongNameAddress.port}/health`, headers: { Host: 'localhost' },
            })).rejects.toMatchObject({ cause: { code: 'ERR_TLS_CERT_ALTNAME_INVALID' } });
            expect(requests).toBe(2);
            setDefaultCACertificates(defaultCAs);
            await expect(createGlobalFetchRuntime().request(request)).rejects.toBeDefined();
            expect(requests).toBe(2);
        } finally {
            setDefaultCACertificates(defaultCAs);
            server.closeAllConnections();
            wrongNameServer.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
            await new Promise<void>(resolve => wrongNameServer.close(() => resolve()));
            await fixture.cleanup();
        }
    });

    it('cancels a TLS metadata read stalled before its handshake', async () => {
        let accept!: () => void;
        const accepted = new Promise<void>(resolve => { accept = resolve; });
        let peer: import('node:net').Socket | undefined;
        const server = createTcpServer(socket => { peer = socket; accept(); });
        const cancellation = new AbortController();
        try {
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('TCP listener required');
            const request = { url: `https://127.0.0.1:${address.port}/health`, redirect: 'manual' as const,
                responseBody: 'discard' as const, observeTlsPeer: true as const };
            const result = createGlobalFetchRuntime().request(request, { signal: cancellation.signal });
            const settled = expect(result).rejects.toMatchObject({ name: 'AbortError' });
            await accepted;
            cancellation.abort();
            await settled;
        } finally {
            cancellation.abort();
            peer?.destroy();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    it('applies the ordinary response ceiling to a streamed HTTP refusal', async () => {
        const tracked = createTrackedStream([
            new Uint8Array(STABLE_RESPONSE_BODY_CEILING_BYTES),
            new Uint8Array(1),
            new Uint8Array(1),
        ]);
        stubFetch(vi.fn(async () => new Response(tracked.body, { status: 403 })));
        const read = async () => {
            const stream = await createGlobalFetchRuntime().requestStream!({ url: 'https://logs.example/read', redirect: 'error' });
            try { for await (const _chunk of stream.chunks) { /* consume the refusal */ } }
            finally { await stream.dispose(); }
        };
        await expect(read()).rejects.toMatchObject({ code: 'plugin_fetch_response_too_large' });
        expect(tracked.getPullCount()).toBe(2);
        expect(tracked.wasCancelled()).toBe(true);
    });

    it('reads a stream only on demand and retains no body read after disposal', async () => {
        const tracked = createTrackedStream([new TextEncoder().encode('first'), new TextEncoder().encode('later')]);
        // Genuine network boundary; a declared total length is not a buffered-body limit for a stream.
        stubFetch(vi.fn(async () => new Response(tracked.body, {
            headers: { 'content-length': String(STABLE_RESPONSE_BODY_CEILING_BYTES + 1) },
        })));
        const stream = await createGlobalFetchRuntime().requestStream!({ url: 'https://logs.example/read', redirect: 'error' });
        expect(tracked.getPullCount()).toBe(0);
        const iterator = stream.chunks[Symbol.asyncIterator]();
        expect(new TextDecoder().decode((await iterator.next()).value)).toBe('first');
        expect(tracked.getPullCount()).toBe(1);
        await stream.dispose();
        expect((await iterator.next()).done).toBe(true);
        expect(tracked.getPullCount()).toBe(1);
        expect(tracked.getCancellationReason()).toBeDefined();
    });

    it.each([
        { phase: 'headers', outcome: 'complete' },
        { phase: 'body', outcome: 'complete' },
        { phase: 'headers', outcome: 'cancel' },
        { phase: 'body', outcome: 'cancel' },
    ] as const)('keeps delayed $phase under the operation lifetime and can $outcome after 300 seconds', async ({ phase, outcome }) => {
        const previousDispatcher = getGlobalDispatcher();
        // Default Client header/body deadlines are 300 seconds. Using the
        // package dispatcher makes their actual clock controllable, not HTTP IO.
        const ambient = new Agent();
        setGlobalDispatcher(ambient);
        let arrived!: () => void;
        const arrival = new Promise<void>(resolve => { arrived = resolve; });
        let nativeResponse: import('node:http').ServerResponse | undefined;
        let requests = 0;
        const server = createServer((request, response) => {
            requests += 1;
            request.resume();
            request.on('end', () => {
                nativeResponse = response;
                if (phase === 'body') response.write('accepted:');
                arrived();
            });
        });
        const cancellation = new AbortController();
        try {
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing loopback address');
            const service = createPluginHttpService({ adapter: createGlobalFetchRuntime() });
            const result = service.request({
                url: `http://127.0.0.1:${address.port}/native/pull`, method: 'POST', redirect: 'error',
            }, { signal: cancellation.signal }).then(value => ({ value }), error => ({ error }));
            await arrival;
            // Let the client parse body headers before advancing its idle clock.
            await nextIoTurn();
            await nextIoTurn();
            httpClock.tick();
            httpClock.tick(301_000);
            await nextIoTurn();
            if (outcome === 'cancel') cancellation.abort();
            else nativeResponse!.end('completed');
            const settled = await result;
            if (outcome === 'cancel') {
                expect(settled).toMatchObject({ error: { name: 'AbortError' } });
            } else {
                expect(settled).toMatchObject({ value: { status: 200 } });
                if (!('value' in settled)) throw settled.error;
                expect(new TextDecoder().decode(settled.value.body)).toBe(phase === 'body' ? 'accepted:completed' : 'completed');
            }
            expect(requests).toBe(1);
        } finally {
            cancellation.abort();
            setGlobalDispatcher(previousDispatcher);
            await ambient.destroy();
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    it.each(['headers', 'body'] as const)('saves a prepared sandbox after 300 seconds waiting for command %s', async phase => {
        const name = 'happier-prepared-daemon';
        const guestHost = 'api-builder.sb.mtm.sh';
        const builder = { id: 'builder', name: name + '-builder', state: 'running', forEndUser: true,
            dataPlaneUrl: 'https://' + guestHost + '/v1', secret: 'sandbox-token' };
        const choices = { from: 'base', vcpu: 1, memoryMib: 1024, diskGib: 5 };
        const snapshot = { name, sourceSandboxId: builder.id, resources: { vcpu: 1, memoryMib: 1024, diskGib: 5 } };
        const command = JSON.stringify({ state: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false });
        const arrived = Promise.withResolvers<ServerResponse>();
        const server = createServer((request, response) => {
            request.resume();
            request.on('end', () => {
                if (phase === 'body') response.write(command.slice(0, 5));
                arrived.resolve(response);
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
        const native = await vi.importActual<typeof undici>('undici');
        let saved = false;
        let builderExists = false;
        vi.mocked(undici.fetch).mockImplementation(async (request, init) => {
            const url = new URL(String(request));
            if (url.hostname === guestHost) {
                expect(url.pathname).toBe('/v1/commands');
                const headers = new native.Headers(init?.headers);
                expect(headers.get('authorization')).toBeNull();
                expect(headers.get('x-maritime-token')).toBe('sandbox-token');
                const response = await native.fetch(`http://127.0.0.1:${address.port}${url.pathname}`, init);
                return new native.Response(response.body, { status: response.status, headers: response.headers });
            }
            expect(url.origin).toBe('https://api.maritime.sh');
            if (url.pathname === '/v1/sandboxes' && init?.method === 'POST') {
                builderExists = true;
                return native.Response.json(builder);
            }
            if (url.pathname.endsWith('/save')) { saved = true; return native.Response.json(snapshot); }
            if (init?.method === 'DELETE') {
                builderExists = false;
                return native.Response.json({ deleted: true });
            }
            if (saved && url.pathname.includes('/snapshots/')) return native.Response.json(snapshot);
            if (builderExists && url.pathname === '/v1/sandboxes/builder') return native.Response.json(builder);
            return native.Response.json({ code: 'sandbox_not_found' }, { status: 404 });
        });
        const service = createPluginHttpService({ adapter: createGlobalFetchRuntime() });
        const kit = await createPluginTestkit({ manifest: MARITIME.manifest, module: MARITIME, services: {
            connectedAccounts: {
                ...createUnavailablePluginServices().connectedAccounts,
                materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' } }),
            },
            http: createPluginHttpFixture(service),
        } });
        const pending = kit.invokeAction('prepare-build', { operationId: 'daemon', input: {
            launch: { provider: { pluginId: MARITIME.manifest.id, localId: 'maritime-sandbox' }, schemaVersion: 1, choices },
            cli: { identity: 'release:0.3', versionId: '0.3', binaryPath: '/opt/happier/cli/happier', installScript: 'printf install', files: [] },
            setupScript: 'printf setup',
        } }, { surface: 'plugin' });
        try {
            const response = await Promise.race([arrived.promise, pending]);
            expect(response).toBeInstanceOf(ServerResponse);
            if (!(response instanceof ServerResponse)) throw new Error('Preparation did not reach the guest command');
            expect(saved).toBe(false);
            await nextIoTurn();
            await nextIoTurn();
            httpClock.tick();
            httpClock.tick(301_000);
            await nextIoTurn();
            response.end(phase === 'body' ? command.slice(5) : command);
            await expect(pending).resolves.toMatchObject({ kind: 'ready' });
            expect(saved).toBe(true);
        } finally {
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
            await kit.dispose();
        }
    });

    it('delivers a plugin DELETE body through the real transport', async () => {
        const body = new TextEncoder().encode('{"members":["qa-user"]}');
        let receivedBody = '';
        const server = createServer(async (request, response) => {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            receivedBody = Buffer.concat(chunks).toString('utf8');
            response.end('ok');
        });
        servers.push(server);
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        if (!address || typeof address === 'string') throw new TypeError('Expected a TCP test listener');
        const response = await createGlobalFetchRuntime().request({
            url: `http://127.0.0.1:${address.port}/members`,
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body,
            redirect: 'error',
        });
        expect(response.status).toBe(200);
        expect(receivedBody).toBe(new TextDecoder().decode(body));
    });

    it('preserves a conditional 304 and its headers through the real transport without following or retrying', async () => {
        let requests = 0;
        const server = createServer((request, response) => {
            requests += 1;
            response.setHeader('etag', '"runs-v1"');
            response.setHeader('x-ratelimit-remaining', '4818');
            response.setHeader('x-ratelimit-reset', '1793011679');
            response.setHeader('x-ratelimit-resource', 'core');
            if (request.headers['if-none-match'] === '"runs-v1"') {
                response.writeHead(304).end();
            } else {
                response.end('{"workflow_runs":[]}');
            }
        });
        servers.push(server);
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        if (!address || typeof address === 'string') throw new TypeError('Expected a TCP test listener');
        const runtime = createGlobalFetchRuntime();
        const input = { url: `http://127.0.0.1:${address.port}/runs`, method: 'GET' as const, redirect: 'error' as const };
        const initial = await runtime.request(input);
        expect(initial.status).toBe(200);
        const conditional = await runtime.request({ ...input, headers: { 'If-None-Match': initial.headers.etag! } });
        expect(conditional.status).toBe(304);
        expect(conditional.headers).toMatchObject({ etag: '"runs-v1"', 'x-ratelimit-remaining': '4818',
            'x-ratelimit-reset': '1793011679', 'x-ratelimit-resource': 'core' });
        expect(conditional.body.byteLength).toBe(0);
        expect(requests).toBe(2);
    });

    it('passes manual redirect mode to the system boundary and exposes the 3xx response', async () => {
        const fetchMock = vi.fn(async () => new Response(null, {
            status: 302,
            headers: { location: 'https://next.example.test/result' },
        }));
        stubFetch(fetchMock);

        const response = await createGlobalFetchRuntime().request({
            url: 'https://api.example.test/start',
            redirect: 'manual',
        });

        expect(fetchMock).toHaveBeenCalledWith(
            'https://api.example.test/start',
            expect.objectContaining({ redirect: 'manual' }),
        );
        expect(response.status).toBe(302);
        expect(response.headers.location).toBe('https://next.example.test/result');
        expect(response.body.byteLength).toBe(0);
    });

    it('stops consuming an oversized streamed response before pulling another chunk', async () => {
        const body = createTrackedStream([
            new Uint8Array(STABLE_RESPONSE_BODY_CEILING_BYTES),
            new Uint8Array([1]),
            new Uint8Array([2]),
        ]);
        stubFetch(vi.fn(async () => new Response(body.body)));

        let error: unknown;
        try {
            await createGlobalFetchRuntime().request({
                url: 'https://api.example.test/oversized',
                redirect: 'error',
            });
        } catch (caught) {
            error = caught;
        }

        expect(error).toMatchObject({
            code: 'plugin_fetch_response_too_large',
        });

        expect(body.getPullCount()).toBe(2);
        expect(body.getCancellationReason()).toMatchObject({
            code: 'plugin_fetch_response_too_large',
        });
    });

    it('cancels a known oversized body before its first chunk is pulled', async () => {
        const body = createTrackedStream([new Uint8Array([1])]);
        stubFetch(vi.fn(async () => new Response(body.body, {
            headers: { 'content-length': String(STABLE_RESPONSE_BODY_CEILING_BYTES + 1) },
        })));

        let error: unknown;
        try {
            await createGlobalFetchRuntime().request({
                url: 'https://api.example.test/known-oversized',
                redirect: 'error',
            });
        } catch (caught) {
            error = caught;
        }

        expect(error).toMatchObject({
            code: 'plugin_fetch_response_too_large',
        });
        expect(body.getPullCount()).toBe(0);
        expect(body.getCancellationReason()).toMatchObject({
            code: 'plugin_fetch_response_too_large',
        });
    });

    it('returns a response exactly at the buffered ceiling when content length is absent', async () => {
        const expected = new Uint8Array(STABLE_RESPONSE_BODY_CEILING_BYTES);
        expected[0] = 1;
        expected[expected.byteLength - 1] = 2;
        stubFetch(vi.fn(async () => new Response(createTrackedStream([expected]).body)));

        const response = await createGlobalFetchRuntime().request({
            url: 'https://api.example.test/at-limit',
            redirect: 'error',
        });

        expect(response.body).toBeInstanceOf(Uint8Array);
        expect(response.body.byteLength).toBe(STABLE_RESPONSE_BODY_CEILING_BYTES);
        expect(response.body[0]).toBe(1);
        expect(response.body[response.body.byteLength - 1]).toBe(2);
    });

    it('propagates caller abort to an in-flight streamed response', async () => {
        const cancellation = new AbortController();
        let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
        let resolvePullStarted: (() => void) | undefined;
        const pullStarted = new Promise<void>((resolve) => {
            resolvePullStarted = resolve;
        });
        let receivedSignal: RequestInit['signal'];
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                streamController = controller;
            },
            pull() {
                resolvePullStarted?.();
                return new Promise<void>(() => undefined);
            },
        }, { highWaterMark: 0 });
        stubFetch(async (_url, init) => {
            receivedSignal = init?.signal;
            receivedSignal?.addEventListener('abort', () => {
                const error = new Error('request aborted');
                error.name = 'AbortError';
                streamController?.error(error);
            }, { once: true });
            return new Response(body);
        });

        const pending = createGlobalFetchRuntime().request({
            url: 'https://api.example.test/slow',
            redirect: 'error',
        }, { signal: cancellation.signal });
        await pullStarted;
        cancellation.abort();

        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(receivedSignal?.aborted).toBe(true);
    });
});
