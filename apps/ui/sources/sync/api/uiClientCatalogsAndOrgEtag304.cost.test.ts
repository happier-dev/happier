import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import { resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { setActiveServer, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import type { ServerFetch } from '@/sync/http/client';

const mocks = vi.hoisted(() => ({
    serverFetch: vi.fn(),
    runtimeFetchWithServerReachability: vi.fn(),
}));

vi.mock('@/sync/http/client', () => ({
    serverFetch: mocks.serverFetch,
    createServerFetchForActiveServer: () => mocks.serverFetch,
}));

vi.mock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch', () => ({
    runtimeFetchWithServerReachability: mocks.runtimeFetchWithServerReachability,
}));

const STRONG_SHA256_ETAG_RE = /^"[0-9a-f]{64}"$/;

function makeJwtToken(sub: string, jti: string): string {
    const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub, jti })).toString('base64url');
    return `${header}.${payload}.sig_${jti}`;
}

/**
 * Matches server `createAccountScopedHttpEntityTagOnSend` / `makeHttpEntityTag` wire format:
 * strong quoted SHA-256 hex digest over `${JSON.stringify(scopeParts)}\0${jsonBody}`.
 */
function makeServerStyleEtag(scopeParts: readonly (string | null)[], bodyJson: string): string {
    const scopeKey = JSON.stringify(scopeParts);
    return `"${bytesToHex(sha256(utf8ToBytes(`${scopeKey}\0${bodyJson}`)))}"`;
}

function readHeader(headers: HeadersInit | undefined, name: string): string | null {
    if (!headers) return null;
    return new Headers(headers).get(name);
}

function makeTrackedResponse(
    status: number,
    body: unknown,
    headers: Record<string, string>,
    onJsonRead: (bodyBytes: number) => void,
): Response {
    const jsonText = status === 304 || body === null ? null : JSON.stringify(body);
    const bodyBytes = jsonText === null ? 0 : utf8ToBytes(jsonText).byteLength;
    const response = jsonText === null
        ? new Response(null, { status, headers })
        : new Response(jsonText, {
            status,
            headers: { 'Content-Type': 'application/json', ...headers },
        });
    const originalJson = response.json.bind(response);
    Object.defineProperty(response, 'json', {
        configurable: true,
        value: async () => {
            onJsonRead(bodyBytes);
            if (status === 304) {
                throw new Error('304 Not Modified must not re-parse body');
            }
            return await originalJson();
        },
    });
    return response;
}

function makeSessionOrgSnapshot(version: number, folderId?: string) {
    return {
        snapshot: {
            schemaVersion: 1,
            version,
            pins: [],
            folders: folderId
                ? [{
                    folderId,
                    folderKey: folderId,
                    parentFolderId: null,
                    parentFolderKey: null,
                    sortKey: 'a',
                    display: { t: 'plain' as const, v: { name: `Folder ${version}` } },
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 2,
                }]
                : [],
            folderAssignments: folderId
                ? [{ sessionId: 'sess-1', folderId }]
                : [],
            tags: [],
            tagAssignments: [],
            orderEntries: [],
            labels: [],
        },
    };
}

function makeCatalogContext(params: Readonly<{
    accountId: string;
    serverId: string;
    token: string;
    endpointUrl: string;
    request: ServerFetch;
}>) {
    return {
        accountId: params.accountId,
        serverId: params.serverId,
        credentials: { token: params.token } satisfies AuthCredentials,
        endpointUrl: params.endpointUrl,
        request: params.request,
        assertCurrent: () => {},
        accountLifetime: {
            scope: { serverId: params.serverId, accountId: params.accountId },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        },
        readTransport: undefined,
        invocationSignal: undefined,
    };
}

afterEach(async () => {
    resetHttpConditionalCacheForTests();
    resetServerProfilesRuntimeForTests();
    mocks.serverFetch.mockReset();
    mocks.runtimeFetchWithServerReachability.mockReset();
});

