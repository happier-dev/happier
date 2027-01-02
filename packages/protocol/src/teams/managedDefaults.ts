import { projectWorkStartPreferencesV1, type WorkStartPreferencesV1, type WorkStartSettingDecisionsV1 } from '../sessions/workStartPreferencesV1.js';
import { ASK_ME_APPROVAL_PROFILE_ID, buildAskMeApprovalProfileIdV1, isSharedApprovalSourceV1, APPROVAL_INVOLVEMENT_SETTING_ID, readApprovalInvolvementChoiceV1, APPROVAL_INVOLVEMENT_PERMISSION_MODES_V1,
  type ApprovalInvolvementV1 } from '../actions/approvalProfiles.js';
import { loosensApprovalInvolvementV1 } from '../actions/approvalProfileIdV1.js';
import { resolvePermissionPrivilegeOrdinal } from '../actions/permissionPrivilege.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionAutomationNoticesV1Schema, ActionExecuteFailureSchema, createActionExecuteFailureError,
  type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import type { SessionModelSelectionV1 } from '../providers/selection/v1.js';
import { projectSessionModelSelectionV2ToV1, type SessionModelSelectionV2 } from '../providers/selection/v2.js';
import { qualifiedPurposeKey } from '../connect/connectedAccountPurposeBindings.js';
import { readRecord } from '../inputs/inputRecords.js';
import type { UsageLimitRecoverySettingsV1 } from '../account/settings/usageLimitRecoverySettingsV1.js';
import { sameStrictJsonValue, StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import type { AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ProjectSessionDefaultsV1Schema, type ProjectSessionDefaultsV1 } from '../projects/projectSessionDefaultsV1.js';
import type { MachineIsolationPolicyV1, MachineIsolationV1 } from '../machines/machineIsolationV1.js';
import type { SessionPlacementSelectionV1, SessionSpawnPresetPlacementV1 } from '../sessions/creation/sessionPlacementSelectionV1.js';
import { OrganizationPolicyActionError } from '../organizationPolicy/organizationPolicyV1.js';
import { parsePluginSettingsFieldQualifiedId } from '../plugins/contributions/ui/settingsDescriptors.js';
import type { SessionStartSettingsV1 } from '../sessions/creation/sessionStartProvenanceV1.js';
import { AdmittedUsageLimitRecoveryPreferenceV1Schema, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID, type AdmittedUsageLimitRecoveryPreferenceV1, isLeveledSettingIdV1, HELPER_QUIET_REPORT_SETTING_ID, LEVELED_SETTING_IDS_V1, LEVELED_SETTINGS_V1, SESSION_MESSAGE_COLLECT_SETTING_ID,
  LeveledSettingChoicesV1Schema, type SessionMessageCollectV1, type SessionMessageCollectBirthV1, readLeveledSettingChoiceV1, type LeveledSettingChoicesV1, type LeveledSettingIdV1,
  projectStoredAccountLeveledSettingsV1, projectStoredAccountUsageLimitRecoveryPreferenceV1, type LeveledSettingChoiceReadV1, type LeveledSettingDescriptorV1, type LeveledSettingScopeV1, type LeveledSettingTargetV1, type LeveledSettingValueV1 } from './leveledSettingsV1.js';
import { LeveledSettingDecisionSourceV1Schema, MANAGED_DEFAULT_SOURCES_V1, nearerSourcesV1 } from './leveledSettingChoicesV1.js';
import { ManagedConnectedServiceDefaultV1Schema, ManagedSessionDefaultsV1Schema,
  type ManagedConnectedServiceDefaultV1, type ManagedSessionDefaultsV1, type ManagedSessionPlacementV1,
} from './managedSessionDefaultsV1.js';

export {
  ManagedSessionPlacementV1Schema,
  ManagedConnectedServiceDefaultV1Schema,
  ManagedSessionDefaultsV1Schema,
  StoredManagedSessionDefaultsV1Schema,
  LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1,
  projectLegacyManagedSessionDefaultsV1,
  replaceStoredSessionDefaultsV1,
  type ManagedSessionPlacementV1,
  type ManagedConnectedServiceDefaultV1,
  type ManagedSessionDefaultsV1,
} from './managedSessionDefaultsV1.js';

export { LeveledSettingDecisionSourceV1Schema, MANAGED_DEFAULT_SOURCES_V1 } from './leveledSettingChoicesV1.js';
export {
  AdmittedUsageLimitRecoveryPreferenceV1Schema, LEVELED_SETTING_IDS_V1, LEVELED_SETTINGS_V1,
  USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID, UsageLimitRecoveryPreferenceV1Schema,
  isLeveledSettingIdV1, readLeveledSettingChoiceV1, projectStoredAccountLeveledSettingsV1,
  type AdmittedUsageLimitRecoveryPreferenceV1, type UsageLimitRecoveryPreferenceV1,
} from './leveledSettingsV1.js';
export type { LeveledSettingChoiceReadV1, LeveledSettingDescriptorV1, LeveledSettingScopeV1, LeveledSettingTargetV1 } from './leveledSettingsV1.js';

type ManagedSessionRequestPlacementV1 =
  ManagedSessionPlacementV1 | SessionSpawnPresetPlacementV1 | Extract<SessionPlacementSelectionV1, { kind: 'in_place' }>;

/** Request-only choices can retain the exact checkout or the Agent's Automatic model. */
export type ManagedSessionExplicitChoicesV1<Placement extends ManagedSessionRequestPlacementV1 = ManagedSessionPlacementV1> =
Readonly<Omit<ManagedSessionDefaultsV1, 'modelByAgentTargetKey' | 'placement'> & {
  placement?: Placement;
  modelByAgentTargetKey?: Readonly<Record<string, SessionModelSelectionV1 | SessionModelSelectionV2 | null>>;
  defaultAgentTarget?: AgentExecutionTargetV1;
}>;

export const TEAM_FIXED_SETTINGS_HTTP_PROJECTION_V1 = 'application/json; happier-leveled-settings=1; happier-team-fixed-settings=1';

const ManagedTeamDefaultsV1Schema = lazyZodSchema(() => z.extend(ManagedSessionDefaultsV1Schema, {
  fixedSettings: z.optional(LeveledSettingChoicesV1Schema),
}));

export const ManagedDefaultsV1Schema = lazyZodSchema(() => z.strictObject({
  team: ManagedTeamDefaultsV1Schema,
  groups: z.record(z.string().check(z.minLength(1)), ManagedSessionDefaultsV1Schema),
}));
export type ManagedDefaultsV1 = z.infer<typeof ManagedDefaultsV1Schema>;

const storedManagedDefaults = createStoredReadSchema(ManagedDefaultsV1Schema);

function containsUnsupportedGroupFixedSettings(raw: unknown): boolean {
  const hasFixedSettings = (value: unknown) =>
    value !== null && typeof value === 'object' && Object.hasOwn(value, 'fixedSettings');
  if (raw === null || typeof raw !== 'object') return false;
  return 'groups' in raw && raw.groups !== null && typeof raw.groups === 'object'
    && Object.values(raw.groups).some(hasFixedSettings);
}

export function readManagedDefaultsV1(raw: unknown, options?: { forPreservingReplacement?: true }):
  | Readonly<{ status: 'available'; defaults: ManagedDefaultsV1 | null }>
  | Readonly<{ status: 'repair_required'; defaults: null }> {
  if (raw === null || raw === undefined) return { status: 'available', defaults: null };
  // A Group cannot bind a choice. The legacy writer can preserve an unsupported Group carrier.
  if (!options?.forPreservingReplacement && containsUnsupportedGroupFixedSettings(raw)) {
    return { status: 'repair_required', defaults: null };
  }
  const parsed = storedManagedDefaults.safeParse(raw);
  return parsed.success ? { status: 'available', defaults: parsed.data } : { status: 'repair_required', defaults: null };
}

const ManagedSessionDefaultsReadFailuresV1Schema = lazyZodSchema(() => z.strictObject({
  'personal-project': z.optional(ActionExecuteFailureSchema),
  project: z.optional(ActionExecuteFailureSchema),
  member: z.optional(ActionExecuteFailureSchema),
  group: z.optional(ActionExecuteFailureSchema),
  team: z.optional(ActionExecuteFailureSchema),
  home: z.optional(ActionExecuteFailureSchema),
}));
export type ManagedSessionDefaultsReadFailuresV1 = z.infer<typeof ManagedSessionDefaultsReadFailuresV1Schema>;

export const ManagedSessionDefaultsContextV1Schema = lazyZodSchema(() => z.strictObject({
  readFailures: z.optional(ManagedSessionDefaultsReadFailuresV1Schema),
  memberDefaults: z.optional(z.nullable(ManagedSessionDefaultsV1Schema)),
  memberApprovalProfileSource: z.optional(z.literal('machine')),
  primaryTeamId: z.optional(z.nullable(z.string())),
  personalProjectDefaults: z.optional(z.nullable(ProjectSessionDefaultsV1Schema)),
  projectDefaults: z.optional(z.nullable(ProjectSessionDefaultsV1Schema)),
  teamDefaults: z.optional(z.nullable(ManagedDefaultsV1Schema)),
  teamDefaultsStatus: z.optional(z.literal('repair_required')),
  teamName: z.optional(z.string()),
  groupIds: z.optional(z.readonly(z.array(z.string()))),
  homeDefaults: z.optional(z.nullable(ManagedSessionDefaultsV1Schema)),
  policyDefaults: z.optional(z.nullable(z.strictObject({
    values: ManagedSessionDefaultsV1Schema, locked: z.boolean(), organization: z.string(), supportUrl: z.optional(z.string()),
  }))),
}));
export type ManagedSessionDefaultsContext = Readonly<z.infer<typeof ManagedSessionDefaultsContextV1Schema>>;
/** Choices nearer than any default: this request, what was authored for the work, its setup, and what a lead passes on. */
export type LeveledSettingNearerSourceV1 = typeof nearerSourcesV1[number];
export const LeveledSettingNearerLayerV1Schema = lazyZodSchema(() => z.strictObject({
  source: z.enum(nearerSourcesV1),
  settings: z.optional(LeveledSettingChoicesV1Schema),
  /** This choice belongs to the helper's setup, outside the enclosing job's choices. */
  agentLocal: z.optional(z.literal(true)),
}));
export type LeveledSettingNearerLayerV1 = Readonly<z.infer<typeof LeveledSettingNearerLayerV1Schema>>;
type ManagedSessionNearerChoicesV1<Placement extends ManagedSessionRequestPlacementV1> =
  Partial<Record<LeveledSettingNearerSourceV1, ManagedSessionExplicitChoicesV1<Placement> & {
    /** A Role may name an unavailable key; keep its place until routing can refuse it. */
    defaultAgentTargetKey?: string;
    agentLocal?: true;
  }>>;


export function isManagedSessionStartChoiceSourceV1(source: ManagedDefaultDecision<unknown>['source'] | 'default'): boolean {
  return source === 'explicit' || nearerSourcesV1.some(nearer => nearer === source);
}
export type LeveledSettingDecisionV1<Value> = Readonly<{
  /** `repair_required`: the place that counts holds something this release can't read. */
  status: 'available'; value: Value;
} | { status: 'repair_required'; value?: undefined }
  | { status: 'unavailable'; value?: undefined; failure: ActionExecuteFailure }> & Readonly<{
  source: Exclude<ManagedDefaultDecision<unknown>['source'], 'explicit' | 'machine' | 'none'> | 'default';
  lock: ManagedDefaultDecision<unknown>['lock'];
  groupConflict: boolean;
}>;

function leveledSettingDecisionBasisV1() {
  return {
    source: LeveledSettingDecisionSourceV1Schema,
    lock: z.nullable(z.strictObject({ organization: z.string(), supportUrl: z.optional(z.string()) })),
    groupConflict: z.boolean(),
  };
}

function availableLeveledSettingV1Schema<Value extends z.ZodMiniType>(value: Value) {
  return z.strictObject({ ...leveledSettingDecisionBasisV1(), value });
}

const LeveledSettingFailureV1Schema: z.ZodMiniType<ActionExecuteFailure> = lazyZodSchema(() =>
  z.extend(ActionExecuteFailureSchema, { automationNotices: z.optional(z.readonly(ActionAutomationNoticesV1Schema)) }));

function unappliedLeveledSettingArmsV1() {
  const basis = leveledSettingDecisionBasisV1();
  return [
    z.strictObject({ ...basis, status: z.literal('repair_required') }),
    z.strictObject({ ...basis, status: z.literal('unavailable'), failure: LeveledSettingFailureV1Schema }),
  ] as const;
}

function privateLeveledSettingDecisionV1Schema<Value extends z.ZodMiniType>(
  available: ReturnType<typeof availableLeveledSettingV1Schema<Value>>,
) {
  return z.discriminatedUnion('status', [
    z.extend(available, { status: z.literal('available') }),
    ...unappliedLeveledSettingArmsV1(),
  ]);
}

const AvailableHelperQuietReportV1Schema = lazyZodSchema(() =>
  availableLeveledSettingV1Schema(LEVELED_SETTINGS_V1[HELPER_QUIET_REPORT_SETTING_ID].schema));
const AvailableSessionMessageCollectV1Schema = lazyZodSchema(() =>
  availableLeveledSettingV1Schema(LEVELED_SETTINGS_V1[SESSION_MESSAGE_COLLECT_SETTING_ID].schema));

export const HelperQuietReportDecisionV1Schema = lazyZodSchema(() =>
  privateLeveledSettingDecisionV1Schema(AvailableHelperQuietReportV1Schema));
export const SessionMessageCollectDecisionV1Schema = lazyZodSchema(() =>
  privateLeveledSettingDecisionV1Schema(AvailableSessionMessageCollectV1Schema));

/** A contributed setting may have no declared default and therefore no chosen value. */
export const PluginLeveledSettingDecisionV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ ...leveledSettingDecisionBasisV1(), status: z.literal('available'), value: z.optional(StrictJsonValueSchema) }),
  ...unappliedLeveledSettingArmsV1(),
]));

