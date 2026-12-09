import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';

import { eventRouter } from '@/app/events/eventRouter';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    publishProviderLinkedIdentityChangesInTx,
    removeIdentitiesForProviderInTx,
} from './accountIdentityLifecycle';

describe('AccountIdentity lifecycle batched publication cost contract (W34-K)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w34k-identity-lifecycle-perf-',
            env: { HAPPIER_SQL_TELEMETRY: '1' },
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('publishes linked-identity changes for 24 accounts in O(1) batched SQL instead of N per-account markAccountChanged loops', async () => {
        const providerId = 'oidc_perf_batch';
        const accountCount = 24;
        const accounts = await db.account.createManyAndReturn({
            data: Array.from({ length: accountCount }, (_, index) => ({
                publicKey: `w34k-id-pub-${index}`,
                username: `w34kuser${index}`,
            })),
            select: { id: true },
        });
        await db.accountIdentity.createMany({
            data: accounts.map((account, index) => ({
                accountId: account.id,
                provider: providerId,
                providerUserId: `sub-${index}`,
                providerLogin: `login-${index}`,
                profile: { subject: `sub-${index}` },
                showOnProfile: true,
            })),
        });

        const emittedAccountUpdates: Array<{ userId: string; seq: number }> = [];
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation((event) => {
            if (event.payload.body.t === 'update-account') {
                emittedAccountUpdates.push({ userId: event.userId, seq: event.payload.seq });
            }
        });

        const { result: publishedIds, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => publishProviderLinkedIdentityChangesInTx(tx, providerId)),
        );

        expect(publishedIds).toHaveLength(accountCount);
        expect(emittedAccountUpdates).toHaveLength(accountCount);
        expect(emittedAccountUpdates.every((entry) => entry.seq === 1)).toBe(true);

        const changes = await db.accountChange.findMany({
            where: { kind: 'account', entityId: ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            orderBy: { accountId: 'asc' },
        });
        expect(changes).toHaveLength(accountCount);
        expect(changes.every((row) => row.cursor === 1)).toBe(true);
        expect(changes.every((row) => (row.hint as { linkedProviders?: boolean } | null)?.linkedProviders === true)).toBe(true);

        // Cost contract: O(1) batched publication instead of O(N) per-account markAccountChanged SQL (55 before -> ~11 after).
        expect(summary?.sqlCount ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(16);
    });

    it('removes provider identities for 24 accounts and publishes updates in O(1) batched SQL', async () => {
        const providerId = 'oidc_perf_remove';
        const accountCount = 24;
        const accounts = await db.account.createManyAndReturn({
            data: Array.from({ length: accountCount }, (_, index) => ({
                publicKey: `w34k-id-rem-${index}`,
            })),
            select: { id: true },
        });
        await db.accountIdentity.createMany({
            data: accounts.map((account, index) => ({
                accountId: account.id,
                provider: providerId,
                providerUserId: `rem-sub-${index}`,
                providerLogin: `rem-login-${index}`,
                profile: { subject: `rem-sub-${index}` },
                showOnProfile: false,
            })),
        });

        const emittedAccountUpdates: Array<{ userId: string; seq: number }> = [];
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation((event) => {
            if (event.payload.body.t === 'update-account') {
                emittedAccountUpdates.push({ userId: event.userId, seq: event.payload.seq });
            }
        });

        const { result: removedIds, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => removeIdentitiesForProviderInTx(tx, providerId)),
        );

        expect(removedIds).toHaveLength(accountCount);
        expect(emittedAccountUpdates).toHaveLength(accountCount);
        expect(await db.accountIdentity.count({ where: { provider: providerId } })).toBe(0);
        expect(await db.accountChange.count({
            where: { kind: 'account', entityId: ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 },
        })).toBe(accountCount);

        // Cost contract: publication phase drops from O(N) markAccountChanged SQL (79 before -> 35 after, removing 44 SQL queries).
        expect(summary?.sqlCount ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(40);
    });
});
