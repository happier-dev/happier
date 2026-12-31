import type { TargetActionApprovalRequestV1 } from '../approvals/targetActionApprovalRequestV1.js';
import type { TargetActionApprovalTransitionOptions } from '../approvals/targetActionApprovalRequestTransition.js';
import { isJsonObject, type JsonObject } from '../json/strictJsonValue.js';
import { isSavedDataApprovalRefusal, isTargetActionApprovalInputEdit, projectTargetActionApprovalInvocationV1, TargetActionApprovalRequestV1Schema } from '../approvals/targetActionApprovalRequestV1.js';
import { admitApprovalRequesterDecisionV1 } from '../approvals/approvalRequestV1.js';
import { isApiTokenGrantTargetMemberV1 } from '../auth/apiTokenGrant.js';
import { withActionAutomationNoticesV1, type ActionExecuteFailure, type ActionExecuteResult } from './actionExecutionResult.js';
import { withActionFailureCauseDiagnostic } from './executor/actionFailureDiagnostic.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './executor/types.js';
import { resolveApprovalRequestApproveAdmission } from './actionApprovalPresentation.js';
import { getSharedBlockingApprovalCoordinator } from './blockingApprovalCoordinator.js';
import { deriveActionActorV1 } from './actionRequestAttributionV1.js';
import { resolveHostStampedAuthority } from './invocationAuthority.js';
import { readRpcErrorCode } from '../rpc/errors.js';
import { readRecord } from '../inputs/inputRecords.js';
import { ApprovalStaleFailureDetailsSchema, buildApprovalOriginFailure } from '../approvals/approvalStaleReason.js';
import { resolveApprovalExecutor } from '../approvals/resolveApprovalExecutor.js';
import { createApprovalAutomaticContinuationV1, answerApprovalAutomaticConsentV1, restoreApprovalAutomaticContextV1 } from './executor/automaticApprovalContinuation.js';
import type { ApprovalAutomaticContinuationV1 } from './executor/automaticApprovalContinuation.js';
import { readApprovalExecutionFailure } from '../approvals/approvalExecutionFailure.js';
import type { ActionAutomationPortV1 } from './executor/actionAutomationAdmission.js';
import { withApprovalResultDeliveryV1 } from './executor/approvalResults.js';
import { normalizeActionExecutorThrownError } from './executor/resultProjection.js';
import { isApprovalRequestExecutionApproved, isApprovedTargetActionUnclaimed } from '../approvals/approvalAutomaticChecks.js';

/** The existing target Artifact uses the same pending engine as built-in Actions. */
export function createTargetActionAutomaticContinuationV1(deps: Readonly<{
  actionAutomations?: ActionAutomationPortV1;
  read(artifactId: string): Promise<TargetActionApprovalRequestV1 | null>;
  update(args: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1; context?: ActionExecutorContext }>): Promise<TargetActionApprovalUpdateResult>;
}>): ApprovalAutomaticContinuationV1<TargetActionApprovalRequestV1> {
  return createApprovalAutomaticContinuationV1<TargetActionApprovalRequestV1, TargetActionApprovalRequestV1>({
    actionAutomations: deps.actionAutomations,
    parse: input => TargetActionApprovalRequestV1Schema.parse(input),
    invocation: request => {
      const proposed = request.automaticChecks?.humanDecision?.narrowedInput;
      return { actionId: request.qualifiedActionId, input: isJsonObject(proposed) && isJsonObject(request.input)
        ? { ...request.input, ...proposed } : request.input };
    },
    read: artifactId => deps.read(artifactId),
    write: async (artifactId, request, context) => {
      const updated = await deps.update({ artifactId, request, context });
      return updated.ok ? null : { ok: false, errorCode: updated.errorCode, error: updated.error ?? updated.errorCode };
    },
    refusal: (request, updatedAtMs, automaticChecks, refused) => TargetActionApprovalRequestV1Schema.parse({
      ...request, status: 'failed', updatedAtMs, automaticChecks,
      execution: { executedAtMs: updatedAtMs, ...refused },
    }),
    readFailure: readApprovalExecutionFailure,
  });
}

export type TargetActionApprovalUpdateResult = Readonly<
  { ok: true } | { ok: false; errorCode: string; error?: string }
>;

