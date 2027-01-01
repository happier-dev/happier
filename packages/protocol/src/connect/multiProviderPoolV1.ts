import { AgentExecutionTargetV1Schema, type AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { NonBlankOpaqueIdentifierSchema } from '../strings/opaqueIdentifier.js';
import { CallerInputConstraintsV1Schema } from '../auth/callerInputConstraintsV1.js';
import { ActionFailureCauseV1Schema } from '../actions/actionExecutionResult.js';
import { SessionRuntimeFailureCauseV1Schema } from '../sessions/control/runtimeIssueV1.js';
import { z } from '../zodRuntimePolicy.js';
import { QualifiedConnectedAccountIdSchema } from './qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountGroupRefSchema } from './qualifiedConnectedAccountProjectionsV4.js';
import { ConnectedAccountServiceKeySchema, type ConnectedServiceBindingsV2 } from './connectedServiceBindings.js';
import { ConnectedServicePoolSelectionExclusionReasonSchema } from './connectedServicePoolSelection.js';

export const MultiProviderPoolIdV1Schema = asProtocolZod(QualifiedConnectedAccountIdSchema);

const PoolEffortSchema = lazyZodSchema(() => z.strictObject({
  optionId: NonBlankOpaqueIdentifierSchema,
  valueId: NonBlankOpaqueIdentifierSchema,
}));

/** Durable catalog choices for one leg. No credential, quota or runtime observations. */
export const MultiProviderPoolModelV1Schema = lazyZodSchema(() => z.strictObject({
  agentTarget: AgentExecutionTargetV1Schema,
  modelId: NonBlankOpaqueIdentifierSchema,
  effort: z.optional(PoolEffortSchema),
}));
export type MultiProviderPoolModelV1 = z.infer<typeof MultiProviderPoolModelV1Schema>;

const MultiProviderPoolLegV1Schema = lazyZodSchema(() => z.strictObject({
  group: QualifiedConnectedAccountGroupRefSchema,
  fallback: z.optional(MultiProviderPoolModelV1Schema),
}));
export type MultiProviderPoolLegV1 = z.infer<typeof MultiProviderPoolLegV1Schema>;

/** Only canonical Agent targets have keys here. Runtime routing aliases resolve at the Agent catalog. */
export function multiProviderPoolModelKeyV1(model: MultiProviderPoolModelV1): string {
  return JSON.stringify([
    buildQualifiedPluginContributionKey(model.agentTarget.identity),
    model.agentTarget.definitionId,
    model.modelId,
    model.effort?.optionId,
    model.effort?.valueId,
  ]);
}

export const MultiProviderPoolV1Schema = lazyZodSchema(() => z.strictObject({
  id: MultiProviderPoolIdV1Schema,
  label: z.string().check(z.trim(), z.minLength(1)),
  legs: z.array(MultiProviderPoolLegV1Schema).check(z.minLength(1)),
  /** One column per ordered leg. Every populated cell can be a source. */
  models: z.array(z.array(z.nullable(MultiProviderPoolModelV1Schema))),
}).check(z.superRefine((pool, ctx) => {
  const mappedSources = pool.legs.map(() => new Map<string, {
    effortOptionId: string | undefined;
    effortValues: Set<string | undefined>;
  }>());
  for (const [rowIndex, row] of pool.models.entries()) {
    if (row.length !== pool.legs.length) {
      ctx.addIssue({ code: 'custom', path: ['models', rowIndex], message: 'Every row must have a column for each leg' });
      continue;
    }
    for (const [legIndex, seen] of mappedSources.entries()) {
      const cell = row[legIndex];
      if (!cell) continue;
      const sourceModelKey = multiProviderPoolModelKeyV1({ ...cell, effort: undefined });
      const source = seen.get(sourceModelKey) ?? { effortOptionId: undefined, effortValues: new Set<string | undefined>() };
      const optionId = cell.effort?.optionId;
      const valueId = cell.effort?.valueId;
      if (optionId && source.effortOptionId && optionId !== source.effortOptionId) {
        ctx.addIssue({ code: 'custom', path: ['models', rowIndex, legIndex], message: 'A source model may use only one effort option per leg' });
      } else if (source.effortValues.has(valueId)) {
        ctx.addIssue({ code: 'custom', path: ['models', rowIndex, legIndex], message: 'A model and effort can appear in only one row for this leg' });
      }
      source.effortOptionId ??= optionId;
      source.effortValues.add(valueId);
      seen.set(sourceModelKey, source);
    }
  }
})));
export type MultiProviderPoolV1 = z.infer<typeof MultiProviderPoolV1Schema>;

export const MultiProviderPoolsV1Schema = lazyZodSchema(() => z.array(MultiProviderPoolV1Schema).check(z.refine(
  pools => new Set(pools.map(pool => pool.id)).size === pools.length,
  'Multi-provider pool IDs must be unique',
)));

/** The Session owns the captured definition and only advances the active leg after cutover commits. */
export const MultiProviderPoolPinV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  pool: MultiProviderPoolV1Schema,
  // Admitted input bounds survive inactivity and the next automatic leg.
  callerInputConstraints: z.optional(CallerInputConstraintsV1Schema),
  credentialInputConstraints: z.optional(CallerInputConstraintsV1Schema),
  activeLegIndex: z.number().check(z.int(), z.nonnegative()),
}).check(z.refine(pin => pin.activeLegIndex < pin.pool.legs.length, {
  path: ['activeLegIndex'], message: 'The active leg must exist in the pinned pool',
})));
export type MultiProviderPoolPinV1 = z.infer<typeof MultiProviderPoolPinV1Schema>;

const PoolLegIndexSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
const PoolExclusionsSchema = lazyZodSchema(() => z.array(ConnectedServicePoolSelectionExclusionReasonSchema));

/** Only selector facts safe to present, with no member identities or quota records. */
export const MultiProviderPoolLegOutcomeV1Schema = lazyZodSchema(() => z.strictObject({
  legIndex: PoolLegIndexSchema,
  serviceId: ConnectedAccountServiceKeySchema,
  quotaExhaustedCount: z.number().check(z.int(), z.nonnegative()),
  exclusionReasons: PoolExclusionsSchema,
  retryAtMs: z.nullable(z.number()),
  resetAtMs: z.optional(z.number()),
}));
export type MultiProviderPoolLegOutcomeV1 = z.infer<typeof MultiProviderPoolLegOutcomeV1Schema>;

/** One sidecar on the committed Session transition divider. */
export const MultiProviderPoolSwitchV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  poolId: MultiProviderPoolIdV1Schema,
  poolLabel: z.string().check(z.minLength(1)),
  sourceLegIndex: PoolLegIndexSchema,
  sourceServiceId: ConnectedAccountServiceKeySchema,
  targetServiceId: ConnectedAccountServiceKeySchema,
  modelId: NonBlankOpaqueIdentifierSchema,
  effort: z.optional(PoolEffortSchema),
  quotaExhaustedCount: z.number().check(z.int(), z.nonnegative()),
  exclusionReasons: PoolExclusionsSchema,
}));
export type MultiProviderPoolSwitchV1 = z.infer<typeof MultiProviderPoolSwitchV1Schema>;

export const MultiProviderPoolRecoveryV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  poolId: MultiProviderPoolIdV1Schema,
  legs: z.array(MultiProviderPoolLegOutcomeV1Schema),
  targetLegIndex: z.optional(PoolLegIndexSchema),
  targetServiceId: z.optional(ConnectedAccountServiceKeySchema),
  failure: z.optional(z.strictObject({
    phase: z.enum(['preflight', 'source_stopped', 'current_view_committed', 'outcome_unknown']),
    requestId: NonBlankOpaqueIdentifierSchema,
    cause: z.optional(z.union([SessionRuntimeFailureCauseV1Schema, ActionFailureCauseV1Schema])),
  })),
}));
export type MultiProviderPoolRecoveryV1 = z.infer<typeof MultiProviderPoolRecoveryV1Schema>;

export function matchMultiProviderPoolModelRow(
  pool: MultiProviderPoolV1,
  legIndex: number,
  matchesModel: (model: MultiProviderPoolModelV1) => boolean,
  readEffort: (optionId: string) => unknown,
): MultiProviderPoolV1['models'][number] | undefined {
  let withoutEffort: MultiProviderPoolV1['models'][number] | undefined;
  let unmatchedEffort = false;
  for (const row of pool.models) {
    const model = row[legIndex];
    if (!model || !matchesModel(model)) continue;
    if (!model.effort) {
      withoutEffort ??= row;
      continue;
    }
    const value = readEffort(model.effort.optionId);
    if (value === model.effort.valueId) return row;
    unmatchedEffort ||= value != null;
  }
  return unmatchedEffort ? undefined : withoutEffort;
}

export type MultiProviderPoolLaunchSettings = Readonly<{
  multiProviderPoolsV1: readonly MultiProviderPoolV1[];
  defaultMultiProviderPoolIdV1?: string | null;
}>;

export type MultiProviderPoolLaunchRoute = Readonly<{
  pin: MultiProviderPoolPinV1;
  model: MultiProviderPoolModelV1;
  serviceId: string;
  groupId: string;
}>;

