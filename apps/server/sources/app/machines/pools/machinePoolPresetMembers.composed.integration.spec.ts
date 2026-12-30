import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64 } from '@happier-dev/protocol';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MACHINE_POOL_COMPUTE_REFUSALS_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { MachinePoolResolveResultV1Schema, type MachinePoolMemberInputV1 } from '@happier-dev/protocol/machines/pools/v1';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerMachinePresetRoutes } from '@/app/api/routes/machines/managed/registerMachinePresetRoutes';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

const homeId = `srv_${'c'.repeat(32)}`;

/** Real routes and storage. Socket.IO presence and the provider that answers a requested computer are the boundaries. */
describe('a Machine Pool that starts computers from a saved setup', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    const online = new Set<string>();
    let owner: string;
    let other: string;
    let ownMachineId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pool-presets-', initAuth: true, initEncrypt: true,
            env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId,
                HAPPIER_PUBLIC_SERVER_URL: 'https://pool.home.test', HAPPIER_CANONICAL_SERVER_URL: 'https://pool.home.test' } });
        app = createAuthenticatedTestApp();
        registerMachinePresetRoutes(app);
        registerManagedMachineRoutes(app);
        registerMachinePoolRoutes(app, { io: { in: () => ({ fetchSockets: async () => [...online].map(machineId =>
            ({ data: { clientType: 'machine-scoped', userId: owner, machineId } })) }) } });
        await app.ready();
    }, 120_000);
    afterAll(async () => { await app?.close(); await harness?.close(); });

    beforeEach(async () => {
        online.clear();
        owner = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        other = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        ownMachineId = (await db.machine.create({ data: { id: randomUUID(), accountId: owner, metadata: '{}' } })).id;
    });

    const post = async (path: string, payload: object, userId = owner, accept?: string) => {
        const reply = await app.inject({ method: 'POST', url: path, headers: { 'x-test-user-id': userId, 'x-happier-account-stored-content-protocol': '4', ...(accept ? { accept } : {}) }, payload });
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
            active: power === 'running', installationPublicKey: new Uint8Array(tweetnacl.sign.keyPair().publicKey),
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
    };
    const presetMember = (presetId: string, extra: object = {}) =>
        ({ presetId, priorityTier: 0, enabled: true, sessionsPerMachine: 2, maximumMachines: 1, ...extra });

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

    it('gives a busy own computer way to an existing lower-tier member with room', async () => {
        const presetId = await savePreset();
        const { poolId } = await savePool([{ machineId: ownMachineId, priorityTier: 0, enabled: true },
            presetMember(presetId, { priorityTier: 1, sessionsPerMachine: 1, maximumMachines: 2 })]);
        const first = await resolve(poolId);
        if (first.kind !== 'start_preset') throw new Error('Expected the first computer');
        const managedId = (await start(poolId, first.preset)).body.machine.id;
        const computer = await enroll(managedId);
        online.add(ownMachineId);
        const hint = { busyMachineIds: [ownMachineId] };

        expect(await resolve(poolId)).toMatchObject({ kind: 'resolved', machineId: ownMachineId });
        expect(await resolve(poolId, hint)).toMatchObject({ kind: 'resolved', machineId: computer.id, priorityTier: 1 });
        expect(await resolve(poolId, { busyMachineIds: [ownMachineId, computer.id] })).toMatchObject({ kind: 'resolved', machineId: ownMachineId });

        online.delete(computer.id);
        await db.managedMachine.update({ where: { id: managedId }, data: { desired: 'stop',
            observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: 'provider-key' } } });
        expect(await resolve(poolId, hint)).toMatchObject({ kind: 'resolved', machineId: computer.id, priorityTier: 1 });

        await runSession(computer);
        expect(await resolve(poolId, hint)).toMatchObject({ kind: 'resolved', machineId: ownMachineId });
        expect(await db.managedMachine.count({ where: { machinePoolId: poolId } })).toBe(1);
    });

    it('passes over a setup nothing can start now and takes the next one', async () => {
        const manager = async (accountId: string) => await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}', active: true,
            installationId: randomUUID(), installationPublicKey: new Uint8Array(tweetnacl.sign.keyPair().publicKey) } });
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
