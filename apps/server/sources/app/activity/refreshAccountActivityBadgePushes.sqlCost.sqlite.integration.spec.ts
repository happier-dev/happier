import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const sendPushNotificationsAsync = vi.hoisted(() => vi.fn(
    async (messages: ReadonlyArray<{ to: string }>) => messages.map(() => ({ status: 'ok' })),
));

vi.mock('expo-server-sdk', () => {
    class Expo {
        static isExpoPushToken(token: unknown): boolean {
            return typeof token === 'string' && token.startsWith('ExponentPushToken[');
        }
        chunkPushNotifications(messages: ReadonlyArray<unknown>): ReadonlyArray<ReadonlyArray<unknown>> {
            return [messages];
        }
        async sendPushNotificationsAsync(chunk: ReadonlyArray<{ to: string }>) {
            return await sendPushNotificationsAsync(chunk);
        }
        async getPushNotificationReceiptsAsync() {
            return {};
        }
    }
    return { __esModule: true, Expo };
});

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    refreshAccountActivityBadgePushes,
    resetAccountActivityBadgeDeliveryMemoryForTests,
    scheduleTrackedSessionBadgeRefresh,
} from './refreshAccountActivityBadgePushes';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Activity badge refresh SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-badge-refresh-cost-', initAuth: false });
    }, 120_000);

    afterEach(async () => {
        sendPushNotificationsAsync.mockClear();
        resetAccountActivityBadgeDeliveryMemoryForTests();
        await db.accountPushToken.deleteMany();
        await db.accountSessionFollow.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.session.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('computes badge counts only for accounts with registered push tokens and batches coalesced session recipient discovery', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const tokenlessFollowers = [];
        for (let i = 0; i < 7; i++) {
            tokenlessFollowers.push(
                await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
            );
        }
        await db.accountPushToken.create({
            data: { accountId: owner.id, token: `ExponentPushToken[${owner.id}]` },
        });

        const sessions: Array<{ id: string }> = [];
        for (let i = 0; i < 6; i++) {
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 3 },
            });
            sessions.push(session);
            await db.sessionGrant.createMany({
                data: tokenlessFollowers.map((follower) => ({
                    principalKind: 'account',
                    sessionId: session.id,
                    accountId: follower.id,
                    createdByAccountId: owner.id,
                    accessLevel: 'view' as const,
                    canApprovePermissions: false,
                })),
            });
            await db.accountSessionFollow.createMany({
                data: tokenlessFollowers.map((follower) => ({
                    sessionId: session.id,
                    accountId: follower.id,
                    following: true,
                    hasPersistentFollow: true,
                    followPolicy: JSON.stringify({ preset: 'important' }),
                })),
            });
        }

        // 1. Direct refresh with 8 accounts where only 1 has a push token: must NOT compute badges for the 7 tokenless accounts.
        const allAccountIds = [owner.id, ...tokenlessFollowers.map((a) => a.id)];
        const { summary: directSummary } = await captureSqlTelemetry(() =>
            refreshAccountActivityBadgePushes({ accountIds: allAccountIds }),
        );
        expect(sendPushNotificationsAsync).toHaveBeenCalledTimes(1);
        const directSessionSelects = countTableVerb(directSummary!, 'SELECT', 'Session');
        const directDiag = `direct sql=${directSummary!.sqlCount} orm=${directSummary!.ormCount} tx=${directSummary!.txCount} sessSel=${directSessionSelects} fp=${JSON.stringify(directSummary!.sqlFingerprints)}`;

        // 2. Coalesced multi-session drain across 6 sessions: must batch Session & AccountSessionFollow discovery (O(1), not O(6)).
        sendPushNotificationsAsync.mockClear();
        resetAccountActivityBadgeDeliveryMemoryForTests();
        const { summary: coalescedSummary } = await captureSqlTelemetry(async () => {
            for (const session of sessions) {
                scheduleTrackedSessionBadgeRefresh({ badgeAttentionChanged: true, sessionId: session.id });
            }
            await vi.waitFor(() => {
                expect(sendPushNotificationsAsync).toHaveBeenCalledTimes(1);
            }, { timeout: 10_000 });
        });
        const coalescedSessionSelects = countTableVerb(coalescedSummary!, 'SELECT', 'Session');
        const coalescedFollowSelects = countTableVerb(coalescedSummary!, 'SELECT', 'AccountSessionFollow');
        const coalescedDiag = `coalesced sql=${coalescedSummary!.sqlCount} orm=${coalescedSummary!.ormCount} tx=${coalescedSummary!.txCount} sessSel=${coalescedSessionSelects} followSel=${coalescedFollowSelects} fp=${JSON.stringify(coalescedSummary!.sqlFingerprints)}`;

        // Assert both contracts after collecting both diagnostics.
        expect(directSummary!.ormCount, `${directDiag} || ${coalescedDiag}`).toBeLessThanOrEqual(12);
        expect(directSessionSelects, directDiag).toBeLessThanOrEqual(2);
        expect(coalescedFollowSelects, coalescedDiag).toBeLessThanOrEqual(2);
        expect(coalescedSessionSelects, coalescedDiag).toBeLessThanOrEqual(4);
    });
});