/** The accepted Workflow keeps each choice or the typed reason it could not be applied. */
export const AcceptedHelperQuietReportV1Schema = lazyZodSchema(() => z.union([
  AvailableHelperQuietReportV1Schema, ...unappliedLeveledSettingArmsV1(),
]));
export const AcceptedSessionMessageCollectV1Schema = lazyZodSchema(() => z.union([
  z.extend(AvailableSessionMessageCollectV1Schema, { status: z.literal('available') }),
  ...unappliedLeveledSettingArmsV1(),
]));

export const UsageLimitRecoveryPreferenceDecisionV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ ...leveledSettingDecisionBasisV1(), status: z.literal('available'), value: AdmittedUsageLimitRecoveryPreferenceV1Schema }),
  ...unappliedLeveledSettingArmsV1(),
]));
export type UsageLimitRecoveryPreferenceDecisionV1 = LeveledSettingDecisionV1<AdmittedUsageLimitRecoveryPreferenceV1>;

const UnappliedUsageLimitRecoveryPreferenceV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['repair_required', 'unavailable']),
  source: LeveledSettingDecisionSourceV1Schema,
}));

export const UsageLimitRecoveryAdmissionV1Schema = lazyZodSchema(() => z.union([
  AdmittedUsageLimitRecoveryPreferenceV1Schema, UnappliedUsageLimitRecoveryPreferenceV1Schema,
]));
export type UsageLimitRecoveryAdmissionV1 = z.infer<typeof UsageLimitRecoveryAdmissionV1Schema>;

export function projectUsageLimitRecoveryAdmissionV1(decision: UsageLimitRecoveryPreferenceDecisionV1 | undefined):
  UsageLimitRecoveryAdmissionV1 | undefined {
  if (!decision) return undefined;
  return decision.status === 'available' ? decision.value : { status: decision.status, source: decision.source };
}

export function resolveAutomaticUsageLimitWait(
  legacyMode: UsageLimitRecoverySettingsV1['mode'] | undefined,
  preference?: UsageLimitRecoveryAdmissionV1 | null,
): boolean {
  if (preference === undefined || preference === 'inherit') return legacyMode === 'auto_wait';
  return preference === 'wait' || preference === 'switch_then_wait' || preference === 'legacy_auto_wait';
}

/** Change automatic waiting while preserving the member's choice about pool switching. */
export function chooseUsageLimitRecoveryWaitPreference(
  preference: AdmittedUsageLimitRecoveryPreferenceV1 | null | undefined,
  wait: boolean,
): 'ask' | 'wait' | 'switch_then_wait' | undefined {
  // An unreadable member choice also holds the pool account.
  if (preference === 'ask' || preference === 'wait' || preference === null) return wait ? 'wait' : 'ask';
  return wait ? 'switch_then_wait' : undefined;
}

/** The Account's own choice for its Sessions on computers that cannot read its Settings. */
export function projectStoredAccountAutomaticUsageLimitWaitV1(raw: unknown): boolean {
  return resolveAutomaticUsageLimitWait(undefined, projectStoredAccountUsageLimitRecoveryPreferenceV1(readRecord(raw)) ?? undefined);
}

/** A guest's newer Account choice replaces the Account layer of its start, but leaves its other admitted layers in effect. */
export function projectScopedUsageLimitRecoveryAdmissionV1(startSettings: SessionStartSettingsV1 | undefined):
  UsageLimitRecoveryAdmissionV1 | undefined {
  const started = startSettings?.[USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID];
  const decision = started?.usageLimitRecoveryDecision;
  return decision && decision.source !== 'default' && decision.source !== 'member'
    ? projectUsageLimitRecoveryAdmissionV1(decision) : undefined;
}

export type SessionMessageCollectDecisionV1 = LeveledSettingDecisionV1<SessionMessageCollectV1>;

type SessionBirthSettingDecisions = Readonly<{
  usageLimitRecoveryPreference: UsageLimitRecoveryPreferenceDecisionV1;
  quietReport: LeveledSettingDecisionV1<LeveledSettingValueV1<typeof HELPER_QUIET_REPORT_SETTING_ID>>;
  sessionMessageCollect: SessionMessageCollectDecisionV1;
  workCapacity: SessionBirthWorkCapacityDecisionV1;
}>;

