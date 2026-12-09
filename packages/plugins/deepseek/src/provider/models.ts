import {
  buildProviderReasoningModelOptions,
  providerCatalogFields,
  PROVIDER_REASONING_EFFORT_LEVELS_V1,
  resolveProviderCatalogFormatParser,
  type ProviderCatalogParser,
} from '@happier-dev/plugin-sdk/providers';

const parseOpenAiModels = resolveProviderCatalogFormatParser('openai-models')!;

export const parseDeepSeekModels: ProviderCatalogParser = (body) => {
  const { models } = parseOpenAiModels(body);
  const rows = providerCatalogFields.array(providerCatalogFields.requiredData(body, 'data'), 'DeepSeek model list');
  return {
    models: models.map((model, index) => {
      const row = rows[index];
      const contextWindow = providerCatalogFields.optionalData(row, 'context_window');
      if (contextWindow !== undefined && (typeof contextWindow !== 'number' || !Number.isSafeInteger(contextWindow) || contextWindow < 1)) {
        throw new TypeError('DeepSeek model context window must be a positive integer');
      }
      const effort = providerCatalogFields.optionalData(row, 'effort');
      if (effort === undefined) {
        return { ...model, ...(contextWindow === undefined ? {} : { contextWindowTokens: contextWindow }) };
      }
      const levels = providerCatalogFields.array(providerCatalogFields.requiredData(effort, 'supported_levels'), 'DeepSeek model effort levels');
      const defaultLevel = providerCatalogFields.optionalString(effort, 'default_level');
      if (levels.some(level => typeof level !== 'string')) {
        throw new TypeError('DeepSeek model effort levels must be strings');
      }
      const supportedLevels = PROVIDER_REASONING_EFFORT_LEVELS_V1.filter(level => levels.includes(level));
      const modelOptions = buildProviderReasoningModelOptions({
        supportedLevels,
        defaultEffort: supportedLevels.find(level => level === defaultLevel),
      });
      return {
        ...model,
        ...(contextWindow === undefined ? {} : { contextWindowTokens: contextWindow }),
        ...(modelOptions.length === 0 ? {} : {
          capabilities: { ...model.capabilities, reasoningControls: 'supported' },
          modelOptions,
        }),
      };
    }),
  };
};
