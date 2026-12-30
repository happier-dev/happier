import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { deriveSessionInputActionRequestAttributionV1, readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalDecisionResult } from '@happier-dev/protocol/actions/executor/approvalResults';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SESSION_MESSAGE_PROVENANCE_META_KEY, readSessionInputAuthorityV1, readSessionInputRequestV1, readSessionMessageProvenanceV1, settleSessionInputRequestV1,
    settleSessionMessageProvenanceV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { sessionPendingRoutes } from '../../../../../server/sources/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { registerAccountEncryptionRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes';
import { registerAccountProfileRoute } from '../../../../../server/sources/app/api/routes/account/registerAccountProfileRoute';
import { machineUpdateHandler } from '../../../../../server/sources/app/api/socket/machineUpdateHandler';
import { registerSocketRpcHandlers } from '../../../../../server/sources/app/api/socket/rpc/registerSocketRpcHandlers';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '../../../../../server/sources/app/api/socket/machineSocketInstallationProof';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler, triggerSocketHandler } from '../../../../../server/sources/app/api/testkit/socketHarness';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { createSessionPublisherPresence } from '../../../../../server/sources/app/presence/sessionPublisherPresence';
import { materializeNextPendingMessage } from '../../../../../server/sources/app/session/pending/materializeNextPendingMessage';
import { settlePendingInputAdmission } from '../../../../../server/sources/app/session/pending/pendingMessageService';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '../../../../../server/sources/testkit/accountEncryption';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { db } from '../../../../../server/sources/storage/db';
import { registerApprovalRpcHandlers } from '../../../../../cli/src/rpc/handlers/approvals';
import { RpcHandlerManager } from '../../../../../cli/src/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '../../../../../cli/src/api/machine/machineRpcAuthorization';
import { createTurnRequester } from '../../../../../cli/src/agent/runtime/session/turn/turnRequester';
import { ApiMachineClient } from '../../../../../cli/src/api/apiMachine';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { sendSessionMessage } from '../../../../../cli/src/session/services/sendSessionMessage';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';
import { isLeftBehindWithoutCall } from '@/components/approvals/approvalLeftBehind';
import { presentApprovalResultDelivery, readApprovalResultDelivery } from '@/components/approvals/approvalResultDelivery';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { buildSettledSignedSessionApprovalOrigin } from '@/dev/testkit/fixtures/signedSessionApprovalOrigin';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';
import { encodeBase64 } from '@/encryption/base64';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createDefaultActionExecutor } from './defaultActionExecutor';
import { sendSessionMessageWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionSendMessage';

const homeIdentity = 'srv_01234567890123456789012345678901';
let database: LightSqliteHarness;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-approval-delivery-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeIdentity } });
});
afterAll(async () => { if (database) await database.close(); });

type HomeOptions = Readonly<{
    /** What the Home lists for the computer when the app sends. */
    computerOnline?: boolean;
    capable?: boolean;
    revoked?: boolean;
    /** The Session has no publisher-committed target yet. */
    uncommitted?: boolean;
    /** The request names its asking computer without a signature and an Action only that computer runs, so it delivers the answer. */
    ordinaryRequest?: boolean;
    /** The asking computer belongs to another person, who had shared it. */
    sharedComputer?: boolean;
    /** An end-to-end encrypted Account, whose Home stores only what its Apps sealed. */
    encrypted?: boolean;
    /** The person said no. */
    declined?: boolean;
    colleague?: 'approve' | 'deny' | 'send-again';
}>;

/**
 * One Account, its computer and a finished request at a real Home on SQLite. Stand-ins: Artifact storage and the app's
 * cached computer row. Approval replay, both senders, admission and Pending stay real.
 */
