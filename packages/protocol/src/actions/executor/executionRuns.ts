import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { readHostAdmittedReviewedChildV1 } from './deploymentRoleChild.js';
import { ExecutionRunLaunchOriginSchema, type ExecutionRunLaunchOrigin } from '../../execution/runs/startRequest.js';
import { DiscussionSelectionSourceV1Schema } from '../../discussions/content.js';
import { SessionInputSourceSessionV1Schema } from '../../sessions/messages/sessionInputAdmission.js';
import { normalizeId } from './inputReading.js';
import { normalizeResolvedOptions, tryNormalizeExecutionBackendOptionValue } from '../../inputs/inputOptions.js';
import { BackendTargetKeyV2Schema, buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { BackendTargetKeyV2InputSchema } from '../../backends/targets/backendTargetRefV2.js';
import { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from '../../teams/credentials/resourceV1.js';
import { readRecord, isRecord, hasOwn } from '../../inputs/inputRecords.js';
import { resolveExecutionBackendTargetSelectionForValue } from '../resolveActionBackendTargetSelection.js';
import { buildBackendTargetKey } from '../../backends/targets/backendTargetRef.js';
import { readExecutionRunStartRunCreation, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema, withExecutionRunStartFailureDetails } from '../../execution/runs/responseSchemas.js';
import { readActionFailureEnvelope, readFailureEnvelopeDetails } from './actionFailureEnvelope.js';
import { normalizeActionExecutorThrownError } from './resultProjection.js';
import type { ActionExecuteFailure } from './types.js';
import { projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1, type ActionFailureCauseV1 } from '../actionExecutionResult.js';
import { isReviewNewRoundRunActionV1, REVIEW_NEW_ROUND_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { ExecutionRunActionInputSchema, ExecutionRunStartActionRequestSchema, ExecutionRunStartInputSchema } from '../specs/executionRuns.js';
import { resolveSessionIdFromInput } from './sessionScope.js';
import { carryActionFailureDiagnostic } from './actionFailureDiagnostic.js';
import { isModelRefGrantedByConstraintsV1, type CallerInputConstraintsV1 } from '../../auth/apiTokenGrant.js';
import { resolveBackendTargetKeyV2, type BackendTargetRefV2Input } from '../../backends/targets/backendTargetRefV2.js';
import type { ProviderBoundModelRef } from '../../providers/selection/v1.js';
import { PersonalSessionModelRefSchema, projectSessionModelRefToExecutionModelSelection } from '../../providers/selection/v2.js';
import type { SessionModelRefV2 } from '../../providers/selection/v2.js';
import { resolveInheritedApprovalProfileIdV1 } from '../approvalProfiles.js';
import { resolveWorkflowAgentBirthApprovalProfileIdV1 } from '../../workflows/workflowDefinitionV1.js';
import { actionStartTargetUnavailableV1, openPersonAgentStartV1, stampAgentStartSelectionV1 } from './agentStartAdmission.js';
import { refuseAgentStartWhenNotReadyV1 } from './agents/agentBackendReadiness.js';
import { prepareSessionStartV1, projectSessionStartPresetV1 } from '../../sessions/creation/resolveSessionStartV1.js';
import { executionRunPermissionModeFromSessionModeV1, executionRunPermissionIntentV1 } from '../executionRunActionPermissionMode.js';
import { actionInputValidationFailure } from './actionInputValidation.js';

/** Resolve an authored Preset under the requester before authorization records the Run input. */
export async function prepareExecutionRunPresetV1(
  input: ReturnType<typeof ExecutionRunStartInputSchema.parse>,
  context: ActionExecutorContext,
  deps: Pick<ActionExecutorDeps, 'profileActionExecute' | 'roleActionExecute' | 'readSessionStartAgentRouting'>,
) {
  const { presetId, ...authored } = input;
  if (!presetId) return { ok: true as const, input: authored };
  const opened = await openPersonAgentStartV1({ profileId: presetId, roleId: authored.roleId,
    secretReferenceOverlay: authored.secretReferenceOverlay }, deps, context, 'background_run');
  if (!opened.ok) return opened;
  const { preset, role } = opened.documents;
  const routingFor = (key: string) => {
    const canonical = BackendTargetKeyV2Schema.safeParse(key);
    if (!canonical.success) return undefined;
    if (deps.readSessionStartAgentRouting) return deps.readSessionStartAgentRouting(canonical.data);
    const target = parseBackendTargetKeyV2(canonical.data);
    // A Preset configures an Agent; another backend cannot take its fields.
    return target.kind === 'agent' ? { key: canonical.data, target } : undefined;
  };
  const target = authored.backendTarget && routingFor(buildBackendTargetKeyV2(authored.backendTarget));
  if (authored.backendTarget && !target) {
    return actionStartTargetUnavailableV1(context, 'agent_start_context', 'selection_unavailable');
  }
  const explicitModel = authored.modelId !== undefined || authored.modelSelection !== undefined
    || authored.teamCredentialModel !== undefined;
  const prepared = prepareSessionStartV1({
    composer: { target, modelSelection: explicitModel ? null : undefined,
      permissionMode: authored.permissionMode && executionRunPermissionIntentV1(authored.permissionMode),
      capabilitySelection: authored.capabilitySelection, approvalProfileId: authored.approvalProfileId },
    preset: preset && projectSessionStartPresetV1(preset),
    role: role && { ok: true, selection: role },
    account: {}, managed: {}, routingFor,
  });
  if (!prepared.ok) return { ok: false as const, errorCode: prepared.refusal.code, error: prepared.refusal.code, details: prepared.refusal };
  // Some attached Runs and task-owned runners can launch without a backend
  // choice. The Run schema owns that decision after any Preset fields settle.
  const selected = prepared.agentTarget ? prepared.complete() : undefined;
  if (selected?.ok === false) return { ok: false as const, errorCode: selected.refusal.code, error: selected.refusal.code, details: selected.refusal };
  const fields = selected?.fields;
  const admitted = ExecutionRunStartActionRequestSchema.safeParse({
    ...authored,
    launchProfileId: presetId,
    roleId: role?.roleId,
    ...(fields ? {
      backendTarget: authored.backendTarget ?? fields.agentTarget,
      permissionMode: authored.permissionMode ?? (fields.permissionMode && executionRunPermissionModeFromSessionModeV1(fields.permissionMode)),
      ...(fields.modelSelection ? projectSessionModelRefToExecutionModelSelection(fields.modelSelection.ref) : {}),
      approvalProfileId: fields.approvalProfileId,
      capabilitySelection: fields.capabilitySelection ?? undefined,
      codingPromptBehaviorOverrides: authored.codingPromptBehaviorOverrides ?? fields.codingPromptBehaviorOverrides,
    } : {}),
  });
  return admitted.success ? { ok: true as const, input: admitted.data } : actionInputValidationFailure(admitted.error);
}


/** Public Run aliases and original Machine delivery share the semantic Review root. */
export function projectReviewNewRoundRunInvocationV1(actionId: string, input: unknown, context: ActionExecutorContext):
  Readonly<{ actionId: typeof REVIEW_NEW_ROUND_ACTION_ID_V1; input: Record<string, unknown> }> | null {
  if (!isReviewNewRoundRunActionV1(actionId, readRecord(input).actionId)) return null;
  const native = ExecutionRunActionInputSchema.safeParse(input);
  if (!native.success) return null;
  const sessionId = resolveSessionIdFromInput(native.data, context);
  return { actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: { ...readRecord(native.data.input), runId: native.data.runId,
      ...(sessionId ? { sessionId } : { target: { kind: 'detached' } }) } };
}

/** Native Run dispatch consumes the same admitted selection for every start Action. */
export async function startExecutionRunWithSelectionV1(
  deps: ActionExecutorDeps,
  sessionId: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[0],
  input: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[1],
  opts: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2],
  context: ActionExecutorContext,
) {
  if (!deps.executionRunStart) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.start' };
  const resolved = context.agentStartContext;
  const machineId = opts?.targetMachineId ?? context.executionRunTargetMachineId;
  const current = resolved && machineId && machineId !== resolved.baseline.machineId
    ? { ...resolved, baseline: { machineId: resolved.baseline.machineId, directory: resolved.baseline.directory } } : resolved;
  const birthDefault = sessionId === null ? context.newSessionApprovalProfileId : undefined;
  const inheritedProfile = resolveWorkflowAgentBirthApprovalProfileIdV1(context.approvalProfileId, birthDefault);
  // An attached host can inherit the Session profile. A detached host can use
  // its default when neither the caller nor its admission chose a profile.
  const leaveProfileToHost = input.approvalProfileId === undefined && (sessionId === null
    ? !input.resumeHandle && birthDefault === undefined && inheritedProfile == null
    : inheritedProfile === undefined);
  const { approvalProfileId, ...startInput } = input;
  const request = leaveProfileToHost ? startInput : { ...startInput,
    approvalProfileId: resolveInheritedApprovalProfileIdV1(approvalProfileId, inheritedProfile) };
  const admitted = current && !context.startedCrewRunRow
    ? stampAgentStartSelectionV1(request, { workDepth: context.agentStartWorkDepth ?? 0 }, 'execution_run', current) : request;
  // The refusal-only baseline cannot admit other selections that previously
  // needed a full snapshot. An explicit Account default is already independent.
  if (resolved?.baseline.directParentCustody
    && (!current?.baseline.directParentCustody || input.childSelection !== 'agentDefault' && !context.startedCrewRunRow)) {
    return classifyExecutionRunStartFailure(actionStartTargetUnavailableV1(context, 'agent_start_context', 'caller_agent_unavailable'), 'noRunCreated');
  }
  const notReady = await refuseAgentStartWhenNotReadyV1(deps, {
    machineId: machineId ?? opts?.exactMachineId ?? resolved?.baseline.machineId ?? normalizeId(context.defaultSessionMachineId),
    backendTarget: input.backendTarget,
  }, context);
  if (notReady) return notReady;
  const modelNotGranted = refuseExecutionRunStartOutsideCallerModelsV1(admitted, context);
  if (modelNotGranted) return modelNotGranted;
  return deps.executionRunStart(sessionId, admitted, { ...opts,
    ...(current ? { agentStartContext: current } : {}),
    ...(context.startedCrewRunRow ? { startedCrewRow: context.startedCrewRunRow, startedCrewRole: context.startedCrewRunRole } : {}),
    approvalProfileTeamOrGroupDerived:
    input.approvalProfileId === undefined && context.approvalProfileTeamOrGroupDerived === true });
}

/** The model a Start request names, in the vocabulary the caller-constraint owner reads. */
function readExecutionRunStartModelRefV1(request: Readonly<Record<string, unknown>>): ProviderBoundModelRef | SessionModelRefV2 | 'automatic' {
  if (request.teamCredentialModel !== undefined) {
    const team = TeamCredentialProviderModelSelectionV1Schema.safeParse(request.teamCredentialModel);
    if (!team.success) return 'automatic';
    const { kind: _kind, ...teamRef } = team.data;
    return { source: 'team_resource', ...teamRef };
  }
  if (request.modelSelection != null) {
    const selection = PersonalSessionModelRefSchema.safeParse(request.modelSelection);
    return selection.success ? selection.data : 'automatic';
  }
  const modelId = normalizeId(request.modelId);
  if (!modelId) return 'automatic';
  try {
    return { agentTargetKey: resolveBackendTargetKeyV2((request.runnerAgentTarget ?? request.backendTarget) as BackendTargetRefV2Input),
      providerConnectionId: null, modelId };
  } catch {
    return 'automatic';
  }
}

/**
 * The admitted caller's model allowlist binds every Run its invocation starts,
 * including a nested Start whose model a host resolved from a saved setting.
 */
export function refuseExecutionRunStartOutsideCallerModelsV1(
  request: Readonly<Record<string, unknown>>,
  context: Pick<ActionExecutorContext, 'callerInputConstraints' | 'externalActionCredential'>,
): ActionExecuteFailure | null {
  const constraints = [context.callerInputConstraints, context.externalActionCredential?.grant]
    .filter((value): value is CallerInputConstraintsV1 => value !== undefined && value.models !== null);
  if (constraints.length === 0) return null;
  if (isModelRefGrantedByConstraintsV1(constraints, readExecutionRunStartModelRefV1(request))) return null;
  return { ok: false, errorCode: 'model_not_granted', error: 'model_not_granted',
    details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
}

export function resolveExecutionRunLaunchOrigin(ctx: ActionExecutorContext): ExecutionRunLaunchOrigin {
  const mountedOrigin = ExecutionRunLaunchOriginSchema.safeParse(ctx.executionRunLaunchOrigin);
  if (mountedOrigin.success) return mountedOrigin.data;
  const discussionSource = DiscussionSelectionSourceV1Schema.safeParse(ctx.sessionInputSource);
  if (discussionSource.success) return discussionSource.data;
  const source = SessionInputSourceSessionV1Schema.safeParse(ctx.sessionInputSource);
  if (source.success) {
    return { kind: 'session', sessionId: source.data.sourceSessionId };
  }
  if (ctx.surface === 'agent') {
    const sessionId = normalizeId(ctx.defaultSessionId);
    return sessionId ? { kind: 'session', sessionId } : { kind: 'external' };
  }
  if (ctx.surface === 'cli' || ctx.surface === 'mcp') {
    return { kind: 'external', source: ctx.surface };
  }
  return ctx.surface ? { kind: 'external', source: 'action' } : { kind: 'external' };
}

export type ExecutionRunCallOptions = NonNullable<
  Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2]
>;

export function buildExecutionRunCallOptions(
  authority: ActionExecutorContext['authority'],
  serverId: string | null,
  signal?: AbortSignal,
  originSessionId?: string | null,
  targetMachineId?: string | null,
  permissionRequestStore?: unknown,
  workflowObservationSink?: unknown,
  actionContext?: ActionExecutorContext,
): ExecutionRunCallOptions | undefined {
  const origin = normalizeId(originSessionId);
  const target = normalizeId(actionContext?.admittedMachineTarget?.machineId ?? targetMachineId);
  const targetServerId = actionContext?.admittedMachineTarget?.serverId ?? serverId;
  const actionRequestId = normalizeId(actionContext?.actionRequestId);
  const actionCaller = actionContext?.actionCaller;
  const requesterWorkAttributionV1 = actionContext?.requesterWorkAttributionV1;
  const reviewedChildActionContext = readHostAdmittedReviewedChildV1(actionContext) ? actionContext : undefined;
  if (!targetServerId && !signal && !origin && !target
    && permissionRequestStore === undefined && workflowObservationSink === undefined
    && !actionContext?.admittedHostWorkflowRequester && !actionRequestId && !actionCaller && !authority && !requesterWorkAttributionV1 && !reviewedChildActionContext && !actionContext?.onTransportIssued
    && actionContext?.actionsSettings === undefined
    && actionContext?.approvalProfileId === undefined && actionContext?.approvalProfileTeamOrGroupDerived === undefined) return undefined;
  return {
    ...(actionContext ? { runtimeAccountContext: actionContext } : {}),
    ...(targetServerId ? { serverId: targetServerId } : {}),
    ...(origin ? { originSessionId: origin } : {}),
    ...(target ? { targetMachineId: target } : {}),
    ...(signal ? { signal } : {}),
    ...(actionContext?.onTransportIssued ? { onTransportIssued: actionContext.onTransportIssued } : {}),
    ...(permissionRequestStore === undefined ? {} : { permissionRequestStore }),
    ...(workflowObservationSink === undefined ? {} : { workflowObservationSink }),
    ...(actionRequestId ? { actionRequestId } : {}),
    ...(actionCaller ? { actionCaller } : {}),
    ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
    ...(reviewedChildActionContext ? { reviewedChildActionContext } : {}),
    ...(actionContext?.admittedHostWorkflowRequester
      ? { admittedHostWorkflowRequester: actionContext.admittedHostWorkflowRequester } : {}),
    ...(authority ? { authority } : {}),
    ...(actionContext?.surface ? { surface: actionContext.surface } : {}),
    ...(actionContext?.runtimeAccountId ? { runtimeAccountId: actionContext.runtimeAccountId } : {}),
    ...(actionContext?.callerInputConstraints ? { callerInputConstraints: actionContext.callerInputConstraints } : {}),
    ...(typeof actionContext?.callerPermissionMode === 'string' ? { effectiveCallerPermissionMode: actionContext.callerPermissionMode } : {}),
    ...(actionContext?.workspaceWrites ? { workspaceWrites: actionContext.workspaceWrites } : {}),
    ...(actionContext?.approvalProfileId !== undefined ? { approvalProfileId: actionContext.approvalProfileId } : {}),
    ...(actionContext?.approvalProfileTeamOrGroupDerived !== undefined
      ? { approvalProfileTeamOrGroupDerived: actionContext.approvalProfileTeamOrGroupDerived } : {}),
    ...(actionContext?.externalActionCredential ? { externalActionCredential: actionContext.externalActionCredential } : {}),
    ...(actionContext?.externalActionExecutionAuthorization ? { externalActionExecutionAuthorization: actionContext.externalActionExecutionAuthorization } : {}),
    ...(actionContext?.externalActionTarget ? { externalActionTarget: actionContext.externalActionTarget } : {}),
    ...(actionCaller?.kind === 'workflowRun' ? { workflowRunId: actionCaller.runId } : {}),
  };
}

export async function checkDetachedExecutionRunProtocolV2(
  deps: Pick<ActionExecutorDeps, 'executionRunCheckProtocolV2'>,
  sessionId: string | null,
  opts: ExecutionRunCallOptions | undefined,
  requirement: Readonly<{
    startAndWait: boolean;
    exactInputResults?: boolean;
    runScopedAgentBindings?: boolean;
    secretReferenceOverlay?: boolean;
  }>,
): Promise<
  | Readonly<{ ok: true; opts: ExecutionRunCallOptions | undefined }>
  | Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>
> {
  // V2 is needed for any start-and-wait request, plus every detached control.
  // Ordinary Session-scoped immediate operations retain the V1 path.
  if (
    sessionId !== null
    && !requirement.startAndWait
    && requirement.exactInputResults !== true
    && requirement.runScopedAgentBindings !== true
    && requirement.secretReferenceOverlay !== true
  ) return { ok: true, opts };
  if (!deps.executionRunCheckProtocolV2) {
    return {
      ok: false,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
      ...(requirement.secretReferenceOverlay === true ? {
        details: {
          updateRequired: {
            kind: 'update_required',
            operation: 'execution.run.start',
            component: 'daemon',
            reason: 'execution_run_secret_reference_overlay_update_required',
          },
        },
      } : {}),
    };
  }
  const capability = await deps.executionRunCheckProtocolV2(sessionId, {
    detachedScope: sessionId === null,
    startAndWait: requirement.startAndWait,
    exactInputResults: requirement.exactInputResults === true,
    runScopedAgentBindings: requirement.runScopedAgentBindings === true,
    secretReferenceOverlay: requirement.secretReferenceOverlay === true,
  }, opts);
  if (!capability.ok) {
    return requirement.secretReferenceOverlay === true
      && capability.errorCode === 'execution_run_protocol_unsupported'
      ? {
          ...capability,
          details: {
            updateRequired: {
              kind: 'update_required',
              operation: 'execution.run.start',
              component: 'daemon',
              reason: 'execution_run_secret_reference_overlay_update_required',
            },
          },
        }
      : capability;
  }
  return {
    ok: true,
    opts: capability.exactMachineId
      ? { ...(opts ?? {}), exactMachineId: capability.exactMachineId }
      : opts,
  };
}

export function normalizeExecutionBackendOptionValue(value: string): string {
  const normalized = tryNormalizeExecutionBackendOptionValue(value);
  if (!normalized) {
    throw new Error('invalid_backend_target_option');
  }
  return normalized;
}

export function normalizeExecutionBackendTargetValue(value: string) {
  return parseBackendTargetKeyV2(BackendTargetKeyV2InputSchema.parse(normalizeExecutionBackendOptionValue(value)));
}

function doesTeamCredentialSelectionTargetBackend(
  selection: TeamCredentialProviderModelSelectionV1,
  backendTargetValue: string,
): boolean {
  const target = BackendTargetKeyV2InputSchema.safeParse(tryNormalizeExecutionBackendOptionValue(backendTargetValue));
  const selectedTarget = BackendTargetKeyV2InputSchema.safeParse(selection.agentTargetKey);
  return target.success && selectedTarget.success && target.data === selectedTarget.data;
}

export function resolveFanoutTeamCredentialModel(
  data: Readonly<Record<string, unknown>>,
  backendTargetValues: readonly string[],
): { ok: true; selection: TeamCredentialProviderModelSelectionV1 | null } | { ok: false } {
  if (data.teamCredentialModel === undefined) return { ok: true, selection: null };
  const parsed = TeamCredentialProviderModelSelectionV1Schema.safeParse(data.teamCredentialModel);
  if (
    !parsed.success
    || backendTargetValues.length !== 1
    || data.modelSelection !== undefined
    || (typeof data.modelId === 'string' && data.modelId.trim() !== parsed.data.modelId)
    || !doesTeamCredentialSelectionTargetBackend(parsed.data, backendTargetValues[0]!)
  ) {
    return { ok: false };
  }
  return { ok: true, selection: parsed.data };
}

export { resolveFanoutConnectedServicesSelections } from '../../connect/normalizeConnectedServiceSelectionInput.js';

export function buildAvailableExecutionBackendOptionKeys(value: unknown): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const option of normalizeResolvedOptions(value)) {
    if (option.disabled === true) continue;
    const canonicalKey = tryNormalizeExecutionBackendOptionValue(option.value);
    if (!canonicalKey) continue;
    const raw = normalizeId(option.value);
    if (raw) keys.add(raw);
    keys.add(canonicalKey);
    const selection = resolveExecutionBackendTargetSelectionForValue(option.value);
    if (selection?.backendTarget) {
      keys.add(buildBackendTargetKey(selection.backendTarget));
    }
  }
  return keys;
}

