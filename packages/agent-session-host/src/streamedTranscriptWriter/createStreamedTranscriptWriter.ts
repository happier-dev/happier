import type { HolderReplayCommit } from '../sessionHolderReplayPosition.js';
import { appendHolderReplayRange, readCommittedHolderReplayCoverage, readCommittedHolderReplayStream, type CommittedHolderReplayRow } from './holderReplayCoverage.js';
import { randomUUID } from 'node:crypto';

import type { EphemeralSendOutcome } from '../ephemeralSendOutcome.js';

import type { ACPProvider } from '../sessionMessageTypes.js';
import { isCommittedTranscriptAdmissionSatisfied, type CommittedTranscriptAdmission } from '../transcriptPort.js';
import {
  resolveInitialCheckpointDelayMs,
  resolveCheckpointIntervalMs,
  resolveCheckpointMinChars,
  resolveLiveDeltasEnabled,
  resolveLiveSnapshotIntervalMs,
  resolveLiveSnapshotMinChars,
} from './env.js';
import { buildStreamedTranscriptSegmentKey, type StreamedTranscriptSegmentKey, type StreamedTranscriptSegmentKind } from './segmentKey.js';
import { commitStreamedTranscriptSegmentSnapshot } from './commitStreamedTranscriptSegmentSnapshot.js';
import {
  buildStreamedTranscriptSegmentDeltaBody,
  buildStreamedTranscriptSegmentSnapshotBody,
  buildStreamedTranscriptSegmentSnapshotMeta,
  hasVisibleTranscriptText,
} from './buildStreamedTranscriptSegmentSnapshot.js';
import { normalizeSidechainId } from './normalizeSidechainId.js';
import { waitForSegmentDrain, type StreamedTranscriptSegmentRuntime, type StreamedTranscriptSegmentState } from './segmentRuntime.js';
import {
  acceptLivePublication,
  createLiveDeliveryState,
  disposeLiveDeliveryState,
  hasDirtyLiveDeliveryText,
  markLiveDeliveryFailure,
  markLiveDeliveryRewrite,
  queueLiveDeliveryIntent,
  shouldPublishLiveDelta,
  takeLiveDeliveryFailureSummary,
  takePendingLiveDeliveryIntent,
  type LiveDeliveryIntent,
} from './liveDeliveryState.js';
import type {
  StreamedTranscriptFlushSummary,
  StreamedTranscriptSegmentFlushSummary,
  StreamedTranscriptCheckpoint,
  StreamedTranscriptWriter,
  StreamedTranscriptWriterSession,
  StreamedTranscriptWriterRuntime,
} from './types.js';

type SegmentKind = StreamedTranscriptSegmentKind;
type SegmentState = StreamedTranscriptSegmentState;

type SegmentKey = StreamedTranscriptSegmentKey;

type SegmentRuntime = StreamedTranscriptSegmentRuntime;

const DURABLE_COMMIT_FAILURE_RETRY_DELAY_MS = 2_000;

function isUnpublishedBlankAssistantSegment(segment: SegmentRuntime): boolean {
  return segment.kind === 'assistant' && !segment.didWriteDurable && !segment.isCommittingDurable
    && !segment.liveDelivery.locallyAccepted && !segment.liveDelivery.inFlight
    && !segment.terminalIntent?.withdrawn
    && !hasVisibleTranscriptText(segment.accumulatedText);
}

function didSegmentDurablyFlush(segment: SegmentRuntime, expectedState: SegmentState): boolean {
  if (segment.accumulatedText.length === 0 && segment.sourceMessageId === undefined) return false;
  return segment.lastCommittedTextVersion === segment.textVersion && segment.lastCommittedState === expectedState;
}

