import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { ReviewPrRoundQualityV1, ReviewPublicationWalkthroughStopV1 } from '@happier-dev/plugin-sdk/reviews';
import type { ScmRevisionRangeV1 } from '@happier-dev/plugin-sdk/scm';

import type { PluginUiResourceProjection } from './resourceStore.js';

type RoundWalkthrough = Readonly<{ roundOrdinal: number; stops: readonly ReviewPublicationWalkthroughStopV1[] }>;
type ReviewDetailResource = PluginActionResultById['review.get'] & Readonly<{
  roundRevision?: Readonly<{ roundOrdinal: number; reviewedHead: string; range?: ScmRevisionRangeV1 }>;
  roundRevisions?: readonly Readonly<{ ordinal: number; reviewedHead: string; range?: ScmRevisionRangeV1 }>[];
  roundRange?: ScmRevisionRangeV1;
  roundQuality?: ReviewPrRoundQualityV1;
  roundWalkthrough?: RoundWalkthrough;
}>;

export function reviewDetailResourceReference(reviewId: string, roundOrdinal?: number, includeWalkthrough?: false) {
  return { hostRead: 'review.get', input: {
    reviewId,
    ...(roundOrdinal === undefined ? {} : { roundOrdinal }),
    ...(includeWalkthrough === undefined ? {} : { includeWalkthrough }),
  } } as const;
}

const utf8Decoder = new TextDecoder();

export const reviewDetailProjection: PluginUiResourceProjection<ReviewDetailResource> = {
  decode(content, previous) {
    // The admitted host owns the protected round projection.
    const next = JSON.parse(utf8Decoder.decode(content.bytes)) as ReviewDetailResource;
    if (previous && pluginJsonValuesEqual(previous, next)) return previous;
    return previous ? {
      ...next,
      roundRevision: pluginJsonValuesEqual(previous.roundRevision, next.roundRevision) ? previous.roundRevision : next.roundRevision,
      roundRevisions: pluginJsonValuesEqual(previous.roundRevisions, next.roundRevisions) ? previous.roundRevisions : next.roundRevisions,
      roundQuality: pluginJsonValuesEqual(previous.roundQuality, next.roundQuality) ? previous.roundQuality : next.roundQuality,
      roundWalkthrough: pluginJsonValuesEqual(previous.roundWalkthrough, next.roundWalkthrough) ? previous.roundWalkthrough : next.roundWalkthrough,
    } : next;
  },
};
