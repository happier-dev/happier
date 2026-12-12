import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { AgentModelOptionValueIdSchema, type AgentModelOption, type AgentModelOptionSchema, type ProviderModelDescriptorV1 } from '../../models/descriptor.js';
import type { AgentProviderRequirementsV1 } from '../compatibility/v1.js';
import { providerCatalogFields } from './fields.js';

export const REASONING_EFFORT_NOT_ALLOWED = 'reasoning_effort_not_allowed' as const;
export const ReasoningEffortValuesV1Schema = lazyZodSchema(() => z.array(AgentModelOptionValueIdSchema));
export const TeamReasoningEffortRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  allowedValues: ReasoningEffortValuesV1Schema.check(z.minLength(1)),
  runnableValues: ReasoningEffortValuesV1Schema,
}));
export type TeamReasoningEffortRefusalV1 = z.infer<typeof TeamReasoningEffortRefusalV1Schema>;

export function presentTeamReasoningEffortRefusal(refusal: TeamReasoningEffortRefusalV1, agentTitle = 'this Agent'): string {
  const allowed = refusal.allowedValues.map(formatReasoningEffortTierLabel).join(', ');
  const runnable = refusal.runnableValues.map(formatReasoningEffortTierLabel).join(', ');
  return runnable
    ? `This Team allows only ${allowed} effort for this model, and ${agentTitle} can run ${runnable}.`
    : `This Team allows only ${allowed} effort for this model, and ${agentTitle} cannot apply any reasoning effort for it.`;
}

export const PROVIDER_REASONING_EFFORT_OPTION_ID = 'reasoning_effort' as const;

