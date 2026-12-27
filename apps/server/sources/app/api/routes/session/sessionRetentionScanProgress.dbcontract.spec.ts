import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { runRetentionSweep } from '@/app/retention/runtime/runRetentionSweep';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerSessionLeavingRoutes } from './registerSessionLeavingRoutes';

describe('Session retention scan progression', () => {
    let close: (() => Promise<void>) | undefined;
    let sqlite = true;
    let refuseCheckpointWrite = false;
    let refusedCheckpointWrite = false;
    beforeAll(async () => {
        const provider = process.env.HAPPIER_DB_PROVIDER;
        if (provider === 'postgres' || provider === 'mysql') {
            const testUrl = provider === 'postgres'
                ? process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                : process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
            if (!testUrl || process.env.DATABASE_URL !== testUrl) throw new Error('Use the disposable database URL');
            if (provider === 'postgres') initDbPostgres();
            else await initDbMysql();
            sqlite = false;
            close = shutdownDbClient;
            await db.$connect();
        } else {
            const harness = await createLightSqliteHarness({
                tempDirPrefix: 'retention-scan-progress-', initAuth: false, initFiles: false,
                onSqliteStatementAttempt: sql => {
                    // The notice receipt and initial cursor already exist when this boundary is armed.
                    if (refuseCheckpointWrite && /^(?:INSERT|UPDATE)\b/i.test(sql.trimStart()) && sql.includes('SimpleCache')) {
                        refuseCheckpointWrite = false;
                        refusedCheckpointWrite = true;
                        throw new Error('test checkpoint storage unavailable');
                    }
                },
            });
            close = () => harness.close();
        }
    }, 180_000);
    afterAll(async () => { await close?.(); });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('reaches elapsed notice work behind an unnotified prefix across bounded sweeps', async () => {
        const dayMs = 86_400_000;
        const now = Date.now();
        const env = {
            HAPPIER_PLANS__CONFIG: 'cloud',
            HAPPIER_SERVER_RETENTION__ENABLED: 'true',
            HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
            HAPPIER_SERVER_RETENTION__STARTS_AT: new Date(now - dayMs).toISOString(),
            HAPPIER_SERVER_RETENTION__NOTICE_DAYS: '1',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'remove_cloud_copy',
            HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '60',
            HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS: '30',
            HAPPIER_SERVER_RETENTION__BATCH_SIZE: '1',
            HAPPIER_SERVER_RETENTION__MAX_CANDIDATES_PER_RULE_PER_RUN: '1',
        };
        for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
        const accounts = { unnotified: 'prefix-no-notice', notified: 'prefix-elapsed' };
        await db.account.createMany({ data: Object.values(accounts).map(id => ({ id, encryptionMode: 'plain' })) });
        const prefix = '00-unnotified-prefix';
        const due = '01-notified-tail';
        const pinnedDue = '02-notified-tool-parent';
        const old = new Date(now - 100 * dayMs);
        await db.session.createMany({
            data: [
                { id: prefix, accountId: accounts.unnotified },
                { id: due, accountId: accounts.notified },
                { id: pinnedDue, accountId: accounts.notified },
            ].map(row => ({ ...row, tag: row.id, metadata: '{}', encryptionMode: 'plain',
                currentStorageState: 'hosted', updatedAt: old, lastActiveAt: old })),
        });
        await db.sessionPin.create({ data: { accountId: accounts.notified, sessionId: pinnedDue } });
        const appendOldTool = (sessionId: string, createdAt: Date) => db.sessionMessage.create({ data: {
            sessionId, seq: 1, content: { t: 'plain', v: { type: 'tool-result', callId: 'prefix-fixture' } },
            createdAt, updatedAt: createdAt, toolOutputBytes: new TextEncoder().encode('{"t":"plain","v":"fixture"}'),
        } });
        const embedToken = await db.accountApiToken.create({ data: {
            id: 'retention-fixture-token', accountId: accounts.notified, displayPrefix: 'fixture', secretDigest: 'retention-fixture', label: 'fixture',
        } });
        for (const sessionId of [due, pinnedDue]) {
            const source = {
                sessionId, accountId: accounts.notified, pluginId: 'fixture', contributionId: 'fixture',
                sourceCustodyKind: 'session', sourceCustodyId: sessionId, custodyKey: 'fixture',
            };
            await db.sessionSubagentCustody.create({ data: {
                ...source, subagentId: 'subagent', subagentKey: 'subagent', status: 'completed', content: {},
            } });
            await db.sessionSubagentCustodyReceipt.create({ data: {
                ...source, operationId: 'fixture', requestDigest: 'fixture', resultSubagentId: 'subagent',
                resultStatus: 'completed', resultRevision: 0, resultUpdatedAt: old,
                expiresAt: new Date(now + 7 * dayMs),
            } });
            await db.sessionEmbedDataKeyEnvelope.create({ data: {
                sessionId, embedTokenId: embedToken.id, encryptedDataKey: new Uint8Array([1]),
            } });
        }
        const heldOutput = await appendOldTool(prefix, old);
        const dueOutput = await appendOldTool(pinnedDue, new Date(old.getTime() + 1));
        const app = createAuthenticatedTestApp();
        registerSessionLeavingRoutes(app);
        try {
            const response = await app.inject({ method: 'GET', url: '/v2/sessions/leaving?projection=ids',
                headers: { 'x-test-user-id': accounts.notified } });
            expect(response.statusCode).toBe(200);
            const { rule, sessions } = response.json();
            expect(sessions).toMatchObject([{ id: due }]);
            await expect.poll(() => db.simpleCache.findUnique({
                where: { key: 'retention.session-notice.v1:' + accounts.notified },
            })).not.toBeNull();

            const policy = readRetentionPolicyFromEnv(env);
            const sweepAt = new Date(rule.floorAt + 1);
            const sweep = (dryRun: boolean) => runRetentionSweep({
                policy: { ...policy, dryRun }, env, now: sweepAt, scheduled: true,
            });
            const readSession = (id: string) => db.session.findUniqueOrThrow({ where: { id }, select: { currentStorageState: true } });
            const readOutput = (id: string) => db.sessionMessage.findUniqueOrThrow({ where: { id }, select: { toolOutputExpiredAfterDays: true } });

            const preview = await sweep(true);
            expect(preview.details).toMatchObject({
                sessions: { candidatesExamined: 1, deleted: 1 }, toolOutputs: { candidatesExamined: 1, deleted: 1 },
            });
            expect(await readSession(due)).toEqual({ currentStorageState: 'hosted' });
            expect(await readOutput(dueOutput.id)).toEqual({ toolOutputExpiredAfterDays: null });
            await sweep(false);
            refuseCheckpointWrite = sqlite;
            const elapsed = await sweep(false).catch(error => ({ checkpointError: String(error) }));
            if (sqlite) expect(refusedCheckpointWrite).toBe(true);
            expect(elapsed).toMatchObject({ byRule: { sessions: 1, toolOutputs: 1 } });

            expect(await readSession(due)).toEqual({ currentStorageState: 'machine_only' });
            for (const [sessionId, count] of [[due, 0], [pinnedDue, 1]] as const) {
                const where = { sessionId };
                expect(await db.sessionSubagentCustody.count({ where })).toBe(count);
                expect(await db.sessionSubagentCustodyReceipt.count({ where })).toBe(count);
                expect(await db.sessionEmbedDataKeyEnvelope.count({ where })).toBe(count);
            }
            expect(await readOutput(dueOutput.id)).toEqual({ toolOutputExpiredAfterDays: 30 });
            expect(await readSession(prefix)).toEqual({ currentStorageState: 'hosted' });
            expect(await readSession(pinnedDue)).toEqual({ currentStorageState: 'hosted' });
            expect(await readOutput(heldOutput.id)).toEqual({ toolOutputExpiredAfterDays: null });
            expect((await sweep(false)).byRule).toMatchObject({ sessions: 0, toolOutputs: 0 });
        } finally { await app.close(); }
    });
});
