export { isCatalogWebUrlV1, normalizeMarketplaceSourceUrlV1 } from './catalogWebUrlV1.js';
export { DEFAULT_CURATED_MARKETPLACE_SOURCE_TITLE, PUBLIC_NPM_REGISTRY_ORIGIN_V1, COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1,
  DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, deriveMarketplaceSourceId } from './catalogSourceIdentityV1.js';

export const DEFAULT_CURATED_MARKETPLACE_SOURCE_DESCRIPTION = 'Official curated source';

export function deriveMarketplaceSourceTitle(sourceUrl: string): string {
  const normalized = String(sourceUrl ?? '').trim();
  try {
    const parsed = new URL(normalized);
    return parsed.hostname || parsed.href;
  } catch {
    return normalized;
  }
}