type SessionBirthSettingAdmission = Omit<SessionBirthSettingDecisions, 'sessionMessageCollect' | 'workCapacity'> & Readonly<{
  sessionMessageCollect: SessionMessageCollectDecisionV1 | null;
  workCapacity: SessionBirthWorkCapacityDecisionV1 | null;
}>;

export function readHelperQuietReportIntervalMs(value: LeveledSettingValueV1<typeof HELPER_QUIET_REPORT_SETTING_ID>): number | null {
  const { afterMinutes } = value;
  return afterMinutes === null ? null : afterMinutes * 60_000;
}

export function projectSessionMessageCollectBirthV1(decision: SessionMessageCollectDecisionV1): SessionMessageCollectBirthV1;
export function projectSessionMessageCollectBirthV1(
  decision: SessionMessageCollectDecisionV1 | null | undefined,
): SessionMessageCollectBirthV1 | undefined;
export function projectSessionMessageCollectBirthV1(
  decision: SessionMessageCollectDecisionV1 | null | undefined,
): SessionMessageCollectBirthV1 | undefined {
  if (!decision) return undefined;
  if (decision.status !== 'available') return { afterMinutes: null };
  return decision.lock ? { ...decision.value, fixedAtBirth: true } : decision.value;
}

export function readSessionBirthSettingHoldV1(decision: LeveledSettingDecisionV1<unknown>): ActionExecuteFailure | undefined {
  if (decision.status === 'unavailable') return decision.failure;
  if (decision.status === 'repair_required' && !isManagedSessionStartChoiceSourceV1(decision.source)) {
    return { ok: false, effectAttempted: false, errorCode: 'settings_repair_required',
      error: 'settings_repair_required', details: { source: decision.source } };
  }
  return undefined;
}

export function retainSessionBirthSettingHoldV1(
  failures: readonly ActionExecuteFailure[] | undefined,
  ...decisions: readonly (LeveledSettingDecisionV1<unknown> | null | undefined)[]
): readonly ActionExecuteFailure[] | undefined {
  for (const decision of decisions) {
    const failure = decision && readSessionBirthSettingHoldV1(decision);
    if (failure && !failures?.some(existing => sameStrictJsonValue(existing, failure))) {
      failures = [...failures ?? [], failure];
    }
  }
  return failures;
}

export type SessionBirthWorkCapacityDecisionV1 = LeveledSettingDecisionV1<LeveledSettingValueV1<'coordinationWorkAtOnce'>>;

/** Keeps the admitted source without persisting private transport failure details. */
export const AdmittedWorkCapacityHoldV1Schema = lazyZodSchema(() => {
  const basis = leveledSettingDecisionBasisV1();
  return z.discriminatedUnion('status', [
    z.strictObject({ ...basis, status: z.literal('repair_required') }),
    z.strictObject({ ...basis, status: z.literal('unavailable'), errorCode: ActionExecuteFailureSchema.shape.errorCode }),
  ]);
});
type AdmittedWorkCapacityHoldV1 = z.infer<typeof AdmittedWorkCapacityHoldV1Schema>;

export function projectAdmittedWorkCapacityHoldV1(decision: SessionBirthWorkCapacityDecisionV1): AdmittedWorkCapacityHoldV1 | undefined {
  if (decision.status === 'available') return undefined;
  const { status, source, lock, groupConflict } = decision;
  const basis = { source, lock, groupConflict };
  if (status === 'unavailable') return { ...basis, status, errorCode: decision.failure.errorCode };
  return { ...basis, status };
}

export type ManagedDefaultDecision<T> = Readonly<{
  value: T | undefined;
  source: typeof MANAGED_DEFAULT_SOURCES_V1[number];
  lock: Readonly<{ organization: string; supportUrl?: string }> | null;
  groupConflict: boolean;
}>;
/** Names come from the admitted selected-scope read, never inferred from ids. */
export type ManagedDefaultSourceNamesV1 = Readonly<{
  teamName?: string | null;
  projectName?: string | null;
  organization?: string | null;
}>;
export type ManagedAgentSandboxAvailability =
  | Readonly<{ status: 'enabled' | 'disabled' }>
  | Readonly<{ status: 'unavailable'; reason: 'not_available_in_sandbox_type' }>;
export type ResolvedManagedSessionDefaults<Placement extends ManagedSessionRequestPlacementV1 = ManagedSessionPlacementV1> = Readonly<{
  agentTarget: ManagedDefaultDecision<AgentExecutionTargetV1>;
  startAsPresetId: ManagedDefaultDecision<string>;
  subagentsCrewId: ManagedDefaultDecision<string>;
  approvalInvolvement: ManagedDefaultDecision<ApprovalInvolvementV1>;
  approvalProfileId: ManagedDefaultDecision<string | null> & Readonly<{ teamOrGroupDerived: boolean }>;
  placement: ManagedDefaultDecision<ManagedSessionPlacementV1 | Placement>;
  permissionMode: ManagedDefaultDecision<AgentPermissionIntentV1>;
  agentSandbox: Readonly<{
    value: 'on' | 'off' | undefined;
    source: 'explicit' | 'machine' | 'none';
    availability: ManagedAgentSandboxAvailability | undefined;
  }>;
  model: ManagedDefaultDecision<SessionModelSelectionV1 | SessionModelSelectionV2 | null>;
  connectedServices: readonly ManagedDefaultDecision<ManagedConnectedServiceDefaultV1>[];
}>;
export type ResolvedInheritedManagedSessionDefaults = Readonly<{
  [Field in keyof ResolvedManagedSessionDefaults]: Field extends 'connectedServices'
    ? readonly (ResolvedManagedSessionDefaults['connectedServices'][number] & { names: ManagedDefaultSourceNamesV1 })[]
    : ResolvedManagedSessionDefaults[Field] & { names: ManagedDefaultSourceNamesV1 };
}>;

export type ManagedSessionDefaultsLayerV1<Placement extends ManagedSessionRequestPlacementV1 = ManagedSessionPlacementV1> = Readonly<{
  source: Exclude<ManagedDefaultDecision<unknown>['source'], 'machine' | 'none'>;
  groupId?: string;
  readFailure?: ActionExecuteFailure;
  defaults: (ManagedSessionExplicitChoicesV1<ManagedSessionPlacementV1 | Placement>
    & Pick<ProjectSessionDefaultsV1, 'startAsPresetId'> & { defaultAgentTargetKey?: string; agentLocal?: true }) | null;
}>;

export type ManagedSessionDefaultsLayerProjectionV1<Placement extends ManagedSessionRequestPlacementV1 = ManagedSessionPlacementV1> = Readonly<{
  layers: readonly ManagedSessionDefaultsLayerV1<Placement>[];
  purposeKeys: readonly string[];
  agentTarget: ManagedDefaultDecision<AgentExecutionTargetV1>;
  targetKey: string;
}>;

/** The canonical layer order and connected-service purpose projection. */
export function projectManagedSessionDefaultsLayers<Placement extends ManagedSessionRequestPlacementV1 = ManagedSessionPlacementV1>(
  input: ManagedSessionDefaultsContext & Readonly<{
    agentTargetKey: string;
    explicitChoices?: ManagedSessionExplicitChoicesV1<Placement>;
    nearerChoices?: ManagedSessionNearerChoicesV1<Placement>;
    inheritBelowProjectScope?: 'personal-project' | 'project';
  }>,
): ManagedSessionDefaultsLayerProjectionV1<Placement> {
  const groups = (input.groupIds ?? []).flatMap(groupId => {
    const defaults = input.teamDefaults?.groups[groupId];
    return defaults ? [{ source: 'group' as const, groupId, defaults }] : [];
  });
  const layers: ManagedSessionDefaultsLayerV1<Placement>[] = [
    { source: 'explicit', defaults: input.explicitChoices ?? null },
    ...nearerSourcesV1.flatMap(source => {
      const defaults = input.nearerChoices?.[source];
      return defaults ? [{ source, defaults }] : [];
    }),
    ...(!input.inheritBelowProjectScope && (input.personalProjectDefaults || input.readFailures?.['personal-project'])
      ? [{ source: 'personal-project' as const, defaults: input.personalProjectDefaults ?? null,
          readFailure: input.readFailures?.['personal-project'] }]
      : []),
    ...(input.inheritBelowProjectScope !== 'project' && (input.projectDefaults || input.readFailures?.project)
      ? [{ source: 'project' as const, defaults: input.projectDefaults ?? null, readFailure: input.readFailures?.project }]
      : []),
    { source: 'member', defaults: input.memberDefaults ?? null, readFailure: input.readFailures?.member },
    ...(input.readFailures?.group ? [{ source: 'group' as const, defaults: null, readFailure: input.readFailures.group }] : []),
    ...groups,
    { source: 'team', defaults: input.teamDefaults?.team ?? null, readFailure: input.readFailures?.team },
    { source: 'home', defaults: input.homeDefaults ?? null, readFailure: input.readFailures?.home },
    { source: 'policy', defaults: input.policyDefaults?.values ?? null },
  ];
  const agentLayer = layers.find(layer => layer.defaults?.defaultAgentTarget !== undefined
    || layer.defaults?.defaultAgentTargetKey !== undefined);
  const declaredKey = agentLayer?.defaults?.defaultAgentTargetKey;
  const canonicalKey = declaredKey === undefined ? null : readBackendTargetKeyV2(declaredKey);
  const declaredTarget = canonicalKey ? parseBackendTargetKeyV2(canonicalKey) : undefined;
  const value = agentLayer?.defaults?.defaultAgentTarget ?? (declaredTarget?.kind === 'agent' ? declaredTarget : undefined);
  const agentTarget: ManagedDefaultDecision<AgentExecutionTargetV1> = {
    value, source: agentLayer?.source ?? 'none', lock: null, groupConflict: false,
  };
  const targetKey = value ? buildBackendTargetKeyV2(value) : declaredKey ?? input.agentTargetKey;
  const purposeKeys = collectManagedPurposeKeys(layers, targetKey);
  return { layers, purposeKeys, agentTarget, targetKey };
}

