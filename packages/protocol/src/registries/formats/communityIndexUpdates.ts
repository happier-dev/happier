import {
  COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1,
  CommunityIndexListingUpdatesV1Schema,
  CommunityIndexSlugV1Schema,
} from '../communityIndexV1.js';
import { RegistryFetchErrorV1 } from '../registryListV1.js';
import type { RegistryKindV1, RegistrySourceV1 } from '../registrySourcesV1.js';
import type { RegistryFetchContextV1 } from './registryFormatAdapterV1.js';

type CommunityLatestRef = Readonly<{ kind: 'version'; version: string; listingKind: RegistryKindV1 }>
  | 'removed' | RegistryFetchErrorV1;

export async function readCommunityIndexLatestV1(ctx: RegistryFetchContextV1, source: RegistrySourceV1, itemIds: readonly string[]) {
  const result = new Map<string, CommunityLatestRef>();
  const slugs = new Set<string>();
  for (const itemId of itemIds) {
    const slug = CommunityIndexSlugV1Schema.safeParse(itemId);
    if (slug.success && slug.data === itemId) slugs.add(itemId);
    else result.set(itemId, new RegistryFetchErrorV1({ state: 'invalid_source' }));
  }
  if (!slugs.size) return result;
  if (!ctx.http.postJson) throw new RegistryFetchErrorV1({ state: 'invalid_source' });

  const url = new URL(COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, source.url).href;
  const response = await ctx.http.postJson(url, { slugs: [...slugs] }, { source });
  if (!response.ok) throw new RegistryFetchErrorV1(response.status);
  const parsed = CommunityIndexListingUpdatesV1Schema.safeParse(response.value);
  if (!parsed.success) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  for (const listing of parsed.data.listings) {
    if (!slugs.delete(listing.slug)) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    if (listing.status === 'live') result.set(listing.slug, { kind: 'version', version: listing.version, listingKind: listing.kind });
    else if (listing.status === 'not_found') result.set(listing.slug, 'removed');
    else result.set(listing.slug, new RegistryFetchErrorV1({ state: 'restricted', reason: listing.reason }));
  }
  if (slugs.size) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  return result;
}