export function buildTargetActionApprovalDecisionResult(request: TargetActionApprovalRequestV1): ActionExecuteResult {
  const withNotices = (result: ActionExecuteResult) => withActionAutomationNoticesV1(result, request.automaticChecks?.notices);
  if (request.status === 'outcome_unknown') return withNotices(failure('approval_execution_outcome_unknown'));
  if (resolveApprovalExecutor(request).kind === 'live_invocation' && request.execution?.effectAttempted === false
    && request.execution.errorCode === 'approval_origin_unavailable') {
    const details = ApprovalStaleFailureDetailsSchema.safeParse(request.execution.details);
    if (details.success && details.data.reason === 'live_invocation_unavailable') {
      return withNotices(buildApprovalOriginFailure(details.data.reason));
    }
  }
  return withNotices({ ok: true, result: { ok: true, status: request.status,
    ...(request.execution === undefined ? {} : { execution: request.execution }) } });
}

function failure(errorCode: string, error = errorCode): ActionExecuteResult {
  return { ok: false, errorCode, error };
}

/** Return a finished request's result to its asking Session, and keep the receipt beside the unchanged record. */
export async function publishTargetActionApprovalResult(args: Readonly<{
  artifactId: string; request: TargetActionApprovalRequestV1 | null; result: ActionExecuteResult;
  update: (args: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1 }>) => Promise<TargetActionApprovalUpdateResult>;
  publishResult: Parameters<NonNullable<ActionExecutorDeps['targetActionApprovalReplay']>>[0]['publishResult'];
}>): Promise<ActionExecuteResult> {
  const { artifactId, request, update } = args;
  if (!request) return args.result;
  return withApprovalResultDeliveryV1(args.result, await args.publishResult?.({ artifactId, request,
    writeDelivery: delivery => update({ artifactId, request: { ...request, delivery } }) }));
}

/** One target-Action decision owner; host adapters supply Artifact custody and durable execution. */
export function createTargetActionApprovalDecision(deps: Readonly<{
  actionAutomations?: ActionAutomationPortV1;
  read: (artifactId: string, initialRead?: Readonly<{ request: unknown }>) => Promise<TargetActionApprovalRequestV1 | null>;
  update: (args: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1; context?: ActionExecutorContext;
    transition?: TargetActionApprovalTransitionOptions }>) => Promise<TargetActionApprovalUpdateResult>;
  now?: () => number;
  /** Only the original execution host can make a process-local liveness assertion. */
  hasLiveInvocation?: (artifactId: string) => boolean;
  /** A streamed approval operand stays open while the original invocation consumes it. */
  hasDecisionCollectionContinuation?: (
    authorization: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>,
    origin: TargetActionApprovalRequestV1['executionOriginV1'],
  ) => boolean;
  isRequesterSourceCurrent?: (request: TargetActionApprovalRequestV1, signal?: AbortSignal) => Promise<boolean>;
  prepareApprovalEdit?: (request: TargetActionApprovalRequestV1, input: JsonObject, signal?: AbortSignal) =>
    Promise<JsonObject | null>;
  executeApproved?: (args: Readonly<{
    artifactId: string;
    request: TargetActionApprovalRequestV1;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
    persist: (request: TargetActionApprovalRequestV1, transition?: TargetActionApprovalTransitionOptions) =>
      Promise<ActionExecuteResult | null>;
    nextTimestamp: (request: TargetActionApprovalRequestV1) => number;
  }>) => Promise<ActionExecuteResult>;
}>): (args: Parameters<NonNullable<ActionExecutorDeps['targetActionApprovalReplay']>>[0],
  settingsRefusal?: ActionExecuteFailure) => Promise<ActionExecuteResult | null> {
  return async (args, settingsRefusal) => {
    // The finished request is the last one this decision read or wrote.
    const held: { request: TargetActionApprovalRequestV1 | null; wrote: boolean } = { request: null, wrote: false };
    const result = await createDecision({ ...deps,
      read: async (artifactId, initialRead) => held.request = await deps.read(artifactId, initialRead),
      update: async update => {
        const updated = await deps.update(update);
        if (updated.ok) Object.assign(held, { request: update.request, wrote: true });
        return updated;
      } }, settingsRefusal)(args);
    if (!result || !held.wrote && !result.ok && result.errorCode !== 'approval_execution_outcome_unknown') return result;
    const published = await publishTargetActionApprovalResult({ artifactId: args.artifactId.trim(), request: held.request, result,
      update: deps.update, publishResult: args.publishResult });
    return args.bySettings && published.ok && held.request && isSavedDataApprovalRefusal(held.request)
      ? readApprovalExecutionFailure(held.request) ?? published : published;
  };
}

