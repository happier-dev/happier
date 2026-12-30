import * as React from 'react';
import type { ReviewWorkflowHistoryResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { formatReviewFindingLocation, reviewSeverityLabel } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import { useReviewComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup, ItemGroupDefaultSurfaceProvider } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows, type ItemLoadState } from '@/components/ui/lists/ItemLoadStateRows';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useArtifact } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

type HistoryItem = ReviewWorkflowHistoryResponseV1['items'][number];
type OpenFinding = NonNullable<HistoryItem['latestOpen']>;

/** Rows read their earlier Review's comments, so a long history opens a few at a time. */
const VISIBLE_STEP = 5;
const LOADING: ItemLoadState = Object.freeze({ kind: 'loading' });

/**
 * What earlier runs of the same Hunt left open and this one did not report again. Not reported is not fixed, so each
 * finding stays reachable, in the earlier Review that owns its decision.
 */
export function ReviewEarlierOpenFindings(props: Readonly<{
  items: readonly HistoryItem[] | undefined;
  scope: ServerAccountScope | null;
}>): React.ReactElement | null {
  const [visible, setVisible] = React.useState(VISIBLE_STEP);
  const open = React.useMemo(() => (props.items ?? [])
    .flatMap(item => !item.inCurrentReview && item.latestOpen ? [item.latestOpen] : [])
    .sort((left, right) => right.createdAt - left.createdAt || left.commentId.localeCompare(right.commentId)), [props.items]);
  if (open.length === 0) return null;
  const hidden = open.length - visible;
  // Flat on the column's own edge, like the findings above it on both pages.
  return <ListPresentationProvider value="page" pageInsets="contained"><ItemGroupDefaultSurfaceProvider value="flat"><ItemGroup testID="review-earlier-open" constrainToContentWidth={false} title={t('reviewWalkthrough.detail.earlierOpenTitle')}
    description={t('reviewWalkthrough.detail.earlierOpenNote')}
    action={hidden > 0 ? <TextLinkButton testID="review-earlier-open:more" size="meta"
      label={t('reviewWalkthrough.finished.andMore', { count: hidden })}
      onPress={() => setVisible(current => current + VISIBLE_STEP)} /> : undefined}>
    {open.slice(0, visible).map(finding => <EarlierOpenFindingRow key={finding.commentId} finding={finding} scope={props.scope} />)}
  </ItemGroup></ItemGroupDefaultSurfaceProvider></ListPresentationProvider>;
}

function EarlierOpenFindingRow({ finding, scope }: Readonly<{ finding: OpenFinding; scope: ServerAccountScope | null }>) {
  const router = useRouter();
  const reviewTitle = useArtifact(finding.reviewId)?.title?.trim() || null;
  // Rows of one Review share its comment window.
  const comments = useReviewComments({ scope, reviewId: finding.reviewId, enabled: true, loadAll: true });
  const found = comments.comments.find(comment => comment.id === finding.commentId)?.finding;
  if (!found && (comments.status === 'idle' || comments.status === 'loading' || (comments.cursor !== null && !comments.loadMoreFailed))) {
    return <ItemLoadStateRows state={LOADING} rows={1} />;
  }
  const where = t('reviewWalkthrough.detail.earlierOpenWhere', { title: reviewTitle, time: formatShortRelativeTime(finding.createdAt) });
  return <Item testID={`review-earlier-open:${finding.commentId}`}
    // A finding whose words can't be read here still leads to its Review, which says why.
    title={found?.title ?? t('reviewWalkthrough.detail.findingUnreadable')}
    subtitle={found ? joinHappierFacts(reviewSeverityLabel(found.severity), formatReviewFindingLocation(found), where) : where}
    showChevron
    onPress={() => router.push(reviewViewRoute(finding.reviewId, { thread: finding.commentId, serverId: scope?.serverId }) as never)} />;
}
