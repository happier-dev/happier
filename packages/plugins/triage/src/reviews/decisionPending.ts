import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import {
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

const foundNothingOf = ({ value, freshness }: PluginUiResourceProjectionSnapshot<ReviewRead>): boolean =>
  freshness === 'fresh' && value?.review.state === 'completed' && value.review.counts.total === 0;

/**
 * The Review entry's work, `null` for any other entry. Fix needs findings from the Review's own read.
 */
export function useReviewEntryWorkV1(
  reviewId: string | undefined,
): TriageReviewEntryWorkV1 | null {
  const work = useLivePluginResourceProjection(
    { hostRead: 'review.get', input: { reviewId: reviewId ?? '' } },
    reviewRead,
    workOf,
    { enabled: reviewId !== undefined },
  ).value;
  return reviewId === undefined ? null : work ?? 'unresolved';
}

/** The Review a pull request shows on its page, and the commit the page stands at. */
export type TriageShownReviewV1 = Readonly<{ reviewId: string; roundOrdinal: number; observedHead?: string }>;

/**
 * The pull request's Review of the commit shown says "Nothing to fix", read as its card on the page reads it (the same
 * Resource and the same head decision). An older commit's Review, or one that didn't finish, says nothing about it.
 */
export function useShownReviewFoundNothingV1(review: TriageShownReviewV1 | undefined): boolean {
  const evidence = useHappierReviewPublicationEvidence(
    review?.reviewId, review?.roundOrdinal, review?.observedHead, { includeWalkthrough: false },
  );
  const foundNothing = useLivePluginResourceProjection(
    { hostRead: 'review.get', input: {
      reviewId: review?.reviewId ?? '',
      ...(review === undefined ? {} : { roundOrdinal: review.roundOrdinal }),
      includeWalkthrough: false,
    } },
    reviewRead,
    foundNothingOf,
    { enabled: review !== undefined },
  ).value;
  return foundNothing && evidence.status === 'current';
}
