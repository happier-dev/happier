import {
  PROVIDER_REASONING_EFFORT_LEVELS_V1,
  PROVIDER_REASONING_EFFORT_OPTION_ID,
  buildProviderReasoningModelOptions,
  resolveProviderCatalogFormatParser,
  formatProviderReasoningEffortLevelLabel,
  type ProviderReasoningEffortLevelV1,
} from '@happier-dev/plugin-sdk/providers';

import {
  readProviderReasoningEffortOption,
  type ProviderCatalogParsedModel,
  type ProviderContribution,
  type ProviderCatalogParser,
} from '@happier-dev/plugin-sdk/providers';

// The canonical bundled-format map guarantees this declared wire codec exists.
const parseAnthropicModelCatalog = resolveProviderCatalogFormatParser('anthropic-models')!;

type AnthropicModelOption = NonNullable<ProviderCatalogParsedModel['modelOptions']>[number];

export const ANTHROPIC_EFFORT_LEVELS = PROVIDER_REASONING_EFFORT_LEVELS_V1;
export type AnthropicEffortLevel = ProviderReasoningEffortLevelV1;

export function normalizeAnthropicModelDisplayName(nameRaw: unknown, fallback: string): string {
  const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
  const prefixed = /^claude\s+(.+)$/iu.exec(name);
  return prefixed?.[1]?.trim() || name || fallback.trim();
}

export const formatAnthropicEffortLevelLabel = formatProviderReasoningEffortLevelLabel;

export function buildAnthropicModelOptions(input: Readonly<{
  supportedLevels: readonly AnthropicEffortLevel[];
  defaultEffort?: AnthropicEffortLevel | null;
}>): readonly AnthropicModelOption[] {
  const options = [...buildProviderReasoningModelOptions(input)];

  if (input.supportedLevels.includes('xhigh')) {
    options.push({
      id: 'ultracode',
      name: 'Ultracode',
      description: 'Maximum coding effort. Forces XHigh Thinking effort while enabled.',
      type: 'boolean',
      currentValue: 'false',
      overridesWhenOn: { optionIds: [PROVIDER_REASONING_EFFORT_OPTION_ID], forcedValue: 'xhigh' },
    });
  }
  return options;
}

export const parseClaudeModelCatalog: ProviderCatalogParser = input => {
  const parsed = parseAnthropicModelCatalog(input);
  return {
    ...parsed,
    models: parsed.models.map(model => {
      // The Anthropic-compatible endpoint can also serve unrelated gateway ids.
      const upstreamRef = ANTHROPIC_STATIC_MODELS.find(candidate => candidate.id === model.id)?.upstreamRef;
      return {
        ...model,
        ...(upstreamRef ? { upstreamRef } : {}),
        ...(model.name === undefined ? {} : { name: normalizeAnthropicModelDisplayName(model.name, model.id) }),
      };
    }),
  };
};

type ProviderStaticModel = Extract<
  ProviderContribution['catalog'],
  Readonly<{ source: 'static' | 'static+probe' }>
>['staticModels'][number];
type AnthropicStaticModel = Readonly<
  Omit<ProviderStaticModel, 'modelOptions'> & {
    modelOptions?: ProviderCatalogParsedModel['modelOptions'];
  }
>;

export const ANTHROPIC_1M_CONTEXT_WINDOW_TOKENS = 1_000_000;

type AnthropicModelDefinition = Readonly<
  Omit<AnthropicStaticModel, 'contextWindowTokens' | 'extendedContextModelId' | 'modelOptions'> & {
    effortLevels?: readonly AnthropicEffortLevel[];
    defaultEffort?: AnthropicEffortLevel;
    claudeCodeDefaultEffort?: AnthropicEffortLevel;
    oneMillionContext?: 'always' | 'optIn';
    progressUpdates?: true;
  }
>;

const ALL_EFFORT_LEVELS = ANTHROPIC_EFFORT_LEVELS;
const MAX_WITHOUT_XHIGH = ['low', 'medium', 'high', 'max'] as const;
const LEGACY_EFFORT_LEVELS = ['low', 'medium', 'high'] as const;

