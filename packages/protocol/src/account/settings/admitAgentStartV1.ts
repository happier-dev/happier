import { RoleLeftOutV1Schema, type RoleLeftOutV1 } from '../../prompts/roles/roleLeftOutV1.js';
import { resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '../../prompts/roles/roleWorkspaceWritesV1.js';
import { AGENT_START_REFUSAL_CODES_V1 } from './agentStartRefusalCodesV1.js';
import type { AgentStartCallerLimitsV1, AgentStartSessionCallerV1 } from './agentStartSessionCallerV1.js';
export type { AgentStartCallerLimitsV1 } from './agentStartSessionCallerV1.js';
export { AgentStartSessionCallerV1Schema, type AgentStartSessionCallerV1 } from './agentStartSessionCallerV1.js';
export { AGENT_START_REFUSAL_CODES_V1 } from './agentStartRefusalCodesV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '../../backends/targets/backendTargetRefV2.js';
import { assertNonEscalatingPermissionMode } from '../../actions/permissionPrivilege.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import type { ExecutionRunIntent } from '../../execution/runs/runPrimitives.js';
import type { ProviderBoundModelRef } from '../../providers/selection/v1.js';
import { projectSessionModelSelectionV2ToV1 } from '../../providers/selection/projection.js';
import type { SessionModelSelection } from '../../providers/selection/schemas.js';
import type { TeamResourceSessionModelSelectionV2Schema } from '../../providers/selection/schemas.js';
import { readRoleEngineModelRefV1, readRoleEngineSessionModelSelectionV1, readRoleStartKindRefusalV1, roleEngineModelFieldsV1, type RoleEngineV1, type RoleRunsAsV1 } from '../../prompts/roles/roleArtifactV1.js';
import { RoleEngineUnavailableDisplayV1Schema, type ResolvedRolesSnapshotV1, type RoleEngineUnavailableDisplayV1 } from '../../prompts/roles/rolesV1.js';
import type { AgentPermissionIntentV1 } from '../../runtime/permissionIntentV1.js';
import { readSessionStartTargetChoiceV1 } from '../../sessions/creation/resolveSessionStartV1.js';
import type { SessionSpawnNewInputV2 } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { SessionWorkflowWorkCapacitySharesV1Schema, type SessionWorkCapacityAdmissionV1 } from '../../sessions/work/workCapacityV1.js';
import { MachineReachV1Schema, readMachineReachDenialDetailsV1, type MachineReachV1, type SessionAgentSpawnPolicyV1, type SessionAgentStartOverridesV1 } from './sessionAgentSpawnPolicyV1.js';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, type SessionAgentStartAllowListsV1 } from './sessionAgentStartAllowListsV1.js';

/** Private field check; admitAgentStartV1 is the single public admission owner. */
function readSessionAgentStartPolicyDeniedField(
  policy: SessionAgentSpawnPolicyV1,
  overrides: SessionAgentStartOverridesV1,
): string | null {
  if (!policy.allowCustomDirectory && overrides.customDirectory) return 'directory';
  if (!policy.allowBackendTargetOverride && overrides.backendTarget) return 'agentTarget';
  if (!policy.allowModelOverride && overrides.modelSelection) return 'modelSelection';
  if (!policy.allowPermissionModeOverride && overrides.permissionMode) return 'permissionMode';
  if (!policy.allowAgentModeOverride && overrides.agentModeId) return 'agentModeId';
  if (!policy.allowConfigOptionOverrides && overrides.configOptions) return 'configuration.options';
  if (!policy.allowProfileOverride && overrides.profileId) return 'profileId';
  if (!policy.allowEnvironmentVariables && overrides.environmentVariables) return 'environmentVariables';
  if (!policy.allowConnectedServicesOverride && overrides.connectedServices) return 'connectedServices';
  if (!policy.allowMcpSelectionOverride && overrides.capabilitySelection) return 'capabilitySelection';
  if (!policy.allowTranscriptStorageOverride && overrides.transcriptStorage) return 'transcriptStorage';
  if (policy.permissionCeiling !== null && overrides.requiredPermissionMode !== undefined
    && (typeof overrides.requiredPermissionMode !== 'string'
    || !assertNonEscalatingPermissionMode({
      requestedMode: overrides.requiredPermissionMode,
      callerMode: policy.permissionCeiling,
    }).ok)) return 'permissionMode';
  return null;
}

