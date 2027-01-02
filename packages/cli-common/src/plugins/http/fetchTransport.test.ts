import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFetchPluginHttpRuntime } from './fetchTransport.js';
import { createPluginHttpService } from './service.js';
import { PluginError } from '../errors.js';

const servers: Server[] = [];
afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
    })));
});

async function listen(handler: RequestListener) {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    return `http://127.0.0.1:${address.port}`;
}

describe.each(['request', 'requestStream'] as const)('%s Fetch acknowledgement', operation => {
    it.each(['disconnect', 'cancel'] as const)('keeps an accepted request uncertain after %s', async failure => {
        const cancellation = new AbortController();
        let accepted = false;
        const origin = await listen((request, _response) => {
            accepted = true;
            if (failure === 'cancel') cancellation.abort();
            else request.socket.destroy();
        });
        const runtime = createFetchPluginHttpRuntime(globalThis.fetch);
        if (!runtime.requestStream) throw new Error('Fetch runtime must implement streaming');
        const request = { url: origin, redirect: 'error' } as const;
        const options = { signal: cancellation.signal };
        const pending = operation === 'request'
            ? runtime.request({ ...request, method: 'POST' }, options)
            : runtime.requestStream({ ...request, method: 'GET' }, options);
        await expect(pending).rejects.toMatchObject({ code: 'outcome_unknown', data: {
                failureCause: { phase: 'plugin.http.execute' },
            } });
        expect(accepted).toBe(true);
    });

    it('preserves pre-dispatch cancellation and known transport refusals', async () => {
        const cancellation = new AbortController();
        cancellation.abort();
        let attempted = false;
        const refusal = new PluginError({ code: 'plugin_fetch_redirect_refused' });
        const runtime = createFetchPluginHttpRuntime(async () => { attempted = true; throw refusal; });
        const send = runtime[operation];
        if (!send) throw new Error('Fetch runtime must implement streaming');
        await expect(send({ url: 'https://fixture.example.test', redirect: 'error' },
            { signal: cancellation.signal })).rejects.toBe(cancellation.signal.reason);
        expect(attempted).toBe(false);
        await expect(send({ url: 'https://fixture.example.test', redirect: 'error' })).rejects.toBe(refusal);
    });
});

describe('Fetch Action outcome', () => {
    it.each(['disconnect', 'cancel'] as const)('keeps a write outcome uncertain when its confirmation GET fails by %s', async failure => {
        const cancellation = new AbortController();
        const methods: (string | undefined)[] = [];
        const origin = await listen((request, response) => {
            methods.push(request.method);
            if (request.method === 'POST') {
                response.writeHead(201);
                response.end('created');
            } else if (failure === 'cancel') {
                cancellation.abort();
            } else {
                request.socket.destroy();
            }
        });
        const runtime = createFetchPluginHttpRuntime(globalThis.fetch);
        const created = await runtime.request({ url: origin, method: 'POST', redirect: 'error' });
        expect(created.status).toBe(201);
        await expect(runtime.request({ url: origin, method: 'GET', redirect: 'error' }, { signal: cancellation.signal }))
            .rejects.toMatchObject({ code: 'outcome_unknown', data: { failureCause: { phase: 'plugin.http.execute' } } });
        expect(methods).toEqual(['POST', 'GET']);
    });

    it.each(['GET', 'POST'] as const)('reports a lost %s from an admitted read Action as a connection failure', async method => {
        const origin = await listen(request => request.socket.destroy());
        const runtime = createFetchPluginHttpRuntime(globalThis.fetch, 'read');
        await expect(runtime.request({ url: origin, method, redirect: 'error' })).rejects.toMatchObject({
            code: 'unreachable', retryable: true, data: { failureCause: { phase: 'plugin.http.execute' } },
        });
    });

    it('reports cancellation during an admitted read Action', async () => {
        const cancellation = new AbortController();
        const origin = await listen(() => cancellation.abort());
        const runtime = createFetchPluginHttpRuntime(globalThis.fetch, 'read');
        await expect(runtime.request({ url: origin, method: 'GET', redirect: 'error' }, { signal: cancellation.signal }))
            .rejects.toMatchObject({ code: 'plugin_action_aborted' });
    });
});