async function openFinishedRequest(options: HomeOptions = {}) {
    const secret = nacl.randomBytes(32);
    const mode = options.encrypted ? 'e2ee' : 'plain';
    const account = await db.account.create({ data: { encryptionMode: mode, ...(options.encrypted ? createSignedAccountContentBinding(
        nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey, nacl.sign.keyPair.fromSeed(secret)) : {}) } });
    if (options.encrypted) await enrollE2eeFixtureAccount(account.id, secret);
    const custodian = options.sharedComputer ? await db.account.create({ data: { encryptionMode: 'plain' } }) : account;
    const codec = options.encrypted ? await createEncryptedArtifactCodec(secret) : null;
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id, active: options.computerOnline === true,
        lastActiveAt: new Date(), installationId: randomUUID(), metadata: codec ? encodeBase64(nacl.randomBytes(48), 'base64')
            : encodePlainMachineStoredContent({ host: 'resumed-host', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
        dataEncryptionKey: new Uint8Array(Buffer.from(codec?.dataEncryptionKey ?? MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')), operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: options.capable === false ? {} : { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
        ...(options.revoked ? { revokedAt: new Date() } : {}) } });
    const installationId = machine.installationId!;
    const stored = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        credentials: { token: 'unused', encryption: options.encrypted ? { type: 'legacy', secret } : null }, accountEncryptionMode: mode,
        ...(options.encrypted ? { storedContentMode: 'e2ee' as const, encryptionKey: secret, encryptionVariant: 'legacy' as const } : { storedContentMode: 'plain' as const }),
        metadata: createTestMetadata({ machineId: machine.id }), agentState: null });
    const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: mode, active: true,
        lastActiveAt: new Date(), metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
        ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState } });
    await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'test-key' } });
    const target = { homeId: homeIdentity, accountId: account.id, sessionId: session.id, machineId: machine.id, installationId };
    // A Session without a publisher-committed target still needs the sender's
    // Machine to retain the exact admitted tuple on its Pending receipt.
    if (!options.uncommitted) await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: target } });
    const metadata = { machineId: machine.id, path: '/repo', host: 'resumed-host',
        sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'approval-delivery', creationKey: randomUUID() },
            recipe: { execution: { machineId: 'retired-birth-machine', directory: { kind: 'path', path: '/repo' } },
                organization: { folderId: null, tagIds: [] },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        }) };
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => account.id, encryptionMode: mode });
    const artifactId = randomUUID();
    const app = createAuthenticatedTestApp();
    sessionPendingRoutes(app);
    machinesRoutes(app);
    sessionRoutes(app);
    await app.ready();
    // The App's page can close while it sends: from then on nothing it asks gets through until it is opened again.
    let closing: Readonly<{ sendArrives: boolean; recordArrives: boolean }> | null = null;
    let closed = false;
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: `https://${account.id}.approval-delivery.test`,
        serverIdentityId: homeIdentity, accountId: account.id, currentAccount: true, ...(options.encrypted ? { accountMode: mode,
            credentials: { token: createServedHomeAccountToken(account.id, true), secret: encodeBase64(secret, 'base64url') },
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) } : {}) }], route: async request => {
        const writesRecord = request.method === 'POST' && request.url.pathname === `/v1/artifacts/${artifactId}`;
        if (closed && !(closing?.recordArrives && writesRecord)) throw new TypeError('Failed to fetch');
        const artifact = artifacts.handle(request.url.pathname + request.url.search, {
            method: request.method, headers: request.headers, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        });
        if (artifact) return artifact;
        if (request.url.pathname === '/v1/features' || request.url.pathname === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
            return Response.json(features);
        }
        closed = closing !== null && request.method === 'POST' && request.url.pathname === `/v2/sessions/${session.id}/pending`;
        if (closed && !closing?.sendArrives) throw new TypeError('Failed to fetch');
        const response = await app.inject({ method: request.method, url: request.url.pathname + request.url.search,
            headers: { 'x-test-user-id': request.accountId ?? '', 'x-happier-account-stored-content-protocol': '4' },
            ...(request.body === undefined ? {} : { payload: request.body }) });
        if (closed) throw new TypeError('Failed to fetch');
        return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
    } });
    const home = homes.homes.home!;
    const localId = `approval-result:${artifactId}`;
    const attribution = { requestRef: 'original-input', requester: { serverId: homeIdentity, accountId: account.id },
        persona: { serverId: homeIdentity, sessionId: session.id }, origin: null };
    let askingInputId: string | undefined;
    let admittedAttribution: ReturnType<typeof deriveSessionInputActionRequestAttributionV1>;
    if (options.colleague) {
        const colleague = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: account.id,
            accountId: colleague.id, accessLevel: 'edit', canApprovePermissions: false } });
        const inputId = askingInputId = randomUUID();
        const response = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`,
            headers: { 'x-test-user-id': colleague.id, 'x-happier-account-stored-content-protocol': '4' },
            payload: { localId: inputId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Please connect this Session' } } } } });
        expect(response.statusCode, response.body).toBe(200);
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: inputId } } });
        const persona = { serverId: homeIdentity, sessionId: session.id };
        admittedAttribution = deriveSessionInputActionRequestAttributionV1({ requestRef: inputId, persona, messageRole: 'user',
            inputAdmissionReceipt: row.inputAdmissionReceipt, origin: { kind: 'session', session: persona, messageId: inputId } });
        expect(admittedAttribution?.requester?.accountId).toBe(colleague.id);
        expect(admittedAttribution?.requester?.accountId).not.toBe(account.id);
    }
    const providerBinding = options.colleague ? { action: 'bindSecret', scope: 'account', connectionId: 'pc_session',
        credentialSlotId: 'apiKey', savedSecretId: formatSharedSavedSecretRefV1('approved-saved-secret') } : undefined;
    const providerBind = PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1.bindSecret;
    const actionId = providerBinding ? providerBind : options.ordinaryRequest ? 'session.stop' : 'session.status.set_reason';
    const open = options.colleague === 'deny';
    const denied = options.declined || open;
    const approval = ApprovalRequestV2Schema.parse({ v: 2, status: open ? 'open' : denied ? 'rejected' : 'executed', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent', sessionId: session.id }, requestedSurface: 'agent',
        approval: { flow: 'deferred', result: 'optional' },
        executionOriginV1: options.ordinaryRequest ? { v: 1, authority: 'account_automation', surface: 'agent',
            caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
            serverId: home.id, serverIdentityId: homeIdentity, accountId: account.id, actionRequestAttributionV1: attribution,
            machineId: machine.id, requesterSessionMachineId: machine.id, actionId, requestId: randomUUID() }
            : buildSettledSignedSessionApprovalOrigin({ serverId: home.id, serverIdentityId: homeIdentity, accountId: account.id,
                sessionId: session.id, machineId: options.colleague ? machine.id : 'retired-birth-machine',
                installationId: options.colleague ? installationId : 'retired-installation', reason: 'Completed', admittedAttribution,
                ...(providerBinding ? { ask: { actionId: providerBind, input: providerBinding } } : {}) }),
        actionId, actionArgs: open ? providerBinding : options.ordinaryRequest ? { sessionId: session.id } : null,
        summary: providerBinding ? 'Connect a provider' : 'Set status',
        ...(open ? {} : { decision: { kind: denied ? 'reject' : 'approve', decidedAtMs: 1, authority: 'present_user' } }),
        ...(options.colleague === 'send-again' ? { delivery: { status: 'rejected', code: 'session_input_target_unavailable',
            failureCause: { phase: 'session.message.input_schema', errorClass: 'Error', errorCode: 'admission_unavailable', httpStatus: null } } } : {}),
        ...(denied ? {} : { execution: { executedAtMs: 2, ok: true,
            result: providerBinding ? { ok: true } : { ok: true, sessionId: session.id, reason: 'Completed', version: 2 } } }),
    });
    const observed = buildApprovalDecisionResult(approval);
    if (!observed.ok || !observed.result || typeof observed.result !== 'object' || Array.isArray(observed.result)) {
        throw new Error('Expected a retained approval result');
    }
    const message = JSON.stringify({ artifactId, actionId: approval.actionId, ...observed.result });
    const seeded = await artifacts.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id: artifactId,
        header: await (codec?.artifact.encryptHeader ?? encodePlainArtifactStoredContent)(buildApprovalRequestArtifactHeaderV1(approval)),
        body: await (codec?.artifact.encryptBody ?? encodePlainArtifactStoredContent)({ body: JSON.stringify(approval) }),
        dataEncryptionKey: codec?.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
    expect(seeded?.ok).toBe(true);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.getState().applySessions([createSessionFixture({ id: session.id, serverId: home.id, active: true,
        encryptionMode: mode, metadata })]);
    storage.getState().applyMachines([createMachineFixture({ id: machine.id, active: options.computerOnline === true, activeAt: Date.now(),
        presenceProtocolVersion: 1, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, managedMachineRef: null })],
        true, { sourceServerId: home.id });
    const updateStored = async (request: ApprovalRequest) => {
        const row = artifacts.read(artifactId)!;
        const saved = await artifacts.handle(`/v1/artifacts/${artifactId}`, { method: 'POST', body: JSON.stringify({
            header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)), body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
            expectedHeaderVersion: row.headerVersion, expectedBodyVersion: row.bodyVersion,
        }) });
        expect(await saved?.json()).toMatchObject({ success: true });
        return { ok: true } as const;
    };
    const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => home.id });
    return { account, custodian, machine: { ...machine, installationId }, session, target, app, home, artifactId, localId, attribution, admittedAttribution, askingInputId, approval, message, updateStored,
        /** A person's Send again repeats the stored decision; a host's own retry only replays the record. */
        send: (callerAuthority: 'present_user' | 'account_automation' = 'present_user') => callerAuthority === 'present_user'
            ? executor.execute('approval.request.decide', { artifactId, decision: denied ? 'reject' : 'approve' }, { surface: 'ui', authority: 'present_user',
                actionCaller: { kind: 'host' }, serverId: home.id })
            : executor.replayApprovedApprovalRequest({ artifactId, callerAuthority,
                currentAccount: { accountId: account.id, serverId: home.id, serverIdentityId: homeIdentity } }),
        closeWhileSending: (next: NonNullable<typeof closing>) => { closing = next; },
        openAgain: () => { closing = null; closed = false; },
        readStored: () => ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!)),
        openStored: async () => ApprovalRequestV2Schema.parse(JSON.parse((await codec!.artifact.decryptBody(artifacts.read(artifactId)!.body!))!.body!)),
        removeAskingInput: () => askingInputId && db.sessionPendingMessage.delete({
            where: { sessionId_localId: { sessionId: session.id, localId: askingInputId } },
        }),
        readWaiting: () => db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }),
        readMessages: () => db.sessionMessage.findMany({ where: { sessionId: session.id } }),
        close: async () => { await homes.dispose(); await app.close(); } };
}
/** The key an App seals a new request with, itself sealed to the Account. */
async function createEncryptedArtifactCodec(secret: Uint8Array) {
    const dataKey = ArtifactEncryption.generateDataEncryptionKey();
    const artifact = new ArtifactEncryption(dataKey);
    const encryption = await Encryption.create(secret);
    return { artifact: { encryptHeader: artifact.encryptHeader.bind(artifact), encryptBody: artifact.encryptBody.bind(artifact),
        decryptBody: artifact.decryptBody.bind(artifact) },
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64') };
}

type FinishedRequest = Awaited<ReturnType<typeof openFinishedRequest>>;

/**
 * The computer's side: its production Session sender and Machine client over real HTTP, and the Home's real Machine
 * socket handler. Only the Socket.IO connection between the client and that handler is replaced.
 */
async function connectComputer(request: FinishedRequest) {
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const resolveCurrentSessionMachine = async () => request.machine.id;
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    registerAccountEncryptionRoutes(app);
    registerAccountSettingsRoutes(app);
    registerAccountProfileRoute(app);
    machinesRoutes(app);
    sessionRoutes(app);
    sessionPendingRoutes(app);
    featuresRoutes(app);
    const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const token = await createAccountTokenForTests(request.account.id, { kind: 'terminal', authority: 'account_automation' });
    const socket = createAuthenticatedFakeSocket({ nsp: { server: createSocketRoomDiscoveryHarness(async () => []) }, data: {
        clientType: 'machine-scoped', machineId: request.machine.id, authAuthority: 'account_automation',
        [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: request.machine.installationId } });
    qualifyCurrentAccountStoredContentSocket(socket);
    machineUpdateHandler(request.account.id, socket as unknown as Parameters<typeof machineUpdateHandler>[1], {
        operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } }, resolveCurrentSessionMachine });
    const client = new ApiMachineClient(token, { id: request.machine.id, encryptionMode: 'plain', metadata: null, metadataVersion: 0,
        daemonState: null, daemonStateVersion: 0 });
    const admissions: unknown[] = [];
    Reflect.set(client, 'socket', { connected: true, timeout: () => ({ emitWithAck: async (event: string, payload: unknown) => {
        let response: unknown;
        await getSocketHandler(socket, event)(payload, (value: unknown) => { response = value; });
        admissions.push(response);
        return response;
    } }) });
    const send = (message: string, localId: string, inputAdmission: ReturnType<typeof buildTrustedHostSessionInputAdmissionV1>) =>
        runWithServerHttpBaseUrl(serverHttpBaseUrl, () => sendSessionMessage({
            credentials: { token, encryption: null }, idOrPrefix: request.session.id, message, localId,
            explicitMessageSend: true, executionAuthority: 'account_automation', requestedAction: { v: 1, kind: 'enqueue' },
            inputAdmission, wait: false, timeoutMs: 30_000,
            machineAdmissionTransport: (input, sendOptions) => client.enqueueSessionPendingByMachine(input, sendOptions) }));
    return { admissions, close: () => app.close(),
        send: (message: string) => send(message, request.localId, buildTrustedHostSessionInputAdmissionV1('mcp', request.attribution)),
        sendResult: async ({ message, localId, inputAdmission }: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0]) => {
            if (!localId || !inputAdmission) throw new Error('Missing admitted result input');
            const sent = await send(message, localId, inputAdmission);
            return sent.ok ? sent.admissionResult : sent;
        } };
}

/** The Session's publisher claims the next waiting message and settles it into the transcript; false when none waits. */
async function deliverNext(request: FinishedRequest): Promise<boolean> {
    const binding = { accountId: request.account.id, machineId: request.machine.id, sessionId: request.session.id };
    const publisher = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
        completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
    if (publisher.status !== 'registered') throw new Error('The Session publisher did not register');
    const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
    const claimed = await materializeNextPendingMessage({ actorUserId: request.account.id, sessionId: request.session.id, publisherAuthority,
        deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
    if (!claimed.ok) throw new Error(`The Home refused the delivery claim: ${JSON.stringify(claimed)}`);
    if (!claimed.didMaterialize) return false;
    const [row] = await request.readWaiting();
    const content = row?.content as { t: 'plain'; v: { meta: Record<string, unknown> } } | undefined;
    const input = readSessionInputRequestV1(content?.v.meta, 'stored');
    if (!row || !content || !input) throw new Error('The waiting message lost its request');
    const authority = settleSessionInputRequestV1({ request: input, currentSessionPermissionCeiling: 'default',
        inputAdmissionReceipt: row.inputAdmissionReceipt });
    const finalContent = { t: 'plain' as const, v: { ...content.v, meta: { ...withSessionInputAuthorityV1(content.v.meta, authority),
        [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request: input,
            requestedProvenance: readSessionMessageProvenanceV1(content.v.meta, 'stored'), inputAdmissionReceipt: row.inputAdmissionReceipt }) } } };
    const settled = await settlePendingInputAdmission({ actorUserId: request.account.id, sessionId: request.session.id, localId: row.localId,
        publisherAuthority, decision: { kind: 'admit', finalContent } });
    expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true });
    return true;
}

it.each(['available', 'update-required', 'unavailable', 'uncommitted'] as const)(
    'publishes a retained approval outcome using the resumed Session target (%s)', async state => {
    const request = await openFinishedRequest({ capable: state !== 'update-required', revoked: state === 'unavailable',
        uncommitted: state === 'uncommitted' });
    const { account, app, localId, message, session } = request;
    try {
        let delivery: unknown;
        const replay = async (authority?: 'account_automation') => {
            const result = await request.send(authority);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
            delivery = (result as { result: { delivery?: unknown } }).result.delivery;
        };
        if (state === 'available') {
            const initial = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`,
                headers: { 'x-test-user-id': account.id, 'x-happier-account-stored-content-protocol': '4' },
                payload: { localId, targetMachineId: request.machine.id, requestedAction: { v: 1, kind: 'enqueue' },
                    // The Home names the requester of an Account's message from its sender, so the app sends none.
                    content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({ text: message,
                        admission: buildTrustedHostSessionInputAdmissionV1('mcp') }) } } });
            expect(initial.statusCode, initial.body).toBe(200);
            // The previous UI adapter rebuilt ordinary UI metadata for this
            // retained localId. Explicit rejection retires that local projection.
            expect(await sendSessionMessageWithServerScope({ sessionId: session.id, serverId: request.home.id,
                message, messageLocalId: localId, requestedAction: { v: 1, kind: 'enqueue' } }))
                .toMatchObject({ ok: false, errorCode: 'session_input_idempotency_conflict' });
        }
        if (state === 'update-required' || state === 'unavailable') {
            await replay();
            // The run record answers; the refused delivery is its receipt beside it.
            expect(delivery).toMatchObject({ status: 'rejected', code: state === 'update-required'
                ? 'session_input_target_update_required' : 'session_input_machine_binding_unavailable' });
            expect(await request.readWaiting()).toEqual([]);
        }
        if (state === 'update-required') {
            await db.machine.update({ where: { id: request.machine.id }, data: { operationProtocolCapabilitiesRevision: 2,
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } } } });
            // Nothing is sent again without a person; their press then delivers it once.
            await replay('account_automation');
            expect(await request.readWaiting()).toEqual([]);
        }
        if (state !== 'unavailable') {
            for (let attempt = 0; attempt < 2; attempt++) await replay();
            const rows = await request.readWaiting();
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ localId, inputAdmissionReceipt: { admittedTarget: request.target },
                content: { t: 'plain', v: { content: { type: 'text', text: expect.stringContaining(request.artifactId) } } } });
        }
        // Only the receipt is added to the finished request.
        expect(request.readStored()).toEqual({ ...request.approval, delivery });
    } finally {
        await request.close();
    }
});