export type Unresolved = Readonly<{ kind: 'unresolved' }>;
export type PermissionModeCeiling = AgentPermissionIntentV1;

type AgentStartConfigurationV1 = Readonly<{
  agentTarget?: PersistedBackendTargetRefV2;
  modelSelection?: ProviderBoundModelRef | SessionModelSelection;
  permissionMode?: AgentPermissionIntentV1;
  agentModeId?: string;
  configOptions?: NonNullable<SessionSpawnNewInputV2['configuration']>['options'];
  profileId?: string;
  /** `null` is a parent known to run without connected accounts; its child inherits that. */
  connectedServices?: SessionSpawnNewInputV2['connectedServices'] | null;
  capabilitySelection?: SessionSpawnNewInputV2['capabilitySelection'];
  transcriptStorage?: SessionSpawnNewInputV2['transcriptStorage'];
}>;

type AgentStartClearFieldV1 = 'modelSelection' | 'agentModeId' | 'configOptions' | 'profileId' | 'connectedServices' | 'capabilitySelection';
export type AgentStartFactsV1 = Readonly<{
  /** New compute is a known cross-Machine placement before enrollment assigns an id. */
  machineId?: string | Unresolved | Readonly<{ kind: 'new_machine' }>;
  /** The target resolves a complete directory choice after admission. */
  directory?: string | Unresolved | Exclude<SessionSpawnNewInputV2['directory'], Readonly<{ kind: 'path' }>>;
  /** Presence of explicit launch overrides; no environment values enter admission facts. */
  hasEnvironmentVariables?: boolean | Unresolved;
  /** A named default chooses a sign-in. Only the launch host needs its concrete binding. */
  connectedServicesDefaultServiceIds?: readonly string[];
}> & { readonly [Key in keyof AgentStartConfigurationV1]?: AgentStartConfigurationV1[Key] | Unresolved
  | (Key extends AgentStartClearFieldV1 ? null : never) };

export type AgentStartBaselineV1 = Readonly<{
  machineId: string;
  directory: string;
  configuration?: AgentStartConfigurationV1;
  /** Applied Team source for Workflow leaves. Attached launches open their own custody. */
  appliedTeamModelSelection?: z.infer<typeof TeamResourceSessionModelSelectionV2Schema>;
  /** The effort the caller's Session was given, as its Agent names the option. A Run on the Session's model takes it. */
  appliedReasoningEffort?: Readonly<{ optionId: string; value: string }>;
  /** The applied reader proved direct custody without disclosing a binding. */
  directParentCustody?: true;
}>;

/** FIN's role materializer is the sole producer of these accepted leaf selections. */
export type MaterializedWorkflowLeafV1 = Readonly<{
  blockId: string;
  sourceKey?: string;
  roleId?: string;
  runsAs: RoleRunsAsV1;
  workspaceWrites: RoleWorkspaceWritesV1;
  actionId?: string;
  facts: AgentStartFactsV1;
}> & (Readonly<{ kind: 'session' | 'detached_run'; engine: RoleEngineV1 }>
  | Readonly<{ kind: 'action'; engine?: RoleEngineV1 }>);

