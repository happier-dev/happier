import { ASK_ME_APPROVAL_PROFILE_ID, parseApprovalProfileIdV1, readApprovalInvolvementChoiceV1, withApprovalInvolvementV1 } from '../approvalProfileIdV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import type { ActionExecuteFailure } from '../actionExecutionResult.js';
import { deriveSessionCreationTagV1, deriveWorkflowSessionCreationTag, PRESENT_USER_SESSION_CREATION_NAMESPACE, resolveSessionSpawnCreationKeyV1 } from '../../sessions/creation/sessionCreationIdentityV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { SessionSpawnNewInputV2Schema, SessionSpawnNewActionInputV2BaseSchema, SessionSpawnNewMachineActionInputV2Schema, type SessionSpawnNewActionInputV2 } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import * as z from '../../zodRuntimePolicy.js';
import { projectDiscussionModelParticipantLaunchV1, type DiscussionStoredParticipantLaunchV1 } from '../../discussions/modelParticipantLaunch.js';
import { SessionDiscussionParticipantV1Schema } from '../../sessions/creation/sessionDiscussionParticipantV1.js';
import { isApiTokenGrantRestrictedV1 } from '../../auth/apiTokenGrantSchemaV1.js';
import { readSessionOriginAgentStartAdmissionV1 } from './agentStartAdmission.js';
import { normalizeId, assignIfDefined } from './inputReading.js';
import { isAgentCaller } from './callerContext.js';
import { snapshotSessionRolesAtSpawnV1 } from '../../prompts/roles/sessionRolesSnapshot.js';
import type { SessionCreationDirectoryApprovalV1 } from '../../sessions/creation/sessionCreationTargetPreparationV1.js';
import {
  resolveInheritedApprovalProfileIdV1,
} from '../approvalProfiles.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { readSessionActionInputAuthorSurfaceV1 } from '../invocationAuthority.js';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '../../bots/templates/botTemplateActionIdsV1.js';
import { deriveDeploymentPrepareSessionCreationIdentityV1 } from '../../sessions/creation/sessionCreationAuthorizationV1.js';
import { buildBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '../../backends/targets/backendTargetRefV2.js';
import { readAuthoredSessionModelSelection } from '../../teams/credentials/sessionBindingIntentV1.js';
import { createPersonalSessionModelSelection, isSessionModelRefSourceBound, projectSessionModelRefToExecutionModelSelection, type SessionModelSelection } from '../../providers/selection/v2.js';
import { readRoleEngineSessionModelSelectionV1 } from '../../prompts/roles/roleArtifactV1.js';
import type { MachineIsolationPolicyV1 } from '../../machines/machineIsolationV1.js';
import { readRetainedProviderSessionIdV1 } from '../../runtime/agentSessionConfigurationV1.js';
import type { AgentStartContextV1 } from '../../account/settings/admitAgentStartV1.js';

type SpawnConfigurationInput = Pick<SessionSpawnNewActionInputV2,
  'sourceContext' | 'configuration' | 'projectContext' | 'roleId' | 'crewId' | 'crewRowId' | 'discussionParticipant'>;

export function selectsNewSessionProject(input: Pick<SpawnConfigurationInput, 'projectContext' | 'sourceContext' | 'configuration'>): boolean {
  return (input.projectContext?.projectRef !== undefined || input.projectContext?.sourceRef !== undefined)
    && input.sourceContext === undefined && readRetainedProviderSessionIdV1(input.configuration?.providerSessionResume) === undefined;
}

/** Project the work kind after the caller has established its run or Bot origin. */
export function resolveSessionSpawnIsolationWorkKind(input: Readonly<{ workflowRun?: boolean; bot?: boolean }>): keyof MachineIsolationPolicyV1['workKinds'] {
  return input.workflowRun ? 'automationsWorkflows' : input.bot ? 'botsChannels' : 'sessions';
}

/** Retained and ordinary attached Sessions consume captured choices, rather than current defaults. */
export function readSessionSpawnConfigurationSource(
  input: Pick<SpawnConfigurationInput, 'sourceContext' | 'configuration'> & Partial<SpawnConfigurationInput>, parentSessionId?: string | null,
): 'retained' | 'parent' | 'defaults' {
  if (input.sourceContext !== undefined || readRetainedProviderSessionIdV1(input.configuration?.providerSessionResume) !== undefined) return 'retained';
  return parentSessionId && !selectsNewSessionProject(input) && !input.roleId && !input.crewId && !input.crewRowId && !input.discussionParticipant ? 'parent' : 'defaults';
}

/** An omitted choice can inherit. Automatic and an authored model slot both occupy the model facet. */
export function readSessionSpawnModelChoice(
  input: Pick<SessionSpawnNewActionInputV2, 'modelSelection' | 'configuration' | 'teamCredentialBindings'>,
  agentTarget: PersistedBackendTargetRefV2,
): SessionModelSelection | null | undefined {
  const selection = readAuthoredSessionModelSelection({ ...input, agentTarget });
  if (selection) return selection;
  const model = input.configuration?.model;
  if (model?.value) return { v: 1, updatedAt: model.updatedAtMs,
    ref: { agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: null, modelId: model.value } };
  if (model?.value === null && model.selectionSource !== 'inherited') return null;
  if (input.teamCredentialBindings?.some(intent => intent.slot.kind === 'provider_model')) return null;
  return undefined;
}

const capturedModelOperand = lazyZodSchema(() => z.object(z.pick(SessionSpawnNewActionInputV2BaseSchema, {
  agentTarget: true, sourceContext: true, configuration: true, projectContext: true, roleId: true,
  discussionParticipant: true, crewId: true, crewRowId: true, modelSelection: true, teamCredentialBindings: true,
}).shape));

/** The model the calling Session runs on now. */
export function readCapturedSessionModel(context: Pick<AgentStartContextV1, 'baseline'>): SessionModelSelection | undefined {
  const captured = context.baseline.configuration?.modelSelection;
  return captured && ('ref' in captured ? captured : createPersonalSessionModelSelection(captured, 0));
}

/**
 * A model an Agent names on its own is another model of the Provider its caller runs on, never the Agent's own
 * sign-in. That Provider decides whether it has the model. A start that also names a Provider, a Team credential,
 * sign-ins or its Account default keeps that choice, and the reset word `default` names no model.
 */
export function readNamedModelOnCallerProvider(baseline: AgentStartContextV1['baseline'], agentTargetKey: string | undefined, modelId: unknown,
  start: Readonly<Record<string, unknown>>) {
  if (!agentTargetKey || typeof modelId !== 'string' || !modelId.trim() || modelId === 'default'
    || ['modelSelection', 'teamCredentialModel', 'teamCredentialBindings', 'connectedServices', 'connectedServicesByBackendTargetKey',
      'connectedServicesDefaultServiceIds', 'childSelection'].some(choice => start[choice] !== undefined)) return undefined;
  const selection = readRoleEngineSessionModelSelectionV1({ agentTargetKey, modelId }, readCapturedSessionModel({ baseline }));
  const ref = selection && projectSessionModelRefToExecutionModelSelection(selection.ref).modelSelection;
  return ref && isSessionModelRefSourceBound(ref) ? ref : undefined;
}

/** Freeze the current applied parent model into the admitted operand, including Machine RPC replay. */
export function projectCapturedSessionSpawnModel(
  input: Readonly<Record<string, unknown>>,
  context: AgentStartContextV1,
): Readonly<Record<string, unknown>> {
  const selection = context.baseline.appliedTeamModelSelection ?? readCapturedSessionModel(context);
  if (context.caller.kind !== 'session' || !selection) return input;
  const operand = capturedModelOperand.safeParse(input);
  if (!operand.success || !operand.data.agentTarget
    || readSessionSpawnConfigurationSource(operand.data, context.caller.sessionId) !== 'parent') return input;
  const agentTargetKey = buildBackendTargetKeyV2(operand.data.agentTarget);
  const model = operand.data.configuration?.model;
  const named = readNamedModelOnCallerProvider(context.baseline, agentTargetKey, model?.value, input);
  if (model && named) return { ...input, modelSelection: createPersonalSessionModelSelection(named, model.updatedAtMs) };
  if (readSessionSpawnModelChoice(operand.data, operand.data.agentTarget) !== undefined) return input;
  return selection.ref.agentTargetKey === agentTargetKey ? { ...input, modelSelection: selection } : input;
}

/**
 * A deferred Session spawn must retain the same durable creation identity that
 * a live API invocation derives from its host-stamped request id. The approval
 * artifact is the only replay input; the later present-user decision has its
 * own context and must not need (or inherit) the original external request.
 */
function materializeSessionSpawnApprovalInput(
  input: unknown,
  ctx: ActionExecutorContext,
): unknown {
  const canonical = SessionSpawnNewMachineActionInputV2Schema.safeParse(input);
  if (!canonical.success) return input;
  if (canonical.data.discussionParticipant) return canonical.data;
  const creationKey = resolveSessionSpawnCreationKeyV1(canonical.data.creationKey, ctx.actionRequestId);
  return creationKey
    ? { ...canonical.data, creationKey }
    : canonical.data;
}

/** Bind ordinary and template-backed creation before reviewed children or deferred approval. */
export function materializeSessionCreationActionInput(
  actionId: ActionId,
  input: unknown,
  ctx: ActionExecutorContext,
): unknown {
  if (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) return materializeSessionSpawnApprovalInput(input, ctx);
  if (actionId !== BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1) return input;
  const data = readRecord(input);
  return { ...data, creation: materializeSessionSpawnApprovalInput(data.creation, ctx) };
}

const invalidSpawnParameters = { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' } as const;

/** Decide one creation identity for the admitted caller before either host begins Session birth. */
function prepareSessionSpawnCreationIdentity(
  data: Readonly<Record<string, unknown>>,
  ctx: ActionExecutorContext,
  discussionParticipant?: z.infer<typeof SessionDiscussionParticipantV1Schema> | null,
): Readonly<{ ok: true; creationKey: string; sessionCreationTag: string }> | ActionExecuteFailure {
  const binding = ctx.externalActionExecutionAuthorization?.binding;
  const workflowStartLeaf = binding?.workflowActionOrigin?.sessionStartLeaf;
  // Away Workflow starts use the committed key even when the new Session fills a Discussion slot.
  const creationKey = (!workflowStartLeaf ? discussionParticipant?.participantSlotId : undefined)
    ?? resolveSessionSpawnCreationKeyV1(data.creationKey, ctx.actionRequestId);
  if (!creationKey) return invalidSpawnParameters;

  if (
    !discussionParticipant && ctx.actionCaller?.kind === 'automationRun'
    && creationKey !== `automation-run:${ctx.actionCaller.runId}`
  ) {
    return invalidSpawnParameters;
  }

  // On an encrypted Account a limited token gets the key of the Session it starts, so its keys never name another token's Session.
  const ownCreationNamespace = ctx.externalActionExecutionAuthorization?.binding.accountEncryptionMode === 'e2ee'
    && ctx.externalActionCredential && isApiTokenGrantRestrictedV1(ctx.externalActionCredential.grant)
    ? `:token:${ctx.externalActionCredential.credentialId}` : '';
  // The actual Home's Account/tag index already supplies Home scope. A local
  // server-profile alias or the current caller must not create another slot.
  const runNamespace = ctx.sessionStartRunNamespace ?? (ctx.externalActionExecutionAuthorization?.binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
    ? readSessionOriginAgentStartAdmissionV1(ctx)?.sessionStartRunNamespace : undefined);
  const callerCreationNamespace = discussionParticipant
    ? JSON.stringify(['discussion-participant', discussionParticipant.discussionId])
    : runNamespace
    ? runNamespace
    : ctx.actionCaller?.kind === 'automationRun'
    ? `automation:${ctx.actionCaller.automationId}`
    : ctx.surface === 'plugin'
    && ctx.actionCaller?.kind === 'plugin'
    ? `plugin:${ctx.actionCaller.pluginId}`
    : ctx.authority === 'account_automation'
    && ctx.externalActionCredential
    && normalizeId(ctx.externalActionCredential.accountId)
    && normalizeId(ctx.externalActionCredential.principalId)
    ? `api-principal:${normalizeId(ctx.externalActionCredential.accountId)}:${normalizeId(ctx.externalActionCredential.principalId)}${ownCreationNamespace}`
    : ctx.authority === 'account_automation'
    && ctx.surface === 'agent'
    && normalizeId(ctx.serverId)
    && normalizeId(ctx.runtimeAccountId)
    && normalizeId(ctx.defaultSessionId)
    // The existing creation identity accepts an opaque caller namespace. Bind
    // ordinary Agent retries to their admitted parent, not a human message author.
    ? JSON.stringify(['session', normalizeId(ctx.serverId), normalizeId(ctx.runtimeAccountId), normalizeId(ctx.defaultSessionId)])
    : ctx.authority === 'account_automation'
    && (ctx.surface === 'voice' || ctx.surface === 'cli')
    && (!ctx.actionCaller || ctx.actionCaller.kind === 'host')
    && normalizeId(ctx.serverId)
    && normalizeId(ctx.runtimeAccountId)
    // Voice and CLI can create before any parent Session exists. The admitted
    // Home and Account scope retries without granting present-user authority.
    ? JSON.stringify([ctx.surface, normalizeId(ctx.serverId), normalizeId(ctx.runtimeAccountId)])
    : ctx.authority === 'present_user'
    ? PRESENT_USER_SESSION_CREATION_NAMESPACE
    : null;
  const workflowCreationHome = normalizeId(workflowStartLeaf ? binding?.serverIdentityId : ctx.serverId);
  const workflowCreationTag = (workflowStartLeaf || !discussionParticipant) && ctx.actionCaller?.kind === 'workflowRun' && workflowCreationHome
    ? deriveWorkflowSessionCreationTag(workflowCreationHome, ctx.actionCaller.runId, creationKey) : null;
  const prepareIdentity = binding ? deriveDeploymentPrepareSessionCreationIdentityV1(binding) : null;
  // The receiving host verified the signed Start against the opened input. Its
  // first Pending message and Session birth share the identity Home admitted.
  const verifiedStartTag = binding && binding.requestId === ctx.actionRequestId
    ? binding.verifiedPresentSessionSpawnCreationTag : undefined;
  const sessionCreationTag = ctx.managedContinuationSessionCreationTag ?? prepareIdentity?.sessionCreationTag ?? workflowCreationTag
    ?? verifiedStartTag ?? (callerCreationNamespace ? deriveSessionCreationTagV1({ callerCreationNamespace, creationKey }) : null);
  if (sessionCreationTag) return { ok: true, creationKey, sessionCreationTag };
  if (ctx.surface !== 'mcp') return invalidSpawnParameters;
  return {
    ...invalidSpawnParameters,
    error: 'Standalone MCP could not establish a Session creation identity.',
    details: {
      reason: 'session_creation_identity_unavailable',
      remedy: 'Use an API token authorized to start Sessions.',
    },
  };
}

export function resolveSessionSpawnCreationIdentity(
  data: Readonly<Record<string, unknown>>,
  ctx: ActionExecutorContext,
  discussionParticipant?: z.infer<typeof SessionDiscussionParticipantV1Schema> | null,
) {
  const identity = prepareSessionSpawnCreationIdentity(data, ctx, discussionParticipant);
  return identity.ok ? { creationKey: identity.creationKey, sessionCreationTag: identity.sessionCreationTag } : null;
}

type SessionSpawnNewArgs = Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0];

export function buildSessionSpawnNewArgs(
  data: Readonly<Record<string, unknown>> & Pick<SessionSpawnNewActionInputV2,
    'approvalProfileId' | 'configuration' | 'projectContext' | 'sourceContext' | 'startSettings'>,
  ctx: ActionExecutorContext,
  legacyMetadataLabel?: string,
  discussionParticipantLaunch?: DiscussionStoredParticipantLaunchV1,
): Readonly<{ ok: true; args: SessionSpawnNewArgs }> | ActionExecuteFailure {
  const participant = SessionDiscussionParticipantV1Schema.safeParse(data.discussionParticipant);
  const discussionParticipant = participant.success ? participant.data : null;
  const identity = prepareSessionSpawnCreationIdentity(data, ctx, discussionParticipant);
  if (!identity.ok) return identity;
  const { creationKey, sessionCreationTag } = identity;
  const selectsNewProject = selectsNewSessionProject(data);
  const level = readApprovalInvolvementChoiceV1(data.startSettings);
  const args: Record<string, unknown> = {
    ...data,
    // Keep an implied Workflow start's approval policy out of the Session defaults input.
    approvalProfileId: data.approvalProfileId === undefined
        && (ctx.workflowSessionUsesManagedApprovalDefaults
          || (selectsNewProject ? ctx.approvalProfileId == null || ctx.actionCaller?.kind !== 'workflowRun'
            : !normalizeId(ctx.defaultSessionId) && ctx.approvalProfileId === undefined))
        // Another Project brings its own rules, and a starter's Ask me still goes on top of them.
        ? selectsNewProject && level === undefined && parseApprovalProfileIdV1(ctx.approvalProfileId).askMe
          ? ASK_ME_APPROVAL_PROFILE_ID : undefined
        : data.approvalProfileId === undefined
          // The level this start settled goes on top of the starter's rules, or comes off them.
          ? withApprovalInvolvementV1(ctx.approvalProfileId, level)
          : resolveInheritedApprovalProfileIdV1(data.approvalProfileId, ctx.approvalProfileId),
    ...(!discussionParticipant && !ctx.sessionStartRunNamespace && isAgentCaller(ctx) && data.manager === undefined && ctx.defaultSessionId
      && ctx.admittedSessionRolesV1?.startedCrewRow?.crewName === undefined
      ? { manager: { sessionId: normalizeId(ctx.defaultSessionId) } } : {}),
    creationKey,
    sessionCreationTag,
    actionCaller: ctx.actionCaller ?? { kind: 'host' },
    context: ctx,
  };
  const leadSessionId = normalizeId(ctx.defaultSessionId);
  const roleId = typeof data.roleId === 'string' ? data.roleId : undefined;
  if (ctx.admittedSessionRolesV1) {
    args.initialSessionRolesV1 = ctx.admittedSessionRolesV1;
  } else if (ctx.agentStartContext && (leadSessionId || roleId)) {
    args.initialSessionRolesV1 = snapshotSessionRolesAtSpawnV1({
      leadSessionId, roleId,
      roles: ctx.agentStartContext.roles,
      notes: ctx.sessionRoleConfiguration?.notes,
    });
  }
  assignIfDefined(args, 'legacyMetadataLabel', legacyMetadataLabel);
  assignIfDefined(args, 'actionRequestId', ctx.actionRequestId ?? undefined);
  assignIfDefined(args, 'resumeActionRequest', ctx.resumeActionRequest === true ? true : undefined);
  assignIfDefined(args, 'signal', ctx.signal);
  const callerGrant = ctx.externalActionCredential?.grant;
  if (callerGrant) {
    args.callerInputConstraints = { models: callerGrant.models, permissionModes: callerGrant.permissionModes };
  }
  if (ctx.externalActionExecutionAuthorization?.binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
    args.creationAuthorization = { token: ctx.externalActionExecutionAuthorization.token };
  }
  assignIfDefined(args, 'workDepth', ctx.agentStartWorkDepth);
  assignIfDefined(args, 'environmentVariables', ctx.workflowSessionStartRuntime?.environmentVariables);
  if (discussionParticipant) {
    args.originKind = 'discussion';
    args.discussionParticipant = discussionParticipant;
    args.discussionParticipantLaunch = discussionParticipantLaunch
      ?? projectDiscussionModelParticipantLaunchV1(SessionSpawnNewInputV2Schema.parse(data));
  } else if (ctx.agentStartWorkDepth !== undefined) {
    args.originKind = ctx.actionCaller?.kind === 'workflowRun' ? 'run_step' : ctx.runtimeRunId ? 'execution_run' : 'session';
    if (ctx.actionCaller?.kind === 'workflowRun') args.originRunId = ctx.actionCaller.runId;
    if (ctx.defaultSessionId) args.originSessionId = ctx.defaultSessionId;
  }
  if (ctx.sessionCreationDirectoryApproval) {
    assignIfDefined(args, 'sessionCreationDirectoryApproval', ctx.sessionCreationDirectoryApproval);
  }
  assignIfDefined(args, 'callerSurface', readSessionActionInputAuthorSurfaceV1(SESSION_SPAWN_NEW_ACTION_ID_V1, ctx));
  if (ctx.surface === 'agent') {
    assignIfDefined(args, 'sessionAgentSpawnPolicyV1', ctx.sessionAgentSpawnPolicyV1);
  }
  return { ok: true, args: args as SessionSpawnNewArgs };
}

export function sameSessionCreationDirectoryApproval(
  left: SessionCreationDirectoryApprovalV1 | null | undefined,
  right: SessionCreationDirectoryApprovalV1 | null | undefined,
): boolean {
  return left?.v === right?.v
    && left?.executionTarget.serverId === right?.executionTarget.serverId
    && left?.executionTarget.machineId === right?.executionTarget.machineId
    && left?.directory === right?.directory;
}
