import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const STRONG_SHA256_ETAG_RE = /^"[0-9a-f]{64}"$/;

afterEach(() => {
    resetHttpConditionalCacheForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetRuntimeFetch();
});

type RecordedExchange = Readonly<{
    origin: string;
    pathAndQuery: string;
    method: string;
    authorization: string | null;
    ifNoneMatch: string | null;
    status: number;
    etag: string | null;
    bodyBytes: number;
}>;

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
    if (!header) return false;
    return header.split(',').some((candidate) => {
        const trimmed = candidate.trim();
        return trimmed === '*' || trimmed === etag || trimmed === `W/${etag}`;
    });
}

/**
 * Matches server `makeHttpEntityTag` / `sendJsonWithHttpEntityTag` wire format:
 * strong quoted SHA-256 hex digest over the serialized JSON body.
 */
function makeServerStyleEtag(serialized: string): string {
    return `"${bytesToHex(sha256(utf8ToBytes(serialized)))}"`;
}

function makeTrackedResponse(
    status: number,
    serialized: string | null,
    headers: Record<string, string>,
    onBodyRead: (bodyBytes: number) => void,
): Response {
    const payloadBytes = serialized === null ? null : utf8ToBytes(serialized);
    const bodyBytes = payloadBytes === null ? 0 : payloadBytes.byteLength;
    let recorded = false;
    const recordReadOnce = (bytes: number) => {
        if (recorded) return;
        recorded = true;
        onBodyRead(bytes);
    };
    const bodyStream = payloadBytes === null
        ? null
        : new ReadableStream<Uint8Array>({
            pull(controller) {
                recordReadOnce(bodyBytes);
                if (payloadBytes.byteLength > 0) {
                    controller.enqueue(payloadBytes.slice());
                }
                controller.close();
            },
        }, { highWaterMark: 0 });
    const response = bodyStream === null
        ? new Response(null, { status, headers })
        : new Response(bodyStream, {
            status,
            headers: { 'content-type': 'application/json', ...headers },
        });
    for (const methodName of ['json', 'text', 'arrayBuffer', 'bytes'] as const) {
        const original = response[methodName];
        if (typeof original !== 'function') continue;
        const bound = (original as () => Promise<unknown>).bind(response);
        Object.defineProperty(response, methodName, {
            configurable: true,
            value: async () => {
                recordReadOnce(bodyBytes);
                if (status === 304) {
                    throw new Error('304 Not Modified must not parse response body');
                }
                return await bound();
            },
        });
    }
    return response;
}