it.each([
    ['the same answer was already sent', 'equal', { status: 'alreadyAccepted' }],
    ['another text was already sent', 'different', { status: 'rejected', code: 'session_input_idempotency_conflict' }],
    ['the computer\'s copy still waits', 'waiting', { status: 'outcomeUnknown' }],
] as const)('keeps one copy under the answer\'s key when %s', async (_name, copy, delivery) => {
    const request = await openFinishedRequest();
    const computer = await connectComputer(request);
    try {
        const sent = await computer.send(copy === 'different' ? 'Something else' : request.message);
        expect(sent, JSON.stringify({ sent, admissions: computer.admissions })).toMatchObject({ ok: true, admissionResult: { status: 'accepted' } });
        expect(computer.admissions).toHaveLength(1);
        if (copy !== 'waiting') expect(await deliverNext(request)).toBe(true);
        const before = { waiting: await request.readWaiting(), messages: await request.readMessages() };
        expect({ waiting: before.waiting.length, messages: before.messages.length })
            // The Home keeps the row of an arrived message until the Agent has taken it.
            .toEqual({ waiting: 1, messages: copy === 'waiting' ? 0 : 1 });
        expect(before.waiting[0]!.deliveryState).toBe(copy === 'waiting' ? null : 'delivering');

        const result = await request.send();
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed', delivery } });
        expect(request.readStored()).toMatchObject({ status: 'executed', delivery });
        expect({ waiting: await request.readWaiting(), messages: await request.readMessages() }).toEqual(before);
    } finally {
        await computer.close();
        await request.close();
    }
});

