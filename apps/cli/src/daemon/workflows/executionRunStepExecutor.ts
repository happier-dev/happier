import { resolveSessionCreationAgentTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { logger } from '@/ui/logger';
import { areWorkflowRetainedRuntimeSelectionsEqualV1, projectWorkflowRetainedRuntimeSelectionV1, WorkflowRetainedRuntimeSelectionV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { assertNonEscalatingPermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewFindingCheckedComparisonV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { resolveWorkflowStepResultContractV1 } from '@happier-dev/protocol/workflows';
import { describeWorkflowStepProviderRefusalV1, describeWorkflowStepSignInRefusalV1, nameSharedPoolStartFailureV1, projectWorkflowStepPoolSignInV1, readWorkflowRunPoolAccountsV1, selectWorkflowStepSignInGrantsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readTeamCredentialProviderModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ExecutionRunStartFailureDetailsV1Schema, ExecutionRunStartResponseAnswerSchema, readExecutionRunStartRunCreation } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ExecutionRunResumeHandleProviderSessionV1Schema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ActionApprovalRequestCreatedResultSchema, isActionExecuteFailure, isActionOutcomeUnknownErrorCodeV1, isActionRefusedBeforeEffectV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappierStructuredInputV1Schema } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { projectRoleInstructionStackV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { ExecutionRunResultContractV1, ExecutionRunResumeHandle, WorkflowAuthoredProducerRef, WorkflowProgressEnvelopeV1, WorkflowRetainedRuntimeSelectionV1 } from '@happier-dev/protocol';

type ExecutionRunResumeHandleProviderSessionV1 = Extract<
  ExecutionRunResumeHandle,
  Readonly<{ kind: 'provider_session.v1' }>
>;
import { shouldRepeatHomeExchange } from '@/api/client/classifyServerEndpointError';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { isHomeReconnectInterruption, retryHomeOperation } from '@/api/client/retryHomeOperation';
import { areExecutionRunBackendTargetsEqual } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { readExecutionRunWorkflowObservationSink, type ExecutionRunWorkflowInputImage, type ExecutionRunWorkflowObservation } from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';
import { deriveExecutionRunIdFromActionRequestId } from '@/agent/runtime/bridges/executionRun/startExecutionRun';
import { readAdmittedHelperQuietInterval } from '@/agent/runtime/bridges/executionRun/resolveHelperQuietInterval';
import { projectVerifiedArtifactInputImage } from '@/session/attachments/createAgentInputFilesService';

import type {
  RpcActionExecutor,
  RpcActionExecutorContext,
} from '@/rpc/handlers/_actionDispatchAdapter';
import { canonicalAbsolutePathsEqual } from '@/utils/path/expandHomeDirPath';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { workflowRunRequiresLentConnectedAccounts } from '@/daemon/connectedServices/runs/runnerIdentity';
import { readPlainGuestWorkflowStepPools, readRequesterPoolMember } from '@/daemon/connectedServices/sessionGrants/lendConnectedAccounts';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import {
  classifyWorkflowAbort,
  stopsWorkflowOwnedWork,
  isUnattendedWorkflowRun,
  assertWorkflowAdmissionSignal,
  WorkflowRuntimeInterruption,
  type WorkflowStepExecutor,
  type WorkflowStepExecutionResult,
  type WorkflowStepPreparer,
} from './coordinator';
import {
  observeWorkflowDetachedExecutionRunInput,
  readWorkflowStepUsageLimitRecoveryPreference,
  stopWorkflowPendingExecutionRunInput,
  type WorkflowDetachedExecutionRunObservation,
} from './stepExecution';
import { projectWorkflowRetryStartSelection, resolveWorkflowConversationSelection, retainWorkflowStepPoolChoices, type WorkflowConversationBinding } from './workflowConversation';
import type { WorkflowProducerBinding } from './workflowScopeBinding';
import { renderWorkflowRunStartInstructions, withWorkflowRoleInstructions } from './workflowStepInstructions';
import { readHeldWorkflowStepAccounts, refreshHeldWorkflowStepPools, selectHeldWorkflowStepProvider } from './heldWorkflowStepSession';
import { holdWorkflowStepInteraction } from './heldStepInteraction';
import { buildWorkflowActionContext } from './workflowActionContext';
import { resolveTokenStartContext, type TokenStartHost } from '@/session/actions/tokenStartContext';
import { projectActionWorkflowSelectionInputV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { readWorkflowActionApprovalSettlement, withWorkflowActionFailureRequestId } from './actionApproval';
import { createWorkflowObservationClock } from './workflowDeadline';
import { resolveWorkflowAskSessionPermission, retainWorkflowAskPlanMode, workflowTriggerRequiresAsk } from './sessionStepAsk';

type WorkflowExecutionRunConversation = Readonly<{
  runId: string;
  machineId: string;
  directory?: string;
  /** Exact effective selection admitted when this detached Run was created. */
  runtimeSelection?: WorkflowRetainedRuntimeSelectionV1;
  /** Private Workflow progress identity; public Run projections are not restart authority. */
  providerResumeIdentity?: Extract<ExecutionRunResumeHandle, { kind: 'provider_session.v1' }>;
}>;

type DetachedExecutionRunActionExecutor = Pick<RpcActionExecutor, 'execute'>;
type ExecutionRunObservationDeps = Readonly<{
  actionExecutor: DetachedExecutionRunActionExecutor;
}>;

export type WorkflowDetachedExecutionRunStepExecutorDeps = Readonly<{
  actionExecutor: DetachedExecutionRunActionExecutor;
  /** The accepted Run stamp, never an authored step or Action input. */
  workDepth: number;
  usageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
  resolveRoleInstructions?: (params: Parameters<WorkflowStepExecutor>[0]) => string | undefined | Promise<string | undefined>;
  resolveSharedRunConversation: (params: Readonly<{
    runId: string;
    invocation: WorkflowProgressEnvelopeV1;
    conversationBinding?: WorkflowConversationBinding;
  }>) => Promise<WorkflowExecutionRunConversation | null>;
  resolveProducerConversation: (params: Readonly<{
    runId: string;
    producer: WorkflowAuthoredProducerRef;
    invocation: WorkflowProgressEnvelopeV1;
    producerBinding?: WorkflowProducerBinding;
  }>) => Promise<WorkflowExecutionRunConversation | null>;
  /** This computer, for a step of a Run that an API token began. */
  startHost?: Pick<TokenStartHost, 'machineId' | 'installation' | 'serverHttpBaseUrl' | 'credentials'>;
  /** Supplies accepted authority and, for new input, fresh host admission facts. */
  buildActionContext: (
    params: Parameters<WorkflowStepExecutor>[0] & Readonly<{ workDepth: number }>,
  ) => RpcActionExecutorContext | Promise<RpcActionExecutorContext>;
}>;

export class WorkflowExecutionRunCompositionError extends Error {
  constructor(readonly code: string, message = code) {
    super(message);
  }
}

export type PreparedWorkflowDetachedExecutionRun = Readonly<{
  kind: 'workflow_detached_execution_run';
  retainedConversation: WorkflowExecutionRunConversation | null;
  runtimeSelection: WorkflowRetainedRuntimeSelectionV1;
}>;

function isPreparedWorkflowDetachedExecutionRun(
  value: unknown,
): value is PreparedWorkflowDetachedExecutionRun {
  return typeof value === 'object' && value !== null
    && 'kind' in value && value.kind === 'workflow_detached_execution_run'
    && 'runtimeSelection' in value;
}

async function openWorkflowFixCheck(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: Parameters<WorkflowStepExecutor>[0],
  context: RpcActionExecutorContext,
) {
  const scope = params.reviewVerification;
  if (!scope?.commentIds) return null;
  const project = { machineId: params.workspace.machineId, directory: params.workspace.directory };
  const targetContext: RpcActionExecutorContext = {
    ...context,
    externalActionTarget: { kind: 'machine', machineId: project.machineId, project },
  };
  const listed = await deps.actionExecutor.execute('reviews.comments.list', {
    reviewId: scope.reviewId, commentIds: scope.commentIds, states: ['resolved'], includeHistory: true, allPages: true,
  }, context);
  if (!listed.ok) return { kind: 'failed' as const, failure: listed };
  const { items } = ReviewCommentListResponseV1Schema.parse(listed.result);
  if (!items.length) return { kind: 'empty' as const };
  const source = { kind: 'workingTree', area: 'both' } as const;
  const capture = await deps.actionExecutor.execute('scm.diffSummary.capture', {
    cwd: project.directory, source, projection: { kind: 'index', limit: 1 },
  }, targetContext);
  params.signal?.throwIfAborted();
  const captured = ScmComparisonCaptureOutputSchema.safeParse(capture.ok ? capture.result : null);
  const open = captured.success && captured.data.success
    ? await deps.actionExecutor.execute('scm.diffSummary.capture', {
      cwd: project.directory, source, comparisonId: captured.data.comparison.id,
      projection: { kind: 'index', limit: 1, openEndpoints: true },
    }, targetContext)
    : capture;
  params.signal?.throwIfAborted();
  const opened = ScmComparisonCaptureOutputSchema.safeParse(open.ok ? open.result : null);
  const comparison = opened.success && opened.data.success ? opened.data.comparison : undefined;
  const cleanCommit = opened.success && opened.data.success && opened.data.page?.totalFiles === 0
    ? comparison?.commitTarget?.headOid : undefined;
  const edition = ReviewFindingCheckedComparisonV1Schema.safeParse(comparison?.endpoints.after
    ? { id: comparison.id, ...(cleanCommit ? { commit: cleanCommit } : {}) } : undefined);
  const comparisonUnavailableReason = !open.ok ? `${open.errorCode}: ${open.error}`
    : opened.success && !opened.data.success ? `${opened.data.errorCode}: ${opened.data.error}` : 'The SCM host returned no readable comparison.';
  const exactCode = edition.success && comparison?.endpoints.after
    ? cleanCommit ? `Read the exact supplied Git commit ${cleanCommit} and its change. Inspect paths with git --no-replace-objects show ${cleanCommit}:<path>.`
      : `Read the captured Git worktree ${edition.data.id}. Inspect paths with git --no-replace-objects show ${comparison.endpoints.after}:<path>. Compare ${comparison.endpoints.before} to ${comparison.endpoints.after}.`
    : `Any suggestion is advisory. ${comparisonUnavailableReason}`;
  const findings = items.map(({ id, state, body, bodyVersion, serverRevision, anchor, evidence }) =>
    ({ id, state, body, bodyVersion, serverRevision, anchor, evidence }));
  const { checkedFindings: _priorCheck, comparisonUnavailableReason: _priorFailure, ...verification } = scope;
  return { kind: 'opened' as const, instruction: `${exactCode}\nReview ${scope.reviewId} findings:\n${JSON.stringify(findings)}`,
    scope: { ...verification, ...(edition.success ? { checkedFindings: Object.fromEntries(items.map(comment => [comment.id, {
      comparison: edition.data, bodyVersion: comment.bodyVersion, expectedServerRevision: comment.serverRevision,
    }])) } : { comparisonUnavailableReason }) } };
}

async function actionContextFor(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: Parameters<WorkflowStepExecutor>[0],
  runtimeSelection: WorkflowRetainedRuntimeSelectionV1,
): Promise<RpcActionExecutorContext> {
  const { approvalProfileId } = runtimeSelection;
  const workflowContext = buildWorkflowActionContext({ ...params, approvalProfileId });
  const admittedContext = {
    ...await deps.buildActionContext({ ...params, workDepth: deps.workDepth }),
    actionCaller: workflowContext.actionCaller,
    workflowSessionInput: workflowContext.workflowSessionInput,
    workflowTriggerAsk: workflowContext.workflowTriggerAsk,
  };
  const carried = deps.startHost ? await resolveTokenStartContext(admittedContext, { ...deps.startHost, workflowStep: true,
    started: Boolean(params.invocation.execution || params.observationOnly), ...(params.signal ? { signal: params.signal } : {}) }) : null;
  if (carried && !carried.ok) throw new WorkflowExecutionRunCompositionError(carried.errorCode, carried.error);
  const ownerContext = carried ? carried.context : admittedContext;
  return {
    ...ownerContext,
    ...(approvalProfileId !== undefined ? { approvalProfileId } : {}),
    approvalProfileChange: workflowContext.approvalProfileChange,
    workflowStartReviewedApprovalProfile: workflowContext.workflowStartReviewedApprovalProfile,
    admittedWorkflowStepStart: 'execution.run.start',
    executionRunWorkflowRunId: params.runId,
    ...(params.reviewVerification ? { reviewVerification: params.reviewVerification } : {}),
    executionRunTargetMachineId: params.workspace.machineId,
    ...(params.signal ? { signal: params.signal } : {}),
  };
}

function isDetachedWorkflowObservationHomeUnavailable(error: unknown): boolean {
  if (error instanceof SavedHttpHomeUnavailableError) {
    return isHomeReconnectInterruption(error);
  }
  return shouldRepeatHomeExchange(error);
}

type RunObservationSelection = { localInputId: string; runtimeSelection: WorkflowRetainedRuntimeSelectionV1 };

function withRunObservation(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: Parameters<WorkflowStepExecutor>[0],
  context: RpcActionExecutorContext,
  observation: RunObservationSelection,
): RpcActionExecutorContext {
  return {
    ...context,
    executionRunWorkflowObservationSink: {
    workflowRunId: params.runId,
    invocationPath: params.invocation.invocationPath,
    ...(!params.observationOnly && params.input.imageInputs?.length ? {
      openInputImages: (signal: AbortSignal) => openWorkflowExecutionRunImages(deps, params, context, signal),
    } : {}),
    commit: async (value: ExecutionRunWorkflowObservation) => {
      if (value.localInputId !== observation.localInputId) {
        throw new Error('workflow_invocation_fact_conflict');
      }
      // Native input survives a lost Workflow claim; its old observer
      // does not. Reclaim observes the same input with its current
      // store. Cancellation still records late acceptance for cleanup.
      if (classifyWorkflowAbort(params.signal) === 'interrupted') return;
      if (value.kind === 'turn_started') {
        params.onAgentTurnStarted?.(value.runId, value.turnId);
        return;
      }
      if (value.kind === 'project_setup') {
        const operation = value.operation;
        const target = operation.domainRef;
        if (target?.kind !== 'projectCommand' || target.purpose !== 'setup'
          || target.machineId !== params.workspace.machineId || operation.scope.machineId !== params.workspace.machineId) {
          throw new Error('workflow_invocation_fact_conflict');
        }
        await params.onExecutionObservation?.({ execution: { kind: 'action', actionId: operation.actionId,
          actionRequestId: `${observation.localInputId}:execution-run-start`, localInputId: observation.localInputId,
          input: { runId: value.runId, runtimeSelection: projectNativeJsonValueForTransport(observation.runtimeSelection) },
          output: projectNativeJsonValueForTransport({ operation }),
          awaitedOperations: [{ key: 'startup', serverId: target.serverId, machineId: target.machineId,
            operationId: operation.operationId }] }, setupConsentOutput: { operation } });
        return;
      }
      if (value.kind === 'input_accepted' && value.appliedConnectedServices) {
        const requested = observation.runtimeSelection.connectedServices;
        const applied = { v: 2 as const, bindingsByServiceId: {
          ...requested?.bindingsByServiceId, ...value.appliedConnectedServices.bindingsByServiceId,
        } };
        const connectedServices = retainWorkflowStepPoolChoices(requested, applied);
        if (connectedServices) observation.runtimeSelection = { ...observation.runtimeSelection, connectedServices };
      }
      const execution = {
        kind: 'detached_run',
        runId: value.runId,
        localInputId: observation.localInputId,
        runtimeSelection: observation.runtimeSelection,
        ...(value.kind === 'provider_resume_identity'
          ? { providerResumeIdentity: value.providerResumeIdentity }
          : {}),
      } as const;
      try {
        if (value.kind === 'input_accepted') {
          await params.onInputAccepted(execution, value.acceptedAtMs);
        } else {
          await params.onExecutionObservation?.({
            execution,
            ...(value.kind === 'usage' ? { usage: value.usage } : {}),
          });
        }
      } catch (error) {
        if (!isDetachedWorkflowObservationHomeUnavailable(error)) throw error;
        // These are projections of an admitted native turn. Let the Run
        // retain its exact result. The Workflow's own writes still require
        // Home, and a reclaimed claim can observe the retained input.
      }
    },
    },
  };
}

async function actionContextForObservation(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: Parameters<WorkflowStepExecutor>[0],
  observation: Parameters<typeof withRunObservation>[3],
): Promise<RpcActionExecutorContext> {
  const context = await actionContextFor(deps, params, observation.runtimeSelection);
  return withRunObservation(deps, params, context, observation);
}

function classifyActionFailure(
  result: Extract<Awaited<ReturnType<RpcActionExecutor['execute']>>, { ok: false }>,
  request?: Readonly<
    | { kind: 'start'; id: string; workflowRunId: string; signal?: AbortSignal }
    | { kind: 'send'; id: string; signal?: AbortSignal }
  >,
): WorkflowStepExecutionResult {
  const start = request?.kind === 'start';
  // Dispatch supplied the originating request. Observation must never replace
  // that identity with the ID of the subsequent Get.
  const failureCause = request ? withWorkflowActionFailureRequestId(result.failureCause, result.requestId ?? request.id) : result.failureCause;
  const diagnostic = failureCause === undefined ? {} : { failureCause };
  const runCreation = start ? readExecutionRunStartRunCreation(result.details) : undefined;
  if (request?.kind === 'start' && result.errorCode === 'execution_run_target_unavailable') {
    const details = ExecutionRunStartFailureDetailsV1Schema.safeParse(result.details).data;
    logger.warnLocalFile('[Workflow] Detached Run start failed', {
      runId: request.workflowRunId,
      requestId: request.id,
      errorCode: result.errorCode,
      runCreation,
      reason: details?.reason,
      refusal: details?.executionRunStart.refusal,
      preflight: details?.executionRunPreflight,
      failurePhase: failureCause?.phase,
      failureCode: failureCause?.errorCode,
      nativeErrorReason: failureCause && !('kind' in failureCause) ? failureCause.nativeErrorReason : undefined,
    });
  }
  if ((start && runCreation !== 'noRunCreated' && !isActionRefusedBeforeEffectV1(result))
    || isActionOutcomeUnknownErrorCodeV1(result.errorCode)) {
    return { kind: 'outcome_uncertain', code: result.errorCode, ...diagnostic };
  }
  if (start && result.errorCode === 'invalid_parameters') {
    const refusal = ExecutionRunStartFailureDetailsV1Schema.safeParse(result.details);
    const issues = refusal.success ? refusal.data.issues : undefined;
    const issue = issues?.length === 1 ? issues[0] : undefined;
    if (issue?.code === 'too_big' && issue.path.length === 1 && issue.path[0] === 'instructions') {
      return { kind: 'failed', code: 'workflow_input_too_large', ...diagnostic };
    }
  }
  if (result.errorCode === 'execution_run_initial_input_outcome_unknown') {
    return { kind: 'needs_attention', code: result.errorCode, ...diagnostic };
  }
  if (result.errorCode === 'cancelled') {
    if (classifyWorkflowAbort(request?.signal) === 'interrupted') {
      // An owner-proven `noRunCreated` start left nothing behind: the row
      // stays re-enterable for the reclaim. A retained-conversation send
      // cannot prove whether its prompt was emitted, so it waits for an
      // explicit recovery choice instead of being resubmitted or relabeled
      // as user cancellation.
      if (start) throw new WorkflowRuntimeInterruption();
      return { kind: 'needs_attention', code: 'execution_run_input_admission_interrupted', ...diagnostic };
    }
    return { kind: 'cancelled', code: result.errorCode };
  }
  if (!start && (
    result.errorCode === 'execution_run_not_found'
    || result.errorCode === 'execution_run_target_unavailable'
    || result.errorCode === 'execution_run_protocol_unsupported'
  )) {
    return { kind: 'needs_attention', code: 'continuation_unavailable', ...diagnostic };
  }
  // Only the Machine's own refusal before the start is written for the person; other error text may quote the Agent.
  const refusedBeforeStart = Boolean(result.details && typeof result.details === 'object' && 'executionRunPreflight' in result.details);
  return { kind: 'failed', code: result.errorCode, ...diagnostic,
    ...(refusedBeforeStart && result.error !== result.errorCode ? { message: result.error } : {}) };
}

function projectObservation(
  observation: Exclude<WorkflowDetachedExecutionRunObservation, { kind: 'pending' }>,
  params: Parameters<WorkflowStepExecutor>[0],
): WorkflowStepExecutionResult {
  switch (observation.kind) {
    case 'completed': {
      const notice = observation.refusalNotice;
      const result = { kind: 'completed' as const, result: observation.result, resultEncoding: 'typed' as const,
        ...(notice ? { refusalNotice: notice } : {}) };
      if (!params.step.imageInputs?.length) {
        return result;
      }
      const consumedImageCount = observation.consumedWorkflowImageCount ?? 0;
      if (consumedImageCount !== (params.input.imageInputs?.length ?? 0)) {
        return { kind: 'failed', code: 'browser_media_unavailable' };
      }
      return { ...result, consumedImageCount };
    }
    case 'failed':
    case 'needs_attention':
    case 'outcome_uncertain': return observation;
    case 'cancelled': return { kind: 'cancelled', ...(observation.code ? { code: observation.code } : {}) };
  }
}

async function observeExactRunInput(params: Readonly<{
  deps: ExecutionRunObservationDeps;
  executionParams: Parameters<WorkflowStepExecutor>[0];
  runId: string;
  localInputId: string;
  runtimeSelection: WorkflowRetainedRuntimeSelectionV1;
  sessionId: null;
  context: RpcActionExecutorContext;
  deadline: ReturnType<typeof createWorkflowObservationClock> | null;
}>): Promise<WorkflowStepExecutionResult> {
  if (params.executionParams.signal?.aborted) {
    return await settleOwnedRunInputAfterAbort(params);
  }
  if (params.deadline?.expired()) {
    return { kind: 'needs_attention', code: 'workflow_step_timeout' };
  }
  const deadline = params.deadline;
  const { approvalProfileChange: _selectedProfileChange, ...admittedContext } = params.context;
  const observationSink = readExecutionRunWorkflowObservationSink(admittedContext.executionRunWorkflowObservationSink);
  const observationContext: RpcActionExecutorContext = {
    ...admittedContext,
    ...(deadline ? {
      signal: params.context.signal ? AbortSignal.any([params.context.signal, deadline.signal]) : deadline.signal,
    } : {}),
    ...(observationSink ? {
      executionRunWorkflowObservationSink: {
        ...observationSink,
        canResumeInterruptedInput: () => !stopsWorkflowOwnedWork(params.executionParams.signal)
          && !deadline?.expired(),
        ...(deadline ? { onInputAttention: async (waiting: boolean) => {
          if (params.executionParams.signal?.aborted) return;
          const observationDeadline = deadline.observeAttention(waiting);
          if (!observationDeadline) return;
          await params.executionParams.onExecutionObservation?.({
            execution: { kind: 'detached_run', runId: params.runId, localInputId: params.localInputId,
              runtimeSelection: params.runtimeSelection },
            observationDeadline,
          });
        } } : {}),
      },
    } : {}),
  };
  const actionFailure: { current: WorkflowStepExecutionResult | null } = { current: null };
  const observation = await observeWorkflowDetachedExecutionRunInput({
      runId: params.runId,
      localInputId: params.localInputId,
      onRunObserved: async (run) => {
        const identity = run.resumeHandle;
        if (identity?.kind !== 'provider_session.v1') return;
        if (!areExecutionRunBackendTargetsEqual(identity.backendTarget, run.backendTarget)
          || !areExecutionRunBackendTargetsEqual(identity.backendTarget, params.executionParams.execution.agentTarget)) {
          throw new Error('workflow_invocation_fact_conflict');
        }
        // Provisioning can publish the first native identity after the old
        // claim retired. Get owns the surviving evidence; this claim owns its
        // persistence, without reviving the native callback's retired sink.
        await readExecutionRunWorkflowObservationSink(params.context.executionRunWorkflowObservationSink)?.commit({
          kind: 'provider_resume_identity', runId: params.runId, localInputId: params.localInputId,
          providerResumeIdentity: identity,
        });
      },
      get: async (request) => {
        const result = await params.deps.actionExecutor.execute(
          'execution.run.get',
          { sessionId: params.sessionId, ...request, waitForInputId: params.localInputId },
          observationContext,
        );
        if (!result.ok) {
          actionFailure.current = classifyActionFailure(result);
          return null;
        }
        return result.result;
      },
  }).catch((error: unknown) => {
      if (actionFailure.current) return null;
      if (deadline?.expired()) {
        actionFailure.current = { kind: 'needs_attention', code: 'workflow_step_timeout' };
        return null;
      }
      throw error;
  });
  if (actionFailure.current) {
    if (params.executionParams.signal?.aborted) return await settleOwnedRunInputAfterAbort(params);
    if (deadline?.expired()) return { kind: 'needs_attention', code: 'workflow_step_timeout' };
    return actionFailure.current.kind === 'cancelled'
      ? await settleOwnedRunInputAfterAbort(params)
      : actionFailure.current;
  }
  if (observation && observation.kind !== 'pending') return projectObservation(observation, params.executionParams);
  if (params.executionParams.signal?.aborted) return await settleOwnedRunInputAfterAbort(params);
  return { kind: 'outcome_uncertain', code: 'execution_run_input_result_unavailable' };
}

/**
 * The observation ended because this attempt was aborted. Only an abort that
 * carries stop authority (cancel request, fail-stop closure, revoked
 * authority) stops the owned input; a bare claim interruption leaves the
 * surviving Run untouched for reclaim/reattach and unwinds without a fact.
 */
async function settleOwnedRunInputAfterAbort(params: Readonly<{
  deps: ExecutionRunObservationDeps;
  executionParams: Parameters<WorkflowStepExecutor>[0];
  runId: string;
  localInputId: string;
  sessionId: null;
  context: RpcActionExecutorContext;
}>): Promise<WorkflowStepExecutionResult> {
  if (classifyWorkflowAbort(params.executionParams.signal) === 'interrupted') {
    throw new WorkflowRuntimeInterruption();
  }
  const { signal: _abortedSignal, approvalProfileChange: _selectedProfileChange, ...settlementContext } = params.context;
  const settled = await stopWorkflowPendingExecutionRunInput({
    runId: params.runId,
    localInputId: params.localInputId,
    stop: async () => await params.deps.actionExecutor.execute(
      'execution.run.stop',
      { sessionId: params.sessionId, runId: params.runId },
      settlementContext,
    ),
    get: async request => await params.deps.actionExecutor.execute(
      'execution.run.get',
      { sessionId: params.sessionId, ...request },
      settlementContext,
    ),
  });
  return settled.kind === 'unresolved'
    ? { ...settled, kind: 'outcome_uncertain' }
    : projectObservation(settled, params.executionParams);
}

function validateConversation(
  conversation: Pick<WorkflowExecutionRunConversation, 'machineId' | 'directory'>,
  params: Parameters<WorkflowStepExecutor>[0],
): void {
  if (
    conversation.machineId !== params.workspace.machineId
    || (conversation.directory !== undefined
      && !canonicalAbsolutePathsEqual(conversation.directory, params.workspace.directory))
  ) {
    throw new WorkflowExecutionRunCompositionError('workflow_conversation_unavailable');
  }
}

/** Admit a new step with the requester's held choices and the active member of any selected pool. */
async function readStepAccounts(deps: Pick<WorkflowDetachedExecutionRunStepExecutorDeps, 'startHost'>, context: RpcActionExecutorContext,
  chosen: WorkflowRetainedRuntimeSelectionV1, machineId: string, signal?: AbortSignal):
  Promise<Readonly<{ ok: true; selection: WorkflowRetainedRuntimeSelectionV1; retainedSelection?: WorkflowRetainedRuntimeSelectionV1 }> | ActionExecuteFailure> {
  const host = deps.startHost;
  const credentials = host?.credentials;
  const admission = context.machineAdmission ?? context.admittedHostWorkflowRequester;
  const foreignAdmission = admission && admission.actorAccountId !== admission.custodianAccountId ? admission : undefined;
  const pressed = foreignAdmission ? credentials?.pressedWorkflowRun : undefined;
  const held = credentials?.heldWorkflowRun;
  const start = held?.birth ?? pressed;
  if (!host || !credentials) return { ok: true, selection: chosen };
  const provider = start ? selectHeldWorkflowStepProvider(credentials, chosen.modelSelection, machineId) : undefined;
  if (provider && !provider.ok) {
    return { ok: false, errorCode: provider.code, error: describeWorkflowStepProviderRefusalV1(provider), effectAttempted: false };
  }
  const requesterAccountId = foreignAdmission?.actorAccountId ?? held?.requesterAccountId;
  const requester = context.requesterSessionBootstrap;
  const requiresLentAccounts = workflowRunRequiresLentConnectedAccounts(requester);
  const requesterSignIn = requester?.savedSecretOperationContext.credentials;
  const signInAccountId = requesterSignIn && readAccountIdFromToken(requesterSignIn.token);
  const carriesRequester = requesterAccountId && requester?.attribution.accountId === requesterAccountId
    && signInAccountId === requesterAccountId;
  const errorCode = 'team_credential_provider_binding_unavailable';
  let signIns = start?.signIns;
  const admittedBindings = start ? readHeldWorkflowStepAccounts(credentials, chosen) : chosen.connectedServices;
  const { agentTarget } = chosen;
  const plainGuestPool = !start && agentTarget && foreignAdmission && requester?.accountEncryptionMode === 'plain'
    && requester.attribution.machineId === machineId && carriesRequester && requesterSignIn
    && readRestrictedMachineCredentialScope(requesterSignIn.token) === undefined
    && admittedBindings && Object.values(admittedBindings.bindingsByServiceId)
      .some(binding => binding.source === 'connected' && binding.selection === 'group')
    ? { credentials: requesterSignIn, serverHttpBaseUrl: requester.serverHttpBaseUrl, accountMode: 'plain' as const, signal }
    : undefined;
  const installedAccountId = readAccountIdFromToken(credentials.token);
  const attribution = context.requesterWorkAttributionV1 ?? requester?.attribution;
  const installedOwner = !start && !foreignAdmission && host.machineId === machineId && installedAccountId
    && (!attribution || attribution.accountId === installedAccountId && attribution.machineId === machineId)
    && (!context.runtimeAccountId || context.runtimeAccountId === installedAccountId)
    && (requester ? !requiresLentAccounts : readRestrictedMachineCredentialScope(credentials.token) === undefined);
  // A retained Full start on its requester's own Machine can hold just the original bearer.
  const heldAccountId = requesterAccountId ?? (held && readAccountIdFromToken(credentials.token));
  const canRefreshHeldPool = held && requester && requesterSignIn && heldAccountId && signInAccountId === heldAccountId
    && requester.attribution.accountId === heldAccountId && requester.attribution.machineId === machineId
    && requester.credentials.heldWorkflowRun?.runId === held.runId
    && readRestrictedMachineCredentialScope(requesterSignIn.token) === undefined;
  if (canRefreshHeldPool) {
    try {
      signIns = await refreshHeldWorkflowStepPools({
        credentials: requesterSignIn,
        serverHttpBaseUrl: requester.serverHttpBaseUrl,
        accountMode: requester.accountEncryptionMode,
        machineId,
        ownMachine: requester.allowNativeAccountCredentials,
        signal,
      }, signIns, chosen, requiresLentAccounts ? 'sealed' : 'native');
    } catch (error) {
      if (isActionExecuteFailure(error)) return error;
      throw error;
    }
  }
  let poolSignIns: Pick<NonNullable<typeof signIns>, 'pools'> | undefined = signIns;
  if (installedOwner && admittedBindings) {
    // Native materialization owns the account choice; admission only needs the empty pools.
    const { empty } = await readWorkflowRunPoolAccountsV1([admittedBindings], group => readRequesterPoolMember({
      credentials, serverHttpBaseUrl: host.serverHttpBaseUrl, signal,
    }, group));
    poolSignIns = { pools: empty };
  }
  if (plainGuestPool && agentTarget && admittedBindings) {
    try {
      poolSignIns = await readPlainGuestWorkflowStepPools(plainGuestPool, machineId, {
        agentTarget, connectedServices: admittedBindings, useAgentDefault: false,
        modelRef: chosen.modelSelection?.ref,
      });
    } catch (error) {
      if (isActionExecuteFailure(error)) return error;
      throw error;
    }
  }
  const pool = projectWorkflowStepPoolSignInV1(poolSignIns, {
    agentTarget: chosen.agentTarget,
    connectedServices: admittedBindings,
    modelRef: chosen.modelSelection?.ref,
  });
  if (!pool.ok) return pool;
  const { connectedServices, teamCredentialModel, poolName } = pool;
  const signIn = selectWorkflowStepSignInGrantsV1({ pools: poolSignIns?.pools, accounts: signIns?.accounts }, connectedServices,
    { requireSealedGrants: Boolean(start && requiresLentAccounts) });
  if (!signIn.ok) return { ok: false, errorCode: signIn.code, error: describeWorkflowStepSignInRefusalV1(signIn), effectAttempted: false };
  if (!start && !plainGuestPool) return { ok: true, selection: chosen };
  const teamModel = teamCredentialModel ?? readTeamCredentialProviderModelSelection(chosen);
  // A Full installation can open a direct key with the admitted requester's own Account keys.
  const canOpenDirect = canRefreshHeldPool && requester.allowNativeAccountCredentials && requesterSignIn.encryption !== null;
  const canDeliver = teamModel?.deliveryMode === 'brokered' || (teamModel?.deliveryMode === 'direct' && canOpenDirect);
  if (poolName && (!(canRefreshHeldPool || plainGuestPool) || !teamCredentialModel || !canDeliver)) {
    return nameSharedPoolStartFailureV1(poolName, { ok: false, errorCode, error: errorCode, effectAttempted: false });
  }
  if (teamModel && requesterAccountId && (!carriesRequester || !canDeliver)) {
    return { ok: false, errorCode, error: `The Team model “${teamModel.modelId}” is unavailable for this step.`, effectAttempted: false };
  }
  const modelSelection = teamCredentialModel ? (() => {
    const { kind: _kind, ...ref } = teamCredentialModel;
    return { v: 2 as const, updatedAt: chosen.modelSelection?.updatedAt ?? 0,
      ref: { source: 'team_resource' as const, ...ref } };
  })() : chosen.modelSelection;
  const selection = { ...chosen, ...(modelSelection !== undefined ? { modelSelection } : {}),
    ...(connectedServices !== undefined ? { connectedServices } : {}) };
  const retained = retainWorkflowStepPoolChoices(admittedBindings, connectedServices, pool.sharedPoolServiceId);
  return { ok: true, selection, ...(retained === undefined ? {} : {
    retainedSelection: { ...selection, connectedServices: retained },
  }) };
}

function refuseWorkflowRunStepSignIn(failure: ActionExecuteFailure): WorkflowStepExecutionResult {
  return { kind: 'failed', code: failure.errorCode, message: failure.error,
    ...(failure.failureCause ? { failureCause: failure.failureCause } : {}) };
}

function buildNativeAgentRunStartInput(params: Readonly<{
  executionParams: Parameters<WorkflowStepExecutor>[0];
  sessionId: null;
  localInputId: string;
  startContext: Pick<RpcActionExecutorContext, 'agentStartWorkspaceWrites'>;
  instructions: string;
  permissionMode: string;
  selection: WorkflowRetainedRuntimeSelectionV1;
}>): Record<string, unknown> {
  const { executionParams, sessionId, localInputId, selection } = params;
  const modelSelection = selection.modelSelection;
  const runModelSelection = modelSelection
    ? projectActionWorkflowSelectionInputV1('execution.run.start', {}, { modelSelection })
    : undefined;
  const { allowedTools, unlistedTools } = selection;
  const workspaceWrites = resolveWorkspaceWritesV1(
    selection.workspaceWrites, executionParams.execution.workspaceWrites, params.startContext.agentStartWorkspaceWrites,
  );
  return {
    sessionId,
    intent: 'agent',
    backendTarget: selection.agentTarget,
    ...(selection.projectContext ? { projectContext: selection.projectContext } : {}),
    instructions: params.instructions,
    localInputId,
    resultContract: resolveWorkflowStepResultContractV1(executionParams.step),
    ...(isUnattendedWorkflowRun(executionParams.automationCause) ? { workflowOwnsRunFailure: true } : {}),
    ...(selection.helperQuietReport
      ? { tellLeadWhenQuietAfterMs: readAdmittedHelperQuietInterval('status' in selection.helperQuietReport
        ? selection.helperQuietReport : { status: 'available', ...selection.helperQuietReport }) } : {}),
    ...(selection.approvalProfileId === undefined ? {} : { approvalProfileId: selection.approvalProfileId }),
    // The Session vocabulary's launch Profile; the Run's own profileId names its plugin execution Profile.
    ...(selection.profileId ? { launchProfileId: selection.profileId } : {}),
    ...(workspaceWrites ? { workspaceWrites } : {}),
    ...(selection.codingPromptBehaviorOverrides === undefined ? {}
      : { codingPromptBehaviorOverrides: selection.codingPromptBehaviorOverrides }),
    ...(selection.secretReferenceOverlay ? { secretReferenceOverlay: selection.secretReferenceOverlay } : {}),
    permissionMode: params.permissionMode,
    ...(allowedTools !== undefined ? { allowedTools } : {}),
    ...(unlistedTools !== undefined ? { unlistedTools } : {}),
    retentionPolicy: 'resumable',
    runClass: 'long_lived',
    ioMode: 'request_response',
    cwd: executionParams.workspace.directory,
    ...(modelSelection ? { modelId: modelSelection.ref.modelId, ...runModelSelection } : {}),
    ...(selection.sessionConfigOptionOverrides
      ? { sessionConfigOptionOverrides: selection.sessionConfigOptionOverrides }
      : {}),
    ...(selection.capabilitySelection !== undefined ? { capabilitySelection: selection.capabilitySelection } : {}),
    ...(selection.connectedServices !== undefined
      ? { connectedServices: selection.connectedServices }
      : {}),
    ...(selection.acpSessionModeId !== undefined
      ? { acpSessionModeId: selection.acpSessionModeId }
      : {}),
    ...(selection.runtimeDescriptorV1 !== undefined
      ? { runtimeDescriptorV1: selection.runtimeDescriptorV1 }
      : {}),
  };
}

function workflowExecutionRunStartContext(
  context: RpcActionExecutorContext,
  localInputId: string,
  admission: Pick<WorkflowDetachedExecutionRunStepExecutorDeps, 'workDepth' | 'usageLimitRecoveryPreference'>,
  execution: Parameters<WorkflowStepExecutor>[0]['execution'],
  role?: Parameters<WorkflowStepExecutor>[0]['role'],
) {
  const roleReferences = role && projectRoleInstructionStackV1(role.instructions);
  return {
    ...context,
    workflowRoleReferences: roleReferences?.length ? roleReferences : undefined,
    // This creates an already-admitted Workflow Agent leaf. The Action caller
    // still carries its accepted authorization and currentness checks; it is
    // not a new Agent request that would re-admit or increment the Run depth.
    agentStartWorkDepth: admission.workDepth + 1,
    workflowUsageLimitRecoveryPreference: readWorkflowStepUsageLimitRecoveryPreference(execution) ?? admission.usageLimitRecoveryPreference,
    agentStartWorkspaceWrites: resolveWorkspaceWritesV1(
      context.agentStartWorkspaceWrites, context.agentStartContext?.callerLimits?.workspaceWrites, role?.workspaceWrites,
    ),
    actionRequestId: `${localInputId}:execution-run-start`,
  };
}

async function startWorkflowRun(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: Parameters<WorkflowStepExecutor>[0],
  context: ReturnType<typeof workflowExecutionRunStartContext>,
  input: ReturnType<typeof buildNativeAgentRunStartInput>,
  instructions: string,
) {
  const sink = readExecutionRunWorkflowObservationSink(context.executionRunWorkflowObservationSink);
  let checkpoint: Promise<void> | undefined;
  let waitingForHome = false;
  const beforeInputAdmission = () => checkpoint ??= (async () => {
    assertWorkflowAdmissionSignal(params.signal);
    await params.beforeInputAdmission(instructions);
    assertWorkflowAdmissionSignal(params.signal);
  })();
  const dispatch = async () => {
    assertWorkflowAdmissionSignal(params.signal);
    waitingForHome = false;
    const started = await deps.actionExecutor.execute('execution.run.start', input, {
      ...context,
      ...(sink ? { executionRunWorkflowObservationSink: { ...sink, beforeInputAdmission } } : {}),
    });
    await checkpoint;
    if (started.ok) {
      // A retained approval or a rejoined Run passes no new publication. A stopped step ends its late Run below.
      if (!params.signal?.aborted) await beforeInputAdmission();
      return started;
    }
    assertWorkflowAdmissionSignal(params.signal);
    if (!checkpoint && readExecutionRunStartRunCreation(started.details) === 'noRunCreated'
      && !isActionOutcomeUnknownErrorCodeV1(started.errorCode) && started.failureCause?.phase === 'session.home.read') {
      const { errorCode, httpStatus } = started.failureCause;
      const transport = { code: errorCode, status: httpStatus };
      if (params.signal && shouldRepeatHomeExchange(transport)) {
        waitingForHome = true;
        throw transport;
      }
    }
    return started;
  };
  try {
    return await (params.signal ? retryHomeOperation({
      signal: params.signal, pollIntervalMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs,
      shouldRetry: () => waitingForHome,
    }, dispatch) : dispatch());
  } catch (error) {
    assertWorkflowAdmissionSignal(params.signal);
    throw error;
  }
}

type DetachedRunPreparationParams = Omit<Parameters<WorkflowStepPreparer>[0], 'producerBinding'>
  & Pick<Parameters<WorkflowStepExecutor>[0], 'tools'> & Readonly<{ producerBinding?: WorkflowProducerBinding }>;

async function resolveRetainedConversation(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: DetachedRunPreparationParams,
  resolution: ReturnType<typeof resolveWorkflowConversationSelection>,
  requestedRuntimeSelection?: WorkflowRetainedRuntimeSelectionV1,
): Promise<WorkflowExecutionRunConversation | null> {
  if (resolution.kind === 'unavailable') {
    throw new WorkflowExecutionRunCompositionError('workflow_conversation_unavailable');
  }
  if (resolution.kind === 'observe' || resolution.kind === 'retained') {
    if (resolution.execution.kind !== 'detached_run' || !params.recoveryPreviousWorkspace) {
      throw new WorkflowExecutionRunCompositionError('workflow_conversation_unavailable');
    }
    const execution = resolution.execution;
    return {
      runId: execution.runId,
      machineId: params.recoveryPreviousWorkspace.machineId,
      directory: params.recoveryPreviousWorkspace.directory,
      runtimeSelection: execution.runtimeSelection,
      ...(execution.providerResumeIdentity ? { providerResumeIdentity: execution.providerResumeIdentity } : {}),
    };
  }
  const selection = resolution.binding;
  if (selection.kind === 'fresh') return null;
  if (selection.kind === 'existing_session' || selection.kind === 'origin_session') {
    throw new WorkflowExecutionRunCompositionError('workflow_conversation_unavailable');
  }
  const conversation = selection.kind === 'shared'
    ? await deps.resolveSharedRunConversation({ runId: params.runId, invocation: params.invocation,
        conversationBinding: selection })
    : await deps.resolveProducerConversation({
        runId: params.runId,
        producer: selection.producer,
        invocation: params.invocation,
        ...(params.producerBinding ? { producerBinding: params.producerBinding } : {}),
      });
  if (!conversation && selection.kind === 'from_step') {
    throw new WorkflowExecutionRunCompositionError('workflow_conversation_unavailable');
  }
  if (conversation) {
    const requested = requestedRuntimeSelection && (() => {
      const connectedServices = readHeldWorkflowStepAccounts(deps.startHost?.credentials, requestedRuntimeSelection);
      return connectedServices === undefined ? requestedRuntimeSelection : { ...requestedRuntimeSelection, connectedServices };
    })();
    if (!requested || !areWorkflowRetainedRuntimeSelectionsEqualV1(conversation.runtimeSelection, requested)) {
      throw new WorkflowExecutionRunCompositionError('workflow_conversation_unavailable');
    }
  }
  return conversation;
}

async function openWorkflowExecutionRunImages(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: Parameters<WorkflowStepExecutor>[0],
  context: RpcActionExecutorContext,
  nativeSignal: AbortSignal,
): Promise<readonly ExecutionRunWorkflowInputImage[]> {
  const signal = params.signal ? AbortSignal.any([params.signal, nativeSignal]) : nativeSignal;
  const images: ExecutionRunWorkflowInputImage[] = [];
  for (const { serverId, artifactId, revision } of params.input.imageInputs ?? []) {
    signal.throwIfAborted();
    let bytes: Uint8Array | undefined;
    const read = await deps.actionExecutor.execute('artifact.get', { artifactId, revision }, {
      ...context, signal, artifactReadOnly: true,
      artifactBinaryTransfer: {
        expectedHomeServerId: serverId,
        opened(id, content) { if (id === artifactId) bytes = content; },
      },
    });
    signal.throwIfAborted();
    if (!read.ok) throw Object.assign(new Error(read.error), { code: read.errorCode, failureCause: read.failureCause });
    const parsed = ArtifactActionOutputSchemasV1['artifact.get'].safeParse(read.result);
    const artifact = parsed.success ? parsed.data.artifact : null;
    if (artifact?.artifactId !== artifactId || artifact.revision.bodyVersion !== revision.bodyVersion
      || artifact.revision.headerVersion !== revision.headerVersion) throw new WorkflowExecutionRunCompositionError('artifact_revision_unavailable');
    const declaredMime = typeof artifact.body === 'object' && typeof artifact.body?.mime === 'string' ? artifact.body.mime : undefined;
    const image = bytes && declaredMime && projectVerifiedArtifactInputImage(bytes, declaredMime);
    if (!image) throw new WorkflowExecutionRunCompositionError('artifact_content_unavailable');
    images.push({ id: artifactId, ...image });
  }
  return images;
}

function buildWorkflowStructuredInput(input: Parameters<WorkflowStepExecutor>[0]['input']) {
  const imageCount = input.imageInputs?.length ?? 0;
  if (input.references.length === 0 && input.attachments.length === 0 && imageCount === 0) return undefined;
  return HappierStructuredInputV1Schema.parse({
    v: 1,
    ...(imageCount > 0 ? { workflowImageInputCount: imageCount } : {}),
    ...(input.references.length > 0 ? { mentions: input.references } : {}),
    ...(input.attachments.length > 0 ? { composerAttachments: input.attachments } : {}),
  });
}

export async function prepareWorkflowDetachedExecutionRunStep(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
  params: DetachedRunPreparationParams,
): Promise<PreparedWorkflowDetachedExecutionRun> {
  if (params.invocation.execution) {
    if (params.invocation.execution.kind !== 'detached_run') {
      throw new WorkflowExecutionRunCompositionError('continuation_unavailable');
    }
    return {
      kind: 'workflow_detached_execution_run',
      retainedConversation: null,
      runtimeSelection: params.invocation.execution.runtimeSelection ?? {},
    };
  }
  const conversation = resolveWorkflowConversationSelection(params);
  if (conversation.kind === 'retained') {
    const retainedConversation = await resolveRetainedConversation(deps, params, conversation);
    const runtimeSelection = retainedConversation?.runtimeSelection;
    if (!runtimeSelection?.permissionMode) {
      throw new WorkflowExecutionRunCompositionError('workflow_conversation_unavailable');
    }
    return { kind: 'workflow_detached_execution_run', retainedConversation, runtimeSelection };
  }
  const permission = assertNonEscalatingPermissionMode({
    requestedMode: params.execution.permissionMode ?? 'default',
    callerMode: params.authorization.admittedPermissionCeiling,
  });
  if (!permission.ok) {
    throw new WorkflowExecutionRunCompositionError('workflow_permission_escalation_denied');
  }
  const earlier = params.recoveryPreviousExecution;
  const retained = params.invocation.recovery?.conversation === 'fresh_agent' && earlier?.kind === 'detached_run'
    ? earlier.runtimeSelection : undefined;
  const retrySelection = retained ? projectWorkflowRetryStartSelection(params.execution, retained, 'current') : undefined;
  const agentTarget = retrySelection ? retrySelection.agentTarget : params.execution.agentTarget;
  const asksBeforeWriting = workflowTriggerRequiresAsk(params.origin, params.automationCause);
  const toolFree = params.tools !== undefined || params.step.decisionMode !== undefined;
  const runtimeSelection = projectWorkflowRetainedRuntimeSelectionV1({
    ...params.execution,
    ...retrySelection,
    permissionMode: asksBeforeWriting ? resolveWorkflowAskSessionPermission(permission.normalizedMode) : permission.normalizedMode,
    ...(asksBeforeWriting ? {
      approvalProfileId: resolveWorkflowApprovalProfileSelectionV1({
        step: params.execution.approvalProfileId,
        admitted: { from: 'trigger', profileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
      }).profileId,
      workspaceWrites: resolveWorkspaceWritesV1(params.execution.workspaceWrites, 'ask'),
      acpSessionModeId: retainWorkflowAskPlanMode(
        agentTarget ? resolveSessionCreationAgentTarget(agentTarget) ?? undefined : undefined,
        params.execution.acpSessionModeId,
      ),
    } : {}),
    ...(toolFree ? { allowedTools: [...(params.tools ?? [])], unlistedTools: 'deny' as const } : {}),
  });
  const retainedConversation = await resolveRetainedConversation(deps, params, conversation, runtimeSelection);
  return {
    kind: 'workflow_detached_execution_run',
    retainedConversation,
    runtimeSelection: retainedConversation?.runtimeSelection ?? runtimeSelection,
  };
}

/**
 * Native detached-Run workflow leaf. The Action/RPC/bridge owner retains all
 * Agent lifecycle, prompt admission, permission, result and resume semantics;
 * this adapter only binds workflow correspondence and caller-owned durability.
 */
export function createWorkflowDetachedExecutionRunStepExecutor(
  deps: WorkflowDetachedExecutionRunStepExecutorDeps,
): WorkflowStepExecutor {
  return async (params) => {
    const deadline = params.invocation.observationDeadline || params.step.timeoutMs !== undefined
      ? createWorkflowObservationClock(params.invocation.observationDeadline) : null;
    const onApprovalHeld = params.onApprovalHeld;
    let approvalOwnsDeadline = false;
    const resume = (invocation: WorkflowProgressEnvelopeV1): Promise<WorkflowStepExecutionResult> =>
      execute({
        ...params,
        invocation,
        onInputAccepted: async (execution, acceptedAtMs) => {
          const acceptedDeadline = acceptedAtMs === undefined
            ? await params.onInputAccepted(execution)
            : await params.onInputAccepted(execution, acceptedAtMs);
          if (acceptedAtMs !== undefined && params.step.timeoutMs !== undefined) {
            deadline?.arm(acceptedDeadline ?? acceptedAtMs + params.step.timeoutMs);
          }
          return acceptedDeadline;
        },
      }, deadline, onApprovalHeld && (release => {
        approvalOwnsDeadline = true;
        onApprovalHeld(() => { release(); deadline?.dispose(); }, resume);
      })).catch((error: unknown) => {
        // Nothing started: the token this Run began with can't carry this step.
        if (error instanceof WorkflowExecutionRunCompositionError && error.code === 'credential_scope_denied') {
          return { kind: 'failed', code: error.code, message: error.message };
        }
        throw error;
      });
    try {
      return await resume(params.invocation);
    } finally {
      if (!approvalOwnsDeadline) deadline?.dispose();
    }
  };

  async function execute(
    params: Parameters<WorkflowStepExecutor>[0],
    deadline: ReturnType<typeof createWorkflowObservationClock> | null,
    holdForApproval?: (release: () => void) => void,
  ): Promise<WorkflowStepExecutionResult> {
    const existing = params.invocation.execution;
    if (existing) {
      if (existing.kind === 'action' && (existing.actionId === 'execution.run.start' || existing.actionId === 'execution.run.send')
        && ActionApprovalRequestCreatedResultSchema.safeParse(existing.output).success) {
        const retained = WorkflowRetainedRuntimeSelectionV1Schema.safeParse(existing.input.runtimeSelection);
        if (!retained.success) return { kind: 'needs_attention', code: 'continuation_unavailable' };
        const providerResumeIdentity = existing.input.providerResumeIdentity === undefined ? undefined
          : ExecutionRunResumeHandleProviderSessionV1Schema.safeParse(existing.input.providerResumeIdentity);
        if (providerResumeIdentity && !providerResumeIdentity.success) return { kind: 'needs_attention', code: 'continuation_unavailable' };
        const context = await actionContextForObservation(deps, params, { localInputId: existing.localInputId, runtimeSelection: retained.data });
        const settlement = await readWorkflowActionApprovalSettlement({ runId: params.runId, execution: existing,
          read: async artifactId => {
            const observed = await deps.actionExecutor.execute('approval.request.get', { artifactId }, context);
            return observed.ok ? observed.result : null;
          } });
        if (!settlement || settlement.kind === 'unresolved') {
          holdForApproval?.(holdWorkflowStepInteraction({ runId: params.runId, actionRequestId: existing.actionRequestId, context }));
          return { kind: 'needs_attention', code: settlement?.code ?? 'approval_unavailable' };
        }
        if (settlement.kind === 'outcome_uncertain') return settlement;
        if (settlement.kind !== 'completed') {
          return { kind: 'failed', code: settlement.code ?? 'action_failed',
            ...(settlement.failureCause === undefined ? {} : { failureCause: settlement.failureCause }) };
        }
        const started = existing.actionId === 'execution.run.start' ? ExecutionRunStartResponseAnswerSchema.safeParse(settlement.result) : null;
        const runId = started?.success ? started.data.runId
          : existing.actionId === 'execution.run.send' && typeof existing.input.runId === 'string' ? existing.input.runId : null;
        if (!runId) return { kind: 'outcome_uncertain', code: 'execution_run_start_ambiguous' };
        const execution = { kind: 'detached_run' as const, runId,
          localInputId: existing.localInputId, runtimeSelection: retained.data,
          ...(providerResumeIdentity?.success ? { providerResumeIdentity: providerResumeIdentity.data } : {}) };
        await params.onInputAccepted(execution);
        return await observeExactRunInput({ deps, executionParams: params, runId: execution.runId,
          localInputId: execution.localInputId, runtimeSelection: retained.data, sessionId: null, context, deadline });
      }
      if (existing.kind === 'action' && existing.actionId === 'execution.run.start'
        && typeof existing.input.runId === 'string') {
        const retained = WorkflowRetainedRuntimeSelectionV1Schema.safeParse(existing.input.runtimeSelection);
        if (!retained.success) return { kind: 'needs_attention', code: 'continuation_unavailable' };
        const execution = { kind: 'detached_run' as const, runId: existing.input.runId,
          localInputId: existing.localInputId, runtimeSelection: retained.data };
        const observed = await observeExactRunInput({ deps, executionParams: params, runId: execution.runId,
          localInputId: execution.localInputId, runtimeSelection: retained.data, sessionId: null,
          context: await actionContextForObservation(deps, params, { localInputId: execution.localInputId, runtimeSelection: retained.data }), deadline });
        if (observed.kind === 'completed') await params.onInputAccepted(execution);
        return observed;
      }
      if (existing.kind !== 'detached_run') {
        return { kind: 'needs_attention', code: 'continuation_unavailable' };
      }
      return await observeExactRunInput({
        deps, executionParams: params, runId: existing.runId, localInputId: existing.localInputId,
        runtimeSelection: existing.runtimeSelection ?? {},
        sessionId: null, context: await actionContextForObservation(deps, params, {
          localInputId: existing.localInputId, runtimeSelection: existing.runtimeSelection ?? {},
        }), deadline,
      });
    }
    let prepared: PreparedWorkflowDetachedExecutionRun;
    try {
      prepared = isPreparedWorkflowDetachedExecutionRun(params.preparedStep)
        ? params.preparedStep
        : await prepareWorkflowDetachedExecutionRunStep(deps, params);
    } catch (error) {
      if (error instanceof WorkflowExecutionRunCompositionError) {
        return {
          kind: error.code === 'workflow_permission_escalation_denied' ? 'failed' : 'needs_attention',
          code: error.code,
        };
      }
      throw error;
    }
    const { runtimeSelection: chosen, retainedConversation } = prepared;
    // Fresh preparation carries the normalized mode. Legacy retained selections
    // may omit it and are only usable on the exact-input observation path above.
    const permissionMode = chosen.permissionMode;
    if (permissionMode == null) return { kind: 'needs_attention', code: 'continuation_unavailable' };
    try {
      // The coordinator holds the owner gate before preparation. Workspace
      // selection and input dispatch must consume that same exact identity.
      if (retainedConversation) validateConversation(retainedConversation, params);
    } catch (error) {
      if (error instanceof WorkflowExecutionRunCompositionError) {
        return { kind: 'needs_attention', code: error.code };
      }
      throw error;
    }
    const localInputId = deriveWorkflowSessionInputLocalIdV2({
      purpose: 'invocation',
      runId: params.runId,
      invocationRecordId: params.invocationRecordId ?? params.invocation.logicalInvocationRecordId,
    });
    const resultContract: ExecutionRunResultContractV1 = resolveWorkflowStepResultContractV1(params.step);
    const roleInstructions = params.input.renderedText === undefined ? await deps.resolveRoleInstructions?.(params) : undefined;
    const renderedText = params.input.renderedText ?? withWorkflowRoleInstructions(params.input.text, roleInstructions);
    const admittedContext = await actionContextFor(deps, params, chosen);
    let lentSelection: WorkflowRetainedRuntimeSelectionV1 | undefined;
    const observation = { localInputId, runtimeSelection: chosen };
    const resolveStartSignIns = async (selection: WorkflowRetainedRuntimeSelectionV1) => {
      const lent = await readStepAccounts(deps, admittedContext, selection, params.workspace.machineId, params.signal);
      if (lent.ok) {
        lentSelection = lent.selection;
        observation.runtimeSelection = lent.retainedSelection ?? lent.selection;
      }
      return lent;
    };
    if (!params.observationOnly && !retainedConversation) {
      const lent = await resolveStartSignIns(chosen);
      if (!lent.ok) return refuseWorkflowRunStepSignIn(lent);
    }
    const context = withRunObservation(deps, params, admittedContext, observation);
    const retainApproval = async (actionId: 'execution.run.start' | 'execution.run.send', value: unknown,
      retainedRunId?: string, providerResumeIdentity?: ExecutionRunResumeHandleProviderSessionV1): Promise<boolean> => {
      const approval = ActionApprovalRequestCreatedResultSchema.safeParse(value);
      if (!approval.success || approval.data.actionId !== actionId) return false;
      const actionRequestId = `${localInputId}:${actionId === 'execution.run.start' ? 'execution-run-start' : 'execution-run-send'}`;
      holdForApproval?.(holdWorkflowStepInteraction({ runId: params.runId, actionRequestId, context }));
      await params.onExecutionObservation?.({ execution: { kind: 'action', actionId, actionRequestId, localInputId,
        input: { runtimeSelection: projectNativeJsonValueForTransport(observation.runtimeSelection),
          ...(retainedRunId ? { runId: retainedRunId } : {}),
          ...(providerResumeIdentity ? { providerResumeIdentity: projectNativeJsonValueForTransport(providerResumeIdentity) } : {}) }, output: approval.data } });
      return true;
    };
    let runId: string;
    let acceptedProviderResumeIdentity: ExecutionRunResumeHandleProviderSessionV1 | undefined;

    if (params.observationOnly) {
      runId = retainedConversation?.runId
        ?? deriveExecutionRunIdFromActionRequestId(`${localInputId}:execution-run-start`);
      return await observeExactRunInput({
        deps,
        executionParams: params,
        runId,
        localInputId,
        get runtimeSelection() { return observation.runtimeSelection; },
        sessionId: null,
        context,
        deadline,
      });
    }

    const structuredInput = buildWorkflowStructuredInput(params.input);

    if (retainedConversation) {
      await params.beforeInputAdmission(renderedText);
      assertWorkflowAdmissionSignal(params.signal);
      const sendContext = { ...context, actionRequestId: `${localInputId}:execution-run-send` };
      const sent = await deps.actionExecutor.execute(
        'execution.run.send',
        {
          sessionId: null,
          runId: retainedConversation.runId,
          message: renderedText,
          delivery: 'prompt',
          resume: true,
          localInputId,
          resultContract,
          ...(structuredInput ? { structuredInput } : {}),
        },
        sendContext,
      );
      if (sent.ok) {
        if (await retainApproval('execution.run.send', sent.result, retainedConversation.runId, retainedConversation.providerResumeIdentity)) return { kind: 'needs_attention', code: 'approval_required' };
        runId = retainedConversation.runId;
        acceptedProviderResumeIdentity = retainedConversation.providerResumeIdentity;
      } else {
        if (sent.errorCode !== 'execution_run_not_found') {
          const failure = classifyActionFailure(sent, { kind: 'send', id: sendContext.actionRequestId, signal: params.signal });
          if (sent.errorCode === 'execution_run_send_outcome_unknown' && !params.signal?.aborted) {
            const observed = await observeWorkflowDetachedExecutionRunInput({
              runId: retainedConversation.runId,
              localInputId,
              get: async request => {
                const result = await deps.actionExecutor.execute('execution.run.get', { sessionId: null, ...request }, context);
                return result.ok ? result.result : null;
              },
            }).catch(() => null);
            // The lost acknowledgement did not save correspondence. Rejoin it only
            // when the Run owner proves this exact input is no longer executing.
            if (observed?.kind === 'outcome_uncertain' && observed.uncertainPriorEffects?.activity === 'stopped') {
              await params.onInputAccepted({
                kind: 'detached_run', runId: retainedConversation.runId, localInputId, runtimeSelection: observation.runtimeSelection,
                ...(retainedConversation.providerResumeIdentity
                  ? { providerResumeIdentity: retainedConversation.providerResumeIdentity } : {}),
              });
            }
          }
          return failure;
        }
        const sameConversationRetry = params.invocation.recovery?.conversation === 'same_conversation';
        const retained = observation.runtimeSelection;
        let selection: WorkflowRetainedRuntimeSelectionV1 = { ...retained,
          ...projectWorkflowRetryStartSelection({}, retained, sameConversationRetry ? 'retained' : 'current') };
        const providerResumeIdentity = retainedConversation.providerResumeIdentity;
        if (!selection.agentTarget || !providerResumeIdentity
          || !areExecutionRunBackendTargetsEqual(
            providerResumeIdentity.backendTarget,
            selection.agentTarget,
          )) {
          return { kind: 'needs_attention', code: 'continuation_unavailable' };
        }
        const instructions = renderWorkflowRunStartInstructions(params.input, roleInstructions);
        if (instructions === null) return { kind: 'failed', code: 'workflow_input_too_large' };
        const unresolvedPool = Object.values(selection.connectedServices?.bindingsByServiceId ?? {})
          .some(binding => binding.source === 'connected' && binding.selection === 'group');
        if (sameConversationRetry) {
          // Reopening an admitted retry uses its saved payer and keeps the original pool identity in progress.
          if (unresolvedPool) return { kind: 'needs_attention', code: 'continuation_unavailable' };
          const lent = await readStepAccounts(deps, admittedContext, selection, params.workspace.machineId, params.signal);
          if (!lent.ok) return refuseWorkflowRunStepSignIn(lent);
          selection = lent.selection;
        } else if (unresolvedPool) {
          const lent = await resolveStartSignIns(selection);
          if (!lent.ok) return refuseWorkflowRunStepSignIn(lent);
          selection = lent.selection;
        }
        const startContext = workflowExecutionRunStartContext(context, localInputId, deps, params.execution, params.role);
        const started = await startWorkflowRun(
          deps, params, startContext,
          {
            ...buildNativeAgentRunStartInput({
              executionParams: params,
              sessionId: null,
              startContext,
              localInputId,
              instructions,
              selection,
              permissionMode,
            }),
            resumeHandle: providerResumeIdentity,
            ...(structuredInput ? { structuredInput } : {}),
          },
          instructions,
        );
        if (!started.ok) return classifyActionFailure(started, { kind: 'start', id: startContext.actionRequestId, workflowRunId: params.runId, signal: params.signal });
        if (await retainApproval('execution.run.start', started.result, undefined, providerResumeIdentity)) return { kind: 'needs_attention', code: 'approval_required' };
        const payload = ExecutionRunStartResponseAnswerSchema.safeParse(started.result);
        if (!payload.success) {
          return { kind: 'outcome_uncertain', code: 'execution_run_start_ambiguous' };
        }
        runId = payload.data.runId;
        acceptedProviderResumeIdentity = providerResumeIdentity;
      }
    } else {
      const selection = lentSelection ?? observation.runtimeSelection;
      if (!selection.agentTarget) return { kind: 'failed', code: 'target_unavailable' };
      // A recovered prompt belongs to the comparison originally opened for it.
      const check = permissionMode === 'read-only' && params.input.renderedText === undefined
        ? await openWorkflowFixCheck(deps, params, context) : null;
      if (check?.kind === 'failed') return { kind: 'failed', code: check.failure.errorCode ?? 'review_record_unavailable', message: check.failure.error,
        ...(check.failure.failureCause ? { failureCause: check.failure.failureCause } : {}) };
      if (check?.kind === 'empty') return { kind: 'completed', result: '' };
      const instructions = renderWorkflowRunStartInstructions(params.input, roleInstructions, check?.instruction);
      if (instructions === null) return { kind: 'failed', code: 'workflow_input_too_large' };
      const startContext = workflowExecutionRunStartContext(
        check ? { ...context, reviewVerification: check.scope } : context, localInputId, deps, params.execution, params.role,
      );
      const started = await startWorkflowRun(
        deps, params, startContext,
        {
          ...buildNativeAgentRunStartInput({
            executionParams: params,
            sessionId: null,
            startContext,
            localInputId,
            instructions,
            selection,
            permissionMode,
          }),
          ...(params.execution.profileRevision ? { launchProfileRevision: params.execution.profileRevision } : {}),
          ...(structuredInput ? { structuredInput } : {}),
        },
        instructions,
      );
      if (!started.ok) return classifyActionFailure(started, { kind: 'start', id: startContext.actionRequestId, workflowRunId: params.runId, signal: params.signal });
      if (await retainApproval('execution.run.start', started.result)) return { kind: 'needs_attention', code: 'approval_required' };
      const payload = ExecutionRunStartResponseAnswerSchema.safeParse(started.result);
      if (!payload.success) {
        return { kind: 'outcome_uncertain', code: 'execution_run_start_ambiguous' };
      }
      runId = payload.data.runId;
    }

    try {
      await params.onInputAccepted({
        kind: 'detached_run', runId, localInputId, runtimeSelection: observation.runtimeSelection,
        ...(acceptedProviderResumeIdentity ? { providerResumeIdentity: acceptedProviderResumeIdentity } : {}),
      });
    } catch (error) {
      if (params.signal?.aborted && classifyWorkflowAbort(params.signal) !== 'interrupted') {
        await settleOwnedRunInputAfterAbort({
          deps, executionParams: params, runId, localInputId, sessionId: null, context,
        });
      }
      throw error;
    }
    return await observeExactRunInput({
      deps,
      executionParams: params,
      runId,
      localInputId,
      get runtimeSelection() { return observation.runtimeSelection; },
      sessionId: null,
      context,
      deadline,
    });
  }
}

/** One origin-neutral selector. Agent identity never decides execution placement. */
export function createWorkflowStepExecutorDispatcher(executors: Readonly<{
  session: WorkflowStepExecutor;
  detachedRun: WorkflowStepExecutor;
}>): WorkflowStepExecutor {
  return async (params) => {
    switch (params.executionTarget.kind) {
      case 'session': return await executors.session(params);
      case 'detached_run': return await executors.detachedRun(params);
    }
  };
}
