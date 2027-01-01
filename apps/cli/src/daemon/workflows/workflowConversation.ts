import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS, type WorkflowSessionAuthoringSelection } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { EXISTING_SESSION_FIELD_APPLICATIONS } from '@happier-dev/protocol/sessions/authoring/existingSessionFieldApplication';
import { areSessionCapabilitySelectionsEquivalentV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { workflowApprovalProfileReachesStepV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectConnectedServiceBindingsForChild } from '@happier-dev/protocol/connect/connected-service-bindings';
import { resolveSessionModeOverrideValue } from '@/agent/runtime/permissions/modeFromMetadata';
import type { WorkflowSessionConversation } from './sessionStepExecutor';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type {
  WorkflowConversationSelection,
  WorkflowProgressEnvelopeV1,
  WorkflowRetainedRuntimeSelectionV1,
  WorkflowScopeFrameV1,
  WorkflowStepExecutionSelection,
} from '@happier-dev/protocol/workflows';
import { readTeamCredentialProviderModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { WorkflowConversationUnavailableDetailsV1, WorkflowReasonDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { SessionLaunchRetiredV1 } from '@happier-dev/protocol/spawnSession';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { logger } from '@/ui/logger';
export { workflowBodyOwnsConversation } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';

export class WorkflowSessionCompositionError extends Error {
  constructor(readonly code: string, message = code, readonly details?: WorkflowReasonDetailsV1,
    readonly launchFailure?: SessionLaunchRetiredV1, readonly runtimeIssueV1?: SessionRuntimeIssueV1,
    readonly failureCause?: ActionFailureCauseV1) {
    super(message);
    if (details && 'code' in details && details.code === 'workflow_conversation_unavailable') logger.infoFile(JSON.stringify({ event: 'workflow_conversation_refused', errorCode: code, ...details }));
  }
}

export type WorkflowConversationTargetClass = 'session' | 'detached_run';

/** Authored continuity interpreted against the current lexical conversation owner. */
export type WorkflowConversationBinding =
  | Readonly<{ kind: 'shared'; scopeOwnerKey: string; targetClass: WorkflowConversationTargetClass }>
  | Exclude<WorkflowConversationSelection, { kind: 'shared_run' }>;

export function resolveWorkflowConversationBinding(params: Readonly<{
  execution: WorkflowStepExecutionSelection;
  authoredConversation?: WorkflowConversationSelection;
  inheritedOwnerKey: string;
  rootOwnerKey: string;
  targetClass: WorkflowConversationTargetClass;
  frame?: Pick<WorkflowScopeFrameV1, 'loop' | 'parent'>;
}>): WorkflowConversationBinding {
  const choice = params.execution.conversation;
  if (choice?.kind === 'from_step' && choice.producer.scope.kind === 'previous_iteration') {
    const { loopBlockId } = choice.producer.scope;
    let frame = params.frame;
    while (frame && frame.loop?.blockId !== loopBlockId) frame = frame.parent;
    // The first round has no earlier one to continue.
    if (frame?.loop?.index === 0) return { kind: 'fresh' };
  }
  if (choice && choice.kind !== 'shared_run') return choice;
  return {
    kind: 'shared',
    scopeOwnerKey: params.authoredConversation?.kind === 'shared_run'
      ? params.rootOwnerKey : params.inheritedOwnerKey,
    targetClass: params.targetClass,
  };
}

/** The shared key stays stable before and after the native target is created. */
export function workflowConversationAdmissionKey(
  binding: WorkflowConversationBinding,
  retainedRunId?: string,
): string | undefined {
  if (binding.kind === 'shared') return `${binding.scopeOwnerKey}:${binding.targetClass}`;
  if (binding.kind === 'from_step' && retainedRunId) return `retained:${retainedRunId}`;
  return undefined;
}

export function sameWorkflowConversationTarget(
  left: NonNullable<WorkflowProgressEnvelopeV1['execution']>,
  right: NonNullable<WorkflowProgressEnvelopeV1['execution']>,
): boolean {
  return (left.kind === 'session' || left.kind === 'session_ready') && (right.kind === 'session' || right.kind === 'session_ready')
    ? left.sessionId === right.sessionId
    : left.kind === 'detached_run' && right.kind === 'detached_run' && left.runId === right.runId;
}

/** Fresh recovery changes the future pointer, never an already-rebound target on replay. */
export function shouldPublishWorkflowSharedConversation(params: Readonly<{
  current?: WorkflowProgressEnvelopeV1['execution'];
  next: NonNullable<WorkflowProgressEnvelopeV1['execution']>;
  replacesExecution?: WorkflowProgressEnvelopeV1['execution'];
  currentSequence?: string;
  nextSequence?: string;
}>): boolean {
  if (!params.current) return true;
  if (sameWorkflowConversationTarget(params.current, params.next) || !params.replacesExecution) return false;
  // Reconstructing an earlier completed recovery must not rewind a later
  // recovery's pointer. These are the existing admission-index sequences.
  if (params.currentSequence !== undefined && params.nextSequence !== undefined
    && BigInt(params.currentSequence) > BigInt(params.nextSequence)) return false;
  return true;
}

export type WorkflowConversationSelectionResolution =
  | Readonly<{ kind: 'observe'; execution: NonNullable<WorkflowProgressEnvelopeV1['execution']> }>
  | Readonly<{ kind: 'retained'; execution: NonNullable<WorkflowProgressEnvelopeV1['execution']> }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'select'; binding: Exclude<WorkflowConversationBinding, { kind: 'input' }> }>;

/** Rejoin is exact-input observation; recovery intent precedes authored continuity. */
export function resolveWorkflowConversationSelection(params: Readonly<{
  invocation: Pick<WorkflowProgressEnvelopeV1, 'execution' | 'recovery'>;
  recoveryPreviousExecution?: WorkflowProgressEnvelopeV1['execution'];
  execution: WorkflowStepExecutionSelection;
  conversationBinding?: WorkflowConversationBinding;
  runId: string;
  executionTarget?: Readonly<{ kind: WorkflowConversationTargetClass }>;
}>): WorkflowConversationSelectionResolution {
  if (params.invocation.execution) return { kind: 'observe', execution: params.invocation.execution };
  if (params.invocation.recovery?.conversation === 'fresh_agent') {
    return { kind: 'select', binding: { kind: 'fresh' } };
  }
  if (params.invocation.recovery?.conversation === 'same_conversation') {
    return params.recoveryPreviousExecution
      ? { kind: 'retained', execution: params.recoveryPreviousExecution }
      : { kind: 'unavailable' };
  }
  const binding = params.conversationBinding ?? resolveWorkflowConversationBinding({
    execution: params.execution,
    authoredConversation: params.execution.conversation,
    inheritedOwnerKey: params.runId,
    rootOwnerKey: params.runId,
    targetClass: params.executionTarget?.kind ?? 'session',
  });
  return binding.kind === 'input' ? { kind: 'unavailable' } : { kind: 'select', binding };
}

/** Keep the requested pool beside an applied personal member or a borrowed Team model. */
export function retainWorkflowStepPoolChoices(
  requested: WorkflowRetainedRuntimeSelectionV1['connectedServices'],
  applied: WorkflowRetainedRuntimeSelectionV1['connectedServices'],
  sharedPoolServiceId?: string,
): WorkflowRetainedRuntimeSelectionV1['connectedServices'] {
  const pools = requested ?? applied;
  if (!pools) return undefined;
  const bindingsByServiceId: NonNullable<WorkflowRetainedRuntimeSelectionV1['connectedServices']>['bindingsByServiceId'] = {
    ...applied?.bindingsByServiceId,
  };
  let retainedPool = false;
  for (const [serviceId, binding] of Object.entries(pools.bindingsByServiceId)) {
    if (binding.source !== 'connected' || binding.selection !== 'group') continue;
    const selection = applied?.bindingsByServiceId[serviceId];
    const appliedProfileId = selection?.source === 'connected'
      ? selection.selection === 'profile' ? selection.profileId
        : selection.groupId === binding.groupId ? selection.appliedProfileId : undefined
      : undefined;
    if (appliedProfileId) {
      bindingsByServiceId[serviceId] = { ...binding, appliedProfileId };
      retainedPool = true;
    } else if (serviceId === sharedPoolServiceId) {
      bindingsByServiceId[serviceId] = binding;
      retainedPool = true;
    }
  }
  return retainedPool ? { v: 2, bindingsByServiceId } : undefined;
}

export function projectWorkflowRetryStartSelection(
  authored: Pick<WorkflowRetainedRuntimeSelectionV1, 'agentTarget' | 'modelSelection' | 'connectedServices'>,
  retained: Pick<WorkflowRetainedRuntimeSelectionV1, 'agentTarget' | 'modelSelection' | 'connectedServices'>,
  poolMember: 'current' | 'retained',
) {
  const agentTarget = authored.agentTarget === undefined ? retained.agentTarget : authored.agentTarget;
  const modelSelection = authored.modelSelection === undefined ? retained.modelSelection : authored.modelSelection;
  const services = authored.connectedServices === undefined ? retained.connectedServices : authored.connectedServices;
  const teamModel = readTeamCredentialProviderModelSelection({ modelSelection });
  const retainedTeamModel = readTeamCredentialProviderModelSelection(retained);
  const keepsTeamModel = teamModel !== null && retainedTeamModel !== null
    && sameStrictJsonValue(teamModel, retainedTeamModel, { omitUndefinedObjectMembers: true });
  const entries = Object.entries(services?.bindingsByServiceId ?? {});
  const bindingsByServiceId = Object.fromEntries(entries.flatMap<(typeof entries)[number]>(([serviceId, binding]) => {
    if (binding.source !== 'connected' || binding.selection !== 'group') return [[serviceId, binding]];
    const { appliedProfileId: _appliedProfileId, ...group } = binding;
    const previous = retained.connectedServices?.bindingsByServiceId[serviceId];
    if (keepsTeamModel && previous?.source === 'connected' && previous.selection === 'group'
      && previous.groupId === group.groupId && !previous.appliedProfileId) return [];
    if (poolMember === 'current') return [[serviceId, group]];
    if (!binding.appliedProfileId) return [[serviceId, binding]];
    return [[serviceId, { source: 'connected', selection: 'profile', profileId: binding.appliedProfileId }]];
  }));
  return { agentTarget, modelSelection, connectedServices: services ? { v: 2 as const, bindingsByServiceId } : services };
}

/**
 * A step may carry an accepted choice. Ambient Run policy applies only to writes into pre-existing Sessions.
 */
export function readAdmittedStepApprovalProfileId(
  execution: Pick<WorkflowSessionAuthoringSelection, 'approvalProfileId'>,
  origin: Pick<WorkflowAcceptedOriginV1, 'actionPolicy'> | undefined,
  writesIntoExistingSession: boolean,
): string | null | undefined {
  if (execution.approvalProfileId !== undefined) return execution.approvalProfileId;
  return writesIntoExistingSession && workflowApprovalProfileReachesStepV1(origin?.actionPolicy?.approvalProfileSource ?? 'none', true)
    ? origin?.actionPolicy?.approvalProfileId : undefined;
}

/** One refusal/log owner for the compatibility checker and authenticated reuse readers. */
export function workflowConversationUnavailable(
  reason: WorkflowConversationUnavailableDetailsV1['reason'],
  expected: WorkflowConversationUnavailableDetailsV1['expected'] = { kind: 'available' },
  observed: WorkflowConversationUnavailableDetailsV1['observed'] = { kind: 'unavailable' },
  code = 'workflow_conversation_unavailable',
): WorkflowSessionCompositionError {
  return new WorkflowSessionCompositionError(code, code, { code: 'workflow_conversation_unavailable', reason, expected, observed });
}

function workflowSelectionDiagnostic(
  field: keyof WorkflowSessionAuthoringSelection,
  selection: WorkflowSessionAuthoringSelection,
): WorkflowConversationUnavailableDetailsV1['expected'] {
  const value = selection[field];
  if (value === undefined) return { kind: 'unset' };
  if (value === null) return { kind: 'null' };
  if (field === 'agentTarget' && selection.agentTarget?.kind === 'agent') {
    return { kind: 'agent', ids: [`${selection.agentTarget.identity.pluginId}/${selection.agentTarget.identity.localId}`] };
  }
  // Only these schema-owned identifiers are safe to disclose. In particular, configuration
  // option values, terminal names and runtime bags can contain arbitrary private content.
  if ((field === 'profileId' || field === 'acpSessionModeId' || field === 'transcriptStorage'
    || field === 'windowsRemoteSessionLaunchMode' || field === 'windowsRemoteSessionConsole')
    && typeof value === 'string') return { kind: 'string', ...(value ? { ids: [value] } : {}) };
  if (field === 'connectedServices' && selection.connectedServices) {
    return { kind: 'object', ids: Object.entries(selection.connectedServices.bindingsByServiceId).flatMap(([serviceId, binding]) => [
      serviceId, binding.source,
      ...(binding.source === 'connected' ? [binding.selection ?? 'profile',
        ...(binding.profileId ? [binding.profileId] : []), ...('groupId' in binding ? [binding.groupId] : [])] : []),
      ...(binding.source === 'team_resource' ? [binding.resourceId, binding.deliveryMode] : []),
    ]) };
  }
  if (field === 'sessionConfigOptionOverrides' && selection.sessionConfigOptionOverrides) {
    return { kind: 'object', ids: Object.keys(selection.sessionConfigOptionOverrides.overrides) };
  }
  if (Array.isArray(value)) return { kind: 'array' };
  return { kind: typeof value === 'object' ? 'object' : typeof value === 'boolean' ? 'boolean'
    : typeof value === 'number' ? 'number' : 'string' };
}

function assertWorkflowSessionReuseCompatible(
  requested: WorkflowSessionAuthoringSelection,
  actual: WorkflowSessionConversation,
  keepSessionAgent = false,
): void {
  // Explicit existing targets keep their Agent; the canonical resume snapshot
  // decides which authored launch controls can apply when the runner is offline.
  for (const field of WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS) {
    if (keepSessionAgent && field !== 'allowedTools' && field !== 'unlistedTools' && field !== 'approvalProfileId') continue;
    // Session Pending applies message fields. Other application capabilities do not
    // change Workflow reuse policy: no settings Actions run on retained Sessions.
    if (EXISTING_SESSION_FIELD_APPLICATIONS[field].via === 'message' || requested[field] === undefined) continue;
    const retained = field === 'agentTarget' ? actual.agentTarget : actual.runtimeSelection?.[field];
    let retainedSelection = field === 'agentTarget' ? { agentTarget: actual.agentTarget } : actual.runtimeSelection ?? {};
    if (field === 'capabilitySelection' && requested.capabilitySelection && actual.runtimeSelection?.capabilitySelection
      && areSessionCapabilitySelectionsEquivalentV1(requested.capabilitySelection, actual.runtimeSelection.capabilitySelection)) continue;
    let requestedValue: unknown = requested[field];
    let retainedValue: unknown = retained;
    // A Session records only what was chosen, so an unset field matches an authored "nothing chosen".
    if (requestedValue === null) retainedValue = retained ?? null;
    // Every Agent reports the runtime it started with; without a chosen one there is nothing to compare.
    if (field === 'runtimeDescriptorV1' && requestedValue === null) continue;
    if (field === 'connectedServices') {
      if (requested.connectedServices) requestedValue = projectConnectedServiceBindingsForChild(requested.connectedServices);
      if (actual.runtimeSelection?.connectedServices) {
        retainedValue = projectConnectedServiceBindingsForChild(actual.runtimeSelection.connectedServices);
      }
    }
    if (field === 'unlistedTools') retainedValue = retained ?? 'ask';
    if (field === 'acpSessionModeId') {
      requestedValue = resolveSessionModeOverrideValue(requested.acpSessionModeId, actual.sessionModes);
      // A chosen mode must be the one the Agent runs in. Without one, compare with what was chosen
      // for the Session: an Agent also reports a mode of its own that nobody chose.
      const retainedModeId = resolveSessionModeOverrideValue(requestedValue !== '' && actual.sessionModes
        ? actual.sessionModes.currentModeId : actual.runtimeSelection?.acpSessionModeId, actual.sessionModes);
      retainedValue = retainedModeId;
      retainedSelection = retainedModeId ? { acpSessionModeId: retainedModeId } : {};
    }
    if (field === 'sessionConfigOptionOverrides') {
      const requestedConfig = requested.sessionConfigOptionOverrides;
      const retainedConfig = actual.runtimeSelection?.sessionConfigOptionOverrides;
      if (requestedConfig && Object.keys(requestedConfig.overrides).some((id) => !retainedConfig?.overrides[id])) {
        throw workflowConversationUnavailable(field, workflowSelectionDiagnostic(field, requested), workflowSelectionDiagnostic(field, retainedSelection));
      }
      requestedValue = requestedConfig && Object.fromEntries(Object.entries(requestedConfig.overrides).map(([id, entry]) => [id, entry.value]));
      retainedValue = requestedConfig && retainedConfig && Object.fromEntries(Object.keys(requestedConfig.overrides)
        .map((id) => [id, retainedConfig.overrides[id]?.value]));
    }
    if (retainedValue === undefined
      || createCanonicalJsonSigningInput(requestedValue) !== createCanonicalJsonSigningInput(retainedValue)) {
      throw workflowConversationUnavailable(field, workflowSelectionDiagnostic(field, requested), workflowSelectionDiagnostic(field, retainedSelection));
    }
  }
}

/** The offer and the executor compare the same authored launch choices with the same retained Session facts. */
export function resolveRetainedConversation(params: Readonly<{
  runId: string;
  execution: WorkflowStepExecutionSelection;
  origin?: WorkflowAcceptedOriginV1;
  toolFree: boolean;
  keepSessionAgent: boolean;
  discussionModel: boolean;
}>, actual: WorkflowSessionConversation): WorkflowSessionConversation {
  const ownsSession = actual.origin?.kind === 'run_step' && actual.origin.runId === params.runId;
  const ownsParticipant = actual.origin?.kind === 'discussion' && params.discussionModel
    && actual.origin.discussionParticipant?.discussionId === params.origin?.discussion?.discussion.discussionId;
  const profile = readAdmittedStepApprovalProfileId(params.execution, params.origin,
    params.keepSessionAgent || (!ownsSession && !ownsParticipant));
  const selection = profile !== undefined && params.execution.approvalProfileId === undefined
    ? { ...params.execution, approvalProfileId: profile } : params.execution;
  assertWorkflowSessionReuseCompatible(params.toolFree
    ? { ...selection, allowedTools: [], unlistedTools: 'deny' } : selection, actual, params.keepSessionAgent);
  return actual;
}
