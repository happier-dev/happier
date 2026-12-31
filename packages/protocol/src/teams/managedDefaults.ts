import { projectWorkStartPreferencesV1, type WorkStartSettingDecisionsV1 } from '../sessions/workStartPreferencesV1.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionAutomationNoticesV1Schema, ActionExecuteFailureSchema, createActionExecuteFailureError,
  type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import type { SessionModelSelectionV1 } from '../providers/selection/v1.js';
import { projectSessionModelSelectionV2ToV1, type SessionModelSelectionV2 } from '../providers/selection/v2.js';
import { qualifiedPurposeKey } from '../connect/connectedAccountPurposeBindings.js';
import { readRecord } from '../inputs/inputRecords.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import type { AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ProjectSessionDefaultsV1Schema, type ProjectSessionDefaultsV1 } from '../projects/projectSessionDefaultsV1.js';
import type { MachineIsolationPolicyV1, MachineIsolationV1 } from '../machines/machineIsolationV1.js';
import type { SessionPlacementSelectionV1, SessionSpawnPresetPlacementV1 } from '../sessions/creation/sessionPlacementSelectionV1.js';
import { OrganizationPolicyActionError } from '../organizationPolicy/organizationPolicyV1.js';
import type { SessionStartSettingsV1 } from '../sessions/creation/sessionStartProvenanceV1.js';
import { HELPER_QUIET_REPORT_SETTING_ID, LEVELED_SETTING_IDS_V1, LEVELED_SETTINGS_V1, SESSION_MESSAGE_COLLECT_SETTING_ID,
  isLeveledSettingIdV1, LeveledSettingChoicesV1Schema, type SessionMessageCollectV1, type SessionMessageCollectBirthV1, readLeveledSettingChoiceV1, type LeveledSettingChoicesV1, type LeveledSettingIdV1,
  type LeveledSettingValueV1 } from './leveledSettingsV1.js';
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
export { LEVELED_SETTING_IDS_V1, LEVELED_SETTINGS_V1, isLeveledSettingIdV1, readLeveledSettingChoiceV1, projectStoredAccountLeveledSettingsV1 } from './leveledSettingsV1.js';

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
export type LeveledSettingNearerLayerV1 = Readonly<{
  source: LeveledSettingNearerSourceV1;
  settings: LeveledSettingChoicesV1 | undefined;
  /** This choice belongs to the helper's setup, outside the enclosing job's choices. */
  agentLocal?: true;
}>;
type ManagedSessionNearerChoicesV1<Placement extends ManagedSessionRequestPlacementV1> =
  Partial<Record<LeveledSettingNearerSourceV1, ManagedSessionExplicitChoicesV1<Placement> & {
    /** A Role may name an unavailable key; keep its place until routing can refuse it. */
    defaultAgentTargetKey?: string;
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

/** The accepted Workflow keeps each choice or the typed reason it could not be applied. */
export const AcceptedHelperQuietReportV1Schema = lazyZodSchema(() => z.union([
  AvailableHelperQuietReportV1Schema, ...unappliedLeveledSettingArmsV1(),
]));
export const AcceptedSessionMessageCollectV1Schema = lazyZodSchema(() => z.union([
  z.extend(AvailableSessionMessageCollectV1Schema, { status: z.literal('available') }),
  ...unappliedLeveledSettingArmsV1(),
]));

export type SessionMessageCollectDecisionV1 = LeveledSettingDecisionV1<SessionMessageCollectV1>;

type SessionBirthSettingDecisions = Readonly<{
  quietReport: LeveledSettingDecisionV1<LeveledSettingValueV1<typeof HELPER_QUIET_REPORT_SETTING_ID>>;
  sessionMessageCollect: SessionMessageCollectDecisionV1;
}>;

type SessionBirthSettingAdmission = Omit<SessionBirthSettingDecisions, 'sessionMessageCollect'> & Readonly<{
  sessionMessageCollect: SessionMessageCollectDecisionV1 | null;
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
    & Pick<ProjectSessionDefaultsV1, 'startAsPresetId'> & { defaultAgentTargetKey?: string }) | null;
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
  return {
    agentTarget: projection.agentTarget,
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
    }>) => {
      const targetKey = projection.agentTarget.value ? projection.targetKey : completion.accountTargetKey ?? projection.targetKey;
      const earlier = projection.layers.filter(layer => !nearerSourcesV1.some(source => source === layer.source));
      const nearer = nearerSourcesV1.flatMap(source => {
        const before = input.nearerChoices?.[source];
        const after = completion.nearerChoices?.[source];
        return before || after ? [{ source, defaults: { ...before, ...after } }] : [];
      });
      const layers = [
        { source: 'explicit' as const, defaults: { ...input.explicitChoices, ...completion.choices } }, ...nearer,
        ...earlier.slice(1).map(layer => layer.source === 'member' && completion.member
          ? { ...layer, defaults: completion.member.memberDefaults ?? null } : layer),
      ];
      const context = { ...input, ...completion.member };
      const admitted = { quietReport: completion.admittedQuietReport, sessionMessageCollect: completion.admittedSessionMessageCollect };
      const record = { admitted: completion.admittedStartSettingsApplied };
      const birthSettings = completion.birthSettingsDefaults
        ? resolveSessionBirthSettingsV1({
          ...completion.birthSettingsDefaults,
          nearer: nearer.map(({ source, defaults }) => ({ source, settings: defaults.settings })),
        }, admitted, { record, readWorkStart: completion.readWorkStart })
        : decideSessionBirthSettingsV1(context, layers, admitted, { record, readWorkStart: completion.readWorkStart });
      return { ...decideManagedSessionDefaults(context, {
        layers, targetKey, agentTarget: projection.agentTarget, purposeKeys: collectManagedPurposeKeys(layers, targetKey),
      }, placement), ...birthSettings };
    },
  };
}