function collectManagedPurposeKeys(
  layers: readonly ManagedSessionDefaultsLayerV1<ManagedSessionRequestPlacementV1>[], targetKey: string,
): readonly string[] {
  return [...new Set(layers.flatMap(layer =>
    layer.defaults?.connectedServicesByAgentTargetKey?.[targetKey]?.map(value => qualifiedPurposeKey(value.purpose)) ?? []
  ))].sort();
}

export type ManagedAgentSandboxContext = Readonly<{
  machineIsolation?: MachineIsolationV1 | null;
  nativeSandboxAvailable?: boolean;
  /** O-MACH isolationPolicyV1 projection; its owner reads and validates stored metadata. */
  machineIsolationPolicy?: Readonly<Pick<MachineIsolationPolicyV1, 'agentNativeSandboxEnabled'>> | null;
  /** Support for a selected sandbox; direct launches use their enrolled guest's provenance. */
  sandboxTypeSupportsNativeSandbox?: boolean;
  explicitAgentSandbox?: 'on' | 'off';
  /** Omission must preserve a native continuation's retained profile. */
  retainedNativeProfile?: boolean;
}>;

/** Native sandbox intent is independent from permission and placement defaults. */
export function resolveManagedAgentSandbox(input: ManagedAgentSandboxContext): ResolvedManagedSessionDefaults['agentSandbox'] {
  const isolated = input.machineIsolation != null;
  const machineSandboxEnabled = input.machineIsolationPolicy?.agentNativeSandboxEnabled === true;
  const sandboxTypeSupportsNativeSandbox = input.sandboxTypeSupportsNativeSandbox ?? input.machineIsolation?.supportsAgentNativeSandbox;
  const source = input.explicitAgentSandbox !== undefined ? 'explicit'
    : !input.retainedNativeProfile && isolated && (input.nativeSandboxAvailable || machineSandboxEnabled) ? 'machine' : 'none';
  const value = source === 'explicit' ? input.explicitAgentSandbox
    : source === 'machine' ? machineSandboxEnabled ? 'on' : 'off' : undefined;
  const availability: ManagedAgentSandboxAvailability | undefined = value === undefined ? undefined
    : value === 'off' ? { status: 'disabled' }
    : isolated && (!input.nativeSandboxAvailable || !sandboxTypeSupportsNativeSandbox)
      ? { status: 'unavailable', reason: 'not_available_in_sandbox_type' }
      : { status: 'enabled' };
  return { value, source, availability };
}

type ResolveManagedSessionDefaultsInput<Placement extends ManagedSessionRequestPlacementV1> =
  ManagedSessionDefaultsContext & ManagedAgentSandboxContext & Readonly<{
    agentTargetKey: string; explicitChoices?: ManagedSessionExplicitChoicesV1<Placement>;
    nearerChoices?: ManagedSessionNearerChoicesV1<Placement>;
    inheritBelowProjectScope?: 'personal-project' | 'project';
    parentPermissionMode?: AgentPermissionIntentV1;
    parentInvolvement?: ApprovalInvolvementV1 | 'own_rules';
  }>;

/** One decision per field/purpose. Defaults express intent and never confer resource access. */
export function resolveManagedSessionDefaults<Placement extends ManagedSessionRequestPlacementV1 = ManagedSessionPlacementV1>(
  input: ResolveManagedSessionDefaultsInput<Placement>,
): ResolvedManagedSessionDefaults<Placement> {
  return decideManagedSessionDefaults(input, projectManagedSessionDefaultsLayers(input));
}

/** Placement binds the Machine before its member-specific facts are available. */
export function prepareTargetKeyedManagedSessionDefaults<Placement extends ManagedSessionRequestPlacementV1>(
  input: ResolveManagedSessionDefaultsInput<Placement>,
) {
  const projection = projectManagedSessionDefaultsLayers(input);
  const placement = createManagedSessionFieldDecision(input, projection.layers)(defaults => defaults.placement);
  const projectNearerDefaults = (choices?: ManagedSessionNearerChoicesV1<Placement>) => nearerSourcesV1.flatMap(source => {
    const before = input.nearerChoices?.[source];
    const after = choices?.[source];
    return before || after ? [{ source, defaults: { ...before, ...after } }] : [];
  });
  const projectNearerSettings = (nearer: ReturnType<typeof projectNearerDefaults>): readonly LeveledSettingNearerLayerV1[] =>
    nearer.flatMap(({ source, defaults }) => defaults.settings ? [{ source, settings: defaults.settings, agentLocal: defaults.agentLocal }] : []);
  return {
    agentTarget: projection.agentTarget,
    readNearerSettings: () => projectNearerSettings(projectNearerDefaults()),
    targetKey: projection.targetKey,
    placement,
    complete: (completion: Readonly<{
      choices?: Omit<ManagedSessionExplicitChoicesV1<Placement>, 'defaultAgentTarget' | 'placement'>;
      nearerChoices?: ManagedSessionNearerChoicesV1<Placement>;
      accountTargetKey?: string;
      member?: Pick<ManagedSessionDefaultsContext, 'memberDefaults' | 'memberApprovalProfileSource'>;
      /** Work settings opened by the host from a kept schedule. */
      birthSettingsDefaults?: ManagedSessionDefaultsContext;
      /** A Workflow has already settled this choice at Run admission. */
      admittedQuietReport?: SessionBirthSettingDecisions['quietReport'];
      admittedSessionMessageCollect?: SessionBirthSettingAdmission['sessionMessageCollect'];
      admittedStartSettingsApplied?: SessionStartSettingsV1;
      readWorkStart?: boolean;
      workStartDecisions?: WorkStartSettingDecisionsV1;
    }>) => {
      const targetKey = projection.agentTarget.value ? projection.targetKey : completion.accountTargetKey ?? projection.targetKey;
      const earlier = projection.layers.filter(layer => !nearerSourcesV1.some(source => source === layer.source));
      const nearer = projectNearerDefaults(completion.nearerChoices);
      const layers = [
        { source: 'explicit' as const, defaults: { ...input.explicitChoices, ...completion.choices } }, ...nearer,
        ...earlier.slice(1).map(layer => layer.source === 'member' && completion.member
          ? { ...layer, defaults: completion.member.memberDefaults ?? null } : layer),
      ];
      const context = { ...input, ...completion.member };
      const nearerSettings = projectNearerSettings(nearer);
      const admitted = { quietReport: completion.admittedQuietReport, sessionMessageCollect: completion.admittedSessionMessageCollect };
      const record = { admitted: completion.admittedStartSettingsApplied };
      const birthSettings = completion.birthSettingsDefaults
        ? resolveSessionBirthSettingsV1({
          ...completion.birthSettingsDefaults,
          nearer: nearerSettings,
        }, admitted, { record, readWorkStart: completion.readWorkStart, workStartDecisions: completion.workStartDecisions })
        : decideSessionBirthSettingsV1(context, layers, admitted, { record, readWorkStart: completion.readWorkStart,
          workStartDecisions: completion.workStartDecisions });
      return { ...decideManagedSessionDefaults(context, {
        layers, targetKey, agentTarget: projection.agentTarget, purposeKeys: collectManagedPurposeKeys(layers, targetKey),
      }, placement), nearerSettings, ...birthSettings };
    },
  };
}

