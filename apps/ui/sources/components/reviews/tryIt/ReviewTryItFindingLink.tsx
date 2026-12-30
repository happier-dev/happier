import * as React from 'react';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { ReviewWalkCardLink } from '@/components/reviews/oneByOne/ReviewWalkCardLink';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { t } from '@/text';

import { writeTryItStepRouteParam } from './tryItStepRoute';
import { readFindingTryItSteps } from './useReviewTryIt';

/** From a finding a tester made to the moment it saw it. */
export const ReviewTryItFindingLink = React.memo(function ReviewTryItFindingLink(props: Readonly<{ comment: Pick<ReviewCommentV1, 'evidence'>; serverId: string | null;
  /** On the card of a finding gone through one by one. */
  onCard?: boolean }>) {
  const router = useRouter();
  const step = readFindingTryItSteps(props.comment)[0];
  if (!step) return null;
  const link = { testID: 'review-try-it:show-step', icon: 'play', label: t('reviewWalkthrough.detail.tryIt.showInQa'),
    onPress: () => router.push(reviewViewRoute(step.reviewId, { step: writeTryItStepRouteParam(step), roundOrdinal: step.roundOrdinal,
      serverId: props.serverId ?? undefined }) as never) } as const;
  return props.onCard ? <ReviewWalkCardLink {...link} /> : <TextLinkButton size="meta" {...link} />;
});
