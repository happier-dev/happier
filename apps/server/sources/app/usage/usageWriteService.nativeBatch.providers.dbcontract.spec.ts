import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageNativeEventIngestBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';

const provider = process.env.HAPPIER_DB_PROVIDER;
const isMysql = provider === 'mysql';

describe.skipIf(provider !== 'postgres' && !isMysql)('native Usage batch write on network databases', () => {
    beforeAll(async () => {
        const disposableUrl = isMysql ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !disposableUrl || process.env.DATABASE_URL !== disposableUrl) {
            throw new Error('Requires the disposable DB-contract container');
        }
        if (isMysql) await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await shutdownDbClient();
    });

    it('commits and acknowledges the prefix when the next row is rejected by SQL', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
            const event = (externalKey: string) => ({
                subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'fixture-root', nativeSessionKey: 'fixture-session' },
                observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', externalKey, isCumulative: false,
                tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            });
            if (isMysql) {
                await db.$executeRaw`ALTER TABLE UsageEvent ADD CONSTRAINT usage_f2_fixture CHECK (externalKey <> 'f2-rejected')`;
            } else {
                await db.$executeRaw`ALTER TABLE "UsageEvent" ADD CONSTRAINT usage_f2_fixture CHECK ("externalKey" <> 'f2-rejected')`;
            }
            try {
                await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                    const response = await app.inject({
                        method: 'POST', url: '/v2/usage-events/batch', headers: { 'x-test-user-id': account.id },
                        payload: { events: [event('f2-prefix'), event('f2-rejected'), event('f2-tail')] },
                    });
                    expect(response.statusCode).toBe(200);
                    expect(UsageNativeEventIngestBatchResponseSchema.parse(response.json()))
                        .toEqual({ acknowledgedCount: 1, failure: { status: 500, error: 'Failed to save usage event' } });
                });
                expect(await db.usageEvent.findMany({ where: { accountId: account.id }, select: { externalKey: true } }))
                    .toEqual([{ externalKey: 'f2-prefix' }]);
            } finally {
                if (isMysql) await db.$executeRaw`ALTER TABLE UsageEvent DROP CHECK usage_f2_fixture`;
                else await db.$executeRaw`ALTER TABLE "UsageEvent" DROP CONSTRAINT usage_f2_fixture`;
            }
        } finally {
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });
});