describe.each(['request', 'requestStream'] as const)('%s Fetch response', operation => {
    it.each([undefined, 'read'] as const)('reports an interrupted response body for Action class %s', async actionClass => {
        const origin = await listen((_request, response) => {
            response.writeHead(200, { 'content-length': '20' });
            response.write('partial');
        });
        const runtime = createFetchPluginHttpRuntime(async (input, init) => {
            const response = await globalThis.fetch(input, init);
            // Close the socket after Fetch has returned the response headers.
            servers.at(-1)!.closeAllConnections();
            return response;
        }, actionClass);
        const read = async () => {
            if (operation === 'request') return runtime.request({ url: origin, redirect: 'error' });
            const response = await runtime.requestStream({ url: origin, redirect: 'error' });
            for await (const _chunk of response.chunks) { /* Read to EOF. */ }
        };
        if (actionClass === 'read') {
            await expect(read()).rejects.toMatchObject({
                code: 'unreachable', retryable: true, data: { failureCause: { phase: 'plugin.http.execute' } },
            });
        } else {
            await expect(read()).rejects.toMatchObject({ name: 'TypeError', message: 'terminated' });
        }
    });
});

it.each(['runtime', 'service'] as const)('preserves a completed portable native response after final-read cancellation (%s)', async owner => {
    const expected = new TextEncoder().encode('{"resourceId":"created-portable-resource"}');
    let requests = 0;
    const origin = await listen((_request, response) => {
        requests += 1;
        response.writeHead(201, { 'content-type': 'application/json', 'x-native-ack': 'created' });
        response.end(expected);
    });
    const cancellation = new AbortController();
    let completelyRead = false;
    // Observe actual platform Fetch IO and cancel only after its real body reaches EOF.
    const fetchAtEof: typeof fetch = async (input, init) => {
        const response = await globalThis.fetch(input, init);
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
    };
    const runtime = createFetchPluginHttpRuntime(fetchAtEof);
    const service = owner === 'runtime' ? runtime : createPluginHttpService({ adapter: runtime });
    const response = await service.request({ url: origin + '/native/create', method: 'POST', redirect: 'error' },
        { signal: cancellation.signal });
    expect(completelyRead).toBe(true);
    expect(cancellation.signal.aborted).toBe(true);
    expect(response).toMatchObject({ status: 201, headers: { 'x-native-ack': 'created' } });
    expect(response.body).toEqual(expected);
    expect(requests).toBe(1);
});

it.each([403, 200])('preserves the acknowledged stream result for status %s when cancellation fails', async status => {
    const cleanupFailure = new Error('private response detail');
    const row = new TextEncoder().encode('{"message":"first log row"}\n');
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            if (status === 403) controller.error(cleanupFailure);
            else controller.enqueue(row);
        },
        cancel() { throw cleanupFailure; },
    });
    const runtime = createFetchPluginHttpRuntime(async () => new Response(body, { status }));
    const service = createPluginHttpService({ adapter: runtime });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const response = await service.requestStream({ url: 'https://fixture.example.test', redirect: 'error' });
        async function readResult() {
            if (response.status === 403) {
                await response.dispose();
                return { status: response.status };
            }
            for await (const chunk of response.chunks) return { status: response.status, chunk };
            throw new Error('Missing first log row');
        }
        await expect(readResult()).resolves.toEqual(status === 403 ? { status } : { status, chunk: row });
        expect(body.locked).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warn.mock.calls)).not.toContain(cleanupFailure.message);
    } finally { warn.mockRestore(); }
});

