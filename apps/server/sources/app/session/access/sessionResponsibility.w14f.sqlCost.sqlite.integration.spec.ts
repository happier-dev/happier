import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { clearSessionResponsibilitiesForAccountRemovalInTx } from './sessionResponsibilityService';

describe('clearSessionResponsibilitiesForAccountRemovalInTx SQL cost contract (W14-F)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w14f-responsibility-cost-',
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('batches recipient resolution and AccountChange publication across N=25 Sessions in O(1) SQL', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const departing = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const peer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

        const N = 25;
        const sessionIds: string[] = [];
        for (let i = 0; i < N; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: owner.id,
                    responsibleAccountId: departing.id,
                    tag: randomUUID(),
                    encryptionMode: 'plain',
                    metadata: '{}',
                },
            });
            sessionIds.push(session.id);
            await db.sessionGrant.createMany({
                data: [
                    {
                        principalKind: 'account',
                        sessionId: session.id,
                        createdByAccountId: owner.id,
                        accountId: departing.id,
                        accessLevel: 'edit',
                    },
                    {
                        principalKind: 'account',
                        sessionId: session.id,
                        createdByAccountId: owner.id,
                        accountId: peer.id,
                        accessLevel: 'view',
                    },
                ],
            });
        }

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => clearSessionResponsibilitiesForAccountRemovalInTx(tx, { accountId: departing.id })),
        );

        const stillAssigned = await db.session.count({ where: { responsibleAccountId: departing.id } });
        expect(stillAssigned).toBe(0);

        // Surviving readers (owner + peer) both received all N change rows with the cleared hint; departing received 0.
        const ownerChanges = await db.accountChange.findMany({
            where: { accountId: owner.id, kind: 'session', entityId: { in: sessionIds } },
            select: { entityId: true, hint: true },
        });
        const peerChanges = await db.accountChange.findMany({
            where: { accountId: peer.id, kind: 'session', entityId: { in: sessionIds } },
            select: { entityId: true, hint: true },
        });
        const departingChanges = await db.accountChange.count({ where: { accountId: departing.id } });
        expect(ownerChanges).toHaveLength(N);
        expect(peerChanges).toHaveLength(N);
        expect(departingChanges).toBe(0);
        expect(ownerChanges[0]?.hint).toMatchObject({ responsibleAccountId: null, responsibleAccount: null });

        // Before optimization: O(N) loop calling resolveCurrentSessionRecipientAccountIdsInTx + markCurrentSessionReadersChanged
        // (~180+ ORM queries for N=25).
        // After optimization: O(1) batched recipient census + batched markAccountProjectionChanges (<= 25 ORM calls).
        expect(summary?.ormCount ?? Infinity).toBeLessThanOrEqual(25);
    });
});