it('leaves one encrypted message when two Apps send the same answer at the same time, and after another press', async () => {
    const request = await openFinishedRequest({ encrypted: true });
    try {
        // Each App seals the answer itself, so the Home cannot see that both copies say the same.
        const [first, second] = await Promise.all([request.send(), request.send()]);
        for (const result of [first, second]) expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed' } });
        const waiting = await request.readWaiting();
        expect(waiting).toHaveLength(1);
        expect(waiting[0]).toMatchObject({ localId: request.localId, content: { t: 'encrypted' } });
        // One App knows it was sent; the other never says it was not.
        const said = [first, second].map(result => (result as { result: { delivery?: { status: string } } }).result.delivery?.status);
        expect(said, JSON.stringify(said)).toContain('accepted');
        expect(said).not.toContain('rejected');
        const stored = await request.openStored();
        expect(stored).toMatchObject({ status: 'executed', delivery: { status: 'accepted' } });

        expect(await request.send()).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status: 'accepted' } } });
        expect(await request.readWaiting()).toEqual(waiting);
    } finally {
        await request.close();
    }
});

it.each([
    ['before the Home had the "no"', { sendArrives: false, recordArrives: false }],
    ['after the Home had the "no"', { sendArrives: true, recordArrives: false }],
    ['before the Home had the "no", with its doubt recorded', { sendArrives: false, recordArrives: true }],
    ['after the Home had the "no", with its doubt recorded', { sendArrives: true, recordArrives: true }],
] as const)('lets a person send the answer again, once, when the page closed %s', async (_name, closing) => {
    const request = await openFinishedRequest({ declined: true });
    try {
        request.closeWhileSending(closing);
        await request.send();
        request.openAgain();
        expect(await request.readWaiting()).toHaveLength(closing.sendArrives ? 1 : 0);
        const left = request.readStored();
        expect(left.delivery?.status).toBe(closing.recordArrives ? 'outcomeUnknown' : undefined);
        // Either way the request keeps its place above the composer, where the card offers Send again.
        expect(isLeftBehindWithoutCall(left)).toBe(true);

        expect(await request.send()).toMatchObject({ ok: true, result: { status: 'rejected', delivery: { status: 'accepted' } } });
        expect(await request.readWaiting()).toMatchObject([{ localId: request.localId }]);
        expect(isLeftBehindWithoutCall(request.readStored())).toBe(false);
    } finally {
        await request.close();
    }
});

