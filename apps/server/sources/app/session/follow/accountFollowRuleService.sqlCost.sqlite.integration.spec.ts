import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildSessionFollowRulePhysicalKeyV1, SessionFollowRuleStoredRowV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import {
    projectAccountFollowRuleReceiverCounts,
    readAccountFollowRuleProjectionRowsInTx,
    readAccountFollowRuleReceiverCountsInTx,
} from './accountFollowRuleService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('accountFollowRuleService SQL cost contract (SQLite)', () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-follow-rule-sqlcost-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.userKVStore.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('reads Account status, encryption mode, and follow rules in 1 joined SQL query instead of 3', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const receiverSessionId = randomUUID();

        // Warm up SQLite read-snapshot client.
        await inReadSnapshot(tx => readAccountFollowRuleProjectionRowsInTx(tx, { accountId: owner.id, authentication }));

        // 1. Empty account (0 follow rules) — the dominant hot path on read-batch and session listing.
        const emptyMeasured = await captureSqlTelemetry(() => inReadSnapshot(tx =>
            readAccountFollowRuleProjectionRowsInTx(tx, { accountId: owner.id, authentication })));
        expect(emptyMeasured.result?.status).toBe('listed');
        if (emptyMeasured.result?.status === 'listed') {
            expect(emptyMeasured.result.rows).toEqual([]);
        }
        expect(emptyMeasured.summary?.ormCount).toBe(1);

        // 2. Populated rules (including legacy rule missing persisted inception).
        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: buildSessionFollowRulePhysicalKeyV1('rule-1'),
                version: 2,
                createdAt: new Date(1_700_000_000_000),
                value: new TextEncoder().encode(JSON.stringify(SessionFollowRuleStoredRowV1Schema.parse({
                    version: 2,
                    receiver: { kind: 'session', sessionId: receiverSessionId },
                    content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'important' } } },
                }))),
            },
        });

        const populatedMeasured = await captureSqlTelemetry(() => inReadSnapshot(tx =>
            readAccountFollowRuleProjectionRowsInTx(tx, { accountId: owner.id, authentication })));
        expect(populatedMeasured.result?.status).toBe('listed');
        expect(projectAccountFollowRuleReceiverCounts(populatedMeasured.result)).toEqual(new Map([[receiverSessionId, 1]]));
        if (populatedMeasured.result?.status === 'listed') {
            expect(populatedMeasured.result.rows[0]?.envelope?.inception).toEqual({ createdAt: 1_700_000_000_000 });
        }
        expect(populatedMeasured.summary?.ormCount).toBe(1);

        const countsMeasured = await captureSqlTelemetry(() => inReadSnapshot(tx =>
            readAccountFollowRuleReceiverCountsInTx(tx, { accountId: owner.id, authentication })));
        expect(countsMeasured.result).toEqual(new Map([[receiverSessionId, 1]]));
        expect(countsMeasured.summary?.ormCount).toBe(1);

        // 3. Inactive account still fails closed in 1 query.
        await db.account.update({ where: { id: owner.id }, data: { status: 'suspended' } });
        const suspendedMeasured = await captureSqlTelemetry(() => inReadSnapshot(tx =>
            readAccountFollowRuleProjectionRowsInTx(tx, { accountId: owner.id, authentication })));
        expect(suspendedMeasured.result).toBeNull();
        expect(suspendedMeasured.summary?.ormCount).toBe(1);
    });
});
