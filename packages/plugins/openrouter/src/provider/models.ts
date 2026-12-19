import {
  buildProviderReasoningModelOptions,
  providerCatalogFields,
  resolveProviderCatalogFormatParser,
  type ProviderCatalogFormatParser,
} from '@happier-dev/plugin-sdk/providers';

export const OPENROUTER_MODEL_CATALOG_FORMAT = 'openrouter-models';

export const parseOpenRouterModelCatalog: ProviderCatalogFormatParser = input => {
  const parsed = resolveProviderCatalogFormatParser('openai-models')!(input);
  const rows = providerCatalogFields.array(providerCatalogFields.requiredData(input, 'data'), 'OpenRouter model list');
  return {
    ...parsed,
    models: parsed.models.map((model, index) => {
      const row = rows[index];
      const slug = providerCatalogFields.optionalData(row, 'canonical_slug');
      const upstream = typeof slug === 'string' ? /^([^/\s]+)\/([^/\s]+)$/u.exec(slug) : null;
      const reasoning = providerCatalogFields.optionalData(row, 'reasoning');
      const defaultEnabled = providerCatalogFields.optionalData(reasoning, 'default_enabled');
      const hasBinaryControl = providerCatalogFields.optionalData(reasoning, 'mandatory') === false
        && providerCatalogFields.optionalData(reasoning, 'supported_efforts') === undefined
        && typeof defaultEnabled === 'boolean';
      return {
        ...model,
        ...(upstream ? { upstreamRef: { vendor: upstream[1]!, vendorModelId: upstream[2]! } } : {}),
        ...(hasBinaryControl ? {
          capabilities: { ...model.capabilities, reasoningControls: 'supported' as const },
          thinkingControl: 'reasoning-enabled' as const,
          modelOptions: buildProviderReasoningModelOptions({ supportedLevels: ['off', 'on'], defaultEffort: defaultEnabled ? 'on' : 'off' }),
        } : {}),
      };
    }),
  };
};
