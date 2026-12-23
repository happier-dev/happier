import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { registerUnsplashMediaSourceRoutes } from '@/app/api/routes/mediaSources/registerUnsplashMediaSourceRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

import { registerExternalActionRoutes } from './registerExternalActionRoutes';

const feature = 'HAPPIER_FEATURE_HAPPIER_CLOUD_BUILT_IN_CONTENT_SERVICES__ENABLED';
const searchId = 'media.unsplash.search';
const acquireId = 'media.unsplash.acquire';
const searchPath = '/v1/media-sources/unsplash/search';
const acquirePath = '/v1/media-sources/unsplash/acquire';
const authorization = (token: string) => ({ authorization: `Bearer ${token}` });
let harness: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let person: ReturnType<typeof authorization>;
let requester: ReturnType<typeof authorization>;
let requesterAccountId: string;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-unsplash-actions-', initAuth: true });
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    requesterAccountId = owner.id;
    person = authorization(await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' }));
    requester = authorization(await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation' }));
    app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app);
    registerRemoteMcpRoutes(app);
    registerUnsplashMediaSourceRoutes(app);
    await app.ready();
}, 120_000);

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
afterAll(async () => { await app?.close(); await harness?.close(); });

async function external(actionId: string, input: object, headers = requester) {
    const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers,
        payload: { v: 1, requestId: randomUUID(), input } });
    expect(response.statusCode, response.body).toBe(200);
    return ExternalActionResponseEnvelopeV1Schema.parse(response.json()).execution;
}

async function mcp(actionId: string, input: object, headers = requester) {
    const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers, payload: {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
            name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input },
        },
    } }));
    expect(response.statusCode, response.body).toBe(200);
    const frame = readRemoteMcpTestResponse(response) as { result: { content: { text: string }[] } };
    return JSON.parse(frame.result.content[0].text);
}

it('preserves linked Unsplash registration, attribution and offline bytes through admitted HTTP and MCP', async () => {
    vi.stubEnv(feature, '1');
    vi.stubEnv('HAPPIER_UNSPLASH_ACCESS_KEY', 'unsplash-action-fixture');
    const imageUrl = 'https://images.unsplash.com/photo-forest?ixid=exact';
    const download = 'https://api.unsplash.com/photos/forest/download?ixid=registration';
    const photo = { id: 'forest', alt_description: 'Forest', urls: { small: imageUrl, regular: imageUrl },
        links: { download_location: download }, user: { name: 'Photographer', links: { html: 'https://unsplash.com/@photographer' } } };
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        calls.push(url.pathname);
        if (url.origin === 'https://api.unsplash.com') {
            expect(request.headers.get('authorization')).toBe('Client-ID unsplash-action-fixture');
            if (url.pathname === '/search/photos') return Response.json({ total_pages: 1, results: [photo] });
            if (url.pathname === '/photos/forest') return Response.json(photo);
            if (url.href === download) return Response.json({ url: 'https://unsplash.com/download' });
        }
        if (url.href === imageUrl) {
            expect(request.headers.has('authorization')).toBe(false);
            return new Response(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), { headers: { 'content-type': 'image/jpeg' } });
        }
        throw new Error('Unexpected Unsplash boundary request');
    });
    const native = await app.inject({ method: 'GET', url: `${searchPath}?query=forest`, headers: person });
    expect(native.statusCode, native.body).toBe(200);
    expect(native.json()).toMatchObject({ items: [{ photoId: 'forest' }] });
    expect(await external(searchId, { query: 'forest' })).toEqual({ ok: true, result: native.json() });
    expect(await mcp(searchId, { query: 'forest' })).toEqual(native.json());

    const token = await auth.createApiToken({ accountId: requesterAccountId, tokenId: randomUUID(), label: plainPrivateLabel('Unsplash'),
        grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [acquireId] } } });
    const granted = authorization(token.token);
    const expected = { photoId: 'forest', imageUrl, mimeType: 'image/jpeg', bytesBase64: '/9j/2Q==',
        credit: { text: 'Photographer', url: 'https://unsplash.com/@photographer?utm_source=happier&utm_medium=referral',
            providerUrl: 'https://unsplash.com/?utm_source=happier&utm_medium=referral' } };
    for (const invoke of [() => external(acquireId, { photoId: 'forest' }, granted).then(row => {
        if (!row.ok) throw new Error(row.errorCode);
        return row.result;
    }),
        () => mcp(acquireId, { photoId: 'forest' }, granted)]) {
        calls.length = 0;
        expect(await invoke()).toEqual(expected);
        expect(calls).toEqual(['/photos/forest', '/photos/forest/download', '/photo-forest']);
    }
    const unadmitted = await app.inject({ method: 'POST', url: acquirePath, headers: granted, payload: { photoId: 'forest' } });
    expect(unadmitted.statusCode, unadmitted.body).toBe(403);
    expect(unadmitted.json()).toEqual({ error: 'present_user_required' });
    const scopeDenied = await app.inject({ method: 'POST', url: `/v1/actions/${searchId}`, headers: granted,
        payload: { v: 1, requestId: randomUUID(), input: { query: 'forest' } } });
    expect(scopeDenied.statusCode, scopeDenied.body).toBe(403);
    expect(scopeDenied.json()).toMatchObject({ error: 'credential_scope_denied' });
    expect(await mcp(searchId, { query: 'forest' }, granted)).toMatchObject({ errorCode: 'credential_scope_denied' });
});

it('preserves provider refusals and blocks disabled Home media before any provider request', async () => {
    vi.stubEnv(feature, '1');
    vi.stubEnv('HAPPIER_UNSPLASH_ACCESS_KEY', 'unsplash-action-fixture');
    const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    const invalid = { errorCode: 'invalid_parameters', details: { issues: [{ path: ['query'], expected: 'string' }] } };
    expect(await external(searchId, { query: 42 })).toMatchObject({ ok: false, ...invalid });
    expect(await mcp(searchId, { query: 42 })).toMatchObject(invalid);
    expect(provider).not.toHaveBeenCalled();
    expect(await external(acquireId, { photoId: 'removed' })).toMatchObject({ ok: false, errorCode: 'unsplash_not_found' });
    expect(await mcp(acquireId, { photoId: 'removed' })).toMatchObject({ errorCode: 'unsplash_not_found' });
    provider.mockImplementation(async () => Response.json({ malformed: true }));
    expect(await external(searchId, { query: 'forest' })).toMatchObject({ ok: false, errorCode: 'unsplash_provider_unavailable' });
    expect(await mcp(searchId, { query: 'forest' })).toMatchObject({ errorCode: 'unsplash_provider_unavailable' });
    vi.stubEnv(feature, '0');
    provider.mockClear();
    expect(await external(searchId, { query: 'forest' })).toMatchObject({ ok: false, errorCode: 'unsplash_unavailable' });
    expect(await mcp(searchId, { query: 'forest' })).toMatchObject({ errorCode: 'unsplash_unavailable' });
    expect(provider).not.toHaveBeenCalled();
});
