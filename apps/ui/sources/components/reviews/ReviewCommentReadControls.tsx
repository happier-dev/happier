import type { ReviewCommentsModel } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { presentReviewFindingsReadFailure } from './finding/reviewFindingsError';

export function ReviewCommentReadControls({
  comments, retryTestID, moreTestID,
}: Readonly<{
  comments: Pick<ReviewCommentsModel, 'status' | 'failure' | 'cursor' | 'loadingMore' | 'loadMoreFailed' | 'refresh' | 'loadMore'>;
  retryTestID: string;
  moreTestID: string;
}>) {
  if (comments.status === 'failed' || comments.loadMoreFailed) {
    const initial = comments.status === 'failed';
    const retry = initial ? comments.refresh : comments.loadMore;
    return <SurfaceStateCard kind="error" size="line" {...presentReviewFindingsReadFailure(comments.failure)}
      action={{ label: t('common.retry'), testID: initial ? retryTestID : moreTestID,
        onPress: () => void retry().catch(() => undefined) }} />;
  }
  if (!comments.cursor) return null;
  return <TextLinkButton testID={moreTestID} disabled={comments.loadingMore}
    label={t(comments.loadingMore ? 'common.loading' : 'files.reviewComments.durable.showMore')}
    onPress={() => void comments.loadMore().catch(() => undefined)} />;
}