it('preserves status when discarding an errored finite response body', async () => {
    const body = new ReadableStream({
        start(controller) { controller.error(new Error('private response detail')); },
    });
    const runtime = createFetchPluginHttpRuntime(async () => new Response(body, { status: 403 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const response = await runtime.request({ url: 'https://fixture.example.test', redirect: 'error', responseBody: 'discard' });
        expect(response).toMatchObject({ status: 403, body: new Uint8Array() });
        expect(warn).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
});

// Only the Fetch platform boundary is substituted: browsers hide manual redirect
// responses. HTTP admission, redirect policy, transport and real HTTP stay intact.
const browserFetch: typeof fetch = async (input, init) => {
    const response = await globalThis.fetch(input, init);
    if (init?.redirect !== 'manual' || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    return Object.defineProperties(new Response(null), {
        status: { value: 0 }, type: { value: 'opaqueredirect' }, url: { value: '' },
    });
};

describe.each([['Node', globalThis.fetch], ['browser', browserFetch]] as const)('%s Fetch redirects', (_name, fetch) => {
    it.each(['request', 'requestStream'] as const)('reads the final diff and strips Authorization only on cross-origin hops (%s)', async method => {
        const hops: Array<{ path: string; headerNames: string[] }> = [];
        const receive: RequestListener = (request, response) => {
            hops.push({ path: request.url!, headerNames: Object.keys(request.headers) });
            response.end('diff --git a/a.ts b/a.ts\n-old\n+new\n');
        };
        const target = await listen(receive);
        const origin = await listen((request, response) => {
            if (request.url === '/diff') return receive(request, response);
            response.writeHead(302, { location: request.url === '/same' ? '/diff' : `${target}/diff` });
            response.end();
        });
        const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(fetch) });
        for (const path of ['/same', '/cross']) {
            const result = await http[method]({ url: `${origin}${path}`, redirect: 'follow',
                headers: { Authorization: 'synthetic-fixture-authorization' } });
            const bytes = 'body' in result ? result.body : await (async () => {
                const chunks: Uint8Array[] = [];
                for await (const chunk of result.chunks) chunks.push(chunk);
                return Buffer.concat(chunks);
            })();
            expect(result.status).toBe(200);
            expect(new TextDecoder().decode(bytes)).toContain('diff --git');
            expect(hops.at(-1)?.headerNames.includes('authorization')).toBe(path === '/same');
        }
    });
});

// expo/fetch on Android (NativeResponse.kt) reports `redirected = response.isRedirect` for an answer it did not follow.
const androidFetch: typeof fetch = async (input, init) => {
    const response = await globalThis.fetch(input, init);
    const isRedirect = [300, 301, 302, 303, 307, 308].includes(response.status) && response.headers.has('location');
    return Object.defineProperty(response, 'redirected', { value: isRedirect });
};

it.each(['request', 'requestStream'] as const)('hands a manual redirect answer over on Android without following it (%s)', async method => {
    let followed = false;
    const target = await listen((_request, response) => { followed = true; response.end(); });
    const origin = await listen((_request, response) => {
        response.writeHead(302, { location: `${target}/log.txt` });
        response.end();
    });
    const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(androidFetch) });
    await expect(http[method]({ url: origin, redirect: 'manual' }))
        .resolves.toMatchObject({ status: 302, headers: { location: `${target}/log.txt` } });
    expect(followed).toBe(false);
});

it.each(['request', 'requestStream'] as const)('refuses an answer that a transport reached by following a manual redirect (%s)', async method => {
    const target = await listen((_request, response) => { response.end('followed'); });
    const origin = await listen((_request, response) => {
        response.writeHead(302, { location: target });
        response.end();
    });
    const followingFetch: typeof fetch = (input, init) => globalThis.fetch(input, { ...init, redirect: 'follow' });
    const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(followingFetch) });
    await expect(http[method]({ url: origin, redirect: 'manual' })).rejects.toMatchObject({ code: 'plugin_fetch_redirect_refused' });
});

