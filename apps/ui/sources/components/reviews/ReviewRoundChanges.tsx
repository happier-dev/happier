import * as React from 'react';
import { selectReviewPublicationRoundV1 } from '@happier-dev/protocol/reviews/reviewPublicationPreviewV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useReviewComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { ReviewChangesHost } from './ReviewChangesHost';
import { ReviewCommentReadControls } from './ReviewCommentReadControls';
import { ReviewReadFailure } from './ReviewReadFailure';
import { filterReviewChangesComments } from './detail/reviewChangesComments';
import { useReviewDetail } from './useReviewDetail';

/**
 * One saved Review round's changes outside its Review page (a pull request's Review tab, a Review's own entry): the same changes owner the
 * Review page's Changes tab mounts, opening on the saved walkthrough. A finding opens on its Review page.
 */
export function ReviewRoundChanges(
  props: Readonly<{ reviewId: string; roundOrdinal?: number; observedHead?: string; serverId: string }>,
): React.ReactElement {
  const { binding, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
  const scope = binding?.scope ?? null;
  const presented = useLayoutPresentationActive();
  const detail = useReviewDetail(props.reviewId, {
    scope,
    includeRecord: true,
    enabled: presented,
  });
  const record = detail.data?.record ?? null;
  const rounds = record?.rounds;
  const { observedHead } = props;
  // Without an admitted round, the Review's current one: the last, as its own page opens.
  const admittedOrdinal = props.roundOrdinal ?? rounds?.at(-1)?.ordinal ?? 1;
  const round = React.useMemo(() => {
    if (!rounds) return undefined;
    const observedRound = observedHead ? selectReviewPublicationRoundV1(rounds, admittedOrdinal, observedHead) : undefined;
    return observedRound ?? selectReviewPublicationRoundV1(rounds, admittedOrdinal) ?? rounds.find((item) => item.ordinal === admittedOrdinal);
  }, [rounds, admittedOrdinal, observedHead]);
  const roundOrdinal = round?.ordinal ?? admittedOrdinal;
  const comments = useReviewComments({
    scope,
    reviewId: record?.reviewId ?? null,
    openedContent: detail.data?.openedContent,
    enabled: presented,
  });
  const roundComments = React.useMemo(
    () =>
      filterReviewChangesComments(comments.comments, {
        roundOrdinal,
        reviewerId: null,
      }),
    [comments.comments, roundOrdinal],
  );
  const [view, setView] = React.useState<'files' | 'walkthrough'>(
    'walkthrough',
  );
  const router = useRouter();
  const openComment = React.useCallback(
    (commentId: string) => {
      router.push(
        artifactViewRoute(props.reviewId, {
          thread: commentId,
          serverId: props.serverId,
        }) as never,
      );
    },
    [props.reviewId, props.serverId, router],
  );
  if (resolution.kind !== 'bound' && resolution.kind !== 'resolving') {
    return <UnboundSessionHomeScopeCard resolution={resolution} serverId={props.serverId} testIDPrefix="review-round-changes" />;
  }
  if (!scope || !record) {
    const failure = detail.error ?? detail.data?.recordFailure;
    if (failure && failure.code !== 'review_not_found') {
      return <ReviewReadFailure testID="review-round-changes:failed" failure={failure} artifact={detail.data?.artifact} onRetry={detail.refresh} size="line" />;
    }
    if (!failure && (detail.status === 'idle' || detail.status === 'loading')) {
      return <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />;
    }
  }
  if (!scope || !record || !round) {
    return <SurfaceStateCard kind="empty" size="line" title={t('artifacts.notFound')} />;
  }
  return (
    <>
      <ReviewCommentReadControls comments={comments} retryTestID="review-round-changes:comments-retry"
        moreTestID="review-round-changes:comments-more" />
      <ReviewChangesHost
        reviewId={record.reviewId}
        roundOrdinal={roundOrdinal}
        scope={scope}
        capture={round?.comparisonCapture ?? null}
        comments={roundComments}
        view={view}
        onSelectView={setView}
        onOpenComment={openComment}
        active={presented}
        contained
      />
    </>
  );
}
