import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import {
    HOSTED_SANDBOX_ARCHIVE_AFTER_MS,
    HOSTED_SANDBOX_DELETE_AFTER_MS,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'d'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-preset-lifecycle-',
        initAuth: true,
        initEncrypt: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: homeId,
            HAPPIER_CLOUD_SANDBOX_POOL_ENABLED: 'true',
        },
    });
}, 120_000);

afterEach(async () => {
    try {
        await harness?.close();
    } finally {
        restoreEnv(initialEnv);
    }
});

async function createCreditsHostedPreset(input: Readonly<{
    accountId: string;
    presetId: string;
    effect?: 'stop' | 'delete';
}>) {
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        const saved = await app.inject({
            method: 'POST',
            url: '/v1/machines/presets/create',
            headers: { 'x-test-user-id': input.accountId },
            payload: {
                homeId,
                id: input.presetId,
                owner: { kind: 'account', accountId: input.accountId },
                contentEncryptionMode: 'plain',
                retention: { kind: 'unused', afterMs: 60_000, effect: input.effect ?? 'stop' },
                wakeOnAcceptedMessage: true,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Credits Cloud Sandbox',
                        funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                        launch: {
                            provider: { pluginId: 'happier.machine.e2b', localId: 'sandbox' },
                            schemaVersion: 1,
                            name: 'Credits Cloud Sandbox',
                            choices: { templateId: 'base', timeoutSeconds: 3600, size: 'small' },
                        },
                    },
                },
                recipients: [],
            },
        });
        expect(saved.statusCode, saved.body).toBe(200);
    } finally {
        await app.close();
    }
}

async function admitRunForPreset(accountId: string, presetId: string) {
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: {
            t: 'plain',
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: 'Run' } },
                    }],
                },
            },
        },
        presetTarget: { homeId, presetId },
    });
    if (recipe.kind !== 'available') throw new Error('Recipe serialization failed');
    const automation = await db.automation.create({
        data: {
            accountId,
            name: 'Credits Lifecycle Run',
            enabled: true,
            templateVersion: 1,
            templateCiphertext: recipe.serialized,
        },
    });
    const now = new Date();
    const admitted = await inTx(tx => admitAutomationRunTx({
        tx,
        accountId,
        automationId: automation.id,
        cause: { kind: 'manual', invokedAt: now.getTime() },
        manualIdempotencyKey: randomUUID(),
        triggerEvidenceEnvelope: null,
        now,
        recipeFeaturePolicy: { workflowsEnabled: true },
    }));
    expect(admitted.kind).toBe('admitted');
    if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');
    return { automation, run: admitted.run };
}

