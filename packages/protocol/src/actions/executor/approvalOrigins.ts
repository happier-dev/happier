import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '../actionIdsBrowser.js';
import { APPROVAL_REQUESTER_NOT_ASKABLE_MESSAGE_V1, ApprovalExecutionOriginV1Schema, ApprovalRequestOriginV1Schema, isApprovalRequesterConfirmationBoundToOriginV1, classifyOwnEncryptedApprovalKeyEvidenceV1, type ApprovalRequesterConfirmationV1, type ApprovalExecutionOriginCallerV1, type ApprovalExecutionOriginV1, type ApprovalRequest, type ApprovalRequestOriginV1 } from '../../approvals/approvalRequestV1.js';
import { isSharedRequesterActionV1 } from '../actionRequestAttributionV1.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { ACTION_ID_FAMILIES_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, isSessionSpawnNewActionIdV1, isOriginalAccountAskActionIdV1, isSessionMessageApprovalActionV1, type ActionId } from '../actionIds.js';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '../internalTaskActionIdsV1.js';
import { SESSION_AGENT_TRANSITION_ACTION_ID_V1 } from '../sessionAgentTransitionActionIdsV1.js';
import { deriveWorkflowSessionInputLocalIdV2 } from '../../sessions/messages/sessionInputAdmission.js';
import { requiresLiveApprovalInput } from '../specs/definition.js';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '../actionSpecs.js';
import { bindSessionStateFieldBasisToApprovalInputV1 } from '../sessionStateFieldActions.js';
import type { ActionCaller, ActionExecutorContext } from './types.js';
import { normalizeId } from './inputReading.js';
import { readAdmittedAgentStartV1 } from './agentStartAdmission.js';
import { AgentStartSessionCallerV1Schema } from '../../account/settings/admitAgentStartV1.js';
import { PluginSourceCustodyV1Schema } from '../../plugins/runtime/sourceCustody.js';
import { bindPluginPermissionGrantCallerToApprovalInputV1, isPluginPermissionGrantRequestActionV1 } from '../../plugins/permissions/actions.js';
import { resolveWorkflowRunStartedByForActionCallerV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { readWorkflowRunRequesterStartV1 } from '../../workflows/workflowDefinitionV1.js';
import { parseActionSurfaceKey, isAgentCaller } from './callerContext.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { ArtifactActionInputSchemasV1 } from '../../artifacts/artifactActionsV1.js';
import { parseAgentPermissionIntentV1Alias } from '../../runtime/permissionIntentV1.js';
import { SessionAgentSpawnPolicyV1StrictSchema } from '../../account/settings/accountSettings.js';
import { PluginSettingsAdministrationActionIdV1Schema, resolvePluginSettingsAdministrationTargetV1 } from '../../plugins/settingsAdministration.js';
import { NpmRegistryProfileActionIdV1Schema, NpmRegistryProfileActionInputSchemasV1 } from '../npmRegistryProfileActionFamily.js';
import { readActionOperandExecutionMachineV1 } from './actionOperandExecutionMachine.js';
import { isInternalActionId } from '../pluginActionSurface.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from '../externalActionExecutionAuthorization.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { MachineServiceLogsReadInputV1Schema } from '../../local/services/nativeLogsV1.js';
import { isPresentUserHostInvocation } from '../invocationAuthority.js';
import { DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { isDaemonIndependentSessionRead } from '../originalExecution.js';
import { isMachinePresetFiniteOperationActionIdV1 } from '../../machines/managed/machinePresetActionIdsV1.js';

/** The approved Take needs the Task admission held by its Workflow invocation. */
export function readWorkflowTaskTakeApprovalInvocationRecordIdV1(
  origin: Pick<ApprovalExecutionOriginV1, 'actionId' | 'workflowInvocationRecordId'>,
): string | undefined {
  return origin.actionId === INTERNAL_TASK_TRANSITION_ACTION_ID_V1 ? origin.workflowInvocationRecordId : undefined;
}

/** The admitted caller facts an approval keeps, signed together with its input. Every check of that signature uses this. */
export function bindApprovalCallerToInputV1(
  input: unknown,
  authorization: ApprovalExecutionOriginV1['externalActionExecutionAuthorization'],
  caller: ApprovalExecutionOriginCallerV1,
  callerPermissionMode: ApprovalExecutionOriginV1['callerPermissionMode'],
  sessionStart?: Pick<ApprovalExecutionOriginV1, 'workflowSessionStartDirectory' | 'agentStartWorkDepth'
    | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'approvalProfileSource'>,
  taskTakeInvocationRecordId?: string,
): unknown {
  if (authorization?.binding.workflowActionOrigin?.sessionStartLeaf) {
    const { workflowSessionStartDirectory, agentStartWorkDepth, approvalProfileId,
      approvalProfileTeamOrGroupDerived, approvalProfileSource } = sessionStart ?? {};
    return { input, workflowCaller: caller, callerPermissionMode: callerPermissionMode ?? null,
      ...(workflowSessionStartDirectory === undefined ? {} : { workflowSessionStartDirectory }),
      ...(agentStartWorkDepth === undefined ? {} : { agentStartWorkDepth }),
      ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
      ...(approvalProfileTeamOrGroupDerived === undefined ? {} : { approvalProfileTeamOrGroupDerived }),
      ...(approvalProfileSource === undefined ? {} : { approvalProfileSource }) };
  }
  const depth = sessionStart?.agentStartWorkDepth;
  if (caller.kind === 'session' && depth !== undefined) return { input, agentStartWorkDepth: depth };
  const subject = authorization?.invocationTransportKey && authorization.binding.workflowActionOrigin
    ? { input, workflowCaller: caller, callerPermissionMode: callerPermissionMode ?? null }
    : input;
  return taskTakeInvocationRecordId === undefined ? subject
    : { input: subject, workflowInvocationRecordId: taskTakeInvocationRecordId };
}

type ApprovalOriginSigner = NonNullable<ActionExecutorContext['signExternalActionApprovalInput']>;

function signApprovalOriginInput(signer: ApprovalOriginSigner, params: Parameters<ApprovalOriginSigner>[0] & Readonly<{
  caller: ApprovalExecutionOriginCallerV1;
  callerPermissionMode?: ApprovalExecutionOriginV1['callerPermissionMode'];
  grantCallerMaterialization?: ApprovalExecutionOriginV1['pluginPermissionGrantCallerMaterializationV1'];
  preview?: unknown;
  sessionStart?: Parameters<typeof bindApprovalCallerToInputV1>[4];
  taskTakeInvocationRecordId?: string;
}>): string {
  const { caller, callerPermissionMode, grantCallerMaterialization, preview, sessionStart, taskTakeInvocationRecordId, ...subject } = params;
  const input = bindApprovalCallerToInputV1(
    bindPluginPermissionGrantCallerToApprovalInputV1(subject.input, grantCallerMaterialization),
    subject.authorization, caller, callerPermissionMode, sessionStart, taskTakeInvocationRecordId);
  return signer({ ...subject, input: projectNativeJsonValueForTransport(bindSessionStateFieldBasisToApprovalInputV1(
    subject.actionId, input, preview)) });
}

/** Host preparation binds the new operands without changing the original caller or placement. */
export function bindPreparedApprovalExecutionOriginInputV1(params: Readonly<{
  origin: ApprovalExecutionOriginV1;
  input: unknown;
  requesterConfirmation?: ApprovalRequesterConfirmationV1;
  signer?: ApprovalOriginSigner | undefined;
}>): ApprovalExecutionOriginV1 | null {
  const { origin, signer, requesterConfirmation } = params;
  const authorization = origin.externalActionExecutionAuthorization;
  if (!authorization) return origin;
  if (!signer || !origin.target) return null;
  try {
    const externalActionInputSignature = signApprovalOriginInput(signer, {
      actionId: origin.actionId, authorization, input: params.input, target: origin.target,
      caller: origin.caller, callerPermissionMode: origin.callerPermissionMode,
      grantCallerMaterialization: origin.pluginPermissionGrantCallerMaterializationV1,
      sessionStart: origin,
      taskTakeInvocationRecordId: readWorkflowTaskTakeApprovalInvocationRecordIdV1(origin),
      ...(requesterConfirmation ? { requesterConfirmation } : {}),
      ...(origin.sessionTargetsV1 ? { sessionTargetsV1: origin.sessionTargetsV1 } : {}),
    });
    return { ...origin, externalActionInputSignature };
  } catch { return null; }
}

/** A signed reviewer may use the same Account reads as the local deciding person. */
export function isPresentUserApprovalDecisionForOrigin(input: Readonly<{
  context: ActionExecutorContext;
  artifactId: string;
  origin: ApprovalExecutionOriginV1;
}>): boolean {
  const { context, artifactId, origin } = input;
  if (isPresentUserHostInvocation(context)) return true;
  const binding = context.externalActionExecutionAuthorization?.binding;
  return context.authority === 'present_user'
    && (context.surface === 'ui' || context.surface === 'cli' || context.surface === 'voice')
    && context.actionCaller?.kind === 'host' && !context.externalActionCredential && !context.rpcSessionAuthorization
    && binding !== undefined && 'authentication' in binding && binding.authentication.kind === 'account'
    && binding.actionId === 'approval.request.decide'
    && binding.approvalDecisionAdmission?.artifactId === artifactId && binding.approvalDecisionAdmission.decision === 'approve'
    && binding.accountId === origin.accountId && binding.serverIdentityId === origin.serverIdentityId
    && binding.machineId === origin.machineId;
}

/** The same live signed logs invocation owns its non-serializable observation. */
export function resolveMachineServiceLogsApprovalLifetime(actionId: ActionId | null, input: unknown, context: ActionExecutorContext) {
  const resource = context.machineServiceLogsResource;
  const authorization = context.externalActionExecutionAuthorization;
  const envelope = context.originalActionEnvelope;
  if (actionId !== 'machines.services.logs.read' || !resource || !context.signal || context.signal.aborted
    || context.surface !== 'ui' || context.actionCaller && context.actionCaller.kind !== 'host'
    || !authorization || !envelope || authorization.binding.actionId !== actionId
    || authorization.binding.target.kind !== 'machine' || envelope.target?.kind !== 'machine'
    || envelope.target.machineId !== authorization.binding.machineId
    || envelope.requestId !== authorization.binding.requestId
    || computeExternalActionRequestEnvelopeDigestV1(envelope) !== authorization.binding.requestEnvelopeDigest) return undefined;
  if (envelope.v === 1) {
    const admitted = MachineServiceLogsReadInputV1Schema.safeParse(input);
    const original = MachineServiceLogsReadInputV1Schema.safeParse(envelope.input);
    const reference = envelope.resourceContinuation?.params.resource;
    if (reference && reference.hostRead !== 'machines.services.logs') return undefined;
    if (!admitted.success || !original.success || !sameStrictJsonValue(admitted.data, original.data)
      || (envelope.machineServiceLogsGeneration?.expectedGeneration ?? reference?.expectedGeneration) !== resource.expectedGeneration
      || envelope.machineServiceLogsGeneration && envelope.machineServiceLogsGeneration.expectedGeneration !== resource.expectedGeneration
      || reference && (reference.expectedGeneration !== resource.expectedGeneration
        || reference.sourceRevision !== resource.sourceRevision || !sameStrictJsonValue(reference.input, admitted.data))) return undefined;
  }
  return { actionId, surface: 'ui' as const, signal: context.signal };
}

export function resolveApprovalOriginForRequest(
  origin: unknown,
  sessionId: string | null,
): ApprovalRequestOriginV1 | null {
  const parsed = ApprovalRequestOriginV1Schema.safeParse(origin);
  if (!parsed.success) return null;
  if (sessionId && parsed.data.sessionId !== sessionId) return null;
  return parsed.data;
}

/** Correlation is durable; a transcript's copy of live-only input is not. */
export function projectActionApprovalOrigin(
  actionId: ActionId,
  origin: ApprovalRequestOriginV1 | null,
  input: unknown,
  observationOnly = false,
): ApprovalRequestOriginV1 | null {
  if (!origin || !requiresLiveApprovalInput(getActionSpec(actionId), input)
    && !(observationOnly && actionId === 'plugins.settings.set')) return origin;
  const { toolInput: _privateInput, ...provenance } = origin;
  return provenance;
}

export function projectActionObservationContext(actionId: ActionId, input: unknown, context: ActionExecutorContext): ActionExecutorContext {
  if (!requiresLiveApprovalInput(getActionSpec(actionId), input) && actionId !== 'plugins.settings.set'
    || !context.approvalOrigin) return context;
  return { ...context, approvalOrigin: projectActionApprovalOrigin(actionId,
    resolveApprovalOriginForRequest(context.approvalOrigin, null), input, true) };
}

export function resolveApprovalRequestingSessionId(
  rawOrigin: unknown,
  ctx: ActionExecutorContext,
  targetSessionId: string | null,
): string | null {
  const defaultSessionId = normalizeId(ctx.defaultSessionId);
  if (defaultSessionId) return defaultSessionId;

  const origin = resolveApprovalOriginForRequest(rawOrigin, null);
  const originSessionId = normalizeId(origin?.sessionId);
  if (originSessionId) return originSessionId;

  return targetSessionId;
}

/**
 * The one projection from the live `ActionCaller` union onto the durable
 * approval-origin caller. It is exhaustive by construction: a new live caller
 * arm is a compile error here, and an unmapped arm fails closed with `null`
 * rather than being persisted as `host`. A durable approval must never lose the
 * principal that replay currentness has to recheck.
 */
export function projectApprovalExecutionOriginCaller(
  rawCaller: ActionCaller,
): ApprovalExecutionOriginCallerV1 | null {
  switch (rawCaller.kind) {
    case 'host':
      return { kind: 'host' };
    case 'session': {
      const caller = AgentStartSessionCallerV1Schema.safeParse(rawCaller);
      return caller.success ? caller.data : null;
    }
    case 'plugin': {
      const sourceCustody = PluginSourceCustodyV1Schema.safeParse(rawCaller.sourceCustody);
      const pluginId = normalizeId(rawCaller.pluginId);
      const contributionLocalId = normalizeId(rawCaller.contributionLocalId);
      if (!pluginId || !contributionLocalId || !sourceCustody.success) return null;
      return { kind: 'plugin', pluginId, contributionLocalId, sourceCustody: sourceCustody.data,
        startedBy: resolveWorkflowRunStartedByForActionCallerV1(rawCaller) };
    }
    case 'automationRun':
      return {
        kind: 'automationRun',
        runId: rawCaller.runId,
        automationId: rawCaller.automationId,
        cause: rawCaller.cause,
      };
    case 'workflowRun':
      return {
        kind: 'workflowRun',
        runId: rawCaller.runId,
        authorization: rawCaller.authorization,
        ...(rawCaller.authenticatedStarterV1 ? { authenticatedStarterV1: rawCaller.authenticatedStarterV1 } : {}),
        ...(rawCaller.discussionModelReservation ? { discussionModelReservation: rawCaller.discussionModelReservation } : {}),
      };
    default:
      return refuseUnmappedApprovalCaller(rawCaller);
  }
}

/**
 * Compile-time exhaustiveness for the projection above: adding a live caller arm
 * without mapping it is a type error here, and an untyped arm reaching this at
 * runtime yields no durable approval at all.
 */
function refuseUnmappedApprovalCaller(_caller: never): null {
  return null;
}

type ApprovalExecutionOriginInput = Readonly<{
  actionId: ActionId;
  input: unknown;
  admittedInput?: unknown;
  preview?: unknown;
  context: ActionExecutorContext;
  targetSessionId: string | null;
  /** Caller context before preparation of a distinct effect target. */
  requesterSessionContext?: Pick<ActionExecutorContext, 'defaultSessionId' | 'defaultSessionMachineId'>;
  requesterConfirmation?: ApprovalRequesterConfirmationV1;
  approvalProfileSource?: ApprovalExecutionOriginV1['approvalProfileSource'];
  /** The executor's private host-child dispatch admitted this invocation. */
  hostChild?: boolean;
}>;

export function buildApprovalExecutionOriginV1(params: ApprovalExecutionOriginInput): ApprovalExecutionOriginV1 | null {
  const resolved = resolveApprovalExecutionOriginV1(params);
  return resolved.ok ? resolved.origin : null;
}

export function resolveApprovalExecutionOriginV1(params: ApprovalExecutionOriginInput):
  | Readonly<{ ok: true; origin: ApprovalExecutionOriginV1 }>
  | Extract<ActionExecuteResult, Readonly<{ ok: false }>> {
  const refuse = (check: string, errorClass: 'Error' | '$ZodError' = 'Error') => {
    const errorCode = params.requesterConfirmation ? 'approval_requester_unavailable' : 'approval_origin_unavailable';
    return {
      ok: false as const,
      errorCode,
      error: params.requesterConfirmation ? APPROVAL_REQUESTER_NOT_ASKABLE_MESSAGE_V1 : errorCode,
      failureCause: { phase: `approval.origin.${check}`, errorClass, errorCode, httpStatus: null },
    };
  };
  const authority = params.context.authority ?? 'account_automation';
  const requestedSurface = parseActionSurfaceKey(params.context.surface);
  const inputRecord = readRecord(params.input);
  const inputExecutionTarget = readRecord(inputRecord.executionTarget);
  const serverId = normalizeId(params.context.serverId) || normalizeId(inputExecutionTarget.serverId);
  if (!requestedSurface) return refuse('surface');
  if (!serverId) return refuse('server_id');

  const caller = projectApprovalExecutionOriginCaller(
    params.context.actionCaller ?? { kind: 'host' as const },
  );
  if (!caller) return refuse('caller');

  const grantCallerMaterialization = isPluginPermissionGrantRequestActionV1(params.actionId)
    && params.context.actionCaller?.kind === 'plugin' ? params.context.actionCaller.materialization : undefined;

  // Only the Run that asked. A Run named in the input is what the Action is about, and replay would take it for the caller.
  const runId = normalizeId(params.context.runtimeRunId);
  const externalCredential = params.context.externalActionCredential;
  // A Run started by another person's turn asks that person: its retained start names them, not a step's own admission.
  const requesterStart = params.requesterConfirmation && !params.context.externalActionExecutionAuthorization
    && caller.kind === 'workflowRun' ? readWorkflowRunRequesterStartV1(caller.authorization) : undefined;
  const contextBinding = params.context.externalActionExecutionAuthorization?.binding;
  // On another person's computer a step's Session starts on a signature made for that Session alone.
  // A question before it belongs to the Run, as on the person's own computer.
  const stepSessionBinding = caller.kind === 'workflowRun' && contextBinding && 'authentication' in contextBinding
    && contextBinding.restrictedSessionSpawnCodec && !contextBinding.workflowActionOrigin && !contextBinding.sessionActionOrigin ? contextBinding : undefined;
  const inputAuthorization: ActionExecutorContext['externalActionExecutionAuthorization'] =
    (stepSessionBinding ? undefined : params.context.externalActionExecutionAuthorization) ?? requesterStart;
  const contextTarget = requesterStart?.binding.target ?? params.context.externalActionTarget;
  const keepExactEnvelope = inputAuthorization?.binding.actionId === params.actionId && Boolean(params.context.originalActionEnvelope);
  const envelope = params.context.originalActionEnvelope;
  const evidenceKind = inputAuthorization
    && classifyOwnEncryptedApprovalKeyEvidenceV1(inputAuthorization, params.actionId, caller.kind, envelope);
  const proposalKeyEvidence = evidenceKind === 'session_proposal' && params.requesterConfirmation
    && envelope?.v === 2 && !envelope.invocationKeys && !envelope.managedCreationCodec ? envelope
    : evidenceKind === 'nested_action' && inputAuthorization
      ? params.context.prepareNestedApprovalKeyEvidence?.(inputAuthorization)
    : !envelope && params.actionId === DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1
      ? params.context.prepareDeploymentSaveApprovalKeyEvidence?.(params.input) : undefined;
  let externalAuthorization = inputAuthorization;
  if (inputAuthorization?.invocationTransportKey && !keepExactEnvelope) {
    const { invocationTransportKey: _key, ...authorization } = inputAuthorization;
    externalAuthorization = authorization;
  }
  if (externalCredential && !externalAuthorization) return refuse('external_action_execution_authorization');
  // Preserve the Home-admitted principal family, rather than turning genuine
  // Account/UI or Session automation into descriptive PAT provenance.
  const accountBinding = externalAuthorization && 'authentication' in externalAuthorization.binding
    ? externalAuthorization.binding : null;
  const sessionActionOrigin = accountBinding?.sessionActionOrigin;
  const requesterSession = params.requesterSessionContext ?? params.context;
  const requesterSessionMachineId = caller.kind !== 'session' ? ''
    : externalAuthorization
      ? normalizeId(sessionActionOrigin?.caller.sessionId === caller.sessionId ? accountBinding?.sessionActionSource?.machineId : undefined)
      : normalizeId(requesterSession.defaultSessionId) === caller.sessionId
        ? normalizeId(requesterSession.defaultSessionMachineId) : '';
  if (sessionActionOrigin && !requesterStart && params.context.workspaceWrites !== sessionActionOrigin.workspaceWrites) return refuse('workspace_writes');
  const surface = externalAuthorization
    ? accountBinding
      ? sessionActionOrigin || accountBinding.workflowActionOrigin || caller.kind === 'workflowRun'
        ? requestedSurface === 'plugin' && caller.kind === 'plugin' ? 'plugin' as const : 'agent' as const
        : requestedSurface === 'plugin' && caller.kind === 'plugin' ? 'plugin' as const
          : requestedSurface === 'voice' && authority === 'present_user' && caller.kind === 'host'
            && accountBinding.authentication.kind === 'account' ? 'voice' as const
          : requestedSurface === 'cli' && caller.kind === 'host' ? 'cli' as const : 'ui' as const
      : 'api' as const
    : requestedSurface;
  const rawCallerPermissionMode = params.context.callerPermissionMode;
  const callerPermissionMode = typeof rawCallerPermissionMode === 'string'
    ? parseAgentPermissionIntentV1Alias(rawCallerPermissionMode)
    : rawCallerPermissionMode;
  if (typeof rawCallerPermissionMode === 'string' && callerPermissionMode === null) return refuse('caller_permission_mode');
  const admittedWorkflowLeafDepth = params.context.actionCaller?.kind === 'workflowRun'
    ? readAdmittedAgentStartV1(params.actionId, params.context, inputRecord)?.workDepth : undefined;
  const admittedSessionStartDepth = caller.kind === 'session' && isSessionSpawnNewActionIdV1(params.actionId)
    ? params.context.agentStartWorkDepth : undefined;
  const workflowInput = params.context.workflowSessionInput;
  const needsTaskTakeInvocation = caller.kind === 'workflowRun' && params.actionId === INTERNAL_TASK_TRANSITION_ACTION_ID_V1
    && params.context.admittedTaskStart !== undefined;
  const taskTakeInvocationRecordId = needsTaskTakeInvocation && workflowInput?.purpose === 'invocation'
    && workflowInput.runId === caller.runId ? workflowInput.invocationRecordId : undefined;
  if (needsTaskTakeInvocation && !taskTakeInvocationRecordId) return refuse('workflow_invocation_record_id');
  let externalActionInputSignature: string | undefined;
  if (externalAuthorization) {
    if (!params.context.signExternalActionApprovalInput) return refuse('approval_input_signer');
    try {
      externalActionInputSignature = signApprovalOriginInput(params.context.signExternalActionApprovalInput, {
        actionId: params.actionId, authorization: externalAuthorization, input: params.input,
        caller, callerPermissionMode: callerPermissionMode ?? undefined, grantCallerMaterialization, preview: params.preview,
        sessionStart: {
          workflowSessionStartDirectory: params.context.workflowSessionStartDirectory,
          agentStartWorkDepth: admittedSessionStartDepth ?? admittedWorkflowLeafDepth,
          approvalProfileId: params.context.approvalProfileId,
          approvalProfileTeamOrGroupDerived: params.context.approvalProfileTeamOrGroupDerived,
          approvalProfileSource: params.approvalProfileSource,
        },
        target: contextTarget ?? externalAuthorization.binding.target,
        ...(params.requesterConfirmation ? { requesterConfirmation: params.requesterConfirmation } : {}),
        ...(params.context.sessionTargetsV1 ? { sessionTargetsV1: params.context.sessionTargetsV1 } : {}),
        taskTakeInvocationRecordId,
      });
    } catch { return refuse('approval_input_signature'); }
  }
  // Background plugin continuations live on their stamped daemon. Preserve
  // that destination before projecting away the live materialization context.
  const backgroundPluginMachineId = !externalAuthorization
    && params.context.actionCaller?.kind === 'plugin'
    && params.context.actionCaller.originSurface === 'background'
    ? normalizeId(params.context.actionCaller.materialization?.machineId) : '';
  const externalTarget = contextTarget
    ?? (backgroundPluginMachineId ? { kind: 'machine' as const, machineId: backgroundPluginMachineId } : undefined);
  const publication = params.actionId === 'artifact.publish_from_file'
    ? ArtifactActionInputSchemasV1['artifact.publish_from_file'].safeParse(params.admittedInput ?? params.input) : null;
  if (publication && !publication.success) return refuse('publication_input', '$ZodError');
  const publicationMachineId = publication?.success ? publication.data.workspace?.machineId : undefined;
  if (publicationMachineId && ((externalTarget?.kind === 'machine' && externalTarget.machineId !== publicationMachineId)
    || (externalAuthorization && externalAuthorization.binding.machineId !== publicationMachineId))) return refuse('publication_machine_id');
  const targetSessionId = params.targetSessionId
    || (externalTarget?.kind === 'session' ? normalizeId(externalTarget.sessionId) : '')
    // Account-placed automatic returns still retain their exact original
    // input custody. This does not turn ordinary Account work into a Session target.
    || (params.context.discussionReplyReturn ? normalizeId(params.context.defaultSessionId) : '');
  const observedServerIdentityId = normalizeId(params.context.serverIdentityId);
  if (
    externalAuthorization
    && observedServerIdentityId
    && observedServerIdentityId !== externalAuthorization.binding.serverIdentityId
  ) return refuse('server_identity_id');
  const spawnPolicy = isAgentCaller(params.context)
    ? SessionAgentSpawnPolicyV1StrictSchema.safeParse(params.context.sessionAgentSpawnPolicyV1 ?? {})
    : null;
  if (spawnPolicy && !spawnPolicy.success) return refuse('session_agent_spawn_policy_v1', '$ZodError');
  const settingsActionId = PluginSettingsAdministrationActionIdV1Schema.safeParse(params.actionId);
  let settingsTarget: ReturnType<typeof resolvePluginSettingsAdministrationTargetV1> | null = null;
  if (settingsActionId.success) {
    try { settingsTarget = resolvePluginSettingsAdministrationTargetV1(settingsActionId.data, params.input); }
    catch { return refuse('settings_target'); }
  }
  const npmProfileActionId = NpmRegistryProfileActionIdV1Schema.safeParse(params.actionId);
  if (npmProfileActionId.success) {
    const npmInput = NpmRegistryProfileActionInputSchemasV1[npmProfileActionId.data].safeParse(params.input);
    if (!npmInput.success) return refuse('npm_registry_profile_input', '$ZodError');
    settingsTarget = { kind: 'daemon', ...npmInput.data.target };
  }
  const capturedServerIdentityId = externalAuthorization?.binding.serverIdentityId ?? observedServerIdentityId;
  if (settingsTarget?.kind === 'daemon' && capturedServerIdentityId
    && settingsTarget.serverIdentityId !== capturedServerIdentityId) return refuse('server_identity_id');
  const serverIdentityId = capturedServerIdentityId || (settingsTarget?.kind === 'daemon' ? settingsTarget.serverIdentityId : '');
  // Account storage does not erase the originating invocation's replay custody.
  // An unsigned Account/UI edit still needs no Machine; explicit invocation
  // targets, signed invocations and Session callers retain their replay custody.
  // An original Account Stop has a native destination, but its Ask has no
  // originating daemon custody. Signed invocations retain their Machine even
  // when public Artifact reads omit the private authorization.
  const originalAccountAsk = isOriginalAccountAskActionIdV1(params.actionId)
    && !externalAuthorization && !externalCredential && caller.kind === 'host'
    && (surface === 'cli' || surface === 'mcp' || surface === 'ui');
  // The CLI's local identity supplies context, not a daemon invocation for a Home read.
  const originalHomeSessionRead = isDaemonIndependentSessionRead(getActionSpec(params.actionId))
    && !externalAuthorization && !externalCredential && !externalTarget && caller.kind === 'host'
    && (surface === 'cli' || surface === 'mcp');
  const placement = resolveActionExecutionPlacementForInput(getActionSpec(params.actionId), params.admittedInput ?? params.input, caller, surface);
  // A finite Account preset operation reaches its native host through an
  // explicitly selected target. An ambient default is not that admission.
  const originalAccountPresetOperation = isMachinePresetFiniteOperationActionIdV1(params.actionId)
    && placement === 'account' && !externalTarget && !externalAuthorization;
  const machineId = originalAccountAsk || originalHomeSessionRead || originalAccountPresetOperation ? '' : settingsTarget?.kind === 'daemon'
    ? settingsTarget.machineId
    : settingsTarget?.kind === 'account' && !externalAuthorization && caller.kind === 'host'
      && externalTarget?.kind !== 'machine'
      ? ''
    : normalizeId(grantCallerMaterialization?.machineId)
    || normalizeId(publicationMachineId)
    // The computer an unsigned request goes to comes before the asking one, which `requesterSessionMachineId` records.
    || (!externalAuthorization && externalTarget?.kind === 'machine' ? normalizeId(externalTarget.machineId) : '')
    || normalizeId(params.context.executionRunTargetMachineId)
    || externalAuthorization?.binding.machineId
    // Placement parses the admitted payload; durable approval input may omit live-only values.
    || readActionOperandExecutionMachineV1({ actionId: params.actionId, input: params.input,
      placementInput: params.admittedInput ?? params.input, caller, surface })
    || normalizeId(params.context.defaultSessionMachineId)
    || normalizeId(inputExecutionTarget.machineId)
    || (externalTarget?.kind === 'machine' ? normalizeId(externalTarget.machineId) : '')
    // A daemon plugin can request Account work without a Session or explicit
    // target. Retain its host-stamped Machine as origin, not execution input.
    || (params.context.actionCaller?.kind === 'plugin'
      ? normalizeId(params.context.actionCaller.materialization?.machineId) : '');
  // Capture the host's admitted execution Machine now. Other Machine provenance
  // alone does not select a target, and a contextual Session does not replace it.
  const cliSessionStartTarget = isSessionSpawnNewActionIdV1(params.actionId)
    && surface === 'cli' && caller.kind === 'host' && !externalAuthorization && !externalCredential
    && params.context.requesterReviewRequired && machineId && machineId === normalizeId(inputExecutionTarget.machineId)
    ? { kind: 'machine' as const, machineId } : undefined;
  const executionTarget = originalAccountAsk ? undefined : cliSessionStartTarget ?? externalTarget
    ?? (machineId && normalizeId(params.context.defaultSessionMachineId)
      ? { kind: 'machine' as const, machineId } : undefined);
  const requestId = normalizeId(params.context.actionRequestId) || normalizeId(inputRecord.creationKey);
  // Replay can reopen the accepted step's custody and Role references by its existing invocation record.
  const workflowInvocationRecordId = taskTakeInvocationRecordId ?? (caller.kind === 'workflowRun' && workflowInput?.purpose === 'invocation'
    && workflowInput.runId === caller.runId && (params.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
      || isSessionMessageApprovalActionV1(params.actionId) || params.actionId === SESSION_AGENT_TRANSITION_ACTION_ID_V1
      || params.actionId === EXECUTION_RUN_SEND_ACTION_ID_V1
        && requestId === `${deriveWorkflowSessionInputLocalIdV2(workflowInput)}:execution-run-send`
      || params.actionId === EXECUTION_RUN_START_ACTION_ID_V1
        && (params.context.admittedWorkflowStepStart === EXECUTION_RUN_START_ACTION_ID_V1 || !!params.context.workflowRoleReferences?.length)
        && requestId === `${deriveWorkflowSessionInputLocalIdV2(workflowInput)}:execution-run-start`)
    ? workflowInput.invocationRecordId : undefined);
  // The turn a message starts runs at its step's depth.
  const workflowLeafDepth = isSessionMessageApprovalActionV1(params.actionId) && workflowInvocationRecordId !== undefined
    ? workflowInput?.workDepth : admittedWorkflowLeafDepth;
  const agentStartWorkDepth = admittedSessionStartDepth ?? workflowLeafDepth;
  const candidate = {
    v: 1,
    authority,
    surface,
    ...(params.context.callerSurface ? { callerSurface: params.context.callerSurface } : {}),
    ...(params.context.approvalProfileId === undefined ? {} : { approvalProfileId: params.context.approvalProfileId }),
    ...(params.context.approvalProfileTeamOrGroupDerived === undefined ? {}
      : { approvalProfileTeamOrGroupDerived: params.context.approvalProfileTeamOrGroupDerived }),
    ...(params.approvalProfileSource ? { approvalProfileSource: params.approvalProfileSource } : {}),
    ...(caller.kind === 'plugin' && params.context.workflowTriggerAsk ? { workflowTriggerAsk: true as const } : {}),
    ...(agentStartWorkDepth === undefined ? {} : { agentStartWorkDepth }),
    ...(workflowInvocationRecordId === undefined ? {} : { workflowInvocationRecordId }),
    ...(externalAuthorization?.binding.workflowActionOrigin?.sessionStartLeaf
      ? { workflowSessionStartDirectory: params.context.workflowSessionStartDirectory } : {}),
    caller,
    ...(grantCallerMaterialization ? { pluginPermissionGrantCallerMaterializationV1: grantCallerMaterialization } : {}),
    ...(params.hostChild && caller.kind === 'host' ? { hostChild: true as const } : {}),
    ...(caller.kind === 'session' && params.context.reviewCommentPrincipal?.actor
      ? { reviewCommentActor: params.context.reviewCommentPrincipal.actor } : {}),
    serverId,
    ...(serverIdentityId
      ? { serverIdentityId }
      : {}),
    ...(normalizeId(params.context.runtimeAccountId) || stepSessionBinding
      ? { accountId: stepSessionBinding?.accountId ?? normalizeId(params.context.runtimeAccountId) }
      : externalCredential
        ? { accountId: externalCredential.accountId }
        : {}),
    ...(externalCredential
      ? {
          principalId: externalCredential.principalId,
          credentialId: externalCredential.credentialId,
          ...(externalCredential.parentTokenId == null ? {} : { parentTokenId: externalCredential.parentTokenId }),
        }
      : {}),
    ...(externalAuthorization ? { externalActionExecutionAuthorization: externalAuthorization } : {}),
    // Ingress alone decides which admitted roots carry their signed envelope.
    // Replay resumes that same root, so retain exactly what its context holds.
    // A readable envelope repeats the input, so live-only input stays with the waiting invocation.
    ...(externalAuthorization?.binding.actionId === params.actionId && params.context.originalActionEnvelope
      && !(params.context.originalActionEnvelope.v === 1 && requiresLiveApprovalInput(getActionSpec(params.actionId), params.admittedInput ?? params.input))
      ? { originalActionEnvelope: params.context.originalActionEnvelope } : {}),
    ...(proposalKeyEvidence ? { proposalKeyEvidence } : {}),
    ...(externalActionInputSignature ? { externalActionInputSignature } : {}),
    ...(targetSessionId ? { sessionId: targetSessionId } : {}),
    ...(params.context.sessionTargetsV1 ? { sessionTargetsV1: params.context.sessionTargetsV1 } : {}),
    ...(params.context.sessionListAccess !== undefined
      ? { sessionListAccess: params.context.sessionListAccess }
      : {}),
    ...(machineId ? { machineId } : {}),
    ...(requesterSessionMachineId ? { requesterSessionMachineId } : {}),
    ...(runId ? { runId } : {}),
    ...(normalizeId(params.context.runtimeRunOccurrenceId)
      ? { runOccurrenceId: normalizeId(params.context.runtimeRunOccurrenceId) }
      : {}),
    ...(callerPermissionMode !== undefined ? { callerPermissionMode } : {}),
    ...(spawnPolicy?.success ? { sessionAgentSpawnPolicyV1: spawnPolicy.data } : {}),
    ...(params.context.causalPermissionAuthority !== undefined
      ? { causalPermissionAuthority: params.context.causalPermissionAuthority }
      : {}),
    ...(params.context.sessionInputSource !== undefined
      ? { sessionInputSource: params.context.sessionInputSource }
      : {}),
    ...(params.context.discussionReplyReturn ? { discussionReplyReturn: params.context.discussionReplyReturn } : {}),
    ...(params.context.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.context.actionRequestAttributionV1 } : {}),
    ...(executionTarget ? { target: executionTarget } : {}),
    actionId: params.actionId,
    requestId,
  };
  const parsed = ApprovalExecutionOriginV1Schema.safeParse(candidate);
  if (!parsed.success) {
    // Report schema-owned field names only. Nested keys and issue messages can contain input.
    const field = parsed.error.issues[0]?.path[0];
    const check = typeof field === 'string' && Object.hasOwn(ApprovalExecutionOriginV1Schema.shape, field)
      ? field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`) : 'schema';
    return refuse(check, '$ZodError');
  }
  if (params.requesterConfirmation
    && !isApprovalRequesterConfirmationBoundToOriginV1(params.requesterConfirmation, parsed.data)) return refuse('requester_confirmation');
  return { ok: true, origin: parsed.data };
}

/** Older approval Artifacts retain their original delivery route. */
export function resolveApprovalResultPublicationMachineIdV1(
  origin: Pick<ApprovalExecutionOriginV1, 'requesterSessionMachineId' | 'machineId'>,
): string | undefined {
  return origin.requesterSessionMachineId ?? origin.machineId;
}

/**
 * The App can follow a signed request's Session under its own Account. For another person's request, only the asking
 * computer can publish using the retained requester. An older unsigned request may also have a transport fallback.
 */
export function resolveAppApprovalResultPublicationRouteV1(origin: ApprovalExecutionOriginV1) {
  const { requesterSessionMachineId, externalActionExecutionAuthorization } = origin;
  if (externalActionExecutionAuthorization && (!requesterSessionMachineId
    || !isSharedRequesterActionV1({ actionRequestAttributionV1: origin.actionRequestAttributionV1, runtimeAccountId: origin.accountId }))) {
    return undefined;
  }
  const machineId = resolveApprovalResultPublicationMachineIdV1(origin);
  return machineId ? { machineId, isAskingComputer: requesterSessionMachineId !== undefined } : undefined;
}

export function isApprovalActionId(actionId: ActionId): boolean {
  return ACTION_ID_FAMILIES_V1.approvals.some(id => id === actionId);
}

export function isApprovalRequestActionReplayAdmitted(request: ApprovalRequest, context: ActionExecutorContext): boolean {
  if (!isInternalActionId(request.actionId)) return true;
  if (request.actionId !== 'session.presentation.apply' || request.v !== 2) return false;
  const origin = request.executionOriginV1;
  // This reversible current-Session presentation Action can be configured
  // Ask-first on its declared non-external surfaces. Its own host UI must
  // settle the sealed request; this does not admit API, plugin, or RPC
  // origins or make any internal Action callable by an external principal.
  const specSurfaces = getActionSpec(request.actionId).surfaces;
  const admittedOriginSurface = Object.hasOwn(specSurfaces, origin.surface)
    && specSurfaces[origin.surface as keyof typeof specSurfaces] === true;
  const admittedOriginCaller = origin.caller.kind === 'host'
    || (origin.caller.kind === 'session' && origin.caller.sessionId === origin.sessionId);
  return origin.actionId === request.actionId
    && admittedOriginSurface
    && admittedOriginCaller
    && Boolean(origin.sessionId)
    && origin.principalId === undefined
    && origin.credentialId === undefined
    && origin.externalActionExecutionAuthorization === undefined
    && origin.externalActionInputSignature === undefined
    && context.surface === 'ui'
    && context.authority === 'present_user'
    && (context.actionCaller === undefined || context.actionCaller.kind === 'host')
    && context.externalActionCredential === undefined
    && context.externalActionExecutionAuthorization === undefined
    && context.rpcSessionAuthorization === undefined;
}

export function isBlockingApprovalRequest(request: ApprovalRequest): boolean {
  return request.approval?.flow === 'blocking';
}
