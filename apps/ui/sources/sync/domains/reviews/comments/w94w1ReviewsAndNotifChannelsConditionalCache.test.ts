import { beforeEach, describe, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import {
    NOTIFICATION_CHANNELS_ROUTE_V1,
    NotificationChannelCatalogReadResponseV1Schema,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import {
    invalidateNotificationChannelCatalogConditionalCache,
    readNotificationChannelCatalogRowInContext,
    writeNotificationChannelCatalogInContext,
    type NotificationChannelCatalogAccountContext,
} from '@/sync/api/account/apiNotificationChannelCatalog';
import { createReviewCommentsHttpActionExecutor } from './api';

const plainWritePolicy = admitAccountWritePolicy({ mode: 'plain' });

function makeComment(overrides: Partial<ReviewCommentV1> = {}): ReviewCommentV1 {
    return {
        v: 1,
        id: overrides.id ?? 'comment-1',
        accountId: overrides.accountId ?? 'account-a',
        projectId: overrides.projectId ?? 'project-1',
        anchor: overrides.anchor ?? { kind: 'file', filePath: 'src/app.ts' },
        snapshot: { kind: 'none', capturedAt: 1 },
        body: overrides.body ?? 'Finding body',
        bodyVersion: 1,
        edits: [],
        author: overrides.author ?? { kind: 'user', userId: overrides.accountId ?? 'account-a' },
        state: overrides.state ?? 'open',
        flags: {},
        dispositions: {},
        threadId: overrides.threadId ?? overrides.id ?? 'comment-1',
        transitions: [{
            transitionId: 'tr-1',
            toState: overrides.state ?? 'open',
            transitionedAt: 1,
            transitionedBy: { kind: 'user', userId: overrides.accountId ?? 'account-a' },
            serverRevision: 1,
        }],
        createdAt: 1,
        updatedAt: 1,
        serverRevision: 1,
        ...overrides,
    };
}

function makeStoredComment(overrides: Partial<ReviewCommentV1> = {}) {
    const comment = makeComment(overrides);
    const split = splitReviewCommentV1(comment);
    return {
        v: 1 as const,
        structural: split.structural,
        sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' }),
    };
}

function makeResponseWithEtag(body: unknown, etag: string): Response {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json', etag },
    });
}

function makeNotModifiedResponse(etag: string): Response {
    const response = new Response(null, { status: 304, headers: { etag } });
    // Assert zero response.json() calls on 304 hits.
    Object.defineProperty(response, 'json', {
        value: () => {
            throw new Error('response.json() must not be called on 304 Not Modified');
        },
    });
    return response;
}

function readIfNoneMatch(init: RequestInit | undefined): string | null {
    if (!init?.headers) return null;
    if (init.headers instanceof Headers) return init.headers.get('if-none-match');
    if (Array.isArray(init.headers)) {
        return init.headers.find(([k]) => k.toLowerCase() === 'if-none-match')?.[1] ?? null;
    }
    const entry = Object.entries(init.headers).find(([k]) => k.toLowerCase() === 'if-none-match');
    return entry ? String(entry[1]) : null;
}

