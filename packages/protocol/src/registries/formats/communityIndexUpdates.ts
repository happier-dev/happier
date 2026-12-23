import {
  COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1,
  CommunityIndexListingUpdatesV1Schema,
  CommunityIndexListingV1Schema,
  CommunityIndexSlugV1Schema,
} from '../communityIndexV1.js';
import { communityIndexListingUrlV1 } from '../communityIndexReadV1.js';
import { RegistryFetchErrorV1 } from '../registryListV1.js';
import type { RegistrySourceV1 } from '../registrySourcesV1.js';
import type { RegistryFetchContextV1, RegistryLatestRefV1 } from './registryFormatAdapterV1.js';

export async function readCommunityIndexListingSummaryV1(ctx: RegistryFetchContextV1, source: RegistrySourceV1, slug: string) {
  const response = await ctx.http.getJson(communityIndexListingUrlV1(source.url, slug), { source });
  if (!response.ok) throw new RegistryFetchErrorV1(response.status);
  const listing = CommunityIndexListingV1Schema.safeParse(response.value);
  if (!listing.success || listing.data.summary.itemId !== slug) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  return listing.data.summary;
}

export async function readCommunityIndexLatestV1(ctx: RegistryFetchContextV1, source: RegistrySourceV1, itemIds: readonly string[]) {
  const result = new Map<string, RegistryLatestRefV1>();
  const slugs = new Set<string>();
  for (const itemId of itemIds) {
    const slug = CommunityIndexSlugV1Schema.safeParse(itemId);
    if (slug.success && slug.data === itemId) slugs.add(itemId);
    else result.set(itemId, new RegistryFetchErrorV1({ state: 'invalid_source' }));
  }
  if (!slugs.size) return result;

  if (ctx.http.postJson) {
    const url = new URL(COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, source.url).href;
    const response = await ctx.http.postJson(url, { slugs: [...slugs] }, { source });
    if (response.ok) {
      const parsed = CommunityIndexListingUpdatesV1Schema.safeParse(response.value);
      if (!parsed.success) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      for (const listing of parsed.data.listings) {
        if (!slugs.delete(listing.slug)) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
        if (listing.status === 'live') result.set(listing.slug, { kind: 'version', version: listing.version });
        else if (listing.status === 'not_found') result.set(listing.slug, 'removed');
        else result.set(listing.slug, new RegistryFetchErrorV1({ state: 'restricted', reason: listing.reason }));
      }
      if (slugs.size) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      return result;
    }
    if (!response.routeMissing) throw new RegistryFetchErrorV1(response.status);
  }

  // A predecessor Home has only the exact listing read. Its 404 also covers a disabled Index.
  await Promise.all([...slugs].map(async slug => {
    try {
      const summary = await readCommunityIndexListingSummaryV1(ctx, source, slug);
      if (!summary.version) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      result.set(slug, { kind: 'version', version: summary.version });
    } catch (error) {
      if (!(error instanceof RegistryFetchErrorV1)) throw error;
      result.set(slug, error);
    }
  }));
  return result;
}