function createManagedSessionFieldDecision<Placement extends ManagedSessionRequestPlacementV1>(
  input: Pick<ManagedSessionDefaultsContext, 'policyDefaults'>, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[],
) {
  type Layer = ManagedSessionDefaultsLayerV1<Placement>;
  type ReadLayer<T> = (defaults: NonNullable<Layer['defaults']>, source: Layer['source']) => T | undefined;
  type EqualChoice<T> = (left: T, right: T) => boolean;
  type UnavailableChoice<T> = (failure: ActionExecuteFailure, source: Layer['source']) => T | undefined;
  type Requirement<T> = Pick<ManagedDefaultDecision<T>, 'source' | 'value' | 'lock'>;
  type Retained<T> = Pick<ManagedDefaultDecision<T>, 'source' | 'value'>;
  const groups = layers.filter(layer => layer.source === 'group').flatMap(layer => layer.defaults ? [layer.defaults] : []);
  function decide<T>(
    read: ReadLayer<T>, equal?: EqualChoice<T>, unavailable?: UnavailableChoice<T>, requirement?: Requirement<T>,
  ): ManagedDefaultDecision<T>;
  function decide<T>(
    read: ReadLayer<T>, equal: EqualChoice<T>, unavailable: UnavailableChoice<T> | undefined, requirement: Requirement<T> | undefined,
    readMember: (() => Promise<T | undefined>) | undefined, retained?: Retained<T>, isUnreadableGroupChoice?: (value: T) => boolean,
  ): ManagedDefaultDecision<T> | Promise<ManagedDefaultDecision<T>>;
  function decide<T>(
    read: ReadLayer<T>, equal: EqualChoice<T> = sameStrictJsonValue, unavailable?: UnavailableChoice<T>,
    requirement?: Requirement<T>, readMember?: () => Promise<T | undefined>, retained?: Retained<T>, isUnreadableGroupChoice?: (value: T) => boolean,
  ): ManagedDefaultDecision<T> | Promise<ManagedDefaultDecision<T>> {
    const groupValues = groups.flatMap(group => { const value = read(group, 'group'); return value === undefined ? [] : [value]; });
    const readableGroupValues = isUnreadableGroupChoice ? groupValues.filter(value => !isUnreadableGroupChoice(value)) : groupValues;
    const first = readableGroupValues[0];
    const groupConflict = first !== undefined && readableGroupValues.some(value => !equal(first, value));
    const unreadableGroupValue = isUnreadableGroupChoice ? groupValues.find(isUnreadableGroupChoice) : undefined;
    const policy = input.policyDefaults;
    const policyValue = policy ? read(policy.values, 'policy') : undefined;
    if (policy?.locked && policyValue !== undefined) return {
      value: policyValue, source: 'policy', groupConflict,
      lock: { organization: policy.organization, ...(policy.supportUrl ? { supportUrl: policy.supportUrl } : {}) },
    };
    if (requirement) return { ...requirement, groupConflict };
    function chooseFrom(startIndex: number): ManagedDefaultDecision<T> | Promise<ManagedDefaultDecision<T>> {
      for (let index = startIndex; index < layers.length; index += 1) {
        const layer = layers[index]!;
        if (retained && !isManagedSessionStartChoiceSourceV1(layer.source)) return { ...retained, lock: null, groupConflict };
        if (layer.source === 'group' && groupConflict) continue;
        const value = layer.readFailure && unavailable ? unavailable(layer.readFailure, layer.source)
          : layer.source === 'group' && unreadableGroupValue !== undefined ? unreadableGroupValue
            : layer.defaults ? read(layer.defaults, layer.source) : undefined;
        if (value !== undefined) return { value, source: layer.source, lock: null, groupConflict };
        if (readMember && layer.source === 'member' && !layer.readFailure) {
          return readMember().then(member => member === undefined ? chooseFrom(index + 1)
            : { value: member, source: 'member', lock: null, groupConflict });
        }
      }
      return { value: undefined, source: 'none', lock: null, groupConflict };
    }
    return chooseFrom(0);
  }
  return decide;
}

function isFreerMode(mode: AgentPermissionIntentV1, than: AgentPermissionIntentV1): boolean {
  return (resolvePermissionPrivilegeOrdinal(mode) ?? 0) > (resolvePermissionPrivilegeOrdinal(than) ?? 0);
}

function decideManagedSessionDefaults<Placement extends ManagedSessionRequestPlacementV1>(
  input: ResolveManagedSessionDefaultsInput<Placement>, projection: ManagedSessionDefaultsLayerProjectionV1<Placement>,
  admittedPlacement?: ResolvedManagedSessionDefaults<Placement>['placement'],
): ResolvedManagedSessionDefaults<Placement> {
  const decide = createManagedSessionFieldDecision(input, projection.layers);
  const { agentTarget, targetKey } = projection;
  const purposeKey = (value: z.infer<typeof ManagedConnectedServiceDefaultV1Schema>) =>
    qualifiedPurposeKey(value.purpose);
  const purposeKeys = new Set(projection.purposeKeys);
  const modelIdentity = (model: SessionModelSelectionV1 | SessionModelSelectionV2 | null) => model === null ? null : model.v === 1
    ? model.ref
    : projectSessionModelSelectionV2ToV1(model)?.ref ?? model.ref;
  const agentSandbox = resolveManagedAgentSandbox(input);
  const memberLevel = readApprovalInvolvementChoiceV1(projection.layers.find(layer => layer.source === 'member')?.defaults?.settings);
  const looser = (source: string, level: ApprovalInvolvementV1 | undefined) =>
    isSharedApprovalSourceV1(source) && loosensApprovalInvolvementV1(memberLevel, level);
  const decideLevel = (include: (source: string) => boolean) => decide((defaults, source) => {
    const level = source === 'parent' ? input.parentInvolvement === 'own_rules' ? undefined : input.parentInvolvement
      : readApprovalInvolvementChoiceV1(defaults.settings);
    return !include(source) || looser(source, level) ? undefined : level;
  });
  // What a Session asks reaches its helpers through its profile. Its level only keeps a saved one from replacing it.
  const savedLevel = decideLevel(source => source !== 'parent');
  const approvalInvolvement = savedLevel.value === undefined ? savedLevel : decideLevel(() => true);
  const { value: level, source: giver } = approvalInvolvement;
  const asks = level === 'ask';
  // A level the organization locks is an upper limit: a stricter mode and the chosen profile stay under it.
  const isLimit = approvalInvolvement.lock !== null;
  const chosen = decide((defaults, source) => defaults.approvalProfileId !== undefined ? defaults.approvalProfileId
    : asks && !isLimit && source === giver && giver !== 'parent' ? ASK_ME_APPROVAL_PROFILE_ID : undefined);
  const shared = decide((defaults, source) => isSharedApprovalSourceV1(source) ? defaults.approvalProfileId : undefined);
  const sharedAsk = decide((defaults, source) => (isSharedApprovalSourceV1(source) || source === 'policy')
    && readApprovalInvolvementChoiceV1(defaults.settings) === 'ask' ? ASK_ME_APPROVAL_PROFILE_ID : undefined);
  // Ask me goes on top of the profile a Team, Group or Project gives; it never takes that one's place.
  // The organization's goes on top of any profile, except one the organization itself locks.
  const onTop = chosen.value === ASK_ME_APPROVAL_PROFILE_ID
    || asks && (isLimit ? chosen.lock === null : isSharedApprovalSourceV1(chosen.source));
  const under = chosen.value === ASK_ME_APPROVAL_PROFILE_ID ? shared : chosen;
  const approval = !onTop ? chosen
    : under.value ? { ...under, value: buildAskMeApprovalProfileIdV1(under.value, sharedAsk.value ? 'team' : 'own') }
      : sharedAsk.value ? sharedAsk : chosen;
  const levelMode = (source: ManagedDefaultDecision<unknown>['source']) => {
    const native = level && APPROVAL_INVOLVEMENT_PERMISSION_MODES_V1[level];
    const ceiling = input.parentPermissionMode;
    return native && ceiling && (source === 'parent' || !isManagedSessionStartChoiceSourceV1(source))
      && isFreerMode(native, ceiling) ? ceiling : native;
  };
  const chosenMode = decide((defaults, source) => {
    if (looser(source, readApprovalInvolvementChoiceV1(defaults.settings))) return undefined;
    const mode = defaults.permissionModeByAgentTargetKey?.[targetKey];
    return mode !== undefined || isLimit || source !== giver ? mode : levelMode(source);
  });
  const limit = isLimit && chosenMode.lock === null ? levelMode('policy') : undefined;
  // No lock: a person may still pick a stricter mode.
  const permissionMode = limit && (chosenMode.value === undefined || isFreerMode(chosenMode.value, limit))
    ? { ...chosenMode, value: limit, source: 'policy' as const } : chosenMode;
  const approvalSource = approval.source === 'member' && input.memberApprovalProfileSource === 'machine' ? 'machine' : approval.source;
  return {
    agentTarget,
    startAsPresetId: decide((defaults, source) => source === 'personal-project' || source === 'project'
      ? defaults.startAsPresetId : undefined),
    subagentsCrewId: decide((defaults, source) => source === 'policy' ? undefined : defaults.subagentsCrewId),
    approvalInvolvement,
    approvalProfileId: { ...approval, source: approvalSource,
      // An Ask me the organization gives counts like a Team's: a person's saved Allowed does not answer it.
      teamOrGroupDerived: approval === sharedAsk || isSharedApprovalSourceV1(approvalSource) },
    placement: admittedPlacement ?? decide(defaults => defaults.placement),
    permissionMode,
    agentSandbox,
    model: decide(defaults => defaults.modelByAgentTargetKey?.[targetKey], (left, right) => sameStrictJsonValue(modelIdentity(left), modelIdentity(right))),
    connectedServices: [...purposeKeys].sort().map(key => decide(defaults =>
      defaults.connectedServicesByAgentTargetKey?.[targetKey]?.find(value => purposeKey(value) === key))),
  };
}

type ReadLeveledSettingMemberV1 = () => Promise<Readonly<{
  choices?: LeveledSettingChoicesV1;
  failure?: ActionExecuteFailure;
}>>;

