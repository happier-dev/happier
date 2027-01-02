import { WORKFLOW_STEP_STOPPED_WITH_DAEMON } from './stepExecution';
import type { WorkflowRunReviewEntry } from '@/notifications/activity/dispatchWorkflowRunUpdateNotification';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { readWorkflowActionOutputSchemaV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { readWorkflowActionOutputRefusalV1 } from '@happier-dev/protocol/workflows/workflowActionOutputRefusalV1';
import { WORKFLOW_BROWSER_CHECK_NOT_MET } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { readAdmittedReviewWorkflowDocumentV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { WORKFLOW_STEP_STOPPED_BY_PERSON, classifyWorkflowReviewEntryV1, applyWorkflowInvocationFactV1, isTerminalWorkflowInvocationLifecycleV1, WorkflowInvocationFactResultV1Reader, WorkflowRunInvocationIndexV1Reader, WorkflowRunSummaryV1Reader, WORKFLOW_SESSION_QUOTA_WAIT_REASON } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createWorkflowRunRevisionHistoryV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { resolveWorkflowRunAdmittedLeafV1, type WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, openWorkflowProgressSnapshotV1, openWorkflowRunRevisionRangeV1, openWorkflowRunSealedTeamIdV1, parseWorkflowStoredContentEnvelopeV1, prepareWorkflowDestinationPublicationV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema, type WorkflowRunRecipientCensusResponseV1 } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1, type WorkflowRunAccountEncryptionV1, type WorkflowRunReadEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import type { WorkflowRunEncryptionV1, JsonValue, WorkflowAcceptedSnapshotV1, WorkflowInvocationLifecycleV1, WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1, WorkflowRunSummaryV1, WorkflowUsageV1, WorkflowMaterializedLeafV1 } from '@happier-dev/protocol';

import { getRandomBytes } from '@/api/encryption';
import type { WorkflowRunStorageOperation } from './workflowRunStorageClient';
import { isWorkflowJsonObject } from './input';
import { DurableWorkflowCoordinatorStore, projectWorkflowRuntimeIssueFact } from './production';
import { logger } from '@/ui/logger';
import { readWorkflowStepResult, readWorkflowTestStepCheckFailureV1, storeWorkflowStepResult, workflowBlockResultValuePath } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { decodeWorkflowStepResultObservation, projectWorkflowRefusedToolNotice, readWorkflowProjectSetupConsentHold, readWorkflowSessionReplyFailureCode, resolveWorkflowObservationDeadline, workflowSessionQuotaWaitFact, workflowPersonStoppedStepOutcome, type WorkflowDetachedExecutionRunObservation } from './stepExecution';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { readActionErrorCodeV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { WorkflowCoordinatorInvocation } from './coordinator';
import type { ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { DiscussionInviteInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveWorkflowAcceptedStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { WorkflowDiscussionPublicationUnavailable } from './workflowDiscussionPublication';
import type { PrepareWorkflowStepReport } from './workflowStepReports';
import { hasRetainedWorkflowActionOperation, LOST_ACTION_OPERATION_CODE } from './actionOperationObservation';
import { resolveWorkflowSessionLaunch } from './sessionStepLaunch';
import { WORKFLOW_RECOVERABLE_INVOCATION_LIFECYCLES_V1 as RECOVERABLE_INVOCATION_LIFECYCLES } from '@happier-dev/protocol/workflows';
import { WORKFLOW_INVOCATION_LIFECYCLES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowReviewEndOutcome, settleWorkflowReviewRound, type WorkflowReviewSettlementFailure } from './reviewRoundSettlement';
import { buildWorkflowActionContext } from './workflowActionContext';
import { canRetainTextlessWorkflowReviewEvidence, materializeAuthorizedWorkflowSessionReview, needsWorkflowSessionResultMaterialization, projectWorkflowSessionReviewResult,
  readWorkflowSessionReviewFailure, readWorkflowSessionReviewStep } from './reviewSessionStep';
import { createWorkflowPaidWorkSettlement, readAutomaticPaidWorkOrigin, workflowMayHaveRetainedPaidWork,
  WORKFLOW_PAID_WORK_RETAINED_LIFECYCLES } from './paidWorkAction';

type WorkflowReviewSettlementContext = Pick<Parameters<typeof settleWorkflowReviewRound>[0],
  'resolveReviewServices' | 'requesterWorkAttributionV1'>;

type WorkflowSessionReviewRecoveryContext = WorkflowReviewSettlementContext & Readonly<{
  sessionReview?: Omit<Parameters<typeof materializeAuthorizedWorkflowSessionReview>[2], 'resolveReviewServices'>;
}>;

function hasActiveWorkflowRunCustody(run: WorkflowRunSummaryV1): boolean {
  return !isTerminalAutomationRunStateV3(run.state) && run.workflowCustodyState === 'pending';
}

type Storage = Readonly<{
  execute: (operation: WorkflowRunStorageOperation, options?: Readonly<{
    signal?: AbortSignal;
    onTransportIssued?: () => void;
  }>) => Promise<unknown>;
}>;
type OwnsPreparedWorkflowStop = (recordId: string, parentAttempt: number | undefined) => boolean;
const workflowStopWriteSuppressed = Symbol('workflowStopWriteSuppressed');

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function openMode(encryption: WorkflowRunEncryptionV1) {
  return encryption.runCrypto;
}

type RecoveryCandidate = Readonly<{ run: WorkflowRunSummaryV1; parentAttempt: number }>;
type RecoveredInvocationPublisher = (input: Readonly<{
  run: WorkflowRunSummaryV1; accepted: WorkflowAcceptedSnapshotV1;
  invocation: WorkflowCoordinatorInvocation; encryption: WorkflowRunEncryptionV1; signal?: AbortSignal;
  retryFailedPublications?: boolean;
}>) => Promise<void>;
type TerminalRunCleanup = (input: Readonly<{
  run: WorkflowRunSummaryV1; accepted: WorkflowAcceptedSnapshotV1;
  readInvocations: () => Promise<readonly WorkflowCoordinatorInvocation[]>;
  signal?: AbortSignal;
}>) => Promise<void>;

export type WorkflowInvocationRecoveryObservation = (
  | Readonly<{ kind: 'unresolved'; code?: string; failureCause?: ActionFailureCauseV1; waitForCompletion?: WaitForWorkflowInvocationRecoveryCompletion;
    setupConsentOutput?: Readonly<{ operation: ActionOperationSnapshotV1 }>; sessionQuotaWait?: SessionRuntimeIssueV1;
    sessionInputAcceptance?: Readonly<{ acceptedAtMs: number; timeoutMs: number }>;
    workingDeadline?: NonNullable<WorkflowProgressEnvelopeV1['observationDeadline']> }>
  /** `resultHeld`: the approved Action ran and its private result stayed with the person. */
  | (Readonly<{ kind: 'completed'; result: JsonValue; reportSettled?: true; resultHeld?: true; observedSessionInputLocalId?: string; consumedWorkflowImageCount?: number; usage?: WorkflowUsageV1 }>
    & Pick<Extract<WorkflowDetachedExecutionRunObservation, { kind: 'completed' }>, 'refusalNotice'>)
  | Readonly<{ kind: 'skipped'; code?: string; result?: JsonValue; usage?: WorkflowUsageV1 }>
  | Readonly<{ kind: 'needs_attention'; code: string; message?: string; failureCause?: ActionFailureCauseV1; runtimeIssueV1?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['runtimeIssueV1']; usage?: WorkflowUsageV1 }>
  | Readonly<{ kind: 'failed'; code: string; result?: JsonValue; message?: string; partialText?: string; firstAssistantText?: string; observedSessionInputLocalId?: string; reasonDetails?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['details']; failureCause?: ActionFailureCauseV1; runtimeIssueV1?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['runtimeIssueV1']; usage?: WorkflowUsageV1 }>
  | Readonly<{ kind: 'cancelled'; code?: string; result?: JsonValue; message?: string; failureCause?: ActionFailureCauseV1; usage?: WorkflowUsageV1 }>
  /** `unrequested`: nobody stopped it, but its own computer proves that nothing of it can still work. */
  | Readonly<{ kind: 'stopped'; code: string; unrequested?: true }>
  | Readonly<{ kind: 'outcome_uncertain'; code: string; result?: JsonValue; failureCause?: ActionFailureCauseV1; usage?: WorkflowUsageV1;
      uncertainPriorEffects?: WorkflowProgressEnvelopeV1['uncertainPriorEffects'] }>
) & Readonly<{ execution?: WorkflowProgressEnvelopeV1['execution']; replyOutcome?: WorkflowProgressEnvelopeV1['replyOutcome'] }>;

type RecoverySessionInputProgress = Readonly<{
  onQuotaWait?: (issue: SessionRuntimeIssueV1) => Promise<void>;
  onInputMaterialized?: (acceptedAtMs: number) => Promise<number | void>;
  onWorkingDeadline?: (deadline: NonNullable<WorkflowProgressEnvelopeV1['observationDeadline']>) => Promise<void>;
}>;
type WaitForWorkflowInvocationRecoveryCompletion = (sessionInput?: RecoverySessionInputProgress)
  => Promise<WorkflowInvocationRecoveryObservation | void>;
type WaitForWorkflowReportCompletion = () => Promise<Extract<WorkflowInvocationRecoveryObservation, { kind: 'completed' }>>;
type CompletedRecoveryObservation = Readonly<{
  index: WorkflowRunInvocationIndexV1;
  observed: Exclude<WorkflowInvocationRecoveryObservation, { kind: 'unresolved' }>;
}>;

type ReconciledInvocationTransition = Readonly<{
  id: string;
  expectedLifecycle: WorkflowInvocationLifecycleV1;
  lifecycle: WorkflowInvocationLifecycleV1;
  expectedContentRevision?: string;
  observationDeadline?: WorkflowProgressEnvelopeV1['observationDeadline'];
}>;

type ReconciledInvocationCustody = Readonly<{
  invocationTransitions: readonly ReconciledInvocationTransition[];
  cancellationRequested: boolean;
  publicationFailed: boolean;
  prefetchedRunBody?: Readonly<Record<string, unknown>>;
}>;

type OpenedInvocationRow = Readonly<{
  index: WorkflowRunInvocationIndexV1;
  progress: WorkflowProgressEnvelopeV1;
  contentEnvelope: string;
}>;
type ResolvedFrozenLeaf = Awaited<ReturnType<typeof resolveWorkflowRunAdmittedLeafV1>>;
type LoadedProjectionStore = Readonly<{
  store: DurableWorkflowCoordinatorStore;
  accepted: WorkflowAcceptedSnapshotV1;
  run: WorkflowRunSummaryV1;
  root: OpenedInvocationRow;
  body: Readonly<Record<string, unknown>>;
}>;
type PreResolvedLeaf = Readonly<{ ok: true; value: ResolvedFrozenLeaf } | { ok: false }>;
type CommitObservationOptions = Readonly<{
  deferRootRefresh?: boolean;
  preResolvedLeaf?: PreResolvedLeaf;
  onReportPending?: (wait: WaitForWorkflowReportCompletion) => void;
}>;

/** Named because the compiler cannot write the inferred type into the declaration file. */
type WorkflowInvocationRecoveryFactWriter = Readonly<{
  openInvocationRow(index: WorkflowRunInvocationIndexV1, contentEnvelope: unknown, destinationEnvelopes?: unknown): OpenedInvocationRow | undefined;
  readInvocation(recordId: string, options?: Readonly<{ fresh?: boolean }>): Promise<OpenedInvocationRow | undefined>;
  readAcceptedSnapshot(): Promise<WorkflowAcceptedSnapshotV1 | undefined>;
  resolveFrozenLeaf(invocation: OpenedInvocationRow): Promise<ResolvedFrozenLeaf>;
  actionContractFromResolved(invocation: OpenedInvocationRow, resolved: ResolvedFrozenLeaf): Promise<WorkflowMaterializedLeafV1['actionContract']>;
  resolveFrozenActionContract(invocation: OpenedInvocationRow): Promise<WorkflowMaterializedLeafV1['actionContract']>;
  commitFact(index: WorkflowRunInvocationIndexV1, lifecycle: WorkflowInvocationLifecycleV1, contentEnvelope: string,
    resolution?: 'observed_terminal_execution'): Promise<WorkflowRunInvocationIndexV1 | null>;
  commitObservation(invocation: OpenedInvocationRow, observed: WorkflowInvocationRecoveryObservation,
    options?: CommitObservationOptions): Promise<ReconciledInvocationTransition | null>;
  loadProjectionStore(includeTerminalRoot?: boolean, options?: Readonly<{ fresh?: boolean }>): Promise<LoadedProjectionStore | undefined>;
  refreshRootStepProgress(options?: Readonly<{ fresh?: boolean }>): Promise<LoadedProjectionStore | undefined>;
  publishSettledInvocations(reused?: LoadedProjectionStore): Promise<WorkflowDiscussionPublicationUnavailable | undefined>;
  failRootPublication(failure: WorkflowDiscussionPublicationUnavailable, reused?: LoadedProjectionStore): Promise<ReconciledInvocationTransition | undefined>;
  getCachedRunBody(): Readonly<Record<string, unknown>> | undefined;
  getCachedRootRow(): OpenedInvocationRow | undefined;
}>;

function parseRunPage(value: unknown): Readonly<{ candidates: readonly RecoveryCandidate[]; nextCursor?: string }> {
  const body = record(value);
  if (!body || !Array.isArray(body.candidates)) throw new Error('workflow_recovery_response_invalid');
  const candidates = body.candidates.map((raw) => {
    const candidate = record(raw);
    if (!candidate || !Number.isSafeInteger(candidate.parentAttempt) || Number(candidate.parentAttempt) < 0) {
      throw new Error('workflow_recovery_response_invalid');
    }
    return { run: WorkflowRunSummaryV1Reader.parse(candidate.run), parentAttempt: Number(candidate.parentAttempt) };
  });
  return { candidates, ...(typeof body.nextCursor === 'string' ? { nextCursor: body.nextCursor } : {}) };
}

export function createWorkflowInvocationRecoveryFactWriter(params: Readonly<{
  accountId: string;
  run: WorkflowRunSummaryV1;
  encryption: WorkflowRunEncryptionV1;
  storage: Storage;
  signal?: AbortSignal;
  /** Reservation admission cannot use the terminal facts needed by recovery. */
  requireActiveCustody?: boolean;
  /** Already-fetched `get` response for this Run to avoid a duplicate `get` RTT. */
  initialRunBody?: Readonly<Record<string, unknown>> | null;
  onReviewEntered?: (entry: WorkflowRunReviewEntry) => Promise<void>;
  onInvocationSettled?: RecoveredInvocationPublisher;
  prepareStepReport?: PrepareWorkflowStepReport;
  retryFailedPublications?: boolean;
  ownsPreparedWorkflowStop?: OwnsPreparedWorkflowStop;
} & WorkflowSessionReviewRecoveryContext & (
  | Readonly<{ parentAttempt: number; expectedRevision?: never }>
  | Readonly<{ expectedRevision: number; parentAttempt?: number }>
)>): WorkflowInvocationRecoveryFactWriter {
  const openInvocationRow = (
    index: WorkflowRunInvocationIndexV1,
    contentEnvelope: unknown,
    destinationEnvelopes?: unknown,
  ) => {
    const envelope = parseWorkflowStoredContentEnvelopeV1(contentEnvelope);
    if (index.runId !== params.run.id || typeof contentEnvelope !== 'string' || !envelope) return undefined;
    const opened = openWorkflowProgressSnapshotV1({
      destinationEnvelopes,
      ...openMode(params.encryption),
      binding: { v: 1, purpose: 'invocation_progress', accountId: params.accountId, runId: params.run.id,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      envelope,
    });
    return opened.kind === 'available' ? { index, progress: opened.content, contentEnvelope } : undefined;
  };
  const invocationCache = new Map<string, Promise<OpenedInvocationRow | undefined>>();
  const readInvocation = async (recordId: string, options?: Readonly<{ fresh?: boolean }>): Promise<OpenedInvocationRow | undefined> => {
    if (!options?.fresh) {
      const cached = invocationCache.get(recordId);
      if (cached) return await cached;
    } else {
      invocationCache.delete(recordId);
    }
    const fetchPromise = (async (): Promise<OpenedInvocationRow | undefined> => {
      const detailBody = record(await params.storage.execute({
        operation: 'invocations.get', runId: params.run.id, invocationId: recordId,
      }, params.signal ? { signal: params.signal } : {}));
      const invocation = record(detailBody?.invocation);
      const index = WorkflowRunInvocationIndexV1Reader.safeParse(invocation?.index);
      if (!index.success || index.data.id !== recordId) return undefined;
      return openInvocationRow(index.data, invocation?.contentEnvelope, invocation?.destinationEnvelopes);
    })();
    invocationCache.set(recordId, fetchPromise);
    try {
      const result = await fetchPromise;
      if (result === undefined) invocationCache.delete(recordId);
      return result;
    } catch (error) {
      invocationCache.delete(recordId);
      throw error;
    }
  };
  let expectedRevision = params.expectedRevision;
  let latestRunBody: Readonly<Record<string, unknown>> | undefined = params.initialRunBody ?? undefined;
  let rootTerminalObserved = false;
  let cachedRootRow: OpenedInvocationRow | undefined;
  const readRunBody = async (options?: Readonly<{ fresh?: boolean }>): Promise<Readonly<Record<string, unknown>> | undefined> => {
    if (!options?.fresh && latestRunBody !== undefined) return latestRunBody;
    const fetched = record(await params.storage.execute({ operation: 'get', runId: params.run.id },
      params.signal ? { signal: params.signal } : {}));
    if (fetched) latestRunBody = fetched;
    return fetched ?? undefined;
  };
  const openCheckpoint = (body: Readonly<Record<string, unknown>> | undefined) => {
    if (typeof body?.checkpointEnvelope !== 'string') return;
    const opened = openWorkflowCheckpointStoredEnvelopeV1({ ...openMode(params.encryption),
      binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: params.run.id },
      envelope: parseWorkflowStoredContentEnvelopeV1(body.checkpointEnvelope) });
    return opened.kind === 'available' ? opened.content : undefined;
  };
  let acceptedSnapshot: Promise<{ snapshot: WorkflowAcceptedSnapshotV1; checkpoint: ReturnType<typeof openCheckpoint> } | undefined> | undefined;
  const readAcceptedRun = async () => {
    acceptedSnapshot ??= (async () => {
      const body = await readRunBody();
      if (params.requireActiveCustody) {
        const run = WorkflowRunSummaryV1Reader.safeParse(body?.run);
        if (!run.success || run.data.id !== params.run.id || !hasActiveWorkflowRunCustody(run.data)) return undefined;
      }
      const envelope = parseWorkflowStoredContentEnvelopeV1(body?.acceptedEnvelope);
      if (!envelope) return undefined;
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...openMode(params.encryption),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: params.accountId, runId: params.run.id }, envelope });
      return opened.kind === 'available'
        ? { snapshot: opened.content, checkpoint: openCheckpoint(body) } : undefined;
    })();
    return await acceptedSnapshot;
  };
  const readAcceptedSnapshot = async () => (await readAcceptedRun())?.snapshot;
  const loadProjectionStore = async (includeTerminalRoot = false, options?: Readonly<{ fresh?: boolean }>) => {
    if (!includeTerminalRoot && rootTerminalObserved && !options?.fresh) return;
    const accepted = await readAcceptedSnapshot();
    if (!accepted) return;
    const body = await readRunBody({ fresh: options?.fresh });
    const checkpoint = openCheckpoint(body);
    if (!checkpoint || !body) return;
    const root = await readInvocation(checkpoint.rootRecordId, { fresh: options?.fresh });
    if (!root || root.progress.blockKind !== 'root') return;
    cachedRootRow = root;
    if (isTerminalWorkflowInvocationLifecycleV1(root.index.lifecycle)) {
      rootTerminalObserved = true;
      if (!includeTerminalRoot) return;
    }
    const currentRun = WorkflowRunSummaryV1Reader.parse(body.run);
    // Reuse the executing owner's stored invocation projection and publisher;
    // reattach never acquires a coordinator claim or changes root lifecycle.
    const store = await DurableWorkflowCoordinatorStore.load({ accountId: params.accountId, runId: params.run.id,
      parentAttempt: params.parentAttempt ?? 0,
      ...(currentRun.state === 'interrupted' ? { projectionExpectedRevision: currentRun.revision } : {}),
      revision: currentRun.revision,
      encryption: params.encryption, rootRecordId: checkpoint.rootRecordId, checkpoint, definitionRevisions: revisions,
      openedRoot: { index: root.index, progress: root.progress },
      authoredDefinition: accepted.authoredDefinition,
      definition: accepted.definition,
      frozenChildren: accepted.frozenChildren,
      destinations: root.progress.stepProgress?.destinations,
      storage: { execute: async (operation, options) => await params.storage.execute(operation,
        { ...options, ...(params.signal ? { signal: params.signal } : {}) }) },
    });
    return { store, accepted, run: currentRun, root, body };
  };
  const refreshRootStepProgress = async (options?: Readonly<{ fresh?: boolean }>): Promise<LoadedProjectionStore | undefined> => {
    const loaded = await loadProjectionStore(false, options);
    // A resumed Run's new claim owns its projection. The old recovery
    // store can still supply the committed invocation to result delivery.
    if (loaded && (params.expectedRevision === undefined || loaded.run.state === 'interrupted')) {
      await loaded.store.refreshStepProgress();
      invocationCache.delete(loaded.root.index.id);
    }
    return loaded;
  };
  const publishSettledInvocations = async (reused?: LoadedProjectionStore) => {
    if ((await readAcceptedSnapshot())?.resultDelivery?.kind !== 'originating_discussion') return;
    const loaded = reused ?? await loadProjectionStore(true);
    if (!loaded) throw new Error('workflow_invocation_content_unavailable');
    const terminal = await loaded.store.listByLifecycle({ runId: params.run.id, lifecycles: ['completed', 'failed', 'cancelled'] });
    let terminalFailure: WorkflowDiscussionPublicationUnavailable | undefined;
    for (const invocation of terminal) {
      if (invocation.blockKind !== 'step' && invocation.blockKind !== 'action') continue;
      params.signal?.throwIfAborted();
      try {
        if (!params.onInvocationSettled) throw new WorkflowDiscussionPublicationUnavailable('workflow_discussion_publisher_unavailable');
        await params.onInvocationSettled({ run: loaded.run, accepted: loaded.accepted, invocation,
          encryption: params.encryption, ...(params.retryFailedPublications ? { retryFailedPublications: true } : {}),
          ...(params.signal ? { signal: params.signal } : {}) });
      } catch (error) {
        params.signal?.throwIfAborted();
        // A thrown append may have committed. Classify only at this recovery
        // boundary so another Run can recover without changing live execution.
        if (!(error instanceof WorkflowDiscussionPublicationUnavailable)) throw new WorkflowDiscussionPublicationUnavailable();
        if (error.terminal && loaded.run.state === 'interrupted') {
          terminalFailure ??= error;
          continue;
        }
        if (!error.terminal
          || !isTerminalAutomationRunStateV3(loaded.run.state) && loaded.store.rootIndex?.lifecycle !== 'cancelled') throw error;
        // Terminal refusal ends only publication custody, never the accepted
        // result or execution fact. Unknown/lost acknowledgements still throw.
        logger.warn('[workflowRecovery] Terminal Discussion publication refused; retiring publication custody', {
          runId: params.run.id, invocationId: invocation.recordId, errorCode: error.code,
        });
      }
    }
    return terminalFailure;
  };
  const failRootPublication = async (failure: WorkflowDiscussionPublicationUnavailable, reused?: LoadedProjectionStore): Promise<ReconciledInvocationTransition | undefined> => {
    const loaded = reused ?? await loadProjectionStore(true);
    const rootId = loaded?.store.rootIndex?.id;
    if (!loaded || !rootId || loaded.run.state !== 'interrupted') return;
    // Review holds are intentionally absent from the native recovery index.
    if ((await loaded.store.listByLifecycle({ runId: params.run.id, lifecycles: ['waiting_for_review'] })).length > 0) return;
    const root = await loaded.store.readByLogicalInvocation(rootId);
    if (!root || root.lifecycle !== 'needs_attention' && !(root.lifecycle === 'failed' && root.reason === failure.code)) return;
    const settled = root.lifecycle === 'failed' ? root : await loaded.store.commitFact({ key: root.key,
      lifecycle: 'failed', reason: failure.code,
      reasonMessage: 'The accepted result is saved, but its Discussion return was refused. The native execution result is unchanged.' });
    invocationCache.delete(rootId);
    return { id: settled.recordId, expectedLifecycle: 'failed', lifecycle: 'failed',
      ...(settled.contentRevision ? { expectedContentRevision: settled.contentRevision } : {}) };
  };
  const revisions = createWorkflowRunRevisionHistoryV1(async range => {
    const response = record(await params.storage.execute({ operation: 'run-revisions.read', runId: params.run.id, selector: range },
      params.signal ? { signal: params.signal } : {}));
    const opened = openWorkflowRunRevisionRangeV1({ ...openMode(params.encryption),
      accountId: params.accountId, runId: params.run.id, range, revisionRecords: response?.revisionRecords });
    return opened.kind === 'available' ? opened.contents : undefined;
  });
  const resolveFrozenLeaf = async (invocation: OpenedInvocationRow) => {
    const accepted = await readAcceptedRun();
    if (!accepted || !await revisions.loadThrough(Number(accepted.checkpoint?.definitionRevision ?? 0))) return;
    return await resolveWorkflowRunAdmittedLeafV1({ ...accepted.snapshot, invocation, readInvocation, revisions,
      rootSequenceCursor: accepted.checkpoint?.frontier.sequenceCursor,
      ...(params.requireActiveCustody ? { isAncestryCurrent: (row: WorkflowInvocationBindingRowV1) =>
        row.index.lifecycle !== 'cancel_requested' && !isTerminalWorkflowInvocationLifecycleV1(row.index.lifecycle) } : {}),
      keyOfInvocation: row => row.index.id });
  };
  const actionContractFromResolved = async (
    invocation: OpenedInvocationRow,
    resolved: ResolvedFrozenLeaf,
  ) => {
    if (resolved?.leaf.kind !== 'action' || invocation.progress.execution?.kind !== 'action'
      || resolved.leaf.actionId !== invocation.progress.execution.actionId
      || resolved.materializedLeaf?.actionId !== resolved.leaf.actionId) return undefined;
    return resolved.materializedLeaf.actionContract;
  };
  const resolveFrozenActionContract = async (invocation: OpenedInvocationRow) => {
    const resolved = await resolveFrozenLeaf(invocation);
    return await actionContractFromResolved(invocation, resolved);
  };
  const adaptCompletion = async (
    invocation: OpenedInvocationRow,
    observation: Extract<WorkflowInvocationRecoveryObservation, { kind: 'completed' | 'failed' }>,
    preResolved?: PreResolvedLeaf,
  ): Promise<Exclude<WorkflowInvocationRecoveryObservation, { kind: 'stopped' }>> => {
    let resolved: ResolvedFrozenLeaf;
    if (preResolved !== undefined) {
      if (!preResolved.ok) return { kind: 'unresolved', code: 'workflow_invocation_binding_unavailable' };
      resolved = preResolved.value;
    } else {
      try {
        resolved = await resolveFrozenLeaf(invocation);
      } catch {
        return { kind: 'unresolved', code: 'workflow_invocation_binding_unavailable' };
      }
    }
    const step = resolved?.leaf;
    if (!resolved || !step || (step.kind !== 'step' && step.kind !== 'action')) return { kind: 'unresolved', code: 'workflow_invocation_binding_unavailable' };
    const execution = observation.execution ?? invocation.progress.execution;
    if (step.kind === 'action') {
      if (observation.kind === 'failed') return observation;
      const consent = readWorkflowProjectSetupConsentHold(step.actionId, observation.result);
      if (consent) return { kind: 'unresolved', code: consent.code };
      const contract = await actionContractFromResolved(invocation, resolved);
      const schema = readWorkflowActionOutputSchemaV1(contract);
      if (!isWorkflowJsonObject(schema)) {
        return { kind: 'unresolved', code: 'workflow_invocation_binding_unavailable' };
      }
      if (observation.resultHeld) return observation;
      const value = step.pauseForReview && invocation.progress.review?.resultSource?.kind === 'published'
        && invocation.progress.result !== undefined ? invocation.progress.result : observation.result;
      const validated = validateExecutionRunProfileResult(value, { kind: 'json', schema });
      if (!validated.ok) return { kind: 'failed', code: 'schema_mismatch' };
      if (step.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 && resolved.effectivePurpose === 'test') {
        const refusal = readWorkflowActionOutputRefusalV1(step.actionId, validated.value,
          execution?.kind === 'action' ? execution.input : undefined, resolved.effectivePurpose);
        if (refusal?.code === WORKFLOW_BROWSER_CHECK_NOT_MET) {
          return { ...observation, kind: 'failed', code: refusal.code, result: validated.value };
        }
      }
      return { ...observation, result: validated.value };
    }
    const published = step.pauseForReview && invocation.progress.review?.resultSource?.kind === 'published'
      ? invocation.progress.result : undefined;
    let value = published !== undefined
      ? { encoding: 'typed' as const, value: readWorkflowStepResult(step, published).value }
      : observation.kind === 'failed' ? null
      : execution?.kind === 'session' || execution?.kind === 'session_ready'
      ? typeof observation.result === 'string' ? { encoding: 'raw_text' as const, value: observation.result } : null
      : execution?.kind === 'detached_run' ? { encoding: 'typed' as const, value: observation.result } : null;
    const authored = invocation.progress.input;
    const input = { values: isWorkflowJsonObject(authored) && Array.isArray(authored.input) ? authored.input : [] };
    const isSessionReview = published === undefined && execution?.kind === 'session' && needsWorkflowSessionResultMaterialization(step.id, input);
    if (observation.kind === 'failed' && !isSessionReview) return observation;
    if (isSessionReview) {
      const firstText = observation.kind === 'failed' ? observation.firstAssistantText : undefined;
      const textlessFailure = observation.kind === 'failed' && observation.partialText === undefined ? observation : undefined;
      const rawText = observation.kind === 'failed' ? observation.partialText ?? ''
        : typeof observation.result === 'string' ? observation.result : '';
      let materialized: Awaited<ReturnType<typeof materializeAuthorizedWorkflowSessionReview>> | null = null;
      if (!textlessFailure || canRetainTextlessWorkflowReviewEvidence(input)) {
        const accepted = await readAcceptedSnapshot();
        const workspace = invocation.progress.workspace?.descriptor;
        if (params.sessionReview && accepted && workspace) {
          const { id: runId, origin } = params.run;
          const invocationRecordId = invocation.index.id;
          const context = buildWorkflowActionContext({ ...accepted, runId, sourceKey: resolved.sourceKey,
            workspace, invocationRecordId,
            ...(origin.kind === 'automation' && origin.cause ? { automationCause: origin.cause } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
          }, params.requesterWorkAttributionV1);
          params.signal?.throwIfAborted();
          // The reply stays in its Session: while the Review can't be reached, the step stays open for the next recovery.
          const reviewDocument = resolved.sourceKey === '$root' ? readAdmittedReviewWorkflowDocumentV1(accepted) : undefined;
          materialized = await materializeAuthorizedWorkflowSessionReview({
            params: { input, workspace, step, runId, invocationRecordId, invocation: invocation.progress,
              ...(accepted.origin?.originSessionId ? { originSessionId: accepted.origin.originSessionId } : {}) },
            sessionId: execution.sessionId, localInputId: observation.observedSessionInputLocalId ?? execution.localInputId,
            rawText,
            ...(firstText !== undefined ? { firstAssistantText: firstText } : {}),
            ...(observation.kind === 'failed' ? { interruption: { code: observation.code,
              ...(observation.failureCause ? { failureCause: observation.failureCause } : {}),
              ...(observation.runtimeIssueV1 ? { runtimeIssueV1: observation.runtimeIssueV1 } : {}) } } : {}),
          }, context, { ...params.sessionReview, resolveReviewServices: params.resolveReviewServices, reviewDocument }).catch((error: unknown) => {
            params.signal?.throwIfAborted();
            logger.warn('[workflowRecovery] Review evidence unavailable', { runId, error });
            return null;
          });
        } else if (!textlessFailure) {
          return { kind: 'unresolved', code: 'workflow_invocation_binding_unavailable' };
        }
      }
      if (textlessFailure && (!materialized || materialized.kind === 'failed')) materialized = textlessFailure;
      if (!materialized || (materialized.kind === 'failed' && materialized.code === 'review_comment_persistence_unavailable' && !textlessFailure)) {
        return { kind: 'unresolved', code: 'review_comment_persistence_unavailable' };
      }
      const receipt = projectWorkflowSessionReviewResult({ input, ...(params.signal ? { signal: params.signal } : {}) },
        materialized, firstText ?? rawText);
      if (receipt.kind !== 'completed') return receipt;
      value = receipt.result === undefined ? null : { encoding: 'typed', value: receipt.result };
    }
    const decoded = value ? decodeWorkflowStepResultObservation(step, value) : null;
    if (!decoded?.ok) return { kind: 'failed', code: value?.encoding === 'raw_text'
        ? readWorkflowSessionReplyFailureCode(value.value, 'invalid_result_contract') : 'invalid_result_contract', ...(decoded && !decoded.ok ? { message: decoded.reason } : {}),
      ...(observation.usage ? { usage: observation.usage } : {}) };
    const result = storeWorkflowStepResult(step, decoded.value, observation.kind === 'completed' ? observation.consumedWorkflowImageCount : undefined);
    const reviewerFailure = isSessionReview ? readWorkflowSessionReviewFailure(input, decoded.value) : null;
    const common = {
      result,
      ...(observation.usage ? { usage: observation.usage } : {}),
      ...(observation.replyOutcome ? { replyOutcome: observation.replyOutcome } : {}),
      ...(observation.execution ? { execution: observation.execution } : {}),
    };
    if (reviewerFailure) return { ...common, ...reviewerFailure };
    const checkFailure = readWorkflowTestStepCheckFailureV1(resolved.effectivePurpose, step, result);
    if (checkFailure) return { ...common, kind: 'failed', ...checkFailure };
    return observation.kind === 'completed' ? { ...observation, result } : { ...common, kind: 'completed' };
  };
  const commitFact = async (
    index: WorkflowRunInvocationIndexV1,
    lifecycle: WorkflowInvocationLifecycleV1,
    contentEnvelope: string,
    resolution?: 'observed_terminal_execution',
    supersedesDaemonStop = false,
  ): Promise<WorkflowRunInvocationIndexV1 | null> => {
    const checkStop = () => {
      if (!supersedesDaemonStop && params.ownsPreparedWorkflowStop?.(index.id, params.parentAttempt)) {
        throw workflowStopWriteSuppressed;
      }
    };

    try {
      checkStop();
      const result = await params.storage.execute({
        operation: 'invocations.fact',
        runId: params.run.id,
        ...(expectedRevision !== undefined
          ? { expectedRevision, resolution: 'observed_terminal_execution' as const }
          : { parentAttempt: params.parentAttempt }),
        accountCurrentness: params.encryption.witness,
        invocationId: index.id,
        invocationAttempt: index.attempt,
        expectedLifecycle: index.lifecycle,
        expectedContentRevision: index.contentRevision,
        lifecycle,
        contentEnvelope,
        ...(resolution ? { resolution } : {}),
      }, { ...(params.signal ? { signal: params.signal } : {}), onTransportIssued: checkStop });
      const parsed = WorkflowInvocationFactResultV1Reader.safeParse(result);
      invocationCache.delete(index.id);
      if (index.parentRecordId === null && isTerminalWorkflowInvocationLifecycleV1(lifecycle)) {
        rootTerminalObserved = true;
      }
      if (parsed.success) {
        const { parentRevision, frontierCommitted: _frontierCommitted, rootProgressCommitted: _rootProgressCommitted, ...updated } = parsed.data;
        if (expectedRevision !== undefined && parentRevision !== undefined) {
          expectedRevision = Math.max(expectedRevision, parentRevision);
        }
        if (parentRevision !== undefined && latestRunBody) {
          const existingRun = record(latestRunBody.run);
          if (existingRun) {
            latestRunBody = { ...latestRunBody, run: { ...existingRun, revision: parentRevision } };
          }
        }
        return updated;
      }
      return { ...index, lifecycle, contentRevision: (BigInt(index.contentRevision) + 1n).toString() };
    } catch (error) {
      if (error === workflowStopWriteSuppressed) return null;
      const rejoinBody = record(await params.storage.execute({
        operation: 'invocations.get', runId: params.run.id, invocationId: index.id,
      }, params.signal ? { signal: params.signal } : {}));
      const rejoinInvocation = record(rejoinBody?.invocation);
      const rejoinIndex = rejoinInvocation
        ? WorkflowRunInvocationIndexV1Reader.safeParse(rejoinInvocation.index)
        : null;
      return rejoinIndex?.success === true
        && rejoinIndex.data.attempt === index.attempt
        && rejoinIndex.data.lifecycle === lifecycle
        && rejoinInvocation?.contentEnvelope === contentEnvelope
        ? rejoinIndex.data
        : null;
    }
  };
  const commitObservation = async (
    invocation: OpenedInvocationRow,
    observed: WorkflowInvocationRecoveryObservation,
    options?: CommitObservationOptions,
  ): Promise<ReconciledInvocationTransition | null> => {
    const { index: exactIndex, progress } = invocation;
    const currentLifecycle = exactIndex.lifecycle;
    // An unavailable result cannot confirm or replace an outstanding Stop.
    if (currentLifecycle === 'cancel_requested' && observed.kind === 'needs_attention') return null;
    if (params.expectedRevision !== undefined
      && (currentLifecycle === 'completed' || currentLifecycle === 'failed'
        || currentLifecycle === 'cancelled' || currentLifecycle === 'skipped')) return null;
    if (currentLifecycle === 'waiting_for_review' || currentLifecycle === 'superseded') return null;
    const daemonStopped = progress.reason?.code === WORKFLOW_STEP_STOPPED_WITH_DAEMON;
    const personStopped = observed.kind === 'cancelled' && observed.code === WORKFLOW_STEP_STOPPED_BY_PERSON;
    const supersedesDaemonStop = currentLifecycle === 'cancel_requested'
      || observed.kind === 'completed' || personStopped;
    if (!supersedesDaemonStop && (daemonStopped || params.ownsPreparedWorkflowStop?.(exactIndex.id, params.parentAttempt))) return null;
    // This retires custody only. It cannot resolve an interrupted Run's input
    // outcome or make a new attempt eligible from unknown historical effects,
    // except where nothing of the input can still work and nobody can stop it.
    const exactInputExited = observed.kind === 'outcome_uncertain' && observed.uncertainPriorEffects?.activity === 'stopped';
    const exactExitSettlesCancel = exactInputExited && currentLifecycle === 'cancel_requested';
    const stopped = observed.kind === 'stopped' || exactInputExited;
    const unrequestedStop = exactInputExited || (observed.kind === 'stopped' && observed.unrequested);
    if (stopped && !isTerminalAutomationRunStateV3(params.run.state)
      && !(unrequestedStop && params.run.state === 'interrupted')
      && !exactExitSettlesCancel) return null;
    if (unrequestedStop && currentLifecycle === 'needs_attention' && progress.uncertainPriorEffects) return null;
    const prior = progress.previousAttemptRecordId ? await readInvocation(progress.previousAttemptRecordId) : undefined;
    const generation = prior?.progress.review?.decision?.kind === 'generate';
    let resolvedLeafEntry = options?.preResolvedLeaf;
    const authored = progress.input;
    const reviewer = (observed.execution ?? progress.execution)?.kind === 'session'
      && isWorkflowJsonObject(authored) && Array.isArray(authored.input)
      && readWorkflowSessionReviewStep({ values: authored.input });
    if (personStopped && currentLifecycle === 'needs_attention' && progress.reason?.code === WORKFLOW_STEP_STOPPED_BY_PERSON) {
      return { id: exactIndex.id, expectedLifecycle: currentLifecycle, lifecycle: currentLifecycle,
        expectedContentRevision: exactIndex.contentRevision };
    }
    const canAdaptCompletion = observed.kind === 'completed'
      || (observed.kind === 'failed' && (observed.partialText !== undefined || Boolean(reviewer)));
    if (resolvedLeafEntry === undefined && (canAdaptCompletion || generation || personStopped)) {
      try {
        resolvedLeafEntry = { ok: true, value: await resolveFrozenLeaf(invocation) };
      } catch {
        resolvedLeafEntry = { ok: false };
      }
    }
    const step = resolvedLeafEntry?.ok ? resolvedLeafEntry.value?.leaf : undefined;
    const reviewObservation: WorkflowInvocationRecoveryObservation = stopped
      ? { ...observed, kind: 'cancelled' }
      : canAdaptCompletion && !(observed.kind === 'completed' && observed.reportSettled)
        ? await adaptCompletion(invocation, observed, resolvedLeafEntry) : observed;
    const mayEnterReview = !isTerminalAutomationRunStateV3(params.run.state) && currentLifecycle !== 'cancel_requested';
    const checkFailed = reviewObservation.kind === 'failed' && reviewObservation.code === WORKFLOW_BROWSER_CHECK_NOT_MET;
    const reviewRequired = !checkFailed && classifyWorkflowReviewEntryV1({
      mayEnterReview,
      pauseForReview: Boolean(step && 'pauseForReview' in step && step.pauseForReview),
      isGeneration: generation,
      inputCompleted: observed.kind === 'completed',
      observation: reviewObservation,
    }) === 'waiting_for_review';
    const observation: WorkflowInvocationRecoveryObservation = !stopped && personStopped && !reviewRequired
      ? { ...observed, ...workflowPersonStoppedStepOutcome(step?.kind === 'step' ? step : undefined, !mayEnterReview) }
      : reviewObservation;
    const lostActionOperation = observation.kind === 'outcome_uncertain'
      && observation.code === LOST_ACTION_OPERATION_CODE && hasRetainedWorkflowActionOperation(progress);
    const execution = observation.execution ?? progress.execution;
    let observedResult = 'result' in observation ? observation.result : undefined;
    if (params.prepareStepReport && observation.kind === 'completed' && !observation.reportSettled && step?.kind === 'step'
      && execution?.kind === 'session' && progress.review?.resultSource?.kind !== 'published') {
      const accepted = await readAcceptedSnapshot();
      if (!accepted?.testSelection && !(accepted && 'executionSeed' in accepted && accepted.executionSeed)) {
        const report = params.prepareStepReport({
          step, result: observation.result, runId: params.run.id, recordId: exactIndex.id,
          sessionId: execution.sessionId, origin: accepted?.origin, signal: params.signal,
          directory: accepted && mayEnterReview ? progress.workspace?.descriptor?.directory : undefined,
        });
        if ('wait' in report) {
          const wait = async () => {
            const result = await report.wait();
            params.signal?.throwIfAborted();
            return result;
          };
          if (options?.onReportPending) {
            options.onReportPending(async () => ({ ...observation, result: await wait(), reportSettled: true }));
            return null;
          }
          observedResult = await wait();
        } else {
          observedResult = report.result;
        }
      }
    }
    const setupConsent = observation.kind === 'unresolved' && observation.setupConsentOutput
      && progress.execution?.kind === 'action' && !isTerminalAutomationRunStateV3(params.run.state)
      && currentLifecycle !== 'cancel_requested' && currentLifecycle !== 'outcome_uncertain'
      ? readWorkflowProjectSetupConsentHold(progress.execution.actionId, observation.setupConsentOutput) : null;
    if (params.expectedRevision !== undefined && canAdaptCompletion && observation.kind === 'unresolved') {
      throw Object.assign(new Error('workflow_outcome_unresolved'), { code: 'workflow_outcome_unresolved' });
    }
    const quotaWait = observation.kind === 'unresolved' && observation.sessionQuotaWait
      && currentLifecycle === 'running' && !isTerminalAutomationRunStateV3(params.run.state)
      && progress.reason?.code !== WORKFLOW_SESSION_QUOTA_WAIT_REASON
      ? workflowSessionQuotaWaitFact(observation.sessionQuotaWait) : undefined;
    const inputAcceptance = observation.kind === 'unresolved' && observation.sessionInputAcceptance
      && currentLifecycle === 'running' && progress.execution?.kind === 'session' && !isTerminalAutomationRunStateV3(params.run.state)
      ? observation.sessionInputAcceptance : undefined;
    const workingDeadline = observation.kind === 'unresolved' && observation.workingDeadline
      && progress.observationDeadline && !isTerminalAutomationRunStateV3(params.run.state)
      && (currentLifecycle === 'running' || currentLifecycle === 'waiting_for_approval' || currentLifecycle === 'needs_attention')
      ? observation.workingDeadline : undefined;
    const observationDeadline = workingDeadline ?? (inputAcceptance
      ? resolveWorkflowObservationDeadline(progress.observationDeadline, inputAcceptance.timeoutMs, inputAcceptance.acceptedAtMs)
      : undefined);
    if (inputAcceptance && progress.observationDeadline) {
      return { id: exactIndex.id, expectedLifecycle: currentLifecycle, lifecycle: currentLifecycle,
        expectedContentRevision: exactIndex.contentRevision, observationDeadline: progress.observationDeadline };
    }
    // An uncertain fan-out result carries the completion owner's exact loss and settled sibling outputs.
    const lostAwaitedRunResult = observation.kind === 'outcome_uncertain' && observation.result !== undefined
      && execution?.kind === 'action' && Boolean(execution.awaitedRuns?.length);
    if (observation.kind === 'unresolved' && !setupConsent && !quotaWait && !observationDeadline
      || (params.expectedRevision !== undefined && observation.kind === 'outcome_uncertain'
        && !lostActionOperation && !lostAwaitedRunResult)) return null;
    if (currentLifecycle === 'outcome_uncertain' && observation.kind === 'outcome_uncertain'
      && (!lostActionOperation || progress.reason?.code === LOST_ACTION_OPERATION_CODE)) {
      // Another leaf may have kept custody pending after this fact was committed.
      // Only the first exact loss refines the reason; later passes cannot
      // rewrite it or require a success/cancellation that cannot be known.
      return { id: exactIndex.id, expectedLifecycle: currentLifecycle, lifecycle: currentLifecycle,
        expectedContentRevision: exactIndex.contentRevision };
    }
    const resolvingUncertain = currentLifecycle === 'outcome_uncertain';
    const stoppedWithUncertainEffects = stopped || (resolvingUncertain
      && (observation.kind === 'failed' || observation.kind === 'cancelled'));
    const offerRecovery = stoppedWithUncertainEffects && !exactExitSettlesCancel && !isTerminalAutomationRunStateV3(params.run.state);
    const lifecycle: WorkflowInvocationLifecycleV1 = workingDeadline ? currentLifecycle : quotaWait || observationDeadline ? 'running'
      : setupConsent ? 'needs_attention' : reviewRequired ? 'waiting_for_review'
      : offerRecovery || observation.kind === 'unresolved' ? 'needs_attention' : observation.kind;
    const { reason: _stopReason, ...progressWithoutStop } = progress;
    const nextProgress: WorkflowProgressEnvelopeV1 = {
      ...applyWorkflowInvocationFactV1(daemonStopped ? progressWithoutStop : progress, {
        ...quotaWait,
        ...(observed.execution ? { execution: observed.execution } : {}),
        ...(observed.replyOutcome ? { replyOutcome: observed.replyOutcome } : {}),
        ...(observedResult === undefined ? {} : { result: observedResult }),
        ...(observation.kind === 'completed' ? projectWorkflowRefusedToolNotice(observation.refusalNotice) : {}),
        ...(observation.kind === 'completed' && step && workflowBlockResultValuePath(step).length > 0
          && observation.consumedWorkflowImageCount !== undefined
          ? { observedStepImageCount: observation.consumedWorkflowImageCount } : {}),
        ...(observation.kind !== 'unresolved' && observation.usage ? { usage: observation.usage } : {}),
        ...(observation.kind !== 'completed' && observation.code ? { reason: observation.code,
          ...(observation.kind === 'failed' && observation.reasonDetails ? { reasonDetails: observation.reasonDetails } : {}),
          ...('failureCause' in observation && observation.failureCause ? { failureCause: observation.failureCause } : {}),
          ...((observation.kind === 'failed' || observation.kind === 'needs_attention') && observation.runtimeIssueV1
            ? projectWorkflowRuntimeIssueFact(observation.runtimeIssueV1, observation.message)
            : 'message' in observation && observation.message !== undefined
              ? { reasonMessage: observation.message }
              : {}) } : {}),
      }, { previousLifecycle: currentLifecycle, lifecycle, observedAtMs: Date.now() }),
      ...(observationDeadline ? { observationDeadline } : {}),
      // Loss replaces the active reason code, not its retained diagnostic context.
      ...(lostActionOperation ? { reason: { ...progress.reason, code: LOST_ACTION_OPERATION_CODE } } : {}),
      ...(observation.kind === 'completed' && (reviewRequired || generation) && !progress.review?.resultSource
        ? { review: { ...progress.review, resultSource: { kind: 'execution_input' as const } } } : {}),
      ...(stoppedWithUncertainEffects ? { uncertainPriorEffects: { activity: 'stopped' as const } } : {}),
      ...(setupConsent && observation.kind === 'unresolved' && observation.setupConsentOutput && progress.execution?.kind === 'action'
        ? { reason: { code: setupConsent.code }, execution: { ...progress.execution,
          output: normalizeStrictJsonValue(observation.setupConsentOutput) } } : {}),
    };
    const binding = {
      v: 1 as const, purpose: 'invocation_progress' as const, accountId: params.accountId, runId: params.run.id,
      recordId: exactIndex.id, sequence: exactIndex.sequence,
      parentRecordId: exactIndex.parentRecordId, memberOrdinal: exactIndex.memberOrdinal,
      attempt: exactIndex.attempt,
    };
    const sealMode = params.encryption.runCrypto.mode === 'e2ee'
      ? { ...params.encryption.runCrypto, randomBytes: getRandomBytes }
      : params.encryption.runCrypto;
    // A hydrated root already has its separate destination rows. Preserve
    // the same-snapshot digest and do not write those destinations inline.
    const { progress: storedProgress } = progress.destinationSnapshotDigest === undefined
      ? { progress: nextProgress }
      : prepareWorkflowDestinationPublicationV1({ accountId: params.accountId, runId: params.run.id,
          ...sealMode, progress: nextProgress, previous: progress, changedDestinationOrdinals: [] });
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...sealMode,
      binding,
      progress: storedProgress,
    }));
    const updatedIndex = await commitFact(exactIndex, lifecycle, contentEnvelope,
      resolvingUncertain ? 'observed_terminal_execution' : undefined, supersedesDaemonStop).catch((error: unknown) => {
      params.signal?.throwIfAborted();
      if (params.expectedRevision === undefined) throw error;
      throw Object.assign(new Error('workflow_outcome_unresolved'), { code: 'workflow_outcome_unresolved' });
    });
    if (!updatedIndex) {
      const fresh = await readInvocation(exactIndex.id, { fresh: true });
      if (fresh && fresh.index.attempt === exactIndex.attempt && fresh.index.lifecycle === currentLifecycle
        && fresh.index.contentRevision !== exactIndex.contentRevision) return await commitObservation(fresh, observed, options);
      if (params.expectedRevision !== undefined) {
        throw Object.assign(new Error('workflow_outcome_unresolved'), { code: 'workflow_outcome_unresolved' });
      }
      return null;
    }
    if (!options?.deferRootRefresh) await refreshRootStepProgress({ fresh: true });
    if (reviewRequired) await params.onReviewEntered?.({
      runId: params.run.id, review: { invocationId: exactIndex.id, attempt: exactIndex.attempt },
    });
    return { id: exactIndex.id, expectedLifecycle: lifecycle, lifecycle,
      ...(observationDeadline ? { observationDeadline } : {}),
      ...(updatedIndex.lifecycle === lifecycle ? { expectedContentRevision: updatedIndex.contentRevision } : {}) };
  };
  return {
    openInvocationRow, readInvocation, readAcceptedSnapshot, resolveFrozenLeaf, actionContractFromResolved,
    commitFact, commitObservation, resolveFrozenActionContract, loadProjectionStore, refreshRootStepProgress,
    publishSettledInvocations, failRootPublication,
    getCachedRunBody: () => latestRunBody,
    getCachedRootRow: () => cachedRootRow,
  };
}

