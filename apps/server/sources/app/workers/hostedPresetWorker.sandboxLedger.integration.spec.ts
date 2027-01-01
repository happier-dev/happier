import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { HOSTED_SANDBOX_DELETE_AFTER_MS } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { admitHostedPresetSandbox, issueHostedPresetControllerJobCapabilityInTx } from '@/app/machines/managed/hostedPresetController';
import { reportManagedAcquire, submitManagedAcquire } from '@/app/machines/managed/managedMutations';
import { readManagedAdmissionState } from '@/app/machines/managed/managedRows';
import { readHomeCompute } from '@/app/sandboxes/homeComputeAdministration';
import { reopenHomeComputerInTx } from '@/app/sandboxes/homeComputeProviders';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { startHostedPresetWorker, type HostedPresetSandboxProvisioner } from './hostedPresetWorker';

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
            HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([{ id: 'main', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, state: 'active' }]),
            HAPPIER_COMPUTE_PROVIDER_KEYS: JSON.stringify({ main: 'key' }),
            // Every hour in these tests is a recorded one.
            HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }),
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

function createLedgerProviderWeb(now: () => number, isPaused: () => boolean) {
    let deleted = false;
    const fetch: typeof globalThis.fetch = async (url, init) => {
        const location = new URL(String(url));
        expect(location.origin).toBe('https://api.e2b.app');
        if (location.pathname === '/v2/sandboxes' && init?.method === 'GET') return Response.json([]);
        if (/^\/sandboxes\/sbx-[^/]+\/timeout$/.test(location.pathname) && init?.method === 'POST') {
            return new Response(null, { status: 204 });
        }
        expect(location.pathname).toMatch(/^\/sandboxes\/sbx-[^/]+$/);
        const sandboxId = location.pathname.slice('/sandboxes/'.length);
        if (init?.method === 'DELETE') {
            deleted = true;
            return new Response(null, { status: 204 });
        }
        expect(init?.method).toBe('GET');
        if (deleted) return new Response(null, { status: 404 });
        return Response.json({
            sandboxID: sandboxId,
            state: isPaused() ? 'paused' : 'running',
            endAt: new Date(now() + 3_600_000).toISOString(),
            envdAccessToken: 'guest-token',
            metadata: { 'happier-managed-id': sandboxId.slice('sbx-'.length) },
        });
    };
    return { fetch, get deleted() { return deleted; } };
}

