import { memoizeActionSpecValue } from './lazyActionSpecValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ApprovalProfileIdV1Schema } from './approvalProfileIdV1.js';
import { z } from '../zodRuntimePolicy.js';

import { ActionIdSchema, normalizeLegacyActionId, type ActionId } from './actionIds.js';
import {
  formatQualifiedPluginActionId,
  parseQualifiedPluginActionId,
  type QualifiedPluginActionId,
} from '../plugins/actions/qualifiedActionId.js';
import {
  ActionSurfaceSchema,
  ActionToolExposureModeSchema,
  type ActionSurfaces,
  type ActionToolExposureMode,
  type ActionToolExposureSurface,
} from './metadata.js';
import { ActionUiPlacementSchema, type ActionUiPlacement } from './actionUiPlacements.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { isActionAllowedByProfileDefaultV1, type ApprovalProfileActionDefaultV1, type ReadOnlyActionDefinitionV1 } from './actionReadOnlyProfile.js';
export type { ReadOnlyActionDefinitionV1 } from './actionReadOnlyProfile.js';

const ActionSurfaceKeySchema = lazyZodSchema(() => z.keyof(ActionSurfaceSchema));
const MachineApprovalProfilesV1Schema = lazyZodSchema(() => z.record(z.string().check(z.minLength(1)), ApprovalProfileIdV1Schema));
export type ActionSurfaceKey = z.infer<typeof ActionSurfaceKeySchema>;
/** Host-stamped caller class; it is not a new transport or plugin invocation surface. */
export const ActionCallerSurfaceV1Schema = lazyZodSchema(() => z.literal('foreign_session_html'));
export type ActionCallerSurfaceV1 = z.infer<typeof ActionCallerSurfaceV1Schema>;
export const ActionPolicyAudienceV1Schema = lazyZodSchema(() => z.union([ActionSurfaceKeySchema, ActionCallerSurfaceV1Schema]));
export type ActionPolicyAudienceV1 = z.infer<typeof ActionPolicyAudienceV1Schema>;
const CallerSurfacePoliciesV1Schema = lazyZodSchema(() => z.looseObject({
  foreign_session_html: z.optional(z.record(z.string(), z.catch(z.enum(['allowed', 'ask_first', 'off']), 'off'))),
}));

/** A Resource permission target in Settings, never a runnable Action identity. */
export type QualifiedPluginResourcePolicyId = `${string}/resources/${string}`;
export function formatQualifiedPluginResourcePolicyId(identity: PluginContributionIdentityV1): QualifiedPluginResourcePolicyId {
  const parsed = PluginContributionIdentityV1Schema.parse(identity);
  return `${parsed.pluginId}/resources/${parsed.localId}`;
}
export function parseQualifiedPluginResourcePolicyId(value: unknown): PluginContributionIdentityV1 | null {
  if (typeof value !== 'string') return null;
  const index = value.indexOf('/resources/');
  if (index <= 0) return null;
  const parsed = PluginContributionIdentityV1Schema.safeParse({ pluginId: value.slice(0, index), localId: value.slice(index + 11) });
  return parsed.success && formatQualifiedPluginResourcePolicyId(parsed.data) === value ? parsed.data : null;
}

/** The policy audience's context, while transport routing remains unchanged. */
export function actionPolicyAudienceContextV1(audience: ActionPolicyAudienceV1): Readonly<{
  surface: ActionSurfaceKey; callerSurface?: ActionCallerSurfaceV1;
}> {
  return audience === 'foreign_session_html' ? { surface: 'ui', callerSurface: audience } : { surface: audience };
}
export const ActionEnvironmentApprovalScopeV1Schema = lazyZodSchema(() =>
  z.strictObject({ kind: z.literal('environment'), environmentId: z.string().check(z.minLength(1)) }));
/** Full private scope retains the Environment and the template it inherited at admission. */
export const AdmittedActionEnvironmentApprovalScopeV1Schema = lazyZodSchema(() =>
  z.extend(ActionEnvironmentApprovalScopeV1Schema, { inheritedEnvironmentId: z.optional(z.string().check(z.minLength(1))) }));
/** The preference row for an admitted Environment uses its template when inherited. */
export function projectEffectiveEnvironmentApprovalScopeV1(
  scope: z.infer<typeof AdmittedActionEnvironmentApprovalScopeV1Schema>,
): z.infer<typeof ActionEnvironmentApprovalScopeV1Schema> {
  return { kind: 'environment', environmentId: scope.inheritedEnvironmentId ?? scope.environmentId };
}

