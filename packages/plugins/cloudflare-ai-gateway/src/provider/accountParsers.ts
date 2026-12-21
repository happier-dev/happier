import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { CLOUDFLARE_AI_CATALOG_FORMAT, parseCloudflareAccountCatalog } from './catalog.js';
import { CLOUDFLARE_AI_GATEWAY_PROVIDER_CONTRIBUTION } from './contribution.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;
export const catalogParsers = { [CLOUDFLARE_AI_CATALOG_FORMAT]: parseCloudflareAccountCatalog };

export function activate(api: PluginAccountApi): void {
  for (const [id, parser] of Object.entries(catalogParsers)) {
    api.providers.registerCatalogParser(CLOUDFLARE_AI_GATEWAY_PROVIDER_CONTRIBUTION.id, id, parser);
  }
}