function buildFlushSummary(params: {
  flushedSegments: ReadonlyArray<SegmentRuntime>;
  expectedState: (segment: SegmentRuntime) => SegmentState;
  namedMessageId?: string;
  nameInterrupted: (segment: SegmentRuntime, sourceMessageId: string, admission?: CommittedTranscriptAdmission) => Promise<StreamedTranscriptFlushSummary>;
}): StreamedTranscriptFlushSummary {
  const segments: StreamedTranscriptSegmentFlushSummary[] = params.flushedSegments.map((segment) => ({
    localId: segment.segmentLocalId,
    meta: segment.meta,
    kind: segment.kind,
    sidechainId: segment.sidechainId,
    sawText: !segment.terminalIntent?.withdrawn && (segment.accumulatedText.length > 0 || segment.sourceMessageId !== undefined),
    ...(segment.terminalIntent?.withdrawn ? { withdrawn: true as const } : {}),
    didDurablyFlush: didSegmentDurablyFlush(segment, params.expectedState(segment)),
    didDeliver: didSegmentDurablyFlush(segment, params.expectedState(segment)) && segment.lastCommittedDelivered,
    ...(didSegmentDurablyFlush(segment, params.expectedState(segment)) && segment.lastCommittedDelivered
      && segment.lastCommittedSequence !== undefined ? { committedSequence: segment.lastCommittedSequence } : {}),
    lastCommittedState: segment.lastCommittedState,
    ...(params.expectedState(segment) === 'interrupted' ? { interrupted: {
      text: segment.accumulatedText,
      sourceMessageId: segment.sourceMessageId ?? params.namedMessageId,
      streamMessageId: segment.streamMessageId,
      nameSource: (sourceMessageId, admission) => params.nameInterrupted(segment, sourceMessageId, admission),
    } } : {}),
  }));

  const buildAggregate = (kind: SegmentKind, sidechainId?: string | null) => {
    const matches = segments.filter(
      (segment) => segment.kind === kind && segment.sawText && (sidechainId === undefined || segment.sidechainId === sidechainId),
    );
    return {
      sawText: matches.length > 0,
      didDurablyFlush: matches.length > 0 && matches.every((segment) => segment.didDurablyFlush),
    } as const;
  };

  return {
    assistant: buildAggregate('assistant'),
    assistantRoot: buildAggregate('assistant', null),
    thinking: buildAggregate('thinking'),
    thinkingRoot: buildAggregate('thinking', null),
    segments,
  };
}

export type CreateStreamedTranscriptWriterInput = {
  provider: ACPProvider;
  session: StreamedTranscriptWriterSession;
  /** null identifies a Session stream outside any foreground turn. */
  runtimeTurnId?: string | null;
  makeLocalId?: () => string;
  initialCheckpointDelayMs?: number | null;
  checkpointIntervalMs?: number | null;
  checkpointMinChars?: number | null;
  liveSnapshotIntervalMs?: number | null;
  liveSnapshotMinChars?: number | null;
  liveDeltas?: boolean;
  durableCommitsRequireExplicitEnable?: boolean;
  namedMessageId?: string;
  committedHolderReplayMetadata?: readonly CommittedHolderReplayRow[];
};