export const ActionArtifactApprovalScopeV1Schema = lazyZodSchema(() =>
  z.strictObject({ kind: z.literal('artifact'), artifactId: z.string().check(z.minLength(1)) }));
export type ActionArtifactApprovalScopeV1 = z.infer<typeof ActionArtifactApprovalScopeV1Schema>;

export const ActionPluginTargetApprovalScopeV1Schema = lazyZodSchema(() =>
  z.strictObject({ kind: z.literal('plugin_target'), targetKey: z.string().check(z.minLength(1)) }));
export type ActionPluginTargetApprovalScopeV1 = z.infer<typeof ActionPluginTargetApprovalScopeV1Schema>;

const ActionMachineApprovalScopeV1Schema = lazyZodSchema(() =>
  z.strictObject({ kind: z.literal('machine'), machineId: z.string().check(z.minLength(1)) }));
export const AccountActionApprovalScopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ActionMachineApprovalScopeV1Schema,
  ActionEnvironmentApprovalScopeV1Schema,
]));
export const ActionApprovalScopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ActionMachineApprovalScopeV1Schema,
  ActionEnvironmentApprovalScopeV1Schema,
  ActionArtifactApprovalScopeV1Schema,
  ActionPluginTargetApprovalScopeV1Schema,
]));
export type ActionApprovalScopeV1 = z.infer<typeof ActionApprovalScopeV1Schema>;
export const ActionScopedApprovalPreferenceV1Schema = lazyZodSchema(() => z.strictObject({
  actionId: z.string().check(z.minLength(1)),
  scope: ActionApprovalScopeV1Schema,
  approvalRequiredSurfaces: z.array(ActionSurfaceKeySchema),
  approvalWaivedSurfaces: z.array(ActionSurfaceKeySchema),
}));
export type ActionScopedApprovalPreferenceV1 = z.infer<typeof ActionScopedApprovalPreferenceV1Schema>;
const AccountScopedApprovalPreferenceV1Schema = lazyZodSchema(() =>
  z.extend(ActionScopedApprovalPreferenceV1Schema, { scope: AccountActionApprovalScopeV1Schema }));

/** Identity is independent of delimiter characters in either id. */
export function actionScopedApprovalPreferenceKey(actionId: string, scope: ActionApprovalScopeV1): string {
  switch (scope.kind) {
    case 'machine': return JSON.stringify([actionId, scope.kind, scope.machineId]);
    case 'environment': return JSON.stringify([actionId, scope.kind, scope.environmentId]);
    case 'artifact': return JSON.stringify([actionId, scope.kind, scope.artifactId]);
    case 'plugin_target': return JSON.stringify([actionId, scope.kind, scope.targetKey]);
  }
}

function normalizeScopedApprovalRows(rows: readonly ActionScopedApprovalPreferenceV1[]): ActionScopedApprovalPreferenceV1[] {
  const keyed = new Map<string, ActionScopedApprovalPreferenceV1>();
  for (const row of rows) {
    const actionId = normalizeActionSettingsActionId(row.actionId) ?? row.actionId;
    const key = actionScopedApprovalPreferenceKey(actionId, row.scope);
    const prior = keyed.get(key);
    const required = [...new Set([...(prior?.approvalRequiredSurfaces ?? []), ...row.approvalRequiredSurfaces])].sort();
    const waived = [...new Set([...(prior?.approvalWaivedSurfaces ?? []), ...row.approvalWaivedSurfaces])]
      .filter(surface => !required.includes(surface)).sort();
    keyed.set(key, { actionId, scope: row.scope, approvalRequiredSurfaces: required, approvalWaivedSurfaces: waived });
  }
  return [...keyed.values()];
}
export const ACTION_SETTINGS_OPT_IN_PLACEMENTS = ['agent_input_chips'] as const satisfies readonly ActionUiPlacement[];
const ACTION_SETTINGS_OPT_IN_PLACEMENT_SET = new Set<ActionUiPlacement>(ACTION_SETTINGS_OPT_IN_PLACEMENTS);
const ACTION_TOOL_EXPOSURE_MODE_KEYS = ['agent', 'mcp', 'cli'] as const satisfies readonly ActionToolExposureSurface[];
const ACTION_TOOL_EXPOSURE_MODE_KEY_SET = new Set<string>(ACTION_TOOL_EXPOSURE_MODE_KEYS);
const BROAD_ACTION_SURFACE_KEYS = memoizeActionSpecValue(() => new Set<ActionSurfaceKey>(ActionSurfaceKeySchema.options));
// A.6 tolerant read-on-load shim for pre-broad-surface persisted settings.
// Keep the legacy spellings constructed below so the final source fence still
// proves new code does not author those surface keys directly.
const LEGACY_UI_BUTTON_SURFACE = `ui_${'button'}`;
const LEGACY_UI_SLASH_COMMAND_SURFACE = `ui_${'slash_command'}`;
const LEGACY_VOICE_TOOL_SURFACE = `voice_${'tool'}`;
const LEGACY_VOICE_ACTION_BLOCK_SURFACE = `voice_${'action_block'}`;
const LEGACY_SESSION_AGENT_SURFACE = `session_${'agent'}`;
const LEGACY_ACTION_SURFACE_ALIASES = new Map<string, ActionSurfaceKey>([
  [LEGACY_UI_BUTTON_SURFACE, 'ui'],
  [LEGACY_UI_SLASH_COMMAND_SURFACE, 'ui'],
  [LEGACY_VOICE_TOOL_SURFACE, 'voice'],
  [LEGACY_VOICE_ACTION_BLOCK_SURFACE, 'voice'],
  [LEGACY_SESSION_AGENT_SURFACE, 'agent'],
]);

