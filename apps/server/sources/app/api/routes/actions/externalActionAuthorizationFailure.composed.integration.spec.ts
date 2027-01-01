import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import Fastify from 'fastify';
import { type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Server } from 'socket.io';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createDaemonApprovalExecutionOriginCurrentness } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { createExternalActionAuthorizedRequestHeaders, verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { installAxiosFastifyAdapter } from '../../../../../../cli/src/testkit/http/axiosAdapter';
import { encrypt } from '../../../../../../cli/src/api/encryption';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { API_TOKEN_FULL_GRANT_V1, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, computeExternalActionRequestEnvelopeDigestV1,
    ExternalActionExecutionAuthorizationV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionHttpError';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { ApiTokenOperationError, auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';

let harness: LightSqliteHarness;
const homeId = 'srv_authorizationFailureHome';
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'authorization-failure-', initAuth: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
}, 120_000);
afterAll(async () => { if (harness) await harness.close(); });

it.each(['plain', 'e2ee'] as const)('allows the recorded full replacement to verify an owner resume before a successor runner exists (%s)', async (encryptionMode) => {
    const owner = await db.account.create({ data: { encryptionMode } });
    const other = await db.account.create({ data: { encryptionMode } });
    const contentKey = tweetnacl.randomBytes(32);
    const machineMetadata = { host: 'container', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/root', happyHomeDir: '/root/.happier' };
    const createMachine = async (accountId: string, accessClass = 'full') => {
        const key = installationKeyPairFixture();
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId, accessClass, active: true,
            metadata: encryptionMode === 'e2ee' ? encodeBase64(encrypt(contentKey, 'legacy', machineMetadata))
                : encodePlainMachineStoredContent(machineMetadata),
            ...(encryptionMode === 'plain' ? { dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } : {}),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: key.publicKey,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        return { machine, key };
    };
    const predecessor = await createMachine(owner.id);
    const successor = await createMachine(owner.id);
    const unrelated = await createMachine(owner.id);
    const foreign = await createMachine(other.id);
    const serverId = await getOrCreateServerIdentityId();
    const sessionId = crypto.randomUUID();
    const sessionMetadata = { machineId: predecessor.machine.id, path: '/workspaces/rebuild', flavor: 'pi' };
    await db.session.create({ data: { id: sessionId, tag: sessionId, accountId: owner.id, encryptionMode,
        metadata: encryptionMode === 'e2ee' ? encodeBase64(encrypt(contentKey, 'legacy', sessionMetadata))
            : JSON.stringify(sessionMetadata), active: false, runtimeMachineTarget: {
            homeId: serverId, accountId: owner.id, sessionId, machineId: predecessor.machine.id,
            installationId: predecessor.machine.installationId!,
        } } });
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Verification must stay at Home'); } });
    const pointReplacementAt = (machineId: string) => db.machine.update({ where: { id: predecessor.machine.id },
        data: { active: false, replacedByMachineId: machineId } });
    const verify = async (receiver: typeof successor, actionId: typeof SESSION_OPEN_ACTION_ID_V1 | typeof SESSION_MESSAGE_SEND_ACTION_ID_V1,
        account = owner) => {
        const requestId = crypto.randomUUID();
        const target = { kind: 'machine' as const, machineId: receiver.machine.id };
        const input = actionId === SESSION_OPEN_ACTION_ID_V1 ? { sessionId, intent: 'resume' } : { sessionId, message: 'Continue' };
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: serverId, accountId: account.id, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
            machineId: target.machineId, actionId, requestId, target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
        });
        const path = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
        const body = { v: 1 as const, binding: authorization.binding };
        return app.inject({ method: 'POST', url: path, payload: body, headers: createExternalActionAuthorizedRequestHeaders({
            authorization, effectActionId: actionId, target: { kind: 'session', sessionId },
            installationId: receiver.machine.installationId!, method: 'POST', path, body, privateKey: receiver.key.secretKey,
        }) });
    };
    const expectOriginalTargetRefusal = (response: Awaited<ReturnType<typeof verify>>) => {
        expect(response.statusCode, response.body).toBe(401);
        expect(response.json()).toMatchObject({ authorizationRefusal: 'original_target' });
    };
    try {
        await pointReplacementAt(foreign.machine.id);
        expectOriginalTargetRefusal(await verify(foreign, SESSION_OPEN_ACTION_ID_V1, other));
        await pointReplacementAt(successor.machine.id);
        expectOriginalTargetRefusal(await verify(unrelated, SESSION_OPEN_ACTION_ID_V1));
        expectOriginalTargetRefusal(await verify(successor, SESSION_MESSAGE_SEND_ACTION_ID_V1));

        const successorWhere = { id: successor.machine.id };
        await db.machine.update({ where: successorWhere, data: { accessClass: 'restricted' } });
        expectOriginalTargetRefusal(await verify(successor, SESSION_OPEN_ACTION_ID_V1));
        await db.machine.update({ where: successorWhere, data: { accessClass: 'full' } });

        const sessionWhere = { id: sessionId };
        await db.session.update({ where: sessionWhere, data: { active: true } });
        expectOriginalTargetRefusal(await verify(successor, SESSION_OPEN_ACTION_ID_V1));
        await db.session.update({ where: sessionWhere, data: { active: false, archivedAt: new Date() } });
        expectOriginalTargetRefusal(await verify(successor, SESSION_OPEN_ACTION_ID_V1));
        const runtimeTarget = (receiver: typeof successor) => ({
            homeId: serverId, accountId: owner.id, sessionId, machineId: receiver.machine.id,
            installationId: receiver.machine.installationId!,
        });
        await db.session.update({ where: sessionWhere, data: { archivedAt: null, runtimeMachineTarget: runtimeTarget(unrelated) } });
        expectOriginalTargetRefusal(await verify(successor, SESSION_OPEN_ACTION_ID_V1));
        await db.session.update({ where: sessionWhere, data: { runtimeMachineTarget: runtimeTarget(predecessor) } });

        expect(await db.accessKey.count({ where: { sessionId } })).toBe(0);
        const response = await verify(successor, SESSION_OPEN_ACTION_ID_V1);
        expect(response.statusCode, response.body).toBe(200);
        expect(await db.accessKey.count({ where: { sessionId } })).toBe(0);
    } finally { await app.close(); }
});