/** Lists each Agent identity a Pool may select, once per qualified identity. */
export function readMultiProviderPoolAgentIdentitiesV1(pool: MultiProviderPoolV1): readonly PluginContributionIdentityV1[] {
  const identities = new Map<string, PluginContributionIdentityV1>();
  for (const model of [...pool.legs.map(leg => leg.fallback), ...pool.models.flat()]) {
    if (!model) continue;
    const identity = model.agentTarget.identity;
    identities.set(buildQualifiedPluginContributionKey(identity), identity);
  }
  return [...identities.values()];
}

type PoolError = 'multi_provider_pool_unavailable' | 'multi_provider_pool_selection_incompatible' | 'multi_provider_pool_mapping_unavailable';

export function resolveSessionSpawnMultiProviderPool(params: Readonly<{
  settings: MultiProviderPoolLaunchSettings;
  poolId?: string | null;
  poolSnapshot?: MultiProviderPoolV1 | null;
  authoredAgent?: AgentExecutionTargetV1;
  /** A remembered Agent may restrict an implicit route, but doesn't opt out of the default. */
  defaultAgent?: AgentExecutionTargetV1;
  authoredModelId?: string;
  authoredOptions?: Readonly<Record<string, { value: unknown }>>;
  authoredBindings?: ConnectedServiceBindingsV2 | null;
  authoredProviderBinding: boolean;
}>): { kind: 'ordinary' } | { kind: 'refused'; errorCode: PoolError }
  | { kind: 'pool'; pool: MultiProviderPoolV1; routes: Iterable<MultiProviderPoolLaunchRoute> } {
  const { poolId, authoredAgent, authoredModelId, authoredOptions, authoredBindings, authoredProviderBinding } = params;
  if (poolId === null || params.poolSnapshot === null) return { kind: 'ordinary' };
  const bindings = Object.entries(authoredBindings?.bindingsByServiceId ?? {});
  const hasSpecificSource = authoredBindings === null || bindings.length > 0 || authoredProviderBinding;
  const usesAccountDefault = !params.poolSnapshot && poolId === undefined;
  if (usesAccountDefault && (authoredAgent || hasSpecificSource)) return { kind: 'ordinary' };
  const selectedPoolId = params.poolSnapshot?.id ?? poolId ?? params.settings.defaultMultiProviderPoolIdV1;
  if (selectedPoolId == null) return { kind: 'ordinary' };
  const pool = params.poolSnapshot ?? params.settings.multiProviderPoolsV1.find(entry => entry.id === selectedPoolId);
  if (!pool) return usesAccountDefault
    ? { kind: 'ordinary' }
    : { kind: 'refused', errorCode: 'multi_provider_pool_unavailable' };
  if (authoredBindings === null || authoredProviderBinding) return { kind: 'refused', errorCode: 'multi_provider_pool_selection_incompatible' };

  const selectedAgent = authoredAgent ?? (usesAccountDefault ? params.defaultAgent : undefined);
  const selectedAgentKey = selectedAgent ? buildBackendTargetKeyV2(selectedAgent) : undefined;
  const connectedBindings = bindings.filter(([, binding]) => binding.source === 'connected');
  const compatible = (model: MultiProviderPoolModelV1) => selectedAgentKey === undefined
    || buildBackendTargetKeyV2(model.agentTarget) === selectedAgentKey;
  function* projectRoutes(selectedPool: MultiProviderPoolV1): Generator<MultiProviderPoolLaunchRoute> {
    for (const [activeLegIndex, leg] of selectedPool.legs.entries()) {
      const group = leg.group;
      const serviceId = buildQualifiedPluginContributionKey(group.service);
      const groupId = group.groupId;
      const existingBinding = authoredBindings?.bindingsByServiceId[serviceId];
      if (connectedBindings.length > 1 || existingBinding?.source === 'native' ||
        (connectedBindings.length === 1 && (existingBinding?.source !== 'connected' ||
          existingBinding.selection !== 'group' || existingBinding.groupId !== groupId))) continue;

      const row = authoredModelId === undefined ? undefined : matchMultiProviderPoolModelRow(selectedPool, activeLegIndex,
        model => compatible(model) && model.modelId === authoredModelId, optionId => authoredOptions?.[optionId]?.value);
      const model = row?.[activeLegIndex] ?? (leg.fallback && compatible(leg.fallback) ? leg.fallback : undefined);
      if (model) yield { pin: { v: 1, pool: selectedPool, activeLegIndex }, model, serviceId, groupId };
    }
  }
  const routes = projectRoutes(pool);
  const first = routes.next();
  if (!first.done) return { kind: 'pool', pool, routes: (function* () {
    yield first.value;
    yield* routes;
  })() };
  if (usesAccountDefault) return { kind: 'ordinary' };
  return { kind: 'refused', errorCode: authoredAgent || hasSpecificSource
    ? 'multi_provider_pool_selection_incompatible' : 'multi_provider_pool_mapping_unavailable' };
}
