import {
  buildProviderReasoningModelOptions,
  PROVIDER_REASONING_EFFORT_LEVELS_V1,
  resolveProviderCatalogFormatParser,
  type ProviderCatalogParser,
} from '@happier-dev/plugin-sdk/providers';

const parseOpenAiModels = resolveProviderCatalogFormatParser('openai-models')!;

export const parseDeepSeekModels: ProviderCatalogParser = (body) => {
  const { models } = parseOpenAiModels(body);
  const rows: readonly unknown[] = Object.getOwnPropertyDescriptor(body, 'data')!.value;
  return {
    models: models.map((model, index) => {
      const row = rows[index];
      if (typeof row !== 'object' || row === null) throw new TypeError('Expected a DeepSeek model');
      const contextWindow: unknown = Object.getOwnPropertyDescriptor(row, 'context_window')?.value;
      if (contextWindow !== undefined && (typeof contextWindow !== 'number' || !Number.isSafeInteger(contextWindow) || contextWindow < 1)) {
        throw new TypeError('DeepSeek model context window must be a positive integer');
      }
      const effort: unknown = Object.getOwnPropertyDescriptor(row, 'effort')?.value;
      if (effort === undefined) {
        return { ...model, ...(contextWindow === undefined ? {} : { contextWindowTokens: contextWindow }) };
      }
      if (typeof effort !== 'object' || effort === null || Array.isArray(effort)) {
        throw new TypeError('DeepSeek model effort must be an object');
      }
      const levels: unknown = Object.getOwnPropertyDescriptor(effort, 'supported_levels')?.value;
      const defaultLevel: unknown = Object.getOwnPropertyDescriptor(effort, 'default_level')?.value;
      if (!Array.isArray(levels) || levels.some(level => typeof level !== 'string')
        || (defaultLevel !== undefined && typeof defaultLevel !== 'string')) {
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