describe('hostedPresetWorker Decision 1D funded Cloud sandbox lifecycle', () => {
    it('stops -> archives at +7d (persisting durable recovery before releasing VM, retrying on failure) -> deletes at +30d with 0 stopped/archived sandbox_seconds', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const events: string[] = [];
        let failNextArchive = true;
        const releaseVmSpy = vi.fn(async (managedId: string) => {
            // Prove durable recovery state is already committed in SQLite BEFORE VM release.
            const row = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            const projected = projectManagedMachine(row);
            expect(projected.hostedLifecycle).toMatchObject({
                state: 'archived',
                recoveryRef: `snap-${managedId}`,
                archiveAt: null,
            });
            events.push('release-vm');
        });
        const archiveSpy = vi.fn(async ({ managedId }: { managedId: string }) => {
            if (failNextArchive) {
                failNextArchive = false;
                events.push('archive-failed');
                throw new Error('transient snapshot failure');
            }
            events.push('snapshot-created');
            return {
                recoveryRef: `snap-${managedId}`,
                releaseVm: () => releaseVmSpy(managedId),
            };
        });
        const stopSpy = vi.fn(async () => { events.push('stop-vm'); });
        const destroySpy = vi.fn(async (row: { id: string }) => {
            events.push('destroy-resource');
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(clockMs), allocation: 'confirmed-absent' },
            });
            return true;
        });
        const onError = vi.fn();

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 10,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: stopSpy,
            archiveHostedMachine: archiveSpy,
            destroyHostedMachine: destroySpy,
            onError,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            expect(projectManagedMachine(managed).hostedLifecycle).toEqual({
                state: 'running',
                archiveAt: null,
                deleteAt: null,
            });

            // 1. Idle stop after 10 minutes: settles lease once, persists archiveAt (+7d) and deleteAt (+30d).
            clockMs += 10 * 60_000;
            const stoppedAt = clockMs;
            const expectedArchiveAt = stoppedAt + HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            const expectedDeleteAt = stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(archiveSpy).not.toHaveBeenCalled();
            expect(destroySpy).not.toHaveBeenCalled();
            const afterStopRow = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(projectManagedMachine(afterStopRow).hostedLifecycle).toEqual({
                state: 'stopped',
                stoppedAt,
                archiveAt: expectedArchiveAt,
                deleteAt: expectedDeleteAt,
            });
            const debitsAfterStop = await db.sandboxCreditEntry.findMany({
                where: { accountId: account.id, kind: 'adjustment' },
            });
            expect(debitsAfterStop).toHaveLength(1);

            // 2. Outlives old 1h lease and stays stopped up to 7d - 1m with 0 additional debits.
            clockMs = expectedArchiveAt - 60_000;
            worker.wake();
            await worker.settled();
            expect(archiveSpy).not.toHaveBeenCalled();
            expect(destroySpy).not.toHaveBeenCalled();
            expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id, kind: 'adjustment' } })).toBe(1);

            // 3. At +7d, first archive attempt fails -> fails closed (no VM release, stays stopped).
            clockMs = expectedArchiveAt;
            worker.wake();
            await worker.settled();
            expect(archiveSpy).toHaveBeenCalledTimes(1);
            expect(releaseVmSpy).not.toHaveBeenCalled();
            expect(destroySpy).not.toHaveBeenCalled();
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toMatchObject({ state: 'stopped', archiveAt: expectedArchiveAt, deleteAt: expectedDeleteAt });

            // 4. Retry archive succeeds -> persists durable recoveryRef BEFORE releasing VM, preserves deleteAt.
            worker.wake();
            await worker.settled();
            expect(archiveSpy).toHaveBeenCalledTimes(2);
            expect(releaseVmSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toEqual({
                    state: 'archived',
                    stoppedAt,
                    archivedAt: expectedArchiveAt,
                    archiveAt: null,
                    deleteAt: expectedDeleteAt,
                    recoveryRef: `snap-${managed.id}`,
                });
            expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id, kind: 'adjustment' } })).toBe(1);

            // 5. Stays archived up to +30d - 1m with 0 debits, then deletes at +30d.
            clockMs = expectedDeleteAt - 60_000;
            worker.wake();
            await worker.settled();
            expect(destroySpy).not.toHaveBeenCalled();

            clockMs = expectedDeleteAt;
            worker.wake();
            await worker.settled();
            expect(destroySpy).toHaveBeenCalledTimes(1);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({
                allocation: 'confirmed-absent',
            });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).archivedAt).not.toBeNull();
            expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id, kind: 'adjustment' } })).toBe(1);
            expect(events).toEqual(['stop-vm', 'archive-failed', 'snapshot-created', 'release-vm', 'destroy-resource']);
        } finally {
            await worker.stop();
        }
    });

    it('reuses a Stopped or Archived funded Machine via billed lease re-wake, resets archiveAt & deleteAt, and refuses unbilled reuse', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Exactly enough for 1h hold (500), plus small margin after 10m awake (~84 debited -> 416 left < 500).
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-1:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 500,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const provisionSpy = vi.fn(async ({ managed }: { managed: { id: string } }) => ({
            nativeResource: { sandboxId: `sbx-${managed.id}` },
            installationPublicKey: tweetnacl.sign.keyPair().publicKey,
        }));
        const wakeStoppedSpy = vi.fn(async () => undefined);
        const restoreSpy = vi.fn(async () => undefined);
        const stopSpy = vi.fn(async () => undefined);
        const archiveSpy = vi.fn(async ({ managedId }: { managedId: string }) => ({
            recoveryRef: `snap-${managedId}`,
            releaseVm: async () => undefined,
        }));
        const onError = vi.fn();

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 10,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: provisionSpy,
            wakeStoppedMachine: wakeStoppedSpy,
            restoreHostedMachine: restoreSpy,
            stopHostedMachine: stopSpy,
            archiveHostedMachine: archiveSpy,
            onError,
        });

        try {
            await worker.settled();
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            // Stop after 10 minutes -> debits ~84 credits, leaving 416 (< 500 hold).
            clockMs += 10 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            expect(stopSpy).toHaveBeenCalledTimes(1);

            // Insufficient credits must refuse reuse cleanly (never wake unbilled).
            const { run: deniedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(wakeStoppedSpy).not.toHaveBeenCalled();
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: deniedRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });

            // Top up credits -> reuse the SAME Stopped Machine with a billed lease and reset archiveAt/deleteAt.
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                key: `grant-2:${account.id}`,
                accountId: account.id,
                kind: 'purchased',
                credits: 2_000,
                createdAt: new Date(clockMs),
            }));
            const { run: resumeStoppedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(wakeStoppedSpy).toHaveBeenCalledTimes(1);
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const resumedStopped = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(resumedStopped.admittedActionRequestId).toBe(resumeStoppedRun.id);
            expect(projectManagedMachine(resumedStopped).hostedLifecycle).toEqual({
                state: 'running',
                archiveAt: null,
                deleteAt: null,
            });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });

            // Stop again after 5 minutes, advance +7d to archive, then restore the SAME Archived Machine at +15d.
            clockMs += 5 * 60_000;
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: resumeStoppedRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            expect(stopSpy).toHaveBeenCalledTimes(2);
            expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id, kind: 'adjustment' } })).toBeGreaterThanOrEqual(2);

            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            worker.wake();
            await worker.settled();
            expect(archiveSpy).toHaveBeenCalledTimes(1);
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toMatchObject({ state: 'archived', recoveryRef: `snap-${managed.id}`, archiveAt: null });

            clockMs += 8 * 24 * 60 * 60 * 1000;
            const { run: restoreArchivedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(restoreSpy).toHaveBeenCalledWith(expect.objectContaining({
                managedId: managed.id,
                enrolledMachineId: managed.enrolledMachineId,
                recoveryRef: `snap-${managed.id}`,
            }));
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const restoredRow = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(restoredRow.admittedActionRequestId).toBe(restoreArchivedRun.id);
            expect(projectManagedMachine(restoredRow).hostedLifecycle).toEqual({
                state: 'running',
                archiveAt: null,
                deleteAt: null,
            });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });
        } finally {
            await worker.stop();
        }
    });

    it('stops and archives immediately on plan lapse, blocks new compute while lapsed, retains 30 days, and restores same Machine on renewal', async () => {
        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const account = await db.account.create({
            data: {
                encryptionMode: 'plain',
                plan: 'pro',
                planSource: 'polar',
                planEndsAt: new Date(clockMs + 10 * 24 * 60 * 60 * 1000),
                planRenews: true,
            },
        });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: initialRun } = await admitRunForPreset(account.id, presetId);

        const provisionSpy = vi.fn(async ({ managed }: { managed: { id: string } }) => ({
            nativeResource: { sandboxId: `sbx-${managed.id}` },
            installationPublicKey: tweetnacl.sign.keyPair().publicKey,
        }));
        const stopSpy = vi.fn(async () => undefined);
        const releaseVmSpy = vi.fn(async () => undefined);
        const archiveSpy = vi.fn(async ({ managedId }: { managedId: string }) => ({
            recoveryRef: `snap-lapse-${managedId}`,
            releaseVm: releaseVmSpy,
        }));
        const restoreSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(clockMs), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 10,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: provisionSpy,
            stopHostedMachine: stopSpy,
            archiveHostedMachine: archiveSpy,
            restoreHostedMachine: restoreSpy,
            destroyHostedMachine: destroySpy,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            await db.automationRun.update({ where: { id: initialRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            // Payment failure / plan lapse at T + 20m.
            clockMs += 20 * 60_000;
            const lapsedAt = clockMs;
            await db.account.update({
                where: { id: account.id },
                data: { planEndsAt: new Date(lapsedAt), planRenews: false, planVoiceBillingBlocked: true },
            });

            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(archiveSpy).toHaveBeenCalledTimes(1);
            expect(releaseVmSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toEqual({
                    state: 'archived',
                    stoppedAt: lapsedAt,
                    archivedAt: lapsedAt,
                    archiveAt: null,
                    deleteAt: lapsedAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
                    recoveryRef: `snap-lapse-${managed.id}`,
                    lapsedAt,
                });

            // New compute while lapsed is blocked with plan_lapsed (0 allocations, 0 restores).
            const { run: blockedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: blockedRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'plan_lapsed' });
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(restoreSpy).not.toHaveBeenCalled();

            // Renewal at lapsedAt + 20d restores the SAME retained Machine.
            clockMs = lapsedAt + 20 * 24 * 60 * 60 * 1000;
            await db.account.update({
                where: { id: account.id },
                data: {
                    planEndsAt: new Date(clockMs + 30 * 24 * 60 * 60 * 1000),
                    planRenews: true,
                    planVoiceBillingBlocked: false,
                },
            });
            const { run: renewedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(restoreSpy).toHaveBeenCalledWith(expect.objectContaining({
                managedId: managed.id,
                enrolledMachineId: managed.enrolledMachineId,
                recoveryRef: `snap-lapse-${managed.id}`,
            }));
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toEqual({
                    state: 'running',
                    archiveAt: null,
                    deleteAt: null,
                });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).admittedActionRequestId)
                .toBe(renewedRun.id);
        } finally {
            await worker.stop();
        }
    });

    it('destroys immediately on explicit Delete even when stopped or archived well before deleteAt', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(clockMs), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 10,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            destroyHostedMachine: destroySpy,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            expect(destroySpy).not.toHaveBeenCalled();

            // Explicit Delete destroys immediately even though deleteAt is 30 days away.
            await db.managedMachine.update({
                where: { id: managed.id },
                data: { desired: 'delete', desiredWhen: 'now', intentRevision: { increment: 1 } },
            });
            worker.wake();
            await worker.settled();

            expect(destroySpy).toHaveBeenCalledTimes(1);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).archivedAt).not.toBeNull();
        } finally {
            await worker.stop();
        }
    });

    it('stops and archives (never deletes) when running lease becomes unusable/exhausted, retains for 30 days, and restores same Machine ID on top-up', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Exactly 1h hold (500 credits); after 1h expires, 0 credits remain until top-up.
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-initial:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 500,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const provisionSpy = vi.fn(async ({ managed }: { managed: { id: string } }) => ({
            nativeResource: { sandboxId: `sbx-${managed.id}` },
            installationPublicKey: tweetnacl.sign.keyPair().publicKey,
        }));
        const stopSpy = vi.fn(async () => undefined);
        const releaseVmSpy = vi.fn(async () => undefined);
        const archiveSpy = vi.fn(async ({ managedId }: { managedId: string }) => ({
            recoveryRef: `snap-exhausted-${managedId}`,
            releaseVm: releaseVmSpy,
        }));
        const restoreSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async () => true);

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 10,
                providerRates: { e2b: 0.4 },
                maxLeaseSeconds: 3600,
                now: () => new Date(clockMs),
            },
            provisionSandbox: provisionSpy,
            stopHostedMachine: stopSpy,
            archiveHostedMachine: archiveSpy,
            restoreHostedMachine: restoreSpy,
            destroyHostedMachine: destroySpy,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy', managedActivityIdleSince: null },
            });

            // Exhaust the 1h lease while busy -> MUST stop + archive (NEVER delete).
            clockMs = Date.parse('2026-12-09T11:00:01Z');
            const expiredAt = clockMs;
            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(archiveSpy).toHaveBeenCalledTimes(1);
            expect(releaseVmSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();

            const afterExpiry = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterExpiry.archivedAt).toBeNull();
            expect(afterExpiry.allocation).toBe('bound');
            expect(projectManagedMachine(afterExpiry).hostedLifecycle).toEqual({
                state: 'archived',
                stoppedAt: expiredAt,
                archivedAt: expiredAt,
                archiveAt: null,
                deleteAt: expiredAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
                recoveryRef: `snap-exhausted-${managed.id}`,
            });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'hibernated', endedAt: new Date(expiredAt) });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: firstRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });

            // New Run while credits are exhausted refuses cleanly (0 restores, 0 allocations).
            const { run: exhaustedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: exhaustedRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });
            expect(restoreSpy).not.toHaveBeenCalled();
            expect(provisionSpy).toHaveBeenCalledTimes(1);

            // Top up credits before +30d -> restores the EXACT same Machine ID and resets archiveAt/deleteAt.
            clockMs = expiredAt + 10 * 24 * 60 * 60 * 1000;
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                key: `grant-topup:${account.id}`,
                accountId: account.id,
                kind: 'purchased',
                credits: 2_000,
                createdAt: new Date(clockMs),
            }));
            const { run: restoredRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(restoreSpy).toHaveBeenCalledWith(expect.objectContaining({
                managedId: managed.id,
                enrolledMachineId: managed.enrolledMachineId,
                recoveryRef: `snap-exhausted-${managed.id}`,
            }));
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const restoredRow = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(restoredRow.id).toBe(managed.id);
            expect(restoredRow.enrolledMachineId).toBe(managed.enrolledMachineId);
            expect(restoredRow.admittedActionRequestId).toBe(restoredRun.id);
            expect(projectManagedMachine(restoredRow).hostedLifecycle).toEqual({
                state: 'running',
                archiveAt: null,
                deleteAt: null,
            });
        } finally {
            await worker.stop();
        }
    });
});
