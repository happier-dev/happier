import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import fastify from 'fastify';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    bindExternalActionExecutionAuthorizationHttpPathV1,
    bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
    ExternalActionExecutionAuthorizationVerifyRequestV1Schema,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  decodeExternalActionHttpBodyV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectExternalActionMachineReachDeniedV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { prepareExternalActionRequesterAccountAuthorizationResult } from '@/api/externalActionExecutionAuthorization';
import { projectSessionActionIssuerRefusal } from '@/api/externalActionIssuerRefusal';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { projectAdmittedExternalActionMachineContext } from '@/daemon/externalActions/execution';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { registerDaemonProcessesRpcHandlers } from '@/rpc/handlers/daemonProcesses';
import type { MachineResourceRpcTarget } from '@/rpc/handlers/machineResourceRpcAdmission';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import type { MachineProcessesView } from './createMachineProcessesView';

const actionId = 'machines.processes.list';
const serverHttpBaseUrl = 'https://session-resources.example.test';

export function createSessionProcessSummaryAgentFixture({ view, target }: Readonly<{
    view: MachineProcessesView;
    target: MachineResourceRpcTarget;
}>) {
    const app = fastify();
    const { serverId, machineId, installationId, custodianAccountId } = target;
    const keys = installationKeyPairFixture();
    const credentialsFor = (accountId: string) => ({
        token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: null,
    });
    const sessions = new Map([['s', 'member'], ['outsider-session', 'outsider']]);
    const machineTarget = { kind: 'machine' as const, machineId };
    const manager = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain' });
    registerDaemonProcessesRpcHandlers(manager, { view, target: () => target });
    const receivedAccounts: string[] = [];
    const issued = new Map<string, unknown>();

    // The test Home provides account and grant responses over HTTP. The Session
    // host creates the actual caller origin and signs the finite Action envelope.
    app.get<{ Params: { sessionId: string } }>('/v2/sessions/:sessionId', async (request, reply) => {
        const { sessionId } = request.params;
        const accountId = sessions.get(sessionId);
        if (!accountId) return reply.code(404).send({ error: 'Session not found' });
        const credentials = credentialsFor(accountId);
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        const metadata = buildSessionMetadataEnvelopeCreateFields({
            writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
            credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
            metadata: createTestMetadata({ machineId, permissionMode: 'yolo' }),
        });
        return { session: createSessionRecordFixture({ id: sessionId, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
            encryptionMode: 'plain', metadataLayoutVersion: metadata.metadataLayoutVersion,
            metadata: metadata.sharedMetadata.ciphertext, ownerMetadata: metadata.ownerMetadata }) };
    });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.post(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), async (request, reply) => {
        const minted = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
        const caller = minted.sessionActionOrigin?.caller;
        const accountId = caller?.kind === 'session' ? sessions.get(caller.sessionId) : undefined;
        if (!accountId) throw new Error('Expected the signed agent Session origin');
        expect(request.headers.authorization).toBe(`Bearer ${credentialsFor(accountId).token}`);
        expect(minted.installationProof).toBeDefined();
        expect(minted.envelope.target).toEqual(machineTarget);
        if (accountId !== 'member') {
            return reply.code(403).send(projectExternalActionMachineReachDeniedV1(
                { rule: { kind: 'machines', machineIds: [] } }, minted.envelope.requestId));
        }
        const grant = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: minted.envelope.requestId, binding: {
            serverIdentityId: serverId, accountId, custodianAccountId, machineId, installationId, actionId,
            authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', admittedMachineRole: 'use',
            requestId: minted.envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(minted.envelope),
            target: machineTarget, sessionActionOrigin: minted.sessionActionOrigin, sessionActionSource: minted.sessionActionSource,
        } });
        issued.set(grant.binding.requestId, grant.binding);
        return grant;
    });
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async request => {
        const frame = decodeExternalActionHttpBodyV1(request.body);
        const proof = ExternalActionExecutionAuthorizationVerifyRequestV1Schema.parse(frame?.body ?? request.body);
        const binding = proof.binding;
        if (!binding) throw new Error('Expected the issued Machine access binding');
        expect(binding).toEqual(issued.get(binding.requestId));
        const headers = frame?.headers ?? request.headers;
        const token = headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        const signature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        expect(token).toBe(binding.requestId);
        expect(typeof token === 'string' && typeof signature === 'string' && verifyExternalActionMachineRequestV1({
            authorizationToken: token, effectActionId: binding.actionId, target: binding.target, installationId: binding.installationId,
            requestId: binding.requestId, method: 'POST', path: request.url, body: proof, publicKey: keys.publicKey, signature,
        })).toBe(true);
        return { ok: true };
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    return {
        receivedAccounts,
        async execute(accountId: string, sessionId: string, input: Readonly<Record<string, string>>) {
            const credentials = credentialsFor(accountId);
            const isCurrent = async () => sessions.get(sessionId) === accountId;
            const installed = credentialsFor(custodianAccountId);
            const actionExecutor = createCliActionExecutor({ token: installed.token, credentials: installed, sessionId, mode: 'plain', ctx: null,
                serverId, serverIdentityId: serverId, serverHttpBaseUrl, externalActionMachineInstallationId: installationId,
                externalActionMachineRequestPrivateKey: keys.secretKey,
                machineActionDirectTargetTransport: { machineId, invoke: async (method, request, options) => {
                    const received = options?.rpcContext?.machineAdmission?.actorAccountId;
                    if (received) receivedAccounts.push(received);
                    return await manager.invokeLocal(method, request, options);
                } },
            });
            const execute = createDaemonSessionAccountActionExecutor({ token: credentials.token, credentials, serverId, serverHttpBaseUrl,
                machineId, readAccountEncryptionMode: async () => 'plain',
                createExecutor: () => ({ ...actionExecutor,
                    execute: (id, value, context) => actionExecutor.execute(id, value,
                        projectAdmittedExternalActionMachineContext(context, machineId, 'plain')) }),
                prepareExternalActionAuthorization: async ({ operation, sessionActionOrigin, isCallerCurrent, authority }) => {
                    const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({ ...operation, target: machineTarget,
                        machineId, sourceMachineId: machineId, accountId, accountEncryptionMode: 'plain', tokenEpochHint: 0,
                        token: credentials.token, serverId, serverIdentityId: serverId, serverHttpBaseUrl, installationId,
                        privateKey: keys.secretKey, sessionActionOrigin, isCurrent: isCallerCurrent, signal: authority.signal });
                    if ('ok' in prepared) return projectSessionActionIssuerRefusal(prepared, machineId, authority.signal);
                    const authorization = await projectRequesterAccountActionAuthorization({ authorization: prepared.authorization,
                        serverIdentityId: serverId, bootstrap: { credentials, attribution: { accountId, machineId, installationId, serverId },
                            serverHttpBaseUrl, isCurrent, getBoundSessionId: () => sessionId }, signal: authority.signal });
                    if (!authorization) throw new Error('Expected the original requester projection');
                    return { authorization, target: machineTarget, originalActionEnvelope: prepared.envelope,
                        verifyMachineAdmissionCurrent: isCallerCurrent };
                },
            });
            return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => execute({ kind: 'action.execute', actionId, input,
                requestId: randomUUID(), surface: 'agent',
                witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
                    callerPermissionMode: 'yolo', agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
            }, { sessionId, isCurrent }));
        },
        async close() { restoreHttp(); await app.close(); },
    };
}
