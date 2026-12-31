import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { resolveRoleSelectionV1, resolveRolesSnapshotV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import type { RoleSourceInventoryV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { listRolesLeftOutV1, roleSourcesUnavailableV1, type RoleLeftOutV1 } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';
import { readSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import type { AccountSettings, AgentStartContextV1, PersistedBackendTargetRefV2, ResolvedRolesSnapshotV1, RoleEngineV1 } from '@happier-dev/protocol';
import { isNativeAutomaticModelSelectionInputV1, SessionModelSelectionResolutionError } from '@happier-dev/protocol/providers/model-selection';
import { createPersonalSessionModelSelection, isSessionModelRefSourceBound, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { readAcpSessionModeIntentFromMetadata, readAcpConfigOptionIntentFromMetadata,
  resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { ExecutionRunAppliedParentSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkflowTargetUnavailableReasonV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { actionStartTargetUnavailableV1, agentStartTeamCredentialUnavailableV1, type AgentStartContextRefusalV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';

/** Host-produced identity; never accepted from an Action's input payload. */
export type AgentStartRunCallerBinding =
  | Readonly<{ hostSessionId: string; callingRunId: string; callingRunDepth: number;
      /** What this Run itself runs on; its children inherit that instead of the Session's selection. */
      readAppliedChildSelection?: () => ExecutionRunAppliedParentSelection;
      /** What this Run may not do; its children get no more. */
      limits?: AgentStartContextV1['callerLimits'] }>
  | Readonly<{ runId: string; runDepth: number; runOriginSessionId?: string }>;

/** The same effective engine observation feeds birth and later report copies. */
export function readCliSessionEngineBaselineV1(input: Readonly<{
  backendTarget: PersistedBackendTargetRefV2;
  appliedChildSelection?: Extract<ExecutionRunAppliedParentSelection, { status: 'unavailable' }>
    | Pick<Extract<ExecutionRunAppliedParentSelection, { status: 'applied' }>, 'status' | 'modelId' | 'modelSelection' | 'teamCredentialModel'>;
}>): Readonly<{
  modelSelection: PersonalSessionModelRef | undefined;
  defaultEngine: RoleEngineV1;
}> {
  const agentTargetKey = buildBackendTargetKeyV2(input.backendTarget);
  const applied = input.appliedChildSelection?.status === 'applied' ? input.appliedChildSelection : undefined;
  const modelSelection = applied?.modelSelection ?? (!applied?.teamCredentialModel && applied?.modelId
    ? { agentTargetKey, providerConnectionId: null, modelId: applied.modelId } : undefined);
  return { modelSelection, defaultEngine: { agentTargetKey, ...(modelSelection?.modelId ? { modelId: modelSelection.modelId } : {}) } };
}

function readSavedModel(metadata: Readonly<Record<string, unknown>>, agentTargetKey: string) {
  try {
    return resolveSessionModelSelectionFromMetadata(metadata, agentTargetKey)?.ref ?? null;
  } catch (error) {
    if (error instanceof SessionModelSelectionResolutionError) return undefined;
    throw error;
  }
}

/** Adapts existing host snapshots; policy and role precedence remain Protocol-owned. */
export function resolveCliAgentStartContextV1(input: Readonly<{
  sessionId: string;
  machineId: string | null;
  directory: string | null;
  backendTarget: PersistedBackendTargetRefV2 | null;
  metadata: Readonly<Record<string, unknown>> | null;
  appliedChildSelection?: ExecutionRunAppliedParentSelection;
  directParentCustody?: true;
  retainedCrewRun?: true;
  /** A bound helper uses the calling Session's Agent identity even without installed Account settings. */
  usesBoundHelperAdmission?: true;
  /** Fresh, unrelated child Start consumes caller identity for Role defaults. */
  useCallerAgentForRoles?: true;
  /** Workflow daemon birth only: resolved child engine, never origin readback. */
  workflowStepRoleDefaultEngine?: RoleEngineV1;
  starterDepth: number | undefined;
  turnDepth: number;
  callerPermissionMode: string | null;
  settings: Pick<AccountSettings, 'workDepthLimit' | 'sessionAgentStartAllowListsV1'> | null;
  accountRoleOverrides?: AccountRoleOverridesReadV1;
  roles?: ResolvedRolesSnapshotV1;
  roleSourceInventory?: RoleSourceInventoryV1;
  /** With `roles`: what their list left out. */
  rolesLeftOut?: readonly RoleLeftOutV1[];
  availableAgentTargetKeys?: readonly string[];
  attachedReviewRoleId?: string;
  runCaller?: AgentStartRunCallerBinding | null;
  recordActionStartDiagnostic?: ActionExecutorContext['recordActionStartDiagnostic'];
}>): AgentStartContextV1 | AgentStartContextRefusalV1 {
  const ceiling = input.callerPermissionMode ? parseAgentPermissionIntentV1Alias(input.callerPermissionMode) : null;
  const runCaller = input.runCaller;
  const backgroundRun = runCaller && 'hostSessionId' in runCaller ? runCaller : null;
  const workflowRun = runCaller && 'runId' in runCaller ? runCaller : null;
  const starterDepth = backgroundRun?.callingRunDepth ?? workflowRun?.runDepth ?? input.starterDepth;
  const refuse = (reason: WorkflowTargetUnavailableReasonV1, failureCause?: ActionFailureCauseV1) =>
    actionStartTargetUnavailableV1(input, 'agent_start_context', reason, failureCause);
  if (!input.machineId) return refuse('caller_machine_unavailable');
  if (!input.directory) return refuse('caller_workspace_unavailable');
  if (!input.backendTarget) return refuse('caller_agent_unavailable');
  if (!ceiling) return refuse('caller_permission_unavailable');
  if (starterDepth === undefined || !Number.isSafeInteger(starterDepth) || starterDepth < 0
    || !Number.isSafeInteger(input.turnDepth) || input.turnDepth < 0) return refuse('caller_depth_unavailable');
  if ((backgroundRun && (backgroundRun.hostSessionId !== input.sessionId || !backgroundRun.callingRunId.trim()))
    || (workflowRun && !workflowRun.runId.trim())) return refuse('caller_run_unavailable');
  const sessionRoles = readSessionRolesV1(workflowRun ? {} : input.metadata ?? {}) ?? undefined;
  // Detached steps and a Run's own children have no Session configuration to inherit.
  const metadata = runCaller ? {} : input.metadata ?? {};
  const applied = !workflowRun && input.appliedChildSelection?.status === 'applied' ? input.appliedChildSelection : undefined;
  const teamModel = applied?.teamCredentialModel;
  // The runner reports the Team member that pays for this turn. A plain model on the
  // Agent's applied pool must start its child with the pool selection intact.
  const savedPoolModel = !runCaller && teamModel && Object.values(applied?.connectedServices?.bindingsByServiceId ?? {}).some(binding =>
    binding.source === 'connected' && binding.selection === 'group')
    ? readSavedModel(metadata, teamModel.agentTargetKey) : undefined;
  const inheritsPool = teamModel && (savedPoolModel === null
    || (savedPoolModel !== undefined && !isSessionModelRefSourceBound(savedPoolModel)
      && (savedPoolModel.modelId === teamModel.modelId || isNativeAutomaticModelSelectionInputV1(savedPoolModel))));
  const inheritedTeamModel = inheritsPool ? undefined : teamModel;
  const { modelSelection: model, defaultEngine: engineBaseline } = readCliSessionEngineBaselineV1({ backendTarget: input.backendTarget,
    appliedChildSelection: inheritsPool && applied ? { ...applied, teamCredentialModel: undefined } : applied });
  const defaultEngine = applied || workflowRun || input.useCallerAgentForRoles || input.retainedCrewRun
    ? engineBaseline : input.workflowStepRoleDefaultEngine;
  // Workflow materialization needs the applied source. Generic child configuration
  // leaves custody to the attached launch owner.
  let appliedTeamModelSelection: AgentStartContextV1['baseline']['appliedTeamModelSelection'];
  if (inheritedTeamModel) {
    const { kind: _kind, ...ref } = inheritedTeamModel;
    appliedTeamModelSelection = { v: 2, updatedAt: 0, ref: { source: 'team_resource', ...ref } };
  }
  const mode = readAcpSessionModeIntentFromMetadata(metadata)?.modeId ?? undefined;
  const configKeys = new Set([metadata.sessionConfigOptionOverridesV1, metadata.acpConfigOptionOverridesV1]
    .flatMap((value) => value && typeof value === 'object' && 'overrides' in value && value.overrides && typeof value.overrides === 'object'
      ? Object.keys(value.overrides) : []));
  const configOptions = Object.fromEntries([...configKeys].flatMap((key) => {
    const selection = readAcpConfigOptionIntentFromMetadata(metadata, key);
    return selection ? [[key, { value: selection.value, updatedAtMs: selection.updatedAt }]] : [];
  }));
  const roles: Record<string, ResolvedRolesSnapshotV1[string]> = { ...input.roles };
  if (!input.roles) {
    if (!input.retainedCrewRun && roleSourcesUnavailableV1(input.roleSourceInventory)) return refuse('role_source_incomplete');
    if (input.accountRoleOverrides?.status !== 'ready') return refuse('role_overrides_unavailable');
    const roleInputs = { sessionRoles, roleSourceInventory: input.roleSourceInventory,
      settingsOverrides: input.accountRoleOverrides.overrides,
      defaultEngine,
    };
    if (input.attachedReviewRoleId) {
      const selected = resolveRoleSelectionV1({ ...roleInputs, roleId: input.attachedReviewRoleId,
        availableAgentTargetKeys: input.availableAgentTargetKeys });
      if (selected.ok) roles[selected.selection.roleId] = selected.selection;
      else if (selected.refusal.reason) {
        const parentRefusal = selected.refusal.reason === 'engine_unavailable' && !selected.refusal.agentTargetKey
          && input.appliedChildSelection?.status === 'unavailable' ? input.appliedChildSelection : undefined;
        if (parentRefusal?.reason === 'direct_custody') return agentStartTeamCredentialUnavailableV1(input);
        const failureCause = parentRefusal?.failureCause;
        return refuse(selected.refusal.reason, failureCause);
      }
    } else {
      // Frozen fields are authoritative even without a running native owner.
      // Check completeness before availability filtering can hide an unfrozen
      // Role. Pending metadata or an implicit engine cannot fill that gap.
      if (!defaultEngine && Object.values(resolveRolesSnapshotV1(roleInputs)).some(role => !role.engine)) {
        return refuse('engine_unavailable');
      }
      Object.assign(roles, resolveRolesSnapshotV1({ ...roleInputs,
        availableAgentTargetKeys: input.availableAgentTargetKeys,
      }));
    }
  }
  const configuration: AgentStartContextV1['baseline']['configuration'] = applied ? {
    agentTarget: input.backendTarget, permissionMode: ceiling,
    modelSelection: model && 'source' in model ? createPersonalSessionModelSelection(model, 0) : model,
    agentModeId: mode, configOptions,
    ...(typeof metadata.profileId === 'string' ? { profileId: metadata.profileId } : {}),
    connectedServices: inheritedTeamModel ? undefined : applied.connectedServices,
    capabilitySelection: readSessionCapabilitySelectionFromMetadataV1(metadata),
    ...(metadata.transcriptStorage === 'direct' || metadata.transcriptStorage === 'persisted' ? { transcriptStorage: metadata.transcriptStorage } : {}),
  } : input.retainedCrewRun || input.usesBoundHelperAdmission ? { agentTarget: input.backendTarget } : undefined;
  return {
    caller: workflowRun
      ? { kind: 'originless', runId: workflowRun.runId, runDepth: workflowRun.runDepth,
        ...(workflowRun.runOriginSessionId ? { runOriginSessionId: workflowRun.runOriginSessionId } : {}) }
      : { kind: 'session', sessionId: input.sessionId, starterDepth, turnDepth: input.turnDepth },
    ...(backgroundRun ? { attachedCallerRunId: backgroundRun.callingRunId,
      ...(backgroundRun.limits ? { callerLimits: backgroundRun.limits } : {}) } : {}),
    baseline: { machineId: input.machineId, directory: input.directory,
      ...(input.directParentCustody && !workflowRun ? { directParentCustody: true } : {}),
      ...(appliedTeamModelSelection ? { appliedTeamModelSelection } : {}),
      ...(applied?.reasoningEffort ? { appliedReasoningEffort: applied.reasoningEffort } : {}),
      ...(configuration ? { configuration } : {}) },
    ledSubtreeSessionIds: [], roles, rolesLeftOut: input.rolesLeftOut ?? listRolesLeftOutV1(input.roleSourceInventory), crew: sessionRoles?.crew, callerPermissionCeiling: ceiling,
    availableAgentTargetKeys: input.availableAgentTargetKeys,
    workDepthLimit: input.settings?.workDepthLimit ?? null,
    allowLists: input.settings?.sessionAgentStartAllowListsV1,
  };
}
