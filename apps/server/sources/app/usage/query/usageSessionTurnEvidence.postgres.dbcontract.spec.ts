import { randomUUID } from 'node:crypto';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageSessionEvidenceResponse } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { initializeSessionSystemRecordsProtocolV1Activation, resetSessionSystemRecordsProtocolV1ActivationForTests } from '@/app/session/systemRecords/sessionSystemRecordProtocolContract';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Usage Session turn evidence on PostgreSQL', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL)
            throw new Error('Requires the disposable PostgreSQL DB-contract owner');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        initDbPostgres();
        await db.$connect();
        await expect(initializeSessionSystemRecordsProtocolV1Activation(db)).resolves.toBe(true);
    });

    afterAll(async () => {
        resetSessionSystemRecordsProtocolV1ActivationForTests();
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it('reads native turns for admitted Usage Sessions in one SQL statement per batch', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const other = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const sessions = Array.from({ length: 32 }, () => ({ id: randomUUID(), accountId: owner.id,
            tag: randomUUID(), encryptionMode: 'e2ee', metadata: 'opaque' }));
        const denied = { ...sessions[0], id: randomUUID(), accountId: other.id, tag: randomUUID() };
        try {
            await db.session.createMany({ data: [...sessions, denied] });
            await db.sessionTurn.createMany({ data: [...sessions, denied].map(({ id }) => ({
                sessionId: id, turnId: 'native', agentId: 'codex', status: 'failed', startedAt: 100, terminalAt: 300, updatedAt: 300,
            })) });
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const read = async (sessionIds: string[], includeSessionEvidence: boolean) => captureSqlTelemetry(() => app.inject({
                    method: 'POST', url: '/v2/usage/session-evidence',
                    headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { nowMs: 400, readWorkFacts: true, requests: [{ sessionIds,
                        query: normalizeUsageQuery({ period: { startMs: 0, endMs: 400 }, includeSessionEvidence, includeWorkEvidence: true }) }] },
                }));
                // The test app starts with a cold compatibility read. Warm the same
                // route before comparing the two evidence demands.
                expect((await read([sessions[0].id, denied.id], false)).result.statusCode).toBe(200);
                for (const size of [1, sessions.length]) {
                    const ids = [...sessions.slice(0, size).map(({ id }) => id), denied.id];
                    const facts = await read(ids, false);
                    const evidence = await read(ids, true);
                    expect(facts.result.statusCode).toBe(200);
                    expect(evidence.result.statusCode).toBe(200);
                    const base = facts.result.json<UsageSessionEvidenceResponse>().results;
                    expect(base.find(row => row.sessionId === ids[0])?.turns).toBeUndefined();
                    const rows = evidence.result.json<UsageSessionEvidenceResponse>().results;
                    expect(rows).toHaveLength(ids.length);
                    expect(rows.find(row => row.sessionId === denied.id)).toMatchObject({
                        detail: { status: 404 },
                    });
                    for (const id of ids.slice(0, -1)) {
                        expect(rows.find(row => row.sessionId === id)).toMatchObject({
                            turns: { status: 200, body: { turns: [{ turnId: 'native', status: 'failed', terminalAt: 300 }] } },
                        });
                    }
                    console.info('USAGE_SESSION_TURN_SQL', JSON.stringify({ size, facts: facts.summary, evidence: evidence.summary }));
                    expect(facts.summary, 'physical PostgreSQL telemetry is enabled').toBeDefined();
                    expect.soft(evidence.summary?.sqlCount, 'turn evidence uses one physical SELECT')
                        .toBe((facts.summary?.sqlCount ?? NaN) + 1);
                    expect.soft(evidence.summary?.txCount, 'admitted turn evidence opens no additional transaction')
                        .toBe(facts.summary?.txCount);
                }
            });
        } finally {
            await db.session.deleteMany({ where: { accountId: { in: [owner.id, other.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
        }
    });
});