export function readReviewRunActionPayload(value: unknown): unknown {
  const transport = readRecord(value);
  const native = transport.ok === true && transport.data !== undefined ? transport.data : value;
  const host = readRecord(native);
  return host.ok === true && host.result !== undefined ? host.result : native;
}

type FanoutResultItem = Readonly<{
  key: string;
  ok: boolean;
  result?: unknown;
  errorCode?: string;
  error?: string;
  requestId?: string;
  failureCause?: ActionFailureCauseV1;
  effectAttempted?: boolean;
  details?: ReturnType<typeof withExecutionRunStartFailureDetails>;
}>;

function normalizeSuccessfulFanoutStartResult(result: unknown): unknown {
  const record = readRecord(result);
  if (
    record.ok === true
    && isRecord(record.data)
  ) {
    return record.data;
  }
  return result;
}

export function readFanoutStartError(result: unknown): Readonly<{
  errorCode?: string;
  error: string;
  requestId?: string;
  failureCause?: ActionFailureCauseV1;
  effectAttempted?: boolean;
  details: ReturnType<typeof withExecutionRunStartFailureDetails>;
}> {
  const record = readRecord(result);
  const returnedFailure = readActionFailureEnvelope(
    typeof record.errorCode !== 'string' && typeof record.code === 'string'
      ? { ...record, errorCode: record.code }
      : result,
    { treatReturnedErrorEnvelopeAsFailure: true },
  );
  const thrownFailure = !returnedFailure && result instanceof Error
    ? normalizeActionExecutorThrownError(result, 'execution.run.start', 'execution_run_failed')
    : null;
  const normalized = returnedFailure ?? thrownFailure;
  const errorCode =
    normalized?.errorCode
    ?? (typeof record.errorCode === 'string'
      ? String(record.errorCode)
      : typeof record.code === 'string'
          ? String(record.code)
          : undefined);
  const error =
    normalized?.error
    ?? (typeof record.error === 'string'
      ? String(record.error)
      : typeof record.message === 'string'
          ? String(record.message)
          : 'execution_run_failed');
  const details = normalized?.details !== undefined ? normalized.details : readFailureEnvelopeDetails(record);
  const projected = {
    error,
    ...(errorCode ? { errorCode } : {}),
    ...(normalized?.requestId !== undefined ? { requestId: normalized.requestId } : {}),
    ...(normalized?.failureCause !== undefined ? { failureCause: normalized.failureCause } : {}),
    ...(normalized?.effectAttempted !== undefined ? { effectAttempted: normalized.effectAttempted } : {}),
    details: withExecutionRunStartFailureDetails(
      details,
      hasExecutionRunStartIdentityEvidence(result)
        ? 'outcomeUnknown'
        : readExecutionRunStartRunCreation(details),
    ),
  };
  return carryActionFailureDiagnostic(
    normalized ? carryActionFailureDiagnostic(projected, normalized) : projected,
    result,
  );
}

