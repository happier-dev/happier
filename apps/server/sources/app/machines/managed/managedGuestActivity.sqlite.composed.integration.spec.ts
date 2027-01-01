import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRpcRequestV1, signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { eventRouter } from '@/app/events/connectionEventRouter';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import type { Socket, Server } from 'socket.io';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { API_TOKEN_FULL_GRANT_V1, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent,
    sealEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1, computeContentPublicKeyFingerprint } from '@happier-dev/protocol';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionDaemonDispatchRequestSchema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { auth } from '@/app/auth/auth';
import { verifyExternalActionMachineRpcExecution, readCurrentManagedGuestActivityInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { readManagedAdmissionState } from './managedRows';
import { registerManagedMachineRoutes } from './managedRoutes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { readMachineRecipientCensusInTx, commitMachineRecipientKeyEnvelopesInTx, resolveMachineAdmission } from '@/app/machines/machineAccess';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { registerMachineDaemonStateHandler } from '@/app/api/socket/machineDaemonStateHandler';
import { observeMachineAliveFromSocket } from '@/app/api/socket/machineUpdateHandler';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { currentAccountStoredContentCompatibilityHeaders, qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import type { Fastify as ServerFastify } from '@/app/api/types';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { encrypt, decrypt } from '../../../../../cli/src/api/encryption';
import { RpcHandlerManager } from '../../../../../cli/src/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '../../../../../cli/src/api/machine/machineRpcAuthorization';
import { registerManagedActivityRpcHandlers } from '../../../../../cli/src/api/machine/rpcHandlers.managedActivity';
import { createDaemonAdmissionDrain } from '../../../../../cli/src/daemon/lifecycle/admissionDrain';
import { createManagedActivityInventory } from '../../../../../cli/src/daemon/lifecycle/managedActivity';
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

describe('external after-idle retained guest authority (real SQLite)', () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${'d'.repeat(32)}`;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-guest-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function setup(kind: 'account' | 'pat', actionId: 'machines.managed.power.set' | 'machines.managed.delete', mode: 'plain' | 'e2ee' = 'plain', grantGuest = true, requesterGuest = false,
        accountExecutor?: 'guest' | 'daemon', powerIntent: 'stop' | 'suspend' = 'stop') {
        const ownerContent = tweetnacl.box.keyPair();
        const requesterContent = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(ownerContent.publicKey) : {}) } });
        const requester = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(requesterContent.publicKey) : {}) } });
        const dataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: ownerContent.publicKey, randomBytes: tweetnacl.randomBytes });
        const keys = installationKeyPairFixture();
        const guestKeys = installationKeyPairFixture();
        const createMachine = (publicKey: Uint8Array, guest = false) => db.machine.create({ data: {
            id: randomUUID(), accountId: guest && requesterGuest ? requester.id : owner.id, installationId: randomUUID(), active: true,
            installationMlDsa65PublicKey: publicKey,
            metadata: mode === 'plain' ? encodePlainMachineStoredContent({ host: 'managed', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }) : 'encrypted-metadata',
            dataEncryptionKey: mode === 'plain' ? new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'))
                : new Uint8Array(guest && requesterGuest ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey,
                    recipientPublicKey: requesterContent.publicKey, randomBytes: tweetnacl.randomBytes }) : ownerEnvelope),
        } });
        const controller = await createMachine(keys.publicKey);
        const guest = await createMachine(guestKeys.publicKey, true);
        for (const machine of accountExecutor ? [] : grantGuest ? [controller, guest] : [controller]) {
            await inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id, machineId: machine.id, principal: { kind: 'account', accountId: requester.id }, level: 'admin' }));
            if (mode === 'e2ee') {
                const census = await inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: owner.id, machineId: machine.id }));
                if ('kind' in census) throw new Error(census.code);
                await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                    expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!, expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!,
                    expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
                    recipientKeyEnvelopes: [{ recipientAccountId: requester.id,
                        encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: requesterContent.publicKey, randomBytes: tweetnacl.randomBytes })).toString('base64'),
                        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(requesterContent.publicKey) }] }));
            }
        }
        const requestId = randomUUID();
        const intent = actionId === 'machines.managed.delete' ? 'delete' as const : powerIntent;
        const row = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: owner.id, controllerMachineId: accountExecutor ? null : controller.id,
            controllerInstallationId: accountExecutor ? null : controller.installationId!,
            enrolledMachineId: guest.id, admittedActionRequestId: randomUUID(), allocation: 'bound', creationState: 'active',
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            desired: intent, desiredWhen: 'after-idle', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            admittedInput: {},
        } });
        const controlInput = { homeId, managedId: row.id, when: 'after-idle', intent,
            ...(actionId === 'machines.managed.delete' ? { reviewedDependencies: true } : {}) };
        await db.managedMachine.update({ where: { id: row.id }, data: { admittedInput: { currentAdmission: { kind: 'control',
            request: { action: actionId, requestId, input: controlInput } } } } });
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
            // A token for the managing computer alone may not change the computers it manages.
            targets: null };
        const pat = kind === 'pat' ? await auth.createApiToken({ accountId: requester.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(requester.id, 'Managed effect'), grant }) : null;
        const actor = accountExecutor ? owner : requester;
        const signer = accountExecutor === 'guest' ? guest : controller;
        const signerKeys = accountExecutor === 'guest' ? guestKeys : keys;
        const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: actor.id,
            ...(pat ? { principalId: requester.id, credentialId: pat.tokenId, grant }
                : { authentication: { kind: 'account' as const, tokenEpoch: actor.tokenEpoch } }),
            serverIdentityId: homeId, machineId: signer.id, actionId, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId,
                target: { kind: 'machine', machineId: signer.id }, input: controlInput }),
            target: { kind: 'machine', machineId: signer.id } }, { input: controlInput });
        const managedTarget = { homeId, managedId: row.id, expectedRevision: row.intentRevision,
            ...(!accountExecutor ? { controller: { machineId: controller.id, installationId: controller.installationId! } } : {}) };
        const rpc = (rpcMethod: string, params: unknown = managedTarget, destination = guest.id) => {
            const method = `${destination}:${rpcMethod}`;
            const requestId = randomUUID();
            const execution = { v: 1 as const, authorization, effectActionId: actionId, target: authorization.binding.target,
                installationId: signer.installationId!, machineSignature: signExternalActionMachineRpcRequestV1({
                    authorizationToken: authorization.token, effectActionId: actionId, target: authorization.binding.target,
                    installationId: signer.installationId!, method, requestId, params, event: SOCKET_RPC_EVENTS.CALL, privateKey: signerKeys.secretKey }) };
            return { method, requestId, params, execution };
        };
        return { owner, requester, controller, guest, row, keys, guestKeys, authorization, managedTarget, rpc, pat, grant, actionId,
            ownerContent, requesterContent, dataKey };
    }

    it.each([
        ['guest', 'machines.managed.power.set', 'stop'], ['daemon', 'machines.managed.power.set', 'stop'],
        ['guest', 'machines.managed.power.set', 'suspend'], ['daemon', 'machines.managed.power.set', 'suspend'],
        ['guest', 'machines.managed.delete', 'stop'], ['daemon', 'machines.managed.delete', 'stop'],
    ] as const)('uses the actual admitted Account %s signer for exact %s/%s after-idle activity and drain', async (executor, actionId, powerIntent) => {
        const test = await setup('account', actionId, 'plain', false, false, executor, powerIntent);
        expect(test.authorization.binding).toMatchObject({
            managedAdmission: { actionId, input: { homeId, managedId: test.row.id, when: 'after-idle' } },
            managedAccountExecutor: { enrolledMachineId: test.guest.id },
        });
        const verify = async (method: string, params: unknown = test.managedTarget) => {
            const request = test.rpc(method, params);
            return verifyExternalActionMachineRpcExecution(request.execution, {
                method: request.method, requestId: request.requestId, params: request.params, event: SOCKET_RPC_EVENTS.CALL,
            });
        };
        expect(await verify(MANAGED_ACTIVITY_READ_RPC_METHOD)).toMatchObject({ managedGuestActivity: {
            machineId: test.guest.id, installationId: test.guest.installationId, encryptionMode: 'plain' } });
        expect(await verify(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...test.managedTarget, action: 'begin' }))
            .toMatchObject({ managedGuestActivity: { machineId: test.guest.id } });
        expect(await verify(MANAGED_ACTIVITY_READ_RPC_METHOD, { ...test.managedTarget, expectedRevision: 0 })).toBeNull();
        expect(await verify(MANAGED_ACTIVITY_READ_RPC_METHOD, { ...test.managedTarget,
            controller: { machineId: test.controller.id, installationId: test.controller.installationId } })).toBeNull();
        await db.managedMachine.update({ where: { id: test.row.id }, data: { intentRevision: 2 } });
        expect(await verify(MANAGED_ACTIVITY_READ_RPC_METHOD)).toBeNull();
    });

    it('finishes signed managed HTTP calls after its admitted Account daemon is shared', async () => {
        const test = await setup('account', 'machines.managed.power.set', 'plain', false, false, 'daemon');
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.owner.id, machineId: test.controller.id,
            principal: { kind: 'account', accountId: test.requester.id }, level: 'admin' }));
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerManagedMachineRoutes(app); await app.ready();
        try {
            const path = '/v1/machines/managed/controller/context';
            const body = { homeId, managedId: test.row.id, expectedIntentRevision: test.row.intentRevision };
            const headers = {
                ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: test.authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: test.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(test.authorization.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: test.authorization.token, effectActionId: test.actionId, target: test.authorization.binding.target,
                    installationId: test.controller.installationId!, requestId: test.authorization.binding.requestId,
                    method: 'POST', path, body, privateKey: test.keys.secretKey }),
            };
            const response = await app.inject({ method: 'POST', url: path, payload: body, headers });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ machine: { id: test.row.id } });
        } finally { await app.close(); }
    });

    it('refuses an Account root on a foreign null row or a replaced control intent/request', async () => {
        const test = await setup('account', 'machines.managed.power.set', 'plain', false, false, 'daemon');
        const foreign = await setup('account', 'machines.managed.power.set', 'plain', false, false, 'guest');
        // Same custodian and request correlation isolate the exact signed row/guest binding.
        const foreignStored = await db.managedMachine.findUniqueOrThrow({ where: { id: foreign.row.id } });
        const foreignState = readManagedAdmissionState(foreignStored.admittedInput);
        if (foreignState.currentAdmission?.kind !== 'control') throw new Error('Missing foreign control fixture');
        await db.machine.update({ where: { id: foreign.guest.id }, data: { accountId: test.owner.id } });
        await db.managedMachine.update({ where: { id: foreign.row.id }, data: { custodianAccountId: test.owner.id,
            admittedInput: { ...foreignState, currentAdmission: { ...foreignState.currentAdmission,
                request: { ...foreignState.currentAdmission.request, requestId: test.authorization.binding.requestId } } } } });
        const verify = async (method: string, target = test.managedTarget, destination = test.guest.id) => {
            const request = test.rpc(method, method === MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD ? { ...target, action: 'begin' } : target, destination);
            return verifyExternalActionMachineRpcExecution(request.execution, {
                method: request.method, requestId: request.requestId, params: request.params, event: SOCKET_RPC_EVENTS.CALL,
            });
        };
        const methods = [MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD];
        for (const method of methods) expect(await verify(method, foreign.managedTarget, foreign.guest.id)).toBeNull();
        const stored = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        const state = readManagedAdmissionState(stored.admittedInput);
        if (state.currentAdmission?.kind !== 'control' || state.currentAdmission.request.action !== 'machines.managed.power.set') {
            throw new Error('Missing power control fixture');
        }
        const admission = state.currentAdmission;
        for (const request of [
            { ...admission.request, input: { ...admission.request.input, intent: 'suspend' } },
            { ...admission.request, requestId: randomUUID() },
        ]) {
            await db.managedMachine.update({ where: { id: test.row.id }, data: {
                admittedInput: { ...state, currentAdmission: { ...admission, request } } } });
            for (const method of methods) expect(await verify(method)).toBeNull();
        }
        await db.managedMachine.update({ where: { id: test.row.id }, data: { admittedInput: state } });
        for (const method of methods) expect(await verify(method)).toMatchObject({ managedGuestActivity: { machineId: test.guest.id } });
    });

    it.each([1, 2] as const)('issues the same admitted Account executor through the V%s HTTP root', async version => {
        const test = await setup('account', 'machines.managed.power.set', version === 1 ? 'plain' : 'e2ee', false, false, 'daemon');
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        const admission = readManagedAdmissionState(row.admittedInput).currentAdmission;
        if (admission?.kind !== 'control') throw new Error('Missing control fixture');
        await db.machine.update({ where: { id: test.controller.id }, data: { lastActiveAt: new Date() } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); registerExternalActionRoutes(app); await app.ready();
        try {
            const token = await auth.createToken(test.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const envelope = { v: version, requestId: test.authorization.binding.requestId, target: test.authorization.binding.target,
                ...(version === 1 ? { input: admission.request.input } : { payload: { t: 'encrypted', c: 'opaque-fixture-content' },
                    managedAdmission: { actionId: test.actionId, input: admission.request.input } }) };
            const response = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(test.actionId),
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: test.controller.id, envelope } });
            expect(response.statusCode, response.body).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(response.json()).binding).toMatchObject({
                managedAdmission: { actionId: test.actionId, input: admission.request.input },
                managedAccountExecutor: { enrolledMachineId: test.guest.id },
            });
        } finally { await app.close(); }
    });

    it.each([1, 2] as const)('retains the Account control proof through unsigned V%s direct HTTP dispatch', async version => {
        const test = await setup('account', 'machines.managed.power.set', version === 1 ? 'plain' : 'e2ee', false, false, 'daemon');
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        const admission = readManagedAdmissionState(row.admittedInput).currentAdmission;
        if (admission?.kind !== 'control') throw new Error('Missing control fixture');
        await db.machine.update({ where: { id: test.controller.id }, data: { lastActiveAt: new Date(),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        const delivery: { authorization?: ExternalActionExecutionAuthorizationV1 } = {};
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler); enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: {} as Server,
            // Only socket delivery is substituted; HTTP, custody, placement and mint stay real.
            forwardRpc: async ({ callParams }) => {
                delivery.authorization = ExternalActionDaemonDispatchRequestSchema.parse(callParams).executionAuthorization;
                return { ok: false, error: 'fixture_transport_unavailable' };
            } }) });
        await app.ready();
        try {
            const token = await auth.createToken(test.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            await app.inject({ method: 'POST', url: `/v1/actions/${test.actionId}`,
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { v: version, requestId: test.authorization.binding.requestId, target: test.authorization.binding.target,
                    ...(version === 1 ? { input: admission.request.input } : { payload: { t: 'encrypted', c: 'opaque-fixture-content' },
                        managedAdmission: { actionId: test.actionId, input: admission.request.input } }) } });
            expect(delivery.authorization?.binding).toMatchObject({
                managedAdmission: { actionId: test.actionId, input: admission.request.input },
                managedAccountExecutor: { enrolledMachineId: test.guest.id },
            });
        } finally { await app.close(); }
    });

    it('refuses to qualify a shared Account daemon as the private managed executor', async () => {
        const test = await setup('account', 'machines.managed.power.set', 'plain', false, false, 'daemon');
        await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.owner.id, machineId: test.controller.id,
            principal: { kind: 'account', accountId: test.requester.id }, level: 'admin' }));
        const row = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        const admission = readManagedAdmissionState(row.admittedInput).currentAdmission;
        if (admission?.kind !== 'control') throw new Error('Missing control fixture');
        const result = await auth.mintExternalActionExecutionAuthorization(test.authorization.binding,
            { input: admission.request.input }).then(() => 'minted', error => error.code);
        expect(result).toBe('credential_scope_denied');
    });

    it.each(['plain', 'e2ee'] as const)('routes content-free retention through inherited controller Manage to a requester-owned %s guest', async mode => {
        const test = await setup('account', 'machines.managed.power.set', mode, false, true);
        await db.managedMachine.update({ where: { id: test.row.id }, data: { desired: 'start', desiredWhen: 'now',
            admittedInput: { enrollmentAccountId: test.requester.id }, retention: { kind: 'unused', afterMs: 17, effect: 'stop' } } });
        const effect = vi.fn(async (_event: string, payload: { machineAdmission: unknown }) => {
            expect(payload.machineAdmission).toMatchObject({ actorAccountId: test.owner.id, custodianAccountId: test.requester.id,
                machineId: test.guest.id, installationId: test.guest.installationId, role: 'manage' });
            return { kind: 'idle', since: 100 };
        });
        const target = { id: randomUUID(), data: { clientType: 'machine-scoped', userId: test.requester.id,
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId }, timeout: () => ({ emitWithAck: effect }) };
        qualifyCurrentAccountStoredContentSocket(target);
        const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room.startsWith(`rpc:${test.requester.id}:${test.guest.id}:`) ? [target] : []);
        const token = await auth.createToken(test.owner.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const caller = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped', authTokenKind: 'terminal' } }),
            { handshake: { auth: { token } } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: test.owner.id, socket: caller as unknown as Socket, io });
        const call = async (rpcMethod: string, params: unknown = test.managedTarget) => {
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method: `${test.guest.id}:${rpcMethod}`, requestId: randomUUID(), params }, callback);
            return callback.mock.calls[0]?.[0];
        };
        expect(await call(MANAGED_ACTIVITY_READ_RPC_METHOD)).toMatchObject({ ok: true, result: { kind: 'idle' } });
        expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...test.managedTarget, action: 'begin' })).toMatchObject({ ok: true });
        // Offline is not refused: the controller that may ask hears which of the two it is.
        const offline = { ok: false, machineAvailabilityDiagnostic: { requiredFact: 'machine_online' } };
        await db.machine.update({ where: { id: test.guest.id }, data: { active: false } });
        expect(await call(MANAGED_ACTIVITY_READ_RPC_METHOD)).toMatchObject(offline);
        if (mode === 'e2ee') expect(await call(MANAGED_ACTIVITY_READ_RPC_METHOD, { ...test.managedTarget, managedId: randomUUID() }))
            .not.toMatchObject(offline);
        await db.machine.update({ where: { id: test.guest.id }, data: { revokedAt: new Date() } });
        expect(await call(MANAGED_ACTIVITY_READ_RPC_METHOD)).not.toMatchObject(offline);
        await db.machine.update({ where: { id: test.guest.id }, data: { active: true, revokedAt: null } });
        if (mode === 'e2ee') {
            // Without the guest's recipient material, the content-free bridge
            // still admits only its exact retained target.
            effect.mockClear();
            for (const params of [{ ...test.managedTarget, expectedRevision: 0 }, { ...test.managedTarget, managedId: randomUUID() },
                { ...test.managedTarget, controller: { ...test.managedTarget.controller, installationId: randomUUID() } }]) {
                expect(await call(MANAGED_ACTIVITY_READ_RPC_METHOD, params)).toMatchObject({ ok: false });
            }
            expect(await call('machines.managed.get')).toMatchObject({ ok: false });
            expect(effect).not.toHaveBeenCalled();
            await db.managedMachine.update({ where: { id: test.row.id }, data: { intentRevision: 2, retention: { kind: 'until-delete' } } });
            expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...test.managedTarget, action: 'begin' })).toMatchObject({ ok: false });
        }
        expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, { ...test.managedTarget, action: 'resume' })).toMatchObject({ ok: true });
    });

    it.each(['plain', 'e2ee'] as const)('keeps cross-Account after-idle roots content-free on the exact %s guest', async mode => {
        const test = await setup('account', 'machines.managed.power.set', mode, false, true);
        const stored = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        await db.managedMachine.update({ where: { id: stored.id }, data: { admittedInput: {
            ...readManagedAdmissionState(stored.admittedInput), enrollmentAccountId: test.requester.id,
        } } });
        const request = test.rpc(MANAGED_ACTIVITY_READ_RPC_METHOD);
        const verified = await verifyExternalActionMachineRpcExecution(request.execution, {
            method: request.method, requestId: request.requestId, params: request.params, event: SOCKET_RPC_EVENTS.CALL,
        });
        expect(verified).toMatchObject({ managedGuestActivity: { machineId: test.guest.id,
            installationId: test.guest.installationId, encryptionMode: mode } });
        expect(await inTx(tx => readCurrentManagedGuestActivityInTx(tx, test.authorization.binding, test.guest.id))).toBeNull();
    });

    it('wakes native retention only on a machine-alive activity hint, never on an ordinary beat or Machine state write', async () => {
        const test = await setup('account', 'machines.managed.power.set', 'plain', false, true);
        await db.managedMachine.update({ where: { id: test.row.id }, data: { admittedInput: { enrollmentAccountId: test.requester.id } } });
        const token = await auth.createToken(test.requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const publisher = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped',
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId } }), {
            handshake: { auth: { token } }, disconnect: vi.fn(),
        });
        qualifyCurrentAccountStoredContentSocket(publisher);
        registerMachineDaemonStateHandler(test.requester.id, publisher as unknown as Socket);
        const publish = async (state: unknown, expectedVersion: number) => {
            const reply = vi.fn();
            await getSocketHandler(publisher, 'machine-update-state')({ machineId: test.guest.id,
                daemonState: encodePlainMachineStoredContent(state), expectedVersion,
                expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }, reply);
            return reply.mock.calls[0]?.[0];
        };
        const beat = (managedActivityChanged?: true) => observeMachineAliveFromSocket({ userId: test.requester.id,
            socket: publisher as unknown as Socket, timestamp: Date.now(), machineId: test.guest.id, continuingBeat: true,
            ...(managedActivityChanged ? { managedActivityChanged } : {}) });
        const count = () => db.accountChange.count({ where: { accountId: test.owner.id, entityId: test.row.id } });
        expect(await publish({ status: 'running', pid: 1 }, 0)).toMatchObject({ result: 'success', version: 1 });
        await beat();
        expect(await count()).toBe(0);
        await beat(true);
        expect(await count()).toBe(1);
        // The busy/idle decision is no longer Machine content: such a write is refused and wakes nothing.
        expect(await publish({ status: 'running', pid: 1, managedActivity: { kind: 'idle', since: 123 } }, 1))
            .toMatchObject({ result: 'error' });
        expect(await publish({ status: 'running', pid: 2 }, 1)).toMatchObject({ result: 'success', version: 2 });
        expect(await count()).toBe(1);
    });

    it('publishes neither a managed change nor new reads for repeated busy presence', async () => {
        const test = await setup('account', 'machines.managed.power.set', 'e2ee', false, false, 'guest');
        const publisher = createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped',
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId } });
        qualifyCurrentAccountStoredContentSocket(publisher);
        const beat = (managedActivity: { kind: 'busy' } | { kind: 'idle'; since: number }, managedActivityChanged?: true) =>
            observeMachineAliveFromSocket({ userId: test.owner.id, socket: publisher as unknown as Socket,
                timestamp: Date.now(), continuingBeat: true, managedActivity, managedActivityChanged });
        const app = createAuthenticatedTestApp();
        changesRoutes(app);
        registerManagedMachineRoutes(app);
        const headers = { 'x-test-user-id': test.owner.id, ...currentAccountStoredContentCompatibilityHeaders };
        const path = '/v1/machines/managed/actions/get';
        const lookups: unknown[] = [];
        const pages: number[] = [];
        let read = Promise.resolve();
        const socket = createAuthenticatedFakeSocket({ data: { authAuthority: 'present_user' }, emit: vi.fn((_event, payload) => {
            if (payload.body?.t !== 'account-change' || !payload.body.entityIds?.includes(test.row.id)) return;
            read = read.then(async () => {
                const cursor = pages.at(-1) ?? before;
                const changePage = await app.inject({ method: 'GET', url: `/v2/changes?after=${cursor}`, headers });
                expect(changePage.statusCode, changePage.body).toBe(200);
                const page = changePage.json();
                pages.push(page.nextCursor);
                if (!page.changes.some((change: { kind: string; entityId: string; hint?: { managedMachinePolicy?: unknown } }) =>
                    change.kind === 'account' && change.entityId === test.row.id && change.hint?.managedMachinePolicy)) return;
                const managed = await app.inject({ method: 'POST', url: path, headers, payload: { homeId, managedId: test.row.id } });
                expect(managed.statusCode, managed.body).toBe(200);
                lookups.push(managed.json());
            });
        }) });
        qualifyCurrentAccountStoredContentSocket(socket);
        const connection: ClientConnection = { connectionType: 'user-scoped', userId: test.owner.id, socket: socket as unknown as Socket };
        const seq = async () => (await db.account.findUniqueOrThrow({ where: { id: test.owner.id } })).seq;
        await beat({ kind: 'busy' });
        const before = await seq();
        await app.ready();
        eventRouter.addConnection(test.owner.id, connection);
        try {
            for (let n = 0; n < 8; n++) {
                await beat({ kind: 'busy' }, true);
                await read;
            }
            const quiet = { marks: await seq() - before, feedReads: pages.length, managedReads: lookups.length };
            const since = Date.now() - 3_000;
            await beat({ kind: 'idle', since }, true);
            await read;
            expect({ quiet, changed: { marks: await seq() - before - quiet.marks,
                feedReads: pages.length - quiet.feedReads, managedReads: lookups.length - quiet.managedReads } })
                .toEqual({ quiet: { marks: 0, feedReads: 0, managedReads: 0 }, changed: { marks: 1, feedReads: 1, managedReads: 1 } });
            const idleAnchor = (await db.machine.findUniqueOrThrow({ where: { id: test.guest.id } })).managedActivityIdleSince;
            await beat({ kind: 'idle', since: since - 1_000 }, true);
            await read;
            expect({ marks: await seq() - before, feedReads: pages.length, managedReads: lookups.length,
                anchor: (await db.machine.findUniqueOrThrow({ where: { id: test.guest.id } })).managedActivityIdleSince })
                .toEqual({ marks: 1, feedReads: 1, managedReads: 1, anchor: idleAnchor });
        } finally {
            eventRouter.removeConnection(test.owner.id, connection);
            await app.close();
        }
    });

    it('pushes new requester guest handler readiness through the existing managed resource feed once', async () => {
        const test = await setup('account', 'machines.managed.power.set', 'plain', false, true);
        const retained = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        await db.managedMachine.update({ where: { id: test.row.id }, data: { admittedInput: {
            ...readManagedAdmissionState(retained.admittedInput), enrollmentAccountId: test.requester.id,
        } } });
        let registered = false;
        const target = { id: randomUUID(), data: { clientType: 'machine-scoped', userId: test.requester.id,
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId } };
        const io = createSocketRoomDiscoveryHarness(async () => registered ? [target] : []);
        const publisher = Object.assign(createAuthenticatedFakeSocket({ data: target.data }), {
            join: async () => { registered = true; }, leave: async () => {},
        });
        qualifyCurrentAccountStoredContentSocket(publisher);
        registerSocketRpcHandlers({ userId: test.requester.id, socket: publisher as unknown as Socket, io });
        const method = `${test.guest.id}:${MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD}`;
        await triggerSocketHandler(publisher, SOCKET_RPC_EVENTS.REGISTER, { method });
        expect(await db.accountChange.count({ where: { accountId: test.owner.id, entityId: test.row.id } })).toBe(1);
        const before = (await db.account.findUniqueOrThrow({ where: { id: test.owner.id } })).seq;
        await triggerSocketHandler(publisher, SOCKET_RPC_EVENTS.REGISTER, { method });
        expect((await db.account.findUniqueOrThrow({ where: { id: test.owner.id } })).seq).toBe(before);
    });

    it.each(['plain', 'e2ee'] as const)('observes and drains a retained %s guest with controller Manage alone', async mode => {
        const test = await setup('account', 'machines.managed.power.set', mode, false);
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); machinesRoutes(app); await app.ready();
        try {
            const path = `/v1/machines/${test.guest.id}`;
            const headers = {
                ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: test.authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: test.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(test.authorization.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: test.authorization.token, effectActionId: test.actionId, target: test.authorization.binding.target,
                    installationId: test.controller.installationId!, requestId: test.authorization.binding.requestId,
                    method: 'GET', path, privateKey: test.keys.secretKey }),
            };
            const response = await app.inject({ method: 'GET', url: path, headers });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().machine).toMatchObject({ id: test.guest.id, installationId: test.guest.installationId });
            for (const method of [MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD]) {
                const request = test.rpc(method, { ...test.managedTarget, ...(method === MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD ? { action: 'begin' } : {}) });
                expect(await verifyExternalActionMachineRpcExecution(request.execution, request)).toMatchObject({
                    principal: { accountId: test.requester.id },
                    managedGuestActivity: { machineId: test.guest.id, installationId: test.guest.installationId },
                });
            }
            // Controller Manage also grants ordinary guest access.
            const requesterToken = await auth.createToken(test.requester.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            expect((await app.inject({ method: 'GET', url: path, headers: {
                ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${requesterToken}`,
            } })).statusCode).toBe(200);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.owner.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: test.requester.id }, level: 'view' }));
            expect((await app.inject({ method: 'GET', url: path, headers })).statusCode).not.toBe(200);
            const request = test.rpc(MANAGED_ACTIVITY_READ_RPC_METHOD);
            expect(await verifyExternalActionMachineRpcExecution(request.execution, request)).toBeNull();
        } finally { await app.close(); }
    });

    it('publishes the custodian encrypted guest envelope only to the proved controller, retaining requester admission', async () => {
        const test = await setup('account', 'machines.managed.power.set', 'e2ee');
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); machinesRoutes(app); await app.ready();
        try {
            const path = `/v1/machines/${test.guest.id}`;
            const headers = {
                ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: test.authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: test.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(test.authorization.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: test.authorization.token, effectActionId: test.actionId, target: test.authorization.binding.target,
                    installationId: test.controller.installationId!, requestId: test.authorization.binding.requestId,
                    method: 'GET', path, privateKey: test.keys.secretKey }),
            };
            const response = await app.inject({ method: 'GET', url: path, headers });
            expect(response.statusCode, response.body).toBe(200);
            const published = response.json().machine;
            const envelope = new Uint8Array(Buffer.from(published.dataEncryptionKey, 'base64'));
            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: test.ownerContent.secretKey })).toEqual(test.dataKey);
            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: test.requesterContent.secretKey })).toBeNull();
            const ciphertext = await socketRpcCodec.encodeParams({ mode: 'e2ee', cipher: {
                encryptRaw: async value => Buffer.from(encrypt(test.dataKey, 'dataKey', value)).toString('base64'),
                decryptRaw: async value => decrypt(test.dataKey, 'dataKey', new Uint8Array(Buffer.from(value, 'base64'))),
            } }, test.managedTarget, { method: `${test.guest.id}:${MANAGED_ACTIVITY_READ_RPC_METHOD}`, callId: 'a'.repeat(32) });
            const encryptedRead = test.rpc(MANAGED_ACTIVITY_READ_RPC_METHOD, ciphertext);
            expect(await verifyExternalActionMachineRpcExecution(encryptedRead.execution, encryptedRead)).toMatchObject({
                principal: { accountId: test.requester.id },
                managedGuestActivity: { machineId: test.guest.id, installationId: test.guest.installationId },
            });
            const forged = await app.inject({ method: 'GET', url: path, headers: { ...headers,
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: test.authorization.token, effectActionId: test.actionId, target: test.authorization.binding.target,
                    installationId: test.controller.installationId!, requestId: test.authorization.binding.requestId,
                    method: 'GET', path, privateKey: test.guestKeys.secretKey }) } });
            expect(forged.statusCode).not.toBe(200);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.owner.id, machineId: test.guest.id,
                principal: { kind: 'account', accountId: test.requester.id }, level: 'view' }));
            expect((await app.inject({ method: 'GET', url: path, headers })).statusCode).toBe(200);
            await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.owner.id, machineId: test.controller.id,
                principal: { kind: 'account', accountId: test.requester.id }, level: 'view' }));
            expect((await app.inject({ method: 'GET', url: path, headers })).statusCode).not.toBe(200);
            expect(await verifyExternalActionMachineRpcExecution(encryptedRead.execution, encryptedRead)).toBeNull();
        } finally { await app.close(); }
    });

    it.each(['account', 'pat'] as const)('uses only the original %s control for signed retained guest metadata/read/drain', async kind => {
        const test = await setup(kind, kind === 'pat' ? 'machines.managed.delete' : 'machines.managed.power.set', 'plain', false);
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as ServerFastify;
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app); machinesRoutes(app); await app.ready();
        try {
            const path = `/v1/machines/${test.guest.id}`;
            const response = await app.inject({ method: 'GET', url: path, headers: {
                ...currentAccountStoredContentCompatibilityHeaders,
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: test.authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: test.actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(test.authorization.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: test.authorization.token, effectActionId: test.actionId, target: test.authorization.binding.target,
                    installationId: test.controller.installationId!, requestId: test.authorization.binding.requestId,
                    method: 'GET', path, privateKey: test.keys.secretKey }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().machine).toMatchObject({ id: test.guest.id, installationId: test.guest.installationId });
        } finally { await app.close(); }
        for (const method of [MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD]) {
            const request = test.rpc(method, { ...test.managedTarget, ...(method === MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD ? { action: 'begin' } : {}) });
            expect(await verifyExternalActionMachineRpcExecution(request.execution, request)).toMatchObject({
                binding: test.authorization.binding, principal: { accountId: test.requester.id } });
        }
        for (const params of [{ ...test.managedTarget, expectedRevision: 0 },
            { ...test.managedTarget, managedId: randomUUID() },
            { ...test.managedTarget, controller: { ...test.managedTarget.controller, installationId: randomUUID() } }]) {
            const request = test.rpc(MANAGED_ACTIVITY_READ_RPC_METHOD, params);
            expect(await verifyExternalActionMachineRpcExecution(request.execution, request)).toBeNull();
        }
        const unrelated = test.rpc(MANAGED_ACTIVITY_READ_RPC_METHOD, test.managedTarget, test.controller.id);
        expect(await verifyExternalActionMachineRpcExecution(unrelated.execution, unrelated)).toBeNull();
        const wrongEffect = test.rpc('machines.managed.get');
        expect(await verifyExternalActionMachineRpcExecution(wrongEffect.execution, wrongEffect)).toBeNull();
        const wrongRoot = test.rpc(MANAGED_ACTIVITY_READ_RPC_METHOD);
        expect(await verifyExternalActionMachineRpcExecution({ ...wrongRoot.execution, authorization: { ...test.authorization,
            binding: { ...test.authorization.binding, requestId: randomUUID() } } }, wrongRoot)).toBeNull();
        expect(await verifyExternalActionMachineRpcExecution({ ...wrongRoot.execution,
            machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: test.authorization.token,
                effectActionId: test.actionId, target: test.authorization.binding.target, installationId: test.controller.installationId!,
                method: wrongRoot.method, requestId: wrongRoot.requestId, params: wrongRoot.params, event: SOCKET_RPC_EVENTS.CALL,
                privateKey: test.guestKeys.secretKey }) }, wrongRoot)).toBeNull();
        if (test.pat) await auth.updateApiToken({ accountId: test.requester.id, tokenId: test.pat.tokenId,
            grant: { ...test.grant, actions: { families: [], ids: ['machines.managed.get'] } } });
        else await db.account.update({ where: { id: test.requester.id }, data: { tokenEpoch: { increment: 1 } } });
        expect(await verifyExternalActionMachineRpcExecution(wrongRoot.execution, wrongRoot)).toBeNull();
    });

    it.each(['plain', 'e2ee'] as const)('rejects a Home-issued Account binding after its managed admission no longer matches the %s row at RPC ingress', async mode => {
        const test = await setup('account', 'machines.managed.power.set', mode, false, false, 'daemon');
        const effect = vi.fn(async () => ({ kind: 'idle', since: 1 }));
        const target = { id: randomUUID(), data: { clientType: 'machine-scoped', userId: test.owner.id,
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId },
            timeout: () => ({ emitWithAck: effect }) };
        qualifyCurrentAccountStoredContentSocket(target);
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === target.id || room.startsWith(`rpc:${test.owner.id}:${test.guest.id}:`) ? [target] : []);
        const caller = createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped' } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: test.owner.id, socket: caller as unknown as Socket, io });
        const call = async () => {
            const request = test.rpc(MANAGED_ACTIVITY_READ_RPC_METHOD);
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL,
                { ...request, externalActionExecution: request.execution }, callback);
            return callback.mock.calls[0]?.[0];
        };
        // Real issuance, request signing, stored admission and RPC ingress;
        // only delivery to the guest's native activity observer is substituted.
        expect(await call()).toMatchObject({ ok: true, result: { kind: 'idle' } });
        const stored = await db.managedMachine.findUniqueOrThrow({ where: { id: test.row.id } });
        const state = readManagedAdmissionState(stored.admittedInput);
        const admission = state.currentAdmission;
        if (admission?.kind !== 'control' || admission.request.action !== 'machines.managed.power.set') {
            throw new Error('Missing power control fixture');
        }
        await db.managedMachine.update({ where: { id: test.row.id }, data: { admittedInput: { ...state,
            currentAdmission: { ...admission, request: { ...admission.request,
                input: { ...admission.request.input, intent: 'suspend' } } } } } });
        effect.mockClear();
        expect(await call()).toMatchObject({ ok: false });
        expect(effect).not.toHaveBeenCalled();
    });

    it.each([
        ['machines.managed.power.set', 'plain'],
        ['machines.managed.delete', 'plain'],
        ['machines.managed.delete', 'e2ee'],
    ] as const)('returns busy then idle and reversible drain from the installed guest for signed after-idle %s (%s)', async (actionId, mode) => {
        const test = await setup('account', actionId, mode);
        let idle = false;
        const admissionDrain = createDaemonAdmissionDrain();
        const activity = createManagedActivityInventory({ producers: [{
            read: () => ({ coverage: 'complete', items: idle ? [] : [{ category: 'session', ownerRef: 'working-session',
                attribution: { kind: 'unknown' }, state: 'active' }] }),
            subscribe: () => () => {},
        }] });
        const guest = new RpcHandlerManager({ scopePrefix: test.guest.id, localMachineId: test.guest.id,
            ...(mode === 'plain' ? { encryptionMode: 'plain' as const }
                : { encryptionMode: 'e2ee' as const, encryptionKey: test.dataKey, encryptionVariant: 'dataKey' as const }),
            logger() {},
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
                machineId: test.guest.id, resolveInstallationId: () => test.guest.installationId,
                resolveCustodianAccountId: async () => test.owner.id,
                verifyMachineAdmission: async () => { throw new Error('The authenticated Home already admitted this request'); },
            }, source) });
        registerManagedActivityRpcHandlers({ rpcHandlerManager: guest, activity, admissionDrain });
        const effect = vi.fn((_event: string, payload: Parameters<typeof guest.handleRequest>[0]) =>
            guest.handleRequest(payload, undefined, 'authenticated_home_socket'));
        const target = { id: randomUUID(), data: { clientType: 'machine-scoped', userId: test.owner.id,
            machineId: test.guest.id, verifiedMachineInstallationId: test.guest.installationId }, timeout: () => ({ emitWithAck: effect }) };
        qualifyCurrentAccountStoredContentSocket(target);
        let retire = false;
        const io = createSocketRoomDiscoveryHarness(async room => {
            if (retire) { retire = false; await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: test.owner.id,
                machineId: test.controller.id, principal: { kind: 'account', accountId: test.requester.id }, level: 'view' })); }
            return room === target.id || room.startsWith(`rpc:${test.owner.id}:${test.guest.id}:`) ? [target] : [];
        });
        const caller = createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped' } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: test.owner.id, socket: caller as unknown as Socket, io });
        const call = async (method: string, action?: 'begin' | 'resume') => {
            const request = test.rpc(method, { ...test.managedTarget, ...(action ? { action } : {}) });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { ...request, externalActionExecution: request.execution }, callback);
            return callback.mock.calls[0]?.[0];
        };
        try {
            const busy = await call(MANAGED_ACTIVITY_READ_RPC_METHOD);
            expect(busy, JSON.stringify(busy)).toMatchObject({ ok: true, result: { kind: 'busy' } });
            expect(admissionDrain.isQuiescing()).toBe(false);
            idle = true;
            expect(await call(MANAGED_ACTIVITY_READ_RPC_METHOD)).toMatchObject({ ok: true, result: { kind: 'idle' } });
            expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, 'begin')).toMatchObject({ ok: true, result: { kind: 'idle' } });
            expect(admissionDrain.isQuiescing()).toBe(true);
            expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, 'resume')).toMatchObject({ ok: true, result: { kind: 'idle' } });
            expect(admissionDrain.isQuiescing()).toBe(false);
            effect.mockClear(); retire = true;
            // Withdrawal after admission does not cancel this finite read/drain.
            expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, 'begin')).toMatchObject({ ok: true, result: { kind: 'idle' } });
            expect(effect).toHaveBeenCalledTimes(1);
            effect.mockClear();
            expect(await call(MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, 'begin')).toMatchObject({ ok: true, result: { kind: 'idle' } });
            expect(effect).toHaveBeenCalledTimes(1);
            expect(await resolveMachineAdmission({ actorAccountId: test.requester.id, machineId: test.controller.id,
                actionId: test.actionId, requireOnline: true })).toMatchObject({ kind: 'denied', code: 'access_denied' });
        } finally { activity.dispose(); }
    });
});