it('delivers the answer once when the app\'s copy waits at the Home and the computer comes back with its own', async () => {
    const request = await openFinishedRequest();
    const computer = await connectComputer(request);
    try {
        expect(await request.send()).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status: 'accepted' } } });
        const waiting = await request.readWaiting();
        expect(waiting).toHaveLength(1);
        expect(waiting[0]).toMatchObject({ localId: request.localId, inputAdmissionReceipt: { issuer: 'authenticatedAccount' } });

        await db.machine.update({ where: { id: request.machine.id }, data: { active: true, lastActiveAt: new Date() } });
        const refused = await computer.send(request.message);
        expect(refused, JSON.stringify({ refused, admissions: computer.admissions })).toMatchObject({ ok: false,
            admissionResult: { status: 'rejected', code: 'session_input_idempotency_conflict' } });
        expect(computer.admissions).toHaveLength(1);
        expect(await request.readWaiting()).toEqual(waiting);

        expect(await deliverNext(request)).toBe(true);
        expect(await deliverNext(request)).toBe(false);
        const messages = await request.readMessages();
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatchObject({ localId: request.localId, content: { v: { content: { text: request.message } } } });
    } finally {
        await computer.close();
        await request.close();
    }
});

/** The app's connection outlives one test, so it asks the test that runs now. */
let answerComputerCall: (call: SocketRpcRequestPayload) => Promise<unknown>;

