import { randomUUID } from 'node:crypto';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AutomationTriggerIdSchema, MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { registerMachinePresetRoutes } from '@/app/api/routes/machines/managed/registerMachinePresetRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { initEncrypt } from '@/modules/encrypt';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { applyEnvValues, snapshotEnvValues } from '@/testkit/env';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createAutomation } from './automationCrudService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

const homeId = `srv_${'d'.repeat(32)}`;
const homeEnv = {
    HAPPIER_SERVER_IDENTITY_ID: homeId,
    HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
    HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
};
const postgres = ['postgres', 'postgresql'].includes(process.env.HAPPIER_DB_PROVIDER ?? '');

describe.skipIf(process.env.HAPPIER_DB_PROVIDER === 'mysql')('scheduled direct Preset read cost', () => {
    let sqlite: Awaited<ReturnType<typeof createLightSqliteHarness>> | undefined;
    let app: ReturnType<typeof createAuthenticatedTestApp> | undefined;
    const previousEnv = snapshotEnvValues(Object.keys(homeEnv));

    beforeAll(async () => {
        if (postgres) {
            applyEnvValues(homeEnv);
            await initEncrypt('preset-schedule-read-contract');
            initDbPostgres();
            await db.$connect();
        } else {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-presetreads-', initEncrypt: true, env: homeEnv });
        }
        app = createAuthenticatedTestApp();
        registerMachinePresetRoutes(app);
        await app.ready();
    }, 120_000);

    afterAll(async () => {
        try {
            await app?.close();
            if (postgres) await shutdownDbClient();
            else await sqlite?.close();
        } finally {
            applyEnvValues(previousEnv);
        }
    });

    it.each([2, 20])('reads one direct Preset for %i due schedules with a controller Pool', async count => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(),
            active: true, installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
            metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        const { id: poolId } = await db.machinePool.create({ data: { id: randomUUID(), accountId,
            name: storedPlainPrivateLabel('Controller pool'), members: { create: { machineId, priorityTier: 0 } } } });
        const presetId = randomUUID();
        const response = await app!.inject({ method: 'POST', url: '/v1/machines/presets/create',
            headers: { 'x-test-user-id': accountId }, payload: { homeId, id: presetId, owner: { kind: 'account', accountId },
                controllerPoolId: poolId, contentEncryptionMode: 'plain', retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false, recipients: [], content: { t: 'plain', v: { v: 1, name: 'Cloud',
                    launch: { provider: { pluginId: 'fixture.machine', localId: 'sandbox' }, schemaVersion: 1,
                        name: 'Cloud', choices: {} } } } } });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ kind: 'saved' });

        const automationIds: string[] = [];
        for (let index = 0; index < count; index++) {
            const automation = await createAutomation({ accountId, input: {
                automationId: randomUUID(), name: 'Nightly', enabled: true, assignments: [],
                executionRecipe: { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '~', prompt: 'Check' }),
                    presetTarget: { homeId, presetId } },
                triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } } }],
            } });
            automationIds.push(automation.id);
        }
        const now = new Date(Date.now() + 60_000);
        await db.automationTrigger.updateMany({ where: { automationId: { in: automationIds } }, data: { nextRunAt: now } });
        const reads = new Map<string, number>();
        const stop = observePrismaRequests(db, { before: ({ model, action, rawSql }) => {
            if (!/^(find|count|aggregate|groupBy)/u.test(action) && action !== 'queryRaw') return;
            const key = model ? `${model}.${action}` : `${action} ${rawSql?.trim().split(/\s+/u)[0] ?? ''}`.trim();
            reads.set(key, (reads.get(key) ?? 0) + 1);
        } });
        const result = await runAutomationScheduleWorkerPass({
            now, readMachinePresence: async () => ({ state: 'known', machineIds: new Set([machineId]) }),
        }).finally(stop);
        const total = [...reads.values()].reduce((sum, count) => sum + count, 0);
        console.log('PRESETREADS', JSON.stringify({ database: postgres ? 'PostgreSQL' : 'SQLite', count, total, reads: Object.fromEntries(reads) }));
        const runs = await db.automationRun.findMany({ where: { automationId: { in: automationIds }, causeScheduledFor: now } });
        await db.automationTrigger.updateMany({ where: { automationId: { in: automationIds } }, data: { enabled: false } });
        expect(runs).toHaveLength(count);
        for (const run of runs) expect(run).toMatchObject({ state: 'queued', errorCode: null, managedCreationId: null });
        expect(result).toMatchObject({ failed: false, progressed: true });
        // One shared routing read here, with a fresh choice and a fresh write admission for each schedule.
        expect(reads.get('ManagedMachinePreset.findFirst')).toBe(1 + 2 * count);
    });
});