export type WorkflowDiscussionModelReservationReplay = Readonly<{
  origin: ApprovalExecutionOriginV1;
  input: unknown;
}>;

export type WorkflowDiscussionModelReservationCustody = Readonly<{
  storage: Storage;
  resolveAccountEncryption: (signal?: AbortSignal) => Promise<WorkflowRunReadEncryptionV1 | null>;
}>;

/** Editable approval metadata is only a pointer to the accepted Run's custody. */
export async function isWorkflowDiscussionModelReservationCurrent(params: WorkflowDiscussionModelReservationCustody & Readonly<{
  accountId: string;
  reservation: WorkflowDiscussionModelReservationReplay;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const { origin, input } = params.reservation;
  const caller = origin.caller;
  const marker = caller.kind === 'workflowRun' ? caller.discussionModelReservation : undefined;
  const invite = DiscussionInviteInputV1Schema.safeParse(input);
  if (caller.kind !== 'workflowRun' || !marker || origin.actionId !== 'discussion.invite'
    || !invite.success || invite.data.participant.kind !== 'model'
    || invite.data.discussionId !== marker.discussionId
    || invite.data.participant.participantSlotId !== marker.participantSlotId
    || origin.accountId !== params.accountId || origin.target?.kind !== 'machine') return false;
  const prefix = `workflow:${caller.runId}:`;
  if (!marker.participantSlotId.startsWith(prefix)
    || origin.requestId !== `${marker.participantSlotId}:discussion.invite`) return false;
  const invocationId = marker.participantSlotId.slice(prefix.length);
  if (!invocationId || params.signal?.aborted) return false;
  const options = params.signal ? { signal: params.signal } : {};
  const body = record(await params.storage.execute({ operation: 'get', runId: caller.runId }, options));
  const run = WorkflowRunSummaryV1Reader.safeParse(body?.run);
  if (!run.success || run.data.id !== caller.runId || run.data.ownerAccountId !== params.accountId
    || run.data.machineId !== origin.machineId || run.data.machineId !== origin.target.machineId
    || !hasActiveWorkflowRunCustody(run.data)) return false;
  const parsedCensus = WorkflowRunRecipientCensusResponseV1Schema.safeParse(body?.keyCensus);
  const census = parsedCensus.success
    ? parsedCensus.data
    : WorkflowRunRecipientCensusResponseV1Schema.parse(await params.storage.execute({
      operation: 'run-key.census', runId: caller.runId,
    }, options));
  if (census.runId !== caller.runId || census.ownerAccountId !== params.accountId) return false;
  const encryption = await params.resolveAccountEncryption(params.signal);
  if (!encryption) return false;
  const resolved = await resolveWorkflowRunDataKeyV1({ census, encryption });
  if (resolved.kind !== 'available') return false;
  const reader = createWorkflowInvocationRecoveryFactWriter({ accountId: params.accountId, run: run.data,
    parentAttempt: 0, encryption: resolved.encryption, storage: params.storage, requireActiveCustody: true,
    initialRunBody: body, ...options });
  const accepted = await reader.readAcceptedSnapshot();
  if (!accepted || accepted.machineId !== run.data.machineId || !sameStrictJsonValue(accepted.authorization, caller.authorization)
    || !accepted.origin?.actionRequestAttributionV1
      && !sameStrictJsonValue(accepted.origin?.authenticatedStarterV1 ?? null, caller.authenticatedStarterV1 ?? null)
    || accepted.origin?.discussion?.discussion.discussionId !== marker.discussionId
    || accepted.origin.actionPolicy?.surface !== marker.policySurface) return false;
  const invocation = await reader.readInvocation(invocationId);
  // The coordinator persists invitation correspondence and this hold atomically.
  // Cancellation/settlement/supersession ends the narrower reservation lifetime.
  if (!invocation || invocation.index.lifecycle !== 'waiting_for_approval'
    || invocation.progress.blockKind !== 'step' || invocation.progress.execution?.kind !== 'action'
    || invocation.progress.execution.actionId !== 'discussion.invite'
    || invocation.progress.execution.localInputId !== marker.participantSlotId
    || invocation.progress.execution.actionRequestId !== origin.requestId
    || !sameStrictJsonValue(invocation.progress.execution.input, invite.data)) return false;
  const structure = await reader.resolveFrozenLeaf(invocation);
  if (structure?.leaf.kind !== 'step') return false;
  const frozen = structure.materializedLeaf;
  if (!frozen) return false;
  const selected = resolveWorkflowAcceptedStepSelectionV1(frozen, structure.frame.item?.value, structure.inputs);
  if (selected.executionTarget.kind !== 'session' || selected.participant?.kind !== 'model') return false;
  const workspace = invocation.progress.workspace?.descriptor;
  const launch = workspace ? resolveWorkflowSessionLaunch({ launch: selected.participant.launch, selection: selected.selection, workspace })
    : selected.participant.launch;
  return sameStrictJsonValue(launch, invite.data.participant.launch) && !params.signal?.aborted;
}

async function recoverInvocationCustody(params: Readonly<{
  accountId: string;
  machineId: string;
  run: WorkflowRunSummaryV1;
  trigger: WorkflowRecoveryTrigger;
  encryption: WorkflowRunEncryptionV1;
  storage: Storage;
  reconcileInvocation: (input: Readonly<{
    run: WorkflowRunSummaryV1;
    index: WorkflowRunInvocationIndexV1;
    progress: WorkflowProgressEnvelopeV1;
    frozenActionContract?: WorkflowMaterializedLeafV1['actionContract'];
    readClaimMachineId: () => Promise<string | undefined>;
    terminalParent: boolean;
    cancellationRequested: boolean;
    parentAttempt: number;
    trigger: WorkflowRecoveryTrigger;
    signal?: AbortSignal;
  }>) => Promise<WorkflowInvocationRecoveryObservation>;
  signal?: AbortSignal;
  parentAttempt: number;
  onReviewEntered?: (entry: WorkflowRunReviewEntry) => Promise<void>;
  onInvocationSettled?: RecoveredInvocationPublisher;
  prepareStepReport?: PrepareWorkflowStepReport;
  paidWorkActionExecutor?: Parameters<typeof createWorkflowPaidWorkSettlement>[0]['actionExecutor'];
  onCompletionPending?: (invocation: OpenedInvocationRow, wait: WaitForWorkflowInvocationRecoveryCompletion,
    sessionInput: Readonly<{
      recordQuotaWait: (issue: SessionRuntimeIssueV1) => Promise<ReconciledInvocationTransition | null>;
      recordInputAcceptance: (acceptedAtMs: number) => Promise<ReconciledInvocationTransition | null>;
      recordWorkingDeadline: (deadline: NonNullable<WorkflowProgressEnvelopeV1['observationDeadline']>) => Promise<ReconciledInvocationTransition | null>;
    }>, kind?: 'report') => void;
  completedObservation?: CompletedRecoveryObservation;
  ownsPreparedWorkflowStop?: OwnsPreparedWorkflowStop;
  cleanupTerminalRun?: TerminalRunCleanup;
}> & WorkflowSessionReviewRecoveryContext): Promise<ReconciledInvocationCustody | WorkflowReviewSettlementFailure | null> {
  const reconciled: ReconciledInvocationTransition[] = [];
  let allResolved = true;
  let cancellationRequested = false;
  const { parentAttempt, ...writerParams } = params;
  const {
    openInvocationRow, readInvocation, resolveFrozenLeaf, actionContractFromResolved,
    commitObservation, commitFact, loadProjectionStore, readAcceptedSnapshot, refreshRootStepProgress,
    publishSettledInvocations, failRootPublication, getCachedRunBody, getCachedRootRow,
  } = createWorkflowInvocationRecoveryFactWriter({
    ...writerParams, parentAttempt, ...(params.run.state === 'interrupted' ? { expectedRevision: params.run.revision } : {}),
    // A new daemon must also retry a prior daemon's retained transient failure.
    // Ordinary equal control hints still cannot re-fire failed publications.
    retryFailedPublications: params.trigger !== 'control',
  });
  const readInvocationPage = async (lifecycles: readonly WorkflowInvocationLifecycleV1[], cursor: string | undefined,
    includeRoot: boolean) => {
    const pageBody = record(await params.storage.execute({
      operation: 'invocations.list', runId: params.run.id,
      lifecycles: [...lifecycles],
      progressEnvelopes: true,
      pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
      ...(cursor ? { cursor } : {}),
    }, params.signal ? { signal: params.signal } : {}));
    if (!pageBody || !Array.isArray(pageBody.invocations)) throw new Error('workflow_recovery_response_invalid');
    const envelopes = record(pageBody.progressEnvelopesByInvocationId);
    const parsedIndexes = pageBody.invocations.map(rawIndex => WorkflowRunInvocationIndexV1Reader.parse(rawIndex))
      .filter(index => includeRoot || index.parentRecordId !== null);
    const prefetchedInvocations = new Map<string, Awaited<ReturnType<typeof readInvocation>>>();
    const missingReadIds: string[] = [];
    const inlineOpened = parsedIndexes.map((index) => {
      const pageEnvelope = index.parentRecordId !== null && envelopes ? envelopes[index.id] : undefined;
      const opened = typeof pageEnvelope === 'string' ? openInvocationRow(index, pageEnvelope) : undefined;
      if (opened === undefined) missingReadIds.push(index.id);
      return opened;
    });
    if (missingReadIds.length > 0) {
      const fetched = await Promise.all(missingReadIds.map(async (id) => [id, await readInvocation(id)] as const));
      for (const [id, row] of fetched) prefetchedInvocations.set(id, row);
    }
    return { parsedIndexes, opened: parsedIndexes.map((index, ordinal) =>
      inlineOpened[ordinal] ?? prefetchedInvocations.get(index.id)),
      nextCursor: typeof pageBody.nextCursor === 'string' ? pageBody.nextCursor : undefined };
  };
  let cursor: string | undefined;
  let deferredRootRefreshPending = false;
  do {
    const { parsedIndexes, opened, nextCursor } = await readInvocationPage(RECOVERABLE_INVOCATION_LIFECYCLES, cursor, true);
    // Observe independent leaf executions concurrently while keeping durable
    // fact commits strictly sequential in page order to avoid parent CAS races.
    type LeafObservationOutcome =
      | Readonly<{
          ok: true;
          preResolvedActionLeaf: Readonly<{ ok: true; value: Awaited<ReturnType<typeof resolveFrozenLeaf>> } | { ok: false }> | undefined;
          observed: WorkflowInvocationRecoveryObservation;
        }>
      | Readonly<{ ok: false; error: unknown }>;
    const leafTasks = new Map<number, Promise<LeafObservationOutcome>>();
    if (!params.signal?.aborted) {
      for (let idx = 0; idx < parsedIndexes.length; idx += 1) {
        const index = parsedIndexes[idx]!;
        const invocation = opened[idx];
        if (!invocation || invocation.index.lifecycle !== index.lifecycle) continue;
        const exactIndex = invocation.index;
        const progress = invocation.progress;
        const currentLifecycle = exactIndex.lifecycle;
        if ((currentLifecycle === 'pending' || currentLifecycle === 'waiting_for_capacity')
          && !(params.run.state === 'interrupted' && progress.blockKind === 'step')) continue;
        if (progress.blockKind !== 'step' && progress.blockKind !== 'action') continue;
        leafTasks.set(idx, (async (): Promise<LeafObservationOutcome> => {
          try {
            let preResolvedActionLeaf: Readonly<{ ok: true; value: Awaited<ReturnType<typeof resolveFrozenLeaf>> } | { ok: false }> | undefined;
            let frozenActionContract: WorkflowMaterializedLeafV1['actionContract'] | undefined;
            if (progress.blockKind === 'action') {
              try {
                const resolved = await resolveFrozenLeaf(invocation);
                preResolvedActionLeaf = { ok: true, value: resolved };
                frozenActionContract = await actionContractFromResolved(invocation, resolved);
              } catch {
                preResolvedActionLeaf = { ok: false };
              }
            }
            // A completion wake can supply the terminal fact only for the row it observed.
            const completed = params.completedObservation;
            const observed = completed?.index.id === exactIndex.id
              && completed.index.attempt === exactIndex.attempt
              && completed.index.lifecycle === exactIndex.lifecycle
              && completed.index.contentRevision === exactIndex.contentRevision
              ? completed.observed : await params.reconcileInvocation({
              run: params.run, index: exactIndex,
              progress,
              readClaimMachineId: async () => {
                const accepted = await readAcceptedSnapshot();
                return accepted && accepted.workspaceTarget.project.machineId === accepted.machineId ? accepted.machineId : undefined;
              },
              ...(progress.blockKind === 'action' ? { frozenActionContract } : {}),
              terminalParent: isTerminalAutomationRunStateV3(params.run.state),
              cancellationRequested: currentLifecycle === 'cancel_requested',
              parentAttempt: params.parentAttempt, trigger: params.trigger,
              ...(params.signal ? { signal: params.signal } : {}),
            });
            return { ok: true, preResolvedActionLeaf, observed };
          } catch (error) {
            return { ok: false, error };
          }
        })());
      }
    }
    for (let idx = 0; idx < parsedIndexes.length; idx += 1) {
      const index = parsedIndexes[idx]!;
      const invocation = opened[idx];
      if (!invocation || invocation.index.lifecycle !== index.lifecycle) {
        allResolved = false;
        continue;
      }
      const exactIndex = invocation.index;
      const storedContentEnvelope = invocation.contentEnvelope;
      const progress = invocation.progress;
      const currentLifecycle = exactIndex.lifecycle;
      if (currentLifecycle === 'cancel_requested' && exactIndex.parentRecordId === null) {
        cancellationRequested = true;
      }
      if ((currentLifecycle === 'pending' || currentLifecycle === 'waiting_for_capacity')
        && !(params.run.state === 'interrupted' && progress.blockKind === 'step')) {
        if (!isTerminalAutomationRunStateV3(params.run.state)) {
          allResolved = false;
          continue;
        }
        const lifecycle = params.run.state === 'cancelled' ? 'cancelled' : 'skipped';
        if (lifecycle === 'cancelled') {
          const transition = await commitObservation(invocation, { kind: 'cancelled' }, { deferRootRefresh: true });
          if (transition) {
            reconciled.push(transition);
            deferredRootRefreshPending = true;
          } else allResolved = false;
          continue;
        }
        const updated = await commitFact(exactIndex, lifecycle, storedContentEnvelope);
        if (!updated) {
          allResolved = false;
          continue;
        }
        reconciled.push({
          id: exactIndex.id,
          expectedLifecycle: lifecycle,
          lifecycle,
          expectedContentRevision: updated.contentRevision,
        });
        continue;
      }
      if (progress.blockKind !== 'step' && progress.blockKind !== 'action') {
        // An interrupted root is an orchestration hold, not native input custody.
        // A proven publication refusal may settle it only after every child resolves.
        if (params.run.state === 'interrupted' && progress.blockKind === 'root' && currentLifecycle === 'needs_attention') continue;
        if (isTerminalAutomationRunStateV3(params.run.state)
          && currentLifecycle !== 'cancel_requested' && currentLifecycle !== 'outcome_uncertain') {
          // A terminal interpreter cannot resume this structural frame. Its
          // native children retain their exact approval/execution outcomes; only
          // leaf observation and publication can still own outstanding effects.
          const lifecycle = params.run.state === 'cancelled' ? 'cancelled' : 'failed';
          const updated = await commitFact(exactIndex, lifecycle, storedContentEnvelope);
          if (updated) {
            reconciled.push({ id: exactIndex.id, expectedLifecycle: lifecycle, lifecycle, expectedContentRevision: updated.contentRevision });
          } else allResolved = false;
          continue;
        }
        if (currentLifecycle === 'cancel_requested') {
          const transition = await commitObservation(invocation, { kind: 'cancelled' }, { deferRootRefresh: true });
          if (!transition) {
            allResolved = false;
            continue;
          }
          reconciled.push(transition);
          deferredRootRefreshPending = true;
          continue;
        }
        if (currentLifecycle === 'outcome_uncertain') {
          const updated = await commitFact(exactIndex, currentLifecycle, storedContentEnvelope);
          if (!updated) {
            allResolved = false;
            continue;
          }
          reconciled.push({ id: exactIndex.id, expectedLifecycle: currentLifecycle, lifecycle: currentLifecycle, expectedContentRevision: updated.contentRevision });
          continue;
        }
        allResolved = false;
        continue;
      }
      const leafTask = leafTasks.get(idx);
      const leafOutcome = leafTask ? await leafTask : undefined;
      if (!leafOutcome) {
        allResolved = false;
        continue;
      }
      if (!leafOutcome.ok) throw leafOutcome.error;
      const { preResolvedActionLeaf, observed } = leafOutcome;
      const onCompletionPending = params.onCompletionPending && ((wait: WaitForWorkflowInvocationRecoveryCompletion, kind?: 'report') =>
        params.onCompletionPending?.(invocation, wait, {
          recordQuotaWait: issue => commitObservation(invocation, { kind: 'unresolved', sessionQuotaWait: issue }),
          recordWorkingDeadline: async deadline => {
            const current = invocation.progress.observationDeadline ? invocation
              : await readInvocation(invocation.index.id, { fresh: true });
            if (!current || current.index.attempt !== invocation.index.attempt) return null;
            return commitObservation(current, { kind: 'unresolved', workingDeadline: deadline });
          },
          recordInputAcceptance: async acceptedAtMs => {
            const step = (await resolveFrozenLeaf(invocation))?.leaf;
            if (step?.kind !== 'step' || step.timeoutMs === undefined) return null;
            const committed = await commitObservation(invocation, {
              kind: 'unresolved', sessionInputAcceptance: { acceptedAtMs, timeoutMs: step.timeoutMs },
            });
            if (!committed) throw new Error('workflow_outcome_unresolved');
            return committed;
          },
        }, kind));
      const transition = await commitObservation(invocation, observed, {
        deferRootRefresh: true,
        ...(onCompletionPending ? { onReportPending: wait => onCompletionPending(wait, 'report') } : {}),
        ...(preResolvedActionLeaf !== undefined ? { preResolvedLeaf: preResolvedActionLeaf } : {}),
      }).catch((error: unknown) => {
        // One step that can't be settled yet stays open and doesn't hold up the other Runs of this pass.
        if (!(error instanceof Error && 'code' in error && error.code === 'workflow_outcome_unresolved')) throw error;
        return null;
      });
      if (!transition) {
        allResolved = false;
        if (observed.kind === 'unresolved' && observed.waitForCompletion) {
          onCompletionPending?.(observed.waitForCompletion);
        }
        continue;
      }
      reconciled.push(transition);
      deferredRootRefreshPending = true;
      // Attention is an observable fact, not terminal custody. The server's
      // existing settlement contract keeps this original input recoverable.
      if (transition.lifecycle === 'needs_attention') allResolved = false;
    }
    cursor = nextCursor;
  } while (cursor && !params.signal?.aborted);
  // A child fact and its root projection are separate row writes. A prior
  // publication failure leaves the terminal child outside the recovery index;
  // rebuild from current slots even when this pass observed no active leaf.
  const refreshedLoaded = !params.signal?.aborted || deferredRootRefreshPending
    ? await refreshRootStepProgress({
        fresh: deferredRootRefreshPending && !isTerminalAutomationRunStateV3(params.run.state),
      })
    : undefined;
  // Native completion may arrive after Stop has ended the parent. Publish its
  // committed leaf before retiring custody; a lost ACK reuses this same pass.
  const publicationFailure = !params.signal?.aborted ? await publishSettledInvocations(refreshedLoaded) : undefined;
  let publicationFailed = false;
  if (allResolved && publicationFailure) {
    const transition = await failRootPublication(publicationFailure, refreshedLoaded);
    if (transition) { reconciled.push(transition); publicationFailed = true; }
    else allResolved = false;
  }
  if (allResolved && !params.signal?.aborted && !cancellationRequested && !isTerminalAutomationRunStateV3(params.run.state)) {
    // An earlier pass may have settled the cancelled root before its child
    // reached terminal. That durable root fact is no longer in the active index.
    const cachedRoot = refreshedLoaded?.root ?? getCachedRootRow();
    if (cachedRoot) {
      cancellationRequested = cachedRoot.index.parentRecordId === null && cachedRoot.index.lifecycle === 'cancelled'
        && cachedRoot.progress.blockKind === 'root';
    } else {
      const body = getCachedRunBody() ?? record(await params.storage.execute({ operation: 'get', runId: params.run.id },
        params.signal ? { signal: params.signal } : {}));
      const envelope = parseWorkflowStoredContentEnvelopeV1(body?.checkpointEnvelope);
      if (envelope) {
        const opened = openWorkflowCheckpointStoredEnvelopeV1({ ...openMode(params.encryption),
          binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: params.run.id }, envelope });
        if (opened.kind === 'available') {
          const root = await readInvocation(opened.content.rootRecordId);
          cancellationRequested = root?.index.parentRecordId === null && root.index.lifecycle === 'cancelled'
            && root.progress.blockKind === 'root';
        }
      }
    }
  }
  const reviewOutcome = cancellationRequested ? 'cancelled'
    : isTerminalAutomationRunStateV3(params.run.state) ? readWorkflowReviewEndOutcome(params.run.state) : undefined;
  const cleanupTerminalRun = async () => {
    if (!allResolved || !params.cleanupTerminalRun || !isTerminalAutomationRunStateV3(params.run.state) || params.signal?.aborted) return;
    try {
      const accepted = await readAcceptedSnapshot();
      if (!accepted) return;
      await params.cleanupTerminalRun({ run: params.run, accepted,
        readInvocations: async () => {
          const loaded = refreshedLoaded ?? await loadProjectionStore(true);
          if (!loaded) throw new Error('workflow_root_invocation_missing');
          return await loaded.store.listByLifecycle({ runId: params.run.id, lifecycles: ['completed'] });
        },
        ...(params.signal ? { signal: params.signal } : {}) });
    } catch {
      params.signal?.throwIfAborted();
      logger.warn('[workflowRecovery] Terminal Run local cleanup failed; recovery continues', { runId: params.run.id });
    }
  };
  if (allResolved && !params.signal?.aborted && reviewOutcome) {
    const accepted = await readAcceptedSnapshot();
    if (accepted) {
      const origin = readAutomaticPaidWorkOrigin(params.run.origin);
      if (reviewOutcome === 'cancelled' && origin && workflowMayHaveRetainedPaidWork(accepted)) {
        const settle = createWorkflowPaidWorkSettlement({ runId: params.run.id, parentAttempt,
          machineId: params.machineId, storage: params.storage,
          ...(params.paidWorkActionExecutor ? { actionExecutor: params.paidWorkActionExecutor } : {}),
          ...(params.signal ? { signal: params.signal } : {}),
          resolveActionContext: () => ({ runtimeAccountId: params.accountId, ...buildWorkflowActionContext({ ...accepted, runId: params.run.id,
            workspace: accepted.workspaceTarget.project, automationId: origin.automationId, automationCause: origin.cause,
            ...(params.signal ? { signal: params.signal } : {}),
          }, params.requesterWorkAttributionV1) }),
        });
        let cursor: string | undefined;
        do {
          const page = await readInvocationPage(WORKFLOW_PAID_WORK_RETAINED_LIFECYCLES, cursor, false);
          for (const opened of page.opened) {
            if (!opened) throw new Error('workflow_invocation_content_unavailable');
            const { execution, result } = opened.progress;
            if (execution?.kind === 'action') await settle(execution, result ?? null);
          }
          cursor = page.nextCursor;
        } while (cursor && !params.signal?.aborted);
      }
      const reviewFailure = await settleWorkflowReviewRound({ runId: params.run.id, accepted, outcome: reviewOutcome,
        resolveReviewServices: params.resolveReviewServices, requesterWorkAttributionV1: params.requesterWorkAttributionV1,
        sessionReview: params.sessionReview, signal: params.signal,
        readInvocations: async () => {
          const loaded = refreshedLoaded ?? await loadProjectionStore(true);
          if (!loaded) throw new Error('workflow_root_invocation_missing');
          return await loaded.store.listByLifecycle({ runId: params.run.id, lifecycles: WORKFLOW_INVOCATION_LIFECYCLES_V1 });
        },
      });
      if (reviewFailure) return reviewFailure;
    }
  }
  await cleanupTerminalRun();
  if (!allResolved || params.signal?.aborted) return null;
  return { invocationTransitions: reconciled, cancellationRequested, publicationFailed, prefetchedRunBody: getCachedRunBody() };
}