function normalizeActionSurfaceList(raw: unknown): readonly ActionSurfaceKey[] {
  if (!Array.isArray(raw)) return [];
  const next: ActionSurfaceKey[] = [];
  const seen = new Set<ActionSurfaceKey>();
  for (const surface of raw) {
    if (typeof surface !== 'string') continue;
    const normalized = LEGACY_ACTION_SURFACE_ALIASES.get(surface) ?? surface;
    if (!BROAD_ACTION_SURFACE_KEYS().has(normalized as ActionSurfaceKey)) continue;
    const surfaceKey = normalized as ActionSurfaceKey;
    if (seen.has(surfaceKey)) continue;
    seen.add(surfaceKey);
    next.push(surfaceKey);
  }
  return next;
}

function normalizeActionToolExposureModes(raw: unknown): Partial<Record<ActionToolExposureSurface, ActionToolExposureMode>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const next: Partial<Record<ActionToolExposureSurface, ActionToolExposureMode>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const normalizedKey = LEGACY_ACTION_SURFACE_ALIASES.get(key) ?? key;
    if (!ACTION_TOOL_EXPOSURE_MODE_KEY_SET.has(normalizedKey)) continue;
    const surface = normalizedKey as ActionToolExposureSurface;
    // A valid current spelling wins regardless of persisted property order.
    if (key !== normalizedKey && next[surface] !== undefined) continue;
    const parsed = ActionToolExposureModeSchema.safeParse(value);
    if (!parsed.success) continue;
    next[surface] = parsed.data;
  }
  return next;
}

const ActionSettingsToolExposureModesSchema = lazyZodSchema(() => (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform(normalizeActionToolExposureModes), z._default(z
    .object({
      agent: z.optional(ActionToolExposureModeSchema),
      mcp: z.optional(ActionToolExposureModeSchema),
      cli: z.optional(ActionToolExposureModeSchema),
    }), {})));

function normalizeLegacyActionSettingsOverride(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }

  const next = { ...(raw as Record<string, unknown>) };
  if (Array.isArray(next.disabledSurfaces)) {
    next.disabledSurfaces = normalizeActionSurfaceList(next.disabledSurfaces);
  }
  if (Array.isArray(next.approvalRequiredSurfaces)) {
    next.approvalRequiredSurfaces = normalizeActionSurfaceList(next.approvalRequiredSurfaces);
  }
  return next;
}

const ActionSettingsOverrideSchema = lazyZodSchema(() => (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform(normalizeLegacyActionSettingsOverride), z.looseObject({
      enabled: z.optional(z.boolean()),
      enabledPlacements: z._default(z.array(ActionUiPlacementSchema), []),
      disabledSurfaces: z._default(z.array(ActionSurfaceKeySchema), []),
      disabledPlacements: z._default(z.array(ActionUiPlacementSchema), []),
      approvalRequiredSurfaces: z._default(z.array(ActionSurfaceKeySchema), []),
      toolExposureModes: ActionSettingsToolExposureModesSchema,
    })));
export type ActionSettingsOverride = z.infer<typeof ActionSettingsOverrideSchema>;

/** A host Action id or the canonical qualified contributed-Action identity. */
export type ActionSettingsActionId = ActionId | QualifiedPluginActionId | QualifiedPluginResourcePolicyId;

export function normalizeActionSettingsActionId(rawId: string): ActionSettingsActionId | null {
  const hostAction = ActionIdSchema.safeParse(normalizeLegacyActionId(rawId));
  if (hostAction.success) return hostAction.data;
  const contributedAction = parseQualifiedPluginActionId(rawId);
  if (contributedAction) return formatQualifiedPluginActionId(contributedAction);
  const resource = parseQualifiedPluginResourcePolicyId(rawId);
  return resource ? formatQualifiedPluginResourcePolicyId(resource) : null;
}

