import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createManagedPolicyCensusProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { randomUUID } from 'node:crypto';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { signPluginInstallationPublisherHeader } from '../../../../../cli/src/plugins/installations/publisherProof';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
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
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-guest-authority-', initAuth: true,
            initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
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

    it('uses the claimed requester for signed Run Sandbox acquisition and preserves the Home refusal', async () => {
        const { homeId, creator, custodian, stranger, controller } = await createCreatorFixture();
        const keys = installationKeyPairFixture();
        await db.machine.update({ where: { id: controller.id }, data: { installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        const identity = { version: 1 as const, createdAt: Date.now(), installationId: controller.installationId!, privateKey: Buffer.from(keys.secretKey).toString('base64url'),
            publicKey: Buffer.from(keys.publicKey).toString('base64url') };
        const run = await db.automationRun.create({ data: {
            accountId: creator.id, originKind: 'direct', causeKind: null, state: 'running',
            scheduledAt: new Date(), dueAt: new Date(), claimedByMachineId: controller.id,
            leaseExpiresAt: new Date(Date.now() + 60_000),
            workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending',
            assignments: { create: { machineId: controller.id, admittedMachineInstallationId: identity.installationId } },
        } });
        const path = '/v1/machines/managed/controller/admit';
        const body = { input: { selection: { kind: 'preset', homeId, id: randomUUID(), revision: 1 },
            controller: { machineId: controller.id, installationId: identity.installationId },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            requestId: run.id, requestEnvelopeDigest: 'a'.repeat(43), acquisitionMode: 'resource-bound', continuationPresent: false };
        const app = createAuthenticatedTestApp();
        registerManagedMachineRoutes(app);
        try {
            const admit = (requester: string) => app.inject({ method: 'POST', url: path, payload: body, headers: {
                'x-test-user-id': requester,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signPluginInstallationPublisherHeader({
                    identity, machineId: controller.id, path, body,
                }),
            } });
            expect(creator.id).not.toBe(custodian.id);
            expect((await admit(stranger.id)).json()).toMatchObject({ code: 'permission_denied' });
            const refused = await admit(creator.id);
            expect(refused.json(), refused.body).toMatchObject({ code: 'preset_not_found' });
            expect(await db.automationRun.findUnique({ where: { id: run.id }, select: { managedCreationId: true } }))
                .toEqual({ managedCreationId: null });
        } finally { await app.close(); }
    });

    it.each(['keep', 'delete', 'refused'] as const)('links a worker-made Sandbox before provisioning and settles its Run (%s)', async outcome => {
        if (outcome === 'keep') {
            vi.stubGlobal('__HAPPIER_GUEST_CLI_CHANNEL__', 'alpha');
            onTestFinished(() => { vi.unstubAllGlobals(); });
        }
        const { homeId, creator, custodian, controller } = await createCreatorFixture();
        const keys = installationKeyPairFixture();
        await db.machine.update({ where: { id: controller.id }, data: { installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        const identity = { version: 1 as const, createdAt: Date.now(), installationId: controller.installationId!,
            privateKey: Buffer.from(keys.secretKey).toString('base64url'), publicKey: Buffer.from(keys.secretKey.slice(32)).toString('base64url') };
        const target = { machineId: controller.id, installationId: identity.installationId };
        const run = await db.automationRun.create({ data: {
            accountId: creator.id, originKind: 'direct', causeKind: null, state: 'running',
            scheduledAt: new Date(), dueAt: new Date(), claimedByMachineId: controller.id,
            leaseExpiresAt: new Date(Date.now() + 60_000),
            workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending',
            assignments: { create: { machineId: controller.id, admittedMachineInstallationId: identity.installationId } },
        } });
        const { fixture } = await import('../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit');
        const { installAxiosFastifyAdapter } = await import('../../../../../cli/src/testkit/http/axiosAdapter');
        const { createManagedMachineAcquisitionDriver } = await import('../../../../../cli/src/machines/managed/acquire');
        const { createReleaseLessDeclarationV1 } = await import('@/app/plugins/availability/currentDeclaration');
        const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
        const { auth } = await import('@/app/auth/auth');
        const { cancelWorkflowRun } = await import('@/app/workflows/workflowRunService');
        const { projectManagedMachine } = await import('./managedRows');
        const { accountRoutes } = await import('@/app/api/routes/account/accountRoutes');
        const { createManagedProviderOperationAuthority } = await import('../../../../../cli/src/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority');
        const { createConnectedAccountPurposeBindingOwner } = await import('../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner');
        const { createConnectedAccountRequestAuthSubjectRegistry } = await import('../../../../../cli/src/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry');
        const { tmpdir } = await import('node:os');
        const provisioned: string[] = [];
        const resource = { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} };
        const native = fixture({ privateNative: true, nativeCommandArgs: [], credentialPurposes: [],
            sessionPlacement: { kind: 'controller-local' }, supportedIntents: ['start', 'stop', 'delete'],
            nativeRoleResults: { acquire: outcome === 'refused' ? { kind: 'rejected', code: 'provider_unavailable' } : { kind: 'bound', resource },
                bootstrap: { kind: 'native', transport: { contributionRef: resource.contributionRef, schemaVersion: resource.schemaVersion } },
                inspect: { availability: 'present', power: 'running', storage: 'retained', observedAt: 10 } },
            onNativeRole: async role => {
                if (role !== 'acquire') return;
                const linked = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                expect(linked.managedCreationId).toBeTruthy();
                const row = await db.managedMachine.findUniqueOrThrow({ where: { id: linked.managedCreationId! } });
                expect(row).toMatchObject({ custodianAccountId: custodian.id, admittedInput: { enrollmentAccountId: creator.id },
                    allocation: 'may-exist', enrolledMachineId: null });
                provisioned.push(row.id);
            },
        });
        const manifest = PluginManifestV2Schema.parse(native.manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: custodian.id, pluginId: manifest.id,
            enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: custodian.id, serverIdentityId: homeId,
            machineId: controller.id, materializationId: randomUUID(), pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const launch = { provider: resource.contributionRef, schemaVersion: 1, name: 'Workflow Sandbox', choices: {} };
        const stored = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: launch.name, launch } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId, custodianAccountId: custodian.id, name: '', launch: stored } });
        const signIn = { signIn: { none: 'readiness' as const }, kind: 'account' as const, authority: 'present_user' as const };
        const token = await auth.createToken(custodian.id, undefined, signIn);
        const requesterToken = await auth.createToken(creator.id, undefined, signIn);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app as Parameters<typeof machinesRoutes>[0]);
        accountRoutes(app as Parameters<typeof accountRoutes>[0]);
        const serverUrl = 'https://workflow-sandbox.test';
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverUrl });
        const noCredential = async (): Promise<never> => { throw new Error('Unexpected credential request'); };
        const { resolveHomeTargetFromDescriptor } = await import('@happier-dev/cli-common/homeTarget');
        const createDriver = () => createManagedMachineAcquisitionDriver({ token, credentials: { token, encryption: null },
            serverUrl, homeId, homeTarget: resolveHomeTargetFromDescriptor({ descriptor: {
                v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
                endpoints: [{ kind: 'https', url: serverUrl }],
            }, authority: 'current_connection' }), controller: target, runtimeRegistry: native.runtimeRegistry, installationIdentity: identity,
            externalActionMachineRequestPrivateKey: keys.secretKey,
            managedProviderOperationAuthority: createManagedProviderOperationAuthority({
                materializationBaseDir: tmpdir(),
                purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                    store: { read: async () => ({ v: 1, bindings: [] }), update: noCredential, subscribe: () => ({ dispose() {} }) },
                    selectTarget: noCredential, resolveTarget: noCredential, materializeAccount: noCredential,
                    projectTargetAccounts: noCredential, assertTargetAccountMaterializable: noCredential,
                }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
                createRedactionLease: () => ({ add() {}, close() {} }),
            }) });
        const options = { requestId: run.id, workflowRequesterToken: requesterToken, acquisitionMode: 'resource-bound' as const };
        const start = () => createDriver().executeNow('machines.managed.acquire', {
            selection: { kind: 'preset', homeId, id: preset.id, revision: preset.revision }, controller: target,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            ...(outcome === 'delete' ? { creationScopeRetention: { effect: 'delete' } } : {}),
        }, options);
        try {
            if (outcome === 'refused') {
                await expect(start()).rejects.toMatchObject({ code: 'provider_unavailable' });
                expect(provisioned).toHaveLength(1);
                return;
            }
            const result = await start();
            const [managedId] = provisioned;
            expect(result).toMatchObject({ managedId });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ managedCreationId: managedId });
            await createDriver().recoverRunSandbox(managedId!, options);
            expect(provisioned).toEqual([managedId]);
            const readSandbox = async () => projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId! } }));
            const sandbox = await readSandbox();
            expect(sandbox).toMatchObject({ allocation: 'bound', retention: { kind: 'until-delete' } });
            if (outcome === 'keep') {
                expect(sandbox.guestCli).toMatchObject({ channel: 'alpha', line: '0.3' });
            } else {
                expect(sandbox.guestCli).toBeUndefined();
            }

            const { applyManagedCreationScopeEndInTx, bindManagedCreationScopeRetentionInTx } = await import('./managedCreationBirth');
            const agentSession = { kind: 'session' as const, sessionId: randomUUID() };
            await inTx(async tx => {
                const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId! } });
                await bindManagedCreationScopeRetentionInTx(tx, row, agentSession);
                await applyManagedCreationScopeEndInTx(tx, { managedId: managedId!, accountId: creator.id,
                    source: agentSession, endedAt: Date.now() });
            });
            expect((await readSandbox()).retention).toEqual({ kind: 'until-delete' });

            await db.automationRun.update({ where: { id: run.id }, data: { state: 'paused', claimedByMachineId: null, leaseExpiresAt: null } });
            const ended = await cancelWorkflowRun({ accountId: creator.id, runId: run.id, expectedRevision: 0 });
            expect(ended.run.state).toBe('cancelled');
            expect((await readSandbox()).retention).toEqual(outcome === 'keep'
                ? { kind: 'until-delete' } : { kind: 'unused', afterMs: 0, effect: 'delete' });
        } finally { restoreHttp(); await app.close(); }
    }, 120_000);

    it.each(['before-enrolment', 'offline-enrolled', 'offline-controller'] as const)('stops Preset and resource-bound Runs at the right boundary (%s)', async scenario => {
        const { creator, controller, row } = await createCreatorFixture();
        const { cancelWorkflowRun } = await import('@/app/workflows/workflowRunService');
        const queued = scenario === 'before-enrolment';
        const guest = scenario === 'offline-enrolled' ? await db.machine.create({ data: {
            id: randomUUID(), accountId: creator.id, metadata: '{}', active: false, installationId: randomUUID(),
        } }) : null;
        if (guest) await db.managedMachine.update({ where: { id: row.id }, data: { enrolledMachineId: guest.id } });
        const machine = guest ?? controller;
        await db.machine.update({ where: { id: machine.id }, data: { active: false } });
        const run = await db.automationRun.create({ data: {
            accountId: creator.id, originKind: 'direct', causeKind: null, state: queued ? 'queued' : 'running',
            scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}',
            managedCreationId: row.id,
            ...(queued ? {} : {
                claimedByMachineId: machine.id,
                leaseExpiresAt: new Date(Date.now() + 60_000),
                assignments: { create: { machineId: machine.id, admittedMachineInstallationId: machine.installationId } },
                workflowInvocations: { create: { sequence: 0n, memberOrdinal: 0n, lifecycle: 'running', contentEnvelope: '{}' } },
            }),
        } });
        const stopped = await cancelWorkflowRun({ accountId: creator.id, runId: run.id, expectedRevision: 0 });
        const isPending = scenario === 'offline-controller';
        expect(stopped.intent).toBe(isPending ? 'cancel_requested' : 'cancelled');
        expect(stopped.run.state).toBe(isPending ? 'running' : 'cancelled');
        if (isPending) {
            expect(await db.workflowRunInvocation.findFirst({ where: { runId: run.id } })).toMatchObject({
                lifecycle: 'cancel_requested',
            });
        }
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
        const keys = installationKeyPairFixture();
        await db.machine.update({ where: { id: controller.id }, data: { installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        const placement = { machineId: controller.id, installationId: controller.installationId! };
        const app = createAuthenticatedTestApp();
        registerManagedMachineRoutes(app);
        try {
            const read = (target?: { requesterAccountId: string; committedSessionId?: string; committedRunId?: string }, includePresetContent = true) => app.inject({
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

            expect(creator.id).not.toBe(custodian.id);
            const run = await db.automationRun.create({ data: {
                accountId: creator.id, originKind: 'direct', causeKind: null, state: 'running', managedCreationId: row.id,
                scheduledAt: new Date(), dueAt: new Date(),
                workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending',
            } });
            const unrelatedRun = await db.automationRun.create({ data: {
                accountId: creator.id, originKind: 'direct', causeKind: null, state: 'running', scheduledAt: new Date(), dueAt: new Date(),
                workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending',
            } });
            const runTarget = { requesterAccountId: creator.id, committedRunId: run.id };
            const runRead = await read(runTarget);
            expect(runRead.statusCode, runRead.body).toBe(200);
            expect(runRead.json()).toMatchObject({ targetAdmitted: true, targetPresetContent: presetContent });
            for (const [label, target] of [
                ['unrelated Account', { ...runTarget, requesterAccountId: stranger.id }],
                ['controller custodian', { ...runTarget, requesterAccountId: custodian.id }],
                ['unrelated Run', { ...runTarget, committedRunId: unrelatedRun.id }],
            ] as const) {
                const denied = await read(target);
                expect(denied.statusCode, denied.body).toBe(200);
                expect(denied.json(), label).toMatchObject({ targetAdmitted: false });
                expect(denied.json()).not.toHaveProperty('targetPresetContent');
            }

            await db.automationRun.update({ where: { id: run.id }, data: { state: 'paused' } });
            expect((await read(runTarget)).json()).toMatchObject({ targetAdmitted: true, targetPresetContent: presetContent });
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
            expect((await read(runTarget)).json()).toMatchObject({ targetAdmitted: false });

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
            return forwardRpcCall({ scope: 'session', io, targetUserId: stranger.id, method, callerSocketId: 'browser', callParams: 'sealed-input', transferRouting, ...guard });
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