export type AgentStartRequestV1 =
  | Readonly<{ kind: 'spawn_new'; facts: AgentStartFactsV1; targetSessionId?: string; roleId?: string }>
  // A Run with no Agent starts still spends placement, permission and depth
  // authority. It has no child engine or fabricated admission leaf.
  | Readonly<{ kind: 'workflow_run'; targetSessionId?: string; facts: Readonly<{
    machineId: string; directory: string; permissionMode: AgentPermissionIntentV1;
  }> }>
  | Readonly<{ kind: 'execution_run'; facts: AgentStartFactsV1; source: 'execution_run' | 'review' | 'subagents_plan' | 'subagents_delegate' | 'voice_agent'; roleId?: string; backendTargets: readonly PersistedBackendTargetRefV2[]; intent: ExecutionRunIntent }>
  | (Readonly<{ kind: 'workflow_run_leaf'; targetSessionId?: string }> & (
    Readonly<{ leaf: MaterializedWorkflowLeafV1; selection?: undefined }>
    // Host-only Run admission for Action choices bound at invoke time. This
    // stamps the Run, never approves a child; FIN re-admits each concrete start
    // through this arm without `selection`, at the Run's frozen depth.
    | Readonly<{ leaf: Extract<MaterializedWorkflowLeafV1, { kind: 'action' }>; selection: 'deferred' }>
  ))
  | Readonly<{ kind: 'definition_write'; permissionCeiling: AgentPermissionIntentV1; leaves: readonly MaterializedWorkflowLeafV1[] }>
  | Readonly<{ kind: 'trigger_write'; permissionCeiling: AgentPermissionIntentV1; scope: 'session' | 'workflow'; targetSessionId?: string; leaves: readonly MaterializedWorkflowLeafV1[] }>
  // Role writes consume subtree scope only; drives also supply resolved placement.
  | Readonly<{ kind: 'session_target'; targetSessionId: string; targetMachineId?: AgentStartFactsV1['machineId'] }>;

export type AgentStartCallerV1 =
  | AgentStartSessionCallerV1
  | Readonly<{ kind: 'host' }>
  | Readonly<{ kind: 'originless'; runId: string; runDepth: number; runOriginSessionId?: string;
    /** The Sessions this Run works in, filled in when a target is decided. */
    workSessionIds?: readonly string[] }>;

/** Host caller depth projection shared by admission and authenticated Session witnesses. */
export function readAgentStartCallerWorkDepthV1(caller: AgentStartCallerV1): number {
  return caller.kind === 'session' ? Math.max(caller.starterDepth, caller.turnDepth)
    : caller.kind === 'originless' ? caller.runDepth : 0;
}

export type AgentStartContextV1 = Readonly<{
  /** Host-only present-user start; role binding still runs, agent restrictions do not. */
  initiator?: 'user';
  /** Read at the source Session's fresh start admission. */
  botPausedAt?: number | null;
  /** Private settings of the Bot Session directly admitting this start. */
  botSettings?: import('../../teams/leveledSettingChoicesV1.js').LeveledSettingChoicesV1;
  /** Home projection for an early refusal. */
  machineDriveReach?: MachineReachV1;
  /** Original starter Machine when evaluating carried `own_machine` reach across hops. */
  machineDriveReachCallerMachineId?: string;
  caller: AgentStartCallerV1;
  /** Host-proven Run caller inside the admitted Session. */
  attachedCallerRunId?: string;
  callerLimits?: AgentStartCallerLimitsV1;
  baseline: AgentStartBaselineV1;
  ledSubtreeSessionIds: readonly string[];
  /** Host-only: reads the Sessions this Run works in from its own finished steps. Without it there are none. */
  readRunWorkSessionIds?: () => Promise<readonly string[]>;
  workDepthLimit: number | null;
  /** Free places computed by the runtime admitting this start. Omitted for unlimited work. */
  workCapacityV1?: Readonly<SessionWorkCapacityAdmissionV1>;
  /** Current branch roster supplied by the same Session metadata read as its baseline. */
  crew?: import('../../prompts/roles/sessionRolesSnapshot.js').SessionCrewRosterV1;
  /** The started Crew row names no Agent, so it runs like the calling Session: on its model and accounts. */
  crewRowTakesSessionAgent?: true;
  roles: ResolvedRolesSnapshotV1;
  /** Roles that aren't in `roles` although the person has them, with the reason a refusal gives. */
  rolesLeftOut?: readonly RoleLeftOutV1[];
  /** Enabled Agent targets from the admitting Machine's host snapshot. */
  availableAgentTargetKeys?: readonly string[];
  callerPermissionCeiling: PermissionModeCeiling;
  allowLists?: SessionAgentStartAllowListsV1;
}>;