function createManagedSessionFieldDecision<Placement extends ManagedSessionRequestPlacementV1>(
  input: Pick<ManagedSessionDefaultsContext, 'policyDefaults'>, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[],
) {
  type Layer = ManagedSessionDefaultsLayerV1<Placement>;
  const groups = layers.filter(layer => layer.source === 'group').flatMap(layer => layer.defaults ? [layer.defaults] : []);
  return function decide<T>(read: (defaults: NonNullable<Layer['defaults']>, source: Layer['source']) => T | undefined,
    equal: (left: T, right: T) => boolean = sameStrictJsonValue,
    unavailable?: (failure: ActionExecuteFailure, source: Layer['source']) => T | undefined,
    requirement?: Pick<ManagedDefaultDecision<T>, 'source' | 'value' | 'lock'>,
    retained?: Pick<ManagedDefaultDecision<T>, 'source' | 'value'>,
  ): ManagedDefaultDecision<T> {
    const groupValues = groups.flatMap(group => { const value = read(group, 'group'); return value === undefined ? [] : [value]; });
    const first = groupValues[0];
    const groupConflict = first !== undefined && groupValues.some(value => !equal(first, value));
    const policy = input.policyDefaults;
    const policyValue = policy ? read(policy.values, 'policy') : undefined;
    if (policy?.locked && policyValue !== undefined) return {
      value: policyValue, source: 'policy', groupConflict,
      lock: { organization: policy.organization, ...(policy.supportUrl ? { supportUrl: policy.supportUrl } : {}) },
    };
    if (requirement) return { ...requirement, groupConflict };
    for (const layer of layers) {
      if (retained && !isManagedSessionStartChoiceSourceV1(layer.source)) return { ...retained, lock: null, groupConflict };
      if (layer.source === 'group' && groupConflict) continue;
      const value = layer.readFailure && unavailable ? unavailable(layer.readFailure, layer.source)
        : layer.defaults ? read(layer.defaults, layer.source) : undefined;
      if (value !== undefined) return { value, source: layer.source, lock: null, groupConflict };
    }
    return { value: undefined, source: 'none', lock: null, groupConflict };
  }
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
  const approval = decide(defaults => defaults.approvalProfileId);
  const approvalSource = approval.source === 'member' && input.memberApprovalProfileSource === 'machine' ? 'machine' : approval.source;
  return {
    agentTarget,
    startAsPresetId: decide((defaults, source) => source === 'personal-project' || source === 'project'
      ? defaults.startAsPresetId : undefined),
    subagentsCrewId: decide((defaults, source) => source === 'policy' ? undefined : defaults.subagentsCrewId),
    approvalProfileId: { ...approval, source: approvalSource,
      teamOrGroupDerived: approvalSource === 'project' || approvalSource === 'team' || approvalSource === 'group' },
    placement: admittedPlacement ?? decide(defaults => defaults.placement),
    permissionMode: decide(defaults => defaults.permissionModeByAgentTargetKey?.[targetKey]),
    agentSandbox,
    model: decide(defaults => defaults.modelByAgentTargetKey?.[targetKey], (left, right) => sameStrictJsonValue(modelIdentity(left), modelIdentity(right))),
    connectedServices: [...purposeKeys].sort().map(key => decide(defaults =>
      defaults.connectedServicesByAgentTargetKey?.[targetKey]?.find(value => purposeKey(value) === key))),
  };
}

