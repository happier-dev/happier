import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { API_TOKEN_FULL_GRANT_V1, MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  createExternalActionDaemonDispatchResponseV1,
  ExternalActionDaemonDispatchRequestSchema,
  prepareExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions';
import type { ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { readExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { resolveExternalActionExecutionMachineAdmissionInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from '../testkit/socketHarness';
import { currentAccountStoredContentCompatibilitySocketAuth } from '../testkit/accountStoredContentCompatibility';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { registerSocketRpcHandlers } from './rpc/registerSocketRpcHandlers';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from './externalActionDispatcher';
import { ActionOperationListV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';

describe('requester handoff placement and exact signed ingress', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-fx14-handoff-',
        initAuth: true, env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0' } }); }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    /** The receiving computer as Home's own front door admits it before it dispatches the signed request. */
    async function admitMachine(actorAccountId: string, actionId: string, envelope: ExternalActionRequestEnvelope) {
        const target = envelope.target;
        if (target?.kind !== 'machine') throw new Error('Expected a computer as the target');
        const admission = await resolveExternalActionExecutionMachineAdmissionInTx(db, { actorAccountId,
            machineId: target.machineId, actionId, carrier: 'home_relay', envelope });
        if (admission.kind !== 'admitted') throw new Error(admission.code);
        const { kind: _kind, ...admittedMachine } = admission;
        return admittedMachine;
    }

    async function fixture() {
        const alice = await db.account.create({ data: { encryptionMode: 'plain' } });
        const bob = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const machineData = { metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }), active: true,
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] } } };
        const source = await db.machine.create({ data: { ...machineData, id: randomUUID(), accountId: alice.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
        const target = await db.machine.create({ data: { ...machineData, id: randomUUID(), accountId: bob.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const grant = { machineId: source.id, accountId: bob.id, accessLevel: 'view' as const, createdByAccountId: alice.id };
        await db.machineGrant.create({ data: { ...grant, principalKind: 'account' } });
        const session = await db.session.create({ data: { accountId: bob.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: bob.id, sessionId: session.id, machineId: source.id, data: 'opaque' } });
        const envelope = { v: 1 as const, requestId: randomUUID(), target: { kind: 'machine' as const, machineId: source.id },
            handoffAdmission: { sessionId: session.id, sourceMachineId: source.id, targetMachineId: target.id },
            input: { sessionId: session.id, sourceMachineId: source.id, targetMachineId: target.id } };
        const principal = { accountId: bob.id, authority: 'present_user' as const,
            authentication: { kind: 'account' as const, tokenEpoch: bob.tokenEpoch } };
        const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: bob.id, authentication: principal.authentication,
            serverIdentityId: await getOrCreateServerIdentityId(), machineId: source.id, actionId: 'session.handoff',
            requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            // The Home mint route binds the Action's runtime demand, so a sleeping source can be woken for it.
            machineRuntimeDemand: readExternalActionMachineRuntimeDemandV1('session.handoff', envelope),
            target: envelope.target, handoffAdmission: { ...envelope.handoffAdmission,
                sourceInstallationId: source.installationId!, targetInstallationId: target.installationId! } }, { input: envelope.input });
        const admittedMachine = await admitMachine(bob.id, 'session.handoff', envelope);
        const compatibility = evaluateAccountStoredContentSocketCompatibility(currentAccountStoredContentCompatibilitySocketAuth).evaluation;
        const effect = vi.fn(async (_event: string, payload: unknown) => {
            const method = (payload as { method: string }).method;
            if (!method.endsWith(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)) return { accepted: true };
            const dispatch = ExternalActionDaemonDispatchRequestSchema.parse((payload as { params: unknown }).params);
            return createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({ v: 1,
                actionId: dispatch.actionId, requestId: dispatch.envelope.requestId, execution: { ok: true,
                    result: dispatch.actionId === 'action.operations.list'
                        ? ActionOperationListV1ResponseSchema.parse({ items: [], nextCursor: null }) : { handoffId: 'accepted' } } }));
        });
        const daemon = { id: 'fx14-source', data: { clientType: 'machine-scoped', userId: alice.id,
            machineId: source.id, verifiedMachineInstallationId: source.installationId, accountStoredContentCompatibility: compatibility },
            timeout: () => ({ emitWithAck: effect }) };
        const discovery: { duringLatest?: () => Promise<unknown>; disconnected?: boolean } = {};
        const read = async (room: string) => {
            if (discovery.disconnected) return [];
            const matchesDaemon = room === daemon.id || room.startsWith(`rpc:${alice.id}:${source.id}:`);
            if (matchesDaemon && discovery.duringLatest) { const mutate = discovery.duringLatest; discovery.duringLatest = undefined; await mutate(); }
            return matchesDaemon ? [daemon] : [];
        };
        const io = createSocketRoomDiscoveryHarness(read);
        const dispatch = createExternalActionDaemonDispatcher({ io });
        const relay = (alreadyAdmitted = true) => dispatch(alreadyAdmitted
            ? { actionId: 'session.handoff', envelope, principal, executionAuthorization: authorization, admittedMachine }
            : { actionId: 'session.handoff', envelope, principal });
        const listOperations = async () => {
            const operationEnvelope = { v: 1 as const, requestId: randomUUID(), target: envelope.target,
                input: { serverId: authorization.binding.serverIdentityId, machineId: source.id } };
            const operationPrincipal = { accountId: alice.id, authority: 'present_user' as const,
                authentication: { kind: 'account' as const, tokenEpoch: alice.tokenEpoch } };
            const operationAuthorization = await auth.mintExternalActionExecutionAuthorization({ accountId: alice.id,
                authentication: operationPrincipal.authentication, serverIdentityId: authorization.binding.serverIdentityId,
                machineId: source.id, actionId: 'action.operations.list', requestId: operationEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(operationEnvelope), target: operationEnvelope.target },
            { input: operationEnvelope.input });
            return await dispatch({ actionId: 'action.operations.list', envelope: operationEnvelope,
                principal: operationPrincipal, executionAuthorization: operationAuthorization,
                admittedMachine: await admitMachine(alice.id, 'action.operations.list', operationEnvelope) });
        };
        return { alice, bob, keys, source, target, grant, session, envelope, authorization, compatibility, effect, discovery, daemon, io, relay, listOperations };
    }

    it('finishes admitted handoffs on the exact selected installation and refuses stale fresh admissions', async () => {
        const { alice, bob, keys, source, target, grant, session, envelope, authorization, compatibility, effect, discovery, daemon, io, relay } = await fixture();
        expect(await relay()).toMatchObject({ kind: 'response', prepared: { response: { execution: { ok: true } } } });
        expect(await relay(false)).toMatchObject({ kind: 'response', prepared: { response: { execution: { ok: true } } } });
        const method = `${source.id}:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`;
        const params = 'sealed-own-session';
        const execution = { v: 1 as const, authorization, effectActionId: 'session.handoff', target: envelope.target,
            installationId: source.installationId!, machineSignature: signExternalActionMachineRpcRequestV1({
                authorizationToken: authorization.token, effectActionId: 'session.handoff', target: envelope.target,
                installationId: source.installationId!, event: SOCKET_RPC_EVENTS.CALL, method,
                requestId: envelope.requestId, params, privateKey: keys.secretKey }) };
        const caller = createAuthenticatedFakeSocket({ id: 'fx14-caller', data: { userId: bob.id, clientType: 'user-scoped', accountStoredContentCompatibility: compatibility } });
        registerSocketRpcHandlers({ userId: bob.id, socket: caller as unknown as Socket, io });
        const call = async (signed = true) => {
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params, requestId: envelope.requestId,
                ...(signed ? { externalActionExecution: execution } : {}) }, callback);
            return callback;
        };
        // A retry of the same signed root is retained work. A new request
        // must mint its own admission against the originally selected pair.
        const freshCall = async () => {
            const nextEnvelope = { ...envelope, requestId: randomUUID() };
            const nextAuthorization = await auth.mintExternalActionExecutionAuthorization({ accountId: bob.id,
                authentication: { kind: 'account', tokenEpoch: bob.tokenEpoch }, serverIdentityId: authorization.binding.serverIdentityId,
                machineId: source.id, actionId: 'session.handoff', requestId: nextEnvelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(nextEnvelope), target: nextEnvelope.target,
                handoffAdmission: authorization.binding.handoffAdmission! }, { input: nextEnvelope.input });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params, requestId: nextEnvelope.requestId,
                externalActionExecution: { ...execution, authorization: nextAuthorization,
                    machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: nextAuthorization.token,
                        effectActionId: 'session.handoff', target: nextEnvelope.target, installationId: source.installationId!,
                        event: SOCKET_RPC_EVENTS.CALL, method, requestId: nextEnvelope.requestId, params, privateKey: keys.secretKey }) } }, callback);
            return callback;
        };
        expect(await call()).toHaveBeenCalledWith({ ok: true, result: { accepted: true } });
        expect(await freshCall()).toHaveBeenCalledWith({ ok: true, result: { accepted: true } });
        effect.mockClear();
        expect(await call(false)).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(effect).not.toHaveBeenCalled();
        for (const machine of [source, target]) {
            const side = machine.id === source.id ? 'source' : 'target';
            discovery.duringLatest = () => db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } });
            expect(await relay()).toMatchObject({ kind: 'response', prepared: { response: { execution: { ok: true } } } });
            expect(await db.machine.findUnique({ where: { id: machine.id }, select: { installationId: true } }), `${side} installation changed during discovery`)
                .not.toEqual({ installationId: machine.installationId });
            expect(effect).toHaveBeenCalled();
            effect.mockClear();
            await expect(freshCall(), `fresh admission after ${side} installation changed`).rejects.toMatchObject({ code: 'credential_scope_denied' });
            expect(effect).not.toHaveBeenCalled();
            await db.machine.update({ where: { id: machine.id }, data: { installationId: machine.installationId } });
            discovery.duringLatest = () => db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } });
            expect(await call()).toHaveBeenCalledWith({ ok: true, result: { accepted: true } });
            expect(effect).toHaveBeenCalled();
            effect.mockClear();
            await expect(freshCall()).rejects.toMatchObject({ code: 'credential_scope_denied' });
            expect(effect).not.toHaveBeenCalled();
            await db.machine.update({ where: { id: machine.id }, data: { installationId: machine.installationId } });
        }
        daemon.data.verifiedMachineInstallationId = randomUUID();
        expect(await relay()).toMatchObject({ kind: 'placement_error' });
        expect(await call()).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(effect).not.toHaveBeenCalled();
        daemon.data.verifiedMachineInstallationId = source.installationId;
        await db.session.update({ where: { id: session.id }, data: { accountId: alice.id } });
        expect(await relay(false)).toMatchObject({ kind: 'placement_error' });
        await expect(freshCall()).rejects.toMatchObject({ code: 'credential_scope_denied' });
        expect(effect).not.toHaveBeenCalled();
        await db.session.update({ where: { id: session.id }, data: { accountId: bob.id } });
        discovery.duringLatest = () => db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: { machineId: source.id, accountId: bob.id } } });
        expect(await relay()).toMatchObject({ kind: 'response', prepared: { response: { execution: { ok: true } } } });
        expect(effect).toHaveBeenCalled();
        effect.mockClear();
        await expect(freshCall()).rejects.toMatchObject({ code: 'credential_scope_denied' });
        expect(effect).not.toHaveBeenCalled();
        expect(await relay(false)).toMatchObject({ kind: 'placement_error' });
        await db.machineGrant.create({ data: { ...grant, principalKind: 'account' } });
        discovery.duringLatest = () => db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: { machineId: source.id, accountId: bob.id } } });
        expect(await call()).toHaveBeenCalledWith({ ok: true, result: { accepted: true } });
        expect(effect).toHaveBeenCalled();
        effect.mockClear();
        await expect(freshCall()).rejects.toMatchObject({ code: 'credential_scope_denied' });
        expect(await relay(false)).toMatchObject({ kind: 'placement_error' });
        expect(effect).not.toHaveBeenCalled();
        await db.machineGrant.create({ data: { ...grant, principalKind: 'account' } });
    });

    it('refuses offline signed handoff delivery while preserving live retained operation reads', async () => {
        const { source, discovery, effect, relay, listOperations } = await fixture();
        expect(await relay()).toMatchObject({ kind: 'response', prepared: { response: { execution: { ok: true } } } });
        effect.mockClear();
        await db.machine.update({ where: { id: source.id }, data: { active: false } });
        // The computer's live connection decides whether it can be reached (799838c144e).
        discovery.disconnected = true;
        expect(await relay()).toMatchObject({ kind: 'placement_error', code: 'target_unavailable',
            machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } });
        expect(effect).not.toHaveBeenCalled();
        discovery.disconnected = false;
        // Retained operation controls use the actual selected socket, even when
        // persistent daemon presence lags; they do not begin new native work.
        expect(await listOperations()).toMatchObject({ kind: 'response',
            prepared: { response: { execution: { ok: true, result: { items: [], nextCursor: null } } } } });
    });

    it('keeps the installed socket binding for an incumbent ephemeral runner without persistent Machine grants', async () => {
        const { source, daemon, effect, listOperations } = await fixture();
        await db.machine.update({ where: { id: source.id }, data: { kind: 'ephemeral_session_runner' } });
        expect(await listOperations()).toMatchObject({ kind: 'response', prepared: { response: { execution: { ok: true } } } });
        effect.mockClear();
        daemon.data.verifiedMachineInstallationId = randomUUID();
        expect(await listOperations()).toMatchObject({ kind: 'placement_error' });
        expect(effect).not.toHaveBeenCalled();
    });

    it('admits target bootstrap prepare/release for Can use requester via Home session.handoff source root while refusing raw, preflight, foreign target, and installation mismatches', async () => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sourceKeys = installationKeyPairFixture();
        const machineData = {
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
            active: true,
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] },
            },
        };
        const source = await db.machine.create({ data: { ...machineData, id: randomUUID(), accountId: requester.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(sourceKeys.publicKey) } });
        const target = await db.machine.create({ data: { ...machineData, id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const foreign = await db.machine.create({ data: { ...machineData, id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        await db.machineGrant.create({ data: { machineId: target.id, accountId: requester.id, accessLevel: 'view',
            createdByAccountId: custodian.id, principalKind: 'account' } });
        await db.machineGrant.create({ data: { machineId: foreign.id, accountId: requester.id, accessLevel: 'view',
            createdByAccountId: custodian.id, principalKind: 'account' } });
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: requester.id, sessionId: session.id, machineId: source.id, data: 'opaque' } });
        const envelope = { v: 1 as const, requestId: randomUUID(), target: { kind: 'machine' as const, machineId: source.id },
            handoffAdmission: { sessionId: session.id, sourceMachineId: source.id, targetMachineId: target.id },
            input: { sessionId: session.id, sourceMachineId: source.id, targetMachineId: target.id } };
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch },
            serverIdentityId: await getOrCreateServerIdentityId(),
            machineId: source.id,
            actionId: 'session.handoff',
            requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            target: envelope.target,
            handoffAdmission: { ...envelope.handoffAdmission,
                sourceInstallationId: source.installationId!, targetInstallationId: target.installationId! },
        }, { input: envelope.input });
        const compatibility = evaluateAccountStoredContentSocketCompatibility(currentAccountStoredContentCompatibilitySocketAuth).evaluation;
        const targetEffect = vi.fn(async () => ({ accepted: true }));
        const targetDaemon = { id: 'bl221-target', data: { clientType: 'machine-scoped', userId: custodian.id,
            machineId: target.id, verifiedMachineInstallationId: target.installationId, accountStoredContentCompatibility: compatibility },
            timeout: () => ({ emitWithAck: targetEffect }) };
        const foreignEffect = vi.fn(async () => ({ accepted: true }));
        const foreignDaemon = { id: 'bl221-foreign', data: { clientType: 'machine-scoped', userId: custodian.id,
            machineId: foreign.id, verifiedMachineInstallationId: foreign.installationId, accountStoredContentCompatibility: compatibility },
            timeout: () => ({ emitWithAck: foreignEffect }) };
        const io = createSocketRoomDiscoveryHarness(async room => {
            if (room === targetDaemon.id || room.startsWith(`rpc:${custodian.id}:${target.id}:`)) return [targetDaemon];
            if (room === foreignDaemon.id || room.startsWith(`rpc:${custodian.id}:${foreign.id}:`)) return [foreignDaemon];
            return [];
        });
        const caller = createAuthenticatedFakeSocket({ id: 'bl221-caller', data: {
            clientType: 'machine-scoped', userId: requester.id, machineId: source.id,
            verifiedMachineInstallationId: source.installationId, accountStoredContentCompatibility: compatibility,
        } });
        registerSocketRpcHandlers({ userId: requester.id, socket: caller as unknown as Socket, io });

        const callSigned = async (machineId: string, rpcMethod: string) => {
            const method = `${machineId}:${rpcMethod}`;
            const requestId = randomUUID();
            const params = { v: 1 };
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
                method, params, requestId,
                externalActionExecution: {
                    v: 1 as const, authorization, effectActionId: 'session.handoff.prepare_target',
                    target: envelope.target, installationId: source.installationId!,
                    machineSignature: signExternalActionMachineRpcRequestV1({
                        authorizationToken: authorization.token, effectActionId: 'session.handoff.prepare_target',
                        target: envelope.target, installationId: source.installationId!,
                        event: SOCKET_RPC_EVENTS.CALL, method, requestId, params, privateKey: sourceKeys.secretKey,
                    }),
                },
            }, callback);
            return callback;
        };
        const callRaw = async (machineId: string, rpcMethod: string) => {
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
                method: `${machineId}:${rpcMethod}`, params: { v: 1 }, requestId: randomUUID(),
            }, callback);
            return callback;
        };

        // Positive: Home-minted session.handoff source root admits target bootstrap prepare & release.
        expect(await callSigned(target.id, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE))
            .toHaveBeenCalledWith({ ok: true, result: { accepted: true } });
        expect(await callSigned(target.id, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE))
            .toHaveBeenCalledWith({ ok: true, result: { accepted: true } });
        expect(targetEffect).toHaveBeenCalledTimes(2);
        targetEffect.mockClear();

        // Negative: raw unsigned RPCs still refuse custodian_only.
        for (const rpcMethod of [RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
            RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE]) {
            expect(await callRaw(target.id, rpcMethod))
                .toHaveBeenCalledWith(expect.objectContaining({
                    ok: false, errorCode: 'RPC_FORBIDDEN',
                    failureCause: expect.objectContaining({ errorCode: 'custodian_only' }),
                }));
        }
        // Negative: replacement preflight remains continuation-only (not admitted by source root).
        expect(await callSigned(target.id, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT))
            .toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        // Negative: foreign target machine refused even when requester has a Can use grant on it.
        expect(await callSigned(foreign.id, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE))
            .toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(targetEffect).not.toHaveBeenCalled();
        expect(foreignEffect).not.toHaveBeenCalled();

        // Negative: rotated target installationId refused.
        await db.machine.update({ where: { id: target.id }, data: { installationId: randomUUID() } });
        expect(await callSigned(target.id, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE))
            .toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(targetEffect).not.toHaveBeenCalled();

        // Negative (BL221b): API-token session.handoff root with effectActionId 'session.handoff.prepare_target'
        // on a non-bootstrap RPC must refuse effect_family (must not bypass outside 'authentication' in binding).
        await db.machine.update({ where: { id: target.id }, data: { installationId: target.installationId } });
        const apiToken = await db.accountApiToken.create({
            data: {
                id: randomUUID(),
                accountId: requester.id,
                label: 'bl221b-token',
                displayPrefix: 'hpr_bl221b',
                secretDigest: randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''),
                accessGrant: API_TOKEN_FULL_GRANT_V1,
            },
        });
        const apiTokenAuth = await auth.mintExternalActionExecutionAuthorization({
            accountId: requester.id,
            principalId: requester.id,
            credentialId: apiToken.id,
            grant: API_TOKEN_FULL_GRANT_V1,
            serverIdentityId: await getOrCreateServerIdentityId(),
            machineId: source.id,
            actionId: 'session.handoff',
            requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            target: envelope.target,
            handoffAdmission: { ...envelope.handoffAdmission,
                sourceInstallationId: source.installationId!, targetInstallationId: target.installationId! },
        }, { input: envelope.input });
        const nonBootstrapMethod = `${source.id}:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`;
        const apiReqId = randomUUID();
        const apiCallback = vi.fn();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
            method: nonBootstrapMethod,
            params: { v: 1 },
            requestId: apiReqId,
            externalActionExecution: {
                v: 1 as const,
                authorization: apiTokenAuth,
                effectActionId: 'session.handoff.prepare_target',
                target: envelope.target,
                installationId: source.installationId!,
                machineSignature: signExternalActionMachineRpcRequestV1({
                    authorizationToken: apiTokenAuth.token,
                    effectActionId: 'session.handoff.prepare_target',
                    target: envelope.target,
                    installationId: source.installationId!,
                    event: SOCKET_RPC_EVENTS.CALL,
                    method: nonBootstrapMethod,
                    requestId: apiReqId,
                    params: { v: 1 },
                    privateKey: sourceKeys.secretKey,
                }),
            },
        }, apiCallback);
        expect(apiCallback).toHaveBeenCalledWith(expect.objectContaining({
            ok: false,
            errorCode: 'RPC_FORBIDDEN',
            failureCause: expect.objectContaining({ nativeErrorReason: 'effect_family' }),
        }));
    });
});
