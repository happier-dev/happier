import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentSessionRuntimeEventV1Schema, deriveAccountMachineKeyFromRecoverySecret, renderSessionInputContextPromptV1, type AgentSessionRuntimeEvent } from '@happier-dev/protocol';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { createModelIntentMetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { decodeBase64 } from 'privacy-kit';
import Fastify from 'fastify';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';

import { auth } from '@/app/auth/auth';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { registerSessionTurnMutationRoute } from '@/app/api/routes/session/registerSessionTurnMutationRoute';
import { registerSessionFollowRoutes } from '@/app/api/routes/session/registerSessionFollowRoutes';
import { registerSessionFollowSourceRoutes } from '@/app/api/routes/session/registerSessionFollowSourceRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { startSocket } from '@/app/api/socket';
import { db } from '@/storage/db';
import { logger as homeLogger } from '@/utils/logging/log';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { blockPendingDelivery, deletePendingMessage, enqueuePendingMessage, enqueuePendingMessageByAuthenticatedMachine, markPendingDeliveryHandled } from './pendingMessageService';
import { createPublicAcpSession } from '../../../../../cli/src/agent/acp/runtime/publicSession/createPublicAcpSession';
import { createNativeAgentSessionPublications } from '../../../../../cli/src/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createSessionTurnLifecycle } from '../../../../../cli/src/agent/runtime/session/turn/lifecycle';
import { createNativeAgentSessionOperations } from '../../../../../cli/src/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createPluginSessionMediaHostAdapter } from '../../../../../cli/src/agent/runtime/registry/engineRegistry/nativeAgentSessionMedia';
import { bindSessionProviderInputOutcome, createSessionProviderInputOutcomeNormalizer, createSessionProviderInputOutcomeBinding } from '@happier-dev/agent-session-host/providerInputOutcome';
import { ApiSessionClient } from '../../../../../cli/src/api/session/sessionClient';
import { createSessionModelTransitionCoordinator } from '../../../../../cli/src/providers/sessions/sessionModelTransitionCoordinator';
import { createSessionSocketTransport } from '../../../../../cli/src/api/session/connection/createSessionSocketTransport';
import { createInitialHostRuntimeActivityMutation } from '../../../../../cli/src/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';
import { encodeBase64, encrypt } from '../../../../../cli/src/api/encryption';
import { buildImmutableSessionInputEqualityEnvelopeV1 } from '../../../../../cli/src/session/services/sessionInputEqualityEnvelope';
import { deriveSessionInputEqualityTagV1 } from '../../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import type { AgentSessionRuntimeContext, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { writeAcpTestAgentScript } from '../../../../../cli/src/agent/acp/testkit/subprocessHarness';
import { waitForCondition } from '../../../../../cli/src/testkit/async/waitFor';
import { MessageQueue2 } from '../../../../../cli/src/agent/runtime/modeMessageQueue';
import { createSessionProviderInputConsumer } from '../../../../../cli/src/agent/runtime/session/input/sessionProviderInputConsumer';
import { createSessionProviderInputConsumerSessionAdapter, waitForNextPermissionModeMessage } from '../../../../../cli/src/agent/runtime/waitForNextPermissionModeMessage';
import { createWorkflowOriginContextInputPort } from '../../../../../cli/src/agent/runtime/session/contextOnly/workflowOriginInput';
import { publishSessionFollowWakeInvalidation } from '../../../../../cli/src/agent/runtime/session/follow/sessionFollowWakeSignal';
import { registerPermissionModeMessageQueueBinding } from '../../../../../cli/src/agent/runtime/permissions/bindModeQueue';
import { combinePermissionModeQueuedPrompts, isNextTurnContextQueuedPrompt, appendNextTurnContextToQueuedPrompt, readFollowWakeQueuePrefix,
    type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '../../../../../cli/src/agent/runtime/permissions/queuedPrompt';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputRequestV1Schema, withSessionInputRequestV1,
    SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionFollowInputV1Schema, deriveSessionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { createSessionFollowContextReconciler } from '../../../../../cli/src/agent/runtime/session/follow/sessionFollowContextReconciler';
import { createSessionFollowSourceHydrator } from '../../../../../cli/src/agent/runtime/session/follow/sessionFollowSourceHydrator';
import { createResourceDataKey } from '../../../../../cli/src/api/encryption/resourceDataKey';
import { writeSessionDataKeyEnvelopeInTx } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import { inTx } from '@/storage/inTx';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { hasCanonicalFollowProviderInputAcceptanceInTx } from '@/app/session/follow/providerInputAcceptance';
import { waitForSessionInputResult } from '../../../../../cli/src/session/services/sendSessionMessage';
import { blockPendingQueueV2Delivery } from '../../../../../cli/src/api/session/pendingQueueV2Transport';
import { sendFileReviewNoteToSession } from '../../../../../cli/src/session/services/sendFileReviewNote';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { prepareSessionInputForProviderDispatch } from '../../../../../cli/src/agent/runtime/turns/prepareSessionInputForProviderDispatch';

import { createPermissionModeQueueState } from '../../../../../cli/src/agent/runtime/createPermissionModeQueueState';
import { runPermissionModePromptLoop } from '../../../../../cli/src/agent/runtime/runPermissionModePromptLoop';
import { MessageBuffer } from '../../../../../cli/src/ui/ink/messageBuffer';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, encodeSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { persistSessionConnectedServiceBindings } from '../../../../../cli/src/daemon/connectedServices/sessionAuthSwitch/bindingPersistence';
import { createActionSettingsProvider } from '../../../../../cli/src/settings/actionsSettingsProvider';
import { HappierStructuredInputV1Schema } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { ACCEPTED_PENDING_SETTLEMENT_EVENT_V1 } from '@happier-dev/protocol/sessions/pending/acceptedPendingSettlementV1';

describe('consumed ACP input → host turn → Pending', () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;
    let origin: string;
    let stopSocket: () => Promise<void>;
    let unreadableMuteSessionId: string | undefined;
    const clients = new Set<ApiSessionClient>();
    const startHome = async (port = 0) => {
        app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.addHook('onRequest', async (request, reply) => {
            if (request.method === 'GET' && request.url === `/v2/sessions/${unreadableMuteSessionId}/delivery-mutes`) {
                await reply.code(503).send({ error: 'mute_state_unavailable' });
            }
        });
        enableSchemaValidation(app);
        enableErrorHandlers(app);
        enableAuthentication(app);
        registerAuthPingRoute(app);
        registerAccountEncryptionRoutes(app);
        registerAccountProfileRoute(app);
        registerSessionListingRoutes(app);
        registerSessionMessageRoutes(app);
        registerSessionTurnMutationRoute(app);
        registerSessionPatchRoute(app);
        registerSessionFollowRoutes(app);
        registerSessionFollowSourceRoutes(app);
        sessionPendingRoutes(app);
        featuresRoutes(app);
        stopSocket = startSocket(app);
        origin = await app.listen({ host: '127.0.0.1', port });
    };
    const stopHome = async () => { await stopSocket?.(); await app?.close(); };
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-consumed-input-', initAuth: true, initEncrypt: true });
        await startHome();
    }, 120_000);
    afterAll(async () => { await stopHome(); await harness?.close(); });
    afterEach(async () => {
        await Promise.all([...clients].map(client => client.close()));
        clients.clear();
        unreadableMuteSessionId = undefined;
        vi.unstubAllEnvs();
    });

    it.each(['same installation replacement', 'Home reload', 'overlapping sockets', 'a blocked first input'] as const)(
        'takes the queued input and its follower after %s', async lifecycle => {
            harness.resetEnv();
            await getOrCreateServerIdentityId();
            const secret = new Uint8Array(32).fill(7);
            const owner = await db.account.create({ data: createSignedAccountContentBinding(
                tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey) });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
                metadata: encodeBase64(encrypt(secret, 'legacy', {})),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1 } });
            const metadata = createTestMetadata({ path: harness.baseDir, machineId: machine.id, flavor: 'claude' });
            const credentials = { token, encryption: { type: 'legacy' as const, secret } };
            const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
            if (resource.mode !== 'e2ee') throw new Error('Expected encrypted fixture');
            const sessionKey = resource.dataKey;
            const session = await db.session.create({ data: { tag: randomUUID(), accountId: owner.id,
                metadata: encodeBase64(encrypt(sessionKey, 'dataKey', metadata)) } });
            expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, { sessionId: session.id,
                recipientAccountId: owner.id, encryptedDataKey: decodeBase64(resource.dataEncryptionKey),
                markRecipientChanged: false }))).toMatchObject({ ok: true });
            await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
            const createRunner = () => {
                let connection: ReturnType<typeof createSessionSocketTransport> | undefined;
                const client = new ApiSessionClient(token, { id: session.id, seq: 0, encryptionMode: 'e2ee', metadata,
                    encryptionKey: sessionKey, encryptionVariant: 'dataKey', metadataVersion: 0, agentState: null, agentStateVersion: 0 }, {
                    metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
                    localMachineId: machine.id,
                    initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                        sessionId: session.id, agentRuntimeApplicability: 'supported' })],
                    transport: { serverId: 'restart-home', serverUrl: origin, resolveToken: async () => token,
                        createSessionSocketTransport: binding => {
                            connection = createSessionSocketTransport({ ...binding, token, serverUrl: origin,
                                accessKeyBinding: 'preestablished' });
                            return connection;
                        } },
                });
                clients.add(client);
                return { client, get socket() {
                    if (!connection) throw new Error('Expected the runner transport to exist');
                    return connection.socket;
                } };
            };
            const claim = (runner: ReturnType<typeof createRunner>) => {
                const payload = { sid: session.id, deliveryState: 'provider', deliveryTiming: 'after_runtime_idle',
                    foregroundState: 'ready' } as const;
                return runner.socket.timeout(5_000).emitWithAck('pending-materialize-next', payload);
            };
            const register = async (runner: ReturnType<typeof createRunner>) => {
                expect(await runner.client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
                await runner.client.updateRuntimeActivityProjection({ runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 });
            };
            const original = createRunner();
            await register(original);
            const originalSocketId = original.socket.id;
            expect(await claim(original)).toMatchObject({ ok: true, didMaterialize: false });

            if (lifecycle === 'Home reload') {
                const port = Number(new URL(origin).port);
                await stopHome();
                await startHome(port);
            } else if (lifecycle !== 'overlapping sockets' && lifecycle !== 'a blocked first input') {
                await original.client.close();
                clients.delete(original.client);
            }
            const ids = ['first-in-gap', 'follower'];
            for (const localId of ids) {
                const response = await axios.post(`${origin}/v2/sessions/${session.id}/pending`, {
                    localId, targetMachineId: machine.id, messageRole: 'user',
                    requestedAction: { v: 1, kind: 'steer_if_active' }, resumeWhenAvailable: true,
                    content: { t: 'encrypted', c: encodeBase64(encrypt(sessionKey, 'dataKey',
                        { role: 'user', content: { type: 'text', text: localId } })) },
                }, { headers: { Authorization: `Bearer ${token}` } });
                expect(response.data).toMatchObject({ didWrite: true });
            }

            const runner = lifecycle === 'Home reload' ? original : createRunner();
            await register(runner);
            expect(runner.socket.id).not.toBe(originalSocketId);
            if (lifecycle === 'overlapping sockets') {
                expect(original.socket.connected).toBe(true);
                const homeLog = vi.spyOn(homeLogger, 'warn');
                try {
                    expect(await claim(original)).toEqual({ ok: false, error: 'forbidden' });
                    expect(homeLog).toHaveBeenCalledWith(expect.objectContaining({
                        event: 'pending-materialization-refused',
                        sessionId: session.id,
                        socketId: originalSocketId,
                        refusalCause: 'publisher_authority_not_current',
                    }), expect.any(String));
                } finally {
                    homeLog.mockRestore();
                }
            }
            if (lifecycle === 'a blocked first input') {
                const [first, second] = ids;
                expect(await claim(runner)).toMatchObject({ didMaterialize: true, message: { localId: first } });
                const pendingUrl = `${origin}/v2/sessions/${session.id}/pending`;
                const headers = { Authorization: `Bearer ${token}` };
                const block = await axios.post(`${pendingUrl}/${first}/delivery/block`,
                    { reason: 'delivery_outcome_uncertain' }, { headers });
                expect(block.data).toMatchObject({ pendingCount: 2, pendingBlockedCount: 1 });
                expect(await runner.socket.timeout(5_000).emitWithAck('pending-materialize-next', {
                    sid: session.id, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready',
                    foregroundState: 'active_steerable',
                })).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_predecessor' });
                const dismissal = await axios.post(`${pendingUrl}/${first}/delivery/dismiss`, {}, { headers });
                expect(dismissal.data).toMatchObject({ pendingCount: 1, pendingBlockedCount: 0 });
                expect(await claim(runner)).toMatchObject({ didMaterialize: true, message: { localId: second } });
                return;
            }
            for (const localId of ids) {
                expect(await claim(runner)).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
                expect(await runner.socket.timeout(5_000).emitWithAck(ACCEPTED_PENDING_SETTLEMENT_EVENT_V1,
                    { v: 1, sessionId: session.id, localId })).toMatchObject({ ok: true, didResolve: true });
            }
            expect(await claim(runner)).toMatchObject({ ok: true, didMaterialize: false });
            expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, select: { localId: true }, orderBy: { seq: 'asc' } }))
                .toEqual(ids.map(localId => ({ localId })));
        }, 35_000,
    );

    it.each([
        { agentId: 'claude', kind: 'held message' },
        { agentId: 'claude', kind: 'continuation' },
        { agentId: 'claude', kind: 'account switched' },
        { agentId: 'claude', kind: 'ordered recovery' },
        { agentId: 'codex', kind: 'ordered recovery' },
        { agentId: 'codex', kind: 'ordinary steering' },
    ] as const)('$agentId handles Pending input at the Home ($kind)', async ({ agentId, kind }) => {
        const orderedRecovery = kind === 'ordered recovery';
        const ordinarySteering = kind === 'ordinary steering';
        const steeringCase = orderedRecovery || ordinarySteering;
        harness.resetEnv();
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        await runWithServerHttpBaseUrl(origin, async () => {
            const machineId = randomUUID();
            const metadata = createTestMetadata({ path: harness.baseDir, flavor: agentId, machineId });
            const projected = createSessionOwnerMetadataV1({ metadata });
            if (!projected.ok) throw new Error('Expected owner Session metadata');
            const ownerMetadataEnvelope = createPlainSessionOwnerMetadataEnvelopeV1(projected.ownerMetadata);
            const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const credentials = { token };
            const session = await db.session.create({ data: { tag: randomUUID(), accountId: owner.id, encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: JSON.stringify(sharedMetadata), seq: 1,
                ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(ownerMetadataEnvelope) } });
            await db.sessionMessage.create({ data: { sessionId: session.id, localId: randomUUID(), seq: 1, messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'The work that meets the limit' } } },
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: owner.id, sessionRelationship: 'owner' } } });
            const machine = await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: '{}' } });
            await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
            const client = new ApiSessionClient(token, {
                id: session.id, seq: 1, encryptionMode: 'plain', metadata, metadataVersion: 0, metadataLayoutVersion: 1,
                ownerMetadataEnvelope, agentState: null, agentStateVersion: 0,
            }, {
                metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
                localMachineId: machine.id,
                actionsSettingsProvider: createActionSettingsProvider({ getAccountSettings: () => accountSettingsParse({
                    usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }) }),
                initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                    sessionId: session.id, agentRuntimeApplicability: 'supported',
                })],
                transport: { serverId: 'usage-limit-home', serverUrl: origin, resolveToken: async () => token,
                    createSessionSocketTransport: binding => createSessionSocketTransport({ ...binding, token, serverUrl: origin,
                        accessKeyBinding: 'preestablished' }) },
            });
            clients.add(client);
            const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
                mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
            const claim = vi.spyOn(client, 'materializeNextPendingMessageSafely');
            const consumer = createSessionProviderInputConsumer({ messageQueue: queue,
                session: createSessionProviderInputConsumerSessionAdapter(client), pendingQueueDeliveryTiming: 'after_foreground_ready' });
            const acceptance = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
            expect(await client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
            await client.updateRuntimeActivityProjection({ runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 });

            const readWait = () => db.sessionUsageLimitWait.findUnique({ where: { sessionId: session.id }, select: { armed: true } });
            const occurredAt = Date.now();
            const resetAtMs = occurredAt + (kind === 'account switched' ? 3_600_000 : 4_000);
            if (!ordinarySteering) {
                // The Agent's turn ends on its limit; the runner's own Auto Wait saves the wait.
                const failedTurn = { v: 1 as const, sessionId: session.id, turnId: randomUUID(), agentId };
                await client.enqueueSessionTurnMutation({ ...failedTurn, action: 'begin', mutationId: randomUUID(), observedAt: occurredAt - 1,
                    transcriptAnchors: { startUserMessageSeq: 1 } });
                await client.enqueueSessionTurnMutation({ ...failedTurn, action: 'fail', mutationId: randomUUID(), observedAt: occurredAt,
                    issue: { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt, agentId,
                        usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } } });
                await waitForCondition(async () => (await readWait())?.armed === true, { timeoutMs: 3_000, intervalMs: 10, label: 'wait saved at the Home' });
            }

            const enqueue = async (label: string, action: 'enqueue' | 'steer_if_active' | 'steer_now', authorToken = token) => {
                const localId = label + '-' + randomUUID();
                expect((await axios.post(origin + '/v2/sessions/' + session.id + '/pending', {
                    localId, messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: label } } },
                    requestedAction: { v: 1, kind: action },
                }, { headers: { Authorization: 'Bearer ' + authorToken } })).data).toMatchObject({ didWrite: true });
                return localId;
            };
            const held: string[] = [];
            if (orderedRecovery) {
                const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
                await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
                    accountId: editor.id, accessLevel: 'edit', canApprovePermissions: false } });
                const editorToken = await auth.createToken(editor.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                held.push(await enqueue('First held', 'enqueue'), await enqueue('Second held', 'enqueue', editorToken),
                    await enqueue('Third held', 'enqueue'));
            } else if (kind === 'held message' || kind === 'account switched' || ordinarySteering) {
                held.push(await enqueue('First input', 'steer_if_active'));
            }

            const received: { atMs: number; kind: 'newTurn' | 'steer'; localIds: readonly string[] }[] = [];
            const turns = orderedRecovery ? 6 : ordinarySteering ? 4 : kind === 'held message' ? 2 : 1;
            let finishAnswer: (() => void) | undefined;
            const stop = new AbortController();
            const publications = steeringCase ? createNativeAgentSessionPublications({ agentId, session: client, signal: stop.signal,
                isCurrent: () => !stop.signal.aborted, supportsInFlightSteer: true }) : undefined;
            let emitNative: ((event: AgentSessionRuntimeEvent) => void) | undefined;
            let sequence = 0;
            const runtime = createNativeAgentSessionOperations({
                ...(steeringCase ? { inFlightSteerSupported: true } : {}),
                send: async request => {
                    const { delivery } = request;
                    if (delivery.kind !== 'newTurn' && delivery.kind !== 'steer') throw new Error('Expected foreground input');
                    received.push({ atMs: Date.now(), kind: delivery.kind, localIds: request.inputIds });
                    const envelope = () => ({ sessionId: session.id, sequence: ++sequence, emittedAtMs: Date.now() });
                    emitNative?.({ ...envelope(), kind: 'input-accepted', inputIds: request.inputIds, delivery });
                    if (delivery.kind === 'newTurn') {
                        emitNative?.({ ...envelope(), kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
                        const complete = () => emitNative?.({ ...envelope(), kind: 'turn-complete', turnId: delivery.turnId });
                        if (steeringCase && request.inputIds.includes(held[0]!)) finishAnswer = complete;
                        else complete();
                    }
                    return { status: 'admitted' };
                },
                watch: handler => { emitNative = handler; return { dispose() { emitNative = undefined; } }; },
                dispose: async () => {},
            }, session.id, undefined, undefined, undefined, undefined, undefined, {
                context: { signal: stop.signal } as AgentSessionRuntimeContext,
                cwd: harness.baseDir, connectedAccounts: [], capabilities: { open: ['create'], delivery: steeringCase ? ['newTurn', 'steer'] : ['newTurn'], cancel: false },
                cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
            }, publications);
            const turn = createSessionTurnLifecycle({ agentId, onAcceptedTurnLifecycle: async () => {}, session: client });
            const unsubscribe = runtime.subscribeRuntimeEvents(event => turn.observeRuntimeEvent(AgentSessionRuntimeEventV1Schema.parse(event)));
            registerPermissionModeMessageQueueBinding({ session: client, queue,
                getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {},
                ...(steeringCase ? { inFlightSteer: {
                    readActivePermissionMode: () => 'default',
                    isTurnInFlight: () => runtime.isTurnInFlight?.() === true,
                    supportsInFlightSteer: () => runtime.supportsInFlightSteer?.() === true,
                    canSteerPrompt: message => runtime.canSteerPrompt?.(message) === true,
                    isProviderInputAdmitted: () => consumer.readProviderInputAdmission().kind === 'admitted',
                    runProviderInputDispatch: consumer.runProviderInputDispatch,
                    registerProviderAcceptedEffect: acceptance.registerProviderAcceptedEffect,
                    steerText: async (text, options) => {
                        client.markPendingProviderInputDispatched([...(options?.localIds ?? [])]);
                        await runtime.steerInFlightTurn(text, options);
                    },
                } } : {}),
            });
            const unbind = bindSessionProviderInputOutcome({ runtime, observe: acceptance.observeProviderInputOutcome,
                wakePendingMaterialization: () => client.wakePendingMaterialization() });
            const loop = runPermissionModePromptLoop({
                providerName: 'Fixture', agentMessageType: agentId, explicitPermissionMode: undefined,
                session: client, runtime, messageQueue: queue, inputConsumer: consumer,
                permissionHandler: { setPermissionMode() {}, reset() {} },
                createOverrideSynchronizer: () => ({ syncFromMetadata() {}, async flushPendingAfterStart() {} }),
                messageBuffer: new MessageBuffer(), shouldExit: () => stop.signal.aborted, getAbortSignal: () => stop.signal,
                keepAlive() {}, setThinking() {}, sendReady: () => { if (received.length >= turns) stop.abort(); },
                currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {},
                formatPromptErrorMessage: String, registerProviderAcceptedEffect: acceptance.registerProviderAcceptedEffect,
            });
            try {
                if (kind === 'account switched') {
                    await new Promise(resolve => setTimeout(resolve, 1_000));
                    expect(received).toEqual([]);
                    // The daemon writes this, so the runner learns from the Home that nothing holds the message any more.
                    await persistSessionConnectedServiceBindings({ token, credentials: { token, encryption: null }, sessionId: session.id,
                        normalizedBindings: { v: 2, bindingsByServiceId: { 'happier.agent.claude/claude-subscription': {
                            source: 'connected', selection: 'profile', profileId: 'other' } } } });
                }
                let later: string[] = [];
                if (steeringCase) {
                    await waitForCondition(() => Promise.resolve(finishAnswer !== undefined),
                        { timeoutMs: 15_000, intervalMs: 20, label: 'the first answer has started' });
                    await waitForCondition(() => Promise.resolve(runtime.canSteerPrompt?.() === true
                        && client.getAgentStateSnapshot()?.capabilities?.inFlightSteerAvailable === true),
                        { timeoutMs: 5_000, intervalMs: 10, label: 'native turn accepts steer input' });
                    if (orderedRecovery) {
                        await waitForCondition(async () => (await db.sessionPendingMessage.count({
                            where: { sessionId: session.id, localId: held[0], deliveryState: 'delivering' },
                        })) === 0, { timeoutMs: 5_000, intervalMs: 10, label: 'the first held input has settled while its answer remains active' });
                        const fourth = await enqueue('Typed during the first held answer', 'steer_if_active');
                        await consumer.drainPending({ reason: 'active-turn' });
                        expect(await db.sessionPendingMessage.findFirst({
                            where: { sessionId: session.id, localId: fourth },
                            select: { deliveryState: true, providerAction: true },
                        })).toEqual({ deliveryState: null, providerAction: null });
                        const chosen = await enqueue('Chosen to steer now', 'steer_now');
                        later = [chosen, fourth];
                        await waitForCondition(() => Promise.resolve(received.some(input => input.localIds.includes(chosen))),
                            { timeoutMs: 5_000, intervalMs: 10, label: 'explicit steer arrives while the first answer is active' });
                    } else {
                        for (const label of ['First steer', 'Second steer', 'Third steer']) {
                            later.push(await enqueue(label, 'steer_if_active'));
                        }
                        await waitForCondition(() => Promise.resolve(received.length === turns),
                            { timeoutMs: 5_000, intervalMs: 10, label: 'all ordinary inputs steer one active answer' });
                    }
                    finishAnswer!();
                }
                await waitForCondition(() => Promise.resolve(received.length >= turns),
                    { timeoutMs: 15_000, intervalMs: 20, label: 'the Agent receives input after the reset' });
                await loop;
                await client.flush();
                await turn.drainAcceptedLifecycle();
                expect(received).toHaveLength(turns);
                if (!ordinarySteering && kind !== 'account switched') expect(received[0]!.atMs).toBeGreaterThanOrEqual(resetAtMs);
                if (orderedRecovery) {
                    const [chosen, fourth] = later;
                    expect(received.map(input => [input.kind, ...input.localIds])).toEqual([
                        ['newTurn', expect.stringMatching(/^connected-service-continuation:/)],
                        ['newTurn', held[0]], ['steer', chosen], ['newTurn', held[1]], ['newTurn', held[2]], ['newTurn', fourth],
                    ]);
                    const replies = await Promise.all(claim.mock.results.map(result => result.value));
                    expect(replies).toContainEqual(expect.objectContaining({ type: 'materialized', localId: fourth }));
                } else if (ordinarySteering) {
                    expect(received.map(input => [input.kind, ...input.localIds])).toEqual([
                        ['newTurn', held[0]], ...later.map(localId => ['steer', localId]),
                    ]);
                } else if (held.length > 0) {
                    expect(received.at(-1)!.localIds).toEqual(held);
                }
                if (!ordinarySteering && kind !== 'account switched') expect(received[0]!.localIds).toEqual([
                    expect.stringMatching(/^connected-service-continuation:/),
                ]);
                if (!ordinarySteering) await waitForCondition(async () => (await readWait())?.armed === false,
                    { timeoutMs: 3_000, intervalMs: 10, label: 'wait ended' });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
                expect(await db.sessionMessage.count({ where: { sessionId: session.id, messageRole: 'user' } })).toBe(turns + 1);
            } finally {
                finishAnswer?.();
                stop.abort();
                await loop.catch(() => undefined);
                unsubscribe();
                unbind();
                await runtime.resetOrDisposeRuntime();
                publications?.dispose();
            }
        });
    }, 40_000);

    it.each([
        { scenario: 'team', title: 'observes a committed input refusal through real HTTP and advances the next ordinary input' },
        { scenario: 'attachment', title: 'observes a committed attachment refusal and advances the next ordinary input' },
    ] as const)('$title', async ({ scenario }) => {
        harness.resetEnv();
        const authentication = createPresentUserSessionAccessAuthentication();
        const accountSecret = new Uint8Array(32).fill(7);
        const metadata = createTestMetadata({ path: harness.baseDir });
        const owner = await db.account.create({ data: createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(accountSecret)).publicKey) });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const credentials = { token, encryption: { type: 'legacy' as const, secret: accountSecret } };
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
        if (resource.mode !== 'e2ee') throw new Error('Expected fixture E2EE resource');
        const sessionKey = resource.dataKey;
        const sealInput = (text: string, meta?: Record<string, unknown>) => encodeBase64(encrypt(sessionKey, 'dataKey', {
            role: 'user', content: { type: 'text', text }, ...(meta ? { meta } : {}),
        }));
        const session = await db.session.create({ data: { tag: randomUUID(), accountId: owner.id,
            metadata: encodeBase64(encrypt(sessionKey, 'dataKey', metadata)) } });
        expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, { sessionId: session.id,
            recipientAccountId: owner.id, encryptedDataKey: decodeBase64(resource.dataEncryptionKey),
            markRecipientChanged: false }))).toMatchObject({ ok: true });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const client = new ApiSessionClient(token, {
            id: session.id, seq: 0, encryptionMode: 'e2ee', encryptionKey: sessionKey, encryptionVariant: 'dataKey',
            metadata, metadataVersion: 0, agentState: null, agentStateVersion: 0,
        }, {
            metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
            localMachineId: machine.id,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId: session.id, agentRuntimeApplicability: 'supported',
            })],
            transport: { serverId: 'consumed-input-home', serverUrl: origin, resolveToken: async () => token,
                createSessionSocketTransport: binding => createSessionSocketTransport({ ...binding, token, serverUrl: origin,
                    accessKeyBinding: 'preestablished' }) },
        });
        clients.add(client);
        const deliveredInputIds = new Set<string>();
        // Subscribe to pushed input; the runner's consumer below owns draining.
        client.onUserMessage(message => { if (message.localId) deliveredInputIds.add(message.localId); });
        expect(await client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
        await client.updateRuntimeActivityProjection({ runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 });

        const localId = 'withdrawn-' + randomUUID();
        const structuredInput = scenario === 'attachment' ? HappierStructuredInputV1Schema.parse({
            v: 1,
            composerAttachments: ['available', 'unavailable'].map(instanceId => ({
                v: 1, instanceId, key: instanceId, attachment: { pluginId: 'acme.issues', localId: 'issue' },
                value: { sourceInstance: { sourceInstanceId: instanceId } }, presentation: { label: 'Issue', typeLabel: 'Issue' },
            })),
        }) : null;
        const queueForDispatch = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
            mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
        if (structuredInput) registerPermissionModeMessageQueueBinding({ session: client, queue: queueForDispatch,
            getCurrentPermissionMode: () => 'default', setCurrentPermissionMode() {} });
        const host = buildTrustedHostSessionInputAdmissionV1('cli');
        const wait = { mode: 'wait' } as const;
        const waitMeta = withSessionInputRequestV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: host.provenance },
            SessionInputRequestV1Schema.parse({ ...host.request, replyIntent: wait }));
        const pendingUrl = origin + '/v2/sessions/' + session.id + '/pending';
        const headers = { Authorization: 'Bearer ' + token };
        // Enqueue through the route that publishes the committed change to the host.
        const enqueued = await axios.post(pendingUrl, {
            localId,
            ciphertext: sealInput(
                structuredInput ? 'Review the selected references.' : 'No tools. Reply QA_TEAM_DENIED.',
                structuredInput ? { happierStructuredInputV1: structuredInput } : waitMeta),
            ...(structuredInput ? {} : { reply: wait }),
            requestedAction: { v: 1, kind: 'enqueue' },
        }, { headers });
        expect(enqueued.data).toMatchObject({ didWrite: true, pendingCount: 1 });
        expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force',
            deliveryTiming: 'after_foreground_ready' })).toMatchObject({ type: 'materialized', localId });
        // Materialization invokes the real host admission/settlement writer.
        // Live r1113b committed this user before Home refused turn-begin.
        expect(await db.sessionMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId } },
        })).toMatchObject({ localId, messageRole: 'user' });
        if (structuredInput) {
            const nextId = localId + '-next';
            expect((await axios.post(pendingUrl, {
                localId: nextId, ciphertext: sealInput('Next ordinary input'), requestedAction: { v: 1, kind: 'enqueue' },
            }, { headers })).data).toMatchObject({ didWrite: true });

            const runtime = createNativeAgentSessionOperations({
                send: async () => { throw new Error('Unexpected native send'); },
                watch: () => ({ dispose() {} }),
                dispose: async () => {},
            }, session.id, undefined, undefined, undefined, undefined, undefined, {
                context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
                cwd: harness.baseDir, connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
                cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
            });
            const stop = new AbortController();
            const resolveComposerAttachmentForDispatch = vi.fn(async () => ({ attachments: [
                { instanceId: 'available', status: 'ready' as const },
                { instanceId: 'unavailable', status: 'unavailable' as const, retryable: false },
            ] }));
            const onPromptFailure = vi.fn();
            const consumer = createSessionProviderInputConsumer({ messageQueue: queueForDispatch,
                session: createSessionProviderInputConsumerSessionAdapter(client),
                pendingQueueDeliveryTiming: 'after_foreground_ready' });
            await runPermissionModePromptLoop({
                providerName: 'Fixture', agentMessageType: 'claude', explicitPermissionMode: undefined,
                session: client, runtime, messageQueue: queueForDispatch, inputConsumer: consumer,
                permissionHandler: { setPermissionMode() {}, reset() {} },
                createOverrideSynchronizer: () => ({ syncFromMetadata() {}, async flushPendingAfterStart() {} }),
                messageBuffer: new MessageBuffer(), shouldExit: () => stop.signal.aborted, getAbortSignal: () => stop.signal,
                keepAlive() {}, setThinking() {}, sendReady: () => stop.abort(),
                currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {},
                formatPromptErrorMessage: String, registerProviderAcceptedEffect: () => undefined,
                resolveComposerAttachmentForDispatch, onPromptFailure,
            });

            expect(resolveComposerAttachmentForDispatch).toHaveBeenCalledWith(expect.objectContaining({
                request: expect.objectContaining({ localId, attachments: [
                    expect.objectContaining({ instanceId: 'available' }),
                    expect.objectContaining({ instanceId: 'unavailable' }),
                ] }),
            }));
            expect(onPromptFailure).toHaveBeenCalledWith(expect.objectContaining({
                code: 'composer_attachment_resolution_unavailable', retryable: false,
            }), expect.objectContaining({ preparingPrompt: true }));
            const receipt = await axios.get<{ pending: { localId: string; status: string; deliveryStatus: unknown }[] }>(
                origin + '/v2/sessions/' + session.id + '/pending?includeDiscarded=true',
                { headers: { Authorization: 'Bearer ' + token } },
            );
            const refused = receipt.data.pending.find(row => row.localId === localId);
            expect(refused).toMatchObject({ status: 'queued',
                deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance',
                    runtimeIssueV1: { failureCause: { code: 'composer_attachment_resolution_unavailable', retryable: false } } },
            });
            const next = await consumer.waitForNextInput({ abortSignal: AbortSignal.timeout(5_000) });
            expect(next?.message).toMatchObject({ localId: nextId, text: 'Next ordinary input' });
            return;
        }
        await runWithServerHttpBaseUrl(origin, async () => {
            let observedPending!: () => void;
            const firstPendingRead = new Promise<void>(resolve => { observedPending = resolve; });
            const get = axios.get.bind(axios);
            // Instrument the real HTTP boundary without replacing its response.
            const reads = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
                const response = await get(url, config);
                if (url.includes('/pending')) observedPending();
                return response;
            });
            try {
                const result = waitForSessionInputResult({ credentials, idOrPrefix: session.id, localId,
                    timeoutMs: 5_000, resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer ' + token }) });
                // Old code can return pending without ever reading Pending. Let
                // that terminal result reach the assertion, rather than hanging
                // this test on a read the broken consumer never performs.
                await Promise.race([firstPendingRead, result]);
                expect(await blockPendingQueueV2Delivery({ token, sessionId: session.id, localId,
                    reason: 'team_access_removed',
                    runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential',
                        code: 'session_team_credential_binding_rejected', occurredAt: Date.now(),
                        failureCause: { phase: 'turn_start', failureReason: 'permission_denied',
                            providerErrorCode: 'team_access_removed', retryable: false } },
                })).toMatchObject({ pendingQueueState: { pendingCount: 0, pendingBlockedCount: 0 } });
                expect.soft(await result).toMatchObject({ ok: true, result: { kind: 'failed' } });
            } finally { reads.mockRestore(); }
        });
        // The grant owner separately proves regrant admission. This is the
        // retained queue shape after that boundary: a fresh enqueue, no bypass.
        const pendingInputUrl = pendingUrl + '/' + localId;
        const retry = await axios.patch(pendingInputUrl + '/action', {
            requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true,
        }, { headers, validateStatus: () => true });
        expect(retry.status).toBe(409);
        expect(retry.data).toEqual({ error: 'action-conflict' });
        expect(await client.reconcilePendingProviderInputCustodyBeforeMaterialization()).toBe(true);
        const freshId = localId + '-after-regrant';
        const queue = new MessageQueue2<string>(mode => mode);
        client.onUserMessage(message => {
            if (message.localId && message.localId !== localId && message.content.type === 'text') {
                deliveredInputIds.add(message.localId);
                queue.push(message.content.text, 'default');
            }
        });
        const consumer = createSessionProviderInputConsumer({ messageQueue: queue,
            session: createSessionProviderInputConsumerSessionAdapter(client),
            pendingQueueDeliveryTiming: 'after_foreground_ready' });
        const abort = new AbortController();
        const nextInput = consumer.waitForNextInput({ abortSignal: abort.signal });
        try {
            expect((await axios.post(pendingUrl, {
                localId: freshId, ciphertext: sealInput('Fresh prompt'), requestedAction: { v: 1, kind: 'enqueue' },
            }, { headers })).data).toMatchObject({ didWrite: true });
            await waitForCondition(() => Promise.resolve(deliveredInputIds.has(freshId)), {
                timeoutMs: 5_000, intervalMs: 10, label: 'fresh ordinary input pushed past retained Team refusal',
            });
            expect(await nextInput).toMatchObject({ message: 'Fresh prompt' });
        } catch (error) {
            const rows = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id },
                select: { localId: true, status: true, deliveryState: true, deliveryBlockedReason: true } });
            throw new Error(String(error) + JSON.stringify({ rows, state: client.getPendingQueueState(),
                retained: client.hasPendingProviderInput(localId), fresh: client.hasPendingProviderInput(freshId) }));
        } finally {
            abort.abort();
            await nextInput;
        }
        const acceptAndComplete = async (inputId: string) => {
            const key = { sessionId_localId: { sessionId: session.id, localId: inputId } };
            const message = await db.sessionMessage.findUniqueOrThrow({ where: key });
            const turnId = randomUUID();
            const turn = { v: 1 as const, sessionId: session.id, turnId };
            expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: {
                ...turn, action: 'begin', startingInputId: inputId, mutationId: randomUUID(), observedAt: Date.now(),
            } })).toMatchObject({ ok: true, didApply: true });
            await client.observeProviderInputSettlement({ kind: 'accepted', localId: inputId, userMessageSeq: message.seq,
                providerTurnId: turnId, providerDeliveryKind: 'newTurn', acceptedAtMs: Date.now() });
            expect(await db.sessionPendingMessage.findUnique({ where: key })).toBeNull();
            expect(await db.sessionMessage.findUnique({ where: key }))
                .toMatchObject({ acceptedTurnId: turnId, turnStartWitnessId: turnId });
            expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: {
                ...turn, action: 'complete', mutationId: randomUUID(), observedAt: Date.now(),
            } })).toMatchObject({ ok: true, didApply: true });
            return turnId;
        };
        const freshTurn = await acceptAndComplete(freshId);
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { pendingCount: true, pendingBlockedCount: true } }))
            .toEqual({ pendingCount: 0, pendingBlockedCount: 0 });
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } }))
            .toMatchObject({ deliveryState: 'blocked', deliveryBlockedReason: 'team_access_removed' });
        const replacementInput = consumer.waitForNextInput({ abortSignal: AbortSignal.timeout(5_000) });
        const resend = await axios.post<{ ok: boolean; newLocalId: string }>(pendingInputUrl + '/delivery/send-as-new', {}, { headers });
        expect(resend.data).toMatchObject({ ok: true, newLocalId: expect.any(String) });
        expect(resend.data.newLocalId).not.toBe(localId);
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } }))
            .toMatchObject({ status: 'discarded', discardedReason: 'resent_as_new' });
        const input = await replacementInput;
        const replacement = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId: resend.data.newLocalId } },
        });
        const transcript = await db.sessionMessage.findUnique({
            where: { sessionId_localId: { sessionId: session.id, localId: resend.data.newLocalId } },
        });
        expect({ input: input?.message, deliveryState: replacement.deliveryState, transcript }).toMatchObject({
            input: 'No tools. Reply QA_TEAM_DENIED.', deliveryState: 'delivering',
            transcript: { localId: resend.data.newLocalId, authorAccountId: owner.id, replyProgress: null },
        });
        expect(await acceptAndComplete(resend.data.newLocalId)).not.toBe(freshTurn);
    });

    it.each(['retained', 'reconnect', 'reconnect-after-dispatch', 'successor', 'ordinary-head', 'person-hold', 'omitted', 'file-review', 'busy-wake',
        'waiting report', 'two workers', 'people around the rows', 'report after finish', 'report before finish', 'report before failure', 'report before another worker', 'person after report', 'lost claim', 'old computer',
        'quiet before a person', 'muted starter', 'muted dormant starter', 'unmuted between reports',
        'muted starter old host', 'muted observer', 'muted colleague manager', 'observer muted before claim',
        'starter muted before claim', 'manager reattached before unmuted claim', 'muted report before a person',
        'unreadable mute list', 'failed effect question'] as const)(
        'carries retained originals into the next Pending input (%s)', async scenario => {
        harness.resetEnv({ HAPPIER_FEATURE_SESSIONS__ENABLED: 'true', HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true' });
        await getOrCreateServerIdentityId();
        const authentication = createPresentUserSessionAccessAuthentication();
        const accountSecret = new Uint8Array(32).fill(7);
        const metadata = createTestMetadata({ path: harness.baseDir,
            ...(scenario === 'person-hold' ? { sessionExplicitStopV1: {
                v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 100,
            } } : {}) });
        const owner = await db.account.create({ data: createSignedAccountContentBinding(
            tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(accountSecret)).publicKey) });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const credentials = { token, encryption: { type: 'legacy' as const, secret: accountSecret } };
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
        if (resource.mode !== 'e2ee') throw new Error('Expected fixture E2EE resource');
        const sessionKey = resource.dataKey;
        const encryptionVariant = 'dataKey' as const;
        const session = await db.session.create({ data: { tag: randomUUID(), accountId: owner.id,
            metadata: encodeBase64(encrypt(sessionKey, encryptionVariant, metadata)) } });
        expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, { sessionId: session.id,
            recipientAccountId: owner.id, encryptedDataKey: decodeBase64(resource.dataEncryptionKey),
            markRecipientChanged: false }))).toMatchObject({ ok: true });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            installationId: randomUUID(), metadata: encodeBase64(encrypt(accountSecret, 'legacy', {})),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] }, sessionFollow: { contextV1: true } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const transports: ReturnType<typeof createSessionSocketTransport>[] = [];
        const createClient = () => {
            const client = new ApiSessionClient(token, { id: session.id, seq: 0, encryptionMode: 'e2ee',
            encryptionKey: sessionKey, encryptionVariant, metadata, metadataVersion: 0,
            agentState: null, agentStateVersion: 0 }, {
            metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
            localMachineId: machine.id,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId: session.id, agentRuntimeApplicability: 'supported' })],
            transport: { serverId: 'quiet-input-home', serverUrl: origin, resolveToken: async () => token,
                createSessionSocketTransport: binding => {
                    const transport = createSessionSocketTransport({ ...binding, token, serverUrl: origin,
                        accessKeyBinding: 'preestablished' });
                    transports.push(transport);
                    return transport;
                } },
        });
            clients.add(client);
            return client;
        };
        let client = createClient();
        expect(await client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
        const sourceResource = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
        if (sourceResource.mode !== 'e2ee') throw new Error('Expected fixture E2EE source');
        const mutedStarter = scenario === 'muted starter' || scenario === 'muted dormant starter'
            || scenario === 'muted starter old host' || scenario === 'unmuted between reports' || scenario === 'starter muted before claim' || scenario === 'muted report before a person';
        const observer = scenario === 'muted observer' || scenario === 'observer muted before claim';
        const colleagueManager = scenario === 'muted colleague manager';
        const reportFirst = scenario === 'report before finish' || scenario === 'report before failure'
            || scenario === 'report before another worker' || scenario === 'person after report';
        const muteSource = async () => {
            await db.session.update({ where: { id: session.id }, data: {
                deliveryMutes: JSON.stringify([{ kind: 'source', source: { kind: 'session', sessionId: source.id } }]),
            } });
        };
        const source = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), seq: scenario === 'busy-wake' || mutedStarter ? 2 : 1,
            metadata: encodeBase64(encrypt(sourceResource.dataKey, 'dataKey', metadata)) } });
        expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, { sessionId: source.id,
            recipientAccountId: owner.id, encryptedDataKey: decodeBase64(sourceResource.dataEncryptionKey),
            markRecipientChanged: false }))).toMatchObject({ ok: true });
        const finishedSourceTurn = scenario === 'reconnect' || scenario === 'reconnect-after-dispatch'
            ? { id: 'source-finished', status: 'completed' as const } : null;
        if (finishedSourceTurn) {
            await db.sessionTurn.create({ data: {
                sessionId: source.id, turnId: finishedSourceTurn.id, status: finishedSourceTurn.status,
                startedAt: 1n, updatedAt: 2n, terminalAt: 2n,
                transcriptAnchorsJson: JSON.stringify({ startSeqInclusive: 1, endSeqInclusive: 1, finalAssistantMessageSeq: 1 }),
            } });
            await db.session.update({ where: { id: source.id }, data: {
                latestTurnId: finishedSourceTurn.id, latestTurnStatus: finishedSourceTurn.status,
            } });
        }
        const sourceMessage = { localId: 'source-original', seq: 1 };
        await db.sessionMessage.create({ data: { sessionId: source.id, ...sourceMessage, messageRole: 'agent',
            content: { t: 'encrypted', c: encodeBase64(encrypt(sourceResource.dataKey, 'dataKey', {
                role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'Worker original result' } },
            })) } } });
        if (mutedStarter && scenario !== 'starter muted before claim' || scenario === 'muted observer' || colleagueManager) {
            await muteSource();
        }
        const edge = await db.sessionFollowEdge.create({ data: { destinationSessionId: session.id, sourceSessionId: source.id,
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: source.id }),
            ...(observer ? { relation: 'follower' } : { relation: 'manager', managerSourceSessionId: source.id }),
            setByAnotherPerson: colleagueManager,
            // A worker's finish wakes its lead from "important" up; only "quiet" leaves it for the next turn.
            policyJson: JSON.stringify({ preset: scenario === 'busy-wake' || scenario === 'people around the rows'
                ? 'everything' : finishedSourceTurn ? 'quiet' : 'important' }) } });
        const delivery = SessionFollowInputV1Schema.parse(finishedSourceTurn
            ? { v: 1, delivery: 'next_turn', event: { kind: 'finished' },
                original: { sourceSessionId: source.id, sourceTurn: finishedSourceTurn } }
            : { v: 1, delivery: scenario === 'busy-wake' ? 'wake' : 'next_turn', event: { kind: 'update_posted' },
                original: { sourceSessionId: source.id, sourceMessage } });
        const host = buildTrustedHostSessionInputAdmissionV1('agent');
        async function submitFollow(original: typeof delivery, reason = edge) {
            const localId = deriveSessionFollowInputLocalIdV1({ destinationSessionId: session.id, original: original.original });
            const request = SessionInputRequestV1Schema.parse({ ...host.request, followDeliveryV1: original });
            const requestedAction = { v: 1, kind: 'enqueue' } as const;
            const record = {
                role: 'user', content: { type: 'text', text: '' },
                meta: withSessionInputRequestV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: host.provenance }, request),
            };
            const result = await enqueuePendingMessageByAuthenticatedMachine({ accountId: owner.id, sourceMachineId: machine.id,
                targetMachineId: machine.id, sessionId: session.id, localId, requestedAction,
                ...(scenario === 'muted dormant starter' && original.delivery === 'wake' ? { resumeWhenAvailable: true } : {}),
                followDeliveryV1: original, followRelations: reason.relation === 'manager'
                    ? [{ relation: 'manager', attachedAt: reason.attachedAt.getTime() }] : [{ relation: 'follower' }],
                requestEqualityEvidenceV1: {
                    kind: 'e2eeTag',
                    tag: deriveSessionInputEqualityTagV1({
                        ctx: { encryptionKey: sessionKey, encryptionVariant },
                        sessionId: session.id,
                        requestEnvelope: buildImmutableSessionInputEqualityEnvelopeV1({ localId, record }),
                        requestedAction,
                    }),
                },
                content: { t: 'encrypted', c: encodeBase64(encrypt(sessionKey, encryptionVariant, record)) } });
            return { localId, result };
        }
        async function enqueueFollow(original: typeof delivery, reason = edge): Promise<string> {
            const { localId, result } = await submitFollow(original, reason);
            expect(result).toMatchObject({ status: 'accepted', localId });
            return localId;
        }
        if (scenario === 'waiting report' || scenario === 'two workers' || scenario === 'people around the rows'
            || scenario === 'report after finish' || reportFirst || scenario === 'lost claim' || scenario === 'old computer'
            || scenario === 'quiet before a person' || scenario === 'manager reattached before unmuted claim'
            || scenario === 'unreadable mute list' || scenario === 'failed effect question'
            || mutedStarter || observer || colleagueManager) {
            const queue = createPermissionModeQueueState({ session: client, agentTargetKey: 'codex',
                initialPermissionMode: 'default' }).messageQueue;
            const worker = { source, edge };
            const submitFinish = async ({ source, edge }: typeof worker) => {
                const failed = scenario === 'report before failure';
                const sourceTurn = { id: 'source-finished', status: failed ? 'failed' as const : 'completed' as const };
                await db.sessionTurn.create({ data: {
                    sessionId: source.id, turnId: sourceTurn.id, status: sourceTurn.status,
                    startedAt: 1n, updatedAt: 2n, terminalAt: 2n, initiator: 'host',
                } });
                await db.session.update({ where: { id: source.id }, data: {
                    latestTurnId: sourceTurn.id, latestTurnStatus: sourceTurn.status,
                } });
                return submitFollow(SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake', event: { kind: failed ? 'failed_or_stopped' : 'finished' },
                    original: { sourceSessionId: source.id, sourceTurn } }), edge);
            };
            const enqueueFinish = async (worker: { source: typeof source; edge: typeof edge }) => {
                const { localId, result } = await submitFinish(worker);
                expect(result).toMatchObject({ status: 'accepted', localId });
                return localId;
            };
            const enqueueReport = ({ source, edge }: typeof worker) => enqueueFollow(SessionFollowInputV1Schema.parse({
                v: 1, delivery: scenario === 'report after finish' || reportFirst || scenario === 'people around the rows' ? 'wake' : 'next_turn',
                original: { sourceSessionId: source.id, sourceMessage }, event: { kind: 'update_posted' },
            }), edge);
            const enqueuePerson = async (localId: string) => {
                expect(await enqueuePendingMessage({ actorUserId: owner.id, sessionId: session.id, authentication, localId,
                    ciphertext: encodeBase64(encrypt(sessionKey, encryptionVariant, { role: 'user', content: { type: 'text', text: localId } })),
                    requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ ok: true });
            };
            const createOtherWorker = async () => {
                const other = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), seq: 1, metadata: source.metadata } });
                expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, { sessionId: other.id,
                    recipientAccountId: owner.id, encryptedDataKey: decodeBase64(sourceResource.dataEncryptionKey),
                    markRecipientChanged: false }))).toMatchObject({ ok: true });
                await db.sessionMessage.create({ data: { sessionId: other.id, ...sourceMessage, messageRole: 'agent',
                    content: { t: 'encrypted', c: encodeBase64(encrypt(sourceResource.dataKey, 'dataKey', {
                        role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'A different worker result' } },
                    })) } } });
                const otherEdge = await db.sessionFollowEdge.create({ data: { destinationSessionId: session.id, sourceSessionId: other.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: other.id }),
                    relation: 'manager', managerSourceSessionId: other.id, policyJson: edge.policyJson } });
                return { source: other, edge: otherEdge };
            };
            const takeTurn = async (primary: string, reports: string[] = []) => {
                await client.reconcilePendingQueueState({ force: true });
                const batch = await waitForNextPermissionModeMessage({ messageQueue: queue, session: client,
                    abortSignal: AbortSignal.timeout(5_000),
                    ...(scenario === 'old computer' ? {} : {
                        readQueuedFollowWakeLocalIds: () => readFollowWakeQueuePrefix(queue.readDispatchableMessages())
                            .map(follow => follow.localInputId),
                    }),
                });
                expect(batch?.message.localId).toBe(primary);
                if (!batch) throw new Error('Expected the next Pending turn');
                const followDeliveries = [
                    ...(batch.message.followDeliveries ?? []).filter(follow => follow.localInputId !== primary),
                    ...readFollowWakeQueuePrefix(queue.readDispatchableMessages(), batch.message),
                ];
                expect(followDeliveries.map(follow => follow.localInputId)).toEqual(reports);
                const acceptance = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
                const settlements: Promise<void>[] = [];
                acceptance.registerProviderAcceptedEffect(primary, settlement => { settlements.push(settlement); },
                    followDeliveries.map(follow => ({
                        localId: follow.localInputId, userMessageSeq: follow.userMessageSeq,
                        ...(follow.delivery.delivery === 'wake' && !follow.quietFollowReport ? { settleAfterPrimary: true as const } : {}),
                    })));
                for (const { localInputId } of followDeliveries) {
                    acceptance.registerProviderAcceptedEffect(localInputId, settlement => { settlements.push(settlement); });
                    queue.discardMatching(message => message.localId === localInputId);
                }
                const turnId = `turn-${primary}`;
                const turn = { v: 1 as const, sessionId: session.id, turnId };
                expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: { ...turn, action: 'begin',
                    startingInputId: primary, mutationId: randomUUID(), observedAt: Date.now() } })).toMatchObject({ ok: true, didApply: true });
                client.markPendingProviderInputDispatched([primary, ...reports]);
                acceptance.observeProviderInputOutcome({ type: 'input-accepted', localId: primary,
                    userMessageSeq: batch.message.userMessageSeq ?? null, acceptedAtMs: Date.now(), delivery: { kind: 'newTurn', turnId } });
                await Promise.all(settlements);
                expect(await db.sessionMessage.findMany({ where: { sessionId: session.id, acceptedTurnId: turnId },
                    select: { localId: true, turnStartWitnessId: true } }))
                    .toHaveLength(1 + reports.length);
                expect(await db.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId: session.id, localId: primary } },
                    select: { turnStartWitnessId: true } })).toEqual({ turnStartWitnessId: turnId });
                expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: { ...turn, action: 'complete',
                    mutationId: randomUUID(), observedAt: Date.now() } })).toMatchObject({ ok: true, didApply: true });
            };
            if (scenario === 'manager reattached before unmuted claim') {
                const observe = vi.spyOn(client, 'observePendingSessionFollow');
                const localId = await enqueueFollow(SessionFollowInputV1Schema.parse({ ...delivery, delivery: 'wake' }));
                const reassign = (managerSessionId: string | null, expectedManagerSessionId: string | null) =>
                    setSessionManager({ accountId: owner.id, sessionId: source.id, managerSessionId, expectedManagerSessionId,
                        authentication, policy: { preset: 'important' } });
                expect(await reassign(null, session.id)).toMatchObject({ ok: true });
                expect(await reassign(session.id, null)).toMatchObject({ ok: true });
                await takeTurn(localId);
                expect(observe).not.toHaveBeenCalled();
                expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(1);
                queue.close();
                return;
            }
            if (scenario === 'unreadable mute list' || scenario === 'failed effect question') {
                const localId = await enqueueFollow(SessionFollowInputV1Schema.parse({ ...delivery, delivery: 'wake' }));
                await muteSource();
                const socket = transports.at(-1)!.socket;
                const emitWithAck = socket.emitWithAck.bind(socket);
                let effectQuestions = 0;
                const ack = vi.spyOn(socket, 'emitWithAck').mockImplementation((event, ...args) => {
                    if (event === SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1) {
                        effectQuestions++;
                        if (scenario === 'failed effect question') {
                            return enqueuePerson('person').then(() => { throw new Error('Home did not answer'); });
                        }
                    }
                    return emitWithAck(event, ...args);
                });
                try {
                    if (scenario === 'unreadable mute list') unreadableMuteSessionId = session.id;
                    // Claim the report while it is first. The failing ACK enqueues the person behind it.
                    await client.reconcilePendingQueueState({ force: true });
                    expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                        .toMatchObject({ type: 'materialized', localId });
                    expect(queue.getContextOnlyMessages()).toEqual([]);
                    await takeTurn(localId);
                    expect(effectQuestions).toBe(scenario === 'unreadable mute list' ? 0 : 1);
                    expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(1);
                    if (scenario === 'failed effect question') {
                        await takeTurn('person');
                        expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(2);
                    }
                } finally {
                    ack.mockRestore();
                    queue.close();
                }
                return;
            }
            if (mutedStarter || observer || colleagueManager) {
                const report = { v: 1, event: { kind: 'update_posted' },
                    original: { sourceSessionId: source.id, sourceMessage } } as const;
                if (colleagueManager) {
                    const { localId, result } = await submitFinish(worker);
                    expect(result).toMatchObject({
                        status: 'rejected', code: 'session_input_muted',
                    });
                    expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                        sessionId_localId: { sessionId: session.id, localId },
                    } })).toMatchObject({ status: 'discarded', discardedReason: 'session_input_muted' });
                    expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(0);
                } else if (scenario === 'observer muted before claim') {
                    const localId = await enqueueFollow(SessionFollowInputV1Schema.parse({ ...report, delivery: 'next_turn' }));
                    await muteSource();
                    await client.reconcilePendingQueueState({ force: true });
                    expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                        .toMatchObject({ type: 'no_pending' });
                    expect(queue.getContextOnlyMessages()).toEqual([]);
                    expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                        sessionId_localId: { sessionId: session.id, localId },
                    }, select: { status: true, discardedReason: true } })).toEqual({
                        status: 'discarded', discardedReason: 'session_input_muted',
                    });
                    expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(0);
                } else if (scenario === 'muted observer') {
                    const { localId } = await submitFollow(SessionFollowInputV1Schema.parse({ ...report, delivery: 'next_turn' }));
                    expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                        sessionId_localId: { sessionId: session.id, localId },
                    } })).toMatchObject({ status: 'discarded', discardedReason: 'session_input_muted' });
                    expect(queue.size()).toBe(0);
                    expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(0);
                } else {
                    const dormant = scenario === 'muted dormant starter';
                    const delivery = scenario === 'muted starter old host' ? 'next_turn' : 'wake';
                    if (dormant) await db.session.update({ where: { id: session.id }, data: { active: false } });
                    const first = await enqueueFollow(SessionFollowInputV1Schema.parse({ ...report, delivery }));
                    if (scenario === 'starter muted before claim') await muteSource();
                    if (!dormant) {
                        expect(await client.observePendingSessionFollow({ inputLocalIds: [first] })).toMatchObject({
                            ok: true, observations: expect.arrayContaining([expect.objectContaining({
                                kind: 'admitted_input', localInputId: first, effectiveDelivery: 'next_turn',
                            })]),
                        });
                        await client.reconcilePendingQueueState({ force: true });
                        expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                            .toMatchObject({ type: 'materialized', localId: first });
                        expect(queue.getContextOnlyMessages().map(row => row.localId)).toEqual([first]);
                        expect(await waitForNextPermissionModeMessage({ messageQueue: queue, session: client,
                            abortSignal: AbortSignal.timeout(250) })).toBeNull();
                    }
                    if (scenario === 'unmuted between reports') {
                        await db.session.update({ where: { id: session.id }, data: { deliveryMutes: JSON.stringify([]) } });
                    }
                    if (scenario === 'muted report before a person') {
                        await enqueuePerson('person');
                        await takeTurn('person', [first]);
                        const finish = await enqueueFinish(worker);
                        await takeTurn(finish);
                        expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId: first } })).toBe(1);
                        expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(2);
                        queue.close();
                        return;
                    }
                    const secondOriginal = { localId: 'source-second-original', seq: 2 };
                    await db.sessionMessage.create({ data: { ...secondOriginal, sessionId: source.id,
                        messageRole: 'agent', content: { t: 'encrypted', c: encodeBase64(encrypt(sourceResource.dataKey, 'dataKey', {
                            role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'A second worker report' } },
                        })) } } });
                    const second = await enqueueFollow(SessionFollowInputV1Schema.parse({ ...report, delivery,
                        original: { ...report.original, sourceMessage: secondOriginal } }));
                    expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(0);
                    if (scenario === 'unmuted between reports') {
                        await takeTurn(second, [first]);
                    } else {
                        if (dormant) {
                            expect(await db.session.findUniqueOrThrow({ where: { id: session.id },
                                select: { active: true, pendingActivationStatus: true } })).toEqual({
                                active: false, pendingActivationStatus: null,
                            });
                        } else {
                            await client.reconcilePendingQueueState({ force: true });
                            expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                                .toMatchObject({ type: 'materialized', localId: second });
                            expect(await waitForNextPermissionModeMessage({ messageQueue: queue, session: client,
                                abortSignal: AbortSignal.timeout(250) })).toBeNull();
                            expect(queue.getContextOnlyMessages().map(row => row.localId)).toEqual([first, second]);
                        }
                        const finish = await enqueueFinish(worker);
                        if (dormant) await db.session.update({ where: { id: session.id }, data: { active: true } });
                        await takeTurn(finish, [first, second]);
                    }
                    expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(1);
                    expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
                }
                queue.close();
                return;
            }
            if (scenario === 'quiet before a person') {
                const quiet = await enqueueReport(worker);
                expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                    .toMatchObject({ type: 'materialized', localId: quiet });
                expect(queue.size()).toBe(0);
                await enqueuePerson('person');
                await takeTurn('person', [quiet]);
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
                queue.close();
                return;
            }
            if (reportFirst) {
                // The lead was busy while its worker reported and then finished.
                const report = await enqueueReport(worker);
                if (scenario === 'person after report') await enqueuePerson('person');
                const finish = await enqueueFinish(scenario === 'report before another worker' ? await createOtherWorker() : worker);
                const turns = scenario === 'person after report' ? [[report], ['person'], [finish]]
                    : scenario === 'report before another worker' ? [[report], [finish]] : [[report, finish]];
                for (const [primary, ...joined] of turns) await takeTurn(primary!, joined);
                // Everything is settled: nothing comes a second time.
                expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' })).not.toMatchObject({ type: 'materialized' });
                expect(queue.size()).toBe(0);
                expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(turns.length);
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
                queue.close();
                return;
            }
            if (scenario === 'people around the rows') await enqueuePerson('before');
            const finish = await enqueueFinish(worker);
            if (scenario === 'report after finish') await takeTurn(finish);
            if (scenario === 'people around the rows') await enqueuePerson('between');
            const report = await enqueueReport(worker);
            if (scenario === 'people around the rows' || scenario === 'old computer') await enqueuePerson('after');
            if (scenario === 'lost claim') {
                // Commit the first claim at Home without giving its answer to the computer.
                const discardedAnswer = await transports.at(-1)!.socket.emitWithAck('pending-materialize-next', {
                    sid: session.id, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
                });
                expect(discardedAnswer).toMatchObject({ ok: true, didMaterialize: true, message: { localId: finish } });
                expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                    .toMatchObject({ type: 'materialized', localId: finish });
                // Only a worker's report can be held quietly.
                expect(await transports.at(-1)!.socket.emitWithAck('pending-materialize-next', {
                    sid: session.id, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
                    retainedContext: { localIds: [finish], quietReportLocalIds: [finish] },
                })).toMatchObject({ ok: false, error: 'invalid-params' });
                const discardedCompanion = await transports.at(-1)!.socket.emitWithAck('pending-materialize-next', {
                    sid: session.id, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
                    retainedContext: { localIds: [finish] },
                });
                expect(discardedCompanion).toMatchObject({ ok: true, didMaterialize: true, message: { localId: report } });
            }
            if (scenario === 'two workers') {
                const other = await createOtherWorker();
                const otherFinish = await enqueueFinish(other);
                const otherReport = await enqueueReport(other);
                await takeTurn(finish, [report]);
                await takeTurn(otherFinish, [otherReport]);
            } else if (scenario === 'people around the rows') {
                for (const id of ['before', finish, 'between', report, 'after']) await takeTurn(id);
            } else if (scenario === 'old computer') {
                await takeTurn(finish);
                await takeTurn('after', [report]);
            } else if (scenario === 'report after finish') {
                const pending = await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' });
                expect(pending).toMatchObject({ type: 'materialized', localId: report });
                expect(queue.size()).toBe(1);
                await takeTurn(report);
            } else {
                await takeTurn(finish, [report]);
            }
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(0);
            expect(queue.size()).toBe(0);
            queue.close();
            return;
        }
        let quietId: string;
        if (scenario === 'file-review') {
            await runWithServerHttpBaseUrl(origin, () => sendFileReviewNoteToSession({ credentials, sessionId: session.id,
                note: { action: 'discard', paths: ['src/app.ts'], changeCount: 2 } }));
            const rows = await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } });
            expect(rows).toHaveLength(1);
            quietId = rows[0]!.localId;
            expect(rows[0]!.inputAdmissionReceipt).toMatchObject({ nextTurnNote: 'file_review_note.v1' });
        } else {
            quietId = await enqueueFollow(delivery);
        }
        const queue = scenario === 'busy-wake'
            ? createPermissionModeQueueState({ session: client, agentTargetKey: 'codex', initialPermissionMode: 'default' }).messageQueue
            : new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'mode', {
                batcher: combinePermissionModeQueuedPrompts, isContextOnly: isNextTurnContextQueuedPrompt,
                withContext: appendNextTurnContextToQueuedPrompt,
            });
        if (scenario === 'busy-wake') {
            const secondSourceMessage = { localId: 'source-original-2', seq: 2 };
            await db.sessionMessage.create({ data: { sessionId: source.id, ...secondSourceMessage, messageRole: 'agent',
                content: { t: 'encrypted', c: encodeBase64(encrypt(sourceResource.dataKey, 'dataKey', {
                    role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'Second worker original' } },
                })) } } });
            const companionId = await enqueueFollow(SessionFollowInputV1Schema.parse({ ...delivery,
                original: { sourceSessionId: source.id, sourceMessage: secondSourceMessage } }));
            const ordinaryId = `after-${randomUUID()}`;
            expect(await enqueuePendingMessage({ actorUserId: owner.id, sessionId: session.id, authentication, localId: ordinaryId,
                ciphertext: encodeBase64(encrypt(sessionKey, encryptionVariant, { role: 'user', content: { type: 'text', text: 'Later input' } })),
                requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ ok: true });
            await client.reconcilePendingQueueState({ force: true });
            const signal = new AbortController().signal;
            const batch = await waitForNextPermissionModeMessage({ messageQueue: queue, session: client, abortSignal: signal,
                readQueuedFollowWakeLocalIds: () => readFollowWakeQueuePrefix(queue.readDispatchableMessages())
                    .map(follow => follow.localInputId) });
            expect(batch?.message.localId).toBe(quietId);
            if (!batch) throw new Error('Expected a primary Follow wake');
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: session.id, localId: companionId } } })).toMatchObject({ deliveryState: 'delivering' });
            const companions = readFollowWakeQueuePrefix(queue.readDispatchableMessages(), batch.message);
            expect(companions.map(follow => follow.localInputId)).toEqual([companionId]);
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: session.id, localId: ordinaryId } } })).toMatchObject({ status: 'queued', deliveryState: null });
            const acceptance = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
            let companionSettlement: Promise<void> | undefined;
            acceptance.registerProviderAcceptedEffect(quietId, null, companions.map(follow => ({
                localId: follow.localInputId, userMessageSeq: follow.userMessageSeq, settleAfterPrimary: true,
            })));
            acceptance.registerProviderAcceptedEffect(companionId, settlement => { companionSettlement = settlement; });
            const turnId = `turn-${quietId}`;
            expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: { v: 1, action: 'begin',
                sessionId: session.id, turnId, startingInputId: quietId, mutationId: randomUUID(), observedAt: Date.now() } }))
                .toMatchObject({ ok: true, didApply: true });
            client.markPendingProviderInputDispatched([quietId, companionId]);
            acceptance.observeProviderInputOutcome({ type: 'input-accepted', localId: quietId,
                userMessageSeq: batch.message.userMessageSeq ?? null, acceptedAtMs: Date.now(), delivery: { kind: 'newTurn', turnId } });
            expect(companionSettlement).toBeDefined();
            await companionSettlement;
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: { in: [quietId, companionId] } } })).toBe(0);
            expect(await db.sessionMessage.findMany({ where: { sessionId: session.id, acceptedTurnId: turnId,
                localId: { in: [quietId, companionId] } }, select: { localId: true, turnStartWitnessId: true }, orderBy: { seq: 'asc' } }))
                .toEqual([{ localId: quietId, turnStartWitnessId: turnId }, { localId: companionId, turnStartWitnessId: null }]);
            return;
        }
        registerPermissionModeMessageQueueBinding({ session: client, queue,
            getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {} });
        expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
            .toMatchObject({ type: 'materialized', localId: quietId });
        expect(queue.size()).toBe(0);
        const readQuiet = () => db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: session.id, localId: quietId } } });
        const reconnectPublisher = async () => {
            const socket = transports.at(-1)!.socket;
            socket.disconnect();
            socket.connect();
            expect(await client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
        };
        if (scenario === 'reconnect') {
            expect(await readQuiet()).toMatchObject({ status: 'queued', deliveryState: 'delivering' });
            await reconnectPublisher();
            expect(await readQuiet()).toMatchObject({ status: 'queued', deliveryState: 'delivering', deliveryBlockedReason: null });
            await client.updateRuntimeActivityProjection({ runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
                .toMatchObject({ pendingCount: 1, pendingBlockedCount: 0 });
        }
        if (scenario === 'successor') {
            // Simulate loss of the original process before any retirement settlement.
            transports.at(-1)!.socket.disconnect();
            client = createClient();
            expect(await client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
        }
        const ordinaryId = `ordinary-${randomUUID()}`;
        if (scenario === 'ordinary-head') {
            expect(await enqueuePendingMessage({ actorUserId: owner.id, sessionId: session.id, localId: ordinaryId, authentication,
                ciphertext: encodeBase64(encrypt(sessionKey, encryptionVariant, { role: 'user', content: { type: 'text', text: 'Earlier human input' } })),
                requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ ok: true });
            expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                .toMatchObject({ type: 'materialized', localId: ordinaryId });
        }
        const humanId = `natural-${randomUUID()}`;
        const humanHost = buildTrustedHostSessionInputAdmissionV1('cli');
        const humanMeta = withSessionInputRequestV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: humanHost.provenance },
            SessionInputRequestV1Schema.parse(humanHost.request));
        const naturalAdmission = await enqueuePendingMessage({ actorUserId: owner.id, sessionId: session.id, localId: humanId, authentication,
            ciphertext: encodeBase64(encrypt(sessionKey, encryptionVariant, { role: 'user', content: { type: 'text', text: 'Continue the work' },
                ...(scenario === 'reconnect' ? { meta: humanMeta } : {}) })),
            requestedAction: { v: 1, kind: 'enqueue' } });
        expect(naturalAdmission, JSON.stringify(naturalAdmission)).toMatchObject({ ok: true });
        await client.reconcilePendingQueueState({ force: true });
        if (scenario === 'person-hold') {
            const consumer = createSessionProviderInputConsumer({ messageQueue: queue,
                session: createSessionProviderInputConsumerSessionAdapter(client) });
            expect(await consumer.drainPending({ reason: 'person-held-quiet-context' })).toMatchObject({
                materialized: 0, stoppedReason: 'materialization_blocked' });
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: session.id, localId: humanId } } })).toMatchObject({ status: 'queued', deliveryState: null });
            expect(queue.size()).toBe(0);
            return;
        }
        if (scenario === 'successor') {
            // The lost notice keeps its reason; it never holds what the person writes next.
            expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                .toMatchObject({ type: 'materialized', localId: humanId });
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: session.id, localId: quietId } } })).toMatchObject({
                status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' });
            return;
        }
        if (scenario === 'ordinary-head') {
            // This computer still holds the earlier message, so asking again doesn't hand it over a second time.
            expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
                .toMatchObject({ type: 'no_pending' });
            expect(await client.reconcilePendingProviderInputCustodyBeforeMaterialization()).toBe(false);
            expect(await transports.at(-1)!.socket.emitWithAck('pending-materialize-next', {
                sid: session.id, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
                retainedContext: { localIds: [quietId] }, unexpectedAuthority: true,
            })).toMatchObject({ ok: false, error: 'invalid-params' });
            expect(await transports.at(-1)!.socket.emitWithAck('pending-materialize-next', {
                sid: session.id, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
                retainedContext: { localIds: [quietId, ordinaryId] },
            })).toMatchObject({ ok: false, error: 'invalid-params' });
            return;
        }
        expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force' }))
            .toMatchObject({ type: 'materialized', localId: humanId });
        const batch = await queue.waitForMessagesAndGetAsString();
        expect(batch?.message).toMatchObject({ localId: humanId, text: 'Continue the work',
            ...(scenario === 'file-review' ? { fileReviewNoteContext: [{ localId: quietId }] }
                : { followDeliveries: [{ localInputId: quietId, delivery }] }) });
        const readHuman = () => db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: session.id, localId: humanId } } });
        if (scenario === 'reconnect') {
            // The runner has taken the message and still prepares it, for example while its computer is away.
            // It never reached the Agent, so losing the connection leaves nothing uncertain about it.
            await reconnectPublisher();
            expect(await readHuman()).toMatchObject({ status: 'queued', deliveryState: 'delivering', deliveryBlockedReason: null });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
                .toMatchObject({ pendingCount: 2, pendingBlockedCount: 0 });
            expect(await client.reconcileSessionInputForProviderDispatch({ localId: humanId,
                signal: new AbortController().signal })).toBe('admitted');
        }
        const hydrateObservation = createSessionFollowSourceHydrator({ session: client, credentials });
        const reconciler = createSessionFollowContextReconciler({ session: client, hydrateObservation,
            maxFollowContextUtf8Bytes: scenario === 'omitted' ? 1 : 8192 });
        if (scenario !== 'file-review') {
        const observed = await client.observePendingSessionFollow({ inputLocalIds: [quietId] });
        expect(observed, JSON.stringify(observed)).toMatchObject({ ok: true });
        expect(observed.ok && observed.observations.some(row => 'kind' in row
            && row.kind === 'admitted_input' && row.localInputId === quietId)).toBe(true);
        const admittedObservation = observed.ok ? observed.observations.find(row => 'kind' in row
            && row.kind === 'admitted_input' && row.localInputId === quietId) : undefined;
        if (!admittedObservation || !('kind' in admittedObservation) || admittedObservation.kind !== 'admitted_input') {
            throw new Error('Missing fixture admitted Follow observation');
        }
        expect(await hydrateObservation({ observation: admittedObservation, signal: new AbortController().signal }))
            .toMatchObject(finishedSourceTurn
                ? { reason: 'source_changed', workerUpdate: { ownerState: 'settled' } }
                : { reason: 'source_changed', recentMessages: [{ text: 'Worker original result', seq: 1 }] });
        }
        const prepared = scenario === 'file-review' ? null : await reconciler({ signal: new AbortController().signal,
            followDeliveries: batch!.message.followDeliveries });
        const representedIds = scenario === 'file-review' ? [quietId] : prepared?.representedFollowLocalInputIds ?? [];
        expect(representedIds).toEqual(scenario === 'omitted' ? [] : [quietId]);
        const prompt = scenario === 'file-review'
            ? (await prepareSessionInputForProviderDispatch({ prompt: batch!.message, transformedUserText: batch!.message.text,
                providerNativeCommand: false, localId: humanId, signal: new AbortController().signal })).renderPrompt()
            : renderSessionInputContextPromptV1({ sessionFollowUpdates: prepared?.updates, workerUpdates: prepared?.workerUpdates,
                transformedUserText: batch!.message.text });
        if (scenario === 'file-review') {
            expect(prompt).toContain('Continue the work');
            expect(prompt).toContain('<happier_review_note>');
        } else if (scenario !== 'omitted') expect(prompt).toContain('Worker original result');
        let emitNative: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        let sequence = 0;
        const native: AgentSessionRuntime = {
            send: async request => {
                expect(request.inputIds).toEqual([humanId]);
                expect(request.input.text).toBe(prompt);
                if (request.delivery.kind !== 'newTurn') throw new Error('Expected natural newTurn');
                if (scenario === 'reconnect-after-dispatch') {
                    await reconnectPublisher();
                    return { status: 'admitted' }; // Native acceptance is unavailable after reconnect.
                }
                emitNative?.({ kind: 'input-accepted', sessionId: session.id, inputIds: request.inputIds,
                    delivery: request.delivery, sequence: ++sequence, emittedAtMs: Date.now() });
                return { status: 'admitted' };
            },
            watch: handler => { emitNative = handler; return { dispose: () => { emitNative = undefined; } }; },
            dispose: async () => undefined,
        };
        const runtime = createNativeAgentSessionOperations(native, session.id, undefined, undefined, undefined,
            undefined, undefined, { context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
                cwd: harness.baseDir, connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
                cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null } });
        const acceptance = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
        let primarySettlement: Promise<void> | undefined;
        const representedInputs = scenario === 'file-review'
            ? batch!.message.fileReviewNoteContext!.map(note => ({ localInputId: note.localId!, userMessageSeq: note.userMessageSeq }))
            : batch!.message.followDeliveries!.filter(input => representedIds.includes(input.localInputId));
        acceptance.registerProviderAcceptedEffect(humanId, settlement => { primarySettlement = settlement; },
            representedInputs.map(input => ({ localId: input.localInputId, userMessageSeq: input.userMessageSeq })));
        for (const { localInputId, userMessageSeq } of representedInputs) {
            acceptance.registerProviderAcceptedEffect(localInputId, settlement => {
                prepared?.acknowledgeAccepted({ kind: 'admitted_input', localInputId, userMessageSeq }, settlement);
            });
            queue.discardMatching(message => message.localId === localInputId
                && (message.fileReviewNote !== undefined || Boolean(message.followDeliveries?.some(item => item.localInputId === localInputId))));
        }
        const unbind = bindSessionProviderInputOutcome({ runtime, observe: acceptance.observeProviderInputOutcome,
            wakePendingMaterialization: () => client.wakePendingMaterialization() });
        try {
            const turnId = `turn-${humanId}`;
            expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: { v: 1, action: 'begin',
                sessionId: session.id, turnId, startingInputId: humanId, mutationId: randomUUID(), observedAt: Date.now() } }))
                .toMatchObject({ ok: true, didApply: true });
            client.markPendingProviderInputDispatched([humanId, ...representedIds]);
            await runtime.sendTurnPrompt(prompt, { localId: humanId, turnId });
            if (scenario === 'reconnect-after-dispatch') {
                expect(await readQuiet()).toMatchObject({
                    deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain',
                });
                expect(await readHuman()).toMatchObject({
                    deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain',
                });
                expect(primarySettlement).toBeUndefined();
                return;
            }
            expect(primarySettlement).toBeDefined();
            await primarySettlement;
            expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId: humanId } })).toBe(1);
            expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: humanId } })).toBe(0);
            if (scenario === 'omitted') {
                expect(queue.getContextOnlyMessages().map(message => message.localId)).toEqual([quietId]);
                expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                    sessionId: session.id, localId: quietId } } })).toMatchObject({ status: 'queued' });
                expect(await inTx(tx => hasCanonicalFollowProviderInputAcceptanceInTx(tx, {
                    destinationSessionId: session.id, localInputId: quietId,
                    userMessageSeq: null, requireProviderAccepted: true }))).toBe(false);
            } else {
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: quietId } })).toBe(0);
                expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId: quietId } })).toBe(1);
                if (scenario !== 'file-review') await waitForCondition(async () => {
                    const edge = await db.sessionFollowEdge.findUniqueOrThrow({ where: { managerSourceSessionId: source.id } });
                    return finishedSourceTurn ? edge.deliveredTurnId === finishedSourceTurn.id : edge.deliveredTranscriptSeq === 1;
                }, { timeoutMs: 5_000, intervalMs: 10, label: 'exact quiet original native-accepted Follow ACK' });
            }
        } finally {
            unbind();
            await runtime.resetOrDisposeRuntime();
        }
    });

    it.each(['failed', 'lost', 'blocked', 'historical', 'recovered', 'recovery-lost', 'rejected', 'metadata-only-hard-cap', 'retired-model'] as const)('settles only witnessed consumption (%s)', async scenario => {
        harness.resetEnv();
        if (scenario === 'metadata-only-hard-cap') vi.stubEnv('HAPPIER_ACP_TURN_HARD_CAP_TIMEOUT_MS', '250');
        const authentication = createPresentUserSessionAccessAuthentication();
        const accountSecret = new Uint8Array(32).fill(7);
        const metadata = createTestMetadata({ path: harness.baseDir });
        const owner = await db.account.create({ data: createSignedAccountContentBinding(
            tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(accountSecret)).publicKey) });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const credentials = { token, encryption: { type: 'legacy' as const, secret: accountSecret } };
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
        if (resource.mode !== 'e2ee') throw new Error('Expected encrypted fixture');
        const sessionKey = resource.dataKey;
        const sealInput = (text: string) => encodeBase64(encrypt(sessionKey, 'dataKey', { role: 'user', content: { type: 'text', text } }));
        const session = await db.session.create({ data: { tag: randomUUID(), accountId: owner.id,
            metadata: encodeBase64(encrypt(sessionKey, 'dataKey', metadata)) } });
        if (scenario === 'retired-model') {
            expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, { sessionId: session.id,
                recipientAccountId: owner.id, encryptedDataKey: decodeBase64(resource.dataEncryptionKey),
                markRecipientChanged: false }))).toMatchObject({ ok: true });
        }
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const client = new ApiSessionClient(token, {
            id: session.id, seq: 0, encryptionMode: 'e2ee', encryptionKey: sessionKey, encryptionVariant: 'dataKey',
            metadata, metadataVersion: 0, agentState: null, agentStateVersion: 0,
        }, {
            metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
            localMachineId: machine.id,
            initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                sessionId: session.id, agentRuntimeApplicability: 'supported',
            })],
            transport: { serverId: 'consumed-input-home', serverUrl: origin, resolveToken: async () => token,
                createSessionSocketTransport: binding => createSessionSocketTransport({ ...binding, token, serverUrl: origin,
                    accessKeyBinding: 'preestablished' }) },
        });
        clients.add(client);
        expect(await client.claimCurrentSessionPublisherAuthorityForStartup()).toMatchObject({ status: 'claimed' });
        await client.updateRuntimeActivityProjection({ runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 });
        const localId = `consumed-${randomUUID()}`;
        const retryLocalId = `${localId}-retry`;
        const responseReleasePath = join(harness.baseDir, `recovery-response-${session.id}`);
        const attemptsPath = join(harness.baseDir, `model-attempts-${session.id}`);
        const target = 'agent:happier.agent.custom-acp/custom-acp:definition:qa-fixture';
        const retired = { agentTargetKey: target, providerConnectionId: null, modelId: 'retired' } as const;
        const chosen = { ...retired, modelId: 'local' };
        const later = { ...retired, modelId: 'other' };
        const persistModelChoice = async (selection: typeof retired | typeof chosen) => {
            const candidate = createModelIntentMetadataCasCandidate({ selection });
            await client.updateMetadata(candidate.update);
            const { accepted, updatedAt } = candidate.readState();
            expect(accepted).toBe(true);
            expect(resolveModelSelectionIntentFromSessionMetadata(client.getMetadataSnapshot(), target))
                .toMatchObject({ selection, updatedAt });
        };
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
            mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
        const pendingUrl = origin + '/v2/sessions/' + session.id + '/pending';
        const headers = { Authorization: 'Bearer ' + token };
        const mentionToken = '@src/index.ts';
        const promptText = (id: string) => `${mentionToken} ${id}`;
        const mention = { kind: 'happier.file', ref: 'file:src/index.ts', token: mentionToken, start: 0, end: mentionToken.length };
        const attachment = { id: 'report', name: 'report.txt', path: '.happier/uploads/messages/again/report.txt', sizeBytes: 42 };
        const enqueueModel = async (id: string, model: typeof retired | typeof later) => {
            const host = buildTrustedHostSessionInputAdmissionV1('ui');
            const meta = withSessionMessageModelSelectionV1(withSessionInputRequestV1(
                {
                    [SESSION_MESSAGE_PROVENANCE_META_KEY]: host.provenance,
                    permissionMode: 'read-only',
                    happier: { kind: 'attachments.v1', payload: { attachments: [attachment] } },
                    happierStructuredInputV1: { v: 1, mentions: [mention] },
                }, host.request),
            { v: 1, updatedAt: 1, ref: model });
            const ciphertext = encodeBase64(encrypt(sessionKey, 'dataKey', {
                role: 'user', content: { type: 'text', text: promptText(id) }, meta,
            }));
            expect((await axios.post(pendingUrl, {
                localId: id, messageRole: 'user', ciphertext, requestedAction: { v: 1, kind: id === localId ? 'send_now' : 'enqueue' },
            }, { headers })).data).toMatchObject({ didWrite: true });
        };
        const request = { actorUserId: owner.id, sessionId: session.id, localId, authentication };
        if (scenario === 'retired-model') {
            // Recover a saved picker choice in a runner without the picker's in-memory command.
            // This coordinator is only used to read the retry choice; the native ACP session below applies it.
            const unexpectedTransition = async (): Promise<never> => { throw new Error('Expected a model read only'); };
            const coordinator = createSessionModelTransitionCoordinator({
                runId: session.id, agentTargetKey: target, initialActiveTargetConfirmed: true,
                initialActiveTarget: {
                    selection: retired, policy: 'live', providerBinding: null,
                    sessionBindingMetadata: null, runtimeBindingBasis: null, revalidateBeforeEffect: async () => true,
                },
                readModelSelectionIntent: () => {
                    const intent = resolveModelSelectionIntentFromSessionMetadata(client.getMetadataSnapshot(), target);
                    return intent?.selection ? { v: 1, ref: intent.selection, updatedAt: intent.updatedAt } : null;
                },
                isCurrentRun: () => true, checkCurrentPublisherAuthority: () => client.checkCurrentPublisherAuthority(),
                authorize: unexpectedTransition, publishIntent: unexpectedTransition, applyRuntime: unexpectedTransition,
                publishActive: unexpectedTransition, revokeActiveSelectionProof: unexpectedTransition,
                fencePromptAdmission: unexpectedTransition, clearPromptAdmission: unexpectedTransition,
                transferPromptAdmission: unexpectedTransition,
            });
            await persistModelChoice(retired);
            registerPermissionModeMessageQueueBinding({ session: client, queue, agentTargetKey: target,
                getCurrentPermissionMode: () => 'default', getCurrentPermissionModeUpdatedAt: () => 10, setCurrentPermissionMode() {},
                inFlightSteer: {
                    readActiveModelSelection: coordinator.readEffectiveModelSelection,
                    readArmedModelSelection: coordinator.readArmedSelection,
                    readSavedNativeModelSelection: coordinator.readSavedNativeSelection,
                    isTurnInFlight: () => false, supportsInFlightSteer: () => false,
                    steerText: async () => {}, registerProviderAcceptedEffect() {},
                },
            });
            await enqueueModel(localId, retired);
        } else expect(await enqueuePendingMessage({ ...request, ciphertext: sealInput('original-input'), requestedAction: { v: 1, kind: 'send_now' } })).toMatchObject({ ok: true });
        expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force',
            deliveryTiming: 'after_foreground_ready' })).toMatchObject({ type: 'materialized', localId });
        if (scenario === 'blocked' || scenario === 'historical') {
            // Handing the input over already wrote its transcript row; later exact acceptance
            // must upgrade that row, without copying input or changing its schema.
            expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId } })).toBe(1);
            expect(await blockPendingDelivery({ ...request, reason: 'delivery_outcome_uncertain' })).toMatchObject({ ok: true });
        }
        expect(await deletePendingMessage({ ...request, withdraw: true })).toMatchObject({ ok: true, outcome: 'delivery_unknown' });
        if (scenario === 'historical') {
            // An exited producer cannot recreate its missing acceptance. Existing
            // explicit human settlement retires confirmed historical consumption
            // without dispatching the original input again or rewriting history.
            expect(await markPendingDeliveryHandled(request)).toMatchObject({ ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0 });
            expect(await deletePendingMessage({ ...request, withdraw: true })).toMatchObject({ outcome: 'already_delivered', pendingCount: 0 });
            expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId } })).toBe(1);
            expect(await enqueuePendingMessage({ ...request, localId: `${localId}-retry`, ciphertext: sealInput('new-user-retry'),
                requestedAction: { v: 1, kind: 'send_now' } })).toMatchObject({ ok: true, pendingCount: 1, pendingBlockedCount: 0 });
            return;
        }

        // Only the external ACP process is simulated. Its output and typed request
        // error pass through the real transport, producer and host lifecycle.
        const script = writeAcpTestAgentScript({ dir: harness.baseDir, fileName: `consumed-${scenario}.mjs`, source: `
            import { createInterface } from 'node:readline';
            import { appendFileSync, existsSync } from 'node:fs';
            let model = 'retired';
            const modelOptions = () => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model,
                options: ['retired', 'local', 'other'].map(value => ({ value, name: value })) }];
            const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
            let promptCount = 0;
            for await (const line of createInterface({ input: process.stdin })) {
                const request = JSON.parse(line);
                if (request.method === 'initialize') send({ id: request.id, result: { protocolVersion: 1, agentCapabilities: {} } });
                else if (request.method === 'session/new') send({ id: request.id, result: { sessionId: 'provider-consumed',
                    ...(${JSON.stringify(scenario)} === 'retired-model' ? { configOptions: modelOptions() } : {}) } });
                else if (request.method === 'session/set_config_option') {
                    model = request.params.value;
                    send({ id: request.id, result: { configOptions: modelOptions() } });
                }
                else if (request.method === 'session/prompt') {
                    promptCount += 1;
                    if (${JSON.stringify(scenario)} === 'retired-model') {
                        appendFileSync(${JSON.stringify(attemptsPath)}, JSON.stringify([model, request.params.prompt[0]?.text]) + '\\n');
                        if (model === 'retired') send({ id: request.id, error: {
                            code: -32602, message: 'Model retired does not exist', data: { reason: 'model_not_found', modelId: model },
                        } });
                        else {
                            send({ method: 'session/update', params: { sessionId: request.params.sessionId,
                                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply from ' + model } } } });
                            send({ id: request.id, result: { stopReason: 'end_turn' } });
                        }
                        continue;
                    }
                    if (${JSON.stringify(scenario)} === 'metadata-only-hard-cap') {
                        const metadata = () => {
                            for (const update of [{ sessionUpdate: 'current_mode_update', currentModeId: 'metadata-only-mode' },
                                { sessionUpdate: 'config_option_update', configOptions: [] }]) {
                                send({ method: 'session/update', params: { sessionId: request.params.sessionId, update } });
                            }
                        };
                        metadata();
                        setInterval(metadata, 20);
                        // Neither session/prompt nor session/cancel gets a reply.
                        // The existing hard cap must settle unknown custody itself.
                        continue;
                    }
                    if (${JSON.stringify(scenario)} === 'lost') process.exit(17);
                    if (promptCount > 1) {
                        if (${JSON.stringify(scenario)} === 'recovery-lost') process.exit(17);
                        send({ method: 'session/update', params: { sessionId: request.params.sessionId,
                            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'recovered provider reply' } } } });
                        // Hold the external response until the host proves it has
                        // delivered the reply and settled exact successor custody.
                        const release = setInterval(() => {
                            if (!existsSync(${JSON.stringify(responseReleasePath)})) return;
                            clearInterval(release);
                            send({ id: request.id, result: { stopReason: 'end_turn' } });
                        }, 10);
                        continue;
                    }
                    if (${JSON.stringify(scenario)} !== 'rejected') send({ method: 'session/update', params: { sessionId: request.params.sessionId,
                        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial provider reply' } } } });
                    send({ id: request.id, error: { code: ${scenario === 'rejected' ? -32602 : -32603}, message: 'Cannot connect to API after output' } });
                }
            }
        ` });
        const signal = new AbortController().signal;
        const publications = createNativeAgentSessionPublications({ agentId: 'custom-acp', session: client, signal,
            isCurrent: () => true, supportsInFlightSteer: false });
        const media = createPluginSessionMediaHostAdapter({ agentId: 'custom-acp', readActiveScope: () => ({
            sessionId: session.id, rootPath: harness.baseDir,
            sendAgentSessionMediaCommitted: (provider, request) => client.sendAgentSessionMediaCommitted(provider, request),
        }) });
        const providerSession = await createPublicAcpSession({ kind: 'create', sessionId: session.id, cwd: harness.baseDir }, {
            transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture-acp' } },
        }, {
            pluginId: 'fixture.acp', agentId: 'custom-acp', signal, isCurrent: () => true,
            systemTools: { resolve: async () => ({ toolId: 'fixture-acp', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
            models: publications.services.models, modes: publications.services.modes,
            interactions: { request: async () => { throw new Error('No ACP permission request expected'); } },
            media: media.forAuthorizedSession(session.id, root => root === harness.baseDir),
        });
        const events: AgentSessionRuntimeEvent[] = [];
        const turn = createSessionTurnLifecycle({ agentId: 'custom-acp', onAcceptedTurnLifecycle: async () => {}, session: client });
        // This newTurn-only fixture selects no direct-control capabilities. The
        // runtime's direct-control context consumes only its real cancellation signal.
        const context = { signal } as AgentSessionRuntimeContext;
        const runtime = createNativeAgentSessionOperations(providerSession, session.id, undefined, undefined, undefined,
            undefined, undefined, {
                context, cwd: harness.baseDir, connectedAccounts: [],
                capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
                cancellation: { declared: false }, configuration: { declared: false }, manualCompaction: { declared: false },
            }, publications, [], {
                onTurnTerminal: () => undefined,
                getCommittedUserMessageSeq: localId => client.getCommittedUserMessageSeq(localId),
                subscribeCommittedUserMessageSeq: listener => client.subscribeCommittedUserMessageSeq(listener),
                subscribePendingProviderInputRetirement: listener => client.subscribePendingProviderInputRetirement(listener),
            });
        const unbindOutcome = bindSessionProviderInputOutcome({
            runtime,
            observe: createSessionProviderInputOutcomeNormalizer({ getTarget: () => client }),
            wakePendingMaterialization: () => client.wakePendingMaterialization(),
        });
        const unsubscribe = runtime.subscribeRuntimeEvents(raw => {
            const event = AgentSessionRuntimeEventV1Schema.parse(raw);
            events.push(event);
            turn.observeRuntimeEvent(event);
        });
        try {
            if (scenario === 'retired-model') {
                const pending = (id: string) => db.sessionPendingMessage.findUnique({
                    where: { sessionId_localId: { sessionId: session.id, localId: id } },
                });
                const waitForModelRefusal = () => waitForCondition(async () => (await pending(localId))?.deliveryState === 'blocked',
                    { timeoutMs: 5_000, intervalMs: 10, label: 'native model refusal stored at the Home' });
                let modelRevision = 0;
                const dispatch = async (turnId: string, expectedLocalId: string) => {
                    const input = await waitForNextPermissionModeMessage({ messageQueue: queue, session: client,
                        abortSignal: AbortSignal.timeout(5_000), pendingQueueDeliveryTiming: 'after_foreground_ready' });
                    if (!input || !input.mode.modelSelection || !input.message.localId) throw new Error('Pending input had no authored model');
                    expect(input).toMatchObject({
                        message: { localId: expectedLocalId, attachments: [attachment], structuredInput: { mentions: [mention] } },
                    });
                    const nextModel = input.mode.modelSelection.modelId;
                    const configured = await providerSession.updateConfiguration({
                        mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: null, updatedAtMs: 0 },
                        model: { value: nextModel, updatedAtMs: ++modelRevision, selectionSource: 'explicit' }, options: {},
                    });
                    expect(configured).toMatchObject({ status: 'applied' });
                    await runtime.sendTurnPrompt(input.message.text, { localId: input.message.localId, turnId });
                    return input.mode.permissionMode;
                };
                const readAttempts = async () => (await readFile(attemptsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
                expect(await dispatch('retired-model-first', localId)).toBe('read-only');
                await waitForModelRefusal();
                const refused = await pending(localId);
                expect(refused).toMatchObject({
                    authorAccountId: owner.id,
                    deliveryBlockedReason: 'provider_unavailable_before_acceptance',
                    deliveryFailure: { failureCause: { code: 'provider_model_not_found' } },
                });
                expect(await readAttempts()).toEqual([['retired', promptText(localId)]]);
                await enqueueModel(retryLocalId, later);
                const sendAgain = async () => {
                    expect((await axios.patch(pendingUrl + '/' + localId + '/action', {
                        requestedAction: { v: 1, kind: 'send_now' },
                    }, { headers })).data).toMatchObject({ didUpdate: true });
                    expect(await pending(localId)).toMatchObject({
                        requestedAction: { sentAgainAfterRefusal: true }, content: refused?.content,
                    });
                };
                await sendAgain();
                expect(await dispatch('retired-model-unchanged', localId)).toBe('default');
                await waitForModelRefusal();
                const unchangedAttempts = [['retired', promptText(localId)], ['retired', promptText(localId)]];
                expect(await readAttempts()).toEqual(unchangedAttempts);

                await persistModelChoice(chosen);
                await sendAgain();
                expect(await dispatch('retired-model-retry', localId)).toBe('default');
                await waitForCondition(async () => (await readAttempts()).length >= 3,
                    { timeoutMs: 5_000, intervalMs: 10, label: 'the retained input reaches the ACP agent after the choice' });
                const correctedAttempts = [...unchangedAttempts, ['local', promptText(localId)]];
                expect(await readAttempts()).toEqual(correctedAttempts);
                await waitForCondition(async () => (await pending(localId)) === null,
                    { timeoutMs: 5_000, intervalMs: 10, label: 'the same retained input settles' });
                expect(await dispatch('retired-model-later', retryLocalId)).toBe('read-only');
                await waitForCondition(async () => (await pending(retryLocalId)) === null,
                    { timeoutMs: 5_000, intervalMs: 10, label: 'the queued follower settles' });
                expect(await readAttempts()).toEqual([...correctedAttempts, ['other', promptText(retryLocalId)]]);
                return;
            }
            await runtime.sendTurnPrompt('reply', { localId, turnId: `turn-${localId}` });
            await waitForCondition(() => events.some(event => scenario === 'metadata-only-hard-cap'
                ? event.kind === 'input-custody-unknown' || event.kind === 'turn-failed'
                : event.kind === (scenario === 'lost' ? 'runtime-ended' : scenario === 'rejected' ? 'input-rejected' : 'turn-failed')),
                { timeoutMs: 5_000, intervalMs: 10, label: `ACP ${scenario}` });
            await client.flush();
            await turn.drainAcceptedLifecycle();
            const stored = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            if (scenario === 'rejected') {
                expect(stored).toMatchObject({ latestTurnId: null, pendingCount: 1, pendingBlockedCount: 1 });
                expect(events.some(event => event.kind === 'input-accepted' || event.kind === 'turn-start')).toBe(false);
                const source = createWorkflowOriginContextInputPort({
                    accountId: owner.id, originSessionId: session.id, machineId: machine.id,
                    storage: { execute: async () => ({ runs: [] }) },
                    resolveEncryption: async () => { throw new Error('No workflow rows'); },
                    readDispatchFact: async () => 'not_dispatched', onDispatchedInput() {},
                    onError: error => { throw error; },
                });
                publishSessionFollowWakeInvalidation();
                const queue = new MessageQueue2<string>(value => value);
                const waiting = new AbortController();
                let sourceReads = 0;
                const consumer = createSessionProviderInputConsumer({
                    messageQueue: queue,
                    session: createSessionProviderInputConsumerSessionAdapter(client),
                    beforePendingMaterialize: () => false,
                    waitForContextOnlyInputChange: signal => { sourceReads += 1; return source.waitForChange(signal); },
                    takeContextOnlyInput: async signal => { await source.take(signal); return null; },
                });
                const successor = consumer.waitForNextInput({ abortSignal: waiting.signal });
                try {
                    for (let step = 0; step < 100; step += 1) await Promise.resolve();
                    expect(sourceReads).toBe(0);
                    expect(await deletePendingMessage({ ...request, withdraw: true })).toMatchObject({ outcome: 'removed', pendingCount: 0 });
                    expect(await enqueuePendingMessage({ ...request, localId: retryLocalId, ciphertext: sealInput('new-user-retry'),
                        requestedAction: { v: 1, kind: 'send_now' } })).toMatchObject({ ok: true, pendingCount: 1, pendingBlockedCount: 0 });
                    // Direct owner fixture writes bypass route publication; refresh
                    // the real client before asking its observed drain gate.
                    await client.reconcilePendingQueueState({ force: true });
                    expect(client.getPendingQueueState()).toMatchObject({ pendingCount: 1, pendingBlockedCount: 0 });
                    expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force',
                        deliveryTiming: 'after_foreground_ready' })).toMatchObject({ type: 'materialized', localId: retryLocalId });
                    queue.pushImmediate(retryLocalId, 'mode');
                    const input = await successor;
                    expect(input?.message).toBe(retryLocalId);
                    await runtime.sendTurnPrompt('resend', { localId: input!.message, turnId: `turn-${retryLocalId}` });
                    await waitForCondition(() => events.some(event => event.kind === 'message-delta' && event.turnId === `turn-${retryLocalId}`),
                        { timeoutMs: 5_000, intervalMs: 10, label: 'rejected input successor reply' });
                    await client.flush();
                    expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ pendingCount: 0, pendingBlockedCount: 0 });
                    await writeFile(responseReleasePath, 'release');
                    await waitForCondition(() => events.some(event => event.kind === 'turn-complete' && event.turnId === `turn-${retryLocalId}`),
                        { timeoutMs: 5_000, intervalMs: 10, label: 'rejected input successor completion' });
                    await turn.drainAcceptedLifecycle();
                    expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ latestTurnStatus: 'completed', pendingCount: 0, pendingBlockedCount: 0 });
                } finally {
                    waiting.abort();
                    await successor;
                }
            } else if (scenario === 'lost' || scenario === 'metadata-only-hard-cap') {
                expect(stored).toMatchObject({ pendingCount: 1, pendingBlockedCount: 1 });
                expect(events).toContainEqual(expect.objectContaining({ kind: 'input-custody-unknown', inputIds: [localId] }));
                expect(events.some(event => event.kind === 'input-accepted' || event.kind === 'turn-start')).toBe(false);
                expect(await deletePendingMessage({ ...request, withdraw: true })).toMatchObject({ outcome: 'delivery_unknown' });
            } else {
                expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: 'partial provider reply' }));
                expect(stored).toMatchObject({ latestTurnStatus: 'failed', pendingCount: 0, pendingBlockedCount: 0 });
                expect(JSON.parse(stored.lastRuntimeIssue!)).toMatchObject({ code: 'acp_turn_failed', sanitizedPreview: 'Provider session failed' });
                expect(await deletePendingMessage({ ...request, withdraw: true })).toMatchObject({ outcome: 'already_delivered', pendingCount: 0 });
                expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId } })).toBe(1);
                expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId } })).toBe(0);
                expect(await enqueuePendingMessage({ ...request, localId: retryLocalId, ciphertext: sealInput('new-user-retry'),
                    requestedAction: { v: 1, kind: 'send_now' } })).toMatchObject({ ok: true, pendingCount: 1, pendingBlockedCount: 0 });
                if (scenario === 'recovered' || scenario === 'recovery-lost') {
                    const retryRequest = { ...request, localId: retryLocalId };
                    expect(await client.materializeNextPendingMessageSafely({ reconcileWhenEmpty: 'force',
                        deliveryTiming: 'after_foreground_ready' })).toMatchObject({ type: 'materialized', localId: retryLocalId });
                    await runtime.sendTurnPrompt('resend', { localId: retryLocalId, turnId: `turn-${retryLocalId}` });
                    if (scenario === 'recovered') {
                        await waitForCondition(() => events.some(event => event.kind === 'message-delta' && event.turnId === `turn-${retryLocalId}`),
                            { timeoutMs: 5_000, intervalMs: 10, label: 'successor reply before prompt response' });
                        await client.flush();
                        await turn.drainAcceptedLifecycle();
                        expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ pendingCount: 0, pendingBlockedCount: 0 });
                        expect(events.some(event => event.kind === 'turn-complete' && event.turnId === `turn-${retryLocalId}`)).toBe(false);
                        await writeFile(responseReleasePath, 'release');
                    }
                    await waitForCondition(() => events.some(event => event.kind === (scenario === 'recovered' ? 'turn-complete' : 'runtime-ended')),
                        { timeoutMs: 5_000, intervalMs: 10, label: `ACP ${scenario} successor` });
                    await client.flush();
                    await turn.drainAcceptedLifecycle();
                    const recovered = await db.session.findUniqueOrThrow({ where: { id: session.id } });
                    if (scenario === 'recovered') {
                        expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', turnId: `turn-${retryLocalId}`,
                            text: 'recovered provider reply' }));
                        expect(recovered).toMatchObject({ latestTurnStatus: 'completed', pendingCount: 0, pendingBlockedCount: 0 });
                        expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id, localId: retryLocalId } })).toBe(0);
                        expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId: retryLocalId } })).toBe(1);
                        expect(await deletePendingMessage({ ...retryRequest, withdraw: true })).toMatchObject({ outcome: 'already_delivered', pendingCount: 0 });
                    } else {
                        expect(recovered).toMatchObject({ pendingCount: 1, pendingBlockedCount: 1 });
                        expect(events).toContainEqual(expect.objectContaining({ kind: 'input-custody-unknown', inputIds: [retryLocalId] }));
                        expect(events.some(event => event.kind === 'input-accepted' && event.inputIds.includes(retryLocalId))).toBe(false);
                        expect(await deletePendingMessage({ ...retryRequest, withdraw: true })).toMatchObject({ outcome: 'delivery_unknown', pendingCount: 1 });
                    }
                }
            }
        } finally {
            unsubscribe();
            unbindOutcome();
            await runtime.resetOrDisposeRuntime('session_closed');
            media.dispose();
            publications.dispose();
        }
    });
});
