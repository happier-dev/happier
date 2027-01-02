import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { checkGuestSessionInstallationRecipientV1, verifyGuestSessionInstallationRecipientV1, verifyRestrictedSpawnSessionRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { prepareSessionFollowGuestSourceKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { sealEncryptedDataKeyEnvelopeV1, sealSavedSecretResourceStoredContentV1, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { sealAccountRecipientDataKey, sealResourceRecipientKeyEnvelopesV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { readCurrentAccountPqBindingInTx, readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { applyAccountEncryptionTransitionInTx } from '@/app/encryption/accountEncryptionTransition';
import { resolveInstallationIdentityUpdate, updateMachineInstallationIdentityInTx } from '@/app/machines/installationIdentityUpdate';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionDataKeyCipher } from '@/app/session/follow/sessionFollowGuestSourceKey.testkit';
import { setSessionFollowSource } from '@/app/session/follow/sessionFollowEdgeService';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRpcRequestV1, signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { configuration as cliConfiguration } from '../../../../../../cli/src/configuration';
import { updateMachineRegistration } from '../../../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { commitDaemonLaunchSession } from '../../../../../../cli/src/daemon/spawn/commitDaemonLaunchSession';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { installAxiosFastifyAdapter } from '../../../../../../cli/src/testkit/http/axiosAdapter';
import { readIndexedBundledDeclarationManifest } from '../../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { executeApiTokenAction } from '../../../../../../ui/sources/sync/ops/actions/apiTokenActionTransport';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { afterAll, beforeAll, expect, it, beforeEach, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { decodeBase64 } from 'privacy-kit';
import {
  MACHINE_PLAIN_DATA_KEY_MARKER,
  SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
  SessionPendingEnqueueByMachineRequestV1Schema,
  QualifiedConnectedAccountRefSchema,
  encodeQualifiedConnectedAccountV4StructuredQueryValue,
  SessionPendingEnqueueByMachineResponseV1Schema,
  encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { AutomationActionTriggerSchema, projectAutomationActionTriggerStructuralV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionPendingEnqueueByMachineRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { deriveRestrictedSessionContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isApprovalDecisionReviewerBindingV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema, prepareExternalActionResponseEnvelopeV1,
    ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { OTHER_COMPUTER_SIGN_IN_METHOD_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeSessionSecretGrantRequestDigestV1, openMachineSessionSecretGrantV1, SessionSecretGrantResultV1Schema,
    type SessionSecretGrantMachineBodyV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { registerProviderConnectionsRoutes } from '@/app/account/providers/registerProviderConnectionsRoutes';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createSavedSecretResourceInTx, updateSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { bindRestrictedSessionSocketSigningPathV1, deriveRestrictedSpawnSessionCreationTagV1, publishRestrictedSpawnSessionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { auth } from '@/app/auth/auth';
import { verifyExternalActionMachineRpcExecution } from '@/app/auth/externalActionExecutionAuthorization';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createExternalActionDaemonDispatcher, type ExternalActionForwardRpcCall } from '@/app/api/socket/externalActionDispatcher';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { commitMachineRecipientKeyEnvelopesInTx, readMachineRecipientCensusInTx, removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { db } from '@/storage/db';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { matchesInstalledRestrictedSpawnScope } from '../../../../../../cli/src/auth/restrictedMachineCredentialScope';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { accessKeysRoutes } from '../accessKeys/accessKeysRoutes';
import { registerSessionArchiveRoutes } from '../session/registerSessionArchiveRoutes';
import { registerSessionCreateOrLoadRoute } from '../session/registerSessionCreateOrLoadRoute';
import { registerSessionFollowSourceRoutes } from '../session/registerSessionFollowSourceRoutes';
import { registerSessionListingRoutes } from '../session/registerSessionListingRoutes';
import { registerSessionMessageRoutes } from '../session/registerSessionMessageRoutes';
import { registerSessionSecretGrantRoutes } from '../session/registerSessionSecretGrantRoutes';
import { connectRoutes } from '../connect/connectRoutes';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { readCurrentAttachedRunMachineAdmissionInTx } from '@/app/api/socket/sessionScopedBinding';
import { ensureSessionMachineAccessKeyBinding } from '../../../../../../cli/src/api/session/ensureSessionMachineAccessKeyBinding';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'guest-token-start-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

/** A person's own API key and somebody else's computer that is shared with them. The socket to that computer is the boundary. */
async function createGuestJourney(accessClass: 'full' | 'restricted', options: Readonly<{
    shared?: false; starter?: 'guest' | 'owner';
    installation?: Awaited<ReturnType<typeof installationStore.readOrCreateInstallationIdentity>>;
}> = {}) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const guest = options.starter === 'owner' ? owner : await db.account.create({ data: { encryptionMode: 'plain' } });
    let keys = options.installation
        ? installationKeyPairFixture(decodeBase64(options.installation.privateKey, 'base64url').slice(0, 32))
        : installationKeyPairFixture();
    let installationId = options.installation?.installationId ?? randomUUID();
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: owner.id, accessClass, active: true, lastActiveAt: new Date(),
        installationId, installationMlDsa65PublicKey: keys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
            requesterExecutionIsolation: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1] } } } });
    if (options.shared !== false && guest !== owner) {
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId,
            principal: { kind: 'account', accountId: guest.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    }
    const homeId = await getOrCreateServerIdentityId();
    const received: Array<ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>> = [];
    const forwardRpc: ExternalActionForwardRpcCall = async request => {
        const packet = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
        received.push(packet);
        return { ok: true, result: createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: packet.actionId,
            ...(packet.envelope.requestId ? { requestId: packet.envelope.requestId } : {}),
            execution: { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'fixture-session',
                executionTarget: { serverId: homeId, machineId },
                organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } } } })) };
    };
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: createSocketRoomDiscoveryHarness(async () => []), forwardRpc }) });
    registerSessionCreateOrLoadRoute(app);
    registerSessionListingRoutes(app);
    registerSessionSecretGrantRoutes(app);
    registerSessionArchiveRoutes(app);
    accessKeysRoutes(app);
    const createKey = async (grant: Partial<ApiTokenGrantV1> = {}, parentTokenId?: string) => auth.createApiToken({ accountId: guest.id,
        tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(guest.id, 'Guest key'),
        grant: { ...API_TOKEN_FULL_GRANT_V1, ...grant }, ...(parentTokenId ? { parentTokenId, expiresAt: new Date(Date.now() + 60_000) } : {}) });
    const start = (bearer: string, input: Readonly<Record<string, unknown>> = {}, target = machineId) => app.inject({ method: 'POST',
        url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${bearer}` },
        payload: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: target }, input: {
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, ...input } } });
    const startViaApp = async (bearer: string, input: Readonly<Record<string, unknown>>) => {
        let homeRequests = 0;
        const result = await executeApiTokenAction({
            request: async (url, init) => {
                homeRequests++;
                const response = await app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${bearer}` },
                    payload: JSON.parse(String(init?.body)) });
                return Response.json(response.json(), { status: response.statusCode });
            },
        }, actionId, { creationKey: randomUUID(), executionTarget: { serverId: homeId, machineId },
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, ...input });
        expect(homeRequests).toBe(1);
        return result;
    };
    // A Restricted computer sends its own sign-in with every signed call.
    let installedBearer: string | undefined;
    if (accessClass === 'restricted') {
        const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal', method: 'approval' } });
        await db.machine.update({ where: { id: machineId }, data: { signInId: signIn.id } });
        installedBearer = await auth.createToken(owner.id, { restrictedMachine: { v: 1, homeId, machineId, installationId } },
            { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
    }
    /** The shared computer carrying out the signed start it received. */
    const sign = (signed: ExternalActionExecutionAuthorizationV1, method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => ({
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: signed.token, [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(signed.binding.target),
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: signed.token,
            effectActionId: actionId, target: signed.binding.target, installationId, requestId: signed.binding.requestId,
            method, path, body, privateKey: keys.secretKey }) });
    const installed = (signed: ExternalActionExecutionAuthorizationV1) => (method: 'GET' | 'POST', path: string,
        body?: Record<string, unknown>, launch?: { machineId: string; installationId: string }) =>
        app.inject({ method, url: path, ...(body ? { payload: body } : {}), headers: { ...currentAccountStoredContentCompatibilityHeaders,
            ...(launch ? { [SESSION_LAUNCH_HEADER_V1]: JSON.stringify(launch) } : {}),
            ...(installedBearer ? { authorization: `Bearer ${installedBearer}` } : {}), ...sign(signed, method, path, body) } });
    /** The computer's own sign-in, which it sends beside the proof of a Session's running process. */
    const machineBearer = async () => {
        if (installedBearer) return installedBearer;
        const signIn = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal', method: 'approval' } });
        await db.machine.update({ where: { id: machineId }, data: { signInId: signIn.id } });
        return await auth.createToken(owner.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: { existing: signIn.id } });
    };
    const readGrants = (signed: ExternalActionExecutionAuthorizationV1, sessionId: string) => {
        const body: SessionSecretGrantMachineBodyV1 = { operation: 'read', sessionId, machineId, installationId };
        return installed(signed)('POST', `/v1/sessions/${sessionId}/machine-secret-grants`, { ...body, proof: signMachineInstallationProof({
            payload: { version: 1, accountId: owner.id, machineId, installationId,
                sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } }, privateKey: keys.secretKey }) });
    };
    const bear = (signed: ExternalActionExecutionAuthorizationV1) => installed(signed)('POST', '/v1/sessions', {
        tag: deriveRestrictedSpawnSessionCreationTagV1(signed.binding), metadataLayoutVersion: 1,
        sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) }, ownerMetadata: { t: 'plain', v: { v: 1 } },
        dataEncryptionKey: null, encryptionMode: 'plain' });
    const signedStart = () => {
        const signed = received.at(-1)?.executionAuthorization;
        if (!signed) throw new Error('The shared computer received no signed start');
        return signed;
    };
    /** The computer hands a message for the new Session to Home, over its own socket and with the start it holds. */
    const hand = async (signed: ExternalActionExecutionAuthorizationV1, sessionId: string, localId: string, text: string,
        options?: Readonly<{ recovery: SessionPendingEnqueueByMachineRequestV1['recovery']; claimPerson?: true; claimRole?: true }>) => {
        const socket = Object.assign(createAuthenticatedFakeSocket({ nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
            data: { clientType: 'machine-scoped', machineId, [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installationId } }),
        { handshake: { auth: { token: await machineBearer() } } });
        machineUpdateHandler(owner.id, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
            restrictedInstallationOnly: accessClass === 'restricted', resolveCurrentSessionMachine: async () => machineId });
        const params = {
            ...SessionPendingEnqueueByMachineRequestV1Schema.parse({ v: 1, sessionId, targetMachineId: machineId, localId,
                ...(options?.recovery ? { recovery: options.recovery } : {}),
                requestedAction: { v: 1, kind: options?.recovery ? 'enqueue' : 'send_now' },
                content: { t: 'plain', v: { role: options?.claimRole ? 'agent' : 'user', content: { type: 'text', text } } } }),
            ...(options?.claimPerson ? { verifiedPresentUser: true, actorAccountId: guest.id } : {}),
        };
        const effect = { effectActionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, installationId, target: { kind: 'session' as const, sessionId } };
        const event = SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1;
        let response: unknown;
        await getSocketHandler(socket, event)({ ...params, externalAction: { v: 1, authorization: signed, ...effect,
            machineSignature: signExternalActionMachineRpcRequestV1({ ...effect, authorizationToken: signed.token, requestId: signed.binding.requestId,
                event, method: event, params, privateKey: keys.secretKey }) } }, (value: unknown) => { response = value; });
        return SessionPendingEnqueueByMachineResponseV1Schema.parse(response).result;
    };
    /** Whether Home lets the computer spend the start it holds on one of its own calls. */
    const spend = (signed: ExternalActionExecutionAuthorizationV1, effectActionId: string, name: string, params: Readonly<Record<string, unknown>>) => {
        const effect = { effectActionId, installationId, target: signed.binding.target };
        const request = { method: `${machineId}:${name}`, requestId: randomUUID(), params };
        return verifyExternalActionMachineRpcExecution({ v: 1, authorization: signed, ...effect,
            machineSignature: signExternalActionMachineRpcRequestV1({ ...effect, ...request, authorizationToken: signed.token,
                event: SOCKET_RPC_EVENTS.CALL, privateKey: keys.secretKey }) }, request);
    };
    const replaceInstallation = async () => {
        keys = installationKeyPairFixture();
        installationId = randomUUID();
        await db.machine.update({ where: { id: machineId }, data: { installationId, installationMlDsa65PublicKey: keys.publicKey,
            installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey) } });
    };
    return { app, hand, spend, owner, guest, machineId, received, createKey, start, startViaApp, installed, sign, machineBearer, readGrants, bear,
        signedStart, replaceInstallation };
}

