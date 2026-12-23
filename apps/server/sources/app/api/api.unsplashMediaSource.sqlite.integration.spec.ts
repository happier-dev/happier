import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol/plugins/openableContent';

import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerApiRoutes } from './api';
import { createAuthenticatedTestApp } from './testkit/sqliteFastify';
import { enableApiRateLimits } from './utils/apiRateLimitPolicy';

const searchPath = '/v1/media-sources/unsplash/search';
const acquirePath = '/v1/media-sources/unsplash/acquire';
const feature = 'HAPPIER_FEATURE_HAPPIER_CLOUD_BUILT_IN_CONTENT_SERVICES__ENABLED';
const accessKey = 'HAPPIER_UNSPLASH_ACCESS_KEY';
let headers: Readonly<{ authorization: string }>;
let harness: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
const hotlink = 'https://images.unsplash.com/photo-example?ixid=provider-image';
const thumbnail = 'https://images.unsplash.com/photo-example?w=400&ixid=provider-image';
const downloadLocation = 'https://api.unsplash.com/photos/photo-id/download?ixid=provider-registration';
const photo = {
    id: 'photo-id', alt_description: 'Coastal rocks',
    urls: { small: thumbnail, regular: hotlink },
    links: { download_location: downloadLocation },
    user: { name: 'Sample Photographer', links: { html: 'https://unsplash.com/@photographer' } },
};
const credit = {
    text: 'Sample Photographer',
    url: 'https://unsplash.com/@photographer?utm_source=happier&utm_medium=referral',
    providerUrl: 'https://unsplash.com/?utm_source=happier&utm_medium=referral',
};

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-unsplash-api-', initAuth: true });
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    headers = { authorization: `Bearer ${token}` };
    app = createAuthenticatedTestApp({ authentication: 'real' });
    await enableApiRateLimits(app, process.env);
    registerApiRoutes(app);
    const control = await app.inject({ method: 'GET', url: '/v1/auth/ping', headers });
    expect(control.statusCode, control.body).toBe(200);
}, 120_000);