async function settleRecoveredRun(params: Readonly<{
  runId: string;
  parentAttempt: number;
  encryption: WorkflowRunEncryptionV1;
  storage: Storage;
  invocationTransitions: readonly ReconciledInvocationTransition[];
  cancellationRequested: boolean;
  publicationFailed: boolean;
  prefetchedRunBody?: Readonly<Record<string, unknown>>;
  signal?: AbortSignal;
}>): Promise<void> {
  const readTransitions = async (forceRead = false) => {
    const resolved = await Promise.all(params.invocationTransitions.map(async (transition) => {
      if (!forceRead && transition.expectedContentRevision !== undefined) {
        return { ...transition, expectedContentRevision: transition.expectedContentRevision };
      }
      const body = record(await params.storage.execute({ operation: 'invocations.get', runId: params.runId,
        invocationId: transition.id }, params.signal ? { signal: params.signal } : {}));
      const index = WorkflowRunInvocationIndexV1Reader.safeParse(record(body?.invocation)?.index);
      if (!index.success || index.data.lifecycle !== transition.expectedLifecycle) return null;
      return { ...transition, expectedContentRevision: index.data.contentRevision };
    }));
    const transitions: (ReconciledInvocationTransition & Readonly<{ expectedContentRevision: string }>)[] = [];
    for (const entry of resolved) {
      if (entry === null) return null;
      transitions.push(entry);
    }
    return transitions;
  };
  const body = params.prefetchedRunBody ?? record(await params.storage.execute(
    { operation: 'get', runId: params.runId },
    params.signal ? { signal: params.signal } : {},
  ));
  const current = body ? WorkflowRunSummaryV1Reader.safeParse(body.run) : null;
  if (!current?.success || current.data.workflowCustodyState === 'settled') return;
  if ((!isTerminalAutomationRunStateV3(current.data.state) && !params.cancellationRequested
      && !(params.publicationFailed && current.data.state === 'interrupted'))
    || typeof body?.checkpointEnvelope !== 'string'
    || !parseWorkflowStoredContentEnvelopeV1(body.checkpointEnvelope)) return;
  try {
    const invocationTransitions = await readTransitions();
    if (!invocationTransitions) return;
    await params.storage.execute({
      operation: 'transition',
      runId: params.runId,
      parentAttempt: params.parentAttempt,
      accountCurrentness: params.encryption.witness,
      expectedRevision: current.data.revision,
      state: params.cancellationRequested ? 'cancelled' : params.publicationFailed && current.data.state === 'interrupted' ? 'failed' : current.data.state,
      checkpointEnvelope: body.checkpointEnvelope,
      custodyState: 'settled',
      invocationTransitions,
    }, params.signal ? { signal: params.signal } : {});
  } catch {
    const rejoinBody = record(await params.storage.execute(
      { operation: 'get', runId: params.runId },
      params.signal ? { signal: params.signal } : {},
    ));
    const rejoined = rejoinBody ? WorkflowRunSummaryV1Reader.safeParse(rejoinBody.run) : null;
    if (rejoined?.success && rejoined.data.workflowCustodyState === 'settled') return;
    if (!rejoined?.success
      || typeof rejoinBody?.checkpointEnvelope !== 'string'
      || !parseWorkflowStoredContentEnvelopeV1(rejoinBody.checkpointEnvelope)) return;
    try {
      const invocationTransitions = await readTransitions(true);
      if (!invocationTransitions) return;
      await params.storage.execute({
        operation: 'transition',
        runId: params.runId,
        parentAttempt: params.parentAttempt,
        accountCurrentness: params.encryption.witness,
        expectedRevision: rejoined.data.revision,
        state: params.cancellationRequested ? 'cancelled' : params.publicationFailed && rejoined.data.state === 'interrupted' ? 'failed' : rejoined.data.state,
        checkpointEnvelope: rejoinBody.checkpointEnvelope,
        custodyState: 'settled',
        invocationTransitions,
      }, params.signal ? { signal: params.signal } : {});
    } catch {
      // Exact row facts remain durable and server custody remains pending.
    }
  }
}

