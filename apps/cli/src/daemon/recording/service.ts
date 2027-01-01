import type { BrowserRecordingActionChapterV1, BrowserWorkflowFilmActionChapterV1, RecordingAutomaticFailureV1 } from '@happier-dev/protocol/browser/recording/v1';
import { logger } from '@/ui/logger';
import { readActionFailureCauseV1, projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { randomUUID } from 'node:crypto';
import type { DaemonBrowserRecordingUnavailableReasonV1 } from '@happier-dev/protocol/browser/recording/v1';
import type { BrowserRecordingCaptureSourceV1, BrowserDiagnosticFidelityV1, BrowserEvidenceSessionMediaReferenceV1, BrowserRecordingCapabilities, BrowserRecordingCaptureKindV1, BrowserRenderEngineKindV1, BrowserRecordingOutcomeReasonV1, BrowserRecordingPolicyStateV1, BrowserRecordingRetentionClassV1, BrowserRecordingSessionV1, BrowserSemanticAdapterKindV1, BrowserViewTargetKindV1 } from '@happier-dev/protocol';
import type { SessionMediaIngestionSource } from '@/session/media/_types';
import { readActionPrincipalAccountId } from '@/session/actions/actionPrincipalAccount';
import type { SurfaceInputControl } from '../surfaces/inputControl';
import type { RecordingSaveFailureV1 } from '@happier-dev/protocol/recording/results';
import type { RecordingOperationContext, RecordingSaveAdmission } from './sessionMediaHost';
import { readRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionContext';

export type RecordingStopContext = Pick<RpcActionExecutorContext, 'actionRequestId'>;

const RECORDING_ID_PREFIX = 'browser_recording';

// Lifecycle facts shared by Browser views and Computer targets; identity stays with each source.
export type RecordingSession = Omit<BrowserRecordingSessionV1,
  'browserSessionId' | 'viewId' | 'profileId' | 'targetKind' | 'adapterKind' | 'renderEngineKind'
  | 'fidelity' | 'navigationGenerationStart' | 'navigationGenerationEnd'> & Readonly<{
    destination?: Readonly<{ kind: 'capture' }>;
  }>;
export type RecordingStartInput = Pick<BrowserRecordingRuntimeStartInput,
  'captureKind' | 'captureSource' | 'mimeType' | 'retentionClass' | 'policyState' | 'startedAtMs' | 'recordingId'>
  & Readonly<{
    recordingCapabilities: Pick<BrowserRecordingCapabilities, 'maxFps'>;
    captureRequesterAccountId?: string;
    durationMs?: number;
  }>;
type BrowserRecordingTarget = Readonly<{ browserSessionId: string; viewId: string }>;

export type TimedRecordingActionChapter = Readonly<{
  chapter: Omit<BrowserRecordingActionChapterV1, 'startOffsetMs' | 'endOffsetMs' | 'stillOffsetMs' | 'targetSummary'>;
  automationRequestId?: string;
  startedAtMs: number;
  finishedAtMs: number;
}>;

export type SubscribeRecordingActionChapters<T> = (
  target: T, listener: (entry: TimedRecordingActionChapter) => void,
) => (() => void) | undefined;

export type BrowserRecordingInputControlResolver = (view: Readonly<{
  browserSessionId: string;
  viewId: string;
}>) => SurfaceInputControl | undefined;

export type BrowserRecordingDaemonUnavailableReason = Readonly<DaemonBrowserRecordingUnavailableReasonV1>;
export type BrowserRecordingDaemonUnavailableCode = BrowserRecordingDaemonUnavailableReason['code'];

export type BrowserRecordingCapturedArtifact = Readonly<{
  /** A usable bounded clip can be stored even when its owner stopped accepting frames. */
  durationMs: number;
  /** Omitted for fixed-rate capture anchored at recording start. */
  playbackClock?: Readonly<{ originMs: number; lastOffsetMs: number }>;
  byteSize: number;
  frameCount: number;
  fps: number;
  mimeType: string;
  source: Extract<SessionMediaIngestionSource, { kind: 'local-file' | 'local-uri' }>;
  cleanup?: () => Promise<void>;
}>;

export type BrowserRecordingCaptureAdapterStartResult =
  | Readonly<{ status: 'started' }>
  | Readonly<{ status: 'unavailable'; reason: BrowserRecordingDaemonUnavailableReason }>;

export type BrowserRecordingCaptureAdapter<R extends RecordingSession = BrowserRecordingSessionV1> = Readonly<{
  captureKind: BrowserRecordingCaptureKindV1;
  start(input: BrowserRecordingCaptureStartInput<R>): Promise<BrowserRecordingCaptureAdapterStartResult>;
  stop(input: BrowserRecordingCaptureStopInput<R>): Promise<BrowserRecordingCapturedArtifact>;
  discard(input: BrowserRecordingCaptureDiscardInput<R>): Promise<void>;
}>;

export type BrowserRecordingMediaWriter<R extends RecordingSession = BrowserRecordingSessionV1> = Readonly<{
  /** Decides at Record START, before capture, whether and with whose custody this recording can be saved. */
  admitRecording?: (input: Readonly<{ recording: R; context?: RecordingOperationContext }>) => Promise<RecordingSaveAdmission>;
  attachToComposer?: (input: Readonly<{ recording: R; sessionId?: string }>) => Promise<
    Readonly<{ ok: true; attachmentId: string }> | Readonly<{ ok: false; reason: string }>>;
  getRecordingStorage?: (recordingId: string) => Readonly<{ path: string; attached: boolean }> | null;
  persistRecording(input: Readonly<{
    recording: R;
    artifact: BrowserRecordingCapturedArtifact;
    /** The lifecycle owner stopped capture before confidential input could be delivered. */
    captureStopped?: true;
    context?: RecordingOperationContext;
  }>): Promise<BrowserEvidenceSessionMediaReferenceV1>;
  discardRecording(input: Readonly<{
    recording: R;
    beforeEffect?: () => Promise<void>;
    reason: Extract<
      BrowserRecordingOutcomeReasonV1,
      'retention_limit' | 'expired' | 'user_discarded' | 'session_closed' | 'logout'
    >;
  }>): Promise<void>;
}>;

export type BrowserRecordingStorageRecord = Readonly<{
  recordingId: string;
  path: string;
  title?: string;
  requesterAccountId?: string;
  expiresAtMs?: number;
  active: boolean;
}>;

export type BrowserRecordingDaemonService<R extends RecordingSession = BrowserRecordingSessionV1, S extends RecordingStartInput = BrowserRecordingRuntimeStartInput, Q = BrowserRecordingTarget> = Readonly<{
  dispose(): Promise<void>;
  endActiveRecordings(matches: (recording: R) => boolean, disposition: 'save' | 'discard'): Promise<void>;
  startRecording(input: S, context?: RecordingOperationContext): Promise<BrowserRecordingRuntimeStartResult<R>>;
  stopRecording(input: BrowserRecordingRuntimeStopInput, context?: RecordingStopContext): Promise<BrowserRecordingRuntimeStopResult<R>>;
  cancelRecording(input: BrowserRecordingRuntimeCancelInput): Promise<BrowserRecordingRuntimeTerminalResult<R>>;
  /** The captured page or window goes away: what was recorded until then is kept, as with Stop. */
  endRecordingWithSource(recordingId: string): Promise<void>;
  cleanupExpiredRecordings(input: Readonly<{ nowMs: number; target?: Q; includeRecording?: (recording: R) => boolean; beforeEffect?: () => Promise<void> }>): Promise<Readonly<{
    discardedRecordingIds: readonly string[];
    failedRecordingIds: readonly string[];
  }>>;
  getActiveRecordingForView(query: Q): R | null;
  getRecordingStatus(recordingId: string): R | null;
  readCaptureRequesterAccountId(recordingId: string): string | undefined;
  listRecordingsForView(input: Q): readonly R[];
  readRetainedCaptureForRequester(recordingId: string, requesterAccountId: string): Readonly<{
    recording: R;
    path: string;
    /** When the film's own time starts. */
    originMs: number;
    chapters: readonly BrowserWorkflowFilmActionChapterV1[];
  }> | null;
  listRetainedCapturesForRequester(requesterAccountId: string): readonly R[];
  getStorageRecording(recordingId: string): BrowserRecordingStorageRecord | null;
  listStorageRecordings(): readonly BrowserRecordingStorageRecord[];
  discardStorageRecording(input: Readonly<{ recordingId: string; beforeEffect?: () => Promise<void> }>): Promise<void>;
  subscribeStorageChanges(listener: (failure: RecordingAutomaticFailureV1 | undefined, recordingId: string) => void): () => void;
  nextExpiryAtMs(): number | null;
}>;
/** A save step that failed after capture stopped, named by the recording file's fate. */
export class RecordingSaveError extends Error {
  constructor(readonly saveFailure: RecordingSaveFailureV1, options?: ErrorOptions) {
    super(saveFailure, options);
    this.name = 'RecordingSaveError';
  }
}

export class BrowserRecordingStorageError extends Error {
  constructor(readonly code: 'browser_recording_missing' | 'browser_recording_not_active' | 'browser_recording_media_discard_failed') {
    super(code);
    this.name = 'BrowserRecordingStorageError';
  }
}

export type RecordingStorageOwner = Pick<BrowserRecordingDaemonService,
  'nextExpiryAtMs' | 'getStorageRecording' | 'listStorageRecordings' | 'discardStorageRecording' | 'subscribeStorageChanges'> & Readonly<{
    cleanupExpiredRecordings(input: Readonly<{ nowMs: number; beforeEffect?: () => Promise<void> }>):
      ReturnType<BrowserRecordingDaemonService['cleanupExpiredRecordings']>;
  }>;

/** Fan out storage operations to the same lifecycle owner for each capture source. */
export function combineRecordingStorageOwners(readOwners: () => readonly RecordingStorageOwner[]): RecordingStorageOwner {
  function findStorageRecording(recordingId: string) {
    for (const owner of readOwners()) {
      const recording = owner.getStorageRecording(recordingId);
      if (recording) return { owner, recording };
    }
    return null;
  }
  return {
    nextExpiryAtMs() {
      const dates = readOwners().flatMap(owner => { const date = owner.nextExpiryAtMs(); return date === null ? [] : [date]; });
      return dates.length ? Math.min(...dates) : null;
    },
    getStorageRecording: recordingId => findStorageRecording(recordingId)?.recording ?? null,
    listStorageRecordings: () => readOwners().flatMap(owner => owner.listStorageRecordings()),
    async cleanupExpiredRecordings(request) {
      const results = await Promise.all(readOwners().map(owner => owner.cleanupExpiredRecordings(request)));
      return { discardedRecordingIds: results.flatMap(result => result.discardedRecordingIds),
        failedRecordingIds: results.flatMap(result => result.failedRecordingIds) };
    },
    async discardStorageRecording(request) {
      const found = findStorageRecording(request.recordingId);
      if (!found) throw new BrowserRecordingStorageError('browser_recording_missing');
      await found.owner.discardStorageRecording(request);
    },
    subscribeStorageChanges(listener) {
      const releases = readOwners().map(owner => owner.subscribeStorageChanges(listener));
      return () => { for (const release of releases) release(); };
    },
  };
}

export type BrowserRecordingRuntimeStartInput = Readonly<{
  captureRequesterAccountId?: string;
  browserRecordingEnabled: boolean;
  recordingCapabilities: BrowserRecordingCapabilities;
  browserSessionId: string;
  viewId: string;
  profileId: string;
  targetKind: BrowserViewTargetKindV1;
  adapterKind: BrowserSemanticAdapterKindV1;
  renderEngineKind: BrowserRenderEngineKindV1;
  captureKind: BrowserRecordingCaptureKindV1;
  fidelity: BrowserDiagnosticFidelityV1;
  navigationGeneration: number;
  mimeType: string;
  retentionClass: BrowserRecordingRetentionClassV1;
  policyState?: BrowserRecordingPolicyStateV1;
  captureSource?: BrowserRecordingCaptureSourceV1;
  captureSourceAvailable?: boolean;
  startedAtMs?: number;
  recordingId?: string;
}>;

export type BrowserRecordingCaptureStartInput<R extends RecordingSession = BrowserRecordingSessionV1> = Readonly<{
  recording: R;
  principalAccountId?: string;
  captureSource?: BrowserRecordingCaptureSourceV1;
  /** An admitted capture ended by itself: its page, window or stream went away, or its encoder failed. */
  onEnded?: () => void;
}>;

export type BrowserRecordingCaptureStopInput<R extends RecordingSession = BrowserRecordingSessionV1> = Readonly<{
  recordingId: string;
  recording: R;
  onSourceStopped?(): void;
}>;

export type BrowserRecordingCaptureDiscardInput<R extends RecordingSession = BrowserRecordingSessionV1> = Readonly<{
  recordingId: string;
  recording: R;
  reason: BrowserRecordingOutcomeReasonV1;
  /** Report output cleanup failure after the producer has confirmed its stop. */
  onCleanupFailure?(error: unknown): Promise<never>;
}>;

export type BrowserRecordingRuntimeStopInput = Readonly<{
  recordingId: string;
  expectedTargetKey?: string;
  stoppedAtMs?: number;
  navigationGenerationEnd?: number;
  expiresAtMs?: number;
  automatic?: true;
  onSourceStopped?(): void;
}>;

export type BrowserRecordingRuntimeCancelInput = Readonly<{
  recordingId: string;
  atMs?: number;
  reason: Extract<BrowserRecordingOutcomeReasonV1, 'user_canceled' | 'user_discarded' | 'session_closed' | 'logout'>;
}>;

export type BrowserRecordingRuntimeStartResult<R extends RecordingSession = BrowserRecordingSessionV1> =
  | Readonly<{ status: 'started'; recording: R }>
  | Readonly<{ status: 'unavailable'; reason: BrowserRecordingDaemonUnavailableReason }>;

export type BrowserRecordingRuntimeStopResult<R extends RecordingSession = BrowserRecordingSessionV1> =
  | Readonly<{ status: 'finalized'; recording: R }>
  | Readonly<{ status: 'failed'; recording: R; reason: BrowserRecordingOutcomeReasonV1; saveFailure?: RecordingSaveFailureV1; failureCause?: ActionFailureCauseV1; requestId?: string }>
  | Readonly<{ status: 'unavailable'; reason: BrowserRecordingDaemonUnavailableReason }>;

export type BrowserRecordingRuntimeTerminalResult<R extends RecordingSession = BrowserRecordingSessionV1> =
  | Readonly<{ status: 'failed' | 'canceled' | 'discarded'; recording: R }>
  | Readonly<{ status: 'unavailable'; reason: BrowserRecordingDaemonUnavailableReason }>;

type BrowserRecordingTerminalOutcomeStatus = Exclude<BrowserRecordingRuntimeTerminalResult['status'], 'unavailable'>;

function createUnavailable(
  code: BrowserRecordingDaemonUnavailableCode,
  message: string,
): BrowserRecordingDaemonUnavailableReason {
  return { code, message };
}

export function buildRecordingId(input: Pick<RecordingStartInput, 'recordingId'>): string {
  return input.recordingId ?? `${RECORDING_ID_PREFIX}_${randomUUID()}`;
}

function durationFrom(recording: RecordingSession, atMs: number): number {
  return Math.max(0, atMs - recording.startedAtMs);
}

function resolveTerminalStatus(reason: BrowserRecordingOutcomeReasonV1): BrowserRecordingTerminalOutcomeStatus {
  if (reason === 'user_canceled') return 'canceled';
  if (reason === 'user_discarded' || reason === 'session_closed' || reason === 'logout') {
    return 'discarded';
  }
  return 'failed';
}

export function isActiveRecordingStatus(status: RecordingSession['status']): boolean {
  return status === 'starting' || status === 'recording' || status === 'stopping';
}

function isStoredMediaDiscardReason(
  reason: BrowserRecordingRuntimeCancelInput['reason'],
): reason is Extract<BrowserRecordingOutcomeReasonV1, 'user_discarded' | 'session_closed' | 'logout'> {
  return reason === 'user_discarded' || reason === 'session_closed' || reason === 'logout';
}

export function createRecordingDaemonService<R extends RecordingSession, S extends RecordingStartInput, Q>(input: Readonly<{
  captureAdapters: readonly BrowserRecordingCaptureAdapter<R>[];
  mediaWriter: BrowserRecordingMediaWriter<R>;
  resolveInputControl?: (recording: R | S) => SurfaceInputControl | undefined;
  subscribeActionChapters?: SubscribeRecordingActionChapters<R>;
  now?: () => number;
  model: Readonly<{
    parseSession(value: unknown): R;
    sessionFields(start: S): object;
    targetKey(target: R | S | Q): string;
    startUnavailable(start: S): BrowserRecordingDaemonUnavailableReason | null;
  }>;
}>): BrowserRecordingDaemonService<R, S, Q> {
  const parseRecordingSession = input.model.parseSession;
  const now = input.now ?? (() => Date.now());
  const adaptersByCaptureKind = new Map(
    input.captureAdapters.map((adapter) => [adapter.captureKind, adapter]),
  );
  type RetainedCapture = Readonly<{
    path: string;
    originMs: number;
    cleanup: () => Promise<void>;
    requesterAccountId: string;
    chapters: readonly BrowserWorkflowFilmActionChapterV1[];
  }>;
  const sessionsById = new Map<string, Readonly<{ recording: R; capture?: RetainedCapture; captureRequesterAccountId?: string }>>();
  const storageChangeListeners = new Set<(failure: RecordingAutomaticFailureV1 | undefined, recordingId: string) => void>();
  const sessionOrder: string[] = [];
  const activeRecordingIdByView = new Map<string, string>();
  type ActiveCapture = {
    readonly adapter: BrowserRecordingCaptureAdapter<R>;
    readonly control?: SurfaceInputControl;
    readonly unregisterConfidentialityDrain?: () => void;
    readonly chapters?: TimedRecordingActionChapter[];
    readonly unsubscribeActionChapters?: () => void;
    readonly context?: RecordingOperationContext;
    readonly releaseCustody?: () => Promise<void>;
    terminal?:
      | Readonly<{ kind: 'discard'; result: Promise<BrowserRecordingRuntimeTerminalResult<R>> }>
      | Readonly<{ kind: 'stop'; result: Promise<BrowserRecordingRuntimeStopResult<R>>; sourceStopped: Promise<void> }>;
    durationTimer?: ReturnType<typeof setTimeout>;
    captureStart?: Promise<BrowserRecordingCaptureAdapterStartResult>;
  };
  const activeAdapterByRecordingId = new Map<string, ActiveCapture>();

  function clearDurationTimer(recordingId: string): void {
    const active = activeAdapterByRecordingId.get(recordingId);
    if (active?.durationTimer === undefined) return;
    clearTimeout(active.durationTimer);
    active.durationTimer = undefined;
  }

  function confidentialityUnavailable(): Extract<BrowserRecordingRuntimeStartResult<R>, { status: 'unavailable' }> {
    return { status: 'unavailable', reason: createUnavailable('browser_recording_policy_denied', 'Browser recording is held for confidential input.') };
  }

  async function putRecording(recording: R, activeForView: boolean, capture?: RetainedCapture,
    captureRequesterAccountId?: string, failure?: RecordingAutomaticFailureV1): Promise<void> {
    const current = sessionsById.get(recording.recordingId);
    if (!current) sessionOrder.push(recording.recordingId);
    sessionsById.set(recording.recordingId, {
      recording, capture, captureRequesterAccountId: current?.captureRequesterAccountId ?? captureRequesterAccountId,
    });
    const viewKey = input.model.targetKey(recording);
    if (activeForView) {
      activeRecordingIdByView.set(viewKey, recording.recordingId);
    } else {
      if (activeRecordingIdByView.get(viewKey) === recording.recordingId) {
        activeRecordingIdByView.delete(viewKey);
      }
      const active = activeAdapterByRecordingId.get(recording.recordingId);
      clearDurationTimer(recording.recordingId);
      active?.unregisterConfidentialityDrain?.();
      activeAdapterByRecordingId.delete(recording.recordingId);
      await active?.releaseCustody?.().catch(error => {
        logger.warn('[recording] cleanup failed', { failureCause: projectActionFailureCauseV1(error, 'recording.cleanup') });
      });
    }
    for (const listener of storageChangeListeners) listener(failure, recording.recordingId);
  }

  function readRecording(recordingId: string): R | null {
    return sessionsById.get(recordingId)?.recording ?? null;
  }

  function readCaptureRequesterAccountId(recordingId: string): string | undefined {
    return sessionsById.get(recordingId)?.captureRequesterAccountId;
  }

  const readRetainedCaptureForRequester: BrowserRecordingDaemonService<R, S, Q>['readRetainedCaptureForRequester'] =
    (recordingId, requesterAccountId) => {
      const entry = sessionsById.get(recordingId);
      if (!entry?.capture || entry.captureRequesterAccountId !== requesterAccountId) return null;
      const { recording, capture } = entry;
      if (recording.expiresAtMs !== undefined && recording.expiresAtMs <= Date.now()) return null;
      return { recording, path: capture.path, originMs: capture.originMs, chapters: capture.chapters };
    };

  function projectStorageRecording(recording: R | null): BrowserRecordingStorageRecord | null {
    if (!recording) return null;
    const capture = sessionsById.get(recording.recordingId)?.capture;
    const storage = capture ? { path: capture.path, attached: false } : input.mediaWriter.getRecordingStorage?.(recording.recordingId);
    // Transcript custody owns attached uploads; they are sized as session folders.
    if (!storage || storage.attached) return null;
    return {
      recordingId: recording.recordingId,
      path: storage.path,
      expiresAtMs: recording.expiresAtMs,
      active: isActiveRecordingStatus(recording.status),
      ...(capture ? { requesterAccountId: capture.requesterAccountId } : {}),
    };
  }

  async function discardStoredRecording(recording: R,
    reason: Parameters<BrowserRecordingMediaWriter<R>['discardRecording']>[0]['reason'],
    beforeEffect?: () => Promise<void>,
  ): Promise<void> {
    const capture = sessionsById.get(recording.recordingId)?.capture;
    if (capture) {
      await beforeEffect?.();
      await capture.cleanup();
    } else {
      await input.mediaWriter.discardRecording({ recording, reason, beforeEffect });
    }
  }

  function terminalInProgress(): { status: 'unavailable'; reason: BrowserRecordingDaemonUnavailableReason } {
    return { status: 'unavailable', reason: createUnavailable(
      'browser_recording_not_active', 'The recording is already being stopped or discarded.',
    ) };
  }

  async function terminalOutcome(
    recording: R,
    reason: BrowserRecordingOutcomeReasonV1,
    atMs: number,
  ): Promise<BrowserRecordingRuntimeTerminalResult<R>> {
    const active = activeAdapterByRecordingId.get(recording.recordingId);
    if (!active) return terminalInProgress();
    if (active.terminal?.kind === 'stop') return terminalInProgress();
    if (active.terminal) return active.terminal.result;
    active.unsubscribeActionChapters?.();
    const result = Promise.resolve().then(async () => {
      // The adapter can still acquire capture and encoder handles after discard is requested.
      await active.captureStart?.catch(() => undefined);
      return finishDiscard(recording, active.adapter, reason, atMs);
    });
    active.terminal = { kind: 'discard', result };
    return result;
  }

  async function finishDiscard(
    recording: R,
    adapter: BrowserRecordingCaptureAdapter<R>,
    reason: BrowserRecordingOutcomeReasonV1,
    atMs: number,
  ): Promise<BrowserRecordingRuntimeTerminalResult<R>> {
    const status = resolveTerminalStatus(reason);
    clearDurationTimer(recording.recordingId);
    const updated = parseRecordingSession({
      ...recording,
      status,
      outcomeReason: reason,
      stoppedAtMs: atMs,
      durationMs: durationFrom(recording, atMs),
      mediaRef: undefined,
    });
    await adapter.discard({
      recordingId: recording.recordingId, recording, reason,
      async onCleanupFailure(error) {
        await putRecording(parseRecordingSession({ ...updated, status: 'failed', outcomeReason: 'capture_failed' }), false);
        throw error;
      },
    });
    await putRecording(updated, false);
    return { status, recording: updated };
  }

  async function discardFinalizedStoredMedia(
    recording: R,
    reason: Extract<BrowserRecordingOutcomeReasonV1, 'user_discarded' | 'session_closed' | 'logout'>,
    atMs: number,
    beforeEffect?: () => Promise<void>,
  ): Promise<BrowserRecordingRuntimeTerminalResult<R>> {
    let effectAdmitted = beforeEffect === undefined;
    try {
      await discardStoredRecording(recording, reason, beforeEffect ? async () => {
        await beforeEffect();
        effectAdmitted = true;
      } : undefined);
    } catch (error) {
      if (!effectAdmitted) throw error;
      return {
        status: 'unavailable',
        reason: createUnavailable(
          'browser_recording_media_discard_failed',
          'Browser recording media could not be discarded.',
        ),
      };
    }
    const discarded = parseRecordingSession({
      ...recording,
      status: 'discarded',
      outcomeReason: reason,
      stoppedAtMs: recording.stoppedAtMs ?? atMs,
      durationMs: recording.durationMs || durationFrom(recording, atMs),
      mediaRef: undefined,
    });
    await putRecording(discarded, false);
    return { status: 'discarded', recording: discarded };
  }

  const failedStopResults = new Map<string, BrowserRecordingRuntimeStopResult<R>>();
  type FinalizeInput = Pick<BrowserRecordingRuntimeStopInput, 'expiresAtMs' | 'navigationGenerationEnd' | 'automatic' | 'onSourceStopped'>
    & Readonly<{ sourceEnded?: true }>;

  function finalizeRecording(
    recording: R,
    adapter: BrowserRecordingCaptureAdapter<R>,
    stopInput: FinalizeInput,
    control?: SurfaceInputControl,
    context?: RecordingStopContext,
  ): Promise<BrowserRecordingRuntimeStopResult<R>> {
    const active = activeAdapterByRecordingId.get(recording.recordingId);
    if (!active) {
      const settled = readRecording(recording.recordingId);
      const failed = failedStopResults.get(recording.recordingId);
      if (failed) return Promise.resolve(failed);
      if (settled?.status === 'finalized' || settled?.status === 'completed') {
        return Promise.resolve({ status: 'finalized', recording: settled });
      }
      return Promise.resolve({
        status: 'unavailable',
        reason: createUnavailable('browser_recording_not_active', 'Browser recording is no longer active.'),
      });
    }
    if (active.terminal?.kind === 'discard') {
      return active.terminal.result.then(terminalInProgress);
    }
    if (!active.terminal) {
      active.unsubscribeActionChapters?.();
      const sourceStopped = Promise.withResolvers<void>();
      const result = Promise.resolve()
        .then(() => finishRecording(recording, adapter, stopInput, sourceStopped.resolve, control, context))
        .finally(sourceStopped.resolve);
      active.terminal = { kind: 'stop', result, sourceStopped: sourceStopped.promise };
    }
    if (stopInput.onSourceStopped) void active.terminal.sourceStopped.then(stopInput.onSourceStopped);
    return active.terminal.result;
  }

  async function finishRecording(
    recording: R,
    adapter: BrowserRecordingCaptureAdapter<R>,
    stopInput: FinalizeInput,
    onSourceStopped: () => void,
    control?: SurfaceInputControl,
    context?: RecordingStopContext,
  ): Promise<BrowserRecordingRuntimeStopResult<R>> {
    clearDurationTimer(recording.recordingId);
    let artifact: BrowserRecordingCapturedArtifact | null = null;
    let stoppedAtMs: number | undefined;
    try {
      artifact = await adapter.stop({ recordingId: recording.recordingId, recording, onSourceStopped });
      stoppedAtMs = now();
      const { originMs, lastOffsetMs } = artifact.playbackClock ?? {
        originMs: recording.startedAtMs,
        lastOffsetMs: artifact.mimeType.startsWith('image/') ? 0 : artifact.durationMs,
      };
      const offset = (atMs: number) => Math.min(lastOffsetMs, Math.max(0, atMs - originMs));
      const active = activeAdapterByRecordingId.get(recording.recordingId);
      const lastPictureAtMs = originMs + lastOffsetMs;
      const capturedChapters = active?.chapters
        ?.filter(({ startedAtMs, finishedAtMs }) => finishedAtMs >= originMs && startedAtMs <= lastPictureAtMs)
        .sort((a, b) => a.startedAtMs - b.startedAtMs)
        .map(({ chapter, automationRequestId, startedAtMs, finishedAtMs }, index, actions) => {
          const endOffsetMs = offset(finishedAtMs);
          const next = actions[index + 1];
          // Action settlement can precede paint. Keep the rest of the step's pictures up to
          // the next action's first millisecond. Overlapping actions retain the settlement moment.
          const stillOffsetMs = next ? offset(next.startedAtMs - 1) : lastOffsetMs;
          return {
            chapter: { ...chapter, startOffsetMs: offset(startedAtMs), endOffsetMs,
              ...(stillOffsetMs > endOffsetMs ? { stillOffsetMs } : {}) },
            automationRequestId,
          };
        });
      const actionChapters = capturedChapters?.map(({ chapter }) => chapter) ?? recording.actionChapters;
      // Capture has ended. Decide its cause once, before persistence can outlive a later hold.
      const stopped = { ...recording, actionChapters, stoppedAtMs, outcomeReason: control?.hasConfidentialityHold() ? 'policy_revoked' as const
        : stopInput.sourceEnded ? 'session_closed' as const : 'user_stopped' as const };
      let capture: RetainedCapture | undefined;
      let mediaRef: BrowserEvidenceSessionMediaReferenceV1 | undefined;
      if (recording.destination?.kind === 'capture') {
        const requesterAccountId = readCaptureRequesterAccountId(recording.recordingId);
        if (artifact.source.kind !== 'local-file' || !artifact.cleanup || !requesterAccountId) {
          throw new RecordingSaveError('workspace_write_failed');
        }
        capture = { path: artifact.source.path, originMs, cleanup: artifact.cleanup, requesterAccountId,
          chapters: capturedChapters?.map(({ chapter, automationRequestId }) => automationRequestId === undefined
            ? chapter : { ...chapter, automationRequestId }) ?? actionChapters };
      } else {
        mediaRef = await input.mediaWriter.persistRecording({ recording: stopped, artifact, captureStopped: true,
          context: active?.context });
      }
      const finalized = parseRecordingSession({
        ...stopped,
        status: 'finalized',
        stoppedAtMs,
        navigationGenerationEnd: stopInput.navigationGenerationEnd,
        durationMs: artifact.durationMs,
        byteSize: artifact.byteSize,
        frameCount: artifact.frameCount,
        fps: artifact.fps,
        mimeType: artifact.mimeType,
        mediaRef,
        expiresAtMs: stopInput.expiresAtMs,
      });
      await putRecording(finalized, false, capture);
      if (capture) artifact = null;
      return { status: 'finalized', recording: finalized };
    } catch (error) {
      const diagnostic = {
        failureCause: readActionFailureCauseV1({ ...projectActionFailureCauseV1(error),
          phase: artifact ? 'recording.media_persistence' : 'recording.capture_stop' }),
        ...(context?.actionRequestId ? { requestId: context.actionRequestId } : {}),
      };
      const failedAtMs = stoppedAtMs ?? now();
      if (control?.hasConfidentialityHold()) {
        const outcome = await finishDiscard(recording, adapter, 'policy_revoked', failedAtMs);
        if (outcome.status === 'unavailable') return outcome;
        const result = { status: 'failed' as const, recording: outcome.recording, reason: 'policy_revoked' as const, ...diagnostic };
        failedStopResults.set(recording.recordingId, result);
        return result;
      }
      // A stopped capture that could not be saved is not a capture failure; the writer names the failed step.
      const reason = artifact ? 'media_persistence_failed' as const : 'capture_failed' as const;
      const saveFailure = artifact && error instanceof RecordingSaveError ? error.saveFailure : undefined;
      const failed = parseRecordingSession({
        ...recording,
        status: 'failed',
        outcomeReason: reason,
        stoppedAtMs: failedAtMs,
        durationMs: durationFrom(recording, failedAtMs),
        mediaRef: undefined,
      });
      const result = { status: 'failed' as const, recording: failed, reason, ...(saveFailure ? { saveFailure } : {}),
        ...diagnostic };
      failedStopResults.set(recording.recordingId, result);
      const automaticFailure = stopInput.sourceEnded || stopInput.automatic ? { recordingId: recording.recordingId,
        status: result.status, reason, ...(saveFailure ? { saveFailure } : {}) } : undefined;
      await putRecording(failed, false, undefined, undefined, automaticFailure);
      return result;
    } finally {
      if (artifact?.cleanup) await artifact.cleanup().catch(error => {
        logger.warn('[recording] cleanup failed', { failureCause: projectActionFailureCauseV1(error, 'recording.cleanup') });
      });
    }
  }

  async function endActiveRecordings(matches: (recording: R) => boolean, disposition: 'save' | 'discard'): Promise<void> {
    for (const [recordingId, active] of activeAdapterByRecordingId) {
      const recording = readRecording(recordingId);
      if (!recording || !matches(recording)) continue;
      if (active.terminal) await active.terminal.result;
      else if (disposition === 'save') await service.endRecordingWithSource(recordingId);
      else await terminalOutcome(recording, 'session_closed', now());
    }
  }

  const service: BrowserRecordingDaemonService<R, S, Q> = {
    endActiveRecordings,

    async dispose() {
      await endActiveRecordings(() => true, 'discard');
      for (const { recording, capture } of sessionsById.values()) {
        if (!capture) continue;
        const discarded = await discardFinalizedStoredMedia(recording, 'session_closed', now());
        if (discarded.status === 'unavailable') logger.warn('[recording] capture cleanup failed', { reason: discarded.reason.code });
      }
    },
    nextExpiryAtMs() {
      let earliest: number | null = null;
      for (const { recording } of sessionsById.values()) {
        if ((recording.status === 'completed' || recording.status === 'finalized') && recording.expiresAtMs !== undefined) {
          earliest = Math.min(earliest ?? Infinity, recording.expiresAtMs);
        }
      }
      return earliest;
    },
    async discardStorageRecording({ recordingId, beforeEffect }) {
      const recording = readRecording(recordingId);
      const storage = projectStorageRecording(recording);
      if (!recording || !storage) throw new BrowserRecordingStorageError('browser_recording_missing');
      if (storage.active) throw new BrowserRecordingStorageError('browser_recording_not_active');
      const result = await discardFinalizedStoredMedia(recording, 'user_discarded', now(), beforeEffect);
      if (result.status === 'unavailable') throw new BrowserRecordingStorageError('browser_recording_media_discard_failed');
    },
    async startRecording(startInput, context) {
      const unavailable = input.model.startUnavailable(startInput);
      if (unavailable) {
        return { status: 'unavailable', reason: unavailable };
      }

      const adapter = adaptersByCaptureKind.get(startInput.captureKind);
      if (!adapter) {
        return {
          status: 'unavailable',
          reason: createUnavailable(
            'browser_recording_capture_adapter_missing',
            'Browser recording capture adapter is unavailable.',
          ),
        };
      }

      const recordingId = buildRecordingId(startInput);
      let recording = parseRecordingSession({
        v: 1,
        recordingId,
        ...input.model.sessionFields(startInput),
        captureKind: startInput.captureKind,
        startedAtMs: now(),
        status: 'starting',
        durationMs: 0,
        byteSize: 0,
        frameCount: 0,
        fps: startInput.recordingCapabilities.maxFps,
        mimeType: startInput.mimeType,
        retentionClass: startInput.retentionClass,
        redactionLevel: 'metadataOnly',
        policyState: startInput.policyState ?? 'allowed',
      });
      // Who may save where is decided once, here, before any capture: a save that cannot succeed
      // is refused now rather than losing a finished recording at Stop.
      const admission = recording.destination?.kind === 'capture' ? undefined
        : await input.mediaWriter.admitRecording?.({ recording, context });
      if (admission && !admission.ok) return { status: 'unavailable', reason: admission.reason };
      const refuse = async (result: Extract<BrowserRecordingRuntimeStartResult<R>, { status: 'unavailable' }>) => {
        await admission?.release();
        return result;
      };
      // From here to registration nothing awaits, so these facts stay true until the recording is active.
      const control = input.resolveInputControl?.(startInput);
      if (control?.getObservationFailure('agent')) return refuse(confidentialityUnavailable());
      const isCurrent = control?.captureObservationValidity();
      if (activeRecordingIdByView.get(input.model.targetKey(startInput))) {
        return refuse({
          status: 'unavailable',
          reason: createUnavailable(
            'browser_recording_already_active',
            'Only one browser recording can be active for a view.',
          ),
        });
      }
      if (sessionsById.has(recordingId)) {
        return refuse({
          status: 'unavailable',
          reason: createUnavailable(
            'browser_recording_id_conflict',
            'A browser recording with this identity already exists.',
          ),
        });
      }

      recording = { ...recording, startedAtMs: now() };
      // Register before capture startup can await; the input owner drains the actual operation
      // before stopping its capture, so no encoder can appear after confidential delivery.
      const unregisterConfidentialityDrain = control?.registerConfidentialityDrain(async () => {
        const current = readRecording(recordingId);
        if (!current) return;
        if (active.terminal) {
          await active.terminal.result;
        } else if (current.status === 'recording') {
          await finalizeRecording(current, adapter, {}, control);
        } else {
          await terminalOutcome(current, 'policy_revoked', now());
        }
      }, async () => {
        const current = readRecording(recordingId);
        if (current?.status === 'starting') await terminalOutcome(current, 'session_closed', now());
      });
      const releaseRequester = readRequesterAccountActionContext(context?.externalActionExecutionAuthorization)?.retain();
      const releaseCustody = async () => { await releaseRequester?.(); await admission?.release(); };
      const chapters: TimedRecordingActionChapter[] | undefined = input.subscribeActionChapters ? [] : undefined;
      const startedAtMs = recording.startedAtMs;
      const unsubscribeActionChapters = input.subscribeActionChapters?.(recording, entry => {
        if (entry.startedAtMs >= startedAtMs) chapters?.push(entry);
      });
      const active: ActiveCapture = { adapter, control, unregisterConfidentialityDrain,
        context: admission?.context ?? context, releaseCustody, chapters, unsubscribeActionChapters };
      activeAdapterByRecordingId.set(recordingId, active);
      const discardUnstarted = async (reason: BrowserRecordingOutcomeReasonV1) => {
        await terminalOutcome(recording, reason, now()).catch(error => {
          logger.warn('[recording] startup cleanup failed', { failureCause: projectActionFailureCauseV1(error, 'recording.cleanup') });
        });
      };
      const startupRefusal = () => isCurrent?.() === false ? confidentialityUnavailable()
        : active.terminal ? terminalInProgress() : undefined;
      const start = async (): Promise<BrowserRecordingRuntimeStartResult<R>> => {
        await putRecording(recording, true, undefined, startInput.captureRequesterAccountId);
        const beforeAcquisition = startupRefusal();
        if (beforeAcquisition) {
          await discardUnstarted('policy_revoked');
          return beforeAcquisition;
        }
        let ended = false;
        const endWithSource = () => {
          void service.endRecordingWithSource(recordingId).catch(error => {
            logger.warn('[recording] ending with its source failed', { failureCause: projectActionFailureCauseV1(error, 'recording.capture_stop') });
          });
        };
        // The terminal operation joins acquisition before discarding its handles.
        active.captureStart = Promise.resolve().then(() => adapter.start({
          onEnded: () => { ended = true; if (readRecording(recordingId)?.status === 'recording') endWithSource(); },
          recording, captureSource: startInput.captureSource,
          principalAccountId: startInput.captureRequesterAccountId ?? readActionPrincipalAccountId(context),
        }));
        const adapterStart = await active.captureStart.catch(() => undefined);
        active.captureStart = undefined;
        // Publication is the commit boundary. A change during its notification or await
        // still owes the caller the published handle so it can stop the capture.
        const beforePublication = startupRefusal();
        if (beforePublication) {
          await discardUnstarted('policy_revoked');
          return beforePublication;
        }
        if (!adapterStart) {
          await discardUnstarted('capture_failed');
          return { status: 'unavailable', reason: createUnavailable('browser_recording_capture_failed', 'Browser recording capture failed to start.') };
        }
        if (adapterStart.status === 'unavailable') {
          await discardUnstarted('capture_unavailable');
          return { status: 'unavailable', reason: adapterStart.reason };
        }
        if (ended) {
          await discardUnstarted('session_closed');
          return terminalInProgress();
        }
        const started = parseRecordingSession({ ...recording, status: 'recording' });
        const durationMs = startInput.durationMs;
        if (durationMs !== undefined) {
          const startedCaptureAt = performance.now();
          const onDuration = () => {
            const remainingMs = durationMs - (performance.now() - startedCaptureAt);
            if (remainingMs > 0) {
              // Node's timer delay is a signed 32-bit integer. Longer clips use successive delays.
              active.durationTimer = setTimeout(onDuration, Math.min(Math.ceil(remainingMs), 2_147_483_647));
              return;
            }
            void service.stopRecording({ recordingId, automatic: true }).catch(error => {
              logger.warn('[recording] timed stop failed', {
                failureCause: projectActionFailureCauseV1(error, 'recording.capture_stop'),
              });
            });
          };
          active.durationTimer = setTimeout(onDuration, Math.min(durationMs, 2_147_483_647));
        }
        await putRecording(started, true);
        return { status: 'started', recording: started };
      };
      return control ? await control.drainWhile(start) : await start();
    },

    async stopRecording(stopInput, context) {
      const recording = readRecording(stopInput.recordingId);
      if (!recording || (stopInput.expectedTargetKey !== undefined && input.model.targetKey(recording) !== stopInput.expectedTargetKey)) {
        return {
          status: 'unavailable',
          reason: createUnavailable('browser_recording_missing', 'Browser recording is no longer available.'),
        };
      }
      const terminal = failedStopResults.get(recording.recordingId);
      if (terminal) return terminal;
      const active = activeAdapterByRecordingId.get(recording.recordingId);
      const control = active?.control ?? input.resolveInputControl?.(recording);
      if (recording.status === 'finalized' || recording.status === 'completed') {
        return { status: 'finalized', recording };
      }
      // Close may have already admitted the finalization this Stop is joining.
      if (control?.hasConfidentialityHold()
        || (control?.isClosed() && active?.terminal?.kind !== 'stop')) return confidentialityUnavailable();
      if (recording.status === 'failed' && recording.outcomeReason) {
        return { status: 'failed', recording, reason: recording.outcomeReason };
      }

      if (!isActiveRecordingStatus(recording.status)) {
        return {
          status: 'unavailable',
          reason: createUnavailable(
            'browser_recording_not_active',
            `Recording is ${recording.status} (${recording.outcomeReason}). Start a new recording to capture again.`,
          ),
        };
      }
      if (recording.status === 'starting') {
        // There is no committed clip to finalize. Join the same teardown as Cancel.
        await terminalOutcome(recording, 'user_canceled', now());
        stopInput.onSourceStopped?.();
        return terminalInProgress();
      }
      const adapter = active?.adapter;
      if (!adapter) {
        return {
          status: 'unavailable',
          reason: createUnavailable(
            'browser_recording_capture_adapter_missing',
            'Browser recording capture adapter is unavailable.',
          ),
        };
      }

      const finalize = () => finalizeRecording(recording, adapter, stopInput, control, context);
      // Finalization owns an admitted capture, not a new page observation. Confidential
      // delivery waits for this operation; its stopped prefix remains safe to persist.
      return control ? await control.drainWhile(finalize) : await finalize();
    },

    async cancelRecording(cancelInput) {
      const recording = readRecording(cancelInput.recordingId);
      if (!recording) {
        return {
          status: 'unavailable',
          reason: createUnavailable('browser_recording_missing', 'Browser recording is no longer available.'),
        };
      }
      if ((recording.status === 'finalized' || recording.status === 'completed')
        && (recording.mediaRef || sessionsById.get(recording.recordingId)?.capture)) {
        if (!isStoredMediaDiscardReason(cancelInput.reason)) {
          return {
            status: 'unavailable',
            reason: createUnavailable('browser_recording_not_active', 'Browser recording is no longer active.'),
          };
        }
        return await discardFinalizedStoredMedia(recording, cancelInput.reason, now());
      }
      if (!isActiveRecordingStatus(recording.status)) {
        return {
          status: 'unavailable',
          reason: createUnavailable('browser_recording_not_active', 'Browser recording is no longer active.'),
        };
      }
      const control = activeAdapterByRecordingId.get(recording.recordingId)?.control;
      const cancel = () => terminalOutcome(recording, cancelInput.reason, now());
      // An unpublished capture has no content result to suppress. Its retirement
      // must join the acquisition even after the input target is held or closed.
      if (recording.status === 'starting' || !control || control.isClosed()) return await cancel();
      if (control.getObservationFailure('agent')) return confidentialityUnavailable();
      try {
        return await control.drainWhile(cancel);
      } catch (error) {
        // A confidential hold must still see the failed producer drain through active.terminal.
        if (control.hasConfidentialityHold()) return confidentialityUnavailable();
        throw error;
      }
    },

    async endRecordingWithSource(recordingId) {
      const recording = readRecording(recordingId);
      const active = activeAdapterByRecordingId.get(recordingId);
      if (!recording || !active) return;
      if (recording.status === 'starting') {
        await service.cancelRecording({ recordingId, reason: 'session_closed' });
        return;
      }
      const finalize = () => finalizeRecording(recording, active.adapter, { sourceEnded: true }, active.control);
      await (active.control ? active.control.drainWhile(finalize) : finalize());
    },

    async cleanupExpiredRecordings(cleanupInput) {
      const discardedRecordingIds: string[] = [];
      const failedRecordingIds: string[] = [];
      for (const recordingId of [...sessionOrder]) {
        const recording = readRecording(recordingId);
        if (recording && cleanupInput.target && input.model.targetKey(recording) !== input.model.targetKey(cleanupInput.target)) continue;
        if (!recording || recording.expiresAtMs === undefined || recording.expiresAtMs > cleanupInput.nowMs) continue;
        if (recording.status !== 'completed' && recording.status !== 'finalized') continue;
        if (cleanupInput.includeRecording && !cleanupInput.includeRecording(recording)) continue;
        try {
          await discardStoredRecording(recording, 'retention_limit', cleanupInput.beforeEffect);
        } catch {
          failedRecordingIds.push(recordingId);
          continue;
        }
        const discarded = parseRecordingSession({
          ...recording,
          status: 'discarded',
          outcomeReason: 'retention_limit',
          stoppedAtMs: recording.stoppedAtMs ?? cleanupInput.nowMs,
          mediaRef: undefined,
        });
        await putRecording(discarded, false);
        discardedRecordingIds.push(recordingId);
      }
      return { discardedRecordingIds, failedRecordingIds };
    },

    getActiveRecordingForView(query) {
      const recordingId = activeRecordingIdByView.get(input.model.targetKey(query));
      return recordingId === undefined ? null : readRecording(recordingId);
    },
    getRecordingStatus(recordingId) {
      return readRecording(recordingId);
    },

    readCaptureRequesterAccountId,
    readRetainedCaptureForRequester,

    listRetainedCapturesForRequester(requesterAccountId) {
      return sessionOrder.flatMap(recordingId => readRetainedCaptureForRequester(recordingId, requesterAccountId)?.recording ?? []);
    },

    listRecordingsForView(viewInput) {
      const viewKey = input.model.targetKey(viewInput);
      return sessionOrder
        .map((recordingId) => readRecording(recordingId))
        .filter((recording): recording is R => recording != null && input.model.targetKey(recording) === viewKey);
    },

    getStorageRecording(recordingId) {
      return projectStorageRecording(readRecording(recordingId));
    },

    listStorageRecordings() {
      return [...sessionsById.values()].flatMap(({ recording }): BrowserRecordingStorageRecord[] => {
        const storage = projectStorageRecording(recording);
        return storage ? [storage] : [];
      });
    },

    subscribeStorageChanges(listener) {
      storageChangeListeners.add(listener);
      return () => { storageChangeListeners.delete(listener); };
    },
  };
  return service;
}
