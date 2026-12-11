import {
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
      const slug = providerCatalogFields.optionalData(rows[index], 'canonical_slug');
      const upstream = typeof slug === 'string' ? /^([^/\s]+)\/([^/\s]+)$/u.exec(slug) : null;
      return upstream ? { ...model, upstreamRef: { vendor: upstream[1]!, vendorModelId: upstream[2]! } } : model;
    }),
  };
};