function decideLeveledSettingV1<Value, Placement extends ManagedSessionRequestPlacementV1>(
  context: ManagedSessionDefaultsContext, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[], id: string,
  descriptor: LeveledSettingDescriptorV1<Value>, places?: readonly LeveledSettingTargetV1[],
  readMember?: undefined, sessionStartSetting?: SessionStartSettingsV1[string],
): LeveledSettingDecisionV1<Value>;
function decideLeveledSettingV1<Value, Placement extends ManagedSessionRequestPlacementV1>(
  context: ManagedSessionDefaultsContext, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[], id: string,
  descriptor: LeveledSettingDescriptorV1<Value>, places: readonly LeveledSettingTargetV1[] | undefined,
  readMember: ReadLeveledSettingMemberV1,
): LeveledSettingDecisionV1<Value> | Promise<LeveledSettingDecisionV1<Value>>;
function decideLeveledSettingV1<Value, Placement extends ManagedSessionRequestPlacementV1>(
  context: ManagedSessionDefaultsContext, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[], id: string,
  descriptor: LeveledSettingDescriptorV1<Value>, places?: readonly LeveledSettingTargetV1[],
  readMember?: ReadLeveledSettingMemberV1, sessionStartSetting?: SessionStartSettingsV1[string],
): LeveledSettingDecisionV1<Value> | Promise<LeveledSettingDecisionV1<Value>> {
  const teamEligible = !places || places.includes('team');
  const fixed = teamEligible ? readLeveledSettingChoiceV1(context.teamDefaults?.team.fixedSettings, id, descriptor) : undefined;
  const isQuotaChoice = id === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID;
  type Choice = LeveledSettingChoiceReadV1<Value> | { failure: ActionExecuteFailure };
  const teamLock = { organization: context.teamName ?? context.primaryTeamId ?? '' };
  const sessionStartTargets = sessionStartSetting && isLeveledSettingIdV1(id) ? LEVELED_SETTINGS_V1[id].sessionStartTargets : [];
  const retained = sessionStartSetting && sessionStartSetting.source !== 'default' && sessionStartTargets.length
    && (sessionStartSetting.fixed || sessionStartTargets.some(target => target === sessionStartSetting.source))
    ? { source: sessionStartSetting.source, value: descriptor.read(sessionStartSetting.value) }
    : undefined;
  const retainedLock = sessionStartSetting?.fixed && retained
    ? retained.source === 'policy' ? { organization: context.policyDefaults?.organization ?? '' } : teamLock
    : null;
  // Unread shared defaults supply no quota choice. A person's own unread choice may be to wait, and a known fixed one requires repair.
  const requiresTeamRead = teamEligible && (!isQuotaChoice || fixed !== undefined || (retainedLock && retained?.source !== 'policy'));
  const teamFailure = requiresTeamRead ? context.readFailures?.team : undefined;
  const teamNeedsRepair = requiresTeamRead && context.teamDefaultsStatus === 'repair_required';
  const requirement: Pick<ManagedDefaultDecision<Choice>, 'source' | 'value' | 'lock'> | undefined = teamFailure
    ? { source: 'team', value: { failure: teamFailure }, lock: fixed ? teamLock : retainedLock }
    : teamNeedsRepair ? { source: 'team', value: { ok: false }, lock: fixed ? teamLock : retainedLock }
      : fixed ? { source: 'team', value: fixed, lock: teamLock }
        : retained && retainedLock ? { ...retained, lock: retainedLock } : undefined;
  const eligibleLayers = places ? layers.filter(({ source }) => {
    if (source === 'personal-project' || source === 'project') return places.includes('project');
    if (source === 'home' || source === 'team' || source === 'group') return places.includes(source);
    if (source === 'preset') return descriptor.sessionStartTargets?.includes(source) === true;
    return true;
  }) : layers;
  const decision = createManagedSessionFieldDecision(context, eligibleLayers)<Choice>(
    (defaults, source) => {
      // A Preset can carry job settings. Crew row and Role setup cannot choose limit recovery.
      const agentSetup = source === 'crew-row' || source === 'role';
      if (descriptor.scope === 'job' && (defaults.agentLocal || isQuotaChoice && agentSetup)) {
        return undefined;
      }
      return readLeveledSettingChoiceV1(defaults.settings, id, descriptor, source === 'member');
    },
    sameStrictJsonValue, (failure, source) => isQuotaChoice && source !== 'member' ? undefined : { failure }, requirement,
    readMember && (async () => {
      const { choices, failure } = await readMember();
      return failure ? { failure } : readLeveledSettingChoiceV1(choices, id, descriptor, true);
    }), retained, id === 'coordinationWorkAtOnce' ? choice => 'ok' in choice && !choice.ok : undefined);
  const project = ({ value: choice, source, lock, groupConflict }: ManagedDefaultDecision<Choice>): LeveledSettingDecisionV1<Value> => {
    if (!choice || source === 'none' || source === 'explicit' || source === 'machine') return {
      status: 'available', value: descriptor.defaultValue,
      source: 'default', lock, groupConflict,
    };
    if ('failure' in choice) return { status: 'unavailable', source, lock, groupConflict, failure: choice.failure };
    return choice.ok ? { status: 'available', value: choice.value, source, lock, groupConflict }
      : { status: 'repair_required', source, lock, groupConflict };
  };
  return decision instanceof Promise ? decision.then(project) : project(decision);
}

type ResolveLeveledSettingInputV1 = ManagedSessionDefaultsContext & Readonly<{
  nearer?: readonly LeveledSettingNearerLayerV1[];
  inheritBelowProjectScope?: 'personal-project' | 'project';
}>;

function projectLeveledSettingLayersV1(input: ResolveLeveledSettingInputV1) {
  const nearerChoices = Object.fromEntries(input.nearer?.map(({ source, settings, agentLocal }) =>
    [source, { settings, agentLocal }]) ?? []);
  return projectManagedSessionDefaultsLayers({ ...input, agentTargetKey: '', nearerChoices }).layers;
}

/** Which value of one work setting counts, including the result if the edited Project clears its choice. */
export function resolveLeveledSettingV1<Value>(input: ResolveLeveledSettingInputV1 & Readonly<{
  id: string; descriptor: LeveledSettingDescriptorV1<Value>; readMember: ReadLeveledSettingMemberV1;
}>): Promise<LeveledSettingDecisionV1<Value>>;
export function resolveLeveledSettingV1<Value>(input: ResolveLeveledSettingInputV1 & Readonly<{
  id: string; descriptor: LeveledSettingDescriptorV1<Value>; readMember?: never;
}>): LeveledSettingDecisionV1<Value>;
export function resolveLeveledSettingV1<Id extends LeveledSettingIdV1>(input: ResolveLeveledSettingInputV1 & Readonly<{
  id: Id; sessionStartSetting?: SessionStartSettingsV1[string];
}>): LeveledSettingDecisionV1<LeveledSettingValueV1<Id>>;
export function resolveLeveledSettingV1(input: ResolveLeveledSettingInputV1 & (
  Readonly<{ id: string; descriptor: LeveledSettingDescriptorV1<unknown>; readMember?: ReadLeveledSettingMemberV1 }>
  | Readonly<{ id: LeveledSettingIdV1; sessionStartSetting?: SessionStartSettingsV1[string] }>
)): LeveledSettingDecisionV1<unknown> | Promise<LeveledSettingDecisionV1<unknown>> {
  const descriptor = 'descriptor' in input ? input.descriptor : LEVELED_SETTINGS_V1[input.id];
  // Bundled settings retain the existing layer contract, including fields with no editor targets.
  const places = isLeveledSettingIdV1(input.id) ? undefined : descriptor.settingsTargets;
  const layers = projectLeveledSettingLayersV1(input);
  if ('descriptor' in input && input.readMember) {
    return Promise.resolve(decideLeveledSettingV1(input, layers, input.id, descriptor, places, input.readMember));
  }
  return decideLeveledSettingV1(input, layers, input.id, descriptor, places, undefined,
    'descriptor' in input ? undefined : input.sessionStartSetting);
}

type SessionBirthSettingOptions = Readonly<{
  record?: Readonly<{ admitted?: SessionStartSettingsV1 }>;
  readWorkStart?: boolean;
  workStartDecisions?: WorkStartSettingDecisionsV1;
  /** Only the receiving Machine's own fixed policy can supersede an admission. */
  receiverPolicy?: ManagedSessionDefaultsContext['policyDefaults'];
}>;

export type LeveledSettingStartIssueV1 = Exclude<LeveledSettingDecisionV1<unknown>, { status: 'available' }>;

/** Keep the deciding issue for the caller's notice. A known fixed choice cannot be defaulted. */
export function readLeveledSettingStartValueV1<Value>(decision: LeveledSettingDecisionV1<Value>, ordinaryValue: Value):
  | Readonly<{ ok: true; value: Value; issue?: LeveledSettingStartIssueV1 }>
  | Readonly<{ ok: false; issue: LeveledSettingStartIssueV1 }> {
  if (decision.status === 'available') return { ok: true, value: decision.value };
  return decision.lock ? { ok: false, issue: decision } : { ok: true, value: ordinaryValue, issue: decision };
}

