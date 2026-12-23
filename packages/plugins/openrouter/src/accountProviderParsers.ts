import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { OPENROUTER_MODEL_CATALOG_FORMAT, parseOpenRouterModelCatalog } from './provider/models.js';
import { OPENROUTER_PRESET_CATALOG_FORMAT, parseOpenRouterPresetCatalog } from './provider/presets.js';
import { parseOpenRouterCredits, parseOpenRouterKeyUsage } from './provider/usage/parsers.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;

export const catalogParsers = {
  [OPENROUTER_MODEL_CATALOG_FORMAT]: parseOpenRouterModelCatalog,
  [OPENROUTER_PRESET_CATALOG_FORMAT]: parseOpenRouterPresetCatalog,
};
export const usageParsers = { 'openrouter-key-usage': parseOpenRouterKeyUsage, 'openrouter-account-credits': parseOpenRouterCredits };

export function activate(api: PluginAccountApi) {
  for (const [id, parse] of Object.entries(catalogParsers)) api.providers.registerCatalogParser('openrouter', id, parse);
  for (const [id, parse] of Object.entries(usageParsers)) api.providers.registerUsageParser('openrouter', id, parse);
}
