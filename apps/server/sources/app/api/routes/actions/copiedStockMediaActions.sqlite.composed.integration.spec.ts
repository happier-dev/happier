import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { COPIED_STOCK_MEDIA_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { registerCopiedStockMediaRoutes } from '@/app/api/routes/mediaSources/registerCopiedStockMediaRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const feature = 'HAPPIER_FEATURE_HAPPIER_CLOUD_BUILT_IN_CONTENT_SERVICES__ENABLED';
const { search: pexelsSearch, acquire: pexelsAcquire } = COPIED_STOCK_MEDIA_ACTION_IDS_V1.pexels;
const { search: pixabaySearch, acquire: pixabayAcquire } = COPIED_STOCK_MEDIA_ACTION_IDS_V1.pixabay;
const authorization = (token: string) => ({ authorization: `Bearer ${token}` });
let harness: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let person: ReturnType<typeof authorization>;
let requester: ReturnType<typeof authorization>;
let requesterAccountId: string;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-stock-actions-', initAuth: true });
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const otherAccount = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    requesterAccountId = otherAccount.id;
    person = authorization(await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' }));
    requester = authorization(await createAccountTokenForTests(requesterAccountId, { kind: 'terminal', authority: 'account_automation' }));
    app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app);
    registerRemoteMcpRoutes(app);
    registerCopiedStockMediaRoutes(app);
    await app.ready();
}, 120_000);

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

afterAll(async () => {
    await app?.close();
    await harness?.close();
});

function sendAction(actionId: string, input: object, headers = person) {
    return app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers,
        payload: { v: 1, requestId: randomUUID(), input } });
}

async function external(actionId: string, input: object, headers = person) {
    const response = await sendAction(actionId, input, headers);
    expect(response.statusCode, response.body).toBe(200);
    return response.json().execution;
}

async function mcp(name: string, input: object, headers = requester) {
    const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers, payload: {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input },
    } }));
    expect(response.statusCode, response.body).toBe(200);
    const frame = readRemoteMcpTestResponse(response) as { result: { content: { text: string }[] } };
    return JSON.parse(frame.result.content[0].text);
}

async function issuePixabayAcquireGrant() {
    const token = await auth.createApiToken({ accountId: requesterAccountId, tokenId: randomUUID(),
        label: plainPrivateLabel('Stock media'), grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [pixabayAcquire] } } });
    return authorization(token.token);
}