/** Routes the app's computer calls through the Home's real admission; only the Socket.IO connections are replaced. */
async function routeComputerCalls(request: FinishedRequest, hooks: Readonly<{
    beforeHome?: () => Promise<void>;
    answerOnComputer?: (request: SocketRpcRequestPayload) => Promise<unknown>;
}>) {
    const replay = `${request.machine.id}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`;
    const token = await createAccountTokenForTests(request.account.id, { kind: 'account', authority: 'present_user' });
    const answers: unknown[] = [];
    const computerData: Record<string, unknown> = { clientType: 'machine-scoped', userId: request.custodian.id, machineId: request.machine.id,
        verifiedMachineInstallationId: request.machine.installationId };
    qualifyCurrentAccountStoredContentSocket({ data: computerData });
    const computer = { id: `computer-${request.machine.id}`, data: computerData, timeout: () => ({ emitWithAck: async (_event: string, payload: SocketRpcRequestPayload) => {
        if (!hooks.answerOnComputer) throw new Error('The Home forwarded a call it had to refuse');
        return await hooks.answerOnComputer(payload);
    } }) };
    const io = createSocketRoomDiscoveryHarness(async room =>
        room === computer.id || room === `rpc:${request.custodian.id}:${replay}` ? [computer] : []);
    answerComputerCall = async call => {
        const caller = Object.assign(createAuthenticatedFakeSocket({ id: `app-${randomUUID()}`, data: { clientType: 'user-scoped' } }),
            { handshake: { auth: { token } } });
        qualifyCurrentAccountStoredContentSocket(caller);
        registerSocketRpcHandlers({ userId: request.account.id, io,
            socket: caller as unknown as Parameters<typeof registerSocketRpcHandlers>[0]['socket'] });
        if (call.method === replay) await hooks.beforeHome?.();
        let answer: unknown;
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, call, (value: unknown) => { answer = value; });
        if (call.method === replay) answers.push(answer);
        return answer;
    };
    installSessionActionRpcBoundary(call => answerComputerCall(call), { transformAcknowledgement: acknowledgement => acknowledgement.result });
    return answers;
}

