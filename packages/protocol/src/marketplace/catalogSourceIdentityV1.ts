import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export const DEFAULT_CURATED_MARKETPLACE_SOURCE_TITLE = 'Happier catalog';
export const PUBLIC_NPM_REGISTRY_ORIGIN_V1 = 'https://registry.npmjs.org';
export const COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1 = 'marketplace:community-npm';
export const DEFAULT_CURATED_MARKETPLACE_SOURCE_URL = 'https://marketplace.happier.dev/catalog.json';


export function deriveMarketplaceSourceId(sourceUrl: string): string {
  return `marketplace:${bytesToHex(sha256(utf8ToBytes(String(sourceUrl ?? '').trim()))).slice(0, 12)}`;
}
