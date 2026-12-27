import type { ApprovalRequestV2, StoredApprovalRequestV2 } from '../../approvals/approvalRequestV1.js';
import { ApprovalRequestV2Schema } from '../../approvals/approvalRequestV1.js';
import { ApprovalAutomaticChecksV1Schema, actionAutomationTriggerKeyV1, buildApprovalAutomaticCheckRefusal,
  type ActionAutomationResultV1, type ApprovalAutomaticChecksV1 } from '../../approvals/approvalAutomaticChecks.js';
import { settleApprovalRequestReplayInputs, resolveApprovalRequestExecutionInput } from '../../approvals/approvalRequestTransition.js';
import { projectApprovalExecutionFailureV2, readApprovalExecutionFailure } from '../../approvals/approvalExecutionFailure.js';
import { WorkflowFinalResultV1Schema, projectWorkflowFinalResultDeliverableTextV1 } from '../../workflows/workflowProgressV1.js';
import { isTerminalAutomationRunStateV3 } from '../../automations/automationRunStateV3.js';
import type { ActionExecutorContext, ActionExecuteFailure, ActionExecutorDeps } from './types.js';
import { ActionExecuteFailureSchema, APPROVAL_NOT_SUPPORTED_REASONS_V1, createApprovalNotSupportedFailureV1 } from '../actionExecutionResult.js';
import { actionAutomationAdmissionUnavailableV1, type ActionAutomationPortV1, type ActionAutomationSelectionV1,
  type ActionAutomationTriggerReferenceV1, type ActionAutomationPrivateMatchingV1 } from './actionAutomationAdmission.js';
import { createActionAutomationInvocationV1 } from './actionSettlement.js';
import { deriveActionActorV1 } from '../actionRequestAttributionV1.js';
import { resolveHostStampedAuthority } from '../invocationAuthority.js';
import { findActionSpec } from '../actionSpecs.js';
import { normalizeActionExecutorThrownError } from './resultProjection.js';
import { ActionInvokeInputSchema } from '../actionInvokeInput.js';
import { formatQualifiedPluginActionId } from '../../plugins/actions/invocation.js';

function triggerPairKey(ref: Readonly<{ automationId: string; triggerId: string }>): string {
  return `${ref.automationId.length}:${ref.automationId}:${ref.triggerId}`;
}

/** Host-local subject matching stays with selected triggers, outside the structural actor-row reference. */
function projectActorConsentReferenceV1(reference: ActionAutomationTriggerReferenceV1) {
  const { subject: _subject, ...retained } = reference;
  return retained;
}

/** Incumbent pre-read refusal, also consumed by the complete consent authority rule. */
export function hasApprovalAutomaticConsentPersonAuthorityV1(context: ActionExecutorContext): boolean {
  return resolveHostStampedAuthority(context) === 'present_user' && !context.externalActionCredential;
}

/** One authority rule for observing and authoring a person's execution-Account consent. */
export function canAuthorApprovalAutomaticConsentV1(request: Readonly<{
  automaticChecks?: ApprovalAutomaticChecksV1;
  executionOriginV1?: Readonly<{ accountId?: string }>;
}> | null, context: ActionExecutorContext, actionId: 'approval.request.get' | 'approval.request.decide'): boolean {
  if (!hasApprovalAutomaticConsentPersonAuthorityV1(context)) return false;
  const actor = deriveActionActorV1(context, actionId);
  return Boolean(request?.automaticChecks && actor?.actorKind === 'person'
    && actor.accountId === request.executionOriginV1?.accountId
    && (context.externalActionExecutionAuthorization || context.runtimeAccountId === undefined
      || context.runtimeAccountId === actor.accountId));
}

/** Viewer-local presentation; never persisted on the shared approval Artifact. */
export function readApprovalAutomaticConsentCanAllowV1(
  request: Parameters<typeof canAuthorApprovalAutomaticConsentV1>[0], context: ActionExecutorContext,
): boolean {
  return request?.automaticChecks?.consents.some(row => row.decision === 'pending') === true
    && canAuthorApprovalAutomaticConsentV1(request, context, 'approval.request.get');
}

