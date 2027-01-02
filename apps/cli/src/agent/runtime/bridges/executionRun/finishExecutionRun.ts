import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createActionExecuteFailureError, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import type { ExecutionRunIntentProfile, ExecutionRunStructuredMeta } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import {
  resolveExecutionRunIntentProfile,
  resolveExecutionRunIntentProfileFromCatalog,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { readBackendResumableRuntimeId } from '@/agent/executionRuns/controllers/types';
import type { ExecutionRunState } from './executionRunTypes';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import {
  retainExecutionRunState,
  writeExecutionRunMarker,
  type RetainedExecutionRunWorkerUpdate,
} from '@/daemon/executionRunRegistry';
import { composeExecutionRunWorkerReport, composeExecutionRunWorkerUpdate, deriveExecutionRunTurnAnswerId } from './executionRunWorkerUpdate';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { ExecutionRunResumeHandle } from '@happier-dev/protocol';
import { ExecutionRunErrorSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { parseDelegateOutputV1 } from '@happier-dev/protocol/messages/structured/delegateOutputV1';
import { projectWorkerTaskReturnV1, SessionUpdatePostInputV1Schema, workerDeliverableResultMaxLengthV1, workerDeliverablesBelongToSessionV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { isVersionedArtifact, keepReportFiles, reportHasFilesToKeep } from '@/session/services/keepReportFiles';
import type { ExecutionRunTranscriptPublisher } from './executionRunTranscriptPublisher';
import {
  createExecutionRunTranscriptCustodyError,
  isExecutionRunTranscriptCustodyError,
  projectSideQuestionTranscriptMeta,
  shouldPublishExecutionRunTranscriptMarker,
} from './executionRunTranscriptPublisher';
import { buildExecutionRunConnectedServicesCleanupReceipt } from './connectedServicesCleanupReceipt';
import type { ReviewRoundSettlementDelivery, ReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { materializeReviewFindings, readExecutionRunWorkflowReviewContext, readReviewFindingsMaterializationError } from './materializeReviewFindings';
import { isExecutionRunResultSettled } from './retainedState';
import { projectExecutionRunPublicState, projectSharedRunError } from './publicState';
import { createExecutionRunSidechainStreamText } from './sidechainStreamText';
import { projectExecutionRunError, readExecutionRunRuntimeIssue } from './errors';
import { createExecutionRunOccurrenceWitnessRegistry, projectExecutionRunInputTurns } from './runOccurrenceWitness';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { logger } from '@/ui/logger';
import { attributeConnectedAccountSignInFailure } from '@/daemon/connectedServices/runtimeAuth/attributeConnectedAccountSignInFailure';
import { HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY, readConnectedServiceChildSelectionsFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { resolveExecutionRunLaunchAuthority } from './requesterScope';

type EnqueueMarkerWrite = (runId: string, write: () => Promise<void>) => Promise<void>;
export type ExecutionRunReportArtifacts = (run: ExecutionRunState) => Pick<Parameters<typeof keepReportFiles>[0], 'publish' | 'publishItem' | 'recordReturn'>;

export const explicitExecutionRunReportStop = createActionExecuteFailureError({
  ok: false, errorCode: 'cancelled', error: 'cancelled',
});

function readExecutionRunMarkerResultSizeBytes(value: unknown): number | undefined {
  let serialized: string | undefined;
  if (typeof value === 'string') {
    serialized = value;
  } else {
    try {
      serialized = JSON.stringify(value);
    } catch {
      return undefined;
    }
  }
  if (serialized === undefined) return undefined;

  return Buffer.byteLength(serialized, 'utf8');
}

export function isRecordOutput(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The Run envelope's prose is its `summary`. Its `error` was projected by `projectExecutionRunError`
 * (or read through `readExecutionRunErrorMessage`), which already masked the message once.
 */
export function redactTerminalProse<T extends Readonly<{ summary?: unknown }>>(value: T): T {
  if (typeof value.summary !== 'string') return value;
  const summary = redactTranscriptSecrets(value.summary);
  return summary === value.summary ? value : { ...value, summary };
}

type FinishRunNext = Omit<
  ExecutionRunState,
  | 'runId'
  | 'callId'
  | 'sidechainId'
    | 'sessionId'
    | 'depth'
    | 'intent'
    | 'profileId'
    | 'profileSourceCustody'
    | 'backendTarget'
  | 'backendId'
  | 'instructions'
  | 'permissionMode'
  | 'retentionPolicy'
  | 'runClass'
  | 'ioMode'
  | 'startedAtMs'
  | 'resumeHandle'
> & {
  status: ExecutionRunState['status'];
  finishedAtMs: number;
};

export async function finishExecutionRun(args: Readonly<{
  runId: string;
  next: FinishRunNext;
  toolResult: { output: unknown; isError?: boolean; meta?: Record<string, unknown> };
  structuredMeta?: ExecutionRunStructuredMeta;
  runs: Map<string, ExecutionRunState>;
  controllers: Map<string, ExecutionRunController>;
  budgetRegistry: ExecutionBudgetRegistry | null;
  installedAccountId?: string;
  parentProvider: ACPProvider;
  sendAcp: ExecutionRunTranscriptPublisher;
  enqueueMarkerWrite: EnqueueMarkerWrite;
  terminalMarkerWritePromises: Map<string, Promise<void>>;
  settleRequests?: (run: ExecutionRunState, controller: ExecutionRunController | undefined) => Promise<void>;
  onWorkerUpdateRetained?: (input: RetainedExecutionRunWorkerUpdate) => void | Promise<void>;
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  reviewComments?: ReviewRunCommentService;
  reviewRoundSettlementDelivery?: ReviewRoundSettlementDelivery;
  reportArtifacts?: ExecutionRunReportArtifacts;
  reportPublicationSignal?: AbortSignal;
}>): Promise<boolean> {
  const existing = args.runs.get(args.runId);
  if (!existing || existing.status !== 'running' || args.terminalMarkerWritePromises.has(args.runId)) return false;
  // The promise also claims finalization while the public state is still running.
  const settlement = Promise.withResolvers<void>();
  args.terminalMarkerWritePromises.set(args.runId, settlement.promise);
  const currentController = args.controllers.get(args.runId);
  if (currentController) currentController.terminalMarkerWritePromise = settlement.promise;
  try {
  // The terminal result is stored, published and materialized from here, while the launch that
  // registered secrets may still be live. A profile already masked the content it decoded; the
  // host composes the summary, the only prose this writer masks; error messages come masked from the projector.
  const terminal = redactTerminalProse(args.next);
  const registration = existing.launch?.connectedServicesRegistration;
  const error = terminal.error;
  const issue = error?.runtimeIssueV1;
  const attributed = issue && registration && !existing.launch?.teamCredentialModel
    && !existing.guestWorkKey && resolveExecutionRunLaunchAuthority({ run: existing, installedAccountId: args.installedAccountId }) !== 'requester'
    && !registration.connectedServiceSelectionsEnv[HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY]
    ? attributeConnectedAccountSignInFailure(issue,
      [...(readConnectedServiceChildSelectionsFromEnv(registration.connectedServiceSelectionsEnv)?.values() ?? [])]
        .filter(selection => registration.connectedServicesBindings.bindingsByServiceId[selection.serviceId]?.source === 'connected'))
    : issue;
  const next = error && attributed && attributed !== issue ? { ...terminal, error: { ...error, runtimeIssueV1: attributed } } : terminal;
  const inputStructuredMeta = args.structuredMeta;
  let terminalEventId: string = randomUUID();

  // A retained result already published by the host was masked when it was stored.
  let toolResult = isRecordOutput(args.toolResult.output) && args.toolResult.output !== existing.latestToolResult
    ? { ...args.toolResult, output: redactTerminalProse(args.toolResult.output) } : args.toolResult;
  let structuredMeta = inputStructuredMeta;
  let terminalStatus = next.status;
  let terminalizationError: unknown = null;
  let reviewRecordError: unknown;
  let profile: ExecutionRunIntentProfile | undefined;
  try {
    profile = args.profileCatalog
      ? resolveExecutionRunIntentProfileFromCatalog(args.profileCatalog, existing.intent, existing.profileId, existing.profileSourceCustody)
      : resolveExecutionRunIntentProfile(existing.intent);
    if (next.status === 'failed' || next.status === 'cancelled'
      || (next.status === 'timeout' && existing.intent === 'review' && existing.runClass === 'bounded')) {
      const settled = await profile.onTerminal?.({ start: existing, status: next.status, finishedAtMs: next.finishedAtMs,
        structuredMeta: structuredMeta ?? existing.structuredMeta,
        ...(currentController?.kind === 'backend' ? { rawText: currentController.buffer } : {}),
        ...(next.error ? { diagnostic: next.error } : {}) });
      if (settled) {
        structuredMeta = settled.structuredMeta;
        const meta = { ...toolResult.meta, ...(structuredMeta ? { happier: structuredMeta } : {}) };
        if (settled.status === 'succeeded') {
          terminalStatus = settled.status;
          toolResult = { output: settled.toolResultOutput, meta };
        } else {
          // Recovered findings accompany the failed or cancelled envelope and its cause.
          const output = structuredMeta?.kind === 'review_findings.v2' && isRecordOutput(settled.toolResultOutput)
            && isRecordOutput(toolResult.output)
            ? { ...settled.toolResultOutput, ...toolResult.output }
            : settled.toolResultOutput;
          toolResult = { ...toolResult, output, meta };
        }
      }
    }
  } catch (error) { terminalizationError = error; }
  const controller = args.controllers.get(args.runId);
  // Approval replay compares occurrence identity after settlement too. Capture
  // the canonical projection before controller retirement removes its witness.
  const inputTurns = projectExecutionRunInputTurns({
    runId: args.runId, retained: existing.inputTurns, controller,
    reader: createExecutionRunOccurrenceWitnessRegistry(args.controllers).reader,
  });
  // Stop still cancels the Run. A last turn whose answer was already published can return its Task.
  const returningPublishedAnswer = existing.settleSavedTask !== undefined && existing.runClass === 'long_lived'
    && next.status === 'cancelled' && next.error === undefined
    && isExecutionRunResultSettled({ ...existing, inputTurns });
  if (returningPublishedAnswer) {
    toolResult = { output: existing.latestToolResult };
    structuredMeta = existing.structuredMeta;
  }
  const reviewContext = readExecutionRunWorkflowReviewContext(controller?.kind === 'backend' ? controller : undefined);
  // Closing a retained runtime can settle the exact output already published by
  // its last turn. Reusing that host-owned object must not repeat comment writes.
  const reusesPublishedResult = next.status === 'succeeded' && toolResult.output !== undefined
    && toolResult.output === existing.latestToolResult && structuredMeta === existing.structuredMeta;
  if (reusesPublishedResult && existing.runClass === 'long_lived' && inputTurns?.last?.result
    && isExecutionRunResultSettled({ ...existing, inputTurns })) {
    terminalEventId = deriveExecutionRunTurnAnswerId(existing.runId, inputTurns.occurrenceId, inputTurns.last.turnId);
  }
  const projected: Awaited<ReturnType<typeof materializeReviewFindings>> = reusesPublishedResult
    ? { toolResult, structuredMeta }
    : await materializeReviewFindings({ run: existing, toolResult, structuredMeta,
    expectFindings: terminalStatus === 'succeeded' || (terminalStatus === 'failed'
      && (inputStructuredMeta?.kind === 'review_findings.v2' || inputStructuredMeta?.kind === 'review_findings.v1'))
      || (structuredMeta !== inputStructuredMeta && structuredMeta?.kind === 'review_findings.v2'),
    reviewComments: args.reviewComments, ...reviewContext });
  const materializationError = next.status === 'cancelled' ? undefined : readReviewFindingsMaterializationError(projected.materialization);
  toolResult = projected.toolResult;
  if (next.error && isRecordOutput(toolResult.output) && isRecordOutput(toolResult.output.error)) {
    const resultError = ExecutionRunErrorSchema.safeParse(toolResult.output.error).data ?? next.error;
    toolResult = { ...toolResult, output: { ...toolResult.output, error: projectSharedRunError(resultError) } };
  }
  structuredMeta = projected.structuredMeta;

  if (args.reportArtifacts && (returningPublishedAnswer || (!reusesPublishedResult && next.status !== 'cancelled'))) {
    const delegate = structuredMeta?.kind === 'delegate_output.v1' ? parseDelegateOutputV1(structuredMeta.payload) : null;
    const report = delegate?.workerReport ?? SessionUpdatePostInputV1Schema.safeParse(toolResult.output).data;
    if (report && reportHasFilesToKeep(report.deliverables)
      && workerDeliverablesBelongToSessionV1(report.deliverables, existing.sessionId)) {
      const turnId = inputTurns?.current?.turnId ?? inputTurns?.last?.turnId ?? existing.callId;
      const origin = existing.launch?.launchOrigin;
      const { report: kept, eventId } = await keepReportFiles({
        report, eventId: `run-return:${existing.runId}:${turnId}`,
        by: { kind: 'execution_run', id: existing.runId, ...(existing.sessionId ? { sessionId: existing.sessionId } : {}) },
        forSessionId: origin?.kind === 'session' ? origin.sessionId : undefined,
        publicationSignal: args.reportPublicationSignal,
        ...args.reportArtifacts(existing),
      });
      if (kept !== report) {
        // Explicit Stop cancels unfinished file reports. A completed answer made of links survives the interrupted listing.
        if (!returningPublishedAnswer && args.reportPublicationSignal?.reason === explicitExecutionRunReportStop
          && report.deliverables.some(item => item.kind === 'workspace_file' || isVersionedArtifact(item))) return false;
        terminalEventId = eventId ?? terminalEventId;
        const keptReport = { ...kept, summary: kept.summary.slice(0, workerDeliverableResultMaxLengthV1(kept.deliverables, kept)) };
        if (delegate?.workerReport) {
          structuredMeta = { kind: 'delegate_output.v1', payload: { ...delegate, workerReport: keptReport } };
          toolResult = { ...toolResult, meta: { ...toolResult.meta, happier: structuredMeta } };
        } else {
          toolResult = { ...toolResult, output: keptReport };
        }
      }
    }
  }

  const resumeHandle: ExecutionRunResumeHandle | null = (() => {
    if (existing.retentionPolicy !== 'resumable') return null;
    const providerSessionId = readBackendResumableRuntimeId(args.controllers.get(args.runId) ?? null, existing.resumeHandle);
    if (typeof providerSessionId === 'string' && providerSessionId.trim().length > 0) {
      return { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(existing.backendTarget), providerSessionId };
    }
    return existing.resumeHandle ?? null;
  })();

  const ownedVendorSessionId = controller?.kind === 'backend' ? controller.backend.readOwnedVendorSessionId?.() : null;
  const { settleSavedTask, ...activeRun } = existing;
  let updated: ExecutionRunState = {
    ...activeRun,
    ...(existing.retentionPolicy === 'resumable' && settleSavedTask ? { settleSavedTask } : {}),
    ...(ownedVendorSessionId ? { ownedVendorSessionId } : {}),
    terminalOccurrenceId: terminalEventId,
    ...(inputTurns ? { inputTurns } : {}),
    status: materializationError && terminalStatus === 'succeeded' ? 'failed' : terminalStatus,
    summary: next.summary ?? existing.summary,
    finishedAtMs: next.finishedAtMs,
    error: terminalStatus === 'succeeded' && materializationError ? materializationError : next.error ?? materializationError,
    ...(structuredMeta ? { structuredMeta } : {}),
    latestToolResult: toolResult.output,
    ...(existing.retentionPolicy === 'resumable' ? { resumeHandle } : {}),
  };

  let deliverReviewRound: (() => void) | undefined;
  if (!reusesPublishedResult || updated.status !== 'succeeded' || updated.summary !== existing.summary) {
    try { deliverReviewRound = await args.reviewComments?.settleRound(updated, args.reviewRoundSettlementDelivery); }
    catch (error) {
      logger.warn('[ExecutionRun] The Review record of an ended Run could not be stored', { runId: updated.runId });
      const issue = readExecutionRunRuntimeIssue(error);
      if (updated.status === 'succeeded') {
        // The review is done: keep its answer and report beside it that its record was not stored.
        updated = { ...updated, error: projectExecutionRunError(error, { runId: args.runId }) };
      } else {
        reviewRecordError = error;
        if (updated.error && issue?.code === PAIRING_CONTENT_RELINK_REQUIRED) {
          // Surface the Review access issue while retaining the original Run failure.
          updated = { ...updated, error: { ...updated.error, runtimeIssueV1: issue } };
        }
      }
    }
  }
  // The Run drops its Discussion key. If Home was away, only the queued round write still holds it.
  if (updated.requesterReviewPorts?.holdsReviewKey) {
    updated = { ...updated, requesterReviewPorts: undefined, installedReviewCustody: 'refused' };
  }
  // Available Review writes and the transcript precede terminal observation.
  if (args.runs.get(args.runId)?.promoted === true) updated = { ...updated, promoted: true };
  const shouldPublishTranscriptMarker = profile && shouldPublishExecutionRunTranscriptMarker(profile, {
    sessionId: updated.sessionId, launchOrigin: updated.launch?.launchOrigin,
    intent: updated.intent, promoted: updated.promoted,
  });

  // A one-off Run that streams nothing writes its answer once, when it is done. Ending before that keeps the text so far.
  const textSoFar = next.status !== 'succeeded' && existing.runClass === 'bounded' && existing.sessionId !== null
    && profile && profile.transcriptMaterialization !== 'none' && controller?.kind === 'backend' && !controller.streamWriter
    ? createExecutionRunSidechainStreamText(profile)(controller.buffer, undefined, controller.turnResultContract)?.trim() : undefined;
  if (textSoFar) {
    const meta = projectSideQuestionTranscriptMeta(existing);
    try {
      await args.sendAcp(args.parentProvider, { type: 'message', message: textSoFar, sidechainId: existing.sidechainId }, meta ? { meta } : undefined);
    } catch (error) {
      logger.warn('[ExecutionRun] The text so far of an ended Run could not be stored', {
        runId: args.runId, code: projectExecutionRunError(error, { runId: args.runId }).code,
      });
    }
  }

  const mergedMeta = (() => {
    const base = toolResult.meta ? { ...toolResult.meta } : {};
    if (resumeHandle) {
      (base as any).happierExecutionRun = {
        resumeHandle,
      };
    }
    return base;
  })();
  // Retirement reuses a turn already published by the host. Republishing it
  // would hold durable settlement and native cleanup behind a retiring Home.
  if (!terminalizationError && shouldPublishTranscriptMarker && !reusesPublishedResult) {
    try {
      await args.sendAcp(
        args.parentProvider,
        {
          type: 'tool-result',
          callId: existing.callId,
          output: toolResult.output,
          id: updated.intent === 'side_question' ? updated.callId : terminalEventId,
          ...(toolResult.isError || updated.status === 'failed' ? { isError: true } : {}),
        },
        {
          retainOnPersistenceFailure: false,
          ...(updated.intent === 'side_question' ? { localId: terminalEventId } : {}),
          ...(Object.keys(mergedMeta).length > 0 ? { meta: mergedMeta } : {}),
        },
      );
    } catch {
      terminalizationError = createExecutionRunTranscriptCustodyError();
    }
  }
  if (terminalizationError) {
    if (isExecutionRunTranscriptCustodyError(terminalizationError)) {
      const publicationError = terminalizationError as ReturnType<typeof createExecutionRunTranscriptCustodyError>;
      const error = { code: publicationError.code, message: publicationError.message };
      if (updated.status === 'succeeded') {
        // The work is done: keep its answer and report beside it that the transcript row was not stored.
        updated = { ...updated, error };
        terminalizationError = undefined;
        logger.warn('[ExecutionRun] Kept a finished answer whose transcript row could not be stored', {
          runId: updated.runId, code: error.code,
        });
      } else {
        // How and why the Run ended stands; that its last row was not stored never replaces it.
        if (updated.error) {
          logger.warn('[ExecutionRun] Kept why a Run ended when its last transcript row could not be stored', {
            runId: updated.runId, code: error.code,
          });
        }
        updated = { ...updated, error: updated.error ?? error };
      }
    } else {
      const message = terminalizationError instanceof Error ? terminalizationError.message : 'Execution failed';
      const alreadyFailed = updated.status === 'failed';
      updated = {
        ...updated,
        status: 'failed',
        summary: alreadyFailed ? updated.summary : message,
        error: alreadyFailed && updated.error
          ? updated.error
          : projectExecutionRunError(terminalizationError, { runId: args.runId }),
      };
    }
  }
  args.runs.set(args.runId, updated);
  // The existing terminal signal owns this handoff. Task storage can fail independently of the Run.
  let parentWorkerUpdate: ReturnType<typeof composeExecutionRunWorkerUpdate>;
  if (settleSavedTask) {
    const taskRun = updated;
    void settlement.promise.then(() => {
      if (taskRun.status === 'failed' || taskRun.status === 'timeout') return settleSavedTask('failed');
      if (!taskRun.sessionId || (taskRun.status !== 'succeeded'
        && !(taskRun.status === 'cancelled' && returningPublishedAnswer))) return settleSavedTask();
      const workerReport = parentWorkerUpdate?.update
        ?? composeExecutionRunWorkerReport({ ...taskRun, status: taskRun.status }, taskRun.sessionId);
      const answer = projectWorkerTaskReturnV1(workerReport);
      return settleSavedTask(answer.report || answer.results ? answer : undefined);
    }).catch((error: unknown) => {
      logger.warnLocalFile('[ExecutionRun] Could not settle the saved Task of an ended Run', {
        runId: args.runId, code: readActionErrorCodeV1(error),
      });
    });
  }
  // Queue a delayed Review write behind the answer it describes.
  deliverReviewRound?.();
  await args.settleRequests?.(updated, currentController);
  args.budgetRegistry?.releaseExecutionRun(args.runId);

  const resultSizeBytes = readExecutionRunMarkerResultSizeBytes(toolResult.output);

  // Best-effort: update daemon-visible marker for machine-wide run visibility.
  const cleanupReceipt = buildExecutionRunConnectedServicesCleanupReceipt(
    updated.launch?.connectedServicesRegistration,
  );
  const { requestedConfiguration, resolvedSelection, launchOrigin } = projectExecutionRunPublicState(updated);
  parentWorkerUpdate = composeExecutionRunWorkerUpdate(updated, terminalEventId);
  const markerPayload = {
    pid: process.pid,
    ...(updated.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: updated.requesterWorkAttributionV1 } : {}),
    happySessionId: existing.sessionId,
    runId: updated.runId,
    callId: updated.callId,
    sidechainId: updated.sidechainId,
    intent: updated.intent,
    backendTarget: readBackendTargetRefV2(updated.backendTarget),
    ...(launchOrigin ? { launchOrigin } : {}),
    ...(requestedConfiguration ? { requestedConfiguration } : {}),
    ...(resolvedSelection ? { resolvedSelection } : {}),
    permissionMode: updated.permissionMode,
    approvalProfileId: updated.approvalProfileId ?? null,
    retentionPolicy: updated.retentionPolicy,
    runClass: updated.runClass,
    ioMode: updated.ioMode,
    status: updated.status,
    ...(updated.notifyParentOnCompletion === true ? { notifyParentOnCompletion: true } : {}),
    startedAtMs: updated.startedAtMs,
    updatedAtMs: next.finishedAtMs,
    finishedAtMs: next.finishedAtMs,
    ...(updated.error?.code ? { errorCode: updated.error.code } : {}),
    ...(resultSizeBytes === undefined ? {} : { resultSizeBytes }),
    ...(cleanupReceipt
      ? { executionRunConnectedServicesCleanupReceiptV1: cleanupReceipt }
      : {}),
  } as const;

  // A parent completion is durable input, not merely daemon visibility.
  await args.enqueueMarkerWrite(args.runId, async (): Promise<void> => {
    const promoted = args.runs.get(args.runId)?.promoted === true;
    await retainExecutionRunState(promoted && !updated.promoted ? { ...updated, promoted } : updated,
      parentWorkerUpdate ?? undefined);
    if (parentWorkerUpdate) await args.onWorkerUpdateRetained?.(parentWorkerUpdate);
    try {
      await writeExecutionRunMarker(markerPayload);
    } catch (error) {
      if (parentWorkerUpdate) throw error;
    }
  });

  if (terminalizationError) throw terminalizationError;
  if (reviewRecordError) throw reviewRecordError;
  return true;
  } finally {
    args.terminalMarkerWritePromises.delete(args.runId);
    if (args.runs.get(args.runId)?.status === 'running' && currentController?.terminalMarkerWritePromise === settlement.promise) {
      currentController.terminalMarkerWritePromise = undefined;
    }
    settlement.resolve();
  }
}