export type StampedStartV1 = Readonly<{
  workDepth: number;
  workCapacityShareV1?: number;
  engine?: RoleEngineV1;
  intent?: ExecutionRunIntent;
  profileId?: string;
  roleId?: string;
  workspaceWrites?: RoleWorkspaceWritesV1;
  machineDriveReach?: MachineReachV1;
  machineDriveReachCallerMachineId?: string;
  /** The caller's own limits, for a Workflow Run to keep. */
  callerLimits?: AgentStartCallerLimitsV1;
}>;
export type AgentStartRefusalV1 = Readonly<{
  code: (typeof AGENT_START_REFUSAL_CODES_V1)[number];
  reason?: 'selection_unavailable' | 'profile_unavailable' | 'engine_unavailable'
    | 'agent_start_context_unavailable' | 'spawn_policy_invalid' | 'caller_permission_unavailable';
  machineId?: string;
  field?: string;
  roleId?: string;
  agentTargetKey?: string;
  blockId?: string;
  roleLeftOut?: RoleLeftOutV1;
  cause?: AgentStartRefusalV1;
  rule?: MachineReachV1;
  workflowShares?: SessionWorkCapacityAdmissionV1['workflowShares'];
} & RoleEngineUnavailableDisplayV1>;
export const AgentStartRefusalV1Schema: z.ZodMiniType<AgentStartRefusalV1> = lazyZodSchema(() => z.strictObject({
  code: z.enum(AGENT_START_REFUSAL_CODES_V1),
  reason: z.optional(z.enum(['selection_unavailable', 'profile_unavailable', 'engine_unavailable',
    'agent_start_context_unavailable', 'spawn_policy_invalid', 'caller_permission_unavailable'])),
  machineId: z.optional(z.string()),
  field: z.optional(z.string().check(z.minLength(1))),
  roleId: z.optional(z.string().check(z.minLength(1))),
  ...RoleEngineUnavailableDisplayV1Schema.shape,
  agentTargetKey: z.optional(z.string().check(z.minLength(1))),
  blockId: z.optional(z.string().check(z.minLength(1))),
  roleLeftOut: z.optional(RoleLeftOutV1Schema),
  cause: z.optional(z.lazy(() => AgentStartRefusalV1Schema)),
  rule: z.optional(MachineReachV1Schema),
  workflowShares: z.optional(SessionWorkflowWorkCapacitySharesV1Schema),
}));
export type AgentStartAdmissionV1 = Readonly<{ ok: true; stamped: StampedStartV1 }> | Readonly<{ ok: false; refusal: AgentStartRefusalV1 }>;

function isUnresolved(value: unknown): value is Unresolved {
  return value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'unresolved';
}

function modelRef(value: AgentStartFactsV1['modelSelection']) {
  if (!value || isUnresolved(value) || !('ref' in value)) return value;
  return value.v === 1 ? value.ref : projectSessionModelSelectionV2ToV1(value)?.ref ?? value.ref;
}

function differs(value: unknown, baseline: unknown): boolean {
  return value !== undefined && (isUnresolved(value) || !sameStrictJsonValue(value, baseline));
}

