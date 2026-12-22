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
      const supportedParameters = providerCatalogFields.optionalData(row, 'supported_parameters');
      const strictResponses = providerCatalogFields.listCapability(supportedParameters, 'structured_outputs') === 'supported';
      // The signed Messages replay established the native StructuredOutput tool on this exact model.
      const strictMessages = model.id === 'anthropic/claude-haiku-5.5'
        && providerCatalogFields.listCapability(supportedParameters, 'tools') === 'supported';
      const reasoning = providerCatalogFields.optionalData(row, 'reasoning');
      const defaultEnabled = providerCatalogFields.optionalData(reasoning, 'default_enabled');
      const hasBinaryControl = providerCatalogFields.optionalData(reasoning, 'mandatory') === false
        && providerCatalogFields.optionalData(reasoning, 'supported_efforts') === undefined
        && typeof defaultEnabled === 'boolean';
      return {
        ...model,
        ...(strictResponses || strictMessages ? {
          apiCapabilities: {
            ...model.apiCapabilities,
            ...(strictResponses ? { openaiResponses: { structuredOutput: 'supported' as const } } : {}),
            ...(strictMessages ? { anthropic: { ...model.apiCapabilities?.anthropic, structuredOutput: 'supported' as const } } : {}),
          },
        } : {}),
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
