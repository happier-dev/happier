import { providerCatalogFields, type ProviderCatalogFormatParser, type ProviderWireProtocol } from '@happier-dev/plugin-sdk/providers';

export const CLOUDFLARE_AI_CATALOG_FORMAT = 'cloudflare-ai-catalog';

// The account catalog publishes wire formats independently of the model id's vendor prefix.
const protocolsByRequestFormat = new Map<string, ProviderWireProtocol>([
  ['anthropic-messages', 'anthropic'],
  ['chat-completions', 'openai-chat'],
  ['responses', 'openai-responses'],
]);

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
    const contextWindowTokens = providerCatalogFields.contextWindowTokens(row, 'context_length');
    const maxOutputTokens = providerCatalogFields.maxOutputTokens(row, 'max_output_tokens');
    const formats = providerCatalogFields.optionalData(row, 'request_formats');
    const requestProtocols = Array.isArray(formats) ? [...new Set(formats.flatMap(format => {
      const protocol = typeof format === 'string' ? protocolsByRequestFormat.get(format) : undefined;
      return protocol === undefined ? [] : [protocol];
    }))] : [];
    return [{ id, ...(name === undefined ? {} : { name }),
      ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(requestProtocols.length ? { requestProtocols } : {}) }];
  });
  return { models, pagination: { requestParameter: 'page', page, totalItems, itemsOnPage: rows.length } };
};