function deriveOverrides(facts: AgentStartFactsV1, baseline: AgentStartBaselineV1,
    appliedModelSelection = baseline.configuration?.modelSelection): SessionAgentStartOverridesV1 {
  const configuration = baseline.configuration;
  return {
    customDirectory: differs(facts.directory, baseline.directory),
    backendTarget: facts.agentTarget !== undefined && (isUnresolved(facts.agentTarget)
      || !configuration?.agentTarget
      || buildBackendTargetKeyV2(facts.agentTarget) !== buildBackendTargetKeyV2(configuration.agentTarget)),
    modelSelection: differs(modelRef(facts.modelSelection), modelRef(appliedModelSelection)),
    permissionMode: differs(facts.permissionMode, configuration?.permissionMode),
    agentModeId: differs(facts.agentModeId, configuration?.agentModeId),
    configOptions: differs(facts.configOptions, configuration?.configOptions),
    profileId: differs(facts.profileId, configuration?.profileId),
    environmentVariables: facts.hasEnvironmentVariables === true || isUnresolved(facts.hasEnvironmentVariables),
    connectedServices: (facts.connectedServicesDefaultServiceIds?.length ?? 0) > 0
      || differs(facts.connectedServices, configuration?.connectedServices),
    capabilitySelection: differs(facts.capabilitySelection, configuration?.capabilitySelection),
    transcriptStorage: differs(facts.transcriptStorage, configuration?.transcriptStorage),
    requiredPermissionMode: facts.permissionMode ?? configuration?.permissionMode,
  };
}

/** Early refusal from Home's Machine reach projection. */
export function readAgentMachineReachRefusalV1(
  targetMachineId: AgentStartFactsV1['machineId'],
  context: Pick<AgentStartContextV1, 'baseline' | 'initiator' | 'machineDriveReach' | 'machineDriveReachCallerMachineId'>,
): AgentStartRefusalV1 | null {
  const rule = context.machineDriveReach;
  if (context.initiator === 'user' || !rule || rule.kind === 'any') return null;
  if (isUnresolved(targetMachineId)) return { code: 'target_unavailable', reason: 'selection_unavailable' };
  const callerMachineId = context.machineDriveReachCallerMachineId ?? context.baseline.machineId;
  const machineId = typeof targetMachineId === 'string' ? targetMachineId : targetMachineId === undefined ? context.baseline.machineId : null;
  return readMachineReachDenialDetailsV1(rule, callerMachineId, machineId)
    ? { code: 'machine_reach_denied', ...(machineId === null ? {} : { machineId }), rule }
    : null;
}