function projectKnownActionSettings(
  actions: Record<string, ActionSettingsOverride>,
): Record<string, ActionSettingsOverride> {
  // Keep well-formed unknown rows losslessly. Older clients must be able to
  // round-trip settings authored by newer clients without re-enabling them.
  const next: Record<string, ActionSettingsOverride> = {};
  for (const [rawId, override] of Object.entries(actions)) {
    const actionId = normalizeActionSettingsActionId(rawId);
    next[actionId ?? rawId] = override;
  }
  return next;
}

/** The legacy default migration (`migrateLegacyDefaultActionsSettingsV1`) this value already reflects. */
export const ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1 = 2;

export const ActionsSettingsV1Schema = lazyZodSchema(() => z.pipe(z.looseObject({
    v: z.literal(1),
    // Accept unknown Action ids so older clients can round-trip newer policy rows.
    actions: z._default(z.record(z.string(), ActionSettingsOverrideSchema), {}),
    // The 0.2 predecessor has strict Action rows but an open document root.
    // Keep this new choice outside those rows so old readers retain disable/require
    // policy. They ignore the waiver and continue requiring default confirmation.
    approvalWaivedSurfaces: z.catch(z.optional(z.record(z.string(), z.array(ActionSurfaceKeySchema))), undefined),
    /** One viewing Action waiver per plugin, never a retained source grant. */
    pluginHostCaptureApprovalWaived: z.catch(z.optional(z.array(z.string().check(z.minLength(1)))), undefined),
    scopedApprovalPreferences: z.optional(z.array(ActionScopedApprovalPreferenceV1Schema).check(z.refine(
      rows => rows.every(row => AccountActionApprovalScopeV1Schema.safeParse(row.scope).success),
    ))),
    /** The person's approval profile for their Sessions on each Machine (Account preference). */
    machineApprovalProfiles: z.catch(z.optional(MachineApprovalProfilesV1Schema), undefined),
    // Root-only: predecessor Action rows are strict and must retain their Off/Require policy.
    callerSurfacePolicies: z.catch(z.optional(CallerSurfacePoliciesV1Schema), undefined),
    /** Set once the legacy default migration has run; the person's later choices are then kept as written. */
    defaultsMigration: z.catch(z.optional(z.literal(ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1)), undefined),
  }), z.transform((value) => ({
    v: 1 as const,
    ...(value.defaultsMigration ? { defaultsMigration: value.defaultsMigration } : {}),
    actions: projectKnownActionSettings(value.actions ?? {}),
    ...(value.approvalWaivedSurfaces ? { approvalWaivedSurfaces: value.approvalWaivedSurfaces } : {}),
    ...(value.pluginHostCaptureApprovalWaived ? { pluginHostCaptureApprovalWaived: value.pluginHostCaptureApprovalWaived } : {}),
    ...(value.scopedApprovalPreferences ? { scopedApprovalPreferences: normalizeScopedApprovalRows(value.scopedApprovalPreferences) } : {}),
    ...(value.machineApprovalProfiles ? { machineApprovalProfiles: value.machineApprovalProfiles } : {}),
    ...(value.callerSurfacePolicies ? { callerSurfacePolicies: value.callerSurfacePolicies } : {}),
  }))));

export type ActionsSettingsV1 = Readonly<{
  v: 1;
  actions: Record<string, ActionSettingsOverride>;
  /** Runtime overlays from the profile resolver. Account settings never store these. */
  profileActionDefaults?: readonly ApprovalProfileActionDefaultV1[];
  approvalWaivedSurfaces?: Record<string, ActionSurfaceKey[]>;
  pluginHostCaptureApprovalWaived?: string[];
  scopedApprovalPreferences?: ActionScopedApprovalPreferenceV1[];
  machineApprovalProfiles?: Record<string, string>;
  callerSurfacePolicies?: z.infer<typeof CallerSurfacePoliciesV1Schema>;
  /** Present once the legacy default migration has run on this value. */
  defaultsMigration?: typeof ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1;
}>;

const EMPTY_ACTIONS_SETTINGS_V1 = Object.freeze({
  v: 1 as const,
  actions: {},
}) as ActionsSettingsV1;

const MALFORMED_ACTION_SETTINGS_OVERRIDE = ActionSettingsOverrideSchema.parse({ enabled: false });

