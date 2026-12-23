import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { admitHostedPresetSandbox, issueHostedPresetControllerJobCapabilityInTx } from '@/app/machines/managed/hostedPresetController';
import { recordSandboxCreditEntryInTx, reserveHostedSandboxLease } from '@/app/sandboxes/sandboxLedger';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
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
    size?: unknown;
    resourceTier?: unknown;
    omitSize?: boolean;
}>) {
    const sizeChoices = input.omitSize
        ? {}
        : input.resourceTier !== undefined
            ? { resourceTier: input.resourceTier }
            : { size: input.size ?? 'small' };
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
                            choices: { templateId: 'base', timeoutSeconds: input.timeoutSeconds ?? 3600, ...sizeChoices },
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
    }));
    expect(admitted.kind).toBe('admitted');
    if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');
    return { automation, run: admitted.run };
}

describe('hostedPresetWorker sandboxLedger metering wiring', () => {
    it.each([
        { timing: 'stays live through enrollment', expiredBeforeProvision: false, expiredDuringProvision: false },
        { timing: 'expires before provisioning', expiredBeforeProvision: true, expiredDuringProvision: false },
        { timing: 'expires during provisioning', expiredBeforeProvision: false, expiredDuringProvision: true },
    ])('enforces a pending reservation deadline when it $timing', async ({ expiredBeforeProvision, expiredDuringProvision }) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reservedAt = new Date();
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`, accountId: account.id, kind: 'included', credits: 2_000, createdAt: reservedAt,
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'delete' });
        const { run } = await admitRunForPreset(account.id, presetId);
        const job = await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId, requesterAccountId: account.id, requestId: run.id, presetId,
        }));
        const { machine } = await admitHostedPresetSandbox({ job });
        const sandboxPool = { globalDailyLimitUsd: 5, providerRates: { e2b: 0.4 } };
        const lease = await reserveHostedSandboxLease({
            ...sandboxPool, accountId: account.id, managedMachineId: machine.id,
            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
            provider: 'e2b', resourceTier: 'standard_2vcpu_4gb', now: reservedAt, maxLeaseSeconds: 3600,
        });

        let now = new Date(lease.expiresAt.getTime() - (expiredBeforeProvision ? 0 : 1));
        process.env.HAPPIER_HOSTED_PRESET_PROVISIONER_URL = 'https://sandbox.example';
        const provision = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
            expect(url).toBe('https://sandbox.example/v1/hosted-presets/provision');
            if (expiredDuringProvision) now = lease.expiresAt;
            return Response.json({
                nativeResource: { sandboxId: `sbx-${machine.id}` },
                installationPublicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('base64'),
            });
        });
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: { ...sandboxPool, now: () => now },
            fetch: provision,
        });

        try {
            await worker.settled();
            expect(provision).toHaveBeenCalledTimes(expiredBeforeProvision ? 0 : 1);
            const managed = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
            const leaseAfter = await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
            if (expiredBeforeProvision || expiredDuringProvision) {
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } }))
                    .toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
                expect(managed.enrolledMachineId).toBeNull();
                expect(leaseAfter).toMatchObject({ status: 'failed', startedAt: null, settledCredits: 0 });
            } else {
                expect(managed.enrolledMachineId).toEqual(expect.any(String));
                expect(leaseAfter).toMatchObject({ status: 'running', fenceToken: lease.fenceToken });
            }
        } finally {
            await worker.stop();
        }
    });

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
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(), allocation: 'confirmed-absent' },
            });
            return true;
        });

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
            expect(destroySpy).not.toHaveBeenCalled();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({
                desired: 'stop',
                archivedAt: null,
                allocation: 'bound',
                observation: { power: 'stopped' },
            });
            const hibernated = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(hibernated).toMatchObject({
                status: 'hibernated',
                endedAt: new Date('2026-12-09T10:10:00Z'),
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

            expect(destroySpy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: deleteManaged.id }), expect.anything());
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

    it('H1: reuses a hibernated happierCredits Machine ONLY via billed lease re-wake; refuses cleanly when credits are insufficient', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Enough for two small 1h holds (500 each = 1000), not three
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 1_000,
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
        const stopSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(), allocation: 'confirmed-absent' },
            });
            return true;
        });
        const onError = vi.fn();

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: provisionSpy,
            wakeStoppedMachine: wakeStoppedSpy,
            stopHostedMachine: stopSpy,
            destroyHostedMachine: destroySpy,
            onError,
        });

        try {
            await worker.settled();
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const firstManaged = await db.managedMachine.findFirstOrThrow({ where: { presetId } });

            // Idle retention stops the funded Machine and settles its current lease.
            clockMs += 10 * 60_000;
            const idleSince = new Date(Date.now() - 120_000);
            await db.managedMachine.update({ where: { id: firstManaged.id }, data: { createdAt: idleSince } });
            await db.machine.update({
                where: { id: firstManaged.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: idleSince },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });

            worker.wake();
            await worker.settled();
            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: firstManaged.id } })).status).toBe('hibernated');

            // Second Run reuses the hibernated Machine ONLY via a billed lease re-wake (never unbilled)
            const { run: secondRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(wakeStoppedSpy).toHaveBeenCalledTimes(1);
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            const allLeases = await db.hostedSandboxLease.findMany({ where: { accountId: account.id }, orderBy: { createdAt: 'asc' } });
            expect(allLeases).toHaveLength(1);
            expect(allLeases[0]!.status).toBe('running');
            expect(allLeases[0]!.managedMachineId).toBe(firstManaged.id);
            expect(onError).not.toHaveBeenCalled();

            // Third Run with insufficient remaining credits must refuse cleanly (never wake unbilled)
            await db.automationRun.update({ where: { id: secondRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            const { run: thirdRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(wakeStoppedSpy).toHaveBeenCalledTimes(1);
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: thirdRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });
        } finally {
            await worker.stop();
        }
    });

    it('H2: ignores requester timeoutSeconds=1 for reservation and stops+settles running Machine when lease expires', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 2_000,
        }));

        const presetId = randomUUID();
        // Requester maliciously specifies timeoutSeconds: 1
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop', timeoutSeconds: 1 });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const stopSpy = vi.fn(async () => undefined);
        const archiveSpy = vi.fn(async ({ managedId }: { managedId: string }) => ({
            recoveryRef: `snap-${managedId}`,
            releaseVm: async () => undefined,
        }));
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
                maxLeaseSeconds: 3600,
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
            onError: error => { throw error; },
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });

            // Pool policy owns maxLeaseSeconds (3600s -> 500 millicredits for small), NOT requester timeoutSeconds=1
            expect(lease.reservedCredits).toBe(500);
            expect(lease.expiresAt).toEqual(new Date('2026-12-09T11:00:00Z'));

            // Keep machine active & busy so idle retention would NOT stop it
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy', managedActivityIdleSince: null },
            });

            // Advance clock past lease.expiresAt (1 hour + 1 second)
            clockMs = Date.parse('2026-12-09T11:00:01Z');
            worker.wake();
            await worker.settled();

            // Decision 1D: expired running lease triggers stop + archive (never delete), settles compute immediately
            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(archiveSpy).toHaveBeenCalledTimes(1);
            expect(destroySpy).not.toHaveBeenCalled();
            const settled = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(settled).toMatchObject({
                status: 'hibernated',
                endedAt: new Date('2026-12-09T11:00:01Z'),
            });
            expect(settled.settledCredits).toBeGreaterThanOrEqual(500);
            const debits = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id, kind: 'adjustment' } });
            expect(debits).toHaveLength(1);
            expect(debits[0]!.credits).toBe(-500);

            // W19B-L-02: queued unassigned Run is settled cleanly as lease_unavailable
            const failedRun = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            expect(failedRun).toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
        } finally {
            await worker.stop();
        }
    });

    it('M1: fails closed with lease_unavailable and zero provider allocations for unrecognized or missing size class', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 5_000,
        }));

        const unknownSizePresetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId: unknownSizePresetId, effect: 'delete', size: 'mega_99x' });
        const { run: unknownRun } = await admitRunForPreset(account.id, unknownSizePresetId);

        const missingSizePresetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId: missingSizePresetId, effect: 'delete', omitSize: true });
        const { run: missingRun } = await admitRunForPreset(account.id, missingSizePresetId);

        const provisionSpy = vi.fn();
        const onError = vi.fn();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
            },
            provisionSandbox: provisionSpy,
            onError,
        });

        try {
            await worker.settled();
            expect(provisionSpy).not.toHaveBeenCalled();
            expect(await db.hostedSandboxLease.count()).toBe(0);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: unknownRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: missingRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
        } finally {
            await worker.stop();
        }
    });

    it('L4: fails closed on enrollment and rolls back Machine if reserved lease is no longer reserved', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 2_000,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'delete' });
        const { run } = await admitRunForPreset(account.id, presetId);

        const onError = vi.fn();
        const destroySpy = vi.fn(async () => true);
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
            },
            provisionSandbox: async ({ managed }) => {
                // Simulate concurrent lease settlement/failure before enrollment TX runs
                await db.hostedSandboxLease.update({
                    where: { managedMachineId: managed.id },
                    data: { status: 'failed', endedAt: new Date() },
                });
                return {
                    nativeResource: { sandboxId: `sbx-${managed.id}` },
                    installationPublicKey: tweetnacl.sign.keyPair().publicKey,
                };
            },
            destroyHostedMachine: destroySpy,
            onError,
        });

        try {
            await worker.settled();
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            expect(managed.enrolledMachineId).toBeNull();
            expect(await db.machine.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await worker.stop();
        }
    });

    it('retains a stopped funded sandbox after the old lease expires', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 2_000,
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            destroyHostedMachine: destroySpy,
            onError: error => { throw error; },
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            // Simulate a pool-funded Machine left in desired: 'stop' with hibernated lease
            await db.managedMachine.update({ where: { id: managed.id }, data: { desired: 'stop' } });
            await db.hostedSandboxLease.update({
                where: { managedMachineId: managed.id },
                data: { status: 'hibernated', endedAt: new Date(clockMs), hibernatedAt: new Date(clockMs) },
            });
            clockMs += 61 * 60_000;

            worker.wake();
            await worker.settled();

            expect(destroySpy).not.toHaveBeenCalled();
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } })).toMatchObject({
                desired: 'stop',
                archivedAt: null,
                allocation: 'bound',
            });
        } finally {
            await worker.stop();
        }
    });

    it('W19B-L-01: replay wake branch refuses to wake a stopped pool-funded Machine with an expired or settled lease', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 2_000,
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.parse('2026-12-09T10:00:00Z');
        const wakeStoppedSpy = vi.fn(async () => undefined);
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const firstWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            onError: error => { throw error; },
        });
        try {
            await firstWorker.settled();
        } finally {
            await firstWorker.stop();
        }

        // Mark Machine observation.power = 'stopped' while desired remains 'start', and expire the lease
        const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
        await db.managedMachine.update({
            where: { id: managed.id },
            data: { observation: { observedAt: clockMs, availability: 'present', power: 'stopped' } },
        });
        clockMs = Date.parse('2026-12-09T12:00:00Z'); // past 11:00:00Z expiresAt

        const onError = vi.fn();
        const replayWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
                now: () => new Date(clockMs),
            },
            wakeStoppedMachine: wakeStoppedSpy,
            destroyHostedMachine: destroySpy,
            onError,
        });
        try {
            await replayWorker.settled();
            expect(wakeStoppedSpy).not.toHaveBeenCalled();
            const failedRun = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            expect(failedRun).toMatchObject({ state: 'failed', errorCode: 'lease_unavailable' });
        } finally {
            await replayWorker.stop();
        }
    });

    it('W19B-L-03: onMachineReady skips tryEmitReadyPlacementAndBind while processJob already owns the active runId', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 2_000,
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'delete' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let releaseReadyPlacement!: () => void;
        let enteredReadyPlacement!: () => void;
        const readyPlacementEntered = new Promise<void>(resolve => { enteredReadyPlacement = resolve; });
        const readyPlacementGate = new Promise<void>(resolve => { releaseReadyPlacement = resolve; });
        const onReadyPlacement = vi.fn(async () => {
            enteredReadyPlacement();
            await readyPlacementGate;
        });

        const { emitHostedPresetWake } = await import('@/app/automations/automationScheduleWake');
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
            },
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            onReadyPlacement,
            onError: error => { throw error; },
        });

        try {
            // Wait until enrolled, then make machine active BEFORE processJob exits tryEmitReadyPlacementAndBind?
            // Instead, run a second worker pass after machine is active so processJob enters onReadyPlacement directly
            await worker.settled();
        } finally {
            await worker.stop();
        }

        const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
        await db.machine.update({
            where: { id: managed.enrolledMachineId! },
            data: { active: true, lastActiveAt: new Date() },
        });

        const raceWorker = startHostedPresetWorker({
            redisEnabled: false,
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
            },
            onReadyPlacement,
            onError: error => { throw error; },
        });
        try {
            await readyPlacementEntered;
            // While processJob is paused inside onReadyPlacement for this runId, trigger a machine-ready sweep
            emitHostedPresetWake({ kind: 'machine', machineId: managed.enrolledMachineId! });
            await new Promise(resolve => setTimeout(resolve, 50));
            releaseReadyPlacement();
            await raceWorker.settled();

            expect(onReadyPlacement).toHaveBeenCalledTimes(1);
            const boundRun = await db.automationRun.findUniqueOrThrow({
                where: { id: run.id },
                include: { assignments: true },
            });
            expect(boundRun.assignments).toHaveLength(1);
        } finally {
            await raceWorker.stop();
        }
    });

    it('begins a cold hosted sandbox lease in one HostedSandboxLease UPDATE instead of overwriting a redundant resource record in the same TX', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: 2_000,
            createdAt: new Date(),
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        await admitRunForPreset(account.id, presetId);

        let leaseUpdates = 0;
        const stopObserving = observeSqliteRequests({
            before: ({ model, action }) => {
                if (model === 'HostedSandboxLease' && action === 'updateMany') {
                    leaseUpdates += 1;
                }
            },
        });
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            provisionSandbox: async () => ({
                nativeResource: { sandboxId: 'e2b-cold-single-update' },
                installationId: `inst_${randomUUID()}`,
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
            sandboxPool: {
                globalDailyLimitUsd: 5,
                providerRates: { e2b: 0.4 },
            },
            onError: error => { throw error; },
        });
        try {
            await worker.settled();
            const lease = await db.hostedSandboxLease.findFirstOrThrow({
                where: { accountId: account.id },
            });
            expect(lease.status).toBe('running');
            expect(lease.providerResourceId).toBe('e2b-cold-single-update');
            expect(lease.startedAt).not.toBeNull();
            expect(leaseUpdates).toBe(1);
        } finally {
            stopObserving();
            await worker.stop();
        }
    });
});