/** Both Artifact families answer the same admitted trigger, retaining the saved actor row. */
export async function answerApprovalAutomaticConsentV1(args: Readonly<{
  artifactId: string; checks: ApprovalAutomaticChecksV1;
  answer: NonNullable<Parameters<NonNullable<ActionExecutorDeps['targetActionApprovalReplay']>>[0]['triggerConsent']>;
  context: ActionExecutorContext; executionContext: ActionExecutorContext; port?: ActionAutomationPortV1;
}>): Promise<ApprovalAutomaticChecksV1 | ActionExecuteFailure> {
  const key = actionAutomationTriggerKeyV1(args.answer);
  const selected = args.checks.selected.find(row => actionAutomationTriggerKeyV1(row) === key);
  const previous = args.checks.consents.find(row => actionAutomationTriggerKeyV1(row) === key);
  if (!selected || previous?.decision !== 'pending') return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  let actorConsent: import('./actionAutomationAdmission.js').ActionAutomationTriggerReferenceV1 | undefined;
  if (args.answer.decision === 'allow') {
    if (!args.port?.allowConsent) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    try {
      actorConsent = await args.port.allowConsent({ selection: { ...selected, consent: {
        status: previous.actorConsent ? 'stale' : 'missing', ...(previous.actorConsent ? { row: previous.actorConsent } : {}) } },
        context: args.context, executionContext: args.executionContext,
        decisionInput: { artifactId: args.artifactId, decision: 'approve', triggerConsent: { ...args.answer, decision: 'allow' } } });
    } catch (error) {
      return { ok: false, ...normalizeActionExecutorThrownError(error, 'automatic_consent') };
    }
  }
  return { ...args.checks,
    notices: args.answer.decision === 'skip' ? [...args.checks.notices, {
      code: 'action_automation_skipped', reason: 'consentSkipped',
      automationId: selected.automationId, triggerId: selected.triggerId, workflowId: selected.workflowId,
    }] : args.checks.notices,
    consents: args.checks.consents.map(row => actionAutomationTriggerKeyV1(row) === key
    ? { ...row, decision: args.answer.decision,
      actorConsent: actorConsent ? projectActorConsentReferenceV1(actorConsent) : undefined } : row) };
}

/** Original admitted placement/selection, separate from the deciding caller's identity. */
export function restoreApprovalAutomaticContextV1(request: Readonly<{
  executionOriginV1?: StoredApprovalRequestV2['executionOriginV1']; automaticChecks?: ApprovalAutomaticChecksV1;
}>, actionId: string, context: ActionExecutorContext, port?: ActionAutomationPortV1): ActionExecutorContext {
  const origin = request.executionOriginV1;
  const selection = readApprovalAutomaticSelectionV1(request);
  if (!selection) return context;
  const retained = origin ? { ...context, actionRequestId: origin.requestId,
    authority: origin.authority, surface: origin.surface, actionCaller: origin.caller,
    defaultSessionId: origin.sessionId, defaultSessionMachineId: origin.machineId,
    externalActionTarget: origin.target, admittedOperandMachineId: origin.machineId,
    admittedMachineTarget: undefined, agentStartContext: undefined } : context;
  const continuation = { actionId, context: retained, selection, notices: request.automaticChecks?.notices };
  const continued = context.actionAutomationAdmission?.continue(continuation);
  if (continued) return { ...retained, actionAutomationAdmission: continued };
  const matching = selection.after.length && findActionSpec(actionId)?.completion ? { ...selection, after: [] } : selection;
  const pendingMatching = matching.before.length || matching.after.length ? port?.prepareMatching?.(matching, retained) : undefined;
  const privateMatching: ActionAutomationPrivateMatchingV1 | undefined = pendingMatching
    ? (evidence, selected) => pendingMatching.then(match => match(evidence, selected))
    : undefined;
  const matchedSelection = privateMatching ? { ...selection, privateMatching } : selection;
  return port ? { ...retained, actionAutomationAdmission: createActionAutomationInvocationV1({
    ...continuation, selection: matchedSelection, port,
  }) } : retained;
}

