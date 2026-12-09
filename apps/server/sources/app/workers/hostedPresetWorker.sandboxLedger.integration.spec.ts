import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'m'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-preset-ledger-',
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
    effect: 'stop' | 'delete';
    timeoutSeconds?: number;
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
                retention: { kind: 'unused', afterMs: 60_000, effect: input.effect },
                wakeOnAcceptedMessage: true,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Credits E2B Sandbox',
                        funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                        launch: {
                            provider: { pluginId: 'happier.machine.e2b', localId: 'sandbox' },
                            schemaVersion: 1,
                            name: 'Credits E2B Sandbox',
                            choices: { templateId: 'base', timeoutSeconds: input.timeoutSeconds ?? 3600 },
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
            name: 'Credits Sandbox Run',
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

describe('hostedPresetWorker sandboxLedger metering wiring', () => {
    it('reserves before provisioning, records resource and begins billing on enroll, and settles on stop and delete', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 2_000,
        }));

        const stopPresetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId: stopPresetId, effect: 'stop', timeoutSeconds: 3600 });
        const { run: stopRun } = await admitRunForPreset(account.id, stopPresetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        let leaseSeenDuringProvision: { status: string; providerResourceId: string | null } | null = null;
        const stopSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async () => true);

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: async ({ managed }) => {
                const lease = await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managed.id } });
                leaseSeenDuringProvision = lease ? { status: lease.status, providerResourceId: lease.providerResourceId } : null;
                return {
                    nativeResource: { sandboxId: `sbx-${managed.id}` },
                    installationPublicKey: tweetnacl.sign.keyPair().publicKey,
                };
            },
            stopHostedMachine: stopSpy,
            destroyHostedMachine: destroySpy,
            onError: error => { throw error; },
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId: stopPresetId } });
            expect(leaseSeenDuringProvision).toEqual({ status: 'reserved', providerResourceId: null });

            const runningLease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(runningLease).toMatchObject({
                accountId: account.id,
                provider: 'e2b',
                resourceTier: 'standard_2vcpu_4gb',
                status: 'running',
                providerResourceId: `sbx-${managed.id}`,
                resource: { sandboxId: `sbx-${managed.id}` },
                reservedCredits: 500,
                startedAt: new Date('2026-12-09T10:00:00Z'),
            });

            // Advance clock by 10 minutes and mark enrolled machine idle past retention so sweep stops it.
            clockMs += 10 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({
                where: { id: managed.id },
                data: { createdAt: idleSince },
            });
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: {
                    active: true,
                    lastActiveAt: new Date(),
                    managedActivityKind: 'idle',
                    managedActivityIdleSince: idleSince,
                },
            });
            // Mark run completed so it doesn't interfere with idle stop
            await db.automationRun.update({ where: { id: stopRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            worker.wake();
            await worker.settled();

            expect(stopSpy).toHaveBeenCalledTimes(1);
            const hibernated = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(hibernated).toMatchObject({
                status: 'hibernated',
                endedAt: new Date('2026-12-09T10:10:00Z'),
                hibernatedAt: new Date('2026-12-09T10:10:00Z'),
            });
            expect(hibernated.settledCredits).toBeGreaterThan(0);

            const debits = await db.sandboxCreditEntry.findMany({
                where: { accountId: account.id, kind: 'adjustment' },
            });
            expect(debits).toHaveLength(1);
            expect(debits[0]!.credits).toBe(-hibernated.settledCredits);

            // Now test delete settlement on a second preset with retention effect: 'delete'.
            const deletePresetId = randomUUID();
            await createCreditsHostedPreset({ accountId: account.id, presetId: deletePresetId, effect: 'delete', timeoutSeconds: 3600 });
            const { run: deleteRun } = await admitRunForPreset(account.id, deletePresetId);
            worker.wake();
            await worker.settled();

            const deleteManaged = await db.managedMachine.findFirstOrThrow({ where: { presetId: deletePresetId } });
            clockMs += 6 * 60_000;
            const deleteIdleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({
                where: { id: deleteManaged.id },
                data: { createdAt: deleteIdleSince },
            });
            await db.machine.update({
                where: { id: deleteManaged.enrolledMachineId! },
                data: {
                    active: true,
                    lastActiveAt: new Date(),
                    managedActivityKind: 'idle',
                    managedActivityIdleSince: deleteIdleSince,
                },
            });
            await db.automationRun.update({ where: { id: deleteRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            worker.wake();
            await worker.settled();

            expect(destroySpy).toHaveBeenCalledTimes(1);
            const settledLease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: deleteManaged.id } });
            expect(settledLease).toMatchObject({
                status: 'settled',
                endedAt: new Date('2026-12-09T10:16:00Z'),
            });
            expect(settledLease.settledCredits).toBeGreaterThan(0);
        } finally {
            await worker.stop();
        }
    });

    it('settles reserved lease as failed with zero debit when provisioning fails and orphan is reaped', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 1_000,
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'delete', timeoutSeconds: 3600 });
        const { run } = await admitRunForPreset(account.id, presetId);

        const { ManagedMachineNativeRefusal } = await import('@happier-dev/cli-common/machines/managed/controllerErrors');
        const onError = vi.fn();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
            },
            provisionSandbox: async () => {
                throw new ManagedMachineNativeRefusal('provider_unavailable');
            },
            onError,
        });

        try {
            await worker.settled();
            const failedRun = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            expect(failedRun).toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            expect(managed.allocation).toBe('confirmed-absent');
            const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(lease).toMatchObject({ status: 'failed', settledCredits: 0 });
            expect(lease.endedAt).not.toBeNull();
            expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id, kind: 'adjustment' } })).toBe(0);
        } finally {
            await worker.stop();
        }
    });

    it('refuses provisioning cleanly without allocating when insufficient credits or daily spend breaker trips', async () => {
        // Case 1: insufficient credits
        const brokeAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const brokePresetId = randomUUID();
        await createCreditsHostedPreset({ accountId: brokeAccount.id, presetId: brokePresetId, effect: 'delete', timeoutSeconds: 3600 });
        const { run: brokeRun } = await admitRunForPreset(brokeAccount.id, brokePresetId);

        // Case 2: sufficient credits, but $/day breaker refuses ($0.10 limit vs $0.40/hr * 1hr = $0.40)
        const richAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${richAccount.id}`,
            accountId: richAccount.id,
            kind: 'included',
            credits: 5_000,
        }));
        const breakerPresetId = randomUUID();
        await createCreditsHostedPreset({ accountId: richAccount.id, presetId: breakerPresetId, effect: 'delete', timeoutSeconds: 3600 });
        const { run: breakerRun } = await admitRunForPreset(richAccount.id, breakerPresetId);

        const provisionSpy = vi.fn();
        const onError = vi.fn();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 0.1,
                providerRates: { e2b: 0.4 },
            },
            provisionSandbox: provisionSpy,
            onError,
        });

        try {
            await worker.settled();
            expect(provisionSpy).not.toHaveBeenCalled();
            expect(await db.hostedSandboxLease.count()).toBe(0);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: brokeRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: breakerRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'spend_limit_reached' });
        } finally {
            await worker.stop();
        }
    });
});