const ANTHROPIC_MODEL_DEFINITIONS = [
  { id: 'claude-fable-5-2', progressUpdates: true, name: 'Fable 5.2', effortLevels: ALL_EFFORT_LEVELS, claudeCodeDefaultEffort: 'medium', oneMillionContext: 'always' },
  { id: 'claude-fable-5-1', progressUpdates: true, name: 'Fable 5.1', description: 'Claude model for demanding reasoning and long-running agentic work.', effortLevels: ALL_EFFORT_LEVELS, oneMillionContext: 'always' },
  { id: 'claude-opus-5-6', progressUpdates: true, name: 'Opus 5.6', effortLevels: ALL_EFFORT_LEVELS, defaultEffort: 'medium', oneMillionContext: 'always' },
  { id: 'claude-opus-5-5', progressUpdates: true, name: 'Opus 5.5', description: 'Opus model for long-running agentic coding and knowledge work.', effortLevels: ALL_EFFORT_LEVELS, defaultEffort: 'medium', oneMillionContext: 'always' },
  { id: 'claude-opus-5', name: 'Opus 5', description: 'Prior Opus model for complex coding and reasoning tasks.', effortLevels: ALL_EFFORT_LEVELS, oneMillionContext: 'always' },
  { id: 'claude-sonnet-5-6', progressUpdates: true, name: 'Sonnet 5.6', effortLevels: ALL_EFFORT_LEVELS, defaultEffort: 'medium', oneMillionContext: 'always' },
  { id: 'claude-sonnet-5-5', progressUpdates: true, name: 'Sonnet 5.5', effortLevels: ALL_EFFORT_LEVELS, claudeCodeDefaultEffort: 'medium', oneMillionContext: 'always' },
  { id: 'claude-sonnet-5', name: 'Sonnet 5', description: 'Balanced Claude model for coding, agentic work, editing, and analysis.', effortLevels: ALL_EFFORT_LEVELS, oneMillionContext: 'always' },
  { id: 'claude-fable-5', progressUpdates: true, name: 'Fable 5', description: 'Prior Fable model for demanding coding and reasoning tasks.', effortLevels: ALL_EFFORT_LEVELS, oneMillionContext: 'always' },
  { id: 'claude-mythos-5', name: 'Mythos 5', description: 'Limited-availability Claude model for approved Project Glasswing customers.', effortLevels: ALL_EFFORT_LEVELS, oneMillionContext: 'always' },
  { id: 'claude-opus-4-8', name: 'Opus 4.8', description: 'Earlier Opus model for complex coding and reasoning tasks.', effortLevels: ALL_EFFORT_LEVELS, oneMillionContext: 'always' },
  { id: 'claude-opus-4-7', name: 'Opus 4.7', description: 'Prior highest-capability Claude model for hard coding and reasoning tasks.', effortLevels: ALL_EFFORT_LEVELS, claudeCodeDefaultEffort: 'xhigh', oneMillionContext: 'always' },
  { id: 'claude-opus-4-6', name: 'Opus 4.6', description: 'Highest-capability Claude model for the hardest coding and reasoning tasks.', effortLevels: MAX_WITHOUT_XHIGH, oneMillionContext: 'optIn' },
  { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', description: 'Balanced Claude model for everyday coding, editing, and analysis.', effortLevels: MAX_WITHOUT_XHIGH, oneMillionContext: 'optIn' },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', costTier: 'low', description: 'Claude Haiku model for lighter tasks and lower-latency replies.', effortLevels: ALL_EFFORT_LEVELS, defaultEffort: 'medium', oneMillionContext: 'always' },
  { id: 'claude-haiku-4-5', name: 'Haiku 4.5', aliases: ['claude-haiku-4-5-20251001'], costTier: 'low', description: 'Fastest Claude option for lighter tasks and lower-latency replies.' },
  { id: 'claude-opus-4-5', name: 'Opus 4.5', description: 'Prior Opus generation alias for compatibility with existing Claude setups.', effortLevels: LEGACY_EFFORT_LEVELS },
  { id: 'claude-sonnet-4-5', name: 'Sonnet 4.5', description: 'Prior Sonnet generation alias for compatibility with existing Claude setups.' },
] as const satisfies readonly AnthropicModelDefinition[];