export async function fanoutStarts(params: Readonly<{
  keys: readonly string[];
  startOne: (key: string) => Promise<unknown>;
  recordActionOutputDiagnostic?: ActionExecutorDeps['recordActionOutputDiagnostic'];
}>): Promise<readonly FanoutResultItem[]> {
  const results = await Promise.all(
    params.keys.map(async (key): Promise<FanoutResultItem> => {
      try {
        const rawResult = await params.startOne(key);
        const normalizedResult = normalizeSuccessfulFanoutStartResult(rawResult);
        const claimsFailure = readRecord(rawResult).ok === false || readRecord(normalizedResult).ok === false;
        const result = claimsFailure
          ? readCompleteExecutionRunStartIdentity(rawResult) ?? normalizedResult
          : normalizedResult;
        const resultRecord = readRecord(result);
        if (resultRecord.ok === false) {
          const fanoutError = readFanoutStartError(result);
          return carryActionFailureDiagnostic({
            key,
            ok: false,
            ...fanoutError,
          }, fanoutError);
        }
        if (
          isRecord(result)
          && (
            typeof result.runId !== 'string'
            || typeof result.callId !== 'string'
            || typeof result.sidechainId !== 'string'
          )
        ) {
          const fanoutError = readFanoutStartError(result);
          return carryActionFailureDiagnostic({
            key,
            ok: false,
            ...fanoutError,
            details: withExecutionRunStartFailureDetails(undefined, 'outcomeUnknown'),
          }, fanoutError);
        }
        return { key, ok: true, result };
      } catch (error) {
        try {
          params.recordActionOutputDiagnostic?.({ source: 'action.execution_run.fanout.start', phase: 'action.execution_run.fanout.start', issues: [],
            failureCause: projectActionFailureCauseV1(error, 'action.execution_run.fanout.start', { allowUnknownErrorCode: false }) });
        } catch { /* Diagnostics cannot replace the fanout start outcome. */ }
        const failure = normalizeActionExecutorThrownError(error, 'action.execution_run.fanout.start');
        const details = failure.details !== undefined ? failure.details : readFailureEnvelopeDetails(readRecord(error));
        return carryActionFailureDiagnostic({
          key,
          ok: false,
          errorCode: failure.errorCode,
          error: failure.error,
          ...(failure.requestId !== undefined ? { requestId: failure.requestId } : {}),
          ...(failure.failureCause !== undefined ? { failureCause: failure.failureCause } : {}),
          ...(failure.effectAttempted !== undefined ? { effectAttempted: failure.effectAttempted } : {}),
          details: withExecutionRunStartFailureDetails(
            details,
            hasExecutionRunStartIdentityEvidence(error)
              ? 'outcomeUnknown'
              : readExecutionRunStartRunCreation(details),
          ),
        }, failure);
      }
    }),
  );
  return results;
}