it('says Not sent when the computer drops off before the Home forwards the call, and a person can send it once it is back', async () => {
    const request = await openFinishedRequest({ computerOnline: true, ordinaryRequest: true });
    const computer = await connectComputer(request);
    let online = false;
    const setOnline = () => db.machine.update({ where: { id: request.machine.id }, data: { active: online, lastActiveAt: new Date() } });
    const answers = await routeComputerCalls(request, {
        // The app still lists the computer as online, so only the Home can notice.
        beforeHome: async () => { await setOnline(); },
        // The computer's process is a stand-in: it sends with its real sender and answers as its approval replay does.
        answerOnComputer: async () => {
            const sent = await computer.send(request.message);
            return { ok: true, result: { ok: true, status: 'executed', execution: request.approval.execution,
                delivery: sent.ok ? sent.admissionResult : { status: 'rejected', code: 'session_input_target_unavailable' } } };
        },
    });
    try {
        const first = await request.send();
        expect(answers, JSON.stringify(first)).toMatchObject([{ ok: false, failureCause: { errorCode: 'machine_unavailable' } }]);
        const stored = readApprovalResultDelivery(request.readStored());
        expect(stored, JSON.stringify(first)).toMatchObject({ status: 'rejected', code: 'session_input_target_unavailable' });
        expect(presentApprovalResultDelivery(stored)?.kind).toBe('not_sent');

        online = true;
        await setOnline();
        await request.send('account_automation');
        expect({ calls: answers.length, waiting: await request.readWaiting() }).toEqual({ calls: 1, waiting: [] });

        const again = await request.send();
        expect(again, JSON.stringify({ again, answers })).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status: 'accepted' } } });
        expect(answers).toHaveLength(2);
        expect(await request.readWaiting()).toMatchObject([{ localId: request.localId, inputAdmissionReceipt: { issuer: 'authenticatedMachine' } }]);
    } finally {
        await computer.close();
        await request.close();
    }
});

it('queues nothing when the access to a shared computer was withdrawn', async () => {
    const request = await openFinishedRequest({ computerOnline: true, ordinaryRequest: true, sharedComputer: true });
    const grant = await db.machineGrant.create({ data: { principalKind: 'account', machineId: request.machine.id, accountId: request.account.id,
        accessLevel: 'view', createdByAccountId: request.custodian.id } });
    let forwarded = 0;
    const answers = await routeComputerCalls(request, {
        answerOnComputer: async () => { forwarded += 1; throw new Error('The computer never answered'); } });
    try {
        // The app still lists the computer; at the Home the access is gone before the person sends.
        await db.machineGrant.deleteMany({ where: { id: grant.id } });
        const result = await request.send();
        expect(answers, JSON.stringify(result)).toHaveLength(1);
        // The Home itself refuses it, for the missing access, and the computer never hears of it.
        expect(answers[0]).toMatchObject({ ok: false, failureCause: { phase: 'rpc.admission.machine', errorCode: 'access_denied' } });
        expect(forwarded).toBe(0);
        // Not the offline answer, so the receipt claims nothing about whether it arrived.
        expect(request.readStored()).toMatchObject({ status: 'executed', delivery: { status: 'outcomeUnknown' } });
        expect(await request.readWaiting()).toEqual([]);
    } finally {
        await request.close();
    }
});