it.each(['request', 'requestStream'] as const)('observes the second removal within the browser cache lifetime (%s)', async method => {
    // GitHub's observed private max-age=60 lets a browser retain /pulls/54
    // across mutations at the distinct /issues/54/assignees endpoint.
    const maxAgeSeconds = 60;
    let nowMs = 0;
    let assignees: string[] = [];
    let revision = 0;
    let networkReads = 0;
    const origin = await listen((request, response) => {
        if (request.url === '/issues/54/assignees') {
            assignees = request.method === 'POST' ? ['leeroybrun'] : [];
            revision += 1;
            response.end('{}');
            return;
        }
        networkReads += 1;
        const etag = `"${revision}"`;
        response.setHeader('cache-control', `private, max-age=${maxAgeSeconds}, s-maxage=${maxAgeSeconds}`);
        response.setHeader('etag', etag);
        if (request.headers['if-none-match'] === etag) {
            response.writeHead(304);
            response.end();
            return;
        }
        response.end(JSON.stringify({ assignees }));
    });
    // Only Fetch's HTTP cache is substituted; the HTTP owner and network are real.
    const cache = new Map<string, { body: string; headers: Headers; expiresAtMs: number }>();
    const cachedBrowserFetch: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== 'GET') return globalThis.fetch(request);
        const cached = request.cache === 'no-store' ? undefined : cache.get(request.url);
        if (cached && request.cache === 'default' && nowMs < cached.expiresAtMs) {
            return new Response(cached.body, { headers: cached.headers });
        }
        if (cached && request.cache !== 'reload') {
            request.headers.set('if-none-match', cached.headers.get('etag')!);
        }
        const response = await globalThis.fetch(request);
        const body = response.status === 304 && cached ? cached.body : await response.text();
        if (request.cache !== 'no-store') {
            cache.set(request.url, { body, headers: response.headers,
                expiresAtMs: nowMs + Number(/max-age=(\d+)/.exec(response.headers.get('cache-control')!)![1]) * 1_000 });
        }
        return new Response(body, { headers: response.headers });
    };
    const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(cachedBrowserFetch) });
    const readAssignees = async () => {
        const response = await http[method]({ url: `${origin}/pulls/54`, redirect: 'error' });
        const chunks: Uint8Array[] = [];
        if ('body' in response) chunks.push(response.body);
        else for await (const chunk of response.chunks) chunks.push(chunk);
        return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))).assignees;
    };
    for (const [index, mutation] of (['POST', 'DELETE', 'POST', 'DELETE'] as const).entries()) {
        if (index > 0) nowMs += index === 3 ? 1 : maxAgeSeconds * 1_000 + 1;
        await http.request({ url: `${origin}/issues/54/assignees`, method: mutation, redirect: 'error' });
        expect(await readAssignees(), `membership after mutation ${index + 1}`).toEqual(mutation === 'POST' ? ['leeroybrun'] : []);
    }
    expect(await readAssignees()).toEqual([]);
    expect(networkReads).toBe(5);
});

it('keeps custom secret headers and secret bodies on the inspected-hop path', async () => {
    const destinationHeaders: string[][] = [];
    const target = await listen((request, response) => {
        destinationHeaders.push(Object.keys(request.headers));
        response.end('ok');
    });
    const origin = await listen((_request, response) => {
        response.writeHead(307, { location: `${target}/target` });
        response.end();
    });
    for (const policy of [
        { readPrivateCredentialHeaderNames: () => new Set(['x-api-key']) },
        { containsRegisteredSecret: (value: string) => value.includes('synthetic-secret') },
    ]) {
        const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(globalThis.fetch), ...policy });
        await expect(http.request({ url: origin, redirect: 'follow', headers: { 'x-api-key': 'synthetic-secret' } }))
            .resolves.toMatchObject({ status: 200 });
        expect(destinationHeaders.at(-1)).not.toContain('x-api-key');
    }
    const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(globalThis.fetch),
        containsRegisteredSecret: value => value.includes('synthetic-secret') });
    await expect(http.request({ url: origin, method: 'POST', redirect: 'follow',
        body: new TextEncoder().encode('synthetic-secret') }))
        .rejects.toMatchObject({ code: 'credential_request_redirect_refused' });
    expect(destinationHeaders).toHaveLength(2);
});