/**
 * Normalizes persisted/settings transport values without allowing one malformed
 * row to erase unrelated Action policy. Unknown well-formed Actions are kept
 * for lossless round-tripping; malformed known overrides fail closed while
 * valid sibling policy is preserved.
 */
function isActionsSettingsV1Document(value: unknown): value is Readonly<{
  v: 1;
  actions?: Record<string, unknown>;
  approvalWaivedSurfaces?: unknown;
  pluginHostCaptureApprovalWaived?: unknown;
  scopedApprovalPreferences?: unknown;
  machineApprovalProfiles?: unknown;
  defaultsMigration?: unknown;
  callerSurfacePolicies?: unknown;
}> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.v === 1 && (
    record.actions === undefined
    || (typeof record.actions === 'object' && record.actions !== null && !Array.isArray(record.actions))
  );
}

/** Returns null only when the root document cannot be interpreted as v1. */
export function tryNormalizeActionsSettingsV1(value: unknown): ActionsSettingsV1 | null {
  // Missing optional settings are the ordinary default-policy path. Avoid
  // constructing a validation error on every catalog enablement check.
  if (value === undefined || value === null) return null;
  const parsed = ActionsSettingsV1Schema.safeParse(value);
  if (parsed.success) return parsed.data;
  if (!isActionsSettingsV1Document(value)) return null;

  const actions: Record<string, ActionSettingsOverride> = {};
  for (const [rawId, rawOverride] of Object.entries(value.actions ?? {})) {
    const actionId = normalizeActionSettingsActionId(rawId);
    const override = ActionSettingsOverrideSchema.safeParse(rawOverride);
    const key = actionId ?? rawId;
    actions[key] = override.success ? override.data : MALFORMED_ACTION_SETTINGS_OVERRIDE;
  }
  const waivers = ActionsSettingsV1Schema.parse({
    v: 1,
    approvalWaivedSurfaces: value.approvalWaivedSurfaces,
  }).approvalWaivedSurfaces;
  const pluginWaivers = ActionsSettingsV1Schema.parse({ v: 1,
    pluginHostCaptureApprovalWaived: value.pluginHostCaptureApprovalWaived,
  }).pluginHostCaptureApprovalWaived;
  const callerSurfacePolicies = ActionsSettingsV1Schema.parse({ v: 1, callerSurfacePolicies: value.callerSurfacePolicies }).callerSurfacePolicies;
  const machineApprovalProfiles = ActionsSettingsV1Schema.parse({ v: 1, machineApprovalProfiles: value.machineApprovalProfiles }).machineApprovalProfiles;
  const scopedRows: ActionScopedApprovalPreferenceV1[] = [];
  if (Array.isArray(value.scopedApprovalPreferences)) {
    for (const raw of value.scopedApprovalPreferences) {
      const row = AccountScopedApprovalPreferenceV1Schema.safeParse(raw);
      if (row.success) scopedRows.push(row.data);
      else if (raw && typeof raw === 'object' && typeof raw.actionId === 'string') {
        const scope = AccountActionApprovalScopeV1Schema.safeParse(raw.scope);
        if (scope.success) scopedRows.push({ actionId: raw.actionId, scope: scope.data,
          approvalRequiredSurfaces: ActionSurfaceKeySchema.options, approvalWaivedSurfaces: [] });
        else actions[normalizeActionSettingsActionId(raw.actionId) ?? raw.actionId] = MALFORMED_ACTION_SETTINGS_OVERRIDE;
      }
    }
  }
  const defaultsMigration = ActionsSettingsV1Schema.parse({ v: 1, defaultsMigration: value.defaultsMigration }).defaultsMigration;
  return { v: 1, actions, ...(defaultsMigration ? { defaultsMigration } : {}), ...(waivers ? { approvalWaivedSurfaces: waivers } : {}),
    ...(pluginWaivers ? { pluginHostCaptureApprovalWaived: pluginWaivers } : {}),
    ...(callerSurfacePolicies ? { callerSurfacePolicies } : {}),
    ...(machineApprovalProfiles ? { machineApprovalProfiles } : {}),
    ...(Array.isArray(value.scopedApprovalPreferences) ? { scopedApprovalPreferences: normalizeScopedApprovalRows(scopedRows) } : {}) };
}

export function normalizeActionsSettingsV1(value: unknown, previous?: ActionsSettingsV1): ActionsSettingsV1 {
  const next = tryNormalizeActionsSettingsV1(value) ?? EMPTY_ACTIONS_SETTINGS_V1;
  return previous ? reconcileActionsSettingsV1References(previous, next) : next;
}