it.each(['approve', 'deny', 'send-again'] as const)(
    'returns a provider connection answer to a colleague’s Session once (%s)', async colleague => {
    const request = await openFinishedRequest({ computerOnline: true, colleague });
    const computer = await connectComputer(request);
    const currentAccount = { accountId: request.account.id, serverId: request.home.id, serverIdentityId: homeIdentity };
    const receiver = createActionExecutor({
        approvalsGet: async () => request.readStored(),
        approvalsUpdate: ({ request: next }) => request.updateStored(next),
        sessionSendMessage: computer.sendResult,
    });
    const manager = new RpcHandlerManager({ scopePrefix: request.machine.id, localMachineId: request.machine.id,
        encryptionMode: 'plain', logger: () => {},
        authorizeRequest: (rpc, source) => authorizeMachineRpcRequest(rpc, {
            machineId: request.machine.id, resolveCustodianAccountId: async () => request.account.id,
            resolveInstallationId: () => request.machine.installationId,
            // Socket installation authentication is a fixture. Currentness still reads this Home's Machine.
            verifyMachineAdmission: async ({ context }) => Boolean(await db.machine.findFirst({ where: {
                id: context.machineId, accountId: context.custodianAccountId, installationId: context.installationId, revokedAt: null,
            } })),
        }, source === 'authenticated_home_socket' ? source : undefined),
    });
    registerApprovalRpcHandlers({ rpcHandlerManager: manager, actionExecutor: {
        ...receiver, replayApprovedApprovalRequest: (args, ingress) =>
            receiver.replayApprovedApprovalRequest({ ...args, currentAccount }, ingress),
    } });
    const answers = await routeComputerCalls(request, { answerOnComputer: rpc => manager.handleRequest(rpc, undefined, 'authenticated_home_socket') });
    try {
        expect(request.admittedAttribution?.requester).toBeDefined();
        // The Agent already read the asking input before it asked for approval.
        await request.removeAskingInput();
        const status = colleague === 'deny' ? 'rejected' : 'executed';
        if (colleague === 'send-again') expect(presentApprovalResultDelivery(request.readStored().delivery)?.kind).toBe('not_sent');
        const result = await request.send();
        expect(result, JSON.stringify({ result, answers, admissions: computer.admissions })).toMatchObject({
            ok: true, result: { status, delivery: { status: 'accepted', localId: request.localId } },
        });
        expect(request.readStored()).toMatchObject({ status, delivery: { status: 'accepted', localId: request.localId } });
        expect(await request.readWaiting()).toMatchObject([
            { localId: request.localId, inputAdmissionReceipt: { issuer: 'authenticatedMachine' } },
        ]);
        expect(await deliverNext(request)).toBe(true);
        const delivering = await request.readWaiting();
        expect(await request.send()).toMatchObject({ ok: true, result: { status, delivery: { status: 'accepted' } } });
        expect(await request.readWaiting()).toEqual(delivering);
        expect(await deliverNext(request)).toBe(false);
        expect(computer.admissions).toHaveLength(1);
        const transcript = await request.readMessages();
        expect(transcript).toHaveLength(1);
        const row = transcript[0]!;
        const stored = row.content as { t: 'plain'; v: { role: string; content: { text: string }; meta: Record<string, unknown> } };
        expect(JSON.parse(stored.v.content.text)).toMatchObject({ artifactId: request.artifactId, status,
            actionId: request.approval.actionId });
        const nextRequester = deriveSessionInputActionRequestAttributionV1({
            requestRef: row.localId, persona: request.admittedAttribution!.persona, messageRole: stored.v.role,
            inputAdmissionReceipt: row.inputAdmissionReceipt, inputAuthority: readSessionInputAuthorityV1(stored.v.meta, 'stored'), origin: null,
        });
        const turn = createTurnRequester({ sessionId: request.session.id, ownAccountId: request.account.id,
            createdHere: true, readLastTypedSender: async () => null, didOthersWrite: async () => false });
        const { person } = turn.limit(nextRequester) ?? {};
        expect(person).toEqual(request.admittedAttribution);
        expect(readAccountChangeRefusalV1({ actionRequestAttributionV1: person, runtimeAccountId: request.account.id }))
            .toMatchObject({ errorCode: 'permission_denied' });
    } finally {
        await computer.close();
        await request.close();
    }
});