function decideLeveledSettingV1<Id extends LeveledSettingIdV1, Placement extends ManagedSessionRequestPlacementV1>(
  context: ManagedSessionDefaultsContext, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[], id: Id,
  sessionStartSetting?: SessionStartSettingsV1[string],
): LeveledSettingDecisionV1<LeveledSettingValueV1<Id>> {
  const fixed = readLeveledSettingChoiceV1(context.teamDefaults?.team.fixedSettings, id);
  const teamFailure = context.readFailures?.team;
  const teamNeedsRepair = context.teamDefaultsStatus === 'repair_required';
  type Choice = NonNullable<ReturnType<typeof readLeveledSettingChoiceV1<Id>>> | { failure: ActionExecuteFailure };
  const teamLock = { organization: context.teamName ?? context.primaryTeamId ?? '' };
  const { sessionStartTargets } = LEVELED_SETTINGS_V1[id];
  const retained = sessionStartSetting && sessionStartSetting.source !== 'default' && sessionStartTargets.length
    && (sessionStartSetting.fixed || sessionStartTargets.some(target => target === sessionStartSetting.source))
    ? { source: sessionStartSetting.source, value: readLeveledSettingChoiceV1({ [id]: sessionStartSetting.value }, id) }
    : undefined;
  const retainedLock = sessionStartSetting?.fixed && retained
    ? retained.source === 'policy' ? { organization: context.policyDefaults?.organization ?? '' } : teamLock
    : null;
  const requirement = teamFailure ? { source: 'team' as const, value: { failure: teamFailure }, lock: fixed ? teamLock : retainedLock }
    : teamNeedsRepair ? { source: 'team' as const, value: { ok: false as const }, lock: fixed ? teamLock : retainedLock }
      : fixed ? { source: 'team' as const, value: fixed, lock: teamLock }
        : retained && retainedLock ? { ...retained, lock: retainedLock } : undefined;
  const { value: choice, source, lock, groupConflict } = createManagedSessionFieldDecision(context, layers)<Choice>(
    defaults => readLeveledSettingChoiceV1(defaults.settings, id),
    sameStrictJsonValue, failure => ({ failure }), requirement, retained);
  if (!choice || source === 'none' || source === 'explicit' || source === 'machine') return {
    status: 'available', value: LEVELED_SETTINGS_V1[id].defaultValue as LeveledSettingValueV1<Id>,
    source: 'default', lock, groupConflict,
  };
  if ('failure' in choice) return { status: 'unavailable', source, lock, groupConflict, failure: choice.failure };
  return choice.ok ? { status: 'available', value: choice.value, source, lock, groupConflict }
    : { status: 'repair_required', source, lock, groupConflict };
}

