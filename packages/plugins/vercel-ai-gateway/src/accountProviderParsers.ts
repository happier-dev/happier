import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { VERCEL_GATEWAY_PROVIDER_IDENTITY } from './provider/contribution.js';
import { parseVercelModels } from './provider/catalog/vercelModelsParser.js';
import { parseVercelCredits } from './provider/usage/parsers.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;

export const catalogParsers = { 'vercel-ai-gateway-models': parseVercelModels };
export const usageParsers = { 'vercel-credits': parseVercelCredits };

export function activate(api: PluginAccountApi) {
  for (const [id, parse] of Object.entries(catalogParsers)) api.providers.registerCatalogParser(VERCEL_GATEWAY_PROVIDER_IDENTITY.localId, id, parse);
  for (const [id, parse] of Object.entries(usageParsers)) api.providers.registerUsageParser(VERCEL_GATEWAY_PROVIDER_IDENTITY.localId, id, parse);
}
