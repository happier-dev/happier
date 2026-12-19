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
      const contextWindow = providerCatalogFields.contextWindowTokens(row, 'context_window', 'reject');
      const maxOutputTokens = providerCatalogFields.maxOutputTokens(row, 'max_output_tokens');
      const api = providerCatalogFields.optionalData(row, 'api_capabilities');
      const anthropic = providerCatalogFields.optionalData(api, 'anthropic_messages');
      const apiCapabilities = anthropic === undefined ? undefined : providerCatalogFields.readApiCapabilities({
        anthropic: {
          systemPromptUpdate: providerCatalogFields.optionalData(anthropic, 'system_prompt_update'),
          toolUpdate: providerCatalogFields.optionalData(anthropic, 'tool_update'),
        },
      });
      const imageInput = providerCatalogFields.listCapability(providerCatalogFields.optionalData(row, 'input_modalities'), 'image');
      const facts = {
        ...model,
        ...(contextWindow === undefined ? {} : { contextWindowTokens: contextWindow }),
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
        ...(apiCapabilities === undefined ? {} : { apiCapabilities }),
        ...(imageInput === undefined ? {} : { capabilities: { ...model.capabilities, imageInput } }),
      };
      const effort = providerCatalogFields.optionalData(row, 'effort');
      if (effort === undefined) return facts;
      const levels = providerCatalogFields.array(providerCatalogFields.requiredData(effort, 'supported_levels'), 'DeepSeek model effort levels');
      const defaultLevel = providerCatalogFields.optionalString(effort, 'default_level');
      if (levels.some(level => typeof level !== 'string')) {
        throw new TypeError('DeepSeek model effort levels must be strings');
      }
      const supportedLevels = PROVIDER_REASONING_EFFORT_LEVELS_V1.filter(level => levels.includes(level));
      const modelOptions = buildProviderReasoningModelOptions({
        // DeepSeek's inventory lists enabled effort tiers and omits the explicit off choice.
        // https://api-docs.deepseek.com/api/list-models/
        supportedLevels: supportedLevels.length ? ['none', ...supportedLevels] : supportedLevels,
        defaultEffort: supportedLevels.find(level => level === defaultLevel),
      });
      return {
        ...facts,
        ...(modelOptions.length === 0 ? {} : {
          capabilities: { ...facts.capabilities, reasoningControls: 'supported' },
          modelOptions,
        }),
      };
    }),
  };
};
