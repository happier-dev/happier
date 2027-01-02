import { randomBytes } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { ActionsSettingsV1Schema, SESSION_FOLLOW_ACKNOWLEDGE_EVENT_V1, SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1,
  createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  TranscriptRawAgentEventV1Schema, TranscriptRawRecordV1Schema, WorkerUpdateV1Schema,
  type SessionUpdatePostInputV1,
  type SessionRuntimeIssueV1,
  type SessionFollowSessionPendingObservationV1 } from '@happier-dev/protocol';
import { projectExecutionRunGetResponse, projectExecutionRunPublicState } from '@/agent/runtime/bridges/executionRun/publicState';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { waitForSessionInputResult } from '@/session/services/sendSessionMessage';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { runPermissionModePromptLoop, type PermissionModePromptLoopTurnOperations } from '@/agent/runtime/runPermissionModePromptLoop';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { SessionPendingAdmissionSettlementRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createSessionScopedSocket } from '@/api/session/sockets';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub } from '@/testkit/backends/apiSessionSocketHarness';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1, SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_V2,
  SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1, SessionTranscriptObservationInputSchema,
  SessionTranscriptObservationAckV1Schema, SessionTranscriptObservationCapabilityAckSchema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { createPlainSessionFixture, createSessionRecordFixture, createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { findTranscriptMessagesQueryRejection } from '@/testkit/transcript/transcriptMessagesRouteContract';
import { createSessionFollowContextReconciler } from './sessionFollowContextReconciler';
import { deriveExecutionRunTurnAnswerId } from '@/agent/runtime/bridges/executionRun/executionRunWorkerUpdate';
import { createReturnedFollowAnswers } from './returnedFollowAnswers';
import { createSessionFollowSourceHydrator } from './sessionFollowSourceHydrator';
import { createSessionFollowSourceMaterialResolver } from './sessionFollowSourceMaterialResolver';
import type { RawTranscriptRow } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import type { StoredCredentials } from '@/persistence';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { isSessionFollowFrontierEqualV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { SessionFollowAcknowledgeRequestV1Schema, SessionFollowObservePendingRequestV1Schema,
  type SessionFollowObservePendingRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { classifyWorkerUpdateEventV1, composeExecutionRunWorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SessionFollowInputV1Schema, resolveExecutionRunFollowOccurrenceV1, resolveSessionFollowTurnEventV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
// Socket.IO and HTTP are network boundaries; all internal owners remain real.
vi.mock('socket.io-client', () => ({ io: mockIo }));
const workerId = 'cworker0000000000000000000';
const waitedInputLocalId = 'worker-input';
const sessionWaitInput = { actionId: 'session.message.send', input: { sessionId: workerId, message: 'Please answer', reply: 'wait' } };
const origin = 'http://worker-producer.test';
const cleanups: Array<() => Promise<void>> = [];
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 }))); });
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllGlobals(); });

