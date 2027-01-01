import { machineMetadataKeysFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readAuthorizationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { fetchOtherComputerSignIn } from '@/testkit/otherComputerSignIn.testkit';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, it, beforeEach, vi } from 'vitest';
import { SESSION_INPUT_RESULT_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1,
    SESSION_STATUS_GET_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1, SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { bindExternalActionExecutionAuthorizationHttpPathV1, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionDaemonDispatchRequestSchema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import tweetnacl from 'tweetnacl';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import * as externalActionApi from '@happier-dev/protocol/actions/externalActionApi';
import * as transportCodec from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { MCP_PROTOCOL_VERSION_2025_11_25 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { automationSubjectKeyV1, type AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AUTOMATION_SESSION_SEND_SELECTION_HTTP_PATH_V1, AutomationSessionSendSelectionV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { buildLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linkedSessionMetadata';

import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { auth } from '@/app/auth/auth';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { createSessionInputReplyProgressInTx, projectSessionInputRepliesFromTurnInTx } from '@/app/session/messages/sessionMessageReply';
import { buildSessionInputAdmissionReceipt, readCurrentSessionInputMachineTargetInTx } from '@/app/session/messages/sessionInputAdmission';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { encodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';

import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { createExternalActionAuthorizedRequestHeaders, verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import type { RpcHandler } from '../../../../../../cli/src/api/rpc/types';
import { decrypt, encrypt } from '../../../../../../cli/src/api/encryption';
import { connect } from '../../../../../../../packages/sdk/src/connect';
import { openSessionDataKey, openSharedMachineDataKey } from '../../../../../../../packages/sdk/src/live/openSessionDataKey';
import { configuration } from '../../../../../../cli/src/configuration';
import { createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { readRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext';
import { projectInstalledAccountEncryption } from '../../../../../../cli/src/daemon/externalActions/installedAccountEncryption';
import { readScopedRequesterSessionCustody } from '../../../../../../cli/src/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { mintSessionTrackingKey, type SessionTrackingKey } from '../../../../../../cli/src/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '../../../../../../cli/src/daemon/types';
import { prepareInstalledRequesterAccountActionContext, projectInstalledCredentialsForCall } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { admitRequesterSessionBootstrap, resolveRequesterSessionBootstrapFromCustody } from '../../../../../../cli/src/daemon/sessionEncryption/requesterSessionCredentials';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { encodeRequesterCredentials, readStoredCredentials, type StoredCredentials, writeStoredCredentialsForServerId } from '../../../../../../cli/src/persistence';
import { registerExternalActionRpcHandler } from '../../../../../../cli/src/rpc/handlers/externalAction';
import { buildSessionMetadataEnvelopeFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { withCliApiToken } from '../../../../../../cli/src/auth/cliApiToken';
import { createDaemonExternalActionExecution } from '../../../../../../cli/src/daemon/externalActions/execution';
import { createDaemonShutdownCancellationDomains } from '../../../../../../cli/src/daemon/startup/shutdownCancellationDomains';
import { readInstallationIdentityIfExistsSync } from '../../../../../../cli/src/daemon/identity/store';
import { fetchServerFeaturesSnapshot } from '../../../../../../cli/src/features/serverFeaturesClient';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '../../../../../../cli/src/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Daemon capabilities the guest-token Session path never reaches; any use fails the test loudly.
const unmounted = <T,>(name: string): T => {
    const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
    return new Proxy(unavailable, { get: unavailable }) as T;
};

const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
const actionPath = '/v1/actions/' + actionId;

it.each([
    { mode: 'plain', workflowsEnabled: true, scoped: false },
    { mode: 'e2ee', workflowsEnabled: false, scoped: false },
    { mode: 'e2ee', workflowsEnabled: true, scoped: false },
    // A post-quantum guest's Session starts scoped: the Machine keeps no guest sign-in for it.
    { mode: 'e2ee', workflowsEnabled: false, scoped: true },
] as const)('uses the exact $mode Session (scoped: $scoped) for guest token Send and reply-result reads with Workflows enabled: $workflowsEnabled', async ({ mode, workflowsEnabled, scoped }) => {
    const receivers = new Map<string, RpcHandler>();
    const sessionPublisherPresence = createSessionPublisherPresence();
    const publisherSockets = new Map<string, { data: Record<string, unknown> }>();
    const server = await startWorkflowApprovedOperationServer({
        workflowSessions: true,
        workflowsEnabled,
        remoteMcp: true,
        sessionPublisherDiscovery: {
            io: createSocketRoomDiscoveryHarness(async room => {
                const publisher = publisherSockets.get(room);
                return publisher ? [publisher] : [];
            }),
            sessionPublisherPresence,
        },
        ...(mode === 'e2ee' ? { e2ee: {
            contentPublicKey: tweetnacl.box.keyPair().publicKey,
            encodeMachine: (key, value) => encodeBase64(encrypt(key, 'dataKey', value)),
            decodeMachine: (key, value): unknown => decrypt(key, 'dataKey', decodeBase64(value)),
        } } : {}),
        forwardRpc: async request => {
            const packet = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
            const handler = receivers.get(packet.placement.machineId);
            if (!handler) throw new Error('No matching installed daemon');
            return { ok: true, result: await handler(request.callParams, { authorization: ACTION_API_SERVER_ORIGIN,
                ...(request.machineAdmission ? { machineAdmission: request.machineAdmission } : {}),
                signal: request.cancellation?.signal ?? new AbortController().signal }) };
        },
    });
    try {
        const [shared, own] = server.machines;
        if (!shared || !own) throw new Error('Both Machine fixtures are required');
        await withConfiguredDaemonTestHome({ prefix: 'guest-token-send-', machineId: shared.id }, async ({ homeDir }) => {
            const install = (machine: typeof shared) => writeFile(configuration.installationIdentityFile, JSON.stringify({
                version: 1, installationId: machine.installationId, createdAt: Date.now(),
                publicKey: encodeBase64(machine.keys.secretKey.slice(32), 'base64url'), privateKey: encodeBase64(machine.keys.secretKey, 'base64url'),
            }), { mode: 0o600 });
            await install(shared);
            const accountKey = tweetnacl.box.keyPair();
            const recoverySecret = mode === 'e2ee' ? tweetnacl.randomBytes(32) : null;
            const encryption = recoverySecret
                ? { type: 'dataKey' as const, publicKey: accountKey.publicKey, machineKey: accountKey.secretKey,
                    contentRoot: deriveAccountContentRootV2(recoverySecret) }
                : null;
            const guest = await db.account.create({ data: { encryptionMode: mode,
                ...(recoverySecret ? createSignedAccountContentBinding(accountKey.publicKey,
                    tweetnacl.sign.keyPair.fromSeed(recoverySecret)) : {}) } });
            const enrollment = recoverySecret ? await enrollE2eeFixtureAccount(guest.id, recoverySecret) : null;
            const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({
                where: { id: guest.id }, select: { accountScopedWriteV2At: true },
            });
            const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null });
            const credentials = { token: await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }),
                encryption };
            const stranger = await server.createForeignAccount();
            const ownToken = await auth.createToken(guest.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const signInId = (await auth.verifyToken(ownToken))?.signIn?.id;
            if (!signInId) throw new Error('Missing fixture terminal sign-in');
            const capabilities = {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] },
            };
            await db.machine.updateMany({ where: { id: { in: [own.id, shared.id] } }, data: {
                lastActiveAt: new Date(), operationProtocolCapabilities: capabilities,
            } });
            await db.machine.update({ where: { id: own.id }, data: { accountId: guest.id, signInId } });
            const access = { actorAccountId: server.accountId, machineId: shared.id,
                principal: { kind: 'account' as const, accountId: guest.id } };
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...access, level: 'view' }))).toMatchObject({ kind: 'saved' });
            if (mode === 'e2ee') {
                if (!shared.contentKey) throw new Error('Missing fixture encrypted Machine');
                await db.machine.update({ where: { id: shared.id }, data: encodeMachineStoredContent({ metadata: encodeBase64(encrypt(shared.contentKey, 'dataKey', {
                    host: 'shared-fixture', platform: 'linux', happyCliVersion: 'test', homeDir, happyHomeDir: homeDir,
                    ...machineMetadataKeysFixture(encodeBase64(shared.keys.publicKey, 'base64url')),
                })) }) });
                const { dataEncryptionKey: ownerEnvelope } = await db.machine.findUniqueOrThrow({
                    where: { id: shared.id }, select: { dataEncryptionKey: true },
                });
                const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [guest.id]))).get(guest.id);
                if (!ownerEnvelope || !shared.contentKey || !recipient) throw new Error('Missing enrolled Machine recipient fixture');
                const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: recipient.recipient },
                    purpose: 'machine', dataKey: shared.contentKey, randomBytes: tweetnacl.randomBytes });
                await db.machineKeyEnvelope.create({ data: {
                    machineId: shared.id, recipientAccountId: envelope.recipientAccountId,
                    machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(ownerEnvelope),
                    recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                    encryptedDataKey: Uint8Array.from(decodeBase64(envelope.encryptedDataKey)),
                } });
            }
            const sessionKeys = new Map<string, Uint8Array>();
            const createSession = async ({ id: machineId, installationId }: typeof shared) => {
                const sessionKey = tweetnacl.randomBytes(32);
                const stored = buildSessionMetadataEnvelopeFields({
                    credentials, accountEncryptionMode: mode,
                    ...(encryption ? { storedContentMode: 'e2ee' as const, encryptionKey: sessionKey, encryptionVariant: 'dataKey' as const }
                        : { storedContentMode: 'plain' as const }),
                    writePolicy,
                    metadata: { machineId, path: '/workspace' }, agentState: null,
                });
                const { id: sessionId } = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(), active: false,
                    encryptionMode: mode, metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
                    ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState,
                    ...(encryption ? { dataKeyEnvelopes: { create: { recipientAccountId: guest.id,
                        encryptedDataKey: Uint8Array.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
                            recipientPublicKey: encryption.publicKey, dataKey: sessionKey, randomBytes: tweetnacl.randomBytes })) } } } : {}) } });
                // Use Home's persisted Session id so the CLI receives the same exact-id shape a person does.
                await db.session.update({ where: { id: sessionId }, data: {
                    runtimeMachineTarget: { homeId: server.homeId, accountId: guest.id, sessionId, machineId, installationId },
                } });
                sessionKeys.set(sessionId, sessionKey);
                await db.accessKey.create({ data: { accountId: guest.id, sessionId, machineId,
                    data: encryption ? encodeBase64(encrypt(encryption.machineKey, 'dataKey', Array.from(sessionKey))) : 'plain-fixture' } });
                return sessionId;
            };
            const sharedSession = await createSession(shared);
            const ownSession = await createSession(own);
            const wrongSession = await createSession(shared);
            const mintToken = async (accountId: string, sessions: string[], allowedAction: NonNullable<ApiTokenGrantV1['actions']>['ids'][number]) => {
                const tokenId = randomUUID();
                const label = accountId === guest.id && encryption
                    ? await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Session testing')
                    : await preparePlainAccountApiTokenLabel(accountId, 'Session testing');
                return await auth.createApiToken({ accountId, tokenId, label, grant: { ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [allowedAction] }, targets: { sessions, machines: [] } } });
            };
            const token = await mintToken(guest.id, [ownSession, sharedSession], actionId);
            const sendCredentialIds = [token.tokenId];
            const wrongScope = await mintToken(guest.id, [wrongSession], actionId);
            const noSend = await mintToken(guest.id, [sharedSession], SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1);
            const unrelated = await mintToken(stranger.accountId, [sharedSession], actionId);
            const envelope = (sessionId: string, localId: string) => ({ v: 1 as const, requestId: randomUUID(),
                target: { kind: 'session' as const, sessionId }, input: { sessionId, localId, message: 'Keep my work moving', requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' } });
            const post = (path: string, bearer: string, body: unknown, signal?: AbortSignal) => fetch(server.baseUrl + path, { method: 'POST',
                headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
            const verify = (machine: typeof shared) =>
                (request: Omit<Parameters<typeof verifyExternalActionExecutionAuthorizationCurrent>[0], 'privateKey' | 'installationId' | 'serverHttpBaseUrl'>) =>
                    verifyExternalActionExecutionAuthorizationCurrent({ ...request, privateKey: machine.keys.secretKey,
                        installationId: machine.installationId, serverHttpBaseUrl: server.baseUrl });
            const setupEnvelope = envelope(sharedSession, 'bootstrap');
            const setupPacket = encryption ? sealExternalActionRequestV2({
                binding: { serverIdentityId: server.homeId, accountId: guest.id,
                    authentication: { kind: 'account', tokenEpoch: guest.tokenEpoch },
                    actionId, requestId: setupEnvelope.requestId, target: setupEnvelope.target },
                input: setupEnvelope.input, material: encryption, randomBytes: tweetnacl.randomBytes,
                writePolicy,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            }) : setupEnvelope;
            const setup = await post(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), credentials.token,
                { v: 1, machineId: shared.id, envelope: setupPacket });

            const issued = await setup.json();
            expect(setup.status, JSON.stringify(issued)).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued);
            // The daemon's record of a scoped start:
            // the Home-signed requester of this exact Session on this installation, with no sign-in.
            const { serverIdentityId: scopedHome, accountId: scopedAccount, installationId: scopedInstallation } = authorization.binding;
            // The shared Machine works with the sign-in this Home made for it, never with the guest's own.
            const requesterCredentials = { ...credentials, token: await fetchOtherComputerSignIn(server.baseUrl, credentials.token, shared.id) };
            const bootstrap = scoped ? null : await admitRequesterSessionBootstrap({
                bootstrap: { v: 1, disposition: 'ordinary_requester', credentials: await encodeRequesterCredentials(requesterCredentials) },
                boundary: { serverId: server.homeId, serverHttpBaseUrl: server.baseUrl, happyHomeDir: homeDir },
                existingSessionId: sharedSession,
                context: { signal: new AbortController().signal, callerInputAuthorization: authorization,
                    machineAdmission: { actorAccountId: guest.id, custodianAccountId: server.accountId, machineId: shared.id,
                        installationId: shared.installationId, role: 'use', encryptionMode: mode },
                    verifyMachineAdmissionCurrent: () => verify(shared)({ authorization, effectActionId: actionId, target: setupEnvelope.target }) },
            });
            if (!scoped && !bootstrap) throw new Error('Guest Session bootstrap was refused');
            // The daemon tracks a scoped Session only while it runs; its stop removes this record.
            const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
            if (scoped) {
                const trackingKey = mintSessionTrackingKey();
                trackedSessions.set(trackingKey, { trackingKey, startedBy: 'daemon', pid: process.pid, happySessionId: sharedSession,
                    scopedSessionRequester: { homeServerIdentityId: scopedHome, attribution: { serverId: scopedHome,
                        accountId: scopedAccount, machineId: shared.id, installationId: scopedInstallation } } });
            }
            try {
                if (bootstrap) {
                    expect(await bootstrap.admitted.bindExistingSession(sharedSession)).toBeTruthy();
                    await bootstrap.admitted.dispose();
                }
                const accepted: string[] = [];
                // An admitted ask named here becomes the Session's committed input with its reply custody; its
                // turn then ends through the reply owner while the token's held reply read waits.
                const replyTurns = new Map<string, Readonly<{ status: 'completed' | 'cancelled'; text?: string }>>();
                const turnsSettling: Promise<void>[] = [];
                const transcriptContent = (sessionId: string, role: 'user' | 'agent', text: string) => {
                    const value = { role, content: { type: 'text', text } };
                    const key = sessionKeys.get(sessionId);
                    if (mode === 'plain') return { t: 'plain', v: value };
                    if (!key) throw new Error('Missing fixture Session key');
                    return { t: 'encrypted', c: encodeBase64(encrypt(key, 'dataKey', value)) };
                };
                const commitAdmittedAsk = async (sessionId: string, localId: string, machineId: string) => {
                    const turn = replyTurns.get(localId);
                    if (!turn) return;
                    const inputSeq = await inTx(async tx => {
                        const progress = await createSessionInputReplyProgressInTx(tx, {
                            accountId: guest.id, requestSessionId: sessionId, reply: { mode: 'wait' } });
                        if (!progress) throw new Error('Missing fixture reply admission');
                        // Home's Machine-socket admission stores this receipt for the exact admitted target;
                        // the reply owner reads it to recognize the token's requester.
                        const admittedTarget = await readCurrentSessionInputMachineTargetInTx(tx,
                            { accountId: guest.id, sessionId, machineId }, { admittedWork: true });
                        if (!admittedTarget) throw new Error('Missing fixture admitted target');
                        const inputAdmissionReceipt = buildSessionInputAdmissionReceipt({ issuer: 'authenticatedMachine', admittedTarget });
                        const { seq } = await tx.session.update({ where: { id: sessionId }, data: { seq: { increment: 1 } }, select: { seq: true } });
                        await tx.sessionMessage.create({ data: { sessionId, localId, seq, messageRole: 'user',
                            content: transcriptContent(sessionId, 'user', 'Keep my work moving'),
                            replyProgress: progress, replyDisposition: progress.disposition, inputAdmissionReceipt } });
                        return seq;
                    });
                    turnsSettling.push(new Promise<void>(resolve => setImmediate(resolve)).then(() => inTx(async tx => {
                        const turnId = randomUUID();
                        const now = BigInt(Date.now());
                        const final = turn.text === undefined ? null : (await tx.sessionMessage.create({ data: { sessionId,
                            seq: (await tx.session.update({ where: { id: sessionId }, data: { seq: { increment: 1 } }, select: { seq: true } })).seq,
                            messageRole: 'agent', content: transcriptContent(sessionId, 'agent', turn.text) } }));
                        const transcriptAnchorsJson = JSON.stringify({ userMessageSeqs: [inputSeq], startUserMessageSeq: inputSeq,
                            endSeqInclusive: final?.seq ?? inputSeq, ...(final ? { finalAssistantMessageSeq: final.seq } : {}) });
                        await tx.sessionTurn.create({ data: { sessionId, turnId, status: turn.status, startedAt: now, updatedAt: now,
                            terminalAt: now, transcriptAnchorsJson } });
                        await projectSessionInputRepliesFromTurnInTx(tx, { sessionId, turnId, status: turn.status, transcriptAnchorsJson });
                    })));
                };
                const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: server.baseUrl, token: credentials.token });
                if (mode === 'e2ee') {
                    if (snapshot.status !== 'ready') throw new Error('Missing fixture Home features');
                    expect(readServerEnabledBit(snapshot.features, 'workflows') === true).toBe(workflowsEnabled);
                }
                for (const [machine, installed, accountId] of [
                    [shared, { token: server.token, encryption: null } satisfies StoredCredentials, server.accountId],
                    [own, { token: ownToken, encryption } satisfies StoredCredentials, guest.id],
                ] as const) {
                    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials: installed, serverApiUrl: server.baseUrl });
                    // The Session publisher transport is the observation boundary. Routing, grant checks,
                    // requester custody and Session encryption are performed by the installed code.
                    const machineAdmissionTransport: NonNullable<Parameters<typeof createCliActionExecutorFromCredentials>[0]['machineAdmissionTransport']> = async (request, options) => {
                            const authorization = options?.callerInputAuthorization;
                            expect(authorization?.binding).toMatchObject({ accountId: guest.id });
                            expect(sendCredentialIds).toContain(authorization && 'credentialId' in authorization.binding
                                ? authorization.binding.credentialId : undefined);
                            expect(readRequesterAccountActionContext(authorization)).toBeNull();
                            expect(request.targetMachineId).toBe(machine.id);
                            expect(request.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
                            if (request.content.t === 'encrypted') {
                                const dataKey = sessionKeys.get(sharedSession);
                                if (!dataKey) throw new Error('Missing fixture Session key');
                                const opened = decrypt(dataKey, 'dataKey', decodeBase64(request.content.c));
                                expect(opened).toMatchObject({
                                    role: 'user', content: { type: 'text', text: 'Keep my work moving' },
                                });
                                expect(opened).not.toHaveProperty('meta.permissionMode');
                                expect(opened).not.toHaveProperty('meta.model');
                            }
                            accepted.push(request.localId);
                            await commitAdmittedAsk(request.sessionId, request.localId, request.targetMachineId);
                            return { status: 'accepted', localId: request.localId };
                    };
                    const createExecutor = (selected: StoredCredentials) => createCliActionExecutorFromCredentials({
                        credentials: selected, serverId: server.homeId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl,
                        machineId: machine.id, externalActionMachineInstallationId: machine.installationId,
                        externalActionMachineRequestPrivateKey: machine.keys.secretKey, resolveServerFeaturesSnapshot: () => snapshot,
                        machineAdmissionTransport,
                    });
                    const scopedExecutor = (selected: StoredCredentials) => ({
                        execute: (...args: Parameters<ReturnType<typeof createExecutor>['execute']>) =>
                            createExecutor(projectInstalledCredentialsForCall(selected, args[2]?.externalActionExecutionAuthorization)).execute(...args),
                    });
                    // The live daemon builds the admitted guest token's executor with its own factory,
                    // beside the custodian's stored sign-in. Only the Machine socket client is a boundary.
                    if (machine === shared) await writeStoredCredentialsForServerId(server.homeId, installed);
                    const machineClient = new Proxy({ enqueueSessionPendingByMachine: machineAdmissionTransport }, {
                        get: (target, key) => key in target ? target[key as keyof typeof target]
                            : typeof key === 'string' ? () => unmounted(`apiMachine.${key}`) : undefined,
                    }) as unknown as NonNullable<ReturnType<Parameters<typeof createDaemonExternalActionExecution>[0]['params']['getApiMachineForSessions']>>;
                    const daemonExecution = createDaemonExternalActionExecution({
                        params: { machineId: machine.id, serverId: server.homeId, serverBaseUrl: server.baseUrl, credentials: installed,
                            getApiMachineForSessions: () => machineClient, resolveServerFeaturesSnapshot: () => snapshot,
                            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId: server.homeId }) },
                        requiresPortableSessionSpawnServerIdentity: () => false,
                        requesterAccountOperationContext: unmounted('requesterAccountOperationContext'),
                        acquireDaemonPluginRuntimeRegistryLease: unmounted('pluginRegistry'),
                        shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
                        isSessionCallerCurrent: async () => true,
                        externalActionApprovalExecutionOriginCurrentness: unmounted('approvalOrigin'),
                        externalActionIngressOwner: undefined, externalActionContributedApprovalReplay: null,
                        observeContributedPluginExecution: unmounted('pluginObservation'),
                        relayDiscussionAgentPublication: unmounted('discussion'),
                        externalActionInstallationIdentity: readInstallationIdentityIfExistsSync(),
                        ownerRemainder: unmounted('processRemainder'), isRuntimePublicationQuiescing: () => false,
                        // A daemon without a loaded plugin runtime offers no composer attachments.
                        pluginRuntimeController: new Proxy({ tryAcquireRuntimeRegistry: () => null }, {
                            get: (target, key) => key in target ? target[key as keyof typeof target] : unmounted(`plugins.${String(key)}`),
                        }) as unknown as Parameters<typeof createDaemonExternalActionExecution>[0]['pluginRuntimeController'],
                        connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
                        requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
                        localServicesActionFeatureGate: unmounted('localServicesGate'),
                        localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'), localServicesRuntime: unmounted('localServices'),
                        externalActionContributedInvoker: null, externalActionContributedDefinitionLister: null,
                        externalActionTranscriptFollowLeaseRegistry: null,
                    });
                    const createApiTokenSessionExecutor = machine === shared
                        ? (selected: StoredCredentials) => daemonExecution(selected) : scopedExecutor;
                    registerExternalActionRpcHandler({ registerHandler: (method, handler) => {
                        if (method === EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1) receivers.set(machine.id, handler);
                    } }, { receivingCustody: testAccountActionCustody, machineId: machine.id, currentServerId: server.homeId, currentServerHttpBaseUrl: server.baseUrl,
                        resolveAccountId: async () => accountId, resolveInstallationId: () => machine.installationId,
                        externalActionMachineRequestPrivateKey: machine.keys.secretKey, verifyExecutionAuthorization: verify(machine),
                        executor: scopedExecutor(installed), resolveTarget,
                        resolveEncryption: async () => {
                            const projected = projectInstalledAccountEncryption(installed);
                            return projected ? { ...projected, serverIdentityId: server.homeId } : null;
                        },
                        prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
                            purpose: { kind: 'external_action' }, machineId: machine.id, serverId: server.homeId,
                            serverHttpBaseUrl: server.baseUrl, ownCredentials: installed,
                            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId: server.homeId }),
                            resolveRequesterSessionBootstrap: async (sessionId, attribution) => {
                                const recovered = await resolveRequesterSessionBootstrapFromCustody({
                                    happyHomeDir: homeDir, serverId: server.homeId, serverHttpBaseUrl: server.baseUrl,
                                    sessionId, expectedAttribution: attribution,
                                    machineAdmissionBoundary: { machineId: machine.id, daemonToken: machine.token,
                                        readInstallation: () => ({ installationId: machine.installationId, privateKey: machine.keys.secretKey }),
                                        isHomeCurrent: () => true, getObservedServerIdentityId: () => server.homeId },
                                });
                                return recovered ? { ...recovered, release: recovered.dispose } : null;
                            },
                            resolveScopedRequesterSession: async (sessionId, attribution) => readScopedRequesterSessionCustody({
                                trackedSessions, sessionId, serverId: server.homeId, serverHttpBaseUrl: server.baseUrl,
                                attribution, isCurrent: async () => true,
                            }),
                            createApiTokenSessionExecutor,
                            createExecutor: () => { throw new Error('Scoped Session operation opened an Account sign-in'); } }),
                    });
                }
                const send = async (bearer: string, sessionId: string, localId: string) => await runWithServerHttpBaseUrl(server.baseUrl,
                    async () => {
                        const response = await post(actionPath, bearer, envelope(sessionId, localId));
                        return { status: response.status, body: await response.json() };
                    });
                for (const [bearer, localId] of [[unrelated.token, 'unrelated'], [wrongScope.token, 'wrong-scope'], [noSend.token, 'missing-grant']] as const) {
                    const denied = await send(bearer, sharedSession, localId);
                    expect(denied.status >= 400 || denied.body.execution?.ok === false).toBe(true);
                }
                await install(own);
                try {
                    const wrongInstallation = await send(token.token, sharedSession, 'wrong-installation');
                    expect(wrongInstallation.status >= 400 || wrongInstallation.body.execution?.ok === false).toBe(true);
                } finally {
                    await install(shared);
                }
                expect(accepted).toEqual([]);

                if (encryption) {
                    // This token and share permit the exact Session. An encrypted Account
                    // still gets a typed refusal at once: no key for its Transcript travels here.
                    const transcriptToken = await mintToken(guest.id, [sharedSession], SESSION_TRANSCRIPT_GET_ACTION_ID_V1);
                    const requestId = randomUUID();
                    const transcript = await post('/v1/actions/' + SESSION_TRANSCRIPT_GET_ACTION_ID_V1, transcriptToken.token, {
                        v: 1, requestId, target: { kind: 'session', sessionId: sharedSession }, input: { sessionId: sharedSession },
                    }, AbortSignal.timeout(5_000));
                    const refusal = await transcript.json();
                    expect(refusal).toMatchObject({ requestId, execution: { ok: false, errorCode: 'requester_account_context_unavailable' } });

                    const replyAction = SESSION_INPUT_RESULT_GET_ACTION_ID_V1;
                    const replyToken = await mintToken(guest.id, [ownSession, sharedSession], replyAction);
                    const localId = 'protected-exact-ask';
                    const publisherBinding = { accountId: guest.id, machineId: shared.id, sessionId: sharedSession };
                    const publisherRoom = getAccountSessionSocketRoom(guest.id, sharedSession);
                    const registerPublisher = async () => {
                        const socket = { data: {} };
                        expect(await sessionPublisherPresence.registerPublisher({ socket, binding: publisherBinding,
                            completeActivitySnapshot: { state: 'active', activeCount: 1 },
                        })).toMatchObject({ status: 'registered' });
                        publisherSockets.set(publisherRoom, socket);
                        return socket;
                    };
                    const publisher = await registerPublisher();
                    const existingKey = sessionKeys.get(sharedSession);
                    if (!existingKey) throw new Error('Missing the exact fixture Session key');
                    const replyText = 'Protected exact reply';
                    const turnId = randomUUID();
                    const now = BigInt(Date.now());
                    const encryptedText = (role: 'user' | 'agent', text: string) => ({
                        t: 'encrypted', c: encodeBase64(encrypt(existingKey, 'dataKey', { role, content: { type: 'text', text } })),
                    });
                    await inTx(async tx => {
                        await tx.sessionTurn.create({ data: {
                            sessionId: sharedSession, turnId, status: 'completed', startedAt: now, updatedAt: now, terminalAt: now,
                            transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 }),
                        } });
                        await tx.sessionMessage.createMany({ data: [{
                            sessionId: sharedSession, localId, seq: 1, messageRole: 'user',
                            turnStartWitnessId: turnId, content: encryptedText('user', 'Protected original'),
                        }, {
                            sessionId: sharedSession, localId: 'protected-exact-reply', seq: 2, messageRole: 'agent',
                            content: encryptedText('agent', replyText),
                        }] });
                        await tx.session.update({ where: { id: sharedSession }, data: { seq: 2 } });
                    });
                    const prepare = async (targetAction: string, token: typeof replyToken, input: unknown, key: 'exact' | 'wrong' | 'none') => {
                        const binding = { serverIdentityId: server.homeId, accountId: guest.id, credentialId: token.tokenId,
                            actionId: targetAction, requestId: randomUUID(), target: { kind: 'session' as const, sessionId: sharedSession } };
                        const invocationSecret = tweetnacl.randomBytes(32);
                        const material = { type: 'contentRoot' as const, contentRoot: invocationSecret };
                        const request = sealExternalActionRequestV2({ binding, input, material, writePolicy,
                            randomBytes: tweetnacl.randomBytes, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                        const response = await post(bindExternalActionExecutionAuthorizationHttpPathV1(targetAction), token.token,
                            { v: 1, recipient: 'session', envelope: request });
                        const selected = await response.json();
                        expect(response.status, 'exact Session invocation selection: ' + JSON.stringify(selected)).toBe(200);
                        const recipient = externalActionApi.ExternalActionTokenSessionInvocationRecipientV1Schema.parse(selected);
                        if (recipient.kind !== 'installation' || !recipient.machineDataEncryptionKey || !recipient.machineMetadata || !recipient.sessionDataEncryptionKey) {
                            throw new Error('Missing admitted Machine or Session projection');
                        }
                        const installation = await readAuthorizationRecipientV1(recipient.authorization);
                        if (!installation) throw new Error('The Home named no keys for the admitted Machine');
                        const machineKey = await openSharedMachineDataKey(recipient.machineDataEncryptionKey, encryption.contentRoot);
                        if (!machineKey) throw new Error('The caller could not authenticate the granted Machine');
                        const opened: unknown = decrypt(machineKey, 'dataKey', decodeBase64(recipient.machineMetadata));
                        const metadata = MachinePublishedMetadataV1Schema.parse(opened);
                        const sessionDataKey = key === 'exact' ? await openSessionDataKey(recipient.sessionDataEncryptionKey, encryption)
                            : key === 'wrong' ? tweetnacl.randomBytes(32) : undefined;
                        const authorization = transportCodec.sealExternalActionApiTokenInvocationV1({
                            authorization: recipient.authorization, invocationSecret,
                            ...installation,
                            executorKeyPin: transportCodec.readExecutorKeyPinFromMachineContentV1({
                                machineId: shared.id, contentMode: 'e2ee', installationKeyFingerprint: metadata.installationKeyFingerprint,
                                installationXWingKeyFingerprint: metadata.installationXWingKeyFingerprint,
                            }) ?? null,
                            ...(sessionDataKey ? { sessionDataKey } : {}), randomBytes: tweetnacl.randomBytes,
                        });
                        expect(authorization.requesterAccountContext).toBeUndefined();
                        return { path: '/v1/actions/' + targetAction, token: token.token, binding, material, request,
                            body: { v: 1 as const, machineId: shared.id, envelope: request, executionAuthorization: authorization } };
                    };
                    const execute = async (prepared: Awaited<ReturnType<typeof prepare>>) => {
                        const response = await post(prepared.path, prepared.token, prepared.body);
                        const result = await response.json();
                        expect(response.status, JSON.stringify(result)).toBe(200);
                        return openExternalActionResponseV2({ ...prepared, envelope: result });
                    };
                    await runWithServerHttpBaseUrl(server.baseUrl, async () => {
                        const answerAction = SESSION_USER_ACTION_ANSWER_ACTION_ID_V1;
                        const answerToken = await mintToken(guest.id, [sharedSession], answerAction);
                        const answer = await prepare(answerAction, answerToken, {
                            sessionId: sharedSession, requestId: 'ordinary-question',
                            answers: [{ question: 'choice', values: ['fixture-answer'] }],
                        }, 'exact');
                        const authorization = answer.body.executionAuthorization;
                        expect(authorization.binding).toMatchObject({
                            accountId: guest.id, custodianAccountId: server.accountId, credentialId: answerToken.tokenId,
                            machineId: shared.id, installationId: shared.installationId, actionId: answerAction,
                            target: { kind: 'session', sessionId: sharedSession },
                            grant: { actions: { ids: [answerAction] }, targets: { sessions: [sharedSession] } },
                        });
                        expect(ExternalActionExecutionAuthorizationV1Schema.safeParse({
                            ...authorization,
                            binding: { ...authorization.binding, authentication: { kind: 'account', tokenEpoch: 0 } },
                        }).success).toBe(false);

                        const input = { sessionId: sharedSession, localId };
                        const read = await prepare(replyAction, replyToken, input, 'exact');
                        const expectedResult = { ok: true, sessionId: sharedSession, localId,
                            result: { kind: 'final_text', text: replyText } };
                        expect(await execute(read)).toMatchObject({ ok: true, result: expectedResult });
                        // A missing original is the typed read failure, never an envelope refusal.
                        expect(await execute(await prepare(replyAction, replyToken, { sessionId: sharedSession, localId: 'missing-ask' }, 'exact')))
                            .toMatchObject({ ok: false, errorCode: 'result_read_failed',
                                details: { code: 'result_read_failed', failureCause: { httpStatus: 404 } } });
                        const protectedCredential = async () => {
                            if (!enrollment) throw new Error('Missing fixture Account enrollment');
                            const tokenId = randomUUID();
                            const contentPublicKey = encodeBase64(encryption.publicKey);
                            const accountXWingPublicKey = enrollment.binding.xWingDraft11Pk;
                            const wrappingSecret = tweetnacl.randomBytes(32);
                            const pins = { accountId: guest.id, serverIdentityId: server.homeId, contentPublicKey, accountXWingPublicKey };
                            const context = { tokenId, ...pins };
                            const encryptionAccess = await wrapApiTokenEncryptionAccessV2({ context, wrappingSecret,
                                contentRoot: encryption.contentRoot, contentPrivateKey: encryption.machineKey, randomBytes: tweetnacl.randomBytes });
                            const compound = await auth.createApiToken({ accountId: guest.id, tokenId, encryption: { access: encryptionAccess },
                                label: await prepareCurrentE2eeAccountApiTokenLabel(guest.id, tokenId, 'Protected SDK fixture') });
                            const credential = formatAccountApiTokenCredentialV1({ bearer: compound.token,
                                wrappingSecret: encodeBase64(wrappingSecret, 'base64url'), ...pins });
                            wrappingSecret.fill(0);
                            sendCredentialIds.push(tokenId);
                            return credential;
                        };
                        const sdk = connect({ endpoint: server.baseUrl, token: await protectedCredential() });
                        try {
                            await expect(sdk.actions.execute(replyAction, input, { target: read.binding.target }))
                                .resolves.toMatchObject(expectedResult);
                        } finally {
                            await sdk.close();
                        }
                        const cliStatusCredential = await protectedCredential();
                        const readCliStatus = () => withCliApiToken(cliStatusCredential, async () => {
                            const credentials = await readStoredCredentials();
                            if (!credentials) throw new Error('The CLI did not read its API token');
                            const tokenCli = createCliActionExecutorFromCredentials({ credentials,
                                serverId: server.homeId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl });
                            return tokenCli.execute(SESSION_STATUS_GET_ACTION_ID_V1, {
                                sessionId: sharedSession, includeAcceptedWorkspace: true,
                            }, { surface: 'cli' });
                        });
                        expect.soft(await readCliStatus()).toMatchObject({ ok: true, result: { ok: true,
                            session: { id: sharedSession }, projectContextSource: { kind: 'unavailable' },
                        } });
                        const statusTokenId = randomUUID();
                        const statusToken = await auth.createApiToken({ accountId: guest.id, tokenId: statusTokenId,
                            label: await prepareCurrentE2eeAccountApiTokenLabel(guest.id, statusTokenId, 'Status proof fixture') });
                        const statusRead = await prepare(SESSION_STATUS_GET_ACTION_ID_V1, statusToken, { sessionId: sharedSession }, 'none');
                        expect.soft(await execute(statusRead)).toMatchObject({ ok: false, errorCode: 'client_required' });
                        const signedStatusRead = (method: 'GET' | 'POST', path: string, body?: unknown) => {
                            const authorization = statusRead.body.executionAuthorization;
                            const headers = createExternalActionAuthorizedRequestHeaders({
                                authorization, effectActionId: SESSION_STATUS_GET_ACTION_ID_V1, target: statusRead.binding.target,
                                method, path, body, installationId: shared.installationId, privateKey: shared.keys.secretKey,
                            });
                            const requestHeaders = new Headers(Object.entries({ ...currentAccountStoredContentCompatibilityHeaders, ...headers }));
                            if (body !== undefined) requestHeaders.set('content-type', 'application/json');
                            return fetch(server.baseUrl + path, { method, headers: requestHeaders,
                                ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
                        };
                        const sessionDetailPath = (sessionId: string) => `/v2/sessions/${sessionId}?accessProjectionVersion=1`;
                        expect.soft((await signedStatusRead('GET', sessionDetailPath(sharedSession))).status).toBe(200);
                        expect.soft((await signedStatusRead('GET', sessionDetailPath(wrongSession))).status).toBeGreaterThanOrEqual(400);
                        const turnsPath = `/v1/sessions/${sharedSession}/turns`;
                        const exactTurns = await signedStatusRead('GET', `${turnsPath}?turnIds=${encodeURIComponent(turnId)}`);
                        expect.soft(exactTurns.status).toBe(200);
                        expect.soft(await exactTurns.json()).toMatchObject({ sessionId: sharedSession, turns: [{ turnId }] });
                        const unfilteredTurns = await signedStatusRead('GET', turnsPath);
                        expect.soft(unfilteredTurns.status).toBe(401);
                        const projectPath = PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/list';
                        const projectList = { kinds: ['workspace-ref'], serverId: server.homeId };
                        expect.soft((await post(projectPath, credentials.token, projectList)).status).toBe(200);
                        expect.soft((await signedStatusRead('POST', projectPath, projectList)).status).toBeGreaterThanOrEqual(400);
                        expect(await execute(await prepare(replyAction, replyToken, input, 'wrong')))
                            .toMatchObject({ ok: false, errorCode: 'client_required' });
                        expect(await execute(await prepare(replyAction, replyToken, input, 'none')))
                            .toMatchObject({ ok: false, errorCode: 'client_required' });

                        const write = await prepare(actionId, token, envelope(sharedSession, 'write-only').input, 'exact');
                        expect(await execute(write)).toMatchObject({ ok: false, errorCode: 'client_required' });
                        const bare = await prepare(actionId, token, { ...envelope(sharedSession, 'bare-ask').input, reply: 'wait' }, 'none');
                        expect(await execute(bare)).toMatchObject({ ok: false, errorCode: 'client_required' });
                        const wrongKey = await prepare(actionId, token, { ...envelope(sharedSession, 'wrong-key-ask').input, reply: 'wait' }, 'wrong');
                        expect(await execute(wrongKey)).toMatchObject({ ok: false, errorCode: 'client_required' });
                        expect(await sessionPublisherPresence.closePublisher({ socket: publisher })).toMatchObject({ status: 'closed' });
                        publisherSockets.delete(publisherRoom);
                        expect(await db.session.findUniqueOrThrow({ where: { id: sharedSession }, select: { active: true } }))
                            .toEqual({ active: false });
                        const ownerMetadata = { machineId: shared.id, path: '/workspace', permissionMode: 'read-only' };
                        const updateOwnerMetadata = async (metadata: Record<string, unknown>) => {
                            const stored = buildSessionMetadataEnvelopeFields({ credentials, accountEncryptionMode: 'e2ee',
                                storedContentMode: 'e2ee', encryptionKey: existingKey, encryptionVariant: 'dataKey',
                                writePolicy, metadata, agentState: null });
                            await inTx(tx => tx.session.update({ where: { id: sharedSession }, data: {
                                metadata: stored.sharedMetadata.ciphertext, ownerMetadata: JSON.stringify(stored.ownerMetadata),
                            } }));
                        };
                        const inactiveLocalIds = ['inactive-unlinked-ask', 'inactive-linked-ask'] as const;
                        const inactive = async (localId: typeof inactiveLocalIds[number]) => execute(await prepare(actionId, token, {
                            ...envelope(sharedSession, localId).input, reply: 'wait', timeoutSeconds: 1,
                        }, 'exact'));
                        expect(await inactive(inactiveLocalIds[0]), 'inactive unlinked Ask needs the private Session link authority')
                            .toMatchObject({ ok: false, errorCode: 'client_required' });
                        await updateOwnerMetadata(buildLinkedExternalSessionMetadataV1(ownerMetadata, {
                            v: 1, agentId: 'claude', machineId: shared.id, remoteSessionId: 'protected-linked-session',
                            linkedAtMs: Date.now(), source: { kind: 'claudeConfig', projectId: 'fixture-project' },
                            linkData: { projectId: 'fixture-project' },
                        }));
                        expect(await inactive(inactiveLocalIds[1]), 'inactive linked Ask needs the private Session link authority')
                            .toMatchObject({ ok: false, errorCode: 'client_required' });
                        expect(await db.sessionPendingMessage.count({ where: { sessionId: sharedSession, localId: { in: [...inactiveLocalIds] } } })).toBe(0);
                        expect(await db.sessionMessage.count({ where: { sessionId: sharedSession, localId: { in: [...inactiveLocalIds] } } })).toBe(0);
                        expect(accepted).toEqual([]);
                        await updateOwnerMetadata(ownerMetadata);
                        await registerPublisher();
                        const addPrivateCheck = (accountId: string, checkedAction: string, sessionId?: string) => {
                            const automationId = randomUUID();
                            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
                            const subject = sessionId === undefined ? undefined
                                : { kind: 'session' as const, serverId: server.homeId, sessionId } satisfies AutomationSubjectV1;
                            const definition = { kind: 'action', phase: 'before', actionIds: [checkedAction], mode: 'wait', onFailure: 'refuse',
                                ...(subject ? { subject } : {}) };
                            const content = createAccountScopedCryptoMaterialSnapshotV1({
                                accountEncryptionMode: 'e2ee', material: encryption, dataKeyPublicKey: encryption.publicKey,
                            }).material;
                            const definitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: 'e2ee', material: content, writePolicy, randomBytes: tweetnacl.randomBytes,
                                binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: 'action' }, definition,
                            });
                            return db.automation.create({ data: {
                                id: automationId, accountId, name: 'Private Before check', enabled: true, templateVersion: 1,
                                templateCiphertext: 'opaque workflow',
                                triggers: { create: { id: triggerId, kind: 'action', enabled: true, actionIdsJson: JSON.stringify(definition.actionIds),
                                    phase: definition.phase, mode: definition.mode, onFailure: definition.onFailure,
                                    definitionEnvelope: JSON.stringify(definitionEnvelope),
                                    ...(subject ? { subjectKind: subject.kind, subjectKey: automationSubjectKeyV1(subject) } : {}) } },
                            } });
                        };
                        if (workflowsEnabled) {
                            await addPrivateCheck(server.accountId, actionId);
                            await addPrivateCheck(guest.id, replyAction);
                            await addPrivateCheck(guest.id, actionId, wrongSession);
                        } else {
                            await addPrivateCheck(guest.id, actionId, sharedSession);
                        }
                        const ask = await prepare(actionId, token, {
                            ...envelope(sharedSession, 'protected-ask').input, reply: 'wait', timeoutSeconds: 1,
                        }, 'exact');
                        if (workflowsEnabled) {
                            const path = AUTOMATION_SESSION_SEND_SELECTION_HTTP_PATH_V1;
                            const authorization = ask.body.executionAuthorization;
                            const signedSelection = (machine: typeof shared, target: typeof ask.binding.target) => {
                                const headers = createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: actionId, target,
                                    method: 'GET', path, installationId: machine.installationId, privateKey: machine.keys.secretKey });
                                return fetch(server.baseUrl + path, { headers: Object.entries(headers) });
                            };
                            const ordinary = await fetch(server.baseUrl + path, { headers: { authorization: `Bearer ${credentials.token}` } });
                            expect(ordinary.status).toBe(403);
                            const differentAccountInstallation = await signedSelection(own, ask.binding.target);
                            expect(differentAccountInstallation.status).toBeGreaterThanOrEqual(400);
                            const differentSession = await signedSelection(shared, { kind: 'session', sessionId: wrongSession });
                            expect(differentSession.status).toBeGreaterThanOrEqual(400);
                            const selection = await signedSelection(shared, ask.binding.target);
                            expect(selection.status).toBe(200);
                            expect(AutomationSessionSendSelectionV1Schema.parse(await selection.json()))
                                .toEqual({ status: 'ready' });
                        }
                        replyTurns.set('protected-ask', { status: 'completed', text: 'Moved your work forward' });
                        const asked = await execute(ask);
                        await Promise.all(turnsSettling);
                        expect(accepted, 'active Ask reached its selected publisher: ' + JSON.stringify(asked))
                            .toEqual(['protected-ask']);
                        // Home holds the token's reply read until the turn's reply custody settles; the daemon
                        // opens the stored E2EE answer with the Session key the token sealed to it.
                        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { status: 'replied', localId: 'protected-ask',
                            outcome: { kind: 'answer', text: 'Moved your work forward' } } });
                        replyTurns.set('stopped-ask', { status: 'cancelled' });
                        const stopped = await execute(await prepare(actionId, token, {
                            ...envelope(sharedSession, 'stopped-ask').input, reply: 'wait' }, 'exact'));
                        await Promise.all(turnsSettling);
                        expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true,
                            result: { status: 'replied', localId: 'stopped-ask', outcome: { kind: 'cancelled' } } });
                        accepted.splice(accepted.indexOf('stopped-ask'), 1);
                        // The SDK's `reply` support discovery runs action.spec.get on the same Session target first.
                        const tokenSdk = connect({ endpoint: server.baseUrl, token: await protectedCredential() });
                        try {
                            replyTurns.set('sdk-protected-ask', { status: 'completed', text: 'Reached the SDK requester' });
                            const sdkAsked = await tokenSdk.actions.execute(actionId, {
                                ...envelope(sharedSession, 'sdk-protected-ask').input, reply: 'wait',
                            }, { target: ask.binding.target }).then(result => result, (error: unknown) => error);
                            await Promise.all(turnsSettling);
                            expect(accepted, 'SDK Ask passed discovery: ' + String(sdkAsked)).toEqual(['protected-ask', 'sdk-protected-ask']);
                            // The SDK caller receives the protected answer, not only an admitted input.
                            expect(sdkAsked, String(sdkAsked)).toMatchObject({ status: 'replied', localId: 'sdk-protected-ask',
                                outcome: { kind: 'answer', text: 'Reached the SDK requester' } });
                            await expect(tokenSdk.actions.execute('action.spec.get', { id: SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1 },
                                { target: ask.binding.target })).rejects.toMatchObject({ code: 'requester_account_context_unavailable' });
                        } finally {
                            await tokenSdk.close();
                        }
                        replyTurns.set('cli-protected-ask', { status: 'completed', text: 'Reached the CLI requester' });
                        // `happier actions invoke` with HAPPIER_TOKEN: the CLI's own credential reader
                        // keeps the compound credential for the in-process SDK and hands readers the bearer.
                        const cliAsked = await withCliApiToken(await protectedCredential(), async () => {
                            const credentials = await readStoredCredentials();
                            if (!credentials) throw new Error('The CLI did not read its API token');
                            const tokenCli = createCliActionExecutorFromCredentials({ credentials,
                                serverId: server.homeId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl });
                            return await tokenCli.execute(actionId, {
                                ...envelope(sharedSession, 'cli-protected-ask').input, reply: 'wait',
                            }, { surface: 'cli' });
                        });
                        await Promise.all(turnsSettling);
                        expect(cliAsked, JSON.stringify(cliAsked)).toMatchObject({ ok: true, result: { status: 'replied',
                            localId: 'cli-protected-ask', outcome: { kind: 'answer', text: 'Reached the CLI requester' } } });
                        expect(accepted, 'CLI Ask passed discovery: ' + JSON.stringify(cliAsked))
                            .toEqual(['protected-ask', 'sdk-protected-ask', 'cli-protected-ask']);
                        if (scoped) {
                            // Once this Session stops, the Machine keeps nobody to run it for, and says so with its own reason.
                            const running = [...trackedSessions];
                            trackedSessions.clear();
                            const refusal = { code: 'requester_account_material_unavailable',
                                failureCause: { phase: 'execution_authorization', nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } };
                            const stoppedSdk = connect({ endpoint: server.baseUrl, token: await protectedCredential() });
                            try {
                                await expect(stoppedSdk.actions.execute(actionId, {
                                    ...envelope(sharedSession, 'sdk-stopped-session').input, reply: 'wait',
                                }, { target: ask.binding.target })).rejects.toMatchObject({ ...refusal, message: SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 });
                            } finally {
                                await stoppedSdk.close();
                            }
                            const cliStopped = await withCliApiToken(await protectedCredential(), async () => {
                                const credentials = await readStoredCredentials();
                                if (!credentials) throw new Error('The CLI did not read its API token');
                                return await createCliActionExecutorFromCredentials({ credentials,
                                    serverId: server.homeId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl,
                                }).execute(actionId, { ...envelope(sharedSession, 'cli-stopped-session').input, reply: 'wait' }, { surface: 'cli' });
                            });
                            expect(cliStopped, JSON.stringify(cliStopped)).toMatchObject({ ok: false,
                                errorCode: refusal.code, failureCause: refusal.failureCause });
                            expect(accepted).toEqual(['protected-ask', 'sdk-protected-ask', 'cli-protected-ask']);
                            for (const [key, tracked] of running) trackedSessions.set(key, tracked);
                        }

                        if (workflowsEnabled) {
                            const check = await addPrivateCheck(guest.id, actionId, sharedSession);
                            const blockedLocalId = 'private-before-check-ask';
                            const blocked = await execute(await prepare(actionId, token, {
                                ...envelope(sharedSession, blockedLocalId).input, reply: 'wait', timeoutSeconds: 1,
                            }, 'exact'));
                            expect(blocked).toMatchObject({ ok: false, errorCode: 'client_required',
                                failureCause: { phase: 'action.automations.admission', nativeErrorReason: 'action_automation_private_content' } });
                            expect(accepted).toEqual(['protected-ask', 'sdk-protected-ask', 'cli-protected-ask']);
                            expect(await db.sessionPendingMessage.count({ where: { sessionId: sharedSession, localId: blockedLocalId } })).toBe(0);
                            expect(await db.sessionMessage.count({ where: { sessionId: sharedSession, localId: blockedLocalId } })).toBe(0);
                            expect(await db.automationRun.count({ where: { automationId: check.id } })).toBe(0);
                        }

                        const moved = await prepare(replyAction, replyToken, input, 'exact');
                        moved.body.executionAuthorization = { ...moved.body.executionAuthorization,
                            invocationTransportKey: read.body.executionAuthorization.invocationTransportKey };
                        const movedResult = await post(moved.path, moved.token, moved.body);
                        expect(await movedResult.json()).toMatchObject({ code: 'invalid_encrypted_envelope' });
                        const next = await prepare(replyAction, replyToken, input, 'exact');
                        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, access)))
                            .toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
                        expect.soft(await readCliStatus()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
                        const withdrawn = await post(next.path, next.token, next.body);
                        expect(withdrawn.status).toBeGreaterThanOrEqual(400);
                        expect(accepted).toEqual(['protected-ask', 'sdk-protected-ask', 'cli-protected-ask']);
                    });
                    return;
                }
                // First of all sends, as after a restart: nothing on this computer has read the guest's Automations yet.
                const sharedResult = await send(token.token, sharedSession, 'shared');
                const beforeCheck = await db.automation.create({ data: {
                    accountId: guest.id, name: 'Before check', enabled: true, templateVersion: 1, templateCiphertext: 'plain workflow',
                    triggers: { create: { kind: 'action', enabled: true, actionIdsJson: JSON.stringify([actionId]),
                        phase: 'before', mode: 'wait', onFailure: 'refuse', definitionEnvelope: JSON.stringify({ t: 'plain', v: {
                            kind: 'action', phase: 'before', actionIds: [actionId], mode: 'wait', onFailure: 'refuse' } }) } },
                } });
                const checkedResult = await send(token.token, sharedSession, 'needs-check');
                expect.soft(checkedResult.body, JSON.stringify(checkedResult)).toMatchObject({ execution: { ok: false,
                    errorCode: 'client_required', error: expect.stringContaining('from your own device'), effectAttempted: false } });
                await db.automation.delete({ where: { id: beforeCheck.id } });
                const ownResult = await send(token.token, ownSession, 'own');
                const expected = { ok: true, result: { status: 'accepted' } };
                expect.soft(ownResult.body, JSON.stringify(ownResult)).toMatchObject({ execution: expected });
                expect.soft(sharedResult.body, JSON.stringify(sharedResult)).toMatchObject({ execution: expected });

                for (const [sessionId, localId] of [[ownSession, 'own-mcp'], [sharedSession, 'shared-mcp']] as const) {
                    const response = await runWithServerHttpBaseUrl(server.baseUrl, () => fetch(server.baseUrl + '/mcp', {
                        method: 'POST', headers: { authorization: 'Bearer ' + token.token, 'content-type': 'application/json',
                            accept: 'application/json, text/event-stream', 'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_11_25 },
                        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                            name: 'action_execute', arguments: { actionId, input: envelope(sessionId, localId).input },
                        } }),
                    }));
                    expect(response.status).toBe(200);
                    const raw = await response.text();
                    const data = response.headers.get('content-type')?.startsWith('text/event-stream')
                        ? raw.split(/\r?\n/u).find(line => line.startsWith('data: '))?.slice(6) : raw;
                    const message = JSON.parse(data ?? 'null');
                    expect.soft(message).toMatchObject({ result: { content: [{ type: 'text', text: expect.any(String) }] } });
                    const reply = JSON.parse(message?.result?.content?.[0]?.text ?? 'null');
                    expect.soft(reply).toMatchObject({ status: 'accepted' });
                }

                // The SDK's `reply` support discovery runs action.spec.get on the same Session target first.
                const plainSdk = connect({ endpoint: server.baseUrl, token: token.token });
                const describeSdk = connect({ endpoint: server.baseUrl, token: noSend.token });
                try {
                    const sharedTarget = { kind: 'session' as const, sessionId: sharedSession };
                    // The fixture answers as the Session's running Agent: its publisher registration (the live
                    // daemon's path) keeps the Session active, so the input is delivered without a resume.
                    const runningAgent = { data: {} };
                    expect(await sessionPublisherPresence.registerPublisher({ socket: runningAgent,
                        binding: { accountId: guest.id, machineId: shared.id, sessionId: sharedSession },
                        completeActivitySnapshot: { state: 'active', activeCount: 1 },
                    })).toMatchObject({ status: 'registered' });
                    replyTurns.set('shared-sdk', { status: 'completed', text: 'Moved your plain work forward' });
                    const sdkAsked = await runWithServerHttpBaseUrl(server.baseUrl, () => plainSdk.actions.execute(actionId, {
                        ...envelope(sharedSession, 'shared-sdk').input, reply: 'wait',
                    }, { target: sharedTarget })).then(result => result, (error: unknown) => error);
                    await Promise.all(turnsSettling);
                    expect(accepted, 'SDK Ask passed discovery: ' + String(sdkAsked)).toContain('shared-sdk');
                    // Home holds the plain token's reply read until the turn's reply custody settles.
                    expect(sdkAsked, String(sdkAsked)).toMatchObject({ status: 'replied', localId: 'shared-sdk',
                        outcome: { kind: 'answer', text: 'Moved your plain work forward' } });
                    await expect(runWithServerHttpBaseUrl(server.baseUrl, () => describeSdk.actions.execute('action.spec.get',
                        { id: SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1 }, { target: sharedTarget })))
                        .rejects.toMatchObject({ code: 'requester_account_context_unavailable' });
                    expect(await sessionPublisherPresence.closePublisher({ socket: runningAgent })).toMatchObject({ status: 'closed' });
                } finally {
                    await plainSdk.close();
                    await describeSdk.close();
                }

                const replyAction = SESSION_INPUT_RESULT_GET_ACTION_ID_V1;
                const replyToken = await mintToken(guest.id, [ownSession, sharedSession], replyAction);
                for (const [sessionId, machineId] of [[ownSession, own.id], [sharedSession, shared.id]] as const) {
                    const publisher = { data: {} };
                    expect(await sessionPublisherPresence.registerPublisher({ socket: publisher,
                        binding: { accountId: guest.id, machineId, sessionId },
                        completeActivitySnapshot: { state: 'active', activeCount: 1 },
                    })).toMatchObject({ status: 'registered' });
                    publisherSockets.set(getAccountSessionSocketRoom(guest.id, sessionId), publisher);
                    const localId = sessionId === ownSession ? 'own-ask' : 'shared-ask';
                    const progress = await inTx(tx => createSessionInputReplyProgressInTx(tx, {
                        accountId: guest.id, requestSessionId: sessionId, reply: { mode: 'wait' },
                    }));
                    if (!progress) throw new Error('Missing fixture reply admission');
                    await db.sessionMessage.create({ data: {
                        sessionId, localId, seq: 1, messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep my work moving' } } },
                        replyProgress: progress, replyDisposition: progress.disposition,
                    } });
                    const request = { v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId },
                        input: { sessionId, localId, projection: 'reply' } };
                    const response = await runWithServerHttpBaseUrl(server.baseUrl, () =>
                        post('/v1/actions/' + replyAction, replyToken.token, request));
                    const result = await response.json();
                    expect.soft(result, JSON.stringify(result)).toMatchObject({ execution: { ok: true,
                        result: { ok: true, sessionId, localId, reply: { status: 'available', progress } } } });
                }

                const wrongOriginal = { v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId: sharedSession },
                    input: { sessionId: sharedSession, localId: 'own-ask', projection: 'reply' } };
                const wrongOriginalResponse = await runWithServerHttpBaseUrl(server.baseUrl, () =>
                    post('/v1/actions/' + replyAction, replyToken.token, wrongOriginal));
                expect.soft(await wrongOriginalResponse.json()).toMatchObject({ execution: { ok: true,
                    result: { ok: true, sessionId: sharedSession, localId: 'own-ask', reply: { status: 'unavailable' } } } });

                const ownReplyToken = await mintToken(guest.id, [ownSession], replyAction);
                const outOfGrantReply = { v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId: sharedSession },
                    input: { sessionId: sharedSession, localId: 'shared-ask', projection: 'reply' } };
                const deniedRead = await runWithServerHttpBaseUrl(server.baseUrl, () =>
                    post('/v1/actions/' + replyAction, ownReplyToken.token, outOfGrantReply));
                const deniedResult = await deniedRead.json();
                expect.soft(deniedRead.status, JSON.stringify(deniedResult)).toBe(403);
                expect.soft(deniedResult).toMatchObject({ error: 'credential_scope_denied', requestId: outOfGrantReply.requestId,
                    diagnostic: { admissionStage: 'execution_authorization', grantReason: 'target_not_granted' } });

                const readAction = async (id: typeof SESSION_STATUS_GET_ACTION_ID_V1 | typeof SESSION_TRANSCRIPT_GET_ACTION_ID_V1,
                    bearer: string, sessionId: string) => {
                    const response = await post('/v1/actions/' + id, bearer, { v: 1, requestId: randomUUID(),
                        target: { kind: 'session', sessionId }, input: { sessionId } });
                    return { status: response.status, body: await response.json() };
                };
                // These are the Home reads the signed-in guest's CLI uses.
                const ownSessionUrl = server.baseUrl + '/v2/sessions/' + sharedSession;
                const ownMessagesUrl = server.baseUrl + '/v1/sessions/' + sharedSession + '/messages';
                const signInHeaders = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${credentials.token}` };
                for (const url of [ownSessionUrl, ownMessagesUrl]) {
                    const response = await fetch(url, { headers: signInHeaders });
                    expect(response.status, `${url}: ${await response.text()}`).toBe(200);
                }

                const statusToken = await mintToken(guest.id, [sharedSession], SESSION_STATUS_GET_ACTION_ID_V1);
                const transcriptToken = await mintToken(guest.id, [sharedSession], SESSION_TRANSCRIPT_GET_ACTION_ID_V1);
                const reads = [
                    { id: SESSION_STATUS_GET_ACTION_ID_V1, bearer: statusToken.token, otherBearer: transcriptToken.token,
                        result: { ok: true, session: { id: sharedSession } } },
                    { id: SESSION_TRANSCRIPT_GET_ACTION_ID_V1, bearer: transcriptToken.token, otherBearer: statusToken.token,
                        result: { ok: true, sessionId: sharedSession,
                            items: expect.arrayContaining([expect.objectContaining({ text: 'Keep my work moving' })]) } },
                ] as const;
                for (const { id, bearer, otherBearer, result } of reads) {
                    const ownRead = await readAction(id, bearer, sharedSession);
                    expect.soft(ownRead.body, `${id}: ${JSON.stringify(ownRead)}`).toMatchObject({ execution: { ok: true, result } });
                    const wrongTarget = await readAction(id, bearer, wrongSession);
                    expect.soft(wrongTarget.status === 403 && wrongTarget.body.error === 'credential_scope_denied'
                        || wrongTarget.body.execution?.errorCode === 'target_unavailable', JSON.stringify(wrongTarget)).toBe(true);
                    expect.soft(await readAction(id, otherBearer, sharedSession)).toMatchObject({ status: 403, body: { error: 'credential_scope_denied' } });
                }

                await inTx(tx => removeMachineAccessGrantInTx(tx, access));
                for (const { id, bearer } of reads) {
                    const afterWithdrawal = await readAction(id, bearer, sharedSession);
                    expect.soft(afterWithdrawal, `${id} after withdrawal`).toMatchObject({ body: { execution: { ok: false, errorCode: 'target_unavailable' } } });
                }
                const withdrawn = await send(token.token, sharedSession, 'withdrawn');
                expect(withdrawn.status >= 400 || withdrawn.body.execution?.ok === false).toBe(true);
                expect(accepted).toEqual(['shared', 'own', 'own-mcp', 'shared-mcp', 'shared-sdk']);
            } finally { await bootstrap?.cleanupOnFailure(); }
        });
    } finally { await server.close(); }
}, 300_000);