/** What a refused start carries, whatever its error code: which setting could not be read, and who fixed it. */
const LeveledSettingStartRefusalV1Schema = lazyZodSchema(() => z.object({
  settingId: z.string().check(z.refine(id => isLeveledSettingIdV1(id) || parsePluginSettingsFieldQualifiedId(id) !== null)),
  source: LeveledSettingDecisionSourceV1Schema,
  organization: z.optional(z.string()),
}));
export type LeveledSettingStartRefusalV1 = Readonly<{
  settingId: string; source: LeveledSettingDecisionV1<unknown>['source']; organization?: string;
}>;

export function readLeveledSettingStartRefusalV1(details: unknown): LeveledSettingStartRefusalV1 | undefined {
  return LeveledSettingStartRefusalV1Schema.safeParse(details).data;
}

export function createLeveledSettingStartErrorV1(issue: LeveledSettingStartIssueV1, settingId?: string) {
  if (settingId !== undefined) {
    const failure: ActionExecuteFailure = issue.status === 'unavailable' ? issue.failure : {
      ok: false, errorCode: 'settings_repair_required', error: 'settings_repair_required', effectAttempted: false };
    return Object.assign(createActionExecuteFailureError({ ...failure, details: {
      ...readRecord(failure.details), settingId, source: issue.source,
      ...(issue.lock?.organization ? { organization: issue.lock.organization } : {}),
    } }), { settingSource: issue.source, settingId });
  }
  return issue.status === 'unavailable' ? createActionExecuteFailureError(issue.failure)
    : Object.assign(new Error('repair_required'), { code: 'repair_required' });
}

function decideSessionBirthSettingsV1<Placement extends ManagedSessionRequestPlacementV1>(
  input: SessionBirthSettingsInput,
  layers: readonly ManagedSessionDefaultsLayerV1<Placement>[],
  admitted?: Partial<SessionBirthSettingAdmission>,
  options?: SessionBirthSettingOptions,
): SessionBirthSettingAdmission & Readonly<{ startSettingsApplied?: SessionStartSettingsV1; workStartPreferencesV1?: WorkStartPreferencesV1 }> {
  const request = layers.find(layer => layer.source === 'request')?.defaults?.settings;
  const policy = options?.receiverPolicy;
  const decideBirthSetting = <Id extends typeof HELPER_QUIET_REPORT_SETTING_ID | typeof SESSION_MESSAGE_COLLECT_SETTING_ID | 'coordinationWorkAtOnce'>(
    id: Id, descriptor: LeveledSettingDescriptorV1<LeveledSettingValueV1<Id>>,
    prepared: LeveledSettingDecisionV1<LeveledSettingValueV1<Id>> | undefined,
  ): LeveledSettingDecisionV1<LeveledSettingValueV1<Id>> => {
    const fixed = policy?.locked ? readLeveledSettingChoiceV1(policy.values.settings, id) : undefined;
    if (!fixed) return prepared === undefined ? decideLeveledSettingV1(input, layers, id, descriptor) : prepared;

    const authored = readLeveledSettingChoiceV1(request, id);
    if (fixed.ok && authored && (!authored.ok || !sameStrictJsonValue(authored.value, fixed.value))) {
      const error = new OrganizationPolicyActionError('organization_policy_locked', 'sessionDefaults.settings.' + id);
      throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.message, effectAttempted: false });
    }
    return decideLeveledSettingV1({ ...input, policyDefaults: policy }, layers, id, descriptor);
  };

  const quietReport = decideBirthSetting(HELPER_QUIET_REPORT_SETTING_ID,
    LEVELED_SETTINGS_V1[HELPER_QUIET_REPORT_SETTING_ID], admitted?.quietReport);
  const sessionMessageCollect = admitted?.sessionMessageCollect === null ? null
    : decideBirthSetting(SESSION_MESSAGE_COLLECT_SETTING_ID,
      LEVELED_SETTINGS_V1[SESSION_MESSAGE_COLLECT_SETTING_ID], admitted?.sessionMessageCollect);
  const capacityRecord = options?.record?.admitted?.coordinationWorkAtOnce;
  const capacityValue = readLeveledSettingChoiceV1(
    capacityRecord && { coordinationWorkAtOnce: capacityRecord.value }, 'coordinationWorkAtOnce',
  );
  const preparedCapacity = capacityRecord && capacityValue?.ok
    ? { status: 'available' as const, source: capacityRecord.source, value: capacityValue.value, lock: null, groupConflict: false }
    : undefined;
  const capacityFixed = policy?.locked && readLeveledSettingChoiceV1(policy.values.settings, 'coordinationWorkAtOnce');
  const workCapacity = admitted?.workCapacity === null ? null
    : options?.record?.admitted && !preparedCapacity && !capacityFixed ? null
      : decideBirthSetting('coordinationWorkAtOnce', LEVELED_SETTINGS_V1.coordinationWorkAtOnce,
        preparedCapacity ?? admitted?.workCapacity);
  const workStart = options?.workStartDecisions ?? (options?.readWorkStart ? {
    coordinationBigWork: decideLeveledSettingV1(input, layers, 'coordinationBigWork', LEVELED_SETTINGS_V1.coordinationBigWork),
    coordinationSaveAsTasks: decideLeveledSettingV1(input, layers, 'coordinationSaveAsTasks', LEVELED_SETTINGS_V1.coordinationSaveAsTasks),
  } : undefined);
  const workStartPreferencesV1 = options?.readWorkStart && workStart ? projectWorkStartPreferencesV1(workStart) : undefined;
  const usageId = USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID;
  const usageDescriptor = LEVELED_SETTINGS_V1[usageId];
  const prepared = options?.record?.admitted;
  const usageLimitRecoveryPreference: UsageLimitRecoveryPreferenceDecisionV1 = prepared
    ? prepared[usageId]?.usageLimitRecoveryDecision ?? {
      status: 'available' as const, source: 'default' as const, value: usageDescriptor.defaultValue,
      groupConflict: false, lock: null,
    }
    : decideLeveledSettingV1(input, layers, usageId, usageDescriptor);
  const decisions = { quietReport, sessionMessageCollect, workCapacity, usageLimitRecoveryPreference };
  const startSettingsApplied = options?.record && projectSessionStartSettingsV1(input, layers, decisions, prepared, workStart);
  return { ...decisions, ...(startSettingsApplied ? { startSettingsApplied } : {}),
    ...(workStartPreferencesV1 ? { workStartPreferencesV1 } : {}) };
}

function projectSessionStartSettingsV1<Placement extends ManagedSessionRequestPlacementV1>(
  context: ManagedSessionDefaultsContext, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[],
  birth: SessionBirthSettingAdmission, prepared?: SessionStartSettingsV1, workStart?: WorkStartSettingDecisionsV1,
): SessionStartSettingsV1 | undefined {
  const values: SessionStartSettingsV1 = {};
  for (const id of LEVELED_SETTING_IDS_V1) {
    if (id === APPROVAL_INVOLVEMENT_SETTING_ID) continue;
    if (id === USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID) {
      const decision = birth.usageLimitRecoveryPreference;
      if (decision.status === 'available' && decision.source === 'default') continue;
      values[id] = {
        value: decision.status === 'available' ? decision.value : null,
        source: decision.source,
        ...(decision.lock ? { fixed: true } : {}),
        usageLimitRecoveryDecision: decision,
      };
      continue;
    }
    const workDecision = id === 'coordinationBigWork' || id === 'coordinationSaveAsTasks' ? workStart?.[id] : undefined;
    if (prepared && !workDecision && id !== HELPER_QUIET_REPORT_SETTING_ID && id !== SESSION_MESSAGE_COLLECT_SETTING_ID && id !== 'coordinationWorkAtOnce') {
      const admitted = prepared[id];
      if (admitted && admitted.source !== 'default') values[id] = admitted;
      continue;
    }
    const decision = workDecision ?? (id === HELPER_QUIET_REPORT_SETTING_ID ? birth.quietReport
      : id === SESSION_MESSAGE_COLLECT_SETTING_ID ? birth.sessionMessageCollect : id === 'coordinationWorkAtOnce' ? birth.workCapacity
        : decideLeveledSettingV1<JsonValue, Placement>(context, layers, id, LEVELED_SETTINGS_V1[id]));
    if (!decision || decision.source === 'default') continue;
    if (decision.status === 'available') {
      values[id] = { value: decision.value, source: decision.source, ...(decision.lock || (id === 'coordinationWorkAtOnce' && prepared?.[id]?.fixed) ? { fixed: true } : {}) };
    } else if (decision.status === 'repair_required' && LEVELED_SETTINGS_V1[id].sessionStartTargets.length
      && (decision.lock || LEVELED_SETTINGS_V1[id].sessionStartTargets.some(target => target === decision.source))) {
      // As with an unreadable stored Account choice, bare null is invalid for these object-valued settings.
      values[id] = { value: null, source: decision.source, ...(decision.lock ? { fixed: true } : {}) };
    }
  }
  return Object.keys(values).length ? values : undefined;
}

