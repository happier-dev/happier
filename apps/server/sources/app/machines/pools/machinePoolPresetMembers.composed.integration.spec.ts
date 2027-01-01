import { MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1 } from '@happier-dev/protocol/machines/pools/v1';
import type { AutomationWorkerPublisherDependencies } from '@/app/api/routes/automations/automationWorkerPublisher';
import { createWorkflowPoolPlacement } from '../../../../../../apps/cli/src/daemon/workflows/workflowPoolPlacement';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64 } from '@happier-dev/protocol';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MACHINE_POOL_COMPUTE_REFUSALS_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, MachinePoolResolveResultV1Schema, type MachinePoolMemberInputV1, type MachinePoolPressureReplyV1, type MachinePoolPressureWatchV1 } from '@happier-dev/protocol/machines/pools/v1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { settleManagedHomeCreationInTx } from '@/app/machines/managed/managedCreationBirth';
import { findReusableHostedPresetMachineCandidateInTx } from '@/app/machines/managed/hostedPresetController';
import { resolvePresenceTimeoutConfig } from '@/app/presence/timeout';
import { DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { invalidateManagedMachineInTx } from '@/app/machines/managed/managedRows';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { startSocket } from '@/app/api/socket';
import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerMachinePresetRoutes } from '@/app/api/routes/machines/managed/registerMachinePresetRoutes';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { getMachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { admitManagedAcquire } from '@/app/machines/managed/managedAcquire';
import { reportManagedStoppedObservationInTx } from '@/app/machines/managed/managedMutations';
import { recordMachineAlive } from '@/app/presence/presenceRecorder';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { createE2bWeb, homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { beginHostedSandboxLeaseInTx } from '@/app/sandboxes/sandboxLedger';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

const homeId = `srv_${'c'.repeat(32)}`;

/** Real routes and storage. Socket.IO presence and the provider that answers a requested computer are the boundaries. */
describe('a Machine Pool that starts computers from a saved setup', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    const online = new Set<string>();
    let origin: string;
    let owner: string;
    let other: string;
    let ownMachineId: string;
    const workerProof = { 'x-happier-plugin-installation-manifest-publisher': 'fixture-proof' };
    const publisher: AutomationWorkerPublisherDependencies = { verifyPublisher: async ({ request, path }) => {
        if (path === MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1
            && request.headers?.['x-happier-plugin-installation-manifest-publisher'] !== 'fixture-proof') return null;
        const machine = await db.machine.findUniqueOrThrow({ where: { id: ownMachineId } });
        return { machineId: ownMachineId, installationId: machine.installationId!,
            requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) };
    } };


    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pool-presets-', initAuth: true, initEncrypt: true,
            env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId,
                HAPPIER_PUBLIC_SERVER_URL: 'https://pool.home.test', HAPPIER_CANONICAL_SERVER_URL: 'https://pool.home.test' } });
        app = createAuthenticatedTestApp();
        registerMachinePresetRoutes(app);
        registerManagedMachineRoutes(app);
        registerMachinePoolRoutes(app, { publisher, io: { in: () => ({ fetchSockets: async () => [...online].map(machineId =>
            ({ data: { clientType: 'machine-scoped', userId: owner, machineId } })) }) } });
        registerWorkflowRunStorageRoutes(app, publisher);
        origin = await app.listen({ host: '127.0.0.1', port: 0 });
    }, 120_000);
    afterAll(async () => { await app?.close(); await harness?.close(); });

    beforeEach(async () => {
        online.clear();
        owner = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        other = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        ownMachineId = (await db.machine.create({ data: { id: randomUUID(), accountId: owner, metadata: '{}', installationId: randomUUID() } })).id;
    });

    const post = async (path: string, payload: object, userId = owner, accept?: string) => {
        const reply = await app.inject({ method: 'POST', url: path, headers: { 'x-test-user-id': userId, 'x-happier-account-stored-content-protocol': '4',
            ...(path === MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1 ? workerProof : {}), ...(accept ? { accept } : {}) }, payload });
        return { status: reply.statusCode, body: reply.json() };
    };
    const savePreset = async (accountId = owner, maximum?: number, extra: object = {}) => {
        const id = randomUUID();
        const saved = await post('/v1/machines/presets/create', { homeId, id, owner: { kind: 'account', accountId }, contentEncryptionMode: 'plain',
            retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true, recipients: [],
            ...(maximum ? { simultaneousLimit: { maximum } } : {}), ...extra,
            content: { t: 'plain', v: { v: 1, name: 'Cloud', launch: { provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                schemaVersion: 1, name: 'Cloud', choices: {} } } } }, accountId);
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        return id;
    };
    const savePool = async (members: MachinePoolMemberInputV1[], routing?: 'least_busy' | 'fill_first') => {
        const poolId = randomUUID();
        const saved = await post('/v1/machines/pools/create', { poolId, name: plainPrivateLabel('Builders'), members, ...(routing ? { routing } : {}) });
        return { poolId, ...saved };
    };
    const resolve = async (poolId: string, extra: object = {}, accept?: string) => {
        const reply = await post('/v1/machines/pools/resolve', { poolId, requestKey: 'one', ...extra }, owner, accept);
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        return MachinePoolResolveResultV1Schema.parse(reply.body);
    };
    const start = (poolId: string, preset: { homeId: string; id: string; revision: number }, userId = owner) =>
        post('/v1/machines/managed/controller/admit', { requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
            continuationPresent: false, input: { selection: { kind: 'preset', ...preset, poolId } } }, userId);
    const startFunded = (poolId: string, preset: { homeId: string; id: string; revision: number }) => {
        const requestId = randomUUID();
        const input = { selection: { kind: 'preset', ...preset, poolId } };
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return post('/v1/machines/managed/controller/admit', { requestId, input, continuationPresent: false,
            originalActionEnvelope, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope) });
    };
    /** The provider created the requested computer and it signed in. */
    const enroll = async (managedId: string, power: 'running' | 'stopped' = 'running') => {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner, installationId: randomUUID(),
            active: power === 'running', installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'cloud', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/cloud', happyHomeDir: '/home/cloud/.happier' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')), operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] } } } });
        await db.managedMachine.update({ where: { id: managedId }, data: { enrolledMachineId: machine.id, creationState: 'active', allocation: 'bound',
            observation: { observedAt: 1, availability: 'present', power, storage: 'retained' } } });
        if (power === 'running') online.add(machine.id);
        return machine;
    };
    const runSession = async (machine: { id: string; installationId: string | null }) => {
        const id = randomUUID();
        await db.session.create({ data: { id, tag: id, accountId: owner, metadata: '{}', active: true, runtimeMachineTarget: {
            homeId, accountId: owner, sessionId: id, machineId: machine.id, installationId: machine.installationId! } } });
        return id;
    };
    const presetMember = (presetId: string, extra: object = {}) =>
        ({ presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 2, maximumMachines: 1, ...extra });

    it('keeps the paid-start order for presses and tries lower-tier room before starting a preset automatically', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId),
            { machineId: ownMachineId, priorityTier: 1, enabled: true }]);
        online.add(ownMachineId);

        expect(await resolve(poolId)).toMatchObject({ kind: 'start_preset', priorityTier: 0, preset: { homeId, id: presetId } });
        expect(await resolve(poolId, { startOrigin: 'automatic' }))
            .toMatchObject({ kind: 'resolved', machineId: ownMachineId, priorityTier: 1 });

        online.delete(ownMachineId);
        expect(await resolve(poolId, { startOrigin: 'automatic' }))
            .toMatchObject({ kind: 'start_preset', priorityTier: 0, preset: { homeId, id: presetId } });
    });

    it('keeps a funded preset out of Pool placement until its size is allowed', async () => {
        const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
        const entry = { id: 'fixture', state: 'active', provider };
        vi.stubEnv('HAPPIER_COMPUTE_PROVIDER_KEYS', JSON.stringify({ fixture: 'unused-fixture' }));
        vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone' }));
        vi.stubEnv('HAPPIER_PLANS__CONFIG', undefined);
        try {
            const id = randomUUID();
            const saved = await post('/v1/machines/presets/create', { homeId, id, owner: { kind: 'account', accountId: owner },
                contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Cloud', funding: { kind: 'home', size: 'small' } } }, recipients: [] });
            expect(saved.status, JSON.stringify(saved.body)).toBe(200);
            const { poolId } = await savePool([presetMember(id)]);
            vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([entry]));
            const before = await resolve(poolId);
            if (before.kind !== 'start_preset') throw new Error(JSON.stringify(before));
            vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([{ ...entry, allowedSizes: ['standard'] }]));
            expect(await resolve(poolId)).toMatchObject({ kind: 'unavailable', code: 'acquisition_disabled' });
            expect(await resolve(poolId, {}, MACHINE_POOL_COMPUTE_REFUSALS_HTTP_PROJECTION_V1))
                .toMatchObject({ kind: 'unavailable', code: 'home_compute_policy_excluded' });
            expect(await startFunded(poolId, before.preset)).toMatchObject({ status: 409, body: { code: 'home_compute_policy_excluded' } });
            expect(await db.hostedSandboxLease.count({ where: { accountId: owner } })).toBe(0);
            vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([{ ...entry, allowedSizes: ['small'] }]));
            const allowed = await resolve(poolId);
            if (allowed.kind !== 'start_preset') throw new Error(JSON.stringify(allowed));
            const accepted = await startFunded(poolId, allowed.preset);
            expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
            expect(await db.hostedSandboxLease.findUnique({ where: { managedMachineId: accepted.body.machine.id } }))
                .toMatchObject({ provider: 'fixture' });
        } finally {
            vi.unstubAllEnvs();
        }
    }, 60_000);

    it('can place a Session on an own computer when the Home provider setting has the wrong shape', async () => {
        const presetId = await savePreset();
        online.add(ownMachineId);
        const { poolId } = await savePool([{ machineId: ownMachineId, priorityTier: 0, enabled: true }, presetMember(presetId)]);
        vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', '{"providers":[]}');
        try {
            expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: ownMachineId });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each(['provider count', 'provider count beside a spent provider', 'person count', 'count and monthly spend', 'count and daily spend', 'count and hours'] as const)(
        'places a Session with a funded Preset at %s', async limit => {
            const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
            const entry = { id: 'fixture', state: 'active', provider };
            vi.stubEnv('HAPPIER_COMPUTE_PROVIDER_KEYS', JSON.stringify({ fixture: 'unused-fixture', spent: 'unused-fixture' }));
            vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([entry]));
            const purchasedTime = limit === 'provider count';
            vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: purchasedTime ? 'nobody' : 'everyone' }));
            vi.stubEnv('HAPPIER_PLANS__CONFIG', undefined);
            try {
                if (purchasedTime) await db.sandboxCreditEntry.create({ data: {
                    key: randomUUID(), accountId: owner, kind: 'purchased', bucket: 'purchased', credits: 10_000,
                } });
                const presetId = randomUUID();
                const saved = await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: owner },
                    contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Cloud', funding: { kind: 'home', size: limit === 'count and hours' ? 'standard' : 'small' } } }, recipients: [] });
                expect(saved.status, JSON.stringify(saved.body)).toBe(200);
                const member = presetMember(presetId, { sessionsPerMachine: 1, maximumMachines: 2 });
                const { poolId } = await savePool([member]);
                const { poolId: emptyPoolId } = await savePool([member]);
                const first = await resolve(poolId);
                if (first.kind !== 'start_preset') throw new Error('Expected the first computer');
                const accepted = await startFunded(poolId, first.preset);
                expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
                if (purchasedTime) {
                    const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: accepted.body.machine.id } });
                    expect(lease.includedReservedCredits).toBe(0);
                    expect(lease.purchasedHolds).toEqual([{ at: lease.createdAt.toISOString(), credits: lease.reservedCredits, after: 0 }]);
                }
                const machine = await enroll(accepted.body.machine.id);
                await runSession(machine);
                vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([{ ...entry,
                    ...(limit === 'person count' ? {} : { machinesAtOnce: 1 }),
                    ...(limit === 'count and monthly spend' ? { standardHourUsd: 1, monthlySpendUsd: 0 } : {}),
                    ...(limit === 'count and daily spend' ? { standardHourUsd: 1 } : {}),
                }, ...(limit === 'provider count beside a spent provider'
                    ? [{ ...entry, id: 'spent', standardHourUsd: 1, monthlySpendUsd: 0 }] : [])]));
                if (limit === 'count and daily spend') vi.stubEnv('HAPPIER_COMPUTE_DAILY_SPEND_USD', '1');
                if (limit === 'person count' || limit === 'count and daily spend' || limit === 'count and hours') {
                    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone', machinesAtOncePerPerson: 1,
                        ...(limit === 'count and hours' ? { standardHoursPerPersonPerMonth: 1 } : {}) }));
                }
                if (limit.startsWith('count and')) {
                    expect(await resolve(poolId)).toMatchObject({ kind: 'start_preset', preset: first.preset });
                    expect(await startFunded(poolId, first.preset)).toMatchObject({ status: 409, body: {
                        code: limit === 'count and hours' ? 'insufficient_credits' : 'spend_limit_reached',
                    } });
                } else {
                    expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: machine.id, overfull: true });
                    const code = limit === 'person count' ? 'concurrent_computer_limit_reached' : 'spend_limit_reached';
                    expect(await resolve(emptyPoolId)).toMatchObject({ kind: 'unavailable', reason: 'no_available_machine', code });
                    expect(await startFunded(poolId, first.preset)).toMatchObject({ status: 409, body: { code } });
                }
                expect(await db.hostedSandboxLease.count({ where: { accountId: owner } })).toBe(1);
            } finally {
                vi.unstubAllEnvs();
            }
        }, 60_000);

    it('takes an own Machine first, then starts one computer, shares it, and says when nothing more can start', async () => {
        const presetId = await savePreset();
        const { poolId, status, body } = await savePool([{ machineId: ownMachineId, priorityTier: 0, enabled: true }, presetMember(presetId)]);
        expect(status, JSON.stringify(body)).toBe(200);
        expect(body.pool).toMatchObject({ routing: 'least_busy', members: [
            { machineId: ownMachineId, state: 'offline' }, { presetId, sessionsPerMachine: 2, maximumMachines: 1, machines: [] }] });

        online.add(ownMachineId);
        expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: ownMachineId });

        online.clear();
        const first = await resolve(poolId);
        expect(first).toMatchObject({ kind: 'start_preset', priorityTier: 0, preset: { homeId, id: presetId } });
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        const [one, two] = await Promise.all([start(poolId, first.preset), start(poolId, first.preset)]);
        const accepted = [one, two].filter(reply => reply.status === 200);
        expect(accepted).toHaveLength(1);
        expect([one, two].find(reply => reply.status !== 200)?.body).toMatchObject({ code: 'preset_limit_reached' });
        // It is still being created, so it neither takes work nor leaves room for another.
        expect(await resolve(poolId)).toMatchObject({ kind: 'unavailable', reason: 'maximum_reached' });

        const computer = await enroll(accepted[0]!.body.machine.id);
        expect(await resolve(poolId)).toEqual({ kind: 'resolved', poolId, machineId: computer.id, priorityTier: 0 });
        expect((await post('/v1/machines/pools/get', { poolId })).body.pool.members[1].machines)
            .toEqual([{ machineId: computer.id, state: 'connected' }]);
        await runSession(computer);
        await runSession(computer);
        expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: computer.id, overfull: true });
    });

    it('starts its one stopped computer again for a new Session instead of asking for another', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId)]);
        const first = await resolve(poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        const managedId = (await start(poolId, first.preset)).body.machine.id;
        const stopped = await enroll(managedId, 'stopped');
        await db.managedMachine.update({ where: { id: managedId }, data: { desired: 'stop' } });
        // Nothing may start it: the Home has no provider key for it and no device manages it.
        expect(await resolve(poolId)).toMatchObject({ kind: 'unavailable', reason: 'maximum_reached' });

        await db.managedMachine.update({ where: { id: managedId },
            data: { bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });
        const placed = await resolve(poolId);
        expect(placed).toEqual({ kind: 'resolved', poolId, machineId: stopped.id, priorityTier: 0 });
        if (placed.kind !== 'resolved') throw new Error('Expected the stopped computer');

        const requestId = randomUUID();
        const { tokenEpoch } = await db.account.findUniqueOrThrow({ where: { id: owner } });
        await createExternalActionDaemonDispatcher({ io: new Server(),
            forwardRpc: async () => ({ ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' }),
        })({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            principal: { accountId: owner, authority: 'present_user', authentication: { kind: 'account', tokenEpoch } },
            envelope: { v: 1, requestId, target: { kind: 'machine', machineId: placed.machineId }, input: {
                creationKey: requestId, executionTarget: { serverId: homeId, machineId: placed.machineId },
                directory: { kind: 'path', path: '/work' }, organizationPlacement: { sectionId: null, tagIds: [] },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                initialInput: { text: 'Start this Session' }, agentInstallConsent: { vendorRecipe: true },
            } } });
        expect(await db.managedMachine.findMany({ where: { machinePoolId: poolId }, select: { id: true, desired: true } }))
            .toEqual([{ id: managedId, desired: 'start' }]);
    });

    it.each(['machine_busy', 'session_target_reached'] as const)(
        'releases a committed %s wait only when its stopped computer can take a Workflow start',
        async reason => {
            const presetId = await savePreset();
            const { poolId } = await savePool([presetMember(presetId)]);
            const worker = await claimPoolWorkflow(poolId);
            const first = await resolve(poolId);
            if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
            const managedId = (await start(poolId, first.preset)).body.machine.id;
            const machine = await enroll(managedId, 'stopped');
            await db.managedMachine.update({ where: { id: managedId }, data: { desired: 'stop' } });
            const payload = { operation: 'wait', ...worker, poolId, allowedMachineIds: [machine.id], committed: true,
                blockers: [{ machineId: machine.id, reason }] };
            const headers = { ...workerProof, 'x-test-user-id': owner, 'content-type': 'application/json' };
            const controller = new AbortController();
            const waiting = fetch(`${origin}/v1/machines/pools/workflow-placement`, {
                method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal,
            }).catch(() => undefined);
            try {
                const stayedHeld = await Promise.race([
                    waiting.then(() => false),
                    new Promise<boolean>(resolve => setTimeout(() => resolve(true), 250)),
                ]);
                expect(stayedHeld, 'No owner can wake this computer').toBe(true);
            } finally {
                controller.abort();
                await waiting;
            }

            await db.managedMachine.update({ where: { id: managedId },
                data: { bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });
            expect(await resolve(poolId, { purpose: 'workflow', startOrigin: 'automatic' }))
                .toMatchObject({ kind: 'resolved', machineId: machine.id });
            const reopening = new AbortController();
            const reopened = fetch(`${origin}/v1/machines/pools/workflow-placement`, {
                method: 'POST', headers, body: JSON.stringify(payload), signal: reopening.signal,
            }).then(reply => reply.json()).catch(() => undefined);
            let answer: unknown;
            void reopened.then(reply => { answer = reply; });
            try {
                await expect.poll(() => answer, { timeout: 1_000 }).toEqual({ kind: 'changed' });
            } finally {
                reopening.abort();
                await reopened;
            }
        },
    );

    it('holds an automatic Workflow step while its Pool computers are offline, then selects the one that rejoins', async () => {
        const secondMachineId = (await db.machine.create({ data: { id: randomUUID(), accountId: owner, metadata: '{}' } })).id;
        const { poolId } = await savePool([ownMachineId, secondMachineId].map(machineId => ({
            machineId, priorityTier: 0, enabled: true,
        })));
        const worker = await claimPoolWorkflow(poolId);
        const home = createAuthenticatedTestApp();
        const closeSockets = startSocket(home);
        registerMachinePoolRoutes(home, { publisher, io: home.machineDaemonPresence });
        const homeOrigin = await home.listen({ host: '127.0.0.1', port: 0 });
        const daemon = connectSocket(homeOrigin, {
            path: '/v1/updates', transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false,
            auth: await enrollMachineForSocket(secondMachineId),
        });
        const headers = { ...workerProof, 'x-test-user-id': owner, 'content-type': 'application/json', connection: 'close' };
        const path = '/v1/machines/pools/workflow-placement';
        const select = () => home.inject({
            method: 'POST', url: path, headers, payload: { operation: 'select', ...worker, poolId, requestKeys: ['one'] },
        });
        const abort = new AbortController();
        try {
            const offline = await select();
            expect(offline.statusCode).toBe(200);
            const selection = offline.json();
            expect(selection).toEqual({ kind: 'selected', results: [{ kind: 'waiting_for_capacity', poolId,
                blockers: expect.arrayContaining([ownMachineId, secondMachineId].map(machineId => ({ machineId, reason: 'machine_busy' }))) }] });
            const { blockers } = selection.results[0];

            expect(await resolve(poolId, { purpose: 'workflow' })).toEqual({ kind: 'unavailable', poolId, reason: 'no_available_machine' });

            let reply: unknown;
            const held = fetch(`${homeOrigin}${path}`, {
                method: 'POST', headers, signal: abort.signal, body: JSON.stringify({ operation: 'wait', ...worker, poolId, blockers }),
            }).then(async response => { reply = { status: response.status, body: await response.json() }; }).catch(() => undefined);
            try {
                const stayedHeld = await Promise.race([
                    held.then(() => false),
                    new Promise<boolean>(resolve => setTimeout(() => resolve(true), 250)),
                ]);
                expect(stayedHeld).toBe(true);
                daemon.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, (_policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
                    ack('room');
                });
                await new Promise<void>((ready, reject) => {
                    daemon.once('connect', ready);
                    daemon.once('connect_error', reject);
                    daemon.connect();
                });
                await daemon.timeout(7_500).emitWithAck('ping');
                await expect.poll(() => reply).toEqual({ status: 200, body: { kind: 'changed' } });
                expect((await select()).json()).toMatchObject({ results: [{ kind: 'resolved', machineId: secondMachineId }] });
            } finally {
                abort.abort();
                await held;
            }
        } finally {
            daemon.disconnect();
            await closeSockets();
            await home.close();
        }
    }, 20_000);

    it.each(['reconnect', 'cancel'] as const)('holds scoped automatic placement until %s', async event => {
        const presetId = await savePreset();
        const { poolId: presetPoolId } = await savePool([presetMember(presetId)]);
        const first = await resolve(presetPoolId);
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        const managedId = (await start(presetPoolId, first.preset)).body.machine.id;
        const stopped = await enroll(managedId, 'stopped');
        await db.managedMachine.update({ where: { id: managedId }, data: {
            desired: 'stop', bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' },
        } });
        const { poolId } = await savePool([
            { machineId: stopped.id, priorityTier: 0, enabled: true },
            { machineId: ownMachineId, priorityTier: 1, enabled: true },
        ]);
        expect(await resolve(poolId, { purpose: 'workflow', startOrigin: 'automatic' }))
            .toMatchObject({ kind: 'resolved', machineId: stopped.id });

        const outsideScopeAuth = await enrollMachineForSocket(ownMachineId);
        const insideScopeAuth = await enrollMachineForSocket(stopped.id);
        const worker = await claimPoolWorkflow(poolId);
        const home = createAuthenticatedTestApp();
        const closeSockets = startSocket(home);
        registerMachinePoolRoutes(home, { publisher, io: home.machineDaemonPresence });
        const homeOrigin = await home.listen({ host: '127.0.0.1', port: 0 });
        const socketFor = (auth: Awaited<ReturnType<typeof enrollMachineForSocket>>) => {
            const socket = connectSocket(homeOrigin, {
                path: '/v1/updates', transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false,
                auth,
            });
            socket.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, (_policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
                ack('room');
            });
            return socket;
        };
        const join = async (socket: ReturnType<typeof socketFor>) => {
            await new Promise<void>((ready, reject) => {
                socket.once('connect', ready);
                socket.once('connect_error', reject);
                socket.connect();
            });
            await socket.timeout(7_500).emitWithAck('ping');
        };
        const outsideScope = socketFor(outsideScopeAuth);
        const insideScope = socketFor(insideScopeAuth);
        const headers = { ...workerProof, 'x-test-user-id': owner, 'content-type': 'application/json', connection: 'close' };
        const scope = { ...worker, poolId, allowedMachineIds: [stopped.id] };
        const signal = new AbortController();
        const operations: Array<'select' | 'wait'> = [];
        const send = async (operation: 'select' | 'wait', input: object, abort: AbortSignal) => {
            operations.push(operation);
            const response = await fetch(`${homeOrigin}${MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1}`, {
                method: 'POST', headers, body: JSON.stringify({ ...scope, operation, ...input }), signal: abort,
            });
            const result = await response.json();
            expect(response.status, JSON.stringify(result)).toBe(200);
            return result;
        };
        const placement = createWorkflowPoolPlacement({
            select: async (requestKeys, abort) => (await send('select', { requestKeys }, abort)).results,
            wait: async ({ blockers }, abort) => {
                expect(await send('wait', { blockers }, abort)).toEqual({ kind: 'changed' });
            },
        });
        try {
            await join(outsideScope);
            const firstChoice = await placement.select('one', signal.signal);
            expect(firstChoice).toEqual({ kind: 'waiting_for_capacity', poolId,
                blockers: [{ machineId: stopped.id, reason: 'machine_busy' }] });
            if (firstChoice.kind !== 'waiting_for_capacity') throw new Error('Expected to wait for capacity');
            const nextRound = placement.wait(firstChoice, signal.signal)
                .then(() => placement.select('one', signal.signal));
            void nextRound.catch(() => undefined);
            try {
                await Promise.race([
                    nextRound,
                    new Promise<void>(ready => setTimeout(ready, 250)),
                ]);
                expect(operations).toEqual(['select', 'wait']);
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId }, select: { desired: true } }))
                    .toEqual({ desired: 'stop' });
                if (event === 'cancel') {
                    signal.abort();
                    await expect(nextRound).rejects.toBe(signal.signal.reason);
                    expect(operations).toEqual(['select', 'wait']);
                } else {
                    await join(insideScope);
                    await expect(nextRound).resolves.toMatchObject({ kind: 'resolved', machineId: stopped.id });
                    expect(operations).toEqual(['select', 'wait', 'select']);
                }
            } finally {
                signal.abort();
                await nextRound.catch(() => undefined);
            }
        } finally {
            outsideScope.disconnect();
            insideScope.disconnect();
            await closeSockets();
            await home.close();
        }
    }, 20_000);

    it.each(['while waiting', 'before waiting'] as const)(
        'releases a committed Workflow wait when the same computer rejoins %s, without seeing it offline',
        async when => {
            const { poolId } = await savePool([{ machineId: ownMachineId, priorityTier: 0, enabled: true }]);
            const home = createAuthenticatedTestApp();
            const closeSockets = startSocket(home);
            registerMachinePoolRoutes(home, { publisher, io: home.machineDaemonPresence });
            const homeOrigin = await home.listen({ host: '127.0.0.1', port: 0 });
            const auth = await enrollMachineForSocket(ownMachineId);
            const worker = await claimPoolWorkflow(poolId);
            const socket = (runtimeId: string, takeover = false) => connectSocket(homeOrigin, {
                path: '/v1/updates', transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false,
                auth: { ...auth, runtimeId, startupSource: 'manual', serviceManaged: false, takeover },
            });
            const oldDaemon = socket('old-daemon');
            const newDaemon = socket('new-daemon', true);
            const connect = async (daemon: ReturnType<typeof socket>) => {
                await new Promise<void>((ready, reject) => {
                    daemon.once('connect', ready);
                    daemon.once('connect_error', reject);
                    daemon.connect();
                });
                await daemon.timeout(7_500).emitWithAck('ping');
            };
            const abort = new AbortController();
            let watched = false;
            oldDaemon.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, (_policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
                ack('full');
                watched = true;
            });
            newDaemon.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, (_policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
                ack('room');
            });
            let answer: unknown;
            const wait = () => fetch(`${homeOrigin}/v1/machines/pools/workflow-placement`, {
                method: 'POST', signal: abort.signal,
                headers: { ...workerProof, 'x-test-user-id': owner, 'content-type': 'application/json', connection: 'close' },
                body: JSON.stringify({ operation: 'wait', ...worker, poolId, committed: true, allowedMachineIds: [ownMachineId],
                    blockers: [{ machineId: ownMachineId, reason: 'machine_busy' }] }),
            }).then(async reply => { answer = { status: reply.status, body: await reply.json() }; }).catch(() => undefined);
            let held: ReturnType<typeof wait> | undefined;
            try {
                await connect(oldDaemon);
                if (when === 'while waiting') {
                    held = wait();
                    await expect.poll(() => watched).toBe(true);
                    expect(answer).toBeUndefined();
                }
                // The successor claims the live connection without an offline observation by the wait.
                await connect(newDaemon);
                await expect.poll(() => oldDaemon.connected).toBe(false);
                held ??= wait();
                await expect.poll(() => answer).toEqual({ status: 200, body: { kind: 'changed' } });
            } finally {
                abort.abort();
                await held;
                oldDaemon.disconnect();
                newDaemon.disconnect();
                await closeSockets();
                await home.close();
            }
        },
        20_000,
    );

    it('releases the same pressure hold when the full stopped computer disconnects', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId)]);
        const worker = await claimPoolWorkflow(poolId);
        const limits = { maximumCpuBusyPercent: 70 };
        await db.machinePool.update({ where: { id: poolId }, data: limits });
        const first = await resolve(poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        const managedId = (await start(poolId, first.preset)).body.machine.id;
        const machine = await enroll(managedId);
        await db.managedMachine.update({ where: { id: managedId },
            data: { bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });

        const home = createAuthenticatedTestApp();
        const closeSockets = startSocket(home);
        registerMachinePoolRoutes(home, { publisher, io: home.machineDaemonPresence });
        const homeOrigin = await home.listen({ host: '127.0.0.1', port: 0 });
        const daemon = connectSocket(homeOrigin, {
            path: '/v1/updates', transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false,
            auth: await enrollMachineForSocket(machine.id),
        });
        const abort = new AbortController();
        const headers = { ...workerProof, 'x-test-user-id': owner, 'content-type': 'application/json', connection: 'close' };
        let watches = 0;
        try {
            daemon.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, (_policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
                ack('full');
                watches++;
            });
            await new Promise<void>((ready, reject) => {
                daemon.once('connect', ready);
                daemon.once('connect_error', reject);
                daemon.connect();
            });
            await daemon.timeout(7_500).emitWithAck('ping');
            const blocker = { machineId: machine.id, reason: 'machine_busy' };
            let answer: unknown;
            const held = fetch(`${homeOrigin}/v1/machines/pools/workflow-placement`, {
                method: 'POST', headers, signal: abort.signal, body: JSON.stringify({ operation: 'wait', ...worker, poolId, blockers: [blocker] }),
            }).then(async reply => { answer = { status: reply.status, body: await reply.json() }; }).catch(() => undefined);

            try {
                await expect.poll(() => watches).toBe(1);
                const selection = await home.inject({
                    method: 'POST', url: '/v1/machines/pools/workflow-placement', headers,
                    payload: { operation: 'select', ...worker, poolId, requestKeys: ['one'] },
                });
                expect(selection.json()).toMatchObject({ results: [{ kind: 'waiting_for_capacity', blockers: [blocker] }] });
                expect(answer).toBeUndefined();
                // A provider can confirm the stop while the frozen daemon's socket remains joined.
                await inTx(async tx => reportManagedStoppedObservationInTx(tx,
                    await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } }),
                    { observedAt: 2 }, { hostedRetentionStop: true }));
                expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { active: true } }))
                    .toEqual({ active: false });
                const beforeDisconnect = await home.inject({
                    method: 'POST', url: '/v1/machines/pools/workflow-placement', headers,
                    payload: { operation: 'select', ...worker, poolId, requestKeys: ['one'] },
                });
                expect(beforeDisconnect.json()).toMatchObject({ results: [{ kind: 'waiting_for_capacity', blockers: [blocker] }] });
                expect(answer).toBeUndefined();

                daemon.disconnect();
                await expect.poll(async () => {
                    const presence = await getMachineDaemonPresenceInventory({
                        accountId: owner, io: home.machineDaemonPresence, machineIds: [machine.id],
                    });
                    return presence.state === 'known' && !presence.machineIds.has(machine.id);
                }).toBe(true);
                const afterStop = await home.inject({
                    method: 'POST', url: '/v1/machines/pools/workflow-placement', headers,
                    payload: { operation: 'select', ...worker, poolId, requestKeys: ['one'] },
                });
                expect(afterStop.json()).toMatchObject({ results: [{ kind: 'resolved', machineId: machine.id }] });
                await expect.poll(() => answer).toEqual({ status: 200, body: { kind: 'changed' } });
            } finally {
                abort.abort();
                await held;
            }
        } finally {
            daemon.disconnect();
            await closeSockets();
            await home.close();
        }
    }, 20_000);

    it.each(['machine_busy', 'session_target_reached'] as const)(
        'releases the reopened %s hold when the sleeping computer’s manager returns', async reason => {
            const manager = await db.machine.create({ data: { id: randomUUID(), accountId: owner, metadata: '{}',
                active: true, lastActiveAt: new Date(), installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
            const controller = { machineId: manager.id, installationId: manager.installationId! };
            const presetId = await savePreset(owner, undefined, { controller });
            const { poolId } = await savePool([presetMember(presetId)]);
            const worker = await claimPoolWorkflow(poolId);
            const first = await resolve(poolId);
            if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
            const { machine: { id: managedId } } = await admitManagedAcquire({
                requesterAccountId: owner, custodianAccountId: owner, requestEnvelopeDigest: 'a'.repeat(43),
                input: { requestId: randomUUID(), continuationPresent: false,
                    input: { selection: { kind: 'preset', ...first.preset, poolId }, controller } },
            });
            const machine = await enroll(managedId, 'stopped');
            await db.managedMachine.update({ where: { id: managedId }, data: { desired: 'stop' } });
            await db.machine.update({ where: { id: manager.id }, data: { active: false } });
            const headers = { ...workerProof, 'x-test-user-id': owner, 'content-type': 'application/json', connection: 'close' };
            const payload = { operation: 'wait', ...worker, poolId, allowedMachineIds: [machine.id], committed: true,
                blockers: [{ machineId: machine.id, reason }] };
            const openHold = async (abort: AbortController) => {
                let observations = 0;
                const home = createAuthenticatedTestApp();
                registerMachinePoolRoutes(home, { publisher, io: { in: () => ({ fetchSockets: async () => { observations++; return []; } }) } });
                const homeOrigin = await home.listen({ host: '127.0.0.1', port: 0 });
                const held = fetch(`${homeOrigin}/v1/machines/pools/workflow-placement`, {
                    method: 'POST', headers, signal: abort.signal, body: JSON.stringify(payload),
                }).then(async reply => ({ status: reply.status, body: await reply.json() })).catch(() => undefined);
                let answer: unknown;
                void held.then(reply => { answer = reply; });
                return { home, held, observations: () => observations, answer: () => answer };
            };
            const abort = new AbortController();
            const beforeRestart = await openHold(abort);
            try {
                await expect.poll(beforeRestart.observations).toBe(1);
                await beforeRestart.home.close();
                expect(await beforeRestart.held).toEqual({ status: 200, body: { kind: 'server_shutdown' } });

                const reopened = await openHold(abort);
                try {
                    await expect.poll(reopened.observations).toBe(1);
                    expect(reopened.answer()).toBeUndefined();
                    const returned = await recordMachineAlive({ accountId: owner, machineId: manager.id, timestamp: Date.now() },
                        async (_tx, machine) => ({ recipientAccountIds: [owner], wasOffline: !machine.active, lastActiveAt: machine.lastActiveAt }));
                    expect(returned).toMatchObject({ wasOffline: true });
                    expect(await resolve(poolId, { purpose: 'workflow', startOrigin: 'automatic' }))
                        .toMatchObject({ kind: 'resolved', machineId: machine.id });
                    await expect.poll(reopened.answer).toEqual({ status: 200, body: { kind: 'changed' } });
                } finally {
                    abort.abort();
                    await reopened.held;
                    await reopened.home.close();
                }
            } finally {
                abort.abort();
                await beforeRestart.home.close();
            }
        },
    );

    it('passes over a revoked stopped computer for both ordinary and full-Pool placement', async () => {
        const preferred = await savePreset();
        const fallback = await savePreset();
        const { poolId } = await savePool([presetMember(preferred),
            presetMember(fallback, { priorityTier: 1, sessionsPerMachine: 1 })]);

        const first = await resolve(poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected the higher-tier preset');
        const managedId = (await start(poolId, first.preset)).body.machine.id;
        const stopped = await enroll(managedId, 'stopped');
        const next = await resolve(poolId);
        if (next.kind !== 'start_preset') throw new Error('Expected the lower-tier preset');
        const running = await enroll((await start(poolId, next.preset)).body.machine.id);
        await db.managedMachine.update({ where: { id: managedId }, data: { desired: 'stop',
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });
        expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: stopped.id, priorityTier: 0 });

        await withAuthenticatedTestApp(machinesRoutes, async revokeApp => {
            const reply = await revokeApp.inject({ method: 'POST', url: `/v1/machines/${stopped.id}/revoke`,
                headers: { 'x-test-user-id': owner, ...currentAccountStoredContentCompatibilityHeaders } });
            expect(reply.statusCode).toBe(200);
            expect(reply.json()).toMatchObject({ machine: { id: stopped.id, revokedAt: expect.any(Number) } });
        });
        const { body } = await post('/v1/machines/pools/get', { poolId });
        expect(body.pool.members[0].machines).toEqual([{ machineId: stopped.id, state: 'revoked' }]);
        expect.soft(await resolve(poolId)).toEqual({ kind: 'resolved', poolId, machineId: running.id, priorityTier: 1 });

        await runSession(running);
        expect(await resolve(poolId)).toEqual({ kind: 'resolved', poolId, machineId: running.id, priorityTier: 1, overfull: true });
    });

    it('passes over a setup nothing can start now and takes the next one', async () => {
        const manager = async (accountId: string) => await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}', active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const managedBy = (machine: Awaited<ReturnType<typeof manager>>) => ({ controller: { machineId: machine.id, installationId: machine.installationId! } });
        const ownManager = await manager(owner);
        const managed = await savePreset(owner, undefined, managedBy(ownManager));
        const team = await db.team.create({ data: { name: 'Builders' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: other, role: 'owner' }, { teamId: team.id, accountId: owner, role: 'member' }] });
        // The Team shows this setup to its members, but only its owner may start computers with it.
        const teamPreset = await savePreset(other, undefined, { owner: { kind: 'team', teamId: team.id }, ...managedBy(await manager(other)) });
        const { poolId, status, body } = await savePool([presetMember(teamPreset), presetMember(managed, { priorityTier: 1 })]);
        expect(status, JSON.stringify(body)).toBe(200);
        expect(await resolve(poolId)).toMatchObject({ kind: 'start_preset', preset: { id: managed } });

        await db.machine.update({ where: { id: ownManager.id }, data: { active: false } });
        // The first setup's refusal names what is missing.
        expect(await resolve(poolId)).toMatchObject({ kind: 'unavailable', reason: 'no_available_machine', code: 'permission_denied' });
        const offline = await savePool([presetMember(managed)]);
        expect(await resolve(offline.poolId)).toMatchObject({ kind: 'unavailable', reason: 'no_available_machine', code: 'controller_unavailable' });
        const next = await savePreset();
        const second = await savePool([presetMember(managed), presetMember(next, { priorityTier: 1 })]);
        expect(await resolve(second.poolId)).toMatchObject({ kind: 'start_preset', preset: { id: next } });
    });

    it('gives the place back when the person takes the computer over, and sends no Session to one being deleted', async () => {
        const presetId = await savePreset(owner, 1);
        const { poolId } = await savePool([presetMember(presetId)]);
        const first = await resolve(poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        const managedId = (await start(poolId, first.preset)).body.machine.id;
        const computer = await enroll(managedId);
        expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: computer.id });

        await db.managedMachine.update({ where: { id: managedId }, data: { desired: 'delete', desiredWhen: 'now' } });
        expect(await resolve(poolId)).toMatchObject({ kind: 'unavailable', reason: 'maximum_reached' });

        const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        const retired = await post('/v1/machines/managed/controller/admit-control', { action: 'machines.managed.retire', requestId: randomUUID(),
            input: { homeId, managedId, expectedIntentRevision: intentRevision, manualResponsibility: true } });
        expect(retired.status, JSON.stringify(retired.body)).toBe(200);
        expect((await post('/v1/machines/pools/get', { poolId })).body.pool.members[0].machines).toEqual([]);
        expect(await resolve(poolId)).toMatchObject({ kind: 'start_preset' });
        expect((await start(poolId, first.preset)).status).toBe(200);
    });

    it('passes over a computer that only serves the Run it was made for, and still counts it', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([{ machineId: ownMachineId, priorityTier: 0, enabled: true }, presetMember(presetId, { maximumMachines: 2 })]);
        online.add(ownMachineId);
        await db.machine.update({ where: { id: ownMachineId }, data: { accessClass: 'restricted' } });
        const first = await resolve(poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        const restricted = await enroll((await start(poolId, first.preset)).body.machine.id);
        await db.machine.update({ where: { id: restricted.id }, data: { accessClass: 'restricted' } });
        expect(await resolve(poolId)).toMatchObject({ kind: 'start_preset', preset: { id: presetId } });

        const second = await enroll((await start(poolId, first.preset)).body.machine.id);
        expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: second.id });
        const connected = async () => (await post('/v1/machines/pools/get', { poolId })).body.availability.connectedCount;
        expect(await connected()).toBe(1);
        await db.machine.update({ where: { id: second.id }, data: { accessClass: 'restricted' } });
        expect(await resolve(poolId)).toMatchObject({ kind: 'unavailable', reason: 'maximum_reached' });
        expect(await connected()).toBe(0);
    });

    it('makes no computer without a Session of its own while the Account gives new ones restricted access', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId, { maximumMachines: 3 })]);
        const first = await resolve(poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        await db.account.update({ where: { id: owner }, data: { cloudMachineDefaultAccess: 'restricted' } });
        const refused = await start(poolId, first.preset);
        expect(refused).toMatchObject({ status: 409, body: { code: 'full_access_required' } });
        expect(await db.managedMachine.count({ where: { custodianAccountId: owner } })).toBe(0);
        // A new Session comes with its own computer, which restricted access is for.
        expect((await post('/v1/machines/managed/controller/admit', { requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
            continuationPresent: true, input: { selection: { kind: 'preset', ...first.preset, poolId } } })).status).toBe(200);
    });

    it('counts only the computers this Pool started, and still keeps the setup\'s own limit', async () => {
        const presetId = await savePreset(owner, 2);
        const left = await savePool([presetMember(presetId)]);
        const right = await savePool([presetMember(presetId, { maximumMachines: 5 })]);
        const first = await resolve(left.poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected a new computer');
        expect((await start(left.poolId, first.preset)).status).toBe(200);
        expect(await resolve(left.poolId)).toMatchObject({ reason: 'maximum_reached' });
        expect(await resolve(right.poolId)).toMatchObject({ kind: 'start_preset' });
        expect((await start(right.poolId, first.preset)).status).toBe(200);
        // This Pool may start more; the setup may not.
        expect(await resolve(right.poolId)).toMatchObject({ reason: 'no_available_machine', code: 'preset_limit_reached' });
        expect((await start(right.poolId, first.preset)).body).toMatchObject({ code: 'preset_limit_reached' });
    });

    it('spreads or fills Sessions as chosen, and prefers the computer that has the repository', async () => {
        const presetId = await savePreset();
        const pools = { least_busy: await savePool([presetMember(presetId, { maximumMachines: 2, sessionsPerMachine: 3 })]),
            fill_first: await savePool([presetMember(presetId, { maximumMachines: 2, sessionsPerMachine: 3 })], 'fill_first') };
        for (const routing of ['least_busy', 'fill_first'] as const) {
            const { poolId } = pools[routing];
            const computers = [];
            const placement = await resolve(poolId);
            if (placement.kind !== 'start_preset') throw new Error('Expected a new computer');
            for (let index = 0; index < 2; index += 1) computers.push(await enroll((await start(poolId, placement.preset)).body.machine.id));
            const [busy, idle] = computers as [typeof computers[number], typeof computers[number]];
            await runSession(busy);
            const [picked, passed] = routing === 'least_busy' ? [idle, busy] : [busy, idle];
            expect(await resolve(poolId)).toMatchObject({ machineId: picked.id });
            expect(await resolve(poolId, { localRepositoryMachineIds: [passed.id] }))
                .toMatchObject({ machineId: passed.id, repositoryLocality: 'matched' });
        }
    });

    const admitPoolWorkflow = async (poolId: string) => {
        const runId = randomUUID();
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], defaults: {}, blocks: [
                { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
            ] },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: ownMachineId, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: ownMachineId, directory: '/repo', checkoutRootPath: '/repo' },
                    newSessionPlacement: { kind: 'pool', homeId, poolId } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        });
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner, runId }, acceptedSnapshot }));
        const admitted = await post('/v3/automations/runs/workflow-storage', {
            operation: 'admit', publisherMachineId: ownMachineId, runId, origin: { kind: 'direct' }, machineId: ownMachineId,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, acceptedEnvelope,
        });
        expect(admitted.status, JSON.stringify(admitted.body)).toBe(200);
        return await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
    };

    const claimPoolWorkflow = async (poolId: string) => {
        const run = await admitPoolWorkflow(poolId);
        await db.automationRun.update({ where: { id: run.id }, data: {
            claimedByMachineId: ownMachineId, leaseExpiresAt: new Date(Date.now() + 60_000),
        } });
        return { runId: run.id, publisherMachineId: ownMachineId };
    };

    it('cancels a Run-scoped pool allocation before its worker Session exists', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId, { maximumMachines: 2 })]);
        const run = await admitPoolWorkflow(poolId);
        const selected = await resolve(poolId);
        if (selected.kind !== 'start_preset') throw new Error('Expected a new computer');
        const started = await start(poolId, selected.preset);
        expect(started.status, JSON.stringify(started.body)).toBe(200);
        const managedId: string = started.body.machine.id;
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        const source = { kind: 'run', source: { kind: 'workflow_run', runId: run.id } };
        // Represent the new producer's durable binding at the provider submission boundary.
        // No machine has enrolled and no worker Session has been created.
        await db.managedMachine.update({ where: { id: managedId }, data: { allocation: 'may-exist',
            admittedInput: { ...(row.admittedInput as object), workflowRunId: run.id,
                creationScopeRetention: { source, effect: 'delete' } } } });
        const ordinary = await start(poolId, selected.preset);
        expect(ordinary.status, JSON.stringify(ordinary.body)).toBe(200);

        const cancelled = await post('/v3/automations/runs/workflow-storage', {
            operation: 'cancel', runId: run.id, expectedRevision: run.revision,
        });
        expect(cancelled).toMatchObject({ status: 200, body: { intent: 'cancelled' } });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({
            creationState: 'canceled', cleanup: { disposition: 'pending', reason: 'creation_canceled' },
        });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: ordinary.body.machine.id } })).toMatchObject({
            creationState: 'active', desired: 'start',
        });
    });

    it.each(['reuse', 'lost reply', 'cancel', 'cancel keep', 'setup failed keep', 'setup failed delete',
        'silent', 'silent with keep-running preset', 'scheduled wake', 'stop', 'keep', 'pool limit', 'payer limit'] as const)('handles %s of a funded worker acquired from a full pool', async scenario => {
        const cancel = scenario === 'cancel' || scenario === 'cancel keep';
        const setupFailed = scenario === 'setup failed keep' || scenario === 'setup failed delete';
        const keepRunning = scenario === 'silent with keep-running preset';
        const scheduledWake = scenario === 'scheduled wake';
        const silent = scenario === 'silent' || keepRunning || scheduledWake;
        const effect = scenario === 'keep' || scenario === 'cancel keep' || scenario === 'setup failed keep' || scheduledWake ? 'keep'
            : scenario === 'stop' || silent ? 'stop' : 'delete';
        const batchScenario = scenario === 'reuse' || scenario === 'lost reply';
        const provider = { id: `fixture-${scenario.replaceAll(' ', '-')}`, state: 'active',
            provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' } };
        vi.stubEnv('HAPPIER_COMPUTE_PROVIDER_KEYS', JSON.stringify({ [provider.id]: 'unused-fixture' }));
        vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([provider]));
        vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone' }));
        vi.stubEnv('HAPPIER_PLANS__CONFIG', undefined);
        try {
            const presetId = randomUUID();
            const preset = { homeId, id: presetId, owner: { kind: 'account', accountId: owner },
                contentEncryptionMode: 'plain', workflowRunEndEffect: effect,
                retention: keepRunning ? { kind: 'until-delete' } as const
                    : { kind: 'unused', afterMs: 60_000, effect: silent ? 'stop' : 'delete' } as const,
                content: { t: 'plain', v: { v: 1, name: 'Cloud', funding: { kind: 'home', size: 'small' } } }, recipients: [] };
            expect(await post('/v1/machines/presets/create', preset)).toMatchObject({ status: 200 });
            const { poolId } = await savePool([presetMember(presetId, { sessionsPerMachine: 1, maximumMachines: batchScenario || cancel ? 2 : 1 })]);
            const first = await resolve(poolId);
            if (first.kind !== 'start_preset') throw new Error('Expected the first computer');
            const full = batchScenario || cancel ? await (async () => {
                const started = await startFunded(poolId, first.preset);
                expect(started.status).toBe(200);
                const machine = await enroll(started.body.machine.id);
                return { ...machine, fullSessionId: await runSession(machine) };
            })() : undefined;
            const run = await admitPoolWorkflow(poolId);
            expect(run.admittedPresetPlacement).toMatchObject({ workflowPoolFunding: { homeId, poolId, presets: [
                { presetId, funding: { kind: 'home', size: 'small' }, effect },
            ] } });
            expect(run.admittedPresetPlacement).not.toHaveProperty('workflowPoolFunding.latestEndAt');
            if (batchScenario) expect(await post('/v1/machines/presets/update', { homeId, id: presetId, expectedRevision: 0,
                patch: { content: { t: 'plain', v: { ...preset.content.v, funding: { kind: 'home', size: 'standard' } } } },
            })).toMatchObject({ status: 200 });
            await db.automationRun.update({ where: { id: run.id }, data: {
                claimedByMachineId: ownMachineId, leaseExpiresAt: new Date(Date.now() + 60_000),
            } });
            const root = await db.workflowRunInvocation.create({ data: { runId: run.id, sequence: 0n, memberOrdinal: 0n, contentEnvelope: '{}' } });
            const stepKey = async (sequence: bigint) => readWorkflowStepSessionCreationKey(run.id,
                (await db.workflowRunInvocation.create({ data: { runId: run.id, parentRecordId: root.id, sequence,
                    memberOrdinal: sequence, contentEnvelope: '{}' } })).id);
            const web = createE2bWeb(homeId);
            const firstKey = await stepKey(1n);
            const select = (...requestKeys: string[]) => post(MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, {
                operation: 'select', poolId, requestKeys, runId: run.id, publisherMachineId: ownMachineId,
            });
            const batchKeys = !batchScenario ? [firstKey] : [firstKey, await stepKey(2n), await stepKey(3n)];
            const disconnected = new AbortController();
            const canceledExchange = Promise.withResolvers<void>();
            const selectionRequests: string[][] = [];
            const placement = createWorkflowPoolPlacement({
                select: async requestKeys => {
                    selectionRequests.push(requestKeys);
                    const send = async (signal?: AbortSignal) => {
                        const reply = await fetch(`${origin}${MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1}`, {
                            method: 'POST', headers: { ...workerProof, 'x-test-user-id': owner, 'content-type': 'application/json' },
                            body: JSON.stringify({ operation: 'select', poolId, requestKeys, runId: run.id, publisherMachineId: ownMachineId }),
                            signal,
                        });
                        expect(reply.status).toBe(200);
                        return (await reply.json()).results;
                    };
                    if (scenario !== 'lost reply') return await send();
                    try {
                        return await send(disconnected.signal);
                    } catch (error) {
                        if (!disconnected.signal.aborted) throw error;
                        canceledExchange.resolve();
                        selectionRequests.push(requestKeys);
                        return await send();
                    }
                },
                wait: async () => { throw new Error('Placements should be selected before waiting'); },
            });
            const allocation = Promise.withResolvers<string>();
            const enrolling = Promise.withResolvers<void>();
            const created = Promise.withResolvers<string>();
            const releaseVendor = subscribeHostedPresetWake(hint => {
                if (hint?.kind === 'run' && hint.runId === firstKey) void (async () => {
                    const row = await db.managedMachine.findUniqueOrThrow({ where: {
                        homeId_admittedActionRequestId: { homeId, admittedActionRequestId: firstKey },
                    } });
                    if (cancel || scenario === 'pool limit') {
                        // The vendor accepted the request and its response is still outstanding.
                        await db.managedMachine.update({ where: { id: row.id }, data: { allocation: 'may-exist' } });
                        allocation.resolve(row.id);
                        return;
                    }
                    if (setupFailed || silent) {
                        // The vendor made the computer; whether its daemon ever connects is a separate observation.
                        const reply = await web.request('https://api.e2b.app/v2/sandboxes', {
                            method: 'POST', body: new TextEncoder().encode(JSON.stringify({ metadata: { 'happier-managed-id': row.id } })),
                        });
                        const { sandboxID } = await reply.json();
                        const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: row.id } });
                        await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
                            providerResourceId: sandboxID, resource: { sandboxId: sandboxID, managedId: row.id }, startedAt: new Date() }));
                        await db.managedMachine.update({ where: { id: row.id }, data: { allocation: 'bound' } });
                    }
                    allocation.resolve(row.id);
                    if (setupFailed) return;
                    await enrolling.promise;
                    const guest = await enroll(row.id);
                    if (silent) {
                        online.delete(guest.id);
                        await db.machine.update({ where: { id: guest.id }, data: { active: false, lastActiveAt: new Date(0), daemonStateVersion: 0 } });
                        await db.managedMachine.update({ where: { id: row.id }, data: { createdAt: new Date(0) } });
                    }
                    if (scenario === 'stop' || scenario === 'keep') await inTx(tx => settleManagedHomeCreationInTx(tx, row.id));
                    await inTx(async tx => invalidateManagedMachineInTx(tx,
                        await tx.managedMachine.findUniqueOrThrow({ where: { id: row.id } })));
                    created.resolve(guest.id);
                })().catch(error => { allocation.reject(error); created.reject(error); });
            });
            try {
                const unsigned = await app.inject({ method: 'POST', url: MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1,
                    headers: { 'x-test-user-id': owner }, payload: {
                        operation: 'select', poolId, requestKeys: [firstKey], runId: run.id, publisherMachineId: ownMachineId,
                    } });
                expect(unsigned.statusCode).toBe(403);
                expect(unsigned.json()).toEqual({ error: 'permission_denied' });
                if (scenario === 'payer limit') {
                    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([{ ...provider, standardHourUsd: 1, monthlySpendUsd: 0 }]));
                    expect(await select(firstKey)).toMatchObject({ status: 200, body: { kind: 'selected',
                        results: [{ kind: 'waiting_for_capacity', blockers: [], code: 'spend_limit_reached' }],
                    } });
                    const waiting = post(MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, {
                        operation: 'wait', poolId, runId: run.id, publisherMachineId: ownMachineId,
                        blockers: [], code: 'spend_limit_reached',
                    });
                    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([provider]));
                    // A change can arrive before the wait subscribes or after it is open.
                    expect((await savePool([presetMember(presetId)])).status).toBe(200);
                    expect(await waiting).toEqual({ status: 200, body: { kind: 'changed' } });
                    return;
                }
                if (full) {
                    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([{ ...provider, machinesAtOnce: 1 }]));
                    expect(await select(firstKey)).toMatchObject({ status: 200, body: { kind: 'selected',
                        results: [{ kind: 'waiting_for_capacity', blockers: [{ machineId: full.id, reason: 'session_target_reached' }] }],
                    } });
                    expect(await db.hostedSandboxLease.count({ where: { accountId: owner } })).toBe(1);
                    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([{ ...provider, standardHourUsd: 1, monthlySpendUsd: 0 }]));
                    const budgetLimited = await Promise.race([
                        select(firstKey),
                        allocation.promise.then(() => { throw new Error('Exceeded the configured spend limit'); }),
                    ]);
                    expect(budgetLimited).toMatchObject({ status: 200, body: { kind: 'selected',
                        results: [{ kind: 'waiting_for_capacity', blockers: [{ machineId: full.id, reason: 'session_target_reached' }] }],
                    } });
                    expect(await db.hostedSandboxLease.count({ where: { accountId: owner } })).toBe(1);
                    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([provider]));
                    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'nobody' }));
                    expect(await select(firstKey)).toMatchObject({ status: 200, body: { kind: 'selected',
                        results: [{ kind: 'waiting_for_capacity', blockers: [{ machineId: full.id, reason: 'session_target_reached' }] }],
                    } });
                    expect(await db.hostedSandboxLease.count({ where: { accountId: owner } })).toBe(1);
                    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone' }));
                }
                const firstPlacement = !batchScenario ? select(firstKey) : undefined;
                const batch = !batchScenario ? undefined :
                    Promise.allSettled(batchKeys.map(key => placement.select(key, new AbortController().signal)));
                const managedId = await Promise.race([allocation.promise, (firstPlacement ?? batch!).then(result => {
                    throw new Error(`The placement returned before acquiring a computer: ${JSON.stringify(result)}`);
                })]);
                expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                    .toMatchObject({ accountId: owner, teamId: null, resourceTier: 'standard_2vcpu_4gb' });
                if (setupFailed) {
                    await inTx(tx => settleManagedHomeCreationInTx(tx, managedId, 'provider_unavailable'));
                    const worker = startHostedPresetWorker({ redisEnabled: false, fetch: web.request });
                    try {
                        expect(await firstPlacement!).toMatchObject({ status: 200, body: { kind: 'selected',
                            results: [{ kind: 'unavailable', code: 'provider_unavailable' }],
                        } });
                        await worker.settled();
                        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } }))
                            .toMatchObject({ allocation: 'confirmed-absent' });
                        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                            .toMatchObject({ status: 'settled', endedAt: expect.any(Date) });
                        expect(web.sandboxes.size).toBe(0);
                    } finally { await worker.stop(); }
                    return;
                }
                if (scenario === 'pool limit') {
                    const second = await claimPoolWorkflow(poolId);
                    try {
                        expect(await post(MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, {
                            operation: 'select', poolId, ...second, requestKeys: ['other-step'],
                        })).toMatchObject({ status: 200, body: { kind: 'selected',
                            results: [{ kind: 'waiting_for_capacity', blockers: [], code: 'maximum_reached' }],
                        } });
                    } finally {
                        await inTx(tx => settleManagedHomeCreationInTx(tx, managedId, 'provider_unavailable'));
                        await firstPlacement;
                    }
                    return;
                }
                if (cancel) {
                    const cancelled = await post('/v3/automations/runs/workflow-storage', {
                        operation: 'cancel', runId: run.id, expectedRevision: run.revision,
                    });
                    expect(cancelled).toMatchObject({ status: 200, body: { intent: 'cancel_requested' } });
                    expect(await firstPlacement!).toMatchObject({ status: 200, body: { kind: 'selected',
                        results: [{ kind: 'waiting_for_capacity' }],
                    } });
                    expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({
                        creationState: 'canceled', cleanup: { disposition: 'pending', reason: 'creation_canceled' },
                    });
                    expect(await db.hostedSandboxLease.count({ where: { accountId: owner } })).toBe(2);
                    return;
                }
                if (silent) {
                    enrolling.resolve();
                    const guestId = await created.promise;
                    const wallClock = Date.now;
                    let elapsed = 0;
                    const clock = vi.spyOn(Date, 'now').mockImplementation(() => wallClock() + elapsed);
                    const worker = startHostedPresetWorker({ redisEnabled: false, now: () => new Date(Date.now()),
                        fetch: async (url, init) => {
                            const reply = await web.request(url, init);
                            if (reply.ok && new URL(String(url)).pathname.endsWith('/connect')) {
                                online.add(guestId);
                                await db.machine.update({ where: { id: guestId }, data: { active: true, lastActiveAt: new Date(), daemonStateVersion: 1 } });
                            }
                            return reply;
                        },
                    });
                    try {
                        await worker.settled();
                        if (keepRunning) {
                            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } }))
                                .toMatchObject({ retention: { kind: 'until-delete' }, desired: 'start' });
                        }
                        const unusedTime = preset.retention.kind === 'unused' ? preset.retention.afterMs : DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1;
                        elapsed = unusedTime + resolvePresenceTimeoutConfig().machineTimeoutMs + 1_000;
                        worker.wake();
                        await worker.settled();
                        const stopped = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
                        expect(stopped).toMatchObject({ status: 'hibernated', endedAt: expect.any(Date), hibernatedAt: expect.any(Date) });
                        expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
                        expect(await firstPlacement!).toMatchObject({ status: 200, body: { results: [
                            { kind: 'unavailable', code: 'provider_unavailable' },
                        ] } });
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ finishedAt: null });
                        if (scheduledWake) {
                            // The scheduler already admitted and assigned this occurrence. Its row has no captured payer.
                            const scheduledAt = new Date(Date.now());
                            const automation = await db.automation.create({ data: {
                                accountId: owner, name: 'Nightly', templateCiphertext: '{}',
                                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt } },
                            }, include: { triggers: true } });
                            const trigger = automation.triggers[0]!;
                            const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: ownMachineId } });
                            const scheduled = await db.automationRun.create({ data: {
                                accountId: owner, linkedAccountId: owner, originKind: 'automation', automationId: automation.id,
                                triggerId: trigger.id, causeTriggerRevision: trigger.revision, causeKind: 'trigger',
                                causeTriggerKind: 'schedule', causeScheduledFor: scheduledAt, causeOccurredAt: scheduledAt,
                                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                                    evidence: { v: 1, kind: 'schedule', scheduledFor: scheduledAt.getTime() } }),
                                state: 'claimed', scheduledAt, dueAt: scheduledAt, claimedByMachineId: ownMachineId,
                                leaseExpiresAt: new Date(Date.now() + 60_000), workflowCustodyState: 'pending',
                                workflowAcceptedSnapshotEnvelope: run.workflowAcceptedSnapshotEnvelope,
                                assignments: { create: { machineId: ownMachineId, admittedMachineInstallationId: installationId } },
                            } });
                            const requestId = randomUUID();
                            const placed = await post(MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, {
                                operation: 'select', poolId, runId: scheduled.id, publisherMachineId: ownMachineId,
                                requestKeys: [requestId],
                            });
                            expect(placed).toMatchObject({ status: 200, body: { results: [{ kind: 'resolved', machineId: guestId }] } });
                            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
                            const { tokenEpoch } = await db.account.findUniqueOrThrow({ where: { id: owner } });
                            await createExternalActionDaemonDispatcher({ io: new Server(),
                                forwardRpc: async () => ({ ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' }),
                            })({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
                                principal: { accountId: owner, authority: 'present_user', authentication: { kind: 'account', tokenEpoch } },
                                envelope: { v: 1, requestId, target: { kind: 'machine', machineId: guestId }, input: {
                                    creationKey: requestId, executionTarget: { serverId: homeId, machineId: guestId },
                                    directory: { kind: 'path', path: '/work' }, organizationPlacement: { sectionId: null, tagIds: [] },
                                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                                    initialInput: { text: 'Start this Session' }, agentInstallConsent: { vendorRecipe: true },
                                } } });
                            expect(await db.managedMachine.findMany({ where: { machinePoolId: poolId },
                                select: { id: true, desired: true },
                            })).toEqual([{ id: managedId, desired: 'start' }]);
                            await worker.settled();
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                                .toMatchObject({ id: stopped.id, status: 'running' });
                            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['running']);
                            return;
                        }
                        const nextKey = await stepKey(2n);
                        const otherPayer = await db.team.create({ data: { name: 'Other payer' } });
                        await db.hostedSandboxLease.update({ where: { id: stopped.id }, data: { teamId: otherPayer.id } });
                        try {
                            expect(await select(nextKey)).toMatchObject({ status: 200, body: { results: [
                                { kind: 'waiting_for_capacity', blockers: [], code: 'maximum_reached' },
                            ] } });
                            expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['paused']);
                        } finally {
                            await db.hostedSandboxLease.update({ where: { id: stopped.id }, data: { teamId: null } });
                        }
                        expect(await select(nextKey)).toMatchObject({ status: 200, body: { results: [
                            { kind: 'resolved', machineId: guestId },
                        ] } });
                        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                            .toMatchObject({ id: stopped.id, status: 'running' });
                        expect([...web.sandboxes.values()].map(({ state }) => state)).toEqual(['running']);
                        if (keepRunning) {
                            await db.machine.update({ where: { id: guestId }, data: { active: false } });
                            elapsed += unusedTime + resolvePresenceTimeoutConfig().machineTimeoutMs + 1_000;
                            worker.wake();
                            await worker.settled();
                            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } }))
                                .toMatchObject({ retention: { kind: 'until-delete' }, desired: 'start' });
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                                .toMatchObject({ status: 'running' });
                        }
                    } finally {
                        await worker.stop();
                        clock.mockRestore();
                        await inTx(tx => settleManagedHomeCreationInTx(tx, managedId, 'provider_unavailable'));
                        await firstPlacement;
                    }
                    return;
                }
                if (scenario === 'stop' || scenario === 'keep') {
                    enrolling.resolve();
                    const guestId = await created.promise;
                    expect(await firstPlacement!).toMatchObject({ body: { results: [{ kind: 'resolved', machineId: guestId }] } });
                    await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
                    expect(await post('/v3/automations/runs/workflow-storage', {
                        operation: 'cancel', runId: run.id, expectedRevision: run.revision,
                    })).toMatchObject({ status: 200, body: { intent: 'cancelled' } });
                    await inTx(async tx => reportManagedStoppedObservationInTx(tx,
                        await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } }),
                        { observedAt: Date.now() }, { hostedRetentionStop: true }));
                    online.delete(guestId);
                    await db.machine.update({ where: { id: guestId }, data: { active: false, lastActiveAt: new Date() } });
                    const next = await claimPoolWorkflow(poolId);
                    // The same lookup a scheduled Run uses for a stopped Home computer.
                    expect(await inTx(tx => findReusableHostedPresetMachineCandidateInTx(tx, {
                        homeId, presetId, poolId, requesterAccountId: owner, runId: next.runId,
                    }))).toMatchObject({ managedId, enrolledMachineId: guestId });
                    return;
                }
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } }))
                    .toMatchObject({ retention: { kind: 'unused', afterMs: 60_000, effect: 'delete' } });
                const [, secondKey, thirdKey] = batchKeys;
                expect(selectionRequests).toEqual([batchKeys]);
                if (scenario === 'lost reply') {
                    disconnected.abort();
                    await canceledExchange.promise;
                    expect(selectionRequests).toEqual([batchKeys, batchKeys]);
                    expect(await db.managedMachine.findUniqueOrThrow({ where: {
                        homeId_admittedActionRequestId: { homeId, admittedActionRequestId: firstKey },
                    } })).toMatchObject({ id: managedId });
                }
                enrolling.resolve();
                const guestId = await created.promise;
                expect(await batch).toMatchObject([
                    { status: 'fulfilled', value: { kind: 'resolved', machineId: guestId } },
                    { status: 'fulfilled', value: { kind: 'waiting_for_capacity' } },
                    { status: 'fulfilled', value: { kind: 'waiting_for_capacity' } },
                ]);
                expect(await select(firstKey, secondKey, thirdKey)).toMatchObject({ status: 200, body: { kind: 'selected',
                    results: [{ kind: 'resolved', machineId: guestId }, { kind: 'waiting_for_capacity' }],
                } });
                expect(await select(secondKey)).toMatchObject({ status: 200, body: { kind: 'selected',
                    results: [{ kind: 'resolved', machineId: guestId }],
                } });
                // Record the first worker's Session at the startup boundary. The waiting
                // keys still cannot start once the rented computer's only slot is used.
                await runSession(await db.machine.findUniqueOrThrow({ where: { id: guestId } }));
                expect(await select(secondKey, thirdKey)).toMatchObject({ status: 200, body: { kind: 'selected',
                    results: [{ kind: 'waiting_for_capacity' }],
                } });
                expect(await db.hostedSandboxLease.count({ where: { accountId: owner } })).toBe(2);
                expect(await resolve(poolId)).not.toMatchObject({ machineId: guestId });
                await db.session.update({ where: { id: full!.fullSessionId }, data: { active: false } });
                expect(await select(firstKey)).toMatchObject({ status: 200, body: { kind: 'selected',
                    results: [{ kind: 'resolved', machineId: full!.id }],
                } });

                await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
                expect(await post('/v3/automations/runs/workflow-storage', {
                    operation: 'cancel', runId: run.id, expectedRevision: run.revision,
                })).toMatchObject({ status: 200, body: { intent: 'cancelled' } });
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({
                    admittedInput: { creationScopeRetention: { effect: 'delete', endedAt: expect.any(Number) } },
                });
            } finally { enrolling.resolve(); releaseVendor(); }
        } finally { vi.unstubAllEnvs(); }
    });

    it('waits for the existing Workflow worker when the pool could start another paid computer', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId, { sessionsPerMachine: 1, maximumMachines: 2 })]);
        const publisherClaim = await claimPoolWorkflow(poolId);
        const placement = await resolve(poolId);
        if (placement.kind !== 'start_preset') throw new Error('Expected the first computer');
        const worker = await enroll((await start(poolId, placement.preset)).body.machine.id);
        await runSession(worker);
        expect(await resolve(poolId, { purpose: 'workflow', startOrigin: 'automatic' }))
            .toMatchObject({ kind: 'start_preset' });
        const selected = await post('/v1/machines/pools/workflow-placement', {
            operation: 'select', ...publisherClaim, poolId, requestKeys: ['workflow-leaf'],
        });
        expect(selected).toMatchObject({ status: 200, body: { kind: 'selected',
            results: [{ kind: 'waiting_for_capacity', blockers: [{ machineId: worker.id, reason: 'session_target_reached' }] }],
        } });
    });

    it.each(['least_busy', 'fill_first'] as const)('uses repository locality only to break ties in a full %s Pool', async (routing) => {
        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId, { maximumMachines: 2, sessionsPerMachine: 1 })], routing);
        const placement = await resolve(poolId);
        if (placement.kind !== 'start_preset') throw new Error('Expected a new computer');
        const repository = await enroll((await start(poolId, placement.preset)).body.machine.id);
        const other = await enroll((await start(poolId, placement.preset)).body.machine.id);
        await runSession(repository);
        await runSession(other);
        const locality = { localRepositoryMachineIds: [repository.id] };
        expect(await resolve(poolId, locality)).toMatchObject({ machineId: repository.id, overfull: true, repositoryLocality: 'matched' });
        await runSession(repository);
        expect(await resolve(poolId, locality)).toMatchObject({ machineId: other.id, overfull: true, repositoryLocality: 'none' });
    });

    it('refuses another person\'s setup, and a start that names a Pool the person or setup is not in', async () => {
        const foreignPreset = await savePreset(other);
        const refused = await savePool([presetMember(foreignPreset)]);
        expect(refused).toMatchObject({ status: 400, body: { code: 'member_preset_not_eligible', presetIds: [foreignPreset] } });
        expect(await db.machinePool.count({ where: { id: refused.poolId } })).toBe(0);

        const presetId = await savePreset();
        const { poolId } = await savePool([presetMember(presetId)]);
        const outside = await savePreset();
        expect((await start(poolId, { homeId, id: outside, revision: 0 })).body).toMatchObject({ code: 'preset_not_found' });
        expect((await start(poolId, { homeId, id: foreignPreset, revision: 0 }, other)).body).toMatchObject({ code: 'preset_not_found' });
        expect(await db.managedMachine.count({ where: { machinePoolId: poolId } })).toBe(0);
    });
});
