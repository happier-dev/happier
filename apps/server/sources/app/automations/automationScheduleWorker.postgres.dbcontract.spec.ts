import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { decodeBase64 } from 'privacy-kit';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { ensureOtherComputerSignInInTx } from '@/app/auth/accountSignIns';
import { encodeScheduleTriggerPolicyEnvelopeV1 } from '@/app/workflows/workflowPreflightAndDedupe';
import { logger } from '@/utils/logging/log';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { runAutomationNow, updateAutomation } from './automationCrudService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')(
    'Automation schedule worker & manual admission lock intent (PostgreSQL)',
    () => {
        let accountId: string | undefined;
        let formerCustodianId: string | undefined;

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
            await db.session.deleteMany({ where: { accountId } });
            await db.machine.deleteMany({ where: { accountId: { in: [accountId, ...(formerCustodianId ? [formerCustodianId] : [])] } } });
            if (formerCustodianId) {
                await db.account.delete({ where: { id: formerCustodianId } });
                formerCustodianId = undefined;
            }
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

        it('replaces a queued occurrence after a scoped schedule moves to another Machine', async () => {
            const now = new Date();
            const { account, machine, automation, trigger } = await seedDueScheduledAutomation(now);
            const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
            formerCustodianId = custodian.id;
            const formerMachine = await db.machine.create({ data: {
                id: randomUUID(), accountId: custodian.id, installationId: randomUUID(), active: true, lastActiveAt: now,
                metadata: encodePlainMachineStoredContent({ host: 'schedule-host', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id, machineId: formerMachine.id,
                principal: { kind: 'account', accountId: account.id }, level: 'view',
            }))).toMatchObject({ kind: 'saved' });
            const session = await db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            } });
            await inTx(tx => ensureOtherComputerSignInInTx(tx, account.id, formerMachine.id));
            await db.automation.update({ where: { id: automation.id }, data: { scopeSessionId: session.id } });
            await updateAutomation({ accountId: account.id, automationId: automation.id,
                input: { assignments: [{ machineId: formerMachine.id }] } });
            await db.automationTrigger.update({ where: { id: trigger.id },
                data: { schedulePolicyEnvelope: encodeScheduleTriggerPolicyEnvelopeV1({ overlapPolicy: 'allow_concurrent' }) } });

            expect(await runAutomationScheduleWorkerPass({ now })).toMatchObject({ failed: false, progressed: true });
            const prior = await db.automationRun.findFirstOrThrow({ where: { triggerId: trigger.id },
                select: { id: true, state: true, assignments: { select: { machineId: true } } } });
            expect(prior).toMatchObject({ state: 'queued', assignments: [{ machineId: formerMachine.id }] });
            await updateAutomation({ accountId: account.id, automationId: automation.id,
                input: { assignments: [{ machineId: machine.id }] } });
            const due = await db.automationTrigger.findUniqueOrThrow({ where: { id: trigger.id }, select: { nextRunAt: true } });
            if (!due.nextRunAt) throw new Error('Expected a recurring schedule');

            expect.soft(await runAutomationScheduleWorkerPass({ now: due.nextRunAt })).toMatchObject({ failed: false, progressed: true });
            expect.soft(await db.automationRun.findUniqueOrThrow({ where: { id: prior.id }, select: { state: true, errorCode: true } }))
                .toEqual({ state: 'skipped', errorCode: 'superseded_by_newer_occurrence' });
            expect(await db.automationRun.findMany({ where: { triggerId: trigger.id, state: 'queued' },
                select: { assignments: { select: { machineId: true } } } })).toEqual([{ assignments: [{ machineId: machine.id }] }]);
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
