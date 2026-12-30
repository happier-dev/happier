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

type ExpandedCommentStore = Readonly<{
    isExpanded: (commentId: string) => boolean;
    setExpanded: (commentId: string, expanded: boolean) => void;
    subscribe: (commentId: string, listener: () => void) => () => void;
}>;

function createExpandedCommentStore(): ExpandedCommentStore {
    const expandedIds = new Set<string>();
    const listenersById = new Map<string, Set<() => void>>();
    return {
        isExpanded: (commentId) => expandedIds.has(commentId),
        setExpanded: (commentId, expanded) => {
            const wasExpanded = expandedIds.has(commentId);
            if (wasExpanded === expanded) return;
            if (expanded) expandedIds.add(commentId);
            else expandedIds.delete(commentId);
            const listeners = listenersById.get(commentId);
            if (!listeners) return;
            for (const listener of listeners) listener();
        },
        subscribe: (commentId, listener) => {
            let listeners = listenersById.get(commentId);
            if (!listeners) {
                listeners = new Set();
                listenersById.set(commentId, listeners);
            }
            listeners.add(listener);
            return () => {
                listeners!.delete(listener);
                if (listeners!.size === 0) listenersById.delete(commentId);
            };
        },
    };
}

const ReviewCommentListRow = React.memo(function ReviewCommentListRow(props: CommentRow
    & Pick<ReviewCommentsListProps, 'serverId' | 'labels' | 'cardActions' | 'onReply'>
    & Readonly<{ expandedStore: ExpandedCommentStore }>) {
    const { comment, expandedStore } = props;
    const commentId = comment.id;
    const expanded = React.useSyncExternalStore(
        React.useCallback((listener: () => void) => expandedStore.subscribe(commentId, listener), [commentId, expandedStore]),
        () => expandedStore.isExpanded(commentId),
        () => expandedStore.isExpanded(commentId),
    );
    const onExpandedChange = React.useCallback((next: boolean) => expandedStore.setExpanded(commentId, next), [commentId, expandedStore]);
    return <ReviewCommentThreadRow comment={comment} isReply={props.isReply} isThreadEnd={props.isThreadEnd}
        serverId={props.serverId} expanded={expanded} onExpandedChange={onExpandedChange}
        labels={props.labels} cardActions={props.cardActions} onReply={props.onReply}
        testID={`review-comment-row-${commentId}`} />;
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
            isReply: Boolean(comment.parentCommentId),
            isThreadEnd: index === replies.length,
        }));
    });
}

export const ReviewCommentsList = React.memo(function ReviewCommentsList(props: ReviewCommentsListProps) {
    // A card can leave the viewport while its reader still has its detail expanded.
    // Keyed subscriptions wake only the toggled row instead of invalidating list extraData.
    const [expandedStore] = React.useState(createExpandedCommentStore);
    const rows = React.useMemo(() => groupCommentRows(props.comments), [props.comments]);
    const rowInputs = React.useMemo(() => ({
        serverId: props.serverId,
        labels: props.labels,
        cardActions: props.cardActions,
        onReply: props.onReply,
        expandedStore,
    }), [props.serverId, props.labels, props.cardActions, props.onReply, expandedStore]);
    const renderItem = React.useCallback(({ item }: Readonly<{ item: CommentRow }>) => (
        <ReviewCommentListRow {...item} serverId={rowInputs.serverId}
            expandedStore={rowInputs.expandedStore}
            labels={rowInputs.labels} cardActions={rowInputs.cardActions} onReply={rowInputs.onReply} />
    ), [rowInputs]);
    const listEmpty = React.useMemo(
        () => <SurfaceStateCard size="line" kind="empty" title={props.labels.empty} />,
        [props.labels.empty],
    );
    return (
        <VirtualizedList
            testID={props.testID}
            style={styles.list}
            data={rows}
            extraData={rowInputs}
            keyExtractor={commentRowKey}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={listEmpty}
            ListFooterComponent={props.listFooter}
            renderItem={renderItem}
        />
    );
});

const styles = StyleSheet.create({ list: { flex: 1, minHeight: 0 } });