describe('W94-W1 UI httpConditionalCache: review comments (strict per-principal isolation) & notification channels', () => {
    beforeEach(() => {
        resetHttpConditionalCacheForTests();
    });

    it('sends If-None-Match and reuses cached wire payload on 304 for GET /v1/reviews/comments and GET /v1/reviews/comments/:commentId', async () => {
        const storedA = makeStoredComment({ id: 'comment-1', accountId: 'account-a', body: 'Principal A finding' });
        const listIfNoneMatches: Array<string | null> = [];
        const detailIfNoneMatches: Array<string | null> = [];

        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const inm = readIfNoneMatch(init);
            if (path.startsWith('/v1/reviews/comments?')) {
                listIfNoneMatches.push(inm);
                if (inm === '"etag-list-a"') return makeNotModifiedResponse('"etag-list-a"');
                return makeResponseWithEtag({ items: [storedA], cursor: null }, '"etag-list-a"');
            }
            if (path.startsWith('/v1/reviews/comments/comment-1')) {
                detailIfNoneMatches.push(inm);
                if (inm === '"etag-detail-a"') return makeNotModifiedResponse('"etag-detail-a"');
                return makeResponseWithEtag({ comment: storedA }, '"etag-detail-a"');
            }
            throw new Error(`Unexpected path: ${path}`);
        });

        const execute = createReviewCommentsHttpActionExecutor({
            request: request as any,
            accountId: 'account-a',
            serverId: 'server-1',
            credentials: { token: 'token-account-a', secret: 'secret-a' },
            principalScope: 'authority:account',
            resolveEventStorageContext: async () => ({ accountId: 'account-a', mode: 'plain', writePolicy: plainWritePolicy }),
        });

        const list1 = await execute('reviews.comments.list', { projectId: 'project-1' }) as { items: ReviewCommentV1[] };
        const list2 = await execute('reviews.comments.list', { projectId: 'project-1' }) as { items: ReviewCommentV1[] };
        expect(list1.items.map((c) => c.body)).toEqual(['Principal A finding']);
        expect(list2.items.map((c) => c.body)).toEqual(['Principal A finding']);
        expect(listIfNoneMatches).toEqual([null, '"etag-list-a"']);

        const detail1 = await execute('reviews.comments.get', { commentId: 'comment-1' }) as { comment: ReviewCommentV1 };
        const detail2 = await execute('reviews.comments.get', { commentId: 'comment-1' }) as { comment: ReviewCommentV1 };
        expect(detail1.comment.body).toBe('Principal A finding');
        expect(detail2.comment.body).toBe('Principal A finding');
        expect(detailIfNoneMatches).toEqual([null, '"etag-detail-a"']);
    });

    it('strictly isolates review-comment conditional cache across distinct principals (same Account, different principalScope/token, different Account, and fail-closed dynamic prepareRequest)', async () => {
        const storedForUser = makeStoredComment({ id: 'comment-shared', accountId: 'account-a', body: 'User-visible body' });
        const storedForAgent = makeStoredComment({ id: 'comment-shared', accountId: 'account-a', body: 'Agent-visible body' });
        const storedForAccountB = makeStoredComment({ id: 'comment-shared', accountId: 'account-b', body: 'Account-B body' });

        const seenByPrincipal: Record<string, Array<string | null>> = {
            user: [],
            agent: [],
            apiToken: [],
            accountB: [],
            dynamicPrep: [],
        };

        const makeReq = (label: keyof typeof seenByPrincipal, stored: ReturnType<typeof makeStoredComment>, etag: string) =>
            vi.fn(async (_path: string, init?: RequestInit) => {
                const inm = readIfNoneMatch(init);
                seenByPrincipal[label]!.push(inm);
                if (inm === etag) return makeNotModifiedResponse(etag);
                return makeResponseWithEtag({ items: [stored], cursor: null }, etag);
            });

        const userExec = createReviewCommentsHttpActionExecutor({
            request: makeReq('user', storedForUser, '"etag-user"') as any,
            accountId: 'account-a',
            serverId: 'server-1',
            credentials: { token: 'token-account-a', secret: 'secret-a' },
            principalScope: 'authority:account',
            resolveEventStorageContext: async () => ({ accountId: 'account-a', mode: 'plain', writePolicy: plainWritePolicy }),
        });
        const agentExec = createReviewCommentsHttpActionExecutor({
            request: makeReq('agent', storedForAgent, '"etag-agent"') as any,
            accountId: 'account-a',
            serverId: 'server-1',
            credentials: { token: 'token-account-a', secret: 'secret-a' },
            principalScope: 'agent:session-1:claude',
            resolveEventStorageContext: async () => ({ accountId: 'account-a', mode: 'plain', writePolicy: plainWritePolicy }),
        });
        const apiTokenExec = createReviewCommentsHttpActionExecutor({
            request: makeReq('apiToken', storedForAgent, '"etag-api-token"') as any,
            accountId: 'account-a',
            serverId: 'server-1',
            credentials: { token: 'token-api-restricted', secret: 'secret-a' },
            principalScope: 'authority:api_token',
            resolveEventStorageContext: async () => ({ accountId: 'account-a', mode: 'plain', writePolicy: plainWritePolicy }),
        });
        const accountBExec = createReviewCommentsHttpActionExecutor({
            request: makeReq('accountB', storedForAccountB, '"etag-account-b"') as any,
            accountId: 'account-b',
            serverId: 'server-1',
            credentials: { token: 'token-account-b', secret: 'secret-b' },
            principalScope: 'authority:account',
            resolveEventStorageContext: async () => ({ accountId: 'account-b', mode: 'plain', writePolicy: plainWritePolicy }),
        });
        // Dynamic prepareRequest (principalScope: null) MUST fail closed and never read or write conditional cache.
        const dynamicPrepExec = createReviewCommentsHttpActionExecutor({
            request: makeReq('dynamicPrep', storedForUser, '"etag-user"') as any,
            accountId: 'account-a',
            serverId: 'server-1',
            credentials: { token: 'token-account-a', secret: 'secret-a' },
            principalScope: null,
            resolveEventStorageContext: async () => ({ accountId: 'account-a', mode: 'plain', writePolicy: plainWritePolicy }),
        });

        // Warm user principal cache.
        const user1 = await userExec('reviews.comments.list', { projectId: 'project-1' }) as { items: ReviewCommentV1[] };
        expect(user1.items[0]?.body).toBe('User-visible body');

        // Agent principal on the EXACT SAME Account + Server + URL must NOT send User's ETag or receive User's cached body!
        const agent1 = await agentExec('reviews.comments.list', { projectId: 'project-1' }) as { items: ReviewCommentV1[] };
        expect(agent1.items[0]?.body).toBe('Agent-visible body');
        expect(seenByPrincipal.agent).toEqual([null]);

        // API token principal on the EXACT SAME Account + Server + URL must NOT reuse User's or Agent's ETag!
        const api1 = await apiTokenExec('reviews.comments.list', { projectId: 'project-1' }) as { items: ReviewCommentV1[] };
        expect(api1.items[0]?.body).toBe('Agent-visible body');
        expect(seenByPrincipal.apiToken).toEqual([null]);

        // Account B on the EXACT SAME Server + URL must NOT reuse Account A's ETag!
        const accountB1 = await accountBExec('reviews.comments.list', { projectId: 'project-1' }) as { items: ReviewCommentV1[] };
        expect(accountB1.items[0]?.body).toBe('Account-B body');
        expect(seenByPrincipal.accountB).toEqual([null]);

        // Dynamic prepareRequest (principalScope: null) must NEVER hit cache even after User warmed it, and never populate it.
        await dynamicPrepExec('reviews.comments.list', { projectId: 'project-1' });
        await dynamicPrepExec('reviews.comments.list', { projectId: 'project-1' });
        expect(seenByPrincipal.dynamicPrep).toEqual([null, null]);

        // Each isolated principal still gets its OWN 304 on repeat!
        await userExec('reviews.comments.list', { projectId: 'project-1' });
        await agentExec('reviews.comments.list', { projectId: 'project-1' });
        expect(seenByPrincipal.user).toEqual([null, '"etag-user"']);
        expect(seenByPrincipal.agent).toEqual([null, '"etag-agent"']);
    });

    it('evicts review-comment cache entry on 403/404 and invalidates on mutation', async () => {
        const storedV1 = makeStoredComment({ id: 'comment-1', accountId: 'account-a', body: 'Body v1' });
        const storedV2 = makeStoredComment({ id: 'comment-1', accountId: 'account-a', body: 'Body v2' });
        const listIfNoneMatches: Array<string | null> = [];
        let phase: 'v1' | 'denied' | 'v2' = 'v1';

        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const method = (init?.method ?? 'GET').toUpperCase();
            if (method === 'GET' && path.startsWith('/v1/reviews/comments?')) {
                const inm = readIfNoneMatch(init);
                listIfNoneMatches.push(inm);
                if (phase === 'denied') {
                    return new Response(JSON.stringify({ error: 'review_comment_not_found', message: 'Not found' }), {
                        status: 404,
                        headers: { 'content-type': 'application/json' },
                    });
                }
                if (phase === 'v1' && inm === '"etag-v1"') return makeNotModifiedResponse('"etag-v1"');
                if (phase === 'v1') return makeResponseWithEtag({ items: [storedV1], cursor: null }, '"etag-v1"');
                return makeResponseWithEtag({ items: [storedV2], cursor: null }, '"etag-v2"');
            }
            if (method === 'PATCH' && path === '/v1/reviews/comments/comment-1') {
                phase = 'v2';
                return makeResponseWithEtag({ comment: makeComment({ id: 'comment-1', accountId: 'account-a', body: 'Body v2', bodyVersion: 2, serverRevision: 2 }) }, '"unused"');
            }
            throw new Error(`Unexpected request ${method} ${path}`);
        });

        const execute = createReviewCommentsHttpActionExecutor({
            request: request as any,
            accountId: 'account-a',
            serverId: 'server-1',
            credentials: { token: 'token-account-a', secret: 'secret-a' },
            principalScope: 'authority:account',
            resolveEventStorageContext: async () => ({ accountId: 'account-a', mode: 'plain', writePolicy: plainWritePolicy }),
        });

        await execute('reviews.comments.list', { projectId: 'project-1' });
        await execute('reviews.comments.list', { projectId: 'project-1' });
        expect(listIfNoneMatches).toEqual([null, '"etag-v1"']);

        // 404 must evict the cached validator so next GET does NOT send stale If-None-Match.
        phase = 'denied';
        await expect(execute('reviews.comments.list', { projectId: 'project-1' })).rejects.toThrow();
        phase = 'v1';
        await execute('reviews.comments.list', { projectId: 'project-1' });
        expect(listIfNoneMatches).toEqual([null, '"etag-v1"', '"etag-v1"', null]);

        // Mutation invalidates cached GET entries so post-mutation GET sends no stale If-None-Match.
        await execute('reviews.comments.edit', {
            projectId: 'project-1',
            commentId: 'comment-1',
            nextBody: 'Body v2',
            expectedBodyVersion: 1,
            expectedServerRevision: 1,
            clientMutationId: 'mut-edit-1',
        });
        const afterEdit = await execute('reviews.comments.list', { projectId: 'project-1' }) as { items: ReviewCommentV1[] };
        expect(afterEdit.items[0]?.body).toBe('Body v2');
        expect(listIfNoneMatches).toEqual([null, '"etag-v1"', '"etag-v1"', null, null]);
    });

    it.each(['no-validator', 'http-not-found'] as const)('a retired notification read cannot clear the replacement validator (%s)', async (result) => {
        const retired = createDeferred<Response>();
        const row = { status: 'absent' };
        const validators: Array<string | null> = [];
        const context = {
            accountId: 'notif-account',
            serverId: 'notif-home',
            token: 'notif-bearer',
            isCurrent: () => true,
            request: async (_path: string, init?: RequestInit) => {
                validators.push(readIfNoneMatch(init));
                if (validators.length === 1) return retired.promise;
                if (validators.length === 2) return makeResponseWithEtag(row, '"new"');
                return validators.at(-1) === '"new"' ? makeNotModifiedResponse('"new"') : Response.json(row);
            },
        };
        const read = () => readNotificationChannelCatalogRowInContext(context);
        const old = read().then(value => ({ value }), error => ({ error }));
        invalidateNotificationChannelCatalogConditionalCache(context);
        await expect(read()).resolves.toEqual(row);
        if (result === 'no-validator') {
            retired.resolve(Response.json(row));
            expect(await old).toEqual({ value: row });
        } else {
            retired.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
            expect(await old).toMatchObject({ error: { code: 'unsupported' } });
        }
        await expect(read()).resolves.toEqual(row);
        expect(validators).toEqual([null, null, '"new"']);
    });

    it('caches GET /v1/account/entity-rows/notification-channels per account with 304 reuse, isolates accounts & unscoped callers, and invalidates on write', async () => {
        const rowA = NotificationChannelCatalogReadResponseV1Schema.parse({
            status: 'present',
            revision: 3,
            content: {
                t: 'plain',
                v: {
                    v: 1,
                    channels: [{
                        v: 1,
                        id: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID,
                        kind: 'expo_push',
                        enabled: true,
                        topics: { ready: true, permissionRequest: true, userActionRequest: true },
                        readyIncludeMessageText: true,
                    }],
                },
            },
        });
        const rowB = NotificationChannelCatalogReadResponseV1Schema.parse({ status: 'absent' });

        const seenA: Array<string | null> = [];
        const seenB: Array<string | null> = [];
        const seenUnscoped: Array<string | null> = [];

        const requestA = vi.fn(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }));
            }
            if (path === '/v1/account/encryption') {
                return Response.json({ mode: 'plain', updatedAt: 0 });
            }
            expect(path).toBe(NOTIFICATION_CHANNELS_ROUTE_V1);
            if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
                return new Response(JSON.stringify({ status: 'updated', revision: 4, cursor: 4 }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            const inm = readIfNoneMatch(init);
            seenA.push(inm);
            if (inm === '"etag-notif-a"') return makeNotModifiedResponse('"etag-notif-a"');
            return makeResponseWithEtag(rowA, '"etag-notif-a"');
        });
        const requestB = vi.fn(async (_path: string, init?: RequestInit) => {
            const inm = readIfNoneMatch(init);
            seenB.push(inm);
            if (inm === '"etag-notif-b"') return makeNotModifiedResponse('"etag-notif-b"');
            return makeResponseWithEtag(rowB, '"etag-notif-b"');
        });
        const requestUnscoped = vi.fn(async (_path: string, init?: RequestInit) => {
            seenUnscoped.push(readIfNoneMatch(init));
            return makeResponseWithEtag(rowA, '"etag-unscoped"');
        });

        const ctxA = {
            request: requestA,
            isCurrent: () => true,
            accountId: 'account-a',
            serverId: 'server-1',
            credentials: { token: 'token-a', secret: '' },
        };
        const ctxB = {
            request: requestB,
            isCurrent: () => true,
            accountId: 'account-b',
            serverId: 'server-1',
            credentials: { token: 'token-b', secret: '' },
        };

        // Account A first read (200 + ETag) -> second read (If-None-Match + 304 without json()).
        const a1 = await readNotificationChannelCatalogRowInContext(ctxA);
        const a2 = await readNotificationChannelCatalogRowInContext(ctxA);
        expect(a1).toEqual(rowA);
        expect(a2).toEqual(rowA);
        expect(seenA).toEqual([null, '"etag-notif-a"']);

        // Account B on the exact same route NEVER receives Account A's ETag or cached row.
        const b1 = await readNotificationChannelCatalogRowInContext(ctxB);
        expect(b1).toEqual(rowB);
        expect(seenB).toEqual([null]);

        // Unscoped caller (no accountId / credentials / token) fails closed and never caches.
        await readNotificationChannelCatalogRowInContext({ request: requestUnscoped, isCurrent: () => true });
        await readNotificationChannelCatalogRowInContext({ request: requestUnscoped, isCurrent: () => true });
        expect(seenUnscoped).toEqual([null, null]);

        // Mutation via writeNotificationChannelCatalogInContext invalidates Account A's cached validator.
        const accountCtxA = {
            accountId: 'account-a',
            serverId: 'server-1',
            endpointUrl: 'https://home.example.test',
            credentials: { token: 'token-a', secret: '' },
            request: requestA,
            assertCurrent: () => {},
            accountLifetime: { scope: { serverId: 'server-1', accountId: 'account-a' }, isCurrent: () => true },
            resolveAccountMode: async () => 'plain' as const,
            resolveAccountEncryption: async () => ({
                encryption: {} as any,
                identity: { mode: 'plain' as const, updatedAt: 0, accountScopedWriteV2At: null },
            }),
        } as unknown as NotificationChannelCatalogAccountContext;
        // Direct mutation invalidation check using plain mode write helper:
        await expect(writeNotificationChannelCatalogInContext(accountCtxA, {
            record: { v: 1, channels: [] },
            expectedRevision: 3,
        })).resolves.toMatchObject({ status: 'updated', revision: 4 });

        await readNotificationChannelCatalogRowInContext(ctxA);
        expect(seenA).toEqual([null, '"etag-notif-a"', null]);
    });
});
