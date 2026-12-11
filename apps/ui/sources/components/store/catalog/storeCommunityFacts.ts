import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import { formatHappierCapabilityCount } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';

/**
 * A Community listing's creator and the index's adoption counts, in the words Store cards and listing headers share:
 * the creator's name, Verified when the index verified them, then uses, followers and likes. Only facts the index sent
 * are stated (lab sharing-store-client-review-1205, store-catalog / store-detail).
 */
export function storeCommunityFacts(
  summary: Pick<RegistryItemSummaryV1, 'publisher' | 'adoption'>,
): Readonly<{
  creator: string[];
  counts: string[];
}> {
  const shown = (count: number) => ({
    count,
    shown: formatHappierCapabilityCount(count),
  });
  const { publisher, adoption } = summary;
  return {
    creator: publisher
      ? [
          publisher.name,
          ...(publisher.verification
            ? [t('capabilities.store.community.listing.verified')]
            : []),
        ]
      : [],
    counts: adoption
      ? [
          t('capabilities.store.community.listing.uses', shown(adoption.uses)),
          t(
            'capabilities.store.community.listing.followers',
            shown(adoption.followers),
          ),
          t(
            'capabilities.store.community.listing.likes',
            shown(adoption.likes),
          ),
        ]
      : [],
  };
}