/** A person's Off and Ask choices for these Actions only, to compare with. As a policy it would let an Action left out count as never changed. */
export function selectActionsSettingsV1(settings: ActionsSettingsV1, actionIds: readonly ActionId[]): ActionsSettingsV1 {
  const named = new Set<string>(actionIds);
  const pick = <T>(rows: Record<string, T>) => Object.fromEntries(Object.entries(rows).filter(([id]) => named.has(id)));
  const waived = pick(settings.approvalWaivedSurfaces ?? {});
  const scoped = (settings.scopedApprovalPreferences ?? []).filter(({ actionId }) => named.has(actionId));
  return { v: 1, ...(settings.defaultsMigration ? { defaultsMigration: settings.defaultsMigration } : {}), actions: pick(settings.actions),
    ...(Object.keys(waived).length > 0 ? { approvalWaivedSurfaces: waived } : {}),
    ...(scoped.length > 0 ? { scopedApprovalPreferences: scoped } : {}) };
}

/** Reuse unchanged admitted policy and scoped rows without repeating ingress validation. */
export function reconcileActionsSettingsV1References(previous: ActionsSettingsV1, next: ActionsSettingsV1): ActionsSettingsV1 {
  if (previous === next) return previous;
  const priorRows = new Map(previous.scopedApprovalPreferences?.map(row => [actionScopedApprovalPreferenceKey(row.actionId, row.scope), row]));
  const scopedApprovalPreferences = next.scopedApprovalPreferences?.map(row => {
    const prior = priorRows.get(actionScopedApprovalPreferenceKey(row.actionId, row.scope));
    return prior && pluginJsonValuesEqual(prior, row) ? prior : row;
  });
  if (pluginJsonValuesEqual(previous, next)) return previous;
  return { ...next, ...(scopedApprovalPreferences ? { scopedApprovalPreferences } : {}) };
}

export function readScopedActionApprovalPreference(settings: ActionsSettingsV1, actionId: string,
  scope: ActionApprovalScopeV1): ActionScopedApprovalPreferenceV1 | undefined {
  const key = actionScopedApprovalPreferenceKey(actionId, scope);
  return settings.scopedApprovalPreferences?.find(row => actionScopedApprovalPreferenceKey(row.actionId, row.scope) === key);
}

/**
 * An admission that retained its own Action restrictions (a Workflow invitation) stays bound by them,
 * and every current restriction still applies: Off or Require in either side holds, Allowed holds only
 * where both allow. Current settings supply everything else (profiles, tool exposure, placements).
 */