/** Capture the already-selected snapshot at either prepared Action owner. */
export function createApprovalAutomaticChecksV1(selection: ActionAutomationSelectionV1, humanApprovalRequired: boolean): ApprovalAutomaticChecksV1 {
  const selected = [...selection.before, ...selection.after];
  return ApprovalAutomaticChecksV1Schema.parse({ phase: 'consent', humanApprovalRequired,
    subjects: selection.subjects, selectionStatus: selection.status, notices: selection.notices ?? [],
    selected: selected.map(({ consent: _consent, ownDefinitionEnvelope: _privateEnvelope, ...row }) => row),
    consents: selected.filter(row => row.consent).map(row => ({ automationId: row.automationId, triggerId: row.triggerId,
      decision: row.consent?.status === 'current' ? 'allow' : 'pending',
      ...(row.consent?.review ? { review: row.consent.review } : {}),
      ...(row.consent?.row ? { actorConsent: projectActorConsentReferenceV1(row.consent.row) } : {}) })), runs: [], results: [] });
}

/** Rebuild only the admitted selection, including saved actor consent; never select again. */
export function readApprovalAutomaticSelectionV1(request: Readonly<{ automaticChecks?: ApprovalAutomaticChecksV1 }>): ActionAutomationSelectionV1 | undefined {
  const checks = request.automaticChecks;
  if (!checks) return undefined;
  const consentByKey = new Map<string, typeof checks.consents[number]>();
  for (const consent of checks.consents) {
    consentByKey.set(triggerPairKey(consent), consent);
  }
  const selected = [];
  for (const row of checks.selected) {
    const consent = consentByKey.get(triggerPairKey(row));
    if (consent?.decision === 'skip') continue;
    selected.push(consent ? { ...row, consent: { status: consent.actorConsent ? consent.decision === 'allow' ? 'current' as const : 'stale' as const : 'missing' as const,
      ...(consent.review ? { review: consent.review } : {}),
      ...(consent.actorConsent ? { row: consent.actorConsent } : {}) } } : row);
  }
  return { status: checks.selectionStatus, subjects: checks.subjects, notices: checks.notices,
    before: selected.filter(row => row.phase === 'before'), after: selected.filter(row => row.phase === 'after') };
}

type AutomaticApprovalRecord = Pick<StoredApprovalRequestV2, 'status' | 'updatedAtMs' | 'decision' | 'automaticChecks'>;
export type ApprovalAutomaticContinuationResultV1<Request> = Readonly<{ kind: 'pending' | 'approved'; request: Request }>
  | Readonly<{ kind: 'refused'; request: Request; failure: ActionExecuteFailure }> | ActionExecuteFailure;

/** Named package boundary keeps the two Artifact adapters' declarations bounded. */
export interface ApprovalAutomaticContinuationV1<Read extends AutomaticApprovalRecord, Write extends Read = Read> {
  admit(artifactId: string, request: Write, context: ActionExecutorContext): Promise<Write | ActionExecuteFailure>;
  admit(artifactId: string, request: Read, context: ActionExecutorContext): Promise<Read | ActionExecuteFailure>;
  resume(artifactId: string, request: Read, context: ActionExecutorContext): Promise<ApprovalAutomaticContinuationResultV1<Read>>;
  cancel(request: Read, context: ActionExecutorContext, exceptRunId?: string): Promise<void>;
  write(artifactId: string, request: Read, context: ActionExecutorContext): Promise<ActionExecuteFailure | null>;
}

