import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1, signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  encodeReviewedActionChildHttpProofV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER,
    bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    type ReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilitySocketAuthV1 } from '@happier-dev/protocol';
import { SessionActionRpcOriginV1Schema, SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { createSignedDiscussionHttpFixture } from '@/app/api/routes/actions/discussionExecutionAuthorization.testkit';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createMachineTerminalTokenForTests } from '@/testkit/machineTerminal.testkit';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { verifyExternalActionMachineRpcExecution } from './externalActionExecutionAuthorization';
import { auth } from './auth';

describe('signed Session Agent readiness children', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-agent-readiness-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['terminal', 'account'] as const)('keeps a terminal Session root on its selected installation when the Account has two Machines (%s transport)', async transport => {
        const f = await createSignedDiscussionHttpFixture();
        try {
            const secondKey = installationKeyPairFixture();
            const second = await db.machine.create({ data: {
                id: randomUUID(), accountId: f.account.id, metadata: f.machine.metadata,
                dataEncryptionKey: f.machine.dataEncryptionKey, metadataVersion: 1,
                daemonState: null, daemonStateVersion: 0, installationId: randomUUID(),
                installationMlDsa65PublicKey: new Uint8Array(secondKey.publicKey),
            } });
            // The same terminal originates both requests, even when the second installation is selected.
            const terminalToken = await createMachineTerminalTokenForTests({ accountId: f.account.id, machineId: f.machine.id });
            for (const selected of [{ machine: f.machine, key: f.keyPair }, { machine: second, key: secondKey }]) {
                await db.machine.update({ where: { id: selected.machine.id }, data: { active: true, lastActiveAt: new Date(),
                    operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                        requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
                const input = { executionTarget: { serverId: await getOrCreateServerIdentityId(), machineId: selected.machine.id },
                    directory: { kind: 'path', path: '/workspace' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
                const envelope = { v: 1 as const, requestId: randomUUID(), target: { kind: 'machine' as const, machineId: selected.machine.id }, input };
                const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
                    headers: { authorization: `Bearer ${terminalToken}` }, payload: { v: 1, machineId: selected.machine.id, envelope } });
                expect(minted.statusCode, minted.body).toBe(200);
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
                expect(authorization.binding).toMatchObject({ machineId: selected.machine.id,
                    installationId: selected.machine.installationId, authentication: { kind: 'terminal' } });
                for (const nativeMethod of [RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, RPC_METHODS.SESSION_SPAWN_NEW]) {
                    const request = { method: `${selected.machine.id}:${nativeMethod}`, requestId: randomUUID(), params: input };
                    const execution = { v: 1 as const, authorization, effectActionId: 'session.spawn_new' as const,
                        target: envelope.target, installationId: selected.machine.installationId!,
                        machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                            effectActionId: 'session.spawn_new', target: envelope.target, installationId: selected.machine.installationId!,
                            ...request, privateKey: selected.key.secretKey }) };
                    const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
                        buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)).evaluation;
                    let received: SocketRpcRequestPayload | undefined;
                    // Socket.IO peers are the network boundary; issuance, both
                    // installation signatures and the Home router remain real.
                    const target = { id: randomUUID(), data: { clientType: 'machine-scoped', userId: f.account.id,
                        machineId: selected.machine.id, verifiedMachineInstallationId: selected.machine.installationId, accountStoredContentCompatibility },
                        timeout: () => ({ emitWithAck: async (_event: string, payload: SocketRpcRequestPayload) => {
                            received = payload;
                            return { selectedMachineId: selected.machine.id };
                        } }) };
                    const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room === `rpc:${f.account.id}:${request.method}` ? [target] : []);
                    const caller = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped', userId: f.account.id,
                        authTokenKind: transport, authAuthority: transport === 'terminal' ? 'account_automation' : 'present_user',
                        accountStoredContentCompatibility } }), { handshake: { auth: { token: transport === 'terminal' ? terminalToken : f.presentUserToken } } });
                    registerSocketRpcHandlers({ userId: f.account.id, socket: caller as unknown as Socket, io });
                    let response: unknown;
                    await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { ...request, externalActionExecution: execution },
                        (value: unknown) => { response = value; });
                    expect(response).toMatchObject({ ok: true, result: { selectedMachineId: selected.machine.id } });
                    expect(received?.callerAuthority).toBe('account_automation');
                    expect(received?.callerInputAuthorization?.binding).toMatchObject(authorization.binding);
                    await expect(verifyExternalActionMachineRpcExecution({ ...execution,
                        machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                            effectActionId: 'session.spawn_new', target: envelope.target, installationId: selected.machine.installationId!,
                            ...request, privateKey: selected.machine.id === second.id ? f.keyPair.secretKey : secondKey.secretKey }) }, request)).resolves.toBeNull();
                }
            }
        } finally { await f.app.close(); }
    });

    it('spends exact reviewed readiness children on the selected installation with requester Use access', async () => {
        const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id, { machineReads: true });
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ requesterExecutionIsolation: { protocolVersions: [1] },
                    externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id, machineId: f.machine.id, principal: { kind: 'account', accountId: f.account.id }, level: 'view' }));
            const rootInput = { executionTarget: { serverId: await getOrCreateServerIdentityId(), machineId: f.machine.id },
                directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
            const root = await f.mint('session.spawn_new', rootInput, true);
            const custodianToken = await auth.createToken(custodian.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            expect(root.binding.admittedMachineRole).toBe('use');
            const definitions = SESSION_AGENT_READINESS_CHILDREN_V1;
            const children = [
                { ...definitions.inventory, method: RPC_METHODS.CAPABILITIES_DETECT, input: { machineId: f.machine.id, agentId: 'codex', refresh: true } },
                { ...definitions.acquire, method: RPC_METHODS.DAEMON_AGENTS_INSTALL_START, input: { machineId: f.machine.id, agentId: 'codex', intent: 'install' } },
                { ...definitions.status, method: RPC_METHODS.DAEMON_AGENTS_INSTALL_READ, input: { machineId: f.machine.id, jobId: randomUUID(), waitForTerminal: true } },
            ];
            for (const child of children) {
                const reviewedChild = { actionId: child.action, role: child.role,
                    inputDigest: computeActionInputApprovalDigestV1(child.action, child.input) };
                // Home verifies opaque child bytes without opening E2EE content;
                // the installed receiver owns the reviewed-input digest check.
                const verify = (options: { reviewedChild?: ReviewedActionChildHttpProofV1; method?: string; signature?: string;
                    installationId?: string; params?: unknown } = {}) => {
                    const method = options.method ?? `${f.machine.id}:${child.method}`;
                    const params = options.params ?? 'opaque-child-input';
                    const installationId = options.installationId ?? f.machine.installationId!;
                    const requestId = randomUUID();
                    const signed = { authorizationToken: root.token, effectActionId: child.action, target: root.binding.target,
                        installationId, requestId, method, params, ...(options.reviewedChild ? { reviewedChild: options.reviewedChild } : {}) };
                    return verifyExternalActionMachineRpcExecution({ v: 1, authorization: root, effectActionId: child.action,
                        target: root.binding.target, installationId, ...(options.reviewedChild ? { reviewedChild: options.reviewedChild } : {}),
                        machineSignature: options.signature ?? signExternalActionMachineRpcRequestV1({ ...signed, privateKey: f.keyPair.secretKey }) },
                    { method, requestId, params });
                };
                const admitted = await verify({ reviewedChild });
                expect(admitted).toMatchObject({ effectActionId: child.action,
                    binding: { actionId: 'session.spawn_new', admittedMachineRole: 'use' },
                    sessionAgentReadinessAdmission: { role: 'use' } });
                if (!admitted?.sessionAgentReadinessAdmission) throw new Error('Expected the child machine admission');
                const { kind: _kind, ...context } = admitted.sessionAgentReadinessAdmission;
                const method = `${f.machine.id}:${child.method}`;
                const requestId = randomUUID();
                const params = 'opaque-child-input';
                const workspaceSyncSourceExecution = { method, requestId, params,
                    originalActionEnvelope: { v: 1 as const, requestId: root.binding.requestId, target: root.binding.target, input: rootInput },
                    externalActionExecution: { v: 1 as const, authorization: root, effectActionId: child.action, target: root.binding.target,
                        installationId: f.machine.installationId!, reviewedChild,
                        machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: root.token, effectActionId: child.action,
                            target: root.binding.target, installationId: f.machine.installationId!, reviewedChild, method, requestId, params,
                            privateKey: f.keyPair.secretKey }) } };
                const receive = (receiverContext = context, source = workspaceSyncSourceExecution) => {
                    const proof = signMachineInstallationProof({ payload: { version: 1, machineId: f.machine.id,
                        installationId: f.machine.installationId!, accountId: custodian.id,
                        rpcAdmission: { context: receiverContext, method, callerInputAuthorization: root, workspaceSyncSourceExecution: source } },
                        privateKey: f.keyPair.secretKey });
                    return f.app.inject({ method: 'POST', url: `/v1/machines/${f.machine.id}/admission/verify`,
                        headers: { authorization: `Bearer ${custodianToken}`, 'x-happier-account-stored-content-protocol': '2' },
                        payload: { v: 1, context: receiverContext, method, callerInputAuthorization: root, workspaceSyncSourceExecution: source, proof } });
                };
                const received = await receive();
                expect(received.statusCode, received.body).toBe(200);
                if (child.action === definitions.inventory.action) {
                    expect((await receive(context, { ...workspaceSyncSourceExecution, originalActionEnvelope: {
                        ...workspaceSyncSourceExecution.originalActionEnvelope, input: { ...rootInput,
                            directory: { kind: 'path', path: '/different-root' } } } })).statusCode).toBe(403);
                }
                if (child.action === definitions.inventory.action) {
                    await expect(verify({ reviewedChild,
                        method: `${f.machine.id}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}` }))
                        .resolves.toMatchObject({ effectActionId: child.action });
                }
                await expect(verify({ reviewedChild, method: `${f.machine.id}:${RPC_METHODS.BASH}` })).resolves.toBeNull();
                await expect(verify()).resolves.toBeNull();
                await expect(verify({ reviewedChild: { ...reviewedChild, role: 'unreviewed' } })).resolves.toBeNull();
                await expect(verify({ reviewedChild, method: `${randomUUID()}:${child.method}` })).resolves.toBeNull();
                await expect(verify({ reviewedChild, installationId: randomUUID() })).resolves.toBeNull();
                await expect(verify({ reviewedChild, signature: 'A'.repeat(4412) })).resolves.toBeNull();
                await expect(f.verify(root, { method: 'GET', path: `/v1/machines/${f.machine.id}`, reviewedChild }, child.action))
                    .resolves.toMatchObject({ effectActionId: child.action });
                const path = `/v1/machines/${f.machine.id}`;
                const response = await f.app.inject({ method: 'GET', url: path, headers: {
                    'x-happier-account-stored-content-protocol': '2',
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: child.action,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(root.binding.target),
                    [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
                        installationId: f.machine.installationId!, requestId: root.binding.requestId, target: root.binding.target,
                        effectActionId: child.action, reviewedChild, method: 'GET', path, privateKey: f.keyPair.secretKey }),
                } });
                expect(response.statusCode, response.body).toBe(200);
                await expect(f.verify(root, { method: 'GET', path: `/v1/machines/${randomUUID()}`, reviewedChild }, child.action)).resolves.toBeNull();
                await expect(f.verify(root, { method: 'GET', path: '/v1/machines', reviewedChild }, child.action)).resolves.toBeNull();
            }
        } finally { await f.app.close(); }
    });

    it.each([false, true])('respects readiness Action ceilings on a PAT (children granted: %s)', async granted => {
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, undefined, { allowedActionIds: ['session.spawn_new',
            ...(granted ? Object.values(SESSION_AGENT_READINESS_CHILDREN_V1).map(child => child.action) : [])] });
        try {
            const root = await f.mint('session.spawn_new', { executionTarget: { serverId: await getOrCreateServerIdentityId(), machineId: f.machine.id },
                directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
            for (const child of Object.values(SESSION_AGENT_READINESS_CHILDREN_V1)) {
                const method = `${f.machine.id}:${child.action === SESSION_AGENT_READINESS_CHILDREN_V1.inventory.action
                    ? RPC_METHODS.CAPABILITIES_DETECT : child.action === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action
                        ? RPC_METHODS.DAEMON_AGENTS_INSTALL_START : RPC_METHODS.DAEMON_AGENTS_INSTALL_READ}`;
                const reviewedChild = { actionId: child.action, role: child.role,
                    inputDigest: computeActionInputApprovalDigestV1(child.action, { machineId: f.machine.id }) };
                const requestId = randomUUID();
                const signed = { authorizationToken: root.token, effectActionId: child.action, target: root.binding.target,
                    installationId: f.machine.installationId!, requestId, method, params: 'opaque-child-input', reviewedChild };
                const rpc = await verifyExternalActionMachineRpcExecution({ v: 1, authorization: root, effectActionId: child.action,
                    target: root.binding.target, installationId: f.machine.installationId!, reviewedChild,
                    machineSignature: signExternalActionMachineRpcRequestV1({ ...signed, privateKey: f.keyPair.secretKey }) },
                { method, requestId, params: signed.params });
                const http = await f.verify(root, { method: 'GET', path: `/v1/machines/${f.machine.id}`, reviewedChild }, child.action);
                if (granted) {
                    expect(rpc).toMatchObject({ effectActionId: child.action });
                    expect(http).toMatchObject({ effectActionId: child.action });
                } else {
                    expect(rpc).toBeNull();
                    expect(http).toBeNull();
                }
            }
        } finally { await f.app.close(); }
    });

    it('admits a native Copy readiness child only on the original Machine for its exact read', async () => {
        const f = await createSignedDiscussionHttpFixture();
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, lastActiveAt: new Date(),
                operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            const session = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
            await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id,
                sessionId: session.id, data: 'opaque-key' } });
            const serverIdentityId = await getOrCreateServerIdentityId();
            const envelope = { v: 1 as const, requestId: randomUUID(), target: { kind: 'machine' as const, machineId: f.machine.id },
                input: { source: { kind: 'artifact', serverId: serverIdentityId, artifactId: randomUUID() },
                    expectedVersion: '1.0.0', expectedRevision: 1, setup: { software: [], accounts: [], mcpServers: [] },
                    creation: { executionTarget: { serverId: serverIdentityId, machineId: f.machine.id }, creationKey: randomUUID(),
                        directory: { kind: 'path', path: '/workspace' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } };
            const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: envelope.requestId,
                caller: { kind: 'session', sessionId: session.id, starterDepth: 1, turnDepth: 2 },
                sourceTurnId: randomUUID(), callerPermissionMode: 'default',
                causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
            // Session publisher discovery is the network boundary. Minting, the
            // source and effect signatures, and Home admission use real owners.
            const resolveCurrentSessionMachine = async ({ accountId, sessionId: sourceSessionId }: { accountId: string; sessionId: string }) =>
                accountId === f.account.id && sourceSessionId === session.id ? f.machine.id : null;
            const authorization = await auth.mintExternalActionExecutionAuthorization({
                accountId: f.account.id, serverIdentityId, machineId: f.machine.id, actionId: 'template.instantiate',
                target: envelope.target, requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                authentication: { kind: 'account', tokenEpoch: f.account.tokenEpoch }, sessionActionOrigin,
                sessionActionSource: { machineId: f.machine.id, installationId: f.machine.installationId! },
            }, { resolveCurrentSessionMachine });
            const child = SESSION_AGENT_READINESS_CHILDREN_V1.inventory;
            const reviewedChild = { actionId: child.action, role: child.role,
                inputDigest: computeActionInputApprovalDigestV1(child.action, { machineId: f.machine.id, agentId: 'codex', refresh: true }) };
            const verify = (options: { method?: string; machineId?: string | null; installationId?: string;
                witness?: ReviewedActionChildHttpProofV1; effect?: typeof child.action | 'template.instantiate' } = {}) => {
                const rpc = options.method ?? RPC_METHODS.CAPABILITIES_DETECT;
                const method = options.machineId === null ? rpc : `${options.machineId ?? f.machine.id}:${rpc}`;
                const requestId = randomUUID();
                const params = 'opaque-child-input';
                const signed = { authorizationToken: authorization.token, effectActionId: options.effect ?? child.action,
                    target: envelope.target, installationId: options.installationId ?? f.machine.installationId!, method, requestId, params,
                    ...(options.witness ? { reviewedChild: options.witness } : {}) };
                return verifyExternalActionMachineRpcExecution({ v: 1, authorization, effectActionId: signed.effectActionId,
                    target: signed.target, installationId: signed.installationId,
                    ...(options.witness ? { reviewedChild: options.witness } : {}),
                    machineSignature: signExternalActionMachineRpcRequestV1({ ...signed, privateKey: f.keyPair.secretKey }) },
                { method, requestId, params, resolveCurrentSessionMachine });
            };
            await expect(verify({ witness: reviewedChild })).resolves.toMatchObject({ effectActionId: child.action,
                binding: { actionId: 'template.instantiate', machineId: f.machine.id }, sessionAgentReadinessAdmission: { machineId: f.machine.id } });
            await expect(verify()).resolves.toBeNull();
            await expect(verify({ effect: 'template.instantiate' })).resolves.toMatchObject({
                effectActionId: 'template.instantiate',
                binding: { actionId: 'template.instantiate', machineId: f.machine.id },
            });
            await expect(verify({ effect: 'template.instantiate', machineId: randomUUID() })).resolves.toBeNull();
            await expect(verify({ effect: 'template.instantiate', machineId: null })).resolves.toBeNull();
            await expect(verify({ effect: 'template.instantiate', installationId: randomUUID() })).resolves.toBeNull();
            await expect(verify({ effect: 'template.instantiate', witness: { ...reviewedChild, role: 'unreviewed' } })).resolves.toBeNull();
            await expect(verify({ effect: 'template.instantiate', method: RPC_METHODS.BASH })).resolves.toBeNull();
            await expect(verify({ effect: 'template.instantiate',
                method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE })).resolves.toBeNull();
            await expect(verify({ witness: reviewedChild, machineId: randomUUID() })).resolves.toBeNull();
            await expect(verify({ witness: reviewedChild, method: RPC_METHODS.BASH })).resolves.toBeNull();
            await expect(verify({ witness: { ...reviewedChild, role: 'unreviewed' } })).resolves.toBeNull();
        } finally { await f.app.close(); }
    });

    it.each(['person', 'api_token'] as const)('spends a reviewed plugin Session start only on its admitted installation (%s)', async transport => {
        const f = await createSignedDiscussionHttpFixture();
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, lastActiveAt: new Date(),
                operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            const rootInput = { action: { pluginId: 'happier.triage', localId: 'sessions/start-entry-v1' }, input: {} };
            const authorization = await f.mint(ACTION_INVOKE_ACTION_ID_V1, rootInput, transport === 'person');
            const effectActionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
            const reviewedChild = { actionId: effectActionId, role: 'actions.execute',
                inputDigest: computeActionInputApprovalDigestV1(effectActionId, { directory: { kind: 'path', path: '/workspace' } }) };
            const refusals: string[] = [];
            function verify(machineId: string, installationId: string, child?: ReviewedActionChildHttpProofV1) {
                const method = `${machineId}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`;
                const requestId = randomUUID();
                const params = 'opaque-directory';
                const target = authorization.binding.target;
                const proof = { authorizationToken: authorization.token, effectActionId, target, installationId,
                    method, requestId, params, ...(child ? { reviewedChild: child } : {}) };
                return verifyExternalActionMachineRpcExecution({ v: 1, authorization, effectActionId, target, installationId,
                    ...(child ? { reviewedChild: child } : {}),
                    machineSignature: signExternalActionMachineRpcRequestV1({ ...proof, privateKey: f.keyPair.secretKey }) },
                { method, requestId, params, onRefusal: phase => { refusals.push(phase); } });
            }
            const installationId = f.machine.installationId!;
            await expect(verify(f.machine.id, installationId, reviewedChild)).resolves.toMatchObject({ effectActionId,
                binding: { accountId: f.account.id, machineId: f.machine.id } });
            await expect(verify(f.machine.id, installationId)).resolves.toBeNull();
            expect(refusals).toEqual(['effect_family']);
            await expect(verify(f.machine.id, installationId, { ...reviewedChild, role: 'unreviewed' })).resolves.toBeNull();
            await expect(verify(randomUUID(), installationId, reviewedChild)).resolves.toBeNull();
            await expect(verify(f.machine.id, randomUUID(), reviewedChild)).resolves.toBeNull();
        } finally { await f.app.close(); }
    });

    it('refuses contributed Start admission on another Account’s Machine and with Can use alone', async () => {
        const owner = await createSignedDiscussionHttpFixture();
        const guest = await createSignedDiscussionHttpFixture();
        try {
            await db.machine.update({ where: { id: owner.machine.id }, data: { active: true, lastActiveAt: new Date(),
                operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            const requestAdmission = () => guest.app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
                headers: { authorization: `Bearer ${guest.presentUserToken}` },
                payload: { v: 1, machineId: owner.machine.id, envelope: { v: 1, requestId: randomUUID(),
                    target: { kind: 'machine', machineId: owner.machine.id },
                    input: { action: { pluginId: 'happier.triage', localId: 'sessions/start-entry-v1' }, input: {} } } } });
            const foreign = await requestAdmission();
            expect(foreign.statusCode, foreign.body).toBe(409);
            expect(foreign.json()).toMatchObject({ code: 'target_unavailable' });
            const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: owner.account.id, machineId: owner.machine.id,
                principal: { kind: 'account', accountId: guest.account.id }, level: 'view' }));
            expect(grant.kind).toBe('saved');
            const guestOnly = await requestAdmission();
            expect(guestOnly.statusCode, guestOnly.body).toBe(403);
            expect(guestOnly.json()).toMatchObject({ failureCause: { errorCode: 'machine_manage_required' } });
        } finally {
            await Promise.all([owner.app.close(), guest.app.close()]);
        }
    });

    it('forwards the original signed readiness child through the real Home RPC router', async () => {
        const f = await createSignedDiscussionHttpFixture();
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, lastActiveAt: new Date(),
                operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            const rootInput = { executionTarget: { serverId: await getOrCreateServerIdentityId(), machineId: f.machine.id },
                directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
            const authorization = await f.mint('session.spawn_new', rootInput, true);
            const originalActionEnvelope = { v: 1 as const, requestId: authorization.binding.requestId,
                target: authorization.binding.target, input: rootInput };
            const child = SESSION_AGENT_READINESS_CHILDREN_V1.inventory;
            const reviewedChild = { actionId: child.action, role: child.role,
                inputDigest: computeActionInputApprovalDigestV1(child.action, { machineId: f.machine.id, agentId: 'codex', refresh: true }) };
            const method = `${f.machine.id}:${RPC_METHODS.CAPABILITIES_DETECT}`;
            const requestId = randomUUID();
            const params = 'opaque-child-input';
            const signed = { authorizationToken: authorization.token, effectActionId: child.action,
                target: authorization.binding.target, installationId: f.machine.installationId!, method, requestId, params, reviewedChild };
            const externalActionExecution = { v: 1 as const, authorization, effectActionId: child.action,
                target: authorization.binding.target, installationId: f.machine.installationId!, reviewedChild,
                machineSignature: signExternalActionMachineRpcRequestV1({ ...signed, privateKey: f.keyPair.secretKey }) };
            const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
                buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)).evaluation;
            let received: SocketRpcRequestPayload | undefined;
            // Only the Socket.IO network peers are substituted. Root issuance,
            // signatures, router admission and the forwarding owner stay real.
            const target = { id: randomUUID(), data: { clientType: 'machine-scoped', userId: f.account.id,
                machineId: f.machine.id, verifiedMachineInstallationId: f.machine.installationId, accountStoredContentCompatibility },
                timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => {
                    received = request;
                    return { ready: true };
                } }) };
            const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room === `rpc:${f.account.id}:${method}` ? [target] : []);
            const caller = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped', userId: f.account.id,
                authTokenKind: 'account', accountStoredContentCompatibility } }), { handshake: { auth: { token: f.presentUserToken } } });
            registerSocketRpcHandlers({ userId: f.account.id, socket: caller as unknown as Socket, io });
            let response: unknown;
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, requestId, params, originalActionEnvelope, externalActionExecution },
                (value: unknown) => { response = value; });
            expect(response).toMatchObject({ ok: true, result: { ready: true } });
            expect(received).toMatchObject({ callerInputAuthorization: authorization, callerAuthority: 'present_user',
                workspaceSyncSourceExecution: { originalActionEnvelope, externalActionExecution } });
        } finally { await f.app.close(); }
    });
});