/** Read the selected effort from the host's resolved configuration options. */
export function readProviderReasoningEffortSelection(
  options: Readonly<Record<string, Readonly<{ value: unknown }>>> | undefined,
): string | undefined {
  const effort = options?.[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value;
  return typeof effort === 'string' && effort.length > 0 ? effort : undefined;
}

/** Exact admitted model facts. A capability bit alone does not declare any effort values. */
export function readProviderReasoningEffortOption(
  model: Pick<ProviderModelDescriptorV1, 'capabilities' | 'modelOptions'>,
): AgentModelOption | null {
  if (model.capabilities?.reasoningControls !== 'supported') return null;
  const option = model.modelOptions?.find(candidate => candidate.id === PROVIDER_REASONING_EFFORT_OPTION_ID);
  if (option?.type !== 'select' || !option.options?.length) return null;
  const values = new Set(option.options.map(candidate => candidate.value));
  return values.size === option.options.length && values.has(option.currentValue) ? option : null;
}

type AgentReasoningSupport = Pick<AgentProviderRequirementsV1, 'supportsReasoningEffort' | 'reasoningEffortValues'>;

/** The Agent's native transport may accept fewer effort tiers than a Provider exposes. */
export function canAgentApplyProviderReasoningEffort(agent: AgentReasoningSupport, effort: unknown): boolean {
  return agent.supportsReasoningEffort === true
    && (agent.reasoningEffortValues === undefined || agent.reasoningEffortValues.some(value => value === effort));
}

/** Agent declarations govern application; source descriptors retain their model-owned facts. */
export function projectProviderModelReasoningForAgent<TModel extends ProviderModelDescriptorV1>(
  model: TModel,
  agent: AgentReasoningSupport,
): TModel {
  if (!model.modelOptions) return model;
  const effort = readProviderReasoningEffortOption(model);
  if (effort && agent.supportsReasoningEffort === true && agent.reasoningEffortValues === undefined) return model;
  const options = effort?.options?.filter(option => canAgentApplyProviderReasoningEffort(agent, option.value));
  if (effort && options?.length) {
    if (options.length === effort.options!.length) return model;
    const currentValue = options.some(option => option.value === effort.currentValue)
      ? effort.currentValue : options[0]!.value;
    return { ...model, modelOptions: model.modelOptions.map(option => option === effort
      ? { ...effort, currentValue, options } : option) };
  }
  const retained = model.modelOptions.filter(option => option.id !== PROVIDER_REASONING_EFFORT_OPTION_ID
    && option.overridesWhenOn?.optionIds.includes(PROVIDER_REASONING_EFFORT_OPTION_ID) !== true);
  if (retained.length === model.modelOptions.length) return model;
  const { modelOptions: _modelOptions, ...rest } = model;
  // Only retained entries of the caller's own option list are removed.
  return { ...rest, ...(retained.length ? { modelOptions: retained } : {}) } as TModel;
}

export const PROVIDER_REASONING_EFFORT_LEVELS_V1 = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const ProviderReasoningEffortLevelV1Schema = lazyZodSchema(() => z.enum(PROVIDER_REASONING_EFFORT_LEVELS_V1));
export type ProviderReasoningEffortLevelV1 = z.infer<typeof ProviderReasoningEffortLevelV1Schema>;
export const ProviderReasoningEffortLevelsV1Schema = lazyZodSchema(() => z.array(ProviderReasoningEffortLevelV1Schema).check(
  z.minLength(1), z.maxLength(PROVIDER_REASONING_EFFORT_LEVELS_V1.length),
  z.superRefine((levels, ctx) => {
    if (new Set(levels).size !== levels.length) {
      ctx.addIssue({ code: 'custom', message: 'Reasoning effort levels must be unique' });
    }
  }),
));

export function formatProviderReasoningEffortLevelLabel(level: ProviderReasoningEffortLevelV1): string {
  return formatReasoningEffortTierLabel(level);
}

/**
 * The one name for an Agent's or Provider's effort tier id ("xhigh" → "XHigh", "minimal" → "Minimal").
 * Agents add tiers over time (`ultra`, `minimal`); a tier without a word here still reads as a name.
 */
export function formatReasoningEffortTierLabel(tier: string): string {
  switch (tier) {
    case 'low': return 'Low';
    case 'medium': return 'Medium';
    case 'high': return 'High';
    case 'xhigh': return 'XHigh';
    case 'max': return 'Max';
    default: return tier.length > 0 ? tier.charAt(0).toUpperCase() + tier.slice(1) : tier;
  }
}

const catalogReasoningEffortLevels = ['none', 'minimal', ...PROVIDER_REASONING_EFFORT_LEVELS_V1] as const;

function projectProviderReasoningModelOptions(levels: readonly string[], defaultEffort: unknown): readonly z.output<typeof AgentModelOptionSchema>[] {
  if (levels.length === 0) return [];
  const currentValue = typeof defaultEffort === 'string' && levels.includes(defaultEffort)
    ? defaultEffort : levels.includes('high') ? 'high' : levels[levels.length - 1]!;
  return [{ id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Thinking', type: 'select', currentValue,
    options: levels.map(level => ({ value: level, name: formatReasoningEffortTierLabel(level) })) }];
}

/** One effort-select projection for endpoint evidence, static facts and user declarations. */
export function buildProviderReasoningModelOptions(input: Readonly<{
  supportedLevels: readonly ProviderReasoningEffortLevelV1[];
  defaultEffort?: ProviderReasoningEffortLevelV1 | null;
}>): readonly z.output<typeof AgentModelOptionSchema>[] {
  return projectProviderReasoningModelOptions(
    PROVIDER_REASONING_EFFORT_LEVELS_V1.filter(level => input.supportedLevels.includes(level)),
    input.defaultEffort,
  );
}

/** An OpenAI-compatible catalog may declare explicit tiers or null for all tiers. */
export function readProviderCatalogReasoningModelOptions(reasoning: unknown): readonly AgentModelOption[] {
  const advertised = providerCatalogFields.optionalData(reasoning, 'supported_efforts');
  if (advertised !== null && (!Array.isArray(advertised) || !advertised.every(value => typeof value === 'string'))) return [];
  const mandatory = providerCatalogFields.optionalData(reasoning, 'mandatory') === true;
  const levels = catalogReasoningEffortLevels.filter(level => (level !== 'none' || !mandatory)
    && (advertised === null || advertised.includes(level)));
  const disabledByDefault = providerCatalogFields.optionalData(reasoning, 'default_enabled') === false;
  return projectProviderReasoningModelOptions(levels,
    disabledByDefault ? 'none' : providerCatalogFields.optionalData(reasoning, 'default_effort'));
}
