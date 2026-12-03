import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { NonBlankOpaqueIdentifierSchema } from '../strings/opaqueIdentifier.js';
import { CallerInputConstraintsV1Schema } from '../auth/callerInputConstraintsV1.js';
import { ActionFailureCauseV1Schema } from '../actions/actionExecutionResult.js';
import { SessionRuntimeFailureCauseV1Schema } from '../sessions/control/runtimeIssueV1.js';
import { z } from '../zodRuntimePolicy.js';
import { QualifiedConnectedAccountIdSchema } from './qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountGroupRefSchema } from './qualifiedConnectedAccountProjectionsV4.js';
import { ConnectedAccountServiceKeySchema } from './connectedServiceBindings.js';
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
