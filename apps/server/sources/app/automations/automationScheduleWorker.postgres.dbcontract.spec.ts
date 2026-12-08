import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { logger } from '@/utils/logging/log';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { runAutomationNow } from './automationCrudService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')(
    'Automation schedule worker & manual admission lock intent (PostgreSQL)',
    () => {
        let accountId: string | undefined;

        beforeAll(async () => {
            if (
                !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            ) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
            initDbPostgres();
            await db.$connect();
        });

        beforeEach(() => {
            vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        });

        afterEach(async () => {
            vi.restoreAllMocks();
            vi.unstubAllEnvs();
            if (!accountId) return;
            await db.automationRun.deleteMany({ where: { accountId } });
            await db.automation.deleteMany({ where: { accountId } });
            await db.machine.deleteMany({ where: { accountId } });
            await db.account.delete({ where: { id: accountId } });
            accountId = undefined;
        });

        afterAll(async () => {
            await db.$disconnect();
        });

        async function seedDueScheduledAutomation(now: Date) {
            const account = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            });
            accountId = account.id;
            const machine = await db.machine.create({
                data: { id: randomUUID(), accountId: account.id, metadata: '{}', active: true, lastActiveAt: now },
            });
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: 'Postgres schedule lock-intent regression',
                    enabled: true,
                    templateVersion: 1,
                    templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({
                        templateVersion: 1,
                        directory: '/repo',
                        prompt: 'Run scheduled check',
                    })),
                    assignments: {
                        create: { machineId: machine.id, enabled: true },
                    },
                },
            });
            const trigger = await db.automationTrigger.create({
                data: {
                    id: randomUUID(),
                    automationId: automation.id,
                    kind: 'schedule',
                    enabled: true,
                    scheduleKind: 'interval',
                    everyMs: 60_000,
                    nextRunAt: new Date(now.getTime() - 1_000),
                },
            });
            return { account, machine, automation, trigger };
        }

        it('admits a due scheduled run through runAutomationScheduleWorkerPass with zero transaction-account-audience-changed rollbacks', async () => {
            const now = new Date();
            const { account, automation, trigger } = await seedDueScheduledAutomation(now);
            const audienceChangedWarnings: unknown[] = [];
            vi.spyOn(logger, 'warn').mockImplementation((record: unknown) => {
                if (
                    typeof record === 'object'
                    && record !== null
                    && 'replayReason' in record
                    && (record as { replayReason?: unknown }).replayReason === 'transaction-account-audience-changed'
                ) {
                    audienceChangedWarnings.push(record);
                }
            });

            const pass = await runAutomationScheduleWorkerPass({ now });

            expect(pass.failed).toBe(false);
            expect(pass.progressed).toBe(true);
            expect(audienceChangedWarnings).toHaveLength(0);

            const runs = await db.automationRun.findMany({
                where: { accountId: account.id, automationId: automation.id, triggerId: trigger.id },
                select: { id: true, state: true },
            });
            expect(runs).toHaveLength(1);
            expect(runs[0]?.state).toBe('queued');
        });

        it('admits a manual run through runAutomationNow without upgrading content -> exclusive locks', async () => {
            const now = new Date();
            const { account, automation } = await seedDueScheduledAutomation(now);
            const audienceChangedWarnings: unknown[] = [];
            vi.spyOn(logger, 'warn').mockImplementation((record: unknown) => {
                if (
                    typeof record === 'object'
                    && record !== null
                    && 'replayReason' in record
                    && (record as { replayReason?: unknown }).replayReason === 'transaction-account-audience-changed'
                ) {
                    audienceChangedWarnings.push(record);
                }
            });

            const run = await runAutomationNow({
                accountId: account.id,
                automationId: automation.id,
            });

            expect(run).not.toBeNull();
            expect(run?.automationId).toBe(automation.id);
            expect(audienceChangedWarnings).toHaveLength(0);
        });

        it('treats an acquired exclusive workflow publication lock as covering nested content lock requests', async () => {
            const now = new Date();
            const { account, automation } = await seedDueScheduledAutomation(now);

            await expect(inTx(async (tx) => {
                await acquireWorkflowPublicationLocksInTx(
                    tx,
                    { accountId: account.id, automationIds: [automation.id] },
                    { intent: 'exclusive' },
                );
                await acquireWorkflowPublicationLocksInTx(
                    tx,
                    { accountId: account.id, automationIds: [automation.id] },
                );
            })).resolves.toBeUndefined();
        });
    },
);