/** A launch without routed Session setup can use the same agent-setting layers. */
type SessionBirthSettingsInput = ResolveLeveledSettingInputV1 & Readonly<{
  rawAccountSettings?: Readonly<Record<string, unknown>> | null;
}>;

export function resolveSessionBirthSettingsV1(input: SessionBirthSettingsInput, admitted: Partial<SessionBirthSettingAdmission>,
  options?: SessionBirthSettingOptions): ReturnType<typeof decideSessionBirthSettingsV1>;
export function resolveSessionBirthSettingsV1(input: SessionBirthSettingsInput): SessionBirthSettingDecisions;
export function resolveSessionBirthSettingsV1(input: SessionBirthSettingsInput, admitted?: Partial<SessionBirthSettingAdmission>,
  options?: SessionBirthSettingOptions) {
  const context = input.rawAccountSettings == null ? input : { ...input, memberDefaults: { ...input.memberDefaults,
    settings: projectStoredAccountLeveledSettingsV1(input.rawAccountSettings),
  } };
  return decideSessionBirthSettingsV1(context, projectLeveledSettingLayersV1(context), admitted, options);
}

export function projectSessionBirthWorkCapacityLimitV1(
  decision: SessionBirthWorkCapacityDecisionV1 | null | undefined,
): number | null | undefined {
  if (decision?.status === 'available' && decision.source !== 'default') return decision.value.limit;
  return undefined;
}

/** The editor's clear result: the same resolver, with its edited project layer
 * and higher personal layer excluded at the canonical projection. */
export function resolveInheritedManagedSessionDefaults(input: ManagedSessionDefaultsContext & ManagedAgentSandboxContext & Readonly<{
  scope: 'personal-project' | 'project';
  names: ManagedDefaultSourceNamesV1;
  agentTarget?: AgentExecutionTargetV1;
}>): ResolvedInheritedManagedSessionDefaults {
  const resolved = resolveManagedSessionDefaults({ ...input,
    inheritBelowProjectScope: input.scope,
    agentTargetKey: input.agentTarget ? buildBackendTargetKeyV2(input.agentTarget) : '',
    ...(input.agentTarget ? { explicitChoices: { defaultAgentTarget: input.agentTarget } } : {}),
  });
  const names = input.names;
  return {
    agentTarget: { ...resolved.agentTarget, names },
    startAsPresetId: { ...resolved.startAsPresetId, names },
    subagentsCrewId: { ...resolved.subagentsCrewId, names },
    approvalProfileId: { ...resolved.approvalProfileId, names },
    approvalInvolvement: { ...resolved.approvalInvolvement, names },
    placement: { ...resolved.placement, names },
    permissionMode: { ...resolved.permissionMode, names },
    agentSandbox: { ...resolved.agentSandbox, names },
    model: { ...resolved.model, names },
    connectedServices: resolved.connectedServices.map(decision => ({ ...decision, names })),
  };
}

export type ManagedSessionDefaultsContextInput = Readonly<{
  /** Captured selected-scope read, completed after placement chooses its Machine. */
  context?: ManagedSessionDefaultsContext;
  team?: Readonly<{
    id: string;
    name?: string;
    policy: Readonly<{ managedDefaults?: ManagedDefaultsV1 | null; homeDefaults?: ManagedSessionDefaultsV1 | null;
      managedDefaultsStatus?: 'available' | 'repair_required' }>;
    managedDefaultsGroupIds?: readonly string[];
  }> | null;
  home?: ManagedSessionDefaultsV1 | null;
  policy?: ManagedSessionDefaultsContext['policyDefaults'];
  memberDefaults?: ManagedSessionDefaultsV1 | null;
  creationMachineApprovalProfileId?: string | null;
  personalDefaultsRow?: ProjectSessionDefaultsV1 | null;
  projectSourceDefaults?: Readonly<{
    sourceId: string;
    owner: Readonly<{ kind: 'team'; teamId: string } | { kind: 'account'; accountId: string }>;
    defaults: ProjectSessionDefaultsV1 | null;
  }> | null;
  primaryTeamId?: string | null;
  sharedTeamIds?: readonly string[];
}>;

/** Project the shared Teams from admitted Session access for the existing Team selector. */
export function projectSessionDefaultsSharedTeamIdsV1(
  access: Readonly<{ sources?: import('../sessions/access/sessionEffectiveAccessV1.js').SessionEffectiveAccessV1['sources'] }> | null | undefined,
): string[] | undefined {
  return access?.sources?.flatMap(source => 'teamId' in source ? [source.teamId] : []);
}

/** Select the launch Team once; transport loaders use this owner before reading its projection. */
export function resolveManagedSessionDefaultsTeamId(input: Pick<ManagedSessionDefaultsContextInput,
  'primaryTeamId' | 'projectSourceDefaults' | 'sharedTeamIds'> & Pick<ManagedSessionDefaultsContext, 'readFailures'>): string | null {
  if (input.primaryTeamId) return input.primaryTeamId;
  if (input.readFailures?.project) return null;
  if (input.projectSourceDefaults?.owner.kind === 'team') return input.projectSourceDefaults.owner.teamId;
  const shared = [...new Set(input.sharedTeamIds ?? [])];
  return shared.length === 1 ? shared[0]! : null;
}

/** Assemble admitted projections without transport, resource acquisition or a second precedence order. */
/** A helper that takes its lead's setup takes none of these places' start defaults, but their work settings count for it. */
export function projectLeveledSettingsContextV1(context: ManagedSessionDefaultsContext): ManagedSessionDefaultsContext {
  const pick = (defaults: Readonly<{ settings?: LeveledSettingChoicesV1 }> | null | undefined) =>
    defaults?.settings ? { settings: defaults.settings } : null;
  return {
    primaryTeamId: null,
    ...(context.readFailures ? { readFailures: context.readFailures } : {}),
    memberDefaults: pick(context.memberDefaults),
    personalProjectDefaults: pick(context.personalProjectDefaults),
    projectDefaults: pick(context.projectDefaults),
    teamDefaults: context.teamDefaults ? { team: { ...pick(context.teamDefaults.team),
      ...(context.teamDefaults.team.fixedSettings ? { fixedSettings: context.teamDefaults.team.fixedSettings } : {}) },
      groups: Object.fromEntries(Object.entries(context.teamDefaults.groups).map(([id, group]) => [id, pick(group) ?? {}])) } : null,
    ...(context.teamDefaultsStatus ? { teamDefaultsStatus: context.teamDefaultsStatus } : {}),
    ...(context.teamName ? { teamName: context.teamName } : {}),
    groupIds: context.groupIds,
    homeDefaults: pick(context.homeDefaults),
    policyDefaults: context.policyDefaults ?? null,
  };
}

export function buildManagedSessionDefaultsContext(input: ManagedSessionDefaultsContextInput): ManagedSessionDefaultsContext {
  const captured = input.context;
  const selectsTeam = input.primaryTeamId !== undefined || input.projectSourceDefaults !== undefined || input.sharedTeamIds !== undefined;
  const primaryTeamId = selectsTeam ? resolveManagedSessionDefaultsTeamId(input) : captured?.primaryTeamId ?? null;
  const team = input.team?.id === primaryTeamId ? input.team : null;
  const retainedTeam = captured?.primaryTeamId === primaryTeamId ? captured : undefined;
  const teamName = input.team === undefined ? retainedTeam?.teamName : team?.name;
  const teamDefaultsStatus = input.team === undefined ? retainedTeam?.teamDefaultsStatus : team?.policy.managedDefaultsStatus;
  const memberDefaults = input.memberDefaults === undefined ? captured?.memberDefaults : input.memberDefaults;
  const machineFilled = memberDefaults?.approvalProfileId === undefined
    && input.creationMachineApprovalProfileId !== undefined && input.creationMachineApprovalProfileId !== null;
  const memberApprovalProfileSource = machineFilled ? 'machine'
    : input.memberDefaults === undefined ? captured?.memberApprovalProfileSource : undefined;
  return {
    primaryTeamId,
    ...(captured?.readFailures ? { readFailures: captured.readFailures } : {}),
    memberDefaults: machineFilled ? { ...memberDefaults, approvalProfileId: input.creationMachineApprovalProfileId }
      : memberDefaults ?? null,
    ...(memberApprovalProfileSource ? { memberApprovalProfileSource } : {}),
    personalProjectDefaults: input.personalDefaultsRow === undefined ? captured?.personalProjectDefaults ?? null : input.personalDefaultsRow,
    projectDefaults: input.projectSourceDefaults === undefined ? captured?.projectDefaults ?? null : input.projectSourceDefaults?.defaults ?? null,
    teamDefaults: input.team === undefined ? retainedTeam?.teamDefaults ?? null : team?.policy.managedDefaults ?? null,
    ...(teamDefaultsStatus === 'repair_required' ? { teamDefaultsStatus } : {}),
    ...(teamName === undefined ? {} : { teamName }),
    groupIds: input.team === undefined ? retainedTeam?.groupIds ?? [] : team?.managedDefaultsGroupIds ?? [],
    homeDefaults: (team ? team.policy.homeDefaults : input.home === undefined ? captured?.homeDefaults : input.home) ?? null,
    policyDefaults: input.policy === undefined ? captured?.policyDefaults ?? null : input.policy,
  };
}