export function createStreamedTranscriptWriter(
  params: CreateStreamedTranscriptWriterInput,
  runtime: StreamedTranscriptWriterRuntime,
): StreamedTranscriptWriter {
  const { logger, createEphemeralSendFailure, normalizeEphemeralSendOutcome, readEnvironment } = runtime;
  const provider = params.provider;
  const session = params.session;
  const sessionScoped = params.runtimeTurnId === null;
  const getNamedSessionAssistantId = (kind: SegmentKind, sidechainId: string | null) =>
    sessionScoped && kind === 'assistant' && sidechainId === null ? params.namedMessageId : undefined;
  const turnAssistantTextSnapshotStore = sessionScoped ? undefined : session.turnAssistantTextSnapshotStore;
  const makeLocalId = typeof params.makeLocalId === 'function' ? params.makeLocalId : () => randomUUID();
  let durableCommitsEnabled = params.durableCommitsRequireExplicitEnable !== true;
  const findCommittedHolderRange = params.committedHolderReplayMetadata
    ? readCommittedHolderReplayCoverage(params.committedHolderReplayMetadata) : undefined;

  const initialCheckpointDelayMs = resolveInitialCheckpointDelayMs(params.initialCheckpointDelayMs, readEnvironment);
  const checkpointIntervalMs = resolveCheckpointIntervalMs(params.checkpointIntervalMs, readEnvironment);
  const checkpointMinChars = resolveCheckpointMinChars(params.checkpointMinChars, readEnvironment);
  const liveSnapshotIntervalMs = resolveLiveSnapshotIntervalMs(params.liveSnapshotIntervalMs, readEnvironment);
  const liveSnapshotMinChars = resolveLiveSnapshotMinChars(params.liveSnapshotMinChars, readEnvironment);
  const liveDeltas = resolveLiveDeltasEnabled(params.liveDeltas, readEnvironment);

  const segments = new Set<SegmentRuntime>();
  let scheduleDurableCheckpoint: (segment: SegmentRuntime) => void;

  const findAppendableSegment = (key: SegmentKey): SegmentRuntime | null => {
    for (const segment of segments) {
      if (segment.key === key && segment.terminalIntent === null) return segment;
    }
    return null;
  };

  const commitDurableSnapshot = (segment: SegmentRuntime, opts: { state: SegmentState; interruptedReason?: string; force?: boolean; admission?: CommittedTranscriptAdmission }) => {
    if (opts.state === 'streaming' && Date.now() < segment.durableRetryNotBeforeMs) {
      scheduleDurableCheckpoint(segment);
      return;
    }
    clearDurableCheckpointTimer(segment);
    if (opts.force !== true && (!durableCommitsEnabled || isUnpublishedBlankAssistantSegment(segment))) return;
    commitStreamedTranscriptSegmentSnapshot({
      runtime,
      provider,
      session,
      segment,
      state: opts.state,
      interruptedReason: opts.interruptedReason,
      failureRetryDelayMs: DURABLE_COMMIT_FAILURE_RETRY_DELAY_MS,
      onStreamingCommitFailure: () => scheduleDurableCheckpoint(segment),
      admission: opts.admission,
      runtimeTurnId: params.runtimeTurnId ?? undefined,
    });
  };

  const getOrCreateSegment = (
    kind: SegmentKind,
    sidechainId: string | null,
    meta?: Readonly<Record<string, unknown>>,
    holderReplay?: HolderReplayCommit,
    resumeOnly?: true,
    checkpoint?: StreamedTranscriptCheckpoint,
  ): SegmentRuntime | null => {
    const key = buildStreamedTranscriptSegmentKey(kind, sidechainId);
    const existing = findAppendableSegment(key);
    if (existing) return existing;

    const namedMessageId = getNamedSessionAssistantId(kind, sidechainId);
    const holderCheckpoint = namedMessageId && holderReplay?.adopted && params.committedHolderReplayMetadata
      ? readCommittedHolderReplayStream(params.committedHolderReplayMetadata, namedMessageId, holderReplay.range.holderInstanceId)
      : undefined;
    const saved = checkpoint ?? holderCheckpoint;
    if (resumeOnly && !saved) return null;
    const created: SegmentRuntime = {
      key,
      kind,
      sidechainId,
      segmentLocalId: saved?.localId ?? makeLocalId(),
      meta: sessionScoped ? { ...meta, runtimeTurnId: null } : meta && { ...meta },
      startedAtMs: saved?.startedAtMs ?? Date.now(),
      accumulatedText: saved?.text ?? '',
      ...(holderCheckpoint ? { holderReplayRanges: [...holderCheckpoint.ranges] } : {}),
      textVersion: 0,
      textGeneration: saved?.textGeneration ?? 0,
      didWriteDurable: saved !== undefined,
      appendOnlySinceLastDurableSnapshot: true,
      lastDurableText: saved?.text ?? '',
      lastCheckpointAtMs: 0,
      lastCheckpointTextLen: saved?.text.length ?? 0,
      lastCommittedTextVersion: 0,
      lastCommittedState: saved ? 'streaming' : null,
      lastCommittedDelivered: false,
      lastCommitFailedAtMs: 0,
      durableCommitFailure: null,
      durableRetryNotBeforeMs: 0,
      liveDelivery: createLiveDeliveryState(),
      durableCheckpointTimer: null,
      liveSnapshotTimer: null,
      terminalIntent: null,
      isCommittingDurable: false,
      pendingDurableCommit: null,
      idleWaiters: [],
    };
    segments.add(created);
    return created;
  };

  const getExistingSegment = (kind: SegmentKind, sidechainId: string | null): SegmentRuntime | null => {
    const key = buildStreamedTranscriptSegmentKey(kind, sidechainId);
    return findAppendableSegment(key);
  };

  const clearLiveSnapshotTimer = (segment: SegmentRuntime) => {
    if (!segment.liveSnapshotTimer) return;
    clearTimeout(segment.liveSnapshotTimer);
    segment.liveSnapshotTimer = null;
  };

  const clearDurableCheckpointTimer = (segment: SegmentRuntime) => {
    if (!segment.durableCheckpointTimer) return;
    clearTimeout(segment.durableCheckpointTimer);
    segment.durableCheckpointTimer = null;
  };

  const hasDirtyDurableText = (segment: SegmentRuntime) => {
    if (segment.appendOnlySinceLastDurableSnapshot) {
      return segment.accumulatedText.length !== segment.lastCheckpointTextLen;
    }
    return segment.accumulatedText !== segment.lastDurableText;
  };

  const getDirtyAppendChars = (segment: SegmentRuntime) => {
    if (segment.appendOnlySinceLastDurableSnapshot) {
      return segment.accumulatedText.length - segment.lastCheckpointTextLen;
    }
    if (!segment.accumulatedText.startsWith(segment.lastDurableText)) return checkpointMinChars;
    return segment.accumulatedText.length - segment.lastDurableText.length;
  };

  const commitScheduledDurableSnapshot = (segment: SegmentRuntime) => {
    if (!segments.has(segment)) return;
    if (!hasDirtyDurableText(segment)) return;
    commitDurableSnapshot(segment, { state: 'streaming' });
  };

  scheduleDurableCheckpoint = (segment: SegmentRuntime) => {
    if (!durableCommitsEnabled) {
      clearDurableCheckpointTimer(segment);
      return;
    }
    if (!hasDirtyDurableText(segment)) {
      clearDurableCheckpointTimer(segment);
      return;
    }
    if (segment.durableCheckpointTimer) return;

    const elapsedMs = segment.didWriteDurable ? Date.now() - segment.lastCheckpointAtMs : 0;
    const targetDelayMs = segment.didWriteDurable ? checkpointIntervalMs : initialCheckpointDelayMs;
    const cadenceDelayMs = targetDelayMs <= 0 ? 0 : Math.max(0, targetDelayMs - elapsedMs);
    const failureDelayMs = Math.max(0, segment.durableRetryNotBeforeMs - Date.now());
    const delayMs = Math.max(cadenceDelayMs, failureDelayMs);

    if (delayMs <= 0) {
      commitScheduledDurableSnapshot(segment);
      return;
    }

    const timer = setTimeout(() => {
      segment.durableCheckpointTimer = null;
      commitScheduledDurableSnapshot(segment);
    }, delayMs);
    timer.unref?.();
    segment.durableCheckpointTimer = timer;
  };

  const getLiveConnectionEpoch = (): number => {
    const epoch = session.getEphemeralStreamConnectionEpoch?.();
    return typeof epoch === 'number' && Number.isFinite(epoch) && epoch >= 0 ? Math.trunc(epoch) : 0;
  };

  const recordLiveFailure = (segment: SegmentRuntime, outcome: Extract<EphemeralSendOutcome, { accepted: false }>): void => {
    const isFirst = markLiveDeliveryFailure(segment.liveDelivery, outcome);
    if (!isFirst) return;
    logger.debug('[StreamedTranscriptWriter] Live publication was not locally accepted (non-fatal)', {
      reason: outcome.reason,
      error: outcome.error,
      localId: segment.segmentLocalId,
      kind: segment.kind,
      sidechainId: segment.sidechainId,
    });
  };

  const publishOneLiveIntent = async (segment: SegmentRuntime, intent: LiveDeliveryIntent): Promise<void> => {
    const sendSnapshot = session.sendAgentMessageEphemeral;
    if (typeof sendSnapshot !== 'function') return;

    const nowMs = Date.now();
    const attemptedEpoch = getLiveConnectionEpoch();
    const accepted = segment.liveDelivery.locallyAccepted;
    const emitAsDelta = shouldPublishLiveDelta(segment.liveDelivery, {
      epoch: attemptedEpoch,
      liveDeltas,
      supportsDelta: typeof session.sendAgentMessageEphemeralDelta === 'function',
    });
    const text = segment.accumulatedText;
    const tick = (accepted?.tick ?? 0) + 1;
    const meta = buildStreamedTranscriptSegmentSnapshotMeta({
      segment,
      state: intent.state,
      interruptedReason: intent.interruptedReason,
      nowMs,
    });

    let outcome: EphemeralSendOutcome;
    try {
      const raw = emitAsDelta
        ? await session.sendAgentMessageEphemeralDelta?.(
          provider,
          buildStreamedTranscriptSegmentDeltaBody(segment, text.slice(accepted?.text.length ?? 0)),
          {
            localId: segment.segmentLocalId,
            tick,
            baseLength: accepted?.text.length ?? 0,
            meta,
            createdAt: segment.startedAtMs,
            updatedAt: nowMs,
            snapshotBody: buildStreamedTranscriptSegmentSnapshotBody(segment),
          },
        )
        : await sendSnapshot(
          provider,
          buildStreamedTranscriptSegmentSnapshotBody(segment),
          {
            localId: segment.segmentLocalId,
            meta,
            tick,
            createdAt: segment.startedAtMs,
            updatedAt: nowMs,
          },
        );
      outcome = normalizeEphemeralSendOutcome(raw, attemptedEpoch);
    } catch (error) {
      outcome = createEphemeralSendFailure('emit_failed', getLiveConnectionEpoch(), error);
    }

    if (!outcome.accepted) {
      recordLiveFailure(segment, outcome);
      return;
    }
    if (outcome.epoch !== attemptedEpoch) {
      recordLiveFailure(segment, createEphemeralSendFailure('connection_epoch_changed', outcome.epoch));
      return;
    }

    acceptLivePublication(segment.liveDelivery, {
      text,
      tick,
      epoch: outcome.epoch,
      acceptedAtMs: nowMs,
    });
    const recovered = takeLiveDeliveryFailureSummary(segment.liveDelivery);
    if (recovered) {
      logger.debug('[StreamedTranscriptWriter] Live publication recovered after local failures', {
        failureCount: recovered.count,
        firstFailure: recovered.firstFailure,
        localId: segment.segmentLocalId,
        kind: segment.kind,
        sidechainId: segment.sidechainId,
      });
    }
  };

  const ensureLiveDeliveryDrain = (segment: SegmentRuntime): void => {
    if (segment.liveDelivery.disposed || segment.liveDelivery.inFlight || !segment.liveDelivery.pending) return;
    const drain = (async () => {
      let intent = takePendingLiveDeliveryIntent(segment.liveDelivery);
      while (intent) {
        await publishOneLiveIntent(segment, intent);
        const nextPending = segment.liveDelivery.pending;
        if (
          nextPending?.state === 'streaming'
          && liveSnapshotIntervalMs > 0
          && segment.liveDelivery.locallyAccepted !== null
          && segment.liveDelivery.appendOnlySinceLocallyAccepted
          && Date.now() - segment.liveDelivery.locallyAccepted.acceptedAtMs < liveSnapshotIntervalMs
        ) {
          // Defer rapid pure-append streaming updates accumulated during an in-flight publish
          // onto the canonical coalescing timer; terminal intents and rewrites still drain immediately.
          takePendingLiveDeliveryIntent(segment.liveDelivery);
          break;
        }
        intent = takePendingLiveDeliveryIntent(segment.liveDelivery);
      }
    })().catch((error) => {
      recordLiveFailure(segment, createEphemeralSendFailure('emit_failed', getLiveConnectionEpoch(), error));
    });
    segment.liveDelivery.inFlight = drain;
    void drain.then(() => {
      if (segment.liveDelivery.inFlight === drain) segment.liveDelivery.inFlight = null;
      if (segment.liveDelivery.pending) {
        ensureLiveDeliveryDrain(segment);
        return;
      }
      if (
        !segment.liveDelivery.disposed
        && segment.terminalIntent === null
        && segments.has(segment)
        && segment.liveDelivery.locallyAccepted !== null
        // A refused send answers at once while the Home is away, so asking again from here never yields to the
        // timers and sockets that bring the Home back. The next text or the durable write carries this text.
        && segment.liveDelivery.failureCount === 0
        && hasDirtyLiveDeliveryText(segment.liveDelivery, segment.accumulatedText)
      ) {
        maybeEmitLiveStreamingSnapshot(segment);
      }
    });
  };

  const requestLivePublication = (segment: SegmentRuntime, intent: LiveDeliveryIntent): void => {
    if (typeof session.sendAgentMessageEphemeral !== 'function') return;
    clearLiveSnapshotTimer(segment);
    if (isUnpublishedBlankAssistantSegment(segment)) return;
    queueLiveDeliveryIntent(segment.liveDelivery, intent);
    ensureLiveDeliveryDrain(segment);
  };

  const waitForLiveDeliveryDrain = async (segment: SegmentRuntime): Promise<void> => {
    while (!segment.liveDelivery.disposed) {
      ensureLiveDeliveryDrain(segment);
      const current = segment.liveDelivery.inFlight;
      if (!current) return;
      await current;
    }
  };

  const scheduleLiveSnapshot = (segment: SegmentRuntime) => {
    if (typeof session.sendAgentMessageEphemeral !== 'function') return;
    if (segment.liveSnapshotTimer || !hasDirtyLiveDeliveryText(segment.liveDelivery, segment.accumulatedText)) return;

    const elapsedMs = Date.now() - (segment.liveDelivery.locallyAccepted?.acceptedAtMs ?? 0);
    const delayMs = liveSnapshotIntervalMs <= 0 ? 0 : Math.max(0, liveSnapshotIntervalMs - elapsedMs);
    const timer = setTimeout(() => {
      segment.liveSnapshotTimer = null;
      if (!segments.has(segment)) return;
      if (!hasDirtyLiveDeliveryText(segment.liveDelivery, segment.accumulatedText)) return;
      requestLivePublication(segment, { state: 'streaming' });
    }, delayMs);
    timer.unref?.();
    segment.liveSnapshotTimer = timer;
  };

  const maybeEmitLiveStreamingSnapshot = (segment: SegmentRuntime) => {
    if (typeof session.sendAgentMessageEphemeral !== 'function') return;
    if (
      segment.liveDelivery.inFlight
      && segment.liveDelivery.appendOnlySinceLocallyAccepted
      && liveSnapshotIntervalMs > 0
    ) {
      // Wait for the in-flight publication to settle so newly appended tokens coalesce onto the
      // next cadence window instead of firing an immediate back-to-back frame at elapsed = 0ms.
      return;
    }
    const accepted = segment.liveDelivery.locallyAccepted;
    if (!accepted) {
      requestLivePublication(segment, { state: 'streaming' });
      return;
    }
    if (!hasDirtyLiveDeliveryText(segment.liveDelivery, segment.accumulatedText)) return;

    const isPureAppend = segment.liveDelivery.appendOnlySinceLocallyAccepted;
    const addedChars = isPureAppend ? segment.accumulatedText.length - accepted.text.length : liveSnapshotMinChars;
    const elapsedMs = Date.now() - accepted.acceptedAtMs;
    const shouldEmitImmediately = !isPureAppend
      || (liveSnapshotIntervalMs <= 0
        ? addedChars >= liveSnapshotMinChars
        : elapsedMs >= liveSnapshotIntervalMs && addedChars >= liveSnapshotMinChars);

    if (shouldEmitImmediately) requestLivePublication(segment, { state: 'streaming' });
    else scheduleLiveSnapshot(segment);
  };

  const maybeCommitDurableStreamingSnapshot = (segment: SegmentRuntime) => {
    if (!durableCommitsEnabled || isUnpublishedBlankAssistantSegment(segment)) {
      clearDurableCheckpointTimer(segment);
      return;
    }
    if (!hasDirtyDurableText(segment)) {
      clearDurableCheckpointTimer(segment);
      return;
    }

    if (!segment.didWriteDurable) {
      if (typeof session.sendAgentMessageEphemeral !== 'function') {
        if (!segment.isCommittingDurable) {
          commitDurableSnapshot(segment, { state: 'streaming' });
        }
        return;
      }
      scheduleDurableCheckpoint(segment);
      return;
    }

    const addedChars = getDirtyAppendChars(segment);
    if (checkpointIntervalMs === 0) {
      if (addedChars >= checkpointMinChars) {
        commitDurableSnapshot(segment, { state: 'streaming' });
        return;
      }
      scheduleDurableCheckpoint(segment);
      return;
    }

    const elapsedMs = Date.now() - segment.lastCheckpointAtMs;
    if (elapsedMs >= checkpointIntervalMs && addedChars >= checkpointMinChars) {
      commitDurableSnapshot(segment, { state: 'streaming' });
      return;
    }

    scheduleDurableCheckpoint(segment);
  };

  const trackHolderReplayCommit = (segment: SegmentRuntime, holderReplay: HolderReplayCommit): void => {
    appendHolderReplayRange(segment.holderReplayRanges ??= [], holderReplay.range);
    (segment.pendingHolderReplayCommits ??= []).push(holderReplay);
  };

  const appendDelta = (
    kind: SegmentKind,
    deltaText: string,
    sidechainId: string | null,
    meta?: Readonly<Record<string, unknown>>,
    holderReplay?: HolderReplayCommit,
    sourceMessageId?: string,
    streamMessageId?: string,
  ) => {
    const reused = holderReplay && findCommittedHolderRange?.(holderReplay.range);
    if (holderReplay && (!deltaText || reused)) {
      holderReplay.onCommitted(reused?.seq);
      return;
    }
    if (!deltaText) return;

    const segment = getOrCreateSegment(kind, sidechainId, meta, holderReplay)!;
    segment.sourceMessageId ??= sourceMessageId;
    if (streamMessageId !== undefined) segment.streamMessageId = streamMessageId;
    if (holderReplay) {
      segment.finishFromStream ??= holderReplay.finishFromStream;
      trackHolderReplayCommit(segment, holderReplay);
    }
    segment.accumulatedText += deltaText;
    segment.textVersion += 1;
    if (kind === 'assistant' && sidechainId === null) {
      turnAssistantTextSnapshotStore?.observe({
        text: segment.accumulatedText,
        provider,
        localId: segment.segmentLocalId,
        sidechainId,
        source: 'streaming',
      });
    }
    maybeEmitLiveStreamingSnapshot(segment);
    maybeCommitDurableStreamingSnapshot(segment);
  };

  const replaceSegmentText = (segment: SegmentRuntime, text: string): void => {
    if (segment.accumulatedText === text) return;
    const { kind, sidechainId } = segment;
    if (!text.startsWith(segment.accumulatedText)) segment.textGeneration += 1;
    segment.accumulatedText = text;
    segment.textVersion += 1;
    segment.appendOnlySinceLastDurableSnapshot = false;
    markLiveDeliveryRewrite(segment.liveDelivery);
    if (kind === 'assistant' && sidechainId === null) {
      turnAssistantTextSnapshotStore?.observe({
        text: segment.accumulatedText,
        provider,
        localId: segment.segmentLocalId,
        sidechainId,
        source: 'streaming',
      });
    }
    if (!segment.terminalIntent) {
      maybeEmitLiveStreamingSnapshot(segment);
      maybeCommitDurableStreamingSnapshot(segment);
    }
  };

  const overrideSegmentText = (kind: SegmentKind, text: string, sidechainId: string | null, sourceMessageId?: string, streamMessageId?: string): boolean => {
    const segment = getExistingSegment(kind, sidechainId);
    if (!segment) return false;
    segment.sourceMessageId ??= sourceMessageId;
    if (streamMessageId !== undefined) segment.streamMessageId = streamMessageId;
    replaceSegmentText(segment, text);
    return true;
  };

  const flushSegments = async (flushedSegments: SegmentRuntime[], opts: {
    reason: 'tool-call-boundary' | 'turn-end' | 'abort' | 'handover';
    interruptedReason?: string;
    admission?: CommittedTranscriptAdmission;
    retainForTurnEnd?: boolean;
    retainNamedForTurnEnd?: true;
    keepOpen?: boolean;
  }): Promise<StreamedTranscriptFlushSummary> => {
    const drainPromises: Promise<void>[] = [];
    const publishedSegments: SegmentRuntime[] = [];
    const boundaryIntent = {
      state: opts.reason === 'abort' ? 'interrupted' : 'complete',
      interruptedReason: opts.interruptedReason,
    } as const;

    // Keep a named reply open when the adopted holder can deliver its completion notice.
    const checkpointOnHandover = (segment: SegmentRuntime) => opts.reason === 'handover'
      && getNamedSessionAssistantId(segment.kind, segment.sidechainId) !== undefined
      && segment.finishFromStream === true;
    for (const segment of flushedSegments) {
      const checkpoint = checkpointOnHandover(segment) && !segment.terminalIntent;
      const keepOpen = opts.keepOpen || checkpoint;
      if (!keepOpen) segment.terminalIntent ??= boundaryIntent;
      const intent = segment.terminalIntent ?? (checkpoint ? { state: 'streaming', interruptedReason: undefined } as const : boundaryIntent);
      const { state, interruptedReason } = intent;
      clearDurableCheckpointTimer(segment);
      clearLiveSnapshotTimer(segment);
      if (isUnpublishedBlankAssistantSegment(segment)) {
        if (!keepOpen) {
          segments.delete(segment);
          for (const replay of segment.pendingHolderReplayCommits ?? []) replay.onCommitted();
        }
        continue;
      }
      publishedSegments.push(segment);
      const didFlush = () => isCommittedTranscriptAdmissionSatisfied(opts.admission, {
        persisted: didSegmentDurablyFlush(segment, state), delivered: segment.lastCommittedDelivered,
      });
      const retain = opts.retainForTurnEnd || opts.retainNamedForTurnEnd && segment.sourceMessageId !== undefined;
      if ((keepOpen || retain) && didFlush()) continue;
      requestLivePublication(segment, intent);
      drainPromises.push((async () => {
        // A delayed ephemeral completion must settle before the same-localId durable terminal row.
        await waitForLiveDeliveryDrain(segment);
        while (segment.isCommittingDurable || segment.pendingDurableCommit) {
          await waitForSegmentDrain(segment);
        }
        if (!didFlush()) {
          commitDurableSnapshot(segment, { state, interruptedReason, force: true, admission: opts.admission });
          await waitForSegmentDrain(segment);
        }
        if (
          segments.has(segment)
          && didFlush()
        ) {
          if (!keepOpen && !retain) segments.delete(segment);
        } else if (segments.has(segment)) {
          logger.infoFile('[StreamedTranscriptWriter] Terminal snapshot delivery unresolved; retained for retry', {
            localId: segment.segmentLocalId,
            kind: segment.kind,
            sidechainId: segment.sidechainId,
            state,
            textLength: segment.accumulatedText.length,
          });
        }
      })());
    }

    await Promise.all(drainPromises);
    return buildFlushSummary({
      flushedSegments: publishedSegments,
      expectedState: (segment) => segment.terminalIntent?.state ?? (checkpointOnHandover(segment) ? 'streaming' : boundaryIntent.state),
      namedMessageId: params.namedMessageId,
      nameInterrupted,
    });
  };

  const nameInterrupted = async (segment: SegmentRuntime, sourceMessageId: string, admission?: CommittedTranscriptAdmission) => {
    if (segment.sourceMessageId !== sourceMessageId) {
      segment.sourceMessageId = sourceMessageId;
      segment.textVersion += 1;
    }
    return await flushSegments([segment], { reason: 'abort', admission });
  };

  const enableDurableCommits = () => {
    if (durableCommitsEnabled) return;
    durableCommitsEnabled = true;
    for (const segment of segments) {
      if (segment.terminalIntent) continue;
      maybeCommitDurableStreamingSnapshot(segment);
    }
  };

  const discard = () => {
    for (const segment of segments) {
      clearDurableCheckpointTimer(segment);
      clearLiveSnapshotTimer(segment);
      disposeLiveDeliveryState(segment.liveDelivery);
      segment.pendingDurableCommit = null;
      segment.pendingHolderReplayCommits = undefined;
      const currentSnapshot = turnAssistantTextSnapshotStore?.getCurrentTurnSnapshot();
      if (currentSnapshot?.localId === segment.segmentLocalId) {
        turnAssistantTextSnapshotStore?.clearSnapshot({ reason: 'clear' });
      }
      segment.idleWaiters.splice(0, segment.idleWaiters.length).forEach((resolve) => resolve());
    }
    segments.clear();
  };

  return {
    restoreCheckpoint(kind, checkpoint, streamMessageId) {
      const segment = getOrCreateSegment(kind, null, undefined, undefined, true, checkpoint);
      if (segment && streamMessageId) segment.streamMessageId = streamMessageId;
    },
    appendAssistantDelta: (deltaText, opts) => appendDelta('assistant', deltaText, normalizeSidechainId(opts?.sidechainId), opts?.meta, opts?.holderReplay, opts?.sourceMessageId, opts?.streamMessageId),
    appendThinkingDelta: (deltaText, opts) => appendDelta('thinking', deltaText, normalizeSidechainId(opts?.sidechainId), undefined, opts?.holderReplay),
    overrideAssistantText: (text, opts) => overrideSegmentText('assistant', text, normalizeSidechainId(opts?.sidechainId), opts?.sourceMessageId, opts?.streamMessageId),
    overrideThinkingText: (text, opts) => overrideSegmentText('thinking', text, normalizeSidechainId(opts?.sidechainId)),
    enableDurableCommits,
    discard,
    hasPendingSegments: () => segments.size > 0,
    finalizeSegment: async (opts) => {
      const key = buildStreamedTranscriptSegmentKey(opts.kind, opts.sidechainId);
      const named = (candidate: SegmentRuntime) => candidate.key === key
        && (candidate.sourceMessageId ?? params.namedMessageId) === opts.sourceMessageId;
      if (opts.withdrawn) {
        const withdrawn = Array.from(segments).filter(named);
        if (!withdrawn.length) return null;
        const withdrawnMessageSeqs = withdrawn.flatMap(segment =>
          segment.lastCommittedSequence === undefined ? [] : [segment.lastCommittedSequence]);
        for (const segment of withdrawn) {
          segment.sourceMessageId ??= opts.sourceMessageId;
          segment.terminalIntent = { state: 'complete', withdrawn: true };
          replaceSegmentText(segment, '');
        }
        const summary = await flushSegments(withdrawn, { reason: 'turn-end', admission: opts.admission });
        return { ...summary, withdrawnMessageSeqs };
      }
      const open = findAppendableSegment(key);
      const segment = (open && named(open) ? open : Array.from(segments).reverse().find(named))
        ?? (opts.holderReplay?.finishFromStream
          ? getOrCreateSegment(opts.kind, opts.sidechainId, undefined, opts.holderReplay, true)
          : getExistingSegment(opts.kind, opts.sidechainId));
      if (!segment) return null;
      if (segment.sourceMessageId !== opts.sourceMessageId) {
        segment.sourceMessageId = opts.sourceMessageId;
        segment.textVersion += 1;
      }
      if (opts.holderReplay && !segment.pendingHolderReplayCommits?.includes(opts.holderReplay)) {
        trackHolderReplayCommit(segment, opts.holderReplay);
        segment.textVersion += 1;
      }
      if (opts.text !== undefined && (!opts.textForOpenSegmentOnly || !segment.terminalIntent)) {
        replaceSegmentText(segment, opts.text);
      }
      return await flushSegments([segment], { reason: 'turn-end', admission: opts.admission,
        retainForTurnEnd: opts.retainForTurnEnd });
    },
    flushAll: (opts) => flushSegments(Array.from(segments), opts),
  };
}
