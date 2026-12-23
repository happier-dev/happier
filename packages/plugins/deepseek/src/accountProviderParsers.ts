import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { parseDeepSeekModels } from './provider/models.js';
import { parseDeepSeekBalance } from './provider/usage/parsers.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;

export const catalogParsers = { 'deepseek-models': parseDeepSeekModels };
export const usageParsers = { 'deepseek-balance': parseDeepSeekBalance };

export function activate(api: PluginAccountApi) {
  for (const [id, parse] of Object.entries(catalogParsers)) api.providers.registerCatalogParser('deepseek', id, parse);
  for (const [id, parse] of Object.entries(usageParsers)) api.providers.registerUsageParser('deepseek', id, parse);
}
