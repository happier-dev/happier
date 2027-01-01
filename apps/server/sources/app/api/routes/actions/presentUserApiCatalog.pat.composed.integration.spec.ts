import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1, signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import Fastify from 'fastify';
import { type ZodTypeProvider } from 'fastify-type-provider-zod';
import { decodeBase64 } from 'privacy-kit';
import { Server } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { DECISION_ACTION_IDS, TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS } from '@happier-dev/protocol/actions/decisionAuthority';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  ExternalActionHttpErrorSchema,
  ExternalActionDaemonDispatchRequestSchema,
  createExternalActionDaemonDispatchResponseV1,
  prepareExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { auth } from '@/app/auth/auth';
import { verifyExternalActionMachineRpcExecution } from '@/app/auth/externalActionExecutionAuthorization';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SESSION_CREATION_AUTHORIZATION_HEADER_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { buildSessionActionChildCreationProofPayloadV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerMachineAdmissionRoutes } from '@/app/api/routes/machines/registerMachineAdmissionRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readActiveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { db } from '@/storage/db';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { admitHeadlessAction } from './headlessActionAdmission';
import { readExternalActionRequestPrincipal } from './requestPrincipal';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

// Old decision and conversational exceptions are policy-owned. Every other
// present-user API declaration must remain unavailable to even a full PAT.
const exceptions = new Set<string>([...DECISION_ACTION_IDS, ...TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS]);
const presentUserApiSpecs = listActionSpecs().filter(spec => spec.surfaces.api === true
    && spec.requiredAuthority === 'present_user' && !exceptions.has(spec.id));
const controlActionId = 'teams.list' as const;
const { verifyExternalActionExecutionAuthorizationCurrent } = await import('../../../../../../cli/src/api/externalActionExecutionAuthorization');
const { runExternalActionPhase } = await import('../../../../../../cli/src/daemon/externalActions/externalActionPhase');

function createAuthenticatedApp() {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    return typed;
}

async function createPatFixture() {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
        label: await preparePlainAccountApiTokenLabel(account.id, 'Full catalog refusal'), grant: API_TOKEN_FULL_GRANT_V1 });
    return { account, pat, headers: { authorization: `Bearer ${pat.token}` } };
}

async function createMachineFixture(accountId: string) {
    const keys = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId,
        installationId, installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), active: true,
        metadata: encodePlainMachineStoredContent({ host: 'catalog-refusal', platform: 'linux' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
    } });
    return { keys, installationId, machine, target: { kind: 'machine' as const, machineId: machine.id } };
}