async function setupFollowEtagEnvironment() {
    vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', `follow-etag-${crypto.randomUUID()}`);
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const active = await upsertAndActivateServer({ serverUrl: 'https://active-follow.example', name: 'Active Follow' });
    await switchConnectionToActiveServer();
    const target = await upsertServerProfile({ serverUrl: 'https://target-follow.example', name: 'Target Follow' });
    const { storage } = await import('@/sync/domains/state/storageStore');
    storage.getState().activateProfileScope({ serverId: active.id, accountId: 'account-a' });

    const makeToken = (sub: string, jti: string) =>
        `e30.${Buffer.from(JSON.stringify({ sub, jti })).toString('base64url')}.sig_${jti}`;
    const activeCredentialByOrigin = new Map<string, Readonly<{ sub: string; jti: string }>>([
        ['https://active-follow.example', { sub: 'account-a', jti: 'a-1' }],
        ['https://target-follow.example', { sub: 'account-target', jti: 't-1' }],
    ]);

    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url) => {
        const entry = activeCredentialByOrigin.get(url) ?? { sub: 'account-target', jti: 't-1' };
        return { token: makeToken(entry.sub, entry.jti) };
    });

    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true } } } });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    for (const serverId of [active.id, target.id]) {
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    }

    const exchanges: RecordedExchange[] = [];
    const parseStats = {
        bodyReads: 0,
        parsedBytes: 0,
    };
    const state = {
        emitEtag: true,
        forceStatusByPath: new Map<string, number>(),
        holdNextGet: null as null | Readonly<{
            path: string;
            onRequested: () => void;
            release: Promise<void>;
        }>,
        followsByAccount: new Map<string, Array<{
            sessionId: string;
            following: boolean;
            notificationLevel: 'all_messages' | 'important' | 'none';
            includeInVoice: boolean;
        }>>([
            ['account-target', [{ sessionId: 'sess-1', following: true, notificationLevel: 'all_messages', includeInVoice: false }]],
            ['account-target-2', [{ sessionId: 'sess-2b', following: true, notificationLevel: 'important', includeInVoice: true }]],
            ['account-a', [{ sessionId: 'sess-a', following: true, notificationLevel: 'none', includeInVoice: true }]],
        ]),
        mutesByAccount: new Map<string, Array<{ kind: 'sender_session'; sessionId: string }>>([
            ['account-target', [{ kind: 'sender_session', sessionId: 'noisy-sess' }]],
            ['account-target-2', []],
            ['account-a', []],
        ]),
        preferencesByAccount: new Map<string, { assigned: boolean; direct: boolean; team: boolean; group: boolean }>([
            ['account-target', { assigned: true, direct: false, team: true, group: false }],
            ['account-target-2', { assigned: false, direct: false, team: false, group: true }],
            ['account-a', { assigned: false, direct: true, team: false, group: true }],
        ]),
        rulesByAccount: new Map<string, Array<{
            ruleId: string;
            receiver: { kind: 'session'; sessionId: string };
            version: number;
            content: {
                t: 'plain';
                v: {
                    v: 1;
                    enabled: boolean;
                    filter: ReturnType<typeof normalizeSessionListFilterV1>;
                    policy: { preset: 'quiet' | 'important' };
                };
            };
        }>>([
            ['account-target', [{
                ruleId: 'rule-alpha',
                receiver: { kind: 'session', sessionId: 'coord-1' },
                version: 1,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        enabled: true,
                        filter: normalizeSessionListFilterV1(),
                        policy: { preset: 'important' },
                    },
                },
            }]],
            ['account-a', []],
        ]),
    };

    const recordBodyRead = (bytes: number) => {
        parseStats.bodyReads += 1;
        parseStats.parsedBytes += bytes;
    };

    const respondConditional = async (
        origin: string,
        pathAndQuery: string,
        method: string,
        authorization: string | null,
        ifNoneMatch: string | null,
        payload: unknown,
    ): Promise<Response> => {
        const serialized = JSON.stringify(payload);
        const hold = state.holdNextGet;
        if (hold && hold.path === pathAndQuery) {
            state.holdNextGet = null;
            hold.onRequested();
            await hold.release;
        }
        const forcedStatus = state.forceStatusByPath.get(pathAndQuery);
        if (forcedStatus !== undefined) {
            exchanges.push({ origin, pathAndQuery, method, authorization, ifNoneMatch, status: forcedStatus, etag: null, bodyBytes: 0 });
            if (forcedStatus === 304) {
                return makeTrackedResponse(304, null, {}, recordBodyRead);
            }
            const errBody = JSON.stringify({ error: forcedStatus === 403 ? 'account_inactive' : 'session_not_found' });
            return makeTrackedResponse(forcedStatus, errBody, {}, recordBodyRead);
        }
        const etag = state.emitEtag ? makeServerStyleEtag(serialized) : null;
        if (etag && matchesIfNoneMatch(ifNoneMatch, etag)) {
            exchanges.push({ origin, pathAndQuery, method, authorization, ifNoneMatch, status: 304, etag, bodyBytes: 0 });
            return makeTrackedResponse(304, null, { etag, 'cache-control': 'private, no-cache' }, recordBodyRead);
        }
        const headers: Record<string, string> = {};
        if (etag) {
            headers.etag = etag;
            headers['cache-control'] = 'private, no-cache';
        }
        exchanges.push({
            origin,
            pathAndQuery,
            method,
            authorization,
            ifNoneMatch,
            status: 200,
            etag,
            bodyBytes: utf8ToBytes(serialized).byteLength,
        });
        return makeTrackedResponse(200, serialized, headers, recordBodyRead);
    };

    const readAccountFromAuth = (authorization: string | null): string => {
        if (!authorization?.startsWith('Bearer ')) return 'account-target';
        const payloadPart = authorization.slice('Bearer '.length).split('.')[1] ?? '';
        try {
            const parsed = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as { sub?: string };
            return parsed.sub ?? 'account-target';
        } catch {
            return 'account-target';
        }
    };

    setRuntimeFetch(async (urlInput, init) => {
        const parsedUrl = new URL(String(urlInput));
        const path = parsedUrl.pathname;
        const pathAndQuery = `${path}${parsedUrl.search}`;
        const method = (init?.method ?? 'GET').toUpperCase();
        const headers = new Headers(init?.headers);
        const authorization = headers.get('Authorization');
        const ifNoneMatch = headers.get('If-None-Match');
        const accountId = readAccountFromAuth(authorization);

        if (path === '/v1/auth/ping') return new Response('{}', { status: 200 });
        if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json({ v: 1, rows: [] });
        if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') {
            return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
        }

        if (method === 'GET' && path === '/v2/account/session-follows') {
            return await respondConditional(parsedUrl.origin, pathAndQuery, method, authorization, ifNoneMatch, {
                follows: state.followsByAccount.get(accountId) ?? [],
            });
        }
        if (method === 'GET' && path === '/v2/account/session-delivery-mutes') {
            return await respondConditional(parsedUrl.origin, pathAndQuery, method, authorization, ifNoneMatch, {
                scopes: state.mutesByAccount.get(accountId) ?? [],
            });
        }
        if (method === 'GET' && path === '/v2/account/session-follow-preferences') {
            return await respondConditional(parsedUrl.origin, pathAndQuery, method, authorization, ifNoneMatch,
                state.preferencesByAccount.get(accountId) ?? { assigned: false, direct: false, team: false, group: false });
        }
        if (method === 'PUT' && path === '/v2/account/session-follow-preferences') {
            const next = JSON.parse(String(init?.body ?? '{}')) as { assigned: boolean; direct: boolean; team: boolean; group: boolean };
            state.preferencesByAccount.set(accountId, next);
            const serialized = JSON.stringify(next);
            exchanges.push({
                origin: parsedUrl.origin,
                pathAndQuery,
                method,
                authorization,
                ifNoneMatch,
                status: 200,
                etag: null,
                bodyBytes: utf8ToBytes(serialized).byteLength,
            });
            return new Response(serialized, { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (method === 'GET' && path === '/v2/account/session-follow-rules') {
            return await respondConditional(parsedUrl.origin, pathAndQuery, method, authorization, ifNoneMatch, {
                rules: state.rulesByAccount.get(accountId) ?? [],
            });
        }
        if (method === 'PUT' && path === '/v2/account/session-follow-voice-inclusions') {
            const body = JSON.parse(String(init?.body ?? '{}')) as { sessionIds: string[] };
            const current = state.followsByAccount.get(accountId) ?? [];
            state.followsByAccount.set(accountId, current.map((row) => ({
                ...row,
                includeInVoice: body.sessionIds.includes(row.sessionId),
            })));
            const serialized = JSON.stringify({ changed: true, sessionIds: body.sessionIds });
            exchanges.push({
                origin: parsedUrl.origin,
                pathAndQuery,
                method,
                authorization,
                ifNoneMatch,
                status: 200,
                etag: null,
                bodyBytes: utf8ToBytes(serialized).byteLength,
            });
            return new Response(serialized, { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return Response.json({ error: 'not_found' }, { status: 404 });
    });

    return { active, target, exchanges, parseStats, state, activeCredentialByOrigin };
}

describe('Session Follow conditional ETag / 304 HTTP caching cost contract (v2)', () => {
    it('reuses 0-parsed-byte 304 responses with strong SHA-256 ETags, isolates Home/Account/token switches, evicts full scope on 401/403, guards in-flight mutation races, and falls back on released servers', async () => {
        const env = await setupFollowEtagEnvironment();
        const {
            readAccountSessionFollowRelations,
            readAccountSessionDeliveryMutedScopes,
            replaceSessionVoiceInclusions,
        } = await import('./sessionFollowApi');

        // 1. Cold GET /v2/account/session-follows -> 200 with strong SHA-256 ETag and 1 JSON parse.
        const first = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        expect(first).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-1', following: true, notificationLevel: 'all_messages', includeInVoice: false }] },
        });
        expect(env.exchanges).toHaveLength(1);
        expect(env.exchanges[0]!.status).toBe(200);
        expect(env.exchanges[0]!.ifNoneMatch).toBeNull();
        expect(env.exchanges[0]!.etag ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(env.parseStats.bodyReads).toBe(1);
        const bytesAfterCold = env.parseStats.parsedBytes;
        expect(bytesAfterCold).toBeGreaterThan(0);

        // Defensive clone check: mutating caller's returned object must not corrupt the cached value.
        if (first.kind === 'ok') {
            (first.value.follows as Array<{ sessionId: string }>)[0]!.sessionId = 'mutated-by-caller';
        }

        // 2. Unchanged repeat GET -> sends strong SHA-256 If-None-Match, receives 0-byte 304 with 0 body reads & 0 parsed bytes.
        const second = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        expect(second).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-1', following: true, notificationLevel: 'all_messages', includeInVoice: false }] },
        });
        expect(env.exchanges).toHaveLength(2);
        expect(env.exchanges[1]!.ifNoneMatch ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(env.exchanges[1]!.ifNoneMatch).toBe(env.exchanges[0]!.etag);
        expect(env.exchanges[1]!.status).toBe(304);
        expect(env.exchanges[1]!.bodyBytes).toBe(0);
        expect(env.parseStats.bodyReads).toBe(1);
        expect(env.parseStats.parsedBytes).toBe(bytesAfterCold);

        // 3. Home switch isolation: active Home (account-a) sends no target ETag and gets its own 200 -> 304 cycle.
        const activeFirst = await readAccountSessionFollowRelations({ serverId: env.active.id, accountId: 'account-a' });
        expect(activeFirst).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-a', following: true, notificationLevel: 'none', includeInVoice: true }] },
        });
        expect(env.exchanges[2]!.ifNoneMatch).toBeNull();
        expect(env.exchanges[2]!.status).toBe(200);

        // 4. Same-Home Account switch & rotated bearer token isolation.
        env.activeCredentialByOrigin.set('https://target-follow.example', { sub: 'account-target-2', jti: 't-2' });
        const otherAccount = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target-2' });
        expect(otherAccount).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-2b', following: true, notificationLevel: 'important', includeInVoice: true }] },
        });
        expect(env.exchanges.at(-1)!.ifNoneMatch).toBeNull();
        expect(env.exchanges.at(-1)!.status).toBe(200);

        // Restoring account-target with a rotated bearer token must not send pre-rotation If-None-Match.
        env.activeCredentialByOrigin.set('https://target-follow.example', { sub: 'account-target', jti: 't-rotated' });
        const rotatedTarget = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        expect(rotatedTarget).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-1', following: true, notificationLevel: 'all_messages', includeInVoice: false }] },
        });
        expect(env.exchanges.at(-1)!.ifNoneMatch).toBeNull();
        expect(env.exchanges.at(-1)!.status).toBe(200);

        // 5. In-flight GET vs mutation race protection + post-mutation invalidation (sibling Home stays warm).
        const inFlightRequested = createDeferred<void>();
        const releaseInFlight = createDeferred<void>();
        env.state.holdNextGet = {
            path: '/v2/account/session-follows',
            onRequested: () => inFlightRequested.resolve(undefined),
            release: releaseInFlight.promise,
        };
        const slowRead = readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        await inFlightRequested.promise;

        const voiceUpdate = await replaceSessionVoiceInclusions(env.target.id, ['sess-1']);
        expect(voiceUpdate).toEqual({ kind: 'ok', value: { changed: true, sessionIds: ['sess-1'] } });

        releaseInFlight.resolve(undefined);
        await slowRead;

        const postMutationTarget = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        expect(postMutationTarget).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-1', following: true, notificationLevel: 'all_messages', includeInVoice: true }] },
        });
        const postMutationExchange = env.exchanges.at(-1)!;
        expect(postMutationExchange.ifNoneMatch).toBeNull();
        expect(postMutationExchange.status).toBe(200);

        // Active Home cache remains intact and hits 0-parsed-byte 304.
        const readsBeforeActive304 = env.parseStats.bodyReads;
        const bytesBeforeActive304 = env.parseStats.parsedBytes;
        const activeSecond = await readAccountSessionFollowRelations({ serverId: env.active.id, accountId: 'account-a' });
        expect(activeSecond).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-a', following: true, notificationLevel: 'none', includeInVoice: true }] },
        });
        expect(env.exchanges.at(-1)!.status).toBe(304);
        expect(env.exchanges.at(-1)!.bodyBytes).toBe(0);
        expect(env.parseStats.bodyReads).toBe(readsBeforeActive304);
        expect(env.parseStats.parsedBytes).toBe(bytesBeforeActive304);

        // 6. 401 and 403 revocation evict the ENTIRE target scope across routes without touching sibling Homes.
        const mutes1 = await readAccountSessionDeliveryMutedScopes({ serverId: env.target.id, accountId: 'account-target' });
        expect(mutes1).toEqual([{ kind: 'sender_session', sessionId: 'noisy-sess' }]);
        const readsBeforeMutes304 = env.parseStats.bodyReads;
        const bytesBeforeMutes304 = env.parseStats.parsedBytes;
        const mutes2 = await readAccountSessionDeliveryMutedScopes({ serverId: env.target.id, accountId: 'account-target' });
        expect(mutes2).toEqual([{ kind: 'sender_session', sessionId: 'noisy-sess' }]);
        const muteExchanges = env.exchanges.filter((e) => e.pathAndQuery === '/v2/account/session-delivery-mutes');
        expect(muteExchanges).toHaveLength(2);
        expect(muteExchanges[1]!.ifNoneMatch ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(muteExchanges[1]!.status).toBe(304);
        expect(muteExchanges[1]!.bodyBytes).toBe(0);
        expect(env.parseStats.bodyReads).toBe(readsBeforeMutes304);
        expect(env.parseStats.parsedBytes).toBe(bytesBeforeMutes304);

        for (const revokedStatus of [401, 403] as const) {
            // Ensure both /session-follows and /session-delivery-mutes are primed before revocation.
            await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
            await readAccountSessionDeliveryMutedScopes({ serverId: env.target.id, accountId: 'account-target' });

            env.state.forceStatusByPath.set('/v2/account/session-delivery-mutes', revokedStatus);
            expect(await readAccountSessionDeliveryMutedScopes({ serverId: env.target.id, accountId: 'account-target' })).toBeNull();
            env.state.forceStatusByPath.delete('/v2/account/session-delivery-mutes');

            expect(await readAccountSessionDeliveryMutedScopes({ serverId: env.target.id, accountId: 'account-target' }))
                .toEqual([{ kind: 'sender_session', sessionId: 'noisy-sess' }]);
            expect(env.exchanges.at(-1)!.ifNoneMatch).toBeNull();
            expect(env.exchanges.at(-1)!.status).toBe(200);

            // Sibling route /v2/account/session-follows in the SAME revoked scope was also evicted.
            await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
            expect(env.exchanges.at(-1)!.ifNoneMatch).toBeNull();
            expect(env.exchanges.at(-1)!.status).toBe(200);
        }

        // 7. Released-server unconditional 200 clears stale cached validators; unexpected 304 fails closed.
        env.state.emitEtag = false;
        env.state.followsByAccount.set('account-target', [
            { sessionId: 'sess-2', following: true, notificationLevel: 'important', includeInVoice: false },
        ]);
        const noEtagFirst = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        expect(noEtagFirst).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-2', following: true, notificationLevel: 'important', includeInVoice: false }] },
        });
        expect(env.exchanges.at(-1)!.status).toBe(200);
        expect(env.exchanges.at(-1)!.etag).toBeNull();

        // Next read against the released server must send no stale If-None-Match.
        const noEtagSecond = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        expect(noEtagSecond).toEqual({
            kind: 'ok',
            value: { follows: [{ sessionId: 'sess-2', following: true, notificationLevel: 'important', includeInVoice: false }] },
        });
        expect(env.exchanges.at(-1)!.ifNoneMatch).toBeNull();
        expect(env.exchanges.at(-1)!.status).toBe(200);

        // Corrupt 304 without cached validator fails closed.
        env.state.forceStatusByPath.set('/v2/account/session-follows', 304);
        const corrupt304 = await readAccountSessionFollowRelations({ serverId: env.target.id, accountId: 'account-target' });
        expect(corrupt304).toEqual({ kind: 'failed', error: 'unavailable' });
    });

    it('reuses 0-parsed-byte 304 responses across sessionFollowRulesApi and sessionFollowApi, invalidates both on writes and 403 revocation, and supports released-server unconditional 200', async () => {
        const env = await setupFollowEtagEnvironment();
        const { readSessionFollowRules } = await import('./sessionFollowRulesApi');
        const {
            sessionAutoFollowPreferencesGet,
            sessionAutoFollowPreferencesSet,
        } = await import('./sessionFollowApi');

        // 1. Cold readSessionFollowRules fetches both /v2/account/session-follow-rules and /v2/account/session-follow-preferences.
        const first = await readSessionFollowRules(env.target.id);
        expect(first.status).toBe('ready');
        if (first.status !== 'ready') throw new Error('expected ready follow rules');
        expect(first.rules).toHaveLength(1);
        expect(first.rules[0]!.ruleId).toBe('rule-alpha');
        expect(first.defaultPreferences).toEqual({ assigned: true, direct: false, team: true, group: false });

        const coldRulesExchange = env.exchanges.find((e) => e.pathAndQuery === '/v2/account/session-follow-rules')!;
        const coldPrefsExchange = env.exchanges.find((e) => e.pathAndQuery === '/v2/account/session-follow-preferences')!;
        expect(coldRulesExchange.status).toBe(200);
        expect(coldRulesExchange.etag ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(coldPrefsExchange.status).toBe(200);
        expect(coldPrefsExchange.etag ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        const readsAfterCold = env.parseStats.bodyReads;
        const bytesAfterCold = env.parseStats.parsedBytes;
        expect(readsAfterCold).toBe(2);
        expect(bytesAfterCold).toBeGreaterThan(0);

        // 2. Repeat unchanged readSessionFollowRules hits 0-parsed-byte 304 on BOTH endpoints.
        const second = await readSessionFollowRules(env.target.id);
        expect(second.status).toBe('ready');
        if (second.status !== 'ready') throw new Error('expected ready follow rules on 304');
        expect(second.rules).toHaveLength(1);
        expect(second.rules[0]!.ruleId).toBe('rule-alpha');
        expect(second.defaultPreferences).toEqual({ assigned: true, direct: false, team: true, group: false });

        const rulesExchanges = env.exchanges.filter((e) => e.pathAndQuery === '/v2/account/session-follow-rules');
        const prefsExchanges = env.exchanges.filter((e) => e.pathAndQuery === '/v2/account/session-follow-preferences');
        expect(rulesExchanges).toHaveLength(2);
        expect(rulesExchanges[1]!.ifNoneMatch ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(rulesExchanges[1]!.ifNoneMatch).toBe(coldRulesExchange.etag);
        expect(rulesExchanges[1]!.status).toBe(304);
        expect(rulesExchanges[1]!.bodyBytes).toBe(0);

        expect(prefsExchanges).toHaveLength(2);
        expect(prefsExchanges[1]!.ifNoneMatch ?? '').toMatch(STRONG_SHA256_ETAG_RE);
        expect(prefsExchanges[1]!.ifNoneMatch).toBe(coldPrefsExchange.etag);
        expect(prefsExchanges[1]!.status).toBe(304);
        expect(prefsExchanges[1]!.bodyBytes).toBe(0);
        expect(env.parseStats.bodyReads).toBe(readsAfterCold);
        expect(env.parseStats.parsedBytes).toBe(bytesAfterCold);

        // 3. Cross-module validator reuse: sessionAutoFollowPreferencesGet immediately hits 0-parsed-byte 304.
        const prefsDirect = await sessionAutoFollowPreferencesGet(env.target.id);
        expect(prefsDirect).toEqual({ kind: 'ok', value: { assigned: true, direct: false, team: true, group: false } });
        const prefsAfterDirect = env.exchanges.filter((e) => e.pathAndQuery === '/v2/account/session-follow-preferences');
        expect(prefsAfterDirect).toHaveLength(3);
        expect(prefsAfterDirect[2]!.ifNoneMatch).toBe(coldPrefsExchange.etag);
        expect(prefsAfterDirect[2]!.status).toBe(304);
        expect(prefsAfterDirect[2]!.bodyBytes).toBe(0);
        expect(env.parseStats.bodyReads).toBe(readsAfterCold);
        expect(env.parseStats.parsedBytes).toBe(bytesAfterCold);

        // 4. Writing preferences through sessionFollowApi invalidates the shared scope so readSessionFollowRules fetches fresh 200.
        const updatedPrefs = { assigned: false, direct: true, team: false, group: true };
        expect(await sessionAutoFollowPreferencesSet(env.target.id, updatedPrefs)).toEqual({ kind: 'ok', value: updatedPrefs });

        const afterWrite = await readSessionFollowRules(env.target.id);
        expect(afterWrite.status).toBe('ready');
        if (afterWrite.status !== 'ready') throw new Error('expected ready follow rules after write');
        expect(afterWrite.defaultPreferences).toEqual(updatedPrefs);

        const latestRulesExchange = env.exchanges.filter((e) => e.method === 'GET' && e.pathAndQuery === '/v2/account/session-follow-rules').at(-1)!;
        const latestPrefsExchange = env.exchanges.filter((e) => e.method === 'GET' && e.pathAndQuery === '/v2/account/session-follow-preferences').at(-1)!;
        expect(latestRulesExchange.ifNoneMatch).toBeNull();
        expect(latestRulesExchange.status).toBe(200);
        expect(latestPrefsExchange.ifNoneMatch).toBeNull();
        expect(latestPrefsExchange.status).toBe(200);

        // 5. 403 on /v2/account/session-follow-rules evicts the shared session-follow scope (preferences validator evicted too).
        env.state.forceStatusByPath.set('/v2/account/session-follow-rules', 403);
        const deniedRules = await readSessionFollowRules(env.target.id);
        expect(deniedRules).toEqual({ status: 'unavailable', reason: 'forbidden' });
        env.state.forceStatusByPath.delete('/v2/account/session-follow-rules');

        const prefsAfter403 = await sessionAutoFollowPreferencesGet(env.target.id);
        expect(prefsAfter403).toEqual({ kind: 'ok', value: updatedPrefs });
        expect(env.exchanges.at(-1)!.ifNoneMatch).toBeNull();
        expect(env.exchanges.at(-1)!.status).toBe(200);

        // 6. Released-server unconditional 200 clears rules & preferences validators cleanly.
        env.state.emitEtag = false;
        const releasedFirst = await readSessionFollowRules(env.target.id);
        expect(releasedFirst.status).toBe('ready');
        const releasedSecond = await readSessionFollowRules(env.target.id);
        expect(releasedSecond.status).toBe('ready');
        const releasedRulesEx = env.exchanges.filter((e) => e.method === 'GET' && e.pathAndQuery === '/v2/account/session-follow-rules').at(-1)!;
        const releasedPrefsEx = env.exchanges.filter((e) => e.method === 'GET' && e.pathAndQuery === '/v2/account/session-follow-preferences').at(-1)!;
        expect(releasedRulesEx.ifNoneMatch).toBeNull();
        expect(releasedRulesEx.status).toBe(200);
        expect(releasedPrefsEx.ifNoneMatch).toBeNull();
        expect(releasedPrefsEx.status).toBe(200);
    });

    it('gives the rules reader and a Settings page their own answer when they join one preferences read', async () => {
        const env = await setupFollowEtagEnvironment();
        const { readSessionFollowRules } = await import('./sessionFollowRulesApi');
        const { sessionAutoFollowPreferencesGet } = await import('./sessionFollowApi');
        const preferencesPath = '/v2/account/session-follow-preferences';
        const readRules = () => readSessionFollowRules(env.target.id);
        const readPage = () => sessionAutoFollowPreferencesGet(env.target.id);
        const preferences = { assigned: true, direct: false, team: true, group: false };
        // Each reader starts first once. Warm both so the joining read reaches the route while it is held.
        await readRules();
        await readPage();
        for (const first of ['rules', 'page'] as const) {
            const before = env.exchanges.filter((e) => e.pathAndQuery === preferencesPath).length;
            const requested = createDeferred<void>();
            const release = createDeferred<void>();
            env.state.holdNextGet = { path: preferencesPath, onRequested: () => requested.resolve(), release: release.promise };
            const leader = first === 'rules' ? readRules() : readPage();
            await requested.promise;
            const follower = first === 'rules' ? readPage() : readRules();
            await new Promise((resolve) => setTimeout(resolve, 20));
            release.resolve();
            const [led, joined] = await Promise.all([leader, follower]);
            const [rules, page] = first === 'rules' ? [led, joined] : [joined, led];
            expect(page, first).toEqual({ kind: 'ok', value: preferences });
            expect(rules, first).toMatchObject({ status: 'ready', defaultPreferences: preferences });
            expect(env.exchanges.filter((e) => e.pathAndQuery === preferencesPath), first).toHaveLength(before + 1);
        }
    });
});