async function fixture(status: 'completed' | 'failed' | 'cancelled' | 'running' | 'waiting', pendingReviewRuns = 0, restricted = false,
  encryptionMode: 'plain' | 'e2ee' = 'plain',
  runtimeIssueV1?: SessionRuntimeIssueV1, overlap = false, workspace?: string,
  sourceProjectionStatus?: () => 404 | 200) {
  const secret = randomBytes(32);
  const credentials: StoredCredentials = { token: workspace
    ? `header.${Buffer.from(JSON.stringify({ sub: 'worker-owner' })).toString('base64url')}.signature` : 'lead-own-grant',
    encryption: encryptionMode === 'e2ee' ? { type: 'legacy', secret } : null };
  const ctx = { encryptionKey: secret, encryptionVariant: 'legacy' as const };
  const sourceCtx = restricted && encryptionMode === 'e2ee'
    ? { encryptionKey: randomBytes(32), encryptionVariant: 'dataKey' as const } : ctx;
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } });
  const witness = { mode: 'e2ee' as const, version: 1,
    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
  const observation: SessionFollowSessionPendingObservationV1 = {
    sourceSessionId: workerId, destinationSessionId: 'lead', relation: 'manager', attachedAt: 100, policy: { preset: 'everything' as const },
    delivered: { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null },
    observed: { transcriptSeq: 1, readyEventSeq: 1, agentStateVersion: 0,
      turn: status === 'running' ? null : { id: 'worker-turn', status } },
  };
  const observations: SessionFollowSessionPendingObservationV1[] = [observation, ...(overlap ? [{
    sourceSessionId: workerId, destinationSessionId: 'lead', relation: 'follower' as const, policy: { preset: 'quiet' as const },
    delivered: { ...observation.delivered }, observed: observation.observed,
  }] : [])];
  const terminalTurn = status === 'completed' || status === 'failed' || status === 'cancelled'
    ? { id: 'worker-turn', status } : null;
  const admission = terminalTurn ? { localInputId: 'terminal-follow-input',
    delivery: SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
      original: { sourceSessionId: workerId, sourceTurn: terminalTurn }, event: resolveSessionFollowTurnEventV1(terminalTurn) }) } : null;
  const followDeliveries = admission ? [{ ...admission, userMessageSeq: 1 }] : [];
  const followedRuns: Array<{ localInputId: string; delivery: ReturnType<typeof SessionFollowInputV1Schema.parse>;
    update: ReturnType<typeof composeExecutionRunWorkerUpdateV1> }> = [];
  const workspaceMetadata = workspace ? createTestMetadata({ path: workspace, host: 'host', machineId: 'worker-machine' }) : undefined;
  const metadata = workspaceMetadata ?? { path: '/worker', host: 'host' };
  const row = createSessionRecordFixture({ id: workerId, seq: 1, encryptionMode,
    metadata: encryptionMode === 'e2ee' ? encryptSessionPayload({ ctx: sourceCtx, payload: metadata }) : JSON.stringify(metadata), active: true,
    activeAt: Date.now(), updatedAt: Date.now(), latestTurnStatus: status === 'running' ? 'in_progress' : status,
    latestTurnStatusObservedAt: Date.now(), latestReadyEventSeq: 1,
    latestTurnId: 'worker-turn', ...(runtimeIssueV1 ? { lastRuntimeIssue: runtimeIssueV1 } : {}),
    manager: { sessionId: 'lead' }, pendingReviewRuns, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 });
  const app = fastify();
  const features = FeaturesResponseSchema.parse({ features: {
    sessions: { enabled: true, autonomousExchange: { enabled: true } },
  }, capabilities: { session: {
    runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 4 }, publisherAuthority: { protocolVersion: 1 },
  } } });
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.pathname === '/v1/features/authenticated' && workspace) {
      return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_worker_home' } } });
    }
    return url.pathname === '/v1/features' ? Response.json(features) : new Response('{}', { status: 404 });
  }));
  app.get('/v1/auth/ping', async () => ({ ok: true }));
  const leadMessages: (RawTranscriptRow & { seq: number })[] = [];
  const finalText = { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'Actual final result' } } };
  const messages: (RawTranscriptRow & { seq: number })[] = [{ id: 'worker-message-1', seq: 1, localId: null, createdAt: 1,
    content: encryptionMode === 'e2ee' ? { t: 'encrypted', c: encryptSessionPayload({ ctx: sourceCtx, payload: finalText }) } : { t: 'plain', v: finalText } }];
  app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture(
    encryptionMode === 'e2ee' ? witness : { mode: 'plain' }));
  app.get('/v1/account/encryption', async () => ({ mode: encryptionMode, updatedAt: 1 }));
  app.get('/v2/sessions/:id', async (request) => {
    expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
    return { session: row };
  });
  if (sourceProjectionStatus && admission) {
    const sender = buildTrustedHostSessionInputAdmissionV1('agent');
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'account', sessionRelationship: 'owner',
      admittedTarget: { homeId: 'worker-home', accountId: 'account', sessionId: 'lead',
        machineId: 'worker-machine', installationId: 'installation' }, followDeliveryV1: admission.delivery,
    });
    const input = { role: 'user', content: { type: 'text', text: '' }, meta: {
      happierInputRequestV1: { ...sender.request, followDeliveryV1: admission.delivery },
      happierProvenanceV1: sender.provenance,
    } };
    app.get(`/v2/sessions/lead/messages/by-local-id/${admission.localInputId}`, async () => ({ message: {
      id: 'terminal-follow-message', seq: 1, localId: admission.localInputId, createdAt: 1, updatedAt: 1,
      messageRole: 'user', inputAdmissionReceipt,
      content: encryptionMode === 'e2ee' ? { t: 'encrypted', c: encryptSessionPayload({ ctx, payload: input }) }
        : { t: 'plain', v: input },
    } }));
  }
  const workerInputPath = `/v2/sessions/${workerId}/messages/by-local-id/${waitedInputLocalId}`;
  app.get(workerInputPath, async () => ({ message: {
    id: 'worker-input-message', seq: 1, createdAt: 1, updatedAt: 1, localId: waitedInputLocalId,
    content: encryptionMode === 'e2ee' ? { t: 'encrypted', c: encryptSessionPayload({ ctx: sourceCtx, payload: { role: 'user' } }) }
      : { t: 'plain', v: { role: 'user' } },
  } }));
  app.get(`${workerInputPath}/reply`, async () => ({ v: 1, status: 'available', progress: {
    v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'worker-turn',
    outcome: { kind: 'answer', result: { sessionId: workerId, messageId: messages[0]!.id } },
  } }));
  const artifactWrites: string[] = [];
  app.get('/v1/artifacts/:id', async (_request, reply) => reply.code(404).send({ error: 'artifact_not_found' }));
  app.post<{ Body: { id: string } }>('/v1/artifacts', async request => {
    artifactWrites.push(request.body.id);
    expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
    return { success: true, id: request.body.id, headerVersion: 1, bodyVersion: 1 };
  });
  app.get<{ Params: { id: string } }>('/v1/sessions/:id/messages', async (request, reply) => {
    const query = new URL(request.url, origin).searchParams;
    const rejected = findTranscriptMessagesQueryRejection(query);
    if (rejected) return reply.code(400).send({ error: rejected });
    const messageId = query.get('messageId');
    const limit = messageId === null ? Number(query.get('limit')) : 1;
    const after = query.get('afterSeq');
    const before = query.get('beforeSeq');
    const transcript = (request.params.id === 'lead' ? leadMessages : messages)
      .filter(message => messageId === null || message.id === messageId);
    const selected = after !== null ? transcript.filter(message => message.seq > Number(after))
      : transcript.filter(message => before === null || message.seq < Number(before)).reverse();
    const page = selected.slice(0, limit).map((message) => ({
      ...message, id: message.id ?? `worker-message-${message.seq}`,
    }));
    const hasMore = selected.length > limit;
    return SessionMessagesPageV1Schema.parse({ messages: page, hasMore,
      nextAfterSeq: after !== null && hasMore ? page.at(-1)?.seq : null,
      nextBeforeSeq: after === null && hasMore ? page.at(-1)?.seq : null });
  });
  app.post('/v2/sessions/:id/follows/source-projection', async (request, reply) => {
    if (sourceProjectionStatus?.() === 404) return reply.code(404).send({ error: 'session_follow_source_unavailable' });
    expect(request.body).toMatchObject({ sourceSessionId: workerId,
      ...(admission ? { localInputId: admission.localInputId } : { relation: 'manager', attachedAt: 100 }),
      readMode: 'incremental', observedTranscriptSeq: observation.observed.transcriptSeq });
    const body = request.body as { afterTranscriptSeq: number; limit: number; localInputId?: string };
    const admittedIssue = body.localInputId ? runtimeIssueV1 ?? null : row.lastRuntimeIssue;
    const selected = messages.filter(message => message.seq > body.afterTranscriptSeq);
    return { v: 1, futureEnvelopeField: true, source: { id: row.id, encryptionMode: row.encryptionMode, metadata: row.metadata, metadataLayoutVersion: 0,
      archivedAt: null, createdAt: row.createdAt, updatedAt: row.updatedAt, active: row.active, activeAt: row.activeAt,
      thinking: false, thinkingAt: null, latestTurnStatus: row.latestTurnStatus,
      latestTurnId: row.latestTurnId, lastRuntimeIssue: admittedIssue,
      latestTurnStatusObservedAt: row.latestTurnStatusObservedAt, latestReadyEventSeq: row.latestReadyEventSeq,
      latestReadyEventAt: null, meaningfulActivityAt: null, agentStateVersion: row.agentStateVersion, pendingReviewRuns: row.pendingReviewRuns },
      messages: selected.slice(0, body.limit), hasMore: selected.length > body.limit };
  });
  const restore = installAxiosFastifyAdapter({ app, origin });
  const acknowledgements: unknown[] = [];
  const followObserveRequests: SessionFollowObservePendingRequestV1[] = [];
  const acknowledgementState: { accepted: boolean; failBeforeCommit: boolean; publisherGeneration: string;
    beforeAcknowledge?: (relation: 'manager' | 'follower') => Promise<void> } = {
      accepted: true, failBeforeCommit: false, publisherGeneration: '1',
    };
  const runtimeActivityHome = createSessionRuntimeActivityHomeStub({ machineId: 'worker-machine' });
  const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    const activity = runtimeActivityHome.answer(event, payload);
    if (activity !== null) return activity;
    if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
      return SessionTranscriptObservationCapabilityAckSchema.parse({ ok: true, capability: SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_V2 });
    }
    if (event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1) {
      const request = SessionTranscriptObservationInputSchema.parse(payload);
      expect([workerId, 'lead']).toContain(request.sessionId);
      const content = SessionStoredMessageContentSchema.parse(request.content);
      if (content.t !== 'plain') throw new Error('Expected plain producer fixture');
      const target = request.sessionId === workerId ? messages : leadMessages;
      const alreadyCommitted = target.find(row => row.localId === request.localId);
      if (alreadyCommitted) return SessionTranscriptObservationAckV1Schema.parse({ ok: true, status: 'observed',
        id: `message-${alreadyCommitted.seq}`, seq: alreadyCommitted.seq, localId: request.localId,
        didWrite: false, ingestedAt: alreadyCommitted.createdAt });
      const seq = request.sessionId === workerId ? observation.observed.transcriptSeq + 1 : target.length + 1;
      target.push({ seq, createdAt: seq, localId: request.localId, messageRole: request.messageRole, content });
      if (request.sessionId === workerId) {
        observation.observed = { ...observation.observed, transcriptSeq: seq };
        for (const route of observations) route.observed = observation.observed;
        row.seq = seq;
      }
      return SessionTranscriptObservationAckV1Schema.parse({ ok: true, status: 'observed', id: `message-${seq}`,
        seq, localId: request.localId, didWrite: true, ingestedAt: Date.now() });
    }
    if (sourceProjectionStatus && admission && event === 'session-pending-admission-settlement-v1') {
      const input = SessionPendingAdmissionSettlementRequestV1Schema.parse(payload);
      expect(input).toMatchObject({ localId: admission.localInputId, decision: { kind: 'admit' } });
      return { v: 1, result: { status: 'alreadyAccepted', localId: input.localId } };
    }
    if (event === SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1) {
      const request = SessionFollowObservePendingRequestV1Schema.parse(payload);
      followObserveRequests.push(request);
      return { ok: true, v: 1, sessionId: 'lead',
        publisherGeneration: acknowledgementState.publisherGeneration, currentSourceSessionIds: [workerId],
        observations: followedRuns.length ? followedRuns.map(({ localInputId, delivery, update }) => ({
          kind: 'admitted_run_input', destinationSessionId: 'lead', localInputId, delivery,
          effectiveDelivery: 'wake', workerUpdate: update,
        }))
          : observations.filter(entry => !isSessionFollowFrontierEqualV1(entry.delivered, entry.observed))
          .map(entry => admission ? { kind: 'admitted_input', ...admission,
            sourceSessionId: workerId, destinationSessionId: 'lead', effectiveDelivery: admission.delivery.delivery,
            delivered: entry.delivered, observed: entry.observed } : { ...entry }),
        ...(request.wakeAdmission ? { wakeAdmission: { status: 'allowed', originatingDiscussion: null } } : {}) };
    }
    if (event === SESSION_FOLLOW_ACKNOWLEDGE_EVENT_V1) {
      const request = SessionFollowAcknowledgeRequestV1Schema.parse(payload);
      if ('relation' in request && request.relation === 'rule') throw new Error('Unexpected rule acknowledgement');
      acknowledgements.push(request);
      const apply = () => {
        if (acknowledgementState.failBeforeCommit) throw new Error('ACK failed before progress commit');
        if (!acknowledgementState.accepted) return { ok: false, error: 'stale_observation' };
        const route = observations.find(entry => 'relation' in request ? entry.relation === request.relation : entry === observation);
        if (!route) throw new Error('ACK names an unobserved route');
        if ('consumed' in request) route.delivered = request.consumed;
        if (admission) return { ok: true, v: 1, destinationSessionId: 'lead', localInputId: admission.localInputId,
          original: admission.delivery.original };
        if (!('consumed' in request)) throw new Error('Expected session frontier acknowledgement');
        return { ok: true, v: 1, destinationSessionId: 'lead', sourceSessionId: workerId, delivered: request.consumed };
      };
      return acknowledgementState.beforeAcknowledge?.('relation' in request ? request.relation : 'manager').then(apply) ?? apply();
    }
    return { ok: true };
  } });
  mockIo.mockImplementation((url, options) => {
    if (options?.auth?.clientType !== 'user-scoped') return socket;
    expect(new URL(url).origin).toBe(origin);
    return createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
      if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object'
        || !('method' in payload) || !('params' in payload)) throw new Error('Unexpected publication RPC');
      expect(payload.method).toBe(`${workerId}:session.update.post`);
      return { ok: true, result: await getWorkerSession().rpcHandlerManager.invokeLocal('session.update.post', payload.params, {
        localActionContext: { surface: 'cli', authority: 'present_user' },
      }) };
    } });
  });
  const leadSession = createPlainSessionFixture({ id: 'lead' });
  const session = new ApiSessionClient('lead-own-grant', encryptionMode === 'e2ee'
    ? { ...leadSession, encryptionMode: 'e2ee', encryptionKey: secret, encryptionVariant: 'legacy' }
    : leadSession, {
    metadataAuthority: { kind: 'shared_editor' },
    localMachineId: 'worker-machine',
    transport: { serverId: 'worker-home', serverUrl: origin,
      createSessionSocketTransport: ({ sessionId, machineId }) => {
        const liveSocket = createSessionScopedSocket({ token: 'lead-own-grant', sessionId, machineId, serverUrl: origin });
        return { socket: liveSocket, transport: createSocketTransportAdapter(liveSocket) };
      } },
  });
  cleanups.push(async () => { await session.close(); restore(); await app.close(); });
  const sourceMaterialResolver = restricted ? createSessionFollowSourceMaterialResolver() : null;
  if (sourceMaterialResolver) {
    if (sourceCtx.encryptionVariant === 'dataKey') {
      sourceMaterialResolver.installPreparedDataKey({ sourceSessionId: workerId, dataKey: sourceCtx.encryptionKey });
    }
    cleanups.push(async () => { sourceMaterialResolver.dispose(); });
  }
  const hydrateObservation = createSessionFollowSourceHydrator({ session, credentials, sourceMaterialResolver });
  let workerSession: ApiSessionClient | undefined;
  const getWorkerSession = () => {
    if (!workerSession) {
      const worker = createPlainSessionFixture({ id: workerId, ...(workspaceMetadata ? { metadata: workspaceMetadata } : {}) });
      workerSession = new ApiSessionClient(credentials.token, worker, {
        metadataAuthority: workspace ? { kind: 'owner', credentials } : { kind: 'shared_editor' },
        localMachineId: 'worker-machine',
        transport: { serverId: 'worker-home', serverUrl: origin,
          createSessionSocketTransport: ({ sessionId, machineId }) => {
            const liveSocket = createSessionScopedSocket({ token: credentials.token, sessionId, machineId, serverUrl: origin });
            return { socket: liveSocket, transport: createSocketTransportAdapter(liveSocket) };
          } },
      });
      cleanups.push(() => workerSession!.close());
    }
    return workerSession;
  };
  const answers = createReturnedFollowAnswers();
  const makeReconciler = (returnedFollowAnswers = answers) => {
    const reconcile = createSessionFollowContextReconciler({ session, hydrateObservation, returnedFollowAnswers, maxFollowContextUtf8Bytes: 8192 });
    return (options: Parameters<typeof reconcile>[0]) => reconcile({ ...options, followDeliveries: followedRuns.length
      ? followedRuns.map(({ delivery, localInputId }, index) => ({ delivery, localInputId, userMessageSeq: index + 1 }))
      : followDeliveries });
  };
  return { observation, observations, admission, followDeliveries, acknowledgements, acknowledgementState, row, messages, leadMessages, session, makeReconciler,
    artifactWrites,
    answers,
    waitForWorker: (signal?: AbortSignal) => runWithServerHttpBaseUrl(origin, () => waitForSessionInputResult({
      credentials, serverId: 'worker-home', idOrPrefix: workerId, localId: waitedInputLocalId, scope: 'user',
      observeReply: true, observeThroughHomeReplyWait: true, timeoutMs: 2000, signal,
      resolvedSessionTarget: { ok: true, sessionId: workerId, rawSession: row, accountEncryptionCurrentness: null,
        ...(encryptionMode === 'e2ee' ? { mode: 'e2ee', ctx: sourceCtx } as const : { mode: 'plain', ctx: null } as const) },
    })),
    followRun: (state: Pick<Parameters<typeof composeExecutionRunWorkerUpdateV1>[0], 'runId' | 'status'>, terminalEventId: string, localInputId = 'run-follow-input') => {
      const occurrence = resolveExecutionRunFollowOccurrenceV1({ sessionId: 'lead', runId: state.runId,
        status: state.status, terminalEventId });
      const entry = { localInputId, delivery: SessionFollowInputV1Schema.parse({ v: 1, ...occurrence, delivery: 'wake' }),
        update: composeExecutionRunWorkerUpdateV1({ sessionId: 'lead', runId: state.runId, status: state.status, canInspect: false }) };
      const index = followedRuns.findIndex(run => run.localInputId === localInputId);
      if (index === -1) followedRuns.push(entry);
      else followedRuns[index] = entry;
    },
    commitEvent: (event: Parameters<ApiSessionClient['enqueueSessionEventCommitted']>[0]) => getWorkerSession().enqueueSessionEventCommitted(event),
    postViaRpc: (report: unknown, callerSessionId?: string, actionRequestId?: string) => getWorkerSession().rpcHandlerManager.invokeLocal('session.update.post', report, {
      localActionContext: { surface: 'ui', authority: 'present_user', actionRequestId },
      ...(callerSessionId ? { rpcContext: { sessionActionOrigin: {
        v: 1 as const, caller: { kind: 'session' as const, sessionId: callerSessionId, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'original-turn', requestId: 'original-publication', callerPermissionMode: null,
      } } } : {}),
    }),
    postViaHomeRpc: (report: SessionUpdatePostInputV1) => getWorkerSession().rpcHandlerManager.handleRequest({
      method: `${workerId}:session.update.post`, params: report,
      authorization: { kind: 'session.write', sessionId: workerId },
    }, undefined, 'authenticated_home_socket'),
    publishViaCli: (report: SessionUpdatePostInputV1, actionRequestId?: string) => createActionExecutor(createCliActionDeps({
      token: credentials.token, credentials, sessionId: workerId, mode: 'plain', ctx: null,
      serverId: 'worker-home', serverHttpBaseUrl: origin,
    })).execute('session.update.post', report, { surface: 'cli', authority: 'present_user', actionRequestId }),
    reconcile: makeReconciler(), followObserveRequests };
}