afterAll(async () => {
    await app?.close();
    await harness?.close();
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('authenticated Unsplash media source on the API app', () => {
    it('settles disabled or unconfigured Homes without contacting the provider', async () => {
        vi.stubEnv(feature, '0');
        vi.stubEnv(accessKey, 'fixture-provider-key');
        const provider = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected provider request'));

        const disabled = await app.inject({ method: 'GET', url: `${searchPath}?query=coast`, headers });
        expect(disabled.statusCode, disabled.body).toBe(404);
        expect(disabled.json()).toEqual({ error: 'unsplash_unavailable' });

        vi.stubEnv(feature, '1');
        vi.stubEnv(accessKey, undefined);
        const unconfigured = await app.inject({ method: 'POST', url: acquirePath, headers, payload: { photoId: 'photo-id' } });
        expect(unconfigured.statusCode, unconfigured.body).toBe(404);
        expect(unconfigured.json()).toEqual({ error: 'unsplash_unavailable' });
        expect(provider).not.toHaveBeenCalled();
    });

    it('uses the exact provider download registration before returning the hotlink, credit and offline copy', async () => {
        vi.stubEnv(feature, '1');
        vi.stubEnv(accessKey, 'fixture-provider-key');
        const calls: string[] = [];
        const image = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const request = new Request(input, init);
            const url = new URL(request.url);
            calls.push(url.href);
            expect(request.method).toBe('GET');
            expect(request.redirect).toBe('error');
            if (url.origin === 'https://api.unsplash.com') {
                expect(request.headers.get('authorization')).toBe('Client-ID fixture-provider-key');
            }
            if (url.pathname === '/search/photos') {
                expect(url.searchParams.get('query')).toBe('coast & cliffs');
                expect(url.searchParams.get('page')).toBe('2');
                expect(url.searchParams.get('content_filter')).toBe('high');
                return Response.json({ total_pages: 3, results: [photo] });
            }
            if (url.href === 'https://api.unsplash.com/photos/photo-id') return Response.json(photo);
            if (url.href === downloadLocation) return Response.json({ url: 'https://unsplash.com/example-download' });
            if (url.href === hotlink) {
                expect(request.headers.has('authorization')).toBe(false);
                return new Response(image, { headers: { 'content-type': 'image/jpeg' } });
            }
            throw new Error(`Unexpected external request to ${url.origin}${url.pathname}`);
        });

        const unauthorized = await app.inject({ method: 'GET', url: `${searchPath}?query=coast` });
        expect(unauthorized.statusCode).toBe(401);
        const search = await app.inject({ method: 'GET', url: `${searchPath}?query=coast%20%26%20cliffs&cursor=2`, headers });
        expect(search.statusCode, search.body).toBe(200);
        expect(search.json()).toEqual({
            items: [{ photoId: 'photo-id', label: 'Coastal rocks', previewUrl: thumbnail, credit }],
            nextCursor: '3',
        });
        const acquire = await app.inject({ method: 'POST', url: acquirePath, headers, payload: { photoId: 'photo-id' } });
        expect(acquire.statusCode, acquire.body).toBe(200);
        expect(acquire.json()).toEqual({
            photoId: 'photo-id', imageUrl: hotlink, credit, mimeType: 'image/jpeg',
            bytesBase64: Buffer.from(image).toString('base64'),
        });
        expect(calls.map(url => new URL(url).pathname)).toEqual([
            '/search/photos', '/photos/photo-id', '/photos/photo-id/download', '/photo-example',
        ]);
    });

    it('refuses mismatched registration URLs and failed registrations without delivering image bytes', async () => {
        vi.stubEnv(feature, '1');
        vi.stubEnv(accessKey, 'fixture-provider-key');
        const provider = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(Response.json({ ...photo, links: { download_location: 'https://outside.test/photos/photo-id/download' } }))
            .mockResolvedValueOnce(Response.json(photo))
            .mockResolvedValueOnce(new Response(null, { status: 503 }));

        for (const received of [1, 3]) {
            const response = await app.inject({ method: 'POST', url: acquirePath, headers, payload: { photoId: 'photo-id' } });
            expect(response.statusCode, response.body).toBe(502);
            expect(response.json()).toEqual({ error: 'unsplash_download_registration_failed' });
            expect(provider).toHaveBeenCalledTimes(received);
        }
    });

    it('preserves removed-photo and exhausted-provider responses', async () => {
        vi.stubEnv(feature, '1');
        vi.stubEnv(accessKey, 'fixture-provider-key');
        vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response(null, { status: 404 }))
            .mockResolvedValueOnce(new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }));

        const missing = await app.inject({ method: 'POST', url: acquirePath, headers, payload: { photoId: 'photo-id' } });
        expect(missing.statusCode, missing.body).toBe(404);
        expect(missing.json()).toEqual({ error: 'unsplash_not_found' });
        const exhausted = await app.inject({ method: 'GET', url: `${searchPath}?query=coast`, headers });
        expect(exhausted.statusCode, exhausted.body).toBe(429);
        expect(exhausted.json()).toEqual({ error: 'unsplash_rate_limited' });
    });

    it('applies the mounted-content byte ceiling to a streaming offline copy', async () => {
        vi.stubEnv(feature, '1');
        vi.stubEnv(accessKey, 'fixture-provider-key');
        const boundary = new Uint8Array(HARD_OPENABLE_CONTENT_MAX_BYTES_V1);
        boundary.set([0xff, 0xd8, 0xff], 0);
        const oversizedTail = Uint8Array.of(0xff);
        let cancelled = false;
        const request = () => app.inject({ method: 'POST', url: acquirePath, headers, payload: { photoId: 'photo-id' } });
        const provider = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(Response.json(photo))
            .mockResolvedValueOnce(Response.json({ url: 'https://unsplash.com/example-download' }))
            .mockResolvedValueOnce(new Response(boundary, { headers: { 'content-type': 'image/jpeg' } }))
            .mockResolvedValueOnce(Response.json(photo))
            .mockResolvedValueOnce(Response.json({ url: 'https://unsplash.com/example-download' }))
            .mockResolvedValueOnce(new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(boundary);
                    controller.enqueue(oversizedTail);
                },
                cancel() { cancelled = true; },
            }), { headers: { 'content-type': 'image/jpeg' } }));

        const within = await request();
        expect(within.statusCode).toBe(200);
        expect(Buffer.from(within.json<{ bytesBase64: string }>().bytesBase64, 'base64').length).toBe(boundary.length);
        const oversized = await request();
        expect(oversized.statusCode, oversized.body).toBe(502);
        expect(oversized.json()).toEqual({ error: 'unsplash_image_too_large' });
        expect(cancelled).toBe(true);
        expect(provider).toHaveBeenCalledTimes(6);
    });
});