export type WorkflowRecoveryTrigger = 'startup' | 'resume' | 'reconnect' | 'control';

/**
 * One daemon-lifetime, lifecycle-indexed recovery pass. It never claims,
 * initializes, resumes or coordinates a Workflow Run. Private content is
 * retrieved only for the exact rows returned by the recovery indexes.
 */
export function createWorkflowRunRecoveryReader(params: Readonly<{
  accountId: string;
  machineId: string;
  serverIdentityId?: string;
  storage: Storage;
  resolveAccountEncryption: (signal?: AbortSignal) => Promise<WorkflowRunAccountEncryptionV1>;
  reconcileInvocation: Parameters<typeof recoverInvocationCustody>[0]['reconcileInvocation'];
  paidWorkActionExecutor?: Parameters<typeof createWorkflowPaidWorkSettlement>[0]['actionExecutor'];
  onReviewEntered?: (entry: WorkflowRunReviewEntry) => Promise<void>;
  onInvocationSettled?: RecoveredInvocationPublisher;
  prepareStepReport?: PrepareWorkflowStepReport;
  cleanupTerminalRun?: TerminalRunCleanup;
  stopExecutingTerminalRun?: (runId: string, parentAttempt: number) => boolean;
  ownsPreparedWorkflowStop?: OwnsPreparedWorkflowStop;
}> & WorkflowSessionReviewRecoveryContext): (trigger: WorkflowRecoveryTrigger, signal?: AbortSignal, workflowRunId?: string) => Promise<void> {
  let inFlight: Promise<ReadonlyMap<string, WorkflowReviewSettlementFailure>> | null = null;
  const requestedRecovery = new Map<string | undefined, Readonly<{ trigger: WorkflowRecoveryTrigger; signal?: AbortSignal }>>();
  const completionWaits = new Set<string>();
  const recoverCandidate = async (
    candidate: RecoveryCandidate,
    trigger: WorkflowRecoveryTrigger,
    accountEncryption: WorkflowRunAccountEncryptionV1,
    signal?: AbortSignal,
    completedObservation?: CompletedRecoveryObservation,
  ): Promise<WorkflowReviewSettlementFailure | undefined> => {
    const { run } = candidate;
    if (signal?.aborted) return;
    // Stop the incumbent on an authoritative terminal read. The worker's
    // unwind returns custody to recovery after the local execution ends.
    if (isTerminalAutomationRunStateV3(run.state) && params.stopExecutingTerminalRun?.(run.id, candidate.parentAttempt)) return;
    const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await params.storage.execute({
      operation: 'run-key.census', runId: run.id,
    }, signal ? { signal } : {}));
    const resolved = await resolveWorkflowRunDataKeyV1({ encryption: accountEncryption, census, accountMadeOnly: true });
    if (resolved.kind !== 'available' || census.ownerAccountId !== params.accountId) return;
    const encryption = resolved.encryption;
    let cachedCensus: WorkflowRunRecipientCensusResponseV1 | undefined = census;
    await runWorkflowRecipientKeyPreparationV1({ runId: run.id, runCrypto: encryption.runCrypto, readActor: () => ({ accountId: params.accountId }),
      readSealedTeamId: async () => openWorkflowRunSealedTeamIdV1({ runCrypto: encryption.runCrypto, accountId: params.accountId, runId: run.id,
        acceptedEnvelope: record(await params.storage.execute({ operation: 'get', runId: run.id }, signal ? { signal } : {}))?.acceptedEnvelope }),
      openedDataEncryptionKey: census.callerDataEncryptionKey, homeId: params.serverIdentityId, randomBytes: getRandomBytes,
      readCensus: async () => {
        if (cachedCensus) {
          const current = cachedCensus;
          cachedCensus = undefined;
          return current;
        }
        return WorkflowRunRecipientCensusResponseV1Schema.parse(await params.storage.execute({ operation: 'run-key.census', runId: run.id }, signal ? { signal } : {}));
      },
      commit: async input => WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema.parse(await params.storage.execute({ operation: 'run-key.commit', ...input }, signal ? { signal } : {})),
      ...(signal ? { signal } : {}),
    });
    const reconciledCustody = await recoverInvocationCustody({
      accountId: params.accountId, machineId: params.machineId, run, parentAttempt: candidate.parentAttempt, trigger, encryption, storage: params.storage,
      reconcileInvocation: params.reconcileInvocation, ...(signal ? { signal } : {}),
      ...(params.ownsPreparedWorkflowStop ? { ownsPreparedWorkflowStop: params.ownsPreparedWorkflowStop } : {}),
      ...(params.paidWorkActionExecutor ? { paidWorkActionExecutor: params.paidWorkActionExecutor } : {}),
      resolveReviewServices: params.resolveReviewServices, requesterWorkAttributionV1: params.requesterWorkAttributionV1,
      ...(params.sessionReview ? { sessionReview: params.sessionReview } : {}),
      ...(params.onReviewEntered ? { onReviewEntered: params.onReviewEntered } : {}),
      ...(params.onInvocationSettled ? { onInvocationSettled: params.onInvocationSettled } : {}),
      ...(params.prepareStepReport ? { prepareStepReport: params.prepareStepReport } : {}),
      ...(completedObservation ? { completedObservation } : {}),
      ...(params.cleanupTerminalRun ? { cleanupTerminalRun: params.cleanupTerminalRun } : {}),
      onCompletionPending: ({ index, progress }, wait, sessionInput, kind) => {
        // Stop may arrive while a native Session continuation is already being observed.
        const stoppingSession = progress.execution?.kind === 'session'
          && (index.lifecycle === 'cancel_requested' || isTerminalAutomationRunStateV3(run.state));
        const key = JSON.stringify([run.id, candidate.parentAttempt, index.id, index.attempt, stoppingSession, ...(kind === 'report' ? [kind] : [])]);
        if (completionWaits.has(key) || signal?.aborted) return;
        completionWaits.add(key);
        let ownsWait = true;
        void (async () => {
          let observedIndex = index;
          const recordProgress = async (record: () => Promise<ReconciledInvocationTransition | null>) => {
            await inFlight;
            signal?.throwIfAborted();
            const committed = await record();
            const contentRevision = committed?.expectedContentRevision;
            if (contentRevision !== undefined) observedIndex = { ...observedIndex, contentRevision };
            return committed;
          };
          const observed = await wait({
            onQuotaWait: async issue => { await recordProgress(() => sessionInput.recordQuotaWait(issue)); },
            onInputMaterialized: async acceptedAtMs => {
              const committed = await recordProgress(() => sessionInput.recordInputAcceptance(acceptedAtMs));
              return committed?.observationDeadline?.kind === 'at' ? Date.parse(committed.observationDeadline.expiresAt) : undefined;
            },
            onWorkingDeadline: async deadline => { await recordProgress(() => sessionInput.recordWorkingDeadline(deadline)); },
          });
          // Join any indexed pass already publishing facts, including the pass
          // attaching this wait when the child was terminal before attachment.
          await inFlight;
          if (signal?.aborted) return;
          const rowBody = record(await params.storage.execute({ operation: 'invocations.get', runId: run.id,
            invocationId: index.id }, signal ? { signal } : {}));
          const currentIndex = WorkflowRunInvocationIndexV1Reader.safeParse(record(rowBody?.invocation)?.index);
          if (!currentIndex.success || currentIndex.data.id !== index.id || currentIndex.data.runId !== run.id
            || currentIndex.data.attempt !== index.attempt) return;
          const body = record(await params.storage.execute({ operation: 'get', runId: run.id }, signal ? { signal } : {}));
          const current = WorkflowRunSummaryV1Reader.safeParse(body?.run);
          if (!current.success || current.data.id !== run.id || current.data.machineId !== params.machineId
            || current.data.workflowCustodyState !== 'pending') return;
          // Native terminal facts wake only this Run through the same recovery
          // path. Fresh Account/key evidence and existing CAS still own writes.
          const accountEncryption = await params.resolveAccountEncryption(signal);
          // A report completion for a moved row may need a fresh publication wait.
          if (kind === 'report') {
            completionWaits.delete(key);
            ownsWait = false;
          }
          await recoverCandidate({ ...candidate, run: current.data }, trigger, accountEncryption, signal,
            observed && observed.kind !== 'unresolved' ? { index: observedIndex, observed } : undefined);
        })().catch((error: unknown) => {
          if (!signal?.aborted) logger.warn('[workflowRecovery] Child completion observation failed; custody remains pending', { runId: run.id, invocationId: index.id, error });
        }).finally(() => { if (ownsWait) completionWaits.delete(key); });
      },
    });
    if (reconciledCustody && 'error' in reconciledCustody) {
      logger.warn('[workflowRecovery] Review settlement unavailable; Run custody remains pending', {
        runId: run.id, errorCode: readActionErrorCodeV1(reconciledCustody.error) ?? 'action_failed',
      });
      return reconciledCustody;
    }
    if (reconciledCustody
      && (isTerminalAutomationRunStateV3(run.state) || reconciledCustody.cancellationRequested || reconciledCustody.publicationFailed)) {
      await settleRecoveredRun({
        runId: run.id,
        parentAttempt: candidate.parentAttempt,
        encryption,
        storage: params.storage,
        invocationTransitions: reconciledCustody.invocationTransitions,
        cancellationRequested: reconciledCustody.cancellationRequested,
        publicationFailed: reconciledCustody.publicationFailed,
        ...(reconciledCustody.prefetchedRunBody ? { prefetchedRunBody: reconciledCustody.prefetchedRunBody } : {}),
        ...(signal ? { signal } : {}),
      });
    }
    return undefined;
  };
  const recoverIndexedCandidates = async (trigger: WorkflowRecoveryTrigger, signal?: AbortSignal, workflowRunId?: string) => {
    const accountEncryption = await params.resolveAccountEncryption(signal);
    let reviewFailure: WorkflowReviewSettlementFailure | undefined;
    let cursor: string | undefined;
    do {
      const page = parseRunPage(await params.storage.execute({
        operation: 'recovery.list',
        ...(workflowRunId ? { runId: workflowRunId } : {}),
        pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        ...(cursor ? { cursor } : {}),
      }, signal ? { signal } : {}));
      if (signal?.aborted) return;
      const outcomes = await Promise.all(page.candidates.map(async (candidate) => {
        if (signal?.aborted) return { ok: true as const };
        try {
          const failure = await recoverCandidate(candidate, trigger, accountEncryption, signal);
          return { ok: true as const, candidate, failure };
        } catch (error) {
          return { ok: false as const, candidate, error };
        }
      }));
      if (signal?.aborted) {
        for (const outcome of outcomes) {
          if (!outcome.ok) signal.throwIfAborted();
        }
        return;
      }
      for (const outcome of outcomes) {
        if (outcome.ok) {
          if (workflowRunId && outcome.candidate?.run.id === workflowRunId) reviewFailure = outcome.failure;
          continue;
        }
        if (!(outcome.error instanceof WorkflowDiscussionPublicationUnavailable)) throw outcome.error;
        if (outcome.error.pending) continue;
        logger.warn('[workflowRecovery] Discussion publication unavailable; Run custody remains pending', {
          runId: outcome.candidate.run.id, errorCode: outcome.error.code,
        });
      }
      cursor = page.nextCursor;
    } while (cursor && !signal?.aborted);
    return reviewFailure;
  };
  const recoverRequested = async () => {
    const failures = new Map<string, WorkflowReviewSettlementFailure>();
    try {
      // Keep distinct Run hints, including arrivals after a page was read.
      // Broad lifecycle recovery has its own demand and never replaces them.
      while (requestedRecovery.size) {
        const [runId, request] = requestedRecovery.entries().next().value!;
        requestedRecovery.delete(runId);
        if (request.signal?.aborted) continue;
        const failure = await recoverIndexedCandidates(request.trigger, request.signal, runId);
        if (!runId) continue;
        if (failure) failures.set(runId, failure);
        else failures.delete(runId);
      }
      return failures;
    } finally {
      inFlight = null;
    }
  };
  return async (trigger, signal, workflowRunId) => {
    if (signal?.aborted) return;
    requestedRecovery.set(workflowRunId, { trigger, ...(signal ? { signal } : {}) });
    const failures = await (inFlight ??= recoverRequested());
    const failure = workflowRunId ? failures.get(workflowRunId) : undefined;
    if (failure) throw failure.error;
  };
}