describe('present-user API catalog with genuinely issued PATs', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-present-user-api-catalog-',
            initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0' } });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    it('preserves the typed refusal through the external Action route and receiving executor', async () => {
        const fixture = await createPatFixture();
        const machineFixture = await createMachineFixture(fixture.account.id);
        const io = new Server();
        const app = createAuthenticatedApp();
        // Only Socket delivery is substituted. Home authenticates and mints the
        // real credential; the real executor owns the receiving authority floor.
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io,
            sessionPublisherPresence: createSessionPublisherPresence(), forwardRpc: async ({ callParams }) => {
                const request = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
                const authorization = request.executionAuthorization;
                if (!authorization || !('grant' in request.principal) || request.envelope.v !== 1)
                    throw new Error('Expected real PAT authorization and plain envelope');
                const principal = request.principal;
                // No effect ports are installed: refusal must precede every native effect.
                const executor = createActionExecutor({} satisfies ActionExecutorDeps);
                const spec = listActionSpecs().find(candidate => candidate.id === request.actionId);
                if (!spec) throw new Error('Expected catalog Action');
                const execution = await executor.execute(spec.id, request.envelope.input, {
                    surface: 'api', authority: principal.authority, runtimeAccountId: principal.accountId,
                    externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
                    externalActionCredential: { accountId: principal.accountId, principalId: principal.principalId,
                        credentialId: principal.credentialId, grant: principal.grant },
                });
                return { ok: true, result: createExternalActionDaemonDispatchResponseV1(
                    prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: request.actionId,
                        requestId: request.envelope.requestId, execution })) };
            } }) });
        io.attach(app.server);
        try {
            expect(presentUserApiSpecs).not.toHaveLength(0);
            for (const spec of presentUserApiSpecs) {
                const response = await app.inject({ method: 'POST', url: `/v1/actions/${spec.id}`,
                    headers: fixture.headers, payload: { v: 1, requestId: crypto.randomUUID(), target: machineFixture.target, input: {} } });
                if (response.statusCode === 200) {
                    expect(response.json(), `${spec.id}: ${response.body}`)
                        .toMatchObject({ execution: { ok: false, errorCode: 'present_user_required' } });
                } else {
                    expect(ExternalActionHttpErrorSchema.parse(response.json()), `${spec.id}: ${response.body}`)
                        .toMatchObject({ error: 'present_user_required' });
                }
            }
        } finally { await new Promise<void>(resolve => { io.close(() => resolve()); }); await app.close(); }
    });

    it('preserves the policy refusal in requestPrincipal after real bearer authentication', async () => {
        const fixture = await createPatFixture();
        const app = createAuthenticatedApp();
        app.post<{ Params: { actionId: string } }>('/test/principal/:actionId', {
            config: { allowApiToken: true, allowScopedApiToken: true }, preHandler: app.authenticate,
        }, async request => {
            const principal = readExternalActionRequestPrincipal(request, request.params.actionId);
            if (typeof principal === 'string') return { error: principal };
            const spec = listActionSpecs().find(candidate => candidate.id === request.params.actionId);
            if (!spec || !principal) throw new Error('Expected real authenticated PAT principal');
            const admission = await admitHeadlessAction({ actionId: spec.id, actionInput: {}, principal, surface: 'api' });
            return admission.ok ? { admitted: true, authority: principal.authority } : { error: admission.errorCode };
        });
        try {
            const control = await app.inject({ method: 'POST', url: `/test/principal/${controlActionId}`, headers: fixture.headers });
            expect(control.json()).toEqual({ admitted: true, authority: 'account_automation' });
            for (const spec of presentUserApiSpecs) {
                const response = await app.inject({ method: 'POST', url: `/test/principal/${spec.id}`, headers: fixture.headers });
                expect(response.json(), spec.id).toEqual({ error: 'present_user_required' });
            }
        } finally { await app.close(); }
    });

    it('refuses the full catalog through headless admission with the authenticator-produced principal', async () => {
        const fixture = await createPatFixture();
        const app = createAuthenticatedApp();
        app.post<{ Params: { actionId: string } }>('/test/headless/:actionId', {
            config: { allowApiToken: true, allowScopedApiToken: true }, preHandler: app.authenticate,
        }, async request => {
            const spec = listActionSpecs().find(candidate => candidate.id === request.params.actionId);
            if (!spec || !request.apiTokenPrincipal) throw new Error('Expected authenticated catalog Action');
            const admission = await admitHeadlessAction({ actionId: spec.id, actionInput: {},
                principal: request.apiTokenPrincipal, surface: 'api' });
            return admission.ok ? { admitted: true } : { error: admission.errorCode };
        });
        try {
            const control = await app.inject({ method: 'POST', url: `/test/headless/${controlActionId}`, headers: fixture.headers });
            expect(control.json()).toEqual({ admitted: true });
            for (const spec of presentUserApiSpecs) {
                const response = await app.inject({ method: 'POST', url: `/test/headless/${spec.id}`, headers: fixture.headers });
                expect(response.json(), spec.id).toEqual({ error: 'present_user_required' });
            }
        } finally { await app.close(); }
    });

    it('preserves present_user_required through signed execution authorization and authentication', async () => {
        const fixture = await createPatFixture();
        const principal = await auth.verifyPat(fixture.pat.token);
        if (!principal.ok) throw new Error('Expected persisted full-grant PAT');
        const { keys, installationId, machine, target } = await createMachineFixture(fixture.account.id);
        const serverIdentityId = await getOrCreateServerIdentityId();
        const io = new Server();
        const app = createAuthenticatedApp();
        registerAccountEncryptionRoutes(app);
        registerSessionCreateOrLoadRoute(app);
        registerMachineAdmissionRoutes(app);
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io,
            sessionPublisherPresence: createSessionPublisherPresence() }) });
        io.attach(app.server);
        // The installed receiver's Account socket transports the PAT-bound proof.
        // Its identity comes from a real credential, never a fixture principal.
        io.use(async (socket, next) => {
            const credential = await auth.verifyToken(socket.handshake.auth.token);
            if (!credential) return next(new Error('Expected authenticated receiver transport'));
            Object.assign(socket.data, { userId: credential.userId, clientType: 'user-scoped',
                authTokenKind: credential.authTokenKind, authAuthority: credential.authority,
                tokenEpoch: credential.tokenEpoch });
            registerSocketRpcHandlers({ userId: credential.userId, io, socket });
            next();
        });
        let rpcSocket: ReturnType<typeof ioClient> | undefined;
        try {
            const transportToken = await auth.createToken(fixture.account.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
            rpcSocket = ioClient(endpoint, { transports: ['websocket'], auth: { token: transportToken }, autoConnect: false });
            await new Promise<void>((resolve, reject) => {
                rpcSocket!.once('connect', resolve).once('connect_error', reject).connect();
            });
            for (const actionId of [controlActionId, ...presentUserApiSpecs.map(spec => spec.id)]) {
                const envelope = { v: 1 as const, requestId: crypto.randomUUID(), target, input: { machineId: machine.id } };
                // A proof is a transport credential, not an executed effect. Its real
                // verifier must still enforce the policy owner's execution floor.
                const authorization = await auth.mintExternalActionExecutionAuthorization({
                    accountId: principal.accountId, principalId: principal.principalId, credentialId: principal.credentialId,
                    grant: principal.grant, serverIdentityId, actionId, machineId: machine.id, target,
                    requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                });
                const url = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
                const payload = { v: 1 };
                const response = await app.inject({ method: 'POST', url, payload, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId: actionId, target, installationId,
                        requestId: envelope.requestId, method: 'POST', path: url, body: payload, privateKey: keys.secretKey }),
                } });
                if (actionId === controlActionId) {
                    expect(response.statusCode, response.body).toBe(200);
                } else {
                    expect(response.statusCode, response.body).toBe(403);
                    expect(ExternalActionHttpErrorSchema.parse(response.json())).toMatchObject({ error: 'present_user_required' });
                }
                if (actionId === controlActionId || actionId === 'discussion.create') {
                    // Verify through the receiving daemon's actual HTTP client and
                    // phase mapper. The raw response above already proves Home's code.
                    const current = await runExternalActionPhase('effect_root_currentness', machine.id,
                        () => verifyExternalActionExecutionAuthorizationCurrent({ authorization, effectActionId: actionId,
                            target, privateKey: keys.secretKey, installationId, serverHttpBaseUrl: endpoint }));
                    expect(current, actionId).toMatchObject(actionId === controlActionId
                        ? { ok: true, value: true } : { ok: false, executionFailure: { errorCode: 'present_user_required' } });
                }
                const domainPath = '/v1/account/encryption/currentness';
                // This domain read is a valid installed-codec purpose for this
                // representative root; specialized discussion roots use other routes.
                const domainResponse = actionId === controlActionId || actionId === 'actions.policy.set'
                    ? await app.inject({ method: 'GET', url: domainPath, headers: {
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId: actionId, target, installationId,
                        requestId: envelope.requestId, method: 'GET', path: domainPath, privateKey: keys.secretKey }),
                } }) : null;
                const rpcMethod = `${machine.id}:${actionId}`;
                let rpcFailure: ActionExecuteFailure | undefined;
                const rpcExecution = {
                    v: 1, authorization, effectActionId: actionId, target, installationId,
                    machineSignature: signExternalActionMachineRpcRequestV1({
                        authorizationToken: authorization.token, effectActionId: actionId, target, installationId,
                        event: SOCKET_RPC_EVENTS.CALL, method: rpcMethod, requestId: envelope.requestId,
                        privateKey: keys.secretKey }),
                } as const;
                const rpc = await verifyExternalActionMachineRpcExecution(rpcExecution, { method: rpcMethod, requestId: envelope.requestId,
                    onRefusal: (_phase, failure) => { if (failure) rpcFailure = failure; } });
                if (actionId === controlActionId) {
                    expect(domainResponse?.statusCode, domainResponse?.body).toBe(200);
                    expect(rpc).not.toBeNull();
                } else {
                    if (domainResponse) {
                        expect.soft(domainResponse.statusCode, `${actionId}: ${domainResponse.body}`).toBe(403);
                        expect.soft(domainResponse.json(), actionId).toMatchObject({ error: 'present_user_required' });
                    }
                    expect.soft(rpc, actionId).toBeNull();
                    expect.soft(rpcFailure, actionId).toMatchObject({ errorCode: 'present_user_required' });
                    const socketResponse = await rpcSocket.emitWithAck(SOCKET_RPC_EVENTS.CALL, {
                        method: rpcMethod, requestId: envelope.requestId, externalActionExecution: rpcExecution,
                    });
                    expect.soft(socketResponse, actionId).toMatchObject({ ok: false, effectAttempted: false,
                        failureCause: { errorCode: 'present_user_required' } });
                    if (actionId === 'discussion.second_opinion.start') {
                        const method = `${machine.id}:${RPC_METHODS.SESSION_SPAWN_NEW}`;
                        // Opaque child operands are decoded by the installed receiver;
                        // Home must refuse the PAT root before trusting that operand.
                        const params = 'opaque-installed-receiver-input';
                        const childExecution = { ...rpcExecution, effectActionId: 'session.spawn_new',
                            machineSignature: signExternalActionMachineRpcRequestV1({
                                authorizationToken: authorization.token, effectActionId: 'session.spawn_new', target,
                                installationId, event: SOCKET_RPC_EVENTS.CALL, method, requestId: envelope.requestId,
                                params, privateKey: keys.secretKey }) };
                        const sourceExecution = { method, requestId: envelope.requestId, params,
                            externalActionExecution: childExecution, originalActionEnvelope: envelope };
                        const machineAdmission = await readActiveMachineAdmissionInTx(db,
                            { actorAccountId: fixture.account.id, machineId: machine.id });
                        if (!machineAdmission) throw new Error('Expected real installed-Machine admission');
                        const body = { tag: crypto.randomUUID(), metadataLayoutVersion: 1,
                            sharedMetadata: { ciphertext: 'opaque-shared-metadata' }, ownerMetadata: { t: 'plain', v: { v: 1 } } };
                        const creationResponse = await app.inject({ method: 'POST', url: '/v1/sessions', headers: {
                            authorization: `Bearer ${transportToken}`, [SESSION_CREATION_AUTHORIZATION_HEADER_V1]: authorization.token,
                        }, payload: { ...body, creationAuthorizationProof: { v: 1, machineAdmission, sourceExecution,
                            proof: signMachineInstallationProof({ privateKey: keys.secretKey,
                                payload: buildSessionActionChildCreationProofPayloadV1({ machineAdmission, sourceExecution, body }) }) } } });
                        expect.soft(creationResponse.statusCode, creationResponse.body).toBe(403);
                        expect.soft(creationResponse.json()).toMatchObject({ error: 'present_user_required' });
                        const admissionResponse = await app.inject({ method: 'POST',
                            url: `/v1/machines/${machine.id}/admission/verify`,
                            headers: { authorization: `Bearer ${transportToken}` }, payload: { v: 1,
                                context: machineAdmission, method, callerInputAuthorization: authorization,
                                workspaceSyncSourceExecution: sourceExecution,
                                proof: signMachineInstallationProof({ privateKey: keys.secretKey, payload: {
                                    version: 1, machineId: machine.id, installationId, accountId: fixture.account.id,
                                    rpcAdmission: { context: machineAdmission, method,
                                        callerInputAuthorization: authorization, workspaceSyncSourceExecution: sourceExecution },
                                } }),
                            } });
                        expect.soft(admissionResponse.statusCode, admissionResponse.body).toBe(403);
                        expect.soft(admissionResponse.json()).toMatchObject({ error: 'present_user_required' });
                        // The same adapter admits a genuinely signed person credential,
                        // proving the PAT refusal is not an invalid request fixture.
                        const person = await auth.verifyToken(transportToken);
                        if (!person || person.authTokenKind !== 'account' || typeof person.tokenEpoch !== 'number')
                            throw new Error('Expected real person credential for admission control');
                        const personAuthorization = await auth.mintExternalActionExecutionAuthorization({
                            accountId: person.userId, authentication: { kind: person.authTokenKind, tokenEpoch: person.tokenEpoch },
                            serverIdentityId, actionId, machineId: machine.id, target, requestId: envelope.requestId,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        });
                        const personSource = { ...sourceExecution, externalActionExecution: { ...childExecution,
                            authorization: personAuthorization, machineSignature: signExternalActionMachineRpcRequestV1({
                                authorizationToken: personAuthorization.token, effectActionId: 'session.spawn_new', target,
                                installationId, event: SOCKET_RPC_EVENTS.CALL, method, requestId: envelope.requestId,
                                params, privateKey: keys.secretKey }) } };
                        const personResponse = await app.inject({ method: 'POST',
                            url: `/v1/machines/${machine.id}/admission/verify`,
                            headers: { authorization: `Bearer ${transportToken}` }, payload: { v: 1,
                                context: machineAdmission, method, callerInputAuthorization: personAuthorization,
                                workspaceSyncSourceExecution: personSource,
                                proof: signMachineInstallationProof({ privateKey: keys.secretKey, payload: {
                                    version: 1, machineId: machine.id, installationId, accountId: person.userId,
                                    rpcAdmission: { context: machineAdmission, method,
                                        callerInputAuthorization: personAuthorization, workspaceSyncSourceExecution: personSource },
                                } }),
                            } });
                        expect(personResponse.statusCode, personResponse.body).toBe(200);
                        expect(personResponse.json()).toEqual({ v: 1, ok: true });
                    }
                }
            }
        } finally { rpcSocket?.disconnect(); await new Promise<void>(resolve => { io.close(() => resolve()); }); await app.close(); }
    });
});
