import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';

import { db, initDbMysql, initDbPostgres } from '@/storage/db';
import { claimNextCloudAutomationRun } from './automationCloudClaimService';

const provider = process.env.HAPPIER_DB_PROVIDER;

describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('Hosted SQL admission across workers (real database)', () => {
    const accountIds: string[] = [];

    beforeAll(async () => {
        const url = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL
            : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!url || process.env.DATABASE_URL !== url) throw new Error('Use the disposable database contract harness');
        if (provider === 'mysql') await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await db.automationRunEvent.deleteMany({ where: { run: { accountId: { in: accountIds } } } });
        await db.automationRun.deleteMany({ where: { accountId: { in: accountIds } } });
        await db.automation.deleteMany({ where: { accountId: { in: accountIds } } });
        await db.dataView.deleteMany({ where: { accountId: { in: accountIds } } });
        await db.account.deleteMany({ where: { id: { in: accountIds } } });
        accountIds.length = 0;
    });

    afterAll(async () => { await db.$disconnect(); });

    async function seedRun(accountId: string, dueAt: Date) {
        const view = await db.dataView.create({ data: {
            accountId, viewArtifactId: randomUUID(), sourceKind: 'database_query',
            sourceRef: { kind: 'database_query', id: randomUUID() }, revision: 1,
            hostedSourceCiphertext: Buffer.from('sealed'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const automation = await db.automation.create({ data: {
            accountId, name: 'Hosted SQL', templateCiphertext: 'opaque', templateVersion: 1,
            cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: 1,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: dueAt, nextRunAt: dueAt } },
        }, include: { triggers: true } });
        const trigger = automation.triggers[0]!;
        return db.automationRun.create({ data: {
            accountId, automationId: automation.id, cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: 1,
            triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule',
            causeTriggerRevision: trigger.revision, causeOccurredAt: dueAt,
            causeScheduledFor: dueAt,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                evidence: { v: 1, kind: 'schedule', scheduledFor: dueAt.getTime() } }),
            scheduledAt: dueAt, dueAt,
        } });
    }

    it('serializes competing workers at one SQL query per tenant and the Home cap', async () => {
        vi.stubEnv('HAPPIER_HOSTED_SQL_CONCURRENCY', '2');
        const first = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const second = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const third = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        accountIds.push(first.id, second.id, third.id);
        const dueAt = new Date(Date.now() - 1_000);
        const firstRun = await seedRun(first.id, dueAt);
        const sameTenant = await seedRun(first.id, new Date(dueAt.getTime() + 1));
        const otherTenant = await seedRun(second.id, new Date(dueAt.getTime() + 2));
        const overflow = await seedRun(third.id, new Date(dueAt.getTime() + 3));

        const claims = await Promise.all([claimNextCloudAutomationRun({ workerId: randomUUID() }),
            claimNextCloudAutomationRun({ workerId: randomUUID() })]);
        expect(new Set(claims.filter(Boolean).map(claim => claim!.runId)))
            .toEqual(new Set([firstRun.id, otherTenant.id]));
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect(await db.automationRun.count({ where: { id: { in: [sameTenant.id, overflow.id] }, state: 'queued' } })).toBe(2);

    });
});
