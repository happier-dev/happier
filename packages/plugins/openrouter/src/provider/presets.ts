import { providerCatalogFields, type ProviderCatalogFormatParser } from '@happier-dev/plugin-sdk/providers';

export const OPENROUTER_PRESET_CATALOG_FORMAT = 'openrouter-presets';

export const parseOpenRouterPresetCatalog: ProviderCatalogFormatParser = input => {
  const rows = providerCatalogFields.array(providerCatalogFields.requiredData(input, 'data'), 'OpenRouter preset list');
  const totalItems = providerCatalogFields.requiredData(input, 'total_count');
  if (typeof totalItems !== 'number') throw new TypeError('OpenRouter preset count must be numeric');
  const models = rows.flatMap(row => {
    if (providerCatalogFields.requiredString(row, 'status') !== 'active') return [];
    const slug = providerCatalogFields.requiredString(row, 'slug');
    const name = providerCatalogFields.requiredString(row, 'name');
    return [{ id: `@preset/${slug}`, name }];
  });
  return { models, pagination: { mode: 'offset', requestParameter: 'offset', itemsOnPage: rows.length, totalItems } };
};
