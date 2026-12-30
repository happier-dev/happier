import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { parseOllamaCloudBalance } from './provider/cloudBalance.js';
import { parseOllamaTags } from './provider/contribution.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;
export const catalogParsers = { 'ollama-tags': parseOllamaTags };
export const usageParsers = { 'ollama-cloud-balance': parseOllamaCloudBalance };

export function activate(api: PluginAccountApi) {
  for (const [id, parse] of Object.entries(catalogParsers)) api.providers.registerCatalogParser('ollama-cloud', id, parse);
  for (const [id, parse] of Object.entries(usageParsers)) api.providers.registerUsageParser('ollama-cloud', id, parse);
}