async function createCreditsHostedPreset(input: Readonly<{
    accountId: string;
    presetId: string;
    effect: 'stop' | 'delete';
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
                        funding: { kind: 'home', size: 'small' },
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
        const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: machine.id } });

        let now = new Date(lease.expiresAt.getTime() - (expiredBeforeProvision ? 0 : 1));
        const provision = vi.fn(async () => {
            if (expiredDuringProvision) now = lease.expiresAt;
            return { nativeResource: { sandboxId: `sbx-${machine.id}` }, installationMlDsa65PublicKey: installationKeyPairFixture().publicKey };
        });
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => now,
            provisionSandbox: provision,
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
        await createCreditsHostedPreset({ accountId: account.id, presetId: stopPresetId, effect: 'stop' });
        const { run: stopRun } = await admitRunForPreset(account.id, stopPresetId);

        const startedMs = Date.now();
        let clockMs = startedMs;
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
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => {
                const lease = await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managed.id } });
                leaseSeenDuringProvision = lease ? { status: lease.status, providerResourceId: lease.providerResourceId } : null;
                return {
                    nativeResource: { sandboxId: `sbx-${managed.id}` },
                    installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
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
                provider: 'main',
                resourceTier: 'standard_2vcpu_4gb',
                status: 'running',
                providerResourceId: `sbx-${managed.id}`,
                resource: { sandboxId: `sbx-${managed.id}` },
                reservedCredits: 500,
                startedAt: new Date(startedMs),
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
                endedAt: new Date(startedMs + 10 * 60_000),
            });
            expect(hibernated.settledCredits).toBeGreaterThan(0);

            const debits = await db.sandboxCreditEntry.findMany({
                where: { accountId: account.id, kind: 'adjustment' },
            });
            expect(debits).toHaveLength(1);
            expect(debits[0]!.credits).toBe(-hibernated.settledCredits);

            // Now test delete settlement on a second preset with retention effect: 'delete'.
            const deletePresetId = randomUUID();
            await createCreditsHostedPreset({ accountId: account.id, presetId: deletePresetId, effect: 'delete' });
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
                endedAt: new Date(startedMs + 16 * 60_000),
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
            credits: 584,
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'delete' });
        const { run } = await admitRunForPreset(account.id, presetId);

        const { ManagedMachineNativeRefusal } = await import('@happier-dev/cli-common/machines/managed/controllerErrors');
        const onError = vi.fn();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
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

    it('refuses provisioning cleanly without allocating where nobody gets hours', async () => {
        const brokeAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const brokePresetId = randomUUID();
        await createCreditsHostedPreset({ accountId: brokeAccount.id, presetId: brokePresetId, effect: 'delete' });
        const { run: brokeRun } = await admitRunForPreset(brokeAccount.id, brokePresetId);

        const provisionSpy = vi.fn();
        const onError = vi.fn();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            provisionSandbox: provisionSpy,
            onError,
        });

        try {
            await worker.settled();
            expect(provisionSpy).not.toHaveBeenCalled();
            expect(await db.hostedSandboxLease.count()).toBe(0);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: brokeRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'acquisition_disabled' });
        } finally {
            await worker.stop();
        }
    });

    it('H1: reuses a hibernated computer the Home provides ONLY via billed lease re-wake; refuses cleanly when credits are insufficient', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Ten minutes of a small computer, one full hold, and nothing after that.
        const fundedCredits = 584;
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: fundedCredits,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run: firstRun } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        const provisionSpy = vi.fn(async ({ managed }: { managed: { id: string } }) => ({
            nativeResource: { sandboxId: `sbx-${managed.id}`, managedId: managed.id },
            installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
        }));
        const wakeStoppedSpy = vi.fn(async ({ managedId }: { managedId: string }) => {
            const hold = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
            expect(hold.status).toBe('reserved');
            expect(hold.reservedCredits).toBeGreaterThan(0);
        });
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
            now: () => new Date(clockMs),
            provisionSandbox: provisionSpy,
            wakeStoppedMachine: wakeStoppedSpy,
            stopHostedMachine: stopSpy,
            fetch: createLedgerProviderWeb(() => clockMs, () => stopSpy.mock.calls.length > wakeStoppedSpy.mock.calls.length).fetch,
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

            // Spend the renewed hold and let the same computer hibernate before asking it to wake again.
            await db.automationRun.update({ where: { id: secondRun.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            await db.machine.update({ where: { id: firstManaged.enrolledMachineId! }, data: { active: true, lastActiveAt: new Date() } });
            clockMs = allLeases[0]!.expiresAt.getTime();
            worker.wake();
            await worker.settled();
            const spentLease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: firstManaged.id } });
            expect(spentLease).toMatchObject({ status: 'hibernated', settledCredits: fundedCredits });
            expect(stopSpy).toHaveBeenCalledTimes(2);

            const { run: thirdRun } = await admitRunForPreset(account.id, presetId);
            worker.wake();
            await worker.settled();

            expect(wakeStoppedSpy).toHaveBeenCalledTimes(1);
            expect(provisionSpy).toHaveBeenCalledTimes(1);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: thirdRun.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'insufficient_credits' });
            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: firstManaged.id } })).toEqual(spentLease);
        } finally {
            await worker.stop();
        }
    });

    it.each([
        ['personal hours', 'unassigned'],
        ['provider spend', 'unassigned'],
        ['personal hours', 'assigned'],
        ['provider spend', 'assigned'],
    ] as const)('stops and settles a running computer when it exhausts %s with a queued %s Run', async (limit, placement) => {
        const spendCapped = limit === 'provider spend';
        if (spendCapped) {
            const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
            process.env.HAPPIER_COMPUTE_PROVIDERS = JSON.stringify([
                { id: 'main', provider, state: 'active', standardHourUsd: 1, monthlySpendUsd: 0.5 },
                { id: 'backup', provider, state: 'active' },
            ]);
            process.env.HAPPIER_COMPUTE_PROVIDER_KEYS = JSON.stringify({ main: 'key', backup: 'backup-key' });
        }
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => recordSandboxCreditEntryInTx(tx, {
            key: `grant:${account.id}`,
            accountId: account.id,
            kind: 'included',
            credits: spendCapped ? 10_000 : 500,
        }));

        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
        const provision = vi.fn<HostedPresetSandboxProvisioner>(async ({ managed, job, presetContent }) => {
            const nativeResource = { sandboxId: `sbx-${managed.id}`, managedId: managed.id };
            const enrollment = { nativeResource, installationMlDsa65PublicKey: installationKeyPairFixture().publicKey };
            if (placement === 'unassigned') return enrollment;

            const content = ManagedMachinePresetStoredContentV1Schema.parse(presetContent?.content);
            if (content.t !== 'plain') throw new Error('Expected a plain preset');
            const correlation = { homeId, managedId: managed.id, requestId: job.requestId, expectedIntentRevision: managed.intentRevision };
            await submitManagedAcquire(correlation);
            await reportManagedAcquire({
                ...correlation,
                result: { kind: 'bound' },
                presetContent: { t: 'plain', v: { ...content.v, nativeResult: { kind: 'bound', resource: {
                    contributionRef: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1,
                    origin: 'created', value: nativeResource,
                } } } },
                observation: { availability: 'present', power: 'running', observedAt: clockMs },
            });
            return enrollment;
        });
        const stopSpy = vi.fn(async () => undefined);
        const provider = createLedgerProviderWeb(() => clockMs, () => stopSpy.mock.calls.length > 0);
        const onError = vi.fn();

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: provision,
            stopHostedMachine: stopSpy,
            fetch: provider.fetch,
            onError,
        });

        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });

            expect(lease.reservedCredits).toBe(500);

            // Keep machine active & busy so idle retention would NOT stop it
            await db.machine.update({
                where: { id: managed.enrolledMachineId! },
                data: { active: true, lastActiveAt: new Date(), managedActivityKind: 'busy', managedActivityIdleSince: null },
            });

            if (placement === 'assigned') {
                clockMs = lease.expiresAt.getTime() - 1_000;
                worker.wake();
                await worker.settled();
                expect(await db.automationRunAssignment.findFirst({ where: { runId: run.id } }))
                    .toMatchObject({ machineId: managed.enrolledMachineId });
                expect(stopSpy).not.toHaveBeenCalled();
            } else {
                expect(await db.automationRunAssignment.findFirst({ where: { runId: run.id } })).toBeNull();
            }

            clockMs = lease.expiresAt.getTime();
            worker.wake();
            await worker.settled();

            // Decision 1D: expired running lease triggers a stop (never delete), settles compute immediately
            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(provider.deleted).toBe(false);
            expect(provision).toHaveBeenCalledTimes(1);
            const settled = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managed.id } });
            expect(settled).toMatchObject({
                status: 'hibernated',
                provider: 'main',
                providerResourceId: lease.providerResourceId,
                expiresAt: lease.expiresAt,
                endedAt: new Date(clockMs),
            });
            expect(settled.settledCredits).toBeGreaterThanOrEqual(500);
            const debits = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id, kind: 'adjustment' } });
            expect(debits).toHaveLength(1);
            expect(debits[0]!.credits).toBe(-500);

            const stopped = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(stopped.observation).toMatchObject({ availability: 'present', power: 'stopped', storage: 'retained' });
            expect(readManagedAdmissionState(stopped.admittedInput).hostedLifecycle).toMatchObject({
                state: 'stopped', deleteAt: clockMs + HOSTED_SANDBOX_DELETE_AFTER_MS,
            });
            if (spendCapped) {
                const { id: actorAccountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
                const readout = await readHomeCompute({ env: process.env, revision: 0, actorAccountId, now: new Date(clockMs) });
                expect(readout).toMatchObject({
                    ok: true, result: { providers: [
                        { entry: { id: 'main', monthlySpendUsd: 0.5 }, running: 0, stopped: 1,
                            lastStart: { result: 'started' } },
                        { entry: { id: 'backup' }, running: 0, stopped: 0, standardHoursThisMonth: 0 },
                    ] },
                });
                if (readout.ok) expect(readout.result.providers[0]?.standardHoursThisMonth).toBeGreaterThanOrEqual(0.5);
                await expect(inTx(tx => reopenHomeComputerInTx(tx, { accountId: account.id, managedMachineId: managed.id, now: new Date(clockMs) })))
                    .rejects.toMatchObject({ code: 'spend_limit_reached' });
            }

            const readRun = () => db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            if (placement === 'unassigned') {
                expect(await readRun()).toMatchObject({ state: 'failed', errorCode: spendCapped ? 'spend_limit_reached' : 'insufficient_credits' });
            } else {
                // This assigned Run can continue on a restarted computer until its files expire.
                expect(await readRun()).toMatchObject({ state: 'queued' });
                clockMs += HOSTED_SANDBOX_DELETE_AFTER_MS;
                // Native delete reports use the wall clock for the observation timestamp.
                vi.setSystemTime(clockMs);
                try {
                    worker.wake();
                    await worker.settled();
                } finally {
                    vi.useRealTimers();
                }
                expect(onError.mock.calls.map(([error]) => String(error))).toEqual([]);
                expect(provider.deleted).toBe(true);
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } }))
                    .toMatchObject({ allocation: 'confirmed-absent' });
                expect(await readRun()).toMatchObject({ state: 'cancelled', finishedAt: new Date(clockMs) });
            }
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
            provisionSandbox: async ({ managed }) => {
                // Simulate concurrent lease settlement/failure before enrollment TX runs
                await db.hostedSandboxLease.update({
                    where: { managedMachineId: managed.id },
                    data: { status: 'failed', endedAt: new Date() },
                });
                return {
                    nativeResource: { sandboxId: `sbx-${managed.id}` },
                    installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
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

        let clockMs = Date.now();
        const destroySpy = vi.fn(async (row: { id: string }) => {
            await db.managedMachine.update({
                where: { id: row.id },
                data: { archivedAt: new Date(), allocation: 'confirmed-absent' },
            });
            return true;
        });

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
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
            credits: 500,
        }));
        const presetId = randomUUID();
        await createCreditsHostedPreset({ accountId: account.id, presetId, effect: 'stop' });
        const { run } = await admitRunForPreset(account.id, presetId);

        let clockMs = Date.now();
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
            now: () => new Date(clockMs),
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}` },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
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
        clockMs += 2 * 60 * 60_000; // past 11:00:00Z expiresAt

        const onError = vi.fn();
        const replayWorker = startHostedPresetWorker({
            redisEnabled: false,
            now: () => new Date(clockMs),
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
        const provider = createLedgerProviderWeb(Date.now, () => false);
        const worker = startHostedPresetWorker({
            fetch: provider.fetch,
            redisEnabled: false,
            provisionSandbox: async ({ managed }) => ({
                nativeResource: { sandboxId: `sbx-${managed.id}`, managedId: managed.id },
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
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
            fetch: provider.fetch,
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
                installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            }),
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