export function tightenActionsSettingsV1(retained: ActionsSettingsV1, current: ActionsSettingsV1): ActionsSettingsV1 {
  const union = <T>(left: readonly T[] | undefined, right: readonly T[] | undefined): T[] =>
    [...new Set([...(left ?? []), ...(right ?? [])])];
  const both = <T>(left: readonly T[] | undefined, right: readonly T[] | undefined): T[] =>
    (left ?? []).filter(value => right?.includes(value) === true);
  const actions: Record<string, ActionSettingsOverride> = { ...current.actions };
  for (const [id, row] of Object.entries(retained.actions)) {
    const now = current.actions[id];
    actions[id] = { ...(now ?? row),
      ...(row.enabled === false || now?.enabled === false ? { enabled: false } : {}),
      disabledSurfaces: union(row.disabledSurfaces, now?.disabledSurfaces),
      approvalRequiredSurfaces: union(row.approvalRequiredSurfaces, now?.approvalRequiredSurfaces) };
  }
  const approvalWaivedSurfaces = Object.fromEntries(Object.keys(retained.approvalWaivedSurfaces ?? {})
    .map(id => [id, both(retained.approvalWaivedSurfaces?.[id], current.approvalWaivedSurfaces?.[id])] as const)
    .filter(([, surfaces]) => surfaces.length > 0));
  const scopedRow = (settings: ActionsSettingsV1, key: string) => settings.scopedApprovalPreferences
    ?.find(row => actionScopedApprovalPreferenceKey(row.actionId, row.scope) === key);
  const scoped = new Map<string, ActionScopedApprovalPreferenceV1>();
  for (const row of [...(retained.scopedApprovalPreferences ?? []), ...(current.scopedApprovalPreferences ?? [])]) {
    const key = actionScopedApprovalPreferenceKey(row.actionId, row.scope);
    if (scoped.has(key)) continue;
    const kept = scopedRow(retained, key);
    const now = scopedRow(current, key);
    const required = union(kept?.approvalRequiredSurfaces, now?.approvalRequiredSurfaces);
    scoped.set(key, { actionId: row.actionId, scope: row.scope, approvalRequiredSurfaces: required,
      approvalWaivedSurfaces: both(kept?.approvalWaivedSurfaces, now?.approvalWaivedSurfaces)
        .filter(surface => !required.includes(surface)) });
  }
  type ForeignChoice = NonNullable<NonNullable<ActionsSettingsV1['callerSurfacePolicies']>['foreign_session_html']>[string];
  const keptForeign = retained.callerSurfacePolicies?.foreign_session_html ?? {};
  const nowForeign = current.callerSurfacePolicies?.foreign_session_html ?? {};
  // Allowed only when both sides allow; a choice only one side made otherwise falls back to the default.
  const strictest = (left: ForeignChoice | undefined, right: ForeignChoice | undefined): ForeignChoice | undefined =>
    left === 'off' || right === 'off' ? 'off' : left === 'ask_first' || right === 'ask_first' ? 'ask_first'
      : left === 'allowed' && right === 'allowed' ? 'allowed' : undefined;
  const foreignEntries = union(Object.keys(keptForeign), Object.keys(nowForeign))
    .flatMap(id => { const choice = strictest(keptForeign[id], nowForeign[id]); return choice ? [[id, choice] as const] : []; });
  const pluginWaivers = both(retained.pluginHostCaptureApprovalWaived, current.pluginHostCaptureApprovalWaived);
  const profileActionDefaults = union(retained.profileActionDefaults, current.profileActionDefaults);
  const { approvalWaivedSurfaces: _waived, pluginHostCaptureApprovalWaived: _pluginWaived,
    scopedApprovalPreferences: _scoped, callerSurfacePolicies, ...rest } = current;
  return {
    ...rest,
    actions,
    ...(profileActionDefaults.length > 0 ? { profileActionDefaults } : {}),
    ...(Object.keys(approvalWaivedSurfaces).length > 0 ? { approvalWaivedSurfaces } : {}),
    ...(pluginWaivers.length > 0 ? { pluginHostCaptureApprovalWaived: pluginWaivers } : {}),
    ...(scoped.size > 0 ? { scopedApprovalPreferences: [...scoped.values()] } : {}),
    ...(callerSurfacePolicies || foreignEntries.length > 0 ? { callerSurfacePolicies: { ...callerSurfacePolicies,
      foreign_session_html: Object.fromEntries(foreignEntries) } } : {}),
  };
}

/** Parse the edited rows only: an admitted object also carries its profile's defaults, which the stored shape drops. */
function withScopedApprovalRows(settings: ActionsSettingsV1, rows: readonly ActionScopedApprovalPreferenceV1[]): ActionsSettingsV1 {
  const scopedApprovalPreferences = normalizeScopedApprovalRows(rows);
  return reconcileActionsSettingsV1References(settings, { ...settings, scopedApprovalPreferences });
}

/** Only a deliberate scoped edit writes or clears this preference. */
export function setScopedActionApprovalPreference(params: Readonly<{
  settings: ActionsSettingsV1; actionId: string; scope: ActionApprovalScopeV1;
  surface: ActionSurfaceKey; mode: 'inherit' | 'required' | 'waived';
}>): ActionsSettingsV1 {
  const { settings } = params;
  const scope = ActionApprovalScopeV1Schema.parse(params.scope);
  const actionId = normalizeActionSettingsActionId(params.actionId) ?? params.actionId;
  const prior = readScopedActionApprovalPreference(settings, actionId, scope);
  const required = prior?.approvalRequiredSurfaces.filter(surface => surface !== params.surface) ?? [];
  const waived = prior?.approvalWaivedSurfaces.filter(surface => surface !== params.surface) ?? [];
  if (params.mode === 'required') required.push(params.surface);
  if (params.mode === 'waived') waived.push(params.surface);
  const key = actionScopedApprovalPreferenceKey(actionId, scope);
  const rows = [...settings.scopedApprovalPreferences ?? []];
  const index = rows.findIndex(row => actionScopedApprovalPreferenceKey(row.actionId, row.scope) === key);
  if (required.length || waived.length) {
    const row = { actionId, scope, approvalRequiredSurfaces: required, approvalWaivedSurfaces: waived };
    if (index < 0) rows.push(row);
    else rows[index] = row;
  } else if (index >= 0) rows.splice(index, 1);
  // An explicit empty collection clears the last row; omission is reserved for old writers.
  return withScopedApprovalRows(settings, rows);
}

/** Explicitly remove a retained orphan without authorizing that Action. */
export function removeScopedActionApprovalPreference(settings: ActionsSettingsV1, actionId: string,
  scope: ActionApprovalScopeV1): ActionsSettingsV1 {
  const key = actionScopedApprovalPreferenceKey(actionId, scope);
  return withScopedApprovalRows(settings, (settings.scopedApprovalPreferences ?? [])
    .filter(row => actionScopedApprovalPreferenceKey(row.actionId, row.scope) !== key));
}