describe('session WorkerUpdate producer through Follow', () => {
  it('commits a report from ordinary Session write RPC without creating an Account Artifact', async () => {
    const workspace = await realpath(await mkdtemp(join(tmpdir(), 'rpc-worker-report-')));
    cleanups.push(() => rm(workspace, { recursive: true, force: true }));
    await updateMachineRegistration(() => ({ machineId: 'worker-machine', accountId: 'worker-owner' }));
    await writeFile(join(workspace, 'result.md'), '# Colleague report\n');
    const f = await fixture('running', 0, false, 'plain', undefined, false, workspace);
    const file = { kind: 'workspace_file', sessionId: workerId, path: 'result.md' } as const;
    const result = await f.postViaHomeRpc({ summary: 'Colleague report', deliverables: [file] });
    expect(result).toMatchObject({ sessionId: workerId, persisted: true, localId: expect.any(String) });
    const committed = f.messages.at(-1)!;
    expect(committed).toMatchObject({ localId: (result as { localId: string }).localId });
    expect(committed.content).toMatchObject({ t: 'plain', v: { role: 'agent', content: { type: 'event', data: {
      type: 'worker-report', summary: 'Colleague report', deliverables: [{ ...file, notKept: { code: 'not_authenticated' } }],
    } } } });
    expect(f.artifactWrites).toEqual([]);
  });

  it.each([false, true])('delivers an ended question-wait turn once without stopped/finished or private question reads (restricted=%s)', async restricted => {
    const f = await fixture('waiting', 0, restricted);
    f.observation.policy = { preset: 'important' };
    // The restricted source has no AgentState or request counts. Its canonical
    // typed lifecycle alone carries this needs-you fact to the manager.
    const waiting = await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    expect(waiting?.workerUpdates).toEqual([expect.objectContaining({
      workerId, ownerState: 'needs_input', wake: 'needs_you', headline: 'Needs you',
    })]);
    expect(waiting?.wakeEventLocalId).toBeTruthy();
    expect(await waiting!.recheckAdmission(new AbortController().signal)).toBe(true);
    // The source can accept the answer between observing its frontier and
    // opening its current projection. That old wait can no longer wake anyone.
    f.row.latestTurnId = 'answer-turn';
    f.row.latestTurnStatus = 'in_progress';
    expect(await waiting!.recheckAdmission(new AbortController().signal)).toBe(false);
    f.row.latestTurnId = 'worker-turn';
    f.row.latestTurnStatus = 'waiting';
    waiting!.acknowledgeAccepted({ kind: 'context_only_wake', eventLocalId: waiting!.wakeEventLocalId! });
    await vi.waitFor(() => expect(f.observation.delivered).toEqual(f.observation.observed));
    expect(await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' })).toBeNull();

    // A later state echo is not another occurrence of the same waiting turn.
    f.row.agentStateVersion = 1;
    f.observation.observed = { ...f.observation.observed, agentStateVersion: 1 };
    expect(await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' })).toBeNull();

    // S3's returned information starts a new host turn. The old question wait
    // must not survive that begin or become a successful completion.
    f.row.latestTurnId = 'answer-turn';
    f.row.latestTurnStatus = 'in_progress';
    f.row.agentStateVersion = 2;
    f.observation.observed = { ...f.observation.observed, agentStateVersion: 2, turn: null };
    expect(await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' })).toBeNull();
  });

  // Original delivery/overlap/prefix/retry contracts run through actual Pending
  // custody in sessionFollowStalled.sqlite.composed.integration.spec.ts. Legacy
  // route observations are retained only for manager waiting/stalled facts.
  it.each(['goal-changed', 'worker-report'] as const)('does not redeliver a committed %s original through legacy route intake', async type => {
    const f = await fixture('running', 0, false, undefined, undefined, true);
    await f.commitEvent(type === 'goal-changed' ? { type } : { type, summary: 'Original finding' });
    const stored = SessionStoredMessageContentSchema.parse(f.messages.at(-1)?.content);
    if (stored.t !== 'plain') throw new Error('Expected plain original');
    expect(TranscriptRawRecordV1Schema.parse(stored.v)).toMatchObject({ role: 'agent',
      content: { type: 'event', data: { type } } });
    expect(await f.reconcile({ signal: new AbortController().signal })).toBeNull();
    expect(await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' })).toBeNull();
    expect(f.acknowledgements).toEqual([]);
  });

  it('posts an original mid-turn update through the registered source publisher with no manager', async () => {
    const f = await fixture('running');
    delete f.row.manager;
    const report = { summary: 'A finding before completion', deliverables: [
      { kind: 'workspace_file' as const, sessionId: workerId, path: 'docs/finding.md' },
      { kind: 'artifact' as const, artifactId: 'document-1' },
      { kind: 'source_item' as const, title: 'Review the inventory adjustment',
        address: { kind: 'url' as const, url: 'https://inventory.example.test/stock/42' } },
    ] };
    const requestId = 'same-update/request';
    const result = await f.postViaRpc(report, undefined, requestId);
    expect(result).toMatchObject({ sessionId: workerId, persisted: true, localId: expect.any(String) });
    const original = f.messages.at(-1);
    expect(original).toMatchObject({ seq: 2, messageRole: 'event', localId: (result as { localId: string }).localId });
    const content = SessionStoredMessageContentSchema.parse(original?.content);
    if (content.t !== 'plain') throw new Error('Expected plain original');
    expect(TranscriptRawRecordV1Schema.parse(content.v)).toMatchObject({ role: 'agent',
      content: { type: 'event', data: TranscriptRawAgentEventV1Schema.parse({ type: 'worker-report', ...report }) },
    });
    const stored = f.messages.length;
    expect(await f.postViaRpc(report, undefined, requestId)).toEqual(result);
    expect(f.messages).toHaveLength(stored);
    expect(await f.postViaRpc({ ...report, sessionId: 'another-source' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    // The bound Session cannot read a foreign caller's private approval profile.
    // RPC admission refuses it before the source publisher can run.
    expect(await f.postViaRpc(report, 'another-source'))
      .toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    expect(f.messages).toHaveLength(stored);
    const distinct = await f.postViaRpc(report, undefined, 'same-update:request');
    expect(distinct).toMatchObject({ sessionId: workerId, persisted: true, localId: expect.any(String) });
    expect(distinct).not.toEqual(result);
    expect(f.messages).toHaveLength(stored + 1);
  });
  it('posts a CLI original through the bound source RPC and retains source ownership guards', async () => {
    const f = await fixture('running');
    const report = { summary: 'CLI finding before completion', deliverables: [
      { kind: 'workspace_file' as const, sessionId: workerId, path: 'docs/cli-finding.md' },
    ] };
    const requestId = 'same-cli-update-request';
    const result = await f.publishViaCli(report, requestId);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
      sessionId: workerId, persisted: true, localId: expect.any(String),
    } });
    expect(f.messages.at(-1)?.content).toMatchObject({ t: 'plain', v: { role: 'agent',
      content: { type: 'event', data: TranscriptRawAgentEventV1Schema.parse({ type: 'worker-report', ...report }) },
    } });
    const stored = f.messages.length;
    expect(await f.publishViaCli(report, requestId)).toEqual(result);
    expect(await f.publishViaCli({ summary: 'Unowned', deliverables: [
      { kind: 'workspace_file', sessionId: 'another-source', path: 'docs/foreign.md' },
    ] })).toMatchObject({ ok: false, errorCode: 'session_update_deliverable_scope_mismatch' });
    f.row.origin = { kind: 'run_step', runId: 'workflow-run' };
    expect(await f.publishViaCli({ summary: 'Unreviewed workflow result' }))
      .toMatchObject({ ok: false, errorCode: 'session_update_run_step_requires_publish_draft' });
    expect(f.messages).toHaveLength(stored);
  });
  it.each((['plain', 'e2ee'] as const).flatMap(encryptionMode =>
    ([['completed', 'settled'], ['failed', 'failed'], ['cancelled', 'cancelled']] as const)
      .map(([status, ownerState]) => ({ encryptionMode, status, ownerState }))))(
    'projects the admitted $encryptionMode $status outcome into $ownerState without a user row', async ({ encryptionMode, status, ownerState }) => {
      const f = await fixture(status, 0, false, encryptionMode);
      const prepared = await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
      expect(prepared?.workerUpdates).toEqual([expect.objectContaining({ workerKind: 'session', workerId,
        ownerState, result: 'Actual final result', wake: status === 'completed' ? 'finished' : 'needs_you',
        transcriptPointer: { kind: 'session', sessionId: workerId, seq: 1 } })]);
      expect(classifyWorkerUpdateEventV1(prepared!.workerUpdates![0]!)).toBe(status === 'completed' ? 'finished' : 'failed_or_stopped');
      expect(prepared?.workerUpdates?.[0]).not.toHaveProperty('bucket');
      expect(prepared?.updates).toEqual([]);
      expect(prepared?.representedFollowLocalInputIds).toEqual([f.admission!.localInputId]);
      prepared?.acknowledgeAccepted({ kind: 'admitted_input', localInputId: 'another-input', userMessageSeq: 1 });
      expect(f.acknowledgements).toEqual([]);
      prepared?.acknowledgeAccepted({ kind: 'admitted_input', localInputId: f.admission!.localInputId, userMessageSeq: 1 });
      await vi.waitFor(() => expect(f.acknowledgements).toEqual([expect.objectContaining({
        localInputId: f.admission!.localInputId, acceptance: { kind: 'admitted_input', localInputId: f.admission!.localInputId, userMessageSeq: 1 },
      })]));
      expect(f.leadMessages).toEqual([]);
      expect(await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' })).toBeNull();
    },
  );
  it.each(['plain', 'e2ee'] as const)('retires only the exact answer returned to a %s waiting Agent', async mode => {
    const f = await fixture('completed', 0, false, mode);
    const reconcile = () => f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    const turn = { turnId: 'lead-turn' };
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1 });
    const deliverWait = (signal?: AbortSignal, serverId?: string) => {
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        // The Home send has already committed the fixture's input. Observe its real wait result.
        sessionSendMessage: async () => {
          const waited = await f.waitForWorker(signal);
          if (!waited.ok) return { status: 'accepted', localId: waitedInputLocalId };
          if (waited.result.kind !== 'final_text' || !waited.result.messageRef) throw new Error('Expected a worker answer with its message reference');
          const { messageRef, text } = waited.result;
          return { status: 'replied', localId: waited.localId, inputMessageRef: waited.inputMessageRef,
            outcome: { kind: 'answer', text, messageRef: serverId
              ? { ...messageRef, session: { ...messageRef.session, serverId } }
              : messageRef } };
        },
      });
      const { executeActionByToolName } = createActionToolExecutorBridge({
        executor: f.answers.wrapActionExecutor(executor, () => turn), surface: 'mcp', actionsSettings,
      });
      return dispatchBuiltInHappierTool({ toolName: 'action_execute', args: sessionWaitInput, sessionId: 'lead', surface: 'mcp',
        actionsSettings, signal, deps: { changeTitle: async () => ({ success: true }), executeActionByToolName } });
    };
    f.messages[0] = { ...f.messages[0]!, seq: 2, createdAt: 2 };
    f.observation.observed = { ...f.observation.observed, transcriptSeq: 2 };
    expect((await reconcile())?.workerUpdates).toHaveLength(1);

    await deliverWait(AbortSignal.abort());
    f.answers.settleTurn(turn.turnId, true);
    expect((await reconcile())?.workerUpdates).toHaveLength(1);
    await deliverWait(undefined, 'other-home');
    f.answers.settleTurn(turn.turnId, true);
    expect((await reconcile())?.workerUpdates).toHaveLength(1);

    const handedOver = await deliverWait();
    expect(handedOver).toMatchObject({ ok: true, result: { status: 'replied', outcome: {
      kind: 'answer', messageRef: { messageId: 'worker-message-1' },
    } } });
    f.answers.settleTurn(turn.turnId, false);
    expect((await reconcile())?.workerUpdates).toHaveLength(1);
    // Completing a new attempt must not recover evidence from the interrupted one.
    f.answers.settleTurn(turn.turnId, true);
    expect((await reconcile())?.workerUpdates).toHaveLength(1);

    await deliverWait();
    f.answers.settleTurn(turn.turnId, true);
    f.answers.settleTurn('unrelated-lead-turn', true);
    const returned = await reconcile();
    expect(returned?.withdrawnFollowLocalInputIds).toEqual([f.admission!.localInputId]);
    expect(returned?.workerUpdates ?? []).toEqual([]);
    expect((await f.makeReconciler(createReturnedFollowAnswers())({
      signal: new AbortController().signal, deliveryIntent: 'wake',
    }))?.workerUpdates).toHaveLength(1);
    f.messages[0] = { ...f.messages[0]!, id: 'independent-answer' };
    expect((await reconcile())?.workerUpdates).toHaveLength(1);
  });

  it.each([
    { title: 'start and wait in one call', action: 'start', withdrawn: true },
    { title: 'start and wait in separate calls', action: 'wait', withdrawn: true, secondRun: true },
    { title: 'a start that returns its long-lived answer', action: 'start', withdrawn: true, longLived: true },
    { title: 'a default wait that returns its long-lived answer', action: 'wait', withdrawn: true, secondRun: true, longLived: true },
    { title: 'a passive read of a settled long-lived turn', action: 'wait', passive: true, longLived: true },
    { title: 'a wait followed by an interrupted lead turn', action: 'wait', interrupted: true },
    { title: 'a wait whose deadline precedes completion', action: 'wait', timeout: true },
    { title: 'a failed Run', action: 'wait', failed: true },
    { title: 'a truncated report', action: 'wait', truncated: true },
    { title: 'no wait', action: 'none' },
  ] as const)('reconciles the exact Run completion after $title', async row => {
    const f = await fixture('completed');
    const status = 'longLived' in row ? 'running' : 'failed' in row ? 'failed' : 'succeeded';
    const inputTurns = { occurrenceId: 'provider-occurrence',
      last: { turnId: 'provider-turn', inputIds: [], state: 'completed', result: { kind: 'text', value: 'The result' } },
    } as const;
    const terminalOccurrenceId = 'longLived' in row
      ? deriveExecutionRunTurnAnswerId('run-1', inputTurns.occurrenceId, inputTurns.last.turnId)
      : 'run-completion';
    const run = { runId: 'run-1', callId: 'run-call', sidechainId: 'run-call', sessionId: 'lead', depth: 0,
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude', instructions: '',
      permissionMode: 'read_only', retentionPolicy: 'longLived' in row ? 'resumable' : 'ephemeral',
      runClass: 'longLived' in row ? 'long_lived' : 'bounded', ioMode: 'request_response',
      status, startedAtMs: 1, notifyParentOnCompletion: true,
      ...('longLived' in row ? { turnInFlight: false,
        inputTurns: { ...inputTurns, last: { ...inputTurns.last, inputIds: [] } } }
        : { finishedAtMs: 2, terminalOccurrenceId }),
      latestToolResult: { summary: 'The result', ...('truncated' in row ? { truncated: true } : {}) },
    } satisfies ExecutionRunState;
    const projectResult = () => projectExecutionRunGetResponse(run, {},
      { projectPublicState: projectExecutionRunPublicState, projectReviewFindings: async () => null });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      executionRunStart: async () => ({ runId: run.runId, callId: run.callId, sidechainId: run.sidechainId }),
      executionRunWait: async () => 'timeout' in row
        ? { ok: true, status, disposition: 'observation_timeout', runId: run.runId, result: await projectResult(),
          timeoutMs: 1000, observedAtMs: 1002, deadlineAtMs: 1001 }
        : status === 'running'
          ? { ok: true, status, disposition: 'snapshot', result: await projectResult() }
          : { ok: true, status, result: await projectResult() },
      executionRunCheckProtocolV2: async () => ({ ok: true }),
    });
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1 });
    const lead = new AbortController();
    const turn = { turnId: 'lead-turn', signal: lead.signal };
    const { executeActionByToolName } = createActionToolExecutorBridge({
      executor: f.answers.wrapActionExecutor(executor, () => turn), surface: 'mcp', actionsSettings,
    });
    const execute = (args: unknown) => dispatchBuiltInHappierTool({ toolName: 'action_execute', args, sessionId: 'lead', surface: 'mcp',
      actionsSettings, deps: { changeTitle: async () => ({ success: true }), executeActionByToolName } });
    const started = await execute({ actionId: 'execution.run.start', input: { intent: run.intent, backendTarget: run.backendTarget,
      instructions: 'Return the result.', permissionMode: run.permissionMode, retentionPolicy: run.retentionPolicy,
      runClass: run.runClass, ioMode: run.ioMode, waitForCompletion: row.action === 'start' } });
    expect(started).toMatchObject({ ok: true, result: { runId: run.runId } });
    const result = { run: { runId: run.runId, status },
      ...(status === 'running' ? {} : { terminalOccurrenceId }), latestToolResult: run.latestToolResult };
    const observed = { ok: true, status, result, ...(status === 'running' ? { disposition: 'snapshot' } : {}) };
    if (row.action === 'start') {
      expect(started).toMatchObject({ ok: true, result: { wait: observed } });
    } else if (row.action === 'wait') {
      expect(await execute({ actionId: 'execution.run.wait', input: { runId: run.runId,
        ...('passive' in row ? { condition: 'change' } : {}) } })).toMatchObject({
        ok: true, result: 'timeout' in row ? { disposition: 'observation_timeout', runId: run.runId, result } : observed,
      });
    }
    const finished = { ...run, status: status === 'failed' ? 'failed' as const : 'succeeded' as const };
    f.followRun(finished, terminalOccurrenceId);
    if ('secondRun' in row) f.followRun({ runId: 'run-2', status: 'succeeded' }, 'second-completion', 'second-run-input');
    const reconcile = () => f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    const readWorkerIds = async () => (await reconcile())?.workerUpdates?.map(update => update.workerId) ?? [];
    const otherWorkers = 'secondRun' in row ? ['run-2'] : [];
    expect(await readWorkerIds()).toEqual([run.runId, ...otherWorkers]);
    if ('interrupted' in row) lead.abort();
    f.answers.settleTurn(turn.turnId, !('interrupted' in row));
    const prepared = await reconcile();
    expect(prepared?.workerUpdates?.map(update => update.workerId) ?? []).toEqual(
      'withdrawn' in row ? otherWorkers : [run.runId, ...otherWorkers]);
    if ('withdrawn' in row) {
      expect(prepared?.withdrawnFollowLocalInputIds).toEqual(['run-follow-input']);
      f.followRun(finished, 'another-completion');
      expect(await readWorkerIds()).toEqual([run.runId, ...otherWorkers]);
    }
  });

  it.each([true, false])('carries a source-owned terminal issue to the real receiver (restricted=%s)', async restricted => {
    const runtimeIssueV1: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit',
      source: 'usage_limit', occurredAt: 1000, usageLimit: { v: 1, resetAtMs: 1_800_000, retryAfterMs: null,
        quotaScope: 'provider', recoverability: 'wait' } };
    const f = await fixture('failed', 0, restricted, 'plain', runtimeIssueV1);
    const prepared = await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    expect(prepared?.workerUpdates?.[0]?.runtimeIssueV1).toEqual(runtimeIssueV1);
    expect(WorkerUpdateV1Schema.parse(prepared!.workerUpdates![0]!).runtimeIssueV1).toEqual(runtimeIssueV1);
    f.row.latestTurnId = 'later-turn';
    f.row.lastRuntimeIssue = { ...runtimeIssueV1, occurredAt: 2000 };
    const original = await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    expect(original?.workerUpdates?.[0]).toMatchObject({
      ownerState: 'failed', result: 'Actual final result', runtimeIssueV1,
    });
  });
  it('opens an admitted finished turn while a Run of a later turn is open', async () => {
    // Home admits the notice once the turn's own Runs have ended; the runner doesn't decide it again.
    const f = await fixture('completed', 1);
    expect((await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' }))?.workerUpdates?.[0]?.ownerState).toBe('settled');
  });
  it.each([
    { mode: 'plain', secondReport: false },
    { mode: 'e2ee', secondReport: false },
    { mode: 'plain', secondReport: true },
  ] as const)('delivers a recovered report in order ($mode, another report waiting: $secondReport)', async ({ mode, secondReport }) => {
    let sourceReads = 0;
    const f = await fixture('completed', 0, true, mode, undefined, false, undefined,
      () => ++sourceReads === 1 ? 404 : 200);
    const admission = f.admission;
    if (!admission) throw new Error('Expected the completed report to have a wake input');
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(JSON.stringify,
      { batcher: combinePermissionModeQueuedPrompts });
    queue.pushIsolate({
      text: '', localId: admission.localInputId, followDeliveries: f.followDeliveries,
    }, { permissionMode: 'default' });
    const laterLocalId = 'later-follow-input';
    if (secondReport) {
      const laterTurn = { id: 'later-worker-turn', status: 'completed' as const };
      queue.pushIsolate({
        text: '', localId: laterLocalId, followDeliveries: [{
          localInputId: laterLocalId, userMessageSeq: 2, delivery: SessionFollowInputV1Schema.parse({
            v: 1, delivery: 'wake', original: { sourceSessionId: 'cworker0000000000000000001', sourceTurn: laterTurn },
            event: resolveSessionFollowTurnEventV1(laterTurn),
          }),
        }],
      }, { permissionMode: 'default' });
    }
    const abort = new AbortController();
    const sendTurnPrompt = vi.fn(async () => {});
    const onPromptFailure = vi.fn();
    const runtime: PermissionModePromptLoopTurnOperations = {
      beginTurnLifecycle() {}, sendTurnPrompt, steerInFlightTurn: async () => {}, waitForTurnCompletion: async () => {},
      subscribeRuntimeEvents: () => () => {}, respondToPermission: async () => ({ delivered: true as const }), cancelTurn: async () => {},
      readSessionIdentity: () => ({ sessionId: 'native-session' }), updateSessionRuntimeConfig: async () => {},
      resetOrDisposeRuntime: async () => {},
      prepareHostContext: async input => {
        if (input.localId === laterLocalId) {
          abort.abort();
          return null;
        }
        return f.reconcile({ ...input, deliveryIntent: 'wake' });
      },
    };
    await runWithServerHttpBaseUrl(origin, () => runPermissionModePromptLoop({
      providerName: 'Test', agentMessageType: 'codex', explicitPermissionMode: undefined,
      session: f.session, messageQueue: queue, permissionHandler: { setPermissionMode() {}, reset() {} }, runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata() {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(), shouldExit: () => abort.signal.aborted, getAbortSignal: () => abort.signal,
      keepAlive() {}, setThinking() {}, sendReady() { abort.abort(); }, currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {}, formatPromptErrorMessage: String,
      registerProviderAcceptedEffect() {}, onPromptFailure,
    }));
    expect(onPromptFailure).not.toHaveBeenCalled();
    expect(sendTurnPrompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Actual final result'),
      expect.objectContaining({ localId: admission.localInputId }));
    expect(sourceReads).toBeGreaterThan(1);
  }, 20_000);

  it('hydrates a restricted Runner manager through its incremental source projection transport', async () => {
    const f = await fixture('completed', 0, true);
    expect((await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' }))?.workerUpdates).toEqual([
      expect.objectContaining({ ownerState: 'settled', result: 'Actual final result', engine: { agentId: 'codex' } }),
    ]);
  });
  it('withdraws a prepared update when its admitted source original is replaced', async () => {
    const f = await fixture('completed');
    const prepared = await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    const retry = await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    expect(prepared?.workerUpdateEvents).toEqual(retry?.workerUpdateEvents);
    f.admission!.localInputId = 'replacement-follow-input';
    f.admission!.delivery = SessionFollowInputV1Schema.parse({ ...f.admission!.delivery,
      original: { sourceSessionId: workerId, sourceTurn: { id: 'replacement-turn', status: 'completed' } } });
    f.observation.observed = { ...f.observation.observed, turn: { id: 'replacement-turn', status: 'completed' } };
    f.row.latestTurnId = 'replacement-turn';
    expect(await prepared?.recheckAdmission(new AbortController().signal)).toBe(false);
    f.followDeliveries.splice(0, 1, { ...f.admission!, userMessageSeq: 2 });
    const reattached = await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' });
    expect(reattached?.representedFollowLocalInputIds).toEqual(['replacement-follow-input']);
    expect(reattached?.workerUpdateEvents).toHaveLength(1);
    expect(reattached?.workerUpdateEvents?.[0]?.localId).not.toBe(prepared?.workerUpdateEvents?.[0]?.localId);
  });
  it('does not announce an idle newly attached worker as finished', async () => {
    const f = await fixture('completed');
    f.observation.observed.turn = null;
    f.followDeliveries.splice(0);
    expect(await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' })).toBeNull();
  });
  it.each([['lead', 'accepted'], ['other-lead', 'accepted'], ['lead', 'rejected']] as const)(
    'preserves the final original independently of a prior send (%s/%s)', async (target, status) => {
      const f = await fixture('waiting');
      f.observation.observed.transcriptSeq = 3;
      f.row.seq = 3;
      const receipt = status === 'accepted' ? { status, localId: 'send-input' }
        : { status, code: 'session_input_unauthorized' };
      f.messages.splice(0, 1, ...[
        { seq: 1, createdAt: 1, content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'tool-call', callId: 'send-1', name: 'session_message_send', input: { sessionId: target, message: 'Actual final result' } } } } } },
        { seq: 2, createdAt: 2, content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'tool-result', callId: 'send-1', output: [{ type: 'text', text: JSON.stringify({ ok: true, result: receipt }) }] } } } } },
        { seq: 3, createdAt: 3, content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'Actual final result' } } } } },
      ]);
      const update = (await f.reconcile({ signal: new AbortController().signal, deliveryIntent: 'wake' }))?.workerUpdates?.[0];
      expect(update).toMatchObject({ ownerState: 'needs_input', transcriptPointer: { kind: 'session', sessionId: workerId, seq: 3 } });
      expect(update?.result).toBe('Actual final result');
    },
  );
});