function normalizeModelId(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value.replace(/\[[^\]]*\]$/u, '');
}

function readAnthropicModelDefinition(modelIdRaw: unknown): AnthropicModelDefinition | undefined {
  const modelId = normalizeModelId(modelIdRaw);
  return ANTHROPIC_MODEL_DEFINITIONS.find((definition) => definition.id === modelId);
}

export function supportsAnthropicProgressUpdates(modelId: unknown): boolean {
  const undatedId = normalizeModelId(modelId).replace(/-[0-9]{8}$/u, '');
  return readAnthropicModelDefinition(undatedId)?.progressUpdates === true;
}

export function isAnthropic1mContextSupportedModelId(modelIdRaw: unknown): boolean {
  return readAnthropicModelDefinition(modelIdRaw)?.oneMillionContext !== undefined;
}

export function isAnthropic1mAlwaysOnModelId(modelIdRaw: unknown): boolean {
  return readAnthropicModelDefinition(modelIdRaw)?.oneMillionContext === 'always';
}

export function isAnthropic1mContextOptInModelId(modelIdRaw: unknown): boolean {
  return isAnthropic1mContextSupportedModelId(modelIdRaw) && !isAnthropic1mAlwaysOnModelId(modelIdRaw);
}

export function resolveAnthropicEffortLevelsForModelId(modelIdRaw: unknown): readonly AnthropicEffortLevel[] {
  return readAnthropicModelDefinition(modelIdRaw)?.effortLevels ?? [];
}

export function resolveAnthropicDefaultEffortLevelForModelId(
  modelIdRaw: unknown,
  surface: 'api' | 'claude-code' = 'api',
): AnthropicEffortLevel | null {
  const modelId = normalizeModelId(modelIdRaw);
  const models = surface === 'claude-code' ? CLAUDE_CODE_STATIC_MODELS : ANTHROPIC_STATIC_MODELS;
  const model = models.find(candidate => candidate.id === modelId);
  if (!model) return null;
  const option = readProviderReasoningEffortOption({
    capabilities: { reasoningControls: 'supported' },
    modelOptions: model.modelOptions,
  });
  return ANTHROPIC_EFFORT_LEVELS.find(level => level === option?.currentValue) ?? null;
}

function projectAnthropicModelDefinition(
  definition: AnthropicModelDefinition,
  surface: 'api' | 'claude-code',
): AnthropicStaticModel {
  const { effortLevels = [], claudeCodeDefaultEffort, defaultEffort, oneMillionContext,
    progressUpdates: _progressUpdates, ...model } = definition;
  const modelOptions = buildAnthropicModelOptions({
    supportedLevels: effortLevels,
    defaultEffort: surface === 'claude-code' ? claudeCodeDefaultEffort ?? defaultEffort : defaultEffort,
  });
  return {
    ...model,
    upstreamRef: { vendor: 'anthropic', vendorModelId: model.id },
    ...(oneMillionContext === 'always'
      ? { contextWindowTokens: ANTHROPIC_1M_CONTEXT_WINDOW_TOKENS }
      : {}),
    ...(oneMillionContext === 'optIn'
      ? { extendedContextModelId: `${model.id}[1m]` }
      : {}),
    ...(modelOptions.length > 0 ? { modelOptions } : {}),
  };
}

export const ANTHROPIC_STATIC_MODELS: readonly AnthropicStaticModel[] = Object.freeze(
  ANTHROPIC_MODEL_DEFINITIONS.map(definition => projectAnthropicModelDefinition(definition, 'api')),
);

export const CLAUDE_CODE_STATIC_MODELS: readonly AnthropicStaticModel[] = Object.freeze(
  ANTHROPIC_MODEL_DEFINITIONS.map(definition => projectAnthropicModelDefinition(definition, 'claude-code')),
);