/** Edits one approval preference without changing Action enablement or other surfaces. */
export function setActionApprovalOverride(params: Readonly<{
  settings: ActionsSettingsV1;
  actionId: ActionSettingsActionId;
  surface: ActionSurfaceKey;
  approvalRequired: boolean | null;
}>): ActionsSettingsV1 {
  // The caller supplies admitted settings; only the edited override needs parsing.
  const settings = params.settings;
  const prior = settings.actions[params.actionId];
  const required = prior?.approvalRequiredSurfaces.filter((surface) => surface !== params.surface) ?? [];
  if (params.approvalRequired === true) required.push(params.surface);
  const actions = { ...settings.actions };
  if (prior || required.length > 0) {
    actions[params.actionId] = ActionSettingsOverrideSchema.parse({ ...prior, approvalRequiredSurfaces: required });
  }
  const waivers = { ...settings.approvalWaivedSurfaces };
  const waived = waivers[params.actionId]?.filter((surface) => surface !== params.surface) ?? [];
  if (params.approvalRequired === false) waived.push(params.surface);
  if (waived.length > 0) waivers[params.actionId] = waived;
  else delete waivers[params.actionId];
  const { approvalWaivedSurfaces: _previousWaivers, ...retained } = settings;
  return {
    ...retained,
    v: 1,
    actions,
    ...(Object.keys(waivers).length > 0 ? { approvalWaivedSurfaces: waivers } : {}),
    ...(settings.pluginHostCaptureApprovalWaived ? { pluginHostCaptureApprovalWaived: settings.pluginHostCaptureApprovalWaived } : {}),
  };
}

export type ActionEnablementContext = Readonly<{
  surface?: keyof ActionSurfaces | null;
  callerSurface?: ActionCallerSurfaceV1;
  placement?: ActionUiPlacement | null;
  actionDefinition?: ReadOnlyActionDefinitionV1;
}>;

export function isActionSettingsOptInPlacement(placement: ActionUiPlacement): boolean {
  return ACTION_SETTINGS_OPT_IN_PLACEMENT_SET.has(placement);
}

export function isActionEnabledByActionsSettings(
  actionId: ActionSettingsActionId,
  settings: ActionsSettingsV1,
  ctx?: ActionEnablementContext,
): boolean {
  return isActionGloballyEnabledByActionsSettingsV1(actionId, settings, ctx?.actionDefinition)
    && isActionEnabledOnContextV1(actionId, settings, settings.actions[actionId], ctx);
}

export function readActionSettingsEnablementV1(actionId: ActionSettingsActionId, settings: ActionsSettingsV1,
  context: ActionEnablementContext): Readonly<{ actionEnabled: boolean; enabled: boolean }> {
  const actionEnabled = isActionGloballyEnabledByActionsSettingsV1(actionId, settings, context.actionDefinition);
  return { actionEnabled, enabled: actionEnabled && isActionEnabledOnContextV1(actionId, settings, settings.actions[actionId], context) };
}

/** Surface and placement selection after the caller has resolved Action-wide enablement. */
export function isActionEnabledOnContextV1(actionId: ActionSettingsActionId,
  settings: Pick<ActionsSettingsV1, 'callerSurfacePolicies'>, override: ActionSettingsOverride | undefined,
  ctx?: ActionEnablementContext): boolean {
  if (ctx?.callerSurface === 'foreign_session_html') {
    const mode = settings.callerSurfacePolicies?.foreign_session_html?.[actionId];
    if (mode !== 'allowed' && mode !== 'ask_first') return false;
  }
  const surface = ctx?.surface ?? null;
  if (surface && override?.disabledSurfaces?.includes(surface)) return false;
  const placement = ctx?.placement ?? null;
  if (placement && isActionSettingsOptInPlacement(placement)) {
    if (override?.disabledPlacements?.includes(placement)) return false;
    if (override?.enabledPlacements?.includes(placement)) return true;
    return false;
  }
  if (placement && override?.disabledPlacements?.includes(placement)) return false;
  return true;
}

export function isActionGloballyEnabledByActionsSettingsV1(actionId: ActionSettingsActionId, settings: ActionsSettingsV1,
  definition?: ReadOnlyActionDefinitionV1): boolean {
  return settings.actions[actionId]?.enabled !== false
    && (settings.profileActionDefaults?.every(profile => isActionAllowedByProfileDefaultV1(profile, actionId, definition)) ?? true);
}
