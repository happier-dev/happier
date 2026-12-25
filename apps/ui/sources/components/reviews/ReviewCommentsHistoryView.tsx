import React from 'react';

import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import type { ReviewCommentLabels } from './labels';
import { ReviewCommentsList } from './ReviewCommentsList';
import type { ReviewCommentCardActions } from './ReviewCommentCard';
import { partitionReviewComments } from '@/sync/domains/reviews/comments/selectors';

export type ReviewCommentsHistoryViewProps = Readonly<{
    comments: readonly ReviewCommentV1[];
    serverId?: string;
    labels: ReviewCommentLabels;
    cardActions?: ReviewCommentCardActions;
    onReply?: React.ComponentProps<typeof ReviewCommentsList>['onReply'];
    listFooter?: React.ReactElement | null;
    testID?: string;
}>;

export function ReviewCommentsHistoryView(props: ReviewCommentsHistoryViewProps) {
    const comments = React.useMemo(() => partitionReviewComments(props.comments).history, [props.comments]);
    return (
        <ReviewCommentsList
            comments={comments}
            serverId={props.serverId}
            labels={props.labels}
            cardActions={props.cardActions}
            onReply={props.onReply}
            listFooter={props.listFooter}
            testID={props.testID}
        />
    );
}