it.each(['full', 'restricted'] as const)("starts a person's Session on a %s computer shared with them by their own API key", async accessClass => {
    const j = await createGuestJourney(accessClass);
    try {
        const key = await j.createKey();
        const answer = await j.start(key.token);
        expect(answer.json(), answer.body).toMatchObject({ execution: { ok: true } });

        // The computer gets the person's work there, never their key, its rights or a sign-in.
        const packet = j.received[0]!;
        const signed = j.signedStart();
        expect(signed.binding).toMatchObject({ accountId: j.guest.id, custodianAccountId: j.owner.id, machineId: j.machineId,
            authentication: { kind: 'terminal' }, restrictedTarget: true });
        expect(signed.binding).not.toHaveProperty('grant');
        expect(packet.principal).toMatchObject({ accountId: j.guest.id, authority: 'account_automation', authentication: { kind: 'terminal' } });
        expect(JSON.stringify(packet)).not.toContain(key.token);
        expect(signed.requesterAccountContext).toBeUndefined();
        expect(matchesInstalledRestrictedSpawnScope(undefined, signed)).toBe(true);

        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        const sessionId: string = born.json().session.id;
        expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { accountId: true, createdByApiTokenId: true } }))
            .toEqual({ accountId: j.guest.id, createdByApiTokenId: null });

        // No device of the person follows a start by key. The computer reads at once that nothing was picked and goes on.
        const read = await j.readGrants(signed, sessionId);
        expect(read.statusCode, read.body).toBe(200);
        expect(read.json()).toEqual({ ok: true, grants: [] });

        // Nothing here is the person: neither the key nor the computer with this start can hand out their secrets.
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } });
        const publish = { path: `/v1/sessions/${sessionId}/machine-secret-grants`,
            body: { operation: 'set', sessionId, machineId: j.machineId, installationId, grants: [] } };
        const byKey = await j.app.inject({ method: 'POST', url: publish.path, headers: { authorization: `Bearer ${key.token}` }, payload: publish.body });
        expect(byKey.statusCode, byKey.body).toBe(403);
        const byStart = await j.installed(signed)('POST', publish.path, publish.body);
        expect(byStart.statusCode, byStart.body).toBe(403);

        // A second start uses the same row in the person's list of sign-ins.
        expect((await j.start(key.token)).json()).toMatchObject({ execution: { ok: true } });
        const signIns = await db.accountSignIn.findMany({ where: { accountId: j.guest.id }, select: { id: true, method: true } });
        expect(signIns).toEqual([{ id: expect.any(String), method: `${OTHER_COMPUTER_SIGN_IN_METHOD_V1}:${j.machineId}` }]);

        // Deleting the key ends nothing that runs and starts nothing new.
        await db.accountApiToken.delete({ where: { id: key.tokenId } });
        const running = await j.installed(signed)('GET', `/v2/sessions/${sessionId}`);
        expect(running.statusCode, running.body).toBe(200);
        expect((await j.start(key.token)).statusCode).toBe(401);
        expect(j.received).toHaveLength(2);

        // Taking the computer away does end it. On a full one the sign-in the Home made for it ends too.
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: j.owner.id, machineId: j.machineId,
            principal: { kind: 'account', accountId: j.guest.id } }))).toMatchObject({ kind: 'removed' });
        expect((await j.installed(signed)('GET', `/v2/sessions/${sessionId}`)).statusCode).toBe(accessClass === 'full' ? 401 : 403);
        expect((await j.readGrants(signed, sessionId)).statusCode).toBe(accessClass === 'full' ? 401 : 403);
    } finally { await j.app.close(); }
});

it.each(['full', 'restricted'] as const)('brings the first message of a start by key into its Session on a %s shared computer', async accessClass => {
    const j = await createGuestJourney(accessClass);
    try {
        const key = await j.createKey();
        const begin = async (input: Readonly<Record<string, unknown>>) => {
            expect((await j.start(key.token, input)).json()).toMatchObject({ execution: { ok: true } });
            const signed = j.signedStart();
            const born = await j.bear(signed);
            expect(born.statusCode, born.body).toBe(200);
            const sessionId: string = born.json().session.id;
            return { signed, sessionId };
        };
        const { signed, sessionId } = await begin({ initialInput: { text: 'Start here' } });
        const other = await begin({ initialInput: { text: 'Something else' } });
        const silent = await begin({});

        const tag = signed.binding.verifiedPresentSessionSpawnCreationTag;
        if (!tag) throw new Error('Home signed the start without its first message');
        const localId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: tag });
        // Only this one message of this one start. The computer can't say anything else in the person's name.
        expect(await j.hand(signed, sessionId, 'a-later-message', 'Start here')).toMatchObject({ status: 'rejected' });
        expect(await j.hand(signed, other.sessionId, localId, 'Start here')).toMatchObject({ status: 'rejected' });
        expect(silent.signed.binding.verifiedPresentSessionSpawnCreationTag).toBeUndefined();
        expect(await j.hand(silent.signed, silent.sessionId, localId, 'Start here')).toMatchObject({ status: 'rejected' });
        expect(await db.sessionPendingMessage.count({ where: { session: { accountId: j.guest.id } } })).toBe(0);

        expect(await j.hand(signed, sessionId, localId, 'Start here')).toEqual({ status: 'accepted', localId });
        const { inputAdmissionReceipt } = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId, localId } }, select: { inputAdmissionReceipt: true } });
        // A key sent it: nobody confirmed anything at a screen.
        expect(inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
    } finally { await j.app.close(); }
});

it('accepts one automatic account-limit continuation of a Session started by key on a Restricted computer', async () => {
    const j = await createGuestJourney('restricted');
    try {
        const callerInputConstraints = { models: null, permissionModes: ['read-only'] as const };
        const key = await j.createKey();
        const begin = async () => {
            expect((await j.start(key.token, { initialInput: { text: 'Start here' } })).json()).toMatchObject({ execution: { ok: true } });
            const signed = j.signedStart();
            const born = await j.bear(signed);
            expect(born.statusCode, born.body).toBe(200);
            const sessionId = String(born.json().session.id);
            await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
                homeId: signed.binding.serverIdentityId, accountId: j.guest.id, sessionId,
                machineId: j.machineId, installationId: signed.binding.installationId,
            } } });
            return { signed, sessionId };
        };
        const { signed, sessionId } = await begin();
        const other = await begin();
        const originalLocalId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: signed.binding.verifiedPresentSessionSpawnCreationTag! });
        expect(await j.hand(signed, sessionId, originalLocalId, 'Start here')).toEqual({ status: 'accepted', localId: originalLocalId });
        const original = await db.sessionPendingMessage.delete({ where: { sessionId_localId: { sessionId, localId: originalLocalId } } });
        expect(original.inputAdmissionReceipt).toMatchObject({ issuer: 'authenticatedMachine' });
        const originalReceipt = SessionInputAdmissionReceiptV1Schema.parse(original.inputAdmissionReceipt);
        const turnId = randomUUID();
        // This Home admission test starts at the completed provider/publisher handoff.
        const ended = BigInt(Date.now());
        const usageLimitIssue = (quotaScope: 'account' | 'provider', source: 'usage_limit' | 'stream_error' = 'usage_limit') => JSON.stringify({
            v: 1, scope: 'primary_session', status: 'failed', code: source === 'usage_limit' ? 'usage_limit' : 'unknown', source,
            agentId: 'codex', occurredAt: Number(ended),
            usageLimit: { v: 1, resetAtMs: Number(ended), retryAfterMs: null, quotaScope, recoverability: 'wait' },
        });
        await db.session.update({ where: { id: sessionId }, data: {
            latestTurnId: turnId, latestTurnStatus: 'failed', runtimeActivityState: 'idle',
        } });
        await db.sessionTurn.create({ data: {
            sessionId, turnId, status: 'failed', startedAt: ended - 1n, updatedAt: ended, terminalAt: ended,
            lastRuntimeIssueJson: usageLimitIssue('provider'),
        } });
        await db.sessionMessage.create({ data: {
            sessionId, localId: originalLocalId, seq: 1, messageRole: 'user', content: original.content,
            acceptedTurnId: turnId, acceptedTurnKind: 'newTurn',
            inputAdmissionReceipt: { ...originalReceipt, callerInputConstraints: {
                ...callerInputConstraints, permissionModes: [...callerInputConstraints.permissionModes],
            } },
        } });
        const localId = deriveRestrictedSessionContinuationLocalId(sessionId, originalLocalId, turnId);
        const recovery = { kind: 'resume', turnId, originalLocalId } as const;
        const send = (text: string, retryId = localId) => j.hand(signed, sessionId, retryId, text, { recovery });
        expect.soft(await send('Continue here')).toMatchObject({ status: 'rejected', code: 'session_input_recovery_stale' });
        await db.sessionTurn.update({ where: { sessionId_turnId: { sessionId, turnId } },
            data: { lastRuntimeIssueJson: usageLimitIssue('account', 'stream_error') } });
        expect.soft(await send('Continue here')).toMatchObject({ status: 'rejected', code: 'session_input_recovery_stale' });
        await db.sessionTurn.update({ where: { sessionId_turnId: { sessionId, turnId } },
            data: { lastRuntimeIssueJson: usageLimitIssue('account') } });
        expect(await j.hand(signed, other.sessionId, deriveRestrictedSessionContinuationLocalId(other.sessionId, originalLocalId, turnId),
            'Wrong Session', { recovery })).toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });
        expect(await j.hand(signed, sessionId, localId, 'Claimed person', { recovery, claimPerson: true }))
            .toMatchObject({ status: 'rejected', code: 'session_input_invalid' });
        expect.soft(await j.hand(signed, sessionId, localId, 'Claimed role', { recovery, claimRole: true }))
            .toMatchObject({ status: 'rejected', code: 'session_input_invalid' });
        expect.soft(await send('Continue here')).toEqual({ status: 'accepted', localId });
        expect.soft(await send('Continue here')).toEqual({ status: 'alreadyAccepted', localId });
        expect.soft(await send('Changed replay')).toMatchObject({ status: 'rejected', code: 'session_input_idempotency_conflict' });
        expect.soft(await j.hand(signed, sessionId, localId, 'Continue here', { recovery: { ...recovery, turnId: randomUUID() } }))
            .toMatchObject({ status: 'rejected', code: 'session_input_recovery_stale' });
        expect(await send('A second continuation', deriveRestrictedSessionContinuationLocalId(sessionId, randomUUID(), turnId)))
            .toMatchObject({ status: 'rejected' });
        const queued = await db.sessionPendingMessage.findMany({ where: { sessionId } });
        expect.soft(queued).toMatchObject([{
            localId, authorAccountId: null, replyProgress: null, requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue here' } } },
            inputAdmissionReceipt: { issuer: 'authenticatedMachine', callerInputConstraints },
        }]);
        expect(queued[0]?.inputAdmissionReceipt ?? {}).not.toHaveProperty('verifiedPresentUser');
        expect(queued[0]?.inputAdmissionReceipt ?? {}).not.toHaveProperty('actorAccountId');
        await db.session.update({ where: { id: sessionId }, data: { latestTurnId: randomUUID(), latestTurnStatus: 'completed' } });
        expect.soft(await send('Continue here')).toEqual({ status: 'alreadyAccepted', localId });
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: j.owner.id, machineId: j.machineId,
            principal: { kind: 'account', accountId: j.guest.id } }))).toMatchObject({ kind: 'removed' });
        expect(await send('Continue here')).toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });
    } finally { await j.app.close(); }
});