/** One pending engine; each incumbent Artifact family retains its own subject/CAS writer. */
export function createApprovalAutomaticContinuationV1<Read extends AutomaticApprovalRecord, Write extends Read>(owner: Readonly<{
  actionAutomations?: ActionAutomationPortV1;
  parse(input: unknown): Write;
  invocation(request: Read): Readonly<{ actionId: string; input: unknown }> | ActionExecuteFailure;
  read?: (artifactId: string, request: Read) => Promise<Read | null>;
  write(artifactId: string, request: Read, context: ActionExecutorContext): Promise<ActionExecuteFailure | null>;
  refusal(request: Read, updatedAtMs: number, checks: ApprovalAutomaticChecksV1, failure: ActionExecuteFailure): Write;
  readFailure(request: Read): ActionExecuteFailure | null;
}>): ApprovalAutomaticContinuationV1<Read, Write> {
  const waitingRuns = (request: Read) => {
    const checks = request.automaticChecks;
    if (!checks || checks.runs.length === 0) return [];
    const waitingSelected = new Set<string>();
    for (const selected of checks.selected) {
      if (selected.phase === 'before' && selected.mode !== 'notify') waitingSelected.add(triggerPairKey(selected));
    }
    return checks.runs.filter(run => waitingSelected.has(triggerPairKey(run)));
  };
  const cancel = async (request: Read, context: ActionExecutorContext, exceptRunId?: string) => {
    await Promise.allSettled(waitingRuns(request).filter(run => run.runId !== exceptRunId)
      .map(run => owner.actionAutomations?.cancel?.({ run, context })));
  };
  const write = owner.write;

  /** The next value includes a human/consent answer, but has not been written yet. */
  function admit(artifactId: string, request: Write,
    context: ActionExecutorContext): Promise<Write | ActionExecuteFailure>;
  function admit(artifactId: string, request: Read,
    context: ActionExecutorContext): Promise<Read | ActionExecuteFailure>;
  async function admit(artifactId: string, request: Read,
    context: ActionExecutorContext): Promise<Read | ActionExecuteFailure> {
    const checks = request.automaticChecks;
    if (!checks || checks.phase !== 'consent' || checks.humanApprovalRequired && !checks.humanDecision
      || checks.consents.some(consent => consent.decision === 'pending')) return request;
    const selected = readApprovalAutomaticSelectionV1(request)?.before ?? [];
    if (selected.length === 0) return owner.parse({ ...request, status: 'approved',
      ...(checks.humanDecision ? { decision: checks.humanDecision } : {}), automaticChecks: { ...checks, phase: 'passed' } });
    if (!owner.actionAutomations?.start) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    const admitted = owner.invocation(request);
    if ('ok' in admitted) return admitted;
    const started = await owner.actionAutomations.start({ selected, ...admitted, context, approvalArtifactId: artifactId });
    const updatedAtMs = Math.max(Date.now(), request.updatedAtMs);
    if (started.notEvaluated) {
      return owner.parse({ ...request, updatedAtMs, status: 'approved',
        ...(checks.humanDecision ? { decision: checks.humanDecision } : {}),
        automaticChecks: { ...checks, phase: 'passed', notices: [...checks.notices,
          { code: 'action_automations_not_checked', reason: started.notEvaluated }] } });
    }
    const waiting = selected.filter(row => row.phase === 'before' && row.mode !== 'notify');
    const startedRunKeys = new Set(started.runs.map(triggerPairKey));
    const excludedNoticeKeys = new Set<string>();
    for (const notice of started.notices) {
      if (notice.code === 'action_automation_skipped'
        && (notice.reason === 'conditionNotMatched' || notice.reason === 'causeSuppressed')) {
        excludedNoticeKeys.add(triggerPairKey(notice));
      }
    }
    const unavailable = waiting.find(row => {
      const key = triggerPairKey(row);
      return !startedRunKeys.has(key) && !excludedNoticeKeys.has(key);
    });
    if (unavailable) {
      // A selected wait can be absent only when its condition or the occurrence owner excluded it.
      await cancel({ ...request, automaticChecks: { ...checks, runs: started.runs } }, context);
      const reason = started.notices.find(notice => notice.code === 'action_automation_skipped'
        && actionAutomationTriggerKeyV1(notice) === actionAutomationTriggerKeyV1(unavailable))?.reason;
      return owner.refusal(request, updatedAtMs, { ...checks, phase: 'refused' }, {
        ...actionAutomationAdmissionUnavailableV1('selection_unavailable'),
        details: { kind: 'automatic_check_start_refusal', automationId: unavailable.automationId,
          triggerId: unavailable.triggerId, reason: reason ?? 'start_unavailable' },
      });
    }
    return owner.parse({ ...request, updatedAtMs,
      automaticChecks: { ...checks, phase: 'checking', runs: [...checks.runs, ...started.runs],
        notices: [...checks.notices, ...started.notices] } });
  }

  const resume = async (artifactId: string, request: Read, context: ActionExecutorContext): Promise<ApprovalAutomaticContinuationResultV1<Read>> => {
    const checks = request.automaticChecks;
    if (request.status === 'failed' && checks?.phase === 'refused') {
      const failure = owner.readFailure(request);
      if (failure) return { kind: 'refused', request, failure };
    }
    if (!checks || request.status !== 'open' || checks.phase !== 'checking') {
      return { kind: request.status === 'approved' ? 'approved' : 'pending', request };
    }
    const runs = waitingRuns(request);
    const wait = owner.actionAutomations?.wait;
    if (runs.length && !wait) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    let refused = false;
    const results = wait ? await Promise.all(runs.map(async (run): Promise<ActionAutomationResultV1> => {
      const observed = await wait({ run, context }).catch((error: unknown) => {
        if (context.signal?.aborted) throw error;
        const { errorCode } = normalizeActionExecutorThrownError(error, 'approval.check.wait');
        return { state: undefined, errorCode, finalResult: undefined, resultId: undefined };
      });
      const finalResult = WorkflowFinalResultV1Schema.safeParse(observed.finalResult);
      const reason = finalResult.success ? projectWorkflowFinalResultDeliverableTextV1(finalResult.data) : null;
      const outcome = observed.state === 'succeeded' ? 'passed'
        : observed.state === 'failed' ? 'failed' : observed.state === 'cancelled' ? 'canceled' : 'unavailable';
      const selection = checks.selected.find(row => actionAutomationTriggerKeyV1(row) === actionAutomationTriggerKeyV1(run));
      // An observed settlement without a verdict can be overridden. A lost observation
      // does not prove the check ended, and a person's Stop must still refuse.
      const settled = observed.state === 'interrupted'
        || (observed.state !== undefined && isTerminalAutomationRunStateV3(observed.state));
      const mayOverride = settled && outcome !== 'canceled' && selection?.onFailure === 'ask';
      if (!refused && outcome !== 'passed' && !mayOverride) {
        refused = true;
        await cancel(request, context, run.runId);
      }
      return { ...run, outcome, ...(observed.resultId ? { resultId: observed.resultId } : {}),
        ...(outcome === 'passed' ? {} : { reason: reason || observed.errorCode || 'workflow_failed' }) };
    })) : [];
    // A person's cancellation or another continuation's settlement owns the same Artifact CAS.
    if (owner.read) {
      const latest = await owner.read(artifactId, request);
      if (!latest) return { ok: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
      if (latest.status === 'canceled') return { ok: false, effectAttempted: false,
        errorCode: 'approval_canceled', error: 'approval_canceled' };
      if (latest.status === 'rejected') return { ok: false, effectAttempted: false,
        errorCode: 'approval_rejected', error: 'approval_rejected' };
      if (latest.status !== 'open') {
        const failure = owner.readFailure(latest);
        return failure ?? { kind: latest.status === 'approved' ? 'approved' : 'pending', request: latest };
      }
    }
    const failed = results.filter(result => result.outcome !== 'passed');
    const updatedAtMs = Math.max(Date.now(), request.updatedAtMs);
    if (failed.length === 0) {
      const next = owner.parse({ ...request, status: 'approved', updatedAtMs,
        ...(checks.humanDecision ? { decision: checks.humanDecision } : {}),
        automaticChecks: { ...checks, phase: 'passed', results } });
      const failure = await write(artifactId, next, context);
      return failure ?? { kind: 'approved', request: next };
    }
    if (!refused) {
      const next = owner.parse({ ...request, updatedAtMs,
        automaticChecks: { ...checks, phase: 'override', results } });
      const failure = await write(artifactId, next, context);
      return failure ?? { kind: 'pending', request: next };
    }
    const failure = buildApprovalAutomaticCheckRefusal(failed);
    const next = owner.refusal(request, updatedAtMs, { ...checks, phase: 'refused', results }, failure);
    const writeFailure = await write(artifactId, next, context);
    return writeFailure ?? { kind: 'refused', request: next, failure };
  };
  return { admit, resume, cancel, write };
}

/** Contributed Actions retain their qualified identity behind the stored invocation wrapper. */
export function readApprovalAutomaticActionIdV1(request: Pick<StoredApprovalRequestV2, 'actionId' | 'actionArgs'>): string {
  const invocation = request.actionId === 'action.invoke' ? ActionInvokeInputSchema.safeParse(request.actionArgs) : null;
  return invocation?.success ? formatQualifiedPluginActionId(invocation.data.action) : request.actionId;
}

/** Existing Action Artifact ownership adapter; no internal stored-read revalidation. */
export function createAutomaticApprovalContinuation(deps: Pick<ActionExecutorDeps,
  'approvalsUpdate' | 'approvalsGet' | 'actionAutomations'>, writeApprovedDecision: (
    artifactId: string, request: StoredApprovalRequestV2, serverId: string, context: ActionExecutorContext,
  ) => Promise<ActionExecuteFailure | null>): ApprovalAutomaticContinuationV1<StoredApprovalRequestV2, ApprovalRequestV2> {
  return createApprovalAutomaticContinuationV1<StoredApprovalRequestV2, ApprovalRequestV2>({
    get actionAutomations() { return deps.actionAutomations; },
    parse: input => ApprovalRequestV2Schema.parse(input),
    invocation: request => {
      const admitted = resolveApprovalRequestExecutionInput({ ...request, decision: request.automaticChecks?.humanDecision });
      return admitted.ok ? { actionId: readApprovalAutomaticActionIdV1(request), input: admitted.input } : admitted;
    },
    ...(deps.approvalsGet ? { read: async (artifactId: string, request: StoredApprovalRequestV2) => {
      const latest = await deps.approvalsGet!({ artifactId, serverId: request.executionOriginV1.serverId });
      return latest?.v === 2 ? latest : null;
    } } : {}),
    write: async (artifactId, request, context) => {
      if (request.status === 'approved') return writeApprovedDecision(artifactId, request, request.executionOriginV1.serverId, context);
      if (!deps.approvalsUpdate) return createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.continuationUnavailable);
      const response = await deps.approvalsUpdate({ artifactId, request, serverId: request.executionOriginV1.serverId, context });
      const failure = ActionExecuteFailureSchema.safeParse(response);
      return failure.success ? failure.data : null;
    },
    refusal: (request, updatedAtMs, checks, failure) => ApprovalRequestV2Schema.parse({
      ...settleApprovalRequestReplayInputs({ ...request, automaticChecks: checks }), status: 'failed', updatedAtMs,
      execution: projectApprovalExecutionFailureV2({ request, executedAtMs: updatedAtMs, effectAttempted: false, failure }),
    }),
    readFailure: readApprovalExecutionFailure,
  });
}
