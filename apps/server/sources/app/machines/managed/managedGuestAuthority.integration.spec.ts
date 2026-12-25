import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Server, type Socket } from 'socket.io';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createFakeSocket, createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { observeMachineAliveFromSocket } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { resolveEffectiveMachineRoleInTx, resolveMachineAdmissionInTx, resolveMachineTargetAdmissionsInTx, removeMachineAccessGrantInTx, resolveCurrentMachineRecipientAccountIdsInTx,
    resolveMachinePrincipalAccessForMachinesInTx, listMachineAccessGrantsInTx } from '@/app/machines/machineAccess';
import { createManagedPolicyCensusProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { registerManagedMachineRoutes } from './managedRoutes';
import { transitionSessionArchiveStateInTx } from '@/app/session/archive/transitionSessionArchiveStateInTx';
import { validateManagedCreationBirthInTx } from './managedCreationBirth';
import { readManagedMachinePolicyPublicationAudienceInTx, storeOpaquePresetLaunch } from './managedRows';
import { publishManagedGuestActivityAvailable } from './managedGuestActivity';
import { ManagedListOutputV1Schema, ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCreatorFixture } from './managedCreatorAccess.testkit';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { readMachineRecipientCensusInTx, commitMachineRecipientKeyEnvelopesInTx, readAccessibleMachineOpeningsInTx, resolveMachineAccessInTx } from '@/app/machines/machineAccess';
import { setTeamMembershipStatusInTx } from '@/app/teams/memberships/membershipService';
import { createProtectedRawSessionTargetGuard } from '@/app/api/socket/rpc/protectedRawSessionTargetGuard';
import { forwardRpcCall } from '@/app/api/socket/rpc/forwardRpcCall';
import { buildRpcMethodRoom } from '@/app/api/socket/rpc/rpcMethodRoom';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';

describe('managed guest grants and controller Manage', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-guest-authority-', initAuth: false,
            initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}` } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('lets a Team creator without Manage recover and cancel only their own unclaimed pre-warm', async () => {
        const { homeId, creator, stranger, controller, row, create } = await createCreatorFixture();
        const team = await db.team.create({ data: { name: 'Delegated preset requesters' } });
        for (const actor of [creator, stranger]) {
            await db.teamMembership.create({ data: { teamId: team.id, accountId: actor.id, role: 'member', status: 'active' } });
            expect(await inTx(tx => resolveEffectiveMachineRoleInTx(tx, {
                actorAccountId: actor.id, machineId: controller.id,
            }))).toBeNull();
        }
        const app = createAuthenticatedTestApp();
        app.addHook('preHandler', async request => { request.authTokenLegacy = false; });
        registerManagedMachineRoutes(app);
        const read = (actorAccountId: string, target: { creationRequestId: string } | { managedId: string }) =>
            app.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.get'),
                headers: { 'x-test-user-id': actorAccountId }, payload: { homeId, ...target } });
        const cancel = (managedId: string, expectedIntentRevision: number) =>
            app.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.cancel'),
                headers: { 'x-test-user-id': creator.id }, payload: { homeId, managedId, expectedIntentRevision } });
        try {
            expect((await read(creator.id, { managedId: row.id })).statusCode).toBe(200);
            const target = { creationRequestId: row.admittedActionRequestId };
            const foreign = await read(stranger.id, target);
            expect(foreign.statusCode).toBe(404);
            expect(foreign.json()).toMatchObject({ code: 'managed_not_found' });
            const recovered = await read(creator.id, target);
            expect(recovered.statusCode, recovered.body).toBe(200);
            const machine = unwrapManagedMachineReadV1(ManagedMachineActionOutputSchemasV1['machines.managed.get'].parse(recovered.json()));
            expect(machine).toMatchObject({ id: row.id, enrollmentAccountId: creator.id, creationState: 'active' });
            const canceled = await cancel(machine.id, machine.intentRevision);
            expect(canceled.statusCode, canceled.body).toBe(200);
            expect(ManagedMachineActionOutputSchemasV1['machines.managed.cancel'].parse(canceled.json()))
                .toMatchObject({ machine: { id: row.id, creationState: 'canceled', allocation: 'confirmed-absent' } });

            const enrolled = await create(creator.id);
            const guest = await db.machine.create({ data: { id: randomUUID(), accountId: creator.id, metadata: '{}' } });
            await db.managedMachine.update({ where: { id: enrolled.id }, data: { enrolledMachineId: guest.id } });
            const refused = await cancel(enrolled.id, enrolled.intentRevision);
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toMatchObject({ code: 'intent_changed' });
        } finally { await app.close(); }
    });

    it('projects requester-specific target access from Home grants and the active committed birth', async () => {
        const { homeId, custodian, creator, stranger, controller, row, launch } = await createCreatorFixture();
        const presetContent = { content: { t: 'plain' as const, v: { v: 1 as const, name: 'Target preset', launch,
            nativeResult: { kind: 'bound' as const, resource: {
                contributionRef: launch.provider, schemaVersion: launch.schemaVersion, value: {},
            } } } }, recipients: [] };
        const stored = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', ...presetContent });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: custodian.id, name: '', launch: stored } });
        await db.managedMachine.update({ where: { id: row.id }, data: {
            allocation: 'bound', presetId: preset.id, presetRevision: 1, launch: stored,
        } });
        const keys = tweetnacl.sign.keyPair();
        await db.machine.update({ where: { id: controller.id }, data: { installationPublicKey: Buffer.from(keys.publicKey) } });
        const placement = { machineId: controller.id, installationId: controller.installationId! };
        const app = createAuthenticatedTestApp();
        registerManagedMachineRoutes(app);
        try {
            const read = (target?: { requesterAccountId: string; committedSessionId?: string }, includePresetContent = true) => app.inject({
                method: 'POST', url: '/v1/machines/managed/controller/policies', headers: { 'x-test-user-id': custodian.id }, payload: {
                    homeId, controller: placement, managedId: row.id,
                    proof: createManagedPolicyCensusProofV1({ homeId, controller: placement,
                        custodianAccountId: custodian.id, privateKey: keys.secretKey }),
                    ...(target ? { target: { ...target, ...(includePresetContent ? { includePresetContent: true } : {}) } } : {}),
                },
            });
            const control = await read();
            expect(control.statusCode, control.body).toBe(200);
            expect(control.json().machines).toMatchObject([{ id: row.id }]);
            expect(control.json()).not.toHaveProperty('targetPresetContent');
            const ownerRead = await read({ requesterAccountId: custodian.id });
            expect(ownerRead.statusCode, ownerRead.body).toBe(200);
            expect(ownerRead.json()).toMatchObject({ targetAdmitted: true, targetPresetContent: presetContent });

            const guest = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id, installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: 'target-guest', platform: 'linux' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), } });
            const team = await db.team.create({ data: { name: 'Target admission' }, select: { id: true } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: stranger.id, role: 'member', status: 'active' } });
            await db.machineGrant.create({ data: { principalKind: 'team', teamId: team.id, machineId: guest.id,
                accessLevel: 'view', createdByAccountId: custodian.id } });
            await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: guest.id } });
            const teamRead = await read({ requesterAccountId: stranger.id });
            expect(teamRead.statusCode, teamRead.body).toBe(200);
            expect(teamRead.json()).toMatchObject({ targetAdmitted: true, targetPresetContent: presetContent });
            expect((await read({ requesterAccountId: stranger.id }, false)).json()).not.toHaveProperty('targetPresetContent');
            await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() }, select: { id: true } });
            const revoked = await read({ requesterAccountId: stranger.id });
            expect(revoked.json().targetAdmitted).toBe(false);
            expect(revoked.json()).not.toHaveProperty('targetPresetContent');

            const session = await db.session.create({ data: { accountId: creator.id, tag: randomUUID(), metadata: '{}', managedCreationId: row.id } });
            const use = { requesterAccountId: creator.id, committedSessionId: session.id };
            await db.managedMachine.update({ where: { id: row.id }, data: {
                admittedInput: { enrollmentAccountId: creator.id, acquisitionMode: 'resource-bound' },
            } });
            const beforeEnd = await read(use);
            expect(beforeEnd.json()).toMatchObject({ targetAdmitted: true, targetPresetContent: presetContent });
            const foreign = await read({ ...use, committedSessionId: randomUUID() });
            expect(foreign.json().targetAdmitted).toBe(false);
            expect(foreign.json()).not.toHaveProperty('targetPresetContent');
            await inTx(tx => transitionSessionArchiveStateInTx({
                tx, sessionId: session.id, wasArchived: false, archivedAt: new Date(),
            }));
            expect(await db.accountChange.findMany({ where: { entityId: row.id, accountId: custodian.id },
                select: { hint: true } })).toContainEqual({ hint: { managedMachinePolicy: true, machineId: controller.id } });
            const ended = await read(use);
            expect(ended.json().targetAdmitted).toBe(false);
            expect(ended.json()).not.toHaveProperty('targetPresetContent');
            expect(ended.json().machines).toMatchObject([{ id: row.id }]);

            await inTx(tx => transitionSessionArchiveStateInTx({
                tx, sessionId: session.id, wasArchived: true, archivedAt: null,
            }));
            const reopened = await read(use);
            expect(reopened.json()).toMatchObject({
                targetAdmitted: true, targetPresetContent: presetContent, machines: [{ id: row.id }],
            });
            expect((await read({ ...use, requesterAccountId: stranger.id })).json().targetAdmitted).toBe(false);
        } finally { await app.close(); }
    });

    it('wakes the controller policy even when the same beat cannot read its work summary audience', async () => {
        const { custodian, stranger, create } = await createCreatorFixture();
        const row = await create(custodian.id);
        const installationId = randomUUID();
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            installationId, metadata: '{}', active: true, lastActiveAt: new Date() } });
        await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: guest.id } });
        const publication = { accountId: custodian.id, machineId: guest.id, installationId };
        const changes = () => db.accountChange.findMany({ where: { entityId: row.id }, select: { accountId: true } });
        await publishManagedGuestActivityAvailable({ ...publication, accountId: stranger.id });
        expect(await changes()).toEqual([]);
        const socket = createFakeSocket({ id: guest.id, data: { clientType: 'machine-scoped', machineId: guest.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installationId } });
        const failure = new Error('Work summary audience read unavailable');
        let failedAudienceReads = 0;
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.transactionId === undefined && request.action === 'queryRaw'
                && JSON.stringify(request.args).includes('LEFT JOIN audience r')) {
                failedAudienceReads++;
                throw failure;
            }
        } });
        try {
            await expect(observeMachineAliveFromSocket({ userId: custodian.id, socket: socket as unknown as Socket,
                machineId: guest.id, timestamp: Date.now(), continuingBeat: true, workSummaryChanged: true,
                managedActivityChanged: true })).rejects.toBe(failure);
            expect(failedAudienceReads).toBe(1);
            expect(await changes()).toEqual([{ accountId: custodian.id }]);
        } finally { stopObserving(); }
    });

    it('keeps controller Use separate, inherits Manage, and retains independent guest grants after controller revocation', async () => {
        const { homeId, custodian, creator, stranger, controller, row } = await createCreatorFixture();
        await db.machine.update({ where: { id: controller.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: creator.id,
            installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: guest.id } });
        const grant = (machineId: string, actorAccountId: string, level: 'view' | 'admin') => inTx(tx => setEligibleMachineAccessGrantInTx(tx,
            { actorAccountId, machineId, principal: { kind: 'account', accountId: stranger.id }, level }));
        const role = (actorAccountId = stranger.id) => inTx(tx => resolveEffectiveMachineRoleInTx(tx, { actorAccountId, machineId: guest.id }));
        const admission = (rpcMethod: string, requiredRole: 'use' | 'manage' = 'use') => inTx(tx => resolveMachineAdmissionInTx(tx,
            { actorAccountId: stranger.id, machineId: guest.id, rpcMethod, requiredRole }));
        const session = await db.session.create({ data: { accountId: stranger.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        // A retained exact Session tuple does not confer a fresh Machine grant.
        await db.accessKey.create({ data: { accountId: stranger.id, machineId: guest.id, sessionId: session.id, data: 'opaque' } });
        const emitWithAck = vi.fn(async (_event: string, _request: unknown) => 'session-attachment');
        const receiver = { id: randomUUID(), connected: true, data: { clientType: 'session-scoped', userId: stranger.id,
            sessionScopedBinding: { sessionId: session.id, machineId: guest.id, proof: 'machine-access-key' } },
            timeout: () => ({ emitWithAck }) };
        const io = new Server();
        io.sockets.sockets.set(receiver.id, receiver as unknown as Socket);
        const sessionTransfer = () => {
            const method = `${session.id}:${RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT}`;
            const transferRouting = { method: RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, sessionId: session.id,
                t: 'session_attachment_download_v1' as const };
            const guard = createProtectedRawSessionTargetGuard({ method, actorAccountId: stranger.id, targetUserId: stranger.id,
                callerSocket: { data: { clientType: 'user-scoped' } }, callerAuthority: 'present_user', knownSessionSource: false, transferRouting });
            if (!guard) throw new Error('Expected protected Session transfer');
            io.sockets.adapter.rooms.set(buildRpcMethodRoom({ userId: stranger.id, method }), new Set([receiver.id]));
            return forwardRpcCall({ io, targetUserId: stranger.id, method, callerSocketId: 'browser', callParams: 'sealed-input', transferRouting, ...guard });
        };
        const app = createAuthenticatedTestApp();
        app.decorate('machineDaemonPresence', createSocketRoomDiscoveryHarness(async () => []));
        machinesRoutes(app);
        await app.ready();
        const get = (url: string) => app.inject({ method: 'GET', url, headers: { 'x-test-user-id': stranger.id, ...currentAccountStoredContentCompatibilityHeaders } });
        const managed = (action: 'machines.managed.list' | 'machines.managed.get', input: object) => app.inject({ method: 'POST',
            url: managedMachineActionEndpointPathV1(action), headers: { 'x-test-user-id': stranger.id }, payload: input });
        const managedIds = async () => ManagedListOutputV1Schema.parse((await managed('machines.managed.list', { homeId })).json())
            .machines.map(machine => unwrapManagedMachineReadV1(machine).id);
        try {
            expect(await grant(controller.id, custodian.id, 'view')).toMatchObject({ kind: 'saved' });
            expect(await inTx(tx => resolveCurrentMachineRecipientAccountIdsInTx(tx, guest.id))).not.toContain(stranger.id);
            expect((await inTx(tx => readManagedMachinePolicyPublicationAudienceInTx(tx, { ...row, enrolledMachineId: guest.id }))).resourceAccountIds).not.toContain(stranger.id);
            expect(await db.accountChange.count({ where: { accountId: stranger.id, entityId: guest.id } })).toBe(0);
            expect(await managedIds()).toEqual([]);
            expect((await managed('machines.managed.get', { homeId, managedId: row.id })).statusCode).toBe(403);
            expect((await get(`/v1/machines/${guest.id}`)).statusCode).toBe(404);
            expect(await role()).toBeNull();
            expect(await admission(RPC_METHODS.MACHINES_SERVICE_LIST)).toMatchObject({ kind: 'denied', code: 'access_denied' });
            expect(await sessionTransfer()).toMatchObject({ ok: false });
            expect(emitWithAck).not.toHaveBeenCalled();

            expect(await grant(controller.id, custodian.id, 'admin')).toMatchObject({ kind: 'saved' });
            expect(await role()).toBe('manage');
            expect(await role(custodian.id)).toBe('manage');
            expect(await inTx(tx => resolveCurrentMachineRecipientAccountIdsInTx(tx, guest.id))).toEqual(expect.arrayContaining([creator.id, custodian.id, stranger.id]));
            expect((await inTx(tx => readManagedMachinePolicyPublicationAudienceInTx(tx, { ...row, enrolledMachineId: guest.id }))).resourceAccountIds).toContain(stranger.id);
            expect(await db.accountChange.count({ where: { accountId: stranger.id, entityId: guest.id } })).toBeGreaterThan(0);
            expect(await managedIds()).toEqual([row.id]);
            expect((await managed('machines.managed.get', { homeId, managedId: row.id })).statusCode).toBe(200);
            expect((await get(`/v1/machines/${guest.id}`)).statusCode).toBe(200);
            expect((await get('/v1/machines')).json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: guest.id })]));
            expect(await admission(RPC_METHODS.MACHINES_SERVICE_LIST)).toMatchObject({ kind: 'admitted', role: 'manage' });
            expect(await sessionTransfer()).toMatchObject({ ok: true, result: 'session-attachment' });
            expect(emitWithAck.mock.lastCall?.[1]).toMatchObject({ machineAdmission: { machineId: guest.id, role: 'manage' } });

            expect(await grant(guest.id, creator.id, 'view')).toMatchObject({ kind: 'saved' });
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: controller.id,
                principal: { kind: 'account', accountId: stranger.id } }))).toMatchObject({ kind: 'removed' });
            expect(await role()).toBe('use');
            expect(await managedIds()).toEqual([row.id]);
            expect((await managed('machines.managed.get', { homeId, managedId: row.id })).statusCode).toBe(200);
            expect(await admission(RPC_METHODS.MACHINES_SERVICE_LIST)).toMatchObject({ kind: 'admitted', role: 'use' });
            expect(await admission(RPC_METHODS.MACHINES_SERVICE_WATCH, 'manage')).toMatchObject({ kind: 'denied', code: 'access_denied' });
            expect(await sessionTransfer()).toMatchObject({ ok: true, result: 'session-attachment' });
        } finally { await app.close(); }
    });

    it('withdraws inherited Team/group Manage at membership loss while preserving a direct guest Use grant', async () => {
        const { custodian, creator, stranger, controller, row } = await createCreatorFixture();
        await db.machine.update({ where: { id: controller.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: creator.id,
            installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: guest.id } });
        const team = await db.team.create({ data: { name: 'Controller sharing' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'member' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: stranger.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Managers') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: member.id, nativeContribution: true } });
        const role = () => inTx(tx => resolveEffectiveMachineRoleInTx(tx, { actorAccountId: stranger.id, machineId: guest.id }));
        const audience = () => inTx(tx => resolveCurrentMachineRecipientAccountIdsInTx(tx, guest.id));
        const grantTeam = (level: 'view' | 'admin') => inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id, machineId: controller.id, principal: { kind: 'team', teamId: team.id }, level }));
        expect(await grantTeam('view')).toMatchObject({ kind: 'saved' });
        expect(await role()).toBeNull();
        expect(await audience()).not.toContain(stranger.id);
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: controller.id,
            principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        expect(await role()).toBe('manage');
        expect(await audience()).toContain(stranger.id);
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: creator.id, machineId: guest.id,
            principal: { kind: 'account', accountId: stranger.id }, level: 'view' }));
        const changes = async () => (await db.accountChange.findFirst({ where: { accountId: stranger.id, entityId: guest.id },
            orderBy: { cursor: 'desc' }, select: { cursor: true } }))?.cursor ?? 0;
        const before = await changes();
        await inTx(tx => setTeamMembershipStatusInTx(tx, { teamId: team.id, membershipId: member.id, accountId: stranger.id, status: 'suspended' }));
        expect(await role()).toBe('use');
        expect(await audience()).toContain(stranger.id);
        expect(await changes()).toBeGreaterThan(before);
        await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: creator.id, machineId: guest.id,
            principal: { kind: 'account', accountId: stranger.id } }));
        expect(await role()).toBeNull();
        expect(await audience()).not.toContain(stranger.id);
        await grantTeam('admin');
        await inTx(tx => setTeamMembershipStatusInTx(tx, { teamId: team.id, membershipId: member.id, accountId: stranger.id, status: 'active' }));
        expect(await role()).toBe('manage');
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        expect(await role()).toBeNull();
        expect(await audience()).not.toContain(stranger.id);
    });

    it.each(['full', 'restricted'] as const)('keeps controller Manage off a foreign encrypted %s guest and admits the guest creator', async accessClass => {
        const { homeId, custodian, creator, stranger, controller, row, launch } = await createCreatorFixture();
        const ownerKeys = tweetnacl.box.keyPair();
        await createRotatedE2eeAccount({ existingAccountId: stranger.id });
        await db.account.update({ where: { id: creator.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(ownerKeys.publicKey) } });
        await db.machine.update({ where: { id: controller.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const key = tweetnacl.randomBytes(32);
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: creator.id,
            installationId: randomUUID(), accessClass, metadata: 'opaque-guest-content',
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes }) } });
        await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: guest.id, allocation: 'bound',
            resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: randomUUID() } } } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId: controller.id, principal: { kind: 'account', accountId: stranger.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        const access = () => inTx(tx => resolveMachineAccessInTx(tx, { actorAccountId: stranger.id, machineId: guest.id }));
        // Queued work asks for several targets at once and has to get the answer a single request gets.
        const queuedWork = () => inTx(tx => resolveMachineTargetAdmissionsInTx(tx, [
            { actorAccountId: creator.id, machineId: guest.id },
            { actorAccountId: stranger.id, machineId: guest.id },
        ]));
        expect(controller.accountId).not.toBe(creator.id);
        const birth = { homeId, managedId: row.id, controller: { machineId: controller.id, installationId: controller.installationId! } };
        expect(await inTx(tx => validateManagedCreationBirthInTx(tx, {
            accountId: creator.id, birth, executionMachineId: guest.id,
        }))).toMatchObject({ id: row.id, enrolledMachineId: guest.id });
        expect(await inTx(tx => resolveMachineAdmissionInTx(tx, { actorAccountId: creator.id, machineId: guest.id })))
            .toMatchObject({ kind: 'admitted', role: 'manage', actorAccountId: creator.id, custodianAccountId: creator.id });
        expect(await inTx(tx => resolveEffectiveMachineRoleInTx(tx, { actorAccountId: stranger.id, machineId: controller.id })))
            .toBe('manage');
        expect(await access()).toMatchObject({ accessState: 'refused', reason: 'machine_owner_share_required', canPrepareKeys: false });
        expect(await inTx(tx => resolveMachineAdmissionInTx(tx, { actorAccountId: stranger.id, machineId: guest.id })))
            .toMatchObject({ kind: 'denied', code: 'machine_owner_share_required' });
        expect(await queuedWork()).toMatchObject([{ kind: 'admitted' }, { kind: 'denied', code: 'machine_owner_share_required' }]);
        const readCensus = () => inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: creator.id, machineId: guest.id }));
        expect(await readCensus()).toMatchObject({ recipients: [] });
        const ownerOpening = await inTx(tx => readAccessibleMachineOpeningsInTx(tx, {
            actorAccountId: creator.id, machineIds: [guest.id], includeRecipientWork: 'owned', contentProjection: 'accessOnly',
        }));
        expect(ownerOpening.get(guest.id)?.recipientWorkPending).toBe(false);

        const principal = { kind: 'account', accountId: stranger.id } as const;
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: creator.id,
            machineId: guest.id, principal, level: 'view' }))).toMatchObject({ kind: 'saved', readiness: 'key_pending', canPrepareKeys: true });
        expect(await access()).toMatchObject({ role: 'use', accessState: 'key_pending' });
        const census = await readCensus();
        if ('kind' in census) throw new Error(census.code);
        const offered = census.recipients.find(recipient => recipient.recipientAccountId === stranger.id);
        const recipient = offered && await resolveVerifiedResourceRecipientV1({ ...offered, homeId, accountId: stranger.id });
        if (!recipient) throw new Error('Expected the signed current guest recipient');
        const tuple = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey: key,
            recipient: { kind: 'other', recipient }, randomBytes: tweetnacl.randomBytes });
        const commit = { actorAccountId: creator.id, machineId: guest.id,
            expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!, expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!,
            expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
            recipientKeyEnvelopes: [tuple] };
        expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, commit))).toMatchObject({ appliedRecipientAccountIds: [stranger.id] });
        expect(await access()).toMatchObject({ role: 'use', accessState: 'ready' });
        expect(await queuedWork()).toMatchObject([{ kind: 'admitted', role: 'manage' }, { kind: 'admitted', role: 'use' }]);
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: creator.id,
            machineId: guest.id, principal, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        expect(await inTx(tx => listMachineAccessGrantsInTx(tx, { actorAccountId: stranger.id, machineId: guest.id })))
            .toMatchObject({ canManage: true });
        // The controller's Manage alone shares nothing: only a direct Manage grant on this computer does.
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId: guest.id, principal, level: 'view' }))).toMatchObject({ kind: 'refused', code: 'access_denied' });
        await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: creator.id, machineId: guest.id, principal }));
        expect(await access()).toMatchObject({ accessState: 'refused', reason: 'machine_owner_share_required' });
        expect(await queuedWork()).toMatchObject([{ kind: 'admitted' }, { kind: 'denied', code: 'machine_owner_share_required' }]);
        expect(await readCensus()).toMatchObject({ recipients: [] });
        expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, commit))).toMatchObject({ kind: 'refused', code: 'access_denied' });
        expect(await db.machineKeyEnvelope.count({ where: { machineId: guest.id, recipientAccountId: custodian.id } })).toBe(0);
    });

    it('propagates only seeded Manage through nested controllers and never manufactures it in a cycle', async () => {
        const { custodian, stranger, controller, create } = await createCreatorFixture();
        const createMachine = () => db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'nested', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        await db.machine.update({ where: { id: controller.id }, data: {
            metadata: encodePlainMachineStoredContent({ host: 'root', platform: 'linux' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const first = await createMachine();
        const second = await createMachine();
        const firstManaged = await create();
        const secondManaged = await create();
        await db.managedMachine.update({ where: { id: firstManaged.id }, data: { enrolledMachineId: first.id } });
        await db.managedMachine.update({ where: { id: secondManaged.id }, data: { enrolledMachineId: second.id,
            controllerMachineId: first.id, controllerInstallationId: first.installationId } });
        const role = (machineId: string) => inTx(tx => resolveEffectiveMachineRoleInTx(tx, { actorAccountId: stranger.id, machineId }));
        const grant = (machineId: string, level: 'view' | 'admin') => inTx(tx => setEligibleMachineAccessGrantInTx(tx,
            { actorAccountId: custodian.id, machineId, principal: { kind: 'account', accountId: stranger.id }, level }));
        expect(await grant(controller.id, 'view')).toMatchObject({ kind: 'saved' });
        expect(await role(first.id)).toBeNull();
        expect(await role(second.id)).toBeNull();
        expect(await grant(controller.id, 'admin')).toMatchObject({ kind: 'saved' });
        expect(await role(second.id)).toBe('manage');
        expect(await inTx(tx => resolveCurrentMachineRecipientAccountIdsInTx(tx, second.id))).toContain(stranger.id);

        await db.managedMachine.update({ where: { id: firstManaged.id }, data: {
            controllerMachineId: second.id, controllerInstallationId: second.installationId,
        } });
        expect(await role(first.id)).toBeNull();
        expect(await role(second.id)).toBeNull();
        expect(await inTx(tx => resolveCurrentMachineRecipientAccountIdsInTx(tx, second.id))).not.toContain(stranger.id);
        expect(await grant(first.id, 'view')).toMatchObject({ kind: 'saved' });
        expect(await role(first.id)).toBe('use');
        expect(await role(second.id)).toBeNull();
        expect(await grant(first.id, 'admin')).toMatchObject({ kind: 'saved' });
        expect(await role(second.id)).toBe('manage');

        // Team pools consume the Team's grant, never a member's personal Manage.
        const team = await db.team.create({ data: { name: 'Managed guest pool' } });
        const teamRole = async () => (await inTx(tx => resolveMachinePrincipalAccessForMachinesInTx(tx, {
            machineIds: [first.id, second.id], principal: { kind: 'team', teamId: team.id },
        }))).get(second.id);
        expect(await teamRole()).toBeNull();
        await db.machineGrant.create({ data: { principalKind: 'team', machineId: first.id, teamId: team.id,
            createdByAccountId: custodian.id, accessLevel: 'view' } });
        expect(await teamRole()).toBeNull();
        await db.machineGrant.update({ where: { principalKind: 'team', machineId_teamId: { machineId: first.id, teamId: team.id } },
            data: { accessLevel: 'admin' } });
        expect(await teamRole()).toBe('manage');
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        expect(await teamRole()).toBeNull();
    });
});