export function readCompleteExecutionRunStartIdentity(result: unknown) {
  const record = readRecord(result);
  const wrapperClaimsFailure = record.ok === false;
  const candidates = hasOwn(record, 'data')
    ? [record.data, result]
    : [result];
  for (const candidate of candidates) {
    const candidateRecord = readRecord(candidate);
    const identity = ExecutionRunStartResponseSchema.safeParse({
      runId: candidateRecord.runId,
      callId: candidateRecord.callId,
      sidechainId: candidateRecord.sidechainId,
    });
    if (!identity.success) continue;
    if (wrapperClaimsFailure || candidateRecord.ok === false) return identity.data;
    const response = ExecutionRunStartResponseSchema.safeParse(candidate);
    return response.success ? response.data : identity.data;
  }
  return null;
}

export function hasExecutionRunStartIdentityEvidence(result: unknown): boolean {
  const record = readRecord(result);
  const candidates = hasOwn(record, 'data')
    ? [record.data, result]
    : [result];
  return candidates.some((candidate) => {
    const candidateRecord = readRecord(candidate);
    return hasOwn(candidateRecord, 'runId')
      || hasOwn(candidateRecord, 'callId')
      || hasOwn(candidateRecord, 'sidechainId');
  });
}

export function classifyExecutionRunStartFailure(
  result: ActionExecuteFailure,
  runCreation: 'noRunCreated' | 'outcomeUnknown',
  error?: unknown,
): ActionExecuteFailure {
  return carryActionFailureDiagnostic({
    ...result,
    details: withExecutionRunStartFailureDetails(result.details, runCreation,
      error === undefined ? undefined : readUnexpectedActionErrorDiagnosticV1(error).errorClass),
  }, error ?? result);
}

export function classifyExecutionRunStartPreDispatchFailure(
  actionId: ActionId,
  result: ActionExecuteFailure,
): ActionExecuteFailure {
  return actionId === 'execution.run.start'
    ? classifyExecutionRunStartFailure(result, 'noRunCreated')
    : result;
}

export function parseExecutionRunWaitResult(result: unknown): ReturnType<typeof ExecutionRunWaitResultSchema.safeParse> {
  const record = readRecord(result);
  // Transport failures may carry service-private diagnostics. Keep the public
  // wait disposition closed while successful observations retain the exact
  // canonical `execution.run.get` projection returned by the shared waiter.
  if (record.ok === false && typeof record.code === 'string') {
    return ExecutionRunWaitResultSchema.safeParse({ ok: false, code: record.code });
  }
  return ExecutionRunWaitResultSchema.safeParse(result);
}

export function isExecutionRunWaitCancellation(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true
    || (error instanceof Error && error.name === 'AbortError')
    || readRecord(error).name === 'AbortError';
}