it.each(['full', 'restricted'] as const)("never lets a start by key decide its person's approval on a %s shared computer", async accessClass => {
    const j = await createGuestJourney(accessClass);
    try {
        // Even a key that may approve: the start it began still isn't the person's decision.
        const key = await j.createKey({ approve: true });
        expect((await j.start(key.token, { initialInput: { text: 'Start here' } })).json()).toMatchObject({ execution: { ok: true } });
        const signed = j.signedStart();
        expect(await j.spend(signed, actionId, RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, {})).not.toBeNull();
        expect(await j.spend(signed, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, RPC_METHODS.APPROVAL_REQUEST_DECIDE,
            { artifactId: 'request', decision: 'approve' })).toBeNull();
        expect(isApprovalDecisionReviewerBindingV1(signed.binding)).toBe(false);
        // The same start from the person's own sign-in would count as theirs.
        expect(isApprovalDecisionReviewerBindingV1({ ...signed.binding, authentication: { kind: 'account', tokenEpoch: 0 } })).toBe(true);
    } finally { await j.app.close(); }
});

/** One saved secret as its person keeps it, in their plain Account. */
const saveSecret = async (accountId: string, value: string) => {
    const resourceId = randomUUID();
    expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId, resourceId, displayName: value, kind: 'token', encryptionMode: 'plain',
        storedContent: { t: 'plain', v: { v: 1, name: value, kind: 'token', value } } }))).toMatchObject({ ok: true });
    return resourceId;
};
const naming = (resourceId: string, revision = 1) => ({ secretReferenceOverlay: { v: 1 as const, bindings: {
    API_KEY: { ref: `happier:shared-secret:v1:${resourceId}`, revision } } } });

it.each(['full', 'restricted'] as const)('gives a %s shared computer the saved secret a start by key names, and only while the key stands', async accessClass => {
    const j = await createGuestJourney(accessClass);
    try {
        const seed = new Uint8Array(randomBytes(32));
        const { installationId } = await db.machine.update({ where: { id: j.machineId }, data: {
            installationXWingPublicKey: Buffer.from((await createXWingDraft11Recipient(seed)).publicKey) } });
        const homeId = await getOrCreateServerIdentityId();
        const named = await saveSecret(j.guest.id, 'named-secret');
        await saveSecret(j.guest.id, 'secret-nobody-named');
        const key = await j.createKey();
        const begin = async (input: Record<string, unknown>) => {
            const answer = await j.start(key.token, input);
            expect(answer.json(), answer.body).toMatchObject({ execution: { ok: true } });
            const signed = j.signedStart();
            const born = await j.bear(signed);
            expect(born.statusCode, born.body).toBe(200);
            return { signed, sessionId: String(born.json().session.id) };
        };
        const readValues = async ({ signed, sessionId }: Awaited<ReturnType<typeof begin>>) => {
            const read = await j.readGrants(signed, sessionId);
            expect(read.statusCode, read.body).toBe(200);
            expect(read.body).not.toContain('named-secret');
            const result = SessionSecretGrantResultV1Schema.parse(read.json());
            return result.ok ? await Promise.all(result.grants.map(grant => openMachineSessionSecretGrantV1({ sessionCipher: null, grant, sessionId,
                machineId: j.machineId, installationId: installationId!, installationXWingSeed: seed, issuer: { homeId, accountId: j.guest.id } }))) : result;
        };
        const started = await begin(naming(named));
        const secret = [{ kind: 'savedSecret', value: 'named-secret' }];
        expect(await readValues(started)).toEqual(secret);
        expect(await readValues(started)).toEqual(secret);
        expect(await db.machineSecretGrant.count({ where: { sessionId: started.sessionId } })).toBe(1);

        // Another start of the same key names nothing, and its proof opens no other Session.
        const bare = await begin({});
        expect(await readValues(bare)).toEqual([]);
        expect((await j.readGrants(bare.signed, started.sessionId)).statusCode).toBe(403);
        // What the Home signed can't be changed to name another secret.
        const [head, , tail] = bare.signed.token.split('.');
        const forged = { ...bare.signed, token: [head, started.signed.token.split('.')[1], tail].join('.') };
        expect((await j.readGrants(forged, bare.sessionId)).statusCode).not.toBe(200);
        expect(await db.machineSecretGrant.count({ where: { sessionId: bare.sessionId } })).toBe(0);

        // Taken away between the start and the read: the key, then the computer.
        const late = await begin(naming(named));
        await db.accountApiToken.delete({ where: { id: key.tokenId } });
        expect(await readValues(late)).toEqual([]);
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: j.owner.id, machineId: j.machineId,
            principal: { kind: 'account', accountId: j.guest.id } }))).toMatchObject({ kind: 'removed' });
        expect((await j.readGrants(started.signed, started.sessionId)).statusCode).toBe(accessClass === 'full' ? 401 : 403);
    } finally { await j.app.close(); }
});

it("refuses a start by key at once when a saved secret it names isn't the person's own or has changed", async () => {
    const j = await createGuestJourney('full');
    try {
        const key = await j.createKey();
        const own = await saveSecret(j.guest.id, 'own-secret');
        for (const input of [naming(await saveSecret(j.owner.id, 'owner-secret')), naming(own, 2), naming(randomUUID())]) {
            const refused = await j.start(key.token, input);
            expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'invalid_parameters', error: expect.stringContaining('API_KEY') } });
        }
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it.each(['full', 'restricted'] as const)('lets a %s shared computer put away a Session whose start failed there, and no other one', async accessClass => {
    const j = await createGuestJourney(accessClass);
    try {
        await j.start((await j.createKey()).token);
        const signed = j.signedStart();
        const sessionId: string = (await j.bear(signed)).json().session.id;
        const other = await db.session.create({ data: { accountId: j.guest.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const bearer = await j.machineBearer();
        const archive = (id: string) => j.app.inject({ method: 'POST', url: `/v2/sessions/${id}/archive`, payload: {}, headers: {
            ...currentAccountStoredContentCompatibilityHeaders, ...j.sign(signed, 'GET', bindRestrictedSessionSocketSigningPathV1(id)), authorization: `Bearer ${bearer}` } });
        expect((await archive(other.id)).statusCode).toBe(403);
        const archived = await archive(sessionId);
        expect(archived.statusCode, archived.body).toBe(200);
        expect(await db.session.findMany({ where: { accountId: j.guest.id, archivedAt: null }, select: { id: true } })).toEqual([{ id: other.id }]);
    } finally { await j.app.close(); }
});

it('says at once what an encrypted Account needs instead of a key, before a Session is made', async () => {
    const j = await createGuestJourney('full');
    try {
        const key = await j.createKey();
        await db.account.update({ where: { id: j.guest.id }, data: { encryptionMode: 'e2ee', accountScopedWriteV2At: new Date() } });
        const refused = await j.start(key.token);
        expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'requester_account_material_unavailable',
            error: expect.stringContaining('encrypted') } });
        expect(j.received).toEqual([]);
        expect(await db.session.count({ where: { accountId: j.guest.id } })).toBe(0);
    } finally { await j.app.close(); }
});

it.each(['account', 'terminal'] as const)("starts an Agent's Session on a Full computer shared with its person without that person's %s sign-in", async kind => {
    const j = await createGuestJourney('full');
    try {
        const bearer = await auth.createToken(j.guest.id, undefined, kind === 'account'
            ? { kind, authority: 'present_user', signIn: 'new' } : { kind, authority: 'account_automation', signIn: 'new' });
        // The Agent runs on the person's own computer, and Home checks which computers it may reach from there.
        const signIn = await db.accountSignIn.findFirstOrThrow({ where: { accountId: j.guest.id } });
        await db.machine.create({ data: { id: randomUUID(), accountId: j.guest.id, active: true, lastActiveAt: new Date(), signInId: signIn.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'own', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/own', happyHomeDir: '/home/own/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const envelope = { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: j.machineId }, input: {
            directory: { kind: 'path', path: '/workspace' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } };
        const ask = async (extra: Record<string, unknown>) => {
            const answer = await j.app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
                headers: { authorization: `Bearer ${bearer}` }, payload: { v: 1, machineId: j.machineId, envelope, ...extra } });
            expect(answer.statusCode, answer.body).toBe(200);
            return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: answer.json().token, binding: answer.json().binding });
        };
        // The person's own start on a Full computer isn't held to one Session. Their Agent's is.
        expect((await ask({})).binding).not.toHaveProperty('restrictedTarget');
        const signed = await ask({ startsWithoutSignIn: true });
        expect(signed.binding).toMatchObject({ accountId: j.guest.id, custodianAccountId: j.owner.id, restrictedTarget: true });
        expect(matchesInstalledRestrictedSpawnScope(undefined, signed)).toBe(true);
        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        expect(await db.session.findUniqueOrThrow({ where: { id: born.json().session.id }, select: { accountId: true } })).toEqual({ accountId: j.guest.id });
    } finally { await j.app.close(); }
});

it('keeps project picking available after an ordinary Full requester-custody birth', async () => {
    const j = await createGuestJourney('full');
    const origin = 'http://home.test';
    const restoreHttp = installAxiosFastifyAdapter({ app: j.app, origin, restoreSignedRequests: true });
    try {
        const bearer = await auth.createToken(j.guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const installationId = (await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } })).installationId;
        const born = await j.app.inject({ method: 'POST', url: '/v1/sessions', headers: {
            ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${bearer}`,
            [SESSION_LAUNCH_HEADER_V1]: JSON.stringify({ machineId: j.machineId, installationId }),
        }, payload: { tag: randomUUID(), metadataLayoutVersion: 1, sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
            ownerMetadata: { t: 'plain', v: { v: 1 } }, dataEncryptionKey: null, encryptionMode: 'plain' } });
        expect(born.statusCode, born.body).toBe(200);
        const sessionId = born.json().session.id as string;
        await ensureSessionMachineAccessKeyBinding({ serverUrl: origin, token: bearer, sessionId, machineId: j.machineId, sessionCreatedByCaller: true });
        expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { runtimeMachineTarget: true } })).toEqual({ runtimeMachineTarget: null });
        expect(await readCurrentAttachedRunMachineAdmissionInTx({ tx: db, accountId: j.guest.id, machineId: j.machineId, sessionId,
            currentAccessOnly: true })).toMatchObject({ machineId: j.machineId, custodianAccountId: j.owner.id });
        const selected = await j.app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/machine-secret-grants/lent?project=1`,
            headers: { authorization: `Bearer ${bearer}` } });
        expect(selected.statusCode, selected.body).toBe(200);
        expect(selected.json()).toMatchObject({ lent: null, projectSelection: {
            machineId: j.machineId, custodianAccountId: j.owner.id, hasProject: false, workspaceRef: null,
            installation: { accessClass: 'full' },
        } });
        const reopened = await j.app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/machine-secret-grants/lent?project=1`,
            headers: { authorization: `Bearer ${bearer}` } });
        expect(reopened.statusCode, reopened.body).toBe(200);
        expect(reopened.json()).toEqual(selected.json());
        await db.account.update({ where: { id: j.owner.id }, data: { encryptionMode: 'e2ee' } });
        const unavailable = await j.app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/machine-secret-grants/lent?project=1`,
            headers: { authorization: `Bearer ${bearer}` } });
        expect(unavailable.statusCode, unavailable.body).toBe(200);
        expect(unavailable.json()).not.toHaveProperty('projectSelection.installation.custodianRecipient');
    } finally { restoreHttp(); await j.app.close(); }
});

