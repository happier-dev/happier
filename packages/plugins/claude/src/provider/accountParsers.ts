import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import { parseClaudeModelCatalog } from './catalog.js';
import { ANTHROPIC_PROVIDER_CONTRIBUTION } from './contribution.js';

export const accountParsers = { artifactId: 'provider-parsers', exportName: 'activate' } as const;
export const catalogParsers = { 'claude-models': parseClaudeModelCatalog };

export function activate(api: PluginAccountApi): void {
  for (const [id, parser] of Object.entries(catalogParsers)) {
    api.providers.registerCatalogParser(ANTHROPIC_PROVIDER_CONTRIBUTION.id, id, parser);
  }
}