function createDecision(deps: Parameters<typeof createTargetActionApprovalDecision>[0],
  settingsRefusal?: ActionExecuteFailure): NonNullable<ActionExecutorDeps['targetActionApprovalReplay']> {
  return async ({ artifactId: rawArtifactId, decision, narrowedInput, cancelIfOpen, triggerConsent, bySettings, initialRead, context: decidingContext, callerGrant, signal }) => {
    // Nobody looked at an answer from the settings, so it carries no person's authority.
    const context = bySettings ? { ...decidingContext, authority: 'account_automation' as const } : decidingContext;
    const actionAutomations = deps.actionAutomations ?? context?.actionAutomationPort;
    const automatic = createTargetActionAutomaticContinuationV1({ ...deps, actionAutomations });
    const artifactId = rawArtifactId.trim();
    if (!artifactId) return null;
    signal?.throwIfAborted();
    let existing: TargetActionApprovalRequestV1 | null;
    // The family probe can use the host's admitted body. The target Action
    // lifecycle owner re-reads the subject for CAS. Consent readback runs only after a failed write.
    try { existing = await deps.read(artifactId, initialRead); }
    catch (error) {
      return withActionFailureCauseDiagnostic<ActionExecuteFailure>({
        ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable', effectAttempted: false,
      }, error, 'target_action.approval.read');
    }
    // Ordinary approval Artifacts remain with the generic Action owner.
    if (!existing) return null;
    const savedDataRefused = isSavedDataApprovalRefusal(existing);
    if (bySettings && (decision !== 'approve' || !existing.askedForSavedData || existing.status !== 'open' && !savedDataRefused
      || existing.requesterConfirmation || !settingsRefusal && !savedDataRefused
        && (existing.targetAsksEveryTime || existing.automaticChecks?.phase === 'override'))) return failure('present_user_required');
    const originalInvocation = projectTargetActionApprovalInvocationV1(existing);
    if (!originalInvocation) return failure('approval_invalid');
    const requesterAdmission = await admitApprovalRequesterDecisionV1({
      request: { ...existing, ...originalInvocation }, context: context ?? {}, decision,
    });
    if (!requesterAdmission.ok) return requesterAdmission;
    if (existing.requesterConfirmation && !['executed', 'failed', 'outcome_unknown', 'rejected', 'canceled'].includes(existing.status)) {
      try {
        if (!await deps.isRequesterSourceCurrent?.(existing, signal)) return failure('approval_stale');
      } catch (error) {
        return { ok: false, ...normalizeActionExecutorThrownError(error) };
      }
    }
    const decidingActor = deriveActionActorV1(context ?? {}, 'approval.request.decide');
    const decidingAccountId = decidingActor?.actorKind === 'person' ? decidingActor.accountId : undefined;
    const decisionAttribution = {
      ...(context?.authority === 'present_user' && decidingActor?.actorKind === 'person' ? {
        authority: 'present_user' as const,
        ...(decidingAccountId ? { decidingAccountId } : {}),
        ...(context.surface === 'voice' ? { decidedVia: 'voice' as const } : {}),
      } : {}),
      ...(existing.requesterConfirmation ? {
        authority: 'present_user' as const, decidingAccountId: existing.requesterConfirmation.requesterAccountId,
        ...(context?.requesterApprovalDecision?.decisionSource === 'voice' ? { decidedVia: 'voice' as const } : {}),
      } : {}),
      ...(decidingActor?.actorKind === 'agent' && context?.authority !== 'present_user' && !existing.requesterConfirmation
        ? { decidedVia: 'agent' as const } : {}),
      ...(bySettings ? { decidedVia: 'settings' as const } : {}),
    };
    const executor = resolveApprovalExecutor(existing);
    if (executor.kind !== 'daemon' && executor.kind !== 'live_invocation') return failure('approval_invalid');
    const origin = existing.executionOriginV1;
    const target = origin?.target
      ?? (origin?.sessionId ? { kind: 'session' as const, sessionId: origin.sessionId } : null)
      ?? (origin?.machineId ? { kind: 'machine' as const, machineId: origin.machineId } : null);
    const decisionTarget = target ?? (executor.kind === 'daemon'
      ? executor.sessionId ? { kind: 'session' as const, sessionId: executor.sessionId }
        : { kind: 'machine' as const, machineId: executor.machineId } : null);
    if (callerGrant && !isApiTokenGrantTargetMemberV1(callerGrant, decisionTarget,
      origin?.machineId ?? (executor.kind === 'daemon' ? executor.machineId : existing.replayPlacement?.machineId))) return failure('credential_scope_denied');
    if (narrowedInput !== undefined || existing.status === 'open' && decision === 'approve'
      && existing.inputFields?.some(field => field.editable === true)) {
      if (callerGrant || resolveHostStampedAuthority(context ?? {}) !== 'present_user'
        || !decidingAccountId || decidingAccountId !== origin?.accountId) return failure('present_user_required');
    }
    let editedInput: JsonObject | null = null;
    if (narrowedInput !== undefined) {
      const checks = existing.automaticChecks;
      if (decision !== 'approve' || executor.kind !== 'daemon' || existing.requesterConfirmation
        || triggerConsent || !isTargetActionApprovalInputEdit(existing, narrowedInput)) return failure('approval_invalid');
      if (existing.status === 'open') {
        if (checks && (checks.phase !== 'consent' || !checks.humanApprovalRequired || checks.humanDecision)) {
          return failure('approval_invalid');
        }
        try {
          editedInput = await deps.prepareApprovalEdit?.(existing, narrowedInput, signal) ?? null;
        } catch (error) {
          return { ok: false, ...normalizeActionExecutorThrownError(error) };
        }
        if (!editedInput) return failure('approval_invalid');
      }
    }
    if (cancelIfOpen && existing.status !== 'open') return failure('approval_not_open');
    if (existing.status === 'outcome_unknown') return failure('approval_execution_outcome_unknown');
    const nextTimestamp = (request: TargetActionApprovalRequestV1) => Math.max((deps.now ?? Date.now)(), request.updatedAtMs);
    const persist = async (request: TargetActionApprovalRequestV1, revalidateDecision = false,
      transition?: TargetActionApprovalTransitionOptions): Promise<ActionExecuteResult | null> => {
      try {
        // Consent writes recheck delegation; execution receipts retain already
        // committed consent even when the person has since opted out.
        const updated = await deps.update({ artifactId, request, ...(revalidateDecision && context ? { context } : {}),
          ...(transition ? { transition } : {}) });
        return updated.ok ? null : failure(updated.errorCode, updated.error);
      } catch (error) {
        const code = readRpcErrorCode(error) ?? readRecord(error).code;
        return failure(code === 'present_user_required' ? code : 'approval_update_failed');
      }
    };
    const coordinator = getSharedBlockingApprovalCoordinator();
    const executionContext = (request: TargetActionApprovalRequestV1) =>
      restoreApprovalAutomaticContextV1(request, request.qualifiedActionId, context ?? {}, actionAutomations);
    if (bySettings && settingsRefusal && existing.status === 'open') {
      const updatedAtMs = nextTimestamp(existing);
      const failed: TargetActionApprovalRequestV1 = { ...existing, status: 'failed', updatedAtMs,
        execution: { executedAtMs: updatedAtMs, ok: false, effectAttempted: false, errorCode: settingsRefusal.errorCode, error: settingsRefusal.error } };
      return await persist(failed) ?? buildTargetActionApprovalDecisionResult(failed);
    }
    if (existing.deciderRequirement === 'person' && existing.status === 'open' && decision === 'approve'
      && (callerGrant || resolveHostStampedAuthority(context ?? {}) !== 'present_user')) return failure('present_user_required');
    if (decision === 'cancel') {
      if (existing.status === 'canceled') return buildTargetActionApprovalDecisionResult(existing);
      if (existing.status === 'failed' && existing.execution?.errorCode === 'approval_canceled'
        && existing.execution.effectAttempted === false) return buildTargetActionApprovalDecisionResult(existing);
      if (isApprovedTargetActionUnclaimed(existing)) {
        const canceledAtMs = nextTimestamp(existing);
        const failed: TargetActionApprovalRequestV1 = { ...existing, status: 'failed', updatedAtMs: canceledAtMs,
          execution: { executedAtMs: canceledAtMs, ok: false, effectAttempted: false,
            errorCode: 'approval_canceled', error: 'approval_canceled' } };
        const persistenceFailure = await persist(failed, true);
        if (!persistenceFailure) coordinator.notifyApprovalUpdated({ artifactId, request: failed });
        return persistenceFailure ?? buildTargetActionApprovalDecisionResult(failed);
      }
      if (existing.status !== 'open') return failure('approval_not_open');
      const canceled: TargetActionApprovalRequestV1 = { ...existing, status: 'canceled', updatedAtMs: nextTimestamp(existing) };
      const persistenceFailure = await persist(canceled, true);
      if (!persistenceFailure) await automatic.cancel(canceled, executionContext(canceled));
      if (!persistenceFailure) coordinator.notifyApprovalUpdated({ artifactId, request: canceled });
      return persistenceFailure ?? buildTargetActionApprovalDecisionResult(canceled);
    }
    if (decision === 'reject') {
      if (existing.status === 'rejected' && existing.decision?.kind === 'reject') return buildTargetActionApprovalDecisionResult(existing);
      if (existing.status !== 'open') return failure('approval_not_open');
      const rejected: TargetActionApprovalRequestV1 = { ...existing, status: 'rejected', updatedAtMs: nextTimestamp(existing),
        decision: { kind: 'reject', decidedAtMs: nextTimestamp(existing), ...decisionAttribution } };
      const persistenceFailure = await persist(rejected, true);
      if (!persistenceFailure) await automatic.cancel(rejected, executionContext(rejected));
      if (!persistenceFailure) coordinator.notifyApprovalUpdated({ artifactId, request: rejected });
      return persistenceFailure ?? buildTargetActionApprovalDecisionResult(rejected);
    }
    if (existing.status === 'open' && existing.automaticChecks) {
      const checks = existing.automaticChecks;
      const now = nextTimestamp(existing);
      if (checks.phase === 'consent') {
        let nextChecks = checks;
        if (triggerConsent) {
          const answered = await answerApprovalAutomaticConsentV1({ artifactId, checks, answer: triggerConsent,
            context: context ?? {}, executionContext: executionContext(existing), port: actionAutomations });
          if ('ok' in answered) return answered;
          nextChecks = answered;
        } else if (checks.humanApprovalRequired && !checks.humanDecision) {
          nextChecks = { ...checks, humanDecision: { kind: 'approve', decidedAtMs: now, ...decisionAttribution,
            ...(editedInput ? { narrowedInput: editedInput } : {}) } };
        } else return failure('invalid_parameters');
        const admitted = await automatic.admit(artifactId, { ...existing, updatedAtMs: now, automaticChecks: nextChecks }, executionContext(existing));
        if ('ok' in admitted) return admitted;
        const writeFailure = await automatic.write(artifactId, admitted, context ?? {});
        if (writeFailure) return writeFailure;
        existing = admitted;
      } else if (checks.phase === 'override') {
        if (triggerConsent) return failure('invalid_parameters');
        existing = TargetActionApprovalRequestV1Schema.parse({ ...existing, status: 'approved', updatedAtMs: now,
          decision: { kind: 'approve', decidedAtMs: now, ...decisionAttribution,
            ...(checks.humanDecision?.narrowedInput === undefined ? {} : { narrowedInput: checks.humanDecision.narrowedInput }) },
          automaticChecks: { ...checks, phase: 'passed' } });
        const writeFailure = await automatic.write(artifactId, existing, context ?? {});
        if (writeFailure) return writeFailure;
      }
      const resumed = await automatic.resume(artifactId, existing, executionContext(existing));
      if ('ok' in resumed) return resumed;
      if (resumed.kind === 'refused') return resumed.failure;
      existing = resumed.request;
      if (resumed.kind === 'pending') return buildTargetActionApprovalDecisionResult(existing);
      coordinator.notifyApprovalUpdated({ artifactId, request: existing });
    }
    if (savedDataRefused) return buildTargetActionApprovalDecisionResult(existing);
    if (existing.status === 'failed' && existing.automaticChecks?.phase === 'refused') return readApprovalExecutionFailure(existing);
    if ((existing.status === 'executed' || existing.status === 'failed') && isApprovalRequestExecutionApproved(existing)) {
      return buildTargetActionApprovalDecisionResult(existing);
    }
    const liveInputsUnavailable = executor.kind === 'live_invocation'
      && deps.hasLiveInvocation !== undefined && !deps.hasLiveInvocation(artifactId);
    if (existing.status === 'executing' && isApprovalRequestExecutionApproved(existing)) return failure('approval_execution_outcome_unknown');
    if (existing.status !== 'open' && !isApprovedTargetActionUnclaimed(existing)) return failure('approval_not_open');
    const admission = resolveApprovalRequestApproveAdmission(existing);
    if (admission.status === 'unavailable') {
      return admission.reason === 'live_invocation_unavailable'
        ? buildApprovalOriginFailure(admission.reason) : failure('approval_context_unavailable');
    }
    let approved = existing;
    if (existing.status === 'open') {
      const approvedAtMs = nextTimestamp(existing);
      approved = { ...existing, status: 'approved', updatedAtMs: approvedAtMs,
        decision: { kind: 'approve', decidedAtMs: approvedAtMs, ...decisionAttribution,
          ...(editedInput ? { narrowedInput: editedInput } : {}) } };
      const persistenceFailure = await persist(approved, true);
      if (persistenceFailure) {
        // A competing write or lost acknowledgment can leave consent committed.
        // Read the winner only on this recovery path.
        let persisted: TargetActionApprovalRequestV1 | null;
        try { persisted = await deps.read(artifactId); }
        catch { return persistenceFailure; }
        if (persisted?.decision?.kind !== 'approve') return persistenceFailure;
        if ((resolveApprovalExecutor(persisted).kind === 'live_invocation' && persisted.status === 'executing')
          || persisted.status === 'executed' || persisted.status === 'failed' || persisted.status === 'outcome_unknown') {
          return buildTargetActionApprovalDecisionResult(persisted);
        }
        if (persisted.status !== 'approved') return persistenceFailure;
        approved = persisted;
      }
    }
    if (resolveApprovalExecutor(approved).kind === 'live_invocation') {
      const settleUnavailable = async () => {
        // A live invocation can claim the Artifact before this process observes delivery.
        // Recover its result before attempting to settle the missing waiter.
        const observed = await deps.read(artifactId).catch(() => null);
        if (observed?.decision?.kind === 'approve' && (observed.status === 'executing'
          || observed.status === 'executed' || observed.status === 'failed' || observed.status === 'outcome_unknown')) {
          return buildTargetActionApprovalDecisionResult(observed);
        }
        const failedAtMs = nextTimestamp(approved);
        const failed: TargetActionApprovalRequestV1 = { ...approved, status: 'failed', updatedAtMs: failedAtMs,
          execution: { executedAtMs: failedAtMs, ...buildApprovalOriginFailure('live_invocation_unavailable'), effectAttempted: false } };
        const persistenceFailure = await persist(failed);
        if (!persistenceFailure) coordinator.notifyApprovalUpdated({ artifactId, request: failed });
        return persistenceFailure ?? buildTargetActionApprovalDecisionResult(failed);
      };
      if (liveInputsUnavailable) return await settleUnavailable();
      // Only this admitted decision releases the original invocation. The
      // Artifact feed supplies observations, never a live approval witness.
      const proof = context?.requesterApprovalDecision;
      const decisionAuthorization = context?.externalActionExecutionAuthorization;
      const delivery = await coordinator.resolveBlockingDecision({ artifactId, request: approved, decision: 'approve', decisionAuthority: context?.authority ?? 'account_automation',
        ...(proof ? { requesterApprovalDecision: proof } : {}), ...(decisionAuthorization ? { decisionAuthorization } : {}),
        ...(decisionAuthorization && deps.hasDecisionCollectionContinuation?.(decisionAuthorization, approved.executionOriginV1) ? { waitForEffect: true } : {}) });
      // Persisted consent cannot wake a different process's private waiter.
      // Reuse the existing no-effect refusal when no live decision was delivered.
      return delivery.resolved ? buildTargetActionApprovalDecisionResult(approved) : await settleUnavailable();
    }
    return deps.executeApproved ? await deps.executeApproved({ artifactId, request: approved, nextTimestamp,
      persist: (request, transition) => persist(request, false, transition),
      ...(context ? { context } : {}), ...(signal ? { signal } : {}) }) : failure('approval_origin_unavailable');
  };
}