it('moves the guest’s plain Session to a Full computer using its signed placement and no data key', async () => {
    const j = await createGuestJourney('full');
    registerSessionMessageRoutes(j.app);
    try {
        const bearer = await auth.createToken(j.guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const homeId = await getOrCreateServerIdentityId();
        const from = { machineId: randomUUID(), installationId: randomUUID() };
        await db.machine.create({ data: { id: from.machineId, installationId: from.installationId, accountId: j.guest.id,
            metadata: encodePlainMachineStoredContent({ host: 'own', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/own', happyHomeDir: '/home/own/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const createSession = (accountId: string, currentStorageState?: 'machine_only') => {
            const id = randomUUID();
            return db.session.create({ data: { id, accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 1,
                ...(currentStorageState ? { currentStorageState } : {}),
                runtimeMachineTarget: { homeId, accountId, sessionId: id, ...from } } });
        };
        const session = await createSession(j.guest.id);
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'words-before-move' } } };
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, messageRole: 'user', content } });
        const other = await createSession(j.owner.id);
        const direct = await createSession(j.guest.id, 'machine_only');
        const mint = (id: string) => j.app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
            headers: { authorization: `Bearer ${bearer}` },
            payload: { v: 1, machineId: j.machineId, startsWithoutSignIn: true, movesSessionId: id,
                envelope: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: j.machineId }, input: {
                    directory: { kind: 'path', path: '/workspace' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } } });
        const response = await mint(session.id);
        expect(response.statusCode, response.body).toBe(200);
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
        expect(signed.binding).toMatchObject({ accountEncryptionMode: 'plain', restrictedTarget: true,
            movesSession: { sessionId: session.id, fromMachineId: from.machineId, fromInstallationId: from.installationId } });
        expect(matchesInstalledRestrictedSpawnScope(undefined, signed)).toBe(true);
        expect((await mint(other.id)).json()).toMatchObject({ code: 'target_unavailable' });
        expect((await mint(direct.id)).json()).toMatchObject({ code: 'target_unavailable' });
        await publishRestrictedSpawnSessionV1({ authorization: signed, installation: signed.installationRecipient!,
            sessionId: session.id, dataKey: undefined, selected: [], randomBytes, checkCurrent: () => {},
            createSessionCipher: () => { throw new Error('A plain Session has no data key'); },
            request: async (method, path, body, headers) => {
                const answer = await j.app.inject({ method, url: path, payload: body, headers: { ...headers, authorization: `Bearer ${bearer}` } });
                return { ok: answer.statusCode < 300, status: answer.statusCode, body: answer.json() };
            } });
        expect(await db.accessKey.findFirst({ where: { sessionId: session.id, machineId: j.machineId },
            select: { machineEnvelope: true } })).toEqual({ machineEnvelope: null });
        const moved = await db.session.findUniqueOrThrow({ where: { id: session.id } });
        expect(moved.runtimeMachineTarget).toMatchObject({ machineId: j.machineId, installationId: signed.binding.installationId });
        const machineBearer = await j.machineBearer();
        const headers = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${machineBearer}`,
            ...j.sign(signed, 'GET', bindRestrictedSessionSocketSigningPathV1(session.id)) };
        const read = (id: string) => j.app.inject({ method: 'GET', url: `/v1/sessions/${id}/messages?scope=main&limit=10`, headers });
        const transcript = await read(session.id);
        expect(transcript.statusCode, transcript.body).toBe(200);
        expect(transcript.json()).toMatchObject({ messages: [{ seq: 1, content }] });
        expect((await read(direct.id)).statusCode).toBe(403);
    } finally { await j.app.close(); }
});

it('ends the work when the person signs out of that computer', async () => {
    const j = await createGuestJourney('full');
    try {
        await j.start((await j.createKey()).token);
        const signed = j.signedStart();
        const sessionId: string = (await j.bear(signed)).json().session.id;
        await db.accountSignIn.deleteMany({ where: { accountId: j.guest.id } });
        expect((await j.installed(signed)('GET', `/v2/sessions/${sessionId}`)).statusCode).toBe(401);
    } finally { await j.app.close(); }
});

it('keeps the key that started the Session as its starter', async () => {
    const j = await createGuestJourney('full');
    try {
        const parent = await j.createKey();
        const create = { directory: 'managed' as const, machineId: j.machineId, agentTargetKey: 'agent:happier.agent.codex/codex', placement: { folderId: null, tagIds: [] } };
        const child = await j.createKey({ actions: { families: [], ids: [actionId] }, targets: { sessions: [], machines: [j.machineId] }, create }, parent.tokenId);
        const input = { directory: { kind: 'managed' }, organizationPlacement: { sectionId: null, tagIds: [] } };
        const answer = await j.start(child.token, input);
        expect(answer.json(), answer.body).toMatchObject({ execution: { ok: true } });
        const born = await j.bear(j.signedStart());
        expect(born.statusCode, born.body).toBe(200);
        expect(await db.session.findUniqueOrThrow({ where: { id: born.json().session.id }, select: { createdByApiTokenId: true } }))
            .toEqual({ createdByApiTokenId: child.tokenId });
        // That is what lets the key's holder ask for a key to this Session, and to no other Session of the same person.
        const other = await db.session.create({ data: { accountId: j.guest.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const principal = await auth.verifyPat(parent.token);
        if (!principal.ok) throw new Error('The parent key must verify');
        const limits = { models: [{ agentTargetKey: create.agentTargetKey, providerConnectionId: null, modelId: 'small' }], permissionModes: ['read-only' as const] };
        const keyFor = async (sessionId: string) => auth.createChildApiToken({ principal, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(j.guest.id, 'Session key'), expiresAt: new Date(Date.now() + 60_000),
            grant: { ...API_TOKEN_FULL_GRANT_V1, ...limits, actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] },
                targets: { sessions: [sessionId], machines: [] } }, requireCreatedByChildTokenId: child.tokenId });
        const sessionId: string = born.json().session.id;
        const sessionKey = await keyFor(sessionId);
        // A later message by that key is the key's own request again, with the key's limits, and only to this Session.
        // The computer records where a Session runs once it is up; the fixture does that in its place.
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } });
        const homeId = await getOrCreateServerIdentityId();
        for (const id of [sessionId, other.id]) {
            await db.session.update({ where: { id }, data: { runtimeMachineTarget: { homeId, accountId: j.guest.id, sessionId: id,
                machineId: j.machineId, installationId } } });
            if (id === other.id) await db.accessKey.create({ data: { accountId: j.guest.id, sessionId: id, machineId: j.machineId, data: 'plain-fixture' } });
        }
        const send = (target: string) => j.app.inject({ method: 'POST', url: `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}`,
            headers: { authorization: `Bearer ${sessionKey.token}` }, payload: { v: 1, requestId: randomUUID(),
                target: { kind: 'session', sessionId: target }, input: { sessionId: target, localId: randomUUID(), message: 'And then?', requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' } } });
        const sent = await send(sessionId);
        expect(sent.json(), sent.body).toMatchObject({ execution: { ok: true } });
        expect(j.received.at(-1)?.executionAuthorization?.binding).toMatchObject({ credentialId: sessionKey.tokenId, grant: limits });
        expect((await send(other.id)).body).toContain('credential_scope_denied');
        await expect(keyFor(other.id)).rejects.toMatchObject({ code: 'api_token_child_invalid' });
        // The key's own folder limit is read before anything reaches the computer.
        expect((await j.start(child.token, { ...input, directory: { kind: 'path', path: '/elsewhere' } })).body).toContain('credential_scope_denied');
        expect(j.received).toHaveLength(2);
    } finally { await j.app.close(); }
});

it.each([
    { name: 'a key for another computer', grant: { targets: { sessions: [], machines: [randomUUID()] } }, code: 'credential_scope_denied' },
    { name: 'a key without this Action', grant: { actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] } }, code: 'credential_scope_denied' },
    // The start is no longer the key's own request behind this Home, so a limit read on the computer would be lost.
    { name: 'a key limited to some models', grant: { models: [{ agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'small' }] }, code: 'credential_scope_denied' },
    { name: 'a key limited to some permission modes', grant: { permissionModes: ['read-only'] }, code: 'credential_scope_denied' },
    { name: 'a key that must ask first', grant: { actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } } }, code: 'approval_required' },
] as const)('refuses $name before anything reaches the shared computer', async ({ grant, code }) => {
    const j = await createGuestJourney('full');
    try {
        const refused = await j.start((await j.createKey(structuredClone(grant) as Partial<ApiTokenGrantV1>)).token);
        expect(refused.body).toContain(code);
        expect(j.received).toEqual([]);
        expect(await db.accountSignIn.count({ where: { accountId: j.guest.id } })).toBe(0);
    } finally { await j.app.close(); }
});

it("refuses a start the person's own Action settings hold for their answer", async () => {
    const j = await createGuestJourney('full');
    try {
        await db.account.update({ where: { id: j.guest.id }, data: { settings: JSON.stringify({ t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['api'] } } } } }) } });
        expect((await j.start((await j.createKey()).token)).json()).toMatchObject({ execution: { ok: false, errorCode: 'approval_required' } });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it.each([
    { name: 'a start without its Agent', input: { agentTarget: undefined }, names: 'agentTarget' },
    // Only the person's own device can open these. The shared computer would have to look in its owner's settings.
    { name: 'a start with a Preset', input: { profileId: 'my-preset' }, names: 'profileId' },
    { name: 'a start with a Role', input: { roleId: 'my-role' }, names: 'roleId' },
])('refuses $name by its field', async ({ input, names }) => {
    const j = await createGuestJourney('full');
    try {
        const refused = await j.start((await j.createKey()).token, input);
        expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'invalid_parameters', error: expect.stringContaining(names) } });
        expect(j.received).toHaveLength(0);
    } finally { await j.app.close(); }
});

it.each([
    { localId: 'anthropic', authenticationModeId: 'api-key', accessClass: 'full', canStart: true },
    { localId: 'anthropic', authenticationModeId: 'api-key', accessClass: 'restricted', canStart: true },
    { localId: 'claude-subscription', authenticationModeId: 'setup-token', accessClass: 'restricted', canStart: false },
] as const)('checks $localId saved by reference on a $accessClass shared computer', async ({ localId, authenticationModeId, accessClass, canStart }) => {
    const j = await createGuestJourney(accessClass);
    connectRoutes(j.app);
    try {
        await publishBundledManifest(j.guest.id, 'claude');
        const seed = new Uint8Array(randomBytes(32));
        const { installationId } = await db.machine.update({ where: { id: j.machineId }, data: {
            installationXWingPublicKey: Buffer.from((await createXWingDraft11Recipient(seed)).publicKey) } });
        const value = 'sk-ant-fixture-guest-selected';
        const resourceId = await saveSecret(j.guest.id, value);
        const accountId = 'chosen';
        const service = { pluginId: 'happier.agent.claude', localId };
        const ref = { service, accountId };
        const bearer = await auth.createToken(j.guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const saved = await j.app.inject({
            method: 'POST', url: '/v4/connect/qualified/credential',
            headers: { authorization: `Bearer ${bearer}`, ...currentAccountStoredContentCompatibilityHeaders },
            payload: { ref, authenticationModeId, expectedCredentialRevision: null, metadata: { kind: 'token', scopes: [] },
                content: { t: 'plain', v: { v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(resourceId) } } },
                savedSecretResourceIds: [resourceId], savedSecretRevisions: [{ resourceId, expectedRevision: 1 }] },
        });
        expect(saved.statusCode, saved.body).toBe(200);
        const key = await j.createKey();
        const measured = await captureSqlTelemetry(async () => {
            const input = {
                agentTarget: { kind: 'agent', identity: { pluginId: service.pluginId, localId: 'claude' } },
                connectedServices: { v: 2, bindingsByServiceId: {
                    [`${service.pluginId}/${localId}`]: { source: 'connected', selection: 'profile', profileId: accountId },
                } },
            };
            return accessClass === 'restricted'
                ? j.startViaApp(key.token, input) : (await j.start(key.token, input)).json().execution;
        });
        const answer = measured.result;
        if (!canStart) {
            expect(answer).toMatchObject({ ok: false, errorCode: 'connected_account_own_machine_required' });
            expect(j.received).toHaveLength(0);
            return;
        }
        console.info('Guest API-key referenced sign-in start SQL statements', {
            accessClass, count: measured.summary?.sqlCount, forwarded: j.received.length });
        expect(answer).toMatchObject({ ok: true });
        expect(JSON.stringify(j.received)).not.toContain(key.token);
        expect(JSON.stringify(j.received)).not.toContain(value);
        const signed = j.signedStart();
        expect(signed.binding.startConnectedAccounts).toEqual([{ ref, credentialRevision: saved.json().credentialRevision }]);
        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        const sessionId = String(born.json().session.id);
        const read = await j.readGrants(signed, sessionId);
        expect(read.statusCode, read.body).toBe(200);
        const result = SessionSecretGrantResultV1Schema.parse(read.json());
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.grants).toHaveLength(1);
        expect(result.grants[0]?.credential).toMatchObject({ kind: 'connectedService', ...ref });
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, grant: result.grants[0]!, sessionId,
            machineId: j.machineId, installationId: installationId!, installationXWingSeed: seed,
            issuer: { homeId: await getOrCreateServerIdentityId(), accountId: j.guest.id } }))
            .toMatchObject({ kind: 'connectedService', authenticationModeId, payload: { v: 1, values: { token: value } } });
    } finally { await j.app.close(); }
});

it.each([
    { lost: 'installation recipient', connected: false, code: 'saved_secret_unavailable', message: /API_KEY/ },
    { lost: 'saved secret revision', connected: false, code: 'saved_secret_unavailable', message: /API_KEY/ },
    { lost: 'connected account', connected: true, code: 'connected_account_session_binding_unavailable', message: /sign-in/ },
    { lost: 'connected account revision', connected: true, code: 'connected_account_session_binding_unavailable', message: /sign-in/ },
] as const)('refuses a signed guest start that loses its $lost before the first grant read', async ({ lost, connected, code, message }) => {
    await withConfiguredDaemonTestHome({ prefix: 'guest-grant-read-' }, async ({ homeDir }) => {
        const j = await createGuestJourney('full', { installation: await installationStore.readOrCreateInstallationIdentity() });
        const origin = 'http://home.test';
        const restoreHttp = installAxiosFastifyAdapter({ app: j.app, origin, restoreSignedRequests: true });
        connectRoutes(j.app);
        try {
            await updateMachineRegistration(current => ({ ...current, accountId: j.owner.id, machineId: j.machineId, confirmedByServer: true }));
            const accountId = j.guest.id;
            const value = 'guest-selected-secret';
            const resourceId = await saveSecret(accountId, value);
            const ref = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'chosen' };
            const input = connected ? {
                agentTarget: { kind: 'agent', identity: { pluginId: ref.service.pluginId, localId: 'claude' } },
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: ref.accountId },
                } },
            } as const : naming(resourceId);
            const bearer = await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const headers = { authorization: `Bearer ${bearer}`, ...currentAccountStoredContentCompatibilityHeaders };
            const saveAccount = async (expectedCredentialRevision: string | null, token: string): Promise<string> => {
                const response = await j.app.inject({ method: 'POST', url: '/v4/connect/qualified/credential', headers,
                    payload: { ref, authenticationModeId: 'api-key', expectedCredentialRevision,
                        ...(expectedCredentialRevision === null ? {} : { expectedConfigurationRevision: null }),
                        metadata: { kind: 'token', scopes: [] },
                        content: { t: 'plain', v: { v: 1, values: { token } } }, savedSecretResourceIds: [], savedSecretRevisions: [] } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().credentialRevision;
            };
            let revision: string | null = null;
            if (connected) {
                await publishBundledManifest(accountId, 'claude');
                revision = await saveAccount(null, value);
            }
            const started = await j.start((await j.createKey()).token, input);
            expect(started.json(), started.body).toMatchObject({ execution: { ok: true } });
            const signed = j.signedStart();
            expect(signed.binding).toMatchObject(connected
                ? { startConnectedAccounts: [{ ref, credentialRevision: revision }] }
                : { startSavedSecrets: [{ resourceId, resourceRevision: 1 }] });
            const signedPaths: string[] = [];
            const authorization: ExternalActionExecutionAuthorizationV1 = { ...signed, requesterHttpProjection: {
                accountId, serverId: cliConfiguration.activeServerId, serverIdentityId: signed.binding.serverIdentityId,
                serverHttpBaseUrl: origin, accountEncryptionMode: 'plain', isCurrent: async () => true,
                createRequestHeaders: async ({ method, path, body }) => {
                    signedPaths.push(path);
                    return { ...currentAccountStoredContentCompatibilityHeaders,
                        ...j.sign(signed, method === 'POST' ? 'POST' : 'GET', path, body as Record<string, unknown> | undefined) };
                },
            } };
            let bornSessionId: string | undefined;
            let subscribed = false;
            const result = await commitDaemonLaunchSession({
                api: { getOrCreateSession: async () => { throw new Error('Unexpected computer owner Session'); } },
                credentials: { token: await j.machineBearer(), encryption: null }, directory: homeDir,
                options: { ...input, directory: homeDir, spawnActionContext: { externalActionExecutionAuthorization: authorization },
                    projectSetupOperation: { remainingStartupMs: () => 3_000 } as NonNullable<
                        Parameters<typeof commitDaemonLaunchSession>[0]['options']['projectSetupOperation']> },
                onRestrictedBirthReadiness: () => { subscribed = true; return () => {}; },
                onCommitted: async ({ sessionId }) => {
                    bornSessionId = sessionId;
                    switch (lost) {
                        case 'installation recipient':
                            await db.machine.update({ where: { id: j.machineId }, data: { installationXWingPublicKey: null } });
                            break;
                        case 'saved secret revision':
                            expect(await inTx(tx => updateSavedSecretResourceInTx(tx, { accountId, resourceId, expectedRevision: 1,
                                displayName: value, kind: 'token', storedContent: { t: 'plain', v: { v: 1, name: value, kind: 'token', value: 'rotated' } } })))
                                .toMatchObject({ ok: true });
                            break;
                        case 'connected account': {
                            const query = new URLSearchParams({ ref: encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref),
                                expectedCredentialRevision: revision!, cleanupGroupReferences: 'false' });
                            const deleted = await j.app.inject({ method: 'DELETE', url: `/v4/connect/qualified/credential?${query}`, headers });
                            expect(deleted.statusCode, deleted.body).toBe(200);
                            break;
                        }
                        case 'connected account revision':
                            expect(await saveAccount(revision, 'rotated')).not.toBe(revision);
                            break;
                    }
                },
            });
            expect(bornSessionId).toBeDefined();
            expect(signedPaths).toEqual(['/v1/sessions', `/v1/sessions/${bornSessionId}/machine-secret-grants`]);
            expect(await db.machineSecretGrant.count({ where: { sessionId: bornSessionId, machineId: j.machineId } })).toBe(0);
            expect(result).toMatchObject({ ok: false, result: { type: 'error', errorDetail: { code }, errorMessage: expect.stringMatching(message) } });
            expect(subscribed).toBe(false);
        } finally {
            restoreHttp();
            await j.app.close();
        }
    });
});

it.each(['full', 'restricted'] as const)('refuses a guest sign-in that Home cannot renew on a %s shared computer', async accessClass => {
    const j = await createGuestJourney(accessClass);
    connectRoutes(j.app);
    try {
        const profileId = 'chosen';
        const serviceId = 'openai-codex';
        const service = { pluginId: 'happier.agent.codex', localId: 'openai' };
        const token = 'guest-chosen-credential';
        const bearer = await auth.createToken(j.guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const saved = await j.app.inject({
            method: 'POST', url: `/v3/connect/${serviceId}/profiles/${profileId}/credential`,
            headers: { authorization: `Bearer ${bearer}`, ...currentAccountStoredContentCompatibilityHeaders },
            payload: { expectedCredentialRevision: null, content: { t: 'plain', v: {
                v: 1, serviceId, profileId, kind: 'oauth', createdAt: 1, updatedAt: 1, expiresAt: null, token: null,
                oauth: { accessToken: token, refreshToken: 'guest-refresh', idToken: null, scope: null, tokenType: null,
                    providerAccountId: null, providerEmail: 'fixture@example.com', raw: null },
            } } },
        });
        expect(saved.statusCode, saved.body).toBe(200);
        const key = await j.createKey();
        const measured = await captureSqlTelemetry(() => j.start(key.token, { connectedServices: { v: 2, bindingsByServiceId: {
            [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId },
        } } }));
        const answer = measured.result;
        console.info("Guest API-key sign-in start SQL statements", { accessClass, count: measured.summary?.sqlCount,
            forwarded: j.received.length });
        expect(answer.json(), answer.body).toMatchObject({ execution: { ok: false,
            errorCode: 'connected_account_session_binding_unavailable', error: expect.stringContaining('Start it in the Happier app, or use a Team account.') } });
        expect(j.received).toHaveLength(0);
    } finally { await j.app.close(); }
});

async function publishBundledManifest(accountId: string, name: string) {
    const asset = new URL(`../../../../../../cli/assets/bundled-plugin-manifests/${name}.json`, import.meta.url);
    const manifest = PluginManifestV2Schema.parse(readIndexedBundledDeclarationManifest(asset));
    await createPluginAvailabilityOperations().claimCollectionWriters({ accountId, input: { manifest } });
    return manifest;
}

it.each([
    { accessClass: 'full', enabled: false }, { accessClass: 'restricted', enabled: false },
    { accessClass: 'full', enabled: true }, { accessClass: 'restricted', enabled: true },
] as const)('checks a saved Provider on a $accessClass shared computer (guest has not enabled unless $enabled)', async ({ accessClass, enabled }) => {
    const j = await createGuestJourney(accessClass);
    registerProviderConnectionsRoutes(j.app);
    try {
        const connectionId = 'pc_chosen';
        const modelId = 'openai/gpt-5.2';
        const contributionKey = 'happier.provider.openrouter/openrouter';
        const value = 'chosen-provider-credential';
        const resourceId = await saveSecret(j.guest.id, value);
        const secretRef = formatSharedSavedSecretRefV1(resourceId);
        let catalog: ProviderConnectionsCatalogV1 = {
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey },
                role: 'default', displayName: 'OpenRouter', displayNameMode: 'automatic', deployment: { kind: 'external' },
                revision: 0, createdAt: 1, updatedAt: 1 }],
            manualModelsByConnectionId: { [connectionId]: [{ id: modelId, name: 'GPT-5.2', addedAt: 1 }] },
            secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: secretRef } } },
        };
        const seed = new Uint8Array(randomBytes(32));
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } });
        if (enabled) {
            const manifest = await publishBundledManifest(j.guest.id, 'openrouter');
            const definition = manifest.contributes.providers?.find(candidate => candidate.id === 'openrouter');
            if (!definition) throw new Error('Expected the bundled Provider declaration');
            const enable = createAccountProviderActionExecuteV1({
                assertCurrent() {}, now: () => 1,
                readCatalog: async () => ({ status: 'ready', revision: 0, catalog }),
                writeCatalog: async input => { catalog = input.catalog; return { status: 'updated' }; },
                readDefinitions: async () => [{ contributionKey, definition, provenance: 'first_party' }],
            });
            expect(await enable(parseProviderActionRequestV1('providers.connections.enabled.set', {
                action: 'setEnabled', scope: 'machine', connectionId, machineId: j.machineId, enabled: true,
            }), { surface: 'ui' }, { machineId: j.machineId, cause: refuseActionOnSessionWithoutRequesterSignInV1().failureCause })).toMatchObject({ ok: true });
            await db.machine.update({ where: { id: j.machineId }, data: {
                installationXWingPublicKey: Buffer.from((await createXWingDraft11Recipient(seed)).publicKey) } });
        }

        const bearer = await auth.createToken(j.guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const { settingsVersion } = await db.account.findUniqueOrThrow({ where: { id: j.guest.id }, select: { settingsVersion: true } });
        const saved = await j.app.inject({
            method: 'POST', url: PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
            headers: { authorization: `Bearer ${bearer}`, ...currentAccountStoredContentCompatibilityHeaders },
            payload: { expectedRevision: 'absent', sourceSettingsVersion: settingsVersion, referencedSavedSecretIds: [secretRef],
                savedSecretRevisions: [{ resourceId, expectedRevision: 1 }], content: { t: 'plain', v: catalog } },
        });
        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json(), saved.body).toMatchObject({ status: 'updated', revision: 0 });
        const key = await j.createKey();
        const measured = await captureSqlTelemetry(async () => {
            const input = { modelSelection: { v: 1, updatedAt: 1, ref: {
                agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId,
            } } };
            return accessClass === 'restricted'
                ? j.startViaApp(key.token, input) : (await j.start(key.token, input)).json().execution;
        });
        console.info('Guest API-key saved Provider start SQL statements', {
            accessClass, enabled, count: measured.summary?.sqlCount, forwarded: j.received.length,
        });
        const answer = measured.result;
        if (!enabled) {
            expect(answer).toMatchObject({ ok: false, errorCode: 'provider_not_enabled_on_machine' });
            expect(j.received).toHaveLength(0);
            return;
        }
        expect(answer).toMatchObject({ ok: true });
        expect(JSON.stringify(j.received)).not.toContain(key.token);
        expect(JSON.stringify(j.received)).not.toContain(value);
        const signed = j.signedStart();
        expect(signed.binding.startProvider).toMatchObject({ machineId: j.machineId, revision: 0,
            catalog: { connections: [{ id: connectionId }], manualModelsByConnectionId: { [connectionId]: [{ id: modelId }] } } });
        expect(signed.binding.startSavedSecrets).toEqual([{ resourceId, resourceRevision: 1 }]);
        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        const sessionId = String(born.json().session.id);
        const updated = await j.app.inject({
            method: 'POST', url: PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
            headers: { authorization: `Bearer ${bearer}`, ...currentAccountStoredContentCompatibilityHeaders },
            payload: { expectedRevision: 0, referencedSavedSecretIds: [secretRef], savedSecretRevisions: [],
                content: { t: 'plain', v: { ...catalog, connections: [...catalog.connections, {
                    v: 1, id: 'pc_other', source: { kind: 'contribution', contributionKey }, role: 'named',
                    displayName: 'Another connection', displayNameMode: 'custom', deployment: { kind: 'external' },
                    revision: 0, createdAt: 2, updatedAt: 2,
                }] } } },
        });
        expect(updated.statusCode, updated.body).toBe(200);
        expect(updated.json(), updated.body).toMatchObject({ status: 'updated', revision: 1 });
        const read = await j.readGrants(signed, sessionId);
        expect(read.statusCode, read.body).toBe(200);
        const result = SessionSecretGrantResultV1Schema.parse(read.json());
        if (!result.ok) throw new Error(result.error);
        expect(result.grants).toHaveLength(1);
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, grant: result.grants[0]!, sessionId,
            machineId: j.machineId, installationId: installationId!, installationXWingSeed: seed,
            issuer: { homeId: await getOrCreateServerIdentityId(), accountId: j.guest.id } }))
            .toMatchObject({ kind: 'savedSecret', value });
    } finally { await j.app.close(); }
});

it('refuses a Team model outside the API key grant before asking for present consent', async () => {
    const j = await createGuestJourney('full');
    try {
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const modelId = 'small';
        const modelSelection = { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: 'team', resourceId: 'resource',
            expectedResourceRevision: 0, deliveryMode: 'brokered', agentTargetKey, modelId } };
        const limited = await j.createKey({ models: [{ agentTargetKey, providerConnectionId: null, modelId }] });
        const refused = await j.start(limited.token, { modelSelection });
        expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'credential_scope_denied' } });
        const full = await j.start((await j.createKey()).token, { modelSelection });
        expect(full.json(), full.body).toMatchObject({ execution: { ok: false, errorCode: 'present_user_required' } });
        expect(j.received).toHaveLength(0);
    } finally { await j.app.close(); }
});

it('refuses a start in an Environment on that computer by its field', async () => {
    const j = await createGuestJourney('full');
    try {
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId }, select: { installationId: true } });
        const refused = await j.start((await j.createKey()).token, { sessionPlacement: { kind: 'in_place', workspace: { v: 2, kind: 'managed',
            serverId: await getOrCreateServerIdentityId(), workspaceId: 'workspace', managedId: 'environment',
            controller: { machineId: j.machineId, installationId }, rootPath: '/workspace' } } });
        expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'invalid_parameters', error: expect.stringContaining('sessionPlacement') } });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it('answers a person without access as if the computer did not exist', async () => {
    const j = await createGuestJourney('full', { shared: false });
    try {
        const key = await j.createKey();
        const existing = await j.start(key.token);
        const missingId = randomUUID();
        const missing = await j.start(key.token, {}, missingId);
        expect(existing.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_not_local' } });
        expect({ ...missing.json(), requestId: null }).toEqual({ ...existing.json(), requestId: null });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it("refuses a start the person's own check must allow first", async () => {
    const j = await createGuestJourney('full');
    try {
        const automationId = randomUUID();
        const actionTrigger = (id: string, phase: 'before' | 'after') => {
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const definition = AutomationActionTriggerSchema.parse({ kind: 'action', phase, actionIds: [id],
                ...(phase === 'before' ? { mode: 'wait', onFailure: 'refuse' } : {}) });
            const { actionIds, ...structural } = projectAutomationActionTriggerStructuralV1(definition);
            return { id: triggerId, enabled: true, ...structural, actionId: id, actionIdsJson: JSON.stringify(actionIds),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: 'action' }, definition })) };
        };
        await db.automation.create({ data: { id: automationId, accountId: j.guest.id, name: 'Check a start', enabled: true,
            templateVersion: 1, templateCiphertext: 'workflow', triggers: { create: [
                actionTrigger(actionId, 'after'), actionTrigger(SESSION_STOP_ACTION_ID_V1, 'before'),
            ] } } });
        const key = await j.createKey();
        expect((await j.start(key.token)).json()).toMatchObject({ execution: { ok: true } });
        await db.automationTrigger.create({ data: { ...actionTrigger(actionId, 'before'), automationId } });
        expect((await j.start(key.token)).json()).toMatchObject({ execution: { ok: false,
            failureCause: { nativeErrorReason: 'action_automation_selection_unavailable' } } });
        expect(j.received).toHaveLength(1);
    } finally { await j.app.close(); }
});

it("starts a person's Session on their own Restricted computer by their own API key", async () => {
    const j = await createGuestJourney('restricted', { starter: 'owner' });
    try {
        const key = await j.createKey();
        expect((await j.start(key.token)).json()).toMatchObject({ execution: { ok: true } });
        const signed = j.signedStart();
        expect(signed.binding).toMatchObject({ accountId: j.owner.id, custodianAccountId: j.owner.id, restrictedTarget: true,
            authentication: { kind: 'terminal' } });
        expect(JSON.stringify(j.received[0])).not.toContain(key.token);
        expect(matchesInstalledRestrictedSpawnScope({ v: 1, homeId: signed.binding.serverIdentityId, machineId: j.machineId,
            installationId: signed.binding.installationId }, signed)).toBe(true);
        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
    } finally { await j.app.close(); }
});

it('refuses a start by API key on a computer that a Run made for itself, before anything reaches it', async () => {
    const j = await createGuestJourney('restricted', { starter: 'owner' });
    try {
        // A Run's own computer is the one whose installation is signed for that Run.
        await db.machine.update({ where: { id: j.machineId }, data: { installationBinding: { v: 2 } } });
        const refused = await j.start((await j.createKey()).token);
        expect(refused.json(), refused.body).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable',
            details: { reason: 'machine_serves_run_only', requiredFact: 'admitted_run', remedy: 'start_from_run' } } });
        expect(j.received).toEqual([]);
    } finally { await j.app.close(); }
});

it("leaves a start on the person's own computer with their key", async () => {
    const j = await createGuestJourney('full');
    try {
        const ownKey = await auth.createApiToken({ accountId: j.owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(j.owner.id, 'Own key'), grant: API_TOKEN_FULL_GRANT_V1 });
        expect((await j.start(ownKey.token)).json()).toMatchObject({ execution: { ok: true } });
        expect(j.signedStart().binding).toMatchObject({ accountId: j.owner.id, credentialId: ownKey.tokenId });
        expect(j.signedStart().binding).not.toHaveProperty('startedByApiTokenId');
        expect(await db.accountSignIn.count({ where: { accountId: j.owner.id } })).toBe(0);
    } finally { await j.app.close(); }
});

/** A guest who signs in as a person, and a Restricted computer that registered its keys while its plain owner signed nothing. */
async function createUnsignedRestrictedJourney(starter: 'guest' | 'owner' = 'guest', accessClass: 'full' | 'restricted' = 'restricted') {
    const j = await createGuestJourney(accessClass, { starter });
    const { createSessionDataKeyCipher } = await import('../../../../../../cli/src/api/encryption');
    const seed = new Uint8Array(randomBytes(32));
    await db.machine.update({ where: { id: j.machineId }, data: {
        installationXWingPublicKey: Buffer.from((await createXWingDraft11Recipient(seed)).publicKey) } });
    const signIn = (accountId: string) => auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const bearer = await signIn(j.guest.id);
    const request = () => ({ requestId: randomUUID(), target: { kind: 'machine' as const, machineId: j.machineId }, input: {
        directory: { kind: 'path', path: '/workspace' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } });
    const ask = (as = bearer, envelope: Record<string, unknown> = { v: 1, ...request() }, startsWithoutSignIn?: true) => j.app.inject({ method: 'POST',
        url: `/v1/actions/${actionId}/execution-authorization`, headers: { authorization: `Bearer ${as}` },
        payload: { v: 1, machineId: j.machineId, envelope,
            ...(startsWithoutSignIn ? { startsWithoutSignIn, restrictedSpawnBeforeActionSelection: [] } : {}) } });
    const askEncrypted = async (accountId: string, as: string, startsWithoutSignIn?: true) => {
        const { input, ...bound } = request();
        const { tokenEpoch } = await db.account.findUniqueOrThrow({ where: { id: accountId } });
        return ask(as, sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes,
            material: { type: 'dataKey', machineKey: new Uint8Array(randomBytes(32)) }, input, binding: { serverIdentityId: await getOrCreateServerIdentityId(),
                accountId, authentication: { kind: 'account', tokenEpoch }, actionId, ...bound } }), startsWithoutSignIn);
    };
    const published: { path: string; status: number }[] = [];
    const publish = (signed: ExternalActionExecutionAuthorizationV1, sessionId: string, dataKey: Uint8Array | undefined,
        selected: Parameters<typeof publishRestrictedSpawnSessionV1>[0]['selected']) => publishRestrictedSpawnSessionV1({
        authorization: signed, installation: signed.installationRecipient!, sessionId, dataKey, selected, randomBytes, checkCurrent: () => {},
        createSessionCipher: createSessionDataKeyCipher,
        request: async (method, path, payload, headers) => {
            const sent = await j.app.inject({ method, url: path, payload: payload as Record<string, unknown>,
                headers: { authorization: `Bearer ${bearer}`, ...headers } });
            published.push({ path, status: sent.statusCode });
            return { status: sent.statusCode, ok: sent.statusCode === 200, body: sent.json() };
        } });
    return { ...j, seed, bearer, signIn, ask, askEncrypted, publish, published };
}

it.each([
    { starter: 'guest', picked: 'a picked secret' }, { starter: 'guest', picked: 'nothing picked' },
    { starter: 'owner', picked: 'a picked secret' }, { starter: 'owner', picked: 'nothing picked' },
] as const)("runs the $starter's Session with $picked on a Restricted computer whose plain owner signed nothing", async ({ starter, picked }) => {
    const j = await createUnsignedRestrictedJourney(starter);
    try {
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: j.machineId } });
        const homeId = await getOrCreateServerIdentityId();
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: j.guest.id, resourceId: `secret-${j.guest.id}`, displayName: 'Token',
            kind: 'token', encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Token', kind: 'token', value: 'guest-secret' } } })))
            .toMatchObject({ ok: true });
        const answer = await j.ask();
        expect(answer.statusCode, answer.body).toBe(200);
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, ...answer.json() });
        // The computer takes it as a start that brings no sign-in, whoever it belongs to.
        expect(signed.binding).toMatchObject({ accountId: j.guest.id, custodianAccountId: j.owner.id, restrictedTarget: true });
        const scope = { v: 1 as const, homeId, machineId: j.machineId, installationId: installationId! };
        expect(matchesInstalledRestrictedSpawnScope(scope, signed)).toBe(true);
        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        const sessionId: string = born.json().session.id;
        // The computer records where a Session runs once it is up; the fixture does that in its place.
        await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: { homeId, accountId: j.guest.id, sessionId, machineId: j.machineId, installationId } } });

        await j.publish(signed, sessionId, undefined, picked === 'nothing picked' ? [] : [
            { credential: { kind: 'savedSecret', resourceId: `secret-${j.guest.id}`, resourceRevision: 1 },
                open: async () => ({ kind: 'savedSecret', value: 'guest-secret' }) }]);

        // This start has a device of the person, and on somebody else's computer it alone binds it: it never meets a row of the Home.
        // A birth on the person's own computer has always bound it, which their device accepts.
        expect(j.published.filter(({ path }) => path.startsWith('/v1/access-keys/'))).toEqual([{ path: `/v1/access-keys/${sessionId}/${j.machineId}`,
            status: starter === 'guest' ? 200 : 409 }]);
        expect(await db.accessKey.count({ where: { sessionId } })).toBe(1);

        const running = await j.installed(signed)('GET', `/v2/sessions/${sessionId}`);
        expect(running.statusCode, running.body).toBe(200);
        const read = await j.readGrants(signed, sessionId);
        expect(read.statusCode, read.body).toBe(200);
        const received = SessionSecretGrantResultV1Schema.parse(read.json());
        if (!received.ok) throw new Error('The computer must read the grants of its Session');
        expect(await Promise.all(received.grants.map(grant => openMachineSessionSecretGrantV1({ sessionCipher: null, grant, sessionId,
            machineId: j.machineId, installationId: installationId!, installationXWingSeed: j.seed, issuer: { homeId, accountId: j.guest.id } }))))
            .toEqual(picked === 'nothing picked' ? [] : [{ kind: 'savedSecret', value: 'guest-secret' }]);

        // Once the owner turned encryption on, this computer has no signature: neither person can create a Session there.
        const owner = await j.signIn(j.owner.id);
        await db.account.update({ where: { id: j.owner.id }, data: { encryptionMode: 'e2ee' } });
        await db.machine.update({ where: { id: j.machineId }, data: { metadata: 'encrypted', dataEncryptionKey: null } });
        if (starter === 'guest') expect((await j.ask()).json()).toMatchObject({ failureCause: { errorCode: 'recipient_encryption_incompatible' } });
        expect((await j.askEncrypted(j.owner.id, owner)).json()).toMatchObject({ code: 'requester_account_material_unavailable' });
    } finally { await j.app.close(); }
});

it.each(['grant changes', 'older work sign-in', 'new publisher generation', 'replacement installation'] as const)(
    'reads the exact signed guest Session with %s', async change => {
    const j = await createGuestJourney('full');
    try {
        const grant = { actorAccountId: j.owner.id, machineId: j.machineId,
            principal: { kind: 'account' as const, accountId: j.guest.id } };
        const setAccess = async (accessClass: 'full' | 'restricted') => {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: 'view', accessClass })))
                .toMatchObject({ kind: 'saved', grant: { accessClass } });
        };
        await setAccess('restricted');
        const bearer = await auth.createToken(j.guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const machineBearer = await j.machineBearer();
        const mint = async () => j.app.inject({
            method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
            headers: { authorization: `Bearer ${bearer}` },
            payload: { v: 1, machineId: j.machineId, envelope: { v: 1, requestId: randomUUID(),
                target: { kind: 'machine', machineId: j.machineId }, input: { directory: { kind: 'path', path: '/workspace' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } },
        });
        const readProof = async () => {
            const minted = await mint();
            expect(minted.statusCode, minted.body).toBe(200);
            return ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, ...minted.json() });
        };
        const signed = await readProof();
        expect(signed.binding).toMatchObject({ accountEncryptionMode: 'plain', authentication: { kind: 'account' }, restrictedTarget: true });
        expect(signed.binding.sealsRequesterSignIn).toBeUndefined();
        const workSignInId = (await auth.verifyExternalActionExecutionAuthorizationClaims(signed.token))?.requesterSignInId;
        if (!workSignInId) throw new Error('Expected the signed start to name the work sign-in');
        const born = await j.bear(signed);
        expect(born.statusCode, born.body).toBe(200);
        const sessionId: string = born.json().session.id;
        const sibling = await db.session.create({ data: { accountId: j.guest.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        // The installed runtime records the placement of each Session on this computer.
        for (const id of [sessionId, sibling.id]) {
            await db.session.update({ where: { id }, data: { runtimeMachineTarget: {
                homeId: signed.binding.serverIdentityId, accountId: j.guest.id, sessionId: id,
                machineId: j.machineId, installationId: signed.binding.installationId,
            } } });
            const published = await j.app.inject({
                method: 'POST', url: `/v1/access-keys/${id}/${j.machineId}`,
                headers: { authorization: `Bearer ${bearer}` },
                payload: { data: `session-machine-control:${randomUUID()}` },
            });
            expect(published.statusCode, published.body).toBe(200);
        }
        const read = (id: string, proof = signed, headers?: ReturnType<typeof j.sign>) => {
            const url = `/v2/sessions/${id}`;
            return j.app.inject({ method: 'GET', url, headers: { ...currentAccountStoredContentCompatibilityHeaders,
                authorization: `Bearer ${machineBearer}`, ...(headers ?? j.sign(proof, 'GET', url)) } });
        };
        const initial = await read(sessionId);
        expect(initial.statusCode, initial.body).toBe(200);

        if (change === 'older work sign-in') {
            await db.accountSignIn.update({ where: { id: workSignInId }, data: {
                createdAt: new Date(Date.now() - 3 * 60_000),
            } });
            expect((await read(sessionId)).statusCode).toBe(200);
            const nextProof = await readProof();
            const nextBirth = await j.bear(nextProof);
            expect(nextBirth.statusCode, nextBirth.body).toBe(200);
            expect((await read(nextBirth.json().session.id, nextProof)).statusCode).toBe(200);
            return;
        }
        if (change === 'new publisher generation') {
            // The publisher owns this persisted generation. Vary only that fact at the signed HTTP boundary.
            await db.session.update({ where: { id: sessionId }, data: { publisherGeneration: { increment: 1 } } });
            expect((await read(sessionId)).statusCode).toBe(200);
            return;
        }
        if (change === 'replacement installation') {
            const oldRequest = j.sign(signed, 'GET', `/v2/sessions/${sessionId}`);
            await j.replaceInstallation();
            expect((await read(sessionId, signed, oldRequest)).statusCode).toBe(403);
            const nextProof = await readProof();
            const nextBirth = await j.bear(nextProof);
            expect(nextBirth.statusCode, nextBirth.body).toBe(200);
            expect((await read(nextBirth.json().session.id, nextProof)).statusCode).toBe(200);
            return;
        }

        await setAccess('full');
        await setAccess('restricted');
        await vi.waitFor(async () => expect(await db.accountSignIn.findFirst({
            where: { id: workSignInId, kind: 'terminal' },
        })).toBeNull());
        const reopened = await read(sessionId);
        expect(reopened.statusCode, reopened.body).toBe(200);
        expect(reopened.json()).toMatchObject({ session: { id: sessionId } });
        expect((await read(sibling.id)).statusCode).toBe(403);
        const birthUrl = '/v1/sessions';
        const birth = { tag: deriveRestrictedSpawnSessionCreationTagV1(signed.binding), metadataLayoutVersion: 1,
            sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) }, ownerMetadata: { t: 'plain', v: { v: 1 } },
            dataEncryptionKey: null, encryptionMode: 'plain' };
        const repeatedBirth = await j.app.inject({ method: 'POST', url: birthUrl, payload: birth,
            headers: { authorization: `Bearer ${machineBearer}`, ...j.sign(signed, 'POST', birthUrl, birth) } });
        expect(repeatedBirth.statusCode, repeatedBirth.body).toBe(403);

        await setAccess('full');
        expect((await read(sessionId)).statusCode).toBe(403);
        await inTx(tx => removeMachineAccessGrantInTx(tx, grant));
        expect((await read(sessionId)).statusCode).toBe(403);
    } finally { await j.app.close(); }
});

it.each(['plain', 'e2ee'] as const)('starts, lends and Follows on a Full computer with a %s owner and no current binding', async ownerMode => {
    const j = await createUnsignedRestrictedJourney('guest', 'full');
    registerSessionFollowSourceRoutes(j.app);
    machinesRoutes(j.app);
    try {
        const ownerSeed = ownerMode === 'plain' ? 66 : 67;
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: j.owner.id,
            machineId: j.machineId, principal: { kind: 'account', accountId: j.guest.id }, level: 'view', accessClass: 'restricted',
        }))).toMatchObject({ kind: 'saved', grant: { accessClass: 'restricted' } });
        const owner = await createRotatedE2eeAccount({ existingAccountId: j.owner.id, seed: ownerSeed });
        const guest = await createRotatedE2eeAccount({ existingAccountId: j.guest.id });
        const pq = await inTx(tx => readCurrentAccountPqBindingInTx(tx, j.owner.id));
        const machine = await db.machine.findUniqueOrThrow({ where: { id: j.machineId } });
        if (!pq || !machine.installationId || !machine.installationMlDsa65PublicKey || !machine.installationXWingPublicKey) {
            throw new Error('Expected the paired Account and installation keys');
        }
        const { homeId, mlDsa65Pk } = pq.binding;
        const { installationId, installationMlDsa65PublicKey, installationXWingPublicKey } = machine;
        const sign = (recoverySecret: Uint8Array<ArrayBuffer>, accountMlDsa65Pk: string) => signMachineInstallationBindingV1({
            payload: { v: 1, homeId, accountId: j.owner.id, machineId: j.machineId, installationId,
                installationMlDsa65Pk: Buffer.from(installationMlDsa65PublicKey).toString('base64url'),
                installationXWingPk: Buffer.from(installationXWingPublicKey).toString('base64url') },
            recoverySecret, accountMlDsa65Pk, randomBytes,
        });
        const formerBinding = ownerMode === 'plain' ? await sign(new Uint8Array(32).fill(ownerSeed + 12), mlDsa65Pk) : null;
        if (ownerMode === 'e2ee') {
            const { retiredContent } = owner;
            const key = createMachineDataEncryptionKeyV1({ material: { type: 'dataKey', machineKey: retiredContent.secretKey },
                dataKeyPublicKey: retiredContent.publicKey, randomBytes });
            const metadata = await sealSessionDataKeyBundleV0(decodePlainMachineStoredContent(machine.metadata), key.encryptionKey);
            await db.machine.update({ where: { id: j.machineId }, data: {
                metadata: Buffer.from(metadata).toString('base64'), dataEncryptionKey: new Uint8Array(key.dataEncryptionKey),
            } });
            const custodian = { actorAccountId: j.owner.id, machineId: j.machineId };
            const census = await inTx(tx => readMachineRecipientCensusInTx(tx, custodian));
            if ('kind' in census || !census.machineOwnerEnvelopeFingerprint || !census.callerDataEncryptionKey) {
                throw new Error('Expected the custodian’s Machine key census');
            }
            const { machineOwnerEnvelopeFingerprint, callerDataEncryptionKey } = census;
            const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({ purpose: 'machine',
                dataKey: key.encryptionKey, homeId, randomBytes, actor: { accountId: j.owner.id }, admits: () => true,
                recipients: census.recipients.filter(recipient => recipient.recipientAccountId === j.guest.id) });
            expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, { ...custodian,
                expectedMachineOwnerEnvelopeFingerprint: machineOwnerEnvelopeFingerprint,
                expectedCallerDataEncryptionKey: callerDataEncryptionKey, expectedMetadataVersion: census.content.metadataVersion,
                expectedDaemonStateVersion: census.content.daemonStateVersion, recipientKeyEnvelopes,
            }))).toMatchObject({ appliedRecipientAccountIds: [j.guest.id] });
        }
        if (formerBinding) {
            const identity = { installationId, installationMlDsa65PublicKey, installationXWingPublicKey,
                installationPublicKey: null, contentPublicKeyFingerprint: null, replacesMachineId: null };
            const paired = resolveInstallationIdentityUpdate(machine, { ...identity, installationBinding: formerBinding });
            if (!paired.ok) throw new Error(paired.reason);
            await inTx(tx => updateMachineInstallationIdentityInTx(tx, machine, paired.data));

            const admittedOwner = await db.account.findUniqueOrThrow({ where: { id: j.owner.id }, select: { seq: true } });
            await expect(inTx(tx => applyAccountEncryptionTransitionInTx(tx, { accountId: j.owner.id,
                expectedVersion: admittedOwner.seq, toMode: 'plain', contentKey: { kind: 'preserve' },
            }))).resolves.toMatchObject({ mode: 'plain' });
            const beforeRepublish = await db.machine.findUniqueOrThrow({ where: { id: j.machineId } });
            const republished = resolveInstallationIdentityUpdate(beforeRepublish, identity);
            if (!republished.ok) throw new Error(republished.reason);
            await inTx(tx => updateMachineInstallationIdentityInTx(tx, beforeRepublish, republished.data));
            expect(await db.machine.findUniqueOrThrow({ where: { id: j.machineId } })).toMatchObject({
                installationId, installationBinding: formerBinding,
            });
        }

        const minted = await j.askEncrypted(j.guest.id, j.bearer, true);
        expect(minted.statusCode, minted.body).toBe(200);
        const start = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, ...minted.json() });
        expect(start.installationRecipient).toMatchObject({ installationId, accessClass: 'full' });
        if (ownerMode === 'e2ee') {
            expect(start.installationRecipient?.custodianRecipient).toBeDefined();
            expect(start.installationRecipient).not.toHaveProperty('installationBinding');
        }
        await expect(verifyRestrictedSpawnSessionRecipientV1({ binding: start.binding, installation: start.installationRecipient! }))
            .resolves.not.toBeNull();

        const sessionDataKey = randomBytes(32);
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey: sessionDataKey,
            contentRoot: guest.rotatedRoot, randomBytes });
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: j.guest.id } });
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            material: { type: 'contentRoot', contentRoot: guest.rotatedRoot }, ownerMetadata: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
        });
        const born = await j.installed(start)('POST', '/v1/sessions', {
            tag: deriveRestrictedSpawnSessionCreationTagV1(start.binding), metadataLayoutVersion: 1,
            sharedMetadata: { ciphertext: 'opaque' }, ownerMetadata,
            dataEncryptionKey: Buffer.from(ownerEnvelope).toString('base64'), encryptionMode: 'e2ee', preparedFinalSessionId: randomUUID(),
        }, { machineId: j.machineId, installationId });
        expect(born.statusCode, born.body).toBe(200);
        const sessionId: string = born.json().session.id;
        const runtimeMachineTarget = { homeId, accountId: j.guest.id, sessionId, machineId: j.machineId, installationId };
        expect(await db.session.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({ runtimeMachineTarget });
        const resourceId = `secret-${j.guest.id}`;
        const resourceDataKey = randomBytes(32);
        const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [j.guest.id]))).get(j.guest.id)?.recipient;
        if (!recipient) throw new Error('Expected the guest’s current recipient');
        const ownerKeyEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
            purpose: 'saved-secret', dataKey: resourceDataKey, randomBytes });
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: j.guest.id, resourceId,
            displayName: 'Token', kind: 'token', encryptionMode: 'e2ee',
            storedContent: sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId, resourceDataKey,
                content: { v: 1, name: 'Token', kind: 'token', value: 'guest-secret' }, randomBytes }),
            keyEnvelopes: [{ ...ownerKeyEnvelope, encryptedDataKey: decodeBase64(ownerKeyEnvelope.encryptedDataKey) }],
        }))).toMatchObject({ ok: true });
        await j.publish(start, sessionId, sessionDataKey, [
            { credential: { kind: 'savedSecret', resourceId, resourceRevision: 1 },
                open: async () => ({ kind: 'savedSecret', value: 'guest-secret' }) },
        ]);
        const loan = await j.app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/machine-secret-grants/lent?project=1`,
            headers: { authorization: `Bearer ${j.bearer}` } });
        expect(loan.statusCode, loan.body).toBe(200);
        const placement = loan.json().projectSelection;
        expect(placement).toMatchObject({ custodianAccountId: j.owner.id, installation: { installationId, accessClass: 'full' } });
        if (formerBinding) expect(placement.installation.installationBinding).toEqual(formerBinding);
        else expect(placement.installation).not.toHaveProperty('installationBinding');

        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: j.owner.id,
            machineId: j.machineId, principal: { kind: 'account', accountId: j.guest.id }, level: 'view', accessClass: 'full',
        }))).toMatchObject({ kind: 'saved', grant: { accessClass: 'full' } });
        const terminal = await auth.createToken(j.guest.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
        const terminalLoan = await j.app.inject({
            method: 'GET', url: `/v1/sessions/${sessionId}/machine-secret-grants/lent?project=1`,
            headers: { authorization: `Bearer ${terminal}` },
        });
        expect(terminalLoan.statusCode, terminalLoan.body).toBe(403);
        const readInstallation = () => j.app.inject({
            method: 'GET', url: `/v1/machines/${j.machineId}`,
            headers: { authorization: `Bearer ${terminal}`, [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1',
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
        });
        const machineRead = await readInstallation();
        expect(machineRead.statusCode, machineRead.body).toBe(200);
        const installed = machineRead.json().machine;
        expect(installed).toMatchObject({ installationId, accessClass: 'full',
            installationMlDsa65PublicKey: Buffer.from(installationMlDsa65PublicKey).toString('base64url'),
            installationXWingPublicKey: Buffer.from(installationXWingPublicKey).toString('base64url') });
        if (formerBinding) expect(installed.installationBinding).toEqual(formerBinding);
        else expect(installed).not.toHaveProperty('installationBinding');
        await expect(checkGuestSessionInstallationRecipientV1({ binding: start.binding, installation: installed }))
            .resolves.toMatchObject({ ok: true });
        await expect(verifyGuestSessionInstallationRecipientV1({ binding: start.binding, installation: placement.installation })).resolves.not.toBeNull();

        const read = await j.readGrants(start, sessionId);
        expect(read.statusCode, read.body).toBe(200);
        const grants = SessionSecretGrantResultV1Schema.parse(read.json());
        if (!grants.ok) throw new Error('Expected the admitted Session’s loan');
        expect(await Promise.all(grants.grants.map(grant => openMachineSessionSecretGrantV1({
            grant, sessionCipher: createSessionDataKeyCipher(sessionDataKey), sessionId, machineId: j.machineId,
            installationId, installationXWingSeed: j.seed, issuer: { homeId, accountId: j.guest.id },
        })))).toEqual([{ kind: 'savedSecret', value: 'guest-secret' }]);

        let followWrites = 0;
        const prepareFollow = async () => {
            const source = await db.session.create({ data: { accountId: j.guest.id, tag: randomUUID(), encryptionMode: 'e2ee', metadata: 'opaque' } });
            const follow = { accountId: j.guest.id, sourceSessionId: source.id, destinationSessionId: sessionId,
                relation: 'follower' as const, authentication: createPresentUserSessionAccessAuthentication({ env: {} }) };
            expect(await setSessionFollowSource({ ...follow, policy: { preset: 'everything' } })).toMatchObject({ ok: true });
            return prepareSessionFollowGuestSourceKeyV1({ ...follow, requesterAccountId: j.guest.id,
                homeId, machineId: j.machineId, sourceDataKey: randomBytes(32), openDestinationDataKey: async () => sessionDataKey.slice(),
                randomBytes, createSessionCipher: createSessionDataKeyCipher, request: async request => {
                    if (request.method === 'PUT') followWrites++;
                    const answer = await j.app.inject({ method: request.method, url: request.path,
                        headers: { authorization: `Bearer ${j.bearer}` },
                        ...(request.method === 'PUT' ? { payload: request.body } : {}) });
                    return answer.json();
                } });
        };
        expect(await prepareFollow()).toEqual({ kind: 'prepared' });
        expect(followWrites).toBe(1);

        if (ownerMode === 'e2ee') {
            const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
            const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const wrongSecret = new Uint8Array(32).fill(99);
            const wrongKey = Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(wrongSecret))).toString('base64url');
            const wrongBinding = await sign(wrongSecret, wrongKey);
            if (!wrongBinding) throw new Error('Expected a binding signed by the wrong key');
            await db.machine.update({ where: { id: j.machineId }, data: { installationBinding: wrongBinding } });
            const refusedLoan = await j.app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/machine-secret-grants/lent?project=1`,
                headers: { authorization: `Bearer ${j.bearer}` } });
            expect(refusedLoan.statusCode, refusedLoan.body).toBe(200);
            await expect(checkGuestSessionInstallationRecipientV1({
                binding: start.binding, installation: refusedLoan.json().projectSelection.installation,
            })).resolves.toEqual({ ok: false, reason: 'machine_key_changed' });
            const mismatched = await readInstallation();
            expect(mismatched.statusCode, mismatched.body).toBe(200);
            expect(mismatched.json().machine).toHaveProperty('custodianRecipient');
            await expect(checkGuestSessionInstallationRecipientV1({
                binding: start.binding, installation: mismatched.json().machine,
            })).resolves.toEqual({ ok: false, reason: 'machine_key_changed' });
            expect(await prepareFollow()).toMatchObject({ kind: 'waiting', cause: 'machine_key_changed' });
            expect(followWrites).toBe(1);
        }

        await db.machine.update({ where: { id: j.machineId }, data: { accessClass: 'restricted' } });
        const restricted = await readInstallation();
        expect(restricted.statusCode, restricted.body).toBe(200);
        expect(restricted.json().machine).toMatchObject({ accessClass: 'restricted' });
        expect(restricted.json().machine).not.toHaveProperty('custodianRecipient');
        expect(restricted.json().machine).not.toHaveProperty('installationBinding');
        await expect(checkGuestSessionInstallationRecipientV1({ binding: start.binding, installation: restricted.json().machine }))
            .resolves.toEqual({ ok: false, reason: 'admission_unavailable' });
    } finally { await j.app.close(); }
});

it('gives an encrypted guest no way to seal a key to a Restricted computer whose plain owner signed nothing', async () => {
    const j = await createUnsignedRestrictedJourney();
    try {
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, ...(await j.ask()).json() });
        const sessionId: string = (await j.bear(signed)).json().session.id;
        await db.account.update({ where: { id: j.guest.id }, data: { encryptionMode: 'e2ee' } });
        expect((await j.askEncrypted(j.guest.id, j.bearer)).statusCode).not.toBe(200);
        // The guest's own program decides for itself, whatever the Home would sign.
        const encrypted = { ...signed, binding: { ...signed.binding, accountEncryptionMode: 'e2ee' as const } };
        await expect(j.publish(encrypted, sessionId, new Uint8Array(randomBytes(32)), [])).rejects.toThrow('Session Machine recipient unavailable');
        expect(await db.accessKey.count({ where: { sessionId, machineEnvelope: { not: null } } })).toBe(0);
    } finally { await j.app.close(); }
});
