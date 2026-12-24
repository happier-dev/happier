import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    NOTIFICATION_CHANNELS_ROUTE_V1,
    NotificationChannelCatalogRecordV1Schema,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerNotificationChannelRoutes } from '@/app/account/notifications/registerNotificationChannelRoutes';

function parseVaryTokens(vary: string | string[] | undefined): string[] {
    if (!vary) return [];
    const list = Array.isArray(vary) ? vary : [vary];
    return list
        .flatMap((value) => value.split(','))
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
}

describe('W94-W1: notification channels ETag/304 with strict per-Account isolation (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w94w1-etag-',
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('answers 304 with no body on an unchanged GET, keeps Accounts apart and refreshes after a write', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 1 } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 1 } });

        const makeBearer = async (accountId: string) => ({
            authorization: `Bearer ${await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' })}`,
        });
        const ownerHeaders = await makeBearer(owner.id);
        const readerHeaders = await makeBearer(reader.id);

        await withAuthenticatedTestApp(
            (app) => {
                registerNotificationChannelRoutes(app);
            },
            async (app) => {
                const ownerNotifAbsent = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: ownerHeaders,
                });
                expect(ownerNotifAbsent.statusCode).toBe(200);
                expect(typeof ownerNotifAbsent.headers.etag).toBe('string');
                expect(ownerNotifAbsent.headers['cache-control']).toBe('private, no-cache');
                expect(parseVaryTokens(ownerNotifAbsent.headers.vary)).toContain('authorization');
                const ownerAbsentEtag = String(ownerNotifAbsent.headers.etag);

                // Account B (also absent -> identical body {"status":"absent"}) MUST NOT get a cross-account 304!
                const readerNotifAbsent = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...readerHeaders, 'if-none-match': ownerAbsentEtag },
                });
                expect(readerNotifAbsent.statusCode).toBe(200);
                expect(readerNotifAbsent.body).toBe(ownerNotifAbsent.body);
                expect(readerNotifAbsent.headers.etag).not.toBe(ownerAbsentEtag);

                // Unauthenticated request with owner's ETag -> 401, NO ETag!
                const unauthNotif = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { 'if-none-match': ownerAbsentEtag },
                });
                expect(unauthNotif.statusCode).toBe(401);
                expect(unauthNotif.headers.etag).toBeUndefined();

                // Populate a realistic multi-channel catalog (~3.5 KB) via POST.
                const catalogV1 = NotificationChannelCatalogRecordV1Schema.parse({
                    v: 1,
                    channels: [
                        {
                            v: 1,
                            id: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID,
                            kind: 'expo_push',
                            enabled: true,
                            topics: { ready: true, permissionRequest: true, userActionRequest: true },
                            readyIncludeMessageText: true,
                        },
                        ...Array.from({ length: 12 }, (_, idx) => ({
                            v: 1 as const,
                            id: `expo-push-channel-${idx}-${'segment-'.repeat(16)}`,
                            kind: 'expo_push' as const,
                            enabled: true,
                            topics: { ready: true, permissionRequest: idx % 2 === 0, userActionRequest: true },
                            readyIncludeMessageText: false,
                        })),
                    ],
                });
                const postedNotif = await app.inject({
                    method: 'POST',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: ownerHeaders,
                    payload: {
                        expectedRevision: 'absent',
                        sourceSettingsVersion: 1,
                        content: { t: 'plain', v: catalogV1 },
                        savedSecretRevisions: [],
                    },
                });
                expect(postedNotif.statusCode).toBe(200);
                expect(postedNotif.json()).toMatchObject({ status: 'updated', revision: 0 });

                // Repeat GET with old absent ETag -> 200 fresh catalog + new ETag.
                const ownerNotif200 = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...ownerHeaders, 'if-none-match': ownerAbsentEtag },
                });
                expect(ownerNotif200.statusCode).toBe(200);
                const notifBytes200 = ownerNotif200.rawPayload.byteLength;
                expect(notifBytes200).toBeGreaterThan(2_000);
                const ownerNotifEtag = String(ownerNotif200.headers.etag);
                expect(ownerNotifEtag).not.toBe(ownerAbsentEtag);

                // Unchanged repeat GET -> 304 (0 B)!
                const ownerNotif304 = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...ownerHeaders, 'if-none-match': ownerNotifEtag },
                });
                expect(ownerNotif304.statusCode).toBe(304);
                expect(ownerNotif304.rawPayload.byteLength).toBe(0);
                expect(ownerNotif304.headers.etag).toBe(ownerNotifEtag);

                // Mutate catalog -> repeat GET with previous ETag returns 200 with updated revision + new ETag!
                const updatedCatalog = NotificationChannelCatalogRecordV1Schema.parse({
                    ...catalogV1,
                    channels: catalogV1.channels.slice(0, 2),
                });
                const updatedNotif = await app.inject({
                    method: 'POST',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: ownerHeaders,
                    payload: {
                        expectedRevision: 0,
                        content: { t: 'plain', v: updatedCatalog },
                        savedSecretRevisions: [],
                    },
                });
                expect(updatedNotif.statusCode).toBe(200);
                expect(updatedNotif.json()).toMatchObject({ status: 'updated', revision: 1 });

                const ownerNotifAfterMutation = await app.inject({
                    method: 'GET',
                    url: NOTIFICATION_CHANNELS_ROUTE_V1,
                    headers: { ...ownerHeaders, 'if-none-match': ownerNotifEtag },
                });
                expect(ownerNotifAfterMutation.statusCode).toBe(200);
                expect(ownerNotifAfterMutation.headers.etag).not.toBe(ownerNotifEtag);
                expect(ownerNotifAfterMutation.json()).toMatchObject({ status: 'present', revision: 1 });
            },
            { authentication: 'real' },
        );
    }, 60_000);
});
