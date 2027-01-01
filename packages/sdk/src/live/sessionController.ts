import { AgentStateSchema } from '@happier-dev/session-core/state/agentState';
import { MetadataSchema } from '@happier-dev/session-core/state/metadata';
import {
  createRawMessageNormalizationSequenceState, normalizeRawMessageInSequence, rawRecordSchema,
  type NormalizedMessage,
} from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { createTranscriptStreamSegmentAssembler, interpretTranscriptStreamSegment } from '@happier-dev/session-core/live';
import {
  advanceSessionReceivedMessageCurrentness, isSessionMessageRevisionHeld, isSessionMessageRowCurrent,
} from '@happier-dev/session-core/transcript/currentness';
import { compareTranscriptMessagesOldestFirst } from '@happier-dev/session-core/messages';
import { applyReducedMessages, type OrderedTranscript } from '@happier-dev/session-core/transcript/orderedMessages';
import {
  listPendingRequests, readSharedMetadataActionConfirmationState, readSharedMetadataPresentationCompletedRequests,
  type PendingRequestFacts, type TranscriptRequestStatesCache,
} from '@happier-dev/session-core/pending';
import { buildChangesReadRequest, ChangesResponseSchema, CurrentCursorResponseSchema, readSessionRetainedTranscriptRevisionV1, readSessionUpdatedMessageChangeHintV1 } from '@happier-dev/protocol/changes';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readMachineRpcFailureReply } from '@happier-dev/protocol/rpcErrors';
import type { SessionUserActionAnswerRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1, StoredSessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveAgentStateRequestCoverageOptions } from '@happier-dev/agents/runtime/agent-state-request-coverage';
import { SessionEffectiveAccessV1Schema, type SessionEffectiveAccessV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionTurnLifecycleStatusV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnLifecycleStatusV1';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { SessionMessagePageRowV1, SessionMessageV1, SessionMessagesPageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import {
  callSocketRpc, createHappierSocket, fetchSessionMessagesPage, followSession,
  openSessionStateValue, openSessionStoredContent, repairSessionMessagesTargets,
  type FollowedSessionEvent, type OpenedSessionMessage, type SessionStoredContentContext,
} from '@happier-dev/sync-client';
import {
  createManagedConnectionSupervisor, DEFAULT_MANAGED_CONNECTION_POLICY,
  type ManagedConnectionTransport, type ManagedProbeReportScope, type ReadinessProbeResult,
} from '@happier-dev/connection-supervisor';

import { HappierActionError, HappierClientClosedError, HappierTransportError } from '../errors.js';
import type { ActionExecute, HappierConnectOptions } from '../types.js';
import type { HappierSessionController, HappierSessionLiveOptions, HappierSessionSnapshot } from './types.js';

type SessionSnapshot = Record<string, unknown> & { encryptionMode: 'plain' | 'e2ee' };
type TranscriptOpenedFollowOutputV1 = import('@happier-dev/protocol/actions/specs/session/persistedTranscript').TranscriptOpenedFollowOutputV1;
type SnapshotPatch = { -readonly [K in keyof HappierSessionSnapshot]?: HappierSessionSnapshot[K] };
type LiveParams = Readonly<{
  endpoint: string; token: string; sessionId: string; hasContentCredential: boolean;
  read: (path: string, signal: AbortSignal) => Promise<unknown>;
  execute: ActionExecute;
  release: (leaseId: string) => Promise<void>;
  openContent: (snapshot: SessionSnapshot, signal: AbortSignal) => Promise<Readonly<{ context: SessionStoredContentContext; dispose: () => void }>>;
  closeSignal: AbortSignal;
  registerCloseCleanup: (close: () => Promise<void>) => () => void;
  socketOptions?: NonNullable<HappierConnectOptions['transport']>['socketOptions'];
  options?: HappierSessionLiveOptions;
}>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

type V2SessionByIdResponseSchemaType = typeof import('@happier-dev/protocol/sessions/control/contract').V2SessionByIdResponseSchema;

function readSnapshot(schema: V2SessionByIdResponseSchemaType, value: unknown, sessionId: string): SessionSnapshot {
  const parsed = schema.safeParse(value);
  const session = parsed.success ? parsed.data.session : null;
  if (!session || session.id !== sessionId || (session.encryptionMode !== 'plain' && session.encryptionMode !== 'e2ee')) {
    throw new HappierTransportError('Invalid live Session snapshot.', { code: 'invalid_session_snapshot' });
  }
  return { ...session, encryptionMode: session.encryptionMode };
}

function probeFailure(error: unknown): Exclude<ReadinessProbeResult, { status: 'ready' }> {
  return error instanceof HappierTransportError && (error.status === 401 || error.status === 403)
    ? { status: 'auth_failed', statusCode: error.status, errorMessage: error.message }
    : { status: 'server_unreachable', errorMessage: error instanceof Error ? error.message : 'Live Session transport failed' };
}

let persistedTranscriptModulePromise: Promise<typeof import('@happier-dev/protocol/actions/specs/session/persistedTranscript')> | undefined;
function loadPersistedTranscriptModule() {
  persistedTranscriptModulePromise ??= import('@happier-dev/protocol/actions/specs/session/persistedTranscript');
  return persistedTranscriptModulePromise;
}

let transcriptSourceModulePromise: Promise<typeof import('@happier-dev/agents/runtime/facets/transcriptSource')> | undefined;
function loadTranscriptSourceModule() {
  transcriptSourceModulePromise ??= import('@happier-dev/agents/runtime/facets/transcriptSource');
  return transcriptSourceModulePromise;
}

let sessionControlContractModulePromise: Promise<typeof import('@happier-dev/protocol/sessions/control/contract')> | undefined;
function loadSessionControlContractModule() {
  sessionControlContractModulePromise ??= import('@happier-dev/protocol/sessions/control/contract');
  return sessionControlContractModulePromise;
}