export function admitAgentStartV1(
  policy: SessionAgentSpawnPolicyV1,
  request: AgentStartRequestV1,
  context: AgentStartContextV1,
): AgentStartAdmissionV1 {
  const allowLists = context.allowLists ?? DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1;
  const workDepth = context.initiator === 'user' ? 0 : readAgentStartCallerWorkDepthV1(context.caller) + 1;
  const limits = context.callerLimits;
  const stampedLimits = limits?.workspaceWrites || limits?.onlyTools ? { callerLimits: limits } : {};
  const stampedReach = context.initiator !== 'user' && context.machineDriveReach && context.machineDriveReach.kind !== 'any'
    ? {
        machineDriveReach: context.machineDriveReach,
        ...(context.machineDriveReach.kind === 'own_machine'
          ? { machineDriveReachCallerMachineId: context.machineDriveReachCallerMachineId ?? context.baseline.machineId }
          : {}),
      }
    : {};
  const refuse = (refusal: AgentStartRefusalV1): AgentStartAdmissionV1 => ({ ok: false, refusal });
  if (context.initiator !== 'user' && context.caller.kind === 'session' && context.botPausedAt != null
    && (request.kind === 'spawn_new' || request.kind === 'execution_run' || request.kind === 'workflow_run')) {
    return refuse({ code: 'bot_paused' });
  }
  const targetSessionId = 'targetSessionId' in request ? request.targetSessionId : undefined;
  if (targetSessionId !== undefined && context.initiator !== 'user') {
    const ownSessionId = context.caller.kind === 'session' ? context.caller.sessionId
      : context.caller.kind === 'originless' ? context.caller.runOriginSessionId : undefined;
    const runWorksThere = context.caller.kind === 'originless' && context.caller.workSessionIds?.includes(targetSessionId);
    if (!runWorksThere && (!ownSessionId || (targetSessionId !== ownSessionId && !context.ledSubtreeSessionIds.includes(targetSessionId)))) {
      return refuse({ code: 'subtree_denied' });
    }
  }
  if (request.kind === 'session_target') {
    const reachRefusal = request.targetMachineId === undefined ? null
      : readAgentMachineReachRefusalV1(request.targetMachineId, context);
    return reachRefusal ? refuse(reachRefusal) : { ok: true, stamped: { workDepth, ...stampedReach } };
  }

  // An originless Run has no Session configuration to inherit or compare against.
  const baseline: AgentStartBaselineV1 = context.caller.kind === 'session'
    ? context.baseline
    : { machineId: context.baseline.machineId, directory: context.baseline.directory };

  const checkSelection = (
    facts: AgentStartFactsV1,
    roleId: string | undefined,
    directKind: 'spawn_new' | 'execution_run' | undefined,
    targets: readonly PersistedBackendTargetRefV2[],
    materialized?: MaterializedWorkflowLeafV1,
    requestedIntent?: ExecutionRunIntent,
    deferredSelection = false,
    requiresAgentSelection = true,
  ): AgentStartAdmissionV1 => {
    const reachRefusal = (!requiresAgentSelection && request.kind !== 'workflow_run')
      || deferredSelection && isUnresolved(facts.machineId)
      ? null : readAgentMachineReachRefusalV1(facts.machineId, context);
    if (reachRefusal) return refuse(reachRefusal);
    const role = roleId === undefined ? undefined : context.roles[roleId];
    if (roleId !== undefined && (!role || !role.enabled)) {
      const roleLeftOut = role ? undefined : context.rolesLeftOut?.find(entry => entry.roleId === roleId);
      return refuse({ code: 'role_target_unavailable', roleId, ...(roleLeftOut ? { roleLeftOut } : {}) });
    }
    const requiredIntent = request.kind === 'execution_run' && request.source === 'review' ? request.intent : undefined;
    const kindRefusal = role && directKind
      ? readRoleStartKindRefusalV1(role, directKind === 'spawn_new' ? 'session' : 'background_run', requiredIntent) : undefined;
    if (kindRefusal) return refuse(kindRefusal);
    let engine = materialized?.engine;
    let effectiveFacts = facts;
    let effectiveTargets = targets;
    if (directKind) {
      const target = readSessionStartTargetChoiceV1<PersistedBackendTargetRefV2 | string | Unresolved>({
        composer: facts.agentTarget ?? targets[0], role: role?.engine?.agentTargetKey, parent: baseline.configuration?.agentTarget,
      });
      if (target) {
        const selected = typeof target.value === 'string'
          ? (() => { try { return parseBackendTargetKeyV2(target.value); } catch { return null; } })()
          : target.value;
        if (!selected) return refuse({ code: 'target_unavailable', reason: 'engine_unavailable', roleId });
        const roleEngine = role?.engine;
        engine = roleEngine && !isUnresolved(selected) && buildBackendTargetKeyV2(selected) === roleEngine.agentTargetKey
          ? roleEngine : undefined;
        effectiveFacts = { ...facts, agentTarget: selected,
          ...(engine && facts.modelSelection === undefined
            ? { modelSelection: readRoleEngineSessionModelSelectionV1(engine, baseline.configuration?.modelSelection) } : {}),
          ...(engine?.effort && facts.configOptions === undefined ? { configOptions: {
            reasoning_effort: { value: engine.effort, updatedAtMs: baseline.configuration?.configOptions?.reasoning_effort?.updatedAtMs ?? 0 },
          } } : {}),
        };
      }
    } else if (engine) {
      let materializedTarget: PersistedBackendTargetRefV2;
      try { materializedTarget = parseBackendTargetKeyV2(engine.agentTargetKey); }
      catch { return refuse({ code: 'target_unavailable', reason: 'engine_unavailable', roleId }); }
      // FIN supplies accepted facts for the Workflow leaf.
      effectiveFacts = { ...facts, agentTarget: facts.agentTarget ?? materializedTarget,
        ...(facts.modelSelection === undefined && engine.modelId ? { modelSelection: readRoleEngineModelRefV1(engine) } : {}),
      };
      effectiveTargets = [materializedTarget];
    }

    const permissionMode = effectiveFacts.permissionMode ?? baseline.configuration?.permissionMode ?? context.callerPermissionCeiling;
    // Unknown choices are checked when bound. Every known choice still passes
    // the same policy owner now; ordinary starts and authoring remain closed.
    const knownFacts: AgentStartFactsV1 = deferredSelection
      ? Object.fromEntries(Object.entries(effectiveFacts).filter(([, value]) => !isUnresolved(value)))
      : effectiveFacts;
    const overrides = deriveOverrides(knownFacts, baseline,
      request.kind === 'workflow_run_leaf' ? baseline.appliedTeamModelSelection : undefined);
    const deniedField = readSessionAgentStartPolicyDeniedField(policy, {
      ...overrides,
      requiredPermissionMode: deferredSelection && isUnresolved(permissionMode) ? undefined : permissionMode,
      backendTarget: overrides.backendTarget || effectiveTargets.some((target) => differs(
        buildBackendTargetKeyV2(target),
        baseline.configuration?.agentTarget ? buildBackendTargetKeyV2(baseline.configuration.agentTarget) : undefined,
      )),
    });
    if (context.initiator !== 'user' && deniedField) return refuse({ code: 'policy_denied_field', field: deniedField });
    if (context.initiator !== 'user' && roleId !== undefined && allowLists.allowedRoleIds !== null && !allowLists.allowedRoleIds.includes(roleId)) {
      return refuse({ code: 'policy_denied_field', field: 'roleId' });
    }
    const effectiveTarget = effectiveFacts.agentTarget ?? baseline.configuration?.agentTarget;
    if (!deferredSelection && (Object.values(effectiveFacts).some(isUnresolved)
      || requiresAgentSelection && (!effectiveTarget || isUnresolved(effectiveTarget)))) {
      return refuse({ code: 'target_unavailable', reason: 'selection_unavailable' });
    }
    const allowedAgentTargetKeys = allowLists.allowedAgentTargetKeys;
    const knownTargets = effectiveTarget && !isUnresolved(effectiveTarget) ? [effectiveTarget, ...effectiveTargets] : effectiveTargets;
    if (requiresAgentSelection && context.initiator !== 'user' && allowedAgentTargetKeys !== null && knownTargets
      .some((target) => !allowedAgentTargetKeys.includes(buildBackendTargetKeyV2(target)))) {
      return refuse({ code: 'policy_denied_field', field: 'agentTarget' });
    }
    if (isUnresolved(permissionMode) ? !deferredSelection
      : context.initiator !== 'user' && !assertNonEscalatingPermissionMode({ requestedMode: permissionMode, callerMode: context.callerPermissionCeiling }).ok) {
      return refuse({ code: 'permission_exceeds_ceiling' });
    }
    if (deferredSelection || !requiresAgentSelection) return { ok: true, stamped: { workDepth, ...stampedReach, ...stampedLimits } };
    if (!effectiveTarget || isUnresolved(effectiveTarget)) return refuse({ code: 'target_unavailable', reason: 'selection_unavailable' });
    const agentTargetKey = buildBackendTargetKeyV2(effectiveTarget);
    const parentModel = modelRef(baseline.configuration?.modelSelection);
    const selection = effectiveFacts.modelSelection === undefined
      ? parentModel && !isUnresolved(parentModel) && parentModel.agentTargetKey === agentTargetKey ? parentModel : undefined
      : modelRef(effectiveFacts.modelSelection);
    const stampedEngine: RoleEngineV1 = materialized?.engine ?? {
      agentTargetKey,
      ...roleEngineModelFieldsV1(isUnresolved(selection) ? undefined : selection),
      ...(engine?.effort ? { effort: engine.effort } : {}),
    };
    const runsAs = materialized?.runsAs ?? role?.runsAs;
    const intent = runsAs?.kind === 'background_run' ? runsAs.intent : requestedIntent;
    const profileId = directKind && roleId === undefined && effectiveFacts.profileId === undefined
      ? baseline.configuration?.profileId
      : effectiveFacts.profileId;
    const workspaceWrites = resolveWorkspaceWritesV1(context.callerLimits?.workspaceWrites, materialized?.workspaceWrites, role?.workspaceWrites);
    return { ok: true, stamped: {
      workDepth, ...stampedReach, ...stampedLimits, engine: stampedEngine,
      ...(workspaceWrites !== undefined ? { workspaceWrites } : {}),
      ...(intent ? { intent } : {}),
      ...(typeof profileId === 'string' ? { profileId } : {}),
      ...(roleId ? { roleId } : {}),
    } };
  };

  if (request.kind === 'definition_write' || request.kind === 'trigger_write') {
    if (request.kind === 'trigger_write' && context.workDepthLimit !== null && workDepth > context.workDepthLimit) return refuse({ code: 'work_depth_exceeded' });
    const ceiling = checkSelection({ permissionMode: request.permissionCeiling }, undefined, undefined, [], undefined, undefined, false, false);
    if (!ceiling.ok) return refuse({ code: 'definition_exceeds_authority', cause: ceiling.refusal });
    for (const leaf of request.leaves) {
      const admission = checkSelection(leaf.facts, leaf.roleId, undefined, [], leaf);
      if (!admission.ok) return refuse({ code: 'definition_exceeds_authority', blockId: leaf.blockId, cause: admission.refusal });
    }
    return { ok: true, stamped: { workDepth, ...stampedReach } };
  }
  const admission = request.kind === 'workflow_run'
    ? checkSelection(request.facts, undefined, undefined, [], undefined, undefined, false, false)
    : request.kind === 'workflow_run_leaf'
    ? checkSelection(request.leaf.facts, request.leaf.roleId, undefined, [], request.leaf, undefined, request.selection === 'deferred')
    : checkSelection(request.facts, request.roleId, request.kind, request.kind === 'execution_run' ? request.backendTargets : [], undefined, request.kind === 'execution_run' ? request.intent : undefined);
  if (!admission.ok) return admission;
  // A direct Workflow creates a Run before its leaf; an originless caller is
  // already that frozen Run. Keep the Run stamp distinct from leaf admission.
  const startedWorkDepth = request.kind === 'workflow_run_leaf' && request.selection !== 'deferred' && context.caller.kind === 'session'
    ? workDepth + 1 : workDepth;
  if (context.initiator === 'user') return admission;
  if (context.workDepthLimit !== null && startedWorkDepth > context.workDepthLimit) return refuse({ code: 'work_depth_exceeded' });
  const capacity = context.workCapacityV1;
  if (!capacity || request.kind === 'workflow_run_leaf' && request.selection === 'deferred') return admission;
  const share = request.kind === 'workflow_run' ? capacity.requestedPlaces ?? 1 : 1;
  if (capacity.freePlaces < share) {
    return refuse({ code: 'work_capacity_exhausted',
      ...(capacity.workflowShares ? { workflowShares: capacity.workflowShares } : {}) });
  }
  return { ok: true, stamped: { ...admission.stamped, workCapacityShareV1: share } };
}
