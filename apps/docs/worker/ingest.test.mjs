import assert from 'node:assert/strict';
import test from 'node:test';

import worker from './index.ts';

const env = { ASSETS: { fetch: async () => new Response('asset fallback', { status: 404 }) } };

for (const { path, target, request } of [
    {
        path: '/ingest/e/',
        target: 'https://eu.i.posthog.com/e/',
        request: { method: 'POST', body: 'test event' },
    },
    {
        path: '/ingest/static/array.js',
        target: 'https://eu-assets.i.posthog.com/static/array.js',
        request: { method: 'GET' },
    },
    {
        path: '/ingest//other.example/page?v=1',
        target: 'https://eu.i.posthog.com//other.example/page?v=1',
        request: { method: 'GET' },
    },
    {
        path: '/ingest/\\other.example/page?v=1',
        target: 'https://eu.i.posthog.com//other.example/page?v=1',
        request: { method: 'GET' },
    },
]) {
    test(`forwards ${path} to PostHog without visitor credentials`, async (t) => {
        const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));

        const response = await worker.fetch(new Request(`https://docs.happier.dev${path}`, {
            ...request,
            headers: {
                Cookie: 'session=private',
                Authorization: 'Bearer private',
                'CF-Connecting-IP': '192.0.2.1',
            },
        }), env);

        assert.equal(response.status, 200);
        const [input, init] = upstream.mock.calls[0].arguments;
        const outbound = new Request(input, init);
        assert.equal(outbound.url, target);
        assert.equal(outbound.method, request.method);
        assert.equal(outbound.headers.get('CF-Connecting-IP'), '192.0.2.1');
        assert.deepEqual({
            cookie: outbound.headers.has('Cookie'),
            authorization: outbound.headers.has('Authorization'),
        }, { cookie: false, authorization: false });
    });
}