type LeveledSettingResolutionInput = ManagedSessionDefaultsContext & Readonly<{
  nearer?: readonly LeveledSettingNearerLayerV1[];
  inheritBelowProjectScope?: 'personal-project' | 'project';
}>;

function projectLeveledSettingLayersV1(input: LeveledSettingResolutionInput, scope: 'job' | 'agent') {
  const nearerChoices = Object.fromEntries(input.nearer?.flatMap(({ source, settings, agentLocal }) =>
    agentLocal && scope === 'job' ? [] : [[source, { settings }]]) ?? []);
  return projectManagedSessionDefaultsLayers({ ...input, agentTargetKey: '', nearerChoices }).layers;
}

/** Which value of one work setting counts, including the result if the edited Project clears its choice. */
export function resolveLeveledSettingV1<Id extends LeveledSettingIdV1>(input: LeveledSettingResolutionInput & Readonly<{
  id: Id;
  sessionStartSetting?: SessionStartSettingsV1[string];
}>): LeveledSettingDecisionV1<LeveledSettingValueV1<Id>> {
  return decideLeveledSettingV1(input, projectLeveledSettingLayersV1(input, LEVELED_SETTINGS_V1[input.id].scope),
    input.id, input.sessionStartSetting);
}

type SessionBirthSettingOptions = Readonly<{
  record?: Readonly<{ admitted?: SessionStartSettingsV1 }>;
  readWorkStart?: boolean;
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
  settingId: z.string().check(z.refine(isLeveledSettingIdV1)),
  source: LeveledSettingDecisionSourceV1Schema,
  organization: z.optional(z.string()),
}));
export type LeveledSettingStartRefusalV1 = Readonly<{
  settingId: LeveledSettingIdV1; source: LeveledSettingDecisionV1<unknown>['source']; organization?: string;
}>;

export function readLeveledSettingStartRefusalV1(details: unknown): LeveledSettingStartRefusalV1 | undefined {
  const read = LeveledSettingStartRefusalV1Schema.safeParse(details).data;
  return read && isLeveledSettingIdV1(read.settingId) ? { ...read, settingId: read.settingId } : undefined;
}

export function createLeveledSettingStartErrorV1(issue: LeveledSettingStartIssueV1, settingId?: LeveledSettingIdV1) {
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
  input: ManagedSessionDefaultsContext,
  layers: readonly ManagedSessionDefaultsLayerV1<Placement>[],
  admitted?: Partial<SessionBirthSettingAdmission>,
  options?: SessionBirthSettingOptions,
) {
  const request = layers.find(layer => layer.source === 'request')?.defaults?.settings;
  const policy = options?.receiverPolicy;
  const decideBirthSetting = <Id extends typeof HELPER_QUIET_REPORT_SETTING_ID | typeof SESSION_MESSAGE_COLLECT_SETTING_ID>(
    id: Id, prepared: LeveledSettingDecisionV1<LeveledSettingValueV1<Id>> | undefined,
  ) => {
    const fixed = policy?.locked ? readLeveledSettingChoiceV1(policy.values.settings, id) : undefined;
    if (!fixed?.ok) return prepared === undefined ? decideLeveledSettingV1(input, layers, id) : prepared;

    const authored = readLeveledSettingChoiceV1(request, id);
    if (authored && (!authored.ok || !sameStrictJsonValue(authored.value, fixed.value))) {
      const error = new OrganizationPolicyActionError('organization_policy_locked', 'sessionDefaults.settings.' + id);
      throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.message, effectAttempted: false });
    }
    return decideLeveledSettingV1({ ...input, policyDefaults: policy }, layers, id);
  };

  const quietReport = decideBirthSetting(HELPER_QUIET_REPORT_SETTING_ID, admitted?.quietReport);
  const sessionMessageCollect = admitted?.sessionMessageCollect === null ? null
    : decideBirthSetting(SESSION_MESSAGE_COLLECT_SETTING_ID, admitted?.sessionMessageCollect);
  const workStart = options?.readWorkStart ? {
    coordinationBigWork: decideLeveledSettingV1(input, layers, 'coordinationBigWork'),
    coordinationSaveAsTasks: decideLeveledSettingV1(input, layers, 'coordinationSaveAsTasks'),
  } : undefined;
  const workStartPreferencesV1 = workStart && projectWorkStartPreferencesV1(workStart);
  const startSettingsApplied = options?.record && projectSessionStartSettingsV1(input, layers,
    { quietReport, sessionMessageCollect }, options.record.admitted, workStart);
  return { quietReport, sessionMessageCollect,
    ...(startSettingsApplied ? { startSettingsApplied } : {}),
    ...(workStartPreferencesV1 ? { workStartPreferencesV1 } : {}) };
}