let sessionTurnModulePromise: Promise<typeof import('@happier-dev/protocol/sessions/turns/sessionTurnV1')> | undefined;
function loadSessionTurnModule() {
  sessionTurnModulePromise ??= import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
  return sessionTurnModulePromise;
}

const emptyTranscript = (): OrderedTranscript => ({ messageIdsOldestFirst: [], messagesById: {} });
const unavailableActions = { send: false, respondToPermission: false, answerUserAction: false, abort: false };

/** Both transports feed this one session-core interpretation. Wire readers own only transport state. */
export async function createSessionController(params: LiveParams): Promise<HappierSessionController> {
  const sessionPath = `/v2/sessions/${encodeURIComponent(params.sessionId)}?accessProjectionVersion=1`;
  const owner = new AbortController();
  const signal = AbortSignal.any([owner.signal, params.closeSignal, ...(params.options?.signal ? [params.options.signal] : [])]);
  const listeners = new Set<() => void>();
  let snapshot: HappierSessionSnapshot = {
    connection: 'connecting', history: { loading: true, hasMoreOlder: false }, transcript: emptyTranscript(),
    metadata: null, agentState: null, pendingRequests: [], actions: unavailableActions, lockedReason: null,
  };
  let rawState = createRawMessageNormalizationSequenceState();
  let reducerState = createReducer();
  let assembler = createTranscriptStreamSegmentAssembler();
  let received = new Map<string, Map<string, number>>();
  let interpretation = new AbortController();
  let facts: PendingRequestFacts = { sessionId: params.sessionId, active: false, agentState: null,
    actionConfirmations: null, presentationCompletedRequests: null, projected: null };
  let metadataVersion = -1;
  let agentStateVersion = -1;
  let metadataLayoutVersion: unknown;
  let capabilities: SessionEffectiveAccessV1['capabilities'] | null = null;
  let lastSeq = params.options?.history?.afterSeq ?? 0;
  // Only history coverage moves this boundary. A pushed or repaired row can be older than it.
  let olderBeforeSeq = lastSeq > 0 ? lastSeq + 1 : undefined;
  let changesCursor = 0;
  let content: SessionStoredContentContext = { mode: 'plain' };
  let disposeContent: () => void = () => undefined;
  let selected: 'socket' | 'action' = 'socket';
  let socket: ReturnType<typeof createHappierSocket>['socket'] | undefined;
  let activeTransportSignal: AbortSignal | undefined;
  let supervisor: ReturnType<typeof createManagedConnectionSupervisor> | undefined;
  let unregisterCleanup: (() => void) | undefined;
  let closePromise: Promise<void> | undefined;
  let streamOpening = Promise.resolve();
  let sessionByIdResponseSchema: V2SessionByIdResponseSchemaType | undefined;

  const assertCurrent = (captured = signal) => {
    if (params.closeSignal.aborted || owner.signal.aborted) throw new HappierClientClosedError();
    captured.throwIfAborted();
    signal.throwIfAborted();
  };
  type TranscriptMessage = OrderedTranscript['messagesById'][string];
  const EMPTY_TRANSCRIPT_MESSAGES: readonly TranscriptMessage[] = [];
  let toolCallMessageIds = new Set<string>();
  let transcriptStatesCache: TranscriptRequestStatesCache = {};
  const noteReducedMessages = (changedMessages: readonly TranscriptMessage[], removedRootMessageIds?: readonly string[]) => {
    let toolCallsChanged = false;
    for (const id of removedRootMessageIds ?? []) {
      if (toolCallMessageIds.delete(id)) toolCallsChanged = true;
    }
    for (let i = 0; i < changedMessages.length; i += 1) {
      const message = changedMessages[i]!;
      if (message.kind === 'tool-call') {
        toolCallMessageIds.add(message.id);
        toolCallsChanged = true;
      } else if (toolCallMessageIds.delete(message.id)) {
        toolCallsChanged = true;
      }
    }
    if (toolCallsChanged) {
      transcriptStatesCache.states = undefined;
    }
  };
  const listCurrentPendingRequests = (transcript: OrderedTranscript) => {
    if (transcriptStatesCache.states) {
      return listPendingRequests(facts, undefined, transcriptStatesCache);
    }
    if (toolCallMessageIds.size === 0) {
      return listPendingRequests(facts, EMPTY_TRANSCRIPT_MESSAGES, transcriptStatesCache);
    }
    const toolCallMessages: TranscriptMessage[] = [];
    let inOldestFirstOrder = true;
    let prev: TranscriptMessage | undefined;
    for (const id of toolCallMessageIds) {
      const msg = transcript.messagesById[id];
      if (!msg) continue;
      if (inOldestFirstOrder && prev !== undefined && compareTranscriptMessagesOldestFirst(prev, msg) > 0) {
        inOldestFirstOrder = false;
      }
      toolCallMessages.push(msg);
      prev = msg;
    }
    if (!inOldestFirstOrder && toolCallMessages.length > 1) {
      toolCallMessages.sort(compareTranscriptMessagesOldestFirst);
    }
    return listPendingRequests(facts, toolCallMessages, transcriptStatesCache);
  };
  const publish = (patch: SnapshotPatch) => {
    if (signal.aborted) return;
    if (patch.history && patch.history.loading === snapshot.history.loading && patch.history.hasMoreOlder === snapshot.history.hasMoreOlder) patch.history = snapshot.history;
    if (patch.pendingRequests && patch.pendingRequests.length === 0 && snapshot.pendingRequests.length === 0) patch.pendingRequests = snapshot.pendingRequests;
    if (patch.actions
      && patch.actions.send === snapshot.actions.send
      && patch.actions.respondToPermission === snapshot.actions.respondToPermission
      && patch.actions.answerUserAction === snapshot.actions.answerUserAction
      && patch.actions.abort === snapshot.actions.abort) {
      patch.actions = snapshot.actions;
    }
    let changed = false;
    for (const key in patch) {
      if (snapshot[key as keyof HappierSessionSnapshot] !== patch[key as keyof SnapshotPatch]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  };
  const refreshPending = (transcript = snapshot.transcript, extraPatch?: SnapshotPatch) => {
    publish({
      ...extraPatch,
      transcript,
      pendingRequests: listCurrentPendingRequests(transcript),
      actions: {
        send: facts.active && capabilities?.submitAgentInput === true,
        respondToPermission: facts.active && capabilities?.approveRuntimePermissions === true,
        answerUserAction: facts.active && capabilities?.submitAgentInput === true,
        abort: facts.active && capabilities?.submitAgentInput === true,
      },
    });
  };
  const refreshQuestionTurns = async (captured: AbortSignal, forceRefresh = false) => {
    const openQuestionTurnIds = listPendingRequests(facts)
      .filter(request => request.turnId && resolvePendingRequestAttentionReasonV1(request) === 'user_action_required')
      .map(request => request.turnId!);
    if (openQuestionTurnIds.length === 0) return;
    if (!forceRefresh) {
      const knownTurnIds = new Set(facts.sessionTurns?.turns.map(turn => turn.turnId));
      if (openQuestionTurnIds.every(turnId => knownTurnIds.has(turnId))) return;
    }
    const [{ SessionTurnsProjectionV1Schema }, rawTurns] = await Promise.all([
      loadSessionTurnModule(),
      params.read(`/v1/sessions/${encodeURIComponent(params.sessionId)}/turns`, captured),
    ]);
    assertCurrent(captured);
    const turns = SessionTurnsProjectionV1Schema.parse(rawTurns);
    assertCurrent(captured);
    facts = { ...facts, sessionTurns: turns };
    refreshPending();
  };
  const reduce = (messages: NormalizedMessage[], extraPatch?: SnapshotPatch) => {
    const changed = reducer(reducerState, messages, facts.agentState, [], { requestCoverage: facts.requestCoverage });
    noteReducedMessages(changed.messages, changed.removedRootMessageIds);
    // The canonical read model preserves prior snapshots and unchanged
    // Message/order references.
    const transcript = applyReducedMessages(snapshot.transcript, changed.messages, changed.removedRootMessageIds);
    refreshPending(transcript, extraPatch);
  };
  const applyRows = (rows: readonly OpenedSessionMessage[], authoritative: boolean) => {
    if (signal.aborted) return;
    const normalized: NormalizedMessage[] = [];
    let sessionReceived = received.get(params.sessionId);
    for (const row of rows) {
      const updatedAt = row.updatedAt ?? row.createdAt;
      const previous = sessionReceived?.get(row.id);
      if (!isSessionMessageRowCurrent({ existingUpdatedAt: previous, incomingUpdatedAt: updatedAt, isAuthoritativeUpdate: authoritative })) continue;
      // Failed stored content is still an authoritative row. The canonical
      // normalizer owns its visible unsupported-content representation.
      const message = normalizeRawMessageInSequence({ id: row.id, localId: row.localId ?? undefined,
        sidechainId: row.sidechainId ?? undefined, createdAt: row.createdAt, seq: row.seq,
        messageRole: row.messageRole ?? undefined, raw: row.opened.status === 'ready' ? row.opened.value : null }, rawState);
      if (message) normalized.push(authoritative ? { ...message, isAuthoritativeUpdate: true } : message);
      if (row.opened.status === 'locked') publish({ lockedReason: 'session_content_locked' });
      advanceSessionReceivedMessageCurrentness(received, params.sessionId, row.id, updatedAt);
      sessionReceived ??= received.get(params.sessionId);
      if (row.localId) {
        const raw = row.opened.status === 'ready' ? row.opened.value : null;
        const meta = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as { meta?: unknown }).meta
          : undefined;
        const hasStreamSegmentMeta = meta !== null && typeof meta === 'object' && !Array.isArray(meta)
          && (meta as { happierStreamSegmentV1?: unknown }).happierStreamSegmentV1 !== undefined;
        const parsed = hasStreamSegmentMeta ? rawRecordSchema.safeParse(raw) : null;
        assembler.noteTranscriptStreamSegmentDurableRevision({ sessionId: params.sessionId, localId: row.localId,
          messageId: row.id, updatedAt, record: parsed?.success ? parsed.data : null });
      }
      if (!authoritative) lastSeq = Math.max(lastSeq, row.seq);
    }
    const historyPatch = snapshot.history.loading
      ? { history: { ...snapshot.history, loading: false } }
      : undefined;
    if (normalized.length) reduce(normalized, historyPatch);
    else if (historyPatch) publish(historyPatch);
  };
  const openField = async (value: unknown, captured: AbortSignal): Promise<unknown> => {
    if (value === undefined) return null;
    if (value !== null && typeof value !== 'string') throw new HappierTransportError('Invalid Session stored field.', { code: 'invalid_session_snapshot' });
    const opened = await openSessionStateValue(content, value);
    assertCurrent(captured);
    if (opened.status !== 'ready') throw new HappierTransportError('The Session field could not be opened.', { code: opened.status });
    return opened.value;
  };
  const applyAgentState = (value: unknown, version: number, deferPublish = false): boolean => {
    if (version <= agentStateVersion) return false;
    const parsed = value === null ? null : AgentStateSchema.safeParse(value);
    if (parsed && !parsed.success) throw new HappierTransportError('Invalid opened Agent state.', { code: 'invalid_session_snapshot' });
    agentStateVersion = version;
    facts = { ...facts, agentState: parsed?.success ? parsed.data : null };
    if (!deferPublish) {
      reduce([], { agentState: facts.agentState });
    }
    return true;
  };
  const applyMetadata = (value: unknown, version: number, deferPublish = false): { changed: true; metadata: HappierSessionSnapshot['metadata'] } | { changed: false } => {
    if (version <= metadataVersion) return { changed: false };
    const parsed = value === null ? null : MetadataSchema.safeParse(value);
    if (parsed && !parsed.success) throw new HappierTransportError('Invalid opened Session metadata.', { code: 'invalid_session_snapshot' });
    metadataVersion = version;
    const sharedMetadata = metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
      ? StoredSessionSharedMetadataV1Schema.safeParse(value) : null;
    facts = { ...facts, actionConfirmations: readSharedMetadataActionConfirmationState(value, metadataLayoutVersion),
      requestCoverage: resolveAgentStateRequestCoverageOptions(metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
        ? { agentId: sharedMetadata?.success ? sharedMetadata.data.agentPresentation?.agentId : null }
        : { metadata: value }),
      presentationCompletedRequests: readSharedMetadataPresentationCompletedRequests(value, metadataLayoutVersion) };
    transcriptStatesCache.states = undefined;
    const nextMetadata = parsed?.success ? parsed.data : null;
    if (!deferPublish) {
      refreshPending(snapshot.transcript, { metadata: nextMetadata });
    }
    return { changed: true, metadata: nextMetadata };
  };
  const updateSnapshot = async (raw: SessionSnapshot, captured: AbortSignal, forceRefreshTurns = false) => {
    assertCurrent(captured);
    if (raw.encryptionMode !== content.mode && selected === 'socket') throw new HappierTransportError('The Session encryption mode changed.', { code: 'session_content_mode_mismatch' });
    const nextMetadataVersion = typeof raw.metadataVersion === 'number' ? raw.metadataVersion : 0;
    const nextAgentStateVersion = typeof raw.agentStateVersion === 'number' ? raw.agentStateVersion : 0;
    if (nextMetadataVersion > metadataVersion) metadataLayoutVersion = raw.metadataLayoutVersion;
    const numberOrNull = (value: unknown) => typeof value === 'number' ? value : null;
    const archivedAt = numberOrNull(raw.archivedAt);
    const latestTurnId = typeof raw.latestTurnId === 'string' ? raw.latestTurnId : null;
    const parsedTurnStatus = SessionTurnLifecycleStatusV1Schema.safeParse(raw.latestTurnStatus);
    const latestTurnStatus = parsedTurnStatus.success ? parsedTurnStatus.data : null;
    const projected = {
      permissionCount: numberOrNull(raw.pendingPermissionRequestCount), userActionCount: numberOrNull(raw.pendingUserActionRequestCount),
      observedAt: numberOrNull(raw.pendingRequestObservedAt), referenceAt: numberOrNull(raw.updatedAt),
    };
    const prevProjected = facts.projected;
    const archivedChanged = facts.archivedAt !== archivedAt;
    const cancelledTurnChanged = latestTurnStatus === 'cancelled'
      && (facts.latestTurnStatus !== 'cancelled' || facts.latestTurnId !== latestTurnId);
    const factsChanged = facts.active !== (raw.active === true) || archivedChanged
      || facts.latestTurnId !== latestTurnId || facts.latestTurnStatus !== latestTurnStatus || !prevProjected
      || projected.permissionCount !== prevProjected.permissionCount
      || projected.userActionCount !== prevProjected.userActionCount
      || projected.observedAt !== prevProjected.observedAt
      || projected.referenceAt !== prevProjected.referenceAt;
    facts = { ...facts, active: raw.active === true, archivedAt, latestTurnId, latestTurnStatus, projected };
    const access = SessionEffectiveAccessV1Schema.safeParse(raw.effectiveAccess);
    const nextCapabilities = access.success ? access.data.capabilities : null;
    const capabilitiesChanged = capabilities?.submitAgentInput !== nextCapabilities?.submitAgentInput
      || capabilities?.approveRuntimePermissions !== nextCapabilities?.approveRuntimePermissions;
    capabilities = nextCapabilities;
    // C01's Send evaluator admits agent-question answers with message.send (R-X2).
    let metadataUpdated = false;
    let agentStateUpdated = false;
    let nextMetadataValue: HappierSessionSnapshot['metadata'] = snapshot.metadata;
    if (selected === 'socket') {
      const shouldOpenMetadata = nextMetadataVersion > metadataVersion;
      const shouldOpenAgentState = nextAgentStateVersion > agentStateVersion;
      if (shouldOpenMetadata && shouldOpenAgentState) {
        const [openedMetadata, openedAgentState] = await Promise.all([
          openField(raw.metadata, captured),
          openField(raw.agentState, captured),
        ]);
        const metaResult = applyMetadata(openedMetadata, nextMetadataVersion, true);
        if (metaResult.changed) { metadataUpdated = true; nextMetadataValue = metaResult.metadata; }
        agentStateUpdated = applyAgentState(openedAgentState, nextAgentStateVersion, true);
      } else if (shouldOpenMetadata) {
        const metaResult = applyMetadata(await openField(raw.metadata, captured), nextMetadataVersion, true);
        if (metaResult.changed) { metadataUpdated = true; nextMetadataValue = metaResult.metadata; }
      } else if (shouldOpenAgentState) {
        agentStateUpdated = applyAgentState(await openField(raw.agentState, captured), nextAgentStateVersion, true);
      }
    }
    if (metadataUpdated || agentStateUpdated || factsChanged || capabilitiesChanged) {
      let transcript = snapshot.transcript;
      if (agentStateUpdated) {
        const changed = reducer(reducerState, [], facts.agentState, [], { requestCoverage: facts.requestCoverage });
        noteReducedMessages(changed.messages);
        transcript = applyReducedMessages(snapshot.transcript, changed.messages);
      }
      refreshPending(transcript, {
        ...(metadataUpdated ? { metadata: nextMetadataValue } : {}),
        ...(agentStateUpdated ? { agentState: facts.agentState } : {}),
      });
    }
    await refreshQuestionTurns(captured, forceRefreshTurns || archivedChanged || cancelledTurnChanged);
  };
  const fetchPage = (afterSeq: number, captured: AbortSignal, limit?: number) => fetchSessionMessagesPage({
    sessionId: params.sessionId, scope: 'all', afterSeq, limit, signal: captured,
    requestJson: (path, requestSignal) => params.read(path, requestSignal ?? captured),
  });
  const openRows = async (rows: readonly (SessionMessagePageRowV1 & { openFailure?: TranscriptOpenedFollowOutputV1['items'][number]['openFailure'] })[], captured: AbortSignal) => {
    const context: SessionStoredContentContext = selected === 'action' ? { mode: 'plain' } : content;
    const opened = await Promise.all(rows.map(async (row): Promise<OpenedSessionMessage> => ({ ...row,
      opened: row.openFailure ? { status: row.openFailure } : await openSessionStoredContent(context, row.content) })));
    assertCurrent(captured);
    return opened;
  };
  const openedFollow = async (cursor: string, leaseId: string, captured: AbortSignal, waitForChanges = false) => {
    const value = await params.execute('transcript.follow', { sessionId: params.sessionId, cursor, leaseId,
      projection: 'openedMessagesV1', agentStateVersion, sharedMetadataVersion: metadataVersion, waitForChanges }, { signal: captured });
    assertCurrent(captured);
    const { TranscriptOpenedFollowOutputV1Schema } = await loadPersistedTranscriptModule();
    assertCurrent(captured);
    const parsedResult = TranscriptOpenedFollowOutputV1Schema.safeParse(value);
    if (!parsedResult.success) throw new HappierTransportError('The daemon did not return opened Session rows.', { code: 'opened_messages_projection_unavailable' });
    const parsed = parsedResult.data;
    if (parsed.agentState) applyAgentState(parsed.agentState.value, parsed.agentState.version);
    if (parsed.sharedMetadata && parsed.sharedMetadata.version > metadataVersion) {
      // The daemon returns the recipient-safe v1 projection, including for a
      // legacy stored layout. Its representation—not the ciphertext's layout—
      // is the canonical pending-facts reader's input.
      metadataLayoutVersion = SESSION_METADATA_LAYOUT_VERSION_V1;
      applyMetadata(parsed.sharedMetadata.value, parsed.sharedMetadata.version);
    }
    return parsed;
  };
  const reset = () => {
    interpretation.abort(); interpretation = new AbortController();
    rawState = createRawMessageNormalizationSequenceState(); reducerState = createReducer();
    assembler = createTranscriptStreamSegmentAssembler(); received = new Map();
    toolCallMessageIds = new Set(); transcriptStatesCache = {};
    lastSeq = 0; olderBeforeSeq = undefined; metadataVersion = -1; agentStateVersion = -1;
    facts = { ...facts, agentState: null, sessionTurns: null, requestCoverage: undefined, actionConfirmations: null, presentationCompletedRequests: null };
    publish({ transcript: emptyTranscript(), metadata: null, agentState: null, pendingRequests: [], history: { loading: true, hasMoreOlder: false } });
  };
  const readChanges = async (captured: AbortSignal): Promise<Readonly<{ targets: readonly { messageId: string; seq: number }[]; cursor: number; reset: boolean; changed: boolean; revisedUnnamed: boolean }>> => {
    try {
      let cursor = changesCursor;
      const targets: { messageId: string; seq: number }[] = [];
      let changed = false;
      let revisedUnnamed = false;
      for (;;) {
        const read = buildChangesReadRequest({ after: cursor, sessionId: params.sessionId });
        const page = ChangesResponseSchema.parse(await params.read(read.path, captured));
        assertCurrent(captured);
        changed ||= page.changes.some((change) => (change.kind === 'session' || change.kind === 'share') && change.entityId === params.sessionId);
        // A revision already applied (usually from its live frame) needs no repair read.
        targets.push(...page.changes.flatMap((change) => {
          const hint = readSessionUpdatedMessageChangeHintV1(change);
          if (hint && isSessionMessageRevisionHeld(received, params.sessionId, hint.messageId, hint.updatedAt)) return [];
          // The feed names at most the last revised row; an earlier one, or one followed by an append, is only counted.
          revisedUnnamed ||= change.entityId === params.sessionId && readSessionRetainedTranscriptRevisionV1(change, changesCursor);
          return hint ? [{ messageId: hint.messageId, seq: hint.seq }] : [];
        }));
        // A compatible server may advance through an empty visible page, so
        // only a non-progressing cursor proves this drain reached its tail.
        if (page.nextCursor <= cursor) return { targets, cursor, reset: false, changed, revisedUnnamed };
        cursor = page.nextCursor;
      }
    } catch (error) {
      assertCurrent(captured);
      if (!(error instanceof HappierTransportError) || error.status !== 410) throw error;
      reset();
      const cursor = CurrentCursorResponseSchema.parse(await params.read('/v2/cursor', captured)).cursor;
      assertCurrent(captured);
      return { targets: [], cursor, reset: true, changed: true, revisedUnnamed: false };
    }
  };
  const onEvent = (event: FollowedSessionEvent, captured: AbortSignal, scope: ManagedProbeReportScope | undefined) => {
    if (captured.aborted || signal.aborted) return;
    if (event.kind === 'messages') applyRows(event.messages, false);
    else if (event.kind === 'message-updated') applyRows([event.message], true);
    else if (event.kind === 'session-updated') {
      const update = event.update;
      if (update.metadataLayoutVersion !== undefined && update.metadata && update.metadata.version > metadataVersion) metadataLayoutVersion = update.metadataLayoutVersion;
      const activeChanged = update.active !== undefined && update.active !== facts.active;
      const archivedChanged = update.archivedAt !== undefined && update.archivedAt !== facts.archivedAt;
      const cancelledTurnChanged = update.latestTurnStatus === 'cancelled'
        && (facts.latestTurnStatus !== 'cancelled' || (update.latestTurnId !== undefined && update.latestTurnId !== facts.latestTurnId));
      const lifecycleChanged = activeChanged
        || archivedChanged
        || update.latestTurnId !== undefined && update.latestTurnId !== facts.latestTurnId
        || update.latestTurnStatus !== undefined && update.latestTurnStatus !== facts.latestTurnStatus;
      facts = { ...facts,
        ...(update.active !== undefined ? { active: update.active } : {}),
        ...(update.archivedAt !== undefined ? { archivedAt: update.archivedAt } : {}),
        ...(update.latestTurnId !== undefined ? { latestTurnId: update.latestTurnId } : {}),
        ...(update.latestTurnStatus !== undefined ? { latestTurnStatus: update.latestTurnStatus } : {}),
      };
      if (event.agentState?.status === 'ready' && update.agentState) applyAgentState(event.agentState.value, update.agentState.version);
      if (update.metadata && update.metadata.version > metadataVersion) void openField(update.metadata.value, captured).then((value) => {
        if (!captured.aborted) applyMetadata(value, update.metadata!.version);
      }).catch((error: unknown) => { if (!captured.aborted) supervisor?.reportProbeResult?.(probeFailure(error), scope); });
      if (lifecycleChanged) refreshPending();
      if (archivedChanged || cancelledTurnChanged || event.agentState?.status === 'ready') {
        void refreshQuestionTurns(captured, archivedChanged || cancelledTurnChanged).catch((error: unknown) => {
          if (!captured.aborted) supervisor?.reportProbeResult?.(probeFailure(error), scope);
        });
      }
    } else {
      streamOpening = streamOpening.then(async () => {
        if (captured.aborted || signal.aborted) return;
        const opened = await openSessionStoredContent(content, event.segment.message.content);
        if (captured.aborted || signal.aborted) return;
        const parsed = opened.status === 'ready' ? rawRecordSchema.safeParse(opened.value) : null;
        const frame = event.segment;
        const interpreted = interpretTranscriptStreamSegment({ assembler, sessionId: params.sessionId,
          record: parsed?.success ? parsed.data : null, message: event.segment.message,
          rawMessageNormalizationState: rawState,
          ...(frame.type === 'transcript-stream-segment-delta'
            ? { type: frame.type, tick: frame.message.tick, baseLength: frame.message.baseLength }
            : { type: frame.type, tick: frame.message.tick }) });
        if (interpreted) reduce([interpreted]);
      }).catch((error: unknown) => { if (!captured.aborted) supervisor?.reportProbeResult?.(probeFailure(error), scope); });
    }
  };

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    owner.abort(new HappierClientClosedError());
    closePromise = Promise.resolve().then(async () => { await supervisor?.stop(); }).finally(() => {
      assembler.releaseTranscriptStreamSegmentAssemblyForSession(params.sessionId);
      unregisterCleanup?.(); signal.removeEventListener('abort', onAbort); disposeContent();
      snapshot = { ...snapshot, connection: 'closed', actions: unavailableActions };
      for (const listener of listeners) listener();
      listeners.clear();
    });
    return closePromise;
  };
  const onAbort = () => { void close().catch(() => undefined); };
  unregisterCleanup = params.registerCloseCleanup(close);
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    assertCurrent();
    // Capture invalidations before reading state so an activity/access change
    // during bootstrap is included in subsequent change-feed reconciliation.
    const controlContractPromise = loadSessionControlContractModule();
    void controlContractPromise.catch(() => undefined);
    if (params.options?.transport !== 'action') changesCursor = CurrentCursorResponseSchema.parse(await params.read('/v2/cursor', signal)).cursor;
    assertCurrent();
    const [{ V2SessionByIdResponseSchema }, rawInitial] = await Promise.all([
      controlContractPromise,
      params.read(sessionPath, signal),
    ]);
    assertCurrent();
    sessionByIdResponseSchema = V2SessionByIdResponseSchema;
    const initial = readSnapshot(sessionByIdResponseSchema, rawInitial, params.sessionId);
    assertCurrent();
    if (initial.active === false && initial.currentStorageState === 'machine_only') {
      throw new HappierTransportError('This conversation is kept on its computer and is unavailable through the live Session reader.',
        { code: 'session_transcript_stored_content_unavailable' });
    }
    selected = params.options?.transport === undefined || params.options.transport === 'auto'
      ? initial.encryptionMode === 'plain' || params.hasContentCredential ? 'socket' : 'action'
      : params.options.transport;
    const opened = selected === 'socket' ? await params.openContent(initial, signal) : { context: { mode: 'plain' } as const, dispose: () => undefined };
    if (signal.aborted) { opened.dispose(); assertCurrent(); }
    content = opened.context; disposeContent = opened.dispose;
    assertCurrent();
    await updateSnapshot(initial, signal);
    const initialAfterSeq = params.options?.history?.afterSeq ?? 0;
    if (initialAfterSeq > 0) {
      // Sequence numbers may be sparse. Only an authoritative page proves
      // that rows exist before the caller's selected history boundary.
      const older = await fetchSessionMessagesPage({ sessionId: params.sessionId, scope: 'all',
        beforeSeq: initialAfterSeq + 1, limit: 1, signal,
        requestJson: (path, requestSignal) => params.read(path, requestSignal ?? signal) });
      assertCurrent();
      publish({ history: { loading: true, hasMoreOlder: older.messages.length > 0 } });
    }
    let firstConnect = true;

    const repairOpenedMessages = async (targets: readonly { messageId: string; seq: number }[], captured: AbortSignal) => {
      if (!targets.length) return;
      const leaseId = crypto.randomUUID();
      try {
        await repairSessionMessagesTargets({ targets, signal: captured,
          fetchPage: async (afterSeq) => { const page = await openedFollow(String(afterSeq), leaseId, captured);
            return { messages: page.items, hasMore: page.truncated, nextAfterSeq: Number(page.nextCursor ?? afterSeq) }; },
          onPage: async (rows, targetIds) => applyRows(await openRows(rows.filter((row) => targetIds.has(row.id)), captured), true),
        });
      } finally { await params.release(leaseId); }
    };

    const createTransport = (): ManagedConnectionTransport => {
      const scope = supervisor?.captureProbeReportScope?.();
      const child = new AbortController();
      const captured = AbortSignal.any([signal, child.signal]);
      activeTransportSignal = captured;
      const beforeConnect = async () => {
        const changes = await readChanges(captured);
        if (!firstConnect || changes.changed || changes.reset) {
          await updateSnapshot(readSnapshot(sessionByIdResponseSchema!, await params.read(sessionPath, captured), params.sessionId), captured, true);
        }
        firstConnect = false;
        return changes;
      };
      if (selected === 'socket') {
        const socketOptions = params.socketOptions;
        const viewer = createHappierSocket({ endpoint: params.endpoint, token: params.token,
          clientType: 'session-scoped', sessionId: params.sessionId, clientPurpose: 'sdk-live',
          ...(socketOptions ? { resolveSocketTransport: async () => socketOptions(new URL(params.endpoint)) } : {}),
          authExtras: buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) });
        socket = viewer.socket;
        return {
          ...viewer.transport,
          connect: async () => {
            const heldThroughSeq = lastSeq;
            const followed = followSession({ sessionId: params.sessionId, afterSeq: lastSeq, content, signal: captured,
              connection: { on: (event, handler) => { viewer.socket.on(event, handler); return () => viewer.socket.off(event, handler); },
                onConnected: viewer.transport.onConnected },
              fetchPage, onEvent: (event) => onEvent(event, captured, scope),
              onError: (error) => { if (!captured.aborted) supervisor?.reportProbeResult?.(probeFailure(error), scope); },
            });
            // Bind first, connect, then read changes: repairs of old rows must
            // not fall between the change-feed read and viewer subscription.
            await viewer.transport.connect();
            const changes = await beforeConnect();
            // This follower was bound before connection with the old message
            // watermark. A cursor reset invalidates that binding; the existing
            // supervisor recreates it from the reset canonical lastSeq.
            if (changes.reset) {
              changesCursor = changes.cursor;
              throw new HappierTransportError('The Session history cursor was reset.', { code: 'session_cursor_reset' });
            }
            await followed.repair(changes.targets);
            if (changes.revisedUnnamed && heldThroughSeq > 0) {
              // As in the App: re-read the held end of the transcript, one page.
              const page = await fetchSessionMessagesPage({ sessionId: params.sessionId, scope: 'all', beforeSeq: heldThroughSeq + 1,
                signal: captured, requestJson: (path, requestSignal) => params.read(path, requestSignal ?? captured) });
              const held = received.get(params.sessionId);
              applyRows(await openRows(page.messages.filter((row) => held?.has(row.id)
                && !isSessionMessageRevisionHeld(received, params.sessionId, row.id, row.updatedAt ?? row.createdAt)), captured), true);
            }
            assertCurrent(captured);
            changesCursor = changes.cursor;
          },
          disconnect: async (options) => { child.abort(); await viewer.transport.disconnect(options); },
          destroy: async () => { child.abort(); await viewer.transport.destroy(); },
        };
      }
      let runner: Promise<void> | undefined;
      const connectedListeners = new Set<() => void>();
      let connected = false;
      return {
        isConnected: () => connected && !captured.aborted,
        onConnected: (listener) => { connectedListeners.add(listener); return () => { connectedListeners.delete(listener); }; },
        onDisconnected: () => () => {},
        onError: () => () => {},
        connect: async () => {
          if (!firstConnect) {
            reset();
            await updateSnapshot(readSnapshot(sessionByIdResponseSchema!, await params.read(sessionPath, captured), params.sessionId), captured);
          }
          firstConnect = false;
          assertCurrent(captured);
          const { followTranscriptSourceWithFiniteActions } = await loadTranscriptSourceModule();
          assertCurrent(captured);
          const leaseId = crypto.randomUUID();
          runner = followTranscriptSourceWithFiniteActions<SessionMessageV1>({ initialCursor: String(lastSeq), leaseId,
            stopWhenInactive: false,
            follow: async ({ cursor }) => {
              const page = await openedFollow(cursor, leaseId, captured, true);
              if (page.changes?.some((change) => change.kind === 'reset')) {
                reset();
                throw new HappierTransportError('The Session observation reconnected; reload authoritative history.', { code: 'session_cursor_reset' });
              }
              const targets = page.changes?.flatMap((change) => change.kind === 'revision' ? [{ messageId: change.messageId, seq: change.seq }] : []) ?? [];
              await repairOpenedMessages(targets, captured);
              if (page.changes?.some((change) => change.kind === 'session')) {
                await updateSnapshot(readSnapshot(sessionByIdResponseSchema!, await params.read(sessionPath, captured), params.sessionId), captured);
              } else if (page.agentState) {
                await refreshQuestionTurns(captured);
              }
              applyRows(await openRows(page.items, captured), false);
              return page;
            }, release: async () => params.release(leaseId),
            isSessionActive: async () => {
              return facts.active;
            }, waitForNextPoll: async () => {},
            shouldContinue: () => !captured.aborted,
          }).then(() => undefined).catch((error: unknown) => {
            if (captured.aborted) return;
            supervisor?.reportProbeResult?.(probeFailure(error), scope);
          });
          connected = true;
          for (const listener of connectedListeners) listener();
        },
        disconnect: async () => { connected = false; child.abort(); },
        destroy: async () => { connected = false; child.abort(); await runner; },
      };
    };
    supervisor = createManagedConnectionSupervisor({ ...DEFAULT_MANAGED_CONNECTION_POLICY, createTransport,
      probeReadiness: async () => { try { readSnapshot(sessionByIdResponseSchema!, await params.read(sessionPath, signal), params.sessionId); return { status: 'ready' }; } catch (error) { return probeFailure(error); } },
      classifyTransportErrorToProbeResult: probeFailure,
      onStateChange: (state) => publish({ connection: state.phase === 'shutting_down' ? 'closed'
        : state.phase === 'connecting' || state.phase === 'idle' ? state.lastConnectedAt === null ? 'connecting' : 'reconnecting' : state.phase }),
    });
    await supervisor.start();
    assertCurrent();
  } catch (error) { await close(); throw error; }

  const call = async (method: string, value: unknown, callerSignal?: AbortSignal) => {
    const captured = AbortSignal.any([signal, ...(activeTransportSignal ? [activeTransportSignal] : []), ...(callerSignal ? [callerSignal] : [])]);
    assertCurrent(captured);
    if (!socket || !socket.connected) throw new HappierTransportError('The Session viewer is not connected.', { code: 'session_offline' });
    if (content.mode === 'e2ee' && !content.encryption) throw new HappierTransportError('The Session content is locked.', { code: 'session_content_locked' });
    const result = await callSocketRpc({ socket, target: { kind: 'session', id: params.sessionId }, method, params: value,
      content: content.mode === 'plain' ? content : { mode: 'e2ee', cipher: content.encryption! }, signal: captured });
    assertCurrent(captured);
    // The computer reports a refused answer or Stop as the call's result; an applied one has no value.
    const refusal = record(result);
    if (refusal?.ok === false || readMachineRpcFailureReply(result)) {
      const code = typeof refusal?.errorCode === 'string' && refusal.errorCode ? refusal.errorCode : 'session_request_rejected';
      const message = [refusal?.errorMessage, refusal?.error].find((text): text is string => typeof text === 'string' && text !== '');
      throw new HappierActionError(code, message ?? 'The Session rejected the request.', result);
    }
    return result;
  };
  const actionOptions = (callerSignal?: AbortSignal) => ({ signal: AbortSignal.any([signal, ...(callerSignal ? [callerSignal] : [])]) });
  const controller: HappierSessionController = {
    sessionId: params.sessionId, transport: selected, getSnapshot: () => snapshot,
    subscribe: (listener) => { if (snapshot.connection !== 'closed') listeners.add(listener); return () => { listeners.delete(listener); }; },
    close,
    loadOlder: async (options) => {
      const captured = AbortSignal.any([actionOptions(options?.signal).signal, interpretation.signal]); assertCurrent(captured);
      const before = olderBeforeSeq;
      if (!snapshot.history.hasMoreOlder || before === undefined) return { hasMore: false };
      // The Action transport uses the existing finite cursor owner for older pages.
      // Socket pages retain the canonical protocol page parser and content owner.
      if (selected === 'action') {
        let reachedAnchor = false;
        const { followTranscriptSourceWithFiniteActions } = await loadTranscriptSourceModule();
        assertCurrent(captured);
        const leaseId = crypto.randomUUID();
        await followTranscriptSourceWithFiniteActions<SessionMessageV1>({ initialCursor: '0', leaseId,
          follow: async ({ cursor }) => {
            const page = await openedFollow(cursor, leaseId, captured);
            reachedAnchor = page.items.some((row) => row.seq >= before) || !page.truncated;
            applyRows(await openRows(page.items.filter((row) => row.seq < before), captured), false);
            return page;
          }, release: async () => params.release(leaseId), isSessionActive: async () => false,
          waitForNextPoll: () => Promise.resolve(), shouldContinue: () => !captured.aborted && !reachedAnchor,
        });
        assertCurrent(captured);
        // The finite owner drained from the beginning through the anchor;
        // all older rows are now loaded, even if their sequences are sparse.
        publish({ history: { loading: false, hasMoreOlder: false } }); return { hasMore: false };
      }
      const page: SessionMessagesPageV1 = await fetchSessionMessagesPage({ sessionId: params.sessionId, scope: 'all', beforeSeq: before,
        signal: captured, requestJson: (path, requestSignal) => params.read(path, requestSignal ?? captured) });
      applyRows(await openRows(page.messages, captured), false); assertCurrent(captured);
      const hasMore = page.hasMore === true;
      olderBeforeSeq = page.nextBeforeSeq ?? page.messages.reduce((oldest, row) => Math.min(oldest, row.seq), before);
      publish({ history: { loading: false, hasMoreOlder: hasMore } });
      return { hasMore };
    },
    send: async (message, options) => {
      const captured = actionOptions(options?.signal).signal; assertCurrent(captured);
      const result = await params.execute('session.message.send', { sessionId: params.sessionId, message,
        ...(options?.localId ? { localId: options.localId } : {}) }, { signal: captured }); assertCurrent(captured); return result;
    },
    respondToPermission: async (response, options) => {
      assertCurrent();
      const turnId = response.turnId ?? snapshot.pendingRequests.find((request) => request.id === response.id)?.turnId;
      const boundResponse = turnId === undefined ? response : { ...response, turnId };
      if (selected === 'socket') await call(RPC_METHODS.SESSION_PERMISSION_RESPOND, boundResponse, options?.signal);
      else { const captured = actionOptions(options?.signal).signal;
        assertCurrent(captured);
        const result = await params.execute('session.permission.respond', { ...boundResponse, sessionId: params.sessionId,
          requestId: response.id, decision: response.decision ?? (response.approved ? 'approved' : 'denied') }, { signal: captured });
        assertCurrent(captured); if (record(result)?.ok === false) throw new HappierActionError('permission_response_rejected', 'Permission response rejected.'); }
    },
    answerUserAction: async (requestId, answers, options) => {
      assertCurrent();
      if (selected === 'socket') await call(RPC_METHODS.SESSION_USER_ACTION_ANSWER,
        { id: requestId, approved: true, answers } satisfies SessionUserActionAnswerRpcParamsV1, options?.signal);
      else { const captured = actionOptions(options?.signal).signal;
        await params.execute('session.user_action.answer', { sessionId: params.sessionId, requestId,
          answers: Object.entries(answers).map(([question, values]) => ({ question, values: [...values] })) }, { signal: captured }); assertCurrent(captured); }
    },
    abort: async (options) => {
      const captured = actionOptions(options?.signal).signal;
      assertCurrent(captured);
      if (selected === 'action') {
        await params.execute('session.turn.cancel', { sessionId: params.sessionId }, { signal: captured });
        assertCurrent(captured);
      } else {
        await call('abort', {}, options?.signal);
      }
    },
  };
  return Object.freeze(controller);
}
