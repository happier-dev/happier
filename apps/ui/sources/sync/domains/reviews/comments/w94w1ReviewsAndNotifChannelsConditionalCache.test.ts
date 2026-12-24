import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    NOTIFICATION_CHANNELS_ROUTE_V1,
    NotificationChannelCatalogReadResponseV1Schema,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import {
    invalidateNotificationChannelCatalogConditionalCache,
    readNotificationChannelCatalogRowInContext,
    writeNotificationChannelCatalogInContext,
    type NotificationChannelCatalogAccountContext,
} from '@/sync/api/account/apiNotificationChannelCatalog';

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

describe('W94-W1 UI httpConditionalCache: notification channels', () => {
    beforeEach(() => {
        resetHttpConditionalCacheForTests();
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
