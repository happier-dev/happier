import { afterEach, expect, it, vi } from 'vitest';

import worker from './index';

const env = { ASSETS: { fetch: async () => new Response('asset fallback', { status: 404 }) } };

afterEach(() => vi.unstubAllGlobals());

it.each([
    ['/ingest/e/', 'https://eu.i.posthog.com/e/'],
    ['/ingest/static/array.js', 'https://eu-assets.i.posthog.com/static/array.js'],
    ['/ingest//other.example/page?v=1', 'https://eu.i.posthog.com//other.example/page?v=1'],
    ['/ingest/\\other.example/page?v=1', 'https://eu.i.posthog.com//other.example/page?v=1'],
])('forwards %s to PostHog without visitor credentials', async (path, target) => {
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', upstream);

    const response = await worker.fetch(new Request(`https://happier.dev${path}`, {
        headers: {
            Cookie: '__Host-alpha-discord=private; other=private',
            Authorization: 'Bearer private',
            'CF-Connecting-IP': '192.0.2.1',
        },
    }), env);

    expect(response.status).toBe(200);
    const [input, init] = upstream.mock.calls[0]!;
    const outbound = new Request(input, init);
    expect(outbound.url).toBe(target);
    expect(outbound.headers.get('CF-Connecting-IP')).toBe('192.0.2.1');
    expect({
        cookie: outbound.headers.has('Cookie'),
        authorization: outbound.headers.has('Authorization'),
    }).toEqual({ cookie: false, authorization: false });
});
