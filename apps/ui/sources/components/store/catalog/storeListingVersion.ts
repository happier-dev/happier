import type { RegistryItemV1 } from '@happier-dev/protocol/registries';

/**
 * The release a Store listing states. A published payload carries its own version; a listing pinned to a Git commit or
 * content digest (its `ref`) names content rather than a release, so it states none.
 */
export function storeListingVersion({ summary, payload }: RegistryItemV1): string | null {
  if ('version' in payload && payload.version) return String(payload.version);
  return 'ref' in payload ? null : summary.version || null;
}