it.each([
    ['invalid_token', 400, { error: 'invalid_request', code: 'invalid_token' }],
    ['credential_scope_denied', 400, { error: 'invalid_request', code: 'credential_scope_denied' }],
    ['invalid_envelope', 400, { error: 'invalid_request', code: 'invalid_envelope' }],
    ['RPC_FORBIDDEN', 400, { error: 'credential_scope_denied',
        diagnostic: { admissionStage: 'daemon_rpc', errorCode: 'RPC_FORBIDDEN' } }],
] as const)('keeps a daemon %s refusal separate from the requester credential', async (errorCode, status, payload) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
        metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        installationId: 'daemon-refusal-installation', installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
        active: true, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const instance = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableSchemaValidation(instance);
    enableAuthentication(instance);
    let forwarded = false;
    registerExternalActionRoutes(instance, { dispatch: createExternalActionDaemonDispatcher({
        io: createSocketRoomDiscoveryHarness(async () => []),
        // Only the daemon transport is substituted; Home bearer admission,
        // authorization minting, relay parsing and HTTP projection stay real.
        forwardRpc: async () => { forwarded = true; return { ok: true,
            result: errorCode === 'RPC_FORBIDDEN' ? { error: 'forbidden', errorCode }
                : { kind: 'invalid_request', errorCode } }; },
    }) });
    const request = { method: 'POST' as const, url: '/v1/actions/machines.services.list',
        payload: { v: 1, requestId: 'daemon-refusal-request', target: { kind: 'machine', machineId: machine.id },
            input: { serverId: homeId, machineId: machine.id } } };
    try {
        const response = await instance.inject({ ...request, headers: { authorization: `Bearer ${token}` } });
        expect(forwarded).toBe(true);
        expect(response.statusCode, response.body).toBe(status);
        expect(ExternalActionHttpErrorSchema.parse(response.json())).toEqual({ ...payload, requestId: 'daemon-refusal-request' });
        // Only an actually rejected requester credential may produce 401.
        forwarded = false;
        const rejected = await instance.inject({ ...request, headers: { authorization: 'Bearer invalid-requester-token' } });
        expect(rejected.statusCode).toBe(401);
        expect(forwarded).toBe(false);
    } finally { await instance.close(); }
});

