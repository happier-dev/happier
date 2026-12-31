import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentSessionRuntime, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';

import { createTestApiSessionClient as createAccountTestClient } from '@/testkit/backends/createTestApiSessionClient';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '@/ui/logger';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import { createPlainSessionFixture, createSessionRecordFixture, createAccountEncryptionCurrentnessFixture, createSessionClientWithMetadata } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import type { RuntimeTurnOperations } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import {
  type ApiSessionSocketStub,
  createApiSessionSocketStub,
  resolveApiSessionSocketDefaultAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { SocketAckError } from '@/session/transport/shared/socketAck';
import { createSessionProviderInputOutcomeBinding } from '@happier-dev/agent-session-host/providerInputOutcome';
import { PendingDeliveryBlockedReasonSchema } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { PendingQueueAcceptedSettlementError } from './pendingQueueV2Transport';
import {
  ApiSessionClient,
  type ApiSessionClientOptions,
} from './sessionClient';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { SessionFollowSourceProjectionResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';
import { SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1, SESSION_FOLLOW_ACKNOWLEDGE_EVENT_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SessionPendingAdmissionSettlementRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createSessionFollowContextReconciler } from '@/agent/runtime/session/follow/sessionFollowContextReconciler';
import { createSessionFollowSourceHydrator } from '@/agent/runtime/session/follow/sessionFollowSourceHydrator';
import { createSessionFollowSourceMaterialResolver } from '@/agent/runtime/session/follow/sessionFollowSourceMaterialResolver';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permissions/bindModeQueue';
import type { UserMessage } from '@/api/types';
import { runPermissionModePromptLoop, type PermissionModePromptLoopTurnOperations } from '@/agent/runtime/runPermissionModePromptLoop';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createExecutionRunPendingInputConsumer } from '@/agent/runtime/bridges/executionRun/pending/executionRunPendingInputConsumer';
import { resolveProviderPromptWithReplaySeed } from '@/agent/runtime/replaySeed/replaySeedV1';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { createDeferred } from '@/testkit/async/deferred';
import { reloadConfiguration } from '@/configuration';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;
let signalConnection: (() => Promise<void> | void) | undefined;
let journalDirectory: string;
const clients = new Set<ApiSessionClient>();

function createTestApiSessionClient(...args: Parameters<typeof createAccountTestClient>): ApiSessionClient {
  const client = createAccountTestClient(...args);
  clients.add(client);
  client.once('local-closed', () => clients.delete(client));
  return client;
}

const resolveAcceptedMock = vi.hoisted(() => vi.fn());
const resolveAcceptedExecutionRunMock = vi.hoisted(() => vi.fn());
const blockDeliveryMock = vi.hoisted(() => vi.fn());
const listDeliveryStatusesMock = vi.hoisted(() => vi.fn());
const sendSessionMessageMock = vi.hoisted(() => vi.fn());

vi.mock('@/session/services/sendSessionMessage', () => ({
  sendSessionMessage: sendSessionMessageMock,
}));

vi.mock('./sockets', () => ({
  createUserScopedSocket: () => {
    if (!userSocketStub) throw new Error('Missing user socket stub');
    return userSocketStub as any;
  },
}));

vi.mock('./connection/createSessionSocketTransport', () => ({
  createSessionSocketTransport: () => {
    if (!sessionSocketStub) throw new Error('Missing session socket stub');
    return {
      socket: sessionSocketStub as any,
      transport: {
        connect: async () => {},
        disconnect: async () => {},
        destroy: async () => {},
        isConnected: () => sessionSocketStub?.connected === true,
        onConnected: () => () => {},
        onDisconnected: () => () => {},
        onError: () => () => {},
      },
    };
  },
}));

vi.mock('@happier-dev/connection-supervisor', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/connection-supervisor')>(),
  createManagedConnectionSupervisor: (params: { createTransport: () => unknown; onConnected?: () => Promise<void> | void }) => ({
    getState: () => ({ phase: 'online' }),
    start: async () => {
      params.createTransport();
      signalConnection = params.onConnected;
      await params.onConnected?.();
    },
    stop: async () => {},
  }),
}));

vi.mock('./pendingQueueV2Transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pendingQueueV2Transport')>();
  return {
    ...actual,
    resolveAcceptedPendingQueueV2Delivery: resolveAcceptedMock,
    resolveAcceptedPendingExecutionRunDelivery: resolveAcceptedExecutionRunMock,
    blockPendingQueueV2Delivery: blockDeliveryMock,
    listPendingQueueV2DeliveryStatusesFromServer: listDeliveryStatusesMock,
  };
});

function createTranscriptLookupHttpError(params: {
  message: string;
  status?: number;
  data?: unknown;
  code?: string;
}): Error {
  return Object.assign(new Error(params.message), {
    isAxiosError: true,
    ...(params.status !== undefined ? { response: { status: params.status, data: params.data } } : {}),
    ...(params.code ? { code: params.code } : {}),
  });
}

function markMaterializedProviderInput(client: ApiSessionClient, localId: string): void {
  const fixture = client as unknown as {
    materializationRuntime: { markPendingQueueMaterializedLocalId(inputId: string): void };
  };
  fixture.materializationRuntime.markPendingQueueMaterializedLocalId(localId);
}

// The journal can still be loading from disk while the retry clock is frozen.
async function waitForSettlementAttempt(readAttempts: () => number, expected: number): Promise<void> {
  const startedAt = performance.now();
  while (readAttempts() < expected && performance.now() - startedAt < 5_000) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(readAttempts()).toBe(expected);
}

// Load the real plugin boundary during collection so source transforms do not consume the behavior deadline.
const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../packages/plugins/claude/src/agent/runtime');
const fixtures = await import(/* @vite-ignore */ `${pluginRoot}/engine.testkit.ts`) as {
  createTerminalHostFixture(): { service: { injectUserPrompt: ReturnType<typeof vi.fn> } };
  createEventsFixture(): { service: unknown };
  createPluginContextFixture(terminal: unknown, events: unknown): unknown;
};
const leaf = await import(/* @vite-ignore */ `${pluginRoot}/terminal/unified/turnOperations.ts`) as {
  createClaudeUnifiedTerminalTurnOperations(params: unknown): { observeTerminalLifecycle(event: unknown): Promise<void>; isTurnInFlight(): boolean };
};
const native = await import(/* @vite-ignore */ `${pluginRoot}/nativeRuntime.ts`) as {
  createClaudeNativeSessionRuntimeFromOperations(operations: unknown, request: unknown, context: unknown): AgentSessionRuntime;
};