function projectSessionStartSettingsV1<Placement extends ManagedSessionRequestPlacementV1>(
  context: ManagedSessionDefaultsContext, layers: readonly ManagedSessionDefaultsLayerV1<Placement>[],
  birth: SessionBirthSettingAdmission, prepared?: SessionStartSettingsV1, workStart?: WorkStartSettingDecisionsV1,
): SessionStartSettingsV1 | undefined {
  const values: SessionStartSettingsV1 = {};
  for (const id of LEVELED_SETTING_IDS_V1) {
    const workDecision = id === 'coordinationBigWork' || id === 'coordinationSaveAsTasks' ? workStart?.[id] : undefined;
    if (prepared && !workDecision && id !== HELPER_QUIET_REPORT_SETTING_ID && id !== SESSION_MESSAGE_COLLECT_SETTING_ID) {
      const admitted = prepared[id];
      if (admitted && admitted.source !== 'default') values[id] = admitted;
      continue;
    }
    const decision = workDecision ?? (id === HELPER_QUIET_REPORT_SETTING_ID ? birth.quietReport
      : id === SESSION_MESSAGE_COLLECT_SETTING_ID ? birth.sessionMessageCollect : decideLeveledSettingV1(context, layers, id));
    if (!decision || decision.source === 'default') continue;
    if (decision.status === 'available') {
      values[id] = { value: decision.value, source: decision.source, ...(decision.lock ? { fixed: true } : {}) };
    } else if (decision.status === 'repair_required' && LEVELED_SETTINGS_V1[id].sessionStartTargets.length
      && (decision.lock || LEVELED_SETTINGS_V1[id].sessionStartTargets.some(target => target === decision.source))) {
      // As with an unreadable stored Account choice, bare null is invalid for these object-valued settings.
      values[id] = { value: null, source: decision.source, ...(decision.lock ? { fixed: true } : {}) };
    }
  }
  return Object.keys(values).length ? values : undefined;
}

/** A launch without routed Session setup can use the same agent-setting layers. */
export function resolveSessionBirthSettingsV1(input: LeveledSettingResolutionInput, admitted: Partial<SessionBirthSettingAdmission>,
  options?: SessionBirthSettingOptions): ReturnType<typeof decideSessionBirthSettingsV1>;
export function resolveSessionBirthSettingsV1(input: LeveledSettingResolutionInput): SessionBirthSettingDecisions;
export function resolveSessionBirthSettingsV1(input: LeveledSettingResolutionInput, admitted?: Partial<SessionBirthSettingAdmission>,
  options?: SessionBirthSettingOptions) {
  return decideSessionBirthSettingsV1(input, projectLeveledSettingLayersV1(input, 'agent'), admitted, options);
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
  'primaryTeamId' | 'projectSourceDefaults' | 'sharedTeamIds'>): string | null {
  if (input.primaryTeamId) return input.primaryTeamId;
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