describe('KLIPY Home credential on the authenticated media source API', () => {
    const key = 'HAPPIER_KLIPY_APP_KEY';
    const search = '/v1/media-sources/klipy/search';
    const acquire = '/v1/media-sources/klipy/acquire';
    const query = { kind: 'gif', query: 'Ship' };
    const thumbnailUrl = 'https://media.example/thumbnail.gif';
    const mediaUrl = 'https://media.example/full.gif';

    it('advertises only availability and returns links through the deployed key without fetching media bytes', async () => {
        vi.stubEnv(feature, '1');
        vi.stubEnv(key, 'fixture-klipy-key');
        const operations: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const request = new Request(input, init);
            const url = new URL(request.url);
            expect(url.origin).toBe('https://api.klipy.com');
            expect(request.redirect).toBe('error');
            expect(request.headers.get('authorization')).toBeNull();
            if (url.pathname === '/api/v1/fixture-klipy-key/gifs/search') {
                operations.push('search');
                expect(url.searchParams.get('q')).toBe('Ship');
                expect(url.searchParams.get('content_filter')).toBe('high');
            } else {
                expect(url.pathname).toBe('/api/v1/fixture-klipy-key/gifs/items');
                operations.push('items');
                expect(url.searchParams.get('slugs')).toBe('ship-it');
            }
            return Response.json({ result: true, data: { data: [{
                type: 'gif', slug: 'ship-it', title: 'Ship it', file: {
                    sm: { gif: { url: thumbnailUrl } }, md: { gif: { url: mediaUrl } },
                },
            }] } });
        });

        const features = await app.inject({ method: 'GET', url: '/v1/features' });
        expect(features.statusCode, features.body).toBe(200);
        expect(features.json().capabilities.mediaSources).toMatchObject({ klipyConfigured: true });
        expect(features.body).not.toContain('fixture-klipy-key');
        expect((await app.inject({ method: 'POST', url: search, payload: query })).statusCode).toBe(401);
        const found = await app.inject({ method: 'POST', url: search, headers, payload: query });
        expect(found.statusCode, found.body).toBe(200);
        expect(found.json()).toEqual({ kind: 'results', items: [{ itemRef: 'ship-it', label: 'Ship it', previewUrl: thumbnailUrl }] });
        const link = await app.inject({ method: 'POST', url: acquire, headers, payload: { itemRef: 'ship-it' } });
        expect(link.statusCode, link.body).toBe(200);
        expect(link.json()).toEqual({ kind: 'link', url: mediaUrl,
            rights: { label: 'KLIPY API Terms', termsUrl: 'https://klipy.com/support/api-terms' }, credit: { text: 'KLIPY' } });
        expect(operations).toEqual(['search', 'items']);
    });

    it('refuses disabled and unconfigured Homes without an external request', async () => {
        const provider = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected provider request'));
        vi.stubEnv(feature, '0');
        vi.stubEnv(key, 'fixture-klipy-key');
        const disabled = await app.inject({ method: 'POST', url: search, headers, payload: query });
        expect(disabled.statusCode, disabled.body).toBe(404);
        expect(disabled.json()).toEqual({ kind: 'refused', code: 'klipy_unavailable' });
        vi.stubEnv(feature, '1');
        vi.stubEnv(key, undefined);
        const unconfigured = await app.inject({ method: 'POST', url: acquire, headers, payload: { itemRef: 'ship-it' } });
        expect(unconfigured.statusCode, unconfigured.body).toBe(404);
        expect(unconfigured.json()).toEqual({ kind: 'refused', code: 'klipy_not_configured' });
        expect(provider).not.toHaveBeenCalled();
    });
});