describe('ApiSessionClient provider-input settlement', () => {
  it.each([true, false])('settles the recorded post-withdrawal input when Home refuses its Turn begin (classified cause: %s)', async classified => {
    const transport = await vi.importActual<typeof import('./pendingQueueV2Transport')>('./pendingQueueV2Transport');
    resolveAcceptedMock.mockImplementation(transport.resolveAcceptedPendingQueueV2Delivery);
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event === 'session-turn-mutation') return { result: 'error' };
      if (event === 'pending-delivery-accepted-v1') return { ok: false, error: 'turn-publication-pending' };
      return resolveApiSessionSocketDefaultAck(event, payload);
    } });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    blockDeliveryMock.mockImplementation(transport.blockPendingQueueV2Delivery);
    vi.spyOn(axios, 'post').mockImplementation(async url => {
      if (String(url).endsWith('/turns/mutations')) throw createTranscriptLookupHttpError({ status: 400,
        message: 'Invalid parameters', data: { error: 'Invalid parameters', code: 'session_team_credential_binding_rejected', ...(classified ? { reason: 'access_removed' } : {}) } });
      if (String(url).endsWith('/block')) return { status: 200, data: {
        ok: true, didUpdate: true, pendingCount: 2, pendingBlockedCount: 1, pendingVersion: 3,
      } };
      throw new Error('Unexpected HTTP POST');
    });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'e180e7dc-d935-4a19-90a1-e9fe9b65ce8a';
    const turnId = 'native-turn-da3b2bdb-b307-41ee-bfa2-7615634d4b8f-2';
    markMaterializedProviderInput(client, localId);
    const claimableAfterWake: boolean[] = [];
    client.on('metadata-updated', () => {
      if (client.getPendingQueueState().known && client.shouldAttemptPendingMaterialization()) {
        claimableAfterWake.push(!client.hasPendingProviderInput(localId));
      }
    });
    try {
      await client.enqueueSessionTurnMutation({ v: 1, sessionId: 's1', mutationId: 'withdrawn-begin',
        observedAt: 1794531278625, agentId: 'claude', action: 'begin', turnId, startingInputId: localId,
        initiator: 'user', workDepth: 0 });
      const publication = client.awaitTurnPublication(turnId, new AbortController().signal).then(() => null, error => error);
      void client.observeProviderInputSettlement({ kind: 'accepted', localId, userMessageSeq: null,
        providerTurnId: turnId, providerDeliveryKind: 'newTurn', acceptedAtMs: 1794531278625 });
      await vi.waitFor(() => expect(blockDeliveryMock).toHaveBeenCalledWith(expect.objectContaining({
        localId, reason: classified ? 'team_access_removed' : 'delivery_outcome_uncertain',
      })));
      expect(await publication).toMatchObject({ failureCause: { code: 'session_team_credential_binding_rejected',
        phase: 'turn_start', failureReason: classified ? 'permission_denied' : 'unknown',
        ...(classified ? { providerErrorCode: 'access_removed' } : {}) } });
      await vi.waitFor(() => expect(client.hasPendingProviderInput(localId)).toBe(false));
      if (classified) expect(claimableAfterWake.at(-1)).toBe(true);
      expect(axios.post).toHaveBeenCalledWith(expect.stringContaining('/block'),
        expect.objectContaining({ reason: classified ? 'team_access_removed' : 'delivery_outcome_uncertain',
          runtimeIssueV1: expect.objectContaining({ code: 'session_team_credential_binding_rejected' }) }), expect.any(Object));
    } finally { await client.close(); }
  });
  it('releases a brokered effect and saves a question only after the accepted Turn receives its Home acknowledgement', async () => {
    let acknowledge!: () => void;
    let offered!: () => void;
    const acknowledgement = new Promise<void>(resolve => { acknowledge = resolve; });
    const offeredToHome = new Promise<void>(resolve => { offered = resolve; });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
      if (event !== 'session-turn-mutation') return resolveApiSessionSocketDefaultAck(event, payload);
      const mutation = payload as Readonly<{ action: string; turnId: string }>;
      if (mutation.action === 'begin' && mutation.turnId === 'brokered-turn') {
        offered();
        await acknowledgement;
      }
      return { ok: true, receipt: { ...(payload as object), decision: 'applied', appliedAt: 21 } };
    } });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const controller = new AbortController();
    let effectReleased = false;
    const saveAgentState = vi.spyOn(client, 'updateAgentState');
    const requests = new AgentStateRequestStore({ session: client, logPrefix: '[Question in a starting Turn]' });
    try {
      const barrier = client.awaitTurnPublication('brokered-turn', controller.signal).then(() => { effectReleased = true; });
      await client.enqueueSessionTurnMutation({ v: 1, sessionId: 's1', mutationId: 'brokered-begin', action: 'begin',
        turnId: 'brokered-turn', agentId: 'claude', observedAt: 20 });
      await offeredToHome;
      requests.publishRequest({ requestId: 'question', turnId: 'brokered-turn', toolName: 'AskUserQuestion', toolInput: { questions: [] }, createdAt: 20 });
      await new Promise(resolve => setImmediate(resolve));
      expect(effectReleased).toBe(false);
      expect(saveAgentState).not.toHaveBeenCalled();
      acknowledge();
      await barrier;
      expect(effectReleased).toBe(true);
      await vi.waitFor(() => expect(saveAgentState).toHaveBeenCalledTimes(1));
    } finally { acknowledge(); requests.dispose(); controller.abort(); await client.close(); }
  });
  beforeEach(async () => {
    signalConnection = undefined;
    journalDirectory = await mkdtemp(join(tmpdir(), 'happier-provider-settlement-'));
    vi.stubEnv('HAPPIER_HOME_DIR', journalDirectory);
    reloadConfiguration();
    // HTTP is the real rejoin boundary: these fixtures start with no persisted copy of their input.
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions/s1/pending') return { data: { pending: [] } };
      if (path.startsWith('/v2/sessions/s1/messages/by-local-id/')) {
        throw createTranscriptLookupHttpError({ message: 'Message not found', status: 404, data: { error: 'Message not found' } });
      }
      throw new Error(`Unexpected HTTP GET in provider-input settlement fixture: ${path}`);
    });
  });
  afterEach(async () => {
    vi.useRealTimers();
    try {
      await Promise.all([...clients].map(client => client.close()));
    } finally {
      clients.clear();
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(journalDirectory, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
    resolveAcceptedMock.mockReset();
    resolveAcceptedExecutionRunMock.mockReset();
    blockDeliveryMock.mockReset();
    listDeliveryStatusesMock.mockReset();
    sendSessionMessageMock.mockReset();
  });

  it.each(['withdrawn', 'unavailable', 'already-dispatched'] as const)('retires an obsolete input only after exact Home cancellation (%s)', async state => {
    let remoteStatus = 'delivering';
    let attempts = 0;
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck: async () => {
      remoteStatus = 'discarded';
      attempts += 1;
      return { v: 1, result: state === 'unavailable' && attempts === 1
        ? { status: 'outcomeUnknown', localId: 'obsolete-follow-question', code: 'admission_unavailable' }
        : { status: 'rejected', code: 'session_input_cancelled' } };
    } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'obsolete-follow-question');
    markMaterializedProviderInput(client, 'independent-human-input');
    if (state === 'already-dispatched') client.markPendingProviderInputDispatched(['obsolete-follow-question']);
    const withdrawn = await client.withdrawSessionInputBeforeProviderDispatch({ localId: 'obsolete-follow-question' });
    expect(withdrawn).toBe(state === 'withdrawn');
    expect(client.hasPendingProviderInput('obsolete-follow-question')).toBe(state !== 'withdrawn');
    expect(client.hasPendingProviderInput('independent-human-input')).toBe(true);
    expect(blockDeliveryMock).not.toHaveBeenCalled();
    expect(resolveAcceptedMock).not.toHaveBeenCalled();
    if (state === 'already-dispatched') expect(sessionSocketStub.emitWithAck).not.toHaveBeenCalled();
    else expect(sessionSocketStub.emitWithAck).toHaveBeenCalledWith('session-pending-admission-settlement-v1', {
      v: 1, sessionId: 's1', localId: 'obsolete-follow-question', decision: { kind: 'reject', code: 'session_input_cancelled' },
    });
    if (state === 'unavailable') {
      // The Home retains its discarded Pending row. A lost reply is rejoined
      // by the same idempotent cancellation; an unknown result retired nothing.
      expect(remoteStatus).toBe('discarded');
      await expect(client.withdrawSessionInputBeforeProviderDispatch({ localId: 'obsolete-follow-question' })).resolves.toBe(true);
      expect(client.hasPendingProviderInput('obsolete-follow-question')).toBe(false);
      expect(client.hasPendingProviderInput('independent-human-input')).toBe(true);
    }
  });

  it.each(['before hydration', 'at final recheck', 'after manager detaches', 'after manager detaches (legacy)',
    'while source observation is unavailable', 'while admission is unavailable', 'after a lost withdrawal acknowledgement'] as const)('reconciles a queued Follow original %s before the next human input', async resolvedAt => {
    const localId = 'resolved-question-input';
    const delivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
      original: { sourceSessionId: 'source', sourceRequests: { agentStateVersion: 1,
        requests: [{ requestId: 'question', createdAt: 3, turnId: 'question-turn' }] } },
      requestEvents: [{ requestId: 'question', event: { kind: 'needs_you', type: 'decision' } }] });
    const observed = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 1, turn: null };
    const detached = resolvedAt.startsWith('after manager detaches');
    const legacy = resolvedAt.endsWith('(legacy)');
    const unavailable = resolvedAt.startsWith('while');
    const lostWithdrawal = resolvedAt === 'after a lost withdrawal acknowledgement';
    const queueHumanAfterPreparation = lostWithdrawal || resolvedAt === 'while source observation is unavailable';
    let withdrawalAckLost = false;
    let humanQueued = false;
    let homeAnswers = false;
    const admission = buildTrustedHostSessionInputAdmissionV1('agent');
    const receipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedAccount', actorAccountId: 'account',
      sessionRelationship: 'owner', admittedTarget: { homeId: 'home', accountId: 'account', sessionId: 's1',
        machineId: 'machine', installationId: 'installation' }, followDeliveryV1: delivery });
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions/s1/delivery-mutes') return { status: 200, data: { scopes: [] } };
      if (path === `/v2/sessions/s1/messages/by-local-id/${localId}`) {
        if (resolvedAt === 'while admission is unavailable' && !homeAnswers) {
          homeAnswers = true;
          // A further message wakes the waiting one before its paced retry.
          setTimeout(() => queue.pushIsolate({ text: 'Later input', localId: 'later-input' }, { permissionMode: 'default' }), 0);
          throw createTranscriptLookupHttpError({
            message: 'Home unavailable', status: 503, data: { error: 'unavailable' } });
        }
        return { status: 200, data: { message: {
        id: 'retained-follow-message', seq: 11, localId, createdAt: 1, updatedAt: 1, messageRole: 'user',
        inputAdmissionReceipt: receipt,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Followed source changed.' },
          ...(legacy ? {} : { meta: { happierInputRequestV1: { ...admission.request, followDeliveryV1: delivery },
            happierProvenanceV1: admission.provenance } }) } },
        } } };
      }
      if (path === '/v2/sessions/s1/pending') return { data: { pending: [] } };
      throw new Error(`Unexpected HTTP GET: ${path}`);
    });
    const pending = new Map<string, 'delivering' | 'discarded' | 'blocked'>([[localId, 'delivering'], ['next-human-input', 'delivering']]);
    const activePending = () => [...pending].filter(([, status]) => status === 'delivering').map(([id]) => id);
    if (unavailable) {
      blockDeliveryMock.mockImplementation(async ({ localId: blockedId }: { localId: string }) => {
        pending.set(blockedId, 'blocked');
        return { didUpdate: true };
      });
    }
    const requests: Array<{ event: string; payload: unknown }> = [];
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
      requests.push({ event, payload });
      if (event === SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1) return { ok: true, v: 1, sessionId: 's1',
        publisherGeneration: '1', currentSourceSessionIds: detached || unavailable ? [] : ['source'], observations: !detached && !unavailable && pending.get(localId) === 'delivering' ? [{
          kind: 'admitted_input', localInputId: localId, delivery, sourceSessionId: 'source', destinationSessionId: 's1',
          delivered: { ...observed, agentStateVersion: 0 }, observed, effectiveDelivery: delivery.delivery,
        }] : [] };
      if (event === 'session-pending-admission-settlement-v1') {
        const input = SessionPendingAdmissionSettlementRequestV1Schema.parse(payload);
        expect(input.localId).toBe(localId);
        if (input.decision.kind === 'admit' && !detached && pending.get(localId) !== 'discarded') {
          return { v: 1, result: { status: 'alreadyAccepted', localId } };
        }
        if (!detached && pending.get(localId) !== 'discarded') {
          expect(input.decision).toMatchObject({ kind: 'reject', code: 'session_input_cancelled' });
        }
        pending.set(input.localId, 'discarded');
        if (lostWithdrawal && !withdrawalAckLost) {
          withdrawalAckLost = true;
          return { v: 1, result: { status: 'outcomeUnknown', localId, code: 'admission_unavailable' } };
        }
        return { v: 1, result: { status: 'rejected', code: 'session_input_cancelled' } };
      }
      return resolveApiSessionSocketDefaultAck(event, payload);
    } });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const session = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1',
      metadata: createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0 }) }));
    for (const id of pending.keys()) markMaterializedProviderInput(session, id);
    const material = createSessionFollowSourceMaterialResolver();
    let sourceReads = 0;
    const hydrateObservation = createSessionFollowSourceHydrator({ session, credentials: { token: 'tok', encryption: null },
      sourceMaterialResolver: material, deps: { fetchRunnerSourceProjection: async () => {
        sourceReads += 1;
        const resolved = lostWithdrawal || resolvedAt === 'before hydration' || sourceReads >= 3;
        return SessionFollowSourceProjectionResponseV1Schema.parse({ v: 1, source: {
          id: 'source', encryptionMode: 'plain', metadata: '{}', archivedAt: null,
          createdAt: 1, updatedAt: 1, active: true, activeAt: 1, thinking: false, thinkingAt: null,
          latestTurnStatus: null, latestTurnStatusObservedAt: null, latestReadyEventSeq: null,
          latestReadyEventAt: null, meaningfulActivityAt: null, agentStateVersion: resolved ? 2 : 1,
          agentState: JSON.stringify({ requests: resolved ? {} : { question: { tool: 'AskUserQuestion', arguments: {},
            kind: 'user_action', createdAt: 3, turnId: 'question-turn' } } }),
        }, messages: [], hasMore: false });
      } } });
    const reconcile = createSessionFollowContextReconciler({ session, hydrateObservation, maxFollowContextUtf8Bytes: 8192 });
    const sendTurnPrompt = vi.fn(async () => { expect(activePending()).toEqual(['next-human-input']); });
    const runtime: PermissionModePromptLoopTurnOperations = {
      beginTurnLifecycle() {}, sendTurnPrompt, steerInFlightTurn: async () => {}, waitForTurnCompletion: async () => {},
      subscribeRuntimeEvents: () => () => {}, respondToPermission: async () => ({ delivered: true as const }), cancelTurn: async () => {},
      readSessionIdentity: () => ({ sessionId: 'native-session' }), updateSessionRuntimeConfig: async () => {},
      resetOrDisposeRuntime: async () => {},
      prepareHostContext: async input => await reconcile(input),
    };
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(JSON.stringify,
      { batcher: combinePermissionModeQueuedPrompts });
    queue.pushIsolate({ text: 'Followed source changed.', localId,
      followDeliveries: [{ delivery, localInputId: localId, userMessageSeq: null }] }, { permissionMode: 'default' });
    const queueHuman = () => {
      if (humanQueued) return;
      humanQueued = true;
      queue.pushIsolate({ text: 'A new human request', localId: 'next-human-input' }, { permissionMode: 'default' });
    };
    if (!queueHumanAfterPreparation) queueHuman();
    let done = false;
    const onPromptFailure = vi.fn();
    try {
      await runPermissionModePromptLoop({ providerName: 'Test', agentMessageType: 'codex', explicitPermissionMode: undefined,
        session, messageQueue: queue, permissionHandler: { setPermissionMode() {}, reset() {} }, runtime,
        createOverrideSynchronizer: () => ({ syncFromMetadata() {}, flushPendingAfterStart: async () => {} }),
        messageBuffer: new MessageBuffer(), shouldExit: () => done, getAbortSignal: () => new AbortController().signal,
        keepAlive() {
          if (queueHumanAfterPreparation && requests.some(request => request.event === 'session-pending-admission-settlement-v1')) {
            queueHuman();
          }
        },
        setThinking() {}, sendReady() { done = true; }, currentPermissionModeUpdatedAt: 0,
        setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {}, formatPromptErrorMessage: String,
        registerProviderAcceptedEffect() {}, onPromptFailure,
      });
      expect(sendTurnPrompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('A new human request'),
        expect.objectContaining({ localId: 'next-human-input' }));
      expect(activePending()).toEqual(['next-human-input']);
      expect(pending.get(localId)).toBe(unavailable ? 'blocked' : 'discarded');
      expect(session.hasPendingProviderInput(localId)).toBe(false);
      expect(requests.some(request => request.event === SESSION_FOLLOW_ACKNOWLEDGE_EVENT_V1)).toBe(false);
      if (unavailable) {
        expect(blockDeliveryMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          localId, reason: 'provider_unavailable_before_acceptance',
          runtimeIssueV1: expect.objectContaining({ code: 'session_follow_context_unavailable' }),
        }));
      } else {
        expect(blockDeliveryMock).not.toHaveBeenCalled();
      }
      expect(onPromptFailure).not.toHaveBeenCalled();
    } finally { material.dispose(); }
  });

  it('preserves a claimed initial prompt as pre-effect custody when the host closes before native dispatch', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    blockDeliveryMock.mockResolvedValue({ didUpdate: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'initial-prompt-before-capability-restart');
    markMaterializedProviderInput(client, 'native-send-started-without-receipt');
    client.markPendingProviderInputDispatched(['native-send-started-without-receipt']);
    markMaterializedProviderInput(client, 'possibly-delivered');
    await client.observeProviderInputSettlement({ kind: 'effect_may_have_occurred', localId: 'possibly-delivered',
      userMessageSeq: null, issue: { code: 'native_send_outcome_unknown', severity: 'error' } });
    blockDeliveryMock.mockClear();

    client.prepareForClose();
    expect(() => client.markPendingProviderInputDispatched(['initial-prompt-before-capability-restart']))
      .toThrow('retired before native dispatch');
    await client.close();

    expect(blockDeliveryMock.mock.calls.map(([request]) => ({ localId: request.localId, reason: request.reason })))
      .toEqual([{ localId: 'initial-prompt-before-capability-restart', reason: 'host_retired_before_dispatch' }]);
    expect(resolveAcceptedMock).not.toHaveBeenCalled();
  });

  it('fences claimed inputs at the start of retirement so a slow runtime disposal cannot cross the effect boundary', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    blockDeliveryMock.mockResolvedValue({ didUpdate: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'claimed-in-preparation');
    markMaterializedProviderInput(client, 'already-dispatched');
    client.markPendingProviderInputDispatched(['already-dispatched']);

    // Planned replacement: the runner is signalled, then spends time disposing its native runtime
    // before it closes the Session. The claim must be fenced and handed back at the signal.
    client.retireUndispatchedProviderInput();
    expect(() => client.markPendingProviderInputDispatched(['claimed-in-preparation']))
      .toThrow('retired before native dispatch');
    await vi.waitFor(() => expect(blockDeliveryMock).toHaveBeenCalledTimes(1));
    expect(blockDeliveryMock.mock.calls.map(([request]) => ({ localId: request.localId, reason: request.reason })))
      .toEqual([{ localId: 'claimed-in-preparation', reason: 'host_retired_before_dispatch' }]);

    // Close later repeats neither the fence nor the hand-back.
    client.prepareForClose();
    await client.close();
    expect(blockDeliveryMock).toHaveBeenCalledTimes(1);
    expect(resolveAcceptedMock).not.toHaveBeenCalled();
  });

  it('branches on the exact protected admission result instead of a generic send code', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    sendSessionMessageMock.mockResolvedValueOnce({
      ok: false,
      code: 'timeout',
      admissionResult: {
        status: 'outcomeUnknown',
        localId: 'runtime-first-input',
        code: 'machine_admission_acknowledgement_failed',
      },
    });
    const credentials = { token: 'tok', encryption: null };
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      { metadataAuthority: { kind: 'owner', credentials } },
    );

    await expect(client.enqueueSessionUserMessage({
      text: 'Hello',
      localId: 'runtime-first-input',
    })).rejects.toThrow(
      'Session user input admission outcomeUnknown: machine_admission_acknowledgement_failed',
    );
  });

  it('preserves a conditional-steer request through canonical Session admission', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'generated-completion-1';
    sendSessionMessageMock.mockResolvedValueOnce({
      admissionResult: { status: 'accepted', localId, code: 'accepted' },
    });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      { metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } } },
    );

    await client.enqueueSessionUserMessage({
      text: 'Execution run run_1 succeeded.',
      localId,
      requestedAction: { v: 1, kind: 'steer_if_active' },
    });

    expect(sendSessionMessageMock).toHaveBeenCalledWith(expect.objectContaining({
      localId,
      requestedAction: { v: 1, kind: 'steer_if_active' },
    }));
    await client.close();
  });

  it('notifies prepared Composer attachments after durable admission and on an exact already-accepted retry, never from terminal settlement', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'composer-accepted-local-1';
    const firstAttachment = {
      v: 1 as const,
      instanceId: 'review-instance-1',
      attachment: { pluginId: 'acme.review-comments', localId: 'review-comment' },
      key: 'review-42',
      value: { reviewId: '42' },
      presentation: { label: 'Review #42', typeLabel: 'Review comment' },
    };
    const secondAttachment = {
      ...firstAttachment,
      instanceId: 'review-instance-2',
      key: 'review-43',
      value: { reviewId: '43' },
    };
    const afterComposerAttachmentMessageAccepted = vi.fn<NonNullable<
      ApiSessionClientOptions['afterComposerAttachmentMessageAccepted']
    >>(async () => {
      throw new Error('post-admission target unavailable');
    });
    const machineAdmissionTransport = vi.fn(async () => ({
      status: 'accepted' as const,
      localId,
    }));
    const admissionOrder: string[] = [];
    sendSessionMessageMock
      .mockImplementationOnce(async () => {
        admissionOrder.push('durable:accepted');
        return {
          admissionResult: { status: 'accepted', localId, code: 'accepted' },
        };
      })
      .mockImplementationOnce(async () => {
        admissionOrder.push('durable:alreadyAccepted');
        return {
          admissionResult: { status: 'alreadyAccepted', localId, code: 'already_accepted' },
        };
      });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
        transformSessionInputBeforeCommit: async (payload) => ({
          ...payload,
          preparedComposerAttachments: (payload.meta as {
            happierStructuredInputV1: { composerAttachments: unknown[] };
          }).happierStructuredInputV1.composerAttachments,
        }),
        afterComposerAttachmentMessageAccepted: async (input) => {
          admissionOrder.push('after');
          await afterComposerAttachmentMessageAccepted(input);
        },
        // RED seam: the runner must supply its authenticated daemon-backed
        // machine admission transport to the Session client.
        machineAdmissionTransport,
      },
    );
    const request = {
      text: '',
      localId,
      meta: {
        happierStructuredInputV1: {
          v: 1 as const,
          composerAttachments: [firstAttachment, secondAttachment],
        },
      },
    };

    await expect(client.enqueueSessionUserMessage(request)).resolves.toBeUndefined();

    expect(sendSessionMessageMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      machineAdmissionTransport,
      signal: expect.any(AbortSignal),
    }));
    expect(admissionOrder).toEqual(['durable:accepted', 'after']);
    expect(afterComposerAttachmentMessageAccepted).toHaveBeenCalledOnce();
    expect(afterComposerAttachmentMessageAccepted).toHaveBeenCalledWith({
      attachment: { pluginId: 'acme.review-comments', localId: 'review-comment' },
      event: {
        sessionId: 's1',
        localId,
        attachments: [
          { instanceId: 'review-instance-1', key: 'review-42', value: { reviewId: '42' } },
          { instanceId: 'review-instance-2', key: 'review-43', value: { reviewId: '43' } },
        ],
      },
      signal: expect.any(AbortSignal),
    });
    expect(afterComposerAttachmentMessageAccepted.mock.calls[0]?.[0]?.event)
      .not.toHaveProperty('messageId');
    const firstNotification = afterComposerAttachmentMessageAccepted.mock.calls[0]?.[0];
    expect(firstNotification?.signal.aborted).toBe(false);

    await expect(client.observeProviderInputSettlement({
      kind: 'accepted',
      localId,
      userMessageSeq: 5,
    })).resolves.toBe(false);
    expect(afterComposerAttachmentMessageAccepted).toHaveBeenCalledOnce();

    await expect(client.enqueueSessionUserMessage(request)).resolves.toBeUndefined();
    expect(sendSessionMessageMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
      machineAdmissionTransport,
      signal: expect.any(AbortSignal),
    }));
    expect(admissionOrder).toEqual([
      'durable:accepted',
      'after',
      'durable:alreadyAccepted',
      'after',
    ]);
    expect(afterComposerAttachmentMessageAccepted).toHaveBeenCalledTimes(2);

    await client.close();
    expect(firstNotification?.signal.aborted).toBe(true);
  });

  it('starts the acceptance notification without waiting for staged-media settlement', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'composer-accepted-before-settlement';
    const attachment = {
      v: 1 as const,
      instanceId: 'media-instance-1',
      attachment: { pluginId: 'com.example.media', localId: 'composer' },
      key: 'media-1',
      value: { media: 'review' },
      presentation: { label: 'Review image', typeLabel: 'Review media' },
    };
    const order: string[] = [];
    let releaseSettlement: (() => void) | undefined;
    const settlementReached = new Promise<void>((resolve) => {
      releaseSettlement = resolve;
    });
    // Staged-media settlement is a daemon round trip whose default budget is
    // 300s. The best-effort acceptance notification contractually FOLLOWS
    // durable acceptance, not settlement, so it must not be serialized behind it.
    const onAccepted = vi.fn(async () => {
      order.push('settlement:start');
      await settlementReached;
      order.push('settlement:end');
    });
    const afterComposerAttachmentMessageAccepted = vi.fn(async () => {
      order.push('notify');
      releaseSettlement?.();
    });
    sendSessionMessageMock.mockResolvedValueOnce({
      admissionResult: { status: 'accepted', localId, code: 'accepted' },
    });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
        transformSessionInputBeforeCommit: async (payload) => ({
          transformed: {
            ...payload,
            preparedComposerAttachments: (payload.meta as {
              happierStructuredInputV1: { composerAttachments: unknown[] };
            }).happierStructuredInputV1.composerAttachments,
          },
          settlement: { onAccepted, onDefinitiveAdmissionFailure: vi.fn(async () => undefined) },
        }),
        afterComposerAttachmentMessageAccepted,
      },
    );

    await expect(client.enqueueSessionUserMessage({
      text: '',
      localId,
      meta: {
        happierStructuredInputV1: { v: 1, composerAttachments: [attachment] },
      },
    })).resolves.toBeUndefined();

    expect(afterComposerAttachmentMessageAccepted).toHaveBeenCalledOnce();
    expect(order).toEqual(['notify', 'settlement:start', 'settlement:end']);
    await client.close();
  });

  it('returns accepted without waiting for staged-media release settlement', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'composer-accepted-independent-of-settlement';
    let releaseSettlement: (() => void) | undefined;
    const settlementBlocked = new Promise<void>((resolve) => {
      releaseSettlement = resolve;
    });
    const onAccepted = vi.fn(async () => await settlementBlocked);
    sendSessionMessageMock.mockResolvedValueOnce({
      admissionResult: { status: 'accepted', localId, code: 'accepted' },
    });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
        transformSessionInputBeforeCommit: async (payload) => ({
          transformed: payload,
          settlement: {
            onAccepted,
            onDefinitiveAdmissionFailure: vi.fn(async () => undefined),
          },
        }),
      },
    );

    const enqueue = client.enqueueSessionUserMessage({
      text: 'Message with staged media',
      localId,
    });
    await vi.waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
    await expect(Promise.race([
      enqueue.then(() => 'accepted' as const),
      new Promise<'timedOut'>((resolve) => setTimeout(() => resolve('timedOut'), 100)),
    ])).resolves.toBe('accepted');

    releaseSettlement?.();
    await client.close();
  });

  it('does not notify a Composer attachment target when durable admission is unknown', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'composer-unknown-admission-local-1';
    const afterComposerAttachmentMessageAccepted = vi.fn(async () => undefined);
    sendSessionMessageMock.mockResolvedValueOnce({
      admissionResult: {
        status: 'outcomeUnknown',
        localId,
        code: 'machine_admission_acknowledgement_failed',
      },
    });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
        transformSessionInputBeforeCommit: async (payload) => ({
          ...payload,
          preparedComposerAttachments: (payload.meta as {
            happierStructuredInputV1: { composerAttachments: unknown[] };
          }).happierStructuredInputV1.composerAttachments,
        }),
        afterComposerAttachmentMessageAccepted,
      },
    );

    await expect(client.enqueueSessionUserMessage({
      text: '',
      localId,
      meta: {
        happierStructuredInputV1: {
          v: 1,
          composerAttachments: [{
            v: 1,
            instanceId: 'review-instance-1',
            attachment: { pluginId: 'acme.review-comments', localId: 'review-comment' },
            key: 'review-42',
            value: { reviewId: '42' },
            presentation: { label: 'Review #42', typeLabel: 'Review comment' },
          }],
        },
      },
    })).rejects.toThrow(
      'Session user input admission outcomeUnknown: machine_admission_acknowledgement_failed',
    );
    expect(afterComposerAttachmentMessageAccepted).not.toHaveBeenCalled();

    await client.close();
  });

  it.each([
    { status: 'accepted' as const, code: 'accepted' as const },
    { status: 'alreadyAccepted' as const, code: 'already_accepted' as const },
  ])('settles staged-media custody only for known Composer $status admission', async ({ status, code }) => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const attachment = {
      v: 1 as const,
      instanceId: 'media-instance-1',
      attachment: { pluginId: 'com.example.media', localId: 'composer' },
      key: 'media-1',
      value: { media: 'review' },
      presentation: { label: 'Review image', typeLabel: 'Review media' },
    };
    const onAccepted = vi.fn(async () => undefined);
    const onDefinitiveAdmissionFailure = vi.fn(async () => undefined);
    const localId = 'staged-media-local-1';
    sendSessionMessageMock.mockResolvedValueOnce({
      admissionResult: { status, localId, code },
    });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
        transformSessionInputBeforeCommit: async (payload) => ({
          transformed: {
            ...payload,
            preparedComposerAttachments: (payload.meta as {
              happierStructuredInputV1: { composerAttachments: unknown[] };
            }).happierStructuredInputV1.composerAttachments,
          },
          settlement: { onAccepted, onDefinitiveAdmissionFailure },
        }),
      },
    );

    await expect(client.enqueueSessionUserMessage({
      text: '',
      localId,
      meta: {
        happierStructuredInputV1: {
          v: 1,
          composerAttachments: [attachment],
        },
      },
    })).resolves.toBeUndefined();

    expect(onAccepted).toHaveBeenCalledOnce();
    expect(onDefinitiveAdmissionFailure).not.toHaveBeenCalled();
    await client.close();
  });

  it('keeps staged-media settlement inert when Composer admission is outcome-unknown', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'staged-media-unknown-local-1';
    const onAccepted = vi.fn(async () => undefined);
    const onDefinitiveAdmissionFailure = vi.fn(async () => undefined);
    sendSessionMessageMock.mockResolvedValueOnce({
      admissionResult: {
        status: 'outcomeUnknown',
        localId,
        code: 'machine_admission_acknowledgement_failed',
      },
    });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
        transformSessionInputBeforeCommit: async (payload) => ({
          transformed: {
            ...payload,
            preparedComposerAttachments: (payload.meta as {
              happierStructuredInputV1: { composerAttachments: unknown[] };
            }).happierStructuredInputV1.composerAttachments,
          },
          settlement: { onAccepted, onDefinitiveAdmissionFailure },
        }),
      },
    );

    await expect(client.enqueueSessionUserMessage({
      text: '',
      localId,
      meta: {
        happierStructuredInputV1: {
          v: 1,
          composerAttachments: [{
            v: 1,
            instanceId: 'media-instance-1',
            attachment: { pluginId: 'com.example.media', localId: 'composer' },
            key: 'media-1',
            value: { media: 'review' },
            presentation: { label: 'Review image', typeLabel: 'Review media' },
          }],
        },
      },
    })).rejects.toThrow(
      'Session user input admission outcomeUnknown: machine_admission_acknowledgement_failed',
    );
    expect(onAccepted).not.toHaveBeenCalled();
    expect(onDefinitiveAdmissionFailure).not.toHaveBeenCalled();
    await client.close();
  });

  it('settles staged-media custody for an explicit rejected Composer admission only', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'staged-media-rejected-local-1';
    const onAccepted = vi.fn(async () => undefined);
    const onDefinitiveAdmissionFailure = vi.fn(async () => undefined);
    sendSessionMessageMock.mockResolvedValueOnce({
      admissionResult: { status: 'rejected', code: 'session_input_cancelled' },
    });
    const client = createTestApiSessionClient(ApiSessionClient,
      'tok',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
        transformSessionInputBeforeCommit: async (payload) => ({
          transformed: {
            ...payload,
            preparedComposerAttachments: (payload.meta as {
              happierStructuredInputV1: { composerAttachments: unknown[] };
            }).happierStructuredInputV1.composerAttachments,
          },
          settlement: { onAccepted, onDefinitiveAdmissionFailure },
        }),
      },
    );

    await expect(client.enqueueSessionUserMessage({
      text: '',
      localId,
      meta: {
        happierStructuredInputV1: {
          v: 1,
          composerAttachments: [{
            v: 1,
            instanceId: 'media-instance-1',
            attachment: { pluginId: 'com.example.media', localId: 'composer' },
            key: 'media-1',
            value: { media: 'review' },
            presentation: { label: 'Review image', typeLabel: 'Review media' },
          }],
        },
      },
    })).rejects.toThrow('Session user input admission rejected: session_input_cancelled');

    expect(onAccepted).not.toHaveBeenCalled();
    expect(onDefinitiveAdmissionFailure).toHaveBeenCalledOnce();
    await client.close();
  });

  it('settles staged-media custody when missing owner credentials make admission definitively impossible', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const onAccepted = vi.fn(async () => undefined);
    const onDefinitiveAdmissionFailure = vi.fn(async () => undefined);
    const client = createTestApiSessionClient(ApiSessionClient,
      'missing-credentials-token-never-stored',
      createPlainSessionFixture({ id: 's1' }),
      {
        metadataAuthority: { kind: 'owner', credentials: { token: 'different-account-token', encryption: null },
          readCurrentCredentials: async () => null },
        transformSessionInputBeforeCommit: async (payload) => ({
          transformed: payload,
          settlement: { onAccepted, onDefinitiveAdmissionFailure },
        }),
      },
    );

    await expect(client.enqueueSessionUserMessage({
      text: 'Message with staged media',
      localId: 'staged-media-missing-credentials',
    })).rejects.toThrow('Current Account credentials are required to admit Session user input');

    expect(sendSessionMessageMock).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
    expect(onDefinitiveAdmissionFailure).toHaveBeenCalledOnce();
    await client.close();
  });

  it('answers live-work reads on the current connection from held custody without re-reading Pending each time', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const fixture = client as unknown as {
      materializationRuntime: { applyPendingQueueState(state: unknown): boolean };
      snapshotReadConnectionEpoch: number | null; sessionConnectionEpoch: number;
    };
    // An authoritative snapshot was read on this connection; `pending-changed` keeps it current
    // and reconciles custody when Home changes a row (the push path, not this read).
    fixture.materializationRuntime.applyPendingQueueState({ known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 });
    fixture.snapshotReadConnectionEpoch = fixture.sessionConnectionEpoch;
    markMaterializedProviderInput(client, 'in-flight');
    listDeliveryStatusesMock.mockResolvedValue([{ localId: 'in-flight', status: 'queued', deliveryStatus: { status: 'queued' } }]);
    try {
      // Provider input still in custody: live work stays unknown, as before.
      for (let read = 0; read < 3; read++) await expect(client.readPendingQueueStateForLiveWork()).resolves.toEqual({ known: false });
      expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
      // Once custody settles the held projection answers directly.
      (client as unknown as { deletePendingProviderInputLocalState(localId: string): void }).deletePendingProviderInputLocalState('in-flight');
      await expect(client.readPendingQueueStateForLiveWork()).resolves.toMatchObject({ known: true, pendingCount: 0, pendingVersion: 3 });
      expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('retires only exact absent terminal custody without emitting a provider settlement', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('manual-handled-local');
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'later-local', status: 'queued', deliveryStatus: { status: 'queued' } },
    ]);

    const retired: string[] = [];
    const unsubscribe = client.subscribePendingProviderInputRetirement((localId) => {
      expect(client.hasPendingProviderInput(localId)).toBe(false);
      retired.push(localId);
    });
    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);

    expect(retired).toEqual(['manual-handled-local']);
    unsubscribe?.();
    expect(client.hasPendingProviderInput('manual-handled-local')).toBe(false);
    expect(resolveAcceptedMock).not.toHaveBeenCalled();
    expect(blockDeliveryMock).not.toHaveBeenCalled();
  });

  it('keeps provider custody when protected admission removed the Pending row before provider acceptance', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'admitted-before-provider';
    markMaterializedProviderInput(client, localId);
    listDeliveryStatusesMock.mockResolvedValueOnce([]);
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: { message: {
        id: 'admitted-user-message', seq: 42, localId, sidechainId: null,
        createdAt: 100, updatedAt: 101,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'PONG' } } },
      } },
    } as never);
    const retired: string[] = [];
    const unsubscribe = client.subscribePendingProviderInputRetirement((id) => retired.push(id));

    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(false);

    expect(client.hasPendingProviderInput(localId)).toBe(true);
    expect(retired).toEqual([]);
    unsubscribe();
    await client.close();
  });

  it.each([
    ['marked an uncertain message handled', { deliveryResolution: { v: 1, kind: 'manual_handled' } }],
    ['took a refused message back', { notDelivered: { reason: 'provider_unavailable_before_acceptance' } }],
  ] as const)('lets later input through once a person %s', async (_label, mark) => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'marked-handled';
    markMaterializedProviderInput(client, localId);
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'later-local', status: 'queued', deliveryStatus: { status: 'queued' } },
    ]);
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: { message: {
        id: 'handled-user-message', seq: 42, localId, sidechainId: null,
        createdAt: 100, updatedAt: 101, ...mark,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'PONG' } } },
      } },
    } as never);

    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);
    expect(client.hasPendingProviderInput(localId)).toBe(false);
    await client.close();
  });

  it('does not retire provider custody when an absent Pending row cannot be checked against the transcript', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'lookup-unavailable');
    listDeliveryStatusesMock.mockResolvedValueOnce([]);
    vi.spyOn(axios, 'get').mockRejectedValueOnce(createTranscriptLookupHttpError({
      message: 'connection reset', code: 'ECONNRESET',
    }));

    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(false);
    expect(client.hasPendingProviderInput('lookup-unavailable')).toBe(true);
    await client.close();
  });

  it('reconciles archived uncertain custody again when its exact server row is later removed', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'archived-local');
    const retired: string[] = [];
    const unsubscribe = client.subscribePendingProviderInputRetirement((localId) => retired.push(localId));
    listDeliveryStatusesMock.mockResolvedValueOnce([{ localId: 'archived-local', status: 'discarded',
      deliveryStatus: { status: 'discarded', reason: 'dismissed_uncertain' } }]);
    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);
    expect(client.hasPendingProviderInput('archived-local')).toBe(true);
    expect(retired).toEqual([]);
    listDeliveryStatusesMock.mockResolvedValueOnce([]);
    await client.reconcilePendingProviderInputCustodyBeforeMaterialization();
    expect(client.hasPendingProviderInput('archived-local')).toBe(false);
    expect(retired).toEqual(['archived-local']);
    expect(resolveAcceptedMock).not.toHaveBeenCalled();
    unsubscribe();
    await client.close();
  });

  it('allows manual retirement after an accepted settlement has failed and stopped', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'failed-acceptance');
    resolveAcceptedMock.mockRejectedValueOnce(new Error('settlement failed'));
    await client.observeProviderInputSettlement({ kind: 'accepted', localId: 'failed-acceptance', userMessageSeq: null });
    expect(client.hasPendingProviderInput('failed-acceptance')).toBe(true);
    const retired: string[] = [];
    const unsubscribe = client.subscribePendingProviderInputRetirement((localId) => retired.push(localId));
    listDeliveryStatusesMock.mockResolvedValueOnce([]);
    await client.reconcilePendingProviderInputCustodyBeforeMaterialization();
    expect(client.hasPendingProviderInput('failed-acceptance')).toBe(false);
    expect(retired).toEqual(['failed-acceptance']);
    expect(client.getCommittedUserMessageSeq('failed-acceptance')).toBeNull();
    unsubscribe();
    await client.close();
  });

  it('preserves accepted settlement that starts while server retirement is being read', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'accepted-race');
    let finishStatuses!: (statuses: []) => void;
    listDeliveryStatusesMock.mockImplementationOnce(() => new Promise((resolve) => { finishStatuses = resolve; }));
    let finishAcceptance!: (result: unknown) => void;
    resolveAcceptedMock.mockImplementationOnce(() => new Promise((resolve) => { finishAcceptance = resolve; }));
    const retired: string[] = [];
    const unsubscribe = client.subscribePendingProviderInputRetirement((localId) => retired.push(localId));
    const reconciliation = client.reconcilePendingProviderInputCustodyBeforeMaterialization();
    await vi.waitFor(() => expect(finishStatuses).toBeTypeOf('function'));
    const acceptance = client.observeProviderInputSettlement({ kind: 'accepted', localId: 'accepted-race', userMessageSeq: 42 });
    await vi.waitFor(() => expect(finishAcceptance).toBeTypeOf('function'));
    finishStatuses([]);
    await reconciliation;
    expect(retired).toEqual([]);
    expect(client.hasPendingProviderInput('accepted-race')).toBe(true);
    finishAcceptance({ didResolve: true, pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
      message: { localId: 'accepted-race', seq: 42 } });
    await acceptance;
    expect(client.getCommittedUserMessageSeq('accepted-race')).toBe(42);
    unsubscribe();
    await client.close();
  });

  it('releases the real Claude submission and unstarted host wait after exact server retirement', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const terminal = fixtures.createTerminalHostFixture();
    const ctx = fixtures.createPluginContextFixture(terminal.service, fixtures.createEventsFixture().service);
    const controller = new AbortController();
    const publications = createNativeAgentSessionPublications({
      agentId: 'claude', session: client, signal: controller.signal,
      isCurrent: () => true, supportsInFlightSteer: true,
    });
    const context = { session: { id: 's1', services: publications.services } } as unknown as AgentSessionRuntimeContext;
    const operations = leaf.createClaudeUnifiedTerminalTurnOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 's1',
      hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default',
    });
    const session = native.createClaudeNativeSessionRuntimeFromOperations(operations, {
      kind: 'create', sessionId: 's1', cwd: '/tmp/claude-project',
    }, context);
    const lifecycle = {
      onTurnTerminal: () => undefined,
      subscribePendingProviderInputRetirement: (listener: (localId: string) => void) =>
        client.subscribePendingProviderInputRetirement(listener),
    };
    const runtime = createNativeAgentSessionOperations(session, 's1', undefined, undefined, undefined,
      undefined, undefined, {
        context, cwd: '/tmp/claude-project', connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      }, publications, [], lifecycle);
    try {
      // Server materialization is already owned by the real Pending client before dispatch.
      markMaterializedProviderInput(client, 'retired-input');
      await runtime.sendTurnPrompt('first prompt', { localId: 'retired-input', turnId: 'first-turn' });
      let completed = false;
      const completion = runtime.waitForTurnCompletion().then(() => { completed = true; });
      void completion.catch(() => undefined); // Disposal rejects this wait when a preceding assertion fails.
      markMaterializedProviderInput(client, 'unrelated-input');
      listDeliveryStatusesMock.mockResolvedValueOnce([
        { localId: 'retired-input', status: 'delivering', deliveryStatus: { status: 'delivering' } },
      ]);
      await client.reconcilePendingProviderInputCustodyBeforeMaterialization();
      expect(completed).toBe(false);
      listDeliveryStatusesMock.mockResolvedValueOnce([
        { localId: 'next-input', status: 'queued', deliveryStatus: { status: 'queued' } },
      ]);
      userSocketStub.trigger('update', {
        id: 'retirement-update', seq: 1, createdAt: 100,
        body: { t: 'pending-changed', sid: 's1', pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2 },
      });
      await vi.waitFor(() => expect(completed).toBe(true));
      await completion;
      await runtime.sendTurnPrompt('next prompt', { localId: 'next-input', turnId: 'next-turn' });
      expect(terminal.service.injectUserPrompt).toHaveBeenCalledTimes(2);
      expect(resolveAcceptedMock).not.toHaveBeenCalled();
      expect(blockDeliveryMock).not.toHaveBeenCalled();
      await operations.observeTerminalLifecycle({ agentId: 'claude', type: 'prompt_submitted',
        promptText: 'next prompt', observedAtMs: 100, source: 'hook' });
      markMaterializedProviderInput(client, 'next-input');
      listDeliveryStatusesMock.mockResolvedValueOnce([]);
      await client.reconcilePendingProviderInputCustodyBeforeMaterialization();
      expect(operations.isTurnInFlight()).toBe(true);
      expect(client.listenerCount('pending-provider-input-retired')).toBe(1);
    } finally {
      await runtime.resetOrDisposeRuntime();
      expect(client.listenerCount('pending-provider-input-retired')).toBe(0);
      publications.dispose();
      await client.close();
    }
  });

  it('retires an exact discarded terminal custody claim', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('discarded-local');
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'discarded-local', status: 'discarded', deliveryStatus: { status: 'discarded', reason: null } },
    ]);

    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);

    expect(client.hasPendingProviderInput('discarded-local')).toBe(false);
  });

  it('keeps archived uncertain custody available for delayed acceptance without blocking later Pending work', async () => {
    resolveAcceptedMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 3 },
      message: { localId: 'dismissed-local', seq: 42 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('dismissed-local');
    listDeliveryStatusesMock.mockResolvedValueOnce([
      {
        localId: 'dismissed-local',
        status: 'discarded',
        deliveryStatus: { status: 'discarded', reason: 'dismissed_uncertain' },
      },
      { localId: 'later-local', status: 'queued', deliveryStatus: { status: 'queued' } },
    ]);

    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);

    expect(listDeliveryStatusesMock).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      includeDiscarded: true,
    }));
    expect(client.hasPendingProviderInput('dismissed-local')).toBe(true);

    await expect(client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'dismissed-local',
      userMessageSeq: 42,
    })).resolves.toBe(false);

    expect(client.hasPendingProviderInput('dismissed-local')).toBe(false);
    expect(client.getCommittedUserMessageSeq('dismissed-local')).toBe(42);
    await client.close();
  });

  it.each(['queued', 'delivering', 'blocked'] as const)(
    'retains exact local custody while the server row remains %s',
    async (status) => {
      sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
      userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
      const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
      const localId = `unresolved-${status}`;
      (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);
      const deliveryStatus = status === 'blocked'
        ? { status, reason: 'runtime_config_blocked' as const }
        : { status };
      listDeliveryStatusesMock.mockResolvedValueOnce([{ localId, status, deliveryStatus }]);

      await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(false);

      expect(client.hasPendingProviderInput(localId)).toBe(true);
    },
  );

  it('retains exact local custody when status reconciliation fails', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('network-failure-local');
    listDeliveryStatusesMock.mockRejectedValueOnce(new Error('network unavailable'));

    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(false);

    expect(client.hasPendingProviderInput('network-failure-local')).toBe(true);
  });

  it('does not retire exact local custody from another localId terminal status', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('exact-live-local');
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'wrong-terminal-local', status: 'discarded', deliveryStatus: { status: 'discarded', reason: null } },
      { localId: 'exact-live-local', status: 'delivering', deliveryStatus: { status: 'delivering' } },
    ]);

    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(false);

    expect(client.hasPendingProviderInput('exact-live-local')).toBe(true);
  });

  it('reads durable provider-input acceptance from the incumbent Pending delivery state', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    vi.spyOn(axios, 'get').mockRejectedValue(createTranscriptLookupHttpError({
      message: 'Message not found',
      status: 404,
      data: { error: 'Message not found' },
    }));

    // Only a status that proves no provider effect is classified as not accepted.
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'archived-local', status: 'discarded', deliveryStatus: { status: 'discarded', reason: 'cancelled' } },
    ]);
    await expect(client.readDurableProviderInputAcceptanceV1('archived-local')).resolves.toBe('not_accepted');
    expect(listDeliveryStatusesMock).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', includeDiscarded: true }),
    );

    // Absence is not positive acceptance evidence: the row may never have existed, may have
    // been deleted before provider dispatch, or may have resolved without this client's
    // committed-message tracker observing the result.
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'other-local', status: 'queued', deliveryStatus: { status: 'queued' } },
    ]);
    await expect(client.readDurableProviderInputAcceptanceV1('resolved-local')).resolves.toBe('unknown');

    // An unreadable durable status is never reported as either outcome.
    listDeliveryStatusesMock.mockRejectedValueOnce(new Error('network unavailable'));
    await expect(client.readDurableProviderInputAcceptanceV1('unreadable-local')).resolves.toBe('unknown');

    // A durable effect-possible status is ambiguous even while this daemon still holds local
    // custody; local runtime state cannot strengthen the Pending owner's durable truth.
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('claimed-local');
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId: 'claimed-local', status: 'delivering', deliveryStatus: { status: 'delivering' } },
    ]);
    await expect(client.readDurableProviderInputAcceptanceV1('claimed-local')).resolves.toBe('unknown');

    listDeliveryStatusesMock.mockResolvedValueOnce([
      {
        localId: 'uncertain-local',
        status: 'blocked',
        deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' },
      },
    ]);
    await expect(client.readDurableProviderInputAcceptanceV1('uncertain-local')).resolves.toBe('unknown');

    for (const reason of ['dismissed_uncertain', 'resent_as_new'] as const) {
      listDeliveryStatusesMock.mockResolvedValueOnce([
        {
          localId: reason,
          status: 'discarded',
          deliveryStatus: { status: 'discarded', reason },
        },
      ]);
      await expect(client.readDurableProviderInputAcceptanceV1(reason)).resolves.toBe('unknown');
    }

    await client.close();
  });

  it.each([false, true])('does not infer provider acceptance from a host-admitted transcript row (warm=%s)', async (warm) => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }), {
      getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_acceptance_home' } } }) }),
    });
    if (warm) {
      sessionSocketStub.trigger('update', { id: 'echo', createdAt: 100, body: {
        t: 'new-message', delivery: 'full', sid: 's1', message: {
          id: 'admitted-message', seq: 42, localId: 'admitted-only', messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'host admission' } } },
        },
      } });
      expect(client.getCommittedUserMessageSeq('admitted-only')).not.toBeNull();
    }
    vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 200, data: { message: {
      id: 'admitted-message', seq: 42, localId: 'admitted-only', createdAt: 100, updatedAt: 101,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'host admission' } } },
    } } } as never);
    await expect(client.readDurableProviderInputAcceptanceV1('admitted-only')).resolves.toBe('unknown');
    await client.close();
  });

  it.each(['admitted', 'manual_handled', 'provider_accepted'] as const)('keeps the execution-run output anchor and replay retirement tied to native settlement (%s)', async (settlement) => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1',
      metadata: createTestMetadata({ replaySeedV1: { v: 1, seedText: 'transition context',
        sourceSessionId: 'source', sourceCutoffSeqInclusive: 3, createdAtMs: 1, dispatchedToLocalId: 'anchor' } }),
    }));
    const exactRead = createDeferred();
    const response = { status: 200, data: { message: {
      id: 'anchor-message', seq: 7, localId: 'anchor', sidechainId: 'run-sidechain', createdAt: 100, updatedAt: 101,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } },
      ...(settlement === 'admitted' ? {} : { deliveryResolution: settlement === 'manual_handled'
        ? { v: 1, kind: 'manual_handled' }
        : { v: 1, kind: 'provider_accepted', content: { t: 'plain', v: {
          v: 1, acceptedAtMs: 100, delivery: { kind: 'newTurn', turnId: 'native-turn' },
        } } } }),
    } } };
    let reads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async () => {
      if (++reads === 1) await exactRead.promise;
      return response;
    });
    const consumer = createExecutionRunPendingInputConsumer({
      recipient: { kind: 'execution_run', runId: 'run-a' }, sidechainId: 'run-sidechain',
      bindPendingInput: binding => client.bindExecutionRunPendingInput(binding),
      readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }), isCurrent: () => true,
      delivery: { deliver: async () => ({ status: 'admitted' }) },
    });
    let anchor: string | undefined;
    const acceptance = consumer.awaitAcceptedUserAnchor('anchor').then(value => { anchor = value; return value; });
    // The network read is held so disposal races its completion deterministically.
    await vi.waitFor(() => expect(axios.get).toHaveBeenCalled());
    expect(anchor).toBeUndefined();
    if (settlement === 'provider_accepted') {
      exactRead.resolve(undefined);
      await expect(acceptance).resolves.toBe('accepted');
      await consumer.dispose();
    } else {
      await consumer.dispose();
      exactRead.resolve(undefined);
    }
    await expect(acceptance).resolves.toBe(settlement === 'provider_accepted' ? 'accepted' : 'unknown');
    expect(anchor).toBe(settlement === 'provider_accepted' ? 'accepted' : 'unknown');

    const replay = createSessionClientWithMetadata({ initialMetadata: client.getMetadataSnapshot()! });
    await resolveProviderPromptWithReplaySeed({ session: {
      getMetadataSnapshot: replay.getMetadata, updateMetadata: replay.session.updateMetadata,
      readDurableProviderInputAcceptanceV1: localId => client.readDurableProviderInputAcceptanceV1(localId),
    }, userText: 'next prompt', allowSeed: true, localId: 'next', nowMs: 200, refreshMetadataBeforeRead: false });
    expect(replay.getMetadata().replaySeedV1?.seedText)
      .toBe(settlement === 'provider_accepted' ? '' : 'transition context');
    await client.close();
  });

  it.each(['plain', 'e2ee', 'wrong_mode', 'unopenable'] as const)('recovers exact native acceptance after restart with valid Session-mode facts (%s)', async (mode) => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const encryptionKey = new Uint8Array(32).fill(7);
    const session = mode === 'plain' ? createPlainSessionFixture({ id: 's1' }) : {
      ...createPlainSessionFixture({ id: 's1' }), encryptionMode: 'e2ee' as const,
      encryptionKey, encryptionVariant: 'dataKey' as const,
    };
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', session);
    const transcriptGet = vi.spyOn(axios, 'get');

    expect(client.getCommittedUserMessageSeq('committed-after-restart')).toBeNull();
    transcriptGet.mockResolvedValueOnce({
      status: 200,
      data: {
        message: {
          id: 'message-committed-after-restart',
          seq: 42,
          localId: 'committed-after-restart',
          sidechainId: null,
          createdAt: 100,
          updatedAt: 101,
          deliveryResolution: { v: 1, kind: 'provider_accepted', content: mode === 'plain' || mode === 'wrong_mode'
            ? { t: 'plain', v: { v: 1, acceptedAtMs: 100, delivery: { kind: 'newTurn', turnId: 'native-turn' } } }
            : { t: 'encrypted', c: mode === 'unopenable' ? 'not-ciphertext' : encodeBase64(encrypt(encryptionKey, 'dataKey', {
              v: 1, acceptedAtMs: 100, delivery: { kind: 'newTurn', turnId: 'native-turn' },
            })) } },
          content: {
            t: 'plain',
            v: { role: 'user', content: { type: 'text', text: 'committed prompt' } },
          },
        },
      },
    } as never);

    await expect(client.readDurableProviderInputAcceptanceV1('committed-after-restart'))
      .resolves.toBe(mode === 'plain' || mode === 'e2ee' ? 'accepted' : 'unknown');
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();

    const notFound = createTranscriptLookupHttpError({
      message: 'Message not found',
      status: 404,
      data: { error: 'Message not found' },
    });
    transcriptGet.mockRejectedValueOnce(notFound);
    listDeliveryStatusesMock.mockResolvedValueOnce([
      {
        localId: 'not-committed',
        status: 'queued',
        deliveryStatus: { status: 'queued' },
      },
    ]);

    await expect(client.readDurableProviderInputAcceptanceV1('not-committed'))
      .resolves.toBe('not_accepted');
    expect(listDeliveryStatusesMock).toHaveBeenCalledTimes(1);

    await client.close();
  });

  it('recovers target-run rejection after reconnect from the exact Pending route', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    vi.spyOn(axios, 'get').mockRejectedValueOnce(createTranscriptLookupHttpError({
      message: 'Message not found', status: 404, data: { error: 'Message not found' },
    }));
    listDeliveryStatusesMock.mockResolvedValueOnce([
      {
        localId: 'target-rejected-after-reconnect',
        status: 'blocked',
        deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance' },
      },
    ]);

    await expect(client.readDurableProviderInputAcceptanceV1(
      'target-rejected-after-reconnect',
      'run-a',
    )).resolves.toBe('not_accepted');
    expect(listDeliveryStatusesMock).toHaveBeenCalledWith({
      token: 'tok', sessionId: 's1', includeDiscarded: true,
      recipient: { kind: 'execution_run', runId: 'run-a' },
    });
    await client.close();
  });

  it('recovers target-run acceptance after restart from the committed transcript anchor', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: {
        message: {
          id: 'target-message-after-restart', seq: 7, localId: 'target-accepted-after-restart',
          sidechainId: 'run-sidechain', createdAt: 100, updatedAt: 101,
          deliveryResolution: { v: 1, kind: 'provider_accepted', content: { t: 'plain', v: {
            v: 1, acceptedAtMs: 100, delivery: { kind: 'newTurn', turnId: 'native-turn' },
          } } },
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'target prompt' } } },
        },
      },
    } as never);

    const binding = client.bindExecutionRunPendingInput({
      recipient: { kind: 'execution_run', runId: 'run-a' },
      sidechainId: 'run-sidechain',
      isCurrent: () => true,
      foregroundState: () => 'ready',
      getMetadataSnapshot: () => client.getMetadataSnapshot(),
      consume: () => true,
    });
    await expect(binding.readDurableProviderInputAcceptanceV1(
      'target-accepted-after-restart',
    )).resolves.toBe('accepted');
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
    binding.dispose();
    await client.close();
  });

  it('reads target acceptance from the exact execution-run Pending route after reconnect', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const recipient = { kind: 'execution_run' as const, runId: 'run-a' };
    const binding = client.bindExecutionRunPendingInput({
      recipient,
      sidechainId: 'sidechain-a',
      isCurrent: () => true,
      foregroundState: () => 'ready',
      getMetadataSnapshot: () => client.getMetadataSnapshot(),
      consume: () => true,
    });
    const localId = 'target-accepted-after-reconnect';
    (client as any).executionRunPendingCustody.set(localId, (client as any).executionRunPendingBindings.get('run-a'));
    vi.spyOn(axios, 'get').mockRejectedValueOnce(createTranscriptLookupHttpError({
      message: 'Message not found',
      status: 404,
      data: { error: 'Message not found' },
    }));
    listDeliveryStatusesMock.mockResolvedValueOnce([
      { localId, status: 'discarded', deliveryStatus: { status: 'discarded', reason: 'cancelled' } },
    ]);

    await expect(binding.readDurableProviderInputAcceptanceV1(localId)).resolves.toBe('not_accepted');
    expect(listDeliveryStatusesMock).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      includeDiscarded: true,
      recipient,
    }));
    binding.dispose();
    await client.close();
  });

  it('releases exact execution-run custody after accepted delivery commits', async () => {
    resolveAcceptedExecutionRunMock.mockResolvedValueOnce({
      didResolve: true,
      message: {
        id: 'committed-target-message',
        seq: 9,
        localId: 'target-accepted-cleanup',
      },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const binding = client.bindExecutionRunPendingInput({
      recipient: { kind: 'execution_run', runId: 'run-a' },
      sidechainId: 'sidechain-a',
      isCurrent: () => true,
      foregroundState: () => 'ready',
      getMetadataSnapshot: () => client.getMetadataSnapshot(),
      consume: () => true,
    });
    const localId = 'target-accepted-cleanup';
    const internalBinding = (client as any).executionRunPendingBindings.get('run-a');
    (client as any).executionRunPendingCustody.set(localId, internalBinding);
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);

    await binding.observeProviderInputSettlement({
      kind: 'accepted',
      localId,
      userMessageSeq: 9,
      providerTurnId: 'native-target-turn',
      providerDeliveryKind: 'followUp',
      acceptedAtMs: 100,
    });

    expect(resolveAcceptedExecutionRunMock).toHaveBeenCalledWith(expect.objectContaining({
      recipient: { kind: 'execution_run', runId: 'run-a' }, sidechainId: 'sidechain-a', localId,
      acceptedTurn: { kind: 'followUp', turnId: 'native-target-turn' },
    }));
    expect(client.hasPendingProviderInput(localId)).toBe(false);
    expect((client as any).executionRunPendingCustody.has(localId)).toBe(false);
    binding.dispose();
    await client.close();
  });

  it.each([400, 401, 403, 404, 414, 422, 429])('surfaces a refused durable acceptance lookup as a typed HTTP failure (%s)', async status => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const get = vi.spyOn(axios, 'get').mockRejectedValueOnce(createTranscriptLookupHttpError({
      message: 'Lookup refused', status, data: { code: 'FST_ERR_MAX_PARAM_LENGTH' },
    }));
    try {
      await expect(client.readDurableProviderInputAcceptanceV1('lookup-refused'))
        .rejects.toMatchObject({ response: { status } });
      expect(get).toHaveBeenCalledTimes(1);
      expect(listDeliveryStatusesMock).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });

  it.each([
    ['unhealthy lookup', createTranscriptLookupHttpError({
      message: 'connection reset',
      code: 'ECONNRESET',
    })],
  ])('keeps durable provider-input acceptance unknown on %s', async (_label, lookupError) => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    vi.spyOn(axios, 'get').mockRejectedValueOnce(lookupError);

    await expect(client.readDurableProviderInputAcceptanceV1('lookup-failed'))
      .resolves.toBe('unknown');
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();

    await client.close();
  });

  it('keeps durable provider-input acceptance unknown on mismatched or invalid exact lookup responses', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce({
        status: 200,
        data: {
          message: {
            id: 'wrong-message',
            seq: 42,
            localId: 'another-local-id',
            sidechainId: null,
            createdAt: 100,
            updatedAt: 101,
            content: {
              t: 'plain',
              v: { role: 'user', content: { type: 'text', text: 'another prompt' } },
            },
          },
        },
      } as never)
      .mockResolvedValueOnce({
        status: 200,
        data: { message: { id: 'malformed' } },
      } as never);

    await expect(client.readDurableProviderInputAcceptanceV1('lookup-mismatched'))
      .resolves.toBe('unknown');

    await expect(client.readDurableProviderInputAcceptanceV1('lookup-malformed'))
      .resolves.toBe('unknown');
    expect(listDeliveryStatusesMock).not.toHaveBeenCalled();

    await client.close();
  });

  it('cancels a pending terminal refusal write through the existing Session close lifetime', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    let entered!: () => void;
    const blockEntered = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    let writeSignal: AbortSignal | undefined;
    blockDeliveryMock.mockImplementation((request: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
      writeSignal = request.signal;
      release = () => reject(new Error('Cancelled pending transport fixture'));
      request.signal?.addEventListener('abort', release, { once: true });
      entered();
    }));
    markMaterializedProviderInput(client, 'refusal-being-written');
    const settlement = client.observeProviderInputSettlement({ kind: 'rejected_before_effect',
      localId: 'refusal-being-written', userMessageSeq: null, reason: 'provider_rejected_before_acceptance',
      diagnostic: { code: 'native_agent_session_mode_unavailable', severity: 'error' }, retryable: false });
    try {
      await blockEntered;
      expect(writeSignal).toBeInstanceOf(AbortSignal);
      await client.close();
      expect(writeSignal?.aborted).toBe(true);
      await settlement;
    } finally {
      release();
      await settlement;
      await client.close();
    }
  });

  it.each([false, true])('durably blocks an exact startup-refused original across reconstruction (transient failure=%s)', async transientFailure => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const localId = 'startup-refused-original';
    const pendingState = { known: true as const, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2 };
    const blocked = new Map<string, ReturnType<typeof PendingDeliveryBlockedReasonSchema.parse>>();
    // Home transport is the boundary. The real client, host normalizer and
    // restart reader retain ownership of settlement and replay eligibility.
    blockDeliveryMock.mockImplementation(async (request: { localId: string; reason: unknown }) => {
      blocked.set(request.localId, PendingDeliveryBlockedReasonSchema.parse(request.reason));
      return { pendingQueueState: pendingState };
    });
    if (transientFailure) blockDeliveryMock.mockRejectedValueOnce(new Error('Home temporarily unavailable'));
    listDeliveryStatusesMock.mockImplementation(async () => [{ localId,
      status: blocked.has(localId) ? 'blocked' : 'delivering',
      deliveryStatus: blocked.has(localId)
        ? { status: 'blocked', reason: blocked.get(localId) }
        : { status: 'delivering' },
    }]);
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    try {
      markMaterializedProviderInput(client, localId);
      const binding = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
      const refusal = { type: 'input-rejected' as const, userMessageSeq: null, retryable: false,
        diagnostic: { code: 'native_agent_session_mode_unavailable', severity: 'error' as const } };
      binding.observeProviderInputOutcome({ ...refusal, localInputId: 'foreign-original' });
      expect(blocked.size).toBe(0);
      expect(client.hasPendingProviderInput(localId)).toBe(true);
      binding.observeProviderInputOutcome({ ...refusal, localInputId: localId });
      await client.flush();
      if (transientFailure) {
        expect(blocked.size).toBe(0);
        expect(client.hasPendingProviderInput(localId)).toBe(true);
        // A normal Pending wake rejoins the existing retained settlement owner;
        // no second native outcome, local-id offer or independent retry is used.
        await client.reconcilePendingProviderInputCustodyBeforeMaterialization();
      }
      expect(blocked.get(localId)).toBe('provider_rejected_before_acceptance');
      expect(client.hasPendingProviderInput(localId)).toBe(false);
      expect(resolveAcceptedMock).not.toHaveBeenCalled();
    } finally { await client.close(); }
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const replacement = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({
      id: 's1', pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2,
    }));
    try {
      await expect(replacement.readDurableProviderInputAcceptanceV1(localId)).resolves.toBe('not_accepted');
      await expect(replacement.materializeNextPendingMessageSafely()).resolves.toMatchObject({ type: 'no_pending' });
      expect([...blocked.keys()]).toEqual([localId]);
    } finally { await replacement.close(); }
  });

  it('routes normalized accepted, pre-effect, and ambiguous outcomes through the canonical Pending actions', async () => {
    resolveAcceptedMock.mockResolvedValue({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 0, pendingVersion: 2 },
    });
    blockDeliveryMock.mockResolvedValue({
      pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 2, pendingVersion: 4 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const materializationRuntime = (client as any).materializationRuntime;
    for (const localId of ['accepted-local', 'rejected-local', 'uncertain-local']) {
      materializationRuntime.markPendingQueueMaterializedLocalId(localId);
    }

    const accepted = client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'accepted-local',
      userMessageSeq: 1,
    });
    const rejected = client.observeProviderInputSettlement({
      kind: 'rejected_before_effect',
      localId: 'rejected-local',
      userMessageSeq: 2,
      reason: 'provider_rejected_before_acceptance',
      diagnostic: { code: 'provider_request_rejected', severity: 'error', details: { httpStatus: 402 } },
      retryable: false,
    });
    const uncertain = client.observeProviderInputSettlement({
      kind: 'effect_may_have_occurred',
      localId: 'uncertain-local',
      userMessageSeq: 3,
      issue: { code: 'response_lost', severity: 'error' },
    });

    await Promise.all([accepted, rejected, uncertain]);
    await vi.waitFor(() => expect(resolveAcceptedMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(blockDeliveryMock).toHaveBeenCalledTimes(2));
    expect(blockDeliveryMock).toHaveBeenCalledWith(expect.objectContaining({
      localId: 'rejected-local',
      reason: 'provider_rejected_before_acceptance',
      runtimeIssueV1: expect.objectContaining({
        code: 'provider_request_rejected',
        failureCause: expect.objectContaining({ httpStatus: 402 }),
      }),
    }));
    expect(blockDeliveryMock).toHaveBeenCalledWith(expect.objectContaining({
      localId: 'uncertain-local',
      reason: 'delivery_outcome_uncertain',
    }));
    expect(client.hasPendingProviderInput('accepted-local')).toBe(false);
    expect(client.hasPendingProviderInput('rejected-local')).toBe(false);
    expect(client.hasPendingProviderInput('uncertain-local')).toBe(true);

  });

  it('releases local custody only when the current server requeues a conditional steer', async () => {
    blockDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 5 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'conditional-steer-requeued-local';
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);
    (client as any).materializationRuntime.markAgentQueueEchoSuppressedLocalId(localId);

    await expect(client.observeProviderInputSettlement({
      kind: 'rejected_before_effect',
      localId,
      userMessageSeq: 42,
      reason: 'conditional_steer_unavailable',
      diagnostic: { code: 'steering_unavailable', severity: 'warning' },
      retryable: true,
    })).resolves.toBe(true);

    expect(blockDeliveryMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      localId,
      reason: 'conditional_steer_unavailable',
    }));
    expect(client.hasPendingProviderInput(localId)).toBe(false);
    expect((client as any).materializationRuntime.hasAgentQueueEchoSuppressedLocalId(localId)).toBe(false);
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);
    expect(client.hasPendingProviderInput(localId)).toBe(true);
  });

  it('does not reopen delivery when an older server degrades a conditional steer to a strict block', async () => {
    blockDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 5 },
      usedLegacySteeringUnavailableFallback: true,
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'conditional-steer-legacy-blocked-local';
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);
    (client as any).materializationRuntime.markAgentQueueEchoSuppressedLocalId(localId);

    await expect(client.observeProviderInputSettlement({
      kind: 'rejected_before_effect',
      localId,
      userMessageSeq: 43,
      reason: 'conditional_steer_unavailable',
      diagnostic: { code: 'steering_unavailable', severity: 'warning' },
      retryable: true,
    })).resolves.toBe(true);

    expect(client.hasPendingProviderInput(localId)).toBe(false);
    expect((client as any).materializationRuntime.hasAgentQueueEchoSuppressedLocalId(localId)).toBe(true);
  });

  it('does not publish a configured model from provider acceptance', async () => {
    resolveAcceptedMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 2 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const fixture = createPlainSessionFixture({ id: 's1' });
    const metadata: typeof fixture.metadata = {
      ...fixture.metadata,
      sessionModelsV1: { v: 1, agentId: 'codex', updatedAt: 10, currentModelId: 'actual-model', availableModels: [] },
      modelSelectionIntentV1: {
        v: 1,
        updatedAt: 20,
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: null,
          modelId: 'gpt-5.6-sol',
        },
      },
    };
    const credentials = { token: 'tok', encryption: null };
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
      metadata, agentState: null, storedContentMode: 'plain' });
    const raw = createSessionRecordFixture({ id: 's1', encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadataVersion: 0, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, share: null });
    const previousGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      const path = new URL(String(args[0])).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (path === '/v2/sessions/s1') return { status: 200, data: { session: raw } };
      return await previousGet(...args);
    });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', { ...fixture, metadata,
      metadataLayoutVersion: 1 }, { metadataAuthority: { kind: 'owner', credentials } });
    markMaterializedProviderInput(client, 'accepted-local');
    const acceptance = {
      kind: 'accepted' as const,
      localId: 'accepted-local',
      userMessageSeq: 43,
      appliedModel: {
        provider: 'codex',
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: null,
          modelId: 'gpt-5.6-terra',
        },
      },
    };
    await client.observeProviderInputSettlement(acceptance);
    // Join the real metadata writer queue; the socket testkit owns its Home ACKs.
    await client.updateMetadata(metadata => metadata);
    expect(client.getMetadataSnapshot()?.sessionAppliedModelV1).toBeUndefined();
    expect(client.getMetadataSnapshot()?.sessionModelsV1?.currentModelId).toBe('actual-model');
    expect(client.getMetadataSnapshot()?.modelSelectionIntentV1?.selection?.modelId).toBe('gpt-5.6-sol');
  });

  it.each(['refused again', 'accepted'] as const)('hands a refused message over once more after Send now and records its new outcome (%s)', async second => {
    blockDeliveryMock.mockResolvedValue({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2 },
    });
    resolveAcceptedMock.mockResolvedValue({
      didResolve: true, pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'refused-then-sent-now';
    const message = { role: 'user' as const, content: { type: 'text' as const, text: 'try this' }, localId, meta: {} } as UserMessage;
    let deliver: ((message: UserMessage) => unknown) | undefined;
    const queueSession = {
      sessionId: 's1', updateMetadata: () => undefined, getCommittedUserMessageSeq: () => 7,
      onUserMessage: (handler: (message: UserMessage) => unknown) => { deliver = handler; },
    };
    const queued: string[] = [];
    const push = (prompt: PermissionModeQueuedPrompt) => { queued.push(prompt.localId ?? ''); };
    registerPermissionModeMessageQueueBinding({
      session: queueSession, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => undefined,
      queue: { getContextOnlyMessages: () => [], push, pushIsolate: push, pushIsolateAndClear: push },
    });
    const { observeProviderInputOutcome } = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
    const refuse = () => observeProviderInputOutcome({ type: 'input-rejected', localId, userMessageSeq: 7,
      diagnostic: { code: 'cloud_permission_policy_unsupported', severity: 'error' }, retryable: false });

    markMaterializedProviderInput(client, localId);
    deliver?.(message);
    refuse();
    await vi.waitFor(() => expect(client.hasPendingProviderInput(localId)).toBe(false));

    // Send now: Home hands the same message over again.
    markMaterializedProviderInput(client, localId);
    deliver?.(message);
    expect(queued).toEqual([localId, localId]);
    if (second === 'accepted') observeProviderInputOutcome({ type: 'input-accepted', localId, userMessageSeq: 7,
      delivery: { kind: 'newTurn', turnId: 'turn-after-send-now' } });
    else refuse();
    await vi.waitFor(() => expect(second === 'accepted' ? resolveAcceptedMock : blockDeliveryMock)
      .toHaveBeenCalledTimes(second === 'accepted' ? 1 : 2));
    await vi.waitFor(() => expect(client.hasPendingProviderInput(localId)).toBe(false));
  });

  it('releases a failed pre-dispatch claim so Send now can materialize the retained input again', async () => {
    blockDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 2, pendingBlockedCount: 1, pendingVersion: 2 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'access-withdrawn-before-dispatch';
    markMaterializedProviderInput(client, localId);
    const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
      mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
    let deliver: ((message: UserMessage) => unknown) | undefined;
    const queueSession = { sessionId: 's1', updateMetadata: () => undefined,
      onUserMessage: (handler: (message: UserMessage) => unknown) => { deliver = handler; } };
    const push = (prompt: PermissionModeQueuedPrompt) => { queue.pushIsolate({ ...prompt,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
    }, { permissionMode: 'default' }); };
    registerPermissionModeMessageQueueBinding({
      session: queueSession, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => undefined,
      queue: { getContextOnlyMessages: () => [], push, pushIsolate: push, pushIsolateAndClear: push },
    });
    const message = { role: 'user' as const, content: { type: 'text' as const, text: 'retained input' }, localId, meta: {} } as UserMessage;
    deliver?.(message);
    const runtime = {
      beginTurnLifecycle: vi.fn(), sendTurnPrompt: vi.fn(async () => undefined),
      steerInFlightTurn: vi.fn(async () => undefined), waitForTurnCompletion: vi.fn(async () => undefined),
      subscribeRuntimeEvents: () => () => undefined, cancelTurn: async () => undefined,
      readSessionIdentity: () => ({ sessionId: 'native-session' }),
      updateSessionRuntimeConfig: async () => undefined, resetOrDisposeRuntime: async () => undefined,
    } satisfies RuntimeTurnOperations;
    let ready = false;
    await runPermissionModePromptLoop({
      providerName: 'Test Provider', agentMessageType: 'qwen', explicitPermissionMode: undefined,
      session: client, messageQueue: queue, runtime,
      permissionHandler: { setPermissionMode() {}, reset() {} },
      createOverrideSynchronizer: () => ({ syncFromMetadata() {}, async flushPendingAfterStart() {} }),
      messageBuffer: new MessageBuffer(), shouldExit: () => ready,
      getAbortSignal: () => new AbortController().signal, keepAlive() {}, setThinking() {},
      sendReady: () => { ready = true; }, currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {},
      formatPromptErrorMessage: error => String(error), registerProviderAcceptedEffect() {},
    });
    expect(runtime.sendTurnPrompt).not.toHaveBeenCalled();
    expect(blockDeliveryMock).toHaveBeenCalledWith(expect.objectContaining({ localId }));
    expect(client.hasPendingProviderInput(localId)).toBe(false);
    // Restored access and Send now rearm this same durable identity at Home.
    // The old pre-effect claim must no longer hold the consumer ahead of it.
    listDeliveryStatusesMock.mockResolvedValueOnce([{ localId, deliveryStatus: { status: 'queued' } }]);
    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);
    markMaterializedProviderInput(client, localId);
    expect(client.hasPendingProviderInput(localId)).toBe(true);
    // The same message is work again, not a repeat of the refused one.
    expect(queue.size()).toBe(0);
    deliver?.(message);
    expect(queue.size()).toBe(1);
  });

  it.each([
    'terminal_composer_draft',
    'runtime_config_blocked',
    'provider_unavailable_before_acceptance',
  ] as const)('retains the exact claim through reversible %s blocking for late acceptance', async (reason) => {
    blockDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2 },
    });
    resolveAcceptedMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = `reversible-${reason}`;
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);

    client.observeProviderInputSettlement({
      kind: 'rejected_before_effect',
      localId,
      userMessageSeq: 42,
      reason,
      diagnostic: { code: reason, severity: 'error' },
      retryable: true,
    });

    await vi.waitFor(() => expect(blockDeliveryMock).toHaveBeenCalledTimes(1));
    expect(client.hasPendingProviderInput(localId)).toBe(true);

    client.observeProviderInputSettlement({
      kind: 'accepted',
      localId,
      userMessageSeq: 42,
    });

    await vi.waitFor(() => expect(resolveAcceptedMock).toHaveBeenCalledTimes(1));
    expect(client.hasPendingProviderInput(localId)).toBe(false);
  });

  it('retires local custody only after the exact pre-provider rejection is durably blocked', async () => {
    blockDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'admission-unavailable-blocked-local';
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);

    await expect(client.observeProviderInputSettlement({
      kind: 'rejected_before_effect',
      localId,
      userMessageSeq: 42,
      reason: 'provider_unavailable_before_acceptance',
      diagnostic: { code: 'daemon_turn_admission_unavailable', severity: 'error' },
      retryable: true,
      retireLocalCustodyAfterDurableBlock: true,
    })).resolves.toBe(true);

    await vi.waitFor(() => expect(blockDeliveryMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(client.hasPendingProviderInput(localId)).toBe(false));

    // A later materialization of the same exact local id is no longer suppressed by stale
    // pre-provider custody once the terminal block has been acknowledged.
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);
    expect(client.hasPendingProviderInput(localId)).toBe(true);
  });

  it('retains exact local custody when the pre-provider durable block fails', async () => {
    blockDeliveryMock.mockRejectedValueOnce(new Error('block unavailable'));
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'admission-unavailable-block-failed-local';
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);

    await expect(client.observeProviderInputSettlement({
      kind: 'rejected_before_effect',
      localId,
      userMessageSeq: 42,
      reason: 'provider_unavailable_before_acceptance',
      diagnostic: { code: 'daemon_turn_admission_unavailable', severity: 'error' },
      retryable: true,
      retireLocalCustodyAfterDurableBlock: true,
    })).resolves.toBe(false);

    await vi.waitFor(() => expect(blockDeliveryMock).toHaveBeenCalledTimes(1));
    expect(client.hasPendingProviderInput(localId)).toBe(true);
  });

  it('retains generic provider-unavailable custody without exact pre-provider proof', async () => {
    blockDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'generic-provider-unavailable-local';
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);

    client.observeProviderInputSettlement({
      kind: 'rejected_before_effect',
      localId,
      userMessageSeq: 42,
      reason: 'provider_unavailable_before_acceptance',
      diagnostic: { code: 'provider_unavailable_before_acceptance', severity: 'error' },
      retryable: true,
    });

    await vi.waitFor(() => expect(blockDeliveryMock).toHaveBeenCalledTimes(1));
    expect(client.hasPendingProviderInput(localId)).toBe(true);

    // The person sends it again: Home queues it anew, and it must be claimable like any other message.
    listDeliveryStatusesMock.mockResolvedValueOnce([{ localId, deliveryStatus: { status: 'queued' } }]);
    await expect(client.reconcilePendingProviderInputCustodyBeforeMaterialization()).resolves.toBe(true);
    expect(client.hasPendingProviderInput(localId)).toBe(false);
  });

  it.each([1, 2])('retries a typed turn-publication prerequisite once its own Turn publication drains (%s pending answers)', async (pendingAnswers) => {
    // The real transport and response schema run below the network boundary.
    const transport = await vi.importActual<typeof import('./pendingQueueV2Transport')>('./pendingQueueV2Transport');
    resolveAcceptedMock.mockImplementation(transport.resolveAcceptedPendingQueueV2Delivery);
    const infoFile = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    // Only the timer clock is fake: the Turn publication drain may do real I/O.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let attempts = 0;
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event === 'session-turn-mutation') {
        const mutation = payload as { observedAt: number };
        return { ok: true, receipt: { ...mutation, decision: 'applied', appliedAt: mutation.observedAt } };
      }
      if (event !== 'pending-delivery-accepted-v1') return resolveApiSessionSocketDefaultAck(event, payload);
      attempts += 1;
      return attempts <= pendingAnswers
        ? { ok: false, error: 'turn-publication-pending' }
        : { ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3,
          message: { id: 'published-input', seq: 43, localId: 'publication-local', content: null, createdAt: 10, updatedAt: 10 } };
    } });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'publication-local');
    // The accepted lifecycle has already queued this Turn's begin.
    void client.enqueueSessionTurnMutation({ v: 1, sessionId: 's1', mutationId: 'host-begin', action: 'begin',
      turnId: 'host-turn', agentId: 'codex', observedAt: 5 });
    const settlement = client.observeProviderInputSettlement({ kind: 'accepted', localId: 'publication-local',
      userMessageSeq: null, providerTurnId: 'host-turn', providerDeliveryKind: 'newTurn', acceptedAtMs: 10 });
    // No clock advance: the prerequisite is this client's own queued Turn
    // publication, so the retry follows its drain rather than a timer.
    const startedAt = performance.now();
    while (attempts < 2 && performance.now() - startedAt < 30_000) await new Promise(resolve => setImmediate(resolve));
    expect(attempts).toBe(2);
    const scheduledRetries = () => infoFile.mock.calls.filter(([message]) => message === '[pendingQueue] provider-input settlement retry scheduled').length;
    if (pendingAnswers === 1) expect(scheduledRetries()).toBe(0);
    if (pendingAnswers === 2) {
      // Still unpublished after the drain: the existing bounded backoff applies.
      expect(client.hasPendingProviderInput('publication-local')).toBe(true);
      await vi.waitFor(() => expect(scheduledRetries()).toBe(1));
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs);
      expect(attempts).toBe(3);
    }
    await settlement;
    expect(client.hasPendingProviderInput('publication-local')).toBe(false);
    expect(client.getCommittedUserMessageSeq('publication-local')).toBe(43);
    await client.close();
  });

  it.each([false, true])('settles after a late Turn begin (transient relay failure first: %s)', async (transientFailureFirst) => {
    // Live order (P03-SEND-PATH): provider acceptance settles while the accepted lifecycle
    // still holds this Turn's begin; a drain of already-queued Turn writes finds nothing.
    const transport = await vi.importActual<typeof import('./pendingQueueV2Transport')>('./pendingQueueV2Transport');
    resolveAcceptedMock.mockImplementation(transport.resolveAcceptedPendingQueueV2Delivery);
    const infoFile = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let attempts = 0;
    let beginPublished = false;
    const transientRetryMs = 30_000;
    // Home model: the accepted settlement waits until the exact Turn row exists.
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event === 'session-turn-mutation') {
        const mutation = payload as Readonly<{ v: 1; sessionId: string; mutationId: string; action: string; turnId?: string; observedAt: number }>;
        if (mutation.action === 'begin' && mutation.turnId === 'late-turn') beginPublished = true;
        return { ok: true, receipt: { v: 1, sessionId: mutation.sessionId, mutationId: mutation.mutationId, turnId: mutation.turnId,
          action: mutation.action, decision: 'applied', observedAt: mutation.observedAt, appliedAt: mutation.observedAt } };
      }
      if (event !== 'pending-delivery-accepted-v1') return resolveApiSessionSocketDefaultAck(event, payload);
      attempts += 1;
      if (transientFailureFirst && attempts === 1) {
        return { ok: false, error: 'transaction-unavailable', retryAfterMs: transientRetryMs };
      }
      return beginPublished
        ? { ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3,
          message: { id: 'late-input', seq: 44, localId: 'late-local', content: null, createdAt: 10, updatedAt: 10 } }
        : { ok: false, error: 'turn-publication-pending' };
    } });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'late-local');
    const settlement = client.observeProviderInputSettlement({ kind: 'accepted', localId: 'late-local',
      userMessageSeq: null, providerTurnId: 'late-turn', providerDeliveryKind: 'newTurn', acceptedAtMs: 10 });
    const scheduledRetries = () => infoFile.mock.calls.filter(([message]) => message === '[pendingQueue] provider-input settlement retry scheduled').length;
    await waitForSettlementAttempt(() => attempts, 1);
    if (transientFailureFirst) {
      await vi.advanceTimersByTimeAsync(transientRetryMs);
      await waitForSettlementAttempt(() => attempts, 2);
    }
    const startedAt = performance.now();
    const attemptsBeforeBegin = attempts;
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
    // The lifecycle now admits this Turn's begin.
    await client.enqueueSessionTurnMutation({ v: 1, sessionId: 's1', mutationId: 'late-begin', action: 'begin',
      turnId: 'late-turn', agentId: 'codex', observedAt: 20 });
    // No clock advance: the retry follows the begin's own delivery, not the 1 s timer.
    while (client.hasPendingProviderInput('late-local') && performance.now() - startedAt < 30_000) {
      await new Promise(resolve => setImmediate(resolve));
    }
    expect({ beginPublished, attempts, scheduledRetries: scheduledRetries(), pending: client.hasPendingProviderInput('late-local') })
      .toEqual({ beginPublished: true, attempts: attemptsBeforeBegin + 1, scheduledRetries: attemptsBeforeBegin - 1, pending: false });
    await settlement;
    expect(client.getCommittedUserMessageSeq('late-local')).toBe(44);
    await client.close();
  });

  it('publishes an accepted follow-up between earlier and later queued Turn observations', async () => {
    const transport = await vi.importActual<typeof import('./pendingQueueV2Transport')>('./pendingQueueV2Transport');
    resolveAcceptedMock.mockImplementation(transport.resolveAcceptedPendingQueueV2Delivery);
    const earlierOffered = createDeferred<void>();
    const releaseEarlier = createDeferred<void>();
    const published: string[] = [];
    const localId = 'ordered-follow-up';
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
      if (event === 'session-turn-mutation') {
        const mutation = payload as { turnId: string; observedAt: number };
        if (mutation.turnId === 'earlier-turn') {
          earlierOffered.resolve();
          await releaseEarlier.promise;
        }
        published.push(mutation.turnId);
        return { ok: true, receipt: { ...mutation, decision: 'applied', appliedAt: mutation.observedAt } };
      }
      if (event === 'pending-delivery-accepted-v1') {
        published.push(localId);
        return { ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3,
          message: { id: localId, seq: 44, localId, content: null, createdAt: 10, updatedAt: 10 } };
      }
      return resolveApiSessionSocketDefaultAck(event, payload);
    } });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const begin = (turnId: string) => client.enqueueSessionTurnMutation({
      v: 1, sessionId: 's1', mutationId: turnId, action: 'begin', turnId, agentId: 'codex', observedAt: 5,
    });
    try {
      await begin('published-turn');
      await client.awaitTurnPublication('published-turn', new AbortController().signal);
      published.length = 0;
      await begin('earlier-turn');
      await earlierOffered.promise;
      markMaterializedProviderInput(client, localId);
      const settlement = client.observeProviderInputSettlement({ kind: 'accepted', localId, userMessageSeq: null,
        providerTurnId: 'published-turn', providerDeliveryKind: 'steer', acceptedAtMs: 10 });
      await begin('later-turn');
      client.onUserMessage(() => {});
      expect(published).toEqual([]);
      releaseEarlier.resolve();
      await settlement;
      await client.awaitTurnPublication('later-turn', new AbortController().signal);
      expect(published).toEqual(['earlier-turn', localId, 'later-turn']);
    } finally {
      releaseEarlier.resolve();
      await client.close();
    }
  });

  it.each([1, 1_250, 60_001])('preserves the server settlement retry delay (%s ms) and accepts exact committed replay', async (retryAfterMs) => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    resolveAcceptedMock
      .mockRejectedValueOnce(new PendingQueueAcceptedSettlementError(
        'transaction-unavailable',
        retryAfterMs,
        'accepted-settlement-1',
      ))
      .mockResolvedValueOnce({
        didResolve: false,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
        message: { localId: 'accepted-local', seq: 43 },
      });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const materializationRuntime = (client as any).materializationRuntime;
    materializationRuntime.markPendingQueueMaterializedLocalId('accepted-local');

    client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'accepted-local',
      userMessageSeq: 43,
    });
    await waitForSettlementAttempt(() => resolveAcceptedMock.mock.calls.length, 1);
    expect(client.hasPendingProviderInput('accepted-local')).toBe(true);
    await vi.advanceTimersByTimeAsync(retryAfterMs - 1);
    expect(resolveAcceptedMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await waitForSettlementAttempt(() => resolveAcceptedMock.mock.calls.length, 2);
    expect(client.hasPendingProviderInput('accepted-local')).toBe(false);
    expect(client.getCommittedUserMessageSeq('accepted-local')).toBe(43);
    expect(resolveAcceptedMock.mock.calls[0][0].acceptedDelivery).toBeUndefined();
    expect(resolveAcceptedMock.mock.calls[1][0].acceptedDelivery).toBeUndefined();
    expect(infoFileSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ localId: 'accepted-local', retryAfterMs }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('records a permanent accepted-settlement conflict in the default file log without terminal output', async () => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    resolveAcceptedMock.mockRejectedValueOnce(
      new PendingQueueAcceptedSettlementError('transcript-conflict', undefined, 'accepted-settlement-final'),
    );
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'accepted-final-failure-local';
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);

    await expect(client.observeProviderInputSettlement({
      kind: 'accepted',
      localId,
      userMessageSeq: null,
    })).resolves.toBe(false);

    expect(infoFileSpy).toHaveBeenCalledOnce();
    expect(infoFileSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sessionId: 's1',
        localId,
        reason: 'settlement_error',
        attempt: 1,
        error: expect.objectContaining({
          code: 'pending_queue_accepted_settlement_failed',
          settlementError: 'transcript-conflict',
          correlationId: 'accepted-settlement-final',
        }),
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
    expect(client.hasPendingProviderInput(localId)).toBe(true);
  });

  it('records an unexpected accepted-settlement resolution crash in the default file log without terminal output', async () => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    resolveAcceptedMock.mockRejectedValueOnce({
      toString() {
        throw new Error('settlement diagnostic serialization failed');
      },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'accepted-crash-local';
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId(localId);

    await expect(client.observeProviderInputSettlement({
      kind: 'accepted',
      localId,
      userMessageSeq: null,
    })).resolves.toBe(false);

    expect(infoFileSpy).toHaveBeenCalledOnce();
    expect(infoFileSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sessionId: 's1',
        localId,
        error: expect.objectContaining({
          message: 'settlement diagnostic serialization failed',
        }),
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
    expect(client.hasPendingProviderInput(localId)).toBe(true);
  });

  it.each(['plain', 'e2ee'] as const)('records the exact committed message returned by a first accepted settlement (%s)', async (mode) => {
    resolveAcceptedMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 2 },
      message: { localId: 'accepted-first-local', seq: 44 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const encryptionKey = new Uint8Array(32).fill(7);
    const session = mode === 'plain' ? createPlainSessionFixture({ id: 's1' }) : {
      ...createPlainSessionFixture({ id: 's1' }), encryptionMode: 'e2ee' as const,
      encryptionKey, encryptionVariant: 'dataKey' as const,
    };
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', session);
    markMaterializedProviderInput(client, 'accepted-first-local');

    client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'accepted-first-local',
      userMessageSeq: null,
      providerDeliveryKind: 'steer',
      providerTurnId: 'turn-observed',
      acceptedAtMs: 1234,
    });

    await vi.waitFor(() => expect(resolveAcceptedMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(client.hasPendingProviderInput('accepted-first-local')).toBe(false));
    expect(client.getCommittedUserMessageSeq('accepted-first-local')).toBe(44);
    expect(resolveAcceptedMock.mock.calls[0][0].acceptedTurn)
      .toEqual({ kind: 'steer', turnId: 'turn-observed' });
    const acceptedDelivery = resolveAcceptedMock.mock.calls[0][0].acceptedDelivery;
    const facts = { v: 1, acceptedAtMs: 1234, delivery: { kind: 'steer', turnId: 'turn-observed' } };
    if (mode === 'plain') expect(acceptedDelivery).toEqual({ t: 'plain', v: facts });
    else {
      expect(acceptedDelivery).toEqual({ t: 'encrypted', c: expect.any(String) });
      expect(decrypt(encryptionKey, 'dataKey', decodeBase64(acceptedDelivery.c))).toEqual(facts);
    }
  });

  it('retries repeated transient settlement failures without requiring an explicit wake', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const ackResponseLoss = new SocketAckError({
      code: 'socket_ack_timeout',
      event: 'pending-delivery-accepted-v1',
      timeoutMs: 10_000,
    });
    resolveAcceptedMock
      .mockRejectedValueOnce(ackResponseLoss)
      .mockRejectedValueOnce(new PendingQueueAcceptedSettlementError('transaction-unavailable', 1_250))
      .mockResolvedValueOnce({
        didResolve: false,
        message: { localId: 'response-lost-local', seq: 43 },
      });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'response-lost-local');

    client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'response-lost-local',
      userMessageSeq: 43,
    });
    await waitForSettlementAttempt(() => resolveAcceptedMock.mock.calls.length, 1);
    await vi.advanceTimersByTimeAsync(1_000);
    await waitForSettlementAttempt(() => resolveAcceptedMock.mock.calls.length, 2);
    expect(client.hasPendingProviderInput('response-lost-local')).toBe(true);

    sessionSocketStub.trigger('session-turn-updated', { status: 'completed' });
    await vi.advanceTimersByTimeAsync(60_000);

    await waitForSettlementAttempt(() => resolveAcceptedMock.mock.calls.length, 3);
    expect(client.hasPendingProviderInput('response-lost-local')).toBe(false);
    client.wakePendingMaterialization();
    await vi.advanceTimersByTimeAsync(0);

    expect(resolveAcceptedMock).toHaveBeenCalledTimes(3);
    expect(resolveAcceptedMock).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 's1', localId: 'response-lost-local',
    }));
    expect(client.hasPendingProviderInput('response-lost-local')).toBe(false);
    expect(client.getCommittedUserMessageSeq('response-lost-local')).toBe(43);

    client.wakePendingMaterialization();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resolveAcceptedMock).toHaveBeenCalledTimes(3);
    await client.close();
  });

  it.each([false, true])('settles internal ACK failures without replaying input and cancels on close=%s', async (closeDuringRetry) => {
    const actualTransport = await vi.importActual<typeof import('./pendingQueueV2Transport')>('./pendingQueueV2Transport');
    resolveAcceptedMock.mockImplementation(actualTransport.resolveAcceptedPendingQueueV2Delivery);
    let settlementRequests = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAck: (event) => {
        if (event !== 'pending-delivery-accepted-v1') return { ok: true };
        settlementRequests += 1;
        if (settlementRequests <= 2) return { ok: false, error: 'internal' };
        return {
          ok: true, didResolve: false,
          pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 4,
          message: {
            id: 'committed-first', seq: 43, localId: 'accepted-before-internal',
            messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'first prompt' } } },
            createdAt: 1000, updatedAt: 1000,
          },
        };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    markMaterializedProviderInput(client, 'accepted-before-internal');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const settlement = client.observeProviderInputSettlement({ kind: 'accepted', localId: 'accepted-before-internal', userMessageSeq: null });
    await waitForSettlementAttempt(() => settlementRequests, 1);
    expect(client.hasPendingProviderInput('accepted-before-internal')).toBe(true);
    if (closeDuringRetry) {
      await client.close();
      await expect(settlement).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settlementRequests).toBe(1);
      expect(sendSessionMessageMock).not.toHaveBeenCalled();
      return;
    }
    await vi.advanceTimersByTimeAsync(1_000);
    await waitForSettlementAttempt(() => settlementRequests, 2);
    await vi.advanceTimersByTimeAsync(1_000);
    await waitForSettlementAttempt(() => settlementRequests, 3);
    // The boolean reports pre-provider rejection retirement, not accepted settlement.
    await expect(settlement).resolves.toBe(false);
    expect(client.hasPendingProviderInput('accepted-before-internal')).toBe(false);
    expect(client.getCommittedUserMessageSeq('accepted-before-internal')).toBe(43);
    expect(sendSessionMessageMock).not.toHaveBeenCalled();
    expect(sessionSocketStub.disconnect).not.toHaveBeenCalled();
    await client.close();
  });

  it('abandons the accepted settlement retry when the session connection epoch changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    resolveAcceptedMock
      .mockRejectedValueOnce(new PendingQueueAcceptedSettlementError('transaction-unavailable', 1_250))
      .mockResolvedValueOnce({ didResolve: true });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const materializationRuntime = (client as any).materializationRuntime;
    materializationRuntime.markPendingQueueMaterializedLocalId('epoch-fenced-local');

    client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'epoch-fenced-local',
      userMessageSeq: 43,
    });
    await waitForSettlementAttempt(() => resolveAcceptedMock.mock.calls.length, 1);

    (client as any).sessionConnectionEpoch += 1;
    await vi.advanceTimersByTimeAsync(1_250);

    expect(resolveAcceptedMock).toHaveBeenCalledTimes(1);
    expect(client.hasPendingProviderInput('epoch-fenced-local')).toBe(true);
  });

  it('keeps an unrelated accepted-settlement no-op visible for exact reconciliation', async () => {
    const infoFileSpy = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    resolveAcceptedMock.mockResolvedValueOnce({
      didResolve: false,
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2 },
      message: null,
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }));
    const materializationRuntime = (client as any).materializationRuntime;
    materializationRuntime.markPendingQueueMaterializedLocalId('unrelated-noop-local');

    client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'unrelated-noop-local',
      userMessageSeq: 43,
    });

    await vi.waitFor(() => expect(resolveAcceptedMock).toHaveBeenCalledTimes(1));
    expect(client.hasPendingProviderInput('unrelated-noop-local')).toBe(true);
    expect(infoFileSpy).toHaveBeenCalledOnce();
    expect(infoFileSpy).toHaveBeenCalledWith(
      '[pendingQueue] accepted provider-input settlement remains unresolved',
      expect.objectContaining({
        sessionId: 's1',
        localId: 'unrelated-noop-local',
        reason: 'settlement_noop_without_exact_commit',
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('re-drives exact provider acceptance after reconnect when acceptance arrived while disconnected', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      features: { sharing: { pendingQueueV2: { enabled: true } } },
      capabilities: {},
    }));
    resolveAcceptedMock.mockResolvedValueOnce({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
      message: { localId: 'accepted-while-disconnected', seq: 45 },
    });
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const fixture = createPlainSessionFixture({ id: 's1' });
    const client = createTestApiSessionClient(ApiSessionClient, 'tok', {
      ...fixture, metadata: { ...fixture.metadata, machineId: 'publisher-machine' },
    });
    (client as any).materializationRuntime.markPendingQueueMaterializedLocalId('accepted-while-disconnected');

    sessionSocketStub.connected = false;
    await expect(client.observeProviderInputSettlement({
      kind: 'accepted',
      localId: 'accepted-while-disconnected',
      userMessageSeq: null,
      providerDeliveryKind: 'followUp',
      providerTurnId: 'turn-before-reconnect',
      acceptedAtMs: 987,
    })).resolves.toBe(false);

    expect(resolveAcceptedMock).not.toHaveBeenCalled();
    expect(client.hasPendingProviderInput('accepted-while-disconnected')).toBe(true);

    sessionSocketStub.connected = true;
    expect(signalConnection).toBeDefined();
    await signalConnection?.();
    await vi.waitFor(() => expect(resolveAcceptedMock).toHaveBeenCalledTimes(1));
    expect(client.hasPendingProviderInput('accepted-while-disconnected')).toBe(false);
    expect(client.getCommittedUserMessageSeq('accepted-while-disconnected')).toBe(45);
    expect(resolveAcceptedMock.mock.calls[0][0].acceptedDelivery).toEqual({ t: 'plain', v: {
      v: 1, acceptedAtMs: 987, delivery: { kind: 'followUp', turnId: 'turn-before-reconnect' },
    } });
  });
});
