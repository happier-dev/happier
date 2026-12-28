import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { AgentModelOptionValueIdSchema, type AgentModelOption, type AgentModelOptionSchema, type ProviderModelDescriptorV1 } from '../../models/descriptor.js';
import type { AgentProviderRequirementsV1 } from '../compatibility/v1.js';
import type { ProviderWireProtocol } from '../capabilities/v1.js';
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
  if (refusal.allowedValues.some(isProviderThinkingSwitchValue) || refusal.runnableValues.some(isProviderThinkingSwitchValue)) {
    return runnable
      ? `This Team allows these thinking choices for this model: ${allowed}. ${agentTitle} can use ${runnable}.`
      : `This Team allows these thinking choices for this model: ${allowed}. ${agentTitle} cannot apply them.`;
  }
  return runnable
    ? `This Team allows only ${allowed} effort for this model, and ${agentTitle} can run ${runnable}.`
    : `This Team allows only ${allowed} effort for this model, and ${agentTitle} cannot apply any reasoning effort for it.`;
}

export const PROVIDER_REASONING_EFFORT_OPTION_ID = 'reasoning_effort' as const;

// Runs have no model-selection clock. Fresh choices include presets stamped at zero;
// only a carried effort sorts before the Run's model choice.
export const RUN_PROVIDER_MODEL_CHOSEN_AT = 0;
export const RUN_CARRIED_PROVIDER_EFFORT_AT = RUN_PROVIDER_MODEL_CHOSEN_AT - 1;

/** The option an Agent declares as its effort: the host's own id, else the one it marks as such. */
export function findReasoningEffortOption<Option extends Readonly<{ id?: unknown; category?: unknown; type?: unknown }>>(
  options: readonly Option[],
): Option | undefined {
  return options.find(option => option.id === PROVIDER_REASONING_EFFORT_OPTION_ID)
    ?? options.find(option => option.category === 'thought_level' && option.type === 'select');
}

type ReasoningModelOptions = readonly Readonly<{ id: string; options?: readonly Readonly<{ value: string }>[] }>[];

export function offersModelReasoningEffort(options: ReasoningModelOptions | null | undefined, value: unknown): boolean {
  return options?.find(option => option.id === PROVIDER_REASONING_EFFORT_OPTION_ID)?.options?.some(offered => offered.value === value) === true;
}

/** An effort chosen for an earlier model only carries over if the newly selected model offers it. */
export function isCarriedReasoningEffortUnavailable(
  effort: Readonly<{ value: unknown; updatedAt: number }>,
  modelChosenAt: number,
  options: ReasoningModelOptions | null | undefined,
): boolean {
  return effort.value != null && effort.updatedAt < modelChosenAt && !offersModelReasoningEffort(options, effort.value);
}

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

type AgentReasoningSupport = Pick<AgentProviderRequirementsV1,
  'supportsReasoningEffort' | 'reasoningEffortValues' | 'supportsThinkingControl'>;

const thinkingSwitchValues = ['off', 'on'] as const;
type ThinkingSwitchValue = typeof thinkingSwitchValues[number];

export function isProviderThinkingSwitchValue(value: unknown): value is ThinkingSwitchValue {
  return thinkingSwitchValues.some(candidate => candidate === value);
}

/** Read vendor Chat switches at request admission. An absent switch leaves the default intact. */
export function readProviderChatThinkingSwitch(body: unknown): ThinkingSwitchValue | undefined {
  const type = providerCatalogFields.optionalData(providerCatalogFields.optionalData(body, 'thinking'), 'type');
  if (type === 'enabled' || type === 'disabled') return type === 'enabled' ? 'on' : 'off';
  return undefined;
}

/**
 * Read the reasoning fields shared by OpenRouter Responses and Chat.
 * A binary enablement with a named tier retains the named tier.
 */
