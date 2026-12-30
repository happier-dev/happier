import { useMemo } from 'react';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import {
  reviewDetailResourceReference,
  useHappierReviewPublicationEvidence,
  useLivePluginResourceProjection,
  type PluginUiResourceProjection,
  type PluginUiResourceProjectionSnapshot,
} from '@happier-dev/plugin-ui';

const REVIEW_READ_UTF8_DECODER = new TextDecoder();
type ReviewRead = PluginActionResultById['review.get'];
const reviewRead: PluginUiResourceProjection<ReviewRead> = {
  // The admitted host Resource is the Review owner's typed read; the summary in the body reads the same one.
  decode: (content) =>
    JSON.parse(REVIEW_READ_UTF8_DECODER.decode(content.bytes)) as ReviewRead,
};
/**
 * What a Review entry asks of the reader, from the Review owner's own read: no findings leaves nothing to fix (its Fix is
 * not offered at all, T2); otherwise its `needsYou` (a finding to decide, or a verdict they were asked for, the Inbox
 * byline's fact family) puts the decision first; else the fix may lead.
 */
export type TriageReviewEntryWorkV1 = 'unresolved' | 'nothingToFix' | 'decide' | 'fix';

const workOf = (snapshot: PluginUiResourceProjectionSnapshot<ReviewRead>): TriageReviewEntryWorkV1 | undefined => {
  const read = snapshot.value;
  if (read === undefined) return undefined;
  if (read.review.counts.total === 0) return 'nothingToFix';
  return read.human.needsYou.needsYou ? 'decide' : 'fix';
};

const freshReviewOf = ({ value, freshness }: PluginUiResourceProjectionSnapshot<ReviewRead>): ReviewRead | undefined =>
  freshness === 'fresh' ? value : undefined;

/**
 * The Review entry's work, `null` for any other entry. Fix needs findings from the Review's own read.
 */
export function useReviewEntryWorkV1(
  reviewId: string | undefined,
): TriageReviewEntryWorkV1 | null {
  const work = useLivePluginResourceProjection(
    reviewDetailResourceReference(reviewId ?? '', undefined, false),
    reviewRead,
    workOf,
    { enabled: reviewId !== undefined },
  ).value;
  return reviewId === undefined ? null : work ?? 'unresolved';
}

/** The Review a pull request shows on its page, and the commit the page stands at. */
export type TriageShownReviewV1 = Readonly<{ reviewId: string; roundOrdinal: number; observedHead?: string }>;

/** What the shown Review found, and its admitted read at the round on the page. */
export type TriageShownReviewFactsV1 = Readonly<{
  nothingFound: boolean;
  current: Readonly<{ read: ReviewRead; roundOrdinal: number }> | undefined;
}>;

/**
 * The PR's own admitted Review read and the same head selection used by its Review card.
 * A moved or failed read supplies no current delivery step.
 */
export function useShownReviewFactsV1(review: TriageShownReviewV1 | undefined): TriageShownReviewFactsV1 {
  const evidence = useHappierReviewPublicationEvidence(
    review?.reviewId, review?.roundOrdinal, review?.observedHead, { includeWalkthrough: false },
  );
  const currentRound = evidence.status === 'current' ? evidence.roundOrdinal : undefined;
  const read = useLivePluginResourceProjection(
    reviewDetailResourceReference(review?.reviewId ?? '', currentRound, false),
    reviewRead,
    freshReviewOf,
    { enabled: review !== undefined && currentRound !== undefined },
  ).value;
  return useMemo(() => ({
    nothingFound: read?.review.state === 'completed' && read.review.counts.total === 0,
    current: read === undefined || currentRound === undefined ? undefined : { read, roundOrdinal: currentRound },
  }), [currentRound, read]);
}

export function useShownReviewFoundNothingV1(review: TriageShownReviewV1 | undefined): boolean {
  return useShownReviewFactsV1(review).nothingFound;
}
