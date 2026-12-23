import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import {
    HOSTED_SANDBOX_ARCHIVE_AFTER_MS,
    HOSTED_SANDBOX_DELETE_AFTER_MS,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { findAndClaimStoppedHostedPresetMachineInTx } from '@/app/machines/managed/hostedPresetController';
import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import { readStoredOpaquePresetLaunch, storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import { readAccountPlanEntitlementInTx, readAccountPlanLapseStateInTx } from '@/app/plans/accountPlanEntitlement';
import { recordSandboxCreditEntryInTx, reserveHostedSandboxLease } from '@/app/sandboxes/sandboxLedger';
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
            restoreHostedMachine: async () => undefined,
            deleteHostedArchive: async () => true,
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
            // A terminal Run can still owe an Always-On reply: guest idle is not stop eligibility.
            const enrolledMachine = await db.machine.findUniqueOrThrow({ where: { id: managed.enrolledMachineId! }, select: { id: true, installationId: true } });
            await db.automationRun.update({ where: { id: run.id }, data: {
                state: 'succeeded', finishedAt: new Date(),
                causeKind: 'conversation',
                legacyManualIdempotencyKey: null,
                triggerId: null,
                causeTriggerKind: null,
                causeTriggerRevision: null,
                causeEventPluginId: null,
                causeEventLocalId: null,
                causeScheduledFor: null,
                causeSourceSelectorId: null,
                causeOccurredAt: new Date(),
                occurrenceKey: 'b9-conversation',
                triggerEvidenceEnvelope: '{"t":"plain","v":{}}',
                occurrenceEvidenceEqualityTag: null,
                replyContextEnvelope: '{}',
                replyHandoffActionPluginId: 'happier.channel.telegram',
                replyHandoffActionLocalId: 'reply',
                replyHandoffTargetMachineId: enrolledMachine.id,
                replyHandoffTargetMachineInstallationId: enrolledMachine.installationId ?? 'inst-1',
                replyHandoffTargetMaterializationId: 'mat-1',
                replyHandoffId: 'handoff-b9',
                claimedByMachineId: managed.enrolledMachineId!,
                replyHandoffState: 'ready',
            } });

            worker.wake();
            await worker.settled();
            expect(onError).not.toHaveBeenCalled();
            expect(stopSpy).not.toHaveBeenCalled();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } }))
                .toMatchObject({ desired: 'start' });

            // Successful reply handoff settlement restores ordinary idle-stop eligibility.
            await db.automationRun.update({ where: { id: run.id }, data: { replyHandoffState: 'accepted' } });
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
                    vmReleased: true,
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
            deleteHostedArchive: async () => true,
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
            deleteHostedArchive: async () => true,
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
                    vmReleased: true,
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
            deleteHostedArchive: async () => true,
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
                vmReleased: true,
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

    it('F1: failed archived restore preserves recoveryRef & dates and never falls back to power-starting a destroyed VM', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-f1:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        let failRestoreOnce = true;
        const wakeStoppedSpy = vi.fn(async () => undefined);
        const restoreSpy = vi.fn(async ({ managedId }: { managedId: string }) => {
            if (failRestoreOnce) {
                failRestoreOnce = false;
                throw new Error('transient restore outage');
            }
            return { nativeResource: { sandboxId: `sbx-restored-${managedId}` } };
        });
        const onError = vi.fn();

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            wakeStoppedMachine: wakeStoppedSpy,
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-f1-${managedId}`,
                releaseVm: async () => undefined,
            }),
            restoreHostedMachine: restoreSpy,
            deleteHostedArchive: async () => true,
            onError,
        });

        let managedId = '';
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            managedId = managed.id;

            // Stop & archive at +7d.
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            worker.wake();
            await worker.settled();

            const archivedBeforeRestore = projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle;
            expect(archivedBeforeRestore).toMatchObject({ state: 'archived', recoveryRef: `snap-f1-${managed.id}`, vmReleased: true });

            // First restore attempt throws -> recoveryRef, deleteAt, desired='stop', and lease='hibernated' MUST stay intact.
            const { run: retryRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(restoreSpy).toHaveBeenCalledTimes(1);
            expect(wakeStoppedSpy).not.toHaveBeenCalled();
            const afterFailedRestore = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterFailedRestore.desired).toBe('stop');
            expect(projectManagedMachine(afterFailedRestore).hostedLifecycle).toEqual(archivedBeforeRestore);
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'hibernated' });

            // Retry succeeds -> restores the same Machine with updated resource & resets archiveAt/deleteAt.
            worker.wake();
            await worker.settled();
            expect(restoreSpy).toHaveBeenCalledTimes(2);
            const afterSuccess = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterSuccess.admittedActionRequestId).toBe(retryRun.id);
            expect(afterSuccess.resource).toEqual({ sandboxId: `sbx-restored-${managed.id}` });
            expect(projectManagedMachine(afterSuccess).hostedLifecycle).toEqual({
                state: 'running',
                archiveAt: null,
                deleteAt: null,
            });
        } finally {
            await worker.stop();
        }

        // Part B: Without restoreHostedMachine, restoring an archived Machine MUST fail closed (never call wakeStoppedMachine).
        const noRestoreWakeSpy = vi.fn(async () => undefined);
        await db.managedMachine.update({
            where: { id: managedId },
            data: {
                desired: 'stop',
                admittedInput: {
                    ...(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).admittedInput as Record<string, unknown>,
                    hostedLifecycle: {
                        state: 'archived',
                        stoppedAt: clockMs,
                        archivedAt: clockMs,
                        archiveAt: null,
                        deleteAt: clockMs + HOSTED_SANDBOX_DELETE_AFTER_MS,
                        recoveryRef: `snap-f1-${managedId}`,
                        vmReleased: true,
                    },
                },
            },
        });
        await db.hostedSandboxLease.update({
            where: { managedMachineId: managedId },
            data: { status: 'hibernated', endedAt: new Date(clockMs), hibernatedAt: new Date(clockMs) },
        });
        const workerWithoutRestore = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            wakeStoppedMachine: noRestoreWakeSpy,
            onError: vi.fn(),
        });
        try {
            await admitRunForPreset(account.id, presetId);
            workerWithoutRestore.wake();
            await workerWithoutRestore.settled();
            expect(noRestoreWakeSpy).not.toHaveBeenCalled();
            const stillArchived = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            expect(stillArchived.desired).toBe('stop');
            expect(projectManagedMachine(stillArchived).hostedLifecycle).toMatchObject({
                state: 'archived',
                recoveryRef: `snap-f1-${managedId}`,
            });
        } finally {
            await workerWithoutRestore.stop();
        }
    });

    it('F2: readAccountPlanLapseStateInTx shares canonical Team-winner precedence with readAccountPlanEntitlementInTx', async () => {
        const now = new Date('2026-12-09T12:00:00Z');
        const cloudEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_PLANS__CONFIG: 'cloud' };
        const table = resolveLimitTable(cloudEnv, now);
        const account = await db.account.create({
            data: {
                encryptionMode: 'plain',
                plan: 'pro',
                planSource: 'polar',
                planEndsAt: new Date('2026-12-01T00:00:00Z'), // personal plan expired
                planRenews: false,
            },
        });
        // Without a team, personal expired plan is lapsed (matches readAccountPlanEntitlementInTx).
        const [lapsedPersonal, personalEnt] = await inTx(tx => Promise.all([
            readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now),
            readAccountPlanEntitlementInTx(tx, account.id, table, now),
        ]));
        expect(personalEnt?.team).toBeNull();
        expect(personalEnt?.resolved.graceEndsAt).not.toBeNull();
        expect(lapsedPersonal).toMatchObject({ lapsed: true, reason: 'plan_expired' });

        // Active paid Team covers the account -> NOT lapsed (matches readAccountPlanEntitlementInTx).
        const team = await db.team.create({
            data: {
                name: 'Paid Team',
                paidSeats: 5,
                planEndsAt: new Date('2027-01-01T00:00:00Z'),
                planVoiceBillingBlocked: false,
            },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: 'member', status: 'active' },
        });
        const [coveredByTeam, teamEnt] = await inTx(tx => Promise.all([
            readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now),
            readAccountPlanEntitlementInTx(tx, account.id, table, now),
        ]));
        expect(teamEnt?.team?.id).toBe(team.id);
        expect(teamEnt?.resolved.graceEndsAt).toBeNull();
        expect(coveredByTeam).toMatchObject({ lapsed: false });

        // When Team billing becomes blocked, account is lapsed with billing_blocked.
        await db.team.update({ where: { id: team.id }, data: { planVoiceBillingBlocked: true } });
        const teamBlocked = await inTx(tx => readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now));
        expect(teamBlocked).toMatchObject({ lapsed: true, reason: 'billing_blocked' });
    });

    it('F3 + F6: retries failed VM release after archive and deletes snapshot before terminal delete (retrying on snapshot-delete failure)', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-f3f6:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const releaseRetrySpy = vi.fn(async () => undefined);
        let failSnapshotDeleteOnce = true;
        const deleteArchiveSpy = vi.fn(async () => {
            if (failSnapshotDeleteOnce) {
                failSnapshotDeleteOnce = false;
                return false;
            }
            return true;
        });
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(clockMs), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-f3f6-${managedId}`,
                releaseVm: async () => { throw new Error('vm release failed transiently'); },
            }),
            restoreHostedMachine: async () => undefined,
            releaseArchivedMachineVm: releaseRetrySpy,
            deleteHostedArchive: deleteArchiveSpy,
            destroyHostedMachine: destroySpy,
            onError: vi.fn(),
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

            // F6: Archive at +7d commits durable recoveryRef with vmReleased=false when releaseVm throws.
            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            worker.wake();
            await worker.settled();
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toMatchObject({ state: 'archived', recoveryRef: `snap-f3f6-${managed.id}`, vmReleased: false });

            // Next sweep retries VM release via releaseArchivedMachineVm and sets vmReleased=true.
            worker.wake();
            await worker.settled();
            expect(releaseRetrySpy).toHaveBeenCalledTimes(1);
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toMatchObject({ state: 'archived', recoveryRef: `snap-f3f6-${managed.id}`, vmReleased: true });

            // F3: At +30d, first snapshot deletion returns false -> terminal delete MUST NOT run yet.
            clockMs += HOSTED_SANDBOX_DELETE_AFTER_MS;
            worker.wake();
            await worker.settled();
            expect(deleteArchiveSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).archivedAt).toBeNull();

            // Next sweep deletes snapshot then marks terminal archivedAt.
            worker.wake();
            await worker.settled();
            expect(deleteArchiveSpy).toHaveBeenCalledTimes(2);
            expect(destroySpy).toHaveBeenCalledTimes(1);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).archivedAt).not.toBeNull();
        } finally {
            await worker.stop();
        }
    });

    it('F4: abort arriving during wake still begins the billed lease once provider wake succeeds', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-f4:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        let enteredWake!: () => void;
        let finishWake!: () => void;
        const wakeEntered = new Promise<void>(resolve => { enteredWake = resolve; });
        const wakeGate = new Promise<void>(resolve => { finishWake = resolve; });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            wakeStoppedMachine: async () => {
                enteredWake();
                await wakeGate;
            },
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
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            // Trigger wake, abort worker while wake is in-flight, then let provider wake resolve.
            await admitRunForPreset(account.id, presetId);
            worker.wake();
            await wakeEntered;
            const stopping = worker.stop();
            finishWake();
            await stopping;

            // Lease MUST have transitioned to 'running' (never left running unbilled!).
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });
        } finally {
            finishWake();
            await worker.stop();
        }
    });

    it('F5: enforces globalDailyLimitUsd across multiple same-day re-wakes of the same Machine', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-f5:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 10_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: run1 } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        // Rate $1.00 / standard hour (1000 millicredits). Small tier 1h hold = 500 millicredits ($0.50).
        // Limit $0.75: Segment 1 (20m = 167 mc = $0.167) + Segment 2 (20m = 167 mc = $0.167) = $0.334.
        // Segment 3 hold ($0.50) pushes projected total to $0.834 > $0.75 -> MUST fail with spend_limit_reached!
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 0.75, providerRates: { e2b: 1.0 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            wakeStoppedMachine: async () => undefined,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const idleSince = new Date(Date.now() - 120_000);

            // Segment 1: 20 minutes awake -> stop & settle (~167 mc debited today).
            clockMs += 20 * 60_000;
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run1.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            // Segment 2: re-wake same day ($0.167 + $0.50 = $0.667 <= $0.75 -> allowed), run 20m -> stop & settle (~167 mc).
            const { run: run2 } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });

            clockMs += 20 * 60_000;
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run2.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            // Segment 3: same-day re-wake pushes projected daily spend ($0.334 + $0.50 = $0.834 > $0.75) -> refused!
            const { run: run3 } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run3.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'spend_limit_reached' });
        } finally {
            await worker.stop();
        }
    });

    it('W21B-1 + W21B-2 + W21B-3: delete does not wedge without deleteHostedArchive; unrestorable archive fails Run cleanly; interrupted mid-restore recovers', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w21b:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: run1 } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(clockMs), allocation: 'confirmed-absent' },
            });
            return true;
        });

        // Provision & archive Machine.
        const setupWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-w21b-${managedId}`,
                releaseVm: async () => undefined,
            }),
            restoreHostedMachine: async () => undefined,
            deleteHostedArchive: async () => true,
        });
        let managedId = '';
        try {
            await setupWorker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            managedId = managed.id;
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run1.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            setupWorker.wake();
            await setupWorker.settled();
            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            setupWorker.wake();
            await setupWorker.settled();
        } finally {
            await setupWorker.stop();
        }

        // W21B-2: Worker WITHOUT restoreHostedMachine does NOT claim archived Machine and settles Run as provider_unavailable (no infinite retries).
        const noRestoreWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            wakeStoppedMachine: vi.fn(async () => undefined),
            destroyHostedMachine: destroySpy,
        });
        try {
            const { run: unrestorableRun } = await admitRunForPreset(account.id, presetId);
            noRestoreWorker.wake();
            await noRestoreWorker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: unrestorableRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).desired).toBe('stop');

            // W21B-3: Simulate an interrupted mid-restore (desired='start', state='archived', reserved lease, terminal Run, no active job).
            await db.managedMachine.update({
                where: { id: managedId },
                data: { desired: 'start', desiredWhen: 'now' },
            });
            await db.hostedSandboxLease.update({
                where: { managedMachineId: managedId },
                data: { status: 'reserved', startedAt: null, endedAt: null },
            });
            noRestoreWorker.wake();
            await noRestoreWorker.settled();
            const recovered = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            expect(recovered.desired).toBe('stop');
            expect(projectManagedMachine(recovered).hostedLifecycle).toMatchObject({
                state: 'archived',
                recoveryRef: `snap-w21b-${managedId}`,
            });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                .toMatchObject({ status: 'hibernated' });

            // W21B-1: At +30d WITHOUT deleteHostedArchive injected, delete proceeds cleanly and does NOT wedge!
            clockMs += HOSTED_SANDBOX_DELETE_AFTER_MS;
            noRestoreWorker.wake();
            await noRestoreWorker.settled();
            expect(destroySpy).toHaveBeenCalledTimes(1);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).archivedAt).not.toBeNull();
        } finally {
            await noRestoreWorker.stop();
        }
    });

    it('W21B-5: Team expired past grace still reports lapsed: true when Account has no active personal plan', async () => {
        const now = new Date('2026-12-09T12:00:00Z');
        const cloudEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_PLANS__CONFIG: 'cloud' };
        const account = await db.account.create({
            data: { encryptionMode: 'plain', plan: null, planEndsAt: null, planRenews: false },
        });
        // Team expired 120 days ago (past 90-day grace window!).
        const pastGraceEndedAt = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000);
        const team = await db.team.create({
            data: {
                name: 'Past-Grace Team',
                paidSeats: 3,
                planEndsAt: pastGraceEndedAt,
                planVoiceBillingBlocked: false,
            },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: 'member', status: 'active' },
        });
        const lapse = await inTx(tx => readAccountPlanLapseStateInTx(tx, account.id, cloudEnv, now));
        expect(lapse).toMatchObject({ lapsed: true, reason: 'plan_expired', lapsedAt: pastGraceEndedAt });
    });

    it('W21B-8: best-effort stops woken VM if beginHostedSandboxLeaseInTx fails after wake succeeds', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w21b8:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: run1 } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const stopSpy = vi.fn(async () => undefined);
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: stopSpy,
            wakeStoppedMachine: async ({ managedId }) => {
                // Corrupt lease fenceToken mid-wake so beginHostedSandboxLeaseInTx throws lease_unavailable.
                await db.hostedSandboxLease.update({
                    where: { managedMachineId: managedId },
                    data: { fenceToken: 'rotated-concurrently' },
                });
            },
            onError: vi.fn(),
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
            await db.automationRun.update({ where: { id: run1.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            expect(stopSpy).toHaveBeenCalledTimes(1);

            const { run: run2 } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            // W21B-8: best-effort stop MUST have been called after beginHostedSandboxLeaseInTx failed!
            expect(stopSpy).toHaveBeenCalledTimes(2);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run2.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).desired).toBe('stop');
        } finally {
            await worker.stop();
        }
    });

    it('W21C-1: replayed queued Run for an archived Machine on worker restart routes through restoreHostedMachine and never power-starts destroyed VM', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w21c1:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: run1 } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const setupWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-w21c1-${managedId}`,
                releaseVm: async () => undefined,
            }),
            restoreHostedMachine: async () => undefined,
            deleteHostedArchive: async () => true,
        });
        let managedId = '';
        try {
            await setupWorker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            managedId = managed.id;
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run1.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            setupWorker.wake();
            await setupWorker.settled();
            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            setupWorker.wake();
            await setupWorker.settled();
        } finally {
            await setupWorker.stop();
        }

        // Simulate worker restart right after real billed lease reservation + claim (before restore executes).
        const { run: replayedRun } = await admitRunForPreset(account.id, presetId);
        const reserved = await reserveHostedSandboxLease({
            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
            accountId: account.id,
            managedMachineId: managedId,
            provider: 'e2b',
            resourceTier: 'standard_2vcpu_4gb',
            now: new Date(clockMs),
            maxLeaseSeconds: 3600,
            globalDailyLimitUsd: 10,
            providerRates: { e2b: 0.4 },
            allowReopenHibernated: true,
        });
        const claimed = await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            presetId,
            runId: replayedRun.id,
            managedId,
            fundedLease: { leaseId: reserved.id, fenceToken: reserved.fenceToken },
            now: new Date(clockMs),
        }));
        expect(claimed?.managedId).toBe(managedId);

        const wakeStoppedSpy = vi.fn(async () => undefined);
        const restoreSpy = vi.fn(async ({ managedId: id }: { managedId: string }) => ({
            nativeResource: { sandboxId: `sbx-replayed-${id}` },
        }));
        const restartWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            wakeStoppedMachine: wakeStoppedSpy,
            restoreHostedMachine: restoreSpy,
            deleteHostedArchive: async () => true,
        });
        try {
            await restartWorker.settled();
            expect(wakeStoppedSpy).not.toHaveBeenCalled();
            expect(restoreSpy).toHaveBeenCalledWith(expect.objectContaining({
                managedId,
                recoveryRef: `snap-w21c1-${managedId}`,
            }));
            const restored = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            expect(restored.resource).toEqual({ sandboxId: `sbx-replayed-${managedId}` });
            expect(projectManagedMachine(restored).hostedLifecycle).toEqual({
                state: 'running',
                archiveAt: null,
                deleteAt: null,
            });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                .toMatchObject({ status: 'running' });
        } finally {
            await restartWorker.stop();
        }
    });

    it('W21C-2 + W21C-5: without archive hooks, +7d retains stopped with zero errors/5s retry storm, and Team expired >30d ago still gets 30d retention', async () => {
        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w21c25:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        const onError = vi.fn();
        const stopSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async () => true);

        // Worker with NO archiveHostedMachine/restoreHostedMachine/deleteHostedArchive (production default).
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: stopSpy,
            destroyHostedMachine: destroySpy,
            onError,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            // W21C-5: Join a Team whose planEndsAt expired 120 days ago -> MUST NOT delete immediately; MUST stop and grant full 30d retention from now!
            const pastGraceTeam = await db.team.create({
                data: {
                    name: 'Old Lapsed Team',
                    paidSeats: 3,
                    planEndsAt: new Date(clockMs - 120 * 24 * 60 * 60 * 1000),
                    planVoiceBillingBlocked: false,
                },
            });
            await db.teamMembership.create({
                data: { teamId: pastGraceTeam.id, accountId: account.id, role: 'member', status: 'active' },
            });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            const lapseObservedAt = clockMs;
            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
            const afterLapse = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterLapse.archivedAt).toBeNull();
            expect(projectManagedMachine(afterLapse).hostedLifecycle).toMatchObject({
                state: 'stopped',
                archiveAt: null,
                deleteAt: lapseObservedAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
            });

            // W21C-2: Advance past +7d (to +10d) -> still retained cleanly with ZERO errors (no 5s retry storm!).
            clockMs = lapseObservedAt + 10 * 24 * 60 * 60 * 1000;
            worker.wake();
            await worker.settled();
            expect(destroySpy).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
        } finally {
            await worker.stop();
        }
    });

    it('P1-1: replayed archived restore updates ManagedMachine.launch and falls back to native power stop on failure without overwriting recoveryRef', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-p1-1:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const resourceId = randomUUID();
        const presetId = randomUUID();
        const teamId = 'team-p1-1';
        const projectId = 'project-p1-1';
        await db.savedSecretResource.create({
            data: {
                id: resourceId,
                ownerAccountId: account.id,
                displayName: 'Vercel',
                kind: 'token',
                revision: 1,
                encryptionMode: 'plain',
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: 'plain',
                    keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Vercel',
                            kind: 'token',
                            value: JSON.stringify({ token: 'tok-p1-1', teamId, projectId }),
                            hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }],
                        },
                    },
                }),
            },
        });

        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const saved = await app.inject({
                method: 'POST',
                url: '/v1/machines/presets/create',
                headers: { 'x-test-user-id': account.id },
                payload: {
                    homeId,
                    id: presetId,
                    owner: { kind: 'account', accountId: account.id },
                    contentEncryptionMode: 'plain',
                    retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' },
                    wakeOnAcceptedMessage: true,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Credits Vercel Sandbox',
                            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                            launch: {
                                provider: { pluginId: 'happier.machine.vercel', localId: 'sandbox' },
                                schemaVersion: 1,
                                name: 'Credits Vercel Sandbox',
                                choices: { image: 'node:22', region: 'iad1', vcpus: 1, timeoutMs: 300_000, snapshotExpirationMs: 0, size: 'small' },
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

        const { run: run1 } = await admitRunForPreset(account.id, presetId);
        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const setupWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { vercel: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { teamId, projectId, name: `happier-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-p1-1-${managedId}`,
                releaseVm: async () => undefined,
            }),
            restoreHostedMachine: async () => undefined,
            deleteHostedArchive: async () => true,
        });
        let managedId = '';
        try {
            await setupWorker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            managedId = managed.id;
            // Persist a plain bound nativeResult on launch (as native provisioning does).
            const storedLaunch = readStoredOpaquePresetLaunch(managed.launch);
            const launchContent = storedLaunch.content as { t: 'plain'; v: Record<string, unknown> };
            await db.managedMachine.update({
                where: { id: managed.id },
                data: {
                    bootstrapCredentialRef: { kind: 'shared_resource', resourceId, resourceRevision: 1 },
                    launch: storeOpaquePresetLaunch({
                        ...storedLaunch,
                        content: {
                            t: 'plain',
                            v: {
                                ...launchContent.v,
                                nativeResult: {
                                    kind: 'bound',
                                    resource: {
                                        origin: 'created',
                                        schemaVersion: 1,
                                        contributionRef: { pluginId: 'happier.machine.vercel', localId: 'sandbox' },
                                        value: { teamId, projectId, name: `happier-${managed.id}`, managedId: managed.id, createdAt: 1 },
                                    },
                                },
                            },
                        },
                    }) as never,
                },
            });
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: run1.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            setupWorker.wake();
            await setupWorker.settled();
            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            setupWorker.wake();
            await setupWorker.settled();
        } finally {
            await setupWorker.stop();
        }

        // Part A: Replayed archived restore fails mid-commit (lease fence rotated) with NO stopHostedMachine injected ->
        // MUST fall back to native power:stop with the restored overrideResource and preserve recoveryRef!
        const { run: failedReplayRun } = await admitRunForPreset(account.id, presetId);
        const reservedFail = await reserveHostedSandboxLease({
            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
            accountId: account.id,
            managedMachineId: managedId,
            provider: 'vercel',
            resourceTier: 'standard_2vcpu_4gb',
            now: new Date(clockMs),
            maxLeaseSeconds: 3600,
            globalDailyLimitUsd: 10,
            providerRates: { vercel: 0.4 },
            allowReopenHibernated: true,
        });
        await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            presetId,
            runId: failedReplayRun.id,
            managedId,
            fundedLease: { leaseId: reservedFail.id, fenceToken: reservedFail.fenceToken },
            now: new Date(clockMs),
        }));

        const vercelStopPaths: string[] = [];
        const restoredFailName = `happier-restored-fail-${managedId}`;
        let failSandboxStatus: 'running' | 'stopped' = 'running';
        const fakeVercelFetch = vi.fn<typeof fetch>(async (url, init) => {
            const location = new URL(String(url));
            if (location.pathname === `/v2/sandboxes/${restoredFailName}` && init?.method === 'GET') {
                return Response.json({
                    sandbox: {
                        name: restoredFailName,
                        createdAt: 1,
                        currentSessionId: 'sess-restored-fail',
                        persistent: true,
                        status: failSandboxStatus,
                        ...(failSandboxStatus === 'stopped' ? { currentSnapshotId: 'snapshot-fail-1' } : {}),
                        tags: { 'happier-managed-id': managedId },
                    },
                    session: { id: 'sess-restored-fail', sourceSandboxName: restoredFailName, projectId, createdAt: 1 },
                });
            }
            if (location.pathname === '/v2/sandboxes/sessions/sess-restored-fail/stop' && init?.method === 'POST') {
                failSandboxStatus = 'stopped';
                vercelStopPaths.push(location.pathname);
                return Response.json({});
            }
            if (location.pathname === '/v2/sandboxes/snapshots/snapshot-fail-1') {
                return Response.json({ snapshot: { id: 'snapshot-fail-1', status: 'created', sourceSessionId: 'sess-restored-fail', createdAt: 1 } });
            }
            throw new Error(`Unexpected Vercel request: ${location.href}`);
        });

        const failReplayWorker = startHostedPresetWorker({
            redisEnabled: false,
            fetch: fakeVercelFetch,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { vercel: 0.4 }, now: () => new Date(clockMs) },
            // Intentionally omit stopHostedMachine so rollback MUST use native power:stop fallback.
            restoreHostedMachine: async () => {
                await db.hostedSandboxLease.update({
                    where: { managedMachineId: managedId },
                    data: { fenceToken: 'rotated-mid-replay-restore' },
                });
                return { nativeResource: { teamId, projectId, name: restoredFailName, managedId, createdAt: 1 } };
            },
            onError: vi.fn(),
        });
        try {
            await failReplayWorker.settled();
            expect(vercelStopPaths).toEqual(['/v2/sandboxes/sessions/sess-restored-fail/stop']);
            const afterFailedReplay = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            expect(afterFailedReplay.desired).toBe('stop');
            expect(projectManagedMachine(afterFailedReplay).hostedLifecycle).toMatchObject({
                state: 'archived',
                recoveryRef: `snap-p1-1-${managedId}`,
            });
        } finally {
            await failReplayWorker.stop();
        }

        // Part B: Successful replayed archived restore updates BOTH ManagedMachine.resource AND ManagedMachine.launch!
        await db.hostedSandboxLease.update({
            where: { managedMachineId: managedId },
            data: { status: 'hibernated', endedAt: new Date(clockMs), hibernatedAt: new Date(clockMs) },
        });
        const { run: successReplayRun } = await admitRunForPreset(account.id, presetId);
        const reservedOk = await reserveHostedSandboxLease({
            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
            accountId: account.id,
            managedMachineId: managedId,
            provider: 'vercel',
            resourceTier: 'standard_2vcpu_4gb',
            now: new Date(clockMs),
            maxLeaseSeconds: 3600,
            globalDailyLimitUsd: 10,
            providerRates: { vercel: 0.4 },
            allowReopenHibernated: true,
        });
        await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            presetId,
            runId: successReplayRun.id,
            managedId,
            fundedLease: { leaseId: reservedOk.id, fenceToken: reservedOk.fenceToken },
            now: new Date(clockMs),
        }));

        const restoredOkResource = { teamId, projectId, name: `happier-restored-ok-${managedId}` };
        const okReplayWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { vercel: 0.4 }, now: () => new Date(clockMs) },
            restoreHostedMachine: async () => ({ nativeResource: restoredOkResource }),
            deleteHostedArchive: async () => true,
        });
        try {
            await okReplayWorker.settled();
            const restoredRow = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            expect(restoredRow.resource).toEqual(restoredOkResource);
            expect(readStoredOpaquePresetLaunch(restoredRow.launch).content).toMatchObject({
                t: 'plain',
                v: {
                    nativeResult: {
                        kind: 'bound',
                        resource: { value: restoredOkResource },
                    },
                },
            });
        } finally {
            await okReplayWorker.stop();
        }
    });

    it('P1-2: native provider power stop preserves lapsedAt, deleteAt, and archiveAt: null when !canArchive', async () => {
        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-p1-2:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const resourceId = randomUUID();
        const presetId = randomUUID();
        const teamId = 'team-p1-2';
        const projectId = 'project-p1-2';
        await db.savedSecretResource.create({
            data: {
                id: resourceId,
                ownerAccountId: account.id,
                displayName: 'Vercel',
                kind: 'token',
                revision: 1,
                encryptionMode: 'plain',
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: 'plain',
                    keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Vercel',
                            kind: 'token',
                            value: JSON.stringify({ token: 'tok-p1-2', teamId, projectId }),
                            hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }],
                        },
                    },
                }),
            },
        });

        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const saved = await app.inject({
                method: 'POST',
                url: '/v1/machines/presets/create',
                headers: { 'x-test-user-id': account.id },
                payload: {
                    homeId,
                    id: presetId,
                    owner: { kind: 'account', accountId: account.id },
                    contentEncryptionMode: 'plain',
                    retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' },
                    wakeOnAcceptedMessage: true,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Credits Vercel Native Stop',
                            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                            launch: {
                                provider: { pluginId: 'happier.machine.vercel', localId: 'sandbox' },
                                schemaVersion: 1,
                                name: 'Credits Vercel Native Stop',
                                choices: { image: 'node:22', region: 'iad1', vcpus: 1, timeoutMs: 300_000, snapshotExpirationMs: 0, size: 'small' },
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

        const { run } = await admitRunForPreset(account.id, presetId);
        const vercelStopPaths: string[] = [];
        let managedName = '';
        let managedIdForFetch = '';
        let p12SandboxStatus: 'running' | 'stopped' = 'running';
        const fakeVercelFetch = vi.fn<typeof fetch>(async (url, init) => {
            const location = new URL(String(url));
            if (location.pathname === `/v2/sandboxes/${managedName}` && init?.method === 'GET') {
                return Response.json({
                    sandbox: {
                        name: managedName,
                        createdAt: 1,
                        currentSessionId: 'sess-p1-2',
                        persistent: true,
                        status: p12SandboxStatus,
                        ...(p12SandboxStatus === 'stopped' ? { currentSnapshotId: 'snapshot-p1-2' } : {}),
                        tags: { 'happier-managed-id': managedIdForFetch },
                    },
                    session: { id: 'sess-p1-2', sourceSandboxName: managedName, projectId, createdAt: 1 },
                });
            }
            if (location.pathname === '/v2/sandboxes/sessions/sess-p1-2/stop' && init?.method === 'POST') {
                p12SandboxStatus = 'stopped';
                vercelStopPaths.push(location.pathname);
                return Response.json({});
            }
            if (location.pathname === '/v2/sandboxes/snapshots/snapshot-p1-2') {
                return Response.json({ snapshot: { id: 'snapshot-p1-2', status: 'created', sourceSessionId: 'sess-p1-2', createdAt: 1 } });
            }
            throw new Error(`Unexpected Vercel request: ${location.href}`);
        });

        const onError = vi.fn();
        // Production default: NO stopHostedMachine and NO archive hooks (!canArchive).
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            fetch: fakeVercelFetch,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { vercel: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { teamId, projectId, name: `happier-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            onError,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            managedIdForFetch = managed.id;
            managedName = `happier-${managed.id}`;
            const storedLaunch = readStoredOpaquePresetLaunch(managed.launch);
            const launchContent = storedLaunch.content as { t: 'plain'; v: Record<string, unknown> };
            await db.managedMachine.update({
                where: { id: managed.id },
                data: {
                    bootstrapCredentialRef: { kind: 'shared_resource', resourceId, resourceRevision: 1 },
                    launch: storeOpaquePresetLaunch({
                        ...storedLaunch,
                        content: {
                            t: 'plain',
                            v: {
                                ...launchContent.v,
                                nativeResult: {
                                    kind: 'bound',
                                    resource: {
                                        origin: 'created',
                                        schemaVersion: 1,
                                        contributionRef: { pluginId: 'happier.machine.vercel', localId: 'sandbox' },
                                        value: { teamId, projectId, name: managedName, managedId: managed.id, createdAt: 1 },
                                    },
                                },
                            },
                        },
                    }) as never,
                },
            });

            const teamExpiredAt = new Date(clockMs - 120 * 24 * 60 * 60 * 1000);
            const pastGraceTeam = await db.team.create({
                data: {
                    name: 'Native Stop Lapsed Team',
                    paidSeats: 3,
                    planEndsAt: teamExpiredAt,
                    planVoiceBillingBlocked: false,
                },
            });
            await db.teamMembership.create({
                data: { teamId: pastGraceTeam.id, accountId: account.id, role: 'member', status: 'active' },
            });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            const lapseObservedAt = clockMs;
            worker.wake();
            await worker.settled();

            expect(onError).not.toHaveBeenCalled();
            expect(vercelStopPaths).toEqual(['/v2/sandboxes/sessions/sess-p1-2/stop']);
            const afterNativeStop = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(afterNativeStop.desired).toBe('stop');
            expect(projectManagedMachine(afterNativeStop).hostedLifecycle).toMatchObject({
                state: 'stopped',
                archiveAt: null,
                lapsedAt: teamExpiredAt.getTime(),
                deleteAt: lapseObservedAt + HOSTED_SANDBOX_DELETE_AFTER_MS,
            });
        } finally {
            await worker.stop();
        }
    });

    it('W100B-8: binds archived restore immediately without awaiting deleteHostedArchive, and settles archive cleanup before worker.settled()', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w100b8-primary:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const events: string[] = [];
        let deleteResolved = false;
        let markDeleteStarted!: () => void;
        let releaseDelete!: (value: boolean) => void;
        const deleteStarted = new Promise<void>(resolve => { markDeleteStarted = resolve; });
        const deleteGate = new Promise<boolean>(resolve => { releaseDelete = resolve; });
        let markReadyPlacement!: () => void;
        const readyPlacementReached = new Promise<void>(resolve => { markReadyPlacement = resolve; });
        let restorePhase = false;
        const onError = vi.fn();

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-w100b8-${managedId}`,
                releaseVm: async () => undefined,
            }),
            restoreHostedMachine: async ({ enrolledMachineId }) => {
                // Restored sandbox daemon is reachable so ready-placement + Run bind execute immediately.
                await db.machine.update({
                    where: { id: enrolledMachineId },
                    data: { active: true, lastActiveAt: new Date() },
                });
                events.push('restore-done');
            },
            deleteHostedArchive: async () => {
                events.push('delete-started');
                markDeleteStarted();
                const result = await deleteGate;
                deleteResolved = true;
                events.push('delete-resolved');
                return result;
            },
            onReadyPlacement: async () => {
                if (restorePhase) {
                    events.push('ready-placement');
                    markReadyPlacement();
                }
            },
            onError,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            // Idle-stop and archive the Machine at +7d.
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();

            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            worker.wake();
            await worker.settled();
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toMatchObject({ state: 'archived', recoveryRef: `snap-w100b8-${managed.id}` });

            // Trigger archived restore while deleteHostedArchive remains pending.
            clockMs += 24 * 60 * 60 * 1000;
            restorePhase = true;
            const { run: restoreRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();

            await deleteStarted;
            const readyOutcome = await Promise.race([
                readyPlacementReached.then(() => 'ready' as const),
                new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 1_500)),
            ]);
            expect(readyOutcome).toBe('ready');

            // Verify the Run assignment is persisted in SQLite BEFORE deleteHostedArchive resolves.
            let boundBeforeDeleteResolved = false;
            const deadline = Date.now() + 1_500;
            while (Date.now() < deadline) {
                const assignment = await db.automationRunAssignment.findFirst({
                    where: { runId: restoreRun.id, machineId: managed.enrolledMachineId! },
                });
                if (assignment) {
                    boundBeforeDeleteResolved = !deleteResolved;
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            expect(boundBeforeDeleteResolved).toBe(true);
            expect(deleteResolved).toBe(false);

            // worker.settled() MUST still wait until the in-flight archive cleanup finishes.
            let settledBeforeDelete = false;
            const settledPromise = worker.settled().then(() => {
                if (!deleteResolved) settledBeforeDelete = true;
            });
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(settledBeforeDelete).toBe(false);
            expect(deleteResolved).toBe(false);

            releaseDelete(true);
            await settledPromise;
            expect(deleteResolved).toBe(true);
            expect(onError).not.toHaveBeenCalled();
            expect(events).toEqual(['restore-done', 'delete-started', 'ready-placement', 'delete-resolved']);
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } }))
                .toMatchObject({ status: 'running' });
        } finally {
            releaseDelete(true);
            await worker.stop();
        }
    });

    it('W100B-8: isolates deleteHostedArchive rejections from bind success and from ready-placement refusals', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w100b8-errors:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 10_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        let deleteRejectMode = false;
        let throwTermsRefusal = false;
        let markDeleteStarted = () => undefined;
        let markRefusalThrown = () => undefined;
        let resolveDelete: (value: boolean) => void = () => undefined;
        let rejectDelete: (error: Error) => void = () => undefined;
        let deleteGate: Promise<boolean> = Promise.resolve(true);
        const onError = vi.fn();

        const resetDeleteGate = () => {
            const started = new Promise<void>(resolve => { markDeleteStarted = resolve; });
            deleteGate = new Promise<boolean>((resolve, reject) => {
                resolveDelete = resolve;
                rejectDelete = reject;
            });
            return started;
        };

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-w100b8-err-${managedId}`,
                releaseVm: async () => undefined,
            }),
            restoreHostedMachine: async ({ enrolledMachineId }) => {
                await db.machine.update({
                    where: { id: enrolledMachineId },
                    data: { active: true, lastActiveAt: new Date() },
                });
            },
            deleteHostedArchive: async () => {
                if (!deleteRejectMode) return true;
                markDeleteStarted();
                return await deleteGate;
            },
            onReadyPlacement: async () => {
                if (throwTermsRefusal) {
                    markRefusalThrown();
                    throw new HostedTermsOptInRequiredError();
                }
            },
            onError,
        });

        const stopAndArchive = async (managed: { id: string; enrolledMachineId: string | null }, runId: string) => {
            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managed.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded', finishedAt: new Date() } });
            worker.wake();
            await worker.settled();
            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            worker.wake();
            await worker.settled();
        };

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            // Case 1: deleteHostedArchive rejects AFTER bind succeeds -> onError notified, bind unaffected.
            await stopAndArchive(managed, firstRun.id);
            clockMs += 24 * 60 * 60 * 1000;
            deleteRejectMode = true;
            const started1 = resetDeleteGate();
            const { run: okBindRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await started1;
            const deadline1 = Date.now() + 1_500;
            let bound1 = false;
            while (Date.now() < deadline1) {
                if (await db.automationRunAssignment.findFirst({ where: { runId: okBindRun.id, machineId: managed.enrolledMachineId! } })) {
                    bound1 = true;
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            expect(bound1).toBe(true);
            const cleanupError1 = new Error('cloud archive delete 503');
            rejectDelete(cleanupError1);
            await worker.settled();

            expect(onError).toHaveBeenCalledWith(cleanupError1);
            const okRunAfter = await db.automationRun.findUniqueOrThrow({ where: { id: okBindRun.id } });
            expect(okRunAfter.state).not.toBe('failed');
            expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).hostedLifecycle)
                .toMatchObject({ state: 'running' });

            // Case 2: onReadyPlacement throws typed refusal while deleteHostedArchive is still pending and then rejects ->
            // cleanup still settles in finally and NEVER overwrites the typed refusal.
            onError.mockClear();
            await stopAndArchive(managed, okBindRun.id);
            clockMs += 24 * 60 * 60 * 1000;
            throwTermsRefusal = true;
            const refusalThrown = new Promise<void>(resolve => { markRefusalThrown = resolve; });
            const started2 = resetDeleteGate();
            const { run: refusedRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await started2;
            const refusalOutcome = await Promise.race([
                refusalThrown.then(() => 'thrown' as const),
                new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 1_500)),
            ]);
            expect(refusalOutcome).toBe('thrown');
            let settledBeforeCleanupReject = false;
            const settled2 = worker.settled().then(() => { settledBeforeCleanupReject = true; });
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(settledBeforeCleanupReject).toBe(false);
            const cleanupError2 = new Error('cloud archive delete timeout');
            rejectDelete(cleanupError2);
            await settled2;

            expect(await db.automationRun.findUniqueOrThrow({ where: { id: refusedRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'terms_acceptance_required' });
            expect(onError).toHaveBeenCalledWith(cleanupError2);
        } finally {
            resolveDelete(true);
            await worker.stop();
        }
    });

    it('W100B-8: replayed archived restore also binds immediately without awaiting deleteHostedArchive', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant-w100b8-replay:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const setupWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            stopHostedMachine: async () => undefined,
            archiveHostedMachine: async ({ managedId }) => ({
                recoveryRef: `snap-w100b8-replay-${managedId}`,
                releaseVm: async () => undefined,
            }),
            restoreHostedMachine: async () => undefined,
            deleteHostedArchive: async () => true,
        });

        let managedId = '';
        let enrolledMachineId = '';
        try {
            await setupWorker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            managedId = managed.id;
            enrolledMachineId = managed.enrolledMachineId!;

            clockMs += 5 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: managedId }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: enrolledMachineId },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            setupWorker.wake();
            await setupWorker.settled();

            clockMs += HOSTED_SANDBOX_ARCHIVE_AFTER_MS;
            setupWorker.wake();
            await setupWorker.settled();
        } finally {
            await setupWorker.stop();
        }

        // Simulate worker restart mid-restore: Machine already claimed (desired='start', archived) with reserved lease.
        clockMs += 24 * 60 * 60 * 1000;
        const { run: replayRun } = await admitRunForPreset(account.id, presetId);
        const reserved = await reserveHostedSandboxLease({
            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
            accountId: account.id,
            managedMachineId: managedId,
            provider: 'e2b',
            resourceTier: 'standard_2vcpu_4gb',
            now: new Date(clockMs),
            maxLeaseSeconds: 3600,
            globalDailyLimitUsd: 10,
            providerRates: { e2b: 0.4 },
            allowReopenHibernated: true,
        });
        await inTx(tx => findAndClaimStoppedHostedPresetMachineInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            presetId,
            runId: replayRun.id,
            managedId,
            fundedLease: { leaseId: reserved.id, fenceToken: reserved.fenceToken },
            now: new Date(clockMs),
        }));

        let deleteResolved = false;
        let markDeleteStarted!: () => void;
        let releaseDelete!: (value: boolean) => void;
        const deleteStarted = new Promise<void>(resolve => { markDeleteStarted = resolve; });
        const deleteGate = new Promise<boolean>(resolve => { releaseDelete = resolve; });
        const onError = vi.fn();

        const replayWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { globalDailyLimitUsd: 10, providerRates: { e2b: 0.4 }, now: () => new Date(clockMs) },
            restoreHostedMachine: async () => {
                await db.machine.update({
                    where: { id: enrolledMachineId },
                    data: { active: true, lastActiveAt: new Date() },
                });
            },
            deleteHostedArchive: async () => {
                markDeleteStarted();
                const res = await deleteGate;
                deleteResolved = true;
                return res;
            },
            onError,
        });

        try {
            await deleteStarted;
            let boundBeforeDeleteResolved = false;
            const deadline = Date.now() + 1_500;
            while (Date.now() < deadline) {
                if (await db.automationRunAssignment.findFirst({ where: { runId: replayRun.id, machineId: enrolledMachineId } })) {
                    boundBeforeDeleteResolved = !deleteResolved;
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            expect(boundBeforeDeleteResolved).toBe(true);
            expect(deleteResolved).toBe(false);

            releaseDelete(true);
            await replayWorker.settled();
            expect(deleteResolved).toBe(true);
            expect(onError).not.toHaveBeenCalled();
        } finally {
            releaseDelete(true);
            await replayWorker.stop();
        }
    });
});