export function readProviderOpenAiRequestReasoning(body: unknown): Readonly<{
  effort: unknown;
  hasBudget: boolean;
  conflicting: boolean;
}> | null {
  const reasoning = providerCatalogFields.optionalData(body, 'reasoning');
  const enabled = providerCatalogFields.optionalData(reasoning, 'enabled');
  if (enabled !== undefined && typeof enabled !== 'boolean') return null;
  const effort = providerCatalogFields.optionalData(reasoning, 'effort');
  const hasBudget = providerCatalogFields.optionalData(reasoning, 'max_tokens') !== undefined;
  const choice = enabled === undefined ? undefined : enabled ? 'on' : 'off';
  return {
    effort: effort === undefined ? choice : effort,
    hasBudget,
    conflicting: (hasBudget && effort !== undefined)
      || (enabled === false && (hasBudget || (effort !== undefined && effort !== 'none')))
      || (enabled === true && effort === 'none'),
  };
}

function canSendProviderThinkingControl(
  format: ProviderModelDescriptorV1['thinkingControl'],
  protocol: ProviderWireProtocol | undefined,
): boolean {
  if (format === 'thinking-type') return protocol === 'openai-chat';
  return format === 'reasoning-enabled' && (protocol === 'openai-chat' || protocol === 'openai-responses');
}

/** Translate a canonical binary choice into the model's declared vendor request fields. */
export function buildProviderThinkingControlBody(
  format: ProviderModelDescriptorV1['thinkingControl'],
  protocol: ProviderWireProtocol,
  value: ThinkingSwitchValue,
): Readonly<Record<string, unknown>> | undefined {
  if (!canSendProviderThinkingControl(format, protocol)) return undefined;
  const enabled = value === 'on';
  return format === 'thinking-type' ? { thinking: { type: enabled ? 'enabled' : 'disabled' } } : { reasoning: { enabled } };
}

/** The Agent's native transport may accept fewer effort tiers than a Provider exposes. */
export function canAgentApplyProviderReasoningEffort(
  agent: AgentReasoningSupport,
  effort: unknown,
  model?: Pick<ProviderModelDescriptorV1, 'thinkingControl'>,
  protocol?: ProviderWireProtocol,
): boolean {
  if (isProviderThinkingSwitchValue(effort)
    && (agent.supportsThinkingControl !== true || !canSendProviderThinkingControl(model?.thinkingControl, protocol))) return false;
  return agent.supportsReasoningEffort === true
    && (agent.reasoningEffortValues === undefined || agent.reasoningEffortValues.some(value => value === effort));
}

/** Agent declarations govern application; source descriptors retain their model-owned facts. */
export function projectProviderModelReasoningForAgent<TModel extends ProviderModelDescriptorV1>(
  model: TModel,
  agent: AgentReasoningSupport,
  protocol?: ProviderWireProtocol,
): TModel {
  if (!model.modelOptions) return model;
  const effort = readProviderReasoningEffortOption(model);
  const options = effort?.options?.filter(option => canAgentApplyProviderReasoningEffort(agent, option.value, model, protocol));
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
    case 'none': return 'Off';
    case 'low': return 'Low';
    case 'medium': return 'Medium';
    case 'high': return 'High';
    case 'xhigh': return 'XHigh';
    case 'max': return 'Max';
    default: return tier.length > 0 ? tier.charAt(0).toUpperCase() + tier.slice(1) : tier;
  }
}

const catalogReasoningEffortLevels = ['none', 'minimal', ...PROVIDER_REASONING_EFFORT_LEVELS_V1] as const;
const providerReasoningValues = [...catalogReasoningEffortLevels, ...thinkingSwitchValues] as const;
type ProviderReasoningValue = typeof providerReasoningValues[number];

function projectProviderReasoningModelOptions(levels: readonly string[], defaultEffort: unknown): readonly z.output<typeof AgentModelOptionSchema>[] {
  if (levels.length === 0) return [];
  const currentValue = typeof defaultEffort === 'string' && levels.includes(defaultEffort)
    ? defaultEffort : levels.includes('high') ? 'high' : levels[levels.length - 1]!;
  return [{ id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Thinking', type: 'select', currentValue,
    options: levels.map(level => ({ value: level, name: formatReasoningEffortTierLabel(level) })) }];
}

/** One effort-select projection for endpoint evidence, static facts and user declarations. */
export function buildProviderReasoningModelOptions(input: Readonly<{
  supportedLevels: readonly ProviderReasoningValue[];
  defaultEffort?: ProviderReasoningValue | null;
}>): readonly z.output<typeof AgentModelOptionSchema>[] {
  return projectProviderReasoningModelOptions(
    providerReasoningValues.filter(level => input.supportedLevels.includes(level)),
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
