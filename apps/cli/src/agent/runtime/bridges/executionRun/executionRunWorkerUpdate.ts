import { createHash } from 'node:crypto';

import { WorkerUpdateV1Schema, composeExecutionRunWorkerUpdateV1, SessionUpdatePostInputV1Schema, workerDeliverableResultMaxLengthV1, workerDeliverablesBelongToSessionV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { formatHelperQuietForLead, projectHelperQuietFacts, type HelperQuietEvidence } from '@/agent/runtime/session/activity/helperQuietDeadline';
import type { RetainedExecutionRunWorkerUpdate } from '@/daemon/executionRunRegistry';
import type { ExecutionRunState } from './executionRunTypes';
import { readExecutionRunWorkAuthority } from './takeExecutionRunInput';
import { resolveWorkerUpdateFollowDeliveryV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { readSessionRuntimeFailureCause, readSessionRuntimeIssueCode, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectSharedActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { parseDelegateOutputV1, type DelegateOutputV1 } from '@happier-dev/protocol/messages/structured/delegateOutputV1';
import { SESSION_RUNTIME_ISSUE_PREVIEW_BY_SOURCE } from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';
import { projectRuntimeIssueForServer, readNativeFailureReason } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';

/** An end that returns an already published turn shares that answer's identity. */
export function deriveExecutionRunTurnAnswerId(runId: string, occurrenceId: string, turnId: string): string {
  return `run-turn:${createHash('sha256').update(JSON.stringify([runId, occurrenceId, turnId])).digest('hex')}`;
}

/** The transcript identity shared by parent reports, Follow outcomes and retained Run settlement. */
const terminalWorkerUpdatePrefix = 'execution-run-worker-update:';
export function deriveExecutionRunWorkerUpdateLocalId(terminalEventId: string): string {
  return terminalWorkerUpdatePrefix + terminalEventId;
}

const isExecutionRunTerminalWorkerUpdateId = (localId: string): boolean => localId.startsWith(terminalWorkerUpdatePrefix);

export function readExecutionRunTerminalWorkerUpdateOccurrenceId(localId: string): string | undefined {
  return isExecutionRunTerminalWorkerUpdateId(localId) ? localId.slice(terminalWorkerUpdatePrefix.length) : undefined;
}

/** Recovery facts and the diagnostics already shown in the Run's record. */
function projectWorkerRuntimeIssue(issue: SessionRuntimeIssueV1): SessionRuntimeIssueV1 {
  const metadata = projectSessionRuntimeIssueMetadataV1(issue);
  const published = projectRuntimeIssueForServer(issue);
  const { teamCredential } = published;
  const { finiteCommandFailure } = published.failureCause ?? {};
  const actionCause = projectSharedActionFailureCauseV1(published.failureCause?.actionCause);
  const reason = readNativeFailureReason(issue, published)?.reason;
  return {
    ...metadata,
    ...(teamCredential ? { teamCredential } : {}),
    ...(metadata.failureCause ? { failureCause: {
      ...metadata.failureCause,
      ...(actionCause ? { actionCause } : {}),
      ...(finiteCommandFailure ? { finiteCommandFailure } : {}),
      ...(reason ? { providerErrorMessage: reason } : {}),
    } } : {}),
  };
}

/** What a delegated Run delivered, in reading order. A deliverable that only repeats the summary adds nothing. */
function composeDelegateAnswer({ summary, deliverables }: DelegateOutputV1): string {
  return [summary, ...deliverables.filter(item => item.details || item.title !== summary)
    .flatMap(item => [`**${item.title}**`, ...(item.details ? [item.details] : [])])].join('\n\n');
}

const quietWorkerUpdatePrefix = 'execution-run-quiet:';
export function isExecutionRunQuietWorkerUpdateId(localId: string): boolean {
  return localId.startsWith(quietWorkerUpdatePrefix);
}

function startedBy(run: ExecutionRunState) {
  const attribution = run.launch?.actionRequestAttributionV1;
  return { ...(attribution ? { actionRequestAttributionV1: attribution } : {}),
    causalPermissionAuthority: readExecutionRunWorkAuthority(run, run.launch?.workPermissionAuthority) };
}

export function composeExecutionRunQuietWorkerUpdate(
  run: ExecutionRunState, occurrenceId: string, evidence: HelperQuietEvidence,
): RetainedExecutionRunWorkerUpdate | null {
  if (!run.sessionId) return null;
  const update = WorkerUpdateV1Schema.parse({
    v: 1, workerKind: 'execution_run', workerId: run.runId, ownerState: 'running', wake: 'quiet',
    headline: 'Background run is quiet', result: formatHelperQuietForLead(evidence), quietV1: projectHelperQuietFacts(evidence),
    transcriptPointer: { kind: 'execution_run', sessionId: run.sessionId, runId: run.runId },
    canInspect: run.retentionPolicy === 'resumable',
  });
  return { sessionId: run.sessionId, localId: quietWorkerUpdatePrefix + occurrenceId, update,
    ...startedBy(run), ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}), wakeParent: true };
}

/** The answer used by the parent report and by Work's saved Task. */
export function composeExecutionRunWorkerReport(
  run: ExecutionRunState & { status: Exclude<ExecutionRunState['status'], 'running'> },
  sessionId: string, launchedByParentSession = false,
) {
  const failed = run.status === 'failed' || run.status === 'timeout';
  const failure = run.error;
  const failureCode = readSessionRuntimeIssueCode(failure?.code);
  // A start refused before the Agent ran has no runtime issue; its typed reason travels as the cause.
  const refusalCause = failure && !failure.runtimeIssueV1 && failure.details && 'reason' in failure.details
    ? readSessionRuntimeFailureCause({ code: failure.code, reason: failure.details.reason }, 'client_start') : undefined;
  const runtimeIssueV1: SessionRuntimeIssueV1 | undefined = failed
    ? failure?.runtimeIssueV1 ?? {
      v: 1, scope: 'primary_session', status: 'failed', source: 'unknown',
      occurredAt: run.finishedAtMs ?? run.startedAtMs,
      code: failureCode ?? 'execution_run_failed',
      ...(refusalCause ? { failureCause: refusalCause } : {}),
    } : undefined;
  const delegateOutput = run.structuredMeta?.kind === 'delegate_output.v1'
    ? parseDelegateOutputV1(run.structuredMeta.payload) : null;
  const delegateReport = delegateOutput?.workerReport;
  const candidate = delegateReport ?? SessionUpdatePostInputV1Schema.safeParse(run.latestToolResult).data;
  const report = candidate && workerDeliverablesBelongToSessionV1(candidate.deliverables, sessionId) ? candidate : null;
  const deliverables = report?.deliverables;
  const summary = run.latestToolResult && typeof run.latestToolResult === 'object'
    && 'summary' in run.latestToolResult && typeof run.latestToolResult.summary === 'string'
    ? run.latestToolResult.summary : null;
  // A Run error can be mirrored in the tool envelope and summary. A validated
  // worker report carries its own authored output separately from that error.
  const error = runtimeIssueV1 ? {
    code: failureCode ?? runtimeIssueV1.code ?? 'execution_run_failed',
    message: (failure?.code === 'invalid_output' ? failure.message : undefined)
      ?? SESSION_RUNTIME_ISSUE_PREVIEW_BY_SOURCE[runtimeIssueV1.source],
  } : undefined;
  // A later turn's answer replaces the summary while the Run keeps the earlier delegate output.
  const delegateAnswer = !failed && delegateOutput && delegateOutput.summary === summary ? composeDelegateAnswer(delegateOutput) : null;
  const result = delegateAnswer !== null ? delegateAnswer : report ? report.summary : failed ? (launchedByParentSession ? error?.message : undefined)
    : typeof run.latestToolResult === 'string' ? run.latestToolResult
    : summary ?? (run.latestToolResult !== undefined ? JSON.stringify(run.latestToolResult) ?? ''
      : run.summary ?? '');
  const resultMaxLength = workerDeliverableResultMaxLengthV1(deliverables);
  const resumeHandle = launchedByParentSession ? run.resumeHandle : undefined;
  const executionRunOutcome = error || resumeHandle ? {
    ...(error ? { error } : {}),
    ...(resumeHandle ? { resumeHandle } : {}),
  } : undefined;
  return composeExecutionRunWorkerUpdateV1({
    runId: run.runId, sessionId, status: run.status,
    ...(runtimeIssueV1 ? { runtimeIssueV1: projectWorkerRuntimeIssue(runtimeIssueV1) } : {}),
    ...(executionRunOutcome ? { executionRunOutcome } : {}),
    ...(run.effectiveEngine ? { engine: run.effectiveEngine } : {}),
    ...(result === undefined ? {} : { result: result.slice(0, resultMaxLength) }),
    ...(deliverables ? { deliverables } : {}),
    ...(report?.deviations === undefined ? {} : { deviations: report.deviations }),
    ...(report?.nextStep === undefined ? {} : { nextStep: report.nextStep }),
    ...(result !== undefined && result.length > resultMaxLength ? { truncated: true } : {}),
    canInspect: run.retentionPolicy === 'resumable',
  });
}

/** A projection of canonical terminal Run state; no additional result or status owner. */
export function composeExecutionRunWorkerUpdate(run: ExecutionRunState, terminalEventId: string): RetainedExecutionRunWorkerUpdate | null {
  if (!run.sessionId || run.status === 'running' || run.notifyParentOnCompletion === false) return null;
  const origin = run.launch?.launchOrigin;
  const launchedByParentSession = origin?.kind === 'session' && origin.sessionId === run.sessionId && !run.parentRunId;
  // A side question asked beside the conversation is answered in its own panel.
  if (launchedByParentSession && run.intent === 'side_question') return null;
  if (!launchedByParentSession && !run.parentRunId && run.notifyParentOnCompletion !== true) return null;
  const update = composeExecutionRunWorkerReport({ ...run, status: run.status }, run.sessionId, launchedByParentSession);
  const localId = deriveExecutionRunWorkerUpdateLocalId(terminalEventId);
  const returnAuthority = { ...startedBy(run),
    ...(run.finishedAtMs === undefined ? {} : { finishedAtMs: run.finishedAtMs }) };
  // Follow controls observation. An admitted starter owns the completion.
  if (launchedByParentSession || run.parentRunId) return { sessionId: run.sessionId, localId, update,
    ...returnAuthority, ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}), wakeParent: true };
  // Only retained predecessor runs lack a captured policy. New starts bind it
  // before any native effect; failure to read fresh defaults cannot reach here.
  const runReportPolicy = run.runReportPolicy ?? { preset: 'important' as const };
  const delivery = resolveWorkerUpdateFollowDeliveryV1({ update, policies: [runReportPolicy], ownWorker: run.runClass === 'bounded' });
  if (!delivery?.selected) return null;
  return { sessionId: run.sessionId, localId, update, ...returnAuthority, wakeParent: delivery.session.wake };
}

export function shouldWakeParentForExecutionRunUpdate(input: RetainedExecutionRunWorkerUpdate): boolean {
  // Previously retained reports carry their captured policy instead of the admitted route.
  return input.wakeParent ?? (resolveWorkerUpdateFollowDeliveryV1({
    update: input.update, policies: [input.runReportPolicy ?? { preset: 'important' }],
  })?.session.wake === true);
}
