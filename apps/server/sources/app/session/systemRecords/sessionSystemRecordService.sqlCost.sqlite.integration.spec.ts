import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import {
    getLatestSessionSystemRecord,
    getSessionSystemRecord,
    listSessionSystemRecords,
    listSessionSystemRecordsV1,
} from './sessionSystemRecordService';
import { initializeSessionSystemRecordsProtocolV1Activation } from './sessionSystemRecordProtocolContract';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('sessionSystemRecordService read SQL cost contract (SQLite)', () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-sysrec-sqlcost-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1' },
        });
        await initializeSessionSystemRecordsProtocolV1Activation(db);
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.sessionSystemRecord.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('admits Session access once per read snapshot without redundant buildSessionAccessWhere re-checks', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
            },
        });

        // Warm up SQLite read-snapshot client.
        await listSessionSystemRecords({ actorUserId: owner.id, sessionId: session.id, authentication });

        // 1. Legacy list (GET /v2/sessions/:id/system-records) on empty records:
        // Previously executed 11 ORM calls (3x Session, 3x TeamMembership, 2x SessionGrant, 2x Account, 1x SessionSystemRecord).
        // Must now admit Session access once and issue at most 3 ORM operations (TeamMembership existence + Session access + SessionSystemRecord).
        const listMeasured = await captureSqlTelemetry(() => listSessionSystemRecords({
            actorUserId: owner.id,
            sessionId: session.id,
            authentication,
        }));
        expect(listMeasured.result).toEqual({ ok: true, records: [], nextCursor: null });
        expect(listMeasured.summary?.ormCount).toBeLessThanOrEqual(3);

        // 2. V1 list on empty records: at most 4 ORM ops (TeamMembership + Session access + Session mode/owner + SessionSystemRecord).
        const listV1Measured = await captureSqlTelemetry(() => listSessionSystemRecordsV1({
            actorUserId: owner.id,
            sessionId: session.id,
            authentication,
            query: { owner: 'host', namespace: 'activity', limit: 20 },
        }));
        expect(listV1Measured.result).toMatchObject({ ok: true, page: { records: [], hasNext: false } });
        expect(listV1Measured.summary?.ormCount).toBeLessThanOrEqual(4);

        // 3. Legacy point get & latest on empty records: at most 3 ORM ops each.
        const getMeasured = await captureSqlTelemetry(() => getSessionSystemRecord({
            actorUserId: owner.id,
            sessionId: session.id,
            namespace: 'activity',
            localId: 'missing-id',
            authentication,
        }));
        expect(getMeasured.result).toEqual({ ok: true, record: null });
        expect(getMeasured.summary?.ormCount).toBeLessThanOrEqual(3);

        const latestMeasured = await captureSqlTelemetry(() => getLatestSessionSystemRecord({
            actorUserId: owner.id,
            sessionId: session.id,
            namespace: 'activity',
            kind: 'workflow_run.v1',
            authentication,
        }));
        expect(latestMeasured.result).toEqual({ ok: true, record: null });
        expect(latestMeasured.summary?.ormCount).toBeLessThanOrEqual(3);

        // 4. Unauthorized stranger still receives session-not-found / plugin_session_not_found.
        expect(await listSessionSystemRecords({
            actorUserId: stranger.id,
            sessionId: session.id,
            authentication,
        })).toEqual({ ok: false, error: 'session-not-found' });
        expect(await listSessionSystemRecordsV1({
            actorUserId: stranger.id,
            sessionId: session.id,
            authentication,
            query: { owner: 'host', namespace: 'activity', limit: 20 },
        })).toEqual({ ok: false, code: 'plugin_session_not_found' });
    });
});