it('distinguishes a typed execution authorization refusal from an unexpected exception', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
        metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        installationId: 'authorization-exception-installation', installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
        active: true, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const instance = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableSchemaValidation(instance);
    enableAuthentication(instance);
    let forwarded = false;
    let mintFailure: Error = new Error('PRIVATE_MINT_CAUSE');
    registerExternalActionRoutes(instance, { dispatch: createExternalActionDaemonDispatcher({ io: {} as Server,
        // The mint fails before it admits anything; dispatch and HTTP projection stay real.
        mintExecutionAuthorization: async () => { throw mintFailure; },
        forwardRpc: async () => { forwarded = true; return { ok: false, error: 'RPC_METHOD_NOT_AVAILABLE' }; } }) });
    try {
        const request = { method: 'POST' as const, url: '/v1/actions/machines.services.list',
            headers: { authorization: `Bearer ${token}` }, payload: { v: 1,
                target: { kind: 'machine', machineId: machine.id }, input: { serverId: homeId, machineId: machine.id } } };
        const unexpected = await instance.inject(request);
        expect(unexpected.statusCode, unexpected.body).toBe(200);
        expect(ExternalActionResponseEnvelopeV1Schema.parse(unexpected.json()).execution).toMatchObject({
            ok: false, errorCode: 'action_not_admitted', failureCause: {
                phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null,
            },
        });
        expect(unexpected.body).not.toMatch(/PRIVATE_MINT_CAUSE|machine_offline|reconnect_machine|target_unavailable/);
        mintFailure = new ApiTokenOperationError('invalid_token');
        const refused = await instance.inject(request);
        expect(refused.statusCode, refused.body).toBe(200);
        expect(ExternalActionResponseEnvelopeV1Schema.parse(refused.json()).execution).toMatchObject({
            ok: false, errorCode: 'invalid_token', failureCause: {
                phase: 'execution_authorization', errorClass: 'Error', errorCode: 'invalid_token', httpStatus: null,
            },
        });
        expect(forwarded).toBe(false);
    } finally { await instance.close(); }
});

it('reports a withdrawn PAT through Home and the daemon when its stored Ask is allowed', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const installation = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, active: true,
      metadata: encodePlainMachineStoredContent({ host: 'local', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/local',
        happyHomeDir: '/home/local/.happier' }),
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), installationId,
      installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
    const app = Fastify({ logger: false }) as unknown as AppFastify;
    enableAuthentication(app);
    registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Verification must stay at Home'); } });
    const actionId = 'machines.command.run';
    const target = { kind: 'machine' as const, machineId: machine.id };
    const serverHttpBaseUrl = 'http://approval-home.test';
    const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    try {
      const serverId = await getOrCreateServerIdentityId();
      const pat = await auth.createApiToken({ accountId: owner.id, tokenId: crypto.randomUUID(),
        label: await preparePlainAccountApiTokenLabel(owner.id, 'Commands'), grant: API_TOKEN_FULL_GRANT_V1 });
      const input = { command: 'printf replay' };
      const envelope = { v: 1, requestId: crypto.randomUUID(), target, input };
      const mint = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
        headers: { authorization: `Bearer ${pat.token}` }, payload: { v: 1, machineId: machine.id, envelope } });
      expect(mint.statusCode, mint.body).toBe(200);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(mint.json());
      const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null, context: {
        surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' }, actionRequestId: envelope.requestId,
        runtimeAccountId: owner.id, serverId, serverIdentityId: serverId, defaultSessionMachineId: machine.id,
        externalActionTarget: target, externalActionExecutionAuthorization: authorization,
        externalActionCredential: { accountId: owner.id, principalId: owner.id, credentialId: pat.tokenId, grant: API_TOKEN_FULL_GRANT_V1 },
        signExternalActionApprovalInput: request => signExternalActionApprovalInputV1({ authorizationToken: authorization.token,
          actionId: request.actionId, target: request.target, input: request.input, privateKey: installation.secretKey }),
      } });
      if (!origin) throw new Error('Missing signed approval origin');
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'system' }, executionOriginV1: origin, actionId, actionArgs: input,
        summary: 'Run a command', requestInputDigest: computeActionInputApprovalDigestV1(actionId, input) });
      const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
        accountId: owner.id, machineId: machine.id, serverId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId: machine.id }),
        resolveTarget: async () => null,
        isAccountCurrent: async () => true,
        listAccountApiTokens: async () => { throw new Error('Signed replay verifies at Home'); },
        externalActionMachinePublicKey: installation.publicKey,
        verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
          serverHttpBaseUrl, privateKey: installation.secretKey, installationId }),
      });
      const reasons: string[] = [];
      const check = () => isCurrent({ origin, request, reportStale: reason => reasons.push(reason) });
      await expect(check()).resolves.toBe(true);
      expect(await auth.revokeApiToken({ accountId: owner.id, tokenId: pat.tokenId })).toMatchObject({ revoked: true });
      await expect(check()).resolves.toBe(false);
      expect(reasons).toEqual(['credential_not_current']);
    } finally { restore(); await app.close(); }
});
