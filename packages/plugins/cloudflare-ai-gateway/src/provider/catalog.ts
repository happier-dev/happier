import { providerCatalogFields, type ProviderCatalogFormatParser } from '@happier-dev/plugin-sdk/providers';

export const CLOUDFLARE_AI_CATALOG_FORMAT = 'cloudflare-ai-catalog';

export const parseCloudflareAccountCatalog: ProviderCatalogFormatParser = input => {
  if (providerCatalogFields.requiredData(input, 'success') !== true) {
    throw new TypeError('Cloudflare account catalog request failed');
  }
  const rows = providerCatalogFields.array(providerCatalogFields.requiredData(input, 'result'), 'Cloudflare account catalog');
  const pageInfo = providerCatalogFields.requiredData(input, 'result_info');
  const page = providerCatalogFields.requiredData(pageInfo, 'page');
  const totalItems = providerCatalogFields.requiredData(pageInfo, 'total_count');
  if (typeof page !== 'number' || typeof totalItems !== 'number') {
    throw new TypeError('Cloudflare account catalog pagination is missing numeric fields');
  }
  const models = rows.flatMap(row => {
    if (providerCatalogFields.requiredString(row, 'task') !== 'Text Generation') return [];
    const id = providerCatalogFields.requiredString(row, 'model_id');
    const name = providerCatalogFields.optionalString(row, 'name');
    const contextWindowTokens = providerCatalogFields.optionalData(row, 'context_length');
    return [{ id, ...(name === undefined ? {} : { name }),
      ...(typeof contextWindowTokens === 'number' && contextWindowTokens > 0 ? { contextWindowTokens } : {}) }];
  });
  return { models, pagination: { requestParameter: 'page', page, totalItems, itemsOnPage: rows.length } };
};
