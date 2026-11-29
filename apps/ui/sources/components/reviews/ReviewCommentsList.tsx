import React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';

import { ReviewCommentThreadRow } from './ReviewCommentThread';
import type { ReviewCommentCardActions } from './ReviewCommentCard';
import type { ReviewCommentLabels } from './labels';

export type ReviewCommentsListProps = Readonly<{
    comments: readonly ReviewCommentV1[];
    serverId?: string;
    labels: ReviewCommentLabels;
    cardActions?: ReviewCommentCardActions;
    onReply?: (input: Readonly<{ parentCommentId: string }>) => void;
    listFooter?: React.ReactElement | null;
    testID?: string;
}>;

type CommentRow = Readonly<{ comment: ReviewCommentV1; isReply: boolean; isThreadEnd: boolean }>;

const ReviewCommentListRow = React.memo(function ReviewCommentListRow(props: CommentRow
    & Pick<ReviewCommentsListProps, 'serverId' | 'labels' | 'cardActions' | 'onReply'>
    & Readonly<{ expanded: boolean; setExpanded: (commentId: string, expanded: boolean) => void }>) {
    const { comment, setExpanded } = props;
    const onExpandedChange = React.useCallback((expanded: boolean) => setExpanded(comment.id, expanded), [comment.id, setExpanded]);
    return <ReviewCommentThreadRow comment={comment} isReply={props.isReply} isThreadEnd={props.isThreadEnd}
        serverId={props.serverId} expanded={props.expanded} onExpandedChange={onExpandedChange}
        labels={props.labels} cardActions={props.cardActions} onReply={props.onReply}
        testID={`review-comment-row-${comment.id}`} />;
});

const commentRowKey = (row: CommentRow) => row.comment.id;

function groupCommentRows(comments: readonly ReviewCommentV1[]): readonly CommentRow[] {
    const byThreadId = new Map<string, ReviewCommentV1[]>();
    for (const comment of comments) {
        const group = byThreadId.get(comment.threadId) ?? [];
        group.push(comment);
        byThreadId.set(comment.threadId, group);
    }

    return [...byThreadId.values()].flatMap((threadComments) => {
        const root = threadComments.find((comment) => !comment.parentCommentId)
            ?? threadComments[0] as ReviewCommentV1;
        const replies = threadComments.filter((comment) => comment.id !== root.id)
            .sort((left, right) => left.createdAt - right.createdAt);
        return [root, ...replies].map((comment, index) => ({
            comment,
            isReply: index > 0,
            isThreadEnd: index === replies.length,
        }));
    });
}

export function ReviewCommentsList(props: ReviewCommentsListProps) {
    // A card can leave the viewport while its reader still has its detail expanded.
    const [expandedCommentIds, setExpandedCommentIds] = React.useState<ReadonlySet<string>>(() => new Set());
    const setCommentExpanded = React.useCallback((commentId: string, expanded: boolean) => {
        setExpandedCommentIds((current) => {
            const next = new Set(current);
            if (expanded) next.add(commentId);
            else next.delete(commentId);
            return next;
        });
    }, []);
    const rows = React.useMemo(() => groupCommentRows(props.comments), [props.comments]);
    // The recycler revisits visible cells; each memoized row receives only its own expanded bit.
    const rowInputs = React.useMemo(() => ({
        serverId: props.serverId,
        labels: props.labels,
        cardActions: props.cardActions,
        onReply: props.onReply,
        expandedCommentIds,
    }), [props.serverId, props.labels, props.cardActions, props.onReply, expandedCommentIds]);
    const renderItem = React.useCallback(({ item }: Readonly<{ item: CommentRow }>) => (
        <ReviewCommentListRow {...item} serverId={rowInputs.serverId}
            expanded={rowInputs.expandedCommentIds.has(item.comment.id)} setExpanded={setCommentExpanded}
            labels={rowInputs.labels} cardActions={rowInputs.cardActions} onReply={rowInputs.onReply} />
    ), [rowInputs, setCommentExpanded]);
    return (
        <VirtualizedList
            testID={props.testID}
            style={styles.list}
            data={rows}
            extraData={rowInputs}
            keyExtractor={commentRowKey}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<SurfaceStateCard size="line" kind="empty" title={props.labels.empty} />}
            ListFooterComponent={props.listFooter}
            renderItem={renderItem}
        />
    );
}

const styles = StyleSheet.create({ list: { flex: 1, minHeight: 0 } });
