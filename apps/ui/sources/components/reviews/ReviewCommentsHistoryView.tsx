import React from 'react';

import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import type { ReviewCommentLabels } from './labels';
import { ReviewCommentsList } from './ReviewCommentsList';
import type { ReviewCommentCardActions } from './ReviewCommentCard';
import { isReviewCommentHistoryItem } from '@/sync/domains/reviews/comments/selectors';

export type ReviewCommentsHistoryViewProps = Readonly<{
    comments: readonly ReviewCommentV1[];
    serverId?: string;
    labels: ReviewCommentLabels;
    cardActions?: ReviewCommentCardActions;
    listFooter?: React.ReactElement | null;
    testID?: string;
}>;

export function ReviewCommentsHistoryView(props: ReviewCommentsHistoryViewProps) {
    const comments = React.useMemo(() => props.comments.filter(isReviewCommentHistoryItem), [props.comments]);
    return (
        <ReviewCommentsList
            comments={comments}
            serverId={props.serverId}
            labels={props.labels}
            cardActions={props.cardActions}
            listFooter={props.listFooter}
            testID={props.testID}
        />
    );
}
