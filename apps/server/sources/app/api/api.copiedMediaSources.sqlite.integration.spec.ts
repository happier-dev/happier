import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerApiRoutes } from './api';
import { createAuthenticatedTestApp } from './testkit/sqliteFastify';
import { enableApiRateLimits } from './utils/apiRateLimitPolicy';

const feature = 'HAPPIER_FEATURE_HAPPIER_CLOUD_BUILT_IN_CONTENT_SERVICES__ENABLED';
let headers: Readonly<{ authorization: string }>;
let harness: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-copied-media-api-', initAuth: true });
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

it('searches and acquires Pexels photos with the Home key and retains the photographer credit', async () => {
    const searchPath = '/v1/media-sources/pexels/search';
    const acquirePath = '/v1/media-sources/pexels/acquire';
    const sourceUrl = 'https://www.pexels.com/photo/coast-123/';
    const previewUrl = 'https://images.pexels.com/photos/123/preview.jpeg';
    const imageUrl = 'https://images.pexels.com/photos/123/large.jpeg';
    const photo = { id: 123, url: sourceUrl, photographer: 'Sample Photographer', alt: 'Coast',
        src: { small: previewUrl, large: imageUrl } };
    const image = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    vi.stubEnv(feature, '1');
    vi.stubEnv('HAPPIER_PEXELS_ACCESS_KEY', 'fixture-pexels-key');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (url.origin === 'https://api.pexels.com') {
            expect(request.headers.get('authorization')).toBe('fixture-pexels-key');
            if (url.pathname === '/v1/search') {
                expect(url.searchParams.get('query')).toBe('coast & cliffs');
                return Response.json({ photos: [photo] });
            }
            if (url.pathname === '/v1/photos/123') return Response.json(photo);
        }
        if (url.href === imageUrl) {
            expect(request.headers.has('authorization')).toBe(false);
            return new Response(image, { headers: { 'content-type': 'image/jpeg' } });
        }
        throw new Error('Unexpected upstream request');
    });
    const unauthorized = await app.inject({ method: 'GET', url: `${searchPath}?query=coast` });
    expect(unauthorized.statusCode).toBe(401);
    const searched = await app.inject({ method: 'GET', url: `${searchPath}?query=coast%20%26%20cliffs`, headers });
    expect(searched.statusCode, searched.body).toBe(200);
    const credit = { text: 'Sample Photographer on Pexels', url: sourceUrl };
    expect(searched.json()).toMatchObject({ kind: 'results', items: [{ itemRef: '123', previewUrl, credit }] });
    const acquired = await app.inject({ method: 'POST', url: acquirePath, headers, payload: { itemRef: '123' } });
    expect(acquired.statusCode, acquired.body).toBe(200);
    expect(acquired.json()).toMatchObject({ kind: 'bytes', mediaType: 'image/jpeg', contentBase64: Buffer.from(image).toString('base64'), credit });
});

it('filters Pixabay vectors and copies authorized SVG bytes with credit after selection', async () => {
    const searchPath = '/v1/media-sources/pixabay/search';
    const acquirePath = '/v1/media-sources/pixabay/acquire';
    const sourceUrl = 'https://pixabay.com/vectors/compass-studio-741/';
    const previewUrl = 'https://cdn.pixabay.com/photo/compass_640.png';
    const vectorUrl = 'https://pixabay.com/get/compass.svg';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0L24 24"/></svg>';
    const hit = { id: 741, type: 'vector', pageURL: sourceUrl, tags: 'compass, studio', user: 'Sample Artist',
        previewURL: previewUrl, largeImageURL: 'https://pixabay.com/get/compass_1280.png', vectorURL: vectorUrl };
    vi.stubEnv(feature, '1');
    vi.stubEnv('HAPPIER_PIXABAY_ACCESS_KEY', 'fixture-pixabay-key');
    const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (url.origin === 'https://pixabay.com' && url.pathname === '/api/') {
            expect(url.searchParams.get('key')).toBe('fixture-pixabay-key');
            if (url.searchParams.get('id') !== '741') {
                expect(url.searchParams.get('q')).toBe('compass');
                expect(url.searchParams.get('image_type')).toBe('vector');
            }
            return Response.json({ totalHits: 1, hits: [hit] });
        }
        if (url.href === vectorUrl) return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } });
        throw new Error('Unexpected upstream request');
    });
    const options = { method: 'GET' as const, url: `${searchPath}?query=compass&collection=vector`, headers };
    const searched = await app.inject(options);
    expect(searched.statusCode, searched.body).toBe(200);
    const credit = { text: 'Sample Artist on Pixabay', url: sourceUrl };
    expect(searched.json()).toMatchObject({ kind: 'results', items: [{ itemRef: '741', previewUrl, credit, collection: 'vector' }] });
    const repeated = await app.inject(options);
    expect(repeated.statusCode, repeated.body).toBe(200);
    expect(provider).toHaveBeenCalledTimes(1);
    const acquired = await app.inject({ method: 'POST', url: acquirePath, headers, payload: { itemRef: '741' } });
    expect(acquired.statusCode, acquired.body).toBe(200);
    expect(acquired.json()).toMatchObject({ kind: 'bytes', mediaType: 'image/svg+xml', contentBase64: Buffer.from(svg).toString('base64'), credit });
    vi.stubEnv(feature, '0');
    expect((await app.inject(options)).statusCode).toBe(404);
    expect(provider).toHaveBeenCalledTimes(3);
});