describe('UI client conditional ETag / 304 wire efficiency, released-server fallback, and Account lifecycle isolation (v2)', () => {
    it('sessionOrganizationApi sends real SHA-256 If-None-Match, reuses 304 with 0 parsed bytes, isolates tokens/servers, and invalidates on mutation, 401, and 403', async () => {
        const {
            fetchSessionOrganizationSnapshot,
            fetchSessionFolderAssignmentsForSessions,
            upsertSessionOrganizationTag,
        } = await import('./session/sessionOrganizationApi');

        const credA: AuthCredentials = { token: makeJwtToken('acct-org-a', 'a1') };
        const credB: AuthCredentials = { token: makeJwtToken('acct-org-b', 'b1') };
        const serverA = 'https://org-a.example.test';
        const serverB = 'https://org-b.example.test';

        const seenIfNoneMatch: Array<string | null> = [];
        let jsonParseCount = 0;
        let totalParsedBytes = 0;
        let forceStatus: number | null = null;
        let versionA = 10;

        mocks.runtimeFetchWithServerReachability.mockImplementation(async (args: {
            serverUrl: string;
            token: string;
            url: string;
            init: RequestInit;
        }) => {
            const method = (args.init.method ?? 'GET').toUpperCase();
            if (method === 'POST' && args.url.endsWith('/v2/session-organization/tags')) {
                versionA += 1;
                return new Response(JSON.stringify({
                    tag: {
                        tagId: 'tag-1',
                        tagKey: 'tag-1',
                        sortKey: 'a',
                        display: { t: 'plain', v: { name: 'Priority' } },
                        archivedAt: null,
                        createdAt: 1,
                        updatedAt: 2,
                    },
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }

            const inm = readHeader(args.init.headers, 'If-None-Match');
            seenIfNoneMatch.push(inm);

            if (forceStatus !== null) {
                const status = forceStatus;
                forceStatus = null;
                return makeTrackedResponse(
                    status,
                    status === 304 ? null : { error: status === 403 ? 'forbidden' : 'unauthorized' },
                    {},
                    (bytes) => {
                        jsonParseCount += 1;
                        totalParsedBytes += bytes;
                    },
                );
            }

            const version = args.token === credB.token ? 22 : args.serverUrl === serverB ? 33 : versionA;
            const body = makeSessionOrgSnapshot(version, `folder-${version}`);
            const etag = makeServerStyleEtag(['session-organization:v2', args.url, args.token], JSON.stringify(body));
            if (inm === etag) {
                return makeTrackedResponse(304, null, { ETag: etag, Vary: 'Authorization', 'Cache-Control': 'private, no-cache' }, (bytes) => {
                    jsonParseCount += 1;
                    totalParsedBytes += bytes;
                });
            }
            return makeTrackedResponse(
                200,
                body,
                { ETag: etag, Vary: 'Authorization', 'Cache-Control': 'private, no-cache' },
                (bytes) => {
                    jsonParseCount += 1;
                    totalParsedBytes += bytes;
                },
            );
        });

        // 1. Cold GET sends no If-None-Match and parses body once.
        const onObserved1 = vi.fn();
        const snap1 = await fetchSessionOrganizationSnapshot({
            credentials: credA,
            serverUrl: serverA,
            request: { includeFolders: true },
            onSnapshotReceived: onObserved1,
        });
        expect(snap1.snapshot.version).toBe(10);
        expect(onObserved1).toHaveBeenCalledTimes(1);
        expect(seenIfNoneMatch).toEqual([null]);
        expect(jsonParseCount).toBe(1);
        const bytesAfterCold = totalParsedBytes;
        expect(bytesAfterCold).toBeGreaterThan(0);

        // 2. Repeat GET sends strong SHA-256 If-None-Match, handles 304 with 0 parsed bytes & 0 json() calls.
        const onObserved2 = vi.fn();
        const snap2 = await fetchSessionOrganizationSnapshot({
            credentials: credA,
            serverUrl: serverA,
            request: { includeFolders: true },
            onSnapshotReceived: onObserved2,
        });
        expect(snap2.snapshot.version).toBe(10);
        expect(onObserved2).toHaveBeenCalledTimes(1);
        expect(seenIfNoneMatch[1] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(jsonParseCount).toBe(1);
        expect(totalParsedBytes).toBe(bytesAfterCold);

        // 3. Cross-token isolation on same server: Account B sends NO If-None-Match and receives its own snapshot.
        const snapB = await fetchSessionOrganizationSnapshot({
            credentials: credB,
            serverUrl: serverA,
            request: { includeFolders: true },
        });
        expect(snapB.snapshot.version).toBe(22);
        expect(seenIfNoneMatch[2]).toBeNull();
        expect(jsonParseCount).toBe(2);

        // 4. Cross-server isolation for same token: Server B sends NO If-None-Match.
        const snapServerB = await fetchSessionOrganizationSnapshot({
            credentials: credA,
            serverUrl: serverB,
            request: { includeFolders: true },
        });
        expect(snapServerB.snapshot.version).toBe(33);
        expect(seenIfNoneMatch[3]).toBeNull();
        expect(jsonParseCount).toBe(3);

        // 5. Scoped folder assignments GET also sends If-None-Match and reuses 304 with 0 parsed bytes.
        const assign1 = await fetchSessionFolderAssignmentsForSessions({
            credentials: credA,
            serverUrl: serverA,
            sessionIds: ['sess-1'],
        });
        expect(assign1.assignments).toHaveLength(1);
        expect(jsonParseCount).toBe(4);
        const bytesBeforeAssign304 = totalParsedBytes;
        const assign2 = await fetchSessionFolderAssignmentsForSessions({
            credentials: credA,
            serverUrl: serverA,
            sessionIds: ['sess-1'],
        });
        expect(assign2.assignments).toHaveLength(1);
        expect(seenIfNoneMatch[5] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(jsonParseCount).toBe(4);
        expect(totalParsedBytes).toBe(bytesBeforeAssign304);

        // 6. Mutation invalidates Account A's conditional validators on Server A without touching Account B.
        await upsertSessionOrganizationTag({
            credentials: credA,
            serverUrl: serverA,
            request: {
                tagId: 'tag-1',
                tagKey: 'tag-1',
                sortKey: 'a',
                display: { t: 'plain', v: { name: 'Priority' } },
            },
        });
        const snapAfterMut = await fetchSessionOrganizationSnapshot({
            credentials: credA,
            serverUrl: serverA,
            request: { includeFolders: true },
        });
        expect(snapAfterMut.snapshot.version).toBe(11);
        expect(seenIfNoneMatch[6]).toBeNull();

        // Account B's validator remains intact after Account A's mutation.
        await fetchSessionOrganizationSnapshot({
            credentials: credB,
            serverUrl: serverA,
            request: { includeFolders: true },
        });
        expect(seenIfNoneMatch[7] ?? '').toMatch(STRONG_SHA256_ETAG_RE);

        // 7. Auth revocation via 401 AND 403 evicts cached validator across the scope so subsequent read omits If-None-Match.
        for (const revokeStatus of [401, 403] as const) {
            // Prime cache first.
            await fetchSessionOrganizationSnapshot({
                credentials: credA,
                serverUrl: serverA,
                request: { includeFolders: true },
            });
            forceStatus = revokeStatus;
            await expect(fetchSessionOrganizationSnapshot({
                credentials: credA,
                serverUrl: serverA,
                request: { includeFolders: true },
            })).rejects.toThrow();

            const beforeNext = seenIfNoneMatch.length;
            await fetchSessionOrganizationSnapshot({
                credentials: credA,
                serverUrl: serverA,
                request: { includeFolders: true },
            });
            expect(seenIfNoneMatch[beforeNext], `after ${revokeStatus} revocation, If-None-Match must be cleared`).toBeNull();
        }

        // 8. Unexpected 304 with empty cache fails closed.
        resetHttpConditionalCacheForTests();
        forceStatus = 304;
        await expect(fetchSessionOrganizationSnapshot({
            credentials: credA,
            serverUrl: serverA,
            request: { includeFolders: true },
        })).rejects.toThrow();
    });

    it('all 7 clean Account Entity-Row catalog clients send real SHA-256 If-None-Match, reuse 304 with 0 parsed bytes, handle changed-ETag invalidation, and isolate accounts', async () => {
        const { readAcpCatalogRowInContext } = await import('./account/apiAcpCatalog');
        const { readConnectedAccountCatalogRowInContext } = await import('./account/apiConnectedAccountCatalog');
        const {
            apiReadConnectedPresentationRow,
            apiReadConnectedAcknowledgementsRow,
        } = await import('./account/apiConnectedMetadataCatalog');
        const { readPromptLibraryRowInContext } = await import('./account/apiPromptLibraryCatalog');
        const { readProviderCatalogRowInContext } = await import('./account/apiProviderCatalog');
        const { readRemoteHostCatalogRowInContext } = await import('./account/apiRemoteHostCatalog');
        const { readMcpServerCatalogRowInContext } = await import('./account/apiMcpServerCatalog');

        type CatalogRunner = Readonly<{
            name: string;
            run: (ctx: ReturnType<typeof makeCatalogContext>) => Promise<{ status: string; revision?: number }>;
        }>;

        const runners: readonly CatalogRunner[] = [
            { name: 'apiAcpCatalog', run: (ctx) => readAcpCatalogRowInContext(ctx as never) },
            { name: 'apiConnectedAccountCatalog', run: (ctx) => readConnectedAccountCatalogRowInContext(ctx as never, 'configurations') },
            {
                name: 'apiConnectedMetadataCatalog(presentation)',
                run: (ctx) => apiReadConnectedPresentationRow({
                    request: ctx.request,
                    isCurrent: ctx.accountLifetime.isCurrent,
                    accountId: ctx.accountId,
                    serverId: ctx.serverId,
                    credentials: ctx.credentials,
                    endpointUrl: ctx.endpointUrl,
                } as never),
            },
            {
                name: 'apiConnectedMetadataCatalog(acknowledgements)',
                run: (ctx) => apiReadConnectedAcknowledgementsRow({
                    request: ctx.request,
                    isCurrent: ctx.accountLifetime.isCurrent,
                    accountId: ctx.accountId,
                    serverId: ctx.serverId,
                    credentials: ctx.credentials,
                    endpointUrl: ctx.endpointUrl,
                } as never),
            },
            { name: 'apiPromptLibraryCatalog', run: (ctx) => readPromptLibraryRowInContext(ctx as never, 'skill-rules') },
            { name: 'apiProviderCatalog', run: (ctx) => readProviderCatalogRowInContext(ctx as never) },
            { name: 'apiRemoteHostCatalog', run: (ctx) => readRemoteHostCatalogRowInContext(ctx as never) },
            { name: 'apiMcpServerCatalog', run: (ctx) => readMcpServerCatalogRowInContext(ctx as never) },
        ];

        for (const runner of runners) {
            resetHttpConditionalCacheForTests();
            const seenInm: Array<string | null> = [];
            let jsonParses = 0;
            let parsedBytes = 0;
            let revA = 7;

            const makeRequest = (accountTag: string, getRevision: () => number): ServerFetch => {
                return vi.fn(async (path, init) => {
                    const inm = readHeader(init?.headers, 'If-None-Match');
                    seenInm.push(inm);
                    const body = { status: 'deleted', revision: getRevision() };
                    const etag = makeServerStyleEtag([runner.name, path, accountTag], JSON.stringify(body));
                    if (inm === etag) {
                        return makeTrackedResponse(304, null, { ETag: etag, Vary: 'Authorization', 'Cache-Control': 'private, no-cache' }, (b) => {
                            jsonParses += 1;
                            parsedBytes += b;
                        });
                    }
                    return makeTrackedResponse(200, body, { ETag: etag, Vary: 'Authorization', 'Cache-Control': 'private, no-cache' }, (b) => {
                        jsonParses += 1;
                        parsedBytes += b;
                    });
                });
            };

            const ctxA = makeCatalogContext({
                accountId: 'acct-a',
                serverId: 'srv-1',
                token: makeJwtToken('acct-a', 't-a'),
                endpointUrl: 'https://home-1.example.test',
                request: makeRequest('acct-a', () => revA),
            });
            const ctxB = makeCatalogContext({
                accountId: 'acct-b',
                serverId: 'srv-1',
                token: makeJwtToken('acct-b', 't-b'),
                endpointUrl: 'https://home-1.example.test',
                request: makeRequest('acct-b', () => 9),
            });

            // Cold GET
            const r1 = await runner.run(ctxA);
            expect(r1, `${runner.name} cold read`).toEqual({ status: 'deleted', revision: 7 });
            expect(seenInm[0], `${runner.name} cold If-None-Match`).toBeNull();
            expect(jsonParses).toBe(1);
            const bytesAfterCold = parsedBytes;
            expect(bytesAfterCold).toBeGreaterThan(0);

            // Repeat GET -> real SHA-256 If-None-Match + 304 + 0 parsed bytes
            const r2 = await runner.run(ctxA);
            expect(r2, `${runner.name} 304 read`).toEqual({ status: 'deleted', revision: 7 });
            expect(seenInm[1] ?? '', `${runner.name} repeat If-None-Match`).toMatch(STRONG_SHA256_ETAG_RE);
            expect(jsonParses, `${runner.name} 304 must not re-parse`).toBe(1);
            expect(parsedBytes).toBe(bytesAfterCold);

            // Out-of-band server mutation -> changed ETag immediately returns fresh value & updates validator
            revA = 8;
            const rMut = await runner.run(ctxA);
            expect(rMut, `${runner.name} mutated read`).toEqual({ status: 'deleted', revision: 8 });
            expect(seenInm[2]).toBe(seenInm[1]);
            expect(jsonParses).toBe(2);

            const rMutRepeat = await runner.run(ctxA);
            expect(rMutRepeat).toEqual({ status: 'deleted', revision: 8 });
            expect(seenInm[3] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
            expect(seenInm[3]).not.toBe(seenInm[1]);
            expect(jsonParses).toBe(2);

            // Cross-account isolation on same server
            const rB = await runner.run(ctxB);
            expect(rB, `${runner.name} account B read`).toEqual({ status: 'deleted', revision: 9 });
            expect(seenInm[4], `${runner.name} account B must not send account A ETag`).toBeNull();
            expect(jsonParses).toBe(3);
        }
    });

    it('apiAccountPets, apiPush, and apiVoice send real SHA-256 If-None-Match, reuse 304 with 0 parsed bytes, isolate tokens, and invalidate on mutations & 403 revocation', async () => {
        const { listAccountPets, deleteAccountPet } = await import('./pets/apiAccountPets');
        const {
            fetchPushTokens,
            fetchPushTokenRegistrationProjection,
            deletePushToken,
        } = await import('./session/apiPush');
        const { fetchHostedVoiceBalance, completeHappierVoiceSession } = await import('./voice/apiVoice');

        const credA: AuthCredentials = { token: makeJwtToken('acct-a', 'p-a') };
        const credB: AuthCredentials = { token: makeJwtToken('acct-b', 'p-b') };

        // --- 1. apiAccountPets ---
        {
            const seenInm: Array<string | null> = [];
            let petJsonParses = 0;
            let forceRevoke = false;
            const request: ServerFetch = vi.fn(async (path, init) => {
                if (path.endsWith('/v1/account/encryption/currentness')) {
                    return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                }
                if ((init?.method ?? 'GET').toUpperCase() === 'DELETE') {
                    return Response.json({ ok: true, accountPetId: 'pet-1', deletedAt: 100 });
                }
                const auth = readHeader(init?.headers, 'Authorization');
                const inm = readHeader(init?.headers, 'If-None-Match');
                seenInm.push(inm);
                if (forceRevoke) {
                    forceRevoke = false;
                    return makeTrackedResponse(403, { error: 'forbidden' }, {}, () => {
                        petJsonParses += 1;
                    });
                }
                const body = { ok: true, pets: [] };
                const etag = makeServerStyleEtag(['account-pets:v1', path, auth], JSON.stringify(body));
                if (inm === etag) {
                    return makeTrackedResponse(304, null, { ETag: etag }, () => { petJsonParses += 1; });
                }
                return makeTrackedResponse(200, body, { ETag: etag }, () => { petJsonParses += 1; });
            });

            const p1 = await listAccountPets(credA, { request, serverId: 'srv-pets', serverUrl: 'https://pets.example.test' });
            expect(p1).toEqual({ ok: true, pets: [] });
            expect(seenInm[0]).toBeNull();
            expect(petJsonParses).toBe(1);

            const p2 = await listAccountPets(credA, { request, serverId: 'srv-pets', serverUrl: 'https://pets.example.test' });
            expect(p2).toEqual({ ok: true, pets: [] });
            expect(seenInm[1] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
            expect(petJsonParses).toBe(1);

            const pB = await listAccountPets(credB, { request, serverId: 'srv-pets', serverUrl: 'https://pets.example.test' });
            expect(pB).toEqual({ ok: true, pets: [] });
            expect(seenInm[2]).toBeNull();
            expect(petJsonParses).toBe(2);

            await deleteAccountPet(credA, 'pet-1', { request, serverId: 'srv-pets', serverUrl: 'https://pets.example.test' } as never);
            await listAccountPets(credA, { request, serverId: 'srv-pets', serverUrl: 'https://pets.example.test' });
            expect(seenInm[3]).toBeNull();

            // 403 revocation evicts cached ETag before body parse so next read omits If-None-Match.
            forceRevoke = true;
            await expect(listAccountPets(credA, { request, serverId: 'srv-pets', serverUrl: 'https://pets.example.test' })).rejects.toThrow();
            await listAccountPets(credA, { request, serverId: 'srv-pets', serverUrl: 'https://pets.example.test' });
            expect(seenInm[5]).toBeNull();
        }

        // --- 2. apiPush (GET /v1/push-tokens & ?projectionVersion=2) ---
        {
            const seenInm: Array<string | null> = [];
            let pushJsonParses = 0;
            const request = vi.fn(async (path: string, init?: RequestInit) => {
                const method = (init?.method ?? 'GET').toUpperCase();
                if (method === 'DELETE') {
                    return new Response(JSON.stringify({ success: true }), { status: 200 });
                }
                const auth = readHeader(init?.headers, 'Authorization');
                const inm = readHeader(init?.headers, 'If-None-Match');
                seenInm.push(inm);
                const tokenRow = {
                    id: auth === `Bearer ${credB.token}` ? 'tok-b' : 'tok-a',
                    token: 'ExponentPushToken[1]',
                    createdAt: 1,
                    updatedAt: 2,
                    clientServerUrl: null,
                };
                const body = { tokens: [tokenRow] };
                const etag = makeServerStyleEtag(['push-tokens:v1', path, auth], JSON.stringify(body));
                if (inm === etag) {
                    return makeTrackedResponse(304, null, { ETag: etag }, () => { pushJsonParses += 1; });
                }
                return makeTrackedResponse(200, body, { ETag: etag }, () => { pushJsonParses += 1; });
            });

            const t1 = await fetchPushTokens(credA, { apiEndpoint: 'https://push.example.test', request });
            expect(t1[0]?.id).toBe('tok-a');
            expect(seenInm[0]).toBeNull();
            expect(pushJsonParses).toBe(1);

            const t2 = await fetchPushTokens(credA, { apiEndpoint: 'https://push.example.test', request });
            expect(t2[0]?.id).toBe('tok-a');
            expect(seenInm[1] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
            expect(pushJsonParses).toBe(1);

            const tB = await fetchPushTokens(credB, { apiEndpoint: 'https://push.example.test', request });
            expect(tB[0]?.id).toBe('tok-b');
            expect(seenInm[2]).toBeNull();
            expect(pushJsonParses).toBe(2);

            const proj1 = await fetchPushTokenRegistrationProjection(credA, request);
            expect(proj1.tokens[0]?.id).toBe('tok-a');
            expect(pushJsonParses).toBe(3);

            const proj2 = await fetchPushTokenRegistrationProjection(credA, request);
            expect(proj2.tokens[0]?.id).toBe('tok-a');
            expect(seenInm[4] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
            expect(pushJsonParses).toBe(3);

            await deletePushToken(credA, 'ExponentPushToken[1]', { apiEndpoint: 'https://push.example.test', request });
            await fetchPushTokens(credA, { apiEndpoint: 'https://push.example.test', request });
            expect(seenInm[5]).toBeNull();
        }

        // --- 3. apiVoice (GET /v1/voice/balance) ---
        {
            const seenInm: Array<string | null> = [];
            let voiceJsonParses = 0;
            const request: ServerFetch = vi.fn(async (path, init) => {
                if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
                    return new Response(null, { status: 204 });
                }
                const auth = readHeader(init?.headers, 'Authorization');
                const inm = readHeader(init?.headers, 'If-None-Match');
                seenInm.push(inm);
                const remainingSeconds = auth === `Bearer ${credB.token}` ? 900 : 300;
                const body = {
                    remainingSeconds,
                    monthlyIncludedSeconds: 1800,
                    packRemainingSeconds: 0,
                    resetsAt: '2026-12-31T00:00:00.000Z',
                    planId: 'pro',
                    canPurchaseTopUp: true,
                    status: 'ready',
                };
                const etag = makeServerStyleEtag(['voice-balance:v1', path, auth], JSON.stringify(body));
                if (inm === etag) {
                    return makeTrackedResponse(304, null, { ETag: etag }, () => { voiceJsonParses += 1; });
                }
                return makeTrackedResponse(200, body, { ETag: etag }, () => { voiceJsonParses += 1; });
            });

            const v1 = await fetchHostedVoiceBalance(credA, { request });
            expect(v1.remainingSeconds).toBe(300);
            expect(seenInm[0]).toBeNull();
            expect(voiceJsonParses).toBe(1);

            const v2 = await fetchHostedVoiceBalance(credA, { request });
            expect(v2.remainingSeconds).toBe(300);
            expect(seenInm[1] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
            expect(voiceJsonParses).toBe(1);

            const vB = await fetchHostedVoiceBalance(credB, { request });
            expect(vB.remainingSeconds).toBe(900);
            expect(seenInm[2]).toBeNull();
            expect(voiceJsonParses).toBe(2);

            // Fail-closed: calls without credentials/accountId must never use shared conditional cache.
            await fetchHostedVoiceBalance(undefined, { request });
            await fetchHostedVoiceBalance(undefined, { request });
            expect(seenInm[3]).toBeNull();
            expect(seenInm[4]).toBeNull();

            // Voice lifecycle mutation invalidates Account A's balance validator.
            await completeHappierVoiceSession(credA, { leaseId: 'lease-1', providerConversationId: 'conv-1' }, { request });
            await fetchHostedVoiceBalance(credA, { request });
            expect(seenInm[5]).toBeNull();
        }
    });

    it('handles released-server unconditional 200 responses (missing ETag and ETag->unconditional transition) cleanly with zero stale corruption', async () => {
        const { fetchSessionOrganizationSnapshot } = await import('./session/sessionOrganizationApi');
        const { readAcpCatalogRowInContext } = await import('./account/apiAcpCatalog');
        const { fetchHostedVoiceBalance } = await import('./voice/apiVoice');

        const credA: AuthCredentials = { token: makeJwtToken('acct-legacy', 'l1') };
        const serverUrl = 'https://released-server.example.test';

        // 1. Released server that emits NO ETag header at all (always returns unconditional 200).
        const legacyInm: Array<string | null> = [];
        let legacyVersion = 1;
        mocks.runtimeFetchWithServerReachability.mockImplementation(async (args: { init: RequestInit }) => {
            legacyInm.push(readHeader(args.init.headers, 'If-None-Match'));
            const version = legacyVersion++;
            return new Response(JSON.stringify(makeSessionOrgSnapshot(version)), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        });

        const first = await fetchSessionOrganizationSnapshot({ credentials: credA, serverUrl });
        const second = await fetchSessionOrganizationSnapshot({ credentials: credA, serverUrl });
        expect(first.snapshot.version).toBe(1);
        expect(second.snapshot.version).toBe(2);
        expect(legacyInm).toEqual([null, null]);

        // 2. ETag-enabled server -> rolled-back/released server returning unconditional 200 without ETag
        //    (ignoring If-None-Match): MUST clear stale ETag entry so subsequent call sends no stale If-None-Match.
        let mode: 'etag' | 'unconditional' = 'etag';
        let acpRev = 3;
        const acpInm: Array<string | null> = [];
        const acpRequest: ServerFetch = vi.fn(async (path, init) => {
            const inm = readHeader(init?.headers, 'If-None-Match');
            acpInm.push(inm);
            const body = { status: 'deleted', revision: acpRev };
            if (mode === 'unconditional') {
                return new Response(JSON.stringify(body), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            const etag = makeServerStyleEtag(['acp-catalog:v1', path, credA.token], JSON.stringify(body));
            if (inm === etag) {
                return makeTrackedResponse(304, null, { ETag: etag }, () => {});
            }
            return makeTrackedResponse(200, body, { ETag: etag }, () => {});
        });

        const ctx = makeCatalogContext({
            accountId: 'acct-legacy',
            serverId: 'srv-legacy',
            token: credA.token,
            endpointUrl: serverUrl,
            request: acpRequest,
        });

        expect(await readAcpCatalogRowInContext(ctx as never)).toEqual({ status: 'deleted', revision: 3 });
        expect(await readAcpCatalogRowInContext(ctx as never)).toEqual({ status: 'deleted', revision: 3 });
        expect(acpInm[0]).toBeNull();
        expect(acpInm[1] ?? '').toMatch(STRONG_SHA256_ETAG_RE);

        // Server stops emitting ETag and returns fresh unconditional 200 despite If-None-Match.
        mode = 'unconditional';
        acpRev = 4;
        expect(await readAcpCatalogRowInContext(ctx as never)).toEqual({ status: 'deleted', revision: 4 });
        expect(acpInm[2]).toBe(acpInm[1]);

        // Next read MUST NOT send stale If-None-Match from before the unconditional 200.
        acpRev = 5;
        expect(await readAcpCatalogRowInContext(ctx as never)).toEqual({ status: 'deleted', revision: 5 });
        expect(acpInm[3]).toBeNull();

        // 3. Same unconditional 200 safety on apiVoice.
        let voiceRemaining = 400;
        const voiceInm: Array<string | null> = [];
        const voiceRequest: ServerFetch = vi.fn(async (_path, init) => {
            voiceInm.push(readHeader(init?.headers, 'If-None-Match'));
            return new Response(JSON.stringify({
                remainingSeconds: voiceRemaining,
                monthlyIncludedSeconds: 1800,
                packRemainingSeconds: 0,
                resetsAt: '2026-12-31T00:00:00.000Z',
                planId: 'pro',
                canPurchaseTopUp: true,
                status: 'ready',
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        });
        expect((await fetchHostedVoiceBalance(credA, { request: voiceRequest })).remainingSeconds).toBe(400);
        voiceRemaining = 350;
        expect((await fetchHostedVoiceBalance(credA, { request: voiceRequest })).remainingSeconds).toBe(350);
        expect(voiceInm).toEqual([null, null]);
    });

    it('clears conditional ETag state on real scoped Account create, switch, sign-out, restore, and Home switch (zero cross-account stale reuse)', async () => {
        const { readAcpCatalogRow } = await import('./account/apiAcpCatalog');
        const { fetchHostedVoiceBalance } = await import('./voice/apiVoice');

        const home1 = await upsertAndActivateServer({ serverUrl: 'https://home-lifecycle-1.example.test', scope: 'device' });
        const home2 = await upsertAndActivateServer({ serverUrl: 'https://home-lifecycle-2.example.test', scope: 'device' });
        await setActiveServer({ serverId: home1.id, scope: 'device' });

        const credsA: AuthCredentials = { token: makeJwtToken('acct-a', 'create-a1') };
        const credsB: AuthCredentials = { token: makeJwtToken('acct-b', 'switch-b1') };
        const credsARestored: AuthCredentials = { token: makeJwtToken('acct-a', 'restore-a2') };

        try {
            // 1. Account A created on Home 1.
            expect(await TokenStorage.setCredentialsForServerUrl(home1.serverUrl, { serverId: home1.id }, credsA)).toBe(true);

            const acpSeenInm: Array<string | null> = [];
            let currentAcpRev = 10;
            let acpParses = 0;
            const acpRequest: ServerFetch = vi.fn(async (path, init) => {
                const inm = readHeader(init?.headers, 'If-None-Match');
                acpSeenInm.push(inm);
                const body = { status: 'deleted', revision: currentAcpRev };
                const etag = makeServerStyleEtag(['acp-catalog:v1', path, String(currentAcpRev)], JSON.stringify(body));
                if (inm === etag) {
                    return makeTrackedResponse(304, null, { ETag: etag }, () => { acpParses += 1; });
                }
                return makeTrackedResponse(200, body, { ETag: etag }, () => { acpParses += 1; });
            });

            // Prime Account A (both token-scoped AND accountId-only caller on Home 1).
            expect(await readAcpCatalogRow({
                request: acpRequest,
                assertCurrent: () => {},
                accountId: 'acct-a',
                serverId: home1.id,
                endpointUrl: home1.serverUrl,
                credentials: credsA,
            })).toEqual({ status: 'deleted', revision: 10 });
            expect(await readAcpCatalogRow({
                request: acpRequest,
                assertCurrent: () => {},
                accountId: 'acct-a',
                serverId: home1.id,
                endpointUrl: home1.serverUrl,
                credentials: credsA,
            })).toEqual({ status: 'deleted', revision: 10 });
            expect(acpSeenInm[0]).toBeNull();
            expect(acpSeenInm[1] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
            expect(acpParses).toBe(1);

            // Also prime an accountId-only voice balance entry on Home 1 (no token passed).
            const voiceSeenInm: Array<string | null> = [];
            let voiceRemaining = 500;
            const voiceRequest: ServerFetch = vi.fn(async (path, init) => {
                const inm = readHeader(init?.headers, 'If-None-Match');
                voiceSeenInm.push(inm);
                const body = {
                    remainingSeconds: voiceRemaining,
                    monthlyIncludedSeconds: 1800,
                    packRemainingSeconds: 0,
                    resetsAt: '2026-12-31T00:00:00.000Z',
                    planId: 'pro',
                    canPurchaseTopUp: true,
                    status: 'ready',
                };
                const etag = makeServerStyleEtag(['voice-balance:v1', path, String(voiceRemaining)], JSON.stringify(body));
                if (inm === etag) {
                    return makeTrackedResponse(304, null, { ETag: etag }, () => {});
                }
                return makeTrackedResponse(200, body, { ETag: etag }, () => {});
            });
            expect((await fetchHostedVoiceBalance(undefined, { request: voiceRequest, accountId: 'acct-a', serverId: home1.id })).remainingSeconds).toBe(500);
            expect((await fetchHostedVoiceBalance(undefined, { request: voiceRequest, accountId: 'acct-a', serverId: home1.id })).remainingSeconds).toBe(500);
            expect(voiceSeenInm[1] ?? '').toMatch(STRONG_SHA256_ETAG_RE);

            // 2. Account switch on Home 1: Account A -> Account B via real TokenStorage.
            expect(await TokenStorage.setCredentialsForServerUrl(home1.serverUrl, { serverId: home1.id }, credsB)).toBe(true);
            currentAcpRev = 20;
            const rowB = await readAcpCatalogRow({
                request: acpRequest,
                assertCurrent: () => {},
                accountId: 'acct-b',
                serverId: home1.id,
                endpointUrl: home1.serverUrl,
                credentials: credsB,
            });
            expect(rowB).toEqual({ status: 'deleted', revision: 20 });
            expect(acpSeenInm[2], 'Account B must NEVER send Account A If-None-Match').toBeNull();

            // Even the accountId-only entry for Account A on Home 1 was actively evicted on credential switch!
            voiceRemaining = 600;
            expect((await fetchHostedVoiceBalance(undefined, { request: voiceRequest, accountId: 'acct-a', serverId: home1.id })).remainingSeconds).toBe(600);
            expect(voiceSeenInm[2], 'Account switch on Home 1 must evict prior accountId-only ETag entry').toBeNull();

            // 3. Sign-out on Home 1 via real TokenStorage.removeCredentialsForServerUrl.
            expect(await TokenStorage.removeCredentialsForServerUrl(home1.serverUrl, { serverId: home1.id })).toBe(true);
            currentAcpRev = 30;
            const afterSignOut = await readAcpCatalogRow({
                request: acpRequest,
                assertCurrent: () => {},
                accountId: 'acct-b',
                serverId: home1.id,
                endpointUrl: home1.serverUrl,
                credentials: credsB,
            });
            expect(afterSignOut).toEqual({ status: 'deleted', revision: 30 });
            expect(acpSeenInm[3], 'Sign-out must evict Account B ETag entry immediately').toBeNull();

            // 4. Account A restored on Home 1 with a new bearer token (same accountId, rotated token).
            expect(await TokenStorage.setCredentialsForServerUrl(home1.serverUrl, { serverId: home1.id }, credsARestored)).toBe(true);
            currentAcpRev = 40;
            const restoredRowA = await readAcpCatalogRow({
                request: acpRequest,
                assertCurrent: () => {},
                accountId: 'acct-a',
                serverId: home1.id,
                endpointUrl: home1.serverUrl,
                credentials: credsARestored,
            });
            expect(restoredRowA).toEqual({ status: 'deleted', revision: 40 });
            expect(acpSeenInm[4], 'Restored Account A must NEVER send pre-restore If-None-Match').toBeNull();

            // 5. Home switch (Home 1 -> Home 2) isolates validators across Homes even for the same Account & bearer.
            await setActiveServer({ serverId: home2.id, scope: 'device' });
            currentAcpRev = 50;
            const rowHome2 = await readAcpCatalogRow({
                request: acpRequest,
                assertCurrent: () => {},
                accountId: 'acct-a',
                serverId: home2.id,
                endpointUrl: home2.serverUrl,
                credentials: credsARestored,
            });
            expect(rowHome2).toEqual({ status: 'deleted', revision: 50 });
            expect(acpSeenInm[5], 'Home 2 must NEVER send Home 1 If-None-Match').toBeNull();
        } finally {
            await TokenStorage.removeCredentialsForServerUrl(home1.serverUrl, { serverId: home1.id });
            await TokenStorage.removeCredentialsForServerUrl(home2.serverUrl, { serverId: home2.id });
        }
    });

    it('prevents an in-flight read started before a mutation from refilling a stale ETag after mutation completes', async () => {
        const {
            fetchSessionOrganizationSnapshot,
            upsertSessionOrganizationTag,
        } = await import('./session/sessionOrganizationApi');

        const credA: AuthCredentials = { token: makeJwtToken('acct-race', 'r1') };
        const serverUrl = 'https://race.example.test';
        const firstReadGate = createDeferred<void>();
        const seenInm: Array<string | null> = [];
        let getCalls = 0;

        const requestAtEndpoint = vi.fn(async (path: string, init?: RequestInit) => {
            if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
                return new Response(JSON.stringify({
                    tag: {
                        tagId: 'tag-race',
                        tagKey: 'tag-race',
                        sortKey: 'a',
                        display: { t: 'plain', v: { name: 'Race' } },
                        archivedAt: null,
                        createdAt: 1,
                        updatedAt: 2,
                    },
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            seenInm.push(readHeader(init?.headers, 'If-None-Match'));
            getCalls += 1;
            const callNum = getCalls;
            if (callNum === 1) {
                await firstReadGate.promise;
                const staleBody = makeSessionOrgSnapshot(1);
                return new Response(JSON.stringify(staleBody), {
                    status: 200,
                    headers: {
                        'Content-Type': 'application/json',
                        ETag: makeServerStyleEtag(['session-organization:v2', path, credA.token], JSON.stringify(staleBody)),
                    },
                });
            }
            const freshBody = makeSessionOrgSnapshot(2);
            return new Response(JSON.stringify(freshBody), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    ETag: makeServerStyleEtag(['session-organization:v2', path, credA.token], JSON.stringify(freshBody)),
                },
            });
        });

        // Start a fresh requestAtEndpoint read and hold it open while a mutation commits.
        const slowRead = fetchSessionOrganizationSnapshot({ credentials: credA, serverUrl, requestAtEndpoint });
        await Promise.resolve();

        await upsertSessionOrganizationTag({
            credentials: credA,
            serverUrl,
            requestAtEndpoint,
            request: {
                tagId: 'tag-race',
                tagKey: 'tag-race',
                sortKey: 'a',
                display: { t: 'plain', v: { name: 'Race' } },
            },
        });

        // Complete the pre-mutation read AFTER the mutation; its stale ETag must NOT populate the cache.
        firstReadGate.resolve();
        expect((await slowRead).snapshot.version).toBe(1);

        // Next read MUST send no stale If-None-Match from the retired pre-mutation read, and receives v2.
        const postMutation = await fetchSessionOrganizationSnapshot({ credentials: credA, serverUrl, requestAtEndpoint });
        expect(postMutation.snapshot.version).toBe(2);
        expect(seenInm).toEqual([null, null]);

        // Repeat read after v2 DOES send v2's ETag.
        await fetchSessionOrganizationSnapshot({ credentials: credA, serverUrl, requestAtEndpoint });
        expect(seenInm[2] ?? '').toMatch(STRONG_SHA256_ETAG_RE);
    });
});
