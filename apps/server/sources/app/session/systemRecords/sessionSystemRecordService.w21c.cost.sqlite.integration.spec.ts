import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    initializeSessionSystemRecordsProtocolV1Activation,
    resetSessionSystemRecordsProtocolV1ActivationForTests,
} from './sessionSystemRecordProtocolContract';
import {
    deleteSessionSystemRecordV1,
    upsertSessionSystemRecordV1,
} from './sessionSystemRecordService';

const authentication = createPresentUserSessionAccessAuthentication();

describe('sessionSystemRecordService W21-C TX & SQL cost contract (real SQLite)', () => {
    let harness: LightSqliteHarness | undefined;
    let accountId = '';
    let sessionId = '';

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w21c-ssr-cost-',
            initAuth: false,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_SESSIONS_BOARD__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1',
            },
        });
        await expect(initializeSessionSystemRecordsProtocolV1Activation(db)).resolves.toBe(true);
        const suffix = randomUUID();
        const account = await db.account.create({
            data: { publicKey: `w21c-ssr-${suffix}`, encryptionMode: 'plain' },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `w21c-ssr-${suffix}`,
                encryptionMode: 'plain',
                metadata: '{}',
            },
            select: { id: true },
        });
        accountId = account.id;
        sessionId = session.id;
    }, 180_000);

    afterAll(async () => {
        resetSessionSystemRecordsProtocolV1ActivationForTests();
        await harness?.close();
    });

    it('executes upsertSessionSystemRecordV1 and deleteSessionSystemRecordV1 in 1 TX each (not 2)', async () => {
        const address = {
            owner: 'plugin' as const,
            namespace: 'custom',
            kind: 'note.v1',
            localId: `rec-${randomUUID()}`,
        };
        const baseParams = {
            actorUserId: accountId,
            sessionId,
            pluginId: 'acme.w21c',
            authentication,
            address,
        };

        const upserted = await captureSqlTelemetry(() =>
            upsertSessionSystemRecordV1({
                ...baseParams,
                content: { t: 'plain', v: { hello: 'world' } },
            }),
        );
        expect(upserted.result.ok).toBe(true);
        // Before: 2 TX (ensureV1RecordAccess write-mode inTx + inSessionSystemRecordMutation) & ~14+ SQL
        // After: 1 TX & single admission
        expect(upserted.summary?.txCount).toBe(1);
        expect(upserted.summary?.ormCount ?? 999).toBeLessThanOrEqual(8);

        const deleted = await captureSqlTelemetry(() => deleteSessionSystemRecordV1(baseParams));
        expect(deleted.result.ok).toBe(true);
        // Before: 2 TX & ~14+ SQL; After: 1 TX
        expect(deleted.summary?.txCount).toBe(1);
        expect(deleted.summary?.ormCount ?? 999).toBeLessThanOrEqual(8);
    });
});
