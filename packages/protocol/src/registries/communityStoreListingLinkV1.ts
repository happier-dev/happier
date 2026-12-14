import { HAPPIER_PUBLIC_WEBSITE_ORIGIN_V1 } from '../server/urls/index.js';
import { CommunityIndexSlugV1Schema } from './communityIndexV1.js';

const listingFragmentPrefix = '#page-community-';

/** Human-facing page for a published Cloud Community Index listing. */
export function communityStoreListingPageUrlV1(slug: string): URL {
  return new URL(`/store${listingFragmentPrefix}${CommunityIndexSlugV1Schema.parse(slug)}`, HAPPIER_PUBLIC_WEBSITE_ORIGIN_V1);
}

/** Undefined identifies another route. Null identifies an invalid Community listing slug. */
export function readCommunityStoreListingPageSlugV1(hash: string): string | null | undefined {
  if (!hash.startsWith(listingFragmentPrefix)) return undefined;
  const parsed = CommunityIndexSlugV1Schema.safeParse(hash.slice(listingFragmentPrefix.length));
  return parsed.success ? parsed.data : null;
}