it('returns the native copied-stock results across Action HTTP and MCP', async () => {
    vi.stubEnv(feature, '1');
    vi.stubEnv('HAPPIER_PEXELS_ACCESS_KEY', 'catalog-pexels-fixture');
    vi.stubEnv('HAPPIER_PIXABAY_ACCESS_KEY', 'catalog-pixabay-fixture');
    const imageUrl = 'https://images.pexels.com/photos/12/large.jpg';
    const photo = { id: 12, photographer: 'Fixture Photographer', alt: 'Forest',
        url: 'https://www.pexels.com/photo/forest-12/', src: { small: imageUrl, large: imageUrl } };
    const vectorUrl = 'https://pixabay.com/get/stock-action-fixture.svg';
    const vector = { id: 34, user: 'Fixture Illustrator', tags: 'tree', type: 'vector',
        pageURL: 'https://pixabay.com/vectors/tree-34/', vectorURL: vectorUrl,
        // The addresses Pixabay's API documents: only the small preview is on its CDN.
        previewURL: 'https://cdn.pixabay.com/photo/2027/01/01/tree-34_150.png',
        webformatURL: 'https://pixabay.com/get/tree_640.png', largeImageURL: 'https://pixabay.com/get/tree_1280.png' };
    const illustration = { ...vector, id: 35, type: 'illustration', vectorURL: undefined };
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (url.origin === 'https://api.pexels.com') {
            expect(request.headers.get('authorization')).toBe('catalog-pexels-fixture');
            if (url.pathname === '/v1/search') {
                expect(url.searchParams.get('query')).toBe('trees & forests');
                expect(url.searchParams.get('page')).toBe('2');
                return Response.json({ photos: [photo] });
            }
            if (url.pathname === '/v1/photos/12') return Response.json(photo);
        }
        if (url.origin === 'https://pixabay.com' && url.pathname === '/api/') {
            expect(url.searchParams.get('key')).toBe('catalog-pixabay-fixture');
            if (!url.searchParams.has('id')) {
                expect(url.searchParams.get('q')).toBe('tree');
                expect(url.searchParams.get('image_type')).toBe('vector');
            }
            return Response.json({ hits: [url.searchParams.get('id') === '35' ? illustration : vector], totalHits: 1 });
        }
        if (url.href === imageUrl || url.href === illustration.largeImageURL) {
            expect(request.headers.has('authorization')).toBe(false);
            return new Response(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), { headers: { 'content-type': 'image/jpeg' } });
        }
        if (url.href === vectorUrl) return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } });
        throw new Error('Unexpected upstream request');
    });

    for (const [id, input, url, expected] of [
        [pexelsSearch, { query: 'trees & forests', cursor: '2' }, '/v1/media-sources/pexels/search?query=trees+%26+forests&cursor=2',
            { kind: 'results', items: [{ itemRef: '12', credit: { text: 'Fixture Photographer on Pexels' } }] }],
        [pixabaySearch, { query: 'tree', collection: 'vector' }, '/v1/media-sources/pixabay/search?query=tree&collection=vector',
            { kind: 'results', items: [{ itemRef: '34', collection: 'vector', previewUrl: vector.previewURL, credit: { text: 'Fixture Illustrator on Pixabay' } }] }],
        [pexelsAcquire, { itemRef: '12' }, '/v1/media-sources/pexels/acquire',
            { kind: 'bytes', mediaType: 'image/jpeg', contentBase64: '/9j/2Q==', credit: { url: photo.url } }],
        [pixabayAcquire, { itemRef: '34' }, '/v1/media-sources/pixabay/acquire',
            { kind: 'bytes', mediaType: 'image/svg+xml', contentBase64: Buffer.from(svg).toString('base64'), credit: { url: vector.pageURL } }],
        [pixabayAcquire, { itemRef: '35' }, '/v1/media-sources/pixabay/acquire',
            { kind: 'bytes', mediaType: 'image/jpeg', contentBase64: '/9j/2Q==', credit: { url: vector.pageURL } }],
    ] as const) {
        const isSearch = 'query' in input;
        const native = await app.inject({ method: isSearch ? 'GET' : 'POST', url, headers: person,
            ...(isSearch ? {} : { payload: input }) });
        expect(native.statusCode, native.body).toBe(200);
        expect(native.json()).toMatchObject(expected);
        expect(await external(id, input)).toMatchObject({ ok: true, result: native.json() });
        expect(await mcp(id.replaceAll('.', '_'), input)).toEqual(native.json());
    }
    const grant = await issuePixabayAcquireGrant();
    const acquired = { kind: 'bytes', credit: { url: vector.pageURL } };
    expect(await external(pixabayAcquire, { itemRef: '34' }, grant)).toMatchObject({ ok: true, result: acquired });
    expect(await mcp('media_pixabay_acquire', { itemRef: '34' }, grant)).toMatchObject(acquired);
    const scopeDenied = await sendAction(pexelsAcquire, { itemRef: '12' }, grant);
    expect(scopeDenied.statusCode, scopeDenied.body).toBe(403);
    expect(scopeDenied.json()).toMatchObject({ error: 'credential_scope_denied' });

    vi.stubEnv(feature, '0');
    upstream.mockClear();
    const input = { query: 'trees & forests' };
    expect(await external(pexelsSearch, input)).toMatchObject({ ok: false, errorCode: 'pexels_unavailable' });
    expect(await mcp('media_pexels_search', input)).toMatchObject({ errorCode: 'pexels_unavailable' });
    expect(upstream).not.toHaveBeenCalled();
});

it('preserves the missing-key refusal and refuses exact-grant API tokens at the provider boundary', async () => {
    vi.stubEnv(feature, '1');
    vi.stubEnv('HAPPIER_PIXABAY_ACCESS_KEY', undefined);
    const input = { itemRef: '34' };
    expect(await external(pixabayAcquire, input)).toMatchObject({ ok: false, errorCode: 'pixabay_not_configured' });
    expect(await mcp('media_pixabay_acquire', input)).toMatchObject({ errorCode: 'pixabay_not_configured' });

    const denied = await app.inject({ method: 'POST', url: '/v1/media-sources/pixabay/acquire',
        headers: await issuePixabayAcquireGrant(), payload: input });
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json()).toEqual({ error: 'present_user_required' });
});
