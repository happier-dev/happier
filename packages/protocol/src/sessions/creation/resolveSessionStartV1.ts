import { readSessionApprovalInvolvementV1 } from '../../actions/approvalProfiles.js';
import type { AccountSettings } from '../../account/settings/accountSettings.js';
import { resolveWorkspaceWritesV1 } from '../../prompts/roles/roleWorkspaceWritesV1.js';
import type { ProjectSessionDefaultsV1 } from '../../projects/projectSessionDefaultsV1.js';
import { BackendTargetKeyV2Schema, buildBackendTargetKeyV2, parseBackendTargetKeyV2, type BackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { DEFAULT_AGENT_ID } from '../../agents/defaultAgent.js';
import { normalizeBundledAgentRoutingIdV1, resolveBundledAgentRoutingIdForContributionIdentityV1 } from '../../plugins/contributionIdentity.js';
import type { CodingPromptBehaviorOverridesV1 } from '../../prompts/codingPromptBehaviorV1.js';
import type { AdmittedPresetSecretBindingsV1 } from '../../profiles/secretReferenceOverlayV1.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import type { SessionInitialTriggerV1 } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import type { ResolvedRoleV1 } from '../../prompts/roles/rolesV1.js';
import type { RoleSelectionRefusalV1 } from '../../prompts/roles/resolveRoleSelectionV1.js';
import { readRoleEngineSessionModelSelectionV1 } from '../../prompts/roles/roleArtifactV1.js';
import { qualifiedPurposeKey } from '../../connect/connectedAccountPurposeBindings.js';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '../../providers/catalog/reasoningEffort.js';
import type { SessionModelSelection } from '../../providers/selection/schemas.js';
import { mergeSessionCapabilitySelectionsV1, type SessionCapabilitySelectionV1 } from '../../reach/sessionCapabilitySelectionV1.js';
import { resolvePermissionPrivilegeOrdinal } from '../../actions/permissionPrivilege.js';
import { parseAgentPermissionIntentV1Alias, type AgentPermissionIntentV1 } from '../../runtime/permissionIntentV1.js';
import type { AgentSessionConfigurationSnapshotV1 } from '../../runtime/agentSessionConfigurationV1.js';
import { isManagedSessionStartChoiceSourceV1, prepareTargetKeyedManagedSessionDefaults, type LeveledSettingNearerLayerV1, type ManagedDefaultDecision, type ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';
import { USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID, type LeveledSettingChoicesV1 } from '../../teams/leveledSettingsV1.js';
import type { ManagedConnectedServiceDefaultV1, ManagedSessionPlacementV1 } from '../../teams/managedSessionDefaultsV1.js';
import type { ProjectSessionDefaultsContextSelectionV1 } from '../../projects/projectSessionDefaultsSelectionV1.js';
import type { SecretReferenceOverlayV1 } from '../../profiles/secretReferenceOverlayV1.js';
import { readLaunchProfileRevisionV1 } from '../../profiles/launchProfileRevisionV1.js';
import { isLaunchProfileV2, type AiLaunchProfile } from '../../profiles/read.js';
import { getProfileDefaultBackendTarget, isProfileCompatibleWithBackendTarget, type ProfileCompatibilitySummary } from '../../profiles/profileCompatibility.js';
import { resolveLaunchProfilePlacementDirectoryIntentV1, type LaunchProfileCheckoutPreferenceV1 } from '../../profiles/launchPreferencesV1.js';
import type { TranscriptToolCalls } from '../metadata/transcriptToolCalls.js';
import { resolveSessionSetupConnectedServicesV1, type SessionStartConnectedServiceFactsV1, type SessionStartConnectedServiceOverridesV1, type SessionStartConnectedAccountLayersV1 } from './sessionStartConnectedServicesV1.js';
import type { SessionSetupBodyV1, SessionPresetStartsAsV1Schema } from './sessionSetupBodyV1.js';
import type { SessionDirectoryIntentV1 } from './sessionDirectoryIntentV1.js';
import type { SessionPlacementSelectionV1, SessionSpawnPresetPlacementV1 } from './sessionPlacementSelectionV1.js';
import type { SessionExecutionTargetV1 } from './sessionExecutionTargetV1.js';
import type { SessionStartComposerSourcesV1, SessionStartProvenanceV1 } from './sessionStartProvenanceV1.js';
import type { z } from '../../zodRuntimePolicy.js';
import type { InternalTaskReadOutput, InternalTaskStartAdmissionV1 } from '../../actions/internalTaskActions.js';

/** Computed by the caller's Agent catalog. key includes a configured definition when present. */
export type SessionStartRoutingV1 = Readonly<{
  target: AgentExecutionTargetV1;
  key: BackendTargetKeyV2;
  routingId?: string;
}>;

type Setup = Readonly<Omit<SessionSetupBodyV1, 'defaultPermissionModeByTargetKey' | 'defaultPersistenceModeByTargetKey'>
  & Partial<Pick<SessionSetupBodyV1, 'defaultPermissionModeByTargetKey' | 'defaultPersistenceModeByTargetKey'>>>;

/** What a Crew row's Setup brings: a Custom agent's choices, or all the launch choices its Preset holds. */
export type SessionStartRowV1 = Setup
  & Partial<Pick<AiLaunchProfile, 'id' | 'updatedAt' | 'profileRecordRevision' | 'revision'>> & Readonly<{
  automations?: readonly SessionInitialTriggerV1[];
  codingPromptBehaviorOverrides?: CodingPromptBehaviorOverridesV1;
  toolCalls?: TranscriptToolCalls;
  checkout?: LaunchProfileCheckoutPreferenceV1;
}>;

type SessionStartPresetV1 = SessionStartRowV1 & ProfileCompatibilitySummary & Readonly<{
  id: string;
  legacyPermissionMode?: AgentPermissionIntentV1;
  retainedAttachmentsPending?: true;
  startsAs?: z.infer<typeof SessionPresetStartsAsV1Schema>;
}>;

/** Launch choices from an opened Preset, including privately converted released rows. */
export function projectSessionStartPresetV1(profile: AiLaunchProfile): SessionStartPresetV1 {
  const retainedAttachmentsPending = profile.promptStack?.length || profile.skillSeeds?.length
    ? true as const : undefined;
  if (isLaunchProfileV2(profile)) return { ...profile, retainedAttachmentsPending };
  const target = getProfileDefaultBackendTarget(profile);
  return {
    id: profile.id,
    updatedAt: profile.updatedAt,
    profileRecordRevision: profile.profileRecordRevision,
    revision: profile.revision,
    retainedAttachmentsPending,
    isBuiltIn: profile.isBuiltIn,
    compatibilityByTargetKey: profile.compatibilityByTargetKey,
    compatibility: profile.compatibility,
    preferredAgentTargetKey: target ? buildBackendTargetKeyV2(target) : undefined,
    defaultPermissionModeByTargetKey: profile.defaultPermissionModeByTargetKey,
    defaultPersistenceModeByTargetKey: profile.defaultPersistenceModeByTargetKey,
    legacyPermissionMode: profile.defaultPermissionMode === undefined ? undefined
      : parseAgentPermissionIntentV1Alias(profile.defaultPermissionMode) ?? undefined,
    placement: profile.placement,
    checkout: profile.checkout,
    startsAs: profile.startsAs,
    capabilitySelection: profile.capabilitySelection,
    codingPromptBehaviorOverrides: profile.codingPromptBehaviorOverrides,
  };
}

/** The Agents that can keep a new Session's messages off the Home. One joins when it passes `sessionKeptOutsideHome.slow.e2e`. */
const AGENTS_WITH_DIRECT_SESSIONS: ReadonlySet<string> = new Set(['claude', 'codex', 'opencode']);

/** Whether a new Session of this Agent can be Direct. Conversations opened from outside are not new Sessions. */
export function canStartDirectSessionV1(agentId: string | null | undefined): boolean {
  return agentId != null && AGENTS_WITH_DIRECT_SESSIONS.has(normalizeBundledAgentRoutingIdV1(agentId));
}

/** Whether a start that names no storage itself is Direct, because its Preset or Crew row saved that for this Agent. */
export function startsDirectBySavedChoiceV1(
  admitted: Pick<AdmittedPresetSecretBindingsV1, 'directTargets'> | undefined, agentId: string | null | undefined,
): boolean {
  return agentId != null && canStartDirectSessionV1(agentId) && admitted?.directTargets?.some(key => {
    const target = parseBackendTargetKeyV2(key);
    return target.kind === 'agent' && resolveBundledAgentRoutingIdForContributionIdentityV1(target.identity) === normalizeBundledAgentRoutingIdV1(agentId);
  }) === true;
}

/** What a saved storage choice starts as with this Agent. The saved choice itself stays as it is. */
export function resolveNewSessionTranscriptStorageV1<Storage extends string | null | undefined>(
  saved: Storage, target: AgentExecutionTargetV1 | null | undefined,
): Storage | 'persisted' {
  return saved === 'direct' && !canStartDirectSessionV1(resolveBundledAgentRoutingIdForContributionIdentityV1(target?.identity))
    ? 'persisted' : saved;
}

type StartChoicesV1 = Readonly<{
  target?: SessionStartRoutingV1;
  modelSelection?: SessionModelSelection | null;
  configuration?: AgentSessionConfigurationSnapshotV1 | null;
  permissionMode?: AgentPermissionIntentV1;
  approvalProfileId?: string | null;
  capabilitySelection?: SessionCapabilitySelectionV1 | null;
  transcriptStorage?: 'persisted' | 'direct';
  executionTarget?: SessionExecutionTargetV1;
  directory?: SessionDirectoryIntentV1;
  checkout?: LaunchProfileCheckoutPreferenceV1;
  placement?: ManagedSessionPlacementV1 | SessionSpawnPresetPlacementV1 | Extract<SessionPlacementSelectionV1, { kind: 'in_place' }>;
  connectedServices?: readonly ManagedConnectedServiceDefaultV1[];
  settings?: LeveledSettingChoicesV1;
}>;

type StartSelectionSourceV1 = 'composer' | 'preset' | 'row' | 'role' | 'parent' | 'project' | 'account';
export type StartSelectionV1<Value> = Readonly<{ value: Value; source: StartSelectionSourceV1 }>;
function choice<Value>(...layers: readonly (readonly [StartSelectionSourceV1, Value | undefined])[]): StartSelectionV1<Value> | undefined {
  for (const [source, value] of layers) if (value !== undefined) return { value, source };
  return undefined;
}

/** Target precedence is shared by full selection and callers admitting only an Agent target. */
export function readSessionStartTargetChoiceV1<Target>(layers: Readonly<{
  composer?: Target; preset?: Target; row?: Target; role?: Target; parent?: Target;
}>): StartSelectionV1<Target> | undefined {
  return choice(['composer', layers.composer], ['preset', layers.preset], ['row', layers.row],
    ['role', layers.role], ['parent', layers.parent]);
}

function permissionIntent(value: string | undefined): AgentPermissionIntentV1 | undefined {
  return parseAgentPermissionIntentV1Alias(value ?? '') ?? undefined;
}

/** Select the authored permission intent before the managed owner applies locks and defaults. */
export function readSessionStartPermissionChoiceV1(layers: Readonly<{
  composer?: string; preset?: string; row?: string; parent?: string;
}>): StartSelectionV1<AgentPermissionIntentV1> | undefined {
  return choice(['composer', permissionIntent(layers.composer)], ['preset', permissionIntent(layers.preset)],
    ['row', permissionIntent(layers.row)], ['parent', permissionIntent(layers.parent)]);
}

export function readProjectLocalCheckoutChoiceV1(
  saved: ProjectSessionDefaultsV1['preferredLocalCheckout'],
): 'create_worktree' | 'reuse_workspace' | undefined {
  return saved === 'own_worktree' ? 'create_worktree' : saved === 'same_folder' ? 'reuse_workspace' : undefined;
}

export function readAccountLocalCheckoutChoiceV1(
  saved: AccountSettings['newSessionDefaultCheckoutModeV1'] | undefined,
): 'create_worktree' | undefined {
  return saved === 'git_worktree' ? 'create_worktree' : undefined;
}

export const UNATTENDED_FIX_DEFAULT_CHECKOUT_V1 = 'create_worktree' as const;

/** Whether a new Session works in the folder itself or in a new worktree of it. */
export function readSessionStartCheckoutChoiceV1<Value extends LaunchProfileCheckoutPreferenceV1 | null>(layers: Readonly<Partial<Record<
  'composer' | 'preset' | 'row' | 'project' | 'account', Value>>>,
): StartSelectionV1<Value> | undefined {
  return choice(['composer', layers.composer], ['preset', layers.preset], ['row', layers.row],
    ['project', layers.project], ['account', layers.account]);
}

function fixedPlacement(setup: Setup | undefined): ManagedSessionPlacementV1 | undefined {
  const placement = setup?.placement;
  return placement && typeof placement !== 'string' && 'fixed' in placement
    ? { kind: 'machine', target: placement.fixed }
    : undefined;
}

export type ResolveSessionStartV1Input = Readonly<{
  composer: StartChoicesV1;
  composerSources?: SessionStartComposerSourcesV1;
  initialTriggers?: readonly SessionInitialTriggerV1[];
  suppressInheritedAutomations?: boolean;
  preset?: SessionStartPresetV1;
  presetSource?: 'project' | 'personal-project';
  row?: SessionStartRowV1;
  role?: Readonly<{ ok: true; selection: ResolvedRoleV1; settings?: LeveledSettingChoicesV1 }> | Readonly<{ ok: false; refusal: RoleSelectionRefusalV1 }>;
  /** The existing inheritance owner supplies only the facets this start is entitled to inherit. */
  parent?: StartChoicesV1 & { approvalProfileTeamOrGroupDerived?: boolean; permissionCeiling?: AgentPermissionIntentV1 };
  managed: ManagedSessionDefaultsContext;
  /** Choices authored for the work, such as a Workflow step and its enclosing Workflow. */
  nearerSettings?: readonly LeveledSettingNearerLayerV1[];
  account: StartChoicesV1;
  projectContext?: ProjectSessionDefaultsContextSelectionV1;
  fixCheckout?: 'unattended' | 'pressed';
  secretReferences?: SecretReferenceOverlayV1;
  /** Includes all declared targets; absent entries are unavailable to this requester. */
  routingFor(targetKey: string): SessionStartRoutingV1 | undefined;
  /** Placement hosts can declare a target before its receiving catalog opens. */
  deferredRouting?: boolean;
  setupConnectedAccounts?: SessionStartConnectedAccountLayersV1;
  connectedServiceOverrides?: SessionStartConnectedServiceOverridesV1;
}>;

type TaskStartRefusalV1 = Exclude<InternalTaskReadOutput, { status: 'applied' | 'plan_applied' }>;
type TaskStartResultV1 = { status: 'applied'; start?: InternalTaskStartAdmissionV1 } | TaskStartRefusalV1;
type CheckoutWithBaseV1 = { baseRef: string | null; branchMode?: 'new' | 'existing'; required?: true };

type TaskStartSelectionV1<Checkout extends CheckoutWithBaseV1> = {
  ok: true;
  checkoutCreation: Omit<Checkout, keyof CheckoutWithBaseV1> & CheckoutWithBaseV1;
  base: InternalTaskStartAdmissionV1['base'];
  admission: InternalTaskStartAdmissionV1;
  provenance: Pick<SessionStartProvenanceV1, 'base'>;
} | { ok: false; refusal: TaskStartRefusalV1 };

/** The host supplies the owner-admitted Task result before resolving any placement. */
export function prepareSessionStartV1<Checkout extends CheckoutWithBaseV1>(input: {
  taskStart: TaskStartResultV1; checkoutCreation: Checkout; projectBaseRef?: string | null;
}): TaskStartSelectionV1<Checkout>;
export function prepareSessionStartV1(input: ResolveSessionStartV1Input): ReturnType<typeof prepareSessionStartSettingsV1>;
export function prepareSessionStartV1<Checkout extends CheckoutWithBaseV1>(input: ResolveSessionStartV1Input | {
  taskStart: TaskStartResultV1; checkoutCreation: Checkout; projectBaseRef?: string | null;
}) {
  if (!('taskStart' in input)) return prepareSessionStartSettingsV1(input);
  const { taskStart, checkoutCreation } = input;
  if (taskStart.status !== 'applied') return { ok: false as const, refusal: taskStart };
  if (!taskStart.start) return { ok: false as const, refusal: { status: 'unavailable' as const } };
  const admission = taskStart.start;
  const base = admission.base;
  return { ok: true as const, admission, base,
    checkoutCreation: base ? {
      ...checkoutCreation, baseRef: 'ref' in base ? base.ref : input.projectBaseRef ?? null,
      branchMode: 'new' as const, required: true as const,
    } : checkoutCreation,
    provenance: base ? { base: base.source } : {} };
}

/** The host binds the chosen placement before supplying Machine-specific catalog facts. */
function prepareSessionStartSettingsV1(input: ResolveSessionStartV1Input) {
  const { composer, preset, row, parent, account } = input;
  if (preset?.retainedAttachmentsPending) return { ok: false as const, refusal: {
    code: 'target_unavailable' as const, reason: 'profile_unavailable' as const,
  } };
  if (input.role?.ok === false) return input.role;
  const role = input.role?.selection;
  // A workspace ceiling travels even before the receiving Machine chooses an Agent.
  const writeCeiling = resolveWorkspaceWritesV1(
    role?.workspaceWrites, composer.configuration?.workspaceWrites, preset?.configuration?.workspaceWrites, row?.configuration?.workspaceWrites,
  );
  const workspaceWrites = writeCeiling === 'allow' ? undefined : writeCeiling;
  const setupTargetKey = (setup: Setup | undefined) => {
    const target = setup && getProfileDefaultBackendTarget(setup);
    return target ? buildBackendTargetKeyV2(target) : undefined;
  };
  const routingFor = (key: string) => {
    const routing = input.routingFor(key);
    if (routing || !input.deferredRouting) return routing;
    const parsed = BackendTargetKeyV2Schema.safeParse(key);
    if (!parsed.success) return undefined;
    const target = parseBackendTargetKeyV2(parsed.data);
    return target.kind === 'agent' ? { target, key: parsed.data } : undefined;
  };
  const presetUsageId = USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID;
  const presetUsageChoice = (preset ?? (row?.id ? row : undefined))?.settings?.[presetUsageId];
  const authoredSettings = Object.fromEntries(input.nearerSettings?.map(({ source, settings, agentLocal }) =>
    [source, { settings, agentLocal }]) ?? []);
  const managed = prepareTargetKeyedManagedSessionDefaults({ ...input.managed,
    agentTargetKey: account.target?.key ?? '',
    parentPermissionMode: parent?.permissionCeiling ?? parent?.permissionMode,
    parentInvolvement: parent && readSessionApprovalInvolvementV1({ ...parent, permissionMode: parent.permissionCeiling }),
    nearerChoices: {
      ...authoredSettings,
      request: {
        defaultAgentTarget: composer.target?.target,
        placement: composer.placement ?? (composer.executionTarget && { kind: 'machine' as const, target: composer.executionTarget }),
        settings: composer.settings ?? authoredSettings.request?.settings,
        agentLocal: composer.settings === undefined ? authoredSettings.request?.agentLocal : undefined,
      },
      preset: {
        defaultAgentTargetKey: setupTargetKey(preset),
        placement: fixedPlacement(preset),
        settings: presetUsageChoice === undefined ? preset?.settings : { ...preset?.settings, [presetUsageId]: presetUsageChoice },
      },
      'crew-row': { defaultAgentTargetKey: setupTargetKey(row), placement: fixedPlacement(row), settings: row?.settings },
      role: { defaultAgentTargetKey: role?.engine?.agentTargetKey, settings: input.role?.settings },
      parent: {
        defaultAgentTarget: parent?.target?.target,
        placement: parent?.executionTarget && { kind: 'machine' as const, target: parent.executionTarget },
        settings: parent?.settings,
      },
    },
  });
  const accountPlacement = account.executionTarget && { kind: 'machine' as const, target: account.executionTarget };
  const placement = managed.placement.value === undefined && accountPlacement
    ? { ...managed.placement, value: accountPlacement } : managed.placement;
  const targetSource = managed.agentTarget.source;
  const declaredRouting = targetSource === 'request' ? composer.target
    : targetSource === 'parent' ? parent?.target : undefined;
  const selectedRouting = targetSource === 'none' ? undefined : routingFor(managed.targetKey) ?? declaredRouting;
  if (isManagedSessionStartChoiceSourceV1(targetSource) && !selectedRouting) return { ok: false as const, refusal: {
    code: 'target_unavailable' as const,
    reason: targetSource === 'role' ? 'engine_unavailable' as const : 'selection_unavailable' as const,
    agentTargetKey: managed.targetKey,
    ...(role ? { roleId: role.roleId } : {}),
  } };
  const resolveCapabilities = (sameParentTarget: boolean) => mergeSessionCapabilitySelectionsV1(composer.capabilitySelection,
    mergeSessionCapabilitySelectionsV1(preset?.capabilitySelection, mergeSessionCapabilitySelectionsV1(row?.capabilitySelection,
      mergeSessionCapabilitySelectionsV1(sameParentTarget ? parent?.capabilitySelection : undefined, account.capabilitySelection))));
  const provenancePreset = preset ?? row;
  const presetProvenance = provenancePreset?.id ? {
    profileId: provenancePreset.id,
    ...(provenancePreset.updatedAt !== undefined
      ? { profileRevision: readLaunchProfileRevisionV1({ ...provenancePreset, updatedAt: provenancePreset.updatedAt }) } : {}),
  } : undefined;
  const complete = (facts: Readonly<{
    accountTarget?: SessionStartRoutingV1;
    selectedTarget?: SessionStartRoutingV1;
    /** A complete Machine installation census for starts that have no ordinary Account fallback. */
    installedAgentTargets?: readonly AgentExecutionTargetV1[];
    member?: Pick<ManagedSessionDefaultsContext, 'memberDefaults' | 'memberApprovalProfileSource'>;
    modelSelection?: SessionModelSelection | null;
    projectCheckout?: ReturnType<typeof readProjectLocalCheckoutChoiceV1> | null;
    accountCheckout?: ReturnType<typeof readAccountLocalCheckoutChoiceV1> | null;
    setupConnectedServiceFacts?: SessionStartConnectedServiceFactsV1;
    birthSettingsDefaults?: ManagedSessionDefaultsContext;
    admittedQuietReport?: Parameters<typeof managed.complete>[0]['admittedQuietReport'];
    admittedSessionMessageCollect?: Parameters<typeof managed.complete>[0]['admittedSessionMessageCollect'];
    admittedStartSettingsApplied?: Parameters<typeof managed.complete>[0]['admittedStartSettingsApplied'];
    readWorkStart?: boolean;
    workStartDecisions?: Parameters<typeof managed.complete>[0]['workStartDecisions'];
  }> = {}) => {
    const checkout = readSessionStartCheckoutChoiceV1({
      composer: composer.checkout, preset: preset?.checkout, row: row?.checkout,
      project: facts.projectCheckout, account: facts.accountCheckout,
    });
    if (input.fixCheckout && (checkout?.value === null || checkout?.value === 'ask')) {
      return { ok: false as const, refusal: {
        code: checkout.value === 'ask' ? 'session_checkout_choice_required' as const : 'session_checkout_choice_unavailable' as const,
        source: checkout.source,
      } };
    }
    const installed = facts.installedAgentTargets;
    const installedDefault = managed.agentTarget.value || !installed ? undefined
      : installed.find(({ identity }) => resolveBundledAgentRoutingIdForContributionIdentityV1(identity) === DEFAULT_AGENT_ID)
        ?? (installed.length === 1 ? installed[0] : undefined);
    const target = managed.agentTarget.value
      ? input.deferredRouting ? facts.selectedTarget : selectedRouting
      : installed ? installedDefault && routingFor(buildBackendTargetKeyV2(installedDefault)) : facts.accountTarget ?? account.target;
    if (!target || (preset && !isProfileCompatibleWithBackendTarget(preset, target.target))) {
      return { ok: false as const, refusal: { code: 'target_unavailable' as const, reason: 'selection_unavailable' as const } };
    }
    const key = target.key;
    const sameParentTarget = parent?.target?.key === key;
    const namesTarget = (setup: Setup) => setup.preferredAgentTargetKey === undefined || routingFor(setup.preferredAgentTargetKey)?.key === key;
    /** A setup's limits hold for every Agent, "Read only" among them; any other permission, mode, model and options belong to the Agent it names. */
    const setUpPermission = (setup: Setup | undefined) => {
      const saved = setup?.defaultPermissionModeByTargetKey;
      if (!setup?.preferredAgentTargetKey || saved?.[key] !== undefined || namesTarget(setup)) return saved?.[key];
      return resolvePermissionPrivilegeOrdinal(saved?.[setup.preferredAgentTargetKey] ?? setup.configuration?.permissionIntent.value) === 0 ? 'read-only' : undefined;
    };
    const setUpConfiguration = (setup: Setup | undefined) => {
      const configuration = setup?.configuration;
      if (!setup || !configuration || namesTarget(setup)) return configuration;
      // Without "deny the rest" a tool list limits nothing: it approves tools in advance.
      const tools = configuration.unlistedTools === 'deny'
        ? { allowedTools: configuration.allowedTools ?? [], unlistedTools: configuration.unlistedTools } : undefined;
      const unset = { value: null, updatedAtMs: 0 };
      return tools
        ? { ...tools, mode: unset, model: unset, permissionIntent: unset, options: {} } : undefined;
    };
    const eligibleSetupModel = (setup: Setup | undefined) => setup?.preferredModelSelection === null
      ? namesTarget(setup) ? null : undefined
      : setup?.preferredModelSelection && routingFor(setup.preferredModelSelection.ref.agentTargetKey)?.key === key
        ? setup.preferredModelSelection : undefined;
    const roleEngine = role?.engine && routingFor(role.engine.agentTargetKey)?.key === key ? role.engine : undefined;
    const roleModel = roleEngine && readRoleEngineSessionModelSelectionV1(roleEngine, sameParentTarget ? parent?.modelSelection : undefined);
    const keyedChoices = (model: SessionModelSelection | null | undefined, permission: AgentPermissionIntentV1 | undefined,
      approvalProfileId?: string | null, connectedServices?: readonly ManagedConnectedServiceDefaultV1[]) => ({
      approvalProfileId,
      ...(model === undefined ? {} : { modelByAgentTargetKey: { [key]: model } }),
      ...(permission === undefined ? {} : { permissionModeByAgentTargetKey: { [key]: permission } }),
      ...(connectedServices?.length ? { connectedServicesByAgentTargetKey: { [key]: connectedServices } } : {}),
    });
    const setupConnectedServices = resolveSessionSetupConnectedServicesV1({
      layers: input.setupConnectedAccounts,
      facts: facts.setupConnectedServiceFacts, overrides: input.connectedServiceOverrides,
    });
    const setupBindings = (source: 'request' | 'preset' | 'crew-row') =>
      setupConnectedServices.bindings.filter(binding => setupConnectedServices.sourceFor(binding) === source);
    const decisions = managed.complete({
      accountTargetKey: key,
      member: facts.member,
      birthSettingsDefaults: facts.birthSettingsDefaults,
      admittedQuietReport: facts.admittedQuietReport,
      admittedSessionMessageCollect: facts.admittedSessionMessageCollect,
      admittedStartSettingsApplied: facts.admittedStartSettingsApplied,
      readWorkStart: facts.readWorkStart,
      workStartDecisions: facts.workStartDecisions,
      nearerChoices: {
        request: keyedChoices(facts.modelSelection === undefined ? composer.modelSelection : facts.modelSelection,
          composer.permissionMode, composer.approvalProfileId, [...setupBindings('request'), ...composer.connectedServices ?? []].reverse()),
        preset: keyedChoices(eligibleSetupModel(preset), permissionIntent(setUpPermission(preset)) ?? preset?.legacyPermissionMode, preset?.approvalProfileId,
          setupBindings('preset')),
        'crew-row': keyedChoices(eligibleSetupModel(row), permissionIntent(setUpPermission(row)), row?.approvalProfileId, setupBindings('crew-row')),
        role: keyedChoices(roleModel, undefined),
        parent: sameParentTarget ? keyedChoices(parent?.modelSelection, parent?.permissionMode, undefined, parent?.connectedServices) : undefined,
      },
    });
    const active = { ...decisions, placement };
    const connected = setupConnectedServices.complete(active.connectedServices,
      new Set(composer.connectedServices?.map(binding => qualifiedPurposeKey(binding.purpose))));
    if (!connected.ok) return connected;
    // The parent's folder exists only on the parent's own Machine.
    const startsOnParentMachine = active.placement.value?.kind === 'machine'
      && active.placement.value.target.machineId === parent?.executionTarget?.machineId;
    // A managed folder exists on every computer, a path only on its own.
    const accountFolderFits = account.directory?.kind === 'managed' || !account.executionTarget || (placement.value?.kind === 'machine'
      && placement.value.target.machineId === account.executionTarget.machineId
      && placement.value.target.serverId === account.executionTarget.serverId);
    const directory = choice(['composer', composer.directory],
      ['preset', resolveLaunchProfilePlacementDirectoryIntentV1(preset?.placement)],
      ['row', resolveLaunchProfilePlacementDirectoryIntentV1(row?.placement)],
      ['parent', startsOnParentMachine ? parent?.directory : undefined], ['account', accountFolderFits ? account.directory : undefined]);
    // Only what the start itself asks for: its Machine refuses that when it can't, and follows a saved choice when it can.
    const { transcriptStorage } = composer;
    const configuration = choice<AgentSessionConfigurationSnapshotV1 | null>(
      ['composer', composer.configuration], ['preset', setUpConfiguration(preset)], ['row', setUpConfiguration(row)],
      ['parent', sameParentTarget ? parent?.configuration : undefined], ['account', account.configuration]);
    const startSource = (source: ManagedDefaultDecision<unknown>['source'] | StartSelectionSourceV1) =>
      source === 'request' ? 'composer' : source === 'crew-row' ? 'row'
        : source === 'preset' ? input.presetSource ?? source : source;
    const submittedSource = (field: keyof SessionStartComposerSourcesV1, source: SessionStartProvenanceV1['target']) =>
      source === 'composer' ? input.composerSources?.[field] ?? source : source;
    const provenance: SessionStartProvenanceV1 = {
      ...presetProvenance,
      target: submittedSource('target', (active.agentTarget.value ? startSource(active.agentTarget.source) : undefined) ?? 'account'),
      model: submittedSource('model', active.model.value === undefined && account.modelSelection !== undefined
        ? 'account' : startSource(active.model.source)),
      permission: submittedSource('permission', active.permissionMode.value === undefined && account.permissionMode !== undefined
        ? 'account' : startSource(active.permissionMode.source)),
      approval: active.approvalProfileId.value === undefined && account.approvalProfileId !== undefined
        ? 'account' : startSource(active.approvalProfileId.source),
      placement: placement.value === accountPlacement && accountPlacement ? 'account' : startSource(placement.source),
      ...(directory ? { directory: submittedSource('directory', startSource(directory.source)) } : {}),
      ...(configuration ? { configuration: startSource(configuration.source) } : {}),
    };
    const unset = { value: null, updatedAtMs: 0 };
    const configured = configuration?.value;
    const effort = roleEngine?.effort;
    const useRoleEffort = effort !== undefined && configured !== null
      && (configuration?.source === 'parent' || configuration?.source === 'account'
        || configured?.options[PROVIDER_REASONING_EFFORT_OPTION_ID] === undefined);
    const effectiveConfiguration: AgentSessionConfigurationSnapshotV1 | null | undefined = workspaceWrites || useRoleEffort
      ? {
        ...(configured ?? { mode: unset, model: unset, permissionIntent: unset, options: {} }),
        ...(workspaceWrites ? { workspaceWrites } : {}),
        ...(useRoleEffort ? { options: {
          ...configured?.options,
          [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: effort, updatedAtMs: 0 },
        } } : {}),
      } : configured;
    const approvalInvolvement = active.approvalInvolvement.value;
    return { ok: true as const, role, provenance, managed: active, quietReport: active.quietReport,
      usageLimitRecoveryPreference: active.usageLimitRecoveryPreference,
      startSettingsApplied: active.startSettingsApplied, sessionMessageCollect: active.sessionMessageCollect, connected, fields: {
      agentTarget: target.target, modelSelection: active.model.value === undefined ? account.modelSelection : active.model.value,
      ...(approvalInvolvement ? { approvalInvolvement } : {}),
      configuration: effectiveConfiguration, permissionMode: active.permissionMode.value ?? account.permissionMode,
      approvalProfileId: active.approvalProfileId.value === undefined ? account.approvalProfileId : active.approvalProfileId.value,
      directory: directory?.value, sessionPlacement: active.placement.value, transcriptStorage,
      checkout: checkout?.value ?? (input.fixCheckout === 'unattended' ? UNATTENDED_FIX_DEFAULT_CHECKOUT_V1 : undefined),
      capabilitySelection: resolveCapabilities(sameParentTarget), projectContext: input.projectContext,
      initialToolCalls: preset?.toolCalls ?? row?.toolCalls,
      codingPromptBehaviorOverrides: preset?.codingPromptBehaviorOverrides ?? row?.codingPromptBehaviorOverrides,
      initialTriggers: input.suppressInheritedAutomations ? input.initialTriggers?.slice()
        : mergeSessionStartAutomationsV1(input.initialTriggers, preset?.automations, row?.automations, role?.automations),
      connectedServices: active.connectedServices.flatMap(service => service.value ? [service.value] : []),
      secretReferenceOverlay: input.secretReferences,
    } };
  };
  return { ok: true as const, agentTarget: managed.agentTarget.value ?? account.target?.target, placement,
    readCapabilitySelectionWithoutParent: () => resolveCapabilities(false),
    readNearerSettings: managed.readNearerSettings, workspaceWrites, presetProvenance, complete };
}

export function mergeSessionStartAutomationsV1(authored: readonly SessionInitialTriggerV1[] | undefined,
  ...inherited: (readonly SessionInitialTriggerV1[] | undefined)[]) {
  const automations = inherited.flatMap(entries => entries ?? []);
  if (!automations.length) return authored?.slice();
  const selected = [...(authored ?? [])];
  const keyOf = ({ target, trigger }: SessionInitialTriggerV1) => createCanonicalJsonSigningInput(
    projectNativeJsonValueForTransport([target, trigger]));
  const seen = new Set(selected.map(keyOf));
  for (const automation of automations) {
    const key = keyOf(automation);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(automation);
  }
  return selected;
}

/** Pure start selection for callers that already supply the placement's facts. */
export function resolveSessionStartV1(input: ResolveSessionStartV1Input) {
  const prepared = prepareSessionStartV1(input);
  return prepared.ok ? prepared.complete() : prepared;
}
